"""Evidence-backed engineering review; unknown qualification remains unknown."""

import hashlib
import json
from datetime import UTC, datetime
from pathlib import Path

from nanomuckd.projects import ProjectService

ROOT = Path(__file__).resolve().parents[1] / "examples/pwm-analog-chip"
OUTPUT = ROOT / "layout/combined"


def review_timing(metrics):
    corners = {
        key.split("__corner:", 1)[1]
        for key in metrics
        if key.startswith("timing__setup__ws__corner:")
    }
    if len(corners) != 9:
        raise ValueError("Expected nine extracted digital-block timing corners")
    conditions = []
    for corner in sorted(corners):
        setup = metrics[f"timing__setup__ws__corner:{corner}"]
        hold = metrics[f"timing__hold__ws__corner:{corner}"]
        violations = {
            category: metrics[f"{category}__corner:{corner}"]
            for category in (
                "design__max_slew_violation__count",
                "design__max_cap_violation__count",
                "design__max_fanout_violation__count",
                "timing__setup_vio__count",
                "timing__hold_vio__count",
            )
        }
        conditions.append(
            {
                "corner": corner,
                "setupSlackNs": setup,
                "holdSlackNs": hold,
                "violations": violations,
                "passed": setup >= 0
                and hold >= 0
                and all(value == 0 for value in violations.values()),
            }
        )
    return {
        "scope": "Digital physical macro only; not a top-level STA certificate",
        "passed": all(c["passed"] for c in conditions),
        "corners": conditions,
    }


def verify_em_evidence(em, root, service):
    """Reject edited native reports, replay inputs, and logs before reviewing them."""
    for net in em["nets"].values():
        path = service._inside_root(str(root), net["nativeReport"])
        if hashlib.sha256(path.read_bytes()).hexdigest() != net["sha256"]:
            raise ValueError("Native core current report is stale")
    repo = root.parents[1]
    for item in em.get("inputs", {}).values():
        path = service._inside_root(str(repo), item["path"])
        if hashlib.sha256(path.read_bytes()).hexdigest() != item["sha256"]:
            raise ValueError("Native core replay input is stale")
    log = root / "layout/combined/core-em-native.log"
    if hashlib.sha256(log.read_bytes()).hexdigest() != em.get("nativeLogSha256"):
        raise ValueError("Native core execution log is stale")


