"""A layout that begins with the parts of the drawing, set out in rows."""
from __future__ import annotations

import asyncio
import itertools
import json
import random
import re
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi import HTTPException
from nanomuckd import layout_start
from nanomuckd.adapters import LayoutVerificationAdapter
from nanomuckd.design_suite import binding_path
from nanomuckd.models import SimulationStartRequest, ToolLaunch
from nanomuckd.projects import ProjectError
from nanomuckd.runtime.base import ProcessResult, RuntimeUnavailable
from nanomuckd.runtime.suite import SuiteRuntime
from test_layout import DrawnCircuit, from_drawings
from test_layout import run as run_job

# Magic's commands as far as the script uses them, as 8.3.623 and 8.3.660 answered on real files.
# Of the parts of a drawing it notes the place and the size that the "use" and "box" lines give; it
# reads their files only when they are placed or shown. When two lines give two places for one name,
# it takes them for two cells, also when both files are the same, and the first one gets another
# name. A new circuit takes what a cell of its name holds already. It writes each cell where it came
# from, and for a part that it read from a file it writes the folder, too. The address of a cell is
# "bias", "sub/far", "../../cells/logo" or a full path for one from a file, "default" or "X.mag" for
# a new one.
STAND_IN = r"""
rename puts real_puts
set PDKNAMESPACE gf180mcu
set ::env(PDK_ROOT) {@PDK_ROOT@}
namespace eval magic {}
namespace eval stand {
  variable cells {} said {} asked {} written {} now {} chosen {} renamed {}
  foreach name {file path named box parts of at gone unread} {variable $name; array set $name {}}
  variable kit; array set kit {@KIT@}; # name, and its file with the address that Magic gives
}
proc stand::new {cell {from {}} {named default}} {
  if {$cell ni $stand::cells} {lappend stand::cells $cell; set stand::parts($cell) {}}
  set stand::file($cell) $from
  set stand::path($cell) [expr {$from eq "" ? "./$cell.mag" : $from}]
  set stand::named($cell) $named
  set stand::box($cell) {0 -200 200 0}
  set stand::gone($cell) 0
  set stand::unread($cell) 0
}
proc stand::noted {cell path} {
  if {$cell in $stand::cells} {
    if {[file normalize $path] eq [file normalize $stand::path($cell)]} return
    if {![file exists $path]} return
    stand::make_way $cell
  }
  stand::new $cell [file normalize $path] [regsub {^(\./)+} [string range $path 0 end-4] {}]
  set stand::path($cell) $path
  set stand::box($cell) {}
  set stand::unread($cell) 1
}
proc stand::make_way {cell} {
  lappend stand::renamed $cell
  set number 0
  while {"${cell}__$number" in $stand::cells} {incr number}
  set other ${cell}__$number
  lappend stand::cells $other
  set stand::cells [lsearch -all -inline -not -exact $stand::cells $cell]
  foreach name {file path named box parts gone unread} {
    upvar #0 ::stand::$name of_cell
    set of_cell($other) $of_cell($cell)
    unset of_cell($cell)
  }
  foreach key [array names stand::of] {
    if {$stand::of($key) eq $cell} {set stand::of($key) $other}
    if {![string match "$cell,*" $key]} continue
    set moved $other[string range $key [string length $cell] end]
    foreach name {of at} {
      upvar #0 ::stand::$name of_part
      set of_part($moved) $of_part($key)
      unset of_part($key)
    }
  }
}
proc stand::fetch {cell} {
  if {!$stand::unread($cell)} return
  set stand::unread($cell) 0
  set path $stand::path($cell)
  if {![file exists $path]} {set path ./$cell.mag}
  if {![file exists $path]} {set stand::gone($cell) 1; return}
  set in [open $path]
  set lines [split [read $in] "\n"]
  close $in
  set stand::box($cell) {}
  foreach line $lines {
    switch -glob -- $line {
      "rect *" {set stand::box($cell) [stand::both $stand::box($cell) [lrange $line 1 4]]}
      "use *" {
        lassign $line _ made name from
        stand::noted $made [file join [file dirname $path] $from $made.mag]
        lappend stand::parts($cell) $name
        set stand::of($cell,$name) $made
        set stand::at($cell,$name) {0 0}
      }
      "transform *" {set stand::at($cell,$name) [list [lindex $line 3] [lindex $line 6]]}
      "box *" {if {$stand::unread($made)} {set stand::box($made) [lrange $line 1 4]}}
    }
  }
}
proc stand::known {cell} {
  if {$cell ni $stand::cells} {return 0}
  stand::fetch $cell
  return [expr {!$stand::gone($cell)}]
}
proc stand::show {cell} {
  load ./$cell.mag
  while {[lsearch -exact [lmap one $stand::cells {set stand::unread($one)}] 1] >= 0} {
    foreach one $stand::cells {stand::fetch $one}
  }
}
proc stand::both {one other} {
  if {$one eq ""} {return $other}
  if {$other eq ""} {return $one}
  lassign $one left low right high
  lassign $other a b c d
  return [list [expr {min($left, $a)}] [expr {min($low, $b)}] \
    [expr {max($right, $c)}] [expr {max($high, $d)}]]
}
proc stand::size {cell} {
  set size $stand::box($cell)
  foreach part $stand::parts($cell) {set size [stand::both $size [stand::around $cell $part]]}
  if {$size eq ""} {return {0 0 0 0}}
  return $size
}
proc stand::around {cell part} {
  lassign $stand::at($cell,$part) x y
  lassign [stand::size $stand::of($cell,$part)] a b c d
  return [list [expr {$x + $a}] [expr {$y + $b}] [expr {$x + $c}] [expr {$y + $d}]]
}
proc magic::generate_layout_add {cell pins lines library} {
  lappend stand::asked $cell $pins $lines
  load $cell
  if {$stand::file($cell) ne ""} {
    set box [expr {$stand::gone($cell) ? "" : $stand::box($cell)}]
    stand::new $cell {} $cell
    set stand::box($cell) [stand::both $box $stand::box($cell)]
  }
  foreach line $lines {
    set words {}
    foreach word [split $line] {if {[string first = $word] >= 0} break; lappend words $word}
    set made [lindex $words end]
    if {[info exists stand::kit($made)]} {
      if {![stand::known $made]} {stand::new $made [lindex $stand::kit($made) 0]}
    } elseif {[regexp -nocase {fet} $made]} {
      set w 1; set l 1
      regexp -nocase {\sw=([0-9.]+)} $line -> w
      regexp -nocase {\sl=([0-9.]+)} $line -> l
      append made _[string map {. p} w${w}l$l]
      if {![stand::known $made]} {
        stand::new $made
        set x [expr {round(($l + 2) * 100)}]; set y [expr {round(($w + 2) * 100)}]
        set stand::box($made) [list -$x -$y $x $y]
      }
    } else {
      if {$made ni $stand::cells} {stand::noted $made ./$made.mag}
      stand::fetch $made
    }
    set name [lindex $words 0]
    lappend stand::parts($cell) $name
    set stand::of($cell,$name) $made
    set stand::at($cell,$name) {0 0}
  }
}
foreach quiet {drc units} {proc $quiet args {}}
proc cif args {return 0.005}
proc puts args {lappend stand::said [lindex $args end]}
proc quit args {error "the end"}
proc load {path args} {
  set cell [regsub {\.mag$} [file tail $path] {}]
  if {$cell ni $stand::cells} {
    if {[file exists $cell.mag]} {stand::noted $cell ./$cell.mag} else {
      stand::new $cell {} $cell.mag
    }
  }
  stand::fetch $cell
  set stand::now $cell
}
proc select {what name} {set stand::chosen [expr {$what eq "cell" ? $name : ""}]}
proc delete {} {
  set at [lsearch -exact $stand::parts($stand::now) $stand::chosen]
  set stand::parts($stand::now) [lreplace $stand::parts($stand::now) $at $at]
}
proc box args {stand::around $stand::now $stand::chosen}
proc move {dx dy} {
  lassign $stand::at($stand::now,$stand::chosen) x y
  set stand::at($stand::now,$stand::chosen) [list \
    [expr {$x + [string trimright $dx i]}] [expr {$y + [string trimright $dy i]}]]
}
proc instance {_ what {name {}}} {
  if {$what eq "children"} {return $stand::parts($stand::now)}
  return $stand::of($stand::now,$name)
}
proc cellname {what args} {
  if {$what eq "flags"} {return [expr {$stand::gone($args) ? "not-found" : "available"}]}
  if {$args eq "allcells"} {return [linsert $stand::cells 0 (UNNAMED)]}
  return [address [lindex $args 1]]
}
proc address {cell} {
  if {[info exists stand::kit($cell)]} {return [lindex $stand::kit($cell) 1]}
  return $stand::named($cell)
}
proc writeall {_ cell} {
  lappend stand::written $cell
  set out [open [expr {$stand::file($cell) eq "" ? "$cell.mag" : $stand::file($cell)}] w]
  real_puts $out "magic\ntech gf180mcuD\n<< nmos >>\nrect $stand::box($cell)"
  foreach part $stand::parts($cell) {
    set made $stand::of($cell,$part)
    set from [file dirname [address $made]]
    set from [expr {$from eq "." ? "" : " $from"}]
    lassign $stand::at($cell,$part) x y
    real_puts $out "use $made  $part$from\ntransform 1 0 $x 0 1 $y\nbox [stand::size $made]"
  }
  real_puts $out "<< end >>"
  close $out
}
@MORE@
"""
CIRCUIT = (".subckt inverter A Y VDD VSS\n*.PININFO A:I Y:O\n"
           "XMP1 Y A VDD VDD pfet_03v3 L=0.28u W=1u\n+ nf=1 m=1\n"
           "XMN1 Y A VSS VSS nfet_03v3 L=0.28u W=0.5u nf=1 m=1\n.ends\n")
PART = "magic\ntech gf180mcuD\n<< nmos >>\nrect 0 0 10 10\n<< end >>\n"


class DrawnParts(DrawnCircuit):
    """Magic answers the way version 8.3.660 did for such a circuit."""

    block = CIRCUIT
    says = ("NM_PLACED=first XMP1 pfet_03v3_AAAAAA", "NM_PLACED=first XMN1 nfet_03v3_BBBBBB",
            "NM_DONE")
    parts = ("pfet_03v3_AAAAAA", "nfet_03v3_BBBBBB")
    script = netlist = ""

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        if not command[-1].endswith("start.tcl"):
            return await super().run(command, cwd, on_output, cancel)
        folder = (cwd / command[-1]).parent
        self.script = (cwd / command[-1]).read_text(encoding="utf-8")
        self.netlist = (folder / layout_start.NETLIST).read_text(encoding="utf-8")
        top = re.findall(r"(?m)^C (.*)$", self.netlist)[-1]
        for name in (*self.parts, top):
            (folder / f"{name}.mag").write_text(PART.replace("10 10", "20 20") if name == top
                                                else PART, encoding="utf-8")
            await on_output(f"NM_WRITES={name}")
        for line in self.says:
            await on_output(line)
        return ProcessResult(returncode=0, cancelled=False)


# In a process of its own: Tcl changes the folder and the variables of the process that it runs in.
IN_TCL = """
import json, sys, tkinter
stand_in, code = json.load(sys.stdin)
tcl = tkinter.Tcl()
tcl.eval(stand_in)
tcl.eval(f"catch {{{code}}} ended")
ask = lambda text: tcl.splitlist(tcl.eval(text))
print(json.dumps({"ended": tcl.eval("set ended"),
                  **{name: ask(f"set stand::{name}")
                     for name in ("said", "asked", "written", "renamed")},
                  "places": {cell: {part: ask(f"stand::around {{{cell}}} {{{part}}}")
                                    for part in ask(f"set {{stand::parts({cell})}}")}
                             for cell in ask("set stand::cells")}}))
"""


def in_tcl(cwd: Path, script: str, kit: dict[str, tuple[Path, str]] | None = None,
           pdk_root: str = "/no-kit", more: str = "", code: str = "") -> dict:
    """Runs the script, or ``code``, with the stand-in for Magic. ``more``: Tcl that changes the
    stand-in."""
    pytest.importorskip("tkinter")
    cells = " ".join(f"{name} {{{{{file.as_posix()}}} {{{named}}}}}"
                     for name, (file, named) in (kit or {}).items())
    stand_in = STAND_IN.replace("@PDK_ROOT@", pdk_root).replace("@KIT@", cells).replace(
        "@MORE@", more)
    given = json.dumps([stand_in, code or f"source {{{script}}}"])
    done = subprocess.run([sys.executable, "-I", "-c", IN_TCL], cwd=cwd, timeout=60, text=True,
                          input=given, capture_output=True, check=False)
    assert not done.returncode, done.stderr
    told = json.loads(done.stdout)
    assert told["ended"] == "the end", told["ended"]
    return told


