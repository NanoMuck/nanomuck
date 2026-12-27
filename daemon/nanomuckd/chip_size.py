"""Whether the size of the chip in the settings has room for its gates.

LibreLane keeps an edge free on each side, counted in the smallest places for a gate (the site of
the library: scripts/openroad/floorplan.tcl of 3.0.14). Gates stand only inside this edge. A size
without an inside stops the build after its first minute, a too small one later. Both are known
before.

It speaks only when the size of the settings counts: a chip with pads, a Tiny Tapeout tile and a
slot of wafer.space have a size of their own, and the flow for ASAP7 chooses it. After a build that
found no place for its gates, the numbers of that build count instead (``Fill``). Before a build it
takes the gates of an earlier run, mostly of a timing check, for a size to try (``advice``). Which
run that is says gate_room.py.
"""

from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

# Width and height of one site, from the LEF files of the pinned kits (sky130 8afc8346, IHP
# e73adb40). For a library that is not here nothing is said.
SITES = {
    **dict.fromkeys(("sky130_fd_sc_hd", "sky130_fd_sc_hdll"), (0.46, 2.72)),
    **dict.fromkeys(("sky130_fd_sc_hs", "sky130_fd_sc_ms", "sky130_fd_sc_ls"), (0.48, 3.33)),
    "sky130_fd_sc_hvl": (0.48, 4.07),
    **dict.fromkeys(("sg13g2_stdcell", "sg13cmos5l_stdcell"), (0.48, 3.78)),
}
KITS = ("sky130A", "sky130B", "ihp-sg13g2", "ihp-sg13cmos5l")
SIDES = {"LEFT": 12, "RIGHT": 12, "BOTTOM": 4, "TOP": 4}   # LibreLane's own margins, in sites
USUAL, OTHER = 100, 150   # µm: a starting project in these kits and in any other one
FULL = 0.75   # of the inside. A recorded build with 0.79 was too full, one with 0.41 was accepted
EMPTY = 0.1   # of the room. Builds with less were accepted, on the smallest usual sizes
HALO = 10   # µm that LibreLane keeps free of gates on each side of a hard block
PIN = 2   # µm of an edge for one pin, more than the tools keep between two of them
PACKED = 0.8   # of the room. Recorded builds found no place from 0.92 on; one was finished at 0.84
HEADER_BYTES = 32_000_000
WHERE = "Size of the chip, under Digital ASIC build in Project settings"
BLOCK_WHERE = "Its size is dieArea of this block in the project file"


def size(descriptor: dict[str, Any]) -> tuple[float, float] | None:
    """Width and height of the settings. None when the build does not take them."""
    asic = descriptor.get("asic") or {}
    area = asic.get("dieArea")
    if (not area or asic.get("flow") != "librelane" or "chip" in descriptor
            or descriptor.get("target")):
        return None
    return area[2] - area[0], area[3] - area[1]


def _settings(descriptor: dict[str, Any]) -> dict[str, Any]:
    asic = descriptor.get("asic") or {}
    return {**(asic.get("tuning") or {}), **(asic.get("overrides") or {})}


def _edge(descriptor: dict[str, Any]) -> tuple[float, float] | None:
    """What the edges of both sides take from the width and from the height."""
    asic, given = descriptor.get("asic") or {}, _settings(descriptor)
    site = SITES.get(asic.get("scl")) if asic.get("pdk") in KITS else None
    many = {side: given.get(f"{side}_MARGIN_MULT", usual) for side, usual in SIDES.items()}
    if site is None or not all(isinstance(one, int | float) for one in many.values()):
        return None
    return (many["LEFT"] + many["RIGHT"]) * site[0], (many["BOTTOM"] + many["TOP"]) * site[1]


def inside(descriptor: dict[str, Any]) -> tuple[float, float] | None:
    """Width and height of the place for gates, 0 or less when there is none. None: not known."""
    whole, own = size(descriptor), _settings(descriptor).get("CORE_AREA")
    if whole is None:
        return None
    if own is not None:
        try:
            left, bottom, right, top = map(float, own.split() if isinstance(own, str) else own)
        except (TypeError, ValueError):
            return None
        return right - left, top - bottom
    edge = _edge(descriptor)
    return edge and (whole[0] - edge[0], whole[1] - edge[1])


def _um(value: float) -> str:
    return f"{value:.4g}"


