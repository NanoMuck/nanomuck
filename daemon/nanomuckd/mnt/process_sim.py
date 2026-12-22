"""Step-by-step process cross-section (MNT milestone 1).

The cross-section is a cut through the device along x (µm). It is divided into columns; each column
holds a stack of segments ``(z0, z1, material, info)`` in nanometres, bottom to top, with gaps where
material was removed (a gap under a remaining layer is an undercut or a released structure). The
front surface of the substrate starts at z = 0 and its back surface at z = -thickness.

Each step changes the columns with a geometric rule that is stated in ``RULES`` and shown to the
person with the drawing. The rules are simple on purpose (MNT plan: "a formula comes first"):

* deposition: directional (evaporation, sputtering at normal incidence) moves the surface up by t;
  conformal (LPCVD, ALD) moves every surface point by t in all directions (the surface is dilated by
  a disc of radius t, so steps are rounded and narrow trenches close);
* spin coating: either follows the surface (shift by t) or planarises (level surface t above the
  highest point);
* exposure and development: a mask's clear intervals expose the resist that light reaches from that
  side; a positive resist is removed where exposed, a negative resist where not;
* dry anisotropic etch: removes the target vertically by the depth, only where it is uncovered;
* wet isotropic etch and release: removes target material within distance d of every target surface
  the etchant touches, side walls and undercut parts included (a circular etch front, so it
  undercuts the mask by d). The etchant gets in from above and through open gaps; it does not pass
  through another material;
* KOH etch of (100) silicon: vertical rate in the window, side walls at 54.74° = arctan(√2) (the
  {111} planes), so a window narrower than 2·d/tan(54.74°) ends in a V-groove;
* thermal oxidation: Deal-Grove thickness (the same function as the oxidation calculator); the oxide
  grows 0.44 of its thickness into the silicon and 0.56 above the old surface; nitride masks it;
* diffusion: the junction depth of the diffusion calculator marks the doped part of exposed silicon.

Every geometric quantity is computed, never drawn by hand, so the tests can check the drawing
against known answers (layer tops and bottoms, undercut, KOH bottom width).
"""

from __future__ import annotations

import math
from collections.abc import Iterator
from dataclasses import dataclass, field
from itertools import pairwise
from typing import Any

from nanomuckd.mnt import calculators

KOH_ANGLE_DEG = math.degrees(math.atan(math.sqrt(2.0)))  # 54.7356°
KOH_TAN = math.sqrt(2.0)  # tan(54.7356°)
EPS = 1e-6  # nm
THINNEST_NM = 0.3  # about one atom: a film below it is a slip of the unit
# Bounds on one drawing. A normal process stays far below them (the largest showcase project makes
# about 2,000 rectangles); beyond them the answer would take minutes or not fit the screen.
MAX_WORK = 20_000_000
MAX_SHAPES = 150_000
SILICON_ATOMS_CM3 = 5e22
SUBSTRATE = "substrate"  # info key of the wafer itself, so a strip step cannot remove it
METALS = ("al", "au", "cu", "ag", "pt", "cr", "ti")
TRANSPARENT = ("resist", "sio2", "si3n4")  # light for the exposure passes through these

RULES = {
    "deposit": "Directional (evaporation, sputtering): the surface moves straight up by the film "
    "thickness; vertical side walls get no film. Conformal (LPCVD, ALD): the film grows equally in "
    "all directions, so side walls are covered too.",
    "spin": "The resist follows the surface (same thickness everywhere) or planarises it (flat "
    "top, the given thickness above the highest point).",
    "expose": "Light passes the clear parts of the mask and changes the resist below them.",
    "develop": "Positive resist dissolves where it was exposed, negative resist where it was not.",
    "etch-dry-anisotropic": "The material is removed straight down, only where nothing covers it. "
    "The layer below is not attacked.",
    "etch-wet-isotropic": "The liquid removes the material equally in all directions, so it also "
    "eats sideways under the edge of the mask (undercut) by the same distance.",
    "etch-koh-anisotropic": "KOH etches (100) silicon downwards and leaves side walls at 54.74° "
    "(the slow {111} crystal planes). The mask layer is assumed to survive: check its loss for "
    "your etch time.",
    "oxidize": "Oxide thickness from the Deal–Grove formula: 0.44 of it grows into the silicon, "
    "0.56 above the old surface. Silicon nitride stops oxidation. Vertical side walls are not "
    "drawn as oxidised.",
    "strip": "The named material is removed. With lift-off, everything on top of it goes too.",
    "diffuse": "Uncovered silicon is doped down to the junction depth from the diffusion "
    "calculator. Sideways diffusion, and the deeper junction after later hot steps, are not drawn.",
    "release": "Like a wet etch in all directions: the sacrificial layer disappears within the "
    "given distance of every place the etchant reaches.",
}
RECORD_ONLY = ("clean", "anneal", "bond", "dice", "inspect", "note")


class ProcessError(ValueError):
    """A step cannot be applied; the message names the step and the reason."""


class Note(str):
    """Information about a step (for example the undercut that was drawn), as opposed to a warning,
    which says that something is wrong or outside the range of a formula."""


@dataclass
class Seg:
    z0: float
    z1: float
    mat: str
    info: dict = field(default_factory=dict)

    def copy(self) -> Seg:
        return Seg(self.z0, self.z1, self.mat, dict(self.info))


Column = list  # list[Seg], ascending, non-overlapping


@dataclass
class Section:
    length_um: float
    columns: list[Column]
    work: int = 0  # counted calculation points, see MAX_WORK
    loose: list[tuple[float, float]] = field(default_factory=list)  # parts already said to float

    @property
    def n(self) -> int:
        return len(self.columns)

    @property
    def dx_um(self) -> float:
        return self.length_um / self.n

    def x(self, index: int) -> float:
        return (index + 0.5) * self.dx_um

    def copy(self) -> Section:
        return Section(
            self.length_um,
            [[seg.copy() for seg in col] for col in self.columns],
            self.work,
            list(self.loose),
        )

    def spend(self, points: int) -> None:
        self.work += points
        if self.work > MAX_WORK:
            raise ProcessError(
                "this drawing needs too many calculation points: use fewer columns "
                f"(cut.columns is {self.n}) or fewer steps"
            )


