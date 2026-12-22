"""Run one project-relative Python script in the managed runtime: bounded and recorded.

This executes project code with the user's permissions inside the managed runtime. It is only
ever started by an explicit user action (the IDE asks first); nothing opens, imports or builds a
project by running a script. The runner is a convenience for shipped, trusted lab scripts and is
not a sandbox: the limits below bound time and output, and the manifest records what changed.

* ``python3 -I -B`` in the project root, wrapped in ``timeout -s KILL <seconds>`` (default 60,
  at most 300). ``-I`` keeps the user's environment and the script's directory off ``sys.path``;
  ``-B`` keeps ``__pycache__`` out of the project.
* stdout and stderr arrive merged. The job log gets a capped copy, ``output.log`` the same copy,
  and a run that prints more than ``HARD_OUTPUT_CHARS`` is stopped.
* ``script-manifest.json`` records the script (path, SHA-256), arguments, interpreter version,
  exit code, duration and the SHA-256 of every file under the project, outside ``.wafersmith/``,
  that changed, appeared or disappeared during the run (at most ``MAX_MANIFEST_FILES`` entries).
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import os
import re
import time
from collections import deque
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from pathlib import Path

from pydantic import BaseModel, ConfigDict, Field

from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.earlier_name import RUN_FOLDER
from nanomuckd.models import Job, JobArtifact, ProjectInfo, ToolStatus
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime.base import RuntimeUnavailable

DEFAULT_TIMEOUT_SECONDS = 60
MAX_TIMEOUT_SECONDS = 300
MAX_ARGS = 16
MAX_ARG_CHARS = 256
MAX_SCRIPT_BYTES = 1024 * 1024
MAX_LOG_LINES = 2000
MAX_LOG_CHARS = 256 * 1024
MAX_LINE_CHARS = 2000
HARD_OUTPUT_CHARS = 16 * 1024 * 1024
TAIL_LINES = 12
MAX_MANIFEST_FILES = 200
MAX_SCAN_FILES = 20000
PRE_HASH_FILE_BYTES = 4 * 1024 * 1024
PRE_HASH_BUDGET_BYTES = 256 * 1024 * 1024
POST_HASH_FILE_BYTES = 64 * 1024 * 1024
# What wsl.exe, a Linux shell or asyncio report when `timeout -s KILL` kills its own group.
KILLED_STATUSES = {9, 124, 137, -9}
# The first character is never "-" so the path cannot be read as an interpreter option.
SCRIPT_PATH = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.+-]*(?:/[A-Za-z0-9_+-][A-Za-z0-9_.+-]*)*")
ARG = re.compile(r"[A-Za-z0-9_./:=,+@%-]+")
RUN_NOTE = (
    "Project code ran with the user's permissions inside the managed runtime. Only files under "
    "the project folder (outside .wafersmith/) are tracked; effects elsewhere are not recorded."
)


class ScriptRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    descriptorPath: str
    script: str = Field(min_length=1, max_length=240)
    args: list[str] = Field(default_factory=list)
    timeoutSeconds: int = Field(default=DEFAULT_TIMEOUT_SECONDS, ge=1, le=MAX_TIMEOUT_SECONDS)


def validate_args(args: list[str]) -> list[str]:
    """Arguments reach the script as separate argv items, never through a shell; the narrow
    character set also keeps them safe across the Windows command line that carries them."""
    if len(args) > MAX_ARGS:
        raise ProjectError(f"At most {MAX_ARGS} script arguments are allowed")
    for argument in args:
        if not isinstance(argument, str) or not argument:
            raise ProjectError("Script arguments must be non-empty strings")
        if len(argument) > MAX_ARG_CHARS or not ARG.fullmatch(argument):
            raise ProjectError(
                f"Script argument {argument[:40]!r} is not allowed: use letters, digits and "
                f"_ . / : = , + @ % - only, at most {MAX_ARG_CHARS} characters")
    return list(args)


def validate_script(projects: ProjectService, project: ProjectInfo,
                    script: str) -> tuple[Path, str]:
    """The script's absolute path and its project-relative POSIX name, or ProjectError."""
    if not isinstance(script, str) or not SCRIPT_PATH.fullmatch(script):
        raise ProjectError(
            "Script must be a project-relative path of letters, digits and _ . + - / only: no "
            "spaces, drive letters, absolute paths, '..' or segments that start with a dot "
            "(so nothing under .wafersmith/ either)")
    if not script.endswith(".py"):
        raise ProjectError("Script must be a .py file")
    path = projects._inside_root(project.root, script)  # noqa: SLF001
    if not path.is_file():
        raise ProjectError(f"Script does not exist or is not a regular file: {script}")
    # A link inside the project may lead to another project file: run and record that one.
    relative = path.relative_to(Path(project.root).resolve()).as_posix()
    if not SCRIPT_PATH.fullmatch(relative) or path.suffix != ".py":
        raise ProjectError("Script resolves to a path that cannot be run (unsupported name)")
    if path.stat().st_size > MAX_SCRIPT_BYTES:
        raise ProjectError("Script is larger than 1 MiB")
    return path, relative


