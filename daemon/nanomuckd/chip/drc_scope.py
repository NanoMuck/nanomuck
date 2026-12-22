"""Locate chip DRC findings relative to placed foundry pad cells.

Three buckets, applied to Magic and KLayout reports alike:

* ``pad_interior``  strictly inside one placed sky130_ef_io cell (more than EDGE_MARGIN
  from its outline): findings in foundry cell internals. Reported, never waived.
* ``ring_seam``     within EDGE_MARGIN of a pad-cell outline: seams between ring cells,
  i.e. pad-ring assembly. These fail the chip build.
* ``elsewhere``     generated routing, core ring or core. These fail the chip build.
"""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path

from nanomuckd.chip.lef import LefMacro

ROTATED = {"E", "W", "FE", "FW"}
EDGE_MARGIN = 1.0  # µm
BUCKETS = ("pad_interior", "ring_seam", "elsewhere")
Box = tuple[float, float, float, float]  # x0, y0, x1, y1 in µm


@dataclass(frozen=True)
class Footprint:
    instance: str
    master: str
    x0: float
    y0: float
    x1: float
    y1: float
    orientation: str = "N"

    def contains(self, x: float, y: float, margin: float = 0.0) -> bool:
        return (self.x0 + margin <= x <= self.x1 - margin
                and self.y0 + margin <= y <= self.y1 - margin)


def pad_footprints(def_text: str, macros: dict[str, LefMacro], prefix: str = "sky130_ef_io__"
                   ) -> list[Footprint]:
    units = 1000.0
    match = re.search(r"UNITS\s+DISTANCE\s+MICRONS\s+(\d+)\s*;", def_text)
    if match:
        units = float(match[1])
    body = def_text.split("COMPONENTS", 1)[1].split("END COMPONENTS", 1)[0] if (
        "COMPONENTS" in def_text) else ""
    footprints = []
    pattern = re.compile(
        r"-\s+(\S+)\s+(\S+)[^;]*?\+\s+(?:PLACED|FIXED|COVER)\s+\(\s*(-?\d+)\s+(-?\d+)\s*\)\s+(\w+)",
        re.S,
    )
    for instance, master, x, y, orientation in pattern.findall(body):
        if not master.startswith(prefix) or master not in macros:
            continue
        macro = macros[master]
        width, height = macro.width, macro.height
        if orientation in ROTATED:
            width, height = height, width
        x0, y0 = int(x) / units, int(y) / units
        footprints.append(Footprint(instance, master, x0, y0, x0 + width, y0 + height,
                                    orientation))
    return footprints


def klayout_findings(lyrdb: Path) -> list[tuple[str, float, float]]:
    """(rule, x, y) centre of each KLayout DRC marker."""
    return [(rule, *point) for rule, point, _ in klayout_markers(lyrdb)]


def klayout_markers(lyrdb: Path) -> list[tuple[str, tuple[float, float], Box]]:
    """(rule, centre, box) of each KLayout DRC marker; not-a-number without a place."""
    root = ET.parse(lyrdb).getroot()
    findings = []
    nan = float("nan")
    for item in root.iter("item"):
        rule = (item.findtext("category") or "").strip("'")
        value = item.findtext("values/value") or ""
        numbers = [float(n) for n in re.findall(r"-?\d+(?:\.\d+)?", value)]
        xs, ys = numbers[0::2], numbers[1::2]
        if xs and ys:
            findings.append((rule, (sum(xs) / len(xs), sum(ys) / len(ys)),
                             (min(xs), min(ys), max(xs), max(ys))))
        else:
            findings.append((rule, (nan, nan), (nan, nan, nan, nan)))
    return findings


def centre(box: Box) -> tuple[float, float]:
    return (box[0] + box[2]) / 2, (box[1] + box[3]) / 2


def magic_boxes(report: Path) -> list[tuple[str, Box]]:
    """(rule, box) of each finding in a LibreLane Magic DRC report (drc.magic.rpt)."""
    findings = []
    rule = ""
    box = re.compile(r"^\s*(-?[\d.]+)um\s+(-?[\d.]+)um\s+(-?[\d.]+)um\s+(-?[\d.]+)um")
    for line in report.read_text(encoding="utf-8", errors="replace").splitlines():
        match = box.match(line)
        if match:
            x0, y0, x1, y1 = map(float, match.groups())
            findings.append((rule, (x0, y0, x1, y1)))
        elif line.strip() and not line.startswith("-"):
            rule = line.strip()
    # The first non-box line is the cell name, not a rule; boxes always follow a rule line.
    return findings


