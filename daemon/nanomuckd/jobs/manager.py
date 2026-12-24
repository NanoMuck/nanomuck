from __future__ import annotations

import asyncio
import re
from collections.abc import Iterable, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

from nanomuckd import failures
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.events import EventHub
from nanomuckd.freshness import settings_digest
from nanomuckd.models import EventEnvelope, FlowError, Job, ProjectInfo
from nanomuckd.projects import ProjectService
from nanomuckd.runtime.base import RuntimeUnavailable
from nanomuckd.runtime.suite import project_suite
from nanomuckd.start_checks import remarks

# What is said of a saved record that reads queued or running and that nobody is executing.
UNOWNED_STAGE = "owner_unavailable"
UNOWNED_ERROR = "Saved run has no attached owner; outcome unknown. Inspect logs before rerunning."


def bench_id(descriptor: dict, kind: str) -> str | None:
    """The testbench of a simulation run: the digital top module, or the circuit that ngspice gets
    (the drawing before the circuit file, as in adapters/ngspice.py)."""
    if kind == "simulation":
        value = (descriptor.get("simulation") or {}).get("top")
    elif kind == "analog_simulation":
        analog = descriptor.get("analog") or {}
        value = analog.get("schematic") or analog.get("netlist")
    else:
        return None
    return str(value)[:240] if value else None


def _keeps(manager, job_id: str, project: ProjectInfo) -> bool:
    """Whether the job a manager (JobManager or FlowJobManager) holds under ``job_id`` stays when
    ``project`` is opened: it is this folder's, or it is still executing or saving. A finished
    job is saved before its task ends, so replacing one loses nothing."""
    held = manager._jobs.get(job_id)  # noqa: SLF001
    if held is None:
        return False
    task = manager._tasks.get(job_id)  # noqa: SLF001
    return (held.projectRoot == project.root or held.status in {"queued", "running"}
            or (task is not None and not task.done()))


def copies(jobs: Iterable[Job], root: str | None = None, logs: int | None = None) -> list[Job]:
    """Copies for a reader outside: of one project folder, and with the last ``logs`` lines of each
    log only. The lines that are left out are never copied: a long build has thousands."""
    return [
        (
            job
            if logs is None
            else job.model_copy(update={"logs": job.logs[-logs:] if logs > 0 else []})
        ).model_copy(deep=True)
        for job in jobs
        if root is None or job.projectRoot == root
    ]


@contextmanager
def starting(manager, project: ProjectInfo) -> Iterator[str]:
    """The id of a job that ``manager`` (JobManager or FlowJobManager) begins to create. The tools
    are asked and the inputs are read before the job exists: until then ``_starting`` says that
    something begins, and a cancel is kept for it."""
    job_id = f"{manager.job_prefix}-{uuid4().hex[:12]}"
    manager._starting[job_id] = project  # noqa: SLF001
    manager._cancel[job_id] = asyncio.Event()  # noqa: SLF001
    try:
        yield job_id
    finally:
        del manager._starting[job_id]  # noqa: SLF001
        if job_id not in manager._jobs:  # noqa: SLF001
            del manager._cancel[job_id]  # noqa: SLF001


