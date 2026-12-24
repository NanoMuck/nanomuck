"""Open evidence: from one finding of a saved ASIC build to the report that shows it.

Everything here reads files the build already wrote (``job.json``, LibreLane's ``flow.log``, the
step directories, the constraints staged for the run). It starts no tool, no job and no thread of
work, and it writes nothing: asking again, after a restart or a year later, gives the same answer.

A line of a report is named only when the tool's own output names it:

* ``slack-line``: the ``slack (VIOLATED)`` line of an STA report whose value equals the slack the
  STA step recorded for that corner (the run's own ``state_out.json``), or
* ``log-message``: the line of ``flow.log`` where LibreLane quotes the finding, under its
  ``Running '<step>'`` line, or
* the line in which the tool of a step that did not finish says its error
  (``failures.flow_reason``).

Any other report is returned with confidence ``none``: the caller opens it at the top and says so.
Every path comes from a directory listing of the run, never from the request, stays inside the
run's own directory, and is refused when a link is on the way.
"""

from __future__ import annotations

import re
import stat
from collections.abc import Collection
from dataclasses import dataclass
from fnmatch import fnmatch
from pathlib import Path
from typing import Any

from nanomuckd import pipeline, repair_advice
from nanomuckd.build_evidence import (
    SPECS,
    _corners,
    _latest_step,
    _read_json,
    step_performed,
)
from nanomuckd.failures import Reason, flow_reason
from nanomuckd.flow_steps import STEP_DIR, media_type, run_directory
from nanomuckd.models import BuildCheck, Job

SCHEMA_VERSION = 1
MAX_SCAN_BYTES = 8 * 1024 * 1024  # the most of one report that is searched for a line
MAX_MESSAGE_LINES = 40
MAX_MESSAGE_CHARS = 1200
MAX_SDC_BYTES = 256 * 1024
MAX_FINDINGS = 40
MAX_LOGS = 5  # of one step that are searched for the error that stopped it

STAGE_LABELS = {stage_id: label for stage_id, label, _ in pipeline.STAGES}
# The step (a suffix of its directory name) whose output a build check judges.
PRODUCERS = {spec.id: spec.step for spec in SPECS} | {
    "setup": "openroad-stapostpnr", "hold": "openroad-stapostpnr",
    "constraints": "openroad-stapostpnr", "ir_drop": "openroad-irdropreport",
}
CHECK_LABELS = {spec.id: spec.label for spec in SPECS} | {
    "setup": "Setup timing", "hold": "Hold timing",
    "constraints": "Timing constraints", "ir_drop": "Static IR drop",
}
# The STA report that shows each kind of timing violation, one directory per corner.
TIMING_REPORT = {"setup": "max.rpt", "hold": "min.rpt"}
TOOLS = {"openroad": "OpenROAD", "odb": "OpenROAD", "yosys": "Yosys", "magic": "Magic",
         "klayout": "KLayout", "netgen": "Netgen", "verilator": "Verilator",
         "checker": "LibreLane", "misc": "LibreLane"}
TIMING_FAMILY = {"setup", "hold", "max_slew", "max_cap", "constraints"}

NEWLINE = re.compile(r"\r\n|\r|\n")  # the line breaks the viewer's editor numbers lines by
ANSI = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
RUNNING = re.compile(r"^Running '([^']+)' at '([^']*)'")
CORNER_LINE = re.compile(r"^\*\s+(\S+)\s*$")
SLACK_LINE = re.compile(r"^\s*(-?\d+(?:\.(\d+))?)\s+slack \(VIOLATED\)\s*$")
SAFE_NAME = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.+-]{0,79}")
CREATE_CLOCK = re.compile(r"^\s*create_clock\b")
PERIOD = re.compile(r"-period\s+(\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)")


class EvidenceError(ValueError):
    """Nothing to show, or not now. ``status`` is the HTTP status the route answers with."""

    def __init__(self, message: str, status: int = 404) -> None:
        super().__init__(message)
        self.status = status


