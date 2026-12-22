"""Read measurements that tools actually wrote; never synthesize missing values."""

from __future__ import annotations

import csv
import json
import math
from pathlib import Path
from typing import Any

from nanomuckd.adapters.waveform_checks import curve_statistic
from nanomuckd.build_evidence import timed_slack
from nanomuckd.experiments.models import AnalogMeasurementSpec, Evidence, Measurement
from nanomuckd.models import Job

# (id, label, unit, LibreLane metric key, scale, note)
ASIC_METRICS: tuple[tuple[str, str, str, str, float, str | None], ...] = (
    ("setup_wns", "Setup worst slack", "ns", "timing__setup__ws", 1,
     "Worst over the flow's STA corners; negative means a violation."),
    ("setup_tns", "Setup total negative slack", "ns", "timing__setup__tns", 1, None),
    ("hold_wns", "Hold worst slack", "ns", "timing__hold__ws", 1,
     "Worst over the flow's STA corners; negative means a violation."),
    ("stdcell_area", "Standard-cell area", "µm²", "design__instance__area__stdcell", 1,
     "Excludes fill/tap/decap instances."),
    ("core_area", "Core area", "µm²", "design__core__area", 1, None),
    ("stdcell_count", "Standard cells", "count", "design__instance__count__stdcell", 1,
     "Excludes fill/tap/decap instances."),
    ("utilization", "Placed utilization", "%", "design__instance__utilization", 100,
     "Converted from the flow's fraction."),
    ("wirelength", "Routed wirelength", "µm", "route__wirelength", 1, None),
    ("route_drc", "Routing DRC errors", "count", "route__drc_errors", 1, None),
    ("magic_drc", "Magic DRC errors", "count", "magic__drc_error__count", 1, None),
    ("klayout_drc", "KLayout DRC errors", "count", "klayout__drc_error__count", 1, None),
    ("lvs_errors", "LVS errors", "count", "design__lvs_error__count", 1, None),
    ("antenna", "Antenna violations", "count", "route__antenna_violation__count", 1, None),
    ("max_slew", "Max-slew violations", "count", "design__max_slew_violation__count", 1,
     "Electrical-rule count over the flow's corners; not included in the Timing column."),
    ("max_cap", "Max-cap violations", "count", "design__max_cap_violation__count", 1,
     "Electrical-rule count over the flow's corners; not included in the Timing column."),
    ("power_total", "Total power", "W", "power__total", 1,
     "OpenROAD estimate with default switching activity; not a power signoff."),
)

KEY_ARTIFACT_SUFFIXES = (".gds", ".odb", ".nl.v", ".lef", "metrics.json", ".rpt", ".png",
                         "waveforms.csv", "phase.csv")


UNTIMED = "No path was timed in this build."