def renamed_in(layout: Path) -> list[str]:
    """The cells that get another name when a person opens this layout and shows all of it."""
    return in_tcl(layout.parent, "", code=f"stand::show {layout.stem}; quit")["renamed"]


def test_the_stand_in_opens_a_layout_as_magic_does(tmp_path: Path) -> None:
    """Magic 8.3.623 with these files: "Duplicate cell in half: Instance of cell quarter is from
    path ../../cells but cell was previously read from the current directory. Cell name conflict:
    Renaming original cell to quarter__0." The same for tap, and both files of each were equal."""
    cells, layout = tmp_path / "cells", tmp_path / "lab" / "layout"
    first = "magic\nuse half  X1\nbox 0 0 9 9\nuse quarter  X5{}\nbox 0 0 5 5\n<< end >>\n"
    for file, text in {
            **{folder / f"{name}.mag": text for folder in (cells, layout) for name, text in {
                "quarter": "magic\nuse tap  T1\nbox 0 0 4 3\n<< end >>\n", "tap": PART}.items()},
            layout / "half.mag": "magic\nuse quarter  Q1 ../../cells\nbox 0 0 5 5\n<< end >>\n",
            layout / "first.mag": first.format(""),
            layout / "second.mag": first.format(" ../../cells")}.items():
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text, encoding="utf-8")
    assert renamed_in(layout / "first.mag") == ["quarter", "tap"]
    assert renamed_in(layout / "second.mag") == []


class InTcl(DrawnCircuit):
    """The script of the start runs as it is; only Magic's own commands are a stand-in."""

    kit: dict[str, tuple[Path, str]] = {}
    pdk_root = "/no-kit"
    netlist = more = ""

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        if not command[-1].endswith("start.tcl"):
            return await super().run(command, cwd, on_output, cancel)
        self.netlist = (cwd / command[-1]).with_name(layout_start.NETLIST).read_text("utf-8")
        self.told = in_tcl(cwd, command[-1], self.kit, self.pdk_root, self.more)
        for line in self.told["said"]:
            await on_output(line)
        return ProcessResult(returncode=0, cancelled=False)

    def places(self) -> dict[str, tuple[int, ...]]:
        """Left, low, right and high edge of each part of the new layout."""
        return {part: tuple(map(int, box)) for part, box in self.told["places"]["first"].items()}


def apart(boxes: dict[str, tuple[int, ...]]) -> bool:
    """Whether every two parts have the promised room between them (200 units are 1 um)."""
    room = layout_start.ROOM * 200
    return all(a[2] + room <= b[0] or b[2] + room <= a[0] or a[3] + room <= b[1]
               or b[3] + room <= a[1] for a, b in itertools.combinations(boxes.values(), 2))


def circuit(*parts: str, more: str = "") -> str:
    return "\n".join((".subckt inverter A Y VDD VSS", *parts, ".ends", more))


def link(place: Path, target: Path) -> None:
    if sys.platform == "win32":
        import _winapi

        _winapi.CreateJunction(str(target), str(place))
    else:
        place.symlink_to(target, target_is_directory=True)


def begun(tmp_path: Path, runtime: DrawnCircuit | None = None, **layout):
    projects, project = from_drawings(tmp_path)
    project.descriptor["layout"].update({"source": "layout/first.mag", **layout})
    return runtime or DrawnParts(), projects, project, Path(project.root)


async def test_every_part_of_the_drawing_stands_in_the_new_layout(tmp_path: Path) -> None:
    runtime, projects, project, root = begun(tmp_path)
    result = await layout_start.start(runtime, projects, project)
    assert (result.placed, result.missing, result.source) == (2, [], "layout/first.mag")
    assert {file.name for file in (root / "layout").glob("*_??????.mag")} == {
        "pfet_03v3_AAAAAA.mag", "nfet_03v3_BBBBBB.mag"}
    assert "rect 0 0 20 20" in (root / "layout" / "first.mag").read_text(encoding="utf-8")
    assert runtime.netlist == (
        "C first\nP A Y VDD VSS\nD XMP1 Y A VDD VDD pfet_03v3 L=0.28u W=1u nf=1 m=1\n"
        "D XMN1 Y A VSS VSS nfet_03v3 L=0.28u W=0.5u nf=1 m=1\n")
    # "Import SPICE" of Magic 8.3.660 leaves a new layout without its parts.
    assert "netlist_to_layout" not in runtime.script
    assert "@" not in runtime.script
    assert not list((root / ".wafersmith").glob("layout-start*"))


async def test_a_layout_that_is_there_stays(tmp_path: Path) -> None:
    runtime, projects, project, root = begun(tmp_path)
    (root / "layout").mkdir(exist_ok=True)
    mine = root / "layout" / "first.mag"
    mine.write_text(PART, encoding="utf-8")
    with pytest.raises(ProjectError, match=re.escape(
            "layout/first.mag has a layout already. NanoMuck does not write over it. Go on with it "
            "in Magic. To start one from the drawing, write another layout file under Project "
            "settings, Analog layout & extraction.")):
        await layout_start.start(runtime, projects, project)
    assert mine.read_text(encoding="utf-8") == PART
    assert not runtime.script


async def test_a_layout_that_was_drawn_meanwhile_stays(tmp_path: Path) -> None:
    class Meanwhile(DrawnParts):
        async def run(self, command, cwd, on_output, cancel):
            result = await super().run(command, cwd, on_output, cancel)
            if command[-1].endswith("start.tcl"):
                (cwd / "layout").mkdir(exist_ok=True)
                (cwd / "layout" / "first.mag").write_text(PART, encoding="utf-8")
            return result

    runtime, projects, project, root = begun(tmp_path, Meanwhile())
    with pytest.raises(ProjectError, match="has a layout already"):
        await layout_start.start(runtime, projects, project)
    assert (root / "layout" / "first.mag").read_text(encoding="utf-8") == PART
    assert not (root / "layout" / "pfet_03v3_AAAAAA.mag").exists()


@pytest.mark.parametrize("text", [
    "magic\ntech gf180mcuD\n<< properties >>\nstring FIXED_BBOX 0 0 20 20\n<< end >>\n",
    "my notes about the layout\n"])
async def test_a_file_with_anything_else_in_it_stays(tmp_path: Path, text: str) -> None:
    runtime, projects, project, root = begun(tmp_path)
    (root / "layout").mkdir(exist_ok=True)
    (root / "layout" / "first.mag").write_text(text, encoding="utf-8")
    with pytest.raises(ProjectError, match="has a layout already"):
        await layout_start.start(runtime, projects, project)
    assert (root / "layout" / "first.mag").read_text(encoding="utf-8") == text


async def test_an_empty_file_of_magic_counts_as_no_layout(tmp_path: Path) -> None:
    runtime, projects, project, root = begun(tmp_path)
    (root / "layout").mkdir(exist_ok=True)
    (root / "layout" / "first.mag").write_text(
        "magic\ntech gf180mcuD\ntimestamp 1\n<< end >>\n", encoding="utf-8")
    assert (await layout_start.start(runtime, projects, project)).placed == 2


async def test_a_part_without_a_layout_is_named_by_its_kind(tmp_path: Path) -> None:
    """Magic itself says nothing about it, and each kind has another next step."""
    runtime, projects, project, _ = begun(tmp_path)
    runtime.block = CIRCUIT.replace(
        ".ends", "R9 A Y 1k\nXR1 A Y VSS my_resistor w=1u\nV1 A VSS 1.8\nB1 A VSS V = 1\n"
        "C2 A Y '2*cload'\nR3 A Y R=1k\nR4 A Y my_poly r=1k\nL1 A Y 1n\nJ1 A Y VSS jf\n.ends")
    result = await layout_start.start(runtime, projects, project)
    assert result.placed == 2
    assert result.missing == ["XR1 (my_resistor)", "R4 (my_poly)", "J1 (jf)"]
    assert result.ideal == ["R9 (1k)", "C2 ('2*cload')", "R3", "L1 (1n)"]
    assert result.simulation == ["V1", "B1"]
    assert "V1" not in runtime.netlist and "B1" not in runtime.netlist


async def test_a_drawing_of_ideal_parts_says_what_it_needs(tmp_path: Path) -> None:
    runtime, projects, project, root = begun(tmp_path, InTcl())
    runtime.block = circuit("R9 A Y 1k", "V1 A VSS 1.8")
    with pytest.raises(ProjectError, match=re.escape(
            "Magic cannot make any part of inverter.sch: R9 (1k), V1. Use parts of the process "
            "kit in the drawing.")):
        await layout_start.start(runtime, projects, project)
    assert not (root / "layout" / "first.mag").exists()


@pytest.mark.parametrize(("circuit", "said"), [
    (".subckt inverter\nXMN1 a b c c nfet_03v3 W=1u L=1u\n.ends\n",
     "inverter.sch has no pins. Place ipin, opin or iopin"),
    (".subckt inverter A Y\nV1 A Y 1.8\nL1 A Y 1n\n.ends\n",
     "inverter.sch has only parts for the simulation, such as V1."),
    (".subckt inverter A Y\n.ends\n", "inverter.sch has no parts yet."),
])
async def test_a_drawing_that_gives_no_layout_says_why(tmp_path: Path, circuit: str,
                                                       said: str) -> None:
    runtime, projects, project, _ = begun(tmp_path)
    runtime.block = circuit
    with pytest.raises(ProjectError, match=re.escape(said)):
        await layout_start.start(runtime, projects, project)
    assert not runtime.script


async def test_a_folder_behind_a_link_is_never_emptied(tmp_path: Path) -> None:
    """The work folder had a fixed name once, and what stood in it was deleted first."""
    runtime, projects, project, root = begun(tmp_path)
    mine = root / "layout" / "mine.mag"
    mine.parent.mkdir(exist_ok=True)
    mine.write_text(PART, encoding="utf-8")
    (root / ".wafersmith").mkdir(exist_ok=True)
    link(root / ".wafersmith" / "layout-start", root / "layout")
    await layout_start.start(runtime, projects, project)
    assert mine.read_text(encoding="utf-8") == PART


@pytest.mark.parametrize(("pdk", "drawn", "magic"), [
    ("gf180mcuD", "XC1 a b cap_mim_2f0fF c_width=1e-6", "XC1 a b cap_mim_2p0fF c_width=1e-6"),
    ("gf180mcuD", "XC1 a b cap_mim_2f0_m4m5_noshield m=1", "XC1 a b cap_mim_2p0fF m=1"),
    ("gf180mcuD", "XC1 a b cap_mim_1f5fF m=1", "XC1 a b cap_mim_1f5fF m=1"),
    ("sky130A", "XR1 a c b sky130_fd_pr__res_high_po W=1.41 L=7",
     "XR1 a c b sky130_fd_pr__res_high_po_1p41 W=1.41 L=7"),
    ("sky130A", "XR1 a c b sky130_fd_pr__res_xhigh_po W=1 L=7",
     "XR1 a c b sky130_fd_pr__res_xhigh_po W=1 L=7"),
    ("sky130A", "XR1 a c b sky130_fd_pr__res_high_po_0p35 W=0.35 L=7",
     "XR1 a c b sky130_fd_pr__res_high_po_0p35 W=0.35 L=7"),
])
def test_a_part_gets_the_name_of_magics_maker(pdk: str, drawn: str, magic: str) -> None:
    assert layout_start._for_magic(pdk, drawn) == magic  # noqa: SLF001


HALF = (".subckt half A Y VDD VSS\nXMN1 Y A VSS VSS nfet_03v3 L=0.28u W=0.5u m=1\nX2 A quarter\n"
        ".ends\n.subckt quarter A\nXM7 A A A A nfet_03v3 L=7u W=7u\n.ends\n")
WITH_HALF = circuit("X1 A Y VDD VSS half", "XM1 Y A VSS VSS nfet_03v3 L=1u W=1u",
                    "XM2 Y A VSS VSS nfet_03v3 L=2u W=1u", more=HALF)


