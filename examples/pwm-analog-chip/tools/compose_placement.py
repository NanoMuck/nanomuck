"""Preserve original digital GDS masks when composing native Magic placement.

Run in native KLayout after place_combined.tcl, before check_placement.py.
Magic's readonly stream-out can scale imported GDS cells incorrectly. Native
KLayout copies the original core geometry, converting database units exactly.
"""

import re
from pathlib import Path

import pya

root = Path(__file__).resolve().parents[1]
filename = globals().get("input", "layout/combined/placement.gds")
assembled = pya.Layout()
assembled.read(str(root / filename))
core = pya.Layout()
core.read(str(root / "layout/digital/pwm4.gds"))
target = assembled.cell("pwm4")
if target is None:
    raise RuntimeError("Combined placement does not contain pwm4")
old_children = [
    index
    for index in target.called_cells()
    if assembled.cell(index).name.startswith("sky130_fd_sc_hd__")
]
target.clear()
assembled.delete_cells(old_children)
target.copy_tree(core.top_cell())
for name in ("pwm_filter_res", "pwm_bias_res", "pwm_filter_cap"):
    original = pya.Layout()
    original.read(str(root / "layout/passives" / f"{name}.gds"))
    macro = assembled.cell(name)
    if macro is None:
        raise RuntimeError(f"Missing physical macro {name}")
    macro.clear()
    macro.copy_tree(original.top_cell())
top = next(
    cell
    for cell in assembled.top_cells()
    if "tt_um_siliconbench_pwm" in cell.name or cell.name.split("/")[-1] == Path(filename).stem
)
top.name = "tt_um_siliconbench_pwm"
# Magic also scales its FIXED_BBOX annotation on stream-out. Restore only the
# non-electrical prBoundary marker from the immutable official DEF dimensions.
definition = (root / "submission/upstream/tt_analog_1x2.def").read_text()
area = re.search(r"DIEAREA \( (\d+) (\d+) \) \( (\d+) (\d+) \)", definition)
units = int(re.search(r"UNITS DISTANCE MICRONS (\d+)", definition).group(1))
boundary = pya.DBox(*(int(value) / units for value in area.groups()))
layer = assembled.layer(235, 4)
top.shapes(layer).clear()
top.shapes(layer).insert(boundary.to_itype(assembled.dbu))
options = pya.SaveLayoutOptions()
options.select_cell(top.cell_index())
assembled.write(str(root / filename), options)
