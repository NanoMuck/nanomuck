"""The first step of a layout by hand: the parts of a drawing, set out in rows.

Magic makes a part for every device of the circuit, in the size that the drawing gives
(``magic::generate_layout_add``, which "Import SPICE" in its window uses, too), but it puts them
against each other, where they break the spacing rules. Here they stand with room between them, the
p-channel transistors above, the n-channel ones below, the pins on the left. Placing them well and
drawing the wires stays with the person."""
from __future__ import annotations

import asyncio
import hashlib
import os
import posixpath
import re
import shutil
import tempfile
import time
from collections.abc import Callable, Collection, Iterable, Iterator
from dataclasses import dataclass, field
from itertools import chain
from pathlib import Path
from typing import Any

from nanomuckd import magic_parts, pdks
from nanomuckd.adapters.layout import (
    LAYOUT_NODES,
    _not_in_the_kit,
    copy_own_tools,
    lies_outside,
    magic_command,
    missing_file,
    out_of_reach,
    to_bring_in,
)
from nanomuckd.adapters.ngspice import NgSpiceAdapter
from nanomuckd.adapters.spice_deck import PARAMETERS, is_drawing, pins, statements
from nanomuckd.adapters.verilator import not_ready
from nanomuckd.design_suite import tool_title
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime import Runtime, RuntimeUnavailable
from nanomuckd.tools import project_tools

RUNS = ".wafersmith"
NETLIST = "circuits.txt"
DEVICE = re.compile(r"(?i)^[xmcrdq]")  # what can have a layout; V1 or L1 has none
SETTINGS = "Project settings, Analog layout & extraction"
NAME = r"[\w.+-]+"
CIRCUIT_NAME = r"[A-Za-z_][A-Za-z0-9_$]*"  # as the project settings take it
ROOM = 3.0  # um between two parts: more than the largest spacing rule of wells with one voltage
SECONDS = 180
TOO_LONG = (f"This took longer than {SECONDS // 60} minutes and was stopped. Nothing was changed. "
            "Try it again when no other run is going on.")
STOPPED = "The start of the layout was stopped. Nothing was changed."
STOP_SECONDS = 10  # until Magic has ended after a stop
NAMED = 20  # files in one sentence

# Parts that a drawing and Magic call by two names. GF180MCU's variant D has its capacitor between
# metal 4 and 5; SKY130's two poly resistors have a maker of their own for each allowed width.
GF180_CAPACITOR = re.compile(r"(?i)\bcap_mim_2f0(?:fF|_m4m5_noshield)\b")
SKY130_RESISTOR = re.compile(r"(?i)\b(sky130_fd_pr__res_x?high_po)(?=\s)")
SKY130_WIDTHS = {0.35: "0p35", 0.69: "0p69", 1.41: "1p41", 2.85: "2p85", 5.73: "5p73"}

# Tcl. What Magic has no maker for can stand there as an empty placeholder: it goes out again. A row
# ends where the picture would become wider than high.
# "writeall" writes each cell where it came from: into the process kit, into a library beside the
# project, over a block of the person. So it gets only the cells on a list of what this run made:
# the circuits, their parts and the parts of those, when no layout of the person has them (O; K: one
# to read first) and their file lies in the folder of the run itself, also when links are followed.
# Magic gives a place as "X", "X.mag", "sub/X" or in full, and as "default" for a new cell. Every
# other file that Magic has read must be the same afterwards.
SCRIPT = r"""
cd @FOLDER@
drc off
units internal
set room [expr {round(@ROOM@ / [cif scale out])}]
set file [open @NETLIST@ r]
set circuits {}
set own {}
set blocks {}
foreach line [split [read -nonewline $file] "\n"] {
  set rest [string range $line 2 end]
  switch -- [string index $line 0] {
    C {lappend circuits $rest; set pins($rest) {}; set parts($rest) {}; set cell $rest}
    P {set pins($cell) $rest}
    D {lappend parts($cell) $rest}
    K {lappend blocks $rest}
    O {lappend own $rest}
  }
}
close $file
foreach cell $blocks {catch {load ./$cell.mag}}
foreach cell $circuits {
  if {[catch {magic::generate_layout_add $cell $pins($cell) $parts($cell) $PDKNAMESPACE} fault]} {
    puts stdout "NM_FAILED=$fault"
    quit -noprompt
  }
  units internal
  load $cell
  select top cell
  foreach kind {p n other} {set rows($kind) {}}
  set area 0
  set widest 0
  foreach part [instance list children] {
    set made [instance list celldef $part]
    if {[lsearch [cellname flags $made] not-found] >= 0} {
      select cell $part
      delete
      continue
    }
    select cell $part
    lassign [box values] x0 y0 x1 y1
    set area [expr {$area + double($x1 - $x0 + $room) * ($y1 - $y0 + $room)}]
    if {$x1 - $x0 > $widest} {set widest [expr {$x1 - $x0}]}
    set kind other
    if {[regexp -nocase {nfet|nmos} $made]} {set kind n}
    if {[regexp -nocase {pfet|pmos} $made]} {set kind p}
    lappend rows($kind) $part
    puts stdout "NM_PLACED=$cell $part $made"
  }
  set left [expr {3 * $room}]
  set right [expr {$left + max($widest, round(1.6 * sqrt($area)))}]
  set y 0
  foreach kind {p n other} {
    set x $left
    set high 0
    foreach part [lsort -dictionary $rows($kind)] {
      select cell $part
      lassign [box values] x0 y0 x1 y1
      if {$x > $left && $x + $x1 - $x0 > $right} {
        set x $left
        set y [expr {$y - $high - $room}]
        set high 0
      }
      move [expr {$x - $x0}]i [expr {$y - $y1}]i
      set x [expr {$x + $x1 - $x0 + $room}]
      if {$y1 - $y0 > $high} {set high [expr {$y1 - $y0}]}
    }
    if {$high} {set y [expr {$y - $high - $room}]}
  }
}
proc nm_file {path} {return [file dirname [file normalize [file join [pwd] $path x]]]}
proc nm_state {file} {catch {list [file mtime $file] [file size $file]} is; return $is}
proc nm_home {cell} {
  set named [cellname list filepath $cell]
  if {$named eq "default"} {set named $cell}
  return [nm_file [regsub {\.mag$} $named {}].mag]
}
set made {}
set waiting $circuits
while {[llength $waiting]} {
  set waiting [lassign $waiting cell]
  if {$cell in $made || $cell in $own || [catch {nm_home $cell} file]} continue
  if {[file dirname $file] ne [nm_file .] || [file tail $file] ne "$cell.mag"} continue
  if {[lsearch [cellname flags $cell] not-found] >= 0} continue
  lappend made $cell
  load $cell
  select top cell
  foreach part [instance list children] {lappend waiting [instance list celldef $part]}
}
foreach cell [cellname list allcells] {
  if {$cell eq "(UNNAMED)" || $cell in $made || [catch {nm_home $cell} file]} continue
  set others($file) [nm_state $file]
}
foreach cell $made {
  puts stdout "NM_WRITES=$cell"
  writeall force $cell
}
foreach {file state} [array get others] {
  if {[nm_state $file] ne $state} {puts stdout "NM_CHANGED=$file"}
}
puts stdout "NM_DONE"
quit -noprompt
"""