async def test_an_inner_circuit_is_made_before_it_is_placed(tmp_path: Path) -> None:
    """It has the size then that it has in the end."""
    runtime, projects, project, root = begun(tmp_path, InTcl())
    runtime.block = WITH_HALF
    (root / "layout").mkdir(exist_ok=True)
    empty = "magic\ntech gf180mcuD\ntimestamp 1\n<< end >>\n"
    (root / "layout" / "quarter.mag").write_text(empty, encoding="utf-8")
    result = await layout_start.start(runtime, projects, project)
    assert re.findall(r"(?m)^C (.*)$", runtime.netlist) == ["quarter", "half", "first"]
    assert (result.kept, result.placed, result.missing) == ([], 6, [])
    assert apart(runtime.places())
    # A sheet that was saved with nothing in it is no layout of the person.
    assert "use nfet_03v3_w7l7  XM7" in (root / "layout" / "quarter.mag").read_text("utf-8")


@pytest.mark.parametrize(("folder", "line", "in_first", "middle"), [
    # Seen from the run, this is cells/ of the project.
    ("layout", "../../cells", "../../cells", ""),
    ("analog/layout", "../../../cells", "../../../cells", ""),
    ("layout", "{}", "{}", ""),
    # Not the block names the library but a part of it, in cells/ of the project.
    ("layout", "../../cells", "../../cells", "../cells"),
    ("analog/layout", "../../cells", "../../../cells", "../../cells")])
async def test_a_library_beside_the_project_is_read_and_never_written(
    tmp_path: Path, folder: str, line: str, in_first: str, middle: str,
) -> None:
    runtime, projects, project, root = begun(tmp_path, InTcl(), source=f"{folder}/first.mag")
    runtime.block = WITH_HALF
    beside = (root.parent / "cells").as_posix()
    line, in_first = line.format(beside), in_first.format(beside)
    half = root / folder / "half.mag"
    text = (f"magic\n<< metal1 >>\nrect 0 0 100 100\nuse logo  L1 {line}\nbox 0 0 30000 700\n"
            f"use nfet_03v3_w1l2  M1 {line}\nbox 0 0 10 10\n<< end >>\n")
    files = {  # the logo of the library is 150 um wide, that of the project is another cell
        **({half: PART.replace("<< end", f"use mid  D1 {middle}\nbox 0 0 30000 700\n<< end"),
            root / "cells" / "mid.mag": text} if middle else {half: text}),
        root.parent / "cells" / "logo.mag": PART.replace("10 10", "30000 700"),
        root.parent / "cells" / "nfet_03v3_w1l2.mag": PART,
        root / "cells" / "logo.mag": PART, root / "cells" / "nfet_03v3_w1l2.mag": PART}
    for file, text in files.items():
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text, encoding="utf-8")
    result = await layout_start.start(runtime, projects, project)
    assert (result.kept, result.placed) == (["half.mag"], 3)
    assert {file: file.read_text(encoding="utf-8") for file in files} == files
    assert runtime.told["written"] == ["first", "nfet_03v3_w1l1"]
    # The size that the lines of half.mag give: Magic looks no deeper.
    left, _, right, _ = runtime.places()["X1"]
    assert right - left == 30000
    assert apart(runtime.places())
    # XM2 has the name of a part of the library: the line leads to that one, so there is only one.
    first = (root / folder / "first.mag").read_text(encoding="utf-8")
    assert re.findall(r"(?m)^use .*$", first) == [
        "use half  X1", "use nfet_03v3_w1l1  XM1", f"use nfet_03v3_w1l2  XM2 {in_first}"]
    assert not (root / folder / "nfet_03v3_w1l2.mag").exists()
    assert renamed_in(root / folder / "first.mag") == []


def test_a_part_of_a_block_is_read_where_it_lies_in_the_project(tmp_path: Path) -> None:
    """The part of a part has its place in the run already, and its line in the copy is right.
    Beside the project lie others with the same names, where that line would lead from the file."""
    root = tmp_path.resolve() / "lab"
    work = root / ".wafersmith" / "run"
    files = {
        root / "layout" / "half.mag": "magic\nuse mid  M1 ../cells\nuse tap  T1\n"
                                      "use deep  D1 sub\n<< end >>\n",
        root / "cells" / "mid.mag": "magic\nuse tap  T1 ../layout\nuse deep  D1 ../layout/sub\n"
                                    "use old  O1 ../../cells\n<< end >>\n",
        root / "layout" / "tap.mag": "tap\n", root / "layout" / "sub" / "deep.mag": "deep\n",
        root / "old.mag": "old\n",  # older drawings have their parts in the main folder
        tmp_path / "tap.mag": "another\n", tmp_path / "sub" / "deep.mag": "another\n"}
    for file, text in files.items():
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text, encoding="utf-8")
    work.mkdir(parents=True)
    layout_start._bring(root, [root / "layout" / "half.mag"], work, set())  # noqa: SLF001
    copy = work / "from-project" / "cells" / "mid.mag"
    assert {name: (copy.parent / folder / f"{name}.mag").read_text(encoding="utf-8")
            for name, folder in layout_start.magic_parts.used(copy.read_text("utf-8"))} == {
        "tap": "tap\n", "deep": "deep\n", "old": "old\n"}


WITH_QUARTER = circuit("X1 A Y VDD VSS half", "X5 A quarter",
                       "XM1 Y A VSS VSS nfet_03v3 L=1u W=1u", more=HALF)


@pytest.mark.parametrize(("folder", "line", "middle"), [
    ("layout", "../../cells", ""), ("analog/layout", "../../../cells", ""), ("layout", "{}", ""),
    ("layout", "../../cells", "logo")])  # the logo of the library uses the other quarter
async def test_a_block_with_another_cell_of_the_same_name_is_named(
    tmp_path: Path, folder: str, line: str, middle: str,
) -> None:
    """Magic knows one cell with a name, and says nothing: the new quarter.mag held the drawing of
    the library and the new parts, and got another name when the layout was opened. A circuit that
    was made with Magic has its transistors in files of their own, and needs them as well."""
    runtime, projects, project, root = begun(tmp_path, InTcl(), source=f"{folder}/first.mag")
    runtime.block = WITH_QUARTER
    half, cells = root / folder / "half.mag", root.parent / "cells"
    files = {half: f"magic\nuse {middle or 'quarter'}  Q1 {line.format(cells.as_posix())}\n"
                   "<< end >>\n",
             cells / "quarter.mag": PART.replace(
                 "<< end", "use nfet_03v3_ABCDEF  M7\nbox 0 0 1800 1800\n<< end"),
             cells / "nfet_03v3_ABCDEF.mag": PART.replace("10 10", "1800 1800"),
             cells / "logo.mag": "magic\nuse quarter  Q1\n<< end >>\n"}
    for file, text in files.items():
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text, encoding="utf-8")
    with pytest.raises(ProjectError) as refused:
        await layout_start.start(runtime, projects, project)
    assert str(refused.value) == (
        f"{folder}/half.mag contains another cell with the name quarter: {cells / 'quarter.mag'}. "
        "So NanoMuck cannot make the circuit quarter of inverter.sch. Are both the same circuit? "
        f"Put a copy of quarter.mag beside {folder}/first.mag, and copies of its parts: "
        "nfet_03v3_ABCDEF.mag. Are they not? Give the circuit in the drawing another name. Then "
        "start the layout again.")
    assert not runtime.netlist
    assert {file: file.read_text(encoding="utf-8") for file in files} == files
    assert not (root / folder / "first.mag").exists()
    # It was placed far too small when only the first of these files had been copied.
    for name in ("quarter.mag", "nfet_03v3_ABCDEF.mag"):
        half.with_name(name).write_bytes((cells / name).read_bytes())
        if name == "quarter.mag":
            with pytest.raises(ProjectError, match=re.escape(
                    f"The file of a part is missing: {folder}/nfet_03v3_ABCDEF.mag, used in "
                    f"{folder}/quarter.mag. ")):
                await layout_start.start(runtime, projects, project)
            assert not (root / folder / "first.mag").exists()
    result = await layout_start.start(runtime, projects, project)
    assert (result.kept, result.placed) == (["half.mag", str(cells / "quarter.mag")], 3)
    left, low, right, high = runtime.places()["X5"]
    assert (right - left, high - low) == (1800, 1800)
    # The copy is the answer that both are the same: the line leads to the one of half.mag.
    first = half.with_name("first.mag")
    assert f"use quarter  X5 {line.format(cells.as_posix())}\n" in first.read_text("utf-8")
    assert renamed_in(first) == []
    assert {file: file.read_text(encoding="utf-8") for file in files} == files


def put(root: Path, files: dict[str, str]) -> None:
    """Writes drawings: their names, seen from the project, and their lines."""
    for name, lines in files.items():
        file = root / f"{name}.mag"
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(f"magic\ntimestamp 1\n<< metal1 >>\n{lines}\n<< end >>\n", encoding="utf-8")


BIG, SMALL = "rect 0 0 500 500", "rect 0 0 50 50"


@pytest.mark.parametrize(("there", "line"), [
    ("cells/", "../cells"), ("", "../cells"), ("", "")])  # older drawings have parts there
async def test_a_cell_of_the_same_name_in_the_project_is_named_too(tmp_path: Path, there: str,
                                                                   line: str) -> None:
    runtime, projects, project, root = begun(tmp_path, InTcl())
    runtime.block = WITH_QUARTER
    put(root, {"layout/half": f"use quarter  Q0 ../nowhere\nuse quarter  Q1 {line}",
               f"{there}quarter": BIG})
    with pytest.raises(ProjectError, match=re.escape(
            f"layout/half.mag contains another cell with the name quarter: {there}quarter.mag. So "
            "NanoMuck cannot make the circuit quarter of inverter.sch. Are both the same circuit? "
            "Put a copy of quarter.mag beside layout/first.mag. Are they not? ")):
        await layout_start.start(runtime, projects, project)
    assert not runtime.netlist and not (root / "layout" / "quarter.mag").exists()


@pytest.mark.parametrize("line", ["/mine/cells", "~/cells", "$HOME/cells", "$PDKPATH/libs.ref/mag"])
async def test_a_cell_of_the_same_name_where_only_magic_can_look_is_named(tmp_path: Path,
                                                                          line: str) -> None:
    runtime, projects, project, root = begun(tmp_path, InTcl())
    runtime.block = WITH_QUARTER
    put(root, {"layout/half": f"use quarter  Q1 {line}"})
    place = f", in {line}, where NanoMuck cannot look" if line[0] == "~" or "HOME" in line else ""
    with pytest.raises(ProjectError, match=re.escape(
            f"layout/half.mag contains another cell with the name quarter{place}. So NanoMuck "
            "cannot make the circuit quarter of inverter.sch. Give the circuit in the drawing "
            "another name. Then start the layout again.") + "$"):
        await layout_start.start(runtime, projects, project)
    assert not runtime.netlist


@pytest.mark.parametrize(("line", "said"), [
    ("~/cells", "NanoMuck could not look for quarter in ~/cells, which layout/half.mag uses. Look "
     "in Magic whether it is there. If it is, Magic may show it in the place of layout/quarter.mag."
     " Then give one of the two another name."),
    ("$HOME/cells\nuse logo  L1 $HOME/cells", "NanoMuck could not look for 2 parts: quarter in "
     "$HOME/cells, used in layout/half.mag; logo in $HOME/cells, used in layout/half.mag. Look in "
     "Magic whether they are there. Magic may show one of them in the place of layout/quarter.mag. "
     "Then give one of the two another name."),
    ("../cells", "")], ids=["home", "two", "a folder without it"])
async def test_an_own_layout_whose_name_another_one_looks_for_elsewhere_is_used(
        tmp_path: Path, line: str, said: str) -> None:
    """The start said that quarter.mag stands there as it was drawn, and nothing about ~/cells."""
    runtime, projects, project, root = begun(tmp_path, InTcl())
    runtime.block = WITH_QUARTER
    put(root, {"layout/half": f"use quarter  Q1 {line}", "layout/quarter": BIG})
    result = await layout_start.start(runtime, projects, project)
    assert (result.kept, result.notice) == (["half.mag", "quarter.mag"], said)
    assert "use quarter  X5\n" in (root / "layout" / "first.mag").read_text(encoding="utf-8")