class JobManager:
    def __init__(
        self,
        adapter,
        events: EventHub,
        projects: ProjectService,
        *,
        job_prefix: str = "sim",
        job_kind: str = "simulation",
    ) -> None:
        self.adapter = adapter
        self.events = events
        self.projects = projects
        self.job_prefix = job_prefix
        self.job_kind = job_kind
        self._jobs: dict[str, Job] = {}
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._cancel: dict[str, asyncio.Event] = {}
        self._starting: dict[str, ProjectInfo] = {}

    @project_suite
    async def create_simulation(
        self, project: ProjectInfo, *, experiment: dict[str, str] | None = None, adapter=None
    ) -> Job:
        with starting(self, project) as job_id:
            return await self._create(job_id, project, experiment, adapter or self.adapter)

    async def _create(self, job_id: str, project: ProjectInfo,
                      experiment: dict[str, str] | None, selected_adapter) -> Job:
        self.load_history(project)
        tool = await selected_adapter.probe()
        if not tool.available:
            raise SimulationFailed(tool.detail)
        job = Job(
            id=job_id,
            kind=self.job_kind,
            projectRoot=project.root,
            projectName=project.descriptor["name"],
            toolVersions={tool.name: tool.version or "unknown"},
            inputFingerprint=await asyncio.to_thread(self.projects.input_fingerprint, project),
            settingsDigest=settings_digest(project.descriptor, self.job_kind),
            benchId=bench_id(project.descriptor, self.job_kind),
            experiment=experiment,
            remarks=await asyncio.to_thread(remarks, project, self.projects, self.job_kind),
        )
        cancel = self._cancel[job.id]
        self.projects.keep_good(project)
        self._jobs[job.id] = job
        await self._save(job)
        await self._emit("job.created", job)
        self._tasks[job.id] = asyncio.create_task(self._run(job, project, cancel, selected_adapter))
        return job.model_copy(deep=True)

    def load_history(self, project: ProjectInfo) -> None:
        """Restore this manager's records without touching another process's files."""
        directory = Path(project.root) / ".wafersmith" / "runs"
        for record in directory.glob("*/job.json"):
            # The id must be the name of its folder: the record of another manager need not be read.
            name = record.parent.name
            if not re.fullmatch(r"[A-Za-z0-9_-]+", name) or not name.startswith(
                self.job_prefix + "-"
            ):
                continue
            try:
                safe = self.projects._inside_root(
                    project.root, record.relative_to(project.root).as_posix()
                )
                job = Job.model_validate_json(safe.read_text(encoding="utf-8"))
                if (
                    job.projectRoot != project.root
                    or job.kind != self.job_kind
                    or job.id != name
                    or _keeps(self, job.id, project)
                ):
                    continue
                if job.status in {"queued", "running"}:
                    job.status = "failed"
                    job.stage = UNOWNED_STAGE
                    job.error = UNOWNED_ERROR
                # A finished job of another folder with this id gives way to the folder just
                # opened: a copy built on its own can hold a run of the same id.
                self._tasks.pop(job.id, None)
                self._cancel.pop(job.id, None)
                self._jobs[job.id] = job
            except (OSError, ValueError):
                # One malformed or unsafe record must not prevent project opening.
                continue

    def active(self) -> bool:
        return any(job.status in {"queued", "running"} for job in self._jobs.values())

    async def wait(self, job_id: str) -> Job | None:
        """Wait for a job owned by this process to reach a terminal state."""
        task = self._tasks.get(job_id)
        if task is not None:
            await asyncio.shield(task)
        return self.get(job_id)

    def list(self, root: str | None = None, logs: int | None = None) -> list[Job]:
        """The runs, newest first; ``root`` and ``logs`` as in ``copies``."""
        return copies(
            sorted(self._jobs.values(), key=lambda item: item.createdAt, reverse=True), root, logs
        )

    def get(self, job_id: str) -> Job | None:
        job = self._jobs.get(job_id)
        return job.model_copy(deep=True) if job else None

    async def cancel(self, job_id: str) -> Job | None:
        job = self._jobs.get(job_id)
        if not job:
            if job_id in self._starting:
                self._cancel[job_id].set()
            return None
        if job.status in {"queued", "running"}:
            self._cancel[job_id].set()
            await self._append_log(job, "[nanomuck] Cancellation requested")
        return job.model_copy(deep=True)

    async def _run(
        self, job: Job, project: ProjectInfo, cancel: asyncio.Event, adapter=None
    ) -> None:
        adapter = adapter or self.adapter
        job.status = "running"
        job.startedAt = datetime.now(UTC)
        await self._update(job)

        async def on_stage(stage: str, command: list[str] | None) -> None:
            job.stage = stage  # type: ignore[assignment]
            if command:
                route = getattr(
                    getattr(adapter, "runtime", None), "command", lambda value: value
                )
                selected = route(command)
                job.commands.append(selected)
                await self._append_log(job, f"$ {' '.join(selected)}")
            await self._update(job)

        async def on_log(line: str) -> None:
            await self._append_log(job, line)

        try:
            artifacts = await adapter.run(job, project, cancel, on_stage, on_log)
            if cancel.is_set():
                job.status = "cancelled"
                job.error = "Cancelled by user"
            else:
                job.status = "succeeded"
                job.artifacts = artifacts
            job.stage = "complete"
        except (SimulationFailed, RuntimeUnavailable, OSError, ValueError, TimeoutError) as error:
            self._fail(job, error)
            await self._append_log(job, f"[nanomuck] {error}")
        except Exception as error:  # noqa: BLE001 - never leave a job "running" on a bug
            self._fail(job, f"Internal error in NanoMuck: {type(error).__name__}: {error}",
                       "unknown")
            await self._append_log(job, f"[nanomuck] {job.error}")
        finally:
            job.completedAt = datetime.now(UTC)
            # Persist before announcing: listeners (the chip guide, the UI) read job.json.
            await self._save(job)
            await self._emit("job.completed", job)
            await self._emit("job.updated", job)

    @staticmethod
    def _fail(job: Job, error: Exception | str, category: str = "runtime") -> None:
        """What stopped the run, with the step in which it did: ``stage`` reads "complete" then."""
        stage, job.status, job.stage, job.error = job.stage, "failed", "complete", str(error)
        job.errorDetails = FlowError(**failures.details(
            error, stage=stage, tool=next(iter(job.toolVersions), job.kind), category=category,
            log=f".wafersmith/runs/{job.id}/job.json"))

    async def _append_log(self, job: Job, line: str) -> None:
        job.logs.append(line)
        if len(job.logs) > 5000:
            del job.logs[: len(job.logs) - 5000]
        await self.events.publish(
            EventEnvelope(type="job.log", payload={"jobId": job.id, "line": line})
        )

    async def _update(self, job: Job) -> None:
        await self._save(job)
        await self._emit("job.updated", job)

    async def _emit(self, event_type: str, job: Job) -> None:
        await self.events.publish(
            EventEnvelope(type=event_type, payload={"job": job.model_dump(mode="json")})
        )

    async def _save(self, job: Job) -> None:
        path = Path(job.projectRoot) / ".wafersmith" / "runs" / job.id / "job.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        content = job.model_dump_json(indent=2) + "\n"
        await asyncio.to_thread(self.projects._atomic_write, path, content)  # noqa: SLF001
