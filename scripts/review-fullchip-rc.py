"""Measure the completed native RC smoke test without claiming shuttle signoff."""

import csv
import hashlib
import json
import math
from pathlib import Path

from nanomuckd.projects import ProjectService

root = Path(__file__).resolve().parents[1] / "examples/pwm-analog-chip"
output = root / "layout/combined"
path = output / "fullchip-rc-performance.json"
report = json.loads(path.read_text())
if (
    report["sourceSha256"]
    != hashlib.sha256((output / "fullchip-rc.spice").read_bytes()).hexdigest()
):
    raise RuntimeError("Full-chip RC results are stale")
waveform = ProjectService()._inside_root(str(root), report["waveform"])
with waveform.open() as stream:
    rows = [{key: float(value) for key, value in row.items()} for row in csv.DictReader(stream)]
if not rows or any(not math.isfinite(value) for row in rows for value in row.values()):
    raise RuntimeError("Missing or nonfinite waveform")
if rows[-1]["time"] < report["stopS"] * 0.999:
    raise RuntimeError("Incomplete transient")
window = [row for row in rows if row["time"] >= report["stopS"] - 1.6e-6]
duration = window[-1]["time"] - window[0]["time"]


def average(key):
    return (
        sum(
            (a[key] + b[key]) * 0.5 * (b["time"] - a["time"])
            for a, b in zip(window, window[1:], strict=False)
        )
        / duration
    )


edges = [edge for edge in report["pwmRisingTimesS"] if edge > 0.2e-6]
periods = [b - a for a, b in zip(edges, edges[1:], strict=False)]
checks = {
    "logicLow": report["pwmMinV"] < 0.18,
    "logicHigh": report["pwmMaxV"] > 1.62,
    "repeatedPwmCycles": len(periods) >= 2,
    "pwmPeriodWithinOnePercent": bool(periods) and all(abs(p - 1.6e-6) < 16e-9 for p in periods),
}
report["functionalSmokeChecks"] = checks
report["functionalSmokePassed"] = all(checks.values())
report["lastPeriodMeasurements"] = {
    "durationS": duration,
    "outputMeanV": average("v(PADOUT)"),
    "outputRippleV": max(r["v(PADOUT)"] for r in window) - min(r["v(PADOUT)"] for r in window),
    "supplyMeanA": -average("i(VDD)"),
    "supplyPeakA": max(-r["i(VDD)"] for r in window),
    "pwmPeriodsS": periods,
}
report["limitations"] = [
    "Short tt/27C/1.8V smoke test, not settled analog performance over PVT",
    "One duty setting; not an exhaustive digital regression or full-chip static timing analysis",
    "Supply current is not EM/IR, ESD, latch-up or reliability qualification",
    "Simulator compatibility warnings are documented, not a foundry waiver",
    "No shuttle reservation or submission acceptance",
]
report["readyForTapeout"] = False
ProjectService()._atomic_write(path, json.dumps(report, indent=2) + "\n")
print(json.dumps({"checks": checks, "measurements": report["lastPeriodMeasurements"]}, indent=2))
if not report["functionalSmokePassed"]:
    raise SystemExit("The native RC functional smoke test did not pass")
