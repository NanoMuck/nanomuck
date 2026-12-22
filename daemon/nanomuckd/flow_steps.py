"""Expose every LibreLane step of an ASIC run for manual inspection and debugging."""

from __future__ import annotations

import os
import re
import shlex
from pathlib import Path
from typing import Any

from nanomuckd.earlier_name import scratch_directory
from nanomuckd.models import Job

STEP_DIR = re.compile(r"^(\d+)-([a-z0-9_-]+)$")
TEXT_SUFFIXES = {".log", ".rpt", ".json", ".tcl", ".sdc", ".txt", ".v", ".def", ".lef", ".drc",
                 ".xml", ".spice", ".abc", ".cfg", ".yaml", ".yml", ".sh", ".csv", ".lib", ""}
MEDIA = {".png": "image/png", ".gds": "application/octet-stream",
         ".odb": "application/octet-stream", ".json": "application/json"}
MAX_FILES_PER_STEP = 120


def media_type(path: Path) -> str:
    if path.suffix in MEDIA:
        return MEDIA[path.suffix]
    return "text/plain" if path.suffix.lower() in TEXT_SUFFIXES else "application/octet-stream"


def run_directory(job: Job) -> Path:
    return Path(job.projectRoot) / ".wafersmith" / "runs" / job.id / "design" / "runs" / job.id


LIVE_PREFIX = "live/"


def live_run_directory(job: Job, scratch_root: Path | None) -> Path | None:
    """Where LibreLane writes a running build: the runtime's scratch directory. The project
    receives a copy only when the build ends, so a live view reads this one."""
    if scratch_root is None:
        return None
    # The second name: a build that 0.5.0-rc.4 began and that was interrupted.
    for name in (f"nanomuck-flow-{job.id}", f"wafersmith-flow-{job.id}"):
        run = scratch_root / name / "runs" / job.id
        try:
            if run.is_dir():
                return run
        except OSError:
            continue
    return None


def _normalize(step_id: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", step_id.lower())


def _read(path: Path, limit: int = 8192) -> str | None:
    try:
        with path.open(encoding="utf-8", errors="replace") as handle:
            return handle.read(limit)
    except OSError:
        return None


def is_readable_file(path: Path) -> bool:
    """Path.is_file() that never raises. LibreLane 3.1 leaves links between a run's files, and
    Windows answers a Linux link with an error (WinError 1920) instead of "not a file"."""
    return os.path.isfile(path)


def list_steps(job: Job, catalogue_steps: list[dict[str, str]] | None = None,
               live_run: Path | None = None) -> dict[str, Any]:
    """Every step directory of a build. While the build runs and the project has no copy
    yet, ``live_run`` (the scratch run directory) is listed instead and file paths start
    with ``live/`` (served from the scratch directory by the artifact route)."""
    root = Path(job.projectRoot)
    run = run_directory(job)
    live = not run.is_dir() and live_run is not None
    if live:
        run = live_run  # type: ignore[assignment]

    def rel(path: Path) -> str:
        return (LIVE_PREFIX + path.relative_to(run).as_posix() if live
                else path.relative_to(root).as_posix())
    known = {}
    for step in catalogue_steps or []:
        known.setdefault(_normalize(step["id"]), step)
    result: dict[str, Any] = {
        "jobId": job.id,
        "status": job.status,
        "runDirectory": (f"/tmp/nanomuck-flow-{job.id}/runs/{job.id} (live)" if live
                         else run.relative_to(root).as_posix() if run.is_dir() else None),
        "live": live,
        "scratchAlias": scratch_directory(job.id, run),
        "command": job.commands[0] if job.commands else None,
        "steps": [],
        "flowFiles": [],
    }
    if not run.is_dir():
        return result
    directories = sorted(
        (d for d in run.iterdir() if STEP_DIR.match(d.name) and d.is_dir()),
        key=lambda d: int(STEP_DIR.match(d.name)[1]),  # type: ignore[index]
    )
    for index, directory in enumerate(directories):
        match = STEP_DIR.match(directory.name)
        assert match is not None
        slug = re.sub(r"-\d+$", "", match[2])  # repeated steps get a "-N" suffix
        step = known.get(_normalize(slug))
        files = []
        for path in sorted(directory.iterdir()):
            if is_readable_file(path):
                files.append(path)
        reports = directory / "reports"
        if reports.is_dir():
            files.extend(sorted(p for p in reports.rglob("*") if is_readable_file(p)))
        completed = (directory / "state_out.json").is_file()
        last = index == len(directories) - 1
        if completed:
            status = "completed"
        elif last and job.status == "running":
            status = "running"
        elif last and job.status in {"failed", "cancelled"}:
            status = "failed" if job.status == "failed" else "cancelled"
        else:
            status = "incomplete"
        runtime = _read(directory / "runtime.txt", 64)
        result["steps"].append({
            "index": int(match[1]),
            "directory": rel(directory),
            "slug": match[2],
            "id": step["id"] if step else None,
            "name": step["name"] if step else match[2].replace("-", " "),
            "status": status,
            # LibreLane occasionally records a negative runtime for the first step.
            "runtime": runtime.strip() if runtime and not runtime.strip().startswith("-") else None,
            "commands": _read(directory / "COMMANDS"),
            "files": [
                {"name": path.relative_to(directory).as_posix(),
                 "path": rel(path),
                 "mediaType": media_type(path),
                 "bytes": path.stat().st_size}
                for path in files[:MAX_FILES_PER_STEP]
            ],
            "truncatedFiles": max(0, len(files) - MAX_FILES_PER_STEP),
        })
    for name in ("flow.log", "error.log", "warning.log", "resolved.json"):
        path = run / name
        if path.is_file():
            result["flowFiles"].append({
                "name": name, "path": rel(path),
                "mediaType": media_type(path), "bytes": path.stat().st_size,
            })
    return result


def debug_commands(job: Job, step: dict[str, Any], linux_run_dir: str) -> dict[str, str]:
    """Shell commands for manual debugging of one step, shown in the IDE and terminal.

    They use the scratch alias so the absolute paths recorded by LibreLane resolve.
    """
    alias_dir = (f"{scratch_directory(job.id, run_directory(job))}/runs/{job.id}/"
                 f"{Path(step['directory']).name}")
    step_id = step.get("id") or "<StepId>"
    quoted = shlex.quote(alias_dir)
    # The step folder is inside the project: it must not supply the "librelane" that "-m" imports.
    # PYTHONSAFEPATH does that on Python 3.11 and later; older Pythons ignore it.
    python = "PYTHONSAFEPATH=1 librelane-python"
    return {
        "cd": f"cd {quoted}",
        "eject": (f"cd {quoted} && {python} -m librelane.steps eject "
                  f"--id {shlex.quote(step_id)} -c config.json -i state_in.json -o eject-run.sh"),
        "rerun": (f"cd {quoted} && {python} -m librelane.steps run "
                  f"--id {shlex.quote(step_id)} -c config.json -i state_in.json "
                  "-o rerun-$(date +%s)"),
        "projectRunDirectory": linux_run_dir,
    }
