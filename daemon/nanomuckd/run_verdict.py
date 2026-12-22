"""What the report of a finished run says, in one place.

A tool that ended well may still have found something: three warnings, a limit that belongs to
another analysis, a crossing of two clocks. ``verdict`` reads the report beside ``job.json`` once
and answers for the overview, the run list and every window. It imports nothing of the service:
guide, overview and pipeline all use it.

``checked`` is False when the run ended well and nothing was compared with anything: such a run is
finished, not passed.
"""

from __future__ import annotations

import json
from collections.abc import Iterable
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from functools import lru_cache
from pathlib import Path
from typing import Any

MAX_REPORT_BYTES = 2 * 1024 * 1024
MAX_FINDINGS = 50


@dataclass(frozen=True)
class Finding:
    severity: str
    message: str
    file: str | None = None
    line: int | None = None
    code: str | None = None


@dataclass(frozen=True)
class Verdict:
    """``state`` is "passed" or "review"; ``short`` are a few words for a row of a list."""

    state: str
    detail: str
    checked: bool = True
    counts: dict[str, int] | None = None
    findings: tuple[Finding, ...] = ()
    short: str = ""


NO_REPORT = Verdict("passed", "The report of this run is missing, so its result is not known.",
                    checked=False, short="No report")
REPORTS = {"rtl_lint": "rtl-lint.json", "monte_carlo": "monte-carlo.json",
           "simulation": "simulation-report.json",
           **dict.fromkeys(("analog_simulation", "post_layout_simulation", "rc_transient"),
                           "checks.json")}
MODES = ("formal", "equivalence", "cdc", "constraints")


def check_mode(job: dict[str, Any]) -> str | None:
    """Which digital check a run is: its id begins with the name."""
    mode = str(job.get("id") or "").partition("-")[0]
    return mode if job.get("kind") == "digital_verification" and mode in MODES else None


def _time(value: Any) -> float:
    try:
        moment = datetime.fromisoformat(value)
        return (moment if moment.tzinfo else moment.replace(tzinfo=UTC)).timestamp()
    except (TypeError, ValueError, OSError, OverflowError):
        return 0.0


def started(job: dict[str, Any]) -> float:
    return _time(job.get("createdAt"))


def ended(job: dict[str, Any]) -> float:
    return _time(job.get("completedAt")) or started(job)


def current_run(jobs: Iterable[dict[str, Any]], *,
                prefix: str | None = None) -> dict[str, Any] | None:
    """The run that speaks for the project now, out of the full runs of one kind: the one that is
    going on, else the one that ended last with a result, else the newest one that was cancelled.
    A cancelled run proves nothing, so it never hides the result before it.

    A record that a stopped service left behind may still read "running". It counts only until a
    run that began later has ended."""
    jobs = [job for job in jobs if prefix is None or str(job.get("id")).startswith(prefix)]
    going = max((job for job in jobs if job.get("status") in {"queued", "running"}),
                key=started, default=None)
    done = max((job for job in jobs if job.get("status") in {"succeeded", "failed"}),
               key=lambda job: (ended(job), started(job)), default=None)
    if going and not (done and started(done) > started(going)):
        return going
    return done or going or max(
        (job for job in jobs if job.get("status") == "cancelled"), key=started, default=None)


def verdict(job: dict[str, Any], root: Path) -> Verdict | None:
    """The result of a run that succeeded, from its report. None: no report is made for this kind,
    so its status says all there is."""
    kind, mode = str(job.get("kind")), check_mode(job)
    name = f"{mode}-report.json" if mode else REPORTS.get(kind)
    if name is None:
        return None
    path = Path(root) / ".wafersmith" / "runs" / str(job.get("id")) / name
    try:
        found = path.stat()
    except OSError:
        found = None
    if found is None:
        # A simulation without limits writes none, and one from before this report had none.
        return _without_limits() if name == "checks.json" else (
            None if kind == "simulation" else NO_REPORT)
    if found.st_size > MAX_REPORT_BYTES:
        return replace(NO_REPORT, detail="The report of this run is too long to read, so its "
                                         "result is not known.")
    return _judged(mode or kind, str(path), found.st_mtime_ns, found.st_size)


@lru_cache(maxsize=512)
def _judged(kind: str, path: str, _changed: int, _size: int) -> Verdict:
    try:
        report = json.loads(Path(path).read_text(encoding="utf-8"))
        return JUDGES[kind](report)
    except (OSError, ValueError, TypeError, KeyError, AttributeError, RecursionError):
        return replace(NO_REPORT, detail="The report of this run cannot be read, so its result is "
                                         "not known.", short="Report not readable")


def _count(number: int, one: str, many: str = "") -> str:
    return f"{number} {one if number == 1 else many or one + 's'}"