@dataclass
class Finding:
    kind: str  # "check", "step" or "job"
    id: str  # check id, step directory name, or "job"
    label: str
    stage: str | None
    status: str
    check: BuildCheck | None = None
    step: dict[str, Any] | None = None


@dataclass
class Located:
    path: Path
    step: str | None  # the step directory the report belongs to
    tool: str | None
    note: str | None = None
    corner: str | None = None
    recorded: float | None = None  # the slack the STA step recorded for ``corner``


# ---------------------------------------------------------------------------------------
# Files: inside the run, no links
# ---------------------------------------------------------------------------------------


def _is_link(path: Path) -> bool:
    """A symbolic link or a Windows junction (the reparse points that lead somewhere else; a cloud
    placeholder is a reparse point too, and is an ordinary file here)."""
    try:
        info = path.lstat()
    except OSError:
        return True
    tag = getattr(info, "st_reparse_tag", 0)
    leaving = {getattr(stat, "IO_REPARSE_TAG_SYMLINK", -1),
               getattr(stat, "IO_REPARSE_TAG_MOUNT_POINT", -1)}
    return stat.S_ISLNK(info.st_mode) or tag in leaving


def _inside(path: Path, base: Path, *, directory: bool = False) -> bool:
    """``path`` is a regular file (or directory) below ``base`` and no link is on the way."""
    try:
        parts = path.relative_to(base).parts
        current = base
        for part in parts:
            current = current / part
            if _is_link(current):
                return False
        if not (current.is_dir() if directory else current.is_file()):
            return False
        return current.resolve().is_relative_to(base.resolve())
    except (OSError, ValueError):
        return False


def _scan(path: Path) -> tuple[list[str], bool]:
    """The first lines of a file, numbered the way the viewer numbers them, and whether the file
    is longer than what was read."""
    with path.open("rb") as handle:
        data = handle.read(MAX_SCAN_BYTES + 1)
    cut = len(data) > MAX_SCAN_BYTES
    lines = NEWLINE.split(data[:MAX_SCAN_BYTES].decode("utf-8", errors="replace"))
    return (lines[:-1] if cut else lines), cut  # a cut file ends inside a line


def _relative(root: Path, path: Path) -> str:
    return path.relative_to(root).as_posix()


# ---------------------------------------------------------------------------------------
# What failed
# ---------------------------------------------------------------------------------------


def _steps(job: Job, root: Path) -> list[dict[str, Any]]:
    if not _inside(run_directory(job), root, directory=True):
        return []  # no run directory, or a link on the way to it: nothing is read
    return pipeline.read_steps(root, {"id": job.id, "runOptions": job.runOptions}, job.status, None)


def _base(slug: str) -> str:
    return re.sub(r"-\d+$", "", slug).lower()


# Checker steps that are filed under a check which a later step runs: "LVS failed" would be said
# of a build in which LVS never ran, so these are named after what they looked at themselves.
OWN_NAMES = {"checker-disconnectedpins": "Disconnected pins"}


def failed_check_name(root: Path, record: dict) -> str | None:
    """What stopped a failed build that wrote no checks, in a few words for a list of problems:
    the check of the first step that did not finish ("Setup timing"), or that step's name. It
    reads the saved step directories only, under the same containment rule as the evidence."""
    job = str(record["id"])
    run = root / ".wafersmith" / "runs" / job / "design" / "runs" / job
    try:
        if not _inside(run, root, directory=True):
            return None
        steps = pipeline.read_steps(root, record, str(record.get("status")), None)
    except (OSError, ValueError):
        return None
    step = next((s for s in steps if s["state"] == "failed"), None)
    if step is None:
        return None
    slug = _base(step["slug"])
    check = OWN_NAMES.get(slug) or CHECK_LABELS.get(pipeline.STEP_CHECK.get(slug, ""))
    return check or f"Step {step['name']}"