@dataclass
class Started:
    source: str
    placed: int = 0
    missing: list[str] = field(default_factory=list)  # "XR1 (my_resistor)": Magic has no maker
    ideal: list[str] = field(default_factory=list)  # "R9 (1k)": only a value, so no layout
    simulation: list[str] = field(default_factory=list)  # "V1": belongs in the test circuit
    kept: list[str] = field(default_factory=list)  # blocks with a layout of their own: "half.mag"
    #: Which program was used, when the project chose another one, what nobody could look for, and
    #: the parts outside the project, which the check cannot read.
    notice: str = ""


def reason_against(project: ProjectInfo, projects: ProjectService) -> str | None:
    """Why this project cannot begin a layout from its drawing, in words for the person."""
    layout = project.descriptor.get("layout")
    if not layout:
        return (f"This project has no layout in its settings yet. Open {SETTINGS}, and write the "
                "layout file and the drawing to compare it with.")
    reference = layout["reference"].get("spice") or ""
    if not is_drawing(reference):
        return ("The layout of this project is compared with a circuit file, not with a drawing. "
                f"Choose the drawing (.sch) under {SETTINGS}.")
    if not projects._inside_root(project.root, reference).is_file():  # noqa: SLF001
        return f"The drawing does not exist: {reference}"
    source = projects._inside_root(project.root, layout["source"])  # noqa: SLF001
    if source.suffix.lower() != ".mag":
        return f"{layout['source']} is not a file of Magic (.mag)."
    if not magic_parts.is_empty(source):
        return (f"{layout['source']} has a layout already. NanoMuck does not write over it. Go on "
                "with it in Magic. To start one from the drawing, write another layout file under "
                f"{SETTINGS}.")
    return None


def open_in_magic(project: ProjectInfo, files: Iterable[Path],
                  tools: Iterable[Any]) -> str | None:
    """Why the start cannot write ``files`` now: Magic has the empty sheet of one open. It would
    not show the parts, and a save there would write over them. ``tools``: what is open, with its
    file."""
    root = Path(project.root).resolve()
    is_open = {(Path(tool.projectRoot) / tool.path).resolve() for tool in tools
               if tool.tool == "magic" and tool.path}
    file = next((file for file in files if file.resolve() in is_open), None)
    if file is None:
        return None
    said = f"{_seen_from(root, file)} is open in Magic, and Magic would not show the new parts. "
    if file.resolve() != (root / project.descriptor["layout"]["source"]).resolve():
        return said + ("Save there what you want to keep, and stop Magic. Then start the layout "
                       "again.")
    return said + ("Do you want to keep something that you have drawn there? Save it under another "
                   "name, because only an empty layout can be started. Then stop Magic, and start "
                   "the layout again.")


async def _refuse_without(tool: str, runtime: Runtime) -> None:
    """The reason and the next step when this project cannot use the program now."""
    answer = await runtime.tool_answer(tool)
    if answer.state == "missing" and runtime.project_wish(tool) == "own program":
        raise ProjectError(f"The program chosen for {tool_title(tool)} was not found. Change that "
                           "under Design suite.")
    if answer.state != "ready":
        raise ProjectError(f"{not_ready(tool_title(tool), answer)} " + {
            "missing": "Open Setup and health to install it.", "no_answer": "Try again.",
        }.get(answer.state, "Change that under Design suite."))


def _for_magic(pdk: str, part: str) -> str:
    """The line of a part with the name that Magic's maker has."""
    if pdk.startswith("gf180mcuD"):
        return GF180_CAPACITOR.sub("cap_mim_2p0fF", part)
    if pdk.startswith("sky130") and (width := re.search(r"(?i)\sw\s*=\s*([\d.]+)(?=\s|$)", part)):
        name = SKY130_WIDTHS.get(float(width[1]))
        return SKY130_RESISTOR.sub(rf"\1_{name}", part) if name else part
    return part


