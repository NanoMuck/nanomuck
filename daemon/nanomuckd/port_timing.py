"""The two tables of Project settings with one row for each port of the design.

"Times outside the chip" (``digitalVerification.constraints.ioDelays``) and "Clock of each input"
(``digitalVerification.cdc.inputDomains``) need the ports and the clocks of the top module. They
come from the source itself, without a tool: ``describe`` answers while a person types.

The first table does nothing by itself. A chip build reads the timing file that ``asic.sdc`` names
(adapters/librelane.py), so ``describe`` also says which times the build uses, and ``write`` makes
the table that file.
"""

from __future__ import annotations

import re
from collections.abc import Collection
from pathlib import Path
from typing import Any

from nanomuckd import timing_file
from nanomuckd.constraints import (
    IO_PERCENT,
    KITS,
    MORE_TCL,
    PLAIN_NAME,
    TimingText,
    port_names,
    timing_text,
)
from nanomuckd.design_hierarchy import Module, index_project, preprocess
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.targets import wafer_space
from nanomuckd.workspace_ops import WorkspaceOps

EVENTS = re.compile(r"@\s*\(([^()]*)\)")
EDGE = re.compile(r"\b(?:pos|neg)edge\s+([A-Za-z_]\w*)")
# What an always block with more than one edge asks first is its reset or set, not its clock.
ASKED_FIRST = re.compile(r"\s*(?:begin\b(?:\s*:\s*\w+)?\s*)?if\s*\(([^;]*?)\)")
STATEMENT = re.compile(r"\b(begin|end)\b(?:\s*:\s*\w+)?|;")
ELSE = re.compile(r"\s*else\b")
WORD = re.compile(r"[A-Za-z_]\w*")
# Names that people give these signals: arst_n, sys_rst, clr, set_n; clk_i, sysclk, wck.
RESET_LIKE = re.compile(r"reset|(?:^|[_\d])(?:[a-z]|sys|core)?(?:rst|clr|clear)"
                        r"|(?:^|_)a?set(?:_?n)?i?$")
CLOCK_LIKE = re.compile(r"cl(?:oc)?k|(?:^|_)[mrstw]?ck(?=$|[_\d])")
# What stands behind the word clock when the signal only switches or watches one: clk_en, clk_sel.
ABOUT_CLOCK = re.compile(r"(?:_|(?<=k))(?:en|ena|enable|gate|sel|select|req|ack|ok|good|valid|ready"
                         r"|lock|locked|stop|on|off)(?:_?[ni]){0,2}$")
SAME_NET = re.compile(r"\b(?:assign|wire|logic)\s+([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\s*;")
MAX_DEPTH = 40


# How a timing file begins that NanoMuck wrote (constraints.py and app/src/ide/projectStarter.ts).
OWN_FILE = re.compile(r"\s*# (?:Timing constraints(?: for [^\r\n]*)?\.\r?\n# Written by NanoMuck\b"
                      r"|Timing rules: what the circuit may expect from the world outside\.)")
WRITE_NEW = "Create timing constraints (SDC) from ports"   # the command, as the window calls it
DRIVING_CELL = re.compile(r"(?:^|(?<=[;{\[]))[ \t]*set_driving_cell\b", re.MULTILINE)
GATE = re.compile(r"""-(?:lib_)?cell\s+[{"]?([A-Za-z]\w*)[}"]?(?![\w$/*])""")


class FileInTheWay(ProjectError):
    """Another text stands in the timing file: only a person can say that it may go. ``fits``:
    whether it names the ports of the design, None when nobody can compare them."""

    def __init__(self, said: str, file: str = "", fits: bool | None = None) -> None:
        super().__init__(said)
        self.file, self.fits = file, fits


def _width(written: str) -> int | None:
    """How many wires a range of the source has, 16 for "[15:0]". None for "[WIDTH-1:0]"."""
    if not written:
        return 1
    ranges = re.findall(r"\[(\d+):(\d+)\]", written)
    if "".join(f"[{left}:{right}]" for left, right in ranges) != written:
        return None
    wires = 1
    for left, right in ranges:
        wires *= abs(int(left) - int(right)) + 1
    return wires


