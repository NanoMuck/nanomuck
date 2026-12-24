"""Whether the size of the chip in the settings has room for its gates.

LibreLane keeps an edge free on each side, counted in the smallest places for a gate (the site of
the library: scripts/openroad/floorplan.tcl of 3.0.14). Gates stand only inside this edge. A size
without an inside stops the build after its first minute, a too small one later. Both are known
before.

It speaks only when the size of the settings counts: a chip with pads, a Tiny Tapeout tile and a
slot of wafer.space have a size of their own, and the flow for ASAP7 chooses it.
"""

from __future__ import annotations

import json
import math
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
WHERE = "Size of the chip, under Digital ASIC build in Project settings"
BLOCK_WHERE = "Its size stands with the block in Project settings"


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


def fitting(descriptor: dict[str, Any], gates: float | None = None) -> list[int]:
    """A width and height that leave the gates (µm²) half of the room, as LibreLane does when it
    chooses the size. Never below the size that is known to work for a small design."""
    edge = _edge(descriptor) or (0.0, 0.0)
    side = math.sqrt((gates or 0) / 0.5)
    longest = max(side + edge[0], side + edge[1])
    least = USUAL if (descriptor.get("asic") or {}).get("pdk") in KITS else OTHER
    return [max(least, math.ceil(longest / 10) * 10)] * 2


def too_full(descriptor: dict[str, Any], gates: float | None) -> str | None:
    """What to say when the gates of the last synthesis hardly fit. It is an estimate."""
    free = inside(descriptor)
    if not gates or free is None or min(free) <= 0 or gates <= FULL * free[0] * free[1]:
        return None
    room = free[0] * free[1]
    return (f"The gates need about {_round(gates)} µm², and a {what(descriptor)} of "
            f"{said(*size(descriptor))} has room for {_round(room)} µm² inside its edge. "
            "The wires need room, too, so this may not fit.")


def larger(descriptor: dict[str, Any], run: Path) -> str:
    """What to do after a build that stopped for want of room, with a size for its gates."""
    if descriptor.get("block"):
        return f"Give the block more area. {BLOCK_WHERE}."
    todo = f"Give the chip more area: {WHERE}, width and height."
    now, fits = size(descriptor) or (0, 0), fitting(descriptor, gates := gates_of(run))
    more = gates and min(now) < fits[0]   # else it is not the number of gates that needs the room
    return f"{todo} {said(*fits)} is enough for the gates of this design." if more else todo


def _round(value: float) -> str:
    digits = max(0, len(str(int(value))) - 3)
    return f"{round(value / 10**digits) * 10**digits:,}"


def gates_of(run: Path) -> float | None:
    """The area of the gates (µm²) that the synthesis of this LibreLane run made."""
    for state in sorted(run.glob("*-yosys-synthesis/state_out.json")):
        try:
            metrics = json.loads(state.read_text(encoding="utf-8"))["metrics"]
            area = metrics["design__instance__area"]
        except (OSError, ValueError, KeyError, TypeError):
            continue
        if isinstance(area, int | float) and 0 < area < math.inf:
            return float(area)
    return None
