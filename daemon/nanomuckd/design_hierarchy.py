"""Design hierarchy and connectivity from the project's own RTL, without EDA tools.

A light Verilog/SystemVerilog indexer: it applies `ifdef/`ifndef/`else/`elsif/`endif with
the view's defines (synthesis adds SYNTHESIS, as Yosys does), then finds every module, its
ports (ANSI and non-ANSI) and every instantiation with its parameter overrides and port
connections. From the design top it builds the instance tree the user navigates, marks
modules that no source defines (hard macros and cells when the target names them, missing
otherwise) and, for wafer.space projects, ties each SRAM macro instance to its placement in
``target.srams`` and each own block to its placement in ``target.blocks``.

It is an index for navigation and integration checks, not an elaborator: generate loops
are shown once (marked), and parameter values are kept as written.
"""

from __future__ import annotations

import re
import time
from collections import Counter
from collections.abc import Callable, Collection, Iterable
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any

from nanomuckd.hdl import HDL_FILES, include_target, included_files, posix_path
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService

KEYWORDS = set("""
always always_comb always_ff always_latch and assert assign assume automatic begin bit
buf bufif0 bufif1 byte case casex casez cmos const continue cover deassign default
defparam disable do edge else end endcase endfunction endgenerate endinterface endmodule
endpackage endprimitive endspecify endtable endtask enum event export extern final for
force foreach forever fork function generate genvar if iff import initial inout input int
integer interface join join_any join_none localparam logic longint macromodule module
nand negedge nmos nor not notif0 notif1 or output package packed parameter pmos posedge
primitive priority pulldown pullup rcmos real realtime reg release repeat return rnmos
rpmos rtran rtranif0 rtranif1 shortint signed specify specparam static string struct
supply0 supply1 table task time tran tranif0 tranif1 tri tri0 tri1 triand trior trireg
type typedef union unique unsigned var void wait wand while wire wor xnor xor
""".split())
DIRECTIONS = {"input", "output", "inout"}
# What a module places beside modules, with the word that closes its definition.
UNITS = {"interface": "endinterface", "program": "endprogram", "checker": "endchecker",
         "primitive": "endprimitive"}
# Declarations inside a module that look like an instance: "covergroup name (int a);". Only
# SystemVerilog keeps these words, so they count where the text also has the closing word.
DECLARED = {"covergroup": "endgroup", "property": "endproperty", "sequence": "endsequence",
            "checker": "endchecker", "program": "endprogram"}
# The ends of the parts behind which another statement of the module begins.
ENDS = {"end", "endgenerate", "endcase", "endfunction", "endtask", "endclocking",
        "endinterface", *DECLARED.values()}
MAX_NODES = 20000
MAX_INCLUDES = 60   # files that include each other, one inside the other
# The search for a missing module in files that no list names: a project can hold thousands.
UNLISTED_FILES, UNLISTED_BYTES, UNLISTED_SECONDS = 400, 1_000_000, 2.0
MODULE = re.compile(r"\b(?:macro)?module\s+(?:(?:automatic|static)\s+)?([A-Za-z_][\w$]*)")
# The rule of kindOfFile in app/src/ide/addFiles.ts: a test never becomes part of the design.
TEST_NAME = re.compile(r"(?:^|_)(?:tb|testbench|test)(?:_|\.)", re.I)

TOKEN = re.compile(r"""
    (?P<ws>\s+)
  | (?P<id>\\\S+|[A-Za-z_][A-Za-z0-9_$]*)
  | (?P<num>\d[\d_]*(?:'[sS]?[bBoOdDhH][0-9a-fA-FxXzZ_?]+)?|'[sS]?[bBoOdDhH][0-9a-fA-FxXzZ_?]+)
  | (?P<str>"(?:\\.|[^"\\])*")
  | (?P<macro>`[A-Za-z_][A-Za-z0-9_]*)
  | (?P<op>::|\*\*|[(){}\[\];,.#=:@?<>!~&|^+\-*/%'])
""", re.X)


PIN_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_$]*")
EDGE = re.compile(r"\b(?:pos|neg)edge\b")


@dataclass
class Token:
    kind: str
    text: str
    line: int


@dataclass
class Port:
    name: str
    direction: str
    range: str = ""


@dataclass
class Instance:
    name: str
    module: str
    line: int
    params: dict[str, str] = field(default_factory=dict)
    connections: dict[str, str] = field(default_factory=dict)
    positional: list[str] = field(default_factory=list)
    generated: bool = False


@dataclass
class Module:
    name: str
    file: str
    line: int
    ports: list[Port] = field(default_factory=list)
    instances: list[Instance] = field(default_factory=list)
    kind: str = "module"   # or one of UNITS


