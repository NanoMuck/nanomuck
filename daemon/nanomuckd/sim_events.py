"""The first failure of a simulation job, read from its log (docs/WAVEFORM_V2.md INT-05, 5.11; W7).

``GET /api/v1/jobs/{job_id}/sim-events`` answers what the simulator itself reported first::

    {"time": {"value": "1230", "unit": "ps", "source": "banner"}, "message": "$stop called",
     "aborted": true, "source": {"path": "tb/counter_tb.sv", "line": 44}}

or ``{"failure": null}`` when the log names no failure. The viewer reads this answer in
``app/src/wave/integration/failure.ts``.

A failure is a ``$fatal``, ``$error`` or failed assertion reported by Icarus Verilog (``FATAL:`` or
``ERROR:`` with a source file and a line) or by Verilator (``%Fatal:`` or ``%Error:`` with a source
file and a line), a ``$stop``, or Verilator's ``Aborting...``. A testbench line that only says
"fail" is not one, and neither is a compile error or a ``$finish``.

A time is never guessed: ``time`` is ``null`` unless the log states a number *with its unit*.

* ``banner``: Icarus ``$stop called at 1230 (1ps)`` (or such a banner directly behind a failure
  whose ``Time:`` line has the same number, so it is the same instant), a ``Time:`` line that prints
  a unit, or Verilator's ``[1.230 ns]`` prefix, which has a unit only after ``$timeformat``. A bare
  ``[1230]`` or ``Time: 1230`` is in an unstated unit and gives no time.
* ``message``: exactly one time in the failure message that is introduced as the time of the event
  (``at 1230 ns``, ``@1230ns``, ``t=1230 ns``, a leading ``1230 ns:``). A duration, a deadline,
  the time of something earlier (``last sample at``, ``released at``), a capital ``T=`` (a period)
  or two different times give no time.

The unit is passed on as printed (the viewer converts it to the trace's unit). ``aborted`` is true
when the log shows that the run stopped early (``$fatal``, ``$stop``, ``Aborting...``): without a
time the viewer then says ``Run stopped at`` with the last time of the trace. Simulator banners name
no signals, so the optional ``signals`` field is not produced.

The message formats are written from knowledge of Icarus 12.0 and Verilator 5.020 output; no
recorded run backs them yet (docs/evidence/wave-w7-2026-11-29.md).
"""

from __future__ import annotations

import re
from collections.abc import Callable, Iterable, Iterator
from dataclasses import asdict, dataclass
from decimal import Decimal
from itertools import chain
from pathlib import Path, PureWindowsPath

from fastapi import APIRouter

from nanomuckd.models import Job
from nanomuckd.projects import ProjectError, ProjectService

SIMULATION_KINDS = frozenset({"simulation", "digital_verification"})  # as the viewer asks
LOG_LINES_KEPT = 5000  # jobs/manager.py keeps only the last 5000 lines of a job's log
ARTIFACT_BYTES = 16 * 1024 * 1024
LINE_CHARS = 2000
MESSAGE_CHARS = 300  # the viewer cuts at 400, which leaves room for the note below
CUT_NOTE = " (the kept log starts late: an earlier failure may be missing)"

_NUMBER = r"\d{1,30}(?:\.\d{1,18})?"  # the numbers the viewer accepts
_UNIT = r"(?:fs|ps|ns|us|\u00b5s|\u03bcs|ms|s)"
_FILE = r"(?:[A-Za-z]:)?[^:]*\.[A-Za-z0-9]{1,8}"  # a source file, so "ERROR: x: 3:" is not one

_ESCAPES = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")
_CONTROLS = re.compile(r"[\x00-\x08\x0a-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]")
# "%Error: x.sv:12:5: ..." is a compile error: a run-time report has no column after the line.
_VERILATOR = re.compile(
    rf"^(?:\[\s*(?P<value>{_NUMBER})\s*(?P<unit>{_UNIT})?\s*\]\s*)?"
    rf"%(?P<severity>Error|Fatal): (?P<file>{_FILE}):(?P<line>\d{{1,9}}): (?P<text>.*)$")
_ASSERTION = re.compile(r"^Assertion failed in (?:[^:\s]|::)+(?::\s+(?P<detail>.*))?$")
_ICARUS = re.compile(
    rf"^(?P<severity>FATAL|ERROR): (?P<file>{_FILE}):(?P<line>\d{{1,9}}):(?: (?P<text>.*))?$")
_CALLED = re.compile(
    rf"^(?P<file>{_FILE}):(?P<line>\d{{1,9}}): \$(?P<task>stop|finish) called at "
    rf"(?P<ticks>\d{{1,20}})(?:\s*\(\s*(?P<scale>100|10|1)\s*(?P<unit>{_UNIT})\s*\))?")
_TIME_LINE = re.compile(
    rf"^\s*Time:\s*(?P<value>{_NUMBER})(?:\s*(?P<unit>{_UNIT})(?![A-Za-z0-9_]))?"
    rf"(?:\s*\(\s*(?P<scale>100|10|1)\s*(?P<scaled>{_UNIT})\s*\))?(?:\s+Scope:.*)?\s*$")