def _step_directory(step: dict[str, Any]) -> str:
    return str(step["directory"]).rsplit("/", 1)[-1]


def _step_check(step: dict[str, Any]) -> str | None:
    return pipeline.STEP_CHECK.get(_base(step["slug"]))


def _check_id(finding: Finding) -> str | None:
    """The build check a finding is about: its own, or the one a checker step is the source of."""
    if finding.check is not None:
        return finding.check.id
    return _step_check(finding.step) if finding.step else None


def list_findings(job: Job) -> list[Finding]:
    """The findings of a finished ASIC build that evidence can be opened for, most important
    first: the checks that blocked acceptance, the steps that did not finish, then the checks
    that ask for a review. A passing build has none."""
    if job.kind != "asic_flow" or job.status in {"queued", "running"}:
        return []
    root = Path(job.projectRoot)
    steps = _steps(job, root)
    checks = job.buildEvidence.checks if job.buildEvidence else []
    found: list[Finding] = []

    def of_check(check: BuildCheck) -> Finding:
        stage = pipeline._stage_of_check(check.model_dump(), steps)  # noqa: SLF001
        return Finding("check", check.id, check.label, stage, check.status, check=check)

    found += [of_check(c) for c in checks if c.required and c.status in {"failed", "missing"}]
    for step in steps:
        if step["state"] == "failed":
            check_id = _step_check(step)
            found.append(Finding("step", _step_directory(step),
                                 CHECK_LABELS.get(check_id or "", step["name"]),
                                 step["stage"], "failed", step=step))
    found += [of_check(c) for c in checks
              if c.status in {"review", "failed", "missing"} and not (
                  c.required and c.status in {"failed", "missing"})]
    if not found and job.status == "failed":
        found.append(Finding("job", "job", "Build failed", None, "failed"))
    return found[:MAX_FINDINGS]


def _distinct(findings: list[Finding]) -> list[Finding]:
    """The findings of a list, without the step that only stopped for a check that is in it."""
    checks = {f.id for f in findings if f.kind == "check"}
    return [f for f in findings if f.kind != "step" or _check_id(f) not in checks]


def index(job: Job) -> list[dict[str, Any]]:
    """The findings of a build as the Run Review lists them: what evidence can be opened for."""
    try:
        found = _distinct(list_findings(job))
    except (OSError, ValueError):
        return []
    return [{"kind": f.kind, "id": f.id, "label": f.label, "stage": f.stage,
             "stageLabel": STAGE_LABELS.get(f.stage or ""), "status": f.status} for f in found]


def _select(findings: list[Finding], check: str | None, step: str | None) -> Finding:
    if check and step:
        raise EvidenceError("Ask for a check or a step, not both.", 422)
    if check:
        chosen = next((f for f in findings if f.kind == "check" and f.id == check), None)
        if chosen is None:
            raise EvidenceError(f"The check '{check}' did not fail in this run, so there is "
                                "nothing to open evidence for.")
        return chosen
    if step:
        if not STEP_DIR.match(step):
            raise EvidenceError("That is not the name of a step directory.", 422)
        chosen = next((f for f in findings if f.kind == "step" and f.id == step), None)
        if chosen is None:
            raise EvidenceError(f"The step '{step}' did not fail in this run, so there is "
                                "nothing to open evidence for.")
        return chosen
    if not findings:
        raise EvidenceError("This run has no failing finding, so there is no evidence to open.")
    return findings[0]


# ---------------------------------------------------------------------------------------
# The tool's own words
# ---------------------------------------------------------------------------------------