def magic_findings(report: Path) -> list[tuple[str, float, float]]:
    """(rule, x, y) centre of each finding of ``magic_boxes``."""
    return [(rule, *centre(box)) for rule, box in magic_boxes(report)]


def classify(findings: list[tuple[str, float, float]], footprints: list[Footprint]
             ) -> dict[str, dict[str, int]]:
    """Counts per rule in each bucket (see module docstring)."""
    result: dict[str, dict[str, int]] = {bucket: {} for bucket in BUCKETS}
    for rule, x, y in findings:
        if any(footprint.contains(x, y, EDGE_MARGIN) for footprint in footprints):
            bucket = "pad_interior"
        elif any(footprint.contains(x, y, -EDGE_MARGIN) for footprint in footprints):
            bucket = "ring_seam"
        else:
            bucket = "elsewhere"
        result[bucket][rule] = result[bucket].get(rule, 0) + 1
    return result


def magic_overlap_boxes(feedback: Path, scale: float) -> list[tuple[str, Box]]:
    """(message, box) from Magic extraction feedback.txt (box in internal units * scale µm)."""
    findings = []
    box = None
    for line in feedback.read_text(encoding="utf-8", errors="replace").splitlines():
        words = line.split()
        if words[:1] == ["box"] and len(words) == 5:
            x0, y0, x1, y1 = (float(value) * scale for value in words[1:])
            box = (x0, y0, x1, y1)
        elif line.startswith("feedback add") and box is not None:
            message = line.split('"')[1] if '"' in line else line
            findings.append((message, box))
            box = None
    return findings


def _transform(x: float, y: float, w: float, h: float, orientation: str) -> tuple[float, float]:
    """Local point -> offset inside the placed bounding box (LEF/DEF orientations)."""
    return {
        "N": (x, y), "S": (w - x, h - y), "FN": (w - x, y), "FS": (x, h - y),
        "W": (h - y, x), "E": (y, w - x), "FW": (y, x), "FE": (h - y, w - x),
    }[orientation]


def die_size(def_text: str) -> tuple[float, float]:
    """Width and height of the die in µm; zero when the DEF does not say."""
    unit = re.search(r"UNITS\s+DISTANCE\s+MICRONS\s+(\d+)\s*;", def_text)
    die = re.search(r"DIEAREA\s+\(\s*(-?\d+)\s+(-?\d+)\s*\)\s+\(\s*(-?\d+)\s+(-?\d+)\s*\)",
                    def_text)
    if not die:
        return 0.0, 0.0
    x0, y0, x1, y1 = (int(value) / float(unit[1] if unit else 1000) for value in die.groups())
    return x1 - x0, y1 - y0


