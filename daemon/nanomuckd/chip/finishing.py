"""Chip finishing for SKY130: seal ring (default) and optional metal fill.

LibreLane's ``KLayout.SealRing`` and ``KLayout.Filler`` steps skip when no script is
configured, and this SKY130 install ships none. NanoMuck runs the PDK's *own* generators:

* Seal ring: ``libs.tech/magic/seal_ring_generator/sky130_gen_sealring.py`` (the
  ``advSeal_6um`` ring used by Caravel) is run when the chip is generated, with ``-outer``,
  so the ring fills the outermost 6 µm of the die and the pad ring is inset by
  :data:`SEAL_RING_BAND`. The LibreLane script merges that GDS. Magic DRC checks the ring
  through the generator's own abstract view (``MAGIC_DRC_MAGLEFS``), as in Caravel, because
  the ring uses structures that Magic's standard sky130A rules do not model (the generator
  ships a dedicated tech file for them). KLayout DRC checks the full ring geometry.
* Metal fill (``chip.metalFill``, default on): ``libs.tech/magic/generate_fill.py``, then
  thinned on any layer whose pattern density would exceed 55 % (the PDK density deck
  allows 60 %). On the reference chip the generator alone over-filled li1 (clear area
  0.394 < 0.40). Filler too close beside wide metal is taken away
  (:data:`WIDE_METAL_PASS`). The PDK density deck (``met_min_ca_density.lydrc``) runs in LibreLane's
  ``KLayout.Density`` step. The fill is verified by running the foundry KLayout deck on a
  copy in which fill (datatype 99) is merged into the drawing layers, because the deck
  reads drawing datatypes only. Magic DRC skips the fill cell through an empty abstract
  view (the usual pre-fill Magic check); Magic misreads datatype 99 under the standard
  sky130A tech.
"""

from __future__ import annotations

import re
from collections import Counter
from pathlib import Path

import klayout.db as db

SEAL_RING_BAND = 6.0  # µm: advSeal_6um occupies the outermost 6 µm of the die
SEAL_RING_DIR = "sealring"
SEAL_RING_FILES = ("advSeal_6um_gen.gds", "advSeal_6um_gen.mag", "seal_ring_corner_abstract.mag")
GENERATOR = "libs.tech/magic/seal_ring_generator/sky130_gen_sealring.py"
DENSITY_RUNSET = "libs.tech/klayout/drc/met_min_ca_density.lydrc"
FOUNDRY_DECK = "libs.tech/klayout/drc/sky130A_mr.drc"
FILL_DIR = "fill"
FILL_LAYERS = (65, 66, 67, 68, 69, 70, 71, 72)  # diff, poly, li1, met1-met5
FILL_DATATYPE = 99
# The layer that a rule of the foundry deck speaks of: the part of its name before "." or "_".
RULE_LAYERS = {"difftap": 65, "poly": 66, "li": 67, "m1": 68, "m2": 69, "m3": 70, "m4": 71,
               "m5": 72}
# Larger files are not read into the service (as in gds_view.py).
MAX_LAYOUT_BYTES = 512 * 1024 * 1024


def empty_abstract(cell: str) -> str:
    """An empty Magic cell: with ``gds noduplicates`` Magic DRC then skips the GDS cell."""
    return "magic\ntech sky130A\nmagscale 1 2\ntimestamp 0\n<< properties >>\n"\
           "string FIXED_BBOX 0 0 0 0\n<< end >>\n"


def filler_at(gds: Path, top: str, boxes: list[tuple[float, float, float, float]],
              rules: list[str]) -> list[bool | None] | None:
    """Whether filler on the layer of its rule lies at each box (um) of ``top``: None where the
    layer of the rule is not known. None for all: the file could not be read."""
    layers, options = db.LayerMap(), db.LoadLayoutOptions()
    for layer in FILL_LAYERS:
        layers.map(db.LayerInfo(layer, FILL_DATATYPE), layer)
    options.set_layer_map(layers, False)  # the filler only, not the whole chip
    layout = db.Layout()
    try:
        if gds.stat().st_size > MAX_LAYOUT_BYTES:
            return None
        layout.read(str(gds), options)
    except (OSError, RuntimeError):
        return None
    cell = layout.cell(top)
    if cell is None:
        return None
    placed: list[bool | None] = []
    for box, rule in zip(boxes, rules, strict=True):
        layer = RULE_LAYERS.get(re.split(r"[._]", rule)[0])
        index = None if layer is None else layout.find_layer(layer, FILL_DATATYPE)
        placed.append(None if layer is None else index is not None
                      and not cell.begin_shapes_rec_touching(
                          index, db.DBox(*box).enlarged(0.005, 0.005)).at_end())
    return placed


