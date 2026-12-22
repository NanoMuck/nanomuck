"""Limits on the curves of a circuit simulation (``analog.checks``, ``layout.postLayout.checks``).

Two questions, after every ngspice run:

* Did the run reach its end? ngspice can stop early, or write 1e+99 for a value it could not
  compute, and still end with exit code 0.
* Is every stated value inside its limits? A point that the run did not reach is a failure.

The curves stay attached to a run that fails here, so a person can look at them.
"""

from __future__ import annotations

import csv
import json
import math
from bisect import bisect_left
from collections.abc import Awaitable, Callable
from pathlib import Path

from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.models import Job, JobArtifact

NOT_A_VALUE = 1e30  # no circuit reaches it; ngspice writes 1e+99 where it found no solution
EDGE = 1e-6  # relative: the last point of a run may be rounded
_SCALE = {
    "f": 1e-15,
    "p": 1e-12,
    "n": 1e-9,
    "u": 1e-6,
    "m": 1e-3,
    "k": 1e3,
    "meg": 1e6,
    "g": 1e9,
    "t": 1e12,
}


def number(text: str) -> float:
    """A SPICE number of the project file ("10.24u"); the schema has checked its form."""
    lower = text.lower()
    for suffix in ("meg", *"fpnumkgt"):
        if lower.endswith(suffix):
            return float(lower.removesuffix(suffix)) * _SCALE[suffix]
    return float(lower)


def impossible(checks: list[dict] | None) -> str | None:
    """The first limit that no circuit can meet, in a sentence."""
    for check in checks or []:
        low, high = check.get("minimum"), check.get("maximum")
        if low is not None and high is not None and low > high:
            return (
                f"No circuit can meet the limit {check['name']}: its minimum {low} is larger "
                f"than its maximum {high}. Correct one of the two numbers."
            )
    return None


def readable(value: float, unit: str) -> str:
    """Four digits and a prefix: 0.0000031 s is written 3.1 us."""
    if value == 0 or not unit:
        return f"{value:.4g} {unit}".strip()
    for prefix, scale in (
        ("G", 1e9),
        ("M", 1e6),
        ("k", 1e3),
        ("", 1.0),
        ("m", 1e-3),
        ("u", 1e-6),
        ("n", 1e-9),
        ("p", 1e-12),
    ):
        if abs(value) >= scale * (1 - 1e-9):
            return f"{value / scale:.4g} {prefix}{unit}"
    return f"{value:.4g} {unit}"


def _axis_unit(kind: str, header: str) -> str:
    return {"transient": "s", "ac": "Hz"}.get(kind) or ("A" if header.endswith("_A") else "V")


def read_curves(curves: Path) -> tuple[list[str], list[list[float]]]:
    with curves.open(encoding="utf-8", newline="") as handle:
        header, *rows = csv.reader(handle)
    return header, [[float(value) for value in row] for row in rows]


def _require_complete(header: list[str], rows: list[list[float]], analysis: dict) -> None:
    kind = analysis["type"]
    unit = _axis_unit(kind, header[0])
    for row in rows:
        for name, value in zip(header[1:], row[1:], strict=True):
            if abs(value) >= NOT_A_VALUE:
                raise SimulationFailed(
                    f"The simulator found no solution: {name} is {value:.0e} at "
                    f"{readable(row[0], unit)}. Look for a floating node or an abrupt source."
                )
    stop = number(analysis["stop"])
    reached = {
        "transient": stop * (1 - EDGE),
        "dc": stop - number(analysis["step"]) * (1 + EDGE) if kind == "dc" else 0,
        "ac": stop * 10 ** (-1 / analysis["points"]) * (1 - EDGE) if kind == "ac" else 0,
    }[kind]
    if rows[-1][0] < reached:
        raise SimulationFailed(
            f"The simulation ended at {readable(rows[-1][0], unit)} of "
            f"{readable(stop, unit)}. Its log says why."
        )


def _at(axis: list[float], values: list[float], point: float) -> float:
    """The value on the straight line between the two neighbouring points."""
    right = min(max(bisect_left(axis, point), 1), len(axis) - 1)
    x0, x1, y0, y1 = axis[right - 1], axis[right], values[right - 1], values[right]
    return y1 if x1 == x0 else y0 + (y1 - y0) * (point - x0) / (x1 - x0)


def curve_statistic(
    axis: list[float], values: list[float], start: float, end: float, statistic: str
) -> float:
    if statistic == "final":
        return values[-1] if end >= axis[-1] else _at(axis, values, end)
    if end <= start:  # a run of one point
        return 0.0 if statistic == "peakToPeak" else _at(axis, values, end)
    inside = [(x, y) for x, y in zip(axis, values, strict=True) if start < x < end]
    points = [(start, _at(axis, values, start)), *inside, (end, _at(axis, values, end))]
    heights = [y for _, y in points]
    if statistic == "mean":  # weighted with time: the simulator's steps are not equal
        area = sum(
            (x1 - x0) * (y0 + y1) / 2
            for (x0, y0), (x1, y1) in zip(points, points[1:], strict=False)
        )
        return area / (end - start)
    return {
        "minimum": min(heights),
        "maximum": max(heights),
        "peakToPeak": max(heights) - min(heights),
    }[statistic]