def said(width: float, height: float) -> str:
    return f"{_um(width)} x {_um(height)} µm"


def no_room(descriptor: dict[str, Any]) -> str | None:
    """Why no build with this size can work: not one row of gates fits inside the edge."""
    free = inside(descriptor)
    if free is None:
        return None
    site = SITES.get((descriptor.get("asic") or {}).get("scl"), (0.0, 0.0))
    if free[0] > 0 and free[1] > 0 and free[0] >= site[0] and free[1] >= site[1]:
        return None
    whole = size(descriptor)
    edge = [math.ceil(round(one - rest, 6)) for one, rest in zip(whole, free, strict=True)]
    return (f"The {what(descriptor)} is too small: {said(*whole)}. Its edge alone needs "
            f"{edge[0]} x {edge[1]} µm, so there is no room for gates.")


def what(descriptor: dict[str, Any]) -> str:
    return f"block {descriptor['block']}" if descriptor.get("block") else "chip"


def placed_blocks(descriptor: dict[str, Any]) -> float | None:
    """What the hard blocks take of the room (µm²), with the strips around them. 0 without any.
    None: a setting of the person's own brings some, and their size is not known here."""
    asic, given = descriptor.get("asic") or {}, _settings(descriptor)
    if given.get("MACROS"):
        return None
    strips = [given.get(f"FP_MACRO_{way}_HALO", HALO) for way in ("HORIZONTAL", "VERTICAL")]
    taken = 0.0
    for macro in (asic.get("macros") or {}).values():
        area = ((descriptor.get("blocks") or {}).get(macro.get("block")) or {}).get("dieArea")
        if not area or not all(isinstance(one, int | float) for one in strips):
            return None
        taken += (area[2] - area[0] + 2 * strips[0]) * (area[3] - area[1] + 2 * strips[1])
    return taken


def fitting(descriptor: dict[str, Any], gates: float | None = None,
            edge: tuple[float, float] | None = None, lost: float = 0) -> list[int]:
    """A width and height that leave the gates (µm²) half of the room beside the hard blocks, as
    LibreLane does when it chooses the size. Never below the size that is known to work for a small
    design. ``edge``: what a build of this chip really left free."""
    edge = edge or _edge(descriptor) or (0.0, 0.0)
    side = math.sqrt((gates or 0) / 0.5 + lost)
    longest = max(side + edge[0], side + edge[1])
    least = USUAL if (descriptor.get("asic") or {}).get("pdk") in KITS else OTHER
    return [max(least, math.ceil(longest / 10) * 10)] * 2


def _needs(descriptor: dict[str, Any], gates: float, fill: Fill | None) -> tuple[float, str] | None:
    """The room for gates, and both in words. For a library whose edge is not known here the whole
    chip counts, which is more than the room."""
    whole, free = size(descriptor), inside(descriptor)
    if (whole is None or free is not None and min(free) <= 0
            or free is None and _own_frame(descriptor)
            or _settings(descriptor).get("FP_DEF_TEMPLATE")):   # the room comes from this file
        return None
    blocks = fill.lost if fill else placed_blocks(descriptor) or 0
    room = max(fill.room_in(*whole) if fill else math.prod(free or whole) - blocks, 0)
    has = (f"has room for {_round(room)} µm² inside its edge" if fill or free else
           f"has {_round(room)} µm² with its edge")
    beside = " beside its hard blocks" if blocks else ""
    return room, (f"The gates need about {_round(gates)} µm², and a {what(descriptor)} of "
                  f"{said(*whole)} {has}{beside}.")


def too_full(descriptor: dict[str, Any], gates: float | None, fill: Fill | None = None
             ) -> str | None:
    """What to say when the gates of the last synthesis hardly fit. It is an estimate. ``fill``: a
    build with the same edge that found no place for them knows the room better."""
    found = _needs(descriptor, gates, fill) if gates else None
    if not found or gates <= FULL * found[0]:   # type: ignore[operator]
        return None
    return f"{found[1]} The wires need room, too, so this may not fit."


