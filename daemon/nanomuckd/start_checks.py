"""What a run asks for and the project does not have, told from the text before a tool starts.

A run begins with one module, which uses others, and its code reads other files by a fixed name
(`include, $readmemh, $readmemb). A tool notices late that one of them is missing, and a simulator
only warns about the contents of a memory. ``before_start`` refuses such a run with the place and
the way out, and ``open_points`` lists the same for Problems while nothing runs.
``project_modules`` is the choice that the project settings offer.

Only what is certain stops a run: a name that a macro or the running code puts together is not
known, so nothing is said about it. What is needed under a condition is a warning.
"""

from __future__ import annotations

import hashlib
import os
import posixpath
import re
from collections import Counter
from collections.abc import Callable, Iterable
from contextlib import suppress
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from functools import cache, lru_cache
from pathlib import Path, PurePosixPath
from typing import Any

from nanomuckd import chip_size, gate_room, module_parameters, project_tests, timing_file
from nanomuckd.blocks import TOOL_DEFINES, block_sources, check_sources
from nanomuckd.design_hierarchy import (
    MAX_INCLUDES,
    MODULE,
    OF_THIS_TEST,
    UNIT,
    UNLISTED_BYTES,
    UNLISTED_FILES,
    Instance,
    Module,
    Token,
    WrongTop,
    _balanced,
    _listed_elsewhere,
    _macro_kind,
    _split_commas,
    _which_define,
    below,
    choice,
    clock_point,
    design_needs,
    in_two_files,
    index_project,
    module_texts,
    modules_of,
    not_part,
    of_other_tests,
    preprocess,
    strip_comments,
    tokenize,
    two_files_said,
    units_of,
    unlisted_modules,
    where_unlisted,
    wrong_top,
)
from nanomuckd.failures import LANGUAGE_WORDS, Reason, sentence
from nanomuckd.hdl import (
    COMMENT,
    HDL_FILES,
    INCLUDE,
    NAMED_DATA,
    RUN_FILES,
    beside_folders,
    data_files,
    dependencies,
    include_target,
    included_files,
    is_written,
    plain_name,
    posix_path,
    run_places,
)
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.tool_words import MISSING, MISSING_HINT, declaration

DESIGN, TEST, PROOF = "design.top", "simulation.top", "digitalVerification.formal.top"
REFERENCE, CANDIDATE = (f"digitalVerification.equivalence.{key}Top"
                        for key in ("reference", "candidate"))
# Whose files are looked through, and who gets a file that holds the module.
WHOSE = {DESIGN: ("the design", "design"), TEST: ("the simulation", "test"),
         PROOF: ("the proof", "proof"), REFERENCE: ("the reference design", ""),
         CANDIDATE: ("the design that is compared", "")}
# "yosys", "proof" and "chip" are the same tool. A proof defines FORMAL in place of SYNTHESIS, and
# only the chip build reads a copy of the files.
DEFINES = {**TOOL_DEFINES, "proof": {"YOSYS", "FORMAL"}, "chip": TOOL_DEFINES["yosys"]}
SIMULATORS = {"verilator", "icarus"}
# A macro that writes modules, or a module whose name is one: its names are not in the text.
HIDDEN_MODULE = re.compile(r"`define(?:[^\n]*\\\r?\n)*[^\n]*\b(?:macro)?module\b"
                           r"|\b(?:macro)?module\s+(?:(?:automatic|static)\s+)?`")
# A file that the test makes itself is not missing before the test runs.
WRITES = re.compile(r'\$writemem[hb]\s*\(\s*"([^"\n]+)"'
                    r'|\$fopen\s*\(\s*"([^"\n]+)"\s*(?:\)|,\s*"[wa])')
# Yosys skips the text between two such comments. The comment has nothing else in it: with another
# word, with capitals or as "pragma translate_off" it is a common comment (measured with 0.62).
REGION = re.compile(r"[ \t]*(?:synopsys|synthesis)[ \t]*translate_(off|on)[ \t]*\r*")
WRITTEN = re.compile(r'"(?:\\.|[^"\\\n])*"|//[^\n]*|/\*.*?\*/', re.S)
SKIPS = {"chip", "yosys", "proof"}
OFF, ON = "\x01", "\x02"
SKIPPED = re.compile(f"{OFF}[^{ON}]*{ON}?")
# LibreLane 3.1 gives the library of the pads as PAD_<name>, and the frame of wafer.space its slot
# as SLOT_<name>. Which ones is not known here, so a part under them stops nothing.
TOLD_LATER = re.compile(r"^[ \t]*`(?:ifn?def|elsif)\s+(?:PAD|SLOT)_\w", re.M)
# What a tool can define by itself beside TOOL_DEFINES, and `undefineall, which takes names away.
OWN_NAMES = re.compile(r"^[ \t]*`(?:undefineall|(?:ifn?def|elsif)\s+(?:verilator3?"
                       r"|VERILATOR_TIMING|SYSTEMVERILOG|SV_COV_\w+|__VAMS_ENABLE__))\b", re.M)
# The names that belong to a tool, a process or a frame: nobody gives them in the settings.
FOREIGN = re.compile(r"__|(?:PDK|SCL|PAD|SLOT)_")
# A `define with its text. The lines behind its first one are no code of the place where it stands.
DEFINED = re.compile(r"^([ \t]*`define\s+\w+)((?:[^\n]*\\\r?\n)*[^\n]*)", re.M)
# The preprocessor of this check reads line by line: the second directive of a line is not seen.
SAME_LINE = re.compile(r"^[ \t]*\S[^\n]*`(?:ifn?def|elsif|else|endif)\b", re.M)
BEHIND = re.compile(rf"^[ \t]*`[^\n]*[{OFF}{ON}]", re.M)
# The lines that decide which modules a text has.
DIRECTIVE = re.compile(r"\s*`(ifdef|ifndef|elsif|else|endif|define|undef|include)\b\s*(\w*)")
DECIDES = re.compile(rf"\b(?:macro)?module\b|{DIRECTIVE.pattern}")
LABEL = re.compile(r"\s*:\s*[\w$]+$")   # the name behind an end
ELSEWHERE = re.compile(r"[\\/]|[A-Za-z]:")   # a name that begins outside every project
OFFERED = 3
SOMETIMES = " This part is built only in some cases, so the run starts all the same."
# A place that can be one of a module, for a quick look: "name part (", "name #(".
PLACED = re.compile(r"(?:^|[;)]|\bbegin(?:\s*:\s*\w+)?|\belse|\bgenerate)\s*([A-Za-z_][\w$]*)"
                    r"(?:\s*#\s*\(|\s+[A-Za-z_][\w$]*\s*[\[(])", re.M)
NEAR = 0.75   # of the letters, for "Did you mean"
# With one of these settings a build gets modules that no list of the project names.
OWN_MODELS = re.compile(r"MACROS$|^EXTRA_|^ADDITIONAL_|VERILOG")
# Parts of an FPGA (Lattice, Intel, AMD), which no list of a chip project can have.
FPGA_PART = re.compile(r"SB_[A-Z]|(?:EHXPLL|TRELLIS_|IBUF|OBUF|IOBUF|BUFG|MMCM|PLLE2|RAMB\d|DSP48)"
                       r"|altpll|altsyncram|altera_|cyclone", re.I)
# "1'bz": a pin that is let go, so that another one can set the wire.
LET_GO = re.compile(r"\d*\s*'[sS]?[bodhBODH]?[zZ][zZ_]*(?![\w?])")
# What can let a part of a wire go: a number with a z in it, written as ? too, or a macro. A decimal
# one has the z alone, so the ? of 2'd1?a:b is the one of a choice.
CAN_LET_GO = re.compile(r"'[sS]?(?:[bohBOH][\w?]*|[dD])?[zZ?]|`")


@dataclass(frozen=True)
class Call:
    """A file that the code asks for by a fixed name."""
    name: str
    file: str
    line: int
    module: str = ""
    certain: bool = True   # under no condition that the text shows


@dataclass
class Reading:
    """What the files of a run say, as its tool sees them."""
    modules: dict[str, Module] = field(default_factory=dict)
    others: set[str] = field(default_factory=set)     # programs, interfaces, unusual headers
    tests: set[str] = field(default_factory=set)      # modules that drive themselves
    twice: set[str] = field(default_factory=set)      # that use other modules in each text
    data: list[Call] = field(default_factory=list)
    includes: list[Call] = field(default_factory=list)   # only those that are not there
    written: set[str] = field(default_factory=set)
    maybe: dict[str, set[int]] = field(default_factory=dict)
    # What is defined where a file begins (line 0) and behind each `include that it reaches.
    names: dict[tuple[str, int], frozenset[str]] = field(default_factory=dict)
    unsure: bool = False   # a part of the text is not known


@dataclass(frozen=True)
class Finding:
    """``offer`` is what one press can do: ``useTop``, or ``useFile`` with ``useFor``."""
    reason: Reason
    offer: dict[str, Any]


# ----------------------------------------------------------------------------- reading the text