Circuit = tuple[str, list[str], list[str]]  # name, pins, parts


def _model(part: str) -> str:
    """The circuit or the model of a part: the last word before its parameters."""
    return PARAMETERS.split(part, maxsplit=1)[0].split()[-1]


def _kind(part: str) -> tuple[str, str]:
    """For a part that has no layout: the list of ``Started`` it belongs in, and its model or its
    value in brackets."""
    letter, last = part[0].lower(), _model(part)
    # "R1 a b 1k", and not "R1 a b r=1k"
    valued = len(PARAMETERS.split(part, maxsplit=1)[0].split()) > 3
    if letter in "rcl" and not (valued and last[0].isalpha()):
        return "ideal", f" ({last})" if valued else ""
    return ("missing", f" ({last})") if letter in "xmrcldqjz" else ("simulation", "")


def _circuits(text: str, top: str, without: Collection[str] = ()) -> list[Circuit]:
    """This circuit and those inside it, each after those that it uses: a circuit then is as big as
    it stays when it is placed in another. ``without`` some, and what only they use."""
    all_of: dict[str, Circuit] = {}
    inside: list[str] | None = None
    for _, line in statements(text):
        words = line.split()
        if words[0].lower() == ".subckt" and len(words) > 1:
            inside = []
            pins = PARAMETERS.split(line, maxsplit=1)[0].split()[2:]
            all_of.setdefault(words[1].lower(), (words[1], pins, inside))
        elif words[0].lower() == ".ends":
            inside = None
        elif inside is not None and line[0].isalpha():
            inside.append(line)
    order: list[Circuit] = []

    def add(key: str, above: tuple[str, ...] = ()) -> None:
        if key in above or key in without or all_of[key] in order:
            return
        for part in all_of[key][2]:
            if DEVICE.match(part) and (used := _model(part).lower()) in all_of:
                add(used, (*above, key))
        order.append(all_of[key])

    add(top.lower())
    return order


@dataclass
class _Run:
    cancel: asyncio.Event = field(default_factory=asyncio.Event)
    why: str = TOO_LONG  # what the person reads when ``cancel`` has ended it


_working: dict[str, _Run] = {}


def working() -> list[str]:
    """The projects whose layout is being started now."""
    return list(_working)


async def stop_all(limit: float = STOP_SECONDS) -> None:
    """Ends every start that is going on and waits until Magic has ended. None writes a file."""
    runs = list(_working.values())
    for run in runs:
        run.why = STOPPED
        run.cancel.set()
    until = time.monotonic() + limit
    while any(run in _working.values() for run in runs) and time.monotonic() < until:
        await asyncio.sleep(0.05)


async def start(runtime: Runtime, projects: ProjectService, project: ProjectInfo,
                open_tools: Callable[[], Iterable[Any]] = tuple) -> Started:
    if project.root in _working:
        raise ProjectError("NanoMuck is making this layout already.")
    run = _working[project.root] = _Run()
    limit = asyncio.get_running_loop().call_later(SECONDS, run.cancel.set)
    try:
        with project_tools(Path(project.root)):
            return await _start(runtime, projects, project, run, open_tools)
    finally:
        limit.cancel()
        del _working[project.root]


async def _start(runtime: Runtime, projects: ProjectService, project: ProjectInfo, run: _Run,
                 open_tools: Callable[[], Iterable[Any]]) -> Started:
    if why := reason_against(project, projects) or open_in_magic(
            project, [_target(project, projects)], open_tools()):
        raise ProjectError(why)
    layout = project.descriptor["layout"]
    pdk = layout["pdk"]
    missing = (f"{pdk} has no layout support in NanoMuck." if pdk not in LAYOUT_NODES
               else await missing_file(pdk, runtime, "Magic configuration"))
    if missing:
        raise ProjectError(missing)
    if runtime.project_wish("xschem"):
        await _refuse_without("xschem", runtime)
    magic = await pdks.magic_for(pdk, runtime)
    # A node with tools of its own brings its Magic (``missing_file`` has asked for it).
    if runtime.project_wish("magic") == "off" or not (magic.version or pdks.NODES[pdk].toolchain):
        await _refuse_without("magic", runtime)
    runs = projects._inside_root(project.root, RUNS)  # noqa: SLF001
    runs.mkdir(parents=True, exist_ok=True)
    # A new folder each time. One with a fixed name could be a link to the files of the person.
    work = Path(tempfile.mkdtemp(prefix="layout-start-", dir=runs))
    try:
        return await _placed(runtime, projects, project, work, magic, run, open_tools)
    finally:
        await asyncio.to_thread(shutil.rmtree, work, ignore_errors=True)


def _target(project: ProjectInfo, projects: ProjectService) -> Path:
    source = project.descriptor["layout"]["source"]
    return projects._inside_root(project.root, source)  # noqa: SLF001


def _from_here(named: str) -> bool:
    """Whether the folder of a ``use`` line counts from the drawing. The others are full ones."""
    return bool(named) and not named.startswith(("/", "~", "$")) and not os.path.isabs(named)


def _only_for_magic(named: str) -> bool:
    """Whether only Magic knows where the folder of a line leads. That of the kit is known."""
    return named.startswith(("~", "$")) and not re.match(r"\$PDKPATH(/|$)", named)