def _number(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def asic_metrics_path(root: Path, job: Job) -> Path | None:
    for artifact in job.artifacts:
        if artifact.name == "metrics.json" and artifact.path.endswith("final/metrics.json"):
            path = root / artifact.path
            return path if path.is_file() else None
    return None


def asic_measurements(root: Path, job: Job) -> list[Measurement]:
    path = asic_metrics_path(root, job)
    raw: dict[str, Any] = {}
    unavailable_note = "LibreLane did not write final/metrics.json for this run."
    if path is not None:
        try:
            loaded = json.loads(path.read_text(encoding="utf-8"))
            raw = loaded if isinstance(loaded, dict) else {}
        except (OSError, ValueError):
            unavailable_note = "final/metrics.json could not be parsed."
    relative = path.relative_to(root).as_posix() if path else None
    result = []
    for metric_id, label, unit, key, scale, note in ASIC_METRICS:
        value = _number(raw.get(key)) if raw else None
        # With no timed path the worst slack has no end and the total is an empty sum.
        slack = raw.get(key.replace("__tns", "__ws")) if key.startswith("timing__") else None
        untimed = isinstance(slack, int | float) and timed_slack(slack) is None
        value = None if value is None or untimed else value * scale
        if untimed:
            measurement_note = UNTIMED
        elif raw and value is None:
            measurement_note = f"Key {key} was not reported by this LibreLane run."
        elif not raw:
            measurement_note = unavailable_note
        else:
            measurement_note = note
        result.append(Measurement(
            id=metric_id,
            label=label,
            unit=unit,
            value=value,
            origin=f"LibreLane {relative or 'final/metrics.json'} · {key}",
            note=measurement_note,
        ))
    return result


def _value(measurements: list[Measurement], metric_id: str) -> float | None:
    return next((m.value for m in measurements if m.id == metric_id), None)


def artifact_names(job: Job | None) -> list[str]:
    """Distinct key outputs; per-corner STA reports are counted, not listed."""
    if job is None:
        return []
    names: list[str] = []
    reports = 0
    for artifact in job.artifacts:
        if artifact.name.endswith(".rpt"):
            reports += 1
        elif artifact.name.endswith(KEY_ARTIFACT_SUFFIXES) and artifact.name not in names:
            names.append(artifact.name)
    if reports:
        names.append(f"{reports} timing report{'s' if reports != 1 else ''}")
    return names


def process_state(status: str, job: Job | None, workflow: str) -> tuple[str, str]:
    if status == "succeeded":
        if workflow == "asic":
            return "yes", "LibreLane exited with code 0 and a final GDS file was confirmed."
        return "yes", "ngspice exited with code 0 and exported numeric waveform data."
    if status == "interrupted":
        return "unknown", "The owning daemon stopped before the outcome was recorded."
    if status == "cancelled":
        return "no", "Cancelled before completion."
    if status == "pending":
        return "unknown", "Not run yet."
    return "no", (job.error if job and job.error else "The run did not complete.")


def asic_evidence(status: str, job: Job | None, measurements: list[Measurement]) -> Evidence:
    completed, detail = process_state(status, job, "asic")
    setup, hold, tns = (_value(measurements, key) for key in ("setup_wns", "hold_wns", "setup_tns"))
    untimed = " and ".join(kind for kind in ("setup", "hold") for item in measurements
                           if item.id == f"{kind}_wns" and item.note == UNTIMED)
    if setup is None or hold is None:
        timing, timing_detail = "unavailable", (
            f"No path was timed for {untimed}, so its timing is not known. Most often the clock "
            "reaches no register." if untimed else "Setup and hold slack were not both reported.")
    elif setup < 0 or hold < 0 or (tns is not None and tns < 0):
        timing = "violated"
        timing_detail = f"Setup WNS {setup:.4g} ns, hold WNS {hold:.4g} ns — negative slack."
    else:
        timing = "met"
        timing_detail = (
            f"Setup WNS {setup:.4g} ns, hold WNS {hold:.4g} ns at the flow's reported STA "
            "corners against CLOCK_PERIOD/SDC. Not a full PVT or signoff timing claim."
        )
    checks = {key: _value(measurements, key)
              for key in ("route_drc", "magic_drc", "klayout_drc", "lvs_errors")}
    reported = {key: value for key, value in checks.items() if value is not None}
    if not reported:
        verification, verification_detail = "unavailable", "No DRC/LVS counts were reported."
    else:
        summary = ", ".join(f"{key} {int(value)}" for key, value in reported.items())
        missing = [key for key, value in checks.items() if value is None]
        suffix = f"; not reported: {', '.join(missing)}" if missing else ""
        verification = ("violations_reported" if any(v > 0 for v in reported.values())
                        else "clean_reported")
        verification_detail = (
            f"Flow-reported counts ({summary}{suffix}). These are LibreLane checks with the "
            "installed PDK decks, not foundry-qualified signoff."
        )
    return Evidence(
        processCompleted=completed,  # type: ignore[arg-type]
        processDetail=detail,
        artifactsGenerated=artifact_names(job),
        timing=timing,  # type: ignore[arg-type]
        timingDetail=timing_detail,
        verification=verification,  # type: ignore[arg-type]
        verificationDetail=verification_detail,
    )


def analog_column(signal: str, analysis_type: str) -> str:
    return f"mag({signal})" if analysis_type == "ac" else signal


def analog_unit(signal: str, analysis_type: str) -> str:
    if analysis_type == "ac":
        return "V/V" if signal[0].lower() == "v" else "A/V"
    return "V" if signal[0].lower() == "v" else "A"


def analog_measurements(
    root: Path, job: Job | None, specs: list[AnalogMeasurementSpec], analysis_type: str
) -> list[Measurement]:
    waveform = next((a for a in job.artifacts if a.name == "waveforms.csv"), None) if job else None
    rows: list[dict[str, str]] = []
    load_note = "No waveforms.csv was exported by this run."
    if waveform is not None:
        try:
            with (root / waveform.path).open(encoding="utf-8") as handle:
                rows = list(csv.DictReader(handle))
        except OSError:
            load_note = "waveforms.csv could not be read."
    result = []
    for spec in specs:
        column = analog_column(spec.signal, analysis_type)
        value: float | None = None
        note = load_note if not rows else None
        if rows and column not in rows[0]:
            note = f"Column {column} was not exported; add the signal to analog.analysis.signals."
        elif rows:
            first = next(iter(rows[0]))
            points = [(x, y) for row in rows if (x := _number(row.get(first))) is not None
                      and (y := _number(row.get(column))) is not None]
            if points:
                axis, values = (list(part) for part in zip(*points, strict=True))
                value = curve_statistic(axis, values, axis[0], axis[-1], spec.statistic)
            else:
                note = f"Column {column} contained no finite samples."
        if analysis_type == "ac" and value is not None:
            note = "AC magnitude with a 1 V AC stimulus on the swept source."
        result.append(Measurement(
            id=spec.name,
            label=f"{spec.statistic} {column}",
            unit=analog_unit(spec.signal, analysis_type),
            value=value,
            origin=(
                f"ngspice {waveform.path if waveform else 'waveforms.csv'} · column {column} · "
                f"{spec.statistic} over exported samples"
            ),
            note=note,
        ))
    return result


def analog_evidence(status: str, job: Job | None) -> Evidence:
    completed, detail = process_state(status, job, "analog")
    return Evidence(
        processCompleted=completed,  # type: ignore[arg-type]
        processDetail=detail,
        artifactsGenerated=artifact_names(job),
        timing="not_applicable",
        timingDetail="Digital timing does not apply to an ngspice analysis.",
        verification="not_applicable",
        verificationDetail="A SPICE run is not layout verification; run DRC/LVS separately.",
    )