def _bodies(project: ProjectInfo, modules: dict[str, Module]) -> dict[str, str]:
    """The text of each module, without comments and without what an `ifdef leaves out."""
    defines = {*((project.descriptor.get("design") or {}).get("defines") or {}), "SYNTHESIS"}
    found: dict[str, str] = {}
    for file in dict.fromkeys(module.file for module in modules.values()):
        try:
            text = (Path(project.root) / file).read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        for part in re.split(r"\b(?:macro)?module\b", preprocess(text, set(defines)))[1:]:
            if name := re.match(r"\s*(?:(?:automatic|static)\s+)?([A-Za-z_]\w*)", part):
                found[name[1]] = part.split("endmodule")[0]
    return found


def is_reset(name: str) -> bool:
    """Whether the name says so. ``clk_rst_n`` is the reset of clk, and ``rst_clk`` is a clock."""
    said, clock, reset = name.lower(), -1, -1
    for found in CLOCK_LIKE.finditer(said):
        clock = found.start()
    for found in RESET_LIKE.finditer(said):
        reset = found.start()
    return reset > clock


def is_clock(name: str) -> bool:
    """Whether the name says so."""
    return bool(CLOCK_LIKE.search(name.lower())) and not (
        is_reset(name) or ABOUT_CLOCK.search(name.lower()))


def _block(body: str, at: int) -> str:
    """The statement of an always block that begins at ``at``."""
    depth = 0
    for one in STATEMENT.finditer(body, at):
        depth += {"begin": 1, "end": -1}.get(one[1] or "", 0)
        if depth <= 0 and not ELSE.match(body, one.end()):
            return body[at:one.end()]
    return body[at:]


def _clock_edge(body: str, events: re.Match[str]) -> str | None:
    """The clock of an always block. Beside it can stand edges of a reset or a set: the block asks
    for these first or reads them somewhere, and it never reads its clock."""
    edges = list(dict.fromkeys(EDGE.findall(events[1])))
    if len(edges) > 1:
        asked = ASKED_FIRST.match(body, events.end())
        for others in (set(WORD.findall(asked[1])) if asked else set(),
                       set(WORD.findall(_block(body, events.end()))),
                       set(filter(is_reset, edges))):
            edges = [edge for edge in edges if edge not in others] or edges
        edges.sort(key=lambda edge: not is_clock(edge))
    return edges[0] if edges else None


def _clocks(name: str, modules: dict[str, Module], bodies: dict[str, str],
            known: dict[str, set[str]], depth: int = 0) -> set[str]:
    """The ports of a module that make registers in it, or in a module below it, work."""
    if name in known or name not in modules or depth > MAX_DEPTH:
        return known.get(name, set())
    known[name] = set()   # a module that contains itself ends here
    body = bodies.get(name, "")
    nets: set[str] = set()
    for events in EVENTS.finditer(body):
        if edge := _clock_edge(body, events):
            nets.add(edge)
    for instance in modules[name].instances:
        below = _clocks(instance.module, modules, bodies, known, depth + 1)
        ports = [port.name for port in modules[instance.module].ports] \
            if instance.module in modules else []
        links = {**dict(zip(ports, instance.positional, strict=False)), **instance.connections}
        nets.update(links.get(port, port if "*" in links else "") for port in below)
    same = dict(SAME_NET.findall(body))
    for net in list(nets):
        for _ in range(MAX_DEPTH):
            if net not in same:
                break
            net = same[net]
        nets.add(net)
    known[name] = nets & {port.name for port in modules[name].ports
                          if port.direction == "input" and not port.range}
    return known[name]


def clock_inputs(project: ProjectInfo, modules: dict[str, Module]) -> list[str]:
    """The inputs of the top module that clock registers, as far as the source shows it. The clock
    of the settings is no proof, because it can be a wrong one, and a reset is never a clock."""
    top = modules.get(str((project.descriptor.get("design") or {}).get("top") or ""))
    if top is None:
        return []
    found = _clocks(top.name, modules, _bodies(project, modules), {})
    return [port.name for port in top.ports if port.name in found and not is_reset(port.name)]


