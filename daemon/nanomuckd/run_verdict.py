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
import re
from collections.abc import Iterable
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from functools import lru_cache
from pathlib import Path
from typing import Any

MAX_REPORT_BYTES = 2 * 1024 * 1024
MAX_FINDINGS = 50


def is_open(check: dict[str, Any]) -> bool:
    """A check of an accepted build that a person has to look at: a review finding, or the seal
    ring or metal fill that a whole chip was built without (other builds have no such checks)."""
    return check.get("status") == "review" or (
        check.get("status") == "not_performed" and not check.get("required")
        and check.get("id") in {"seal_ring", "metal_fill"})


@dataclass(frozen=True)
class Finding:
    severity: str
    message: str
    file: str | None = None
    line: int | None = None
    code: str | None = None
    hint: str | None = None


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
    if kind == "microfabrication":
        return _mask_file(job.get("ruleResults"))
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


RULE_STATES = ("passed", "review", "failed", "notRun")


def rule_results(checks: Iterable[dict[str, Any]]) -> dict[str, int]:
    """The rules of a mask set in numbers, for the record of its export. "review": no finding, but
    the lab has not confirmed the value."""
    checks = list(checks)
    states = ["notRun" if item["status"] == "not_run" else item["status"] for item in checks]
    return {**{state: states.count(state) for state in RULE_STATES},
            "findings": sum(item["count"] for item in checks if item["status"] == "failed")}


def rules_said(results: dict[str, int]) -> str:
    passed, review, failed, not_run = (results[state] for state in RULE_STATES)
    if not (total := passed + review + failed + not_run):
        return "No rules were checked: this mask set has none."
    if passed == total:
        return f"All {total} rules passed." if total > 1 else "The rule passed."
    said = []
    if failed:
        said.append(f"{_count(failed, 'rule')} failed with "
                    f"{_count(results['findings'], 'finding')}.")
    if not_run:
        said.append(f"{_count(not_run, 'rule was', 'rules were')} not checked.")
    if review:
        said.append(f"{_count(review, 'rule has', 'rules have')} no finding, but the lab has not "
                    f"confirmed {'its value' if review == 1 else 'their values'}.")
    if passed:
        said.append(f"{_count(passed, 'rule')} passed.")
    return " ".join(said)


def _mask_file(results: Any) -> Verdict | None:
    """The export of a mask set. Its record holds the numbers; the other exports have none."""
    counts = results if isinstance(results, dict) else {}
    if any(type(counts.get(key)) is not int or counts[key] < 0
           for key in (*RULE_STATES, "findings")):
        return None
    checked = counts["passed"] + counts["review"] + counts["failed"] > 0
    short = (f"{_count(counts['failed'], 'rule')} failed" if counts["failed"] else
             "Nothing checked" if not checked else
             "No rule failed" if counts["review"] or counts["notRun"] else "Rules passed")
    return Verdict("review", f"The mask file is written and read back. {rules_said(counts)} "
                             "Not approved for fabrication.", checked=checked, short=short)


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


INPUT_CLOCKS = "Project settings, Digital verification, cdc, inputDomains"


def _open_resets(report: dict) -> list[dict]:
    """The asynchronous resets that no pair of registers brings to the clock, each once."""
    released = [item["releaseBits"] for item in report.get("resetSynchronizerCandidates") or []]
    stages = {item[stage] for item in report.get("resetSynchronizerCandidates") or []
              for stage in ("firstStage", "secondStage")}
    found: dict[tuple, dict] = {}
    for item in report.get("resets") or []:
        if (item["kind"] == "ARST" and item["cell"] not in stages
                and item["bits"] not in released):
            found.setdefault(tuple(item["bits"]), item)
    return list(found.values())


def _unknown_cells(report: dict) -> list[str]:
    return sorted(set(report.get("unsupportedCells") or [])
                  - set(report.get("ownBlockInstances") or []))


def _source(place: Any) -> tuple[str | None, int | None]:
    """File and line of a place as Yosys writes it: src/a.sv:12.3-14.6"""
    found = re.match(r"([^|]+?):(\d+)", place) if isinstance(place, str) else None
    return (found[1], int(found[2])) if found else (None, None)


def _some(names: list[str]) -> str:
    return ", ".join(names[:5]) + (f" and {len(names) - 5} more" if len(names) > 5 else "")