def _seen_from(folder: Path, place: Path) -> str:
    beside = Path(os.path.relpath(place, folder)).as_posix()
    return "" if beside == "." else beside


def _leading_out(root: Path, file: Path, copy: Path, work: Path) -> dict[tuple[str, str], str]:
    """The lines of ``file`` that lead out of the project, as to a library beside it, or whose copy
    leads out of the run. From the copy they would lead to another place, so these are the folders
    that the file means. A part that lies in the project has its place in the run already."""
    folders: dict[tuple[str, str], str] = {}
    for name, named in magic_parts.used(file.read_text(encoding="utf-8", errors="replace")):
        if not _from_here(named):
            continue
        meant = [Path(os.path.normpath(place / named)) for place in (file.parent, root)]
        there = next((place for place in (*meant, root) if (place / f"{name}.mag").is_file()),
                     meant[0])
        if not (there / f"{name}.mag").resolve().is_relative_to(root) or not Path(
                os.path.normpath(copy.parent / named)).is_relative_to(work):
            folders[name, named] = _seen_from(copy.parent, there)
    return folders


def _bring(root: Path, own: list[Path], work: Path, new: Collection[str]) -> dict[str, Path]:
    """Puts the person's blocks and their parts where Magic runs, so that each is placed with its
    real size. Gives the cells that are the person's, and their files in the project."""
    found: dict[str, Path] = {}
    root, work = root.resolve(), work.resolve()
    for block in own:
        parts = magic_parts.parts(root, block)
        if parts.too_many:
            raise ProjectError(f"{_called(root, block)} has more than {magic_parts.MOST_PARTS} "
                               "different parts. NanoMuck cannot start a layout with so many. Add "
                               "the parts of the drawing by hand in Magic.")
        # An own layout names the same cell in another folder. When that line is in a part of it,
        # Magic does not see it, and takes the one beside with the parts beside it.
        again = block.stem in found
        for place, file in {block.name: block, **parts.found}.items():
            cell, copy = Path(place).stem, (work / place).resolve()
            if cell.lower() in new or cell in found and not again:  # Magic knows one with a name
                continue
            if not copy.is_relative_to(work):  # a name with a folder in it, as "..\x"
                continue
            found.setdefault(cell, file)
            if copy.exists():
                continue
            copy.parent.mkdir(parents=True, exist_ok=True)
            text = parts.rewritten.get("" if file == block else place)
            copy.write_bytes(file.read_bytes() if text is None else text)
            if folders := _leading_out(root, file, copy, work):
                copy.write_bytes(magic_parts._with_folders(copy, folders))  # noqa: SLF001
    return found


def _called(root: Path, file: Path) -> str:
    return _seen_from(root, file) if file.is_relative_to(root) else str(file)


def _named(files: list[str], between: str = ", ") -> str:
    more = [f"and {len(files) - NAMED} more"] if len(files) > NAMED else []
    return between.join([*files[:NAMED], *more])


def _places(root: Path, file: Path, part: str, named: str) -> list[Path]:
    """Where a part of ``file`` can lie, as in ``magic_parts.parts``. Older drawings have theirs in
    the main folder. A full address means one place."""
    folders = [file.parent / named, magic_parts._address(root, named)]  # noqa: SLF001
    if _from_here(named):
        folders.append(root)
    return [Path(os.path.normpath(folder / f"{part}.mag")) for folder in folders]


def _inside(root: Path, block: Path) -> Iterator[tuple[Path, str, str, Path]]:
    """The parts of a layout and the parts of those: the file that uses it, its name, the folder of
    the line, and its own file. When it has none, the first place where it could lie."""
    waiting, seen = [block], {block}
    while waiting:
        file = waiting.pop(0)
        for part, named in magic_parts.used(file.read_text("utf-8", errors="replace")):
            places = _places(root, file, part, named)
            there = next((place for place in places if place.is_file()), places[0])
            yield file, part, named, there
            if there not in seen and there.is_file():
                seen.add(there)
                waiting.append(there)


#: Each own layout, and what ``_inside`` says of it. Those that contain others come first.
Insides = dict[Path, list[tuple[Path, str, str, Path]]]


def _insides(root: Path, blocks: Iterable[Path]) -> Insides:
    found = {block: list(_inside(root, block)) for block in blocks}
    return dict(sorted(found.items(), key=lambda item: sum(any(
        part == item[0].stem for _, part, _, _ in cells) for cells in found.values())))


def _same_name(insides: Insides, name: str, target: Path) -> tuple[Path, Path] | None:
    """The own layout that contains a cell ``name``, maybe in a part of a part, and the file of it:
    one that is there, if any. In the file beside ``target`` lies the new circuit itself."""
    found = [(block, there) for block, cells in insides.items() for _, part, _, there in cells
             if part == name and (there != target.with_name(f"{name}.mag") or name == target.stem)]
    return min(found, key=lambda one: not one[1].is_file(), default=None)


def _unlike(root: Path, file: Path, copy: Path) -> tuple[Path, Path] | None:
    """The first two files that make ``copy`` another cell than ``file``: these two or two of their
    parts. None: both are the same cell."""
    waiting = [(file, copy)]
    seen = set(waiting)
    while waiting:
        file, copy = waiting.pop(0)
        if not magic_parts.same_text(file, copy):
            return file, copy
        for part, named in magic_parts.used(file.read_text("utf-8", errors="replace")):
            one, other = (next(filter(Path.is_file, _places(root, user, part, named)), None)
                          for user in (file, copy))
            if one and other and one != other and (one, other) not in seen:
                seen.add((one, other))
                waiting.append((one, other))
    return None