def measure(check: dict, header: list[str], rows: list[list[float]], kind: str) -> dict:
    """One value of a curve and whether it is inside its limits; ``problem`` says why there is none.

    ``at`` is one point. Else ``statistic`` (the last value if there is none) counts from ``from``
    to ``to``, or over the whole run without them. A limit of the project always says where."""
    unit = _axis_unit(kind, header[0])
    axis = [row[0] for row in rows]
    names = [name.lower() for name in header]
    wanted = check["signal"].lower()
    column = next((names.index(name) for name in (wanted, f"mag({wanted})") if name in names), None)
    value_unit = "" if kind == "ac" else "V" if wanted.startswith("v") else "A"
    result = {
        "name": check["name"],
        "signal": check["signal"],
        "unit": value_unit,
        "value": None,
        "minimum": check.get("minimum"),
        "maximum": check.get("maximum"),
        "passed": False,
    }
    if "at" in check:
        start = end = number(check["at"])
        result["where"] = f"at {readable(start, unit)}"
    else:
        words = {
            "final": "last value",
            "mean": "mean",
            "minimum": "lowest value",
            "maximum": "highest value",
            "peakToPeak": "peak to peak",
        }[check.get("statistic", "final")]
        if "from" in check:
            start, end = number(check["from"]), number(check["to"])
            result["where"] = f"{words} from {readable(start, unit)} to {readable(end, unit)}"
        else:
            start, end = axis[0], axis[-1]
            result["where"] = f"{words} of the whole run"
    tolerance = EDGE * max(abs(axis[0]), abs(axis[-1]))
    if column is None:
        result["problem"] = f"{check['signal']} is not one of the signals of this analysis"
    elif "from" in check and end <= start:
        result["problem"] = "its end is not after its start"
    elif start < axis[0] - tolerance or end > axis[-1] + tolerance:
        result["problem"] = (
            f"outside the run, which goes from {readable(axis[0], unit)} to "
            f"{readable(axis[-1], unit)}"
        )
    else:
        values = [row[column] for row in rows]
        value = (
            _at(axis, values, start)
            if "at" in check
            else curve_statistic(axis, values, start, end, check.get("statistic", "final"))
        )
        result["value"] = value
        result["passed"] = (
            check.get("minimum", -math.inf) <= value <= check.get("maximum", math.inf)
        )
    return result


def _limits(result: dict) -> str:
    low, high, unit = result["minimum"], result["maximum"], result["unit"]
    if low is None:
        return f"at most {readable(high, unit)}"
    if high is None:
        return f"at least {readable(low, unit)}"
    return f"{readable(low, unit)} to {readable(high, unit)}"


async def finish(
    job: Job,
    artifacts: list[JobArtifact],
    curves: Path,
    analysis: dict,
    checks: list[dict] | None,
    run_dir: Path,
    root: Path,
    on_log: Callable[[str], Awaitable[None]],
) -> list[JobArtifact]:
    """The run's results, or ``SimulationFailed``. The results stay attached to the job."""
    job.artifacts = artifacts
    header, rows = read_curves(curves)
    _require_complete(header, rows, analysis)
    kind = analysis["type"]
    results: list[dict] = []
    skipped: list[str] = []
    for check in checks or []:
        wanted = check.get("analysis", "transient")
        if wanted != kind:
            skipped.append(check["name"])
            await on_log(
                f"[nanomuck] Not checked: {check['name']} belongs to the {wanted} "
                f"analysis, this run is {kind}"
            )
            continue
        result = measure(check, header, rows, kind)
        results.append(result)
        said = result.get("problem") or (
            f"{readable(result['value'], result['unit'])}, limits {_limits(result)}"
        )
        await on_log(
            f"[nanomuck] {'PASS' if result['passed'] else 'FAIL'} {result['name']}: "
            f"{result['signal']} {result['where']}: {said}"
        )
    if not results and not skipped:
        return artifacts
    failed = [result for result in results if not result["passed"]]
    report = run_dir / "checks.json"
    report.write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "analysis": kind,
                "curves": curves.name,
                "passed": bool(results) and not failed,
                "checks": results,
                "skipped": skipped,
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    artifacts = [
        *artifacts,
        JobArtifact(
            name="checks.json",
            path=report.relative_to(root).as_posix(),
            mediaType="application/json",
        ),
    ]
    job.artifacts = artifacts
    if failed:
        first = failed[0]
        said = first.get("problem") or (
            f"{readable(first['value'], first['unit'])} is outside {_limits(first)}"
        )
        more = f" {len(failed) - 1} more failed." if len(failed) > 1 else ""
        raise SimulationFailed(
            f"{len(failed)} of {len(results)} checks failed. {first['name']}: "
            f"{said}.{more} Look at the curves and at checks.json."
        )
    return artifacts