def _too_empty(descriptor: dict[str, Any], gates: float, fits: list[int]) -> str | None:
    """The same for a size with many times the room, as an example or a guess leaves it. A design
    with hard blocks says nothing: the synthesis does not know the room that they take."""
    found, whole = _needs(descriptor, gates, None), size(descriptor)
    if (not found or gates >= EMPTY * found[0] or descriptor.get("blocks")
            or _own_frame(descriptor) or _settings(descriptor).get("MACROS")
            or not all(now >= 2 * new for now, new in zip(whole, fits, strict=True))):
        return None
    return f"{found[1]} Most of it stays empty, and a large chip costs more and takes longer."


def advice(descriptor: dict[str, Any], run: Path, gates: float | None, fill: Fill | None = None
           ) -> dict[str, Any] | None:
    """What a person should know about the size of the chip before a build, from the gates of an
    earlier run, with a size to try. ``small``: they hardly fit; else most of the chip is empty."""
    if not gates or size(descriptor) is None:
        return None
    blocks = 0 if fill else placed_blocks(descriptor)
    fits = to_try(descriptor, fill, gates)
    small = too_full(descriptor, gates, fill)
    # Beside a hard block of an unknown size nobody knows how empty the chip is.
    if not small and (fill or blocks is None or not _too_empty(descriptor, gates, fits)):
        return None
    fits, pins = _with_pins(fits, run), pins_of(run)
    told = small or (_too_empty(descriptor, gates, fits) if pins else None)
    if told is None:
        return None
    if own := _own_frame(descriptor):
        return {"message": told, "small": True,
                "hint": f"The setting {own} fixes the room, so another width and height change "
                        "nothing. Correct it, or make the design smaller."}
    if blocks is None:
        return {"message": told, "small": True,
                "hint": f"Make it larger: {WHERE}. Its hard blocks need room as well."}
    # How a hard block divides the room is not known before a build.
    enough = "is enough" if fill or inside(descriptor) and not blocks else "should be enough"
    return {"message": told, "small": bool(small), "useSize": fits,
            "hint": f"Make it {'larger' if small else 'smaller'}: {WHERE}. {said(*fits)} {enough} "
                    "for the gates of this design."}


def _with_pins(fits: list[int], run: Path) -> list[int]:
    """This size, or a larger one for the pins of this run: they stand on the edges, and need some
    length of them."""
    return [max(one, math.ceil((pins_of(run) or 0) * PIN / 4 / 10) * 10) for one in fits]


def same_edge(descriptor: dict[str, Any], made: dict[str, Any]) -> bool:
    """The build with these settings (``made``) left the edge free that the project asks for now."""
    own = _settings(descriptor)
    return not any(one.get(name) for one in (own, made) for name in FRAMES) and all(
        made.get(name, usual) == own.get(name, usual)
        for name, usual in ((f"{side}_MARGIN_MULT", usual) for side, usual in SIDES.items()))


def same_size(descriptor: dict[str, Any], made: dict[str, Any]) -> bool:
    """The build with these settings (``made``) had the width, the height and the room inside the
    edge that the project asks for now."""
    asic, own = descriptor.get("asic") or {}, _settings(descriptor)
    usual = {f"{side}_MARGIN_MULT": many if asic.get("pdk") in KITS else None
             for side, many in SIDES.items()} | dict.fromkeys(FRAMES)
    # In a process whose margins are not known here, those of the build are its usual ones.
    return _numbers(made.get("DIE_AREA")) == _numbers(asic.get("dieArea")) and all(
        name not in own and many is None and name not in FRAMES
        or _numbers(made.get(name, many)) == _numbers(own.get(name, many))
        for name, many in usual.items())


def _numbers(value: Any) -> Any:
    """[0, 0, 90, 90] for "0 0 90 90", and [4] for 4 and "4". What is no number stays as it is."""
    try:
        return [float(one) for one in (value if isinstance(value, list | tuple)
                                       else str(value).split())]
    except (TypeError, ValueError):
        return value


def _larger_size(descriptor: dict[str, Any], run: Path, fill: Fill | None) -> list[int] | None:
    """A size for the gates of this build. None: they are not known, or it has no more room than
    now, so it is not the number of gates that needs the room."""
    if not (gates := fill.gates if fill and fill.counts else gates_of(run)):
        return None
    if (lost := fill.lost if fill else placed_blocks(descriptor)) is None:
        return None
    fits = to_try(descriptor, fill, gates)
    now = size(descriptor) or (fill.die if fill else _die_of(run))
    edge = fill.edge if fill else _edge(descriptor) or (0.0, 0.0)
    return _with_pins(fits, run) if _room(fits, edge, lost) > _room(now, edge, lost) else None