def strip_comments(text: str) -> str:
    """Comments become spaces; newlines are kept so line numbers stay true."""
    out, index, size = [], 0, len(text)
    while index < size:
        char = text[index]
        if char == '"':
            end = index + 1
            while end < size and text[end] != '"' and text[end] != "\n":
                end += 2 if text[end] == "\\" else 1
            out.append(text[index:end + 1])
            index = end + 1
        elif text.startswith("//", index):
            end = text.find("\n", index)
            end = size if end < 0 else end
            out.append(" " * (end - index))
            index = end
        elif text.startswith("/*", index):
            end = text.find("*/", index + 2)
            end = size if end < 0 else end + 2
            out.append("".join("\n" if c == "\n" else " " for c in text[index:end]))
            index = end
        else:
            out.append(char)
            index += 1
    return "".join(out)


def preprocess(text: str, defines: set[str],
               include: Callable[[str | None], None] | None = None) -> str:
    """Apply conditional compilation. Inactive lines become empty lines; `define/`undef
    update the define set (shared across files, in source order, as tools do).

    ``include`` gets the file of every active `include where it stands, None for one that a macro
    names."""
    lines, stack = [], []  # stack entries: (active, any_branch_taken, parent_active)
    for line in strip_comments(text).split("\n"):
        stripped = line.strip()
        active = all(entry[0] for entry in stack)
        word = re.match(r"`(ifdef|ifndef|elsif|else|endif|define|undef)\b\s*(\w*)", stripped)
        if word:
            directive, name = word.groups()
            if directive in {"ifdef", "ifndef"}:
                taken = (name in defines) == (directive == "ifdef")
                stack.append([active and taken, taken, active])
            elif directive == "elsif" and stack:
                entry = stack[-1]
                taken = not entry[1] and name in defines
                entry[0] = entry[2] and taken
                entry[1] = entry[1] or taken
            elif directive == "else" and stack:
                entry = stack[-1]
                entry[0] = entry[2] and not entry[1]
                entry[1] = True
            elif directive == "endif" and stack:
                stack.pop()
            elif directive == "define" and active and name:
                defines.add(name)
            elif directive == "undef" and active and name:
                defines.discard(name)
            lines.append("")
            continue
        directive_only = re.match(r"`(include|timescale|default_nettype|resetall|celldefine"
                                  r"|endcelldefine)\b", stripped)
        if include and active and directive_only and directive_only[1] == "include":
            named = re.match(r'`include\s+"([^"]+)"', stripped)
            include(named[1] if named else None)
        lines.append(line if active and not directive_only else "")
    return "\n".join(lines)


def tokenize(text: str) -> list[Token]:
    tokens, line = [], 1
    for match in TOKEN.finditer(text):
        kind, value = match.lastgroup, match.group()
        if kind == "ws":
            line += value.count("\n")
            continue
        tokens.append(Token(kind or "op", value, line))
    return tokens


def _balanced(tokens: list[Token], index: int) -> int:
    """Index just past the bracket group starting at tokens[index]."""
    pairs = {"(": ")", "[": "]", "{": "}"}
    depth, opener = 0, tokens[index].text
    closer = pairs[opener]
    while index < len(tokens):
        text = tokens[index].text
        if text == opener:
            depth += 1
        elif text == closer:
            depth -= 1
            if depth == 0:
                return index + 1
        index += 1
    return index


def _text(tokens: list[Token]) -> str:
    out = ""
    for token in tokens:
        if out and (token.kind in {"id", "num", "macro"} and out[-1].isalnum()):
            out += " "
        out += token.text
    return out


def _split_commas(tokens: list[Token]) -> list[list[Token]]:
    parts, current, depth = [], [], 0
    for token in tokens:
        if token.text in "([{":
            depth += 1
        elif token.text in ")]}":
            depth -= 1
        if token.text == "," and depth == 0:
            parts.append(current)
            current = []
        else:
            current.append(token)
    if current:
        parts.append(current)
    return parts


def _ports_from_header(tokens: list[Token]) -> tuple[list[Port], list[str]]:
    """ANSI ports with directions, or (non-ANSI) bare port names."""
    ports, names, direction, width = [], [], "", ""
    for part in _split_commas(tokens):
        words = [token for token in part if token.text not in {"wire", "reg", "logic", "var",
                                                               "signed", "unsigned"}]
        if not words:
            continue
        if words[0].text in DIRECTIONS:
            direction, width = words[0].text, ""
            words = words[1:]
        ranges = [i for i, token in enumerate(words) if token.text == "["]
        if ranges and ranges[0] == 0:
            end = _balanced(words, 0)
            width, words = _text(words[:end]), words[end:]
        name = next((token.text for token in words if token.kind == "id"), None)
        if not name:
            continue
        if direction:
            ports.append(Port(name, direction, width))
        else:
            names.append(name)
    return ports, names


