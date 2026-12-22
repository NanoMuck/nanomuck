"""Preserve native verification waveforms outside the disposable run directory."""

import hashlib
import json
import shutil
from pathlib import Path

from nanomuckd.projects import ProjectService

root = Path(__file__).resolve().parents[1] / "examples/pwm-analog-chip"
output = root / "layout/combined"
projects = ProjectService()
for name, source_name in (
    ("extracted-performance.json", "extracted-capacitance.spice"),
    ("fullchip-rc-performance.json", "fullchip-rc.spice"),
):
    path = output / name
    if not path.is_file():
        continue
    report = json.loads(path.read_text())
    expected = hashlib.sha256((output / source_name).read_bytes()).hexdigest()
    if report.get("sourceSha256") != expected:
        raise RuntimeError(f"Cannot preserve stale results: {name}")
    if "corners" in report and report.get("status") != "completed":
        raise RuntimeError(f"Cannot preserve incomplete results: {name}")
    for item in report.get("corners", [report]):
        waveform = projects._inside_root(str(root), item["waveform"])
        tag = f"{item['corner']}-{item['temperatureC']}" if "corners" in report else "fullchip-rc"
        destination = output / "characterization" / f"{tag}.csv"
        destination.parent.mkdir(parents=True, exist_ok=True)
        if waveform.resolve() != destination.resolve():
            shutil.copyfile(waveform, destination)
        item["waveform"] = destination.relative_to(root).as_posix()
        item["waveformSha256"] = hashlib.sha256(destination.read_bytes()).hexdigest()
    projects._atomic_write(path, json.dumps(report, indent=2) + "\n")
    print(f"Preserved {name}")