def _homes(root: Path, insides: Insides, target: Path) -> dict[str, tuple[Path, str]]:
    """For each cell of the own layouts its file, and the folder that the new layout has to name.
    Magic takes a copy in another folder for another cell and gives one of the two a new name. So
    for a copy beside the new layout stands the cell that an own layout names in its folder. Both
    must be the same: Magic would show one of them in the place of the other."""
    found: dict[str, dict[Path, str]] = {}
    for block, cells in insides.items():
        named = found.get(block.stem, {})
        if named and block not in named:
            same = next((file for file in named if _unlike(root, file, block) is None), None)
            if same is None:
                raise ProjectError(_two_drawings(root, insides, block, target))
            found[block.stem] = {same: named[same]}
            continue
        found[block.stem] = {block: ""} | named
        folders = {block: ""}
        for file, part, given, there in cells:
            if not there.is_file():
                continue
            if given and not _from_here(given):
                folder = given
            elif folders[file] and not _from_here(folders[file]) and there.parent == Path(
                    os.path.normpath(file.parent / given)):
                folder = posixpath.normpath(posixpath.join(folders[file], given))
            else:
                folder = _seen_from(block.parent, there.parent)
            folders.setdefault(there, folder)
            found.setdefault(part, {}).setdefault(there, folders[there])
    return {cell: next(iter(files.items())) for cell, files in found.items()}


def _to_copy(root: Path, file: Path, folder: Path) -> tuple[list[str], dict[Path, Path]]:
    """The parts that a copy of ``file`` in ``folder`` would not find: where the copies of them
    belong, seen from there. And the files that lie at such a place already and are another cell,
    each with the part that belongs there: Magic would take them without a word."""
    copies: list[str] = []
    others: dict[Path, Path] = {}
    waiting = [(file, folder / file.name)]
    seen = set(waiting)
    while waiting:
        file, copy = waiting.pop(0)
        for part, named in magic_parts.used(file.read_text("utf-8", errors="replace")):
            if named and not _from_here(named):
                continue
            source = next(filter(Path.is_file, _places(root, file, part, named)), None)
            there = next(filter(Path.is_file, _places(root, copy, part, named)), None)
            beside = Path(os.path.normpath(copy.parent / named / f"{part}.mag"))
            if source is None or there == source or (source, there or beside) in seen:
                continue
            seen.add((source, there or beside))
            if there and magic_parts.same_text(source, there):   # its own parts can still be others
                waiting.append((source, there))
            elif there == beside:
                others[beside] = source
            elif (place := _seen_from(folder, beside)) not in copies:
                copies.append(place)
                waiting.append((source, beside))
    return copies, others


async def _refuse_own(runtime: Runtime, layout: dict[str, Any], kit: str, root: Path, target: Path,
                      insides: Insides, new: Collection[str], run: _Run) -> str:
    """Stops before Magic runs when an own layout cannot stand in the new one.

    Magic says nothing when a cell inside it has the name of a circuit of ``new``. It draws the new
    circuit into that cell, or it makes a second one and gives one of the two another name when the
    layout is opened. It says nothing either about a part that it does not find. The own layout
    would stand there too small, without a transistor, and only the check at the end would tell.
    Where ``~`` or a variable other than the one of the kit leads, only Magic knows. The answer
    names such parts."""
    of_kit = f"{kit}/{layout['pdk']}"
    unknown: dict[tuple[str, str], Path] = {}
    taken: list[str] = []
    made, own = {name.lower() for name in new}, {block.stem.lower() for block in insides}

    def look() -> dict[str, tuple[str, Path]]:
        lost: dict[str, tuple[str, Path]] = {}
        for file, part, named, there in chain(*insides.values()):
            beside = target.with_name(f"{part}.mag")
            if part == target.stem or part in new and there != beside and there.is_file():
                taken.append(part)
            hidden = _only_for_magic(named)
            if there.is_file() or part.lower() in own and not hidden or part.lower() in made and (
                    not named or beside in _places(root, file, part, named)[:2]):
                continue
            if not hidden:
                named = re.sub(r"^\$PDKPATH(?=/|$)", lambda _: of_kit, named)
                place = f"{named}/{part}.mag" if named[:1] == "/" else _called(root, there)
                lost.setdefault(place, (part, file))
            elif part in new:
                taken.append(part)
            else:
                unknown.setdefault((part, named), file)
        return lost

    lost = await asyncio.to_thread(look)
    if lost and not taken:
        parts = sorted({part for part, _ in lost.values()})
        absent = await _not_in_the_kit(layout["pdk"], kit, parts, runtime, root, run.cancel)
        # A full address can lie where only Magic can look, as in the Linux part.
        there = {place for place, (part, _) in lost.items() if part not in absent
                 or place.startswith("/") and await runtime.path_is_file(place)}
        taken = [part for place, (part, _) in lost.items() if place in there and part in new]
        lost = {place: user for place, user in lost.items() if place not in there}
    if run.cancel.is_set():
        raise ProjectError(run.why)
    if taken:
        raise ProjectError(_another_cell(root, insides, taken[0], layout, target))
    if not lost:
        return _not_looked_for(root, unknown, insides)
    if foreign := [found for place, found in lost.items() if place.startswith(f"{of_kit}/")]:
        user = foreign[0][1]
        parts = sorted({part for part, file in foreign if file == user})
        several, name = len(parts) > 1, _called(root, user)
        raise ProjectError(
            f"{name} uses {'parts' if several else 'a part'} that the process kit does not have: "
            f"{_named(parts)}. Without {'them' if several else 'it'} your own layout is not "
            f"complete, so the new one was not started. Open {name} in Magic, and put "
            f"{'other parts in their' if several else 'another part in its'} place.")
    several, users = len(lost) > 1, {_called(root, file) for _, file in lost.values()}
    them, user = "them" if several else "it", users.pop()
    files = _named([f"{place}, used in {_called(root, file)}"
                    for place, (_, file) in lost.items()], "; ")
    raise ProjectError(
        f"{f'The files of {len(lost)} parts are' if several else 'The file of a part is'} missing: "
        f"{files}. Without {them} your own layout is not complete, so the new one was not started. "
        f"Put the file{'s' * several} there, and start the layout again. Do you not have {them} "
        f"any more? Open {'the layouts that use them' if users else user} in Magic, and "
        f"put {'new parts in their' if several else 'a new part in its'} place.")