def _parse_instance(tokens: list[Token], index: int,
                    generated: bool) -> tuple[list[Instance], int] | None:
    """`type [#(params)] name [range] (connections) [, name (...)]* ;` at tokens[index]."""
    module = tokens[index].text
    cursor = index + 1
    params: dict[str, str] = {}
    if cursor < len(tokens) and tokens[cursor].text == "#":
        if cursor + 1 >= len(tokens) or tokens[cursor + 1].text != "(":
            return None
        end = _balanced(tokens, cursor + 1)
        for position, part in enumerate(_split_commas(tokens[cursor + 2:end - 1])):
            if len(part) >= 2 and part[0].text == "." and part[1].kind == "id":
                inner = part[3:-1] if len(part) > 3 else []
                params[part[1].text] = _text(inner)
            elif part:
                params[f"#{position}"] = _text(part)
        cursor = end
    found = []
    while (cursor < len(tokens) and tokens[cursor].kind == "id"
           and tokens[cursor].text not in KEYWORDS):
        name, line = tokens[cursor].text, tokens[cursor].line
        cursor += 1
        if cursor < len(tokens) and tokens[cursor].text == "[":
            cursor = _balanced(tokens, cursor)
        if cursor >= len(tokens) or tokens[cursor].text != "(":
            return None
        end = _balanced(tokens, cursor)
        instance = Instance(name, module, line, dict(params), generated=generated)
        for part in _split_commas(tokens[cursor + 1:end - 1]):
            if part and part[0].text == "." and len(part) >= 2:
                if part[1].text == "*":
                    instance.connections["*"] = "*"
                elif len(part) == 2:
                    instance.connections[part[1].text] = part[1].text
                else:
                    instance.connections[part[1].text] = _text(part[3:-1])
            elif part:
                instance.positional.append(_text(part))
        found.append(instance)
        cursor = end
        if cursor < len(tokens) and tokens[cursor].text == ",":
            cursor += 1
            continue
        break
    if found and cursor < len(tokens) and tokens[cursor].text == ";":
        return found, cursor + 1
    return None


def _units(tokens: list[Token], file: str) -> list[Module]:
    """The interfaces, programs, checkers and primitives that the text defines, without what
    stands in them. A port or a variable of such a type defines none."""
    words = {token.text for token in tokens}
    found = []
    for index, token in enumerate(tokens):
        if UNITS.get(token.text) not in words or (
                index and tokens[index - 1].text in {"virtual", "extern", "(", ","}):
            continue
        at = index + 1
        if at < len(tokens) and tokens[at].text in {"automatic", "static"}:
            at += 1
        if at >= len(tokens) or tokens[at].kind != "id" or tokens[at].text in KEYWORDS | {"class"}:
            continue
        unit = Module(tokens[at].text, file, token.line, kind=token.text)
        at += 1
        if [part.text for part in tokens[at:at + 2]] == ["#", "("]:
            at = _balanced(tokens, at + 1)
        if at < len(tokens) and tokens[at].text == "(":
            unit.ports, _ = _ports_from_header(tokens[at + 1:_balanced(tokens, at) - 1])
        found.append(unit)
    return found