@pytest.mark.parametrize(("files", "name"), [
    ({"layout/half": "use quarter  Q1"}, ""),
    ({"layout/half": "use quarter  Q1", "layout/quarter": ""}, ""),   # saved with nothing in it
    ({"layout/half": "use quarter  Q1 layout"}, ""),   # as Magic wrote it in the main folder
    ({"layout/half": "use mid  D1 ../cells", "cells/mid": "use quarter  Q1"}, ""),
    ({"layout/half": "use quarter  Q1 ../cells"}, "cells/quarter.mag, used in layout/half.mag"),
    ({"layout/half": "use mid  D1 ../cells", "cells/mid": "use quarter  Q1 sub"},
     "cells/sub/quarter.mag, used in cells/mid.mag")],
    ids=["beside", "empty", "from the main folder", "deeper", "in a folder", "in a folder deeper"])
async def test_a_cell_without_a_file_is_the_new_circuit_only_where_that_will_lie(
        tmp_path: Path, files: dict, name: str) -> None:
    """In another folder a part is missing. What Magic shows there later is not known."""
    runtime, projects, project, root = begun(tmp_path, InTcl())
    runtime.block, runtime.absent = WITH_QUARTER, ("quarter.mag",)
    put(root, files)
    if "layout/quarter" in files:
        (root / "layout" / "quarter.mag").write_text("magic\n<< end >>\n", encoding="utf-8")
    if name:
        with pytest.raises(ProjectError, match=re.escape(f"part is missing: {name}. Without it")):
            await layout_start.start(runtime, projects, project)
        assert not runtime.netlist and not (root / "layout" / "first.mag").exists()
        return
    result = await layout_start.start(runtime, projects, project)
    assert (result.kept, result.placed) == (["half.mag"], 4)
    assert "  XM7" in (root / "layout" / "quarter.mag").read_text(encoding="utf-8")


SAME = {"cells": "../cells", "../cells": "../../cells"}


@pytest.mark.parametrize("cells", SAME)
@pytest.mark.parametrize(("files", "copies"), [
    ({"layout/half": "use quarter  Q1 LINE", "CELLS/quarter": BIG}, ["quarter"]),
    ({"layout/half": "use quarter  Q1 LINE", "CELLS/quarter": f"{BIG}\nuse tap  T1",
      "CELLS/tap": SMALL}, ["quarter", "tap"]),
    # The transistor of quarter has the size of XM1, so it is the same cell.
    ({"layout/half": "use quarter  Q1 LINE", "CELLS/quarter": f"{BIG}\nuse nfet_03v3_w1l1  M1",
      "CELLS/nfet_03v3_w1l1": SMALL}, ["quarter", "nfet_03v3_w1l1"]),
    ({"layout/half": "use mid  D1 ../parts", "parts/mid": "use quarter  Q1 LINE",
      "CELLS/quarter": BIG}, ["quarter"])],
    ids=["one file", "with a part", "with a transistor of the drawing", "through a part"])
async def test_a_copy_beside_the_layout_is_the_cell_that_the_own_layout_names(
        tmp_path: Path, cells: str, files: dict, copies: list) -> None:
    """Magic takes a copy in another folder for another cell, also when both files are the same. It
    gave quarter and tap another name when the layout was opened."""
    runtime, projects, project, root = begun(tmp_path, InTcl())
    runtime.block, line = WITH_QUARTER, SAME[cells]
    put(root, {name.replace("CELLS", cells): text.replace("LINE", line)
               for name, text in files.items()})
    for name in copies:
        file = root / "layout" / f"{name}.mag"   # Magic writes the time of the save into it
        file.write_text((root / cells / file.name).read_text("utf-8").replace(
            "timestamp 1\n", "timestamp 9\n"), encoding="utf-8")
    result = await layout_start.start(runtime, projects, project)
    first = root / "layout" / "first.mag"
    fet = "nfet_03v3_w1l1"
    assert re.findall(r"(?m)^use .*$", first.read_text(encoding="utf-8")) == [
        "use half  X1", f"use quarter  X5 {line}",
        f"use {fet}  XM1" + f" {line}" * (fet in copies)]
    left, low, right, high = runtime.places()["X5"]
    assert (right - left, high - low) == (500, 500)
    assert (renamed_in(first), runtime.told["renamed"]) == ([], [])
    quarter = "cells/quarter.mag" if cells == "cells" else str(root.parent / "cells/quarter.mag")
    assert (result.kept, result.placed) == (["half.mag", quarter], 3)


@pytest.mark.parametrize("cells", SAME)
async def test_two_own_layouts_that_name_the_same_cell_and_a_copy_are_one_cell(
        tmp_path: Path, cells: str) -> None:
    runtime, projects, project, root = begun(tmp_path, InTcl())
    runtime.block = WITH_QUARTER.replace(".ends", "X6 A other\n.ends", 1) + (
        ".subckt other A\nXM8 A A A A nfet_03v3 L=7u W=7u\n.ends\n")
    lines = f"use quarter  Q1 {SAME[cells]}"
    put(root, {"layout/half": lines, "layout/other": lines, f"{cells}/quarter": BIG,
               "layout/quarter": BIG})
    assert (await layout_start.start(runtime, projects, project)).placed == 4
    first = root / "layout" / "first.mag"
    assert re.findall(r"(?m)^use quarter.*$", first.read_text(encoding="utf-8")) == [
        f"use quarter  X5 {SAME[cells]}"]
    assert (renamed_in(first), runtime.told["renamed"]) == ([], [])


FAR = ("layout/first.mag and layout/half.mag use ../cells/quarter.mag, which lies outside the "
       "project.")
INSIDE = " Drawing works. The check (DRC + Extract + LVS) needs that folder inside the project."


@pytest.mark.parametrize("cells", SAME)
async def test_the_start_says_at_once_what_the_check_will_say(tmp_path: Path, cells: str) -> None:
    """The person did what the message asked for, and the check then could not read a part."""
    runtime, projects, project, root = begun(tmp_path, InTcl())
    runtime.block = WITH_QUARTER
    put(root, {"layout/half": f"use quarter  Q1 {SAME[cells]}", f"{cells}/quarter": BIG,
               "layout/quarter": BIG})
    notice = (await layout_start.start(runtime, projects, project)).notice
    _, job = await run_job(LayoutVerificationAdapter, DrawnCircuit(), projects, project)
    if cells == "cells":
        assert (notice, job.status, job.error) == ("", "succeeded", None)
        return
    assert notice == FAR + INSIDE
    assert job.error == (f"{FAR} The check reads only files of the project. Put that folder into "
                         "the project, and give its place in Magic.")


@pytest.mark.parametrize(("source", "lines", "files", "said"), [
    ("layout/first.mag", "use logo  L1 ../..", ["../logo"],
     "layout/half.mag uses ../logo.mag, which lies outside the project. Drawing works. The check "
     "(DRC + Extract + LVS) needs that file inside the project."),
    ("layout/first.mag", "use logo  L1 ../..\nuse tap  T1 ../../cells", ["../logo", "../cells/tap"],
     "layout/half.mag uses ../logo.mag and ../cells/tap.mag, which lie outside the project. "
     "Drawing works. The check (DRC + Extract + LVS) needs these files inside the project."),
    # Magic looks from the folder of the copy, and not from the project folder.
    ("first.mag", "use logo  L1 ../cells", ["../cells/logo"],
     "half.mag uses ../cells/logo.mag, which lies outside the project." + INSIDE),
    ("layout/first.mag", "use logo  L1 ../cells", ["../cells/logo"],
     "layout/half.mag uses ../cells/logo.mag, which lies outside the project." + INSIDE)],
    ids=["beside the project", "two files", "main folder", "from the main folder"])
async def test_the_start_says_what_the_check_needs_inside_the_project(
        tmp_path: Path, source: str, lines: str, files: list, said: str) -> None:
    runtime, projects, project, root = begun(tmp_path, InTcl(), source=source)
    runtime.block = WITH_HALF
    put(root, {Path(source).with_name("half").as_posix(): lines, **dict.fromkeys(files, BIG)})
    assert (await layout_start.start(runtime, projects, project)).notice == said
    _, job = await run_job(LayoutVerificationAdapter, DrawnCircuit(), projects, project)
    assert job.error.partition(" The check ")[0] == said.partition(" Drawing works.")[0]


@pytest.mark.parametrize("shape", [BIG, SMALL], ids=["the same", "another cell"])
async def test_the_start_takes_no_other_file_for_a_part_of_a_library(
        tmp_path: Path, shape: str) -> None:
    """It placed half.mag with the logo.mag of the main folder in it, and said nothing."""
    class Seen(InTcl):
        async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
            if command[-1].endswith("start.tcl"):
                work = (cwd / command[-1]).parent
                line = re.search(r"use logo  L1 (\S+)", (work / "half.mag").read_text("utf-8"))[1]
                self.logo = (work / line / "logo.mag").resolve()
                self.shown = self.logo.read_text("utf-8")
            return await super().run(command, cwd, on_output, cancel)

    runtime, projects, project, root = begun(tmp_path, Seen())
    runtime.block = WITH_HALF
    put(root, {"layout/half": "use logo  L1 ../../cells", "../cells/logo": BIG, "logo": shape})
    notice = (await layout_start.start(runtime, projects, project)).notice
    # The same cell in the main folder is a part of the project, so the run has a copy of it.
    assert runtime.logo.name == "logo.mag" and runtime.shown == (
        root.parent / "cells" / "logo.mag").read_text("utf-8")
    assert (runtime.logo == (root.parent / "cells" / "logo.mag").resolve()) == (shape == SMALL)
    assert not [file for file in root.glob("layout/*.mag")
                if "from-project" in file.read_text("utf-8")]
    said = "layout/half.mag uses ../cells/logo.mag, which lies outside the project."
    assert notice == ("" if shape == BIG else said + INSIDE)
    _, job = await run_job(LayoutVerificationAdapter, DrawnCircuit(), projects, project)
    assert (job.error or "").partition(" The check ")[0] == ("" if shape == BIG else said)


@pytest.mark.parametrize("answer", ["in the kit", "no answer"])
async def test_a_part_that_the_check_may_find_is_not_announced(tmp_path: Path, answer: str) -> None:
    class Kit(InTcl):
        async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
            if command[0] == "find":
                if answer == "no answer":
                    raise RuntimeUnavailable("The Linux part was stopped.")
                await on_output("/pdk/gf180mcuD/libs.ref/gf180mcu_fd_pr/mag/logo.mag")
            return await super().run(command, cwd, on_output, cancel)

    runtime, projects, project, root = begun(tmp_path, Kit())
    runtime.block = WITH_HALF
    put(root, {"layout/half": "use logo  L1 ../../cells", "../cells/logo": BIG})
    result = await layout_start.start(runtime, projects, project)
    assert (result.kept, result.notice) == (["half.mag"], "")
    assert (root / "layout" / "first.mag").is_file()


async def test_two_own_layouts_that_differ_about_a_cell_are_no_new_fault(tmp_path: Path) -> None:
    """They named two cells tap before. The copy of quarter is the same as the second one."""
    runtime, projects, project, root = begun(tmp_path, InTcl())
    runtime.block = WITH_QUARTER.replace(".ends", "X6 A other\n.ends", 1) + (
        ".subckt other A\nXM8 A A A A nfet_03v3 L=7u W=7u\n.ends\n")
    put(root, {"layout/half": "use tap  T1 ../cells\nuse quarter  Q1 ../cells",
               "layout/other": "use tap  T1 ../parts\nuse quarter  Q1 ../parts",
               "layout/quarter": SMALL, "cells/quarter": BIG, "parts/quarter": SMALL,
               "cells/tap": BIG, "parts/tap": SMALL})
    result = await layout_start.start(runtime, projects, project)
    assert (result.kept, result.placed) == (["half.mag", "parts/quarter.mag", "other.mag"], 4)
    first = root / "layout" / "first.mag"
    assert "use quarter  X5 ../parts\n" in first.read_text(encoding="utf-8")
    assert set(renamed_in(first)) == {"tap", "quarter"}


@pytest.mark.parametrize(("theirs", "mine", "said"), [
    (BIG, SMALL, "It differs from layout/quarter.mag"),
    (f"{BIG}\nuse tap  T1", f"{BIG}\nuse tap  T1",
     "Its part CELLS/tap.mag differs from layout/tap.mag")], ids=["it", "its part"])