def relabel_run(job: Job, label: str) -> None:
    """Name the run for what it is: script and synthesis jobs share the digital kind."""
    marker = " · Digital verification · "
    if job.runName and marker in job.runName:
        job.runName = job.runName.replace(marker, f" · {label} · ", 1)


def sha256_file(path: Path, limit: int | None = None) -> str | None:
    """SHA-256 of a file's bytes; None when it is unreadable or larger than ``limit``."""
    try:
        if limit is not None and path.stat().st_size > limit:
            return None
        digest = hashlib.sha256()
        with path.open("rb") as handle:
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                digest.update(chunk)
        return digest.hexdigest()
    except OSError:
        return None


class Snapshot:
    """Size, modification time and (for small files) SHA-256 of every project file."""

    def __init__(self) -> None:
        self.files: dict[str, tuple[int, int, str | None]] = {}
        self.truncated = False


def snapshot_project(root: Path, *, hashing: bool = True) -> Snapshot:
    """Walk the project outside the folders of runs, without following links."""
    result = Snapshot()
    budget = PRE_HASH_BUDGET_BYTES if hashing else 0
    for directory, names, files in os.walk(root, followlinks=False):
        names[:] = sorted(name for name in names if name not in {".wafersmith", RUN_FOLDER})
        for name in sorted(files):
            if len(result.files) >= MAX_SCAN_FILES:
                result.truncated = True
                return result
            path = Path(directory, name)
            try:
                if path.is_symlink():
                    continue
                stat = path.stat()
            except OSError:
                continue
            digest = None
            if hashing and stat.st_size <= PRE_HASH_FILE_BYTES and stat.st_size <= budget:
                digest = sha256_file(path, PRE_HASH_FILE_BYTES)
                budget -= stat.st_size
            result.files[path.relative_to(root).as_posix()] = (
                stat.st_size, stat.st_mtime_ns, digest)
    return result


def changed_files(root: Path, before: Snapshot) -> dict:
    """What the run changed, appeared or removed since ``before`` (hashes taken now)."""
    after = snapshot_project(root, hashing=False)  # stat only; hash just what differs
    entries: list[dict] = []
    rewritten = 0
    for relative in sorted(after.files):
        size, mtime, _ = after.files[relative]
        previous = before.files.get(relative)
        if previous is not None and previous[:2] == (size, mtime):
            continue
        digest = sha256_file(root / relative, POST_HASH_FILE_BYTES)
        if previous is not None and previous[2] is not None and previous[2] == digest:
            rewritten += 1
            continue
        entries.append({"path": relative, "change": "created" if previous is None else "modified",
                        "bytes": size, "sha256": digest,
                        "beforeSha256": previous[2] if previous is not None else None})
    entries.extend({"path": relative, "change": "deleted", "bytes": None, "sha256": None,
                    "beforeSha256": before.files[relative][2]}
                   for relative in sorted(set(before.files) - set(after.files)))
    entries.sort(key=lambda item: item["path"])
    return {
        "changed": entries[:MAX_MANIFEST_FILES],
        "total": len(entries),
        "truncated": len(entries) > MAX_MANIFEST_FILES,
        "unchangedRewrites": rewritten,
        "scanTruncated": before.truncated or after.truncated,
        "excluded": [".wafersmith"],
    }


class BoundedOutput:
    """Merged script output: a capped copy for the log, a tail for errors, a hard stop."""

    def __init__(self, on_log: Callable[[str], Awaitable[None]], stop: Callable[[], None],
                 *, max_lines: int = MAX_LOG_LINES, max_chars: int = MAX_LOG_CHARS,
                 hard_chars: int = HARD_OUTPUT_CHARS) -> None:
        self._on_log, self._stop = on_log, stop
        self.max_lines, self.max_chars, self.hard_chars = max_lines, max_chars, hard_chars
        self.lines = 0
        self.chars = 0
        self.shown: list[str] = []
        self.shown_chars = 0
        self.truncated = False
        self.exceeded = False
        self.tail: deque[str] = deque(maxlen=TAIL_LINES)

    async def __call__(self, line: str) -> None:
        self.lines += 1
        self.chars += len(line) + 1
        if self.exceeded:
            return
        if self.chars > self.hard_chars:
            self.exceeded = True
            self._stop()
            return
        if line.strip():
            self.tail.append(line[:MAX_LINE_CHARS])
        if self.truncated:
            return
        clipped = line if len(line) <= MAX_LINE_CHARS else line[:MAX_LINE_CHARS] + " [line cut]"
        if len(self.shown) >= self.max_lines or self.shown_chars + len(clipped) > self.max_chars:
            self.truncated = True
            await self._on_log("[nanomuck] Script output limit reached: further lines are "
                               "counted but not shown (see script-manifest.json).")
            return
        self.shown.append(clipped)
        self.shown_chars += len(clipped) + 1
        await self._on_log(clipped)

    def text(self) -> str:
        note = ""
        if self.truncated or self.exceeded:
            note = (f"[nanomuck] output truncated: {self.lines} lines, {self.chars} "
                    "characters in total; only the beginning is shown\n")
        return "\n".join(self.shown) + ("\n" if self.shown else "") + note

    def tail_text(self, limit: int = 1500) -> str:
        text = "\n".join(self.tail)
        return text if len(text) <= limit else "..." + text[-limit:]