def parse(text: str, file: str, defines: set[str],
          include: Callable[[str | None], None] | None = None,
          units: list[Module] | None = None) -> list[Module]:
    """The modules of a text. ``units`` also gets what it defines beside them (UNITS)."""
    tokens = tokenize(preprocess(text, defines, include))
    if units is not None:
        units += _units(tokens, file)
    words = {token.text for token in tokens}
    declared = {word for word, closed in DECLARED.items() if closed in words}
    modules, index = [], 0
    while index < len(tokens):
        if tokens[index].text not in {"module", "macromodule"}:
            index += 1
            continue
        start = index
        index += 1
        while index < len(tokens) and tokens[index].text in {"automatic", "static"}:
            index += 1
        if index >= len(tokens) or tokens[index].kind != "id":
            continue
        module = Module(tokens[index].text, file, tokens[start].line)
        index += 1
        while index < len(tokens) and tokens[index].text == "import":   # package imports
            while index < len(tokens) and tokens[index].text != ";":
                index += 1
            index += 1
        if index < len(tokens) and tokens[index].text == "#":
            index = _balanced(tokens, index + 1) if index + 1 < len(tokens) else index + 1
        bare: list[str] = []
        if index < len(tokens) and tokens[index].text == "(":
            end = _balanced(tokens, index)
            module.ports, bare = _ports_from_header(tokens[index + 1:end - 1])
            index = end
        depth_generate = 0
        blocks: list[bool] = []  # open begin blocks: True for the body of a genvar loop
        loop_end = -1            # where the head of the last genvar loop ends
        statement_start = True
        while index < len(tokens) and tokens[index].text != "endmodule":
            token = tokens[index]
            if token.text == "generate":
                depth_generate += 1
            elif token.text == "endgenerate":
                depth_generate = max(0, depth_generate - 1)
            elif [part.text for part in tokens[index:index + 3]] == ["for", "(", "genvar"]:
                loop_end = _balanced(tokens, index + 1)  # a loop of the module needs no "generate"
            elif token.text == "begin":
                blocks.append(index == loop_end)
            elif token.text == "end" and blocks:
                blocks.pop()
            if statement_start and token.text in DIRECTIONS and bare:
                end = index
                while end < len(tokens) and tokens[end].text != ";":
                    end += 1
                ports, _ = _ports_from_header(tokens[index:end])
                module.ports += [port for port in ports if port.name in bare]
                index, statement_start = end + 1, True
                continue
            if (statement_start and token.kind == "id" and token.text not in KEYWORDS
                    and token.text not in declared and not token.text.startswith("\\")):
                result = _parse_instance(tokens, index,
                                         depth_generate > 0 or any(blocks) or index == loop_end)
                if result:
                    instances, index = result
                    module.instances += instances
                    statement_start = True
                    continue
            # An instantiation starts a statement: after ';', block keywords, a generate
            # condition's ')' or a block label (`begin : name`). Gate primitives (and, or…)
            # are keywords, so they never count as hierarchy.
            statement_start = token.text in {";", "begin", "generate", "else", ")", *ENDS}
            if (token.kind == "id" and index >= 2 and tokens[index - 1].text == ":"
                    and tokens[index - 2].text in {"begin", *ENDS}):
                statement_start = True
            index += 1
        if bare and len(module.ports) < len(bare):    # undeclared directions
            known = {port.name for port in module.ports}
            module.ports += [Port(name, "") for name in bare if name not in known]
        modules.append(module)
        index += 1
    return modules


NETS = {"wire", "uwire", "tri", "tri0", "tri1", "wand", "wor", "triand", "trior", "supply0",
        "supply1", "reg", "logic"}


def _without_attributes(statement: list[str]) -> list[str]:
    """A statement without the ``(* ... *)`` in front of it."""
    while statement[:2] == ["(", "*"]:
        end = next((index for index in range(3, len(statement))
                    if statement[index - 1:index + 1] == ["*", ")"]), len(statement))
        statement = statement[end + 1:]
    return statement


def module_names(text: str, defines: set[str]) -> dict[str, bool]:
    """Every module that a text defines, and whether it does something: False for an empty frame,
    which has nothing but ports, parameters and nets without a value."""
    without_contents = {"parameter", "localparam", "timeunit", "timeprecision"}
    found: dict[str, bool] = {}
    name = ""
    statement: list[str] | None = None   # its words so far; None outside a module
    for token in tokenize(preprocess(text, defines)):
        if token.text in {"module", "macromodule"}:
            name, statement = "", []
        elif statement is None:
            continue
        elif token.text not in {";", "endmodule"}:
            statement.append(token.text)
        else:
            if not name:
                name = next((word for word in statement if word not in {"automatic", "static"}), "")
                found[name] = False
            elif ((words := _without_attributes(statement)) and words[0] not in without_contents
                    and (words[0] not in DIRECTIONS | NETS or "=" in words)):
                found[name] = True
            statement = None if token.text == "endmodule" else []
    return found


def _defines(design: dict, view: str) -> set[str]:
    return {*(design.get("defines") or {}),
            *({"SYNTHESIS"} if view == "synthesis" else {"SIMULATION", "VERILATOR"})}


@lru_cache(maxsize=2048)
def _named_modules(path: Path, _changed: int, _size: int) -> frozenset[str]:
    """The names behind the word module in this state of a file, those in comments too."""
    return frozenset(MODULE.findall(path.read_text(encoding="utf-8", errors="replace")))