def fill_findings_text(rules: list[str], in_filler: list[bool | None]) -> str:
    """Which rules are broken in the filler and which in the drawing, in one sentence. Where that
    is not known (None), nothing is said of it."""
    parts = []
    for wanted, where in ((True, " in the filler that the program added"),
                          (False, " in the drawing"), (None, "")):
        found = Counter(rule for rule, inside in zip(rules, in_filler, strict=True)
                        if inside is wanted)
        if not found:
            continue
        count = found.total()
        names = ", ".join(rule if len(found) == 1 else f"{rule} x{number}"
                          for rule, number in sorted(found.items()))
        parts.append(f"{count} place{'' if count == 1 else 's'} "
                     f"break{'s' if count == 1 else ''} {names}{where}")
    return "; ".join(parts) + "."


FILL_MERGE_SCRIPT = """# Generated by NanoMuck: fill verification input.
# On the mask, fill on datatype 99 is ordinary geometry of its layer, but the PDK
# KLayout deck reads drawing datatypes only. Merge x/99 into x/20 so the foundry deck
# checks the fill against the same rules as the design.
import pya
layout = pya.Layout()
layout.read(input)  # noqa: F821
for layer in (65, 66, 67, 68, 69, 70, 71, 72):
    fill = layout.find_layer(layer, 99)
    if fill is not None:
        layout.copy_layer(fill, layout.layer(layer, 20))
        layout.clear_layer(fill)
layout.write(output)  # noqa: F821
"""

SEALRING_SCRIPT = '''#!/usr/bin/env python3
# Generated by NanoMuck: KLAYOUT_SEALRING_SCRIPT for SKY130.
# Places the seal ring that NanoMuck generated with the PDK's sky130_gen_sealring.py
# (sealring/advSeal_6um_gen.gds next to this script) at (0, 0) in the design top cell.
import argparse
import os
import sys

try:
    import klayout.db as db
except ImportError:  # running inside KLayout
    import pya as db

parser = argparse.ArgumentParser()
parser.add_argument("--input", required=True)
parser.add_argument("--output", required=True)
parser.add_argument("--die-width", type=float, required=True)
parser.add_argument("--die-height", type=float, required=True)
args = parser.parse_args()

seal_gds = os.path.join(os.path.dirname(os.path.abspath(__file__)), "sealring",
                        "advSeal_6um_gen.gds")
if not os.path.isfile(seal_gds):
    sys.exit(f"[NanoMuck] pre-generated seal ring missing: {seal_gds}")
layout = db.Layout()
layout.read(args.input)
tops = list(layout.top_cells())
if len(tops) != 1:
    sys.exit(f"[NanoMuck] expected one top cell, found {[t.name for t in tops]}")
top = tops[0]
die = top.dbbox()
layout.read(seal_gds)
seal = layout.cell("advSeal_6um_gen")
if seal is None:
    sys.exit("[NanoMuck] advSeal_6um_gen missing from the seal ring GDS")
ring = seal.dbbox()
top.insert(db.CellInstArray(seal.cell_index(), db.Trans()))
layout.write(args.output)
print(f"[NanoMuck] seal ring advSeal_6um_gen placed in {top.name} at (0, 0); "
      f"die {args.die_width:g} x {args.die_height:g} um")
'''