def _maybe(tokens: list[Token]) -> set[int]:
    """The lines with something that does not run in every case: below an if, a case or a loop, in
    a task or a function, or in a block that waits for its signals."""
    lines: set[int] = set()
    blocks: list[bool] = []
    waits, index = False, 0
    while index < len(tokens):
        word, line = tokens[index].text, tokens[index].line
        if waits or any(blocks):
            lines.add(line)
        if word in {"if", "for", "while", "repeat", "foreach"}:
            waits = True
            if index + 1 < len(tokens) and tokens[index + 1].text == "(":
                index = _balanced(tokens, index + 1)   # a for has semicolons in its brackets
                continue
        elif word == "else" or word.startswith("always") or word == "final":
            waits = True
        elif word in {"case", "casex", "casez", "function", "task"}:
            blocks.append(True)
            waits = False
        elif word in {"begin", "fork"}:
            blocks.append(waits)
            waits = False
        elif word in {"end", "endcase", "endfunction", "endtask", "join", "join_any", "join_none"}:
            if blocks:
                blocks.pop()
            waits = False
        elif word == ";":
            waits = False
        elif word == "endmodule":
            blocks, waits = [], False
        index += 1
    return lines


def _self_driven(tokens: list[Token], modules: Iterable[Module]) -> set[str]:
    """The modules without a port that start something themselves: tests."""
    inside: dict[str, set[str]] = {}
    name = ""
    for index, token in enumerate(tokens):
        if token.text in {"module", "macromodule"}:
            name = next((one.text for one in tokens[index + 1:index + 3]
                         if one.text not in {"automatic", "static"}), "")
            inside[name] = set()
        elif token.text == "endmodule":
            name = ""
        elif name:
            inside[name].add(token.text)
    return {module.name for module in modules if not module.ports
            and ("initial" in inside.get(module.name, ()) or module.instances)}


def _marked(text: str) -> str:
    """The text with OFF and ON in the place of the comments that begin and end a region."""
    def mark(found: re.Match) -> str:
        words = found.group()
        region = None if words[0] == '"' else REGION.fullmatch(
            words[2:] if words[1] == "/" else words[2:-2])
        return (OFF if region[1] == "off" else ON) if region else words

    return WRITTEN.sub(mark, text) if "translate_o" in text else text


def _without_macros(text: str) -> str:
    """The text without what its `define lines say, which can go on over many lines."""
    if not re.search(r"`define[^\n]*\\\r?\n", text):
        return text
    return DEFINED.sub(lambda one: one[1] + "\n" * one[2].count("\n"), strip_comments(text))


def _vague(bare: str, tool: str) -> bool:
    """Whether a text without its comments has conditions that are not known from here."""
    return bool(SAME_LINE.search(bare) or OWN_NAMES.search(bare)
                or tool == "chip" and TOLD_LATER.search(bare))


def _opens(text: str) -> bool:
    """Whether a macro of this text begins or ends a part that the code goes on with, for example
    an "if" without what belongs to it: then the text does not show what is built in every case."""
    for _, body in DEFINED.findall(text):
        tokens = tokenize(body)
        words = [token.text for token in tokens]
        last = max((at for at, word in enumerate(words) if word in {"if", "for"}), default=None)
        if (words[-1:] == ["else"] or words.count("begin") != words.count("end")
                or words.count("generate") != words.count("endgenerate")
                or sum(words.count(one) for one in ("case", "casex", "casez"))
                != words.count("endcase")
                or last is not None and words[last + 1:last + 2] == ["("]
                and _balanced(tokens, last + 1) >= len(tokens)):
            return True
    return False


def chip_defines(project: ProjectInfo) -> set[str]:
    """The names that LibreLane defines for Yosys beside those of the design (3.0.14 and 3.1.0rc1,
    scripts/pyosys/synthesize.py). The flow for ASAP7 has none of them."""
    asic = project.descriptor.get("asic") or {}
    if asic.get("flow") == "orfs":
        return set()
    given = (asic.get("overrides") or {}).get("VERILOG_DEFINES") or []
    given = given.split() if isinstance(given, str) else given
    return {"__librelane__", "__pnr__", *(str(one).partition("=")[0] for one in given),
            *(f"{kind}_{asic[key]}".replace("-", "_")
              for kind, key in (("PDK", "pdk"), ("SCL", "scl")) if asic.get(key))}


def read_files(project: ProjectInfo, projects: ProjectService, files: Iterable[str],
               defines: set[str], tool: str = "") -> Reading:
    """The files in their order, each include where it stands, as a compiler reads them."""
    root, reading, defines = Path(project.root), Reading(), set(defines)
    seen: dict[str, int] = {}
    skipped = False   # inside a region that Yosys leaves out; an include goes on with it
    # The chip build of LibreLane begins with Verilator, which looks for every included file.
    asic = project.descriptor.get("asic") or {}
    linted = (tool == "chip" and asic.get("flow") != "orfs"
              and (asic.get("overrides") or {}).get("RUN_LINTER", True))

    def keep(line: str) -> str:
        nonlocal skipped
        if not skipped and OFF not in line:
            return line.replace(ON, "")
        kept = []
        for part in re.split(f"([{OFF}{ON}])", line):
            if part in {OFF, ON}:
                skipped = part == OFF
            elif not skipped:
                kept.append(part)
        return "".join(kept)

    def read(relative: str, inside: tuple[str, ...]) -> None:
        try:
            text = projects._inside_root(project.root, relative).read_text(  # noqa: SLF001
                encoding="utf-8", errors="replace")
        except (OSError, ProjectError):
            reading.unsure = True   # the caller says which file is missing
            return
        seen[relative] = seen.get(relative, 0) + 1
        text = _marked(text) if tool in SKIPS else text
        # A comment behind a directive is gone with its line, so where its region begins is open.
        bare = COMMENT.sub("", text)
        vague = _vague(bare, tool) or BEHIND.search(text)
        reading.names.setdefault((relative, 0), frozenset(defines))

        def include(name: str | None, line: int) -> None:
            if name is None:
                reading.unsure = True
                return
            try:
                target = include_target(project, projects, relative, name)
            except (OSError, ProjectError):
                reading.unsure = True
                return
            if target is None:
                if not _in_folder(root, name) and (linted or not skipped):
                    reading.includes.append(Call(name, relative, line))
                reading.unsure = True
            elif target not in inside and len(inside) <= MAX_INCLUDES and seen.get(target, 0) < 2:
                read(target, (*inside, target))
                reading.names.setdefault((relative, line), frozenset(defines))

        if vague or HIDDEN_MODULE.search(bare) or "`define" in bare and _opens(bare):
            reading.unsure = True
        text = _without_macros(text)
        active = preprocess(text, defines, include, keep if tool in SKIPS else None)
        tokens = tokenize(active)
        units: list[Module] = []
        found = modules_of(tokens, relative, units)
        for module in found:
            before = reading.modules.get(module.name, module)
            if {one.module for one in before.instances} != {one.module for one in module.instances}:
                reading.twice.add(module.name)   # which text counts depends on the tool
            reading.modules[module.name] = module
        reading.others |= {unit.name for unit in units} | set(MODULE.findall(active))
        reading.tests |= _self_driven(tokens, found)
        maybe = reading.maybe[relative] = {
            *range(1, active.count("\n") + 2)} if vague else _maybe(tokens)
        for match in NAMED_DATA.finditer(active):
            line = active.count("\n", 0, match.start()) + 1
            owner = next((one.name for one in reversed(found) if one.line <= line), "")
            if match["memory"]:   # a test can ask by itself whether a file could be opened
                reading.data.append(Call(match["memory"], relative, line, owner,
                                         line not in maybe))
        reading.written |= {plain_name(one or two) for one, two in WRITES.findall(active)}

    for file in files:
        skipped = False
        read(posix_path(file), (posix_path(file),))
    return reading


def _in_folder(root: Path, name: str) -> bool:
    """Whether a tool finds this name from the project folder, where it starts."""
    target = Path(os.path.normpath(root / name))
    try:
        return root in target.parents and target.is_file()
    except (OSError, ValueError):
        return False


def _runs_in(reading: Reading, top: str, double: bool = False) -> set[str]:
    """The modules that are there in every case when a run begins with ``top``. ``double``: also
    what a module needs that stands twice, as its last text says it."""
    reached, waiting = set(), [top]
    while waiting:
        name = waiting.pop()
        module = reading.modules.get(name)
        if module is None or name in reached:
            continue
        reached.add(name)
        waiting += [one.module for one in module.instances if (double or name not in reading.twice)
                    and one.line not in reading.maybe.get(module.file, ())]
    return reached


# ------------------------------------------------------------------------- the module at the top


def _and(names: list[str], most: int = 4) -> str:
    shown = names[:most]
    if len(names) > most:
        return f"{', '.join(shown)} and {len(names) - most} more"
    return f"{', '.join(shown[:-1])} and {shown[-1]}" if len(shown) > 1 else "".join(shown)