def _which_define(project: ProjectInfo, names: Collection[str], files: Iterable[str],
                  view: str) -> dict[str, list[str]]:
    """The modules of ``names`` with the files among these that define them. What a limit leaves
    out is not found."""
    design = project.descriptor.get("design") or {}
    root, until = Path(project.root), time.monotonic() + UNLISTED_SECONDS
    found: dict[str, list[str]] = {}
    for name in list(files)[:UNLISTED_FILES]:
        if time.monotonic() > until:
            break
        path = root / name
        try:
            state = path.stat()
            if state.st_size > UNLISTED_BYTES or not (
                    wanted := _named_modules(path, state.st_mtime_ns, state.st_size) & set(names)):
                continue
            real = module_names(path.read_text(encoding="utf-8", errors="replace"),
                                _defines(design, view))   # not in a comment or an `ifdef
        except OSError:
            continue
        for module in wanted & real.keys():
            found.setdefault(module, []).append(name)
    return found


def _declared_hdl(design: dict) -> list[str]:
    """The Verilog files on the list of dependencies: an `include reads them, no tool gets them."""
    return [name for name in map(posix_path, design.get("dependencies") or [])
            if Path(name).suffix.lower() in HDL_FILES]


def unlisted_modules(project: ProjectInfo, projects: ProjectService, names: Collection[str],
                     view: str = "synthesis") -> dict[str, list[str]]:
    """The files of the project that define these modules although no list names them and no listed
    file includes them: a module that comes in both ways would be defined twice.

    It reads files, so ask only when a module is missing."""
    from nanomuckd.blocks import block_sources

    design = project.descriptor.get("design") or {}
    listed = [posix_path(name) for name in (
        *(design.get("sources") or []), *(design.get("testbenches") or []),
        *block_sources(project.descriptor), *_declared_hdl(design))]
    taken = {name.casefold() for name in listed}
    found = _which_define(project, names, [
        file.path for file in projects.list_files(project.root)
        if file.kind == "file" and file.path.lower().endswith((".v", ".sv"))
        and file.path.casefold() not in taken
        and not TEST_NAME.search(file.path.rpartition("/")[2])
        and not any(part.startswith(".") for part in file.path.split("/"))], view)
    if found:
        taken = {name.casefold() for name in included_files(project, projects, listed)}
    kept = {module: [file for file in files if file.casefold() not in taken]
            for module, files in found.items()}
    return {module: files for module, files in kept.items() if files}


def _listed_elsewhere(project: ProjectInfo, names: Collection[str], view: str) -> dict[str, str]:
    """Goes on after "The module x is", for modules in files that a list names, but not as a source
    of the design."""
    design = project.descriptor.get("design") or {}
    said: dict[str, str] = {}
    for files, kind in ((map(posix_path, design.get("testbenches") or []), "test bench"),
                        (_declared_hdl(design), "dependency")):
        for module, holding in _which_define(project, names, files, view).items():
            said.setdefault(module, f"in {holding[0]}, which is listed only as a {kind}")
    return said


def design_needs(project: ProjectInfo, projects: ProjectService, module: str) -> bool:
    """Whether a source of the design uses this module for the chip, not only a test."""
    modules, _, _ = index_project(project, projects, "synthesis")
    return module == (project.descriptor.get("design") or {}).get("top") or any(
        instance.module == module for one in modules.values() for instance in one.instances)


def where_unlisted(files: list[str]) -> str:
    """Goes on after "The module x is"."""
    if len(files) == 1:
        return f"in {files[0]}, which the project does not use yet"
    return (f"in {len(files)} files that the project does not use yet: {', '.join(files[:3])}"
            f"{' and more' if len(files) > 3 else ''}")


def _test_top(descriptor: dict, view: str) -> str:
    """The module that a simulation starts from; empty for the build and without a test."""
    return str((descriptor.get("simulation") or {}).get("top") or "") \
        if view == "simulation" else ""