def _region(lines: list[str],
            directory: str) -> tuple[int | None, str | None, list[tuple[int, str]]]:
    """LibreLane's ``Running '<id>' at '<run>/<directory>'`` line (1-based, with the id) and the
    non-empty lines it wrote under it, up to the next ``Running`` line, as (line number, text)."""
    for index, raw in enumerate(lines):
        match = RUNNING.match(ANSI.sub("", raw))
        if match is None or match[2].rsplit("/", 1)[-1] != directory:
            continue
        under: list[tuple[int, str]] = []
        for offset in range(index + 1, len(lines)):
            text = ANSI.sub("", lines[offset]).strip()
            if RUNNING.match(text):
                break
            if text:
                under.append((offset + 1, text))
        return index + 1, match[1], under
    return None, None, []


def _bounded(texts: list[str]) -> str:
    message = "\n".join(texts[:MAX_MESSAGE_LINES])
    return message if len(message) <= MAX_MESSAGE_CHARS else message[:MAX_MESSAGE_CHARS - 1] + "…"


# ---------------------------------------------------------------------------------------
# Which report, and which line of it
# ---------------------------------------------------------------------------------------


def _first_report(directory: Path | None, run: Path) -> Path | None:
    """The report a step wrote: its own ``reports`` folder first, then the step folder, then its
    log. Only regular files inside the run."""
    if directory is None or not _inside(directory, run, directory=True):
        return None
    for folder, patterns in ((directory / "reports", ("*.rpt", "*.txt")),
                             (directory, ("*.rpt",)), (directory, ("*.log",))):
        for pattern in patterns:
            for candidate in sorted(folder.glob(pattern)) if folder.is_dir() else []:
                if _inside(candidate, run):
                    return candidate
    return None


def _error_line(run: Path, directory: Path, names: Collection[str], first: Path | None
                ) -> tuple[Path, list[str], Reason, int] | None:
    """The report of a step in which the tool says why it stopped, its lines, the reason and the
    number of that line. ``first`` is looked at first, then the logs of the step."""
    if directory.name.endswith("-checker-linterrors"):  # only counts what the linter wrote
        directory = next(iter(run.glob("*-verilator-lint")), directory)
    # A step that runs once for each corner writes its logs one folder deeper: max/rcx.log.
    logs, deeper = ([log for log in sorted(directory.glob(pattern)) if _inside(log, run)]
                    for pattern in ("*.log", "*/*.log"))
    for path in dict.fromkeys(
            [*([first] if first else []), *logs[-MAX_LOGS:], *deeper[-MAX_LOGS:]]):
        try:
            lines, _cut = _scan(path)
        except OSError:
            continue
        if found := flow_reason(lines, names):
            return path, lines, *found
    return None


def stop_reason(run: Path, names: Collection[str]) -> Reason | None:
    """Why the build tool ended: what the last step without a result says in its reports."""
    if not run.is_dir():
        return None
    steps = sorted((step for step in run.iterdir() if STEP_DIR.match(step.name)
                    and _inside(step, run, directory=True)),
                   key=lambda step: int(STEP_DIR.match(step.name)[1]))  # type: ignore[index]
    last = next((step for step in reversed(steps) if not (step / "state_out.json").exists()), None)
    found = _error_line(run, last, names, _first_report(last, run)) if last else None
    return found[2] if found else None


def _timing_report(run: Path, sta: Path, kind: str, named: list[str],
                   check: BuildCheck | None) -> Located | None:
    """The STA report of the corner that shows a setup or hold violation: among the corners the
    tool named (else the ones the build's policy judges, else all) the one with the worst slack
    the STA step recorded. Only corners whose report exists are considered."""
    state = sta / "state_out.json"
    metrics = (_read_json(state).get("metrics") or {}) if _inside(state, run) else {}
    prefix = f"timing__{kind}__ws__corner:"
    slacks = {key[len(prefix):]: value for key, value in metrics.items()
              if key.startswith(prefix) and isinstance(value, int | float)
              and not isinstance(value, bool) and value < 0}
    usable = {corner: value for corner, value in slacks.items()
              if SAFE_NAME.fullmatch(corner) and _inside(sta / corner / TIMING_REPORT[kind], run)}
    if not usable:
        return None
    patterns = _corners(_read_json(run / "resolved.json") if _inside(run / "resolved.json", run)
                        else {}, f"{kind.upper()}_VIOLATION_CORNERS",
                        ["*tt*"] if kind == "setup" else ["*"])
    pool = ([c for c in usable if c in named]
            or [c for c in usable if any(fnmatch(c, p) for p in patterns)] or list(usable))
    if check is not None and check.value is not None:
        pool = [c for c in pool if abs(usable[c] - check.value) < 1e-6] or pool
    corner = min(pool, key=lambda c: usable[c])
    return Located(sta / corner / TIMING_REPORT[kind], sta.name, "OpenROAD", corner=corner,
                   recorded=usable[corner])


