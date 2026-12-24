"""What a run asks for and the project does not have, told from the text before a tool starts.

A run begins with one module, and its code reads other files by a fixed name (`include, $readmemh,
$readmemb). A tool notices late that one of them is missing, and a simulator only warns about the
contents of a memory. ``before_start`` refuses such a run with the place and the way out, and
``open_points`` lists the same for Problems while nothing runs. ``project_modules`` is the choice
that the project settings offer.

Only what is certain stops a run: a name that a macro or the running code puts together is not
known, so nothing is said about it. A data file that is read under a condition is a warning.
"""

from __future__ import annotations

import hashlib
import json
import os
import posixpath
import re
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from pathlib import Path, PurePosixPath
from typing import Any

from nanomuckd import chip_size, timing_file
from nanomuckd.blocks import TOOL_DEFINES, block_sources, check_sources
from nanomuckd.design_hierarchy import (
    MAX_INCLUDES,
    MODULE,
    UNLISTED_BYTES,
    UNLISTED_FILES,
    Module,
    Token,
    WrongTop,
    _balanced,
    _which_define,
    below,
    choice,
    clock_point,
    in_two_files,
    index_project,
    modules_of,
    not_part,
    preprocess,
    strip_comments,
    tokenize,
    two_files_said,
    where_unlisted,
    wrong_top,
)
from nanomuckd.failures import Reason, sentence
from nanomuckd.hdl import (
    COMMENT,
    HDL_FILES,
    INCLUDE,
    NAMED_DATA,
    RUN_FILES,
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
# LibreLane 3.1 gives the library of the pads as PAD_<name>, and the frame of wafer.space its slot
# as SLOT_<name>. Which ones is not known here, so a part under them stops nothing.
TOLD_LATER = re.compile(r"^[ \t]*`(?:ifn?def|elsif)\s+(?:PAD|SLOT)_\w", re.M)
# The preprocessor of this check reads line by line: the second directive of a line is not seen.
SAME_LINE = re.compile(r"^[ \t]*\S[^\n]*`(?:ifn?def|elsif|else|endif)\b", re.M)
BEHIND = re.compile(rf"^[ \t]*`[^\n]*[{OFF}{ON}]", re.M)
ELSEWHERE = re.compile(r"[\\/]|[A-Za-z]:")   # a name that begins outside every project
OFFERED = 3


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
    data: list[Call] = field(default_factory=list)
    includes: list[Call] = field(default_factory=list)   # only those that are not there
    written: set[str] = field(default_factory=set)
    maybe: dict[str, set[int]] = field(default_factory=dict)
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
        vague = (SAME_LINE.search(bare) or BEHIND.search(text)
                 or tool == "chip" and TOLD_LATER.search(bare))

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

        if vague or HIDDEN_MODULE.search(bare):
            reading.unsure = True
        active = preprocess(text, defines, include, keep if tool in SKIPS else None)
        tokens = tokenize(active)
        units: list[Module] = []
        found = modules_of(tokens, relative, units)
        reading.modules.update((module.name, module) for module in found)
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


def _runs_in(reading: Reading, top: str) -> set[str]:
    """The modules that are there in every case when a run begins with ``top``."""
    reached, waiting = set(), [top]
    while waiting:
        name = waiting.pop()
        module = reading.modules.get(name)
        if module is None or name in reached:
            continue
        reached.add(name)
        waiting += [one.module for one in module.instances
                    if one.line not in reading.maybe.get(module.file, ())]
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
    has = where_modules(reading.modules.values()) or (
        f"There is no module in {_and(files)}." if files else "")
    hint, offer = top_offer(reading.modules.values(), reading.tests, at, top,
                            str((project.descriptor.get("design") or {}).get("top") or ""))
    return Finding(Reason(f"No file of {whose} has the module {top}. {has}".strip(),
                          hint=hint, action=section), offer)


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


def _quiet(project: ProjectInfo, projects: ProjectService, files: list[str], tool: str,
           top: str) -> bool:
    """Whether a quick look at the words shows that all is there. Taking a large design apart
    needs seconds, and nearly always nothing is wrong."""
    root = Path(project.root)
    texts, regions = {}, set()
    for name in {*files, *included_files(project, projects, files)}:
        try:
            text = projects._inside_root(  # noqa: SLF001
                project.root, name).read_text(encoding="utf-8", errors="replace")
        except (OSError, ProjectError):
            return False
        texts[name] = COMMENT.sub("", text)
        if tool in SKIPS and "translate_off" in text:
            regions.add(name)
    # Behind an `ifdef, in a region or in an included file, the module can be in a part that this
    # tool skips.
    if not any(top in MODULE.findall(texts[name]) and "`if" not in texts[name]
               and name not in regions for name in files):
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
    if _quiet(project, projects, files, tool, top):
        return []
    design = project.descriptor.get("design") or {}
    reading = read_files(project, projects, files,
                         {*(design.get("defines") or {}), *DEFINES[tool],
                          *(chip_defines(project) if tool == "chip" else ())}, tool)
    wrong = _missing_top(project, projects, reading, files, tool, at, top)
    return [*_missing_includes(project, projects, reading), *(
        [wrong] if wrong else _missing_data(project, projects, reading, files, tool, top)
        if data else [])]


def before_start(project: ProjectInfo, projects: ProjectService, files: Iterable[str], tool: str,
                 at: str, top: str, data: bool = True) -> Reason | None:
    """What keeps this run from a result, or None. A warning keeps it from nothing."""
    return next((one.reason for one in findings(project, projects, files, tool, at, top, data)
                 if one.reason.severity == "error"), None)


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
    asked: list[tuple[Iterable[str], str, str, str, bool]] = []

    def ask(tool: str, at: str, top: str, data: bool, testbenches: bool) -> None:
        try:
            asked.append((check_sources(project.root, descriptor, tool,
                                        testbenches=testbenches).files, tool, at, top, data))
        except (ProjectError, OSError):
            pass   # the run says it

    simulation = descriptor.get("simulation") or {}
    if design and simulation:
        ask("icarus" if simulation.get("engine") == "icarus" else "verilator", TEST,
            str(simulation.get("top") or ""), True, True)
    if formal := (descriptor.get("digitalVerification") or {}).get("formal"):
        asked.append((formal["sources"], "proof", PROOF, formal["top"], True))
    if design:
        ask("verilator", DESIGN, design["top"], False, False)
    if design and descriptor.get("asic"):
        asked.append(([*design["sources"], *block_sources(descriptor)], "chip", DESIGN,
                      design["top"], True))
    found: dict[str, dict[str, Any]] = {}
    for files, tool, at, top, data in asked:
        for one in findings(project, projects, files, tool, at, top, data):
            reason = one.reason
            # A file that several runs miss is said once, as the chip build needs it.
            found[f"{reason.file}:{reason.line}" if reason.file else reason.message] = {
                "severity": reason.severity, "message": reason.message, "file": reason.file,
                "line": reason.line, "hint": reason.hint, **one.offer,
                "action": reason.action or ("open.file" if reason.file else ""),
                **({"known": True} if at == DESIGN and not reason.file else {})}
    if design:
        modules = index_project(project, projects, "synthesis")[0]
        found |= {point["message"]: point for point in (
            _size_point(descriptor), _processes(descriptor),
            clock_point(project, projects, modules),
            port_timing.misfit(project, projects, modules)) if point}
    clocks = timing_file.open_point(project)
    return [*found.values(), *([clocks] if clocks else [])]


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


def _in_two_files(project: ProjectInfo, projects: ProjectService, kind: str,
                  tool: str = "") -> tuple[str, dict[str, list[str]]]:
    """The tool, and the modules this run uses that stand in two of its files with another text."""
    usual, files, top = _run_files(project, kind)
    tool = tool or usual
    defines = {*(project.descriptor["design"].get("defines") or {}), *DEFINES[tool],
               *(chip_defines(project) if tool == "chip" else ())}
    if not (found := in_two_files(project.root, files, defines)):
        return tool, {}
    used = below(read_files(project, projects, files, defines, tool).modules, top)
    return tool, {name: held for name, held in found.items() if name in used}


def remarks(project: ProjectInfo, projects: ProjectService, kind: str) -> list[dict[str, str]]:
    """What a run that begins now has to say with its result: the file that counted when a module
    stands in two, and the parts of the design that are not in it."""
    descriptor = project.descriptor
    if kind not in {"simulation", "rtl_lint", "asic_flow"} or not descriptor.get("design"):
        return []
    found = []
    try:
        tool, double = _in_two_files(project, projects, kind)
        if tool == "verilator":   # the other tools stop, and say it themselves
            found += [{"id": "double", "text": f"{two_files_said(name, files)} This run used "
                       f"{files[0]}."} for name, files in double.items()]
        if top := wrong_top(project, projects):
            left = top.left
            if kind == "simulation":
                left = sorted(set(left) - below(index_project(project, projects, "simulation")[0],
                                                descriptor["simulation"]["top"]))
            if left:
                found.append({"id": "top", "text": f"{not_part(left)} this."})
    except (ProjectError, OSError, ValueError, KeyError):
        pass   # the run says what is wrong with its files
    return found


def _newest(project: ProjectInfo, projects: ProjectService,
            owned: Callable[[], set[str]] | None) -> tuple[list[dict[str, Any]], str | None]:
    """The points of the results that belong to the files of now, and the timing row's."""
    from nanomuckd import timing_check
    from nanomuckd.jobs.manager import UNOWNED_STAGE
    from nanomuckd.overview import overview

    seen, points = overview(project, projects, owned=owned), []
    for kind, name, what in (("simulation", "test", "The newest simulation failed"),
                             ("rtl_lint", "lint", "The newest check of the code failed")):
        row = next((one for one in seen["results"] if one["kind"] == kind), {})
        if (row.get("state") == "failed" and row.get("status") != "cancelled"
                and row.get("stage") != UNOWNED_STAGE):
            points.append({"id": name, "message": f"{what}: {row['detail']}", "job": row["job"],
                           "hint": "Correct it first.", "action": "run.open"})
    timing = seen.get("timingCheck") or {}
    untimed = timing.get("untimed") if timing.get("state") != "stale" else None
    return points, untimed and f"{timing_check.LABEL}: {untimed}"


def _gates_point(project: ProjectInfo, projects: ProjectService) -> dict[str, Any] | None:
    """The gates of the newest synthesis of this very design, when they hardly fit."""
    from nanomuckd.freshness import changed_files
    from nanomuckd.guide import _jobs
    from nanomuckd.timing_check import steps_of

    descriptor = project.descriptor
    if chip_size.inside(descriptor) is None:
        return None
    asic, now = descriptor["asic"], projects.input_fingerprint(project)
    same = {"DESIGN_NAME": descriptor["design"]["top"], "PDK": asic["pdk"],
            "STD_CELL_LIBRARY": asic["scl"]}
    sources = set(map(posix_path, descriptor["design"]["sources"]))
    for job in _jobs(project):
        if job.get("kind") != "asic_flow" or sources & set(changed_files(job, now)):
            continue
        steps = steps_of(project.root, job)
        try:
            made = json.loads((steps / "resolved.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if any(made.get(key) != value for key, value in same.items()):
            continue
        if not (gates := chip_size.gates_of(steps)):
            continue
        if ((job.get("buildEvidence") or {}).get("accepted")
                and made.get("DIE_AREA") == asic["dieArea"]):
            return None   # it was built with this size
        fits = chip_size.fitting(descriptor, gates)
        said = chip_size.too_full(descriptor, gates)
        return {"id": "size", "message": said, "useSize": fits, "action": "settings.asic",
                "hint": f"Make it larger: {chip_size.WHERE}. {chip_size.said(*fits)} is enough "
                        "for the gates of this design."} if said else None
    return None


STOPS = "stops at this."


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


def start_question(project: ProjectInfo, projects: ProjectService, kind: str,
                   owned: Callable[[], set[str]] | None = None, tool: str = "",
                   simulate: bool = False) -> list[dict[str, Any]]:
    """What a person should know before this run, the most serious first; empty for a project in
    order. All of it is one question, and the run can start all the same. ``kind``: "simulation",
    "rtl_lint", "timing" (the check before the layout) or "asic_flow" (a whole chip). What no run
    can work with is refused before the question: a chip without room for a gate
    (``before_build``), a clock that is no input of the design (``design_hierarchy.wrong_clock``)
    and files that are not there (``before_start``). ``simulate``: the run simulates before it
    builds, so the points of the simulation are in the same list."""
    descriptor = project.descriptor
    if not descriptor.get("design"):
        return []
    points, untimed = [], None
    if kind == "asic_flow":
        points, untimed = _newest(project, projects, owned)
    used, double = _in_two_files(project, projects, kind, tool)
    ends = {"chip": f"The chip build {STOPS}", "icarus": f"Icarus Verilog {STOPS}"}
    points += [{"id": "double", "message": f"{two_files_said(name, files)} " + ends.get(
        used, f"This run takes the first one, {files[0]}."),
        "hint": "Which one counts? Take the other file out of the list in Project settings, RTL "
                "inputs. The file itself stays in the project.",
        "choose": choice(project.root, name, files), "action": "settings.design"}
        for name, files in double.items()]
    if simulate:   # a module that both find in two files is said once, as the build says it
        points += [one for one in start_question(project, projects, "simulation")
                   if one["choose"]["module"] not in double]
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
    clock = clock_point(project, projects, modules)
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