@pytest.mark.parametrize("cells", SAME)
@pytest.mark.parametrize("answer", ["the same", "not the same"])
async def test_an_own_layout_and_another_drawing_with_its_name_are_named(
        tmp_path: Path, cells: str, theirs: str, mine: str, said: str, answer: str) -> None:
    """The start placed the one in cells/ and said that quarter.mag stands there as it was drawn.
    Whatever a person does of what the message says, the layout starts then."""
    runtime, projects, project, root = begun(tmp_path, InTcl())
    runtime.block = WITH_QUARTER
    put(root, {"layout/half": f"use quarter  Q1 {SAME[cells]}", f"{cells}/quarter": theirs,
               "layout/quarter": mine, f"{cells}/tap": BIG, "layout/tap": SMALL})
    named = cells if cells == "cells" else (root.parent / "cells").as_posix()
    with pytest.raises(ProjectError) as refused:
        await layout_start.start(runtime, projects, project)
    assert str(refused.value).replace("\\", "/") == (
        f"layout/half.mag contains another cell with the name quarter: {named}/quarter.mag. "
        f"{said.replace('CELLS', named)}, and Magic knows only one cell with each name. So the "
        "layout was not started. Are both the same circuit? Keep the right file, and put a copy "
        "of it in the place of the other. Are they not? Give the circuit in the drawing and "
        "layout/quarter.mag the same new name. Then start the layout again.")
    assert not runtime.netlist and not (root / "layout" / "first.mag").exists()
    if answer == "the same":
        name = "tap.mag" if "tap" in mine else "quarter.mag"
        (root / cells / name).write_bytes((root / "layout" / name).read_bytes())
    else:
        runtime.block = WITH_QUARTER.replace("quarter", "eighth")
        (root / "layout" / "quarter.mag").rename(root / "layout" / "eighth.mag")
    assert (await layout_start.start(runtime, projects, project)).placed == 3
    assert "quarter" not in renamed_in(root / "layout" / "first.mag")


async def test_a_cell_of_the_same_name_is_found_through_a_part_in_the_main_folder(
    tmp_path: Path) -> None:
    runtime, projects, project, root = begun(tmp_path, InTcl())
    runtime.block, library = WITH_QUARTER, root.parent / "cells" / "quarter.mag"
    for file, text in {root / "layout" / "half.mag": "magic\nuse mid  D1 ../cells\n<< end >>\n",
                       root / "mid.mag": "magic\nuse quarter  Q1 ../cells\n<< end >>\n",
                       library: PART}.items():
        file.parent.mkdir(exist_ok=True)
        file.write_text(text, encoding="utf-8")
    with pytest.raises(ProjectError, match=re.escape(
            f"layout/half.mag contains another cell with the name quarter: {library}. ")):
        await layout_start.start(runtime, projects, project)


def test_the_files_to_copy_are_those_that_the_copy_does_not_find(tmp_path: Path) -> None:
    root, library = tmp_path.resolve() / "lab", tmp_path.resolve() / "cells"
    files = {library / "quarter.mag": "magic\nuse a  A1\nuse b  B1 sub\nuse here  H1\n"
                                      f"use far  F1 {library.as_posix()}/far\n"
                                      "use kit  K1 $PDKPATH\nuse gone  G1\n<< end >>\n",
             library / "a.mag": "magic\nuse c  C1\nuse a2  A2\n<< end >>\n",
             library / "sub" / "b.mag": "magic\nuse c  C1 ..\n<< end >>\n",
             **{library / f"{name}.mag": PART for name in ("a2", "c", "here", "far/far")},
             root / "layout" / "here.mag": PART}
    for file, text in files.items():
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text, encoding="utf-8")
    copies, others = layout_start._to_copy(  # noqa: SLF001
        root, library / "quarter.mag", root / "layout")
    assert (copies, others) == (["a.mag", "sub/b.mag", "c.mag", "a2.mag"], {})


TAP = PART.replace("10 10", "1800 1800")


@pytest.mark.parametrize(("files", "copies", "said"), [
    ({"tap": TAP}, "", "layout/tap.mag is another cell than BESIDE/tap.mag, which quarter.mag "
                       "uses. Give one of the two another name in Magic"),
    ({"tap": TAP, "via": PART}, "\nuse via  V1",
     "layout/tap.mag is another cell than BESIDE/tap.mag, which quarter.mag uses. Give one of the "
     "two another name in Magic"),
    # The part of a part, behind a cell that is the same in both folders.
    ({"tap": "magic\nuse deep  D1\n<< end >>\n", "deep": TAP}, "",
     "layout/deep.mag is another cell than BESIDE/deep.mag, which quarter.mag uses. Give one of "
     "the two another name in Magic"),
    ({"tap": TAP, "deep": TAP}, "\nuse deep  D1",
     "these files are other cells than the parts of quarter.mag with the same names: "
     "layout/tap.mag, layout/deep.mag. Give them other names in Magic")],
    ids=["one", "with a part to copy", "behind the same cell", "two"])
async def test_another_cell_with_the_name_of_a_part_beside_the_layout_is_named(
        tmp_path: Path, files: dict, copies: str, said: str) -> None:
    """The message named only quarter.mag. The layout then started with the wrong tap in it, 10 wide
    in place of 1800, and nothing said so. With new names other files have to be copied, so the
    first message names none, and the second one all of them."""
    runtime, projects, project, root = begun(tmp_path, InTcl())
    runtime.block, library = WITH_QUARTER, root.parent / "cells"
    beside = {"half": "magic\nuse quarter  Q1 ../../cells\n<< end >>\n", "deep": PART,
              "tap": files["tap"] if "deep" in files and not copies else PART}
    for file, text in {library / "quarter.mag": f"magic\nuse tap  A1{copies}\n<< end >>\n",
                       **{library / f"{name}.mag": text for name, text in files.items()},
                       **{root / "layout" / f"{name}.mag": text for name, text in beside.items()}
                       }.items():
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text, encoding="utf-8")
    with pytest.raises(ProjectError) as refused:
        await layout_start.start(runtime, projects, project)
    assert str(refused.value).replace("\\", "/") == (
        f"layout/half.mag contains another cell with the name quarter: {library.as_posix()}/"
        "quarter.mag. So NanoMuck cannot make the circuit quarter of inverter.sch. Are both the "
        f"same circuit? If they are: {said.replace('BESIDE', library.as_posix())}, and start the "
        "layout again. The message then names the files to copy. Are they not? Give the circuit in "
        "the drawing another name. Then start the layout again.")
    for name in ("tap", "deep"):
        (root / "layout" / f"{name}.mag").rename(root / "layout" / f"{name}2.mag")
    with pytest.raises(ProjectError) as refused:
        await layout_start.start(runtime, projects, project)
    named = str(refused.value).partition("copies of its parts: ")[2].partition(". Are")[0]
    assert sorted(named.split(", ")) == sorted(f"{name}.mag" for name in files)
    for name in ("quarter.mag", *named.split(", ")):
        (root / "layout" / name).write_bytes((library / name).read_bytes())
    assert (await layout_start.start(runtime, projects, project)).placed == 3


def test_the_same_part_saved_at_another_time_is_no_other_cell(tmp_path: Path) -> None:
    """Magic writes the time into a file. A place where the copy finds the very file needs none."""
    root, library = tmp_path.resolve() / "lab", tmp_path.resolve() / "lab" / "cells"
    files = {library / "quarter.mag": "magic\nuse tap  A1\nuse old  O1\n<< end >>\n",
             library / "tap.mag": "magic\ntech gf180mcuD\ntimestamp 1700000000\n<< end >>\n",
             root / "layout" / "tap.mag": "magic\r\ntech gf180mcuD\r\ntimestamp 1766700000\r\n"
                                          "<< end >>\r\n",
             root / "old.mag": PART}
    for file, text in files.items():
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(text.encode())
    assert layout_start._to_copy(  # noqa: SLF001
        root, library / "quarter.mag", root / "layout") == ([], {})


ONE = ("The file of a part is missing: {0}, used in {1}. Without it your own layout is not "
       "complete, so the new one was not started. Put the file there, and start the layout again. "
       "Do you not have it any more? Open {1} in Magic, and put a new part in its place.")


@pytest.mark.parametrize(("files", "said"), [
    ({"layout/half.mag": "use nfet_A  M1"}, ONE.format("layout/nfet_A.mag", "layout/half.mag")),
    ({"layout/half.mag": "use nfet_A  M1 ../cells"},
     ONE.format("cells/nfet_A.mag", "layout/half.mag")),
    ({"layout/half.mag": "use mid  D1 ../cells", "cells/mid.mag": "use nfet_A  M1"},
     ONE.format("cells/nfet_A.mag", "cells/mid.mag")),
    ({"layout/half.mag": "use mid  D1 ../../cells", "../cells/mid.mag": "use nfet_A  M1"},
     ONE.format("BESIDE/cells/nfet_A.mag", "BESIDE/cells/mid.mag")),
    ({"layout/half.mag": "use nfet_A  M1 /elsewhere/cells"},
     ONE.format("/elsewhere/cells/nfet_A.mag", "layout/half.mag")),
    ({"layout/half.mag": "use nfet_A  M1\nuse nfet_A  M2\nuse mid  D1 ../cells\nuse pfet_B  M3",
      "cells/mid.mag": "use nfet_C  M1"},
     "The files of 3 parts are missing: layout/nfet_A.mag, used in layout/half.mag; "
     "layout/pfet_B.mag, used in layout/half.mag; cells/nfet_C.mag, used in cells/mid.mag. Without "
     "them your own layout is not complete, so the new one was not started. Put the files there, "
     "and start the layout again. Do you not have them any more? Open the layouts that use them in "
     "Magic, and put new parts in their place."),
], ids=["beside", "folder", "deeper", "library", "full path", "three"])
async def test_a_block_that_lacks_a_part_is_not_placed_without_it(tmp_path: Path, files: dict,
                                                                  said: str) -> None:
    """The layout started with the block far too small, and nothing said so."""
    runtime, projects, project, root = begun(tmp_path, InTcl())
    runtime.block, runtime.absent = WITH_HALF, ("nfet_A.mag",)
    for name, uses in files.items():
        file = root / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(f"magic\n<< metal1 >>\nrect 0 0 9 9\n{uses}\n<< end >>\n", encoding="utf-8")
    with pytest.raises(ProjectError) as refused:
        await layout_start.start(runtime, projects, project)
    assert str(refused.value).replace("\\", "/") == said.replace("BESIDE", root.parent.as_posix())
    assert not runtime.netlist and not (root / "layout" / "first.mag").exists()


async def test_a_part_that_the_kit_has_or_that_is_made_now_is_not_missing(tmp_path: Path) -> None:
    class Kit(InTcl):
        async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
            if command[0] == "find":
                self.asked = [word for word in command if word.endswith(".mag")]
                await on_output("/pdk/gf180mcuD/libs.ref/gf180mcu_fd_pr/mag/pnp_10p00x10p00.mag")
            return await super().run(command, cwd, on_output, cancel)

    runtime, projects, project, root = begun(tmp_path, Kit())
    runtime.block = WITH_QUARTER
    (root / "layout").mkdir(exist_ok=True)
    (root / "layout" / "half.mag").write_text(
        "magic\n<< metal1 >>\nrect 0 0 9 9\nuse pnp_10p00x10p00  Q1\nuse logo  L1 /elsewhere\n"
        "use pnp_05p00x05p00  Q2 $PDKPATH/libs.ref/mag\nuse mine  M1 ~/cells\nuse quarter  Q3\n"
        "<< end >>\n",
        encoding="utf-8")
    result = await layout_start.start(runtime, projects, project)
    assert (result.kept, result.placed) == (["half.mag"], 4)
    assert runtime.asked == ["logo.mag", "pnp_05p00x05p00.mag", "pnp_10p00x10p00.mag"]
    assert result.notice == NOT_LOOKED.format("mine", "~/cells")


NOT_LOOKED = ("NanoMuck could not look for {0} in {1}, which layout/half.mag uses. Look in Magic "
              "whether it is there.")


@pytest.mark.parametrize(("uses", "said"), [
    ("use nfet_A  M1 ~/cells", NOT_LOOKED.format("nfet_A", "~/cells")),
    ("use nfet_A  M1 $HOME/cells\nuse nfet_A  M2 $HOME/cells",
     NOT_LOOKED.format("nfet_A", "$HOME/cells")),
    ("use nfet_A  M1 ~/cells\nuse mid  D1 ../cells",
     "NanoMuck could not look for 2 parts: nfet_A in ~/cells, used in layout/half.mag; pfet_B in "
     "$LIB, used in cells/mid.mag. Look in Magic whether they are there."),
    ("use nfet_03v3_w7l7  M1 $PDKPATH/libs.ref/mag", "")],
    ids=["home", "twice", "deeper", "of the kit"])