def _not_looked_for(root: Path, unknown: dict[tuple[str, str], Path],
                    own: Iterable[Path]) -> str:
    if not unknown:
        return ""
    names = {part.lower() for part, _ in unknown}
    twice = _named([_called(root, block) for block in own if block.stem.lower() in names])
    if len(unknown) == 1:
        [((part, named), file)] = unknown.items()
        said = (f"NanoMuck could not look for {part} in {named}, which {_called(root, file)} uses. "
                "Look in Magic whether it is there.")
        which = "If it is, Magic may show it"
    else:
        files = _named([f"{part} in {named}, used in {_called(root, file)}"
                        for (part, named), file in unknown.items()], "; ")
        said = (f"NanoMuck could not look for {len(unknown)} parts: {files}. Look in Magic whether "
                "they are there.")
        which = "Magic may show one of them"
    return said + (f" {which} in the place of {twice}. Then give one of the two another name."
                   if twice else "")


def _copies(root: Path, file: Path, source: str) -> str:
    """How the circuit in ``file`` comes beside the new layout ``source``. A circuit made with Magic
    has its transistors in files of their own."""
    parts, others = _to_copy(root, file, (root / source).parent)
    if not others:
        return f"Put a copy of {file.name} beside {source}" + (
            f", and copies of its parts: {_named(parts)}." if parts else ".")
    if len(others) == 1:
        [(there, part)] = others.items()
        first = (f"{_called(root, there)} is another cell than {_called(root, part)}, which "
                 f"{file.name} uses. Give one of the two another name in Magic")
    else:
        first = (f"these files are other cells than the parts of {file.name} with the same names: "
                 f"{_named([_called(root, there) for there in others])}. Give them other names in "
                 "Magic")
    # With the new names other parts are missing beside the layout, so no list would be right yet.
    return (f"If they are: {first}, and start the layout again. The message then names the files "
            "to copy.")


def _another_cell(root: Path, insides: Insides, name: str, layout: dict[str, Any],
                  target: Path) -> str:
    """Magic knows one cell with a name, and it has one from another place when it comes to the
    circuit ``name``: from an own layout, or else from the kit."""
    if same := _same_name(insides, name, target):
        block, file = same
        said = f"{_seen_from(root, block)} contains another cell with the name {name}"
        if there := file.is_file():
            said += f": {_called(root, file)}"
            copies = _copies(root, file, layout["source"])
        elif hidden := next((named for _, part, named, _ in insides[block]
                             if part == name and _only_for_magic(named)), ""):
            said += f", in {hidden}, where NanoMuck cannot look"
    else:
        there, said = False, (f"Magic has another cell with the name {name} already, for example "
                              "from the process kit")
    if name == target.stem:
        return (f"{said}. The layout file has this name, too. Give the layout file another name "
                f"under {SETTINGS}, and start the layout again.")
    return (f"{said}. So NanoMuck cannot make the circuit {name} of "
            f"{layout['reference']['spice']}. " + (
                f"Are both the same circuit? {copies} Are they not? " if there else "")
            + "Give the circuit in the drawing another name. Then start the layout again.")


def _two_drawings(root: Path, insides: Insides, block: Path, target: Path) -> str:
    """The circuit has an own layout, and another own layout contains a cell of this name."""
    user, there = _same_name(insides, block.stem, target) or (block, block)
    file, copy = _unlike(root, there, block) or (there, block)
    part = "It" if file == there else f"Its part {_called(root, file)}"
    return (f"{_called(root, user)} contains another cell with the name {block.stem}: "
            f"{_called(root, there)}. {part} differs from {_called(root, copy)}, and "
            "Magic knows only one cell with each name. So the layout was not started. Are both the "
            "same circuit? Keep the right file, and put a copy of it in the place of the other. "
            f"Are they not? Give the circuit in the drawing and {_called(root, block)} the same "
            "new name. Then start the layout again.")


def _without_run(words: str, run: str) -> str:
    """Words of Magic that name a file of the run, whose folder is gone when they are read."""
    start = r"""(?:(?<![^\s"'{(=])(?:[A-Za-z]:)?/[^"'{}]*?)?"""
    return re.sub(rf"{start}(?:{re.escape(RUNS)}/)?{re.escape(run)}/", "", words).replace(
        f"{magic_parts.FROM_PROJECT}/", "")