class ScriptRunner:
    """JobManager adapter (job_kind "digital_verification", job_prefix "script")."""

    def __init__(self, runtime, projects: ProjectService, request: ScriptRequest | None = None,
                 *, clock: Callable[[], float] = time.monotonic,
                 max_output_chars: int = HARD_OUTPUT_CHARS) -> None:
        self.runtime, self.projects, self.request, self.clock = runtime, projects, request, clock
        self.max_output_chars = max_output_chars

    async def probe(self) -> ToolStatus:
        version = await self.runtime.tool_version("python3")
        return ToolStatus(
            name="python3",
            available=bool(version),
            version=version,
            detail=("Python 3 is ready in the managed runtime."
                    if version else "python3 is not available in the managed runtime: scripts "
                                    "cannot run until it is installed."),
        )

    async def run(self, job: Job, project: ProjectInfo, cancel: asyncio.Event,
                  on_stage, on_log) -> list[JobArtifact]:
        request = self.request
        if request is None:
            raise ProjectError("No script was requested")
        root = Path(project.root).resolve()
        script_path, relative = validate_script(self.projects, project, request.script)
        args = validate_args(request.args)
        limit = request.timeoutSeconds
        script_sha = sha256_file(script_path)
        version = job.toolVersions.get("python3") or await self.runtime.tool_version("python3")
        directory = root / ".wafersmith" / "runs" / job.id
        directory.mkdir(parents=True, exist_ok=True)
        relabel_run(job, f"Script {relative}")
        job.runOptions = {"script": relative, "args": args, "timeoutSeconds": limit}
        command = ["timeout", "-s", "KILL", str(limit), "python3", "-I", "-B", relative, *args]

        before = await asyncio.to_thread(snapshot_project, root)
        stop = asyncio.Event()

        async def relay() -> None:
            await cancel.wait()
            stop.set()

        output = BoundedOutput(on_log, stop.set, hard_chars=self.max_output_chars)
        started_at = datetime.now(UTC)
        await on_stage("run", command)
        watcher = asyncio.create_task(relay())
        started = self.clock()
        try:
            result = await self.runtime.run(command, root, output, stop)
        except RuntimeUnavailable as error:
            raise SimulationFailed(str(error)) from error
        finally:
            watcher.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await watcher
        seconds = self.clock() - started
        cancelled = result.cancelled and not output.exceeded
        timed_out = (not result.cancelled and result.returncode in KILLED_STATUSES
                     and seconds >= limit)

        files = await asyncio.to_thread(changed_files, root, before)
        manifest = {
            "schemaVersion": 1,
            "script": {"path": relative, "sha256": script_sha},
            "args": args,
            "interpreter": {"name": "python3", "version": version, "flags": ["-I", "-B"]},
            "command": command,
            "timeoutSeconds": limit,
            "exitCode": result.returncode,
            "timedOut": timed_out,
            "cancelled": cancelled,
            "outputLimitExceeded": output.exceeded,
            "seconds": round(seconds, 3),
            "startedAt": started_at.isoformat(),
            "completedAt": datetime.now(UTC).isoformat(),
            "output": {"lines": output.lines, "characters": output.chars,
                       "shownLines": len(output.shown), "truncated": output.truncated},
            "files": files,
            "scope": RUN_NOTE,
        }
        self.projects._atomic_write(  # noqa: SLF001
            directory / "script-manifest.json", json.dumps(manifest, indent=2) + "\n")
        self.projects._atomic_write(directory / "output.log", output.text())  # noqa: SLF001
        artifacts = [
            JobArtifact(name=name, path=(directory / name).relative_to(root).as_posix(),
                        mediaType="application/json" if name.endswith(".json") else "text/plain")
            for name in ("script-manifest.json", "output.log")
        ]
        job.artifacts = artifacts
        if cancelled:
            return artifacts
        tail = output.tail_text()
        detail = f"\n{tail}" if tail else ""
        if output.exceeded:
            size = (f"{self.max_output_chars // (1024 * 1024)} MiB"
                    if self.max_output_chars >= 1024 * 1024 else f"{self.max_output_chars} bytes")
            raise SimulationFailed(
                f"Script output exceeded {size} and the run was stopped{detail}")
        if timed_out:
            raise SimulationFailed(f"Script timed out after {limit} s and was killed{detail}")
        if result.returncode != 0:
            raise SimulationFailed(f"Script exited with status {result.returncode}{detail}")
        return artifacts