def fitting(modules: Iterable[Module], tests: Iterable[str], at: str, wished: str,
            design_top: str = "") -> list[str]:
    """The modules that can stand at this place of the settings, the best one first: for a
    simulation the tests, for the design what no other module uses."""
    modules, tests = list(modules), set(tests)
    used = {one.module for module in modules for one in module.instances
            if one.module != module.name}
    roots = [module for module in modules if module.name not in used]
    if at == TEST:
        fits = [module for module in roots if module.name in tests] or [
            module for module in modules if module.name in tests]
    else:
        fits = ([module for module in roots if module.name not in tests and module.ports]
                or [module for module in modules if module.name not in tests and module.ports]
                or [module for module in roots if module.name not in tests])

    def order(module: Module) -> tuple:
        uses = any(one.module == design_top for one in module.instances)
        near = SequenceMatcher(None, wished.lower(), module.name.lower()).ratio()
        return (at != DESIGN and module.name != design_top and not uses, -near)

    return [module.name for module in sorted(fits, key=order)]


def where_modules(modules: Iterable[Module]) -> str:
    """Which modules the files have: "src/cpu.v has alu and cpu, tb/cpu_tb.sv has tb."."""
    held: dict[str, list[str]] = {}
    for module in modules:
        held.setdefault(module.file, []).append(module.name)
    said = [f"{file} has {_and(names)}" for file, names in list(held.items())[:OFFERED]]
    more = len(held) - len(said)
    return (f"{', '.join(said)}{f' and {more} more files have others' if more > 0 else ''}."
            if said else "")


def top_offer(modules: Iterable[Module], tests: Iterable[str], at: str, wished: str,
              design_top: str = "") -> tuple[str, dict[str, Any]]:
    """What to do about a wrong name at the top, in words and as the names that one press takes."""
    names = fitting(modules, tests, at, wished, design_top)[:OFFERED]
    if not names:
        return ("Write a test file, add it to the test benches and choose its module as the top of "
                "the simulation." if at == TEST else "Write the module, or add its file."), {}
    one = names[0] if len(names) == 1 else "one of them"
    return (f"Take {one} as the top module, or change the name in the file.",
            {"useTop": {"at": at, "names": names}})


def top_problem(modules: Iterable[Module], at: str, wished: str,
                design_top: str = "") -> dict[str, Any]:
    """The same as one problem of the index, which knows the modules but not their text."""
    modules = list(modules)
    if not modules:
        return {}
    tests = {module.name for module in modules if not module.ports and (
        module.instances or at == TEST)}
    hint, offer = top_offer(modules, tests, at, wished, design_top)
    return {"hint": f"{where_modules(modules)} {hint}", **offer}


def _missing_top(project: ProjectInfo, projects: ProjectService, reading: Reading,
                 files: list[str], tool: str, at: str, top: str) -> Finding | None:
    if reading.unsure or top in reading.modules or top in reading.others:
        return None
    whose, use_for = WHOSE[at]
    section = f"settings.{at.partition('.')[0]}"
    taken = {file.casefold() for file in files}
    view = "simulation" if tool in SIMULATORS else "synthesis"
    homes = _which_define(project, [top], [
        file.path for file in projects.list_files(project.root)
        if file.kind == "file" and file.path.lower().endswith((".v", ".sv"))
        and file.path.casefold() not in taken
        and not any(part.startswith(".") for part in file.path.split("/"))], view).get(top, [])
    if homes:
        named = ({*map(posix_path, (project.descriptor.get("design") or {}).get("sources") or [])}
                 if at == PROOF else set())
        if len(homes) == 1 and homes[0] in named:
            said = f"in {homes[0]}, which is not on the list of the proof"
        else:
            said = where_unlisted(homes)
        return Finding(Reason(
            f"The module {top} is {said}.", action=section,
            hint="Add it and run again." if len(homes) == 1 else "Add one of them, and run again."),
            {"useFile": homes[0], "useFor": use_for} if use_for and len(homes) == 1 else {})
    if other := of_other_tests(project, [top], view).get(top):
        return Finding(Reason(f"The module {top} is {other}.", action=section,
                              hint=OF_THIS_TEST), {})
    has = where_modules(reading.modules.values()) or (
        f"There is no module in {_and(files)}." if files else "")
    hint, offer = top_offer(reading.modules.values(), reading.tests, at, top,
                            str((project.descriptor.get("design") or {}).get("top") or ""))
    return Finding(Reason(f"No file of {whose} has the module {top}. {has}".strip(),
                          hint=hint, action=section), offer)


# ------------------------------------------------------------------- the modules that it uses


def near(name: str, names: Iterable[str]) -> str | None:
    """The one of these names that a person can have meant."""
    ranked = [(SequenceMatcher(None, name.lower(), one.lower()).ratio(), one)
              for one in names if one != name]
    best = max(ranked, default=(0.0, ""))
    return best[1] if best[0] >= NEAR else None


def above(modules: dict[str, Module], names: Iterable[str]) -> set[str]:
    """These modules and every one that places them, directly or further up: none of them can
    stand inside of one of these."""
    reached = set(names)
    while more := {module.name for module in modules.values() if module.name not in reached
                   and any(one.module in reached for one in module.instances)}:
        reached |= more
    return reached


def _brought(project: ProjectInfo) -> Callable[[str], bool]:
    """Whether the process kit or a block of the project has a module, which no listed file has."""
    own = (project.descriptor.get("target") or {}).get("blocks") or []
    blocks = {*(project.descriptor.get("blocks") or {}),
              *(str(one.get("cell")) for one in own if isinstance(one, dict))}
    # A name with $ is a cell of Yosys.
    return lambda name: _macro_kind(name, blocks) != "missing" or name.startswith(("$", "\\$"))


def _by_name(project: ProjectInfo, projects: ProjectService, files: list[str],
             tool: str) -> Callable[[str], Path | None]:
    """Verilator also looks for a file with the name of the module: where it starts, in the include
    folders, and in those that a run adds to them (beside_folders)."""
    if tool != "verilator":
        return lambda _module: None
    root = Path(project.root)
    folders = [root / folder for folder in (
        ".", *((project.descriptor.get("design") or {}).get("includeDirs") or []),
        *beside_folders(project, projects, files))]
    return lambda module: next((file for folder in folders for ending in ("", ".v", ".sv")
                                if (file := folder / f"{module}{ending}").is_file()), None)


def _not_met(lines: list[str], around: Iterable[int],
             names: Callable[[int], frozenset[str] | None]) -> list[int]:
    """Those of the conditions in the lines ``around`` that a run does not meet; ``lines`` end
    behind them. ``names``: what is defined where the text begins (0) and behind an `include. What
    stands inside of a condition is read as if that were met, so that the next one counts, too."""
    known, found = set(names(0) or ()), []
    open_: list[list[bool]] = []   # for each condition: is this branch met, and was one of them
    for number, line in enumerate(lines, 1):
        if not (word := DIRECTIVE.match(line)):
            continue
        what, name = word.groups()
        if what in {"ifdef", "ifndef"}:
            met = (name in known) == (what == "ifdef")
            open_.append([met, met])
        elif what in {"elsif", "else", "endif"}:
            _, taken = open_.pop() if open_ else (True, False)
            if what != "endif":
                met = not taken and (what == "else" or name in known)
                open_.append([met, taken or met])
        elif all(met for met, _ in open_):
            known = {*known, name} if what == "define" else known - {name} if what == "undef" \
                else set(names(number) or known)
        if number in around and not open_[-1][0]:
            found.append(number)
            open_[-1][0] = True
    return found


def _switches(project: ProjectInfo, names: list[str]) -> str:
    """How a person gives these names in the settings. The field is written as JSON, each name needs
    a value there, and without an entry there is only a box to tick, and then {}."""
    given = (project.descriptor.get("design") or {}).get("defines")
    new = ", ".join(f'"{name}": "1"' for name in names)
    return "in Project settings, RTL inputs, " + (
        f"tick Switches for `ifdef and write {{{new}}} in place of {{}}." if given is None else
        f"Switches for `ifdef, add a comma and {new} in front of the last }}." if given else
        f"Switches for `ifdef, write {{{new}}} in place of {{}}.")


def _hidden_by(text: str, at: int, names: Callable[[int], frozenset[str] | None],
               way: Callable[[list[str]], str]) -> str:
    """What stands around this place of a text and hides it in this run, and the ways out.
    ``way``: the one through the settings; empty when these names there do not bring it in."""
    before = text[:at]
    out = "Take it out of that part, or use it only in a part of the same kind."
    if before.rfind(OFF) > before.rfind(ON):
        return f"It stands between translate_off and translate_on, which a chip build skips. {out}"
    lines, line = text.split("\n"), before.count("\n")
    hides = [(number, lines[number - 1].split()[:2])
             for number in _not_met(lines[:line], _conditions(text)[line + 1], names)]
    if not hides:   # the file that includes this one hides it
        return out
    if any(words[0] not in {"`ifdef", "`ifndef"} for _, words in hides):
        return f"The `ifdef or `ifndef around it decides. {out}"
    each = [f"{' '.join(words)} in line {n}" for n, words in hides]
    lacks = list(dict.fromkeys(words[-1] for _, words in hides))
    given = all(words[0] == "`ifdef" for _, words in hides) and not any(
        FOREIGN.match(name) or name in set().union(*DEFINES.values()) for name in lacks
    ) and way(lacks)
    return f"It stands behind {_and(each)}. {out}" + (
        f" If every run should have this part: {given}" if given else "")