def _listed(names: list[str]) -> str:
    return ", ".join(names[:-1]) + f" and {names[-1]}" if len(names) > 1 else "".join(names)


def _read(project: ProjectInfo, projects: ProjectService) -> dict[str, Any]:
    """The ports of the top module, its clocks, and why they are not known."""
    descriptor = project.descriptor
    top = str((descriptor.get("design") or {}).get("top") or "")
    answer: dict[str, Any] = {"top": top, "ports": [], "clocks": [], "unread": None}
    if not top:
        return answer | {"unread": "The project has no digital design, so there are no ports."}
    modules = index_project(project, projects, "synthesis")[0]
    module = modules.get(top)
    if module is None:
        return answer | {"unread": f"The module {top} was not found in the circuit files, so its "
                                   "ports are not known here."}
    ports = [port for port in module.ports if port.direction and "." not in port.range]
    if not ports:
        return answer | {"unread": f"NanoMuck could not read the ports of {top}."}
    names = {port.name for port in ports if port.direction == "input"}
    found = clock_inputs(project, modules)
    clock = ((descriptor.get("asic") or {}).get("clock") or {}).get("port")
    return answer | {
        "ports": [{"name": port.name, "direction": port.direction, "range": port.range,
                   "width": _width(port.range)} for port in ports],
        # The clock of the settings first: the times count from its edges.
        "clocks": [*([clock] if clock in names else []),
                   *(name for name in found if name != clock)]}


def more_clocks(project: ProjectInfo, projects: ProjectService) -> list[str]:
    """The inputs that clock registers beside the clock of the settings."""
    clock = ((project.descriptor.get("asic") or {}).get("clock") or {}).get("port")
    return [name for name in _read(project, projects)["clocks"] if name != clock]


def _text(project: ProjectInfo, read: dict[str, Any]) -> TimingText:
    descriptor = project.descriptor
    asic = descriptor.get("asic") or {}
    ports = {port["name"]: {"direction": port["direction"], "width": port["width"] or 1}
             for port in read["ports"]}
    return timing_text(read["top"], ports, asic.get("clock"),
                       (descriptor.get("digitalVerification") or {}).get("constraints"),
                       read["clocks"], pdk=asic.get("pdk"), scl=asic.get("scl"),
                       overrides=asic.get("overrides"))


def _content(project: ProjectInfo, projects: ProjectService, relative: str) -> str | None:
    """What stands in the file, with the line ends of the generated text. None: it is not there."""
    try:
        return projects._inside_root(project.root, relative).read_text(  # noqa: SLF001
            encoding="utf-8", errors="replace")
    except OSError:
        return None