async def test_a_part_that_only_magic_can_look_for_is_said(tmp_path: Path, uses: str, said: str
                                                           ) -> None:
    """The block stood in the new layout without its transistor, and nothing said so."""
    runtime, projects, project, root = begun(tmp_path, InTcl())
    runtime.block = WITH_HALF
    for name, text in {"layout/half": uses, "cells/mid": "use pfet_B  M1 $LIB"}.items():
        file = root / f"{name}.mag"
        file.parent.mkdir(exist_ok=True)
        file.write_text(f"magic\n<< metal1 >>\nrect 0 0 9 9\n{text}\n<< end >>\n",
                        encoding="utf-8")
    result = await layout_start.start(runtime, projects, project)
    assert (result.kept, result.notice) == (["half.mag"], said)
    assert (root / "layout" / "first.mag").is_file()


@pytest.mark.parametrize(("uses", "said"), [
    ("use pnp_old  Q1 $PDKPATH/libs.ref/mag",
     "layout/half.mag uses a part that the process kit does not have: pnp_old. Without it your own "
     "layout is not complete, so the new one was not started. Open layout/half.mag in Magic, and "
     "put another part in its place."),
    ("use res_old  R1 $PDKPATH/libs.ref/mag\nuse pnp_old  Q1 $PDKPATH/libs.ref/mag\nuse nfet_A  M1",
     "layout/half.mag uses parts that the process kit does not have: pnp_old, res_old. Without "
     "them your own layout is not complete, so the new one was not started. Open layout/half.mag "
     "in Magic, and put other parts in their place."),
], ids=["one", "two"])
async def test_a_block_with_a_part_of_another_kit_is_not_placed_without_it(
        tmp_path: Path, uses: str, said: str) -> None:
    """Nobody has to put a file into the process kit: another part belongs there."""
    runtime, projects, project, root = begun(tmp_path, InTcl())
    runtime.block, runtime.absent = WITH_HALF, ("pnp_old.mag", "res_old.mag")
    (root / "layout").mkdir(exist_ok=True)
    (root / "layout" / "half.mag").write_text(f"magic\n{uses}\n<< end >>\n", encoding="utf-8")
    with pytest.raises(ProjectError) as refused:
        await layout_start.start(runtime, projects, project)
    assert str(refused.value) == said
    assert not runtime.netlist and not (root / "layout" / "first.mag").exists()


async def test_a_stop_while_the_kit_is_asked_for_a_part_is_a_stop(tmp_path: Path) -> None:
    class Slow(InTcl):
        async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
            if command[0] == "find":
                await layout_start.stop_all(0)
            return await super().run(command, cwd, on_output, cancel)

    runtime, projects, project, root = begun(tmp_path, Slow())
    runtime.block = WITH_HALF
    (root / "layout").mkdir(exist_ok=True)
    (root / "layout" / "half.mag").write_text("magic\nuse nfet_A  M1\n<< end >>\n",
                                              encoding="utf-8")
    with pytest.raises(ProjectError, match=re.escape(layout_start.STOPPED)):
        await layout_start.start(runtime, projects, project)


async def test_a_block_with_too_many_parts_is_not_placed_without_some(tmp_path: Path,
                                                                      monkeypatch) -> None:
    runtime, projects, project, root = begun(tmp_path, InTcl())
    runtime.block = WITH_HALF
    (root / "layout").mkdir(exist_ok=True)
    for name, text in {"half": "magic\nuse a  A1\nuse b  B1\n<< end >>\n", "a": PART,
                       "b": PART}.items():
        (root / "layout" / f"{name}.mag").write_text(text, encoding="utf-8")
    monkeypatch.setattr(layout_start.magic_parts, "MOST_PARTS", 1)
    with pytest.raises(ProjectError, match=re.escape(
            "layout/half.mag has more than 1 different parts. NanoMuck cannot start a layout with "
            "so many. Add the parts of the drawing by hand in Magic.")):
        await layout_start.start(runtime, projects, project)
    assert not (root / "layout" / "first.mag").exists()


@pytest.mark.parametrize("line", ["../../cells", ""])   # "": it would stand in itself
async def test_a_cell_with_the_name_of_the_layout_file_is_named(tmp_path: Path, line: str) -> None:
    runtime, projects, project, root = begun(tmp_path, InTcl())
    runtime.block = WITH_HALF
    library = root.parent / "cells" / "first.mag"
    for file, text in {library: PART, root / "layout" / "half.mag":
                       f"magic\nuse first  F1 {line}\n<< end >>\n"}.items():
        file.parent.mkdir(exist_ok=True)
        file.write_text(text, encoding="utf-8")
    with pytest.raises(ProjectError, match=re.escape(
            f"layout/half.mag contains another cell with the name first"
            f"{f': {library}' if line else ''}. The layout "
            "file has this name, too. Give the layout file another name under Project settings, "
            "Analog layout & extraction, and start the layout again.") + "$"):
        await layout_start.start(runtime, projects, project)
    assert library.read_text(encoding="utf-8") == PART and not runtime.netlist


async def test_a_circuit_with_the_name_of_a_cell_of_the_kit_is_named(tmp_path: Path) -> None:
    runtime, projects, project, root = begun(tmp_path, InTcl())
    runtime.block = circuit("X5 A quarter", more=HALF)
    cell = tmp_path / "pdks" / "quarter.mag"
    cell.parent.mkdir()
    cell.write_text(PART, encoding="utf-8")
    runtime.kit = {"quarter": (cell, cell.as_posix())}
    with pytest.raises(ProjectError, match=re.escape(
            "Magic has another cell with the name quarter already, for example from the process "
            "kit. So NanoMuck cannot make the circuit quarter of inverter.sch. Give the circuit in "
            "the drawing another name. Then start the layout again.") + "$"):
        await layout_start.start(runtime, projects, project)
    assert cell.read_text(encoding="utf-8") == PART
    assert not (root / "layout" / "first.mag").exists()


async def test_a_block_whose_file_has_other_capitals_is_not_written(tmp_path: Path) -> None:
    runtime, projects, project, root = begun(tmp_path, InTcl())
    runtime.block = WITH_HALF
    (root / "layout").mkdir(exist_ok=True)
    mine = root / "layout" / "HALF.mag"
    mine.write_text(PART.replace("10 10", "5000 5000"), encoding="utf-8")
    result = await layout_start.start(runtime, projects, project)
    if sys.platform == "win32":  # one name there, as on the drives of Windows in WSL
        assert (result.kept, result.placed) == (["half.mag"], 3)
    assert mine.read_text(encoding="utf-8") == PART.replace("10 10", "5000 5000")


THEIRS = (r"^This file changed while Magic made the parts: \S*{}\.mag\. So the layout was not "
          r"started\. Look at the file, and then start again\.$")
OURS = (r"^Magic saved more than the new parts: {}\.mag\. Nothing in your project was changed, "
        r"and the layout was not started\. Try it with another version of Magic: choose that under "
        r"Design suite\.$")


@pytest.mark.parametrize(("changed", "said"), [
    ("kit", THEIRS.format("pnp")), ("library", THEIRS.format("logo")),
    ("block", THEIRS.format("layout/half")), ("copy and block", THEIRS.format("layout/half")),
    ("copy", OURS.format("its copy of layout/half")), ("more", OURS.format("extra")),
    ("same copy", OURS.format("its copy of layout/half")),
    ("copy and library", THEIRS.format("logo"))])
async def test_a_start_that_changed_another_file_is_refused(tmp_path: Path, changed: str,
                                                            said: str) -> None:
    """The list of the script is compared with what was written. The folder of the run is gone
    when the person reads this, so no file in it is named."""
    class Also(InTcl):
        async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
            result = await super().run(command, cwd, on_output, cancel)
            if command[-1].endswith("start.tcl"):
                folder = (cwd / command[-1]).parent
                for part, file in {"copy": folder / "half.mag", "more": folder / "extra.mag",
                                   "block": root / "layout" / "half.mag"}.items():
                    if part in changed.split() and "same" not in changed:
                        file.write_text("changed\n", encoding="utf-8")
            return result

    runtime, projects, project, root = begun(tmp_path, Also())
    runtime.block = WITH_HALF.replace(".ends", "XQ1 VSS A Y pnp\n.ends", 1)
    kit, logo = tmp_path / "pdks" / "pnp.mag", root.parent / "cells" / "logo.mag"
    for file, text in {kit: PART, logo: PART, root / "layout" / "half.mag":
                       "magic\nuse logo  L1 ../../cells\n<< end >>\n"}.items():
        file.parent.mkdir(exist_ok=True)
        file.write_text(text, encoding="utf-8")
    runtime.kit = {"pnp": (kit, kit.with_suffix("").as_posix())}
    if touched := {"kit": f"close [open {{{kit.as_posix()}}} w]", "same": "file mtime half.mag 9",
                   "library": f"close [open {{{logo.as_posix()}}} w]"}.get(
                       "same" if "same" in changed else changed.split()[-1]):
        runtime.more = ("rename writeall real_writeall\nproc writeall {how cell} {\n"
                        f"  real_writeall $how $cell\n  {touched}\n}}")
    with pytest.raises(ProjectError, match=said):
        await layout_start.start(runtime, projects, project)
    assert not (root / "layout" / "first.mag").exists()


async def test_a_new_part_that_magic_did_not_write_is_missed(tmp_path: Path) -> None:
    """Without it the layout would open with a hole."""
    class Full(InTcl):
        async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
            result = await super().run(command, cwd, on_output, cancel)
            if command[-1].endswith("start.tcl"):
                (cwd / command[-1]).with_name("nfet_03v3_w1l1.mag").unlink()
                await on_output("Can't write file: No space")
            return result

    runtime, projects, project, root = begun(tmp_path, Full())
    runtime.block = WITH_HALF
    with pytest.raises(ProjectError, match="parts of inverter.sch: Can't write file: No space"):
        await layout_start.start(runtime, projects, project)
    assert not (root / "layout" / "first.mag").exists()


async def test_a_block_of_the_person_is_placed_with_its_real_size(tmp_path: Path) -> None:
    runtime, projects, project, root = begun(tmp_path, InTcl())
    runtime.block = WITH_HALF
    layout, cells, away = root / "layout", root / "cells", tmp_path / "away"
    mine = {  # 100 um wide and high, and its corner is not at 0
        layout / "half.mag": "magic\n<< metal1 >>\nrect -9000 -5000 11000 15000\nuse tap  T1\n"
                             "use nfet_03v3_w1l1  M1 ../cells\nuse logo  L1 "
                             f"{away.as_posix()}\n<< end >>\n",
        layout / "tap.mag": PART, cells / "nfet_03v3_w1l1.mag": PART,
        away / "logo.mag": "of another project\n"}
    for file, text in mine.items():
        file.parent.mkdir(exist_ok=True)
        file.write_text(text, encoding="utf-8")
    result = await layout_start.start(runtime, projects, project)
    boxes = runtime.places()
    left, low, right, high = boxes["X1"]
    assert (right - left, high - low) == (20000, 20000)
    assert apart(boxes)
    # What stands in the person's own half does not count, and nothing for it is made.
    assert (result.kept, result.placed, result.missing) == (["half.mag"], 3, [])
    assert re.findall(r"(?m)^[CK] .*$", runtime.netlist) == ["K half", "C first"]
    # Every part is named where it lies in the project, not in the folder of this run.
    first = (layout / "first.mag").read_text(encoding="utf-8")
    assert re.findall(r"(?m)^use .*$", first) == [
        "use half  X1", "use nfet_03v3_w1l1  XM1 ../cells", "use nfet_03v3_w1l2  XM2"]
    assert {file: file.read_text(encoding="utf-8") for file in mine} == mine
    assert {file.name for file in layout.glob("*.mag")} == {
        "inverter.mag", "first.mag", "half.mag", "tap.mag", "nfet_03v3_w1l2.mag"}
    assert not list((root / ".wafersmith").iterdir())


def test_a_part_never_gets_a_place_outside_the_run(tmp_path: Path) -> None:
    root = tmp_path.resolve() / "lab"
    work, half = root / ".wafersmith" / "run", root / "layout" / "half.mag"
    files = {root / "up.mag": PART, root / "cells" / "deep.mag": PART, half:
             f"magic\nuse ..\\up  U1\nuse {root.as_posix()}/cells/deep  D1\n<< end >>\n"}
    for file, text in files.items():
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text, encoding="utf-8")
    work.mkdir(parents=True)
    assert layout_start._bring(root, [half], work, set()) == {"half": half}  # noqa: SLF001
    assert [file.name for file in work.parent.rglob("*")] == ["run", "half.mag"]


