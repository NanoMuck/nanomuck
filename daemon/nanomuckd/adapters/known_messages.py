"""Fixed lines that the chip tools print in every run, whatever the design is.

Run review shows them in a group of their own, each with the reason why it appears. They are never
hidden, never removed from a log, and no check or acceptance of a build reads this list.

How a line gets in:

* It stands in a recorded run. The comment says in which. Never from memory.
* Its whole text matches, in the step and with the tool version where it was seen. One letter
  different, and it is an ordinary warning again. Nothing is matched by the word "error". The
  version is the one that the tool prints into its own log, or else the one in the record.
* ``{n}`` is the only number, ``{job}`` the id of this run, ``{name}`` a file name of the design,
  ``{pin}`` a pin or a net of it, and
  ``{top}`` one and the same cell name in all lines of the entry.
* A line that says something about the design is not in the list: a missing cell, a pin without a
  connection, timing, DRC, LVS, Verilator. Where the same text could also mean a fault, the entry
  has a condition (``before``, ``after``, ``only_if``) that rules the fault out in this very run.

"Source" in a comment: the tool's own source, read on the web on 19 December 2026 (8.3.660 of
Magic, and what the entries for wafer.space name: 20 December 2026).
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from dataclasses import dataclass, replace
from functools import lru_cache
from pathlib import Path

from nanomuckd.targets.wafer_space import tied_off_outputs_of


@dataclass(frozen=True)
class KnownMessage:
    id: str
    steps: tuple[str, ...]  # a step of the chip flow without its number, or the kind of the run
    versions: tuple[str, ...]  # one of them must stand in the tool versions of the run
    texts: tuple[str, ...]
    explanation: str
    before: str = ""  # the line right above
    after: tuple[str, ...] = ()  # the lines right below
    only_if: Callable[[Path, list[dict]], bool] | None = None


# --- Conditions ------------------------------------------------------------------------------


def _zero(snapshots: list[dict], *metrics: str) -> bool:
    """The run wrote down each of these numbers, and it was 0 every time."""
    for metric in metrics:
        counts = [item["metrics"][metric] for item in snapshots if metric in item["metrics"]]
        if not counts or any(count != 0 for count in counts):
            return False
    return True


def _cells_only(run: Path, snapshots: list[dict]) -> bool:
    """The run itself counted no ready-made block and no pad in the design."""
    return _zero(snapshots, "design__instance__count__macros", "design__instance__count__padcells")


def _layouts_agree(run: Path, snapshots: list[dict]) -> bool:
    """The layout that Magic wrote is the same as the one that KLayout wrote (XOR)."""
    return _zero(snapshots, "design__xor_difference__count")


def _on_the_grid(run: Path, snapshots: list[dict]) -> bool:
    """KLayout looked for corners off the grid, on every layer of the chip, and found none."""
    layers = {"comp", "poly2", "contact", *(f"metal{n}" for n in range(1, 6))}
    layers |= {f"via{n}" for n in range(1, 5)}
    logs = list(run.rglob("*-klayout-drc/klayout-drc.log"))
    return (
        bool(logs)
        and all(
            layers
            <= set(
                re.findall(
                    r"Executing rule (\w+)_OFFGRID\b",
                    log.read_text(encoding="utf-8", errors="replace"),
                )
            )
            for log in logs
        )
        and _zero(snapshots, "klayout__drc_error__count")
    )


# The pads of the sample "RISC-V microcontroller chip" that its program does not use.
_UNUSED_PADS = tuple(f"bidir_PAD[{pad}]" for pad in (*range(13, 38), 4))


def _unused_pads_are_off(run: Path, snapshots: list[dict]) -> bool:
    """In the finished netlist a tie cell holds the output of each of these pads off."""
    chips = list(run.glob("design/runs/*"))
    return len(chips) == 1 and set(_UNUSED_PADS) <= tied_off_outputs_of(chips[0])


def _power_at_the_pads(run: Path, snapshots: list[dict]) -> bool:
    """In the finished chip each place of a supply pin lies on a power pad of its own.

    Read from the final DEF: as many places as power pads of that supply, and one in each pad.
    """
    files = list(run.glob("design/runs/*/final/def/*.def"))
    if len(files) != 1:
        return False
    kinds = {"gf180mcu_fd_io__dvdd": "VDD", "gf180mcu_fd_io__dvss": "VSS"}
    scale, part = 0, ""
    pads: dict[str, list[tuple[int, int, str]]] = {"VDD": [], "VSS": []}
    places: dict[str, list[tuple[int, int]]] = {"VDD": [], "VSS": []}
    supply = ""
    with files[0].open(encoding="utf-8", errors="replace") as lines:
        for line in lines:
            if head := re.match(r"\s*(END )?(COMPONENTS|PINS|SPECIALNETS|NETS)\b", line):
                part = "" if head[1] else head[2]
                if part in {"SPECIALNETS", "NETS"}:
                    break
            elif units := re.match(r"\s*UNITS DISTANCE MICRONS (\d+)", line):
                scale = int(units[1])
            elif part == "COMPONENTS" and (cell := re.match(r"\s*- \S+ (\S+)", line)):
                supply = kinds.get(cell[1], "")
            elif part == "PINS" and (pin := re.match(r"\s*- (\S+)", line)):
                supply = pin[1] if pin[1] in places else ""
            if part and supply:
                for x, y, way in re.findall(
                    r"(?:FIXED|PLACED) \( (-?\d+) (-?\d+) \) (\w+)", line
                ):
                    if part == "PINS":
                        places[supply].append((int(x), int(y)))
                    else:
                        pads[supply].append((int(x), int(y), way))
    for supply, found in places.items():
        free = list(found)
        for x, y, way in pads[supply]:  # a pad is 75 x 350 micrometres
            wide, high = (75, 350) if way in {"N", "S", "FN", "FS"} else (350, 75)
            inside = [
                place
                for place in free
                if x <= place[0] <= x + wide * scale and y <= place[1] <= y + high * scale
            ]
            if len(inside) != 1:
                return False
            free.remove(inside[0])
        if free or not found:
            return False
    return True


def _finished_wires(run: Path, snapshots: list[dict]) -> bool:
    """Every wire is there in the end: the layout is the netlist, and each net has its values."""
    return _zero(
        snapshots,
        "design__lvs_error__count",
        "design__disconnected_pin__count",
        "timing__unannotated_net_filtered__count",
        "route__drc_errors",
    )


def _own_clock_wire_limit(run: Path, snapshots: list[dict]) -> bool:
    """The project itself sets the longest wire of the clock."""
    settings = json.loads((run / "design/config.json").read_text(encoding="utf-8"))
    return (settings.get("CTS_CLK_MAX_WIRE_LENGTH") or 0) > 0


def _pins_with_more_places(run: Path, snapshots: list[dict]) -> bool:
    """Magic's count of the pins is too high only because the supplies have several places.

    Counted again in the file that Magic read: as many pins as it declares, and each further place
    of a supply pin ("+ PORT") explains one of the extra ones. No other complaint about the file.
    """
    logs = [
        path
        for step in ("magic-streamout", "magic-spiceextraction")
        for path in run.rglob(f"*-{step}/{step}.log")
    ]
    for log in logs:
        text = log.read_text(encoding="utf-8", errors="replace")
        files = re.findall(r"Reading DEF data from file \S*/runs/[^/\s]+/(\S+)\.\n", text)
        said = re.findall(
            r"DEF read, Line \d+ \(Warning\): (?:Number of pins read \((\d+)\) does not match the "
            r"number declared \((\d+)\)\.)?",
            text,
        )
        path = log.parent.parent / files[0] if len(files) == 1 else None
        if len(said) != 1 or not said[0][0] or path is None or not path.is_file():
            return False
        declared, pins = None, []
        with path.open(encoding="utf-8", errors="replace") as lines:
            for line in lines:
                if head := re.match(r"\s*PINS (\d+) ;", line):
                    declared = int(head[1])
                elif declared is not None and line.startswith("END PINS"):
                    break
                elif declared is not None and re.match(r"\s*- ", line):
                    pins.append(line)
                elif pins:
                    pins[-1] += line
        more = [pin for pin in pins if pin.count("+ PORT") > 1]
        places = sum(pin.count("+ PORT") - 1 for pin in more)
        if (
            len(pins) != declared
            or [int(number) for number in said[0]] != [declared + places, declared]
            or not all(re.search(r"\+ USE (?:POWER|GROUND)\b", pin) for pin in more)
        ):
            return False
    return bool(logs)


def _no_names_mixed_up(run: Path, snapshots: list[dict]) -> bool:
    """No two names in the netlist that Netgen read differ in nothing but capital letters.

    The names of the placed cells are compared with each other, and all other names too. A wire and
    a placed cell cannot be mixed up: Netgen keeps them in two tables (source: base/objlist.h, the
    same in 1.5.316, 1.5.320 and 1.5.333).
    """
    logs = list(run.rglob("*-netgen-lvs/netgen-lvs.log"))
    for log in logs:
        read = re.search(
            r"Reading Verilog netlist file '[^'\n]*/runs/[^/'\n]+/(\d+-[\w-]+/[\w.$-]+)'",
            log.read_text(encoding="utf-8", errors="replace"),
        )
        netlist = log.parent.parent / read[1] if read else None
        if netlist is None or not netlist.is_file() or netlist.stat().st_size > 64_000_000:
            return False
        text = netlist.read_text(encoding="utf-8", errors="replace")
        # "buf_1 _01_ (.A(clk))": the placed cell _01_ of the kind buf_1.
        name = r"\\\S+|[A-Za-z_][\w$]*"
        cell = re.compile(rf"(?<![.\w$\\])({name})\s+({name})\s*\((?=\s*[.)])")
        placed = {found[2] for found in cell.finditer(text)}
        others = cell.sub(r"\1 (", text)
        # Not the pins of the cells (".CLK("): they belong to the cell, not to the design.
        for names in (placed, set(re.findall(rf"(?<![.\w$])(?:{name})", others))):
            # "\\Count[0]" is one wire of a bus called Count.
            names = {re.sub(r"\[\d+\]$", "", one.removeprefix("\\")) for one in names}
            if len({one.lower() for one in names}) != len(names):
                return False
    return bool(logs)


def _unused_on_purpose(run: Path, snapshots: list[dict]) -> bool:
    """Each input that leads to no gate stands in the source's own list of unused inputs.

    The list is the line that Tiny Tapeout's template asks for: ``wire _unused = &{ena, ...};``.
    """
    logs = list(run.rglob("*-odb-checkdesignantennaproperties/*.log"))
    for log in logs:
        said = re.search(
            r"Cell '([\w$]+)' has \((\d+)\) input pin",
            log.read_text(encoding="utf-8", errors="replace"),
        )
        netlists = list((log.parent.parent / "final/nl").glob("*.nl.v"))
        if not said or len(netlists) != 1 or netlists[0].stat().st_size > 64_000_000:
            return False
        netlist = netlists[0].read_text(encoding="utf-8", errors="replace")
        widths = {
            name: range(int(low or 0), int(high or 0) + 1) if high else None
            for high, low, name in re.findall(
                r"(?m)^\s*input\s+(?:\[(\d+):(\d+)\]\s*)?(\w+)\s*;", netlist
            )
        }

        def bits(text: str, widths: dict = widths) -> set[tuple[str, int]]:
            found = set()
            for name, high, low in re.findall(r"(\w+)(?:\[(\d+)(?::(\d+))?\])?", text):
                if name in widths:
                    whole = widths[name] or range(1)
                    chosen = range(int(low or high), int(high) + 1) if high else whole
                    found |= {(name, bit) for bit in chosen}
            return found

        connected = bits(" ".join(re.findall(r"\.\w+\s*\(([^()]*)\)", netlist)))
        without_gate = bits(" ".join(widths)) - connected
        listed: set[tuple[str, int]] = set()
        for path in (run / "design/src").rglob("*.*v"):
            source = path.read_text(encoding="utf-8", errors="replace")
            source = re.sub(r"//.*|/\*[\s\S]*?\*/", "", source)
            top = re.search(rf"\bmodule\s+{re.escape(said[1])}\b[\s\S]*?\bendmodule\b", source)
            for line in re.findall(r"\b_unused\w*\s*=\s*&\s*\{([^}]*)\}", top[0] if top else ""):
                listed |= bits(line)
        if len(without_gate) != int(said[2]) or not without_gate <= listed:
            return False
    return bool(logs)


def _no_own_multiplier(run: Path, snapshots: list[dict]) -> bool:
    """No .subckt line outside the kit has a parameter called m."""
    root = run.parents[2]  # <project>/.wafersmith/runs/<run>
    todo, seen = [path.resolve() for path in run.rglob("*.cir")], set()
    if not todo:
        return False
    while todo:
        path = todo.pop()
        if path in seen:
            continue
        seen.add(path)
        if not path.is_relative_to(root.resolve()) or not path.is_file():
            return False
        text = path.read_text(encoding="utf-8", errors="replace")
        text = re.sub(r"(?m)^[ \t]*\*.*\n", "", text)  # a "+" line may follow a comment
        text = re.sub(r"\n[ \t]*\+", " ", text)
        if re.search(r"(?im)^[ \t]*\.subckt\b.*\bm[ \t]*=", text):
            return False
        for name in re.findall(
            r"(?im)^[ \t]*\.(?:include|incl|inc|lib)[ \t]+[\"']?([^\"'\s]+)", text
        ):
            if not re.match(r"/.*/libs\.tech/ngspice/", name):  # the models of the kit
                # Like ngspice: beside the file first, then in the folder it was started in.
                beside = path.parent / name
                todo.append((beside if beside.is_file() else root / name).resolve())
    return True


# --- The versions of the two tool sets that the recorded runs used ------------------------------
# An entry stands twice where one tool set printed the line in other steps than the other.

MAGIC = ("8.3.623", "8.3.706")
NETGEN = ("Netgen 1.5.316", "Netgen 1.5.320", "Netgen 1.5.333")
OPENROAD_SKY130 = ("dcf36133a369abc8f3c5e5738cd4d82e4903c0e0",)
OPENROAD_IHP = ("lln-26.4.post5",)
OPENROAD = OPENROAD_SKY130 + OPENROAD_IHP
LIBRELANE = ("LibreLane v3.0.14", "3.1.0rc1 (ad205bb)")
# A chip for wafer.space is built with the tools of its template. OpenROAD and KLayout do not print
# their version, but the commit of LibreLane fixes it: OpenROAD dcf3613 (source: nix/openroad.nix)
# and KLayout 0.30.9 (source: nix/klayout.nix of the nix-eda commit in the template's flake.lock).
WAFER_SPACE = ("3.1.0.dev2 (f18a07a, wafer.space template)",)
MAGIC_WS = ("8.3.660",)  # also the Magic of the official precheck, as its own log says

_ABC = (
    "ABC gets only the logic between the registers, and one command of its recipe is made for "
    "circuits with registers. That command does nothing, and the rest of the recipe runs."
)
_VIA = (
    "The process kit writes one rule for the contacts between two layers in a form that the router "
    "does not read, so the router leaves it out. The finished layout gets a full rule check "
    "afterwards, with its own result."
)
_OPEN_FILES = (
    "WARNING: RLIMIT_NOFILE is above 1024 and Tcl_Version<9 this may cause runtime issues "
    "[rlim_cur={n}]"
)
_OPEN_FILES_WHY = (
    "Linux lets Magic open more files at the same time than Magic is made for. It is a setting of "
    "the computer and says nothing about your layout."
)
_NO_UNDO_WHY = (
    "Magic prints this each time it reads a layout file: the reading cannot be undone with its "
    "Undo command. An automatic run never uses that command."
)
_NETGEN = (
    "Warning: netgen command 'format' use fully-qualified name '::netgen::format'",
    "Warning: netgen command 'global' use fully-qualified name '::netgen::global'",
)
_NETGEN_WHY = (
    "Two commands of Netgen have the same names as commands of Tcl, its script language. This is a "
    "hint for people who write scripts, printed before any file is read."
)
_LEF = (
    "[WARNING ODB-0220] WARNING (LEFPARS-2008): NOWIREEXTENSIONATPIN statement is obsolete "
    "in version 5.6 or later."
)
_LEF_WHY = (
    "A file that describes cells has a statement that newer versions of the format no longer know, "
    "and OpenROAD skips it. The file comes from the kit or from Magic, not from you."
)
_UNITS = (
    "Magic changes to a finer inner unit so that it can hold the cells of the process kit exactly. "
    "No shape is moved by this."
)

_FRAME = (
    "While Magic reads the finished layout, it sets the frame around your top cell a second time. "
    "The frame is no mask, and no shape of the layout is changed."
)
_AGAIN = (
    "Timing is worked out for three sets of wires with the same cells, so the same file of the "
    "process kit is read three times. The tool says that it already knows it."
)
_KLAYOUT_UNIT = (
    "The router counts in steps of half a nanometre and KLayout in steps of one, so KLayout "
    "converts the numbers. The flow compares the result with the layout from Magic, and that check "
    "has its own result."
)
_START_FILE = "[WARNING ORD-0039] .openroad ignored with -python"
_START_FILE_WHY = (
    "OpenROAD can read a file with personal start settings, but not when a Python script runs it. "
    "The flow gives all settings itself."
)
_TWICE = (
    "The pad cells of the kit and the filling place some small cells twice at exactly the same "
    "spot. Magic keeps one of the two and says so each time. Two equal shapes on top of each other "
    "are one shape on the chip."
)
_TWO_OUTPUTS = (
    "The cell library has a few cells with more than one output, such as the adder. This is a note "
    "about the library, which is the same for every design."
)

# The cells that the template of wafer.space puts into the corners of each chip.
_LABEL_CELLS = ("qrcode_id", "shuttle_id", "project_id", "marker", "logo")
# Cells of the pad library gf180mcu_fd_io. The first four stand before Magic's limit of messages.
_PAD_CELLS = (
    "Bondpad_5LM",
    "moscap_routing",
    "gf180mcu_fd_io__fill1",
    "gf180mcu_fd_io__fill5",
    "gf180mcu_fd_io__fill10",
)

_ANALOG_PADS = tuple(f"  analog_PAD[{pad}]" for pad in range(4))


def _twice(cell: str, inside: str) -> str:
    return (
        f'Error while reading cell "{cell}" (byte position {{n}}): Warning: cell "{inside}" placed '
        "on top of itself.  Ignoring the extra one."
    )


# --- The list ------------------------------------------------------------------------------------
# Runs: "SKY130" is counter (n4-counter, asic-a07aca5f6071), "IHP" is the tile counter (ihp-final,
# asic-9f1d6ed3a596). Quick checks: the baseline of 19 December 2026 (sky130-ota and others).
# "GF180" is the counter of gf180-node (asic-52895f9ca689), "SG13G2" that of ihp-node
# (asic-17b87a4c30b5): both accepted on 19 December 2026, with the same tools as SKY130.
# "wafer.space" is the RISC-V chip mcu-chip (asic-4f5de5e0131f), accepted on 19 December 2026, and
# the small sample ws-chip (asic-4b1ba8a18b62), accepted on 20 December 2026.

KNOWN = (
    # Safe: it names a limit of the computer, before any file is read. A run that went over the
    # limit would stop. The number is the limit of the Linux system, not of the design.
    KnownMessage(
        id="magic-open-files",
        steps=("magic-streamout", "magic-writelef", "magic-drc", "magic-spiceextraction"),
        versions=MAGIC,
        texts=(_OPEN_FILES,),
        explanation=_OPEN_FILES_WHY,
    ),
    KnownMessage(
        id="magic-open-files",
        steps=("layout_verification", "rc_transient"),
        versions=("8.3.623",),
        texts=(_OPEN_FILES,),
        explanation=_OPEN_FILES_WHY,
    ),
    # Safe: printed for every GDS file that is read. Source (calma/CalmaRead.c, 8.3.623): without
    # any condition on the content.
    KnownMessage(
        id="magic-no-undo",
        steps=("magic-streamout", "magic-writelef", "magic-drc"),
        versions=MAGIC,
        texts=("Warning: Calma reading is not undoable!  I hope that's OK.",),
        explanation=_NO_UNDO_WHY,
    ),
    # Safe: source (cif/CIFrdcl.c, 8.3.623): all planes and distances are scaled by the same
    # factor. In the logs it stands between two cells of the process kit.
    KnownMessage(
        id="magic-finer-unit",
        steps=("magic-streamout", "magic-writelef"),
        versions=("8.3.623",),
        texts=(
            "CIF file read warning: CIF style sky130(): units rescaled by factor of 5 / 1",
        ),
        explanation=_UNITS,
    ),
    KnownMessage(
        id="magic-finer-unit",
        steps=("magic-streamout", "magic-writelef", "magic-drc"),
        versions=("8.3.706",),
        texts=(
            "CIF file read warning: CIF style sg13cmos5l(): units rescaled by factor of 5 / 1",
        ),
        explanation=_UNITS,
    ),
    KnownMessage(
        id="magic-finer-unit",
        steps=("magic-streamout", "magic-writelef", "magic-drc"),
        versions=("8.3.623",),
        texts=("CIF file read warning: CIF style sg13g2(): units rescaled by factor of 5 / 1",),
        explanation=_UNITS,
    ),
    # The same text could also come from a block that somebody drew off the grid. So: the line
    # above must name the one kit cell where it stands in every recorded SKY130 build, and the
    # design must have no block. Magic copies the kit cells unchanged into the final file.
    KnownMessage(
        id="magic-kit-cell-grid",
        steps=("magic-streamout", "magic-writelef"),
        versions=("8.3.623",),
        before='Reading "sky130_fd_sc_hd__a2111oi_1".',
        texts=("CIF file read warning: Input off lambda grid by 2/5; snapped to grid.",),
        only_if=_cells_only,
        explanation="One cell of the process kit has a corner between two grid points of Magic. "
        "The finished layout gets the original cell from the kit, not the rounded one.",
    ),
    # Carries the word "error" and stands in accepted builds. Only for the top cell: the line above
    # has just read it and the line below loads it, all with the same name. Safe: source
    # (cif/CIFrdcl.c, 8.3.623): only the frame of the cell is stored again, no shape changes. The
    # frame is no mask. All eight recorded SKY130 builds that still have their layout (4 designs)
    # hold exactly one frame, so two different frames are not the cause.
    KnownMessage(
        id="magic-chip-frame",
        steps=("magic-drc",),
        versions=("8.3.623",),
        before='Reading "{top}".',
        texts=("CIF file read error: Warning:  Cell {top} boundary was redefined.",),
        after=("[INFO] Loading {top}",),
        explanation=_FRAME,
    ),
    # The same on a chip with 5000 cells or more: Magic counts them in a line of its own in between.
    KnownMessage(
        id="magic-chip-frame",
        steps=("magic-drc",),
        versions=("8.3.623",),
        before="    {n} uses",
        texts=("CIF file read error: Warning:  Cell {top} boundary was redefined.",),
        after=("[INFO] Loading {top}",),
        explanation=_FRAME,
    ),
    # The same on one cell of the GF180 kit, also with the word "error". Looked up in the kit's
    # file: this cell has exactly one frame (0/0), like every other cell, and is the last one in
    # the file. The finished layout gets the cell from the kit, and the comparison with the layout
    # that KLayout writes (XOR) found no difference.
    KnownMessage(
        id="magic-kit-cell-frame",
        steps=("magic-streamout", "magic-writelef"),
        versions=("8.3.623",),
        before='Reading "gf180mcu_fd_sc_mcu7t5v0__clkbuf_3".',
        texts=(
            "CIF file read error: Warning:  Cell gf180mcu_fd_sc_mcu7t5v0__clkbuf_3 boundary was "
            "redefined.",
        ),
        explanation="While Magic reads the cells of the process kit, it sets the frame around the "
        "last one a second time. The frame is no mask, and no shape of the cell is changed.",
    ),
    # Looked up in the kit's file: its cell "(UNNAMED)" has no shape, and no cell uses it. Magic
    # gives its own empty start cell the same name. With a block in the design the line could be
    # about the block, so it is known only when the run itself counted none.
    KnownMessage(
        id="magic-empty-kit-cell",
        steps=("magic-writelef",),
        versions=("8.3.623",),
        before='Reading "(UNNAMED)".',
        texts=("Warning:  cell (UNNAMED) already existed before reading GDS!",),
        only_if=_cells_only,
        explanation="The process kit has an empty cell without a real name, and Magic starts with "
        "an empty cell of the same name. Nothing is in it and nothing uses it.",
    ),
    # Safe: 2000 steps in a micrometre against 1000. The wires of GF180 lie on a grid of 5 nm, so
    # both can write them exactly. The run compares this layout with Magic's afterwards (XOR).
    KnownMessage(
        id="klayout-finer-unit",
        steps=("klayout-streamout",),
        versions=("KLayout 0.30.7",),
        texts=(
            "Warning: DEF UNITS does not match reader DBU (DEF UNITS is 2000 and corresponds to a "
            "DBU of 0.0005, but reader DBU is set to 0.001) (line=5, cell=, file={top}.def)",
        ),
        explanation=_KLAYOUT_UNIT,
    ),
    # Safe: source (extract/ExtMain.c, 8.3.660 and 8.3.706): "extract unique" has just given every
    # net its own name, and the automatic way to do the same is switched off. The comparison with
    # the netlist (LVS) comes later and has its own result.
    KnownMessage(
        id="magic-unique-names",
        steps=("magic-spiceextraction",),
        versions=("8.3.660", "8.3.706"),
        texts=(
            'Warning:  Extract option "do unique" disabled because "extract unique" was run.',
        ),
        explanation="Magic knows two ways to give every net its own name. The flow uses one of "
        "them, so Magic switches the other one off.",
    ),
    # Safe: the first lines that Netgen prints, before any netlist is read.
    KnownMessage(
        id="netgen-command-names",
        steps=("netgen-lvs",),
        versions=NETGEN,
        texts=_NETGEN,
        explanation=_NETGEN_WHY,
    ),
    KnownMessage(
        id="netgen-command-names",
        steps=("layout_verification",),
        versions=("Netgen 1.5.316",),
        texts=_NETGEN,
        explanation=_NETGEN_WHY,
    ),
    # Source (base/verilog.c, 1.5.316): printed whenever a SPICE file was read first, so in every
    # chip build. But if two nets differed only in capital letters, LVS would take them for one. So
    # it is known only when the netlist of this run has no such pair.
    KnownMessage(
        id="netgen-letter-case",
        steps=("netgen-lvs",),
        versions=NETGEN,
        texts=(
            "Warning:  A case-insensitive file has been read and so the\tverilog file must be "
            "treated case-insensitive to match.",
        ),
        only_if=_no_names_mixed_up,
        explanation="Netgen reads a SPICE file first, and SPICE makes no difference between "
        "capital and small letters. No two wires and no two cells in your netlist differ only in "
        "that, so none are mixed up.",
    ),
    # Safe: printed at the start, before the design is read.
    KnownMessage(
        id="openroad-start-file",
        steps=(
            "odb-applydeftemplate",
            "odb-cellfrequencytables",
            "odb-checkdesignantennaproperties",
            "odb-reportdisconnectedpins",
            "odb-reportwirelength",
            "odb-setpowerconnections",
            "odb-writeverilogheader",
            "openroad-stapostpnr",
        ),
        versions=OPENROAD,
        texts=(_START_FILE,),
        explanation=_START_FILE_WHY,
    ),
    # Safe: the reader skips one old statement in the files that describe the cells (the kit's, and
    # the one that Magic writes). It is about the ends of wires, which the router and the rule
    # check look at on the real shapes.
    KnownMessage(
        id="lef-old-statement",
        steps=(
            "odb-applydeftemplate",
            "odb-checkdesignantennaproperties",
            "openroad-dumprcvalues",
            "openroad-floorplan",
            "openroad-rcx",
        ),
        versions=OPENROAD_SKY130,
        texts=(_LEF,),
        explanation=_LEF_WHY,
    ),
    KnownMessage(
        id="lef-old-statement",
        steps=("odb-checkdesignantennaproperties",),
        versions=OPENROAD_IHP,
        texts=(_LEF,),
        explanation=_LEF_WHY,
    ),
    # Only these two names: the supply pins of the tile template. Source (LibreLane
    # scripts/odbpy/defutil.py, 3.0.14): the step moves signal pins and leaves supply pins alone.
    # The supplies have their own checks (power grid, LVS, the precheck of the tile).
    KnownMessage(
        id="tile-power-pins",
        steps=("odb-applydeftemplate",),
        versions=LIBRELANE,
        texts=(
            "[WARNING] Bterm VGND is declared as a 'GROUND' pin. It will be ignored.",
            "[WARNING] Bterm VPWR is declared as a 'POWER' pin. It will be ignored.",
        ),
        explanation="This step moves the signal pins to the places that the tile asks for, and "
        "leaves out the two power pins. Those belong to the power grid, which has its own check.",
    ),
    # An input that leads nowhere can be a wire that somebody forgot. So it is known only when the
    # run's own netlist has exactly as many such inputs, and the source names each of them in its
    # line "_unused". Recorded with 8, 15 and 16 inputs in three accepted tiles.
    KnownMessage(
        id="unused-inputs",
        steps=("odb-checkdesignantennaproperties",),
        versions=LIBRELANE,
        texts=(
            "[WARNING] Cell '{top}' has ({n}) input pin(s) without antenna gate information. They "
            "might not be connected to a gate.",
        ),
        only_if=_unused_on_purpose,
        explanation="These are the inputs that your source lists in its line _unused. They lead to "
        "no gate on purpose, because a tile always has the same pins.",
    ),
    # With a block in the design the same text would mean that the block gets no power. So it is
    # known only when the run itself counted no block.
    KnownMessage(
        id="openroad-no-blocks",
        steps=("openroad-generatepdn",),
        versions=OPENROAD_IHP,
        texts=("[WARNING PDN-1051] No instances found for grid (macro).",),
        only_if=_cells_only,
        explanation="The flow also has a plan for the power of ready-made blocks. Your design has "
        "no such block, so this plan is not needed.",
    ),
    # "Floating" is a fault when it is a signal. The tool prints the names below the line: known
    # only when they are the two supplies and nothing else. No cell drives a supply.
    KnownMessage(
        id="openroad-supply-nets",
        steps=("openroad-repairdesignpostgpl",),
        versions=OPENROAD_SKY130,
        texts=("[WARNING RSZ-0020] found 2 floating nets.",),
        after=(" VGND", " VPWR"),
        explanation="The two nets are VGND and VPWR, the power supply. No cell of the design "
        "drives them, because power comes from outside. The power grid has its own check.",
    ),
    KnownMessage(
        id="openroad-supply-nets-gf180",
        steps=("openroad-repairdesignpostgpl",),
        versions=OPENROAD_SKY130,
        texts=("[WARNING RSZ-0020] found 2 floating nets.",),
        after=(" VDD", " VSS"),
        explanation="The two nets are VDD and VSS, the power supply. No cell of the design drives "
        "them, because power comes from outside. The power grid has its own check.",
    ),
    # Safe for exactly these files: the log shows that the same file is read for the corners min,
    # nom and max, which differ only in the wires. Another library with a name that is taken stays
    # a warning.
    KnownMessage(
        id="sta-library-again",
        steps=(
            "openroad-repairdesignpostgpl",
            "openroad-cts",
            "openroad-resizertimingpostcts",
        ),
        versions=OPENROAD_SKY130,
        texts=tuple(
            "[WARNING STA-1140] /opt/siliconbench/pdks/sky130A/libs.ref/sky130_fd_sc_hd/lib/"
            f"{library}.lib line 1, library {library} already exists."
            for library in (
                "sky130_fd_sc_hd__tt_025C_1v80",
                "sky130_fd_sc_hd__ss_100C_1v60",
                "sky130_fd_sc_hd__ff_n40C_1v95",
            )
        ),
        explanation=_AGAIN,
    ),
    KnownMessage(
        id="sta-library-again",
        steps=(
            "openroad-repairdesignpostgpl",
            "openroad-cts",
            "openroad-resizertimingpostcts",
        ),
        versions=OPENROAD_SKY130,
        texts=tuple(
            "[WARNING STA-1140] /opt/siliconbench/pdks/gf180mcuD/libs.ref/gf180mcu_fd_sc_mcu7t5v0/"
            f"lib/{library}.lib line 17, library {library} already exists."
            for library in (
                "gf180mcu_fd_sc_mcu7t5v0__tt_025C_5v00",
                "gf180mcu_fd_sc_mcu7t5v0__ss_125C_4v50",
                "gf180mcu_fd_sc_mcu7t5v0__ff_n40C_5v50",
            )
        ),
        explanation=_AGAIN,
    ),
    # Safe: the router skips a rule that the kit writes for every design; the layers are those of
    # the kit. The finished layout is checked by Magic and KLayout, and those results count.
    KnownMessage(
        id="router-contact-rule",
        steps=("openroad-detailedrouting",),
        versions=OPENROAD_SKY130 + WAFER_SPACE,
        texts=tuple(
            "[WARNING DRT-0349] LEF58_ENCLOSURE with no CUTCLASS is not supported. Skipping for "
            f"layer {layer}"
            for layer in (
                *("mcon", "via", "via2", "via3", "via4"),  # SKY130
                *("Via1", "Via2", "Via3", "Via4"),  # GF180 and SG13G2
                *("Cont", "TopVia1", "TopVia2"),  # SG13G2
            )
        ),
        explanation=_VIA,
    ),
    KnownMessage(
        id="router-contact-rule",
        steps=("openroad-detailedrouting",),
        versions=OPENROAD_IHP,
        texts=tuple(
            "[WARNING DRT-0349] LEF58_ENCLOSURE with no CUTCLASS is not supported. Skipping for "
            f"layer {layer}"
            for layer in ("Cont", "Via1", "Via2", "Via3", "TopVia1")
        ),
        explanation=_VIA,
    ),
    # A missing cell is a fault. These three are not cells of the design: the flow puts them in
    # itself to fill gaps and to connect the wells, and they have no logic and no signal pin. Their
    # names and the names of their places are written out; any other cell stays a warning.
    KnownMessage(
        id="sta-filler-cells",
        steps=("openroad-stapostpnr",),
        versions=OPENROAD_SKY130,
        texts=tuple(
            "Warning: /tmp/nanomuck-flow-{job}/runs/{job}/{n}-openroad-fillinsertion/"
            f"{{name}}.nl.v line {{n}}, module sky130_fd_sc_hd__{cell} not found. "
            f"Creating black box for {place}_{{n}}_{{n}}."
            for cell, place in (
                ("fill_1", "FILLER"),
                ("fill_2", "FILLER"),
                ("tapvpwrvgnd_1", "TAP_TAPCELL_ROW"),
            )
        ),
        explanation="The flow adds filler and tap cells that only fill gaps and carry power. They "
        "have no signal, so the timing files do not list them and no timing path goes through "
        "them.",
    ),
    # Carries the word "error" and stands in accepted builds. Safe: the log goes on with the next
    # command of the recipe and ends with the mapped netlist. Yosys keeps the registers itself.
    KnownMessage(
        id="abc-only-logic",
        steps=("yosys-synthesis",),
        versions=("Yosys 0.62", "Yosys 0.66", "Yosys 0.71"),
        texts=("ABC: Error: The network is combinational.",),
        explanation=_ABC,
    ),
    KnownMessage(
        id="abc-only-logic",
        steps=("yosys-synthesis",),
        versions=("Yosys 0.71",),
        texts=('ABC: Warning: The network is combinational (run "fraig" or "fraig_sweep").',),
        explanation=_ABC,
    ),
    # Safe: about the cell library, right after it is read and before the design.
    KnownMessage(
        id="abc-cells-with-two-outputs",
        steps=("yosys-synthesis",),
        versions=("Yosys 0.62",),
        texts=(
            'ABC: Warning: Detected 2 multi-output cells (for example, "sky130_fd_sc_hd__fa_1").',
        ),
        explanation=_TWO_OUTPUTS,
    ),
    KnownMessage(
        id="abc-cells-with-two-outputs",
        steps=("yosys-synthesis",),
        versions=("Yosys 0.62", "Yosys 0.66"),
        texts=(
            "ABC: Warning: Detected 6 multi-output cells (for example, "
            '"gf180mcu_fd_sc_mcu7t5v0__addf_1").',
        ),
        explanation=_TWO_OUTPUTS,
    ),
    # For a whole chip the points where power enters matter, and then it stays a warning. Known
    # only when the run itself counted no pad and no block.
    KnownMessage(
        id="librelane-supply-points",
        steps=("asic_flow",),
        versions=LIBRELANE,
        texts=(
            "'VSRC_LOC_FILES' was not given a value, which may make the results of IR drop "
            "analysis inaccurate. If you are not integrating a top-level chip for manufacture, you "
            "may ignore this warning, otherwise, see the documentation for 'VSRC_LOC_FILES'.",
        ),
        only_if=_cells_only,
        explanation="A whole chip can have a list of the points where power enters. Your design "
        "has no pads, and the tool itself says that the line can be ignored then.",
    ),
    # A chip with pads, without the list: OpenROAD then feeds the power in where the supply pins of
    # the design are (the log of the step: "All shapes on net VDD are connected").
    KnownMessage(
        id="librelane-supply-at-the-pads",
        steps=("asic_flow",),
        versions=WAFER_SPACE,
        texts=(
            "'VSRC_LOC_FILES' was not given a value, which may make the results of IR drop "
            "analysis inaccurate. If you are not integrating a top-level chip for manufacture, you "
            "may ignore this warning, otherwise, see the documentation for 'VSRC_LOC_FILES'.",
        ),
        only_if=_power_at_the_pads,
        explanation="The build has no separate list of the points where power enters. Then the "
        "places of the supply pins count, and NanoMuck looked: in the finished chip each of them "
        "lies on a power pad of its own, and no power pad is left out.",
    ),
    # Printed between two rounds of the global router, while it lays some wires again. What counts
    # is the finished chip: LVS, the detailed routes, and the times with the values of real wires.
    KnownMessage(
        id="openroad-route-not-there-yet",
        steps=("openroad-repairdesignpostgrt",),
        versions=WAFER_SPACE,
        texts=(
            "[WARNING EST-0026] Missing route to pin {pin} in net {pin}.",
            "[WARNING EST-0026] message limit ({n}) reached. This message will no longer print.",
        ),
        only_if=_finished_wires,
        explanation="OpenROAD estimates the wires while its router is still changing some of "
        "them. In the finished chip no wire is missing: the layout has the same connections as the "
        "netlist, and the last timing check had the values of every wire.",
    ),
    KnownMessage(
        id="openroad-short-clock-wires",
        steps=("openroad-cts",),
        versions=WAFER_SPACE,
        texts=("[WARNING RSZ-0065] max wire length less than {n}u increases wire delays.",),
        only_if=_own_clock_wire_limit,
        explanation="The project asks for short clock wires (CTS_CLK_MAX_WIRE_LENGTH) to get "
        "steep edges. OpenROAD says that the clock arrives a little later then. The timing checks "
        "of the run include that.",
    ),
    # The kit's own files have this parameter. A .subckt line of the project with m= would give the
    # same text and could change a result, so it is known only when there is none.
    KnownMessage(
        id="ngspice-kit-multiplier",
        steps=("analog_simulation", "post_layout_simulation", "rc_transient", "monte_carlo",
               "conditions"),
        versions=("ngspice-44",),
        texts=("Warning: m=xx on .subckt line will override multiplier m hierarchy!",),
        only_if=_no_own_multiplier,
        explanation="The transistor models of the process kit have a parameter with the name m, "
        "and ngspice says how it counts it. No .subckt line of your own has such a parameter.",
    ),
    # --- A whole chip for wafer.space (GF180, Magic 8.3.660) ---
    # Known from the other kits, here with the steps and versions of this target.
    KnownMessage(
        id="magic-open-files",
        steps=("magic-streamout", "magic-drc", "magic-spiceextraction"),
        versions=MAGIC_WS,
        texts=(_OPEN_FILES,),
        explanation=_OPEN_FILES_WHY,
    ),
    KnownMessage(
        id="magic-no-undo",
        steps=("magic-streamout", "magic-drc"),
        versions=MAGIC_WS,
        texts=("Warning: Calma reading is not undoable!  I hope that's OK.",),
        explanation=_NO_UNDO_WHY,
    ),
    KnownMessage(
        id="magic-finer-unit",
        steps=("magic-streamout", "magic-drc"),
        versions=MAGIC_WS,
        texts=("CIF file read warning: CIF style import: units rescaled by factor of 5 / 1",),
        explanation=_UNITS,
    ),
    KnownMessage(
        id="klayout-finer-unit",
        steps=("klayout-streamout",),
        versions=WAFER_SPACE,
        texts=(
            "Warning: DEF UNITS does not match reader DBU (DEF UNITS is 2000 and corresponds to a "
            "DBU of 0.0005, but reader DBU is set to 0.001) (line=5, cell=, file={top}.def)",
        ),
        explanation=_KLAYOUT_UNIT,
    ),
    KnownMessage(
        id="openroad-start-file",
        steps=(
            "odb-cellfrequencytables",
            "odb-checkmacroantennaproperties",
            "odb-manualmacroplacement",
            "odb-reportdisconnectedpins",
            "odb-reportwirelength",
            "odb-setpowerconnections",
            "odb-writeverilogheader",
            "openroad-stapostpnr",
        ),
        versions=WAFER_SPACE,
        texts=(_START_FILE,),
        explanation=_START_FILE_WHY,
    ),
    KnownMessage(
        id="lef-old-statement",
        steps=("openroad-dumprcvalues", "openroad-floorplan", "openroad-rcx"),
        versions=WAFER_SPACE,
        texts=(_LEF,),
        explanation=_LEF_WHY,
    ),
    KnownMessage(
        id="sta-library-again",
        steps=(
            "openroad-repairdesignpostgpl",
            "openroad-cts",
            "openroad-resizertimingpostcts",
            "openroad-repairdesignpostgrt",
        ),
        versions=WAFER_SPACE,
        texts=tuple(
            "[WARNING STA-1140] /opt/siliconbench/pdks-ws/f6eeac7dad08/gf180mcuD/libs.ref/"
            f"{library}/lib/{library}__{corner}.lib line 17, library {library}__{corner} already "
            "exists."
            for library in ("gf180mcu_fd_sc_mcu7t5v0", "gf180mcu_fd_io")
            for corner in ("tt_025C_5v00", "ss_125C_4v50", "ff_n40C_5v50")
        ),
        explanation=_AGAIN,
    ),
    # Safe for exactly these five: the cells of the template, which the target copies from a fixed
    # commit. Looked up in their files: no pin, no delay, the same file for every corner.
    KnownMessage(
        id="sta-label-cells-again",
        steps=(
            "openroad-repairdesignpostgpl",
            "openroad-cts",
            "openroad-resizertimingpostcts",
            "openroad-repairdesignpostgrt",
        ),
        versions=WAFER_SPACE,
        texts=tuple(
            f"[WARNING STA-1140] /tmp/nanomuck-flow-{{job}}/ws/ip/gf180mcu_ws_ip__{cell}/lib/"
            f"gf180mcu_ws_ip__{cell}.lib line 1, library gf180mcu_ws_ip__{cell} already exists."
            for cell in _LABEL_CELLS
        ),
        explanation="The logo, the numbers and the marker on the chip have one timing file each, "
        "and it is read again for each of the nine timing corners. There is no timing in it, "
        "because these cells have no pins.",
    ),
    # A block without pins can be a block that somebody forgot to connect. These five have none:
    # looked up in the Verilog and LEF files of the template. Netgen says it twice, once while it
    # reads the netlist of the layout and once while it compares. LVS has its own result.
    KnownMessage(
        id="netgen-label-cells",
        steps=("netgen-lvs",),
        versions=("Netgen 1.5.320",),
        texts=tuple(f"Warning:  Cell gf180mcu_ws_ip__{cell} has no pins" for cell in _LABEL_CELLS),
        explanation="The logo, the numbers and the marker are pictures in metal. They have no pins "
        "on purpose, so there is nothing to connect.",
    ),
    # Only with exactly these names below, so all digital outputs have a time. The template's
    # chip_top.sdc sets the times of the other pads. An input pad is in the second list because
    # chip_top calls every pad "inout". Any other name makes both lines a warning again: a pad of
    # the design without a time is a fault. The build check "Timing constraints" judges the same
    # list for itself. Recorded for the half slot, which has four analog and four input pads.
    KnownMessage(
        id="sta-inputs-without-time",
        steps=("openroad-staprepnr", "openroad-stamidpnr", "openroad-stapostpnr"),
        versions=WAFER_SPACE,
        texts=("Warning: There are 5 input ports missing set_input_delay.",),
        after=(*_ANALOG_PADS, "  clk_PAD"),
        explanation="Each input needs a time at which its signal arrives, except these five pads. "
        "The clock is what the times are counted from, and the analog pads carry no digital "
        "signal.",
    ),
    KnownMessage(
        id="sta-outputs-without-time",
        steps=("openroad-staprepnr", "openroad-stamidpnr", "openroad-stapostpnr"),
        versions=WAFER_SPACE,
        texts=("Warning: There are 10 unconstrained endpoints.",),
        after=(
            *_ANALOG_PADS,
            "  clk_PAD",
            *(f"  input_PAD[{pad}]" for pad in range(4)),
            "  rst_n_PAD",
        ),
        explanation="Each output needs a time limit for its signal. These ten pads are no digital "
        "outputs: the clock, the reset, four inputs and four analog pads.",
    ),
    # The same list with 26 pads more: the sample mcu-chip has 38 pads for both directions and uses
    # twelve of them. A pad that can drive and has no time is a fault, so the finished netlist
    # must hold each of the 26 off. The same 37 lines stand in all 16 timing logs of the run.
    KnownMessage(
        id="sta-unused-pads-without-time",
        steps=("openroad-staprepnr", "openroad-stamidpnr", "openroad-stapostpnr"),
        versions=WAFER_SPACE,
        texts=("Warning: There are 36 unconstrained endpoints.",),
        after=(
            *_ANALOG_PADS,
            *(f"  {pad}" for pad in _UNUSED_PADS),
            "  clk_PAD",
            *(f"  input_PAD[{pad}]" for pad in range(4)),
            "  rst_n_PAD",
        ),
        explanation="Each output needs a time limit for its signal. These 36 pads send none: the "
        "clock, the reset, four inputs, four analog pads, and 26 pads that this chip does not use. "
        "The finished netlist holds the outputs of those 26 off.",
        only_if=_unused_pads_are_off,
    ),
    # Only the two supplies. Source (pad/src/ICeWall.cpp, makeBTerm, dcf3613): the net has no
    # connection point yet, so one is made on the net with its name, at the place of the supply
    # pad. If that fails, the step stops with an error (PAD-0034). The power grid and LVS are
    # checked later.
    KnownMessage(
        id="openroad-supply-terminals",
        steps=("openroad-padring",),
        versions=WAFER_SPACE,
        texts=tuple(
            f'[WARNING PAD-0033] Could not find a block terminal associated with net: "{net}", '
            "creating now."
            for net in ("VDD", "VSS")
        ),
        explanation="The netlist of the chip has no ports for the two supplies VDD and VSS. So "
        "OpenROAD makes their connection points itself, at the supply pads. The power grid has its "
        "own check.",
    ),
    # Carries the word "error" and stands in accepted builds. Source (database/DBcell.c,
    # DBCellFindDup, 8.3.660): a cell is left out only if the same cell is there already with the
    # same box, all six numbers of its place and direction, and the same rows and columns. So a
    # mirrored or turned copy is never dropped. Counted again with KLayout in both finished
    # layouts: 13481 (mcu-chip) and 16177 (ws-chip) exact copies, as many as Magic's lines for each
    # pair of cells, and none with the same box in another direction. KLayout's rule check and the
    # official precheck read the same file and keep both copies.
    # Only cells of the pad library and of the kit's filling. A block of the design that lies twice
    # on one spot stays a warning.
    KnownMessage(
        id="magic-same-place",
        steps=("magic-drc",),
        versions=MAGIC_WS,
        texts=(
            *(_twice(f"METAL{metal}_FILL", f"Metal{metal}_fill_cell") for metal in range(1, 6)),
            _twice("POLY2_FILL", "Poly2_fill_cell"),
            _twice("COMP_FILL", "COMP_fill_cell"),
            *(_twice(cell, "M{n}_M{n}_CDNS_{n}") for cell in _PAD_CELLS),
        ),
        explanation=_TWICE,
    ),
    KnownMessage(
        id="magic-same-place",
        steps=("magic-streamout",),
        versions=MAGIC_WS,
        texts=tuple(_twice(cell, "M{n}_M{n}_CDNS_{n}") for cell in _PAD_CELLS[:4]),
        explanation=_TWICE,
    ),
    # After this line Magic is silent about the rest of one file. Source (calma/CalmaRead.c,
    # 8.3.660): 99 messages for each file, and the count starts again with the next one. The line
    # above says which file it is: the pad library of the kit, the same for every chip. What Magic
    # kept to itself must not have changed the layout, so it is known only when the run found no
    # difference to the layout of KLayout. The rule check reads all cells again without a limit.
    KnownMessage(
        id="magic-message-limit",
        steps=("magic-streamout",),
        versions=MAGIC_WS,
        before=_twice("moscap_routing", "M{n}_M{n}_CDNS_{n}"),
        texts=("Error limit set:  Remaining errors will not be reported.",),
        only_if=_layouts_agree,
        explanation="Magic stops after 99 messages about one file, here the file with the pad "
        "cells of the kit. The layout from Magic was compared with the one from KLayout, and there "
        "is no difference.",
    ),
    # Source (cif/CIFrdutils.c, 8.3.660): said once, for the first corner off the grid, and then
    # never again. So the line alone does not clear a shape of the design that is read later. It is
    # known only behind this cell of the pad library, and only when KLayout, which moves nothing,
    # looked for corners off the grid on the whole chip and found none. Looked at in the recorded
    # layout: a few shapes in the corner pad cell lie 1 or 2 nm off the grid, and other shapes of
    # the same cell cover those corners.
    KnownMessage(
        id="magic-kit-cell-grid",
        steps=("magic-streamout", "magic-drc"),
        versions=MAGIC_WS,
        before='Reading "POWER_RAIL_COR_1".',
        texts=("CIF file read warning: Input off lambda grid by 4/5; snapped to grid.",),
        only_if=_on_the_grid,
        explanation="A shape in the corner pad cell of the kit lies a few millionths of a "
        "millimetre off the grid, and Magic moves it. KLayout moves nothing, and it found no "
        "corner off the grid on the whole chip.",
    ),
    # A pin that is missing or there twice would give the same text. So the pins are counted again
    # in the file. Source (lef/defRead.c, 8.3.660): each further place of a pin counts as one more.
    KnownMessage(
        id="magic-pin-count",
        steps=("magic-streamout", "magic-spiceextraction"),
        versions=MAGIC_WS,
        texts=(
            "DEF read, Line {n} (Warning): Number of pins read ({n}) does not match the number "
            "declared ({n}).",
            "DEF Read: encountered 1 warning total.",
        ),
        only_if=_pins_with_more_places,
        explanation="The supplies VDD and VSS have several pads each, and Magic counts every pad "
        "as a pin of its own. NanoMuck counted the pins in the file again: none is missing and "
        "none is too many.",
    ),
)


# --- The search ----------------------------------------------------------------------------------


@lru_cache(maxsize=512)
def _pattern(entry: KnownMessage, message: str, job_id: str) -> re.Pattern[str]:
    def exact(text: str) -> str:
        # A build of 0.5.0-rc.4 worked in a folder with the program's earlier name.
        text = re.escape(text).replace(
            re.escape("/tmp/nanomuck-flow-"), "/tmp/(?:nanomuck|wafersmith)-flow-")
        text = text.replace(r"\{n\}", r"\d+").replace(r"\{job\}", re.escape(job_id))
        return text.replace(r"\{name\}", r"[\w$]+").replace(r"\{pin\}", r"[\w$\\./\[\]]+")

    above = [exact(entry.before)] if entry.before else []
    block = r"\n".join([*above, exact(message), *map(exact, entry.after)])
    top = r"\{top\}"
    return re.compile(block.replace(top, r"(?P<top>[\w$]+)", 1).replace(top, "(?P=top)"))


def find(
    lines: list[str], index: int, step: str, versions: dict[str, str], job_id: str
) -> KnownMessage | None:
    """The entry for the line at ``index``, with only the text that the line has.

    Its ``only_if`` is still to be asked.
    """
    recorded = "\n".join(versions.values())
    for entry in KNOWN:
        if step not in entry.steps or not any(
            re.search(rf"(?<![\w.]){re.escape(version)}(?![\w.])", recorded)
            for version in entry.versions
        ):
            continue
        above = lines[max(index - 1, 0) : index] if entry.before else []
        block = [*above, lines[index].strip(), *lines[index + 1 : index + 1 + len(entry.after)]]
        for text in entry.texts:
            if _pattern(entry, text, job_id).fullmatch("\n".join(block)):
                return replace(entry, texts=(text,))
    return None
