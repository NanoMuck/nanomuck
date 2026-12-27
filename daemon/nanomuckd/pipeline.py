"""RTL-to-GDSII pipeline record: one answer to "what did this run do?".

For one build of one project the record says which stages ran, which failed, which were
skipped or never reached and why, which files belong to the run, what the *build checks*
said, what the shuttle target's own *precheck* said, and what only a foundry or shuttle
operator can say (*external acceptance*). Those three outcomes are kept apart on purpose: a
green build is not a green precheck, and neither is a fabricated chip.

Nothing here runs a tool. The record is derived from files the daemon already persists:
the ``job.json`` records, LibreLane's run directory (one directory per flow step, each with
its own ``state_out.json``, ``runtime.txt`` and reports) and the fail-closed build evidence.
It can therefore be rebuilt after a restart. The only state of its own is
``.wafersmith/pipelines/<id>/pipeline.json``, a small manifest that ties a simulation job
and a build job together when the IDE starts them as one run (see ``pipeline_runs.py``),
and ``.wafersmith/acceptance/<job-id>.json``, an outcome the user reports from outside.
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from nanomuckd import (
    corner_table,
    freshness,
    pdks,
    project_tests,
    repair_advice,
    timing_check,
    windows_wait,
)
from nanomuckd.adapters.librelane import LibreLaneAdapter
from nanomuckd.build_evidence import early_timing, stopped_early, timed_slack
from nanomuckd.constraints import NOT_PINS, unused_timing
from nanomuckd.flow_steps import (
    LIVE_PREFIX,
    STEP_DIR,
    is_readable_file,
    live_run_directory,
    media_type,
)
from nanomuckd.flows.base import doing_now
from nanomuckd.job_records import read_record, readable
from nanomuckd.jobs.flow_manager import waits_for
from nanomuckd.jobs.manager import UNOWNED_STAGE
from nanomuckd.models import ProjectInfo
from nanomuckd.overview import CHECK_HINTS, check_hint, simulation_rows
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.readiness import human_duration
from nanomuckd.run_verdict import bench_files, current_run, verdict
from nanomuckd.targets import tinytapeout, wafer_space
from nanomuckd.tests_row import as_they_ended, one_row, runs_of, some_names
from nanomuckd.timing_file import clock_source
from nanomuckd.toolchains.record import run_environment

SCHEMA_VERSION = 1
PIPELINES_DIR = Path(".wafersmith") / "pipelines"
ACCEPTANCE_DIR = Path(".wafersmith") / "acceptance"
MAX_HASHED_BYTES = 64 * 1024 * 1024
MAX_ARTIFACTS_PER_STAGE = 160
MAX_FILES_PER_STEP = 24

# (id, label, what the stage is). Order is the order of the flow.
STAGES: tuple[tuple[str, str, str], ...] = (
    ("inputs", "Sources & constraints",
     "The RTL, testbench, clock and timing constraints this run was built from."),
    ("simulation", "RTL simulation",
     "The project's own testbench, run before anything is built."),
    ("rtl_checks", "Lint & clock-domain checks",
     "Static checks of the RTL: lint, inferred latches, clock-domain crossings."),
    ("synthesis", "Synthesis",
     "RTL mapped to the technology's standard cells (Yosys)."),
    ("floorplan", "Floorplan & power grid",
     "Die and core, tap cells, I/O pins and the power network (OpenROAD)."),
    ("placement", "Placement",
     "Global and detailed placement of every cell, with timing repair."),
    ("cts", "Clock tree",
     "Clock tree synthesis and the timing repair that follows it."),
    ("routing", "Routing",
     "Global and detailed routing, antenna repair and filler cells."),
    ("timing", "Timing & power analysis",
     "Post-route static timing at every corner, parasitic extraction, IR drop."),
    ("physical", "Physical verification",
     "Stream-out, XOR of the two GDS writers, DRC, LVS and overlap checks."),
    ("gds", "GDSII & report",
     "The final layout files and the manufacturability report."),
)
STAGE_IDS = tuple(stage[0] for stage in STAGES)

# The flow adapter's own stage vocabulary (adapters/librelane.py STAGES) onto ours.
FLOW_STAGE = {
    "lint": "rtl_checks", "synthesis": "synthesis", "floorplan": "floorplan",
    "pdn": "floorplan", "placement": "placement", "cts": "cts", "routing": "routing",
    "sta": "timing", "drc_lvs": "physical", "gds": "gds",
}
# Build check -> the stage whose result it is. Target prechecks are not stage checks: they
# are reported as their own outcome.
EARLY_STEP = re.compile(r"^\d+-openroad-stapostpnr(-\d+)?$")
CHECK_STAGE = {
    "constraints": "inputs", "cdc": "rtl_checks", "start_values": "rtl_checks",
    "power_grid": "floorplan", "pad_orientation": "floorplan",
    "pad_rails": "floorplan",
    "route_drc": "routing", "antenna": "routing",
    "setup": "timing", "hold": "timing", "max_slew": "timing", "max_cap": "timing",
    "ir_drop": "timing",
    "magic_drc": "physical", "klayout_drc": "physical", "illegal_overlap": "physical",
    "lvs": "physical", "xor": "physical", "seal_ring": "physical", "metal_fill": "physical",
    "fill_drc": "physical", "density": "physical",
    "startup": "gds",
}
TARGET_CHECKS = {"tt_precheck": "Tiny Tapeout", "ws_precheck": "wafer.space"}
# LibreLane's checker steps carry no stage name in the adapter's table; they judge the stage
# whose result they read, so a failed one is reported there.
STEP_STAGE_OVERRIDES = (
    ("checker-setupviolations", "sta"), ("checker-holdviolations", "sta"),
    ("checker-maxslewviolations", "sta"), ("checker-maxcapviolations", "sta"),
    ("checker-powergridviolations", "pdn"),
    ("checksdcfiles", "floorplan"), ("checkmacroinstances", "floorplan"),
    # The adapter's table reads "antenna" in the macro check of the floorplan as a routing step
    # and "placement" in "ioplacement" as global placement. Both are floorplan work (the stage
    # lists I/O pins; the macro check runs before the power grid exists).
    ("checkmacroantennaproperties", "floorplan"), ("ioplacement", "floorplan"),
)
UNKNOWN_WHY = {
    "running": "The build is running in the runtime's scratch space and its step output cannot "
               "be read right now, so what this stage did is not confirmed yet.",
    "interrupted": "The daemon stopped before this build's step output was copied into the "
                   "project, so what this stage did is not recorded.",
    "stopped": "The run stopped and its step output is not in the project, so what this stage "
               "did is not confirmed.",
    "succeeded": "The build finished, but its step output is no longer in the project, so what "
                 "this stage did is not confirmed.",
}
# The build check a checker step is the source of (to reuse that check's "what to try next").
STEP_CHECK = {
    "checker-setupviolations": "setup", "checker-holdviolations": "hold",
    "checker-maxslewviolations": "max_slew", "checker-maxcapviolations": "max_cap",
    "checker-powergridviolations": "power_grid", "checker-trdrc": "route_drc",
    "checker-xor": "xor", "checker-magicdrc": "magic_drc", "checker-klayoutdrc": "klayout_drc",
    "checker-illegaloverlap": "illegal_overlap", "checker-lvs": "lvs",
    "checker-disconnectedpins": "lvs",
}
ANSI = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")

# stage -> (metric key, label, unit), from the stage's last step state. "%": the tool says 0.57.
STAGE_METRICS: dict[str, tuple[tuple[str, str, str], ...]] = {
    "rtl_checks": (("design__lint_error__count", "Lint errors", ""),
                   ("design__lint_warning__count", "Lint warnings", ""),
                   ("design__inferred_latch__count", "Inferred latches", "")),
    "synthesis": (("design__instance__count", "Cells", ""),
                  ("design__instance__area", "Cell area", "µm²"),
                  ("design__instance_unmapped__count", "Unmapped cells", "")),
    "floorplan": (("design__die__area", "Die area", "µm²"),
                  ("design__core__area", "Core area", "µm²"),
                  ("design__instance__utilization", "Utilisation", "%")),
    "placement": (("design__instance__count", "Cells", ""),
                  ("design__instance__utilization", "Utilisation", "%"),
                  ("design__instance__displacement__max", "Max displacement", "µm")),
    "cts": (("clock__skew__worst_setup", "Clock skew (setup)", "ns"),
            ("design__instance__count__class:clock_buffer", "Clock buffers", "")),
    "routing": (("route__wirelength", "Wirelength", "µm"),
                ("global_route__wirelength", "Global-route wirelength", "µm"),
                ("route__drc_errors", "Routing DRC errors", ""),
                ("route__antenna_violation__count", "Antenna violations", "")),
    "timing": (("timing__setup__ws", "Worst setup slack", "ns"),
               ("timing__hold__ws", "Worst hold slack", "ns"),
               ("power__total", "Total power", "W")),
    "physical": (("magic__drc_error__count", "Magic DRC errors", ""),
                 ("klayout__drc_error__count", "KLayout DRC errors", ""),
                 ("design__lvs_error__count", "LVS errors", ""),
                 ("design__xor_difference__count", "XOR differences", "")),
    "gds": (("design__instance__count__stdcell", "Standard cells", ""),
            ("design__die__area", "Die area", "µm²")),
}
FINAL_ARTIFACTS = (
    ("final/gds/*.gds", "gds"), ("final/klayout_gds/*.gds", "gds"),
    ("final/lef/*.lef", "lef"), ("final/nl/*.nl.v", "netlist"), ("final/pnl/*.pnl.v", "netlist"),
    ("final/odb/*.odb", "odb"), ("final/def/*.def", "def"), ("final/sdc/*.sdc", "sdc"),
    ("final/spef/*/*.spef", "spef"), ("final/lib/*/*.lib", "liberty"),
    ("final/spice/*.spice", "spice"), ("final/metrics.json", "metrics"),
    ("final/layout-preview.png", "image"), ("resolved.json", "config"),
    ("wafersmith-build-evidence.json", "evidence"), ("flow.log", "log"),
)
STEP_FILE_SUFFIXES = {".log", ".rpt", ".v", ".sdc", ".json", ".txt", ".csv", ".png", ".lyrdb",
                      ".xml", ".spice", ".tcl", ".rb", ""}
SKIPPED_STEP_FILES = {"state_in.json", "state_out.json", "config.json"}


class PipelineError(ProjectError):
    pass


# ---------------------------------------------------------------------------------------
# Reading what the daemon persisted
# ---------------------------------------------------------------------------------------


def _stamp(value: Any) -> datetime:
    """A saved time as a datetime, so records written with different spellings of the same
    instant ("...Z", "...+00:00", with or without microseconds) sort by when they happened."""
    if isinstance(value, str):
        try:
            parsed = datetime.fromisoformat(value)
            return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)
        except ValueError:
            pass
    return datetime.min.replace(tzinfo=UTC)


def load_jobs(project: ProjectInfo) -> list[dict[str, Any]]:
    """Every job record of the project, newest first: the ``job.json`` documents without their
    logs. Parsed only when a file changed (see job_records.py), so the result is shared between
    calls and must not be modified."""
    runs = Path(project.root) / ".wafersmith" / "runs"
    found: list[dict[str, Any]] = []
    try:
        paths = sorted(runs.glob("*/job.json")) if runs.is_dir() else []
    except OSError:
        paths = []
    for path in paths:
        job = read_record(path)
        if (job is not None and job.get("projectRoot") == project.root
                and job.get("id") == path.parent.name and readable(job)):
            found.append(job)
    return sorted(found, key=lambda job: _stamp(job.get("createdAt")), reverse=True)


def _is_build(job: dict[str, Any]) -> bool:
    return (job.get("kind") == "asic_flow" and not job.get("experiment")
            and not (job.get("runOptions") or {}).get("block"))


def _waited(build: dict[str, Any] | None) -> float:
    """The seconds that a build stood in line. They are no part of the time a run took."""
    asked = (build or {}).get("createdAt")
    until = (build or {}).get("startedAt") or (build or {}).get("completedAt")
    return max(0, (_stamp(until) - _stamp(asked)).total_seconds()) if asked and until else 0


def _with_logs(root: Path, build: dict[str, Any]) -> dict[str, Any]:
    """The saved record of a build with its log, which ``load_jobs`` leaves out."""
    try:
        return json.loads((root / ".wafersmith" / "runs" / build["id"] / "job.json")
                          .read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _effective_status(job: dict[str, Any], live: set[str] | None) -> str:
    """A record that says running but has no owner in this daemon is an interrupted run: its
    outcome is unknown and is never treated as a pass."""
    status = job.get("status", "failed")
    if status in {"queued", "running"} and live is not None and job.get("id") not in live:
        return "interrupted"
    return status


def _seconds(text: str | None) -> float | None:
    match = re.fullmatch(r"(-?)(\d+):(\d+):(\d+(?:\.\d+)?)", (text or "").strip())
    if not match or match[1]:
        return None  # LibreLane occasionally records a negative runtime
    return int(match[2]) * 3600 + int(match[3]) * 60 + float(match[4])


def _read_text(path: Path, limit: int = 256) -> str | None:
    try:
        with path.open(encoding="utf-8", errors="replace") as handle:
            return handle.read(limit)
    except OSError:
        return None


_HASHES: dict[tuple[str, int, int], str | None] = {}


def _sha256(path: Path) -> str | None:
    """SHA-256 of a file up to the size cap. Remembered per (path, size, mtime) so reading the
    record of a finished run again (the IDE does, on every event) does not re-hash the layout."""
    try:
        stat = path.stat()
        key = (str(path), stat.st_size, stat.st_mtime_ns)
        if key in _HASHES:
            return _HASHES[key]
        value: str | None = None
        if stat.st_size <= MAX_HASHED_BYTES:
            digest = hashlib.sha256()
            with path.open("rb") as handle:
                for chunk in iter(lambda: handle.read(1 << 20), b""):
                    digest.update(chunk)
            value = digest.hexdigest()
        if len(_HASHES) > 4096:
            _HASHES.clear()
        _HASHES[key] = value
        return value
    except OSError:
        return None


def run_dir(root: Path, job: dict[str, Any]) -> Path:
    return root / ".wafersmith" / "runs" / job["id"] / "design" / "runs" / job["id"]


def _normalize(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", name.lower())


def step_stages(slugs: list[str]) -> list[str]:
    """The flow stage of each LibreLane step, in order. A step the adapter's table does not
    name (or deliberately leaves unnamed, such as mid-flow STA) stays in the stage before."""
    current = "lint"
    result = []
    for slug in slugs:
        lowered = slug.lower()
        mapped = next((stage for fragment, stage in STEP_STAGE_OVERRIDES
                       if fragment in lowered), None) or next(
            (stage for fragment, stage in LibreLaneAdapter.STEP_STAGES
             if fragment in lowered), None)
        if mapped is not None:
            current = mapped
        result.append(current)
    return result


def _flow_log(run: Path) -> str:
    """LibreLane's own log of the run (bounded): where a failing checker says why."""
    try:
        with (run / "flow.log").open(encoding="utf-8", errors="replace") as handle:
            return ANSI.sub("", handle.read(4 * 1024 * 1024))
    except OSError:
        return ""


