"""Run with native KLayout: klayout -b -r tools/check_placement.py."""

import json
from pathlib import Path

import pya

root = Path(__file__).resolve().parents[1]
filename = globals().get("input", "layout/combined/placement.gds")
layout = pya.Layout()
layout.read(str(root / "layout/digital/pwm4.gds"))
print("Source core:", layout.top_cell().dbbox(), "dbu:", layout.dbu)
layout = pya.Layout()
layout.read(str(root / filename))
top = layout.top_cell()
boundary = pya.DBox(0, 0, 161, 225.76)
instances = []
for instance in top.each_inst():
    box = instance.bbox().to_dtype(layout.dbu)
    if (
        box.left < boundary.left
        or box.bottom < boundary.bottom
        or box.right > boundary.right
        or box.top > boundary.top
    ):
        raise RuntimeError(f"Outside official boundary: {instance.cell.name}: {box}")
    instances.append({"cell": instance.cell.name, "bounds_um": str(box)})
if len(instances) != 5:
    raise RuntimeError(f"Expected five blocks, found {len(instances)}")
report = {
    "boundary_um": str(boundary),
    "instances": instances,
    "placement_inside_boundary": True,
    "routed": False,
    "readyForTapeout": False,
}
(root / filename).with_name(Path(filename).stem + "-check.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
print(json.dumps(report, indent=2))