def index_project(project: ProjectInfo, projects: ProjectService,
                  view: str) -> tuple[dict[str, Module], dict[str, Module], list[str]]:
    """(modules of the design's sources and of what these include, what else can be placed: the
    modules of the own blocks' frames and the UNITS of the same files, warnings). For a
    simulation the files of the test belong to them.

    A frame only shows the pins of a block, so it is no module of the design, also when a source
    list names its file."""
    from nanomuckd.blocks import frame_files

    design = project.descriptor.get("design") or {}
    cells_of = frame_files(project.descriptor)
    defines = _defines(design, view)
    root = Path(project.root)
    modules: dict[str, Module] = {}
    frames: dict[str, Module] = {}
    units: list[Module] = []
    warnings = []
    early: dict[str, set[str]] = {}   # header -> what it defined before anything included it
    for directory in design.get("includeDirs") or []:      # `define in shared headers
        folder = root / directory
        if not folder.is_dir():
            continue
        headers = sorted(folder.glob("*.vh")) + sorted(folder.glob("*.svh"))
        for header in headers:
            before = set(defines)
            try:
                preprocess(header.read_text(encoding="utf-8", errors="replace"), defines)
            except OSError:
                continue
            early[header.relative_to(root).as_posix().casefold()] = defines - before
    sources = design.get("sources") or []
    tests = [name for name in design.get("testbenches") or []
             if name not in sources and Path(name).suffix.lower() in HDL_FILES] \
        if _test_top(project.descriptor, view) else []
    listed = set(map(posix_path, [*sources, *tests]))
    reads: Counter[str] = Counter()
    by_macro = False

    def read(relative: str, text: str, inside: tuple[str, ...]) -> None:
        """Takes the modules of a text into the index, first those of the files it includes."""
        def include(name: str | None) -> None:
            nonlocal by_macro
            if name is None:
                by_macro = True
                return
            try:
                target = include_target(project, projects, relative, name)
                if (target is None or target in inside or len(inside) > MAX_INCLUDES
                        or reads[target] > 1):   # twice is enough to see that it comes twice
                    return
                body = (root / target).read_text(encoding="utf-8", errors="replace")
            except (OSError, ProjectError):
                return
            defines.difference_update(early.pop(target.casefold(), ()))   # its own guard, too
            read(target, body, (*inside, target))

        reads[posix_path(relative)] += 1
        cells = cells_of.get(posix_path(relative), ())
        for module in parse(text, relative, defines, include, units):
            if module.name in cells:
                frames[module.name] = module
                continue
            if module.name in modules:
                first = modules[module.name].file
                warnings.append(
                    f"Module {module.name} is defined in {first} and {relative}"
                    if posix_path(first) != posix_path(relative) else
                    f"Module {module.name} is defined twice: {relative} is a source and also comes "
                    "in with `include" if posix_path(relative) in listed else
                    f"Module {module.name} is defined twice: {relative} comes in with `include "
                    "more than once")
            modules[module.name] = module

    for relative in [*sources, *tests]:
        try:
            text = (root / relative).read_text(encoding="utf-8", errors="replace")
        except OSError:
            warnings.append(f"{'Test file' if relative in tests else 'Source'} {relative} "
                            "cannot be read")
            continue
        read(relative, text, (posix_path(relative),))
    for relative in _declared_hdl(design) if by_macro else ():
        # An `include that a macro names: the list of dependencies says which file can be meant.
        if not reads[relative]:
            try:
                read(relative, (root / relative).read_text(encoding="utf-8", errors="replace"),
                     (relative,))
            except OSError:
                continue
    for relative, cells in cells_of.items():
        if relative in listed:
            continue
        try:
            text = projects._inside_root(project.root, relative).read_text(  # noqa: SLF001
                encoding="utf-8", errors="replace")
        except (OSError, ProjectError):
            warnings.append(f"The frame {relative} of the own block {', '.join(cells)} "
                            "cannot be read")
            continue
        frames.update((module.name, module) for module in parse(text, relative, defines))
    return modules, {**{unit.name: unit for unit in units}, **frames}, warnings


def wrong_clock(project: ProjectInfo, projects: ProjectService) -> str | None:
    """What to say when the clock of the chip build is no pin of the design: the tools then time
    nothing, and say so only at the end of a build. None when it fits or cannot be known: a
    project whose timing file, pad plan or target names the clock, and a design without
    registers, which has no clock."""
    descriptor = project.descriptor
    design, asic = descriptor.get("design") or {}, descriptor.get("asic") or {}
    port = str((asic.get("clock") or {}).get("port") or "")
    if (not PIN_NAME.fullmatch(port) or asic.get("sdc") or descriptor.get("chip")
            or descriptor.get("target")):
        return None
    top = index_project(project, projects, "synthesis")[0].get(str(design.get("top")))
    if top is None or not top.ports or any(one.name == port for one in top.ports):
        return None
    root = Path(project.root)
    for relative in design.get("sources") or []:
        try:
            text = (root / relative).read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        if EDGE.search(strip_comments(text)):
            break
    else:
        return None
    pins = [one.name for one in top.ports if one.direction == "input" and not one.range]
    which = (f"Its inputs are {', '.join(pins[:-1])} and {pins[-1]}." if 1 < len(pins) < 9
             else f"Its only input is {pins[0]}." if len(pins) == 1 else "")
    return (f"The clock of the chip build is called {port}, but {top.name} has no pin with this "
            f"name. {which} Correct the name in Project settings, Digital ASIC build, clock, "
            "port.").replace("  ", " ")


def _macro_kind(name: str, macros: set[str]) -> str:
    if name in macros:
        return "macro"
    if re.match(r"(gf180mcu|sky130|sg13g2|sg13cmos5l|asap7)_", name):
        return "cell"
    return "missing"