def _step_message(log: str, directory: str, limit: int = 700) -> str:
    """What LibreLane wrote while running one step: the lines after its "Running" line up to
    the next step's. Empty when the log says nothing."""
    marker = log.find(f"/{directory}'")
    if marker < 0:
        return ""
    start = log.find("\n", marker)
    if start < 0:
        return ""
    end = log.find("\nRunning '", start + 1)
    lines = [line.strip() for line in log[start:end if end >= 0 else None].splitlines()]
    return "; ".join(line for line in lines if line)[:limit]


def step_run(root: Path, job: dict[str, Any], live_run: Path | None,
             prefer_live: bool = False) -> tuple[Path | None, bool]:
    """The directory a build's steps are read from and whether it is the runtime's scratch copy.

    On the managed WSL runtime LibreLane works in ``/tmp/nanomuck-flow-<id>`` and the project
    receives ``.wafersmith/runs/<id>/design/runs/<id>`` only when the flow ends, so while a build
    runs (or after the daemon lost it) the only record of its steps is that scratch directory. It
    is read, never changed, exactly as ``GET /jobs/{id}/steps`` reads it.

    ``prefer_live`` is true for a build that is still running: the copy into the project takes a
    few seconds and is partial until it ends (the first steps are there, the rest are not), while
    the scratch directory is complete until the copy is done; reading the partial copy made the
    stages after the copied ones read "waiting" for a moment at the very end of a build."""

    def scratch() -> Path | None:
        try:
            return live_run if live_run is not None and live_run.is_dir() else None
        except OSError:
            return None

    if prefer_live and (found := scratch()) is not None:
        return found, True
    run = run_dir(root, job)
    if run.is_dir():
        return run, False
    if (found := scratch()) is not None:
        return found, True
    return None, False


def step_path(root: Path, live_run: Path | None, directory: str) -> Path:
    """The folder a step's ``directory`` (project-relative, or ``live/…`` in the scratch run)
    names."""
    if directory.startswith(LIVE_PREFIX) and live_run is not None:
        return live_run / directory[len(LIVE_PREFIX):]
    return root / directory


# The steps of a run that is still going: a step that has its state_out.json never changes, so it
# is read once. Listing the scratch directory goes through the WSL file server (about a
# millisecond per file), and the panel asks every 1.5 seconds.
_LIVE_STEPS: dict[tuple[str, str], dict[str, Any]] = {}  # (job id, step folder) -> what was read
_LIVE_STEPS_LIMIT = 4096