def _left_out(project: ProjectInfo, projects: ProjectService, reading: Reading, files: list[str],
              names: Iterable[str], tool: str) -> dict[str, tuple[str, str]]:
    """Those of these modules that have a text in a part that this run leaves out: the file, and
    what hides it there."""
    found: dict[str, tuple[str, str]] = {}

    @cache
    def short() -> dict[str, str]:   # the whole design, so only once and only when it is asked for
        return {name: _short(text) for name, text in (
            _texts(project, projects, files, tool) or {}).items()}

    @cache
    def brought(given: frozenset[str]) -> set[str]:   # a file can take a name away again
        return _surely_there(project, projects, files, short(),
                             {*_defines(project, tool), *given})

    def way(module: str, given: list[str]) -> str:
        return _switches(project, given) if module in brought(frozenset(given)) else ""

    for file in reading.maybe:
        try:
            text = projects._inside_root(project.root, file).read_text(  # noqa: SLF001
                encoding="utf-8", errors="replace")
        except (OSError, ProjectError):
            continue
        text = strip_comments(_marked(text) if tool in SKIPS else text)
        for one in MODULE.finditer(text):
            if one[1] in names and one[1] not in found:
                found[one[1]] = file, _hidden_by(
                    text, one.start(1), lambda line, file=file: reading.names.get((file, line)),
                    lambda given, module=one[1]: way(module, given))
    return found


def _doubt(reading: Reading, top: str) -> Callable[[str, Module, Instance], str]:
    """Why a run that begins with ``top`` perhaps does not need this part; empty when it does."""
    runs, double = _runs_in(reading, top), _runs_in(reading, top, double=True)

    def why(name: str, module: Module, one: Instance) -> str:
        if one.branch or one.line in reading.maybe.get(module.file, ()):
            return SOMETIMES
        if name in runs and name not in reading.twice:
            return ""
        twice = name if name in reading.twice else next(
            (other for other in sorted(reading.twice & double)
             if name in _runs_in(reading, other, double=True)), None)
        return (f" Another module, {twice}, stands twice, and it depends on it whether this one is "
                "needed, so the run starts all the same.") if twice else SOMETIMES

    return why


def _missing_modules(project: ProjectInfo, projects: ProjectService, reading: Reading,
                     files: list[str], tool: str, top: str) -> list[Finding]:
    """The modules that this run uses and that none of its files has, each once."""
    own = (project.descriptor.get("asic") or {}).get("overrides") or {}
    if reading.unsure or tool not in {*SIMULATORS, "chip"} or (
            tool == "chip" and any(map(OWN_MODELS.search, own))):
        return []
    brought = _brought(project)
    there = {name.lstrip("\\") for name in (*reading.modules, *reading.others, *LANGUAGE_WORDS)}
    why, used = _doubt(reading, top), below(reading.modules, top) | {top}
    lost: dict[str, tuple[Call, ...]] = {}
    doubts: dict[Call, str] = {}
    for name, module in reading.modules.items():
        for one in module.instances if name in used else ():
            if one.module.lstrip("\\") in there or brought(one.module):
                continue
            doubt = why(name, module, one)
            call = Call(one.module, module.file, one.line, name, not doubt)
            lost[one.module], doubts[call] = (*lost.get(one.module, ()), call), doubt
    if not lost:
        return []
    by_name = _by_name(project, projects, files, tool)
    for name in [*lost]:
        if name not in lost or not (file := by_name(name)):
            continue
        # Such a file can bring more modules, which are then there, too.
        text = file.read_text(encoding="utf-8", errors="replace")
        if INCLUDE.search(text) or HIDDEN_MODULE.search(text):
            return []
        for known in {name, *MODULE.findall(text)}:
            lost.pop(known, None)
    view = "simulation" if tool in SIMULATORS else "synthesis"
    unlisted = unlisted_modules(project, projects, lost, view)
    others = of_other_tests(project, lost.keys() - unlisted.keys(), view)
    elsewhere = _listed_elsewhere(project, lost.keys() - unlisted.keys(), view)
    left_out = _left_out(project, projects, reading, files, lost, tool) if lost else {}
    found = []
    for name, calls in lost.items():
        call = next((one for one in calls if one.certain), calls[0])
        homes, offer = unlisted.get(name, []), {}
        meant = near(name, reading.modules.keys() - reading.tests - above(
            reading.modules, {one.module for one in calls}))
        said = MISSING.format(name=name) + doubts[call]
        if name in left_out:
            file, hint = left_out[name]
            said += f" In {file} the module stands in a part that this run leaves out."
        elif homes:
            hint = f"It is {where_unlisted(homes)}. Add " + (
                "it and run again." if len(homes) == 1 else
                "one of them in Project settings, RTL inputs, Circuit files.")
            if len(homes) == 1:
                offer = {"useFile": homes[0], "useFor": "design" if design_needs(
                    project, projects, name) else "test"}
        elif name in others:
            hint = f"It is {others[name]}. {OF_THIS_TEST}"
        elif name in elsewhere:
            hint = (f"It is {elsewhere[name]}. This run is made only from the sources: put the "
                    "file there in Project settings, RTL inputs.")
        elif meant:
            hint = f"Did you mean {meant}? It stands in {reading.modules[meant].file}."
        elif FPGA_PART.match(name):
            hint = ("This looks like a part of an FPGA, which a chip does not have. Take the file "
                    "that uses it off the list, or write a module of your own in its place.")
        else:
            hint = MISSING_HINT
        found.append(Finding(Reason(said, call.file, call.line, hint=hint,
                                    severity="error" if call.certain else "warning"), offer))
    return sorted(found, key=lambda one: one.reason.severity)   # what stops the run first


def _read_back(project: ProjectInfo, modules: dict[str, Module]) -> list[dict[str, Any]]:
    """An output that its module lets go (z) and reads again: it wants to hear what another chip
    says on this wire, and an output hears only itself."""
    defines, found = set((project.descriptor.get("design") or {}).get("defines") or {}), []
    for file in dict.fromkeys(module.file for module in modules.values()):
        try:
            text = (Path(project.root) / file).read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        bodies = module_texts(text, defines) if LET_GO.search(text) else {}
        for module in modules.values() if bodies else ():
            body = bodies.get(module.name, "").partition(";")[2] if module.file == file else ""
            body = re.sub(r"\b(?:input|output|inout|wire|reg|logic|tri)\b[^;=]*;", "", body)
            for port in module.ports if LET_GO.search(body) else ():
                if port.direction != "output" or not re.fullmatch(r"\w+", port.name):
                    continue
                sets = re.compile(rf"(?<![\w.$]){port.name}\s*(?:\[[^\]]*\]\s*)?<?=(?!=)([^;]*);")
                given = sets.findall(body)
                rest = re.sub(rf"\.\w+\s*\(\s*{port.name}\s*\)", "", sets.sub(r"\1;", body))
                if any(map(LET_GO.search, given)) and re.search(
                        rf"(?<![\w.$']){port.name}(?![\w$])", rest):
                    found.append({
                        "severity": "warning", "message": f"{port.name} is an output, but "
                        f"{module.name} lets it go (z) and reads it again.", "file": file,
                        "line": declaration(text, port.name, module.line) or module.line,
                        "hint": "Declare it as inout. Then the module can read what another chip "
                                "puts on this wire.", "action": "open.file"})
    return found


# The words that open a part with names of its own, and those that close it.
PARTS = {"begin": 1, "fork": 1, "case": 1, "casex": 1, "casez": 1, "function": 1, "task": 1,
         "generate": 1, "end": -1, "join": -1, "join_any": -1, "join_none": -1, "endcase": -1,
         "endfunction": -1, "endtask": -1, "endgenerate": -1}
# Nets that are made for more than one value at the same time.
SHARED_NETS = {"tri", "tri0", "tri1", "triand", "trior", "trireg", "wand", "wor"}
# For a quick look: a module begins, or a whole name gets a value.
ASSIGNED = re.compile(r"\bmodule\b|\bassign\s+(?:#\s*[\w.]+\s+)?(\w+)\s*=")
GIVES = re.compile(r"([A-Za-z_]\w*) (?:\[ [^\]]*\] )?(?:< )?= (?!=)([^;]*);")


def _perhaps_twice(text: str) -> bool:
    seen: set[str] = set()
    for found in ASSIGNED.finditer(text):
        if not found[1]:
            seen.clear()
        elif found[1] in seen:
            return True
        else:
            seen.add(found[1])
    return False


def _conditions(text: str) -> list[tuple[int, ...]]:
    """For each line the `ifdef parts that it stands in, each by the number of its first line."""
    around: list[int] = []
    lines = [()]
    for number, line in enumerate(text.split("\n"), 1):
        word = re.match(r"\s*`(ifdef|ifndef|elsif|else|endif)\b", line)
        if word and word[1] not in {"ifdef", "ifndef"} and around:
            around.pop()
        if word and word[1] != "endif":
            around.append(number)
        lines.append(tuple(around))
    return lines