async def _not_for_the_check(runtime: Runtime, layout: dict[str, Any], kit: str, root: Path,
                             target: Path, run: _Run) -> str:
    """What the check of the new layout will say about parts outside the project."""
    try:
        parts = await asyncio.to_thread(magic_parts.parts, root, target)
        far = await out_of_reach(layout["pdk"], kit, runtime, root, parts,
                                 root / RUNS / "runs" / "new", run.cancel)
    except (RuntimeUnavailable, OSError):
        return ""  # the layout is there, and the check says it then
    if not far:
        return ""
    what, several = to_bring_in(far)
    return (f"{lies_outside(far)} Drawing works. The check (DRC + Extract + LVS) needs "
            f"{f'these {what}s' if several else f'that {what}'} inside the project.")


def _as_they_are(files: Iterable[Path]) -> dict[Path, bytes | None]:
    return {file: hashlib.sha256(file.read_bytes()).digest() if file.is_file() else None
            for file in files}


def _at_home(file: Path, home: dict[str, str], folder: Path) -> str:
    """The new layout with its parts where they lie in the project. For a part that Magic has read
    from a file it writes the folder, which is that of this run. ``home``: the folders of the cells
    that the own layouts have."""
    folders: dict[tuple[str, str], str] = {}
    for name, named in magic_parts.used(file.read_text(encoding="utf-8")):
        if name in home:
            folders[name, named] = home[name]
        elif (file.parent / f"{name}.mag").is_file():
            folders[name, named] = ""
        elif _from_here(named):  # of a library beside the project
            folders[name, named] = _seen_from(folder, file.parent / named)
    return magic_parts._with_folders(file, folders).decode("utf-8")  # noqa: SLF001


