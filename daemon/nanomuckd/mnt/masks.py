"""MNT milestone 2: mask sets with several layers, a device library and rules between layers.

KLayout (``klayout.db``) is the only geometry engine (MNT plan, section 4). A mask set lives in
``mnt/masks.json``: its layers (GDS layer/datatype, size correction, polarity, scale), the devices
placed from the library (each device's roles are mapped to layers), alignment marks and verniers,
labels, the rules between layers and the wafer map. ``layout_for`` turns it into a KLayout layout;
``check`` runs the rules on the merged geometry as it is drawn; ``export`` writes a byte-identical
GDS (no timestamps) into a run folder, reads it back and compares every layer (XOR must be empty)
before it reports the export as written.

The size correction (``biasUm``) moves every edge outwards by that distance, so a line gets wider by
twice the value. The order is: size correction, then polarity inside the field, then scale.

Rule status follows the existing device review: a violation is ``failed``; no violation gives
``passed`` only when the rule value (and the alignment tolerance it includes) is *confirmed* with a
source, otherwise ``review``; a rule whose value is unknown, or whose layers are empty, is
``not_run``. Nothing here approves a mask for fabrication.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
import shutil
import threading
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime
from itertools import combinations, islice
from pathlib import Path
from typing import Any

import klayout.db as db

from nanomuckd import microfabrication_device as device_review
from nanomuckd.freshness import settings_digest
from nanomuckd.models import Job, ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.run_verdict import rule_results, rules_said

DBU = device_review.DBU
PATH = "mnt/masks.json"
LOCK = threading.Lock()
MAX_DEVICES = 500
MAX_FILE_BYTES = 1_000_000
MAX_IMPORT_BYTES = 50_000_000
MAX_POLYGONS = 4000  # per layer, in the preview and in an import
MAX_REPEATS = 20_000  # legs, fingers, lines and wires of all devices together
MOST_COMPARED = 200  # devices on one layer that are compared with each other
MOST_NAMED = 10  # touching pairs of one layer that are named one by one
LARGEST_UM = 3e5  # a 300 mm wafer: the largest size or position of anything on a mask
LARGEST_COORDINATE_UM = 2e6  # GDS stores 32-bit whole numbers of nm: the end is at 2.147 m
MAX_DIES = 200_000
CORNER_SQUARES = 0.56  # a right-angle corner of a track counts as 0.56 squares
KOH_TAN = math.sqrt(2.0)

Poly = list  # list of (x, y) in µm


def rect(x0: float, y0: float, x1: float, y1: float) -> Poly:
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]


def circle(cx: float, cy: float, r: float, n: int = 96) -> Poly:
    return [
        (cx + r * math.cos(2 * math.pi * k / n), cy + r * math.sin(2 * math.pi * k / n))
        for k in range(n)
    ]


# ---------------------------------------------------------------------------------------------
# Device library. Each generator gets the parameters (µm) and returns {role: [polygon, ...]} plus an
# "info" dict (e.g. the number of squares). Polygons with a hole are ("ring", outer, inner).


def _need(condition: bool, message: str) -> None:
    """Refuse sizes that would draw a short circuit or a shape turned inside out."""
    if not condition:
        raise ProjectError(message)


def _resistor(p: dict) -> dict:
    w, length, pad = p["widthUm"], p["lengthUm"], p["padUm"]
    track = rect(pad, pad / 2 - w / 2, pad + length, pad / 2 + w / 2)
    return {
        "film": [rect(0, 0, pad, pad), track, rect(pad + length, 0, 2 * pad + length, pad)],
        "info": {"squares": length / w},
    }


def _kelvin(p: dict) -> dict:
    w, length, pad, tap = p["widthUm"], p["lengthUm"], p["padUm"], p["tapWidthUm"]
    _need(
        0.25 * length > pad / 2 and w < pad,
        "Kelvin resistor: the pads would touch. Make the track longer than twice the pad size and "
        "narrower than the pad",
    )
    _need(tap < length / 2, "Kelvin resistor: the voltage taps are too wide for this track")
    y = pad + pad / 2
    shapes = [
        rect(0, y - pad / 2, pad, y + pad / 2),
        rect(pad, y - w / 2, pad + length, y + w / 2),
        rect(pad + length, y - pad / 2, 2 * pad + length, y + pad / 2),
    ]
    # voltage taps at 1/4 and 3/4 of the track, each to a pad below
    for frac in (0.25, 0.75):
        x = pad + frac * length
        shapes.append(rect(x - tap / 2, pad, x + tap / 2, y - w / 2))
        shapes.append(rect(x - pad / 2, 0, x + pad / 2, pad))
    return {"film": shapes, "info": {"squaresBetweenTaps": 0.5 * length / w}}


def _van_der_pauw(p: dict) -> dict:
    arm, w, pad = p["armUm"], p["armWidthUm"], p["padUm"]
    _need(
        arm > pad / 2 and w < 2 * arm,
        "Van der Pauw cross: the pads would touch. Make the arms longer than half the pad size and "
        "than half the arm width",
    )
    c = arm + pad
    shapes = [
        rect(c - w / 2, pad, c + w / 2, 2 * c - pad),
        rect(pad, c - w / 2, 2 * c - pad, c + w / 2),
    ]
    for cx, cy in ((c, pad / 2), (c, 2 * c - pad / 2), (pad / 2, c), (2 * c - pad / 2, c)):
        shapes.append(rect(cx - pad / 2, cy - pad / 2, cx + pad / 2, cy + pad / 2))
    return {"film": shapes, "info": {"structure": "Greek cross"}}


def _tlm(p: dict) -> dict:
    w, pad, spacings = p["stripWidthUm"], p["padUm"], p["spacingsUm"]
    x = 0.0
    metal = []
    for gap in [0.0] + list(spacings):
        x += gap
        metal.append(rect(x, 0, x + pad, w))
        x += pad
    return {
        "mesa": [rect(-5, -5, x + 5, w + 5)],
        "metal": metal,
        "info": {"spacingsUm": list(spacings)},
    }


def _alignment_cross(p: dict) -> dict:
    size, bar, gap = p["sizeUm"], p["barUm"], p["gapUm"]
    h = size / 2
    cross = [rect(-bar / 2, -h, bar / 2, h), rect(-h, -bar / 2, h, bar / 2)]
    # the second layer gets four squares around the cross, `gap` away from its bars
    q = h - gap
    boxes = [
        rect(bar / 2 + gap, bar / 2 + gap, h, h),
        rect(-h, bar / 2 + gap, -bar / 2 - gap, h),
        rect(-h, -h, -bar / 2 - gap, -bar / 2 - gap),
        rect(bar / 2 + gap, -h, h, -bar / 2 - gap),
    ]
    if q <= bar / 2:
        raise ProjectError("Alignment cross: the gap is too large for its size")
    return {"mark-a": cross, "mark-b": boxes, "info": {"registrationGapUm": gap}}


def _vernier(p: dict) -> dict:
    n, pitch, delta, length, w = (
        int(p["lines"]),
        p["pitchUm"],
        p["vernierStepUm"],
        p["lineLengthUm"],
        p["lineWidthUm"],
    )
    _need(n % 2 == 1, "Vernier: use an odd number of lines, so that the middle line is the zero")
    _need(w < pitch, "Vernier: the lines would touch. The line width must be below the pitch")
    half = n // 2
    a = [
        rect(k * pitch - w / 2, 0, k * pitch + w / 2, length * (1.5 if k == 0 else 1.0))
        for k in range(-half, half + 1)
    ]
    b = [
        rect(
            k * (pitch + delta) - w / 2,
            -length * (1.5 if k == 0 else 1.0),
            k * (pitch + delta) + w / 2,
            0,
        )
        for k in range(-half, half + 1)
    ]
    return {"scale-a": a, "scale-b": b, "info": {"resolutionUm": delta, "rangeUm": half * delta}}


def _meander(p: dict) -> dict:
    w, gap, legs, leg, pad = p["widthUm"], p["gapUm"], int(p["legs"]), p["legLengthUm"], p["padUm"]
    _need(leg > 2 * w, "Meander: the legs must be longer than twice the track width")
    _need(pad >= w, "Meander: the pads must be at least as wide as the track")
    shapes = []
    x = pad
    for k in range(legs):
        shapes.append(rect(x, 0, x + w, leg))
        if k < legs - 1:
            y0 = leg - w if k % 2 == 0 else 0.0
            shapes.append(rect(x, y0, x + 2 * w + gap, y0 + w))
        x += w + gap
    # Each pad touches its leg only over one track width at the very end. A pad along the side of
    # the leg would short-circuit that part of the heater.
    shapes.append(rect(0, w - pad, pad, w))
    if legs % 2 == 0:
        shapes.append(rect(x - gap, w - pad, x - gap + pad, w))
    else:
        shapes.append(rect(x - gap, leg - w, x - gap + pad, leg - w + pad))
    # Straight parts plus two corners per leg. The corner value needs a straight part of about one
    # track width on both sides, hence "approximate".
    squares = legs * (leg - 2 * w) / w + (legs - 1) * gap / w + 2 * legs * CORNER_SQUARES
    return {"film": shapes, "info": {"approximateSquares": squares}}


def _membrane(p: dict) -> dict:
    m, t = p["membraneUm"], p["waferUm"] - p.get("membraneThicknessUm", 0.0)
    _need(t > 0, "Membrane: it must be thinner than the wafer")
    opening = m + 2 * t / KOH_TAN
    o = (opening - m) / 2
    return {
        "front": [rect(o, o, o + m, o + m)],
        "back": [rect(0, 0, opening, opening)],
        "info": {"backsideOpeningUm": opening, "kohAngleDeg": math.degrees(math.atan(KOH_TAN))},
    }


def _cantilever(p: dict) -> dict:
    length, w, anchor = p["lengthUm"], p["widthUm"], p["anchorUm"]
    margin = anchor / 4  # the plate covers the anchor opening by this much on every side
    return {
        "anchor": [rect(0, 0, anchor - margin, w + 2 * margin)],
        "structure": [
            rect(-margin, -margin, anchor, w + 3 * margin),
            rect(anchor, margin, anchor + length, margin + w),
        ],
        "info": {
            "freeLengthUm": length,
            "lengthFromOpeningUm": length + margin,
            "note": "The narrow beam starts at the edge of the plate. The plate covers the anchor "
            f"opening by {margin:g} µm on every side; where the layer below is etched away, this "
            "part of the plate hangs free too.",
        },
    }


def _bridge(p: dict) -> dict:
    length, w, anchor = p["lengthUm"], p["widthUm"], p["anchorUm"]
    far = anchor + length
    margin = 2.0  # the plates cover the anchor openings by this much; the beam keeps its own width
    back = min(margin, anchor / 4)  # the same on the side of the beam; less for a very small anchor
    return {
        "anchor": [rect(0, 0, anchor - back, w), rect(far + back, 0, far + anchor, w)],
        "structure": [
            rect(-margin, -margin, anchor, w + margin),
            rect(anchor, 0, far, w),
            rect(far, -margin, far + anchor + margin, w + margin),
        ],
        "info": {
            "spanUm": length,
            "openingToOpeningUm": length + 2 * back,
            "note": "The narrow beam starts at the edges of the plates. The plates reach beyond "
            f"the anchor openings by {back:g} µm on the side of the beam; where the layer below is "
            "etched away, these parts hang free too.",
        },
    }


def _piezo_bridge(p: dict) -> dict:
    """Four resistors, all along x, at the middles of the four membrane edges. The stress there
    points straight across the edge, so the current of the left and right resistors runs along the
    stress and that of the bottom and top ones across it: two go up and two go down, which a bridge
    needs."""
    m, rl, rw, pad = p["membraneUm"], p["resistorLengthUm"], p["resistorWidthUm"], p["padUm"]
    head = 2 * rw  # square head for the contact, beyond the resistor length
    _need(
        rl + 2 * head + pad < m / 2,
        "Piezoresistor bridge: the resistors do not fit on this membrane. Make it larger",
    )
    _need(
        rw < pad < rl + head,
        "Piezoresistor bridge: the pads must cover the contacts (be wider than the resistor) and "
        "must not touch each other",
    )
    film, contact, metal = [], [], []
    c = m / 2
    for x0, y in ((0.0, c), (m - rl, c), (c - rl / 2, rw), (c - rl / 2, m - rw)):
        film += [
            rect(x0 - head, y - rw, x0, y + rw),
            rect(x0, y - rw / 2, x0 + rl, y + rw / 2),
            rect(x0 + rl, y - rw, x0 + rl + head, y + rw),
        ]
        for ex in (x0 - head / 2, x0 + rl + head / 2):
            contact.append(rect(ex - rw / 2, y - rw / 2, ex + rw / 2, y + rw / 2))
            metal.append(rect(ex - pad / 2, y - pad / 2, ex + pad / 2, y + pad / 2))
    return {
        "film": film,
        "contact": contact,
        "metal": metal,
        "info": {
            "squaresPerResistor": rl / rw,
            "note": "The resistors lie inside the membrane at its edges, where the stress is "
            "highest. Left and right: current along the stress; bottom and top: across it. Align "
            "the membrane edges with the wafer flat (<110>). Draw the wires between the pads "
            "yourself.",
        },
    }


def _contact_pad(p: dict) -> dict:
    size, overlap = p["padUm"], p["openingInsetUm"]
    _need(2 * overlap < size, "Bond pad: the opening inset must be smaller than half the pad")
    return {
        "metal": [rect(0, 0, size, size)],
        "opening": [rect(overlap, overlap, size - overlap, size - overlap)],
        "info": {},
    }


def _comb(p: dict) -> dict:
    n, fw, gap, fl, overlap = (
        int(p["fingers"]),
        p["fingerWidthUm"],
        p["gapUm"],
        p["fingerLengthUm"],
        p["overlapUm"],
    )
    _need(
        overlap < fl,
        "Comb drive: the overlap must be smaller than the finger length, or the fingers touch the "
        "other comb",
    )
    pitch = 2 * (fw + gap)
    width = n * pitch
    spine = 20.0
    fixed = [rect(0, 0, width, spine)]
    moving = [rect(0, spine + fl * 2 - overlap, width, spine * 2 + fl * 2 - overlap)]
    for k in range(n):
        x = k * pitch
        fixed.append(rect(x, spine, x + fw, spine + fl))
        xm = x + fw + gap
        moving.append(rect(xm, spine + fl - overlap, xm + fw, spine + fl * 2 - overlap))
    return {"structure": fixed + moving, "info": {"gapsPerSide": 2 * n - 1}}


def _mos_dot(p: dict) -> dict:
    d = p["diameterUm"]
    return {"metal": [circle(d / 2, d / 2, d / 2)], "info": {"areaUm2": math.pi * d * d / 4}}


def _nanowire(p: dict) -> dict:
    w, length, pad, overlap = p["wireWidthUm"], p["wireLengthUm"], p["padUm"], p["overlapUm"]
    count, pitch = int(p["wireCount"]), p["pitchUm"]
    _need(
        2 * overlap < length,
        "Nanowire: the two pads would touch. Make the wire longer or the overlap smaller",
    )
    _need(overlap <= pad, "Nanowire: the overlap cannot be larger than the pad")
    _need(
        count == 1 or pitch - w > 0.999 * DBU,
        "Nanowire: the wires would touch. Make the pitch larger than the wire width",
    )
    first = -(count - 1) / 2 * pitch  # the middle of the row lies at 0, as a single wire does
    middles = [first + k * pitch for k in range(count)]
    # The two pads are common to all wires, so they must be at least as high as the row.
    high = pad if count == 1 else max(pad, (count - 1) * pitch + w + 2 * overlap)
    return {
        "wire": [rect(0, y - w / 2, length, y + w / 2) for y in middles],
        "metal": [
            rect(-pad + overlap, -high / 2, overlap, high / 2),
            rect(length - overlap, -high / 2, length - overlap + pad, high / 2),
        ],
        "info": {"wires": count, "widthUm": w, "lengthBetweenPadsUm": length - 2 * overlap},
    }


def _waveguide(p: dict) -> dict:
    w, radius, gap, length = p["widthUm"], p["ringRadiusUm"], p["gapUm"], p["busLengthUm"]
    _need(radius > w, "Ring resonator: the ring radius must be larger than the waveguide width")
    # The outer edge of the ring (cy - radius - w/2) is `gap` above the top of the bus (y = w).
    cy = w + gap + radius + w / 2
    ring = ("ring", circle(0, cy, radius + w / 2, 256), circle(0, cy, radius - w / 2, 256))
    return {
        "core": [rect(-length / 2, 0, length / 2, w), ring],
        "info": {"circumferenceUm": 2 * math.pi * radius},
    }


def _capacitor(p: dict) -> dict:
    a, inset = p["plateUm"], p["topInsetUm"]
    _need(2 * inset < a, "Capacitor: the top plate inset must be smaller than half the plate")
    return {
        "bottom": [rect(0, 0, a, a)],
        "top": [rect(inset, inset, a - inset, a - inset)],
        "info": {"overlapAreaUm2": (a - 2 * inset) ** 2},
    }


def _interdigitated(p: dict) -> dict:
    n, fw, gap, fl = int(p["fingers"]), p["fingerWidthUm"], p["gapUm"], p["fingerLengthUm"]
    bus = 20.0
    pitch = 2 * (fw + gap)
    total = n * pitch
    shapes = [rect(0, 0, total, bus), rect(0, bus + fl + gap, total, 2 * bus + fl + gap)]
    for k in range(n):
        x = k * pitch
        shapes.append(rect(x, bus, x + fw, bus + fl))
        xm = x + fw + gap
        shapes.append(rect(xm, bus + gap, xm + fw, bus + gap + fl))
    return {"metal": shapes, "info": {"fingerPairs": n}}


def _microchannel(p: dict) -> dict:
    w, length, port = p["widthUm"], p["lengthUm"], p["portDiameterUm"]
    return {
        "channel": [
            rect(0, -w / 2, length, w / 2),
            circle(0, 0, port / 2),
            circle(length, 0, port / 2),
        ],
        "info": {"volumeNote": "Depth comes from the etch step."},
    }


def _label(p: dict) -> dict:
    return {"text": [("text", str(p["text"]), float(p["heightUm"]))], "info": {}}


# type -> (generator, roles, parameters {name: (label, unit, default, minimum)})
LIBRARY: dict[str, dict[str, Any]] = {
    "resistor": {
        "make": _resistor,
        "title": "Straight resistor with pads",
        "roles": ["film"],
        "params": {
            "widthUm": ("Track width", "µm", 10, 0.1),
            "lengthUm": ("Track length", "µm", 500, 1),
            "padUm": ("Pad size", "µm", 100, 10),
        },
    },
    "kelvin-resistor": {
        "make": _kelvin,
        "title": "Four-terminal (Kelvin) resistor",
        "roles": ["film"],
        "params": {
            "widthUm": ("Track width", "µm", 10, 0.1),
            "lengthUm": ("Track length", "µm", 800, 10),
            "padUm": ("Pad size", "µm", 100, 10),
            "tapWidthUm": ("Tap width", "µm", 5, 0.1),
        },
    },
    "van-der-pauw": {
        "make": _van_der_pauw,
        "title": "Van der Pauw cross",
        "roles": ["film"],
        "params": {
            "armUm": ("Arm length from the centre", "µm", 100, 5),
            "armWidthUm": ("Arm width", "µm", 20, 0.5),
            "padUm": ("Pad size", "µm", 100, 10),
        },
    },
    "tlm": {
        "make": _tlm,
        "title": "Transfer-length (contact resistance) structure",
        "roles": ["mesa", "metal"],
        "params": {
            "stripWidthUm": ("Strip width", "µm", 100, 5),
            "padUm": ("Contact length", "µm", 100, 5),
            "spacingsUm": ("Contact spacings", "µm", [5, 10, 20, 40, 80], 0.5),
        },
    },
    "alignment-cross": {
        "make": _alignment_cross,
        "title": "Alignment cross and boxes",
        "roles": ["mark-a", "mark-b"],
        "params": {
            "sizeUm": ("Size", "µm", 200, 10),
            "barUm": ("Bar width", "µm", 10, 0.5),
            "gapUm": ("Registration gap", "µm", 2, 0.1),
        },
    },
    "vernier": {
        "make": _vernier,
        "title": "Vernier scale pair",
        "roles": ["scale-a", "scale-b"],
        "params": {
            "lines": ("Lines (odd number)", "", 11, 3),
            "pitchUm": ("Pitch", "µm", 10, 1),
            "vernierStepUm": ("Vernier step", "µm", 0.5, 0.01),
            "lineLengthUm": ("Line length", "µm", 40, 2),
            "lineWidthUm": ("Line width", "µm", 4, 0.2),
        },
    },
    "heater-meander": {
        "make": _meander,
        "title": "Heater / resistor meander",
        "roles": ["film"],
        "params": {
            "widthUm": ("Track width", "µm", 10, 0.5),
            "gapUm": ("Gap", "µm", 10, 0.5),
            "legs": ("Legs", "", 8, 2),
            "legLengthUm": ("Leg length", "µm", 300, 10),
            "padUm": ("Pad size", "µm", 100, 10),
        },
    },
    "membrane": {
        "make": _membrane,
        "title": "Membrane with KOH backside opening",
        "roles": ["front", "back"],
        "params": {
            "membraneUm": ("Membrane size", "µm", 1000, 10),
            "waferUm": ("Wafer thickness", "µm", 525, 10),
            "membraneThicknessUm": ("Membrane thickness", "µm", 20, 0),
        },
    },
    "cantilever": {
        "make": _cantilever,
        "title": "Cantilever with anchor",
        "roles": ["anchor", "structure"],
        "params": {
            "lengthUm": ("Free length", "µm", 100, 1),
            "widthUm": ("Width", "µm", 20, 0.5),
            "anchorUm": ("Anchor size", "µm", 20, 2),
        },
    },
    "bridge": {
        "make": _bridge,
        "title": "Bridge (fixed–fixed beam)",
        "roles": ["anchor", "structure"],
        "params": {
            "lengthUm": ("Span", "µm", 200, 1),
            "widthUm": ("Width", "µm", 20, 0.5),
            "anchorUm": ("Anchor size", "µm", 20, 2),
        },
    },
    "piezoresistor-bridge": {
        "make": _piezo_bridge,
        "title": "Piezoresistor Wheatstone bridge on a membrane",
        "roles": ["film", "contact", "metal"],
        "params": {
            "membraneUm": ("Membrane size", "µm", 1000, 50),
            "resistorLengthUm": ("Resistor length", "µm", 60, 5),
            "resistorWidthUm": ("Resistor width", "µm", 10, 1),
            "padUm": ("Contact pad", "µm", 20, 2),
        },
    },
    "contact-pad": {
        "make": _contact_pad,
        "title": "Bond pad with passivation opening",
        "roles": ["metal", "opening"],
        "params": {
            "padUm": ("Pad size", "µm", 100, 10),
            "openingInsetUm": ("Opening inset", "µm", 5, 0.5),
        },
    },
    "comb-drive": {
        "make": _comb,
        "title": "Comb drive",
        "roles": ["structure"],
        "params": {
            "fingers": ("Finger pairs", "", 10, 1),
            "fingerWidthUm": ("Finger width", "µm", 4, 0.5),
            "gapUm": ("Gap", "µm", 4, 0.5),
            "fingerLengthUm": ("Finger length", "µm", 60, 2),
            "overlapUm": ("Initial overlap", "µm", 20, 0),
        },
    },
    "mos-dot": {
        "make": _mos_dot,
        "title": "MOS capacitor dot",
        "roles": ["metal"],
        "params": {"diameterUm": ("Diameter", "µm", 300, 5)},
    },
    "nanowire-contacts": {
        "make": _nanowire,
        "title": "Nanowire with contact pads",
        "roles": ["wire", "metal"],
        "params": {
            "wireWidthUm": ("Wire width", "µm", 0.1, 0.005),
            "wireLengthUm": ("Wire length", "µm", 5, 0.1),
            "padUm": ("Pad size", "µm", 50, 1),
            "overlapUm": ("Pad overlap", "µm", 0.5, 0.05),
            "wireCount": ("Number of wires", "", 1, 1),
            "pitchUm": ("Pitch of the wires", "µm", 1, 0.01),
        },
        # Sizes that came later: a file without them means their default.
        "added": ("wireCount", "pitchUm"),
    },
    "waveguide": {
        "make": _waveguide,
        "title": "Ring resonator with bus waveguide",
        "roles": ["core"],
        "params": {
            "widthUm": ("Waveguide width", "µm", 1.0, 0.1),
            "ringRadiusUm": ("Ring radius", "µm", 50, 2),
            "gapUm": ("Coupling gap", "µm", 0.3, 0.05),
            "busLengthUm": ("Bus length", "µm", 200, 10),
        },
    },
    "capacitor": {
        "make": _capacitor,
        "title": "Parallel-plate capacitor",
        "roles": ["bottom", "top"],
        "params": {
            "plateUm": ("Plate size", "µm", 200, 5),
            "topInsetUm": ("Top plate inset", "µm", 10, 0),
        },
    },
    "interdigitated": {
        "make": _interdigitated,
        "title": "Interdigitated finger electrodes",
        "roles": ["metal"],
        "params": {
            "fingers": ("Finger pairs", "", 10, 1),
            "fingerWidthUm": ("Finger width", "µm", 10, 0.5),
            "gapUm": ("Gap", "µm", 10, 0.5),
            "fingerLengthUm": ("Finger length", "µm", 500, 5),
        },
    },
    "microchannel": {
        "make": _microchannel,
        "title": "Microchannel with ports",
        "roles": ["channel"],
        "params": {
            "widthUm": ("Channel width", "µm", 100, 1),
            "lengthUm": ("Length", "µm", 5000, 10),
            "portDiameterUm": ("Port diameter", "µm", 1000, 10),
        },
    },
    "label": {
        "make": _label,
        "title": "Text label",
        "roles": ["text"],
        "params": {
            "text": ("Text", "", "CHIP-1", None),
            "heightUm": ("Letter height", "µm", 50, 1),
        },
    },
}


def _bounds(dev: dict) -> list[float] | None:
    """Outline of a device with its sizes at (0, 0), so the screen can place a new one or a copy
    beside the others instead of on top of them. None when nothing of it is left on the grid."""
    box = db.Box()
    for region in device_regions({**dev, "x": 0, "y": 0}).values():
        box += region.bbox()
    return None if box.empty() else _um(box)


def library() -> dict[str, Any]:
    return {
        "devices": [
            {
                "type": key,
                "title": spec["title"],
                "roles": spec["roles"],
                "params": [
                    {
                        "name": name,
                        "label": label,
                        "unit": unit,
                        "default": default,
                        "minimum": minimum,
                    }
                    for name, (label, unit, default, minimum) in spec["params"].items()
                ],
                "boundsUm": _bounds(
                    {"type": key, "params": {name: p[2] for name, p in spec["params"].items()}}
                ),
            }
            for key, spec in LIBRARY.items()
        ],
        "fabricationApproved": False,
    }


# ---------------------------------------------------------------------------------------------
# Document


def fact_value(fact: Any) -> float | None:
    return fact.get("value") if isinstance(fact, dict) else None


def _is_number(value: Any) -> bool:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:  # a whole number too large for a float
        return False


def _check_size(where: str, value: Any, low: float, high: float = LARGEST_UM) -> None:
    if not _is_number(value):
        raise ProjectError(f"{where} must be a number")
    if value < low:
        raise ProjectError(f"{where} must be a number of at least {low:g}")
    if value > high:
        raise ProjectError(f"{where} must be at most {high:g}")


def _items(doc: dict, key: str) -> list[dict]:
    """The list ``key`` of the document; every entry must be an object."""
    value = doc.get(key, [])
    if not isinstance(value, list) or not all(isinstance(item, dict) for item in value):
        raise ProjectError(f"{key} must be a list of JSON objects")
    return value


def _has_source(fact: dict) -> bool:
    return isinstance(fact.get("source"), str) and bool(fact["source"].strip())


def _check_fact(where: str, fact: Any, low: float) -> None:
    if not isinstance(fact, dict) or fact.get("status") not in ("unknown", "assumed", "confirmed"):
        raise ProjectError(
            f"{where} must be a fact {{value, status, source}}; the status is unknown, assumed or "
            "confirmed"
        )
    if fact.get("value") is not None:
        _check_size(where, fact["value"], low)
    if fact["status"] == "confirmed" and not _has_source(fact):
        raise ProjectError(
            f"{where}: a confirmed value needs its source, for example the lab's rule sheet"
        )


def _check_device(dev: dict, layer_ids: set[str]) -> int:
    """Refuse a device the generators cannot draw; returns how many repeated parts it has."""
    where = f"Device {dev['id']!r}"
    spec = LIBRARY.get(dev["type"]) if isinstance(dev.get("type"), str) else None
    if spec is None:
        raise ProjectError(f"{where}: unknown type {dev.get('type')!r}")
    params = dev.get("params", {})
    layer_map = dev.get("layers", {})
    if not isinstance(params, dict) or not isinstance(layer_map, dict):
        raise ProjectError(f"{where}: params and layers must be JSON objects")
    repeats = 0
    for name, (label, unit, default, minimum) in spec["params"].items():
        if name not in params and name not in spec.get("added", ()):
            raise ProjectError(f"{where}: {label} ({name}) is missing")
        value = params.get(name, default)
        if isinstance(default, str):
            if not isinstance(value, str) or not value.strip() or len(value) > 64:
                raise ProjectError(f"{where}: {label} must be a text of 1 to 64 characters")
            bad = sorted({c for c in value if not " " <= c <= "~"})
            if bad:
                raise ProjectError(
                    f"{where}: {label}: the mask font has no {' '.join(bad)}. Use plain letters, "
                    "digits and signs without accents"
                )
        elif isinstance(default, list):
            if not isinstance(value, list) or not 1 <= len(value) <= 50:
                raise ProjectError(f"{where}: {label} must be a list of 1 to 50 numbers")
            for item in value:
                _check_size(f"{where}: {label}", item, minimum)
        else:
            _check_size(f"{where}: {label}", value, minimum)
            if unit == "":  # a count: legs, fingers, lines, wires
                if value != int(value):
                    raise ProjectError(f"{where}: {label} must be a whole number")
                repeats += int(value)
    for role in spec["roles"]:
        if layer_map.get(role) is not None and layer_map[role] not in layer_ids:
            raise ProjectError(
                f"{where}: role {role} is mapped to unknown layer {layer_map[role]!r}"
            )
    for key in ("x", "y"):
        _check_size(f"{where}: {key}", dev.get(key, 0), -LARGEST_UM)
    return repeats


def _check_polygons(drawn: dict, layer_ids: set[str]) -> None:
    if drawn.get("layer") not in layer_ids or not isinstance(drawn.get("polygons"), list):
        raise ProjectError(
            "Every drawn (imported) shape group needs a known layer and a polygon list"
        )
    for points in drawn["polygons"]:
        if (
            not isinstance(points, list)
            or len(points) < 3
            or any(
                not isinstance(pt, list)
                or len(pt) != 2
                or any(not _is_number(v) or abs(v) > LARGEST_UM for v in pt)
                for pt in points
            )
        ):
            raise ProjectError(
                "A drawn polygon is a list of at least three [x, y] points in µm, each at most "
                f"{LARGEST_UM:g} µm from the origin"
            )


def _check_rule(rule: dict, layer_ids: set[str]) -> None:
    where = f"Rule {rule.get('id')!r}"
    kind = rule.get("kind")
    if kind not in ("width", "space", "enclosure", "overlap", "separation"):
        raise ProjectError(f"{where}: unknown kind {kind!r}")
    if rule.get("layer") not in layer_ids:
        raise ProjectError(f"{where}: unknown layer {rule.get('layer')!r}")
    if kind in ("enclosure", "overlap", "separation") and rule.get("other") not in layer_ids:
        raise ProjectError(f"{where}: needs the other layer")
    if rule.get("includeAlignment") and kind not in ("enclosure", "separation"):
        raise ProjectError(
            f"{where}: includeAlignment is for enclosure and separation rules; for {kind} it has "
            "no meaning"
        )
    _check_fact(f"{where}: value", rule.get("value"), DBU if kind in ("width", "space") else 0.0)


def _check_wafer(wafer: Any) -> None:
    if not isinstance(wafer, dict):
        raise ProjectError("The wafer must be a JSON object")
    _check_size("Wafer: diameterMm", wafer.get("diameterMm"), 1, 450)
    _check_size("Wafer: edgeExclusionMm", wafer.get("edgeExclusionMm"), 0, 450)
    _check_size("Wafer: dieWidthUm", wafer.get("dieWidthUm"), 1)
    _check_size("Wafer: dieHeightUm", wafer.get("dieHeightUm"), 1)
    _check_size("Wafer: streetUm", wafer.get("streetUm"), 0)
    if wafer.get("flatLengthMm") is not None:
        _check_size("Wafer: flatLengthMm", wafer["flatLengthMm"], 0, 450)


def validate(doc: Any) -> None:
    """Refuse a mask set that cannot be drawn or checked; messages name the place and the reason."""
    if not isinstance(doc, dict) or doc.get("schemaVersion") != 1:
        raise ProjectError("The mask set must be a JSON object with schemaVersion 1")
    for key in ("id", "name", "revision"):
        if not isinstance(doc.get(key), str) or not doc[key].strip():
            raise ProjectError(f"The mask set needs a {key}")
    if "field" in doc:
        if not isinstance(doc["field"], dict):
            raise ProjectError("The mask field must be a JSON object with widthUm and heightUm")
        for key in ("widthUm", "heightUm"):
            _check_size(f"Mask field: {key}", doc["field"].get(key), 1)
    if doc.get("alignmentToleranceUm") is not None:
        _check_fact("alignmentToleranceUm", doc["alignmentToleranceUm"], 0.0)
    layers = _items(doc, "layers")
    if not layers:
        raise ProjectError("The mask set needs at least one layer")
    ids, gds = set(), set()
    for layer in layers:
        if not isinstance(layer.get("id"), str) or not layer["id"].strip():
            raise ProjectError("Every layer needs an id")
        if layer["id"] in ids:
            raise ProjectError(f"Layer {layer['id']!r} is listed twice")
        ids.add(layer["id"])
        if not isinstance(layer.get("name", ""), str):
            raise ProjectError(f"Layer {layer['id']}: the name must be text")
        pair = (layer.get("gdsLayer"), layer.get("datatype", 0))
        if not all(
            isinstance(v, int) and not isinstance(v, bool) and 0 <= v <= 65535 for v in pair
        ):
            raise ProjectError(
                f"Layer {layer['id']}: gdsLayer and datatype must be whole numbers 0..65535"
            )
        if pair in gds:
            raise ProjectError(
                f"Layer {layer['id']}: GDS {pair[0]}/{pair[1]} is used by another layer"
            )
        gds.add(pair)
        if layer.get("polarity", "as-drawn") not in ("as-drawn", "inverted"):
            raise ProjectError(f"Layer {layer['id']}: polarity must be as-drawn or inverted")
        _check_size(f"Layer {layer['id']}: biasUm", layer.get("biasUm", 0.0), -1000, 1000)
        _check_size(f"Layer {layer['id']}: scale", layer.get("scale", 1.0), 0.1, 10)
    devices = _items(doc, "devices")
    if len(devices) > MAX_DEVICES:
        raise ProjectError(f"devices must be a list of at most {MAX_DEVICES}")
    names = set()
    repeats = 0
    for dev in devices:
        if not isinstance(dev.get("id"), str) or not dev["id"].strip() or dev["id"] in names:
            raise ProjectError(f"Device {dev.get('id')!r}: every device needs its own id")
        names.add(dev["id"])
        repeats += _check_device(dev, ids)
    if repeats > MAX_REPEATS:
        raise ProjectError(
            f"The devices have {repeats} legs, fingers, lines and wires together; at most "
            f"{MAX_REPEATS} can be drawn"
        )
    for drawn in _items(doc, "drawn"):
        _check_polygons(drawn, ids)
    joined = doc.get("joined", [])
    if not isinstance(joined, list) or not all(
        isinstance(pair, list) and len(pair) == 2 and all(isinstance(name, str) for name in pair)
        for pair in joined
    ):
        raise ProjectError(
            'joined must be a list of pairs of device ids, for example [["finger1", "pad2"]]'
        )
    rule_ids = set()
    for rule in _items(doc, "rules"):
        if not isinstance(rule.get("id"), str) or rule["id"] in rule_ids:
            raise ProjectError(f"Rule {rule.get('id')!r}: every rule needs its own id")
        rule_ids.add(rule["id"])
        _check_rule(rule, ids)
    if doc.get("wafer"):
        _check_wafer(doc["wafer"])


def blank() -> dict[str, Any]:
    unknown = {"value": None, "status": "unknown", "source": None, "note": "Ask the lab."}
    return {
        "schemaVersion": 1,
        "id": "maskset",
        "name": "Mask set",
        "revision": "0.1.0",
        "field": {"widthUm": 10000, "heightUm": 10000},
        "alignmentToleranceUm": dict(unknown),
        "layers": [
            {
                "id": "m1",
                "name": "Metal",
                "gdsLayer": 1,
                "datatype": 0,
                "polarity": "as-drawn",
                "biasUm": 0.0,
                "scale": 1.0,
            }
        ],
        "devices": [],
        "rules": [],
        "wafer": {
            "diameterMm": 100,
            "edgeExclusionMm": 5,
            "dieWidthUm": 10000,
            "dieHeightUm": 10000,
            "streetUm": 100,
            "flatLengthMm": 32.5,
        },
        "writer": {"tool": None, "note": "Writer settings come from the lab profile."},
    }


# ---------------------------------------------------------------------------------------------
# Geometry


def _dpoly(points: Poly, dx: float, dy: float) -> db.DPolygon:
    return db.DPolygon([db.DPoint(x + dx, y + dy) for x, y in points])


def _letter_height(generator: db.TextGenerator) -> float:
    """Height of a capital letter at magnification 1 in µm (the font's cell is taller than that)."""
    return generator.text("H", DBU, 1.0).bbox().height() * DBU


def _made(dev: dict) -> dict[str, Any]:
    """The shapes and the information of a device, with the device named when a size is refused."""
    spec = LIBRARY[dev["type"]]
    later = {name: spec["params"][name][2] for name in spec.get("added", ())}
    try:
        return spec["make"]({**later, **dev["params"]})
    except ProjectError as error:
        raise ProjectError(f"Device {dev.get('id', dev['type'])!r}: {error}") from error


def _on_grid(asked: db.DPolygon, changed: list[dict[str, Any]] | None) -> db.Polygon:
    """The polygon on the grid of the file. ``changed`` collects a shape that vanishes on the grid
    (``drawn`` is None) or whose area changes by more than a tenth."""
    poly = asked.to_itype(DBU)
    if changed is None:
        return poly
    before, after = asked.area(), poly.area() * DBU * DBU
    if abs(after - before) > 0.1 * abs(before) or not after:
        # An outline that crosses itself can have the area 0 and still draw something.
        gone = not after and not db.Region(poly).merged().area()
        if gone or after:
            box, on_grid = asked.bbox(), poly.bbox()
            widths = min(box.width(), box.height()), min(on_grid.width(), on_grid.height()) * DBU
            changed.append(
                {
                    "at": [box.center().x, box.center().y],
                    "asked": widths[0],
                    "drawn": None if gone else widths[1],
                    "empty": abs(before) < 1e-9,  # it was given no size
                }
            )
    return poly


def _check_extent(what: str, region: db.Region, scale: float = 1.0) -> None:
    """Refuse shapes that lie farther from the origin, or from each other, than the 32-bit numbers
    of KLayout and of the file can say."""
    if region.is_empty():
        return
    left, bottom, right, top = _um(region.bbox())
    reach = max(abs(left), abs(bottom), abs(right), abs(top), right - left, top - bottom)
    if reach * scale > LARGEST_COORDINATE_UM:
        raise ProjectError(f"{what} would be larger than a mask file can hold (2 m)")


def device_regions(
    dev: dict, changed: dict[str, list[dict[str, Any]]] | None = None
) -> dict[str, db.Region]:
    """Role -> merged region (dbu) of one placed device. ``changed`` collects, by role, the shapes
    that the grid takes away or changes (``_on_grid``)."""
    spec = LIBRARY[dev["type"]]
    made = _made(dev)
    dx, dy = float(dev.get("x", 0)), float(dev.get("y", 0))
    result: dict[str, db.Region] = {}
    for role in spec["roles"]:
        region = db.Region()
        noted = None if changed is None else changed.setdefault(role, [])
        for shape in made.get(role, []):
            points = shape[1] if isinstance(shape, tuple) and shape[0] == "ring" else shape
            if isinstance(points, list) and any(
                max(abs(x + dx), abs(y + dy)) > LARGEST_COORDINATE_UM for x, y in points
            ):
                raise ProjectError(
                    f"Device {dev.get('id')!r} would be larger than a mask file can hold (2 m)"
                )
            if isinstance(shape, tuple) and shape[0] == "ring":
                poly = _dpoly(shape[1], dx, dy)
                poly.insert_hole([db.DPoint(x + dx, y + dy) for x, y in shape[2]])
                region.insert(_on_grid(poly, noted))
            elif isinstance(shape, tuple) and shape[0] == "text":
                generator = db.TextGenerator.default_generator()
                mag = shape[2] / _letter_height(generator)
                text = generator.text(shape[1], DBU, mag)
                region += text.moved(int(round(dx / DBU)), int(round(dy / DBU)))
            else:
                region.insert(_on_grid(_dpoly(shape, dx, dy), noted))
        _check_extent(f"Device {dev.get('id')!r}", region)
        result[role] = region.merged()
    return result


def _drawn_polygons(doc: dict) -> Iterator[tuple[str, db.DPolygon]]:
    for drawn in doc.get("drawn", []):
        for points in drawn["polygons"]:
            yield drawn["layer"], _dpoly([(float(x), float(y)) for x, y in points], 0, 0)


def layer_regions(doc: dict, *, corrected: bool = False) -> dict[str, db.Region]:
    """Layer id -> merged drawn region. With ``corrected``: size correction, polarity and scale
    applied in this order (what the mask writer receives)."""
    regions = {layer["id"]: db.Region() for layer in doc["layers"]}
    for dev in doc.get("devices", []):
        for role, region in device_regions(dev).items():
            target = dev.get("layers", {}).get(role)
            if target is not None:
                regions[target] += region
    for target, asked in _drawn_polygons(doc):
        regions[target].insert(asked.to_itype(DBU))
    for key in regions:
        _check_extent(f"Layer {key}", regions[key])
        regions[key] = regions[key].merged()
    if not corrected:
        return regions
    frame = db.Region(_field_box(doc))
    out = {}
    for layer in doc["layers"]:
        region = regions[layer["id"]]
        bias = float(layer.get("biasUm", 0.0))
        if bias:
            region = region.sized(int(round(bias / DBU))).merged()
        if layer.get("polarity", "as-drawn") == "inverted":
            region = (frame - region).merged()
        scale = float(layer.get("scale", 1.0))
        if scale != 1.0 and not region.is_empty():
            _check_extent(f"Layer {layer['id']}: with scale {scale:g} it", region, scale)
            region = region.transformed(db.ICplxTrans(scale, 0, False, 0, 0)).merged()
        out[layer["id"]] = region
    return out


def _field_box(doc: dict) -> db.Box:
    field = doc.get("field", {})
    return db.DBox(0, 0, field.get("widthUm", 10000), field.get("heightUm", 10000)).to_itype(DBU)


def _um(box: db.Box) -> list[float]:
    return [round(v * DBU, 6) for v in (box.left, box.bottom, box.right, box.top)]


def _changed_shapes(doc: dict) -> dict[str, list[dict[str, Any]]]:
    """Layer id -> the shapes that the grid of the file takes away or changes."""
    changed: dict[str, list[dict[str, Any]]] = {layer["id"]: [] for layer in doc["layers"]}
    for dev in doc.get("devices", []):
        by_role: dict[str, list[dict[str, Any]]] = {}
        device_regions(dev, by_role)
        for role, items in by_role.items():
            target = dev.get("layers", {}).get(role)
            if target is not None:
                # A generator leaves a part of size zero away on purpose, for example a lead.
                changed[target] += [
                    {**item, "device": dev["id"]} for item in items if not item["empty"]
                ]
    for target, asked in _drawn_polygons(doc):
        items: list[dict[str, Any]] = []
        _on_grid(asked, items)
        changed[target] += [{**item, "device": None} for item in items]
    return changed


def _taken_away(region: db.Region, bias: int, scale: float) -> dict[tuple[str, bool], db.Region]:
    """What a negative size correction and a scale below 1 remove from a merged layer: whole shapes,
    and with True narrow parts of shapes that stay, for example the fingers of a bar. A part shows
    when the correction is taken back: what is still there gets its old outline again."""
    removed = {}
    left = region.sized(bias).merged() if bias else region
    if bias < 0:
        removed["correction", False] = region.not_interacting(left)
        # Mode 4 keeps the corners sharp, so that a pointed shape does not count as a lost line. A
        # rest that ends within a tenth of the correction comes from the grid, not from a line.
        parts = (region.interacting(left) - left.sized(-bias, 4)).merged()
        beyond = parts - left.sized(-bias - bias // 10 + 2, 4)
        removed["correction", True] = parts.interacting(beyond)
    if scale < 1:
        # merged() alone leaves a lost finger as a line without a width on its bar.
        small = left.transformed(db.ICplxTrans(scale, 0, False, 0, 0)).merged(False, 0)
        back = small.transformed(db.ICplxTrans(1 / scale, 0, False, 0, 0)).merged()
        removed["scale", False] = left.not_interacting(back)
        near = back.sized(math.ceil(1 / scale) + 1)  # an edge moves by less than one scaled step
        removed["scale", True] = (left.interacting(back) - near).merged()
    return removed


def lost_shapes(
    doc: dict,
    regions: dict[str, db.Region] | None = None,
    changed: dict[str, list[dict[str, Any]]] | None = None,
) -> list[dict[str, Any]]:
    """Shapes of the drawing that the file would not hold: smaller than its grid, or taken away by
    the size correction or the scale of their layer. One entry for each layer and reason, with the
    place of the first shape; ``part`` stands in an entry about fingers, leads and other narrow
    parts of shapes that stay."""
    regions = regions or layer_regions(doc)
    changed = changed or _changed_shapes(doc)
    lost = []
    for layer in doc["layers"]:
        gone = [item for item in changed[layer["id"]] if item["drawn"] is None]
        if gone:
            lost.append(
                {
                    "layer": layer["id"],
                    "reason": "grid",
                    "count": len(gone),
                    "at": gone[0]["at"],
                    "device": gone[0]["device"],
                }
            )
        bias = int(round(float(layer.get("biasUm", 0.0)) / DBU))
        scale = float(layer.get("scale", 1.0))
        for (reason, part), pieces in _taken_away(regions[layer["id"]], bias, scale).items():
            if not pieces.is_empty():
                center = next(pieces.each()).bbox().to_dtype(DBU).center()
                lost.append(
                    {
                        "layer": layer["id"],
                        "reason": reason,
                        "count": pieces.count(),
                        "at": [center.x, center.y],
                        "device": None,
                        **({"part": True} if part else {}),
                    }
                )
    return lost


def _place(at: list[float]) -> str:
    return f"{at[0]:.10g}, {at[1]:.10g} µm"


def _lost_count(items: list[dict[str, Any]]) -> str:
    whole = sum(item["count"] for item in items if not item.get("part"))
    parts = sum(item["count"] for item in items if item.get("part"))
    said = [f"{whole} {'shape' if whole == 1 else 'shapes'}"] if whole else []
    if parts:
        said.append(f"{parts} narrow {'part of a shape' if parts == 1 else 'parts of shapes'}")
    return " and ".join(said)


def _lost_text(doc: dict, item: dict[str, Any]) -> str:
    layer = next(layer for layer in doc["layers"] if layer["id"] == item["layer"])
    name, one = layer.get("name") or layer["id"], item["count"] == 1
    shapes = _lost_count([item])
    if item["reason"] == "grid":
        device = f" (device {item['device']})" if item["device"] else ""
        at = [round(value, 3) for value in item["at"]]
        return (
            f"{name}: {shapes} {'is' if one else 'are'} smaller than the grid of the file "
            f"({DBU:g} µm) and {'is' if one else 'are'} gone. "
            + (f"It is at {_place(at)}" if one else f"The first is at {_place(at)}")
            + f"{device}."
        )
    cause = (
        f"the size correction of {layer['biasUm']:g} µm per edge"
        if item["reason"] == "correction"
        else f"the scale of {layer['scale']:g}"
    )
    how = "completely"
    if item.get("part"):
        how = f"such as {'a finger or a lead' if one else 'fingers or leads'}"
        shapes += ","
    return (
        f"{name}: {cause} removes {shapes} {how}, "
        f"{'at' if one else 'the first at'} {_place(item['at'])}."
    )


def _changed_text(name: str, items: list[dict[str, Any]]) -> str:
    first, one = items[0], len(items) == 1
    device = f" (device {first['device']})" if first["device"] else ""
    at = _place([round(value, 3) for value in first["at"]])
    size = (
        f": it is drawn {first['drawn']:.4g} µm wide, {first['asked']:.4g} µm was asked for"
        if round(first["drawn"], 6) != round(first["asked"], 6)
        else ""
    )
    return (
        f"{name}: {len(items)} {'shape changes its' if one else 'shapes change their'} size by "
        f"more than a tenth on the grid of the file ({DBU:g} µm). "
        f"{'It' if one else 'The first'} is at {at}{device}{size}."
    )


def _devices_on(doc: dict) -> dict[str, list[tuple[str, db.Region]]]:
    """Layer id -> the devices with shapes on it, each with all its shapes there."""
    result: dict[str, list[tuple[str, db.Region]]] = {layer["id"]: [] for layer in doc["layers"]}
    for dev in doc.get("devices", []):
        shapes: dict[str, db.Region] = {}
        for role, region in device_regions(dev).items():
            target = dev.get("layers", {}).get(role)
            if target is not None and not region.is_empty():
                shapes[target] = shapes.get(target, db.Region()) + region
        for target, region in shapes.items():
            result[target].append((dev["id"], region.merged()))
    return result


def _meeting(one: db.Region, two: db.Region) -> list[float] | None:
    """Where two regions touch or overlap (µm)."""
    here = one.interacting(two)
    if here.is_empty():
        return None
    shared = (here & two).bbox()
    if shared.empty():  # they share an edge or a corner only
        shape = next(here.each())
        shared = shape.bbox() & two.interacting(db.Region(shape)).bbox()
    center = shared.to_dtype(DBU).center()
    return [center.x, center.y]


def touching_devices(
    doc: dict, placed: dict[str, list[tuple[str, db.Region]]] | None = None
) -> list[dict[str, Any]]:
    """Pairs of devices that touch or overlap on a layer, and so become one shape there; with
    ``corrected`` only after the size correction of the layer has made them wider. A pair that
    stands in ``joined`` of the mask set is wanted. A layer with more than ``MOST_COMPARED`` devices
    is left out."""
    bias = {
        layer["id"]: max(0, int(round(float(layer.get("biasUm", 0.0)) / DBU)))
        for layer in doc["layers"]
    }
    wanted = {frozenset(pair) for pair in doc.get("joined") or []}
    found = []
    for key, devices in (placed or _devices_on(doc)).items():
        if len(devices) > MOST_COMPARED:
            continue
        boxed = []
        for name, region in devices:
            wide = region.sized(bias[key]) if bias[key] else region
            boxed.append((name, region, wide, wide.bbox()))
        for (a, one, one_wide, one_box), (b, two, two_wide, two_box) in combinations(boxed, 2):
            if not one_box.touches(two_box) or frozenset((a, b)) in wanted:
                continue
            at, corrected = _meeting(one, two), False
            if at is None and bias[key]:
                at, corrected = _meeting(one_wide, two_wide), True
            if at is not None:
                found.append({"layer": key, "a": a, "b": b, "at": at, "corrected": corrected})
    return found


def _touching_texts(doc: dict) -> list[str]:
    placed = _devices_on(doc)
    pairs = touching_devices(doc, placed)
    found = []
    for layer in doc["layers"]:
        name, key = layer.get("name") or layer["id"], layer["id"]
        if len(placed[key]) > MOST_COMPARED:
            found.append(
                f"{name}: Too many devices to compare ({len(placed[key])}). Look in the picture "
                "whether two of them touch."
            )
        here = [pair for pair in pairs if pair["layer"] == key]
        for pair in here[:MOST_NAMED]:
            names = json.dumps([[pair["a"], pair["b"]]], ensure_ascii=False)
            how = f"{pair['a']} and {pair['b']} touch at {_place(pair['at'])} and become one shape."
            if pair["corrected"]:
                how = (
                    f"the size correction of {layer['biasUm']:g} µm per edge joins {pair['a']} and "
                    f"{pair['b']} to one shape, at {_place(pair['at'])}. Place them further apart."
                )
            found.append(
                f'{name}: {how} If you want that, write "joined": {names} into the mask set.'
            )
        if len(here) > MOST_NAMED:
            found.append(f"{name}: {len(here) - MOST_NAMED} more pairs of devices touch.")
    return found


def warnings(doc: dict, regions: dict[str, db.Region] | None = None) -> list[str]:
    """What the mask writer would get wrong although no rule is broken."""
    regions = regions or layer_regions(doc)
    field = _field_box(doc)
    changed = _changed_shapes(doc)
    found = [_lost_text(doc, item) for item in lost_shapes(doc, regions, changed)]
    for layer in doc["layers"]:
        wider = [item for item in changed[layer["id"]] if item["drawn"] is not None]
        if wider:
            found.append(_changed_text(layer.get("name") or layer["id"], wider))
    for layer in doc["layers"]:
        name, region = layer.get("name") or layer["id"], regions[layer["id"]]
        if region.is_empty():
            continue
        if not region.bbox().inside(field):
            lost = " and is lost, because the layer is inverted inside the field"
            found.append(
                f"{name}: a part of the drawing is outside the mask field "
                f"(0 to {field.right * DBU:g} µm across, 0 to {field.top * DBU:g} µm up)"
                + (lost if layer.get("polarity") == "inverted" else "")
                + "."
            )

    for dev in doc.get("devices", []):
        used: dict[str, list[str]] = {}
        for role in LIBRARY[dev["type"]]["roles"]:
            target = dev.get("layers", {}).get(role)
            if target is not None:
                used.setdefault(target, []).append(role)
        for target, roles in used.items():
            if len(roles) > 1:
                found.append(
                    f"Device {dev['id']}: {' and '.join(roles)} are both on layer {target}, so "
                    "they melt into one shape. Give each its own layer."
                )
    return found + _touching_texts(doc)


def _markers(findings: db.EdgePairs | db.Region) -> list[list[float]]:
    """Places to look at: the boxes of the first 200 findings."""
    return [_um(item.bbox()) for item in islice(findings.each(), 200)]


def check(doc: dict, regions: dict[str, db.Region] | None = None) -> list[dict[str, Any]]:
    """Run every rule on the drawing. width and space: smallest line and gap of one layer.
    enclosure: ``other`` lies inside ``layer`` with at least the value on every side. overlap:
    ``other`` lies completely on ``layer`` and the shared area is at least the value wide.
    separation: the two layers stay at least the value apart."""
    regions = regions or layer_regions(doc)
    tolerance_fact = doc.get("alignmentToleranceUm") or {}
    results = []
    for rule in doc.get("rules", []):
        fact = rule["value"]
        value = fact_value(fact)
        entry = {
            "id": rule.get("id"),
            "kind": rule["kind"],
            "layer": rule["layer"],
            "other": rule.get("other"),
            "sourceStatus": fact.get("status"),
            "source": fact.get("source"),
            "status": "not_run",
            "markers": [],
            "count": 0,
        }
        if value is None:
            entry["detail"] = "The rule value is unknown: ask the lab; the check was not run."
            results.append(entry)
            continue
        layer = regions[rule["layer"]]
        other = regions.get(rule.get("other") or "", db.Region())
        empty = [
            key
            for key, region in ((rule["layer"], layer), (rule.get("other"), other))
            if key and region.is_empty()
        ]
        if empty:
            entry["detail"] = (
                f"Nothing is drawn on {' and '.join(empty)}, so there was nothing to check."
            )
            results.append(entry)
            continue
        required = float(value)
        facts = [fact]
        if rule.get("includeAlignment") and rule["kind"] in ("enclosure", "separation"):
            tolerance = fact_value(tolerance_fact)
            if tolerance is None:
                entry["detail"] = (
                    "This rule adds the alignment tolerance, which is unknown: ask the lab; the "
                    "check was not run."
                )
                results.append(entry)
                continue
            required += float(tolerance)
            facts.append(tolerance_fact)
        d = int(math.ceil(required / DBU - 1e-9))
        misplaced = db.Region()
        if rule["kind"] == "width":
            findings = layer.width_check(d)
        elif rule["kind"] == "space":
            findings = layer.space_check(d)
        elif rule["kind"] == "enclosure":
            findings = layer.enclosing_check(other, d) if d else db.EdgePairs()
            misplaced = (other - layer).merged()  # sticks out
        elif rule["kind"] == "overlap":
            findings = (layer & other).merged().width_check(d) if d else db.EdgePairs()
            misplaced = (other - layer).merged()  # sticks out
        else:  # separation
            findings = layer.separation_check(other, d) if d else db.EdgePairs()
            misplaced = (layer & other).merged()
        count = findings.size() + misplaced.count()
        confirmed = all(item.get("status") == "confirmed" and _has_source(item) for item in facts)
        entry.update(
            status="failed" if count else ("passed" if confirmed else "review"),
            count=count,
            markers=(_markers(findings) + _markers(misplaced))[:200],
            requiredUm=required,
            detail="Checked by KLayout on the drawing (before size correction)"
            + ("" if confirmed else "; the lab has not confirmed the rule value yet")
            + ".",
        )
        results.append(entry)
    return results


def wafer_map(wafer: dict) -> dict[str, Any]:
    radius = wafer["diameterMm"] * 500.0  # µm
    usable = radius - wafer["edgeExclusionMm"] * 1000.0
    w, h, street = wafer["dieWidthUm"], wafer["dieHeightUm"], wafer["streetUm"]
    if usable <= 0 or w <= 0 or h <= 0 or street < 0:
        raise ProjectError("The wafer map needs a positive usable radius and die size")
    flat_y = None
    if wafer.get("flatLengthMm"):
        half = wafer["flatLengthMm"] * 500.0
        if half >= radius:
            raise ProjectError("The flat is longer than the wafer diameter")
        flat_y = -math.sqrt(radius * radius - half * half) + wafer["edgeExclusionMm"] * 1000.0
    px, py = w + street, h + street
    nx, ny = int(radius // px) + 1, int(radius // py) + 1
    if (2 * nx + 1) * (2 * ny + 1) > MAX_DIES:
        raise ProjectError(
            f"The dies are so small that more than {MAX_DIES:,} places would fit on the wafer; "
            "check the die size (it is in µm)"
        )
    dies = []
    for j in range(-ny, ny + 1):
        for i in range(-nx, nx + 1):
            x0, y0 = i * px - w / 2, j * py - h / 2
            corners = ((x0, y0), (x0 + w, y0), (x0, y0 + h), (x0 + w, y0 + h))
            if all(math.hypot(cx, cy) <= usable for cx, cy in corners) and (
                flat_y is None or y0 >= flat_y
            ):
                dies.append({"col": i, "row": j, "x": x0, "y": y0})
    return {
        "dies": dies,
        "count": len(dies),
        "radiusUm": radius,
        "usableRadiusUm": usable,
        "flatYUm": flat_y,
        "pitchUm": [px, py],
    }


def preview(doc: dict) -> dict[str, Any]:
    """Polygons per layer (as drawn) for the screen, the rule results and the wafer map."""
    validate(doc)
    regions = layer_regions(doc)
    layers = []
    for layer in doc["layers"]:
        region = regions[layer["id"]]
        polygons = []
        for poly in islice(region.each(), MAX_POLYGONS):
            polygons.append(
                {
                    "hull": [[p.x * DBU, p.y * DBU] for p in poly.each_point_hull()],
                    "holes": [
                        [[p.x * DBU, p.y * DBU] for p in poly.each_point_hole(k)]
                        for k in range(poly.holes())
                    ],
                }
            )
        layers.append(
            {
                "id": layer["id"],
                "name": layer.get("name", layer["id"]),
                "gds": [layer["gdsLayer"], layer.get("datatype", 0)],
                "polygons": polygons,
                "polygonCount": region.count(),
                "bounds": None if region.is_empty() else _um(region.bbox()),
            }
        )
    infos = []
    for dev in doc.get("devices", []):
        infos.append(
            {
                "id": dev["id"],
                "type": dev["type"],
                "info": _made(dev).get("info", {}),
                "unmappedRoles": [
                    role
                    for role in LIBRARY[dev["type"]]["roles"]
                    if dev.get("layers", {}).get(role) is None
                ],
                "boundsUm": _bounds(dev),
            }
        )
    wafer = None
    if doc.get("wafer"):
        wafer = wafer_map(doc["wafer"])
    return {
        "layers": layers,
        "checks": check(doc, regions),
        "warnings": warnings(doc, regions),
        "devices": infos,
        "wafer": wafer,
        "digest": digest(doc),
        "fabricationApproved": False,
        "tool": f"KLayout {db.__version__}",
    }


def digest(doc: dict) -> str:
    return hashlib.sha256(
        json.dumps(doc, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()


def layout_for(doc: dict) -> db.Layout:
    layout = db.Layout()
    layout.dbu = DBU
    top = layout.create_cell("MASKSET")
    corrected = layer_regions(doc, corrected=True)
    for layer in doc["layers"]:
        index = layout.layer(
            db.LayerInfo(
                layer["gdsLayer"], layer.get("datatype", 0), layer.get("name", layer["id"])
            )
        )
        for poly in corrected[layer["id"]].each():
            # GDS has no holes: such a shape is written as one outline with a cut line. KLayout
            # rounds the end of that line to the 1 nm grid, which can move a slanted edge by less
            # than 1 nm. Cutting here, and not while writing, keeps the read-back comparison exact.
            top.shapes(index).insert(poly.to_simple_polygon() if poly.holes() else poly)
    return layout


def _moved_edges(doc: dict, layout: db.Layout) -> list[str]:
    """Layers in which the layout differs from the drawing by more than the 1 nm grid."""
    corrected = layer_regions(doc, corrected=True)
    moved = []
    for layer in doc["layers"]:
        index = layout.find_layer(layer["gdsLayer"], layer.get("datatype", 0))
        made = db.Region(layout.top_cell().begin_shapes_rec(index)).merged()
        if not (made ^ corrected[layer["id"]]).sized(-1).is_empty():
            moved.append(layer["id"])
    return moved


def compare_layouts(a: db.Layout, b: db.Layout) -> list[dict[str, Any]]:
    """XOR of every layer of two layouts' top cells; an empty list means identical geometry."""

    def regions(layout: db.Layout) -> dict[tuple[int, int], db.Region]:
        top = layout.top_cell()
        out = {}
        for index in layout.layer_indexes():
            info = layout.get_info(index)
            out[(info.layer, info.datatype)] = db.Region(top.begin_shapes_rec(index)).merged()
        return out

    ra, rb = regions(a), regions(b)
    differences = []
    for key in sorted(set(ra) | set(rb)):
        xor = ra.get(key, db.Region()) ^ rb.get(key, db.Region())
        if not xor.is_empty():
            differences.append({"layer": key[0], "datatype": key[1], "polygons": xor.count()})
    return differences


# ---------------------------------------------------------------------------------------------
# Project files


def inspect(project: ProjectInfo, projects: ProjectService) -> dict[str, Any]:
    if not (Path(project.root) / PATH).is_file():
        return {"configured": False, "path": PATH, "maskset": blank(), "fabricationApproved": False}
    raw = projects.read_file(project.root, PATH)
    if len(raw.encode("utf-8")) > MAX_FILE_BYTES:
        raise ProjectError("The mask set file is larger than 1 MB")
    try:
        doc = json.loads(raw)
    except ValueError as error:
        raise ProjectError(f"{PATH} is not valid JSON: {error}") from error
    validate(doc)
    return {
        "configured": True,
        "path": PATH,
        "maskset": doc,
        "sha256": projects.file_sha256(project.root, PATH),
        "digest": digest(doc),
        "fabricationApproved": False,
    }


def _file_text(doc: dict) -> str:
    """The text of the mask set file. A drawn shape stands on one line: with every number on a line
    of its own the file would be four times as large as its content."""
    mark, shapes = uuid.uuid4().hex, []

    def shortened(points: list) -> str:
        shapes.append(json.dumps(points, separators=(",", ":")))
        return f"{mark}-{len(shapes) - 1}"

    if doc.get("drawn"):
        groups = [
            {**group, "polygons": [shortened(points) for points in group["polygons"]]}
            for group in doc["drawn"]
        ]
        doc = {**doc, "drawn": groups}
    text = json.dumps(doc, indent=2, ensure_ascii=False) + "\n"
    return re.sub(f'"{mark}-(\\d+)"', lambda found: shapes[int(found[1])], text)


def save(
    project: ProjectInfo, projects: ProjectService, doc: dict, expected: str | None
) -> dict[str, Any]:
    with LOCK:
        validate(doc)
        layer_regions(doc, corrected=True)  # also refuses sizes that cannot be drawn together
        text = _file_text(doc)
        if len(text.encode("utf-8")) > MAX_FILE_BYTES:
            # Checked before writing: a larger file could not be opened again.
            raise ProjectError(
                "The mask set file would be larger than 1 MB. Draw equal shapes as one repeated "
                "device, for example 'Nanowire with contact pads' with a number of wires, in place "
                "of single shapes."
            )
        state = inspect(project, projects)
        if state["configured"]:
            if state["sha256"] != expected:
                raise ProjectError("The mask set changed on disk. Reload it before saving.")
            if doc != state["maskset"] and doc["revision"] == state["maskset"]["revision"]:
                raise ProjectError("Change the mask set revision when you change it")
        elif (Path(project.root) / PATH).exists():
            raise ProjectError(f"{PATH} exists but could not be read")
        projects.write_file(project.root, PATH, text)
        return inspect(project, projects)


def export(
    project: ProjectInfo, projects: ProjectService, expected: str, process_digest: str | None = None
) -> dict[str, Any]:
    """Write the mask set as GDS into a run folder, read it back and compare. The run appears in the
    results like the other microfabrication exports."""
    with LOCK:
        state = inspect(project, projects)
        if not state["configured"] or state["sha256"] != expected:
            raise ProjectError("Save and reload the mask set before exporting")
        regions = layer_regions(state["maskset"])
        lost = lost_shapes(state["maskset"], regions)
        if lost:
            raise ProjectError(
                f"{_lost_count(lost)} would be missing in the file. "
                f"{_lost_text(state['maskset'], lost[0])} Make them larger or remove them."
            )
        if all(region.is_empty() for region in regions.values()):
            raise ProjectError("The mask set is empty: add a device to a layer before exporting")
        run_id = f"microfab-masks-{uuid.uuid4().hex[:12]}"
        relative = f".wafersmith/runs/{run_id}"
        directory = projects._inside_root(project.root, relative)
        directory.mkdir(parents=True, exist_ok=False)
        try:
            return _write_export(
                project, projects, state, regions, process_digest, run_id, directory
            )
        except BaseException:
            shutil.rmtree(directory, ignore_errors=True)  # a half-written run is not a result
            raise


def _write_export(
    project: ProjectInfo,
    projects: ProjectService,
    state: dict[str, Any],
    regions: dict[str, db.Region],
    process_digest: str | None,
    run_id: str,
    directory: Path,
) -> dict[str, Any]:
    doc = state["maskset"]
    checks, noticed = check(doc, regions), warnings(doc, regions)
    relative = f".wafersmith/runs/{run_id}"
    layout = layout_for(doc)
    moved = _moved_edges(doc, layout)
    if moved:
        raise ProjectError(f"The layout differs from the drawing on {', '.join(moved)}")
    device_review.write_gds(layout, directory / "maskset.gds")
    readback = db.Layout()
    readback.read(str(directory / "maskset.gds"))
    differences = compare_layouts(layout, readback)
    if differences:
        raise ProjectError(f"The written GDS does not read back identically: {differences}")
    recipe = {
        "format": "GDS2",
        "libraryName": device_review.GDS_LIBNAME,
        "topCell": "MASKSET",
        "databaseUnitUm": DBU,
        "tool": f"KLayout {db.__version__}",
        "timestamps": "not written, so identical inputs give byte-identical files",
        "layers": [
            {
                "id": layer["id"],
                "gds": [layer["gdsLayer"], layer.get("datatype", 0)],
                "biasUm": layer.get("biasUm", 0.0),
                "scale": layer.get("scale", 1.0),
                "polarity": layer.get("polarity", "as-drawn"),
            }
            for layer in doc["layers"]
        ],
        "writer": doc.get("writer"),
    }
    manifest = {
        "schemaVersion": 1,
        "kind": "mnt-mask-export",
        "id": run_id,
        "fabricationApproved": False,
        "maskset": doc,
        "masksetSha256": state["sha256"],
        "masksetDigest": state["digest"],
        "processDigest": process_digest,
        "recipe": recipe,
        "checks": checks,
        "warnings": noticed,
        "readback": {"identical": True, "comparedLayers": len(doc["layers"])},
        "scope": "Exploratory mask set for lab review, not a production mask.",
    }
    projects.write_file(
        project.root, f"{relative}/maskset.json", json.dumps(manifest, indent=2) + "\n"
    )
    files = ["maskset.gds", "maskset.json"]
    fingerprints = {
        name: hashlib.sha256((directory / name).read_bytes()).hexdigest() for name in files
    }
    projects.write_file(
        project.root, f"{relative}/sha256.json", json.dumps(fingerprints, indent=2) + "\n"
    )
    artifacts = [
        {
            "name": name,
            "path": f"{relative}/{name}",
            "mediaType": "application/octet-stream"
            if name.endswith(".gds")
            else "application/json",
        }
        for name in files + ["sha256.json"]
    ]
    now = datetime.now(UTC).isoformat()
    job = {
        "id": run_id,
        "kind": "microfabrication",
        "status": "succeeded",
        "projectRoot": project.root,
        "projectName": project.descriptor["name"],
        "createdAt": now,
        "completedAt": now,
        "artifacts": artifacts,
        "toolVersions": {"klayout": db.__version__},
        "logs": [],
        "inputFingerprint": projects.input_fingerprint(project),
        "settingsDigest": settings_digest(project.descriptor, "microfabrication"),
        "stage": "mnt_mask_export",
        "progress": 1,
        "fabricationApproved": False,
        "ruleResults": rule_results(checks),
    }
    job["runName"] = device_review.export_run_name(job)
    projects.write_file(project.root, f"{relative}/job.json", json.dumps(job, indent=2) + "\n")
    device_review.RECORDS[run_id] = Job.model_validate(job)
    return {
        "id": run_id,
        "artifacts": artifacts,
        "checks": checks,
        "rulesSaid": rules_said(job["ruleResults"]),
        "warnings": noticed,
        "gdsSha256": fingerprints["maskset.gds"],
        "readbackIdentical": True,
        "fabricationApproved": False,
    }


def import_layout(
    project: ProjectInfo, projects: ProjectService, path: str, layer_map: dict[str, str], doc: dict
) -> dict[str, Any]:
    """Read a GDS or DXF file of the project and return polygons per mask layer for review (the mask
    set itself is not changed; the person decides what to keep). ``layer_map`` maps the file's layer
    ("1/0" or a DXF layer name) to a mask layer id."""
    target = projects._inside_root(project.root, path)
    if target.suffix.lower() not in (".gds", ".gds2", ".dxf", ".oas"):
        raise ProjectError("Import reads .gds, .dxf or .oas files")
    if not target.is_file():
        raise ProjectError(f"{path} does not exist in the project")
    if target.stat().st_size > MAX_IMPORT_BYTES:
        raise ProjectError("The file is larger than 50 MB; import a smaller part of it")
    layout = db.Layout()
    try:
        layout.read(str(target))
    except RuntimeError as error:
        raise ProjectError(f"KLayout cannot read {path}: {error}") from error
    tops = layout.top_cells()
    if len(tops) != 1:
        raise ProjectError(f"The file must have one top cell; it has {len(tops)}")
    ids = {layer["id"] for layer in doc["layers"]}
    found = []
    result: dict[str, list] = {}
    for index in layout.layer_indexes():
        info = layout.get_info(index)
        key = info.name if (info.layer < 0 and info.name) else f"{info.layer}/{info.datatype}"
        found.append(key)
        target_layer = layer_map.get(key)
        if target_layer is None:
            continue
        if target_layer not in ids:
            raise ProjectError(f"{key} is mapped to unknown mask layer {target_layer!r}")
        region = db.Region(tops[0].begin_shapes_rec(index)).merged()
        polygons = result.setdefault(target_layer, [])
        if region.count() + len(polygons) > MAX_POLYGONS:
            raise ProjectError(
                f"{key} has {region.count()} shapes; at most {MAX_POLYGONS} per mask layer can be "
                "imported"
            )
        for poly in region.each():
            # A polygon with holes becomes one outline with cut lines, so the holes stay open.
            outline = poly.to_simple_polygon().to_dtype(layout.dbu)
            polygons.append([[round(pt.x, 6), round(pt.y, 6)] for pt in outline.each_point()])
    unknown = sorted(set(layer_map) - set(found))
    if unknown:
        raise ProjectError(
            f"The file has no layer {', '.join(unknown)}; it has {', '.join(found) or 'none'}"
        )
    notes = []
    if target.suffix.lower() == ".dxf":
        notes.append(
            "A DXF file does not say its unit: one drawing unit was read as 1 µm. Compare one "
            "known size before you use it."
        )
    return {"fileLayers": found, "polygons": result, "dbuUm": layout.dbu, "notes": notes}