def _assigned_twice(text: str, defines: set[str],
                    pins: dict[str, set[str]]) -> list[tuple[str, str, list[int]]]:
    """The module, the name and the lines of each whole name that two "assign" of one module set in
    every case. ``pins``: the names at the pins of the parts that a module places. A name that one
    of the values lets go (z), or perhaps does, is a wire for several senders, and that is right."""
    text = _without_macros(strip_comments(text))
    tokens, conditions = tokenize(preprocess(text, defines)), _conditions(text)
    maybe, found, at = _maybe(tokens), [], 0
    while at < len(tokens):
        if tokens[at].text not in {"module", "macromodule"}:
            at += 1
            continue
        first, end = at, next((one for one in range(at, len(tokens))
                               if tokens[one].text == "endmodule"), len(tokens))
        words, at = [token.text for token in tokens[first:end]], end
        name = next((one for one in words[1:3] if one not in {"automatic", "static"}), "")
        said = " ".join(words).replace("' ", "'")   # 'z, which the reader takes apart
        shared, depth, given = set(), 0, {}
        for here, word in enumerate(words):
            depth = max(0, depth + PARTS.get(word, 0))
            if word in SHARED_NETS:
                shared |= set(words[here:next((one for one in range(here, len(words)) if words[
                    one] in {";", ")", "input", "output", "inout"}), len(words))])
            line = tokens[first + here].line
            if word != "assign" or depth or line in maybe or words[here - 1] not in {
                    ";", "end", "endgenerate", "endfunction", "endtask"} or (
                    conditions[line] != conditions[tokens[first].line]):
                continue
            part = tokens[first + here + 1:first + next(
                (one for one in range(here, len(words)) if words[one] == ";"), len(words))]
            if part and part[0].text == "#" and len(part) > 1:   # a delay
                part = part[_balanced(part, 1) if part[1].text == "(" else 2:]
            for one in _split_commas(part):
                if len(one) > 2 and one[0].kind == "id" and one[1].text == "=":
                    given.setdefault(one[0].text, []).append(
                        (one[0].line, [token.text for token in one[2:]]))
        shared |= {one[1] for one in GIVES.finditer(said) if CAN_LET_GO.search(one[2])}
        for one, values in given.items():
            used = {word for _, value in values for word in value}
            alone = {value[0] for _, value in values if len(value) == 1}
            if (len({" ".join(value) for _, value in values}) > 1 and one not in shared
                    and not used & shared and not alone & pins.get(name, set())):
                found.append((name, one, [line for line, _ in values]))
    return found


def _two_values(project: ProjectInfo, modules: dict[str, Module]) -> list[dict[str, Any]]:
    """A signal that two "assign" of one module set. No simulator says it."""
    defines, found = set((project.descriptor.get("design") or {}).get("defines") or {}), []
    for file in dict.fromkeys(module.file for module in modules.values()):
        try:
            text = (Path(project.root) / file).read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        if not _perhaps_twice(COMMENT.sub("", text)):
            continue
        pins = {module.name: {value for one in module.instances
                              for value in (*one.connections.values(), *one.positional)}
                for module in modules.values() if module.file == file}
        found += [{
            "severity": "warning", "file": file, "line": lines[-1], "action": "open.file",
            "message": f"{name} gets its value from {len(lines)} assign lines in {module}: lines "
                       f"{_and([*map(str, lines)])}. Where the values differ, {name} has no clear "
                       "value: Icarus shows x, and Verilator, which knows only 0 and 1, shows no "
                       "x.",
            "hint": f"Keep one of them. To choose between two values, write one line, for example "
                    f"assign {name} = choose ? a : b;"}
            for module, name, lines in _assigned_twice(text, defines, pins) if module in pins]
    return found


# --------------------------------------------------------------------- files that the code names


def _finder(project: ProjectInfo, projects: ProjectService, files: list[str],
            tool: str) -> Callable[[str, str], bool]:
    """Whether this tool finds a data file that a source names. True as well for what cannot be
    known from here: a place outside the project."""
    root = Path(project.root)
    if tool in SIMULATORS:
        places, _ = run_places(project, projects)
        start = root / ".wafersmith" / "runs" / "run"

        def simulated(name: str, _source: str) -> bool:
            name = plain_name(name)
            if places is None or name in places or ELSEWHERE.match(name):
                return True
            target = Path(os.path.normpath(start / name))
            return ".." in name.split("/") and (root not in target.parents or target.is_file())

        return simulated
    # The list of the settings can spell a name as "data\\rom.hex" or "./data/rom.hex".
    copied = {*map(posix_path, dependencies(project, projects, files)[0])} if tool == "chip" \
        else None

    def built(name: str, source: str) -> bool:
        name = plain_name(name)
        if ELSEWHERE.match(name):
            return True
        there = [posixpath.normpath(name),
                 posixpath.normpath(posixpath.join(posixpath.dirname(source), name))]
        # The chip build reads a copy, in a Linux folder that tells capitals apart.
        return any(_in_folder(root, file) and (copied is None or file in copied) for file in there)

    return built


def _data_words(project: ProjectInfo, projects: ProjectService, call: Call,
                tool: str) -> tuple[str, str | None]:
    from nanomuckd.interop import memory_file

    name = plain_name(call.name)
    if tool in SIMULATORS and RUN_FILES.match(name):
        return (f"A simulation does not get {name}: files with this ending belong to the run "
                "itself. Give it another one, for example .mem.", None)
    # The advice for a source of the chip has to help the chip build, too.
    descriptor = project.descriptor
    tests = map(posix_path, (descriptor.get("design") or {}).get("testbenches") or [])
    said = memory_file(project, projects, name, call.file, tool not in SIMULATORS
                       or bool(descriptor.get("asic")) and call.file not in tests)
    if said is None and any(is_written(file, name) for file in data_files(project)):
        return f"The data file {name} is on the project's list, but not in the folder.", None
    if said is None:   # two folders have a file for the same bare name
        same = [file.path for file in projects.list_files(project.root) if file.kind == "file"
                and PurePosixPath(file.path).name == PurePosixPath(name).name]
        return (f"Which file {name} means is not clear: {_and(same)}. Write each with its folder, "
                f'for example "{same[0]}".' if same else f"The data file {name} was not found.",
                None)
    words, listed = said
    if tool in {"proof", "yosys"}:
        words = words.replace("the chip build", "the proof" if tool == "proof" else "this check")
    return words, listed


def _missing_data(project: ProjectInfo, projects: ProjectService, reading: Reading,
                  files: list[str], tool: str, top: str) -> list[Finding]:
    finds, runs = _finder(project, projects, files, tool), _runs_in(reading, top)
    found = []
    for call in reading.data:
        if finds(call.name, call.file) or plain_name(call.name) in reading.written:
            continue
        said, listed = _data_words(project, projects, call, tool)
        # Yosys takes every module of a check apart, used or not; the chip build only used ones.
        certain = call.certain and (call.module in runs or tool in {"yosys", "proof"})
        if not certain:
            said += " This line runs only in some cases, so the run starts all the same."
        found.append(Finding(Reason(
            said, call.file, call.line, action="settings.design" if listed else None,
            hint="Add it and run again." if listed else
            "The plus button of the Explorer brings a file in. NanoMuck then finds it by itself."
            if "was not found" in said or "not in the folder" in said else None,
            severity="error" if certain else "warning"),
            {"useFile": listed, "useFor": "data"} if listed else {}))
    return found


def _missing_includes(project: ProjectInfo, projects: ProjectService,
                      reading: Reading) -> list[Finding]:
    found = []
    for call in reading.includes:
        end = f"/{call.name}"
        folders = sorted({file.path.removesuffix(end) for file in projects.list_files(project.root)
                          if file.kind == "file" and file.path.endswith(end)})
        said = f"{call.file} includes {call.name}, which was not found."
        if len(folders) == 1:
            found.append(Finding(Reason(
                f"{said} The project has {folders[0]}{end}, but {folders[0]} is not on the list of "
                "include folders.", call.file, call.line, hint="Add the folder and run again.",
                action="settings.design"), {"useFile": folders[0], "useFor": "headers"}))
        else:
            found.append(Finding(Reason(
                f"{said} The project has {_and([folder + end for folder in folders])}. Put the "
                "folder you mean on the list of include folders." if folders else
                f"{said} Put the file beside {call.file}.", call.file, call.line,
                action="settings.design" if folders else None,
                hint=None if folders else "The plus button of the Explorer brings a file in."), {}))
    return found


# ---------------------------------------------------------------------------------- the checks


def _in_order(project: ProjectInfo, projects: ProjectService, files: list[str],
              texts: dict[str, str], defines: set[str]) -> list[tuple[str, bool, str]]:
    """The texts as a tool reads them for these files, each include where it stands (read_files):
    the file, whether the list names it, and the lines that its conditions leave."""
    found, seen, defines = [], Counter(), set(defines)

    def read(name: str, inside: tuple[str, ...]) -> None:
        def include(wanted: str | None, _line: int) -> None:
            try:
                target = include_target(project, projects, name, wanted) if wanted else None
            except (OSError, ProjectError):
                return
            if target in texts and target not in inside and len(inside) <= MAX_INCLUDES \
                    and seen[target] < 2:
                read(target, (*inside, target))

        seen[name] += 1
        found.append((name, len(inside) == 1, preprocess(texts[name], defines, include)))

    for name in files:
        if name in texts:
            read(name, (name,))
    return found