def test_a_net_with_the_name_of_a_circuit_does_not_change_the_order() -> None:
    text = (".subckt top a\nX1 a mirror\nX2 a bias\n.ends\n"
            ".subckt mirror bias\nXM1 bias bias 0 0 nfet_03v3 W=1u L=1u\n.ends\n"
            ".subckt bias a\nX1 a mirror\n.ends\n.subckt unused a\nX1 a bias\n.ends\n")
    assert [name for name, _, _ in layout_start._circuits(text, "top")] == [  # noqa: SLF001
        "mirror", "bias", "top"]


def script_in(folder: Path, circuits: str) -> str:
    """The script of the start, for a run in ``folder`` itself."""
    (folder / "circuits.txt").write_text(circuits, encoding="utf-8", newline="\n")
    (folder / "start.tcl").write_text(
        layout_start.SCRIPT.replace("@FOLDER@", ".").replace("@NETLIST@", "circuits.txt").replace(
            "@ROOM@", "3.0"), encoding="utf-8")
    return "start.tcl"


@pytest.mark.parametrize("named", [
    "{}/pdks/pnp", "{}/pdks/pnp.mag", "pdks/pnp", "pdks/pnp.mag", "./pdks/../pdks/pnp",
    "$PDKPATH/libs.ref/mag/pnp.mag", "$PDKPATH/pnp", "~/pdks/pnp", "../pnp", "own/pnp", "pnp_old",
    ""])
def test_the_script_reads_the_circuits_and_writes_only_what_is_new(tmp_path: Path,
                                                                   named: str) -> None:
    """Whatever address Magic gives for a cell that it has read: only a new one lies in the folder
    of the run itself."""
    script = script_in(tmp_path, "C inner\nP \nD XM1 a[0] b nfet W=1u\nC first\nP A[1] Y\n"
                                 "D X1 inner\nD XQ1 Y A pnp\n")
    kit = {"pnp": (tmp_path / "pdks" / "pnp.mag", named.format(tmp_path.as_posix()))}
    told = in_tcl(tmp_path, script, kit)
    assert told["asked"] == [
        "inner", "", "{XM1 a[0] b nfet W=1u}", "first", "A[1] Y", "{X1 inner} {XQ1 Y A pnp}"]
    assert told["written"] == ["inner", "first", "nfet_w1l1"]
    assert [line for line in told["said"] if line.startswith(("NM_W", "NM_C", "NM_D"))] == [
        "NM_WRITES=inner", "NM_WRITES=first", "NM_WRITES=nfet_w1l1", "NM_DONE"]


def test_a_cell_that_magic_knows_only_by_its_name_is_not_written(tmp_path: Path) -> None:
    """The person's block names a cell of the kit without a folder, and Magic has not read it: its
    address looks like that of a new cell, and a write would go to the kit."""
    script = script_in(tmp_path, "O half\nK half\nC first\nP A Y\nD X1 A half\n"
                                 "D XM1 A Y nfet W=1u\n")
    (tmp_path / "half.mag").write_text("magic\nuse pnp  Q1\n<< end >>\n", encoding="utf-8")
    kit = tmp_path / "pdks" / "pnp.mag"
    kit.parent.mkdir()
    kit.write_text(PART, encoding="utf-8")
    told = in_tcl(tmp_path, script, more=f"stand::new pnp {{{kit.as_posix()}}}")
    assert told["written"] == ["first", "nfet_w1l1"]
    assert kit.read_text(encoding="utf-8") == PART


def test_a_part_inside_a_new_part_is_written_too(tmp_path: Path) -> None:
    script = script_in(tmp_path, "C first\nP A Y\nD XM1 A Y nfet W=1u\n")
    told = in_tcl(tmp_path, script, more="""
        rename magic::generate_layout_add real_add
        proc magic::generate_layout_add args {
          real_add {*}$args
          stand::new ring
          set stand::parts(nfet_w1l1) R1
          set stand::of(nfet_w1l1,R1) ring
          set stand::at(nfet_w1l1,R1) {0 0}
        }""")
    assert told["written"] == ["first", "nfet_w1l1", "ring"]


def test_a_cell_that_the_person_has_is_not_written_in_the_run_either(tmp_path: Path) -> None:
    """Magic makes a part of this name itself while it has not read that of the person."""
    script = script_in(tmp_path, "O nfet_w1l1\nC first\nP A Y\nD XM1 A Y nfet W=1u\n")
    (tmp_path / "nfet_w1l1.mag").write_text(PART, encoding="utf-8")
    assert in_tcl(tmp_path, script)["written"] == ["first"]
    assert (tmp_path / "nfet_w1l1.mag").read_text(encoding="utf-8") == PART


def test_links_do_not_change_what_belongs_to_the_run(tmp_path: Path) -> None:
    library, run = tmp_path / "library", tmp_path / "run"
    library.mkdir()
    run.mkdir()
    logo = library / "logo.mag"
    logo.write_text(PART, encoding="utf-8")
    link(run / "cells", library)
    link(tmp_path / "other way", run)  # the run itself can stand behind a link
    script = script_in(run, "O half\nK half\nC first\nP A Y\nD X1 A half\nD X2 A logo\n")
    (run / "half.mag").write_text("magic\nuse logo  L1 cells\n<< end >>\n", encoding="utf-8")
    told = in_tcl(tmp_path / "other way", script)
    assert told["written"] == ["first"]
    assert logo.read_text(encoding="utf-8") == PART
    # A link at the place of the file itself. One to a folder needs no more rights on Windows.
    (run / "first.mag").unlink()
    link(run / "nfet_w1l1.mag", library)
    script = script_in(run, "C first\nP A Y\nD XM1 A Y nfet W=1u\n")
    assert in_tcl(run, script)["written"] == ["first"]
    assert [file.name for file in library.iterdir()] == ["logo.mag"]


@pytest.mark.parametrize("seed", [0, 1, 3, 5, 7])
async def test_the_parts_stand_in_rows_with_room_between_them(tmp_path: Path, seed: int) -> None:
    some = random.Random(seed)
    runtime, projects, project, _ = begun(tmp_path, InTcl())
    kinds = ["pfet_03v3", "nfet_03v3", *some.choices(["pfet_03v3", "nfet_03v3"], k=5 * seed)]
    runtime.block = circuit("XU1 A Y my_part", *(
        f"XM{at} Y A VSS VSS {kind} L={some.choice([0.28, 1, 5, 20])}u "
        f"W={some.choice([0.5, 2, 10, 60])}u" for at, kind in enumerate(kinds)))
    result = await layout_start.start(runtime, projects, project)
    boxes = runtime.places()
    # A part that Magic has no maker for leaves nothing behind.
    assert result.missing == ["XU1 (my_part)"] and set(boxes) == {
        f"XM{at}" for at in range(len(kinds))}
    assert apart(boxes)
    lowest_p = min(boxes[f"XM{at}"][1] for at, kind in enumerate(kinds) if kind[0] == "p")
    highest_n = max(boxes[f"XM{at}"][3] for at, kind in enumerate(kinds) if kind[0] == "n")
    assert lowest_p >= highest_n + layout_start.ROOM * 200
    # On the right of the pins, and not one long line.
    assert min(box[0] for box in boxes.values()) > 200
    if len(kinds) > 20:
        assert len({box[3] for box in boxes.values()}) > 2


@pytest.mark.parametrize("named", ["{}/extra/pnp.mag", "$PDKPATH/libs.ref/mag/pnp.mag"])
async def test_a_cell_of_the_process_kit_is_used_and_never_written(tmp_path: Path,
                                                                   named: str) -> None:
    runtime, projects, project, root = begun(tmp_path, InTcl())
    pdks = tmp_path / "pdks"
    pdks.mkdir()
    cell = pdks / "pnp.mag"
    cell.write_text("of the kit\n", encoding="utf-8")
    named = named.format(pdks.as_posix())
    runtime.kit, runtime.pdk_root = {"pnp": (cell, named)}, pdks.as_posix()
    runtime.block = circuit("XQ1 VSS A Y pnp", "XM1 Y A VSS VSS nfet_03v3 L=1u W=1u")
    assert (await layout_start.start(runtime, projects, project)).placed == 2
    assert cell.read_text(encoding="utf-8") == "of the kit\n"
    assert not (root / "layout" / "pnp.mag").exists()
    # The new layout names it where the kit has it.
    assert f"use pnp  XQ1 {named.removesuffix('/pnp.mag')}\n" in (
        root / "layout" / "first.mag").read_text(encoding="utf-8")


@pytest.mark.parametrize(("change", "said"), [
    ({"reference": {"spice": "reference/inverter.spice", "cell": "inverter"}},
     "with a circuit file, not with a drawing"),
    ({"reference": {"spice": "gone.sch", "cell": "gone"}}, "The drawing does not exist: gone.sch"),
    ({"source": "layout/first.gds"}, "is not a file of Magic"),
    ({"reference": {"spice": "test.sch", "cell": "other"}}, "test.sch has no circuit other"),
])
async def test_what_must_be_there_first(tmp_path: Path, change: dict, said: str) -> None:
    runtime, projects, project, _ = begun(tmp_path, **change)
    with pytest.raises(ProjectError, match=re.escape(said)):
        await layout_start.start(runtime, projects, project)


async def test_a_name_that_is_a_command_never_reaches_magic(tmp_path: Path) -> None:
    runtime, projects, project, _ = begun(tmp_path)
    runtime.block = CIRCUIT.replace(".ends", "X1 A Y a[exec\n.ends") + ".subckt a[exec B\n.ends\n"
    with pytest.raises(ProjectError, match=r"the name of the drawing a\[exec\.sch"):
        await layout_start.start(runtime, projects, project)
    project.descriptor["layout"]["source"] = "layout/my first.mag"
    with pytest.raises(ProjectError, match=r"the name of the layout file my first\.mag"):
        await layout_start.start(runtime, projects, project)
    assert not runtime.script


async def test_magic_that_ends_without_a_layout_is_no_success(tmp_path: Path) -> None:
    runtime, projects, project, root = begun(tmp_path)
    runtime.says = ("NM_FAILED=no such device",)
    with pytest.raises(ProjectError, match="could not make the parts of inverter.sch: no such"):
        await layout_start.start(runtime, projects, project)
    assert not (root / "layout" / "first.mag").exists()


async def test_it_ends_after_its_time_and_can_be_tried_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    class Slow(DrawnParts):
        slow = True

        async def run(self, command, cwd, on_output, cancel):
            if self.slow and command[-1].endswith("start.tcl"):
                await asyncio.wait_for(cancel.wait(), 5)
                return ProcessResult(returncode=1, cancelled=True)
            return await super().run(command, cwd, on_output, cancel)

    monkeypatch.setattr(layout_start, "SECONDS", 0.3)
    runtime, projects, project, _ = begun(tmp_path, Slow())
    first = asyncio.create_task(layout_start.start(runtime, projects, project))
    await asyncio.sleep(0.05)
    with pytest.raises(ProjectError, match="making this layout already"):
        await layout_start.start(runtime, projects, project)
    with pytest.raises(ProjectError, match="was stopped. Nothing was changed"):
        await first
    runtime.slow = False
    monkeypatch.setattr(layout_start, "SECONDS", 60)
    assert (await layout_start.start(runtime, projects, project)).placed == 2


class Asked(DrawnParts):
    """Remembers what was started."""

    newer_magic = True

    def __init__(self) -> None:
        self.commands: list[list[str]] = []

    async def spawn(self, command, cwd):  # the question for the version
        return await asyncio.create_subprocess_exec(
            sys.executable, "-c", "print('8.3.623')", stdout=asyncio.subprocess.PIPE)

    async def run(self, command, cwd, on_output, cancel):
        self.commands.append(command)
        return await super().run(command, cwd, on_output, cancel)


async def begun_with(tmp_path: Path, tools: dict, **layout):
    asked = Asked()
    _, projects, project, root = begun(tmp_path, asked, **layout)
    (root / "nanomuck-suite.json").write_text(
        json.dumps({"schemaVersion": 1, "name": "x", "tools": tools}), encoding="utf-8")
    return asked, layout_start.start(SuiteRuntime(asked), projects, project)


@pytest.mark.parametrize(("tools", "program"), [
    ({}, ".*magic-vlsi-8.3.660/bin/magic"), ({"magic": {"version": "8.3.623"}}, "magic")])
