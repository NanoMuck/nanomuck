"""Check periodic settling in a completed native full-chip RC transient."""

import argparse
import csv
import hashlib
import json
import math
from pathlib import Path

from nanomuckd.projects import ProjectService


def period_measurements(rows, end, period=1.6e-6):
    start = end - period
    if len(rows) < 3 or rows[0]["time"] > start or rows[-1]["time"] < end:
        raise ValueError("Incomplete period window")

    def boundary(t):
        for a, b in zip(rows, rows[1:], strict=False):
            if a["time"] <= t <= b["time"]:
                fraction = (t - a["time"]) / (b["time"] - a["time"])
                return {k: a[k] + fraction * (b[k] - a[k]) for k in a}
        raise ValueError("Missing period boundary")

    window = [boundary(start), *(r for r in rows if start < r["time"] < end), boundary(end)]
    duration = period

    def mean(key):
        return (
            sum(
                (a[key] + b[key]) * 0.5 * (b["time"] - a["time"])
                for a, b in zip(window, window[1:], strict=False)
            )
            / duration
        )

    return {
        "outputMeanV": mean("v(PADOUT)"),
        "outputMinV": min(r["v(PADOUT)"] for r in window),
        "outputMaxV": max(r["v(PADOUT)"] for r in window),
        "supplyMeanA": -mean("i(VDD)"),
        "supplyPeakA": max(-r["i(VDD)"] for r in window),
    }


def electrical_review(rows, report):
    """Observed nominal-operation stress, not ESD, aging, or EM qualification."""
    devices = report.get("analogDevices", [])
    if len(devices) != 6 or report.get("instrumentationVersion") != 2:
        return {"status": "missing", "passed": False, "reason": "Missing terminal monitors"}
    limits = {
        "gateDifferentialV": 1.95,
        "drainDifferentialV": 1.95,
        "bodyMinimumV": -1.95,
        "nmosNormalizedBodyMaximumV": 0.3,
        "pmosNormalizedBodyMaximumV": 0.1,
        "analogPadCurrentA": 0.004,
    }
    results = []
    for device in devices:

        def terminal(row, name, terminals=device["terminals"]):
            return row[f"v(xchip.{terminals[name]})"]

        polarity = -1 if "__pfet" in device["model"] else 1
        body_maximum = 0.1 if polarity == -1 else 0.3
        gate_peak = max(
            max(abs(terminal(r, "g") - terminal(r, "s")), abs(terminal(r, "g") - terminal(r, "d")))
            for r in rows
        )
        drain_peak = max(abs(terminal(r, "d") - terminal(r, "s")) for r in rows)
        body = [(terminal(r, "b") - terminal(r, "s")) * polarity for r in rows]
        results.append(
            {
                "instance": device["instance"],
                "model": device["model"],
                "maximumGateDifferentialV": gate_peak,
                "maximumDrainDifferentialV": drain_peak,
                "normalizedBodyMinV": min(body),
                "normalizedBodyMaxV": max(body),
                "normalizedBodyMaximumAllowedV": body_maximum,
                "passed": gate_peak <= 1.95
                and drain_peak <= 1.95
                and min(body) >= -1.95
                and max(body) <= body_maximum,
            }
        )
    currents = {
        "ua0PeakA": max(abs(r["v(VOUT)"] - r["v(PADOUT)"]) / 500 for r in rows),
        "ua1PeakA": max(abs(r["v(FILTER)"] - r["v(PADMON)"]) / 500 for r in rows),
    }
    return {
        "status": "reviewed",
        "limits": limits,
        "analogDevices": results,
        "analogPadCurrents": currents,
        "passed": all(d["passed"] for d in results) and max(currents.values()) <= 0.004,
        "sources": [
            "https://github.com/google/skywater-pdk/blob/main/docs/rules/device-details.rst",
            "https://tinytapeout.com/specs/analog/",
        ],
        "scope": "Six analog MOS terminal voltages and both pad branch currents at recorded steps",
        "excluded": [
            "Digital-cell internal voltage stress",
            "Lifetime/aging",
            "Electromigration/current-density signoff",
            "ESD/latch-up qualification",
            "Shuttle PDN and package extraction",
        ],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", type=Path)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1] / "examples/pwm-analog-chip"
    report = json.loads(args.report.read_text())
    if report.get("status") != "completed":
        raise ValueError("Simulation has not completed")
    source = root / "layout/combined/fullchip-rc.spice"
    if hashlib.sha256(source.read_bytes()).hexdigest() != report["sourceSha256"]:
        raise ValueError("Extraction changed after simulation")
    waveform = ProjectService()._inside_root(str(root), report["waveform"])
    with waveform.open() as stream:
        rows = [{k: float(v) for k, v in r.items()} for r in csv.DictReader(stream)]
    if not rows or any(not math.isfinite(v) for r in rows for v in r.values()):
        raise ValueError("Invalid waveform")
    if rows[-1]["time"] < report["stopS"] * 0.999:
        raise ValueError("Truncated waveform")
    # Compare three complete, consecutive periods, not merely a final DC value.
    periods = [period_measurements(rows, report["stopS"] - i * 1.6e-6) for i in (2, 1, 0)]
    changes = [
        max(abs(b[k] - a[k]) for k in ("outputMeanV", "outputMinV", "outputMaxV"))
        for a, b in zip(periods, periods[1:], strict=False)
    ]
    report["settlingReview"] = {
        "criterion": "Three consecutive PWM periods differ by <= 1 mV in mean/min/max",
        "periods": periods,
        "maximumChangeV": max(changes),
        "passed": all(change <= 0.001 for change in changes),
        "scope": "Only this simulated PVT condition; not reliability or shuttle acceptance",
    }
    report["waveformSha256"] = hashlib.sha256(waveform.read_bytes()).hexdigest()
    report["electricalReview"] = electrical_review(rows, report)
    edges = report["pwmRisingTimesS"]
    intervals = [b - a for a, b in zip(edges, edges[1:], strict=False)]
    report["functionalChecks"] = {
        "logicLow": report["pwmMinV"] < report["voltageV"] * 0.1,
        "logicHigh": report["pwmMaxV"] > report["voltageV"] * 0.9,
        "pwmPeriodWithinOnePercent": len(intervals) >= 2
        and all(abs(p - 1.6e-6) <= 16e-9 for p in intervals),
    }
    report["casePassed"] = (
        report["settlingReview"]["passed"]
        and report["electricalReview"]["passed"]
        and all(report["functionalChecks"].values())
    )
    ProjectService()._atomic_write(args.report, json.dumps(report, indent=2) + "\n")
    print(json.dumps(report["settlingReview"], indent=2))
    if not report["settlingReview"]["passed"]:
        raise SystemExit("Not settled: extend the transient")
    if not report["casePassed"]:
        raise SystemExit("Electrical or functional check failed; see report")


if __name__ == "__main__":
    main()