def fixed_by(descriptor: dict[str, Any], pins: bool = False) -> str | None:
    """The setting that takes the room from width and height. ``pins``: these stand on the edges of
    the chip, which CORE_AREA leaves alone."""
    own = _own_frame(descriptor)
    return None if pins and own == "CORE_AREA" else own


def larger(descriptor: dict[str, Any], run: Path, pins: bool = False) -> str:
    """What to do after a build that stopped for want of room, with a size for its gates. ``pins``:
    it was the pins that found no room, and nothing is known of a size for them."""
    fill, asic = fill_of(run), descriptor.get("asic") or {}
    if own := fixed_by(descriptor, pins):
        return (f"The setting {own} of this build fixes the room, so another width and height "
                "change nothing. Correct it, or make the design smaller.")
    if elsewhere := descriptor.get("block") or "chip" in descriptor:
        todo = (f"Give the block more area. {BLOCK_WHERE}." if descriptor.get("block") else
                "Give the chip more area: its size is in Chip & pads.")
    elif fill and not asic.get("dieArea"):
        todo = (f"LibreLane chose the size of this chip itself, {fill.die[0]:.0f} x "
                f"{fill.die[1]:.0f} µm. Set a larger one: {WHERE}, width and height.")
    else:
        todo = f"Give the chip more area: {WHERE}, width and height."
    if pins or (fits := _larger_size(descriptor, run, fill)) is None:
        return todo
    if fill and fill.known and fill.full:
        return (f"{todo} Try {said(*fits)}: these gates take about {100 * fill.share(*fits):.0f} % "
                "of the room there.")
    return todo if elsewhere else f"{todo} {said(*fits)} is enough for the gates of this design."


def offered(descriptor: dict[str, Any], run: Path) -> list[int] | None:
    """The size that ``larger`` names, for a button that writes it into the settings. None: there
    is none, the settings have as much room by now, or the size is not theirs to say."""
    if ("chip" in descriptor or descriptor.get("block") or descriptor.get("target")
            or _own_frame(descriptor)):
        return None
    return _larger_size(descriptor, run, fill_of(run))


def _own_frame(descriptor: dict[str, Any]) -> str | None:
    return next((name for name in FRAMES if _settings(descriptor).get(name)), None)


def _round(value: float) -> str:
    digits = max(0, len(str(int(value))) - 3)
    return f"{round(value / 10**digits) * 10**digits:,}"


def _metrics(path: Path) -> dict[str, Any]:
    try:
        read = json.loads(path.read_text(encoding="utf-8"))
        found = read.get("metrics", read)
    except (OSError, ValueError, AttributeError):
        return {}
    return found if isinstance(found, dict) else {}


def _area(metrics: dict[str, Any], name: str) -> float | None:
    value = metrics.get(f"design__{name}")
    return float(value) if isinstance(value, int | float) and 0 <= value < math.inf else None


def _box(metrics: dict[str, Any], name: str) -> tuple[float, float] | None:
    try:
        left, bottom, right, top = map(float, metrics[f"design__{name}__bbox"].split())
    except (KeyError, ValueError, AttributeError):
        return None
    return right - left, top - bottom


def _die_of(run: Path) -> tuple[float, float]:
    """The size that LibreLane chose itself; 0 x 0 when the build ended before it had one."""
    return next((die for state in sorted(run.glob("*/state_out.json"), reverse=True)
                 if (die := _box(_metrics(state), "die"))), (0.0, 0.0))


def metrics_after(run: Path, step: str) -> dict[str, Any] | None:
    """The numbers of this LibreLane run behind such a step. None: it did not come so far."""
    return next((_metrics(state) for state in sorted(run.glob(f"*-{step}/state_out.json"))), None)


def gates_of(run: Path) -> float | None:
    """The area of the gates (µm²) that the synthesis of this LibreLane run made."""
    return next((area for state in sorted(run.glob("*-yosys-synthesis/state_out.json"))
                 if (area := _area(_metrics(state), "instance__area"))), None)


def pins_of(run: Path) -> int | None:
    """How many pins the design has, from the header that LibreLane wrote for the synthesis."""
    try:
        header = next(iter(sorted(run.glob("*-yosys-jsonheader/*.h.json"))))
        found = header.stat()
        return _pins(str(header), found.st_mtime_ns, found.st_size)
    except (StopIteration, OSError):
        return None