def _review_points(report: dict) -> list[Finding]:
    """What the clock and reset review found, one sentence and one thing to do for each point.
    "info" is a remark that does not count: a review of nearly every design has it."""
    points = []
    for item in report["crossings"]:
        file, line = _source(item.get("source"))
        come = " and ".join(item.get("from") or [])
        said = (f"{item['signal']} works with the clock {item['clock']} and takes a value "
                f"{come}." if item.get("signal") and item.get("clock") and come else
                "A signal goes from one clock to another"
                + (f", at the register {item['cell']}." if item.get("cell") else "."))
        points.append(Finding(
            "warning", said, file, line, "crossing",
            "Two registers in a row take it over. Check that it is one single bit, not a part of "
            "a number." if item.get("synchronizerCandidate") else
            "Take one bit over with two registers in a row, several bits with a handshake or a "
            "FIFO."))
    for item in _open_resets(report):
        file, line = _source(item.get("source"))
        points.append(Finding(
            "warning", f"The reset {item['reset']} ends at any time, not in step with the clock."
            if item.get("reset") else
            f"The reset of the register {item['cell']} ends at any time, not in step with the "
            "clock.", file, line, "reset",
            "Bring its end to the clock with two registers in a row, or make sure that the clock "
            "stands still while it ends."))
    for text in report.get("configurationFindings") or []:
        unknown = re.fullmatch(r"Unknown clock domain (\S+) for (\S+)", text)
        wrong = re.fullmatch(r"Domain declaration is not an input: (\S+)", text)
        points.append(Finding(
            "warning", f"The settings give {unknown[2]} the clock {unknown[1]}, which is no input "
            "of the design." if unknown else f"The settings give {wrong[1]} a clock, and it is no "
            "input of the design." if wrong else text, code="setting",
            hint=f"Correct it in {INPUT_CLOCKS}."))
    points += [Finding("warning", f"The review cannot read {name}, so nothing is known about the "
                       "clocks in it.", code="cell",
                       hint="Check by hand which clock its signals belong to.")
               for name in _unknown_cells(report)]
    points += [Finding("warning", f"{item['register']} has a start value and no "
                       f"{'sure reset' if item.get('maybe') else 'reset'}. A chip does not load "
                       "start values.", item.get("file"), item.get("line"),
                       "start-value", "Set the value in the reset.")
               for item in report.get("startValues") or []]
    resets = {item.get("reset") for item in report.get("resets") or []}
    if inputs := [name for name in report.get("unclassifiedInputs") or [] if name not in resets]:
        points.append(Finding(
            "info", f"No clock is named for {_count(len(inputs), 'input')}: {_some(inputs)}. The "
            f"review cannot say if {'it changes' if len(inputs) == 1 else 'they change'} in step "
            "with the clock.", code="input",
            hint=f"Name it in {INPUT_CLOCKS}: the clock port, or async for a button or a "
                 "switch."))
    return points


def _draft_points(report: dict) -> list[Finding]:
    """What the draft of the timing constraints leaves out."""
    asic = "Project settings, Digital ASIC build"
    known = {"No clock configured in asic.clock":
             ("No clock is set, so the draft has none.", f"Set it in {asic}."),
             "Configured clock is not a top-level input":
             ("The clock in the settings is no input of the top module, so the draft has none.",
              f"Correct its name in {asic}."),
             "Clock port needs manual Tcl quoting; no SDC generated":
             ("The name of the clock has special characters, so the draft has no clock.",
              "Write its create_clock line by hand.")}
    points, open_ports = [], []
    for text in report.get("findings") or []:
        if text in known:
            points.append(Finding("warning", known[text][0], code="clock", hint=known[text][1]))
        elif text.startswith("Cannot constrain unknown, bidirectional or clock port: "):
            points.append(Finding(
                "warning", f"The delay for {text.rpartition(': ')[2]} is left out: it is no plain "
                "input or output of the design.", code="delay",
                hint="Correct it in Project settings, Digital verification, constraints, "
                     "ioDelays."))
        elif text.startswith("No delay budget declared for "):
            open_ports.append(text.removeprefix("No delay budget declared for "))
    if open_ports:
        points.append(Finding(
            "info", f"No delay is set for {_count(len(open_ports), 'pin')}: {_some(open_ports)}.",
            code="delay", hint="Say in Project settings, Digital verification, constraints, "
            "ioDelays how much time the parts around the chip need, or write it into the draft."))
    return points


def _cut(points: list[Finding], name: str) -> list[Finding]:
    if (more := len(points) - MAX_FINDINGS) <= 0:
        return points
    return [*points[:MAX_FINDINGS], Finding("info", f"{name}: and {more} more. Open its report.")]


def report_items(mode: str, report: dict) -> list[dict[str, Any]]:
    """The points of a review or a draft as its window lists them, for the report of the run."""
    points, name = ((_review_points(report), "Clock and reset review") if mode == "cdc"
                    else (_draft_points(report), "Draft constraints"))
    return [{"severity": item.severity, "text": item.message, "file": item.file,
             "line": item.line, "todo": item.hint} for item in _cut(points, name)]


def _crossings(report: dict) -> Verdict:
    """The review reads the structure only: what it found, a person has to look at."""
    parts = [(len(report["crossings"]), "crossing", ""), (len(_open_resets(report)), "reset", ""),
             (len(report.get("configurationFindings") or []), "setting", ""),
             (len(_unknown_cells(report)), "cell the review cannot read",
              "cells the review cannot read"),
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
    points = [item for item in _review_points(report) if item.severity == "warning"]
    if not isinstance(report.get("items"), list):  # it names cells of the netlist, not signals
        points = [Finding("warning", f"Clock and reset review: {said} to look at. This run is "
                          "from an earlier version.", code="review",
                          hint="Run it again to see where.")]
    return Verdict("review", f"Clock and reset review: {said} to look at.{beside}", counts=counts,
                   findings=tuple(_cut(points, "Clock and reset review")),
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
