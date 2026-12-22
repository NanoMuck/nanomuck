"""Test-double LibreLane evidence: the metrics and step directories a complete run records."""

from __future__ import annotations

import json
from pathlib import Path

PASSING_METRICS = {
    "route__drc_errors": 0,
    "design__power_grid_violation__count": 0,
    "design__xor_difference__count": 0,
    "magic__drc_error__count": 0,
    "klayout__drc_error__count": 0,
    "magic__illegal_overlap__count": 0,
    "design__lvs_error__count": 0,
    "route__antenna_violation__count": 0,
    "design__max_slew_violation__count": 0,
    "design__max_cap_violation__count": 0,
    "timing__setup__ws": 1.5,
    "timing__hold__ws": 0.1,
    "ir__drop__worst": 0.0002,
    "ir__voltage__worst": 1.7998,
}
# The tool step that writes each metric in a real LibreLane run.
PRODUCERS = {
    "route__drc_errors": "openroad-detailedrouting",
    "design__power_grid_violation__count": "openroad-generatepdn",
    "design__xor_difference__count": "klayout-xor",
    "magic__drc_error__count": "magic-drc",
    "klayout__drc_error__count": "klayout-drc",
    "magic__illegal_overlap__count": "magic-spiceextraction",
    "design__lvs_error__count": "netgen-lvs",
    "route__antenna_violation__count": "openroad-checkantennas",
    "ir__drop__worst": "openroad-irdropreport",
    "ir__voltage__worst": "openroad-irdropreport",
}
STA = "openroad-stapostpnr"


def producer_step(key: str) -> str:
    return PRODUCERS.get(key, STA)


def write_build_evidence(run: Path, *, omit: tuple[str, ...] = (), **overrides: float) -> None:
    """Merge passing signoff metrics into ``run/final/metrics.json`` without replacing
    values a test already wrote, and record each value in the state files of an executed
    producer step, as LibreLane does. ``omit`` drops metrics (a skipped or disabled check)."""
    path = run / "final" / "metrics.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    existing = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
    metrics = {**PASSING_METRICS, **existing, **overrides}
    for key in omit:
        metrics.pop(key, None)
    path.write_text(json.dumps(metrics), encoding="utf-8")
    produced: dict[str, dict] = {}
    for key, value in metrics.items():
        produced.setdefault(producer_step(key), {})[key] = value
    for index, step in enumerate(sorted(produced, key=lambda name: name != STA), start=40):
        directory = run / f"{index}-{step}"
        directory.mkdir(exist_ok=True)
        (directory / "COMMANDS").write_text("tool\n", encoding="utf-8")
        (directory / "state_in.json").write_text(json.dumps({"metrics": {}}), encoding="utf-8")
        (directory / "state_out.json").write_text(
            json.dumps({"metrics": produced[step]}), encoding="utf-8")
        if step == STA:
            # OpenSTA check_setup with no findings, as a constrained design reports it.
            corner = directory / "nom_tt_025C_1v80"
            corner.mkdir(exist_ok=True)
            (corner / "checks.rpt").write_text(
                "check_setup -verbose -unconstrained_endpoints -no_clock\n"
                "======\n┏━━━━┓\n", encoding="utf-8")