@lru_cache(maxsize=32)   # it holds the whole design, and the overview asks again and again
def _pins(header: str, _changed: int, length: int) -> int | None:
    try:
        modules = (json.loads(Path(header).read_text(encoding="utf-8"))["modules"]
                   if length <= HEADER_BYTES else {})
        ports = next(one["ports"] for one in modules.values()
                     if int((one.get("attributes") or {}).get("top") or "0", 2))
        return sum(len(port["bits"]) for port in ports.values())
    except (OSError, ValueError, KeyError, TypeError, AttributeError, StopIteration,
            RecursionError):
        return None


# ---- how full the chip was when a build ended ----

TOO_MANY, NO_PLACE = "[GPL-0301]", "[DPL-0036]"   # what OpenROAD says then
STEP = re.compile(r"(\d+)-")
STDCELLS, TAPS = "instance__area__stdcell", "instance__area__class:tap_cell"
# The cells at both ends of every row have fixed places. SKY130 counts them as fill cells, outside
# the gates; GF180 as end caps, among them. The corners of a pad ring are end caps in both.
CAPS, FILLS = "instance__area__class:endcap_cell", "instance__area__class:fill_cell"
AT_THE_PINS = re.compile(r"RSZ-002[78]\] Inserted")   # these buffers are in no table
ADDS = (("-cts", "the clock tree"), ("-resizertiming", "the timing repair"),
        ("-repairdesign", "the repair of slow signals"))
FRAMES = ("FP_DEF_TEMPLATE", "CORE_AREA")   # LibreLane takes the room from these


def _room(whole: tuple[float, float] | list[int], edge: tuple[float, float], lost: float) -> float:
    return max(whole[0] - edge[0], 0) * max(whole[1] - edge[1], 0) - lost


@dataclass(frozen=True)
class Fill:
    """The gates of a build that ended early, in µm², and the room for them. The cells at the ends
    of the rows are in neither of the two."""

    gates: float    # with those that the last step added, when it says how many
    before: float   # without them
    known: bool     # the last step says it
    lost: float     # what the hard blocks and the strips beside them take of the room
    die: tuple[float, float]
    edge: tuple[float, float]   # what both sides and the ends of the rows take of width and height
    step: str

    def room_in(self, width: float, height: float) -> float:
        """The room for gates on a chip of this size."""
        return _room((width, height), self.edge, self.lost)

    @property
    def room(self) -> float:
        return self.room_in(*self.die)

    @property
    def full(self) -> bool:
        return self.gates >= PACKED * self.room

    @property
    def counts(self) -> bool:
        """These gates are the ones to find room for, not those of the synthesis."""
        return self.full or not self.known

    def share(self, width: float, height: float) -> float:
        """How much of the room these gates take on another size."""
        return self.gates / max(self.room_in(width, height), 1)

    def told(self) -> str:
        """In words, with what the last step added."""
        need, added = f"{100 * self.gates / self.room:.0f} %", self.gates - self.before
        areas = f"({_round(self.gates)} of {_round(self.room)} µm²)"
        who = next((name for part, name in ADDS if part in self.step), "the last step")
        if not self.known:
            return f"They took {need} of the room {areas} before {who}, which can add more."
        if added < 0.01 * self.room:
            return f"They need about {need} of the room {areas}."
        return (f"They took {100 * self.before / self.room:.0f} % of the room, then {who} added "
                f"{_round(added)} µm², so they need about {need} of it {areas}.")


def _grown(step: Path) -> float | None:
    """How many times larger the repairs in this step made the gates: each of them ends its table
    with it. None: it is not said."""
    grown, column = None, None
    for log in sorted(step.glob("*.log")):
        for line in log.read_text(encoding="utf-8", errors="replace").splitlines():
            cells = [cell.strip() for cell in line.split("|")]
            if AT_THE_PINS.search(line):
                return None
            if "Area" in cells:
                column = cells.index("Area")
            elif cells[0] == "final" and column is not None:
                said = re.fullmatch(r"([+-]\d+(?:\.\d+)?)%", "".join(cells[column:column + 1]))
                if said is None:
                    return None
                grown, column = (grown or 1) * (1 + float(said[1]) / 100), None
    return grown if column is None else None