def _build(project: ProjectInfo, projects: ProjectService, read: dict[str, Any],
           made: TimingText, saved: ProjectInfo) -> dict[str, Any]:
    """Which times the chip build uses, as adapters/librelane.py and adapters/orfs.py choose them.

    ``file``: where ``write`` puts the table, None when that would not help. ``asks``: something
    else stands there that a person wrote or changed."""
    descriptor = project.descriptor
    asic = descriptor.get("asic") or {}
    answer = {"uses": "none", "file": None, "asks": False}
    if not asic:
        return answer | {"text": "The project has no chip build. The table counts only for Draft "
                                 "constraints."}
    if asic.get("flow") == "orfs":
        return answer | {"text": "The build for ASAP7 does not use this table. It gives every port "
                                 f"{IO_PERCENT} % of the clock period."}
    if wafer_space.target_of(descriptor):
        return answer | {"text": "The chip build does not use this table: the frame of "
                                 "wafer.space brings the timing file of the whole chip."}
    if "chip" in descriptor:
        return answer | {"text": "The chip build does not use this table: a chip with pads has "
                                 "pins of its own. Their times come from Chip & pads, or from "
                                 "a timing file with the names of these pins."}
    named = asic.get("sdc")
    file = named or f"constraints/{read['top']}.sdc"
    there = _content(project, projects, file)
    same = there is not None and there == made.text
    # The text of the saved settings is nobody's own work: it can go without a question.
    asks = there is not None and not same and there != _text(saved, _read(saved, projects)).text
    if named and same:
        return answer | {"uses": "table", "file": file,
                         "text": f"The chip build uses these times. They are in {file}."}
    if named and there is not None:
        return answer | {"uses": "file", "file": file, "asks": asks,
                         "text": f"The chip build uses the file {file}, not this table. The file "
                                 "is different from the text here."}
    if named:
        return answer | {"uses": "file", "file": file,
                         "text": f"The chip build looks for the file {file}, and it is not there."}
    percent = (asic.get("overrides") or {}).get("IO_DELAY_CONSTRAINT", IO_PERCENT)
    return answer | {"uses": "usual", "file": file, "asks": asks,
                     "text": "The chip build does not use this table yet. Without a timing file "
                             f"it gives every port {percent} % of the clock period."}


def _held(read: dict[str, Any], made: TimingText) -> str | None:
    """Why the table cannot be the timing file of a build yet."""
    if read["unread"]:
        return read["unread"]
    if made.clock:
        return ("The clock is not right yet. Choose the clock input and its period in Digital "
                "ASIC build.")
    if missing := [name for name in made.without if PLAIN_NAME.fullmatch(name)]:
        few = missing[:4]
        more = len(missing) - len(few)
        return (f"Give {_listed(few) if not more else ', '.join(few) + f' and {more} more'} times "
                "first. A build is not accepted while a port has none.")
    return None


def describe(project: ProjectInfo, projects: ProjectService,
             descriptor: dict[str, Any] | None = None) -> dict[str, Any]:
    """What the two tables show. ``descriptor``: the settings as they stand in the window. While
    they have a mistake the saved ones give the ports, and there is no text."""
    view, wrong = project, None
    if descriptor is not None:
        try:
            projects._validate(descriptor)  # noqa: SLF001 - a check without saving
            view = project.model_copy(update={"descriptor": descriptor})
        except ProjectError as error:
            wrong = str(error)
    read = _read(view, projects)
    if wrong:
        return read | {"sdc": None, "held": None, "notes": [], "build": None, "wrong": wrong}
    made = _text(view, read)
    notes = []
    if more := read["clocks"][1:]:
        notes.append(f"{_listed(more)} {'is a clock' if len(more) == 1 else 'are clocks'} too. "
                     "The settings have a period for one clock only: write the create_clock "
                     f"{'line' if len(more) == 1 else 'lines'} by hand into the timing file.")
    if by_hand := [*made.both_ways,
                   *(name for name in made.without if not PLAIN_NAME.fullmatch(name))]:
        notes.append(f"The table has no times for {_listed(by_hand)}. Write them by hand into the "
                     "timing file.")
    return read | {"sdc": None if read["unread"] or made.clock else made.text,
                   "held": _held(read, made), "notes": notes, "wrong": None,
                   "build": _build(view, projects, read, made, project)}