def _short(text: str) -> str:
    """The lines of a text without comments that decide which modules it has. The other code of a
    large design needs seconds."""
    text = re.sub(r"\bmodule\s+", "module ", DEFINED.sub(r"\1", text))
    return "\n".join(line for line in text.split("\n")
                     if ("`" in line or "module" in line) and DECIDES.search(line))


def _surely_there(project: ProjectInfo, projects: ProjectService, files: list[str],
                  short: dict[str, str], defines: set[str]) -> set[str]:
    """The modules that a run with these files has. ``short``: their lines that decide it."""
    return {module for _, _, text in _in_order(project, projects, files, short, defines)
            for module in MODULE.findall(text)}


def _quiet(project: ProjectInfo, projects: ProjectService, files: list[str], tool: str,
           top: str, defines: set[str]) -> bool:
    """Whether a quick look at the words shows that all is there. Taking a large design apart
    needs seconds, and nearly always nothing is wrong."""
    root = Path(project.root)
    texts, regions = {}, {}
    for name in {*files, *included_files(project, projects, files)}:
        try:
            text = projects._inside_root(  # noqa: SLF001
                project.root, name).read_text(encoding="utf-8", errors="replace")
        except (OSError, ProjectError):
            return False
        texts[name] = COMMENT.sub("", text)
        if tool in SKIPS and "translate_off" in text:
            regions[name] = SKIPPED.sub("", COMMENT.sub("", _marked(text)))
    placed = {name for text in texts.values() for name in PLACED.findall(text)} - LANGUAGE_WORDS
    there = _surely_there(project, projects, files, {
        name: _short(text) for name, text in {**texts, **regions}.items()}, defines)
    if top not in there or tool in {*SIMULATORS, "chip"} and not all(map(
            _brought(project), placed - there)):
        return False
    named = [(name, data["memory"]) for name, text in texts.items()
             for data in NAMED_DATA.finditer(text) if data["memory"]]
    if named:
        finds = _finder(project, projects, files, tool)
        if not all(finds(data, name) for name, data in named):
            return False
    try:
        return all(include_target(project, projects, name, wanted) or _in_folder(root, wanted)
                   for name, text in texts.items() for wanted in INCLUDE.findall(text))
    except (OSError, ProjectError):
        return False


def findings(project: ProjectInfo, projects: ProjectService, files: Iterable[str], tool: str,
             at: str, top: str, data: bool = True) -> list[Finding]:
    """What is missing for a run of ``tool`` with these files that begins with ``top``, the name
    that stands in the settings at ``at``. ``data``: this run reads the contents of memories."""
    files = list(dict.fromkeys(map(posix_path, files)))
    defines = _defines(project, tool)
    if _quiet(project, projects, files, tool, top, defines):
        return []
    reading = read_files(project, projects, files, defines, tool)
    wrong = _missing_top(project, projects, reading, files, tool, at, top)
    return [*_missing_includes(project, projects, reading), *([wrong] if wrong else [
        *_missing_modules(project, projects, reading, files, tool, top),
        *(_missing_data(project, projects, reading, files, tool, top) if data else [])])]


def before_start(project: ProjectInfo, projects: ProjectService, files: Iterable[str], tool: str,
                 at: str, top: str, data: bool = True, values: bool = True) -> Reason | None:
    """What keeps this run from a result, or None. A warning keeps it from nothing. ``values``:
    the run is one of the design, so it needs the values of its parameters
    (module_parameters.refusal)."""
    return next((one.reason for one in findings(project, projects, files, tool, at, top, data)
                 if one.reason.severity == "error"), None) or (
        module_parameters.refusal(project, projects) if values and at in {DESIGN, TEST} else None)


def _size_point(descriptor: dict[str, Any]) -> dict[str, Any] | None:
    """A chip or a block that has no room for a single gate."""
    if not (said := chip_size.no_room(descriptor)):
        return None
    fits = chip_size.fitting(descriptor)
    if descriptor.get("block"):
        return {"severity": "error", "message": said, "action": "settings.blocks",
                "hint": f"Make it larger. {chip_size.BLOCK_WHERE}."}
    return {"severity": "error", "message": said, "action": "settings.asic", "useSize": fits,
            "hint": f"Make it larger: {chip_size.WHERE}. A small design fits on "
                    f"{chip_size.said(*fits)}."}


def before_build(project: ProjectInfo, projects: ProjectService,
                 layout: bool = True) -> str | None:
    """The same for the chip build, in words: it is refused before there is a run. ``layout``: the
    build goes on to where the size of the chip counts."""
    if layout and (size := _size_point(project.descriptor)):
        return f"{size['message']} {size['hint']}"
    design = project.descriptor["design"]
    wrong = before_start(project, projects, [*design["sources"],
                                             *block_sources(project.descriptor)],
                         "chip", DESIGN, design["top"])
    return " ".join(filter(None, (sentence(wrong), wrong.hint))) if wrong else None


def open_points(project: ProjectInfo, projects: ProjectService) -> list[dict[str, Any]]:
    """The same for every run that the project is set up for, for Problems. ``known`` marks a wrong
    top of the design: the index of the design says it too (design_hierarchy.hierarchy)."""
    from nanomuckd import port_timing  # it needs the adapters, too

    descriptor = project.descriptor
    design = descriptor.get("design") or {}
    asked: list[tuple[ProjectInfo, Iterable[str], str, str, str, bool, str]] = []

    def ask(tool: str, at: str, top: str, data: bool, testbenches: bool,
            seen: ProjectInfo = project, place: str = "") -> None:
        try:
            asked.append((seen, check_sources(
                project.root, seen.descriptor, tool, testbenches=testbenches).files, tool, at, top,
                data, place or at))
        except (ProjectError, OSError):
            pass   # the run says it

    for test in project_tests.tests_of(descriptor) if design else ():   # each with its own files
        ask("icarus" if test.settings.get("engine") == "icarus" else "verilator", TEST,
            str(test.settings.get("top") or ""), True, True, project_tests.view(project, test),
            project_tests.place(test))
    if formal := (descriptor.get("digitalVerification") or {}).get("formal"):
        asked.append((project, formal["sources"], "proof", PROOF, formal["top"], True, PROOF))
    if design:
        ask("verilator", DESIGN, design["top"], False, False)
    if design and descriptor.get("asic"):
        asked.append((project, [*design["sources"], *block_sources(descriptor)], "chip", DESIGN,
                      design["top"], True, DESIGN))
    found: dict[str, dict[str, Any]] = {}
    twice: dict[str, dict[str, Any]] = {}
    for seen, files, tool, at, top, data, place in asked:
        for one in _twice_points(seen, projects, files, tool):
            twice[repr(one["choose"])] = {
                "severity": "warning", "file": one["choose"]["files"][1],
                **{key: value for key, value in one.items() if key != "id"}}
        for one in findings(seen, projects, files, tool, at, top, data):
            reason = one.reason
            offer = one.offer | ({"useTop": {**one.offer["useTop"], "at": place}}
                                 if "useTop" in one.offer else {})
            # A file that several runs miss is said once, as the chip build needs it.
            found[f"{reason.file}:{reason.line}" if reason.file else reason.message] = {
                "severity": reason.severity, "message": reason.message, "file": reason.file,
                "line": reason.line, "hint": reason.hint, **offer,
                "action": reason.action or ("open.file" if reason.file else ""),
                **({"known": True} if at == DESIGN and not reason.file else {})}
    if design:
        modules = index_project(project, projects, "synthesis")[0]
        found |= {point["message"]: point for point in (
            _size_point(descriptor), _checked_size(project, projects), _processes(descriptor),
            _clock_point(project, projects, modules),
            port_timing.misfit(project, projects, modules)) if point}
        found |= {point["message"]: point for point in (*_read_back(project, modules),
                                                        *_two_values(project, modules))}
    if design and not any(row.get("known") for row in found.values()) and (
            refused := module_parameters.refusal(project, projects)):
        found[refused.message] = {"severity": refused.severity, "message": refused.message,
                                  "hint": refused.hint, "action": refused.action}
    clocks = timing_file.open_point(project)
    return [*found.values(), *twice.values(), *([clocks] if clocks else [])]


# ----------------------------------------------------------------- the question before a start


def _top_point(top: WrongTop) -> dict[str, Any]:
    return {"severity": "warning", "message": top.message, "file": top.file, "line": top.line,
            "useTop": top.use_top, "action": "settings.design"}


def _family(pdk: str) -> str:
    """The variants of one process (sky130A and sky130B) differ in options, not in the factory."""
    return re.sub(r"(?<=\d|u)[A-Z]$", "", pdk)