# A part of FILL_SCRIPT with its own name, so that a test can run it on a small layout. It uses
# pya, layout, top, pattern, dbu and FILL_DATATYPE of the script.
WIDE_METAL_PASS = '''
# Beside metal of 3 um and more the foundry asks for more distance than the generator keeps
# between its squares (sky130A_mr.drc: m1.3ab, m2.3ab, m3.3cd, m4.5ab). The deck finds wide metal
# by shrinking it and growing it again. At a slanted pad corner the grown shape stands out of the
# metal: a square below that tip counts as wide, and the next square is too close to it. So
# every filler piece nearer than the distance to the grown shape goes. It goes as a whole, also
# when a tile seam divides it. Taking filler away cannot create a violation.
WIDE_METAL = {68: (3.0, 0.28), 69: (3.0, 0.28), 70: (3.0, 0.40), 71: (3.0, 0.40)}  # um
DRAWING_DATATYPE = 20
placed = [inst.cell_index for inst in pattern.each_inst() for _ in range(inst.size())]
if len(placed) > len(set(placed)) or any(layout.cell(i).child_instances() for i in placed):
    pattern.flatten(-1, True)  # a tile in two places: each place loses its own pieces
for layer, (width, space) in WIDE_METAL.items():
    fill_index = layout.find_layer(layer, FILL_DATATYPE)
    if fill_index is None:
        continue
    filler = pya.Region(top.begin_shapes_rec(fill_index)).merged()
    metal = filler.dup()
    drawing_index = layout.find_layer(layer, DRAWING_DATATYPE)
    if drawing_index is not None:
        metal += pya.Region(top.begin_shapes_rec(drawing_index))
    half = round(width / 2 / dbu) - 1
    wide = metal.merged().sized(-half).sized(half)
    pieces = []
    for polygon in filler.interacting(wide.sized(round((space + 0.005) / dbu))).each():
        shapes = pattern.begin_shapes_rec_touching(fill_index, polygon.bbox())
        while not shapes.at_end():
            if shapes.shape().polygon.transformed(shapes.trans()).touches(polygon):
                pieces.append((layout.cell(shapes.cell_index()), shapes.shape().dup()))
            shapes.next()
    for cell, shape in pieces:
        cell.shapes(fill_index).erase(shape)
    if pieces:
        print(f"[NanoMuck] layer {layer}: removed {len(pieces)} filler "
              f"piece{'' if len(pieces) == 1 else 's'} beside wide metal")
'''