def _lint(report: dict) -> Verdict:
    found = report["diagnostics"]
    frames = report.get("blockFrames") or {}
    beside = (f" {_count(frames['count'], 'remark')} about the empty frame of "
              f"{', '.join(frames.get('blocks') or [])} {'is' if frames['count'] == 1 else 'are'} "
              "not counted." if frames.get("count") else "")
    if not found:
        return Verdict("passed", f"RTL lint passed: no warnings.{beside}", counts={"warnings": 0},
                       short="No warnings")
    findings = [Finding("warning" if item.get("severity") == "warning" else "error",
                        str(item.get("message") or "").strip(), item.get("path"),
                        item.get("line") if type(item.get("line")) is int else None,
                        item.get("code")) for item in found[:MAX_FINDINGS]]
    if (more := len(found) - MAX_FINDINGS) > 0:
        findings.append(Finding("info", f"RTL lint: and {more} more. Open its report."))
    said = _count(len(found), "warning")
    return Verdict("review", f"RTL lint found {said}. "
                   f"{'It stands' if len(found) == 1 else 'They stand'} in Problems.{beside}",
                   counts={"warnings": len(found)}, findings=tuple(findings), short=said)


def _without_limits() -> Verdict:
    return Verdict("passed", "The simulation finished. The project has no limits, so nothing was "
                             "checked.", checked=False, short="Nothing checked")


def _limits(report: dict) -> Verdict:
    checks, skipped = report["checks"], report.get("skipped") or []
    counts = {"limits": len(checks), "passed": sum(bool(item["passed"]) for item in checks),
              "notChecked": len(skipped)}
    if not checks:
        if not skipped:
            return _without_limits()
        return Verdict("passed", "The simulation finished. "
                       + ("Its limit belongs" if len(skipped) == 1 else
                          f"Its {len(skipped)} limits belong")
                       + " to another kind of analysis, so nothing was checked.",
                       checked=False, counts=counts, short="Nothing checked")
    good = f"{counts['passed']} of {_count(len(checks), 'limit')} passed"
    others = "" if not skipped else (
        f" {_count(len(skipped), 'limit')} {'belongs' if len(skipped) == 1 else 'belong'} to "
        f"another kind of analysis and {'was' if len(skipped) == 1 else 'were'} not checked.")
    return Verdict("passed" if counts["passed"] == len(checks) else "review", f"{good}.{others}",
                   counts=counts, short=good)


def _samples(report: dict) -> Verdict:
    inside, samples = int(report["passed"]), int(report["samples"])
    said = f"{inside} of {_count(samples, 'sample')} inside the limits"
    return Verdict("passed" if inside == samples else "review", f"{said}.",
                   counts={"samples": samples, "passed": inside}, short=said)


def _simulation(report: dict) -> Verdict:
    said = ["RTL simulation passed."]
    if last := str(report.get("lastLine") or "").strip():
        said.append(f"Last line of the test: {last}{'' if last.endswith(('.', '!', '?')) else '.'}")
    said += [str(note) for note in report.get("frames") or []]
    return Verdict("passed", " ".join(said))


def _proof(report: dict, good: str) -> Verdict:
    if report["passed"] is not True:
        return Verdict("review", "The report does not say that the check passed.")
    return Verdict("passed", good + _not_inside(report))


def _not_inside(report: dict) -> str:
    own = report.get("ownBlocks") or []
    return f" {', '.join(own)}: not looked inside." if own else ""


def _crossings(report: dict) -> Verdict:
    """The review reads the structure only: what it found, a person has to look at."""
    released = [item["releaseBits"] for item in report.get("resetSynchronizerCandidates") or []]
    stages = {item[stage] for item in report.get("resetSynchronizerCandidates") or []
              for stage in ("firstStage", "secondStage")}
    resets = {tuple(item["bits"]) for item in report.get("resets") or []
              if item["kind"] == "ARST" and item["cell"] not in stages
              and item["bits"] not in released}
    unknown = set(report.get("unsupportedCells") or []) - set(report.get("ownBlockInstances") or [])
    parts = [(len(report["crossings"]), "crossing", ""), (len(resets), "reset", ""),
             (len(report.get("configurationFindings") or []), "setting", ""),
             (len(unknown), "cell the review cannot read", "cells the review cannot read"),
             (len(report.get("startValues") or []), "start value without a reset",
              "start values without a reset")]
    beside = _not_inside(report)
    counts = {"crossings": parts[0][0], "resets": parts[1][0], "settings": parts[2][0],
              "unknownCells": parts[3][0], "startValues": parts[4][0]}
    named = [_count(*part) for part in parts if part[0]]
    if not named:
        return Verdict("passed", "Clock and reset review: nothing found. It reads the structure "
                       f"and is no proof.{beside}", counts=counts, short="Nothing found")
    said = " and ".join([", ".join(named[:-1]), named[-1]] if len(named) > 1 else named)
    return Verdict("review", f"Clock and reset review: {said} to look at.{beside}", counts=counts,
                   short=f"{said} to look at")


def _draft(report: dict) -> Verdict:
    report.get("scope")  # an answer that is no object is a damaged report
    return Verdict("passed", "A draft of the timing constraints is written. Read it before you use "
                             "it.", checked=False, short="Draft written")


JUDGES = {
    "rtl_lint": _lint, "monte_carlo": _samples, "simulation": _simulation,
    **dict.fromkeys(("analog_simulation", "post_layout_simulation", "rc_transient"), _limits),
    "formal": lambda report: _proof(report, "The formal check passed."),
    "equivalence": lambda report: _proof(report, "Both circuits do the same."),
    "cdc": _crossings, "constraints": _draft,
}