def _producer(run: Path, finding: Finding, check_id: str | None) -> Path | None:
    """The step directory whose output the finding is about."""
    if finding.check is not None and finding.check.step and STEP_DIR.match(finding.check.step):
        named = run / finding.check.step
        if _inside(named, run, directory=True):
            return named
    suffix = PRODUCERS.get(check_id or "")
    found = _latest_step(run, suffix) if suffix else None
    return found if found is not None and _inside(found, run, directory=True) else None


def _locate(job: Job, run: Path, finding: Finding, named: list[str]) -> Located | None:
    check_id = _check_id(finding)
    producer = _producer(run, finding, check_id)
    if check_id in TIMING_REPORT and producer is not None and step_performed(producer):
        timing = _timing_report(run, producer, check_id, named, finding.check)
        if timing is not None:
            return timing
    if check_id == "constraints" and producer is not None:
        for report in sorted(producer.glob("*/checks.rpt")):
            if _inside(report, run):
                return Located(report, producer.name, "OpenROAD")
    own = run / _step_directory(finding.step) if finding.step else None
    for directory in (producer, own):
        report = _first_report(directory, run)
        if report is not None:
            tool = TOOLS.get(directory.name.split("-", 2)[1]) if directory else None
            return Located(report, directory.name if directory else None, tool)
    flow_log = run / "flow.log"
    if _inside(flow_log, run):
        return Located(flow_log, None, "LibreLane",
                       note="No report of this finding was saved; this is the run's own log, "
                            "flow.log.")
    return None


def _find_line(located: Located, lines: list[str], cut: bool, directory: str | None,
               under: list[tuple[int, str]], kind: str | None) -> dict[str, Any]:
    none = {"number": None, "text": None, "confidence": "none", "how": None, "reason": None}
    if located.corner is not None and located.recorded is not None and kind:
        matches = []
        for number, line in enumerate(lines, 1):
            found = SLACK_LINE.match(line)
            if found is None:
                continue
            decimals = len(found[2] or "")
            if abs(float(found[1]) - located.recorded) <= 0.5 * 10 ** -decimals + 1e-9:
                matches.append((number, line.strip(), found[1]))
        if matches:
            number, text, printed = matches[0]
            more = (f" (the first of {len(matches)} lines with that value)"
                    if len(matches) > 1 else "")
            return {"number": number, "text": text, "confidence": "exact", "reason": None,
                    "how": f"The line with slack {printed} ns: it equals the worst {kind} slack "
                           f"the STA step recorded for corner {located.corner}{more}."}
        return {**none, "reason": f"No 'slack (VIOLATED)' line of this report equals the worst "
                                  f"{kind} slack recorded for corner {located.corner} "
                                  f"({located.recorded:.6f} ns)."
                                  + (" Only the start of the report was searched." if cut else "")}
    if located.path.name == "flow.log" and directory and under:
        number, text = under[0]  # the first line LibreLane wrote under this step's 'Running' line
        return {"number": number, "text": text[:300], "confidence": "exact", "reason": None,
                "how": "LibreLane quotes the finding here, under its 'Running' line for this "
                       "step."}
    return {**none, "reason": "The tool's output does not name a line of this report that "
                              "belongs to the finding."
                              + (" Only the start of the report was searched." if cut else "")}