def misoriented_pads(def_text: str, macros: dict[str, LefMacro],
                     prefix: str = "sky130_ef_io__") -> tuple[int, list[str]]:
    """Pads whose bond-pad pin faces the core instead of the die edge.

    The bond-pad pin is the pin named ``PAD`` or ``*_PAD``. A correctly oriented pad has
    that pin closer to the nearest die edge than its own cell centre. Returns
    (pads checked, misoriented instance names).
    """
    units = 1000.0
    match = re.search(r"UNITS\s+DISTANCE\s+MICRONS\s+(\d+)\s*;", def_text)
    if match:
        units = float(match[1])
    die = re.search(r"DIEAREA\s+\(\s*(-?\d+)\s+(-?\d+)\s*\)\s+\(\s*(-?\d+)\s+(-?\d+)\s*\)",
                    def_text)
    if not die:
        return 0, []
    dx0, dy0, dx1, dy1 = (int(value) / units for value in die.groups())

    def edge_distance(x: float, y: float) -> float:
        return min(x - dx0, dx1 - x, y - dy0, dy1 - y)

    body = def_text.split("COMPONENTS", 1)[1].split("END COMPONENTS", 1)[0] if (
        "COMPONENTS" in def_text) else ""
    pattern = re.compile(
        r"-\s+(\S+)\s+(\S+)[^;]*?\+\s+(?:PLACED|FIXED|COVER)\s+\(\s*(-?\d+)\s+(-?\d+)\s*\)\s+(\w+)",
        re.S,
    )
    checked, wrong = 0, []
    for instance, master, x, y, orientation in pattern.findall(body):
        macro = macros.get(master)
        if not master.startswith(prefix) or macro is None or orientation not in {
                "N", "S", "FN", "FS", "W", "E", "FW", "FE"}:
            continue
        bond = next((pin for pin in macro.pins
                     if (pin.name == "PAD" or pin.name.endswith("_PAD")) and pin.rects), None)
        if bond is None:
            continue
        checked += 1
        x0, y0 = int(x) / units, int(y) / units
        rx0, ry0, rx1, ry1 = bond.rects[0]
        px, py = _transform((rx0 + rx1) / 2, (ry0 + ry1) / 2, macro.width, macro.height,
                            orientation)
        cx, cy = _transform(macro.width / 2, macro.height / 2, macro.width, macro.height,
                            orientation)
        if edge_distance(x0 + px, y0 + py) >= edge_distance(x0 + cx, y0 + cy):
            wrong.append(instance)
    return checked, wrong


def bucket_of(x: float, y: float, footprints: list[Footprint]) -> str:
    if any(footprint.contains(x, y, EDGE_MARGIN) for footprint in footprints):
        return "pad_interior"
    if any(footprint.contains(x, y, -EDGE_MARGIN) for footprint in footprints):
        return "ring_seam"
    return "elsewhere"


def bucket_of_box(box: Box, footprints: list[Footprint]) -> str:
    """The same for a finding with its extent: inside a pad only when all of it is there."""
    bucket = bucket_of(*centre(box), footprints)
    if bucket == "pad_interior" and not any(
            footprint.contains(box[0], box[1], EDGE_MARGIN)
            and footprint.contains(box[2], box[3], EDGE_MARGIN) for footprint in footprints):
        return "ring_seam"
    return bucket


_ROUTE = re.compile(r"(?:ROUTED|NEW|FIXED|COVER)\s+(met\d|li1)\s+(\d+\s+)?(?:\+\s+SHAPE\s+\w+\s+)?"
                    r"((?:\(\s*[-\d*]+\s+[-\d*]+(?:\s+[-\d*]+)?\s*\)\s*)+)")
_POINT = re.compile(r"\(\s*([-\d*]+)\s+([-\d*]+)(?:\s+[-\d*]+)?\s*\)")


def generated_metal_near(def_text: str, layer: str, box: Box, margin: float = 1.0) -> bool:
    """True if a routed (NETS or SPECIALNETS) wire on ``layer`` passes within ``margin`` µm
    (plus half its width for special wires) of ``box``. Foundry cell geometry is not in
    the DEF, so this separates generated metal from cell-internal metal."""
    units = 1000.0
    match = re.search(r"UNITS\s+DISTANCE\s+MICRONS\s+(\d+)\s*;", def_text)
    if match:
        units = float(match[1])
    for section in ("SPECIALNETS", "NETS"):
        if f"\n{section}" not in def_text:
            continue
        body = def_text.split(f"\n{section}", 1)[1].split(f"END {section}", 1)[0]
        for found_layer, width, points in _ROUTE.findall(body):
            if found_layer != layer:
                continue
            half = (int(width) / units / 2) if width.strip() else 0.0
            coords, last = [], (None, None)
            for px, py in _POINT.findall(points):
                cx = last[0] if px == "*" else int(px) / units
                cy = last[1] if py == "*" else int(py) / units
                last = (cx, cy)
                coords.append(last)
            if len(coords) == 1:
                coords.append(coords[0])
            for (ax, ay), (bx, by) in zip(coords, coords[1:], strict=False):
                if None in (ax, ay, bx, by):
                    continue
                reach = half + margin
                if (min(ax, bx) - reach <= box[2] and box[0] <= max(ax, bx) + reach
                        and min(ay, by) - reach <= box[3] and box[1] <= max(ay, by) + reach):
                    return True
    return False