def read_steps(root: Path, job: dict[str, Any], status: str,
               catalogue_steps: list[dict[str, str]] | None,
               live_run: Path | None = None) -> list[dict[str, Any]]:
    """Every LibreLane step directory of a build, with the stage it belongs to."""
    run, live = step_run(root, job, live_run, prefer_live=status in {"running", "queued"})
    if run is None:
        return []
    directories = sorted((d for d in run.iterdir() if STEP_DIR.match(d.name) and d.is_dir()),
                         key=lambda d: int(STEP_DIR.match(d.name)[1]))  # type: ignore[index]
    known = {_normalize(step["id"]): step for step in catalogue_steps or []}
    skipped = {_normalize(step) for step in (job.get("runOptions") or {}).get("skipSteps", [])}
    slugs = [STEP_DIR.match(d.name)[2] for d in directories]  # type: ignore[index]
    stages = step_stages(slugs)
    log = _flow_log(run) if status in {"failed", "cancelled", "interrupted"} else ""
    steps = []
    for index, (directory, slug, stage) in enumerate(zip(directories, slugs, stages,
                                                         strict=True)):
        cache_key = (job["id"], directory.name)
        remembered = _LIVE_STEPS.get(cache_key) if live else None
        if remembered is not None and remembered["named"] == bool(catalogue_steps):
            steps.append(dict(remembered["step"]))
            continue
        base = re.sub(r"-\d+$", "", slug)  # repeated steps carry a "-N" suffix
        catalogue = known.get(_normalize(base))
        completed = (directory / "state_out.json").is_file()
        last = index == len(directories) - 1
        if completed:
            state = "completed"
        elif last and status in {"running", "queued"}:
            state = "running"
        elif status == "failed" or (status == "cancelled" and not last):
            state = "failed"  # LibreLane goes on after a checker that found something
        elif status == "cancelled":
            state = status
        elif last and status == "interrupted":
            state = status
        else:
            state = "incomplete"
        if catalogue and _normalize(catalogue["id"]) in skipped:
            state = "skipped"
        message = (_step_message(log, directory.name)
                   if state in {"failed", "cancelled", "interrupted"} else "")
        check = STEP_CHECK.get(re.sub(r"-\d+$", "", slug).lower())
        shown = (LIVE_PREFIX + directory.relative_to(run).as_posix() if live
                 else directory.relative_to(root).as_posix())
        step = {
            "index": int(STEP_DIR.match(directory.name)[1]),  # type: ignore[index]
            "id": catalogue["id"] if catalogue else None,
            "name": catalogue["name"] if catalogue and catalogue.get("name")
            else base.replace("-", " "),
            "slug": slug, "stage": FLOW_STAGE.get(stage, "gds"), "flowStage": stage,
            "state": state,
            "seconds": _seconds(_read_text(directory / "runtime.txt", 64)),
            "directory": shown,
            "message": message,
            "hint": (repair_advice.told(
                root, job, {"id": check}, CHECK_HINTS.get(check or ""))["hint"]
                if state == "failed" or (message and state != "cancelled") else None),
        }
        if live and completed:
            if len(_LIVE_STEPS) >= _LIVE_STEPS_LIMIT:
                _LIVE_STEPS.clear()
            _LIVE_STEPS[cache_key] = {"named": bool(catalogue_steps), "step": dict(step),
                                      "artifacts": None}
        steps.append(step)
    return steps


def _step_artifacts(root: Path, live_run: Path | None, step: dict[str, Any],
                    job_id: str) -> list[dict[str, Any]]:
    live = step["directory"].startswith(LIVE_PREFIX) and live_run is not None
    remembered = _LIVE_STEPS.get((job_id, Path(step["directory"]).name)) if live else None
    if remembered is not None and remembered["artifacts"] is not None:
        return [dict(item) for item in remembered["artifacts"]]
    directory = step_path(root, live_run, step["directory"])
    base = live_run if live else root
    files: list[Path] = []
    for path in sorted(directory.iterdir()):
        if is_readable_file(path) and path.name not in SKIPPED_STEP_FILES:
            files.append(path)
    reports = directory / "reports"
    if reports.is_dir():
        files.extend(sorted(p for p in reports.rglob("*") if is_readable_file(p)))
    result = []
    for path in files:
        if path.suffix.lower() not in STEP_FILE_SUFFIXES and path.name != "COMMANDS":
            continue
        role = ("report" if path.suffix == ".rpt" or "reports" in path.parts
                else "log" if path.suffix == ".log" else "step-file")
        try:
            size = path.stat().st_size
        except OSError:
            continue
        relative = path.relative_to(base).as_posix()
        result.append({"name": path.relative_to(directory).as_posix(), "step": step["slug"],
                       "path": (LIVE_PREFIX + relative) if live else relative, "bytes": size,
                       "mediaType": media_type(path), "role": role, "jobId": job_id})
        if len(result) >= MAX_FILES_PER_STEP:
            break
    if remembered is not None and step["state"] == "completed":
        remembered["artifacts"] = [dict(item) for item in result]
    return result


def _final_artifacts(root: Path, run: Path, job_id: str) -> list[dict[str, Any]]:
    result: list[dict[str, Any]] = []
    for pattern, role in FINAL_ARTIFACTS:
        for path in sorted(run.glob(pattern)):
            if not path.is_file():
                continue
            result.append({
                "name": path.name, "step": None, "path": path.relative_to(root).as_posix(),
                "bytes": path.stat().st_size, "mediaType": media_type(path), "role": role,
                "jobId": job_id, "sha256": _sha256(path),
            })
    return result