def _processes(descriptor: dict[str, Any]) -> dict[str, Any] | None:
    """The circuit and the chip build of one project are for two processes."""
    from nanomuckd import pdks

    analog = (descriptor.get("analog") or {}).get("pdk")
    chip = (descriptor.get("asic") or {}).get("pdk")
    if not analog or not chip or _family(analog) == _family(chip):
        return None
    first, second = ((pdks.NODES[one].title if one in pdks.NODES else one)
                     for one in (analog, chip))
    return {"severity": "warning", "message": f"The analog circuit uses {first}, the chip build "
            f"{second}. One chip has one process.", "action": "settings.asic",
            "hint": "Choose the same process in Project settings, Analog simulation and Digital "
                    "ASIC build.", "processes": {"analog": analog, "chip": chip}}


def _run_files(project: ProjectInfo, kind: str) -> tuple[str, list[str], str]:
    """The tool of a run, its files and the module it begins with."""
    descriptor, design = project.descriptor, project.descriptor["design"]
    if kind == "simulation":
        simulation = descriptor.get("simulation") or {}
        tool = "icarus" if simulation.get("engine") == "icarus" else "verilator"
        return tool, check_sources(project.root, descriptor, tool, testbenches=True).files, str(
            simulation.get("top") or "")
    if kind == "rtl_lint":
        return "verilator", check_sources(project.root, descriptor, "verilator").files, design[
            "top"]
    return "chip", [*design["sources"], *block_sources(descriptor)], design["top"]


def _defines(project: ProjectInfo, tool: str) -> set[str]:
    return {*((project.descriptor.get("design") or {}).get("defines") or {}), *DEFINES[tool],
            *(chip_defines(project) if tool == "chip" else ())}


@lru_cache(maxsize=2048)
def _unit_names(path: Path, _changed: int, _size: int) -> frozenset[tuple[str, str]]:
    """What this state of a file can have of UNIT, whatever its conditions say."""
    return frozenset((one[2], one[3]) for one in UNIT.finditer(strip_comments(
        path.read_text(encoding="utf-8", errors="replace"))) if one[2] and not one[1])


def _texts(project: ProjectInfo, projects: ProjectService, files: list[str],
           tool: str) -> dict[str, str] | None:
    """The files of a run and what they include, without comments and macros. None: a condition is
    not known from here."""
    texts: dict[str, str] = {}
    try:
        for name in {*files, *included_files(project, projects, files)}:
            text = projects._inside_root(project.root, name).read_text(  # noqa: SLF001
                encoding="utf-8", errors="replace")
            text = _marked(text) if tool in SKIPS else text
            bare = strip_comments(text)
            if _vague(bare, tool) or BEHIND.search(text) or HIDDEN_MODULE.search(bare) \
                    or re.search(r"`include\s*[`<]", bare):
                return None
            texts[name] = _without_macros(SKIPPED.sub("", bare))
    except (OSError, ProjectError):
        return None   # the run says which file is missing
    return texts


def _as_read(project: ProjectInfo, projects: ProjectService, files: list[str],
             tool: str) -> list[tuple[str, bool, str]]:
    """The whole texts of a run, see _in_order. Empty when a condition is not known from here."""
    return _in_order(project, projects, files, _texts(project, projects, files, tool) or {},
                     _defines(project, tool))


def _units_twice(project: ProjectInfo, projects: ProjectService, files: Iterable[str], tool: str,
                 ) -> tuple[dict[tuple[str, str], dict[str, str]], list[str]]:
    """The packages and interfaces, for Icarus Verilog the modules too, that two files of the list
    bring into this run, each with its files and their texts; and the other text of the run. What an
    `include brings does not count. Only what is certain."""
    files = [name for name in dict.fromkeys(map(posix_path, files))
             if PurePosixPath(name).suffix.lower() in HDL_FILES]
    held: Counter[tuple[str, str]] = Counter()
    for name in files:   # nearly always no name comes twice
        try:
            path = projects._inside_root(project.root, name)  # noqa: SLF001
            state = path.stat()
            held.update(_unit_names(path, state.st_mtime_ns, state.st_size))
        except (OSError, ProjectError):
            return {}, []
    several = {one for one, count in held.items()
               if count > 1 and (tool == "icarus" or one[0] != "module")}
    found: dict[tuple[str, str], dict[str, str]] = {}
    rest = []
    for name, listed, text in _as_read(project, projects, files, tool) if several else ():
        for kind, unit, words in units_of(text):
            if (kind, unit) in several and listed:
                found.setdefault((kind, unit), {}).setdefault(
                    name, " ".join(LABEL.sub("", words).split()))
                text = text.replace(words, "")
        rest.append(text)
    return {one: texts for one, texts in found.items() if len(texts) > 1}, rest


STOPS = "stops at this."


def _twice_points(project: ProjectInfo, projects: ProjectService, files: Iterable[str], tool: str,
                  told: Iterable[str] = ()) -> list[dict[str, Any]]:
    """What stands twice for this tool, without the modules in ``told``. Icarus Verilog stops at the
    second one whatever it says, and calls a package only a syntax error. The other tools take one
    of the two, which counts when the texts differ and the run uses it."""
    units, rest = _units_twice(project, projects, files, tool)
    points = []
    for (kind, name), texts in units.items():
        held, same = [*texts], len({*texts.values()}) == 1
        if (kind == "module" and name in told) if tool == "icarus" else (
                same or not any(re.search(rf"\b{re.escape(name)}\b", text) for text in rest)):
            continue
        differ = f"and the {'two' if len(held) == 2 else 'texts'} are different"
        points.append({
            "id": "double", "message": f"The {kind} {name} stands in {', '.join(held[:-1])} and "
            f"{held[-1]}, {'with the same text' if same else differ}. " + (
                f"Icarus Verilog {STOPS}" if tool == "icarus" else
                "It is not certain which one a run takes."),
            "hint": f"{'' if same else 'Which one is right? '}Take the other "
                    f"{'file' if len(held) == 2 else 'files'} out of the list in Project settings, "
                    "RTL inputs. The file itself stays in the project. If you need both, give one "
                    f"{kind} another name, there and where it is used.",
            "choose": choice(project, name, held, kind), "action": "settings.design"})
    return points


def _in_two_files(project: ProjectInfo, projects: ProjectService, kind: str,
                  tool: str = "") -> tuple[str, dict[str, list[str]]]:
    """The tool, and the modules this run uses that stand in two of its files with another text."""
    usual, files, top = _run_files(project, kind)
    tool = tool or usual
    defines = _defines(project, tool)
    found = in_two_files(project.root, files, defines)
    # That one does not know the names that an included file defines.
    if found and (texts := _as_read(project, projects, [*map(posix_path, files)], tool)):
        there = {(name, file) for file, _, text in texts for name in MODULE.findall(text)}
        found = {name: held for name, where in found.items()
                 if len(held := [file for file in where if (name, file) in there]) > 1}
    if not found:
        return tool, {}
    used = below(read_files(project, projects, files, defines, tool).modules, top)
    return tool, {name: held for name, held in found.items() if name in used}


def remarks(project: ProjectInfo, projects: ProjectService, kind: str) -> list[dict[str, str]]:
    """What a run that begins now has to say with its result: the file that counted when a module
    stands in two, the parts of the design that are not in it, and the values of its parameters. A
    clock check and a draft of the timing file (``kind``: "cdc", "constraints") say only those."""
    descriptor = project.descriptor
    if not descriptor.get("design"):
        return []
    with_values: list[dict[str, str]] = []
    with suppress(ProjectError, OSError, ValueError, KeyError):   # the run says what is wrong
        with_values = module_parameters.remarks(project, projects, kind)
    if kind not in {"simulation", "rtl_lint", "asic_flow"}:
        return with_values
    found = []
    try:
        tool, double = _in_two_files(project, projects, kind)
        if tool == "verilator":   # the other tools stop, and say it themselves
            found += [{"id": "double", "text": f"{two_files_said(name, files)} This run used "
                       f"{files[0]}."} for name, files in double.items()]
            found += [{"id": "double", "text": one["message"]} for one in _twice_points(
                project, projects, _run_files(project, kind)[1], tool)]
        if top := wrong_top(project, projects):
            left = top.left
            if kind == "simulation":
                left = sorted(set(left) - below(index_project(project, projects, "simulation")[0],
                                                descriptor["simulation"]["top"]))
            if left:
                found.append({"id": "top", "text": f"{not_part(left)} this."})
    except (ProjectError, OSError, ValueError, KeyError):
        pass   # the run says what is wrong with its files
    return found + with_values


READS_NUMBER = re.compile(r"""\$(?:value|test)\$plusargs\s*\(\s*"seed(?:=|")""")


def unread_number(project: ProjectInfo, projects: ProjectService) -> list[dict[str, str]]:
    """The remark of a run in Icarus that gets a random number, when no file of it can read one:
    Icarus gives $random the same values in every run. A file that cannot be read says nothing."""
    try:
        files = check_sources(project.root, project.descriptor, "icarus", testbenches=True).files
        texts = [strip_comments(projects._inside_root(project.root, name).read_text(
            encoding="utf-8", errors="replace"))
            for name in {*files, *included_files(project, projects, files)}]
    except (ProjectError, OSError, ValueError, KeyError):
        return []
    if any(map(READS_NUMBER.search, texts)):
        return []
    return [{"id": "seed", "text": "The test does not read +seed, so the random number changes "
                                   "nothing in Icarus."}]