def top(col: Column) -> float | None:
    return col[-1].z1 if col else None


def flipped(section: Section) -> Section:
    """Mirror z (back side becomes front side)."""
    return Section(
        section.length_um,
        [
            [Seg(-seg.z1, -seg.z0, seg.mat, dict(seg.info)) for seg in reversed(col)]
            for col in section.columns
        ],
        section.work,
    )


def _clean(col: Column) -> Column:
    return [seg for seg in col if seg.z1 - seg.z0 > EPS]


def _without(seg: Seg, removed: list[tuple[float, float]]) -> Column:
    """What is left of a segment after the z intervals ``removed`` are taken out."""
    left: Column = []
    z = seg.z0
    for lo, hi in sorted(removed):
        if lo >= seg.z1:
            break
        if hi <= z:
            continue
        if lo > z:
            left.append(Seg(z, lo, seg.mat, dict(seg.info)))
        z = hi
        if z >= seg.z1:
            break
    if z < seg.z1:
        left.append(Seg(z, seg.z1, seg.mat, dict(seg.info)))
    return _clean(left)


def in_intervals(x: float, intervals: list[list[float]]) -> bool:
    return any(a <= x <= b for a, b in intervals)


def mask_clear(mask: dict, x: float) -> bool:
    inside = in_intervals(x, mask["intervals"])
    return inside if mask["intervalsAre"] == "clear" else not inside


# ---------------------------------------------------------------------------------------------
# Operations on the front (top) surface. Back-side steps flip the section, apply, flip back.