def _final_metrics(run: Path) -> dict[str, Any]:
    try:
        data = json.loads((run / "final" / "metrics.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _step_metrics(root: Path, live_run: Path | None, step: dict[str, Any],
                  job_id: str) -> dict[str, Any] | None:
    """The metrics a completed step saved in its state_out.json (None: unreadable)."""
    live = step["directory"].startswith(LIVE_PREFIX) and live_run is not None
    remembered = _LIVE_STEPS.get((job_id, Path(step["directory"]).name)) if live else None
    if remembered is not None and "metrics" in remembered:
        return remembered["metrics"]
    try:
        data = json.loads((step_path(root, live_run, step["directory"]) / "state_out.json")
                          .read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    metrics = data.get("metrics", {}) if isinstance(data, dict) else {}
    if not isinstance(metrics, dict):
        metrics = {}
    if remembered is not None:
        remembered["metrics"] = metrics
    return metrics


def _stage_metrics(root: Path, live_run: Path | None, job_id: str, steps: list[dict[str, Any]],
                   stage: str, final: dict[str, Any]) -> list[dict[str, Any]]:
    """The stage's headline numbers: from the state its last completed step saved (metrics
    accumulate along the flow), falling back to the final metrics file."""
    wanted = STAGE_METRICS.get(stage, ())
    state: dict[str, Any] = {}
    for step in reversed([s for s in steps if s["state"] == "completed"]):
        metrics = _step_metrics(root, live_run, step, job_id)
        if metrics is not None:
            state = metrics
            break
    result = []
    for key, label, unit in wanted:
        value = state.get(key, final.get(key))
        if "__ws" in key and timed_slack(value) is None:
            continue
        if isinstance(value, int | float) and not isinstance(value, bool):
            value = round(value * 100, 4) if unit == "%" else value
            result.append({"key": key, "label": label, "value": value, "unit": unit})
    return result


# ---------------------------------------------------------------------------------------
# Stage and outcome rollup
# ---------------------------------------------------------------------------------------


def _check_view(check: dict[str, Any]) -> dict[str, Any]:
    status = check.get("status")
    hint = check_hint(check) if status in {"failed", "missing", "review"} else None
    return {"id": check.get("id"), "label": check.get("label"), "status": status,
            "required": bool(check.get("required", True)), "detail": check.get("detail", ""),
            "step": check.get("step"), "hint": hint}


def _stage_of_check(check: dict[str, Any], steps: list[dict[str, Any]]) -> str | None:
    if check.get("id") in TARGET_CHECKS:
        return None
    if check.get("id") in CHECK_STAGE:
        return CHECK_STAGE[check["id"]]
    step_id = check.get("step")
    if step_id:
        match = next((s for s in steps if s["id"] == step_id), None)
        if match:
            return match["stage"]
    return "gds"


# The timing step of a running build is read once: job id -> (step folder, its failed checks).
_EARLY: dict[str, tuple[str, list[dict[str, Any]]]] = {}


def is_whole_build(job: dict[str, Any]) -> bool:
    return (_is_build(job) and job.get("stage") != "partial"
            and not (job.get("runOptions") or {}).get("toStep"))


def early_findings(job: dict[str, Any], live_run: Path | None) -> list[dict[str, Any]]:
    """The checks that a running build has failed already (build_evidence.early_timing), or had
    failed when it was stopped, read from its folder. Only of a whole build: of a part, a block or
    an experiment nobody waits for a verdict. What cannot be read says nothing."""
    if live_run is None or not is_whole_build(job):
        return []
    try:
        ended = [path.name for path in live_run.iterdir() if EARLY_STEP.match(path.name)
                 and (path / "state_out.json").is_file()]
        if not ended:
            return []
        last = max(ended, key=lambda name: int(name.partition("-")[0]))
        if _EARLY.get(job["id"], ("",))[0] != last:
            found = early_timing(live_run)
            if found is None:
                return []
            if len(_EARLY) >= 32:
                _EARLY.clear()
            _EARLY[job["id"]] = (last, [check.model_dump() for check in found])
        return _EARLY[job["id"]][1]
    except OSError:
        return []


def _asic_stage(stage: str, job: dict[str, Any], status: str, steps: list[dict[str, Any]],
                checks: list[dict[str, Any]], flow_states: dict[str, str],
                per_step: bool = False) -> tuple[str, str, str | None]:
    """(state, detail, what to try next) of one flow stage of a build.

    ``per_step`` says the flow records one directory per step (LibreLane). Then the steps are the
    evidence of a stage, and when none can be read at all the job's own stage markers (which the
    flow manager moves forward from log lines, and which are only as good as that matching) never
    turn a stage green: it reads "unknown"."""
    mine = [s for s in steps if s["stage"] == stage]
    failing = [c for c in checks if c["required"] and c["status"] in {"failed", "missing"}]
    reviews = [c for c in checks if c["status"] == "review"]
    options = job.get("runOptions") or {}
    partial = job.get("stage") == "partial" or bool(options.get("toStep"))
    skipped_all = bool(mine) and all(s["state"] == "skipped" for s in mine)
    if failing:
        first = failing[0]
        more = f" (+{len(failing) - 1} more)" if len(failing) > 1 else ""
        return ("failed", f"{first['label']}: {first['detail']}{more}".strip(),
                first.get("hint"))
    if mine:
        bad = next((s for s in mine if s["state"] in {"failed", "cancelled", "interrupted"}),
                   None)
        if bad:
            what = {"cancelled": "was cancelled", "interrupted": "was interrupted (the daemon "
                    "stopped; outcome unknown)"}.get(bad["state"], "did not finish")
            quote = f" LibreLane says: {bad['message']}" if bad.get("message") else ""
            return ("cancelled" if bad["state"] == "cancelled" else "failed",
                    f"Step {bad['name']} {what}.{quote}", bad.get("hint"))
        if skipped_all:
            return "skipped", "Every step of this stage was skipped on request.", None
        if any(s["state"] == "running" for s in mine):
            return "running", "", None
        if all(s["state"] in {"completed", "skipped"} for s in mine):
            ran = [s for s in mine if s["state"] == "completed"]
            if status in {"running", "queued"} and flow_states.get(stage) == "running":
                return "running", "", None
            if status == "cancelled" and flow_states.get(stage) == "warning":
                # The cancel came between two steps: more of this stage may have been to come.
                return ("cancelled", f"{len(ran)} step(s) completed, then the run was cancelled.",
                        None)
            if reviews:
                return "review", f"{reviews[0]['label']}: {reviews[0]['detail']}", \
                    reviews[0].get("hint")
            return "passed", f"{len(ran)} step(s) completed.", None
        if status in {"running", "queued"}:
            return "running", "", None
        return "failed", "A step of this stage never completed.", None
    # No step of this stage exists in what could be read.
    flow_state = flow_states.get(stage)
    failure = f"The build reports this stage as failed. {job.get('error') or ''}".strip()
    if status == "cancelled" and flow_state == "warning":  # how the flow manager marks it
        return "cancelled", "The run was cancelled during this stage.", None
    if per_step and not steps:
        # Not one step directory of the build was readable (the scratch run cannot be listed, or
        # the daemon lost the build before its output was copied back, or the copy was removed).
        if status in {"running", "queued"}:
            if flow_state == "running":
                return "running", "", None
            if flow_state == "success":
                return "unknown", UNKNOWN_WHY["running"], None
            return "pending", "Not started yet.", None
        if flow_state == "failed":
            return "failed", failure, None
        if status in {"interrupted", "failed", "cancelled"} and flow_state in {
                "success", "running", "warning"}:
            return "unknown", UNKNOWN_WHY["interrupted" if status == "interrupted"
                                          else "stopped"], None
        if status == "succeeded" and not partial and flow_state == "success":
            return "unknown", UNKNOWN_WHY["succeeded"], None
    if status in {"running", "queued"}:
        return (("running", "", None) if flow_state == "running"
                else ("pending", "Not started yet.", None))
    if partial and status == "succeeded":
        target = options.get("toStep") or "the requested step"
        return "skipped", f"Stopped after {target} as requested; later stages did not run.", None
    if flow_state == "failed" and not per_step:
        # A flow without per-step directories: the job's own record is all there is.
        return "failed", failure, None
    if status in {"failed", "cancelled", "interrupted"} and (per_step or flow_state != "success"):
        return ("not_reached", "The run was cancelled before this stage." if status == "cancelled"
                else "An earlier stage failed or the run was stopped before this one.", None)
    if per_step and steps:
        # LibreLane leaves one directory per step and the other stages of this build have theirs,
        # but none belongs to this stage (a step left out of the flow, or skipped on request). The
        # job's own marker is no evidence here: the flow manager turns every idle stage green when
        # LibreLane exits 0, so a stage that never ran read "Passed: this flow records no per-step
        # directories".
        return ("not_run", "No step of this stage is recorded in this build, so nothing shows "
                           "that it ran.", None)
    if flow_state == "success":
        # No step directories (a flow without per-step output): trust the job's own stages.
        if reviews:
            return "review", f"{reviews[0]['label']}: {reviews[0]['detail']}", None
        return "passed", "Completed (this flow records no per-step directories).", None
    return "skipped", "This flow has no steps in this stage.", None


def _flow_stage_states(job: dict[str, Any]) -> dict[str, str]:
    """Our stage -> the job's own stage status (success / running / failed / idle ...)."""
    merged: dict[str, list[str]] = {}
    for stage in job.get("stages", []):
        mapped = FLOW_STAGE.get(stage.get("id", ""))
        if mapped:
            merged.setdefault(mapped, []).append(stage.get("status", "idle"))
    order = ("failed", "running", "warning", "queued", "idle", "success")
    return {mapped: next((s for s in order if s in values), "idle")
            for mapped, values in merged.items()}


def _flow_stage_times(job: dict[str, Any], stage: str) -> tuple[str | None, str | None]:
    starts, ends = [], []
    for item in job.get("stages", []):
        if FLOW_STAGE.get(item.get("id", "")) == stage:
            if item.get("startedAt"):
                starts.append(item["startedAt"])
            if item.get("completedAt"):
                ends.append(item["completedAt"])
    return (min(starts) if starts else None, max(ends) if ends else None)


def _simulation_state(descriptor: dict[str, Any], root: Path, sim: dict[str, Any],
                      status: str | None) -> tuple[str, str]:
    """The state of a simulation and the words of its test. The simulator ends well, too, when the
    test prints that it failed or says nothing of a result: such a run is not green."""
    state = {"succeeded": "passed", "running": "running", "queued": "running",
             "failed": "failed", "cancelled": "cancelled", "interrupted": "failed"}.get(
                 status or "", "failed")
    if state == "passed" and (said := verdict(sim, root, bench_files(descriptor))):
        if said.state != "passed" or not said.checked:
            return "failed" if said.state == "failed" else "review", said.detail
    return state, ""


def _simulation_stage(descriptor: dict[str, Any], root: Path, sim: dict[str, Any] | None,
                      status: str | None, stale: str | None,
                      newest: dict[str, Any] | None) -> dict[str, Any]:
    """``newest``: the simulation that counts for the project now, when it is another one than the
    one that belongs to this build."""
    base: dict[str, Any] = {"id": "simulation", "jobId": sim["id"] if sim else None}
    if sim is None:
        if not descriptor.get("simulation"):
            return {**base, "state": "skipped",
                    "detail": "The project declares no simulation; nothing checks the RTL "
                              "before it is built."}
        return {**base, "state": "not_run",
                "detail": "No simulation of these files has been recorded."}
    state, said = _simulation_state(descriptor, root, sim, status)
    detail = said or {"passed": "The testbench finished without a failure.",
                      "running": "Simulating.", "cancelled": "Cancelled by you.",
                      "failed": sim.get("error") or "The simulation did not complete."}[state]
    if status == "interrupted":
        detail = "The daemon stopped during this simulation; its outcome is unknown."
    if state == "passed" and newest:
        now = "interrupted" if newest["status"] == "interrupted" else _simulation_state(
            descriptor, root, newest, newest["status"])[0]
        detail = "Passed with the files of this build. " + {
            "passed": "The newest test passed, too.", "running": "A newer test is running.",
            "review": "The newest test ended, but it does not count as passed.",
            "interrupted": "The newest test was interrupted."}.get(now, "The newest test failed.")
    return {**base, "state": state, "detail": detail + (f" ({stale}.)" if stale else "")}


def _runs_of_tests(jobs: list[dict[str, Any]], manifest: dict[str, Any] | None,
                   build: dict[str, Any] | None, files_now: freshness.Fingerprint,
                   descriptor: dict[str, Any]) -> list[dict[str, Any] | None]:
    """For each test of a project with several the run that belongs to this record: the one that it
    names, else one of the files of the build, and without a build the one that counts now."""
    named = {(manifest or {}).get("simulationJobId"), *(
        test["jobId"] for test in (manifest or {}).get("tests") or ())}
    found: list[dict[str, Any] | None] = []
    for test, runs in runs_of(jobs, descriptor):
        run = next((job for job in runs if job["id"] in named), None)
        if run is None and manifest is None and build is None:
            run = current_run(runs)
        elif run is None and build is not None and "tests" not in (manifest or {}):
            run = _associated_simulation(runs, build, files_now.of_test(test.name, descriptor),
                                         project_tests.descriptor_of(descriptor, test))
        found.append(run)
    return found


def _tests_stage(project: ProjectInfo, runs: list[dict[str, Any] | None],
                 files_now: dict[str, str], live: set[str] | None, stopped: bool,
                 at_work: dict[str, Any] | None) -> dict[str, Any]:
    """The stage of the simulation of a project with several tests, from the row that also the
    overview shows (tests_row.py). ``runs``: the one of each test. ``stopped``: the person stopped
    the run of this record. ``at_work``: its list of tests, when it runs now."""
    root = Path(project.root)
    mine = [job for job in runs if job]
    parts = simulation_rows(project, [
        {**job, "logs": _with_logs(root, job).get("logs") or []}
        | ({"status": "failed", "stage": UNOWNED_STAGE}
           if _effective_status(job, live) == "interrupted" else {}) for job in mine], files_now)
    old = [part for part in parts if part["state"] == "stale"]
    row = one_row(parts := as_they_ended(parts), at_work)
    if row["state"] == "running":
        old = []   # that an earlier result is old is said when nothing runs any more
    waits = {test["name"]: test["state"] for test in (at_work or {}).get("tests", ())}

    def of(part: dict[str, Any]) -> dict[str, Any]:
        state, detail = part["state"], part["detail"]
        if state == "passed" and not part.get("checked", True):
            state = "review"
        elif part.get("status") == "cancelled":
            state = "cancelled"
        elif not part.get("job"):
            detail = "This test did not run."
            if waits.get(part["label"]) == "running":
                state, detail = "running", "It is starting."
            elif waits.get(part["label"]) == "waiting":
                detail = "It waits for its turn."
        return {"name": part["label"], "state": state, "detail": detail, "jobId": part.get("job")}

    tests = [of(part) for part in parts]
    state = "review" if row["state"] == "passed" and not row["checked"] else row["state"]
    if state == "not_run" and (stopped or any(test["state"] == "cancelled" for test in tests)):
        state = "cancelled"
    stale = f" ({old[0]['staleReason']}.)" if old else ""
    if old and len(old) < len(parts):
        stale = f" ({some_names(old)}: {old[0]['staleReason']}.)"
    artifacts = [
        {"name": f"{test['name']}: {item['name']}", "step": None, "path": item["path"],
         "bytes": None, "mediaType": item.get("mediaType", ""), "jobId": job["id"],
         "role": "waveform" if item["name"].endswith(".vcd") else "log"}
        for test, job in zip(tests, runs, strict=True) if job for item in job.get("artifacts", [])]
    begun = [job["startedAt"] for job in mine if job.get("startedAt")]
    ends = [job["completedAt"] for job in mine if job.get("completedAt")]
    return {
        "state": state, "detail": row["detail"] + stale, "tests": tests,
        "jobId": next((test["jobId"] for test in tests if test["state"] == state), None),
        "startedAt": min(begun, key=_stamp, default=None),
        "completedAt": max(ends, key=_stamp, default=None) if state != "running" else None,
        "artifacts": artifacts[:MAX_ARTIFACTS_PER_STAGE],
        "artifactsTruncated": max(0, len(artifacts) - MAX_ARTIFACTS_PER_STAGE),
        "stale": old[0]["staleReason"] if old else None}


def _toolchain(*jobs: dict[str, Any] | None) -> dict[str, str]:
    tools: dict[str, str] = {}
    for job in jobs:
        for name, version in ((job or {}).get("toolVersions") or {}).items():
            if name != "cpuResources" and version:
                tools[name] = str(version)
    return tools


def _technology(descriptor: dict[str, Any], build: dict[str, Any] | None,
                checks: list[dict[str, Any]]) -> dict[str, Any]:
    asic = descriptor.get("asic") or {}
    pdk = asic.get("pdk")
    profile = pdks.node(pdk) if pdk else None
    flow = asic.get("flow", "librelane")
    info: dict[str, Any] = {"pdk": pdk, "scl": asic.get("scl"), "flow": flow,
                            "recordedPdk": ((build or {}).get("toolVersions") or {}).get("pdk")}
    if profile is None:
        info["known"] = False
        return info
    digital = profile.domains.get("digital")
    info.update({
        "known": True, "title": profile.title, "process": profile.process,
        "status": profile.status, "fabricable": profile.fabricable,
        "pinnedRevision": profile.librelane_pin,
        "digital": {"status": digital.status, "detail": digital.detail} if digital else None,
        "notes": list(profile.notes),
        "checksRecorded": [c["id"] for c in checks],
        "foundryDeck": profile.klayout_drc_asset,
    })
    if flow == "orfs" or profile.status == "learning":
        info["scope"] = ("Learning flow: routing DRC and timing only. Results are estimates "
                         "and are never accepted for fabrication.")
    return info


def _cancelled_after(job: dict[str, Any]) -> str:
    started, ended = _stamp(job.get("startedAt")), _stamp(job.get("completedAt"))
    seconds = (ended - started).total_seconds()
    known = started > _stamp(None) and seconds >= 1
    return f"Cancelled by you{f' after {human_duration(seconds)}' if known else ''}."


def _build_outcome(build: dict[str, Any] | None, status: str | None,
                   stale: str | None,
                   failed_step: dict[str, Any] | None = None) -> dict[str, Any]:
    base = {"id": "build", "label": "Build checks",
            "meaning": "NanoMuck's fail-closed acceptance of this run's own tool results."}
    if build is None:
        return {**base, "state": "not_run", "detail": "No build of these files is recorded."}
    evidence = build.get("buildEvidence")
    if status in {"running", "queued"}:
        return {**base, "state": "running", "detail": "The build waits in line."
                if status == "queued" else "The build is still running."}
    if status == "interrupted":
        return {**base, "state": "failed",
                "detail": "The daemon stopped during this build; its outcome is unknown."}
    if status == "cancelled":
        return {**base, "state": "cancelled", "detail": _cancelled_after(build)}
    if build.get("stage") == "partial" and not evidence:
        target = (build.get("runOptions") or {}).get("toStep") or "the requested step"
        return {**base, "state": "not_run", "partial": True,
                "detail": f"Stopped after {target} as requested. Partial runs are never judged "
                          "for acceptance. Run the whole flow to get build checks."}
    if not evidence or (status == "failed" and stopped_early(evidence)):
        detail = str(build.get("error") or "The build did not produce evidence.").strip()
        if failed_step:
            if detail[-1:] not in {".", "!", "?", ":"}:
                detail += "."  # "LibreLane exited with code 2." then the step, not run together
            detail += (f" The step that did not finish: {failed_step['name']} "
                       f"(stage {failed_step['stage']})."
                       + (f" LibreLane says: {failed_step['message']}"
                          if failed_step.get("message") else ""))
        return {**base, "state": "failed", "detail": detail,
                "hint": (failed_step or {}).get("hint")}
    checks = [c for c in evidence.get("checks", []) if c.get("id") not in TARGET_CHECKS]
    counts: dict[str, int] = {}
    for check in checks:
        counts[check.get("status", "")] = counts.get(check.get("status", ""), 0) + 1
    if evidence.get("accepted") and not checks:
        # "Accepted" with not one result behind it is a claim, not evidence: the build was not
        # judged as far as this record can show, and the header says so (incomplete).
        return {**base, "state": "not_run", "counts": counts,
                "scope": evidence.get("scope", "fabrication"), "stale": stale,
                "detail": "The build is marked accepted, but no check result is recorded with "
                          "it, so nothing here shows what was checked."}
    if evidence.get("accepted"):
        state = "review" if counts.get("review") else "passed"
        detail = ("Accepted: every required check recorded a passing result"
                  + (f"; {counts['review']} item(s) need your review." if counts.get("review")
                     else "."))
        if found := corner_table.missed(build):
            many = counts["review"] != 1
            detail = ("Build completed: every enforced check recorded a passing result. Missed in "
                      f"cases that are only analysed: {corner_table.missed_said(found)}. "
                      f"{counts['review']} item{'s' * many} need{'s' * (not many)} your review.")
            base["missed"] = True
    else:
        blocking = [c for c in checks if c.get("required") and c.get("status") in
                    {"failed", "missing"}]
        state = "failed"
        detail = build.get("error") or "Not accepted."
        if blocking:
            said = [f"{counts.get('passed', 0)} of {len(checks)} checks passed",
                    *(f"{counts[key]} {words}" for key, words in
                      (("review", "to review"), ("not_performed", "not performed"))
                      if counts.get(key)),
                    f"{len(blocking)} open: " + ", ".join(
                        f"{c.get('label')} ({c.get('status')})" for c in blocking[:4])
                    + (f" and {len(blocking) - 4} more" if len(blocking) > 4 else "")]
            detail = f"Not accepted. {', '.join(said)}."
    if evidence.get("scope") == "learning":
        detail += " Learning scope: never accepted for fabrication."
    return {**base, "state": state, "detail": detail, "counts": counts,
            "scope": evidence.get("scope", "fabrication"), "stale": stale}


def _target_outcome(descriptor: dict[str, Any], build: dict[str, Any] | None,
                    status: str | None) -> dict[str, Any]:
    base = {"id": "target", "label": "Target precheck",
            "meaning": "The shuttle's own official precheck, run on its pinned PDK revision."}
    name = None
    if tinytapeout.target_of(descriptor):
        name = f"Tiny Tapeout {tinytapeout.shuttle_of(descriptor).shuttle}"
    elif wafer_space.target_of(descriptor):
        name = wafer_space.run_of(descriptor).title
    if name is None:
        return {**base, "state": "not_applicable", "target": None,
                "detail": "The project declares no shuttle target, so no target precheck "
                          "applies. The build checks are the only automated gate."}
    check = next((c for c in ((build or {}).get("buildEvidence") or {}).get("checks", [])
                  if c.get("id") in TARGET_CHECKS), None)
    if check is None or status in {"running", "queued"}:
        return {**base, "state": "not_run", "target": name,
                "detail": f"The {name} precheck has not run on a finished build of these files."}
    state = {"passed": "passed", "failed": "failed"}.get(check.get("status", ""), "not_run")
    return {**base, "state": state, "target": name, "detail": check.get("detail", ""),
            "check": _check_view(check)}


def acceptance_path(root: Path, job_id: str) -> Path:
    """Where the outcome of a build is saved, inside the project: ``_inside_root`` resolves links,
    so a project whose ``.wafersmith`` points elsewhere cannot make the daemon write (or read)
    outside it. Raises ProjectError for a path that leaves the project."""
    return ProjectService._inside_root(  # noqa: SLF001
        str(root), (ACCEPTANCE_DIR / f"{job_id}.json").as_posix())


def _external_outcome(root: Path, build: dict[str, Any] | None,
                      gds_sha: str | None) -> dict[str, Any]:
    base = {"id": "external", "label": "External fabrication acceptance",
            "meaning": "A foundry or shuttle operator accepting this exact design. Only they "
                       "can say it; no local tool can."}
    record = None
    if build is not None:
        try:
            record = read_record(acceptance_path(root, build["id"]), max_bytes=64 * 1024, drop=())
        except (ProjectError, OSError):
            record = None
    if not isinstance(record, dict):
        return {**base, "state": "not_established", "record": None,
                "detail": "Not established. A passing build and precheck are not an "
                          "acceptance. Record the operator's decision here once you have it."}
    changed = bool(record.get("gdsSha256") and gds_sha and record["gdsSha256"] != gds_sha)
    return {**base, "state": "self_reported", "record": record, "stale": changed,
            "detail": (f"You recorded “{record.get('status')}” "
                       f"({record.get('reference') or 'no reference'}). NanoMuck cannot "
                       "verify it."
                       + (" The GDS has changed since; this record is about an older layout."
                          if changed else ""))}


def record_external_outcome(project: ProjectInfo, projects: ProjectService, job_id: str,
                            status: str, reference: str, notes: str) -> dict[str, Any]:
    """Save an outcome the user reports from the shuttle operator or foundry."""
    if status not in {"submitted", "accepted", "rejected"}:
        raise PipelineError("Status must be submitted, accepted or rejected")
    if not re.fullmatch(r"[A-Za-z0-9_-]+", job_id):
        raise PipelineError("Invalid build id")
    root = Path(project.root)
    build = next((j for j in load_jobs(project) if j["id"] == job_id and _is_build(j)), None)
    if build is None or build.get("status") not in {"succeeded", "failed"}:
        raise PipelineError("Only a finished ASIC build can carry an external outcome")
    gds = _find_gds(root, build)
    record = {"schemaVersion": 1, "jobId": job_id, "status": status,
              "reference": reference.strip()[:300], "notes": notes.strip()[:2000],
              "recordedAt": datetime.now(UTC).isoformat(), "recordedBy": "user",
              "gdsSha256": gds["sha256"] if gds else None, "verifiedByNanoMuck": False}
    path = acceptance_path(root, job_id)  # refuses a path that leaves the project
    path.parent.mkdir(parents=True, exist_ok=True)
    projects._atomic_write(path, json.dumps(record, indent=2) + "\n")  # noqa: SLF001
    return record


def _find_gds(root: Path, build: dict[str, Any] | None,
              top: str | None = None) -> dict[str, Any] | None:
    """The run's final GDS (the one named after the top module when there are several)."""
    if build is None:
        return None
    run = run_dir(root, build)
    candidates = sorted((run / "final" / "gds").glob("*.gds")) if run.is_dir() else []
    if not candidates:
        return None
    path = next((p for p in candidates if p.stem == top), candidates[0])
    # The flow names the file after its top cell. That is not always the design's top: a whole
    # chip for wafer.space is chip_top, with the design (chip_core) inside.
    return {"jobId": build["id"], "path": path.relative_to(root).as_posix(), "name": path.name,
            "bytes": path.stat().st_size, "sha256": _sha256(path), "top": path.stem}


# ---------------------------------------------------------------------------------------
# The record
# ---------------------------------------------------------------------------------------


def _manifest_dir(root: Path, run_id: str) -> Path:
    return root / PIPELINES_DIR / run_id


MANIFEST_STATUSES = ("running", "succeeded", "failed", "cancelled", "interrupted")
MAX_MANIFEST_BYTES = 256 * 1024
MAX_TESTS = 64
_RUN_ID = re.compile(r"pl-[0-9a-f]{12}")
_JOB_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")


def _short(value: Any, limit: int) -> str | None:
    return value[:limit] if isinstance(value, str) else None


def _is_test(entry: Any) -> bool:
    return (isinstance(entry, dict) and isinstance(entry.get("name"), str)
            and 0 < len(entry["name"]) <= project_tests.NAME_LIMIT and "jobId" in entry
            and (entry["jobId"] is None or isinstance(entry["jobId"], str)
                 and bool(_JOB_ID.fullmatch(entry["jobId"]))))


def _clean_manifest(data: dict[str, Any], run_id: str, root: Path) -> dict[str, Any] | None:
    """The manifest as the daemon wrote it, or None for a file that is not one.

    A manifest is a file of the project and so of whoever made the project: the same checks as a
    job record apply (it names this folder and its own directory), and only the fields the daemon
    writes are kept, with the types it writes. Without that a single odd file (a number where a
    time belongs, a list where a job id belongs, megabytes of padding) made every pipeline route
    answer 500 or echo the padding."""
    named = data.get("projectRoot")
    try:
        names_this_folder = isinstance(named, str) and Path(named) == root
    except ValueError:  # an embedded NUL or similar: not a path
        names_this_folder = False
    if data.get("id") != run_id or not names_this_folder:
        return None
    created, status = data.get("createdAt"), data.get("status")
    if not isinstance(created, str) or status not in MANIFEST_STATUSES:
        return None
    options = data.get("options") if isinstance(data.get("options"), dict) else {}
    step = options.get("toStep")
    clean: dict[str, Any] = {
        "schemaVersion": 1, "id": run_id, "projectRoot": str(root),
        "descriptorPath": _short(data.get("descriptorPath"), 1024) or "",
        "createdAt": created[:64], "completedAt": _short(data.get("completedAt"), 64),
        "status": status,
        "phase": data.get("phase") if data.get("phase") in {"simulation", "build", "done"}
        else "done",
        "options": {"simulate": options.get("simulate") is True,
                    "toStep": step[:80] if isinstance(step, str) else None},
        "error": _short(data.get("error"), 2000),
    }
    for key in ("simulationJobId", "asicJobId"):
        value = data.get(key)
        clean[key] = value if isinstance(value, str) and _JOB_ID.fullmatch(value) else None
    tests = data.get("tests")   # of a project with several of them
    if isinstance(tests, list) and 0 < len(tests) <= MAX_TESTS and all(map(_is_test, tests)):
        clean["tests"] = [{"name": test["name"], "jobId": test["jobId"]} for test in tests]
    flow = data.get("flow")
    if isinstance(flow, str) and re.fullmatch(r"[a-z0-9_-]{1,40}", flow):
        clean["flow"] = flow
    if data.get("cancelRequested") is True:  # the run did not obey: it was already finished
        clean["cancelRequested"] = True
    # A run that waits for Windows, and then for Linux.
    waits = data.get("waits")
    if (isinstance(waits, dict) and isinstance(waits.get("since"), str)
            and waits.get("for") in (windows_wait.WINDOWS, windows_wait.LINUX)):
        clean["waits"] = {"for": waits["for"], "since": waits["since"][:64]}
    if isinstance(data.get("environment"), dict):
        clean["environment"] = data["environment"]
    return clean


def _read_manifest_file(path: Path, root: Path) -> dict[str, Any] | None:
    data = read_record(path, max_bytes=MAX_MANIFEST_BYTES, drop=())
    return _clean_manifest(data, path.parent.name, root) if data is not None else None


def read_manifest(root: Path, run_id: str) -> dict[str, Any] | None:
    if not _RUN_ID.fullmatch(run_id):
        return None
    return _read_manifest_file(_manifest_dir(root, run_id) / "pipeline.json", root)


def manifests(root: Path) -> list[dict[str, Any]]:
    base = root / PIPELINES_DIR
    found = []
    try:
        paths = sorted(base.glob("pl-*/pipeline.json")) if base.is_dir() else []
    except OSError:
        paths = []
    for path in paths:
        if not _RUN_ID.fullmatch(path.parent.name):
            continue
        manifest = _read_manifest_file(path, root)
        if manifest is not None:
            found.append(manifest)
    return sorted(found, key=lambda item: _stamp(item.get("createdAt")), reverse=True)


def _effective_manifest(manifest: dict[str, Any] | None,
                        live: set[str] | None) -> dict[str, Any] | None:
    """A manifest that says running but is not executing in this daemon was interrupted."""
    if (manifest and manifest.get("status") == "running" and live is not None
            and manifest.get("id") not in live):
        return {**manifest, "status": "interrupted",
                "error": "The daemon stopped during this run; its outcome is unknown."}
    return manifest


def _associated_simulation(jobs: list[dict[str, Any]], build: dict[str, Any],
                           files_now: dict[str, str], descriptor: dict[str, Any]) -> dict | None:
    """The simulation that counts of exactly the files the build used (none if it never ran), as
    far as a simulation reads them: the timing file, for example, is not one of them."""
    def read(job: dict[str, Any]) -> dict[str, str]:
        return freshness.read_by("simulation", job.get("inputFingerprint"), files_now, descriptor)

    wanted = read(build)
    return current_run(job for job in jobs if job.get("kind") == "simulation"
                       and not job.get("experiment") and read(job) == wanted)


def overall_status(states: list[str], judged: str, *, build_missing: bool, sim_missing: bool,
                   stale: bool, manifest_status: str | None = None,
                   cancelled: bool = False) -> str:
    """The one-word state of a record: running, cancelled, failed, not_run, stale, review, passed
    or incomplete, from what was JUDGED.

    ``judged`` is the state of the build-checks outcome. The green words need it: ``passed`` when
    the build was judged and passed, ``review`` when it was judged and accepted with items to look
    at (or passed while a stage, such as the inputs without a constraints file, asks for a look).
    A stage that says "review" in a run whose build was never judged (a partial run stopped on
    request, a simulation with no build of these files) used to head the record "Passed, needs
    review" under a sentence claiming the build checks passed; it is ``incomplete``: some stages
    have results and there is no verdict.

    ``cancelled`` says that the person stopped the build (without a build: the simulation). That is
    no failure of the design; one that was found before the cancel still is."""
    if "running" in states or judged == "running" or manifest_status == "running":
        return "running"
    if "failed" in states or judged == "failed" or manifest_status == "failed":
        return "failed"
    if cancelled or manifest_status == "cancelled":
        return "cancelled"
    if build_missing and sim_missing:
        return "not_run"
    if stale:
        return "stale"
    if judged == "review" or (judged == "passed" and "review" in states):
        return "review"
    if judged == "passed":
        return "passed"
    return "incomplete"


def build_pipeline(project: ProjectInfo, projects: ProjectService, *,
                   run_id: str | None = None,
                   live_job_ids: set[str] | None = None,
                   live_pipeline_ids: set[str] | None = None,
                   catalogue_steps: list[dict[str, str]] | None = None,
                   scratch_root: Path | Callable[[], Path | None] | None = None,
                   at_work: Callable[[], dict[str, Any] | None] | None = None
                   ) -> dict[str, Any]:
    """The record of one run. ``run_id`` is a pipeline id (``pl-…``), an ASIC build id
    (``asic-…``) or None for the newest run: the newest of the builds and the pipeline runs (a
    pipeline run whose simulation failed has no build, and is still the latest run).

    ``scratch_root`` is where the runtime keeps running builds as a path this process can read
    (the same value ``GET /jobs/{id}/steps`` uses); it is only read, and only for a build that is
    running or was lost before its output was copied into the project. ``at_work`` gives the list
    of tests that the project runs now (tests_run.py)."""
    root = Path(project.root)
    descriptor = project.descriptor
    jobs = load_jobs(project)
    by_id = {job["id"]: job for job in jobs}
    manifest: dict[str, Any] | None = None
    sim: dict[str, Any] | None = None
    build: dict[str, Any] | None = None
    link = "none"
    if run_id and run_id.startswith("pl-"):
        manifest = read_manifest(root, run_id)
        if manifest is None:
            raise PipelineError(f"No pipeline run {run_id} in this project")
    elif run_id:
        build = by_id.get(run_id)
        if build is None or not _is_build(build):
            raise PipelineError(f"No ASIC build {run_id} in this project")
        manifest = next((m for m in manifests(root) if m.get("asicJobId") == run_id), None)
    else:
        # A build that nobody is executing any more counts like one that failed.
        known = {job["id"]: job if _effective_status(job, live_job_ids) != "interrupted"
                 else {**job, "status": "failed"} for job in jobs if _is_build(job)}
        chosen = current_run(known.values())
        build = by_id[chosen["id"]] if chosen else None
        saved = manifests(root)
        if build is not None and build.get("status") != "cancelled":
            # The run of a build that does not count, and a cancelled one, stay in the list only.
            others = known.keys() - {build["id"]}
            newest = next((m for m in saved if m.get("status") != "cancelled"
                           and m.get("asicJobId") not in others), None)
        else:
            newest = saved[0] if saved else None
        if newest is not None and (build is None or _stamp(newest.get("createdAt"))
                                   > _stamp(build.get("createdAt"))):
            manifest, build = newest, None  # a run newer than every build: it is the latest run
        elif build is not None:
            manifest = next((m for m in saved if m.get("asicJobId") == build["id"]), None)
    manifest = _effective_manifest(manifest, live_pipeline_ids)
    if manifest is not None:
        sim = by_id.get(manifest.get("simulationJobId") or "")
        build = build or by_id.get(manifest.get("asicJobId") or "")
        link = "pipeline"
    files_now = projects.input_fingerprint(project)
    # A run of a test that is not in the project any more speaks for nothing.
    own = next((found for _test, found in runs_of(jobs, descriptor)), [
        job for job in jobs if job.get("kind") == "simulation" and not job.get("experiment")])
    newest_sim: dict[str, Any] | None = None
    tests_stage: dict[str, Any] = {}
    listed: dict[str, Any] | None = None
    if project_tests.several(descriptor):
        sims = _runs_of_tests(jobs, manifest, build, files_now, descriptor)
        listed = at_work() if at_work else None
        if listed and (manifest or build) and (
                manifest is None or listed["pipeline"] != manifest["id"]):
            listed = None   # it belongs to another run than this one
        tests_stage = _tests_stage(project, sims, files_now, live_job_ids,
                                   (manifest or {}).get("status") == "cancelled", listed)
        sim = by_id.get(tests_stage["jobId"] or "") or next(filter(None, sims), None)
        link = "fingerprint" if sim and manifest is None and build is not None else link
    else:
        if manifest is not None and "tests" in manifest:   # the project had several tests then
            named = {test["jobId"] for test in manifest["tests"]}
            sim = next((job for job in own if job["id"] in named), None)
        if build is not None and sim is None:
            sim = _associated_simulation(own, build, files_now, descriptor)
            link = "fingerprint" if sim is not None else link
        if build is None and manifest is None:
            # Nothing built yet: the simulation that counts, if any, still has a story to tell.
            sim = current_run(own)
        sims = [sim]
        newest_sim = current_run(own) if build and sim else None
    if newest_sim:
        newest_sim = None if newest_sim["id"] == sim["id"] else {
            **newest_sim, "status": _effective_status(newest_sim, live_job_ids)}
    build_status = _effective_status(build, live_job_ids) if build else None
    sim_status = _effective_status(sim, live_job_ids) if sim else None
    build_stale = freshness.staleness(build, descriptor, files_now) if build else None
    if build and timing_check.part_run(build):
        build_stale = timing_check.out_of_date(project, build, build_stale)
    sim_stale = freshness.staleness(sim, descriptor, files_now) if sim else None
    if tests_stage:
        sim_status, sim_stale = tests_stage["state"], tests_stage.pop("stale")

    run = run_dir(root, build) if build else None
    has_project_run = bool(run and run.is_dir())
    going = build_status in {"running", "queued"}
    live_run = None
    # The runtime's scratch copy is read for a build that is still running (even when the project
    # already holds a partial copy of it, see step_run) and for one the daemon lost before its
    # output was copied. A function is asked only now: finding the scratch folder asks the
    # runtime, which a finished build never needs.
    if build and (going or (build_status == "interrupted" and not has_project_run)):
        where = scratch_root() if callable(scratch_root) else scratch_root
        live_run = live_run_directory(SimpleNamespace(id=build["id"]), where)  # type: ignore[arg-type]
    steps_source = ("runtime" if live_run is not None
                    else "project" if has_project_run else "none")
    steps = (read_steps(root, build, build_status or "", catalogue_steps, live_run)
             if build else [])
    evidence = (build or {}).get("buildEvidence") or {}
    checks = [_check_view(c) for c in evidence.get("checks", [])]
    for view in checks:
        view["hint"] = repair_advice.told(root, build or {}, view, view["hint"])["hint"]
    stage_checks: dict[str, list[dict[str, Any]]] = {stage: [] for stage in STAGE_IDS}
    for raw, view in zip(evidence.get("checks", []), checks, strict=True):
        target = _stage_of_check(raw, steps)
        if target:
            stage_checks[target].append(view)
    if build and (going or build_status == "cancelled"):
        # A stopped build is never judged, so what it had found by then is said here.
        stage_checks["timing"] += map(_check_view, early_findings(
            build, live_run if going else run))
    flow_states = _flow_stage_states(build) if build else {}
    final = _final_metrics(run) if has_project_run and run else {}
    job_id = build["id"] if build else None
    per_step = ((descriptor.get("asic") or {}).get("flow") or "librelane") == "librelane"

    stages: list[dict[str, Any]] = []
    for stage_id, label, meaning in STAGES:
        entry: dict[str, Any] = {"id": stage_id, "label": label, "meaning": meaning,
                                 "jobId": None, "steps": [], "checks": [], "metrics": [],
                                 "artifacts": [], "artifactsTruncated": 0,
                                 "seconds": None, "startedAt": None, "completedAt": None}
        if stage_id == "simulation" and tests_stage:
            entry.update(tests_stage)
        elif stage_id == "simulation":
            entry.update(_simulation_stage(descriptor, root, sim, sim_status, sim_stale,
                                           newest_sim))
            if sim:
                entry["startedAt"], entry["completedAt"] = sim.get("startedAt"), sim.get(
                    "completedAt")
                entry["artifacts"] = [
                    {"name": a["name"], "step": None, "path": a["path"], "bytes": None,
                     "mediaType": a.get("mediaType", ""), "jobId": sim["id"],
                     "role": "waveform" if a["name"].endswith(".vcd") else "log"}
                    for a in sim.get("artifacts", [])]
        elif stage_id == "inputs":
            entry.update(_inputs_stage(descriptor, build, files_now, stage_checks["inputs"],
                                       build_stale, root))
        elif build is None:
            entry.update({"state": "not_run", "detail": "No build has run yet."})
        else:
            mine = [s for s in steps if s["stage"] == stage_id]
            state, detail, hint = _asic_stage(stage_id, build, build_status or "", steps,
                                              stage_checks[stage_id], flow_states, per_step)
            entry.update({"state": state, "detail": detail, "hint": hint, "jobId": job_id,
                          "steps": mine, "checks": stage_checks[stage_id],
                          "seconds": round(sum(s["seconds"] or 0 for s in mine), 3) or None})
            entry["startedAt"], entry["completedAt"] = _flow_stage_times(build, stage_id)
            if steps_source != "none":
                entry["metrics"] = _stage_metrics(root, live_run, job_id, mine, stage_id, final)
                artifacts: list[dict[str, Any]] = []
                for step in mine:
                    artifacts.extend(_step_artifacts(root, live_run, step, job_id))
                if stage_id == "gds" and has_project_run and run is not None:
                    artifacts = _final_artifacts(root, run, job_id) + artifacts
                entry["artifactsTruncated"] = max(0, len(artifacts) - MAX_ARTIFACTS_PER_STAGE)
                entry["artifacts"] = artifacts[:MAX_ARTIFACTS_PER_STAGE]
        if stale_note := (sim_stale if stage_id == "simulation" else
                          build_stale if stage_id not in {"inputs"} and build else None):
            entry["stale"] = stale_note
        stages.append(entry)

    gds = _find_gds(root, build, (descriptor.get("design") or {}).get("top"))
    failed_step = next((s for s in steps if s["state"] == "failed"), None)
    outcomes = [_build_outcome(build, build_status, build_stale, failed_step),
                _target_outcome(descriptor, build, build_status),
                _external_outcome(root, build, gds["sha256"] if gds else None)]
    states = [s["state"] for s in stages]
    # An older simulation is said at its own stage: it makes no build out of date.
    head_stale = build_stale if build else sim_stale
    overall = overall_status(states, outcomes[0]["state"], build_missing=build is None,
                             sim_missing=sim is None, stale=bool(head_stale),
                             manifest_status=(manifest or {}).get("status"),
                             cancelled=(build_status if build else sim_status) == "cancelled")
    asic = descriptor.get("asic") or {}
    created = (manifest or {}).get("createdAt") or (build or sim or {}).get("createdAt")
    return {
        "schemaVersion": SCHEMA_VERSION,
        "id": (manifest or {}).get("id") or (build or {}).get("id") or (sim or {}).get("id"),
        "source": "pipeline" if manifest else "build" if build else "simulation",
        "link": link,
        "projectName": descriptor.get("name"),
        "top": (descriptor.get("design") or {}).get("top"),
        "flow": asic.get("flow"), "pdk": asic.get("pdk"), "scl": asic.get("scl"),
        "createdAt": created,
        "completedAt": (build or sim or {}).get("completedAt"),
        "status": overall,
        "stale": head_stale,
        "jobs": {"simulation": sim["id"] if sim else None,
                 "build": build["id"] if build else None},
        # How the build job ended as far as this daemon knows ("interrupted": its owner is gone).
        "buildStatus": build_status,
        "waits": waits_for(_with_logs(root, build))
        if build and build_status == "queued" else None,
        # What a build does after LibreLane's last step, when only its log says that it goes on.
        "now": doing_now(_with_logs(root, build)) if build and build_status == "running"
        and build.get("stage") in {"drc_lvs", "gds"} else
        {"text": windows_wait.text(manifest["waits"]["for"]), "since": manifest["waits"]["since"]}
        if manifest and manifest.get("waits") and manifest["status"] == "running" else None,
        "waitedSeconds": _waited(build),
        # Where the steps were read from: "project" (the saved run), "runtime" (the runtime's
        # scratch copy of a build that is still going or was lost) or "none" (nothing readable).
        "stepsSource": steps_source,
        "manifest": manifest,
        "stages": stages,
        # The tests that run now: until the first of them has a run, "jobs" names one from before.
        **({"testList": {"id": listed["id"], "createdAt": listed["createdAt"],
                         "stopping": bool(listed.get("stopping"))}} if listed else {}),
        "outcomes": outcomes,
        "tools": _toolchain(*sims, build),
        # The toolchain this run resolved (environment.json beside its artifacts): the bundle or
        # "unpinned", the lock, the exact versions. "unrecorded" for a run that predates locks.
        "environment": run_environment(root, build, manifest),
        "technology": _technology(descriptor, build, evidence.get("checks", [])),
        "gds": gds,
        # A build that has just been queued has recorded no command yet.
        "command": next(iter((build or {}).get("commands") or []), None),
    }


def _inputs_stage(descriptor: dict[str, Any], build: dict[str, Any] | None,
                  files_now: dict[str, str], checks: list[dict[str, Any]],
                  stale: str | None, root: Path) -> dict[str, Any]:
    recorded = freshness.files_of((build or {}).get("inputFingerprint")) if build else {}
    files = recorded or freshness.files_of(files_now)
    asic = descriptor.get("asic") or {}
    sdc = asic.get("sdc")
    artifacts = [{"name": name, "step": None, "path": name, "bytes": None, "mediaType": "",
                  "role": "sdc" if name.endswith(".sdc") else "source",
                  "jobId": (build or {}).get("id"), "sha256": digest}
                 for name, digest in sorted(files.items())]
    failing = [c for c in checks if c["required"] and c["status"] in {"failed", "missing"}]
    review = [c for c in checks if c["status"] == "review"]
    if not files:
        state, detail = "failed", "The project lists no source files."
    elif failing:
        state, detail = "failed", f"{failing[0]['label']}: {failing[0]['detail']}"
    elif review:
        state, detail = "review", f"{review[0]['label']}: {review[0]['detail']}"
    elif not sdc and (given := next((c for c in checks if c["id"] == "constraints"
                                     and c["status"] == "passed"), None)):
        # A target brings its own constraints: the build read them and found them complete.
        state, detail = "passed", f"{len(files)} file(s). {given['detail']}"
    elif not sdc and wafer_space.target_of(descriptor):
        unused = sorted(path.name for path in (root / "constraints").glob("*.sdc"))
        state, detail = "passed", (
            f"{len(files)} file(s). The frame of wafer.space brings its own timing file "
            "(chip_top.sdc)."
            + (f" constraints/{unused[0]} is not used." if len(unused) == 1 else
               f" The {len(unused)} timing files in constraints/ are not used." if unused else ""))
    elif not sdc:
        state, detail = "review", ("No project constraints file: the flow applies its generic "
                                   "clock and I/O assumptions.")
    elif "chip" in descriptor and (
            record := ((build or {}).get("toolVersions") or {}).get("constraints")) != sdc:
        # The pins of a chip have other names than the ports of the design inside.
        state, detail = "review", (
            f"{sdc} {NOT_PINS}, so the build does not use it; see Chip & pads."
            if unused_timing(record) == sdc else
            f"{sdc} is used only when it names the pins of the chip; see Chip & pads.")
    else:
        state, detail = "passed", f"{len(files)} file(s); constraints {sdc}."
    # The timing file of the project can name another period than the settings, and it counts.
    period = (clock_source(ProjectInfo(root=str(root), descriptorPath="", descriptor=descriptor))
              or {}).get("periodNs")
    return {"state": state, "detail": detail, "jobId": (build or {}).get("id"),
            "artifacts": artifacts,
            "metrics": ([{"key": "clock", "label": f"Clock {(asic.get('clock') or {}).get('port')}",
                          "value": period, "unit": "ns"}] if period else []),
            "checks": checks, **({"stale": stale} if stale else {})}


def list_runs(project: ProjectInfo, projects: ProjectService, *,
              live_job_ids: set[str] | None = None,
              live_pipeline_ids: set[str] | None = None) -> list[dict[str, Any]]:
    """Every run that can be reopened: pipeline runs and builds, newest first."""
    root = Path(project.root)
    jobs = load_jobs(project)
    runs: list[dict[str, Any]] = []
    covered: set[str] = set()
    for manifest in (_effective_manifest(m, live_pipeline_ids) or {} for m in manifests(root)):
        covered.add(manifest.get("asicJobId") or "")
        build = next((j for j in jobs if j["id"] == manifest.get("asicJobId")), None)
        runs.append({"id": manifest["id"], "source": "pipeline",
                     "createdAt": manifest.get("createdAt"),
                     "status": manifest.get("status"),
                     "buildJobId": manifest.get("asicJobId"),
                     "simulationJobId": manifest.get("simulationJobId"),
                     "buildStatus": _effective_status(build, live_job_ids) if build else None,
                     "waitedSeconds": _waited(build),
                     "toStep": manifest.get("options", {}).get("toStep"),
                     "partial": bool((build or {}).get("stage") == "partial")})
    for job in jobs:
        if _is_build(job) and job["id"] not in covered:
            status = _effective_status(job, live_job_ids)
            runs.append({"id": job["id"], "source": "build", "createdAt": job.get("createdAt"),
                         "status": status, "buildJobId": job["id"], "simulationJobId": None,
                         "buildStatus": status, "waitedSeconds": _waited(job),
                         "toStep": (job.get("runOptions") or {}).get("toStep"),
                         "partial": job.get("stage") == "partial"})
    return sorted(runs, key=lambda item: _stamp(item.get("createdAt")), reverse=True)
