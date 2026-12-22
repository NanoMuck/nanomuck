"""Conservative DC-current screen against native PDK rules, not whole-chip EM qualification."""

import csv
import hashlib
import json
import math
import shutil
from pathlib import Path

from nanomuckd.projects import ProjectService

REPO = Path(__file__).resolve().parents[1]
ROOT = REPO / "examples/pwm-analog-chip"
OUTPUT = ROOT / "layout/combined"


def screen(rows, layers):
    results = []
    for row in rows:
        first, second = row["Node0 Layer"], row["Node1 Layer"]
        current = abs(float(row["Current"]))
        if not math.isfinite(current):
            raise ValueError("Nonfinite native segment current")
        if first == second:
            layer = layers.get(first, {})
            rule = layer.get("limits", {}).get("DC_AVERAGE")
            width = layer.get("minimumWidthUm")
            limit = rule["value"] * width * 1e-3 if rule and width else None
            assumption = "Declared LEF width assumed as lower bound; segment width not measured"
        else:
            # Connectivity is a via-stack edge. Bound by the smallest DC cut limit
            # across the PDK, assuming only one cut; this intentionally overbounds.
            cuts = [
                v["limits"]["DC_AVERAGE"]["value"] * 1e-3
                for v in layers.values()
                if v["type"] == "CUT" and "DC_AVERAGE" in v["limits"]
            ]
            limit = min(cuts) if cuts else None
            assumption = "Single cut at the weakest native DC via limit"
        results.append(
            {
                "layers": [first, second],
                "currentA": current,
                "dcLimitA": limit,
                "assumption": assumption,
                "passed": limit is not None and current <= limit,
            }
        )
    return results


def main():
    audit_path = OUTPUT / "pdk-reliability-resources.json"
    audit = json.loads(audit_path.read_text())
    layers = audit["nativeEmRules"]["layers"]
    if not layers:
        raise ValueError("No native technology LEF current-density limits")
    report = {
        "scope": __doc__,
        "readyForTapeout": False,
        "corner": "nom_tt_025C_1v80",
        "temperatureC": 25,
        "ruleTemperature": "90 C per native technology LEF comments; no lifetime derating",
        "nativeRules": audit["nativeEmRules"],
        "nets": {},
        "limitations": [
            "Digital core only, not combined chip or shuttle assembly",
            "Library-estimated static power, not measured dynamic activity",
            "No RMS/peak-current or electrothermal qualification",
            "Declared-width/one-cut assumption screen, not geometry-mapped signoff",
        ],
    }
    for net in ("VPWR", "VGND"):
        path = REPO / "work/native-core-em" / f"{net}-em.csv"
        with path.open() as stream:
            rows = list(csv.DictReader(stream))
        if not rows:
            raise ValueError("Empty native OpenROAD current report")
        results = screen(rows, layers)
        target = OUTPUT / f"core-{net}-em.csv"
        shutil.copyfile(path, target)
        report["nets"][net] = {
            "segments": len(results),
            "maximumCurrentA": max(r["currentA"] for r in results),
            "screenPassed": all(r["passed"] for r in results),
            "failures": [r for r in results if not r["passed"]],
            "nativeReport": target.relative_to(ROOT).as_posix(),
            "sha256": hashlib.sha256(target.read_bytes()).hexdigest(),
        }
    report["screenPassed"] = all(n["screenPassed"] for n in report["nets"].values())
    inputs = {
        "database": REPO
        / "work/pwm-core-physical-runs/integrated-core-v4/53-odb-cellfrequencytables/pwm4.odb",
        "parasitics": REPO
        / "work/pwm-core-physical-runs/integrated-core-v4/54-openroad-rcx/nom/pwm4.nom.spef",
        "constraints": REPO
        / "work/pwm-core-physical-runs/integrated-core-v4/52-openroad-fillinsertion/pwm4.sdc",
        "nativeScript": REPO / "scripts/native-core-em.tcl",
    }
    report["inputs"] = {
        name: {
            "path": path.relative_to(REPO).as_posix(),
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        }
        for name, path in inputs.items()
    }
    shutil.copyfile(REPO / "work/native-core-em.log", OUTPUT / "core-em-native.log")
    report["nativeLogSha256"] = hashlib.sha256(
        (OUTPUT / "core-em-native.log").read_bytes()
    ).hexdigest()
    ProjectService()._atomic_write(
        OUTPUT / "core-em-screen.json", json.dumps(report, indent=2) + "\n"
    )
    print(json.dumps({"screenPassed": report["screenPassed"], "nets": report["nets"]}, indent=2))
    if not report["screenPassed"]:
        raise SystemExit("Native core DC-current screen did not pass")


if __name__ == "__main__":
    main()