def write(project: ProjectInfo, projects: ProjectService, workspace: WorkspaceOps,
          expected: dict[str, Any], descriptor: dict[str, Any],
          replace: bool = False) -> dict[str, Any]:
    """Makes the table the timing file of the chip build: writes the file, and saves the settings
    of the window with its name. Both happen or neither. A file that is not NanoMuck's own text
    goes to the trash of the project, and only with ``replace``."""
    projects._validate(descriptor)  # noqa: SLF001
    view = project.model_copy(update={"descriptor": descriptor})
    read = _read(view, projects)
    made = _text(view, read)
    if held := _held(read, made):
        raise ProjectError(held)
    build = _build(view, projects, read, made, project)
    file = build["file"]
    if file is None:
        raise ProjectError(build["text"])
    if build["asks"] and not replace:
        raise FileInTheWay(f"{file} is there already with another text.")
    target = projects._inside_root(project.root, file)  # noqa: SLF001
    before = target.read_bytes() if target.is_file() else None
    trashed = workspace.trash(project.root, file, project.descriptorPath)["trashed"] \
        if build["asks"] else None
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        projects._atomic_write(target, made.text)  # noqa: SLF001
        saved = projects.save_settings(project.descriptorPath, expected, {
            **descriptor, "asic": {**descriptor["asic"], "sdc": file}})
    except (ProjectError, OSError):
        target.unlink(missing_ok=True)
        if trashed:
            workspace.restore(project.root, trashed)
        elif before is not None:
            target.write_bytes(before)
        raise
    return {"path": file, "project": saved.model_dump(), "trashed": trashed}


def _strangers(text: str, ports: Collection[str]) -> str:
    """What a timing file names that is no port of the design, in words. Empty when all fit, and
    also when nobody can say it: a file with variables or patterns, or with ``-quiet``, which
    allows a name to be missing."""
    names = sorted((port_names(text) or set()) - set(ports)) if "-quiet" not in text else []
    if not names:
        return ""
    more = f"{', '.join(names[:4])} and {len(names) - 4} more" if len(names) > 4 else _listed(names)
    return f"it names {more}, and {{top}} has no such port{'s' * (len(names) > 1)}."


def _foreign_gate(text: str, asic: dict[str, Any]) -> tuple[str, int] | None:
    """The gate of another process that a timing file names for its inputs, in words, and its line.
    The timing check and the build stop at it. Only a gate that a library of the other kits is sure
    to have made counts, and only outside of an ``if``."""
    from nanomuckd import pdks

    pdk, scl = str(asic.get("pdk") or ""), str(asic.get("scl") or "")
    code = timing_file.code_of(text)
    # sky130_fd_sc_hd__inv_2, but sg13g2_buf_4 of the library sg13g2_stdcell
    begins = {name.removesuffix("_stdcell") + ("_" if name.endswith("_stdcell") else "__"):
              (node, name) for node in pdks.NODES.values() for name in node.scls}
    if MORE_TCL.search(code) or not any(name == scl for _node, name in begins.values()):
        return None
    for match in DRIVING_CELL.finditer(code):
        named = GATE.search(code, match.end(), timing_file.command_end(code, match.end()))
        node, name = next((held for start, held in begins.items()
                           if named and named[1].startswith(start)), (None, scl))
        if node is None or name == scl:
            continue
        titles = (name, scl) if node.id == pdk else (
            node.title, pdks.NODES[pdk].title if pdk in pdks.NODES else pdk)
        return (f"it names {named[1]}, a gate of {titles[0]}, and the chip uses {titles[1]}.",
                text.count("\n", 0, named.start(1)) + 1)
    return None


def wrong_gate(project: ProjectInfo) -> dict[str, Any] | None:
    """For Problems and before a start: the process was changed, and the timing file still names a
    gate of the old one."""
    descriptor = project.descriptor
    asic, text = descriptor.get("asic") or {}, timing_file.read(project)
    if not asic.get("sdc") or text is None or not timing_file.counts(descriptor, text) or not (
            found := _foreign_gate(text, asic)):
        return None
    kit = KITS.get((asic.get("pdk") or "", asic.get("scl") or ""))
    by_hand = "a gate of this process into the line" + (
        f", for example {kit.driver[0]} with the pin {kit.driver[1]}." if kit else ".")
    pads = "chip" in descriptor   # the command writes a file for the ports, not for the pads
    return {"severity": "error", "message": f"{asic['sdc']} does not fit this chip: {found[0]}",
            "file": asic["sdc"], "line": found[1], "action": "open.file",
            "hint": f"Write {by_hand}" if pads else f"Search for {WRITE_NEW}: it writes a new one, "
            f"and the old one goes to the trash of the project. Or write {by_hand}",
            **({} if pads else {"newTiming": True})}