def main():
    service = ProjectService()
    proof = json.loads((OUTPUT / "verification.json").read_text())
    paths = (
        "layout/digital/evidence/metrics.json",
        "layout/combined/fullchip-rc.spice",
        "layout/combined/routed.gds",
        "layout/combined/fullchip-rc-performance.json",
    )
    bindings = {}
    for name in paths:
        path = ROOT / name
        actual = hashlib.sha256(path.read_bytes()).hexdigest()
        if actual != proof["files"].get(name):
            raise ValueError(f"Stale recorded evidence: {name}")
        bindings[name] = actual
    metrics = json.loads((ROOT / paths[0]).read_text())
    timing = review_timing(metrics)
    nominal = json.loads((OUTPUT / "fullchip-rc-performance.json").read_text())
    matrix_path = OUTPUT / "fullchip-pvt.json"
    matrix = json.loads(matrix_path.read_text()) if matrix_path.exists() else {}
    matrix_current = matrix.get("sourceSha256") == bindings["layout/combined/fullchip-rc.spice"]
    case_records = matrix.get("cases", {}) if matrix_current else {}
    expected_ids = {
        f"{corner}-{temperature}C-{voltage:g}V"
        for corner in ("tt", "ss", "ff")
        for temperature in (-40, 27, 125)
        for voltage in (1.6, 1.8, 1.95)
    }
    matrix_passed = (
        matrix_current
        and matrix.get("status") == "passed"
        and matrix.get("pdkRevision") == proof["pdkRevision"]
        and set(case_records) == expected_ids
    )
    # Re-read each hash-bound case and waveform, rather than trusting a summary flag.
    case_checks = []
    for case in case_records.values():
        if case.get("status") != "passed":
            case_checks.append({"id": case["id"], "passed": False, "status": case["status"]})
            continue
        report_path = service._inside_root(str(ROOT), case["report"])
        if hashlib.sha256(report_path.read_bytes()).hexdigest() != case["reportSha256"]:
            raise ValueError("PVT case report changed after recording")
        result = json.loads(report_path.read_text())
        if (
            result.get("sourceSha256") != matrix.get("sourceSha256")
            or result.get("pdkRevision") != proof["pdkRevision"]
            or result.get("corner") != case["corner"]
            or result.get("temperatureC") != case["temperature"]
            or result.get("voltageV") != case["voltage"]
        ):
            raise ValueError("PVT report does not match its recorded operating condition")
        waveform = service._inside_root(str(ROOT), result["waveform"])
        if hashlib.sha256(waveform.read_bytes()).hexdigest() != result["waveformSha256"]:
            raise ValueError("PVT waveform changed after recording")
        case_checks.append(
            {
                "id": case["id"],
                "passed": result.get("casePassed") is True,
                "electricalReview": result.get("electricalReview"),
                "settlingReview": result.get("settlingReview"),
            }
        )
    matrix_passed = matrix_passed and all(c["passed"] for c in case_checks)
    audit_path = OUTPUT / "pdk-reliability-resources.json"
    audit = json.loads(audit_path.read_text()) if audit_path.exists() else None
    em_path = OUTPUT / "core-em-screen.json"
    em = json.loads(em_path.read_text()) if em_path.exists() else None
    if em:
        verify_em_evidence(em, ROOT, service)
    report = {
        "status": "reviewed",
        "reviewedAt": datetime.now(UTC).isoformat(),
        "readyForTapeout": False,
        "qualificationResourceAudit": {
            "sha256": hashlib.sha256(audit_path.read_bytes()).hexdigest() if audit else None,
            "report": audit,
            "qualified": False,
        },
        "evidenceSha256": bindings,
        "digitalTiming": timing,
        "nativeCoreEmScreen": {
            "sha256": hashlib.sha256(em_path.read_bytes()).hexdigest() if em else None,
            "report": em,
            "qualified": False,
        },
        "fullchipPvt": {
            "passed": matrix_passed,
            "status": matrix.get("status", "missing") if matrix_current else "stale",
            "requiredCases": 27,
            "cases": case_checks,
        },
        "nominalStartupPower": {
            "scope": "Measured last cycle of 6.4 us tt/27C/1.8V startup, not worst-case signoff",
            **nominal["lastPeriodMeasurements"],
            "meanPowerW": nominal["lastPeriodMeasurements"]["supplyMeanA"] * 1.8,
        },
        "digitalBlockIrDrop": {
            "scope": "Core-only OpenROAD estimate with original supply assumptions",
            "worstDropV": metrics["ir__drop__worst"],
        },
        "qualificationGaps": [
            "EM: core DC screen available; full-chip dynamic/via mapping "
            "and lifetime derating missing",
            "Whole-chip/shuttle PDN: no extracted supply switch, package or temperature model",
            "ESD/latch-up: antenna diodes and DRC are not an ESD/latch-up qualification",
            "Aging: no approved BTI/HCI/TDDB model, mission profile or lifetime criteria",
            "Digital internal stress: only the six analog MOS terminals are monitored",
            "Simulator warnings: diode compatibility established, but no foundry model waiver",
        ],
        "sources": [
            "https://tinytapeout.com/specs/analog/",
            "https://skywater-pdk.readthedocs.io/en/main/rules.html",
        ],
    }
    service._atomic_write(OUTPUT / "reliability-review.json", json.dumps(report, indent=2) + "\n")
    print(
        json.dumps(
            {
                "digitalTimingPassed": timing["passed"],
                "fullchipPvtPassed": matrix_passed,
                "minimumSetupSlackNs": min(c["setupSlackNs"] for c in timing["corners"]),
                "minimumHoldSlackNs": min(c["holdSlackNs"] for c in timing["corners"]),
                "qualificationGaps": report["qualificationGaps"],
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