def _newest(project: ProjectInfo, projects: ProjectService,
            owned: Callable[[], set[str]] | None,
            at_work: Callable[[], dict[str, Any] | None] | None = None,
            ) -> tuple[list[dict[str, Any]], str | None]:
    """The points of the results that belong to the files of now, and the timing row's."""
    from nanomuckd import timing_check
    from nanomuckd.jobs.manager import UNOWNED_STAGE
    from nanomuckd.overview import overview

    seen, points = overview(project, projects, owned=owned, at_work=at_work), []
    for kind, name, what in (("simulation", "test", "The newest simulation failed"),
                             ("rtl_lint", "lint", "The newest check of the code failed")):
        row = next((one for one in seen["results"] if one["kind"] == kind), {})
        if (row.get("state") == "failed" and row.get("status") != "cancelled"
                and row.get("stage") != UNOWNED_STAGE):
            said = row["detail"] if row.get("parts") else f"{what}: {row['detail']}"
            points.append({"id": name, "message": said, "job": row["job"],
                           "hint": "Correct it first.", "action": "run.open"})
    timing = seen.get("timingCheck") or {}
    untimed = timing.get("untimed") if timing.get("state") != "stale" else None
    return points, untimed and f"{timing_check.LABEL}: {untimed}"


def _gates_point(project: ProjectInfo, projects: ProjectService) -> dict[str, Any] | None:
    """What the gates of this very design say about the size of the chip (gate_room.py): they hardly
    fit, or most of the chip stays empty."""
    said = gate_room.advice(project, lambda: projects.input_fingerprint(project))
    return said and {"id": "size", "action": "settings.asic",
                     **{key: value for key, value in said.items() if key != "small"}}


def _checked_size(project: ProjectInfo, projects: ProjectService) -> dict[str, Any] | None:
    """The same for Problems, before a build finds it out."""
    said = gate_room.in_problems(project, lambda: projects.input_fingerprint(project))
    return said and {"severity": "warning", "action": "settings.asic",
                     **{key: value for key, value in said.items() if key != "small"}}


def _clock_point(project: ProjectInfo, projects: ProjectService,
                 modules: dict[str, Module]) -> dict[str, Any] | None:
    """The clock of the settings that is no pin, with the inputs to choose from: those that clock
    registers in the source, then those with the name of a clock, which can go through a gate or a
    macro first. When the source shows none, the other ones follow. A reset is never offered."""
    from nanomuckd import port_timing

    point = clock_point(project, projects, modules)
    if point:
        clocks = port_timing.clock_inputs(project, modules)
        others = [name for name in point["clockPort"]["inputs"]
                  if name not in clocks and not port_timing.is_reset(name)]
        likely = [name for name in others if port_timing.is_clock(name)]
        point["clockPort"]["inputs"] = [*clocks, *likely, *(
            [] if clocks else [name for name in others if name not in likely])]
    return point


def kept(project: ProjectInfo, point: dict[str, Any]) -> str | None:
    """What "Start all the same" answers for the next runs, too: a choice of the person, for as
    long as the words and the files in it are the same. None: asked before each run, because
    something is wrong that has to be corrected, or because the run stops at it anyway."""
    if point["id"] in {"top", "processes", "size"}:
        return point["message"]
    if point["id"] != "double" or point["message"].endswith(STOPS):
        return None
    digest = hashlib.sha256()
    for name in point["choose"]["files"]:
        try:
            digest.update((Path(project.root) / name).read_bytes())
        except OSError:
            return None
        digest.update(b"\0")
    return f"{point['message']} {digest.hexdigest()}"


def _of_all_tests(project: ProjectInfo, projects: ProjectService,
                  tool: str) -> list[dict[str, Any]]:
    """The points of every test, each with its own files. What two of them say about the same
    module is said once, as the one says it whose run stops at it."""
    found: dict[str, dict[str, Any]] = {}
    for test in project_tests.tests_of(project.descriptor):
        for one in start_question(project_tests.view(project, test), projects, "simulation",
                                  tool=tool):
            about = repr(one["choose"]) if "choose" in one else one["message"]
            if about not in found or one["message"].endswith(STOPS):
                found[about] = one
    return [*found.values()]


def start_question(project: ProjectInfo, projects: ProjectService, kind: str,
                   owned: Callable[[], set[str]] | None = None, tool: str = "",
                   simulate: bool = False,
                   at_work: Callable[[], dict[str, Any] | None] | None = None,
                   ) -> list[dict[str, Any]]:
    """What a person should know before this run, the most serious first; empty for a project in
    order. All of it is one question, and the run can start all the same. ``kind``: "simulation",
    "rtl_lint", "timing" (the check before the layout) or "asic_flow" (a whole chip). What no run
    can work with is refused before the question: a chip without room for a gate
    (``before_build``), a clock that is no input of the design (``design_hierarchy.wrong_clock``)
    and files that are not there (``before_start``). ``simulate``: the run simulates before it
    builds, so the points of the simulation are in the same list. ``at_work``: the tests that run
    now, as ``overview`` takes it."""
    descriptor = project.descriptor
    if not descriptor.get("design"):
        return []
    if kind == "simulation" and project_tests.several(descriptor):
        return _of_all_tests(project, projects, tool)
    points, untimed = [], None
    if kind == "asic_flow":
        points, untimed = _newest(project, projects, owned, at_work)
    used, double = _in_two_files(project, projects, kind, tool)
    ends = {"chip": f"The chip build {STOPS}", "icarus": f"Icarus Verilog {STOPS}"}
    points += [{"id": "double", "message": f"{two_files_said(name, files)} " + ends.get(
        used, f"This run takes the first one, {files[0]}."),
        "hint": "Which one counts? Take the other file out of the list in Project settings, RTL "
                "inputs. The file itself stays in the project.",
        "choose": choice(project, name, files), "action": "settings.design"}
        for name, files in double.items()]
    points += _twice_points(project, projects, _run_files(project, kind)[1], used, double)
    if simulate:   # what both find in two files is said once, as the build says it
        said = {one["choose"]["module"] for one in points if "choose" in one}
        points += [one for one in start_question(project, projects, "simulation")
                   if one["choose"]["module"] not in said]
    from nanomuckd import port_timing  # it needs the adapters, too

    if kind == "timing" and (gate := port_timing.wrong_gate(project)):
        points.append({"id": "timing", **gate})   # the check cannot read the file
    if kind != "asic_flow":
        return [{key: value for key, value in one.items() if key != "severity"} for one in points]

    modules = index_project(project, projects, "synthesis")[0]
    if top := wrong_top(project, projects, modules):
        points.append({"id": "top", **_top_point(top),
                       "hint": f"Take {top.real[0]} as the top if the chip has to have all of it."})
    if size := _gates_point(project, projects):
        points.append(size)
    if two := _processes(descriptor):
        points.append({"id": "processes", **two})
    if other := port_timing.misfit(project, projects, modules):
        points.append({"id": "timing", **other})
    elif untimed:
        points.append({"id": "timing", "message": untimed, "action": "tools.timing",
                       "hint": "The timing check says which ones. Correct it first."})
    clock = _clock_point(project, projects, modules)
    if clock and descriptor["asic"].get("sdc") and clock["clockPort"]["used"]:
        points.append({"id": "clock", **clock})
    return [{key: value for key, value in one.items() if value is not None and key != "severity"}
            for one in points]


def project_modules(project: ProjectInfo, projects: ProjectService) -> dict[str, Any]:
    """Every module in the Verilog files of the project, for the settings that name one: its file,
    whether it is a test, and whether another module of the design uses it. ``included`` are the
    files that another one brings in. ``complete`` is False when there can be more modules than
    these: a limit left files out, or a macro writes them."""
    design = project.descriptor.get("design") or {}
    given, root = set(design.get("defines") or {}), Path(project.root)
    names = [file.path for file in projects.list_files(project.root) if file.kind == "file"
             and PurePosixPath(file.path).suffix.lower() in HDL_FILES
             and not any(part.startswith(".") for part in file.path.split("/"))]
    complete, modules, tests = len(names) <= UNLISTED_FILES, {}, set()
    for name in names[:UNLISTED_FILES]:
        try:
            if (root / name).stat().st_size > UNLISTED_BYTES:
                complete = False
                continue
            text = (root / name).read_text(encoding="utf-8", errors="replace")
        except OSError:
            complete = False
            continue
        complete = complete and not HIDDEN_MODULE.search(COMMENT.sub("", text))
        # A module can stand in a part that only one of the tools sees.
        for tool in ("verilator", "yosys", "proof") if "`" in strip_comments(text) else ("yosys",):
            tokens = tokenize(preprocess(text, given | DEFINES[tool]))
            found = modules_of(tokens, name)
            tests |= {(name, one) for one in _self_driven(tokens, found)}
            for module in found:
                modules.setdefault((name, module.name), module)
    used = {one.module for (file, name), module in modules.items() for one in module.instances
            if one.module != name and (file, name) not in tests}
    return {"complete": complete, "included": sorted(included_files(project, projects, names)),
            "modules": [
        {"name": name, "file": file, "line": module.line, "test": (file, name) in tests,
         "ports": len(module.ports), "used": name in used}
        for (file, name), module in modules.items()]}