async def _placed(runtime: Runtime, projects: ProjectService, project: ProjectInfo, work: Path,
                  magic: pdks.Magic, run: _Run,
                  open_tools: Callable[[], Iterable[Any]]) -> Started:
    layout = project.descriptor["layout"]
    pdk, drawing, cell = layout["pdk"], layout["reference"]["spice"], layout["reference"]["cell"]
    root = Path(project.root)
    target = _target(project, projects)
    folder = work.relative_to(root.resolve()).as_posix()
    said: list[str] = []

    async def log(line: str) -> None:
        said.append(line)

    async def stage(_: str, __: list[str] | None) -> None:
        return None

    exported = await NgSpiceAdapter(runtime, projects).export_drawing(
        root, project, drawing, pdk, work, run.cancel, stage, log, block=True)
    if exported is None:
        raise ProjectError(run.why)
    text = exported.read_text(encoding="utf-8")
    if pins(text, cell) is None:
        drawn = Path(drawing).stem
        raise ProjectError(f"{drawing} has no circuit {cell}. " + (
            f"A drawing gives a circuit with the name of its file: write {drawn} as the name of "
            f"the circuit in {SETTINGS}." if re.fullmatch(CIRCUIT_NAME, drawn) else
            "Rename the drawing: its name must begin with a letter and may have only letters, "
            f"digits and _. Then choose it again in {SETTINGS}, and write its name without .sch "
            "as the name of the circuit."))
    if not pins(text, cell):
        raise ProjectError(f"{drawing} has no pins. Place ipin, opin or iopin with the names that "
                           "the layout shall have at its edge, and save the drawing.")
    top = target.stem
    if not re.fullmatch(NAME, top):
        raise ProjectError(f"Magic cannot read the name of the layout file {target.name}. Use only "
                           f"letters, digits and _ and change it in {SETTINGS}.")
    circuits = _circuits(text, cell)
    names = [name.lower() for name, _, _ in circuits]
    if top.lower() != cell.lower() and top.lower() in names:
        raise ProjectError(f"The drawing uses a part with the name {top}, but the layout file has "
                           "this name, too. Give the layout file another name.")
    if odd := [name for name, _, _ in circuits[:-1] if not re.fullmatch(NAME, name)]:
        raise ProjectError(f"Magic cannot read the name of the drawing {odd[0]}.sch. Use only "
                           "letters, digits and _ in it.")
    # A circuit that has a layout of its own already keeps it, so nothing inside it is new.
    blocks = {name.lower(): beside for name, _, _ in circuits[:-1]
              if not magic_parts.is_empty(beside := target.with_name(f"{name}.mag"))}
    circuits = [(top if name.lower() == cell.lower() else name, ports, parts)
                for name, ports, parts in _circuits(text, cell, blocks)]
    used = {_model(part).lower() for _, _, parts in circuits for part in parts}
    blocks = {name: file for name, file in blocks.items() if name in used}
    if not any(parts for _, _, parts in circuits):
        raise ProjectError(f"{drawing} has no parts yet.")
    if not any(DEVICE.match(part) for _, _, parts in circuits for part in parts):
        raise ProjectError(f"{drawing} has only parts for the simulation, such as "
                           f"{circuits[-1][2][0].split()[0]}. They have no layout.")
    if why := open_in_magic(project, [target.with_name(f"{name}.mag") for name, _, _ in circuits],
                            open_tools()):
        raise ProjectError(why)
    insides = await asyncio.to_thread(_insides, root.resolve(), blocks.values())
    new = {name for name, _, _ in circuits}
    not_looked = await _refuse_own(
        runtime, layout, magic.root, root.resolve(), target, insides, new, run)
    homes = await asyncio.to_thread(_homes, root.resolve(), insides, target)
    own = await asyncio.to_thread(
        _bring, root, list(insides), work, {name.lower() for name in new})
    before = await asyncio.to_thread(_as_they_are, [*own.values(), *work.rglob("*.mag")])
    theirs = [cell for cell in dict.fromkeys([*own, *homes]) if cell not in new]
    (work / NETLIST).write_text("".join(f"O {name}\n" for name in theirs) + "".join(
        f"K {file.stem}\n" for file in insides) + "".join(
        f"C {name}\nP {' '.join(ports)}\n" + "".join(
            f"D {_for_magic(pdk, part)}\n" for part in parts if DEVICE.match(part))
        for name, ports, parts in circuits),
        encoding="utf-8", newline="\n")
    script = SCRIPT.replace("@FOLDER@", folder).replace("@NETLIST@", NETLIST).replace(
        "@ROOM@", str(ROOM))
    (work / "start.tcl").write_text(script, encoding="utf-8", newline="\n")
    copy_own_tools(pdk, work)
    said.clear()
    ended = await runtime.run(magic_command(pdk, magic, f"{folder}/start.tcl"), root, log,
                              run.cancel)
    after = {} if run.cancel.is_set() else await asyncio.to_thread(
        _as_they_are, {*before, *work.rglob("*.mag")})
    if ended.cancelled or run.cancel.is_set():
        raise ProjectError(run.why)

    def marked(mark: str) -> list[str]:
        return [line.partition("=")[2] for line in said if line.startswith(f"{mark}=")]

    made = {name: work / f"{name}.mag" for name in marked("NM_WRITES")}
    if not ended.returncode and "NM_DONE" in said and (
            lost := [name for name, _, _ in circuits if name not in made]):
        raise ProjectError(await asyncio.to_thread(
            _another_cell, root.resolve(), insides, lost[0], layout, target))
    if (ended.returncode or "NM_DONE" not in said
            or not all(after.get(file) for file in made.values())):
        last = next(iter(marked("NM_FAILED")), "") or next(
            (line for line in reversed(said) if line.strip() and not line.startswith("NM_")),
            "no words")
        raise ProjectError(f"Magic could not make the parts of {drawing}: "
                           f"{_without_run(last, work.name)[:300]}")
    # Python knows the files of the project and of the run, the script all that Magic has read.
    touched = [file for file, state in after.items() if state != before.get(file) and (
        file in before or file not in made.values())]
    of_run = [file for file in marked("NM_CHANGED") if f"/{work.name}/" in file]
    if changed := sorted(_seen_from(root.resolve(), file) for file in touched
                         if not file.is_relative_to(work)) or [
                             file for file in marked("NM_CHANGED") if file not in of_run]:
        one = len(changed) == 1
        raise ProjectError(
            f"{'This file' if one else 'These files'} changed while Magic made the parts: "
            f"{', '.join(changed[:5])}. So the layout was not started. Look at "
            f"{'the file' if one else 'them'}, and then start again.")
    if more := sorted({f"its copy of {_seen_from(root.resolve(), own[cell])}" if cell in own
                       else f"{cell}.mag" for cell in (Path(file).stem
                                                       for file in (*touched, *of_run))}):
        raise ProjectError(
            f"Magic saved more than the new parts: {', '.join(more[:5])}. Nothing in your project "
            "was changed, and the layout was not started. " + (
                "Start it again. If the same comes, add the parts by hand in Magic."
                if pdks.NODES[pdk].toolchain else "Try it with another version of Magic: choose "
                "that under Design suite."))
    result = Started(source=layout["source"], notice=not_looked)
    if (node := pdks.NODES[pdk]).toolchain and runtime.project_wish("magic"):
        result.notice = (f"{node.title} always uses the Magic of its own LibreLane. The one chosen "
                         f"under Design suite was not used here. {not_looked}").strip()
    placed = {tuple(words[:2]) for line in said if line.startswith("NM_PLACED=")
              and len(words := line.partition("=")[2].replace("\\", "").split()) == 3}
    # Magic says nothing about a part that it cannot make, so the drawing is counted against it.
    for name, _, parts in circuits:
        for part in parts:
            called = part.split()[0]
            if (name, called) in placed:
                result.placed += 1
                if block := blocks.get(_model(part).lower()):
                    file = homes[block.stem][0]
                    shown = block.name if file == block else _called(root.resolve(), file)
                    if shown not in result.kept:
                        result.kept.append(shown)
            else:
                group, what = _kind(part)
                getattr(result, group).append(
                    f"{called}{'' if name == top else f' in {name}'}{what}")
    if not result.placed:
        named = [*result.missing, *result.ideal, *result.simulation]
        raise ProjectError(f"Magic cannot make any part of {drawing}: {', '.join(named)}. Use "
                           "parts of the process kit in the drawing.")
    writes: list[tuple[Path, Path]] = []
    for name, file in sorted(made.items(), key=lambda item: item[0] == top):  # the layout last
        beside = target.with_name(file.name)
        if name == top or magic_parts.is_empty(beside):  # else Magic's own: same name, same part
            writes.append((file, beside))
        elif name in new:  # drawn meanwhile
            result.kept.append(beside.name)
    # Drawn and saved in Magic, or opened there, while this ran.
    if why := reason_against(project, projects) or open_in_magic(
            project, [beside for _, beside in writes], open_tools()):
        raise ProjectError(why)
    target.parent.mkdir(parents=True, exist_ok=True)
    home = {cell: _seen_from(target.parent, file.parent) for cell, file in own.items()} | {
        cell: folder for cell, (_, folder) in homes.items()}
    for file, beside in writes:
        projects._atomic_write(beside, _at_home(file, home, target.parent))  # noqa: SLF001
    outside = await _not_for_the_check(runtime, layout, magic.root, root, target, run)
    result.notice = f"{result.notice} {outside}".strip()
    return result