def misfit(project: ProjectInfo, projects: ProjectService,
           modules: dict[str, Module] | None = None) -> dict[str, Any] | None:
    """For Problems: the timing file of the build names ports that the design does not have, or a
    gate that the process does not have. It was
    made for another design, or for the starting project, and leaves this one without a clock or
    without times. ``modules``: the index of the build, when the caller has it."""
    descriptor = project.descriptor
    file, text = (descriptor.get("asic") or {}).get("sdc"), timing_file.read(project)
    if not file or text is None or "chip" in descriptor or not timing_file.counts(descriptor, text):
        return wrong_gate(project)   # the pins of a chip with pads have names of their own
    if modules is None:
        modules = index_project(project, projects, "synthesis")[0]
    top = modules.get(str((descriptor.get("design") or {}).get("top")))
    if top is None or not (said := _strangers(
            text, [port.name for port in top.ports]).format(top=top.name)) or not top.ports:
        return wrong_gate(project)
    return {"severity": "warning", "message": f"{file} does not fit this design: {said}",
            "file": file, "line": None, "action": "open.file", "newTiming": True,
            "hint": f"Search for {WRITE_NEW}: it writes a new one. The old one goes to the trash "
                    "of the project. If you wrote it yourself, you are asked first."}


def write_new(project: ProjectInfo, projects: ProjectService, workspace: WorkspaceOps,
              ports: Collection[str], text: str, replace: bool = False) -> dict[str, Any]:
    """Makes ``text``, written from the ports of the design, its timing file. A file that is there
    and fits is used as it is. One that NanoMuck wrote and that does not fit goes to the trash of
    the project, any other one only with ``replace``."""
    descriptor, asic = project.descriptor, project.descriptor["asic"]
    top, named = descriptor["design"]["top"], asic.get("sdc")
    file = named or f"constraints/{top}.sdc"
    target = projects._inside_root(project.root, file)  # noqa: SLF001
    settings = {**descriptor, "asic": {**asic, "sdc": file}}
    there, trashed, note = target.exists(), None, ""
    if there and not replace:
        old = _content(project, projects, file)
        said = _strangers(old or "", ports).format(top=top) or (
            _foreign_gate(old or "", asic) or ("", 0))[0]
        clock = str((asic.get("clock") or {}).get("port") or "")
        clocked = any(clock in re.findall(r"[A-Za-z_]\w*", one.text)
                      for one in timing_file.clock_lines(old or ""))
        fits = False if said else True if clocked and port_names(old or "") else None
        if fits and not named:
            saved = projects.save_settings(project.descriptorPath, descriptor, settings)
            return {"path": file, "project": saved.model_dump(), "trashed": None, "existing": True,
                    "note": f"{file} was there already and fits the ports of {top}, so it is used "
                            "as it is."}
        if fits:
            raise FileInTheWay(f"The project already uses {file}, and it fits the ports of {top}. "
                               "Change its times in the editor.", file, True)
        until = "so it stays until you say that a new one may take its place."
        if fits is None:
            raise FileInTheWay(
                f"{f'The project already uses {file}' if named else f'{file} is there already'}. "
                f"NanoMuck could not find out whether it fits the ports of {top}, {until}",
                file, None)
        if not OWN_FILE.match(old or ""):
            raise FileInTheWay(f"{file} does not fit this design: {said} NanoMuck did not write "
                               f"this file, {until}", file, False)
        note = f"The file that was there does not fit this design: {said} It"
    if there:
        trashed = workspace.trash(project.root, file, project.descriptorPath)["trashed"]
        note = f"{note or 'The old file'} is in the trash of the project now."
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        projects._atomic_write(target, text)  # noqa: SLF001
        saved = projects.save_settings(project.descriptorPath, descriptor, settings)
    except (ProjectError, OSError):   # both or neither
        target.unlink(missing_ok=True)
        if trashed:
            workspace.restore(project.root, trashed)
        raise
    return {"path": file, "project": saved.model_dump(), "trashed": trashed, "existing": False,
            "note": note}
