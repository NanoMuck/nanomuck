"""Create a fresh local check package. Never publish or claim shuttle acceptance."""

import hashlib
import json
import shutil
from pathlib import Path
from uuid import uuid4

root = Path(__file__).resolve().parents[1]
lvs = (root / "layout/combined/fullchip-lvs.log").read_text()
if "Circuits match uniquely." not in lvs or "Property errors were found" in lvs:
    raise RuntimeError("Final-export LVS is not passing; refusing a checked-layout export")
top = "tt_um_siliconbench_pwm"
destination = root / ".siliconbench" / "integrated" / uuid4().hex[:12]
destination.mkdir(parents=True)
upstream = root / "submission/upstream"
info = (upstream / "info.yaml").read_text()
info = info.replace('"tt_um_example"', f'"{top}"')
info = info.replace('title:        ""', 'title:        "SiliconBench PWM analog chip"')
info = info.replace('description:  ""', 'description:  "Physical PWM filter and OTA follower"')
info = info.replace("clock_hz:     0", "clock_hz:     10000000")
for pin, description in {
    "ua[0]": "OTA buffered output",
    "ua[1]": "Filtered PWM",
    "uo[0]": "PWM monitor",
    "ui[0]": "Duty bit 0",
    "ui[1]": "Duty bit 1",
    "ui[2]": "Duty bit 2",
    "ui[3]": "Duty bit 3",
}.items():
    info = info.replace(f'{pin}: ""', f'{pin}: "{description}"')
(destination / "info.yaml").write_text(info)
for source, name in [
    ("layout/combined/routed.gds", f"{top}.gds"),
    ("layout/combined/routed.lef", f"{top}.lef"),
    ("reference/combined.spice", "intended.spice"),
    ("layout/combined/final.spice", "extracted.spice"),
    ("layout/combined/fullchip-lvs.log", "fullchip-lvs.log"),
    ("submission/upstream/LICENSE", "LICENSE"),
]:
    shutil.copyfile(root / source, destination / name)
(destination / f"{top}.v").write_text(
    (upstream / "project.v").read_text().replace("tt_um_example", top)
)
files = {path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in destination.iterdir()}
(destination / "manifest.json").write_text(
    json.dumps(
        {
            "files": files,
            "readyForTapeout": False,
            "lvs_scope": "Top-level hierarchical LVS with separately verified digital core",
            "required": [
                "Exact target PDK precheck",
                "Physical analog characterization",
                "Shuttle acceptance",
            ],
        },
        indent=2,
    )
    + "\n"
)
print(destination)