def hierarchy(project: ProjectInfo, projects: ProjectService,
              view: str = "synthesis") -> dict[str, Any]:
    from nanomuckd.targets import wafer_space

    modules, frames, warnings = index_project(project, projects, view)
    known = {**frames, **modules}   # as in the checks, a model of a block wins over its frame
    design = project.descriptor.get("design") or {}
    test = _test_top(project.descriptor, view)
    core = design.get("top") or ""   # what the placements count from
    top = test or core
    macros: set[str] = set()
    placements: dict[str, dict] = {}
    block_places: dict[str, dict] = {}
    own_blocks: dict[str, set[str]] = {}   # cell -> its supply pins, which the build connects
    ws = wafer_space.target_of(project.descriptor)
    if ws:
        domain = wafer_space.DOMAINS.get(ws.get("domain", "5v"))
        if domain:
            macros.add(f"{domain.sram}__{wafer_space.SRAM_MACRO}")
        placements = {sram["instance"]: sram for sram in ws.get("srams") or []}
        # The project's own hard blocks: a cell of its own layout, placed like an SRAM.
        block_places = {block["instance"]: block for block in ws.get("blocks") or []
                        if isinstance(block, dict) and isinstance(block.get("instance"), str)
                        and isinstance(block.get("cell"), str)}
        own_blocks = {block["cell"]: set(block.get("power") or ("VDD", "VSS"))
                      for block in block_places.values()}
        macros |= set(own_blocks)
    macros |= set((project.descriptor.get("blocks") or {}).keys())
    count = 0

    def node(instance: str, module_name: str, path: str, parent_line: int | None,
             connections: dict[str, str], params: dict[str, str], generated: bool,
             stack: tuple[str, ...], chip: str = "") -> dict[str, Any]:
        nonlocal count
        count += 1
        module = known.get(module_name)
        entry: dict[str, Any] = {
            "instance": instance, "module": module_name, "path": path,
            "kind": module.kind if module and module_name not in own_blocks
            else _macro_kind(module_name, macros),
            "connections": connections, "params": params, "generated": generated,
            "instantiatedAt": parent_line, "children": [],
        }
        chip = chip or (path if module_name == core else "")
        relative = path[len(chip) + 1:] if chip else ""
        placed = placements.get(relative) or block_places.get(relative)
        if placed:
            entry["placement"] = {key: placed.get(key) for key in ("location", "orientation")}
        if module:
            entry.update(file=module.file, line=module.line,
                         ports=[port.__dict__ for port in module.ports])
            if module_name in stack:
                entry["kind"] = "recursive"
                return entry
            for child in module.instances:
                if count >= MAX_NODES:
                    entry["truncated"] = True
                    break
                names = [port.name for port in known[child.module].ports] \
                    if child.module in known else []
                links = dict(child.connections)
                for position, expression in enumerate(child.positional):
                    links[names[position] if position < len(names) else f"#{position}"] = expression
                entry["children"].append(node(child.name, child.module, f"{path}.{child.name}",
                                              child.line, links, child.params, child.generated,
                                              (*stack, module_name), chip))
        return entry

    tree = node(top, top, top, None, {}, {}, False, ()) if top in modules else None
    seen: set[str] = set()
    paths: dict[str, str] = {}
    sites: dict[str, tuple[str | None, int | None]] = {}   # instance -> where it is written

    def walk(entry: dict[str, Any], parent_file: str | None = None) -> None:
        seen.add(entry["module"])
        paths[entry["path"]] = entry["module"]
        sites[entry["path"]] = (parent_file, entry["instantiatedAt"])
        for child in entry["children"]:
            walk(child, entry.get("file"))
    if tree:
        walk(tree)
    missing = sorted({path for path, module in paths.items()
                      if module not in known and _macro_kind(module, macros) == "missing"})
    lost = {paths[path] for path in missing} | ({top} if top and tree is None else set())
    unlisted = unlisted_modules(project, projects, lost, view) if lost else {}
    elsewhere = _listed_elsewhere(project, lost - unlisted.keys(), view) if lost else {}

    def place(module: str, otherwise: str) -> str:
        files = unlisted.get(module)
        return f"is {where_unlisted(files) if files else elsewhere.get(module, otherwise)}"

    def use(module: str) -> dict[str, str]:
        """The file that one press can add, always for the design; with two of them the person
        chooses."""
        files = unlisted.get(module, [])
        return ({"useFile": files[0], "useFor": "design"} if len(files) == 1 else
                {"hint": "The design is built only from its sources. Move the module there: "
                         "Project settings, RTL inputs."} if module in elsewhere else {})

    no_top = "" if tree else (f"The top of the test {top} "
                              f"{place(top, 'not defined in the test files')}") if test else (
        f"The design top {top or '(unset)'} {place(top, 'not defined in the sources')}")
    if no_top:
        warnings.append(no_top)
    nowhere = "not defined in any source"
    issues = [f"{path}: module {paths[path]} {place(paths[path], nowhere)}" for path in missing]
    # The same findings with a location, for the Problems panel: (severity, message, file, line).
    problems: list[dict[str, Any]] = [
        {"severity": "error", "message": f"Module {paths[path]} {place(paths[path], nowhere)}",
         "instance": path, "file": sites[path][0], "line": sites[path][1], **use(paths[path])}
        for path in missing]
    # Input ports an instance leaves unconnected (outputs may be left open on purpose).
    unconnected: list[str] = []

    def inputs(entry: dict[str, Any]) -> None:
        for child in entry["children"]:
            links = child["connections"]
            if child["kind"] in {"module", "macro"} and "*" not in links:
                supply = own_blocks.get(child["module"], ())
                for port in child.get("ports", []):
                    if (port["direction"] == "input" and port["name"] not in links
                            and port["name"] not in supply):
                        unconnected.append(f"{child['path']}: input {port['name']} is not "
                                           "connected")
                        problems.append({"severity": "warning", "message":
                                         f"Input {port['name']} of {child['instance']} "
                                         f"({child['module']}) is not connected",
                                         "instance": child["path"], "file": entry.get("file"),
                                         "line": child["instantiatedAt"]})
            inputs(child)
    if tree:
        inputs(tree)
    issues += unconnected
    if ws and tree and view == "synthesis":   # macros exist only in the synthesis view
        sram_cell = next(iter(name for name in macros if name.endswith(wafer_space.SRAM_MACRO)), "")
        for relative in placements:
            module = paths.get(f"{top}.{relative}")
            if module is None:
                issues.append(f"target.srams {relative}: no such instance in {top}")
                problems.append({"severity": "error", "message": issues[-1], "target": True})
            elif module != sram_cell:
                issues.append(f"target.srams {relative}: the instance is {module}, not {sram_cell}")
                problems.append({"severity": "error", "message": issues[-1], "target": True})
        unplaced = sorted(path for path, module in paths.items()
                          if module == sram_cell and path.split(".", 1)[-1] not in placements)
        issues += [f"{path}: SRAM macro has no placement in target.srams" for path in unplaced]
        problems += [{"severity": "error", "message": f"SRAM macro {path} has no placement in "
                      "target.srams", "instance": path, "file": sites[path][0],
                      "line": sites[path][1], "target": True} for path in unplaced]
        for relative, block in block_places.items():
            module = paths.get(f"{top}.{relative}")
            if module is None:
                issues.append(f"target.blocks {relative}: no such instance in {top}")
                problems.append({"severity": "error", "message": issues[-1], "target": True})
            elif module != block["cell"]:
                issues.append(f"target.blocks {relative}: the instance is {module}, "
                              f"not {block['cell']}")
                problems.append({"severity": "error", "message": issues[-1], "target": True})
        unplaced = sorted(path for path, module in paths.items()
                          if module in own_blocks and path.split(".", 1)[-1] not in block_places)
        issues += [f"{path}: own block has no placement in target.blocks" for path in unplaced]
        problems += [{"severity": "error", "message": f"Own block {path} has no placement in "
                      "target.blocks", "instance": path, "file": sites[path][0],
                      "line": sites[path][1], "target": True} for path in unplaced]
    if test:   # what this test leaves out can still be in the chip, or be another test
        tests = set(map(posix_path, design.get("testbenches") or []))
        below = [core, *(name for name, module in modules.items()
                         if posix_path(module.file) in tests)]
        while below:
            if (name := below.pop()) in modules and name not in seen:
                seen.add(name)
                below += [instance.module for instance in modules[name].instances]
    unused = sorted(name for name in modules if name not in seen)
    problems += [{"severity": "info", "message": f"Module {name} is defined but never "
                  f"instantiated from {top}", "file": modules[name].file,
                  "line": modules[name].line} for name in unused if tree]
    problems += [{"severity": "warning", "message": warning,
                  **(use(top) if warning == no_top else {})} for warning in warnings]
    # Every module's definition, for editor navigation (go to definition, hover ports).
    definitions = {name: {"file": module.file, "line": module.line,
                          "ports": [port.__dict__ for port in module.ports]}
                   for name, module in known.items() if module.kind == "module"}
    return {"top": top, "view": view, "tree": tree, "modules": len(modules), "instances": count,
            "unused": unused, "issues": issues, "warnings": warnings, "problems": problems,
            "definitions": definitions}