# ---------------------------------------------------------------------------------------
# The clock constraint the run used
# ---------------------------------------------------------------------------------------


def _clock(job: Job, root: Path) -> dict[str, Any] | None:
    """The clock the run was built with, from its own recorded inputs: the ``create_clock`` line
    of the constraints file staged for the run, else the clock period of its generated
    configuration. None when neither was recorded."""
    design = run_directory(job).parent.parent
    config_path = design / "config.json"
    if not _inside(config_path, design):
        return None
    config = _read_json(config_path)
    port = config.get("CLOCK_PORT")
    for key in ("PNR_SDC_FILE", "SIGNOFF_SDC_FILE"):
        value = config.get(key)
        if not (isinstance(value, str) and value.startswith("dir::")):
            continue
        sdc = design / value[len("dir::"):]
        try:
            if not _inside(sdc, design) or sdc.stat().st_size > MAX_SDC_BYTES:
                continue
            lines = NEWLINE.split(sdc.read_text(encoding="utf-8", errors="replace"))
        except OSError:
            continue
        commands = []
        for number, line in enumerate(lines, 1):
            if CREATE_CLOCK.match(line):
                text, index = line.strip(), number
                while text.endswith("\\") and index < len(lines):
                    text = text[:-1].rstrip() + " " + lines[index].strip()
                    index += 1
                commands.append((number, text))
        mine = [c for c in commands if isinstance(port, str)
                and re.search(rf"(?<![\w.]){re.escape(port)}(?![\w.])", c[1])]
        chosen = (mine or commands or [None])[0]
        if chosen is not None:
            period = PERIOD.search(chosen[1])
            return {"kind": "clock", "source": "sdc", "file": _relative(root, sdc),
                    "line": chosen[0], "text": chosen[1][:300],
                    "periodNs": float(period[1]) if period else None}
    period = config.get("CLOCK_PERIOD")
    if isinstance(period, int | float) and not isinstance(period, bool) and period > 0:
        return {"kind": "clock", "source": "config", "file": _relative(root, config_path),
                "line": None, "periodNs": float(period),
                "text": f"CLOCK_PERIOD = {period:g} ns" + (f" on port {port}" if port else "")}
    return None


# ---------------------------------------------------------------------------------------
# The answer
# ---------------------------------------------------------------------------------------