FILL_SCRIPT = '''# Generated by NanoMuck: KLAYOUT_FILLER_SCRIPT for SKY130 (KLayout Python).
# 1. Runs the PDK's own Magic fill generator (generate_fill.py) on the chip GDS.
# 2. Thins the fill on any layer whose total pattern density would exceed the target, so
#    the PDK density deck (met_min_ca_density.lydrc: clear area >= 40 %, i.e. density
#    <= 60 %) passes with margin. Removal is evenly spread over the fill and logged.
# 3. Takes away the filler that stands too close beside wide metal.
# 4. Places the resulting <top>_fill_pattern cell at (0, 0) in the design top cell.
import os
import shutil
import subprocess
import tempfile

import pya

TARGET_DENSITY = 0.55          # deck limit 0.60 (clear area 0.40)
LAYERS = {67: "li1", 68: "met1", 69: "met2", 70: "met3", 71: "met4", 72: "met5"}
EXCLUDED_DATATYPES = {5, 10, 44}  # not counted by the PDK density deck
FILL_DATATYPE = 99

source, target = input, output  # noqa: F821  (KLayout -rd definitions)
root = globals().get("pdk_root") or os.environ.get("PDK_ROOT")
name_pdk = globals().get("pdk") or os.environ.get("PDK", "sky130A")
if not root:
    raise RuntimeError("[NanoMuck] metal fill: PDK root unknown")

layout = pya.Layout()
layout.read(source)
tops = list(layout.top_cells())
if len(tops) != 1:
    raise RuntimeError(f"[NanoMuck] expected one top cell, found {[t.name for t in tops]}")
top = tops[0]
work = tempfile.mkdtemp(prefix="sb-fill-")
shutil.copy(source, os.path.join(work, top.name + ".gds"))
env = dict(os.environ, PDK_ROOT=root, PDK=name_pdk)
generator = os.path.join(root, name_pdk, "libs.tech", "magic", "generate_fill.py")
result = subprocess.run(["python3", generator, top.name + ".gds", "-dist"], cwd=work, env=env,
                        capture_output=True, text=True)
print(result.stdout[-20000:])
print(result.stderr[-20000:])
fill = os.path.join(work, top.name + "_fill_pattern.gds.gz")
if result.returncode != 0 or not os.path.isfile(fill):
    raise RuntimeError(f"[NanoMuck] metal fill generation failed (exit {result.returncode})")
layout.read(fill)
pattern = layout.cell(top.name + "_fill_pattern")
if pattern is None:
    raise RuntimeError("[NanoMuck] fill pattern cell missing from the generated GDS")
top.insert(pya.CellInstArray(pattern.cell_index(), pya.Trans()))

boundary = layout.find_layer(235, 4)
die = (pya.Region(top.begin_shapes_rec(boundary)).bbox() if boundary is not None
       else top.bbox())
die_area = float(die.area())
tiles = [layout.cell(index) for index in pattern.called_cells()] + [pattern]


def density(layer):
    region = pya.Region()
    for index in layout.layer_indexes():
        info = layout.get_info(index)
        if info.layer == layer and info.datatype not in EXCLUDED_DATATYPES:
            region += pya.Region(top.begin_shapes_rec(index))
    return region.merged().area() / die_area


# Fill tiles split shapes at tile seams; a fragment is only valid together with its
# neighbour. Drop fragments below the layer's minimum width or area (SKY130 rules), so
# thinning can never leave a sliver. Removing fill cannot create a violation.
MIN_WIDTH = {65: 0.15, 66: 0.15, 67: 0.17, 68: 0.14, 69: 0.14, 70: 0.30, 71: 0.30, 72: 1.60}
MIN_AREA = {67: 0.0561, 68: 0.083, 69: 0.0676, 70: 0.24, 71: 0.24, 72: 4.0}
dbu = layout.dbu
for layer, width in MIN_WIDTH.items():
    fill_index = layout.find_layer(layer, FILL_DATATYPE)
    if fill_index is None:
        continue
    slivers = []
    for cell in tiles:
        for shape in cell.shapes(fill_index).each():
            box = shape.bbox()
            narrow = min(box.width(), box.height()) * dbu < width - 1e-9
            small = shape.polygon.area() * dbu * dbu < MIN_AREA.get(layer, 0.0) - 1e-9
            if narrow or small:
                slivers.append((cell, shape))
    for cell, shape in slivers:
        cell.shapes(fill_index).erase(shape)
    if slivers:
        print(f"[NanoMuck] layer {layer}: removed {len(slivers)} fill fragments below "
              f"minimum width/area")

for layer, name in LAYERS.items():
    fill_index = layout.find_layer(layer, FILL_DATATYPE)
    if fill_index is None:
        continue
    before = density(layer)
    removed = 0
    for _ in range(4):
        current = density(layer)
        if current <= TARGET_DENSITY:
            break
        shapes = [(cell, shape) for cell in tiles for shape in cell.shapes(fill_index).each()]
        fill_area = sum(shape.bbox().area() for _, shape in shapes)
        if not fill_area:
            break
        fraction = min(1.0, (current - TARGET_DENSITY) * die_area / fill_area * 1.05)
        doomed, budget = [], 0.0
        for cell, shape in shapes:
            budget += fraction
            if budget >= 1.0:
                budget -= 1.0
                doomed.append((cell, shape))
        for cell, shape in doomed:
            cell.shapes(fill_index).erase(shape)
        removed += len(doomed)
    after = density(layer)
    print(f"[NanoMuck] {name} pattern density {before:.3f} -> {after:.3f}"
          + (f" (removed {removed} fill shapes)" if removed else ""))
    if after > TARGET_DENSITY + 0.02:
        raise RuntimeError(f"[NanoMuck] {name} density {after:.3f} still above target")
''' + WIDE_METAL_PASS + '''
layout.write(target)
print(f"[NanoMuck] metal fill {pattern.name} placed in {top.name} at (0, 0)")
'''