_MESSAGE_TIME = re.compile(
    r"(?:(?<![\w.$])(?i:at(?:\s+(?:sim(?:ulation)?\s+)?time\b|\s+t(?=\s*=))?)"  # at [time] 5 ns
    r"|(?<![\w.@])@(?:\s*(?i:time\b|t(?=\s*=)))?"  # @5ns
    r"|(?:^|(?<=[(\[,;]))\s*(?:(?i:\$?time)|t)(?=\s*[=:])"  # (t=5 ns), "..., time: 5 ns"; not T=
    r"|(?<![\w$])(?i:sim(?:ulation)?\s+time))"  # simulation time 5 ns
    r"\s*[=:]?\s*"
    rf"(?P<value>{_NUMBER})\s*(?P<unit>{_UNIT})(?![A-Za-z0-9_])"
    r"(?!\s+(?i:after|before|from|past|into|since|per|later|earlier|intervals?|periods?|window"
    r"|clock)\b)")
_LEADING_TIME = re.compile(
    rf"^\[?\s*(?P<value>{_NUMBER})\s*(?P<unit>{_UNIT})\s*(?:\]|:(?!\w))")
# "expected ack at 5 ns" names a deadline and "last sample at 5 ns" an earlier instant;
# "expected 5, got 4 at 5 ns" and "first mismatch at 5 ns" name the failure itself.
_NOT_THE_EVENT = re.compile(
    r"(?i)\b(?:expect\w*|due|should|deadline|scheduled|until|last|previous\w*|prior|earlier|since"
    r"|started|released)(?:\s+[a-z_]+){0,2}\s*[:,]?\s*$")


@dataclass(frozen=True)
class SimTime:
    value: str
    unit: str
    source: str  # "banner" or "message"


@dataclass(frozen=True)
class Failure:
    message: str
    time: SimTime | None = None
    aborted: bool = False
    locations: tuple[tuple[str, int], ...] = ()  # (file as printed, line), the best name first


@dataclass(frozen=True)
class _Report:
    """One line in which a simulator reports a failure."""

    message: str
    file: str | None = None
    line: int = 0
    aborts: bool = False
    time: SimTime | None = None


def _unit(printed: str) -> str:
    return "us" if printed in ("\u00b5s", "\u03bcs") else printed


def _name(path: str) -> str:
    return re.split(r"[\\/]", path)[-1]


def _banner_time(found: re.Match[str]) -> SimTime | None:
    """``called at 123 (10ns)`` is 1230 ns; without the precision in brackets there is no time."""
    if not found["unit"]:
        return None
    return SimTime(str(int(found["ticks"]) * int(found["scale"])), _unit(found["unit"]), "banner")


def _report(row: str) -> _Report | None:
    if row.strip() == "Aborting...":
        return _Report("Aborting...", aborts=True)
    if found := _VERILATOR.match(row):
        text = found["text"].strip()
        assertion = _ASSERTION.match(text)
        time = (SimTime(found["value"], _unit(found["unit"]), "banner")
                if found["unit"] else None)
        return _Report((assertion and assertion["detail"]) or text, found["file"],
                       int(found["line"]),
                       found["severity"] == "Fatal" or text == "Verilog $stop", time)
    if found := _ICARUS.match(row):
        severity = found["severity"]
        text = (found["text"] or "").strip()
        return _Report(text or f"{severity}: {found['file']}:{found['line']}", found["file"],
                       int(found["line"]), severity == "FATAL")
    if (found := _CALLED.match(row)) and found["task"] == "stop":
        return _Report("$stop called", found["file"], int(found["line"]), True, _banner_time(found))
    return None


def _following_time(rows: list[str], start: int) -> SimTime | None:
    """The time a ``Time:`` line under the report at ``start``, or the banner behind it, states."""
    for index in range(start + 1, min(start + 9, len(rows))):
        if _report(rows[index]) or _CALLED.match(rows[index]):
            return None  # the next event: its time is not this failure's
        found = _TIME_LINE.match(rows[index])
        if not found or (index > start + 1 and "Scope:" not in rows[index]):
            continue  # further down only the simulator's own form counts, not a printed "Time:"
        if found["unit"]:
            return SimTime(found["value"], _unit(found["unit"]), "banner")
        if found["scaled"]:
            value = Decimal(found["value"]) * int(found["scale"])
            return SimTime(format(value, "f"), _unit(found["scaled"]), "banner")
        behind = next((row for row in rows[index + 1:index + 4] if row.strip()), "")
        banner = _CALLED.match(behind)
        if banner and banner["ticks"] == found["value"]:  # the same instant, now with its unit
            return _banner_time(banner)
        return None
    return None