def errors_of(run: Path) -> str:
    try:
        return (run / "error.log").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def fill_of(run: Path) -> Fill | None:
    """How full the chip was when this LibreLane run ended because its gates found no place. None:
    it ended for another reason, or the run does not say it."""
    if not any(code in errors_of(run) for code in (TOO_MANY, NO_PLACE)):
        return None
    steps = sorted((step for step in run.iterdir()
                    if STEP.match(step.name) and step.is_dir()),
                   key=lambda step: int(STEP.match(step.name)[1]))  # type: ignore[index]
    last = next((at for at in reversed(range(len(steps)))
                 if not (steps[at] / "state_out.json").exists()), None)
    if last is None:
        return None
    step, states = steps[last], [(one.name, found) for one in steps[:last] if _area(
        found := _metrics(one / "state_out.json"), STDCELLS) is not None]
    if not states:
        return None
    metrics = states[-1][1]
    core, inner, die = _area(metrics, "core__area"), _box(metrics, "core"), _box(metrics, "die")
    # The places for gates: hard blocks take some of them away after the first of these steps.
    first, places = _area(states[0][1], "sites"), _area(metrics, "sites")
    if not core or inner is None or die is None or not first or not places:
        return None
    caps, taps = _area(metrics, CAPS) or 0, _area(metrics, TAPS) or 0
    placed = next((at for at, (name, _) in enumerate(states) if "tapendcap" in name), 0)
    ends = _ends(states[placed][1]) - _ends(states[placed - 1][1]) if placed else 0
    before = metrics[f"design__{STDCELLS}"] - caps
    # A step that ends well ends with its numbers. The clock tree writes them before it places.
    gates = _area(_metrics(step / "or_metrics_out.json"), STDCELLS)
    if gates is not None:
        gates -= caps
    elif "placement" in step.name:
        gates = before   # it moves gates and adds none
    elif (grown := _grown(step)) is not None:
        # The tables count the hard blocks, too, but no cells with a fixed place.
        counted = before - taps + (_area(metrics, "instance__area__macros") or 0)
        gates = before + counted * (grown - 1)
    fill = Fill(before if gates is None else gates, before, gates is not None,
                core * (1 - places / first), die,
                (die[0] - inner[0] + ends / inner[1], die[1] - inner[1]), step.name)
    return fill if fill.room > 0 else None


def _ends(metrics: dict[str, Any]) -> float:
    return (_area(metrics, CAPS) or 0) + (_area(metrics, FILLS) or 0)


def to_try(descriptor: dict[str, Any], fill: Fill | None, gates: float) -> list[int]:
    """A size for these gates. Pads and hard blocks keep their places, so with them no side becomes
    shorter."""
    lost = fill.lost if fill else placed_blocks(descriptor) or 0
    fits = fitting(descriptor, gates, fill and fill.edge, lost)
    if fill and "chip" in descriptor or lost:
        now = fill.die if fill else size(descriptor) or (0, 0)
        return [max(new, math.ceil(one)) for new, one in zip(fits, now, strict=True)]
    return fits


@dataclass(frozen=True)
class Frame:
    """A place of a fixed size that a target gives to a design."""

    kind: str    # "tile"
    name: str    # "1x1"
    field: str   # where another one is chosen
    action: str
    sizes: dict[str, tuple[float, float]]

    def larger(self, fill: Fill | None) -> list[str] | None:
        """The larger ones that have room for the gates, the smallest first. None: not known."""
        area = {name: width * height for name, (width, height) in self.sizes.items()}
        if self.name not in area:
            return None
        return [name for name in sorted(area, key=area.__getitem__) if area[name] > area[self.name]
                and (not fill or not fill.full or fill.share(*self.sizes[name]) <= FULL)]

    def hint(self, fill: Fill | None) -> str:
        fixed, names = f"A {self.kind} has a fixed size", self.larger(fill)
        if names == []:
            return (f"{fixed}, and there is no larger one with room for these gates. Make the "
                    "design smaller.")
        if not names or not fill or not fill.full:
            return (f"{fixed}. Choose a larger {self.field} and build again, or make the design "
                    "smaller.")
        share = 100 * fill.share(*self.sizes[names[0]])
        return (f"{fixed}. Choose {names[0]} as {self.field} and build again: these gates take "
                f"about {share:.0f} % of the room there. Or make the design smaller.")