def deposit(
    section: Section, material: str, thickness: float, mode: str, step: str = ""
) -> list[str]:
    warnings: list[str] = []
    tops = [top(col) for col in section.columns]
    resist = [col[-1] for col in section.columns if col and "tone" in col[-1].info]
    if any(seg.info["exposed"] for seg in resist) and any(_dissolves(seg) for seg in resist):
        warnings.append(
            "The resist was exposed and not developed. Add the step Develop before the film."
        )
    if mode == "directional":
        for col, z in zip(section.columns, tops, strict=True):
            if z is not None:
                col.append(Seg(z, z + thickness, material, {"film": mode, "step": step}))
        return warnings
    # Conformal: dilate the surface by a disc of radius t. The disc height falls with the distance,
    # so the search from a column outwards ends as soon as even the highest surface could add
    # nothing.
    dx_nm = section.dx_um * 1000.0
    n = section.n
    highest = max((z for z in tops if z is not None), default=0.0)
    heights = []  # disc height at k columns from its centre
    for k in range(min(n, int(thickness // dx_nm) + 1)):
        heights.append(math.sqrt(max(0.0, thickness * thickness - (k * dx_nm) ** 2)))
    new_tops: list[float | None] = []
    for i, own in enumerate(tops):
        if own is None:
            new_tops.append(None)
            continue
        best = own + thickness
        steps = 0
        for k in range(1, len(heights)):
            if best >= highest + heights[k]:
                break
            steps += 1
            for j in (i - k, i + k):
                if 0 <= j < n and tops[j] is not None:
                    best = max(best, tops[j] + heights[k])
        section.spend(1 + steps)
        new_tops.append(best)
    for col, z, z_new in zip(section.columns, tops, new_tops, strict=True):
        if z is not None and z_new is not None and z_new > z + EPS:
            col.append(Seg(z, z_new, material, {"film": mode, "step": step}))
    if any(z is None for z in tops):
        warnings.append(
            "Where the wafer is etched all the way through, this drawing puts down no film."
        )
    return warnings


def spin(
    section: Section,
    thickness: float,
    tone: str,
    coverage: str,
    side: str = "front",
    material: str = "resist",
) -> list[str]:
    tops = [top(col) for col in section.columns]
    present = [z for z in tops if z is not None]
    if not present:
        raise ProcessError("There is nothing left to coat")
    level = max(present) + thickness
    for col, z in zip(section.columns, tops, strict=True):
        if z is None:
            continue
        upper = z + thickness if coverage == "follows-surface" else level
        col.append(Seg(z, upper, material, {"tone": tone, "exposed": False, "side": side}))
    return []


def _lost_features(section: Section, mask: dict) -> list[tuple[float, float]]:
    """Mask features inside the cut that fall between two column centres, so nothing of them is
    drawn: the intervals themselves and the gaps between neighbouring intervals."""
    spans = sorted((a, b) for a, b in mask["intervals"] if b > 0 and a < section.length_um)
    gaps = [(a[1], b[0]) for a, b in zip(spans, spans[1:], strict=False) if b[0] > a[1]]
    lost = []
    for a, b in spans + gaps:
        lo, hi = max(a, 0.0), min(b, section.length_um)
        first = max(0, math.ceil(lo / section.dx_um - 0.5 - 1e-9))  # first centre at or after lo
        if first >= section.n or section.x(first) > hi + 1e-9 * section.dx_um:
            lost.append((a, b))
    return lost


def _wrong_width(section: Section, mask: dict) -> tuple[float, float, float] | None:
    """The mask line or gap whose width the columns change most, by more than a tenth of it:
    (from, to, drawn width) in µm. What the end of the cut cuts off is left out."""
    dx = section.dx_um
    spans = sorted((a, b) for a, b in mask["intervals"] if a > 0 and b < section.length_um)
    centres = [
        (math.ceil(a / dx - 0.5 - 1e-9), math.floor(b / dx - 0.5 + 1e-9)) for a, b in spans
    ]
    features = [
        (*span, last - first + 1) for span, (first, last) in zip(spans, centres, strict=True)
    ]
    for ((_, a), (_, last)), ((b, _), (first, _)) in pairwise(zip(spans, centres, strict=True)):
        if b > a:
            features.append((a, b, first - last - 1))
    worst, found = 0.1 + 1e-6, None
    for a, b, columns in features:
        error = abs(columns * dx - (b - a)) / (b - a) if b > a else 0.0
        if columns > 0 and error > worst:
            worst, found = error, (a, b, columns * dx)
    return found


def expose(section: Section, mask: dict) -> list[str]:
    """Expose the resist that light from this side reaches: it passes resist, oxide and nitride and
    stops at silicon or metal, so a coating on the other side of a silicon wafer stays unexposed."""
    count = 0
    for i, col in enumerate(section.columns):
        if not mask_clear(mask, section.x(i)):
            continue
        for seg in reversed(col):
            if seg.mat not in TRANSPARENT:
                break
            if "tone" in seg.info:
                seg.info["exposed"] = True
                count += 1
    warnings = [] if count else ["No resist was under a clear part of the mask."]
    lost = _lost_features(section, mask)
    if lost:
        a, b = lost[0]
        warnings.append(
            f"The mask feature from {a:g} to {b:g} µm is narrower than one column of the drawing "
            f"({section.dx_um:.3g} µm) and is not drawn. Use more columns or a shorter cut."
        )
    elif wrong := _wrong_width(section, mask):
        a, b, drawn = wrong
        warnings.append(
            f"The mask feature from {a:g} to {b:g} µm is {b - a:.3g} µm wide and is drawn "
            f"{drawn:.3g} µm wide, because one column is {section.dx_um:.3g} µm. Use more columns "
            "or a shorter cut."
        )
    return warnings


def _dissolves(seg: Seg) -> bool:
    """Whether the developer takes this resist away."""
    return seg.info["exposed"] == (seg.info["tone"] == "positive")


def develop(section: Section) -> list[str]:
    for index, col in enumerate(section.columns):
        while col and "tone" in col[-1].info and _dissolves(col[-1]):
            col.pop()
        section.columns[index] = col
    return []


def _uncovered(section: Section, target: str) -> list[bool]:
    return [bool(col) and col[-1].mat == target for col in section.columns]


def _nothing(target: str) -> list[str]:
    return [f"No {target} is uncovered here: nothing was etched."]


def etch_dry(section: Section, target: str, depth: float | None) -> list[str]:
    """Straight down in uncovered columns; ``depth=None`` etches through the top target layer."""
    exposed = _uncovered(section, target)
    if not any(exposed):
        return _nothing(target)
    for col, hit in zip(section.columns, exposed, strict=True):
        if hit:
            _cut_down(col, target, math.inf if depth is None else depth)
    return []


def _cut_down(col: Column, target: str, amount: float) -> None:
    """Remove up to ``amount`` nm of the target from the top of a column."""
    while col and col[-1].mat == target and amount > EPS:
        seg = col[-1]
        cut = min(amount, seg.z1 - seg.z0)
        seg.z1 -= cut
        amount -= cut
        if seg.z1 - seg.z0 <= EPS:
            col.pop()


def _overlap(a: tuple[float, float], b: tuple[float, float]) -> tuple[float, float] | None:
    lo, hi = max(a[0], b[0]), min(a[1], b[1])
    return (lo, hi) if hi - lo > EPS else None


def _wetted(section: Section) -> list[list[tuple[float, float]]]:
    """Per column, the open z intervals a liquid or gas reaches from above: the space over the wafer
    and every gap that is connected to it. A closed cavity is not reached."""
    spaces: list[list[tuple[float, float]]] = []
    for col in section.columns:
        own = [
            (low.z1, high.z0)
            for low, high in zip(col, col[1:], strict=False)
            if high.z0 - low.z1 > EPS
        ]
        own.append((col[-1].z1 if col else -math.inf, math.inf))
        spaces.append(own)
    reached = [[False] * len(own) for own in spaces]
    queue = []
    for i, own in enumerate(spaces):
        reached[i][-1] = True
        queue.append((i, len(own) - 1))
    while queue:
        i, k = queue.pop()
        for j in (i - 1, i + 1):
            if not 0 <= j < section.n:
                continue
            for m, space in enumerate(spaces[j]):
                if not reached[j][m] and _overlap(spaces[i][k], space):
                    reached[j][m] = True
                    queue.append((j, m))
    return [
        [space for space, hit in zip(own, flags, strict=True) if hit]
        for own, flags in zip(spaces, reached, strict=True)
    ]


def _bodies(section: Section, target: str | None) -> dict[tuple[int, int], int]:
    """(column, segment) -> number of the connected body of target material it belongs to. An etch
    that enters one body does not jump through another material into the next one. Without a target
    all materials count together."""
    parent: dict[tuple[int, int], tuple[int, int]] = {
        (i, k): (i, k)
        for i, col in enumerate(section.columns)
        for k, seg in enumerate(col)
        if target is None or seg.mat == target
    }

    def find(node: tuple[int, int]) -> tuple[int, int]:
        while parent[node] != node:
            parent[node] = parent[parent[node]]
            node = parent[node]
        return node

    for i, k in list(parent):
        seg = section.columns[i][k]
        if (i, k + 1) in parent and section.columns[i][k + 1].z0 - seg.z1 < EPS:
            parent[find((i, k + 1))] = find((i, k))
        if i + 1 < section.n:
            for m, other in enumerate(section.columns[i + 1]):
                if (i + 1, m) in parent and _overlap((seg.z0, seg.z1), (other.z0, other.z1)):
                    parent[find((i + 1, m))] = find((i, k))
    numbers: dict[tuple[int, int], int] = {}
    return {node: numbers.setdefault(find(node), len(numbers)) for node in parent}


def floating_parts(section: Section) -> list[tuple[str, float, float, bool]]:
    """(materials, from, to, footed) of every part that is connected to the wafer nowhere in this
    cut. ``footed``: another piece of the same film is connected, as in a comb whose fingers hang on
    a spine beside the cut. A part that reaches the end of the cut may be held beyond it and does
    not count."""
    parts: dict[int, dict[str, Any]] = {}
    for (i, k), body in _bodies(section, None).items():
        seg = section.columns[i][k]
        part = parts.setdefault(body, {"films": {}, "first": i, "last": i, "held": False})
        part["films"][seg.mat, seg.info.get("step")] = True  # in the order they lie on each other
        part["first"], part["last"] = min(part["first"], i), max(part["last"], i)
        part["held"] = part["held"] or SUBSTRATE in seg.info or i in (0, section.n - 1)
    loose = [part for part in parts.values() if not part["held"]]
    held = {film for part in parts.values() if part["held"] for film in part["films"]}
    return [
        (
            " and ".join(dict.fromkeys(material for material, _ in part["films"])),
            part["first"] * section.dx_um,
            (part["last"] + 1) * section.dx_um,
            not held.isdisjoint(part["films"]),
        )
        for part in loose
    ]


def _say_floating(section: Section) -> list[str]:
    """What this step set loose. A film without any foot in the cut is a warning; loose pieces of a
    film that has one are information, because their holder can lie beside the cut."""
    parts = floating_parts(section)
    new = [
        part for part in parts if not any(part[1] < b and a < part[2] for a, b in section.loose)
    ]
    section.loose = [(a, b) for _, a, b, _ in parts]
    said: list[str] = []
    for footed in (False, True):
        here = [part for part in new if part[3] is footed]
        if not here:
            continue
        (materials, a, b, _), more = here[0], len(here) - 1
        others = f" {more} more {'part is' if more == 1 else 'parts are'} loose as well."
        text = (
            f"The {materials} from {a:.6g} to {b:.6g} µm is held by nothing in this cut. The cut "
            "shows only one line: the part may be held in front of it or behind it."
            + (" If it should have a foot here, open the layer below it before this film."
               if footed else "")
            + (others if more else "")
        )
        said.append(Note(text) if footed else text)
    return said


def _still_holds(section: Section, target: str) -> tuple[float, float] | None:
    """The widest stretch (µm) in which target material that the etch reached still carries another
    layer. Buried material and material on the other side of the wafer is meant to stay."""
    bodies = _bodies(section, target)
    reached = {body for body, *_ in _touched(section, target, bodies)}
    widest, start = None, None
    for i in range(section.n + 1):
        carries = i < section.n and any(
            bodies.get((i, k)) in reached and high.mat != target and high.z0 - low.z1 < EPS
            for k, (low, high) in enumerate(pairwise(section.columns[i]))
        )
        if carries and start is None:
            start = i
        elif not carries and start is not None:
            if widest is None or i - start > widest[1] - widest[0]:
                widest = (start, i)
            start = None
    return widest and (widest[0] * section.dx_um, widest[1] * section.dx_um)


def _touched(
    section: Section, target: str, bodies: dict[tuple[int, int], int]
) -> Iterator[tuple[int, int, float, float, float, float]]:
    """Every piece of target surface the etchant touches: (body, column, x0, x1, z0, z1) with x in
    µm and z in nm. Horizontal pieces have z0 = z1, side walls x0 = x1."""
    open_space = _wetted(section)
    dx = section.dx_um
    for (i, k), body in bodies.items():
        seg = section.columns[i][k]
        for low, high in open_space[i]:
            if abs(low - seg.z1) < EPS:
                yield body, i, i * dx, (i + 1) * dx, seg.z1, seg.z1
            if abs(high - seg.z0) < EPS:
                yield body, i, i * dx, (i + 1) * dx, seg.z0, seg.z0
        for j, x in ((i - 1, i * dx), (i + 1, (i + 1) * dx)):
            if 0 <= j < section.n:
                for space in open_space[j]:
                    wall = _overlap((seg.z0, seg.z1), space)
                    if wall:
                        yield body, i, x, x, wall[0], wall[1]


def _layer_thickness(section: Section, target: str, exposed: list[bool]) -> float:
    """Thickness of the uncovered target layer (the thickest column decides)."""
    thick = 0.0
    for col, hit in zip(section.columns, exposed, strict=True):
        if not hit:
            continue
        bottom = col[-1].z0
        k = len(col) - 2
        while k >= 0 and col[k].mat == target and abs(col[k].z1 - bottom) < EPS:
            bottom = col[k].z0
            k -= 1
        thick = max(thick, col[-1].z1 - bottom)
    return thick


def etch_isotropic(
    section: Section, target: str, depth: float | None, overetch: float, say: bool = False
) -> list[str]:
    """Circular etch front of radius d from every target surface the etchant touches: tops, side
    walls and the parts of an earlier undercut. With ``depth=None`` the depth is the thickness of
    the uncovered target layer, and the reach is that times (1 + over-etch). ``say`` names the
    distance that was taken because none was given."""
    bodies = _bodies(section, target)
    surfaces = list(_touched(section, target, bodies))
    if not surfaces:
        return _nothing(target)
    notes: list[str] = []
    given = depth is not None
    if depth is None:
        depth = _layer_thickness(section, target, _uncovered(section, target)) or max(
            seg.z1 - seg.z0
            for body, i, *_ in surfaces
            for k, seg in enumerate(section.columns[i])
            if bodies.get((i, k)) == body
        )
    if say and not given:
        notes.append(
            Note(f"No distance given: {depth:.4g} nm is used, the thickness of the layer.")
        )
    reach = depth * (1.0 + overetch)
    # Neighbouring columns with the same height form one piece: only its nearest point counts.
    pieces: list[list[float]] = []
    last: dict[tuple[int, float], list[float]] = {}
    for body, _i, x0, x1, z0, z1 in surfaces:
        previous = last.get((body, z0)) if z0 == z1 else None
        if previous is not None and abs(previous[2] - x0) < 1e-9 * section.length_um:
            previous[2] = x1
            continue
        piece = [body, x0, x1, z0, z1]
        pieces.append(piece)
        if z0 == z1:
            last[(body, z0)] = piece
    removed: list[dict[int, list[tuple[float, float]]]] = [{} for _ in range(section.n)]
    in_column: list[set[int]] = [set() for _ in range(section.n)]
    for (i, _k), body in bodies.items():
        in_column[i].add(body)
    reach_um = reach / 1000.0
    for body, x0, x1, z0, z1 in pieces:
        first = max(0, int((x0 - reach_um) / section.dx_um) - 1)
        final = min(section.n - 1, int((x1 + reach_um) / section.dx_um) + 1)
        section.spend(final - first + 1)
        for i in range(first, final + 1):
            if body not in in_column[i]:
                continue
            x = section.x(i)
            u = max(0.0, x0 - x, x - x1) * 1000.0
            if u > reach:
                continue
            r = math.sqrt(reach * reach - u * u)
            removed[i].setdefault(int(body), []).append((z0 - r, z1 + r))
    for i, col in enumerate(section.columns):
        if removed[i]:
            section.columns[i] = [
                part
                for k, seg in enumerate(col)
                for part in (
                    _without(seg, removed[i][bodies[(i, k)]])
                    if (i, k) in bodies and bodies[(i, k)] in removed[i]
                    else [seg]
                )
            ]
    if overetch > 0:
        notes.append(
            Note(
                f"Over-etch {overetch * 100:.0f} %: the etch reaches {reach / 1000.0:.3g} µm, also "
                "sideways under each mask edge."
            )
        )
    return notes


def etch_koh(section: Section, depth: float | None, target: str = "si") -> list[str]:
    """KOH on (100) silicon: depth d in the window, walls at 54.74°. At distance u from the window
    edge the surface cannot get lower than (silicon surface at the edge) - u·tan 54.74°, so two
    etches of d/2 give the same groove as one etch of d. ``depth=None`` etches through the
    silicon."""
    exposed = _uncovered(section, target)
    warnings: list[str] = []
    if not any(exposed):
        return _nothing(target)
    dx_nm = section.dx_um * 1000.0
    n = section.n
    tops = [top(col) for col in section.columns]

    def edge_level(masked: int, inner: int) -> float:
        """Height of the {111} plane at the window edge, between a masked and an open column. After
        a vertical etch the plane starts at the foot of the wall, not at the mask."""
        foot = tops[inner] + 0.5 * dx_nm * KOH_TAN
        levels = [seg.z1 for seg in section.columns[masked] if seg.mat == target]
        return min(foot, max(levels)) if levels else foot

    floor = [-math.inf] * n
    i = 0
    while i < n:
        if not exposed[i]:
            i += 1
            continue
        stop = i
        while stop + 1 < n and exposed[stop + 1]:
            stop += 1
        for masked, inner in ((i - 1, i), (stop + 1, stop)):
            if 0 <= masked < n:  # the cut's own end is not a mask edge
                level = edge_level(masked, inner)
                for j in range(i, stop + 1):
                    u = (abs(j - masked) - 0.5) * dx_nm
                    floor[j] = max(floor[j], level - u * KOH_TAN)
        i = stop + 1
    for j, col in enumerate(section.columns):
        if exposed[j]:
            goal = floor[j] if depth is None else max(floor[j], tops[j] - depth)
            _cut_down(col, target, tops[j] - goal)
    if any(
        col and not hit and col[-1].mat == "resist"
        for col, hit in zip(section.columns, exposed, strict=True)
    ):
        warnings.append("Photoresist does not survive KOH: mask KOH with silicon nitride or oxide.")
    if any(col and "al" in (col[0].mat, col[-1].mat) for col in section.columns):
        warnings.append(
            Note(
                "KOH dissolves aluminium: the side with the aluminium must be sealed off, for "
                "example in an etch holder."
            )
        )
    return warnings


def _refuse_in_furnace(section: Section, what: str) -> None:
    """Photoresist burns and metal contaminates the furnace, on either side of the wafer."""
    for col in section.columns:
        for seg in col:
            if seg.mat == "resist":
                raise ProcessError(f"Remove the photoresist before {what}: it burns in the furnace")
            if seg.mat in METALS:
                raise ProcessError(
                    f"There is metal ({seg.mat}) on the wafer: it must not go into the furnace for "
                    f"{what}. Do the furnace step before the metal"
                )


def _layer_below(col: Column, k: int) -> int:
    """Index of the lowest segment of the unbroken one-material layer that ends with segment k."""
    while k >= 1 and col[k - 1].mat == col[k].mat and abs(col[k - 1].z1 - col[k].z0) < EPS:
        k -= 1
    return k


def oxidize(
    section: Section,
    ambient: str | None,
    temperature_c: float | None,
    minutes: float | None,
    orientation: str | None,
    thickness_nm: float | None,
) -> list[str]:
    _refuse_in_furnace(section, "an oxidation")
    warnings: list[str] = []
    thinnest = math.inf
    bare = False
    for index, col in enumerate(section.columns):
        if not col:
            continue
        # The silicon that oxidises is uncovered or lies under oxide only, whatever number of layers
        # that oxide was made in (thermal oxide, deposited oxide or both).
        k = len(col) - 1
        existing = 0.0
        if col[k].mat == "sio2":
            lowest = _layer_below(col, k)
            if lowest == 0 or abs(col[lowest - 1].z1 - col[lowest].z0) > EPS:
                continue
            existing = col[k].z1 - col[lowest].z0
            k = lowest - 1
        if col[k].mat not in ("si", "polysi"):
            continue  # nitride, metal, oxide on something else: no oxidation here
        if thickness_nm is not None:
            grown = thickness_nm
        else:
            total = (
                calculators.deal_grove(
                    ambient, orientation, temperature_c, minutes / 60.0, existing / 1000.0
                )["thickness_um"]
                * 1000.0
            )
            grown = total - existing
        consumed = calculators.SILICON_CONSUMED * grown
        # A doped part is a segment of its own: the silicon layer is all of them together.
        bottom = col[_layer_below(col, k)].z0
        if consumed > col[k].z1 - bottom:
            raise ProcessError(
                f"The oxidation would use up the whole {col[k].mat} layer at "
                f"x = {section.x(index):.3g} µm. It is {col[k].z1 - bottom:.4g} nm thick and the "
                f"oxide needs {consumed:.4g} nm of it"
            )
        oxide_top = col[-1].z1 + (grown - consumed)
        interface = col[k].z1 - consumed
        rest = col[: k + 1]
        while rest[-1].z0 >= interface:
            rest.pop()
        rest[-1].z1 = interface
        rest.append(Seg(interface, oxide_top, "sio2", {"thermal": True}))
        section.columns[index] = _clean(rest)
        thinnest = min(thinnest, existing + grown)
        bare = bare or existing < 20.0
    if thinnest == math.inf:
        warnings.append("No silicon is open to the gas on this side: no oxide grew.")
    elif thickness_nm is not None:
        warnings.append(
            Note(
                "Fixed thickness: the same oxide is added on every silicon surface, whatever oxide "
                "was there before (simplified)."
            )
        )
    else:
        if ambient == "dry" and thinnest < 30.0:
            warnings.append(
                "Dry oxides thinner than about 30 nm grow faster than the Deal–Grove formula says: "
                "the real oxide is thicker than drawn."
            )
        elif ambient == "dry" and bare:
            warnings.append(
                Note(
                    "In dry oxygen the first 20 nm or so grow faster than the formula says, so the "
                    "real oxide is somewhat thicker than drawn. The oxidation calculator shows how "
                    "much."
                )
            )
        if not 700 <= temperature_c <= 1200:
            warnings.append(
                "The Deal–Grove constants were fitted between about 700 and 1200 °C: outside that "
                "range the thickness is a guess."
            )
    return warnings


def strip(section: Section, material: str, liftoff: bool, side: str | None = None) -> list[str]:
    """Without lift-off: the material is removed from the outer surface of every column, on ``side``
    or (without a side: the wafer lies in a solvent or plasma) on both; material still covered by
    another layer is refused. With lift-off (on ``side``, the section already oriented so that side
    is on top): the lowest segment of the material that was put on from that side is removed
    together with everything above it."""
    removed = False
    for index, col in enumerate(section.columns):
        if not liftoff:
            while col and col[-1].mat == material and SUBSTRATE not in col[-1].info:
                col.pop()
                removed = True
            while side is None and col and col[0].mat == material and SUBSTRATE not in col[0].info:
                col.pop(0)
                removed = True
            wafer = max((k for k, seg in enumerate(col) if SUBSTRATE in seg.info), default=-1)
            if any(
                seg.mat == material
                and SUBSTRATE not in seg.info
                and (side is None or (k > wafer and seg.info.get("side", side) == side))
                for k, seg in enumerate(col)
            ):
                raise ProcessError(
                    f"Another layer covers the {material} at x = {section.x(index):.3g} µm: "
                    "use lift-off to remove it with the layer on top"
                )
            continue
        positions = [
            k
            for k, seg in enumerate(col)
            if seg.mat == material
            and SUBSTRATE not in seg.info
            and seg.info.get("side", side) == side
        ]
        if positions:
            removed = True
            section.columns[index] = col[: positions[0]]
    return [] if removed else [f"There is no {material} to remove here."]


def _liftoff_problem(section: Section, material: str, side: str) -> list[str]:
    """Why a lift-off cannot work. The mode and the thickness of the film decide, not the columns:
    in a coarse drawing the film on the side wall of the resist is not drawn."""
    lifted: dict[str, bool] = {}  # film on the resist -> whether it also covers side walls
    opening = False
    for col in section.columns:
        at = next(
            (
                k
                for k, seg in enumerate(col)
                if seg.mat == material and seg.info.get("side", side) == side
            ),
            None,
        )
        opening = opening or bool(col and at is None)
        for seg in col[at + 1 :] if at is not None else ():
            if "film" in seg.info:
                lifted[seg.mat] = lifted.get(seg.mat, False) or seg.info["film"] == "conformal"
    if lifted and not opening:
        return [
            f"The lift-off takes all the {' and '.join(lifted)} away in this cut: the {material} "
            "has no opening here. Was it developed?"
        ]
    if any(lifted.values()):
        return [
            f"A conformal film also covers the side walls of the {material}, so the solvent cannot "
            "get in and lift-off will fail: use a directional deposition."
        ]
    if _liftoff_film_is_closed(section, material, side):
        return [
            "The film on the resist touches the film beside it, so the solvent cannot get in and "
            "lift-off will fail: use thicker resist, a thinner film or a directional deposition."
        ]
    return []


def _liftoff_film_is_closed(section: Section, material: str, side: str) -> bool:
    """Whether the film on the resist touches the film in an opening beside it. The solvent then has
    no way in, and the film tears or stays."""
    lifted = []  # per column: where the film on the resist starts, or None without resist or film
    for col in section.columns:
        at = next(
            (
                k
                for k, seg in enumerate(col)
                if seg.mat == material and seg.info.get("side", side) == side
            ),
            None,
        )
        lifted.append(None if at is None or at == len(col) - 1 else col[at].z1)
    for i in range(section.n - 1):
        for with_resist, opening in ((i, i + 1), (i + 1, i)):
            start = lifted[with_resist]
            other = section.columns[opening]
            if start is None or not other or lifted[opening] is not None:
                continue
            if other[-1].mat != material and other[-1].z1 > start - EPS:
                return True
    return False


def diffuse(
    section: Section,
    dopant: str,
    temperature_c: float,
    minutes: float,
    profile: str,
    surface: float | None,
    dose: float | None,
    background: float,
) -> list[str]:
    _refuse_in_furnace(section, "a diffusion")
    d = calculators.diffusivity(dopant, temperature_c)
    seconds = minutes * 60.0
    if profile == "constant-source":
        if surface is None:
            raise ProcessError("A constant-source diffusion needs the surface concentration")
        xj_nm = calculators.junction_depth_erfc(d, seconds, surface, background) * 1e7
    else:
        if dose is None:
            raise ProcessError("A limited-source diffusion needs the dose")
        peak = dose / math.sqrt(math.pi * d * seconds)
        if peak > SILICON_ATOMS_CM3:
            raise ProcessError(
                f"This dose would put {peak:.2g} dopant atoms per cm³ at the surface, more than "
                f"there are silicon atoms ({SILICON_ATOMS_CM3:.0e}). Check the dose, or use a "
                "longer time or a higher temperature"
            )
        xj_nm = calculators.junction_depth_gaussian(d, seconds, dose, background) * 1e7
    kind = "p" if dopant == "boron" else "n"
    doped = False
    for index, col in enumerate(section.columns):
        if not col or col[-1].mat != "si":
            continue
        doped = True
        # The depth counts through an earlier doped part, which is a segment of its own.
        lowest = _layer_below(col, len(col) - 1)
        surface_z = col[-1].z1
        cut = max(col[lowest].z0, surface_z - xj_nm)
        info = {**col[-1].info, "doping": kind, "dopant": dopant, "junctionDepthNm": xj_nm}
        kept = [seg for seg in col if seg.z0 < cut - EPS]
        if kept and kept[-1].z1 > cut:
            kept[-1].z1 = cut
        section.columns[index] = [*kept, Seg(cut, surface_z, "si", info)]
    if not doped:
        return ["No silicon is uncovered on this side: nothing was doped."]
    usual = calculators.USUAL_DOPING
    asked = [f"{name}: {text}" for name, value, range_ in (
        ("Doping of the wafer", background, usual),
        ("Doping at the surface", surface,
         calculators.Usual(usual.low, SILICON_ATOMS_CM3, usual.slip)),
    ) if value is not None and (text := range_.question(value, "per cm³"))]
    warnings: list[str] = [
        *asked,
        Note(
            f"Junction depth {xj_nm / 1000.0:.3g} µm. The formula holds while the doping stays "
            "below the intrinsic carrier density (about 7·10¹⁸ per cm³ at 1000 °C); heavier doping "
            "goes deeper."
        )
    ]
    return warnings


# ---------------------------------------------------------------------------------------------
# Running a process document


def initial_section(process: dict) -> Section:
    cut = process["cut"]
    thickness_nm = process["substrate"]["thicknessUm"] * 1000.0
    material = process["substrate"]["material"]
    return Section(
        float(cut["lengthUm"]),
        [
            [Seg(-thickness_nm, 0.0, material, {SUBSTRATE: True})]
            for _ in range(int(cut["columns"]))
        ],
    )


def _sides(step: dict) -> list[str]:
    side = step.get("side", "front")
    return ["front", "back"] if side == "both" else [side]


def _thinner_than_an_atom(thickness: float) -> str:
    text = f"{thickness:g} nm is thinner than an atom."
    meant = thickness * 1000.0  # micrometres typed as nanometres
    return f"{text} Did you mean {meant:g} nm?" if meant >= THINNEST_NM else text


def apply_step(
    section: Section, step: dict, masks: dict[str, dict], orientation: str | None
) -> list[str]:
    """Change the section by one step. The answer holds warnings and ``Note`` information."""
    kind = step["kind"]
    if kind in RECORD_ONLY:
        return []
    section.spend(sum(len(col) + 1 for col in section.columns))
    warnings: list[str] = []
    if kind == "strip" and not step.get("liftoff") and step.get("side") is None:
        return strip(section, step["material"], False)
    for side in _sides(step):
        work = flipped(section) if side == "back" else section
        if kind in ("deposit", "spin") and float(step["thicknessNm"]) < THINNEST_NM:
            warnings.append(_thinner_than_an_atom(float(step["thicknessNm"])))
        if kind == "deposit":
            warnings += deposit(
                work, step["material"], float(step["thicknessNm"]), step["mode"], step["id"]
            )
        elif kind == "spin":
            warnings += spin(work, float(step["thicknessNm"]), step["tone"], step["coverage"], side)
        elif kind == "expose":
            mask = masks.get(step["mask"])
            if mask is None:
                raise ProcessError(f"Mask {step['mask']!r} is not defined in the process")
            warnings += expose(work, mask)
        elif kind == "develop":
            warnings += develop(work)
        elif kind == "etch":
            depth = step.get("depthNm")
            depth = None if depth is None else float(depth)
            method = step["method"]
            over = float(step.get("overetchPercent") or 0.0) / 100.0
            if method == "wet-isotropic":
                warnings += etch_isotropic(work, step["material"], depth, over)
                depth, over = None, 0.0
            if over and depth is not None:
                depth *= 1.0 + over
                warnings.append(
                    Note(f"Over-etch {over * 100:.0f} %: the depth drawn is {depth:.4g} nm.")
                )
            elif over:
                warnings.append(
                    Note(
                        f"Over-etch {over * 100:.0f} %: no change in the drawing, because the "
                        "layer below is taken as a perfect stop."
                    )
                )
            if method == "dry-anisotropic":
                warnings += etch_dry(work, step["material"], depth)
            elif method == "koh-anisotropic":
                if orientation != "100":
                    raise ProcessError("The KOH rule here is for (100) silicon wafers")
                warnings += etch_koh(work, depth, step["material"])
            elif method != "wet-isotropic":
                raise ProcessError(f"Unknown etch method {method!r}")
        elif kind == "release":
            depth = step.get("depthNm")
            warnings += etch_isotropic(
                work, step["material"], None if depth is None else float(depth), 0.0, say=True
            )
            held = None if depth is not None else _still_holds(work, step["material"])
            if held:
                warnings.append(
                    f"The {step['material']} is not all gone: from {held[0]:.6g} to {held[1]:.6g} "
                    "µm it still holds the layer above. Give a longer distance."
                )
        elif kind == "oxidize":
            warnings += oxidize(
                work,
                step.get("ambient"),
                step.get("temperatureC"),
                step.get("timeMin"),
                orientation,
                step.get("thicknessNm"),
            )
        elif kind == "strip":
            if step.get("liftoff"):
                warnings += _liftoff_problem(work, step["material"], side)
            warnings += strip(work, step["material"], bool(step.get("liftoff")), side)
        elif kind == "diffuse":
            warnings += diffuse(
                work,
                step["dopant"],
                float(step["temperatureC"]),
                float(step["timeMin"]),
                step["profile"],
                step.get("surfaceCm3"),
                step.get("doseCm2"),
                float(step["backgroundCm3"]),
            )
        else:
            raise ProcessError(f"Unknown step kind {kind!r}")
        if side == "back":
            section.columns = flipped(work).columns
            section.work = work.work
    if kind in ("etch", "release"):
        warnings += _say_floating(section)
    return list(dict.fromkeys(warnings))  # both sides of one step say the same thing once


def shapes(section: Section) -> list[dict[str, Any]]:
    """Rectangles for drawing: equal segments of neighbouring columns are merged."""
    result: list[dict[str, Any]] = []
    open_runs: dict[tuple, dict] = {}
    for index, col in enumerate(section.columns):
        x0 = index * section.dx_um
        x1 = x0 + section.dx_um
        keys = set()
        for seg in col:
            key = (round(seg.z0, 4), round(seg.z1, 4), seg.mat, seg.info.get("doping"))
            keys.add(key)
            run = open_runs.get(key)
            if run is not None and abs(run["x1"] - x0) < 1e-9:
                run["x1"] = x1
            else:
                if run is not None:
                    result.append(run)
                run = {"material": seg.mat, "x0": x0, "x1": x1, "z0": seg.z0, "z1": seg.z1}
                if seg.info.get("doping"):
                    run["doping"] = seg.info["doping"]
                open_runs[key] = run
        for key in list(open_runs):
            if key not in keys:
                result.append(open_runs.pop(key))
    result.extend(open_runs.values())
    result.sort(key=lambda item: (item["x0"], item["z0"]))
    for item in result:
        for name in ("x0", "x1"):
            item[name] = round(item[name], 6)
        for name in ("z0", "z1"):
            item[name] = round(item[name], 3)
    return result


def surface_profile(section: Section) -> list[list[float]]:
    return [
        [round(section.x(i), 6), (round(top(col), 3) if col else None)]
        for i, col in enumerate(section.columns)
    ]


def films(section: Section) -> dict[str, Any]:
    """The films on the front of the wafer in the middle of the cut, from the top down: the order in
    which light meets them. An open gap has the material None. ``layers`` is None where no wafer is
    left. ``everywhere``: the same films stand on the whole cut."""

    def above(col: Column) -> list[tuple[str | None, float]] | None:
        wafer = max((k for k, seg in enumerate(col) if SUBSTRATE in seg.info), default=None)
        if wafer is None:
            return None
        parts: list[list[Any]] = []
        z = col[wafer].z1
        for seg in col[wafer + 1 :]:
            if seg.z0 - z > EPS:
                parts.append([None, seg.z0 - z])
            if parts and parts[-1][0] == seg.mat:
                parts[-1][1] += seg.z1 - seg.z0
            else:
                parts.append([seg.mat, seg.z1 - seg.z0])
            z = seg.z1
        return [(mat, round(thickness, 3)) for mat, thickness in reversed(parts)]

    middle = section.n // 2
    here = above(section.columns[middle])
    return {
        "xUm": round(section.x(middle), 6),
        "everywhere": all(above(col) == here for col in section.columns),
        "layers": here
        and [{"material": mat, "thicknessNm": thickness} for mat, thickness in here],
    }


def simulate(process: dict) -> dict[str, Any]:
    """Apply every step; return the cross-section after each one."""
    masks = {mask["id"]: mask for mask in process.get("masks", [])}
    orientation = process["substrate"].get("orientation")
    section = initial_section(process)
    snapshots = [
        {
            "id": "start",
            "kind": "substrate",
            "title": "Substrate",
            "rule": "",
            "note": None,
            "notes": [],
            "warnings": [],
            "shapes": shapes(section),
        }
    ]
    drawn = len(snapshots[0]["shapes"])
    for number, step in enumerate(process["steps"], start=1):
        try:
            messages = apply_step(section, step, masks, orientation)
            picture = shapes(section)
            drawn += len(picture)
            if drawn > MAX_SHAPES:
                raise ProcessError(
                    f"the drawings of all steps together need more than {MAX_SHAPES:,} rectangles: "
                    f"use fewer columns (cut.columns is {section.n}) or fewer steps"
                )
        except (ProcessError, calculators.CalculatorError) as error:
            raise ProcessError(
                f"Step {number} ({step.get('title') or step['kind']}): {error}"
            ) from error
        rule_key = f"etch-{step['method']}" if step["kind"] == "etch" else step["kind"]
        snapshots.append(
            {
                "id": step["id"],
                "kind": step["kind"],
                "title": step.get("title") or step["kind"],
                "side": step.get("side", "front"),
                "rule": RULES.get(rule_key, "Recorded only: the drawing does not change."),
                "note": step.get("note"),
                "notes": [str(text) for text in messages if isinstance(text, Note)],
                "warnings": [text for text in messages if not isinstance(text, Note)],
                "shapes": picture,
            }
        )
    z_values = [s["z0"] for snap in snapshots for s in snap["shapes"]] + [
        s["z1"] for snap in snapshots for s in snap["shapes"]
    ]
    return {
        "steps": snapshots,
        "lengthUm": process["cut"]["lengthUm"],
        "zMinNm": min(z_values) if z_values else 0.0,
        "zMaxNm": max(z_values) if z_values else 0.0,
        "kohAngleDeg": KOH_ANGLE_DEG,
        "films": films(section),
        "label": "formula",
        "scope": "Drawn with one simple geometric rule per step (shown with the step). It explains "
        "the order of the steps; it is not a physical process simulation.",
    }


def column_at(section: Section, x_um: float) -> Column:
    index = min(section.n - 1, max(0, int(x_um / section.dx_um)))
    return section.columns[index]