def evidence(job: Job, check: str | None = None, step: str | None = None) -> dict[str, Any]:
    """The evidence for one finding of a saved ASIC build (the first one when none is named)."""
    if job.kind != "asic_flow":
        raise EvidenceError("Open evidence is available for ASIC builds.")
    if job.status in {"queued", "running"}:
        raise EvidenceError("This build is still running. Open its evidence when it has "
                            "finished.", 409)
    root = Path(job.projectRoot)
    run = run_directory(job)
    try:
        findings = list_findings(job)
    except OSError as error:
        raise EvidenceError(f"The saved run could not be read: {error.strerror or error}",
                            500) from error
    finding = _select(findings, check, step)
    run_ok = _inside(run, root, directory=True)

    lines: list[str] = []
    log_cut = False
    under: list[tuple[int, str]] = []
    step_id: str | None = None
    if run_ok and _inside(run / "flow.log", run):
        try:
            lines, log_cut = _scan(run / "flow.log")
        except OSError:
            lines = []  # unreadable: the message and the log fallback are then not available
    if finding.step is not None:
        _, step_id, under = _region(lines, _step_directory(finding.step))

    if finding.check is not None:
        message, message_by, note = finding.check.detail, "NanoMuck build check", None
    elif finding.kind == "step":
        message = _bounded([text for _, text in under])
        message_by = "LibreLane"
        note = None
        if not message:
            note = ("flow.log is longer than the part that is searched: LibreLane's message "
                    "for this step may be further on." if log_cut and step_id is None
                    else "LibreLane wrote no message for this step in flow.log.")
    else:
        # No step to quote: the build record's own error, which is NanoMuck's sentence about
        # how the build ended, not necessarily LibreLane's words.
        message = job.error or "The build failed."
        message_by, note = "NanoMuck build record", None
    named =[m[1] for _, text in under if (m := CORNER_LINE.match(text))]

    located = _locate(job, run, finding, named) if run_ok else None
    report: dict[str, Any] | None = None
    source: dict[str, Any] | None = None
    stopped: Reason | None = None
    line: dict[str, Any] = {"number": None, "text": None, "confidence": "none", "how": None,
                            "reason": "No report of this finding was saved with the run."}
    if located is not None:
        try:
            size = located.path.stat().st_size
            scanned, cut = ((lines, log_cut) if located.path == run / "flow.log"
                            else _scan(located.path))
        except OSError:  # the report went away, or cannot be read, since it was found
            located = None
            line["reason"] = "The saved report could not be read."
    if located is not None:
        kind = _check_id(finding)
        line = _find_line(located, scanned, cut,
                          _step_directory(finding.step) if finding.step else None, under,
                          kind if kind in TIMING_REPORT else None)
        own = run / _step_directory(finding.step) if finding.step else None
        # Without a step it is flow.log: the logs of this step lie one folder deeper.
        if ((line["confidence"] == "none" or not located.step and finding.kind == "step")
                and own and _inside(own, run, directory=True)
                and (found := _error_line(run, own, job.inputFingerprint,
                                          located.path if located.step else None))):
            path, scanned, stopped, number = found
            if path != located.path:
                step = path.relative_to(run).parts[0]
                located = Located(path, step, TOOLS.get(step.split("-", 2)[1]))
                size = path.stat().st_size
            line = {"number": number, "text": scanned[number - 1].strip()[:300],
                    "confidence": "exact", "reason": None,
                    "how": "The last error that the tool wrote before it stopped."}
            # A sentence with advice is this program's; every other one is the tool's own.
            message, note = stopped.message, None
            message_by = "NanoMuck" if stopped.hint else located.tool or message_by
            source = {"file": stopped.file, "line": stopped.line} if stopped.file else None
        report = {"path": _relative(root, located.path), "name": located.path.name,
                  "inRun": located.path.relative_to(run).as_posix(),  # step/corner/report
                  "step": located.step, "bytes": size, "exists": True,
                  "mediaType": media_type(located.path), "tool": located.tool,
                  "note": located.note}

    stage = finding.stage
    own = _check_id(finding)
    others = [{"kind": f.kind, "id": f.id, "label": f.label} for f in _distinct(findings)
              if (f.kind, f.id) != (finding.kind, finding.id)
              and (own is None or _check_id(f) != own)]
    return {
        "schemaVersion": SCHEMA_VERSION, "readOnly": True,
        "runId": job.id, "runName": job.runName, "jobStatus": job.status,
        "finding": {"kind": finding.kind, "id": finding.id, "label": finding.label,
                    "status": finding.status},
        "check": own,
        "stage": stage, "stageLabel": STAGE_LABELS.get(stage or "", None),
        "step": ({"directory": _step_directory(finding.step), "id": step_id,
                  "name": finding.step["name"], "state": finding.step["state"]}
                 if finding.step else None),
        "tool": message_by, "message": message, "messageNote": note,
        "hint": (stopped.hint if stopped and stopped.hint
                 else finding.step.get("hint") if finding.step
                 else repair_advice.told(
                     root, {"id": job.id}, found, pipeline.check_hint(found))["hint"]
                 if (found := finding.check and finding.check.model_dump()) else None),
        "report": report, "line": line, "source": source,
        "constraint": _clock(job, root) if run_ok else None,
        "constraintRelevant": stage in {"timing", "inputs"} or (
            finding.check is not None and finding.check.id in TIMING_FAMILY),
        "alsoFailed": others[:8],
    }