def _message_time(message: str) -> SimTime | None:
    """The one time the failure message gives for the event, or ``None``."""
    matches = [found for found in _MESSAGE_TIME.finditer(message)
               if not _NOT_THE_EVENT.search(message[max(0, found.start() - 24):found.start()])]
    if leading := _LEADING_TIME.match(message):
        matches.append(leading)
    times = {(Decimal(found["value"]), _unit(found["unit"])): found["value"] for found in matches}
    if len(times) != 1:
        return None
    ((_, unit), value), = times.items()
    return SimTime(value, unit, "message")


def _locations(rows: list[str], start: int, report: _Report) -> tuple[tuple[str, int], ...]:
    if report.file is None:
        return ()
    found = [(report.file, report.line)]
    # Verilator's assertion line carries the file name only; its "Verilog $stop" line has the path.
    for row in rows[start + 1:start + 11]:
        other = _report(row)
        if (other and other.message == "Verilog $stop" and other.file and other.line == report.line
                and other.file != report.file and _name(other.file) == _name(report.file)):
            found.insert(0, (other.file, other.line))
            break
    return tuple(found)


def first_failure(lines: Iterable[str]) -> Failure | None:
    """The first failure a simulator reports in these log lines, or ``None``."""
    rows = [_CONTROLS.sub("", _ESCAPES.sub("", row[:LINE_CHARS])).rstrip()
            for entry in lines for row in entry.splitlines()]
    for index, row in enumerate(rows):
        report = _report(row)
        if report is None:
            continue
        # A bare "Aborting..." names no place, so no "Time:" line can be said to be its own.
        below = _following_time(rows, index) if report.file else None
        time = report.time or below or _message_time(report.message)
        aborted = report.aborts or any(
            later is not None and later.aborts for later in map(_report, rows[index + 1:]))
        return Failure(report.message, time, aborted, _locations(rows, index, report))
    return None


def _artifact_logs(job: Job, projects: ProjectService) -> Iterator[list[str]]:
    """The job's ``.log`` outputs, behind the same project-root check as the artifact route."""
    for artifact in job.artifacts:
        if not artifact.path.lower().endswith(".log"):
            continue
        try:
            target = projects._inside_root(job.projectRoot, artifact.path)  # noqa: SLF001
            if not target.is_file():
                continue
            with target.open("rb") as stream:
                data = stream.read(ARTIFACT_BYTES)
        except (ProjectError, OSError, ValueError):
            continue  # outside the project or unreadable: never read
        yield data.decode("utf-8", errors="replace").splitlines()


def job_failure(job: Job, projects: ProjectService) -> tuple[Failure | None, bool]:
    """The first failure in the job's log, and whether it comes from a log that lost its start."""
    kept = list(job.logs)  # a snapshot: a running job appends while this reads
    cut = len(kept) >= LOG_LINES_KEPT
    files = _artifact_logs(job, projects)
    # A complete log file wins over a kept log that lost its first lines.
    for lines in (chain(files, [kept]) if cut else chain([kept], files)):
        if failure := first_failure(lines):
            return failure, cut and lines is kept
    return None, False


def project_file(job: Job, projects: ProjectService, printed: str) -> str | None:
    """The project-relative path of a file the simulator named: only a file inside the project."""
    candidate = printed
    if _name(printed) == printed:  # a bare name: the one input of this run with that name
        inputs = [path for path in job.inputFingerprint if _name(path) == printed]
        if len(inputs) > 1:
            return None
        candidate = inputs[0] if inputs else printed
    if PureWindowsPath(candidate).anchor:
        return None  # absolute (either platform's form): not a name inside the project
    try:
        target = projects._inside_root(job.projectRoot, candidate)  # noqa: SLF001
        if not target.is_file():
            return None
        return target.relative_to(Path(job.projectRoot).expanduser().resolve()).as_posix()
    except (ProjectError, OSError, ValueError):
        return None


def sim_event(job: Job, projects: ProjectService) -> dict:
    """The route's answer for one job (see the module description)."""
    if job.kind not in SIMULATION_KINDS:
        return {"failure": None}
    failure, cut = job_failure(job, projects)
    if failure is None:
        return {"failure": None}
    answer: dict = {
        "time": asdict(failure.time) if failure.time else None,
        "message": failure.message[:MESSAGE_CHARS] + (CUT_NOTE if cut else ""),
    }
    if failure.aborted:
        answer["aborted"] = True
    for printed, line in failure.locations:
        if path := project_file(job, projects, printed):
            answer["source"] = {"path": path, "line": line}
            break
    if cut:
        answer["truncated"] = True
    return answer


def build_router(job_lookup: Callable[[str], Job], projects: ProjectService) -> APIRouter:
    """``job_lookup`` is the artifact route's job lookup; it raises 404 for an unknown id."""
    router = APIRouter()

    @router.get("/api/v1/jobs/{job_id}/sim-events")
    def get_sim_events(job_id: str) -> dict:
        """The first failure the simulator reported in a job's log, or ``{"failure": null}``."""
        return sim_event(job_lookup(job_id), projects)

    return router
