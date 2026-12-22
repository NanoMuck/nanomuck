"""Bind real native reports to the exact checked layout and its source files."""

import argparse
import hashlib
import json
import re
import shutil
import xml.etree.ElementTree as ET
from pathlib import Path

root = Path(__file__).resolve().parents[1]
reports = root.parents[1] / "work/tt-support-tools/precheck/reports"
output = root / "layout/combined"
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--checked-package", required=True, type=Path)
args = parser.parse_args()
checked_gds = args.checked_package / "tt_um_siliconbench_pwm.gds"
if checked_gds.read_bytes() != (output / "routed.gds").read_bytes():
    raise RuntimeError("The prechecked package does not contain the current routed GDS")
suite = ET.parse(reports / "results.xml")
checks = suite.findall(".//testcase")
if len(checks) != 15 or suite.findall(".//error") or suite.findall(".//failure"):
    raise RuntimeError("Official target precheck did not pass all 15 checks")
lvs = (output / "fullchip-lvs.log").read_text()
flat_lvs = (output / "full-flat-lvs.log").read_text()
if (
    "Circuits match uniquely." not in lvs
    or "Property errors were found" in lvs
    or "failed pin matching" in lvs
):
    raise RuntimeError("Final-export LVS did not match without property errors")
if "Circuits match uniquely." not in flat_lvs or "Property errors were found" in flat_lvs:
    raise RuntimeError("Whole-chip flat LVS did not match without property errors")
performance = json.loads((output / "extracted-performance.json").read_text())
if (
    performance["sourceSha256"]
    != hashlib.sha256((output / "extracted-capacitance.spice").read_bytes()).hexdigest()
    or len(performance["corners"]) != 9
    or performance.get("status") != "completed"
    or performance.get("pdkRevision") != "0536d02d875c8f67dd7cca3902ac457e62f20005"
):
    raise RuntimeError("Extracted-capacitance corner evidence is stale or incomplete")
antenna = (output / "antenna.log").read_text()
if "PROTECTED_ANTENNA 0" not in antenna or "gates analyzed" not in antenna:
    raise RuntimeError("Whole-chip antenna check is missing or failed")
density = ET.parse(output / "density.lyrdb")
if density.findall(".//item"):
    raise RuntimeError("The PDK metal clear-area density check failed")
rc_log = (output / "rc-extraction.log").read_text()
rc_nets = re.search(r"Nets output:\s+(\d+)", rc_log)
if rc_nets is None or int(rc_nets[1]) <= 0 or "exttospice finished" not in rc_log:
    raise RuntimeError("Full-chip RC extraction is incomplete")
rc_performance = json.loads((output / "fullchip-rc-performance.json").read_text())
if (
    rc_performance.get("sourceSha256")
    != hashlib.sha256((output / "fullchip-rc.spice").read_bytes()).hexdigest()
    or not rc_performance.get("functionalSmokePassed")
    or rc_performance.get("pdkRevision") != "0536d02d875c8f67dd7cca3902ac457e62f20005"
):
    raise RuntimeError("Full-chip RC functional evidence is stale, missing or failed")
for name in ("results.md", "results.xml", "magic_drc.txt"):
    shutil.copyfile(reports / name, output / f"precheck-{name}")
paths = set()
for folder in ("src", "reference", "analog", "layout", "tools", "submission/upstream"):
    paths.update(
        p
        for p in (root / folder).rglob("*")
        if p.is_file()
        and p.suffix not in {".ext", ".pyc"}
        and p.name != "verification.json"
        and "__pycache__" not in p.parts
    )
record = {
    "schemaVersion": 1,
    "target": "Tiny Tapeout SKY130 analog 1x2",
    "pdkRevision": "0536d02d875c8f67dd7cca3902ac457e62f20005",
    "supportRevision": "01d5d2814fa9dd61e9d211e0b235a4a592a9316a",
    "precheck": {"passed": len(checks), "failed": 0},
    "lvsScope": (
        "Full flattened chip compared with RTL-derived powered gates, published "
        "SKY130 cell circuits and independent analog reference using native Netgen"
    ),
    "readyForTapeout": False,
    "antenna": {"feedbackEntries": 0, "scope": "Full flattened chip, target PDK rules"},
    "rcExtraction": {
        "netsOutput": int(rc_nets[1]),
        "magicVersion": "8.3.684",
        "sourceRevision": "4f53bb3091d1e4a9b2009a58f157a8a4331d4c84",
    },
    "density": {"violations": 0, "scope": "PDK metal clear-area density deck only"},
    "rcFunctionalSmoke": {
        "passed": True,
        "corner": "tt",
        "temperatureC": 27,
        "stopS": rc_performance["stopS"],
        "scope": "Actual flattened transistor and RC circuit; one duty/load condition",
    },
    "remaining": [
        "Settled full-chip RC performance over PVT, timing and power/reliability review",
        "Final shuttle assembly density/fill and acceptance checks",
        "Actual shuttle reservation, author metadata and submission acceptance",
    ],
    "demoScope": "Learning demo; historical ripple acceptance and updated measurements in DEMO_SPEC.md",
    "files": {
        p.relative_to(root).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
        for p in sorted(paths)
    },
}
(output / "verification.json").write_text(json.dumps(record, indent=2) + "\n")
print("Recorded native verification evidence; not a submission acceptance certificate")