async def test_the_magic_that_the_project_chose_is_used(tmp_path: Path, tools: dict,
                                                       program: str) -> None:
    asked, start = await begun_with(tmp_path, tools)
    assert (await start).placed == 2
    [used] = [word for word in asked.commands[-1] if word.rpartition("/")[2] == "magic"]
    assert re.fullmatch(program, used)


@pytest.mark.parametrize(("tools", "said"), [
    ({"magic": {"enabled": False}}, "Magic is switched off in this project's tools. Change that "
                                    "under Design suite."),
    ({"xschem": {"enabled": False}}, "Xschem is switched off in this project's tools. Change that "
                                     "under Design suite."),
    ({"magic": {"version": "8.3.500"}}, "This project asks for 8.3.500. Change that under Design "
                                        "suite."),
])
async def test_a_tool_that_the_project_does_not_want_is_not_run(tmp_path: Path, tools: dict,
                                                                said: str) -> None:
    asked, start = await begun_with(tmp_path, tools)
    with pytest.raises(ProjectError, match=re.escape(said)):
        await start
    assert not asked.commands


async def test_magic_that_is_not_there_is_named_before_anything_runs(tmp_path: Path) -> None:
    class Without(Asked):
        newer_magic = False

        async def tool_version(self, executable):
            return None if executable == "magic" else await super().tool_version(executable)

    runtime, projects, project, _ = begun(tmp_path, Without())
    with pytest.raises(ProjectError, match=re.escape(
            "Magic was not found in the Linux runtime. Open Setup and health to install it.")):
        await layout_start.start(runtime, projects, project)
    assert not runtime.commands


@pytest.mark.parametrize(("tool", "title"), [("magic", "Magic"), ("xschem", "Xschem")])
async def test_an_own_program_that_is_gone_is_not_to_be_installed(tmp_path: Path, tool: str,
                                                                 title: str) -> None:
    """The Linux part has the tool; only the program that the project names is gone."""
    class Gone(Asked):
        newer_magic = False

        async def spawn(self, command, cwd):
            return await asyncio.create_subprocess_exec(
                sys.executable, "-c", "raise SystemExit(127)", stdout=asyncio.subprocess.PIPE)

        async def tool_is_there(self, executable):
            return not executable.startswith("/opt/")

    runtime, projects, project, root = begun(tmp_path, Gone())
    own = binding_path(root)
    own.parent.mkdir(parents=True, exist_ok=True)
    own.write_text(json.dumps({tool: f"/opt/mine/{tool}"}), encoding="utf-8")
    with pytest.raises(ProjectError, match=re.escape(
            f"The program chosen for {title} was not found. Change that under Design suite.")
            + "$") as refused:
        await layout_start.start(SuiteRuntime(runtime), projects, project)
    assert "Linux" not in str(refused.value) and not runtime.commands


@pytest.mark.parametrize(("tools", "said"), [
    ({}, ""), ({"magic": {"version": "8.3.623"}},
               "IHP SG13CMOS5L always uses the Magic of its own LibreLane. The one chosen under "
               "Design suite was not used here.")])
async def test_a_node_with_its_own_magic_says_so(tmp_path: Path, tools: dict, said: str) -> None:
    asked, start = await begun_with(tmp_path, tools, pdk="ihp-sg13cmos5l")
    assert (await start).notice == said
    assert asked.commands[-1][0] == "bash" and "8.3.660" not in " ".join(asked.commands[-1])


async def test_both_notices_are_said(tmp_path: Path) -> None:
    runtime, projects, project, root = begun(tmp_path, Asked(), pdk="ihp-sg13cmos5l")
    runtime.block = WITH_HALF
    runtime.says = ("NM_PLACED=first X1 half", "NM_PLACED=first XM1 nfet_03v3_BBBBBB", "NM_DONE")
    (root / "layout").mkdir(exist_ok=True)
    for name, text in {
            "nanomuck-suite.json": json.dumps({"schemaVersion": 1, "name": "x", "tools": {
                "magic": {"version": "8.3.623"}}}),
            "layout/half.mag": "magic\nuse nfet_A  M1 ~/cells\n<< end >>\n"}.items():
        (root / name).write_text(text, encoding="utf-8")
    result = await layout_start.start(SuiteRuntime(runtime), projects, project)
    assert result.notice == (
        "IHP SG13CMOS5L always uses the Magic of its own LibreLane. The one chosen under Design "
        "suite was not used here. " + NOT_LOOKED.format("nfet_A", "~/cells"))


async def test_a_node_with_its_own_magic_has_no_other_version_to_choose(tmp_path: Path) -> None:
    class Also(Asked):
        async def run(self, command, cwd, on_output, cancel):
            result = await super().run(command, cwd, on_output, cancel)
            if command[-1].endswith("start.tcl"):
                (cwd / command[-1]).with_name("extra.mag").write_text(PART, encoding="utf-8")
            return result

    runtime, projects, project, _ = begun(tmp_path, Also(), pdk="ihp-sg13cmos5l")
    with pytest.raises(ProjectError, match=re.escape(
            "Magic saved more than the new parts: extra.mag. Nothing in your project was changed, "
            "and the layout was not started. Start it again. If the same comes, add the parts by "
            "hand in Magic.") + "$"):
        await layout_start.start(runtime, projects, project)


@pytest.mark.parametrize(("words", "said"), [
    ("Cannot read {run}/half.mag (no file)", "Cannot read half.mag (no file)"),
    ("Cannot read /mnt/c/My chips/lab/{run}/from-project/cells/mid.mag",
     "Cannot read cells/mid.mag"),
    ('no "/usr/a b" beside "C:/My chips/{run}/half.mag"', 'no "/usr/a b" beside "half.mag"'),
    ("and/or {{{run}/half.mag}}", "and/or {half.mag}")])
async def test_the_words_of_magic_name_no_folder_of_the_run(tmp_path: Path, words: str,
                                                            said: str) -> None:
    class Failing(DrawnParts):
        async def run(self, command, cwd, on_output, cancel):
            if command[-1].endswith("start.tcl"):
                self.says = (f"NM_FAILED={words.format(run=command[-1].rpartition('/')[0])}",)
            return await super().run(command, cwd, on_output, cancel)

    runtime, projects, project, _ = begun(tmp_path, Failing())
    with pytest.raises(ProjectError, match=re.escape(
            f"Magic could not make the parts of inverter.sch: {said}") + "$"):
        await layout_start.start(runtime, projects, project)


async def test_the_last_words_of_magic_are_said_and_not_our_own_mark(tmp_path: Path) -> None:
    class Full(DrawnParts):
        says = ("NM_PLACED=first XMP1 pfet_03v3_AAAAAA", "Can't write file: No space", "NM_DONE")

        async def run(self, command, cwd, on_output, cancel):
            result = await super().run(command, cwd, on_output, cancel)
            if command[-1].endswith("start.tcl"):
                (cwd / command[-1]).with_name("first.mag").unlink()
            return result

    runtime, projects, project, _ = begun(tmp_path, Full())
    with pytest.raises(ProjectError, match="parts of inverter.sch: Can't write file: No space"):
        await layout_start.start(runtime, projects, project)


@pytest.mark.parametrize("stem", ["my-amp", "5t_ota", "my amp"])
async def test_a_drawing_whose_name_cannot_be_a_circuit_is_to_be_renamed(tmp_path: Path,
                                                                        stem: str) -> None:
    runtime, projects, project, root = begun(tmp_path, reference={"spice": f"{stem}.sch",
                                                                  "cell": "amp"})
    (root / f"{stem}.sch").write_text("v {xschem version=3.4.6}\n", encoding="utf-8")
    runtime.block = CIRCUIT.replace("inverter", stem)
    with pytest.raises(ProjectError, match=re.escape(f"{stem}.sch has no circuit amp. Rename the "
                                                     "drawing: its name must begin with a letter")):
        await layout_start.start(runtime, projects, project)


def magic_on(root: Path, path: str = "layout/first.mag", tool: str = "magic") -> ToolLaunch:
    return ToolLaunch(id="embed-1", tool=tool, status="running", command=[], projectRoot=str(root),
                      path=path)


async def test_a_layout_that_is_open_in_magic_is_not_written(tmp_path: Path) -> None:
    runtime, projects, project, root = begun(tmp_path)
    # Saved under its own name the layout is no longer empty, and cannot be started again.
    said = re.escape(
        "layout/first.mag is open in Magic, and Magic would not show the new parts. Do you want to "
        "keep something that you have drawn there? Save it under another name, because only an "
        "empty layout can be started. Then stop Magic, and start the layout again.")
    with pytest.raises(ProjectError, match=said):
        await layout_start.start(runtime, projects, project, lambda: [magic_on(root)])
    assert not runtime.script
    # Opened while the parts were made: what is drawn there now is not lost either.
    looks = iter(([], [], [magic_on(root)]))
    with pytest.raises(ProjectError, match=said):
        await layout_start.start(runtime, projects, project, lambda: next(looks))
    assert runtime.script and not (root / "layout" / "first.mag").exists()
    others = [magic_on(root, "layout/other.mag"), magic_on(root, "layout/first.mag", "klayout"),
              magic_on(tmp_path)]
    assert (await layout_start.start(runtime, projects, project, lambda: others)).placed == 2


@pytest.mark.parametrize("name", ["half", "quarter", "nfet_03v3_w7l7"])
async def test_an_empty_sheet_inside_that_is_open_in_magic_is_not_written(tmp_path: Path,
                                                                          name: str) -> None:
    runtime, projects, project, root = begun(tmp_path, InTcl())
    runtime.block = WITH_HALF
    empty = "magic\ntech gf180mcuD\ntimestamp 1\n<< end >>\n"
    (root / "layout").mkdir(exist_ok=True)
    sheet = root / "layout" / f"{name}.mag"
    sheet.write_text(empty, encoding="utf-8")
    said = re.escape(f"layout/{name}.mag is open in Magic, and Magic would not show the new parts. "
                     "Save there what you want to keep, and stop Magic. Then start the layout "
                     "again.")
    with pytest.raises(ProjectError, match=said):
        await layout_start.start(runtime, projects, project,
                                 lambda: [magic_on(root, f"layout/{name}.mag")])
    # A circuit of the drawing is known before Magic works; the name of a part only afterwards.
    assert bool(runtime.netlist) == name.startswith("nfet")
    looks = iter(([], [], [magic_on(root, f"layout/{name}.mag")]))
    with pytest.raises(ProjectError, match=said):
        await layout_start.start(runtime, projects, project, lambda: next(looks))
    assert sheet.read_text(encoding="utf-8") == empty
    assert [file.name for file in (root / "layout").glob("*.mag")
            if file.name != "inverter.mag"] == [sheet.name]
    # With a layout in it the person's block stays as it is, so it may be open.
    sheet.write_text(PART, encoding="utf-8")
    assert (await layout_start.start(runtime, projects, project, lambda: [
        magic_on(root, f"layout/{name}.mag")])).placed
    assert sheet.read_text(encoding="utf-8") == PART


async def test_the_service_knows_which_layout_is_open(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    from nanomuckd import app as service

    _, projects, project, root = begun(tmp_path)
    projects.replace_descriptor(projects.open(project.descriptorPath), project.descriptor)
    monkeypatch.setattr(service.project_trust, "require_trust", lambda project: None)
    monkeypatch.setattr(service.embedded_tools, "_launch", magic_on(root))
    with pytest.raises(HTTPException) as refused:
        await service.start_layout_from_drawing(
            SimulationStartRequest(descriptorPath=project.descriptorPath))
    assert "layout/first.mag is open in Magic" in str(refused.value.detail)


async def test_closing_the_window_stops_it_and_nothing_is_written(tmp_path: Path) -> None:
    from nanomuckd import app as service

    class Going(DrawnParts):
        async def run(self, command, cwd, on_output, cancel):
            if command[-1].endswith("start.tcl"):
                await asyncio.wait_for(cancel.wait(), 5)
                await asyncio.sleep(0.1)  # Magic ends well all the same
            return await super().run(command, cwd, on_output, cancel)

    runtime, projects, project, root = begun(tmp_path, Going())
    start = asyncio.create_task(layout_start.start(runtime, projects, project))
    await asyncio.sleep(0.05)
    assert layout_start.working() == [project.root]
    await asyncio.wait_for(service.service_life._stop_work(), 5)  # noqa: SLF001
    assert layout_start.working() == []  # it was waited for
    with pytest.raises(ProjectError, match="The start of the layout was stopped. Nothing was"):
        await start
    assert not (root / "layout" / "first.mag").exists()
