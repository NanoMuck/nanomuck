from __future__ import annotations

import asyncio
import re
from collections.abc import Iterable, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

from nanomuckd import failures, project_tests, tests_row, windows_wait
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.events import EventHub
from nanomuckd.freshness import settings_digest
from nanomuckd.models import EventEnvelope, FlowError, Job, ProjectInfo
from nanomuckd.projects import ProjectService
from nanomuckd.runtime.base import RuntimeUnavailable, unless_stopped
from nanomuckd.runtime.suite import project_suite
from nanomuckd.start_checks import remarks, unread_number

# What is said of a saved record that reads queued or running and that nobody is executing.
UNOWNED_STAGE = "owner_unavailable"
UNOWNED_ERROR = "NanoMuck stopped while this was running: outcome unknown. Start it again."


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
def starting(manager, project: ProjectInfo, stop: asyncio.Event | None = None) -> Iterator[str]:
    """The id of a job that ``manager`` (JobManager or FlowJobManager) begins to create. The tools
    are asked and the inputs are read before the job exists: until then ``_starting`` says that
    something begins, and a cancel is kept for it. ``stop``: that of the list or the pipeline to
    which the job belongs; it is the job's own, too."""
    job_id = f"{manager.job_prefix}-{uuid4().hex[:12]}"
    manager._starting[job_id] = project  # noqa: SLF001
    manager._cancel[job_id] = stop or asyncio.Event()  # noqa: SLF001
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
        # The other simulators, by the word that a project file has for them. A test can name one.
        self.adapters: dict[str, Any] = {}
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
        self, project: ProjectInfo, *, experiment: dict[str, str] | None = None, adapter=None,
        test: str | None = None, stop: asyncio.Event | None = None, seed: int | None = None,
        measure: bool = False
    ) -> Job:
        """``test``: the name of the one to run, else it is the first. The run gets the project as
        this test sees it, so nothing behind here knows that there are others. ``stop``: see
        ``starting``. ``seed``: the random number of this one run, in place of the one that the
        settings of the test give. ``measure``: count which lines of the design the test reaches,
        when its simulator can."""
        whole, chosen = project, None
        if self.job_kind == "simulation" and (tests := project_tests.tests_of(project.descriptor)):
            chosen = tests[0] if test is None else project_tests.named(project.descriptor, test)
            if chosen is None:
                raise SimulationFailed(project_tests.unknown(test))
            adapter = adapter or self.adapters.get(chosen.settings.get("engine"))
            project = project_tests.view(project, chosen)
        with starting(self, project, stop) as job_id:
            self.load_history(project)
            record = chosen and project_tests.record_of(
                whole.descriptor, chosen, await self._number(whole, chosen, seed))
            return await self._create(job_id, project, experiment, adapter or self.adapter, record,
                                      measure)

    async def _number(self, project: ProjectInfo, test: project_tests.ProjectTest,
                      asked: int | None) -> int | None:
        """The random number of a run that begins now, None for a test without one."""
        wanted = test.settings.get("seed") if asked is None else asked
        if wanted != "new":
            return None if wanted is None else int(wanted)   # JSON can say 5.0
        done = sorted((job for job in self._jobs.values() if job.projectRoot == project.root
                       and job.status in {"succeeded", "failed"} and job.stage != UNOWNED_STAGE),
                      key=lambda job: job.createdAt, reverse=True)
        again = await asyncio.to_thread(
            tests_row.number_again, done, project.descriptor, test, Path(project.root))
        return again or project_tests.new_number()

    async def _create(self, job_id: str, project: ProjectInfo,
                      experiment: dict[str, str] | None, selected_adapter,
                      test: dict[str, Any] | None = None, measure: bool = False) -> Job:
        cancel = self._cancel[job_id]
        # Until Windows has said which Linux it has, no tool can be asked: the run waits for it with
        # its log and Stop (``_run``), and not in front of a button that does nothing. One that was
        # stopped has no tool either: its job is there, and it ends as cancelled.
        tool = None if await windows_wait.is_silent(
            getattr(selected_adapter, "runtime", None)) else await unless_stopped(
                cancel, self._tool(selected_adapter, project))
        options = getattr(selected_adapter, "run_options", None)  # of a run with choices of its own
        job = Job(
            id=job_id,
            kind=self.job_kind,
            projectRoot=project.root,
            projectName=project.descriptor["name"],
            toolVersions={tool.name: tool.version or "unknown"} if tool else {},
            inputFingerprint=await asyncio.to_thread(self.projects.input_fingerprint, project),
            settingsDigest=settings_digest(project.descriptor, self.job_kind),
            benchId=bench_id(project.descriptor, self.job_kind),
            experiment=experiment,
            test=test,
            runOptions=options(project) if options else {"measure": True} if measure and getattr(
                selected_adapter, "measures", False) else None,
            remarks=await asyncio.to_thread(self._remarks, project, selected_adapter, test),
        )
        self.projects.keep_good(project)
        self._jobs[job.id] = job
        await self._save(job)
        await self._emit("job.created", job)
        self._tasks[job.id] = asyncio.create_task(self._run(job, project, cancel, selected_adapter))
        return job.model_copy(deep=True)

    def _remarks(self, project: ProjectInfo, adapter,
                 test: dict[str, Any] | None) -> list[dict[str, str]]:
        """What the run has to say with its result. ``adapter``: the simulator that this run has,
        which can be another one than its test names."""
        numbered = test and test.get("seed") and getattr(adapter, "engine", None) == "icarus"
        # The digital checks share a kind, and not each of them uses the values of the parameters.
        kind = self.job_prefix if self.job_kind == "digital_verification" else self.job_kind
        return remarks(project, self.projects, kind) + (
            unread_number(project, self.projects) if numbered else [])

    @staticmethod
    async def _tool(adapter, project: ProjectInfo):
        # Each kit brings some of the tools for its layouts: only those of this one count.
        tool = await (adapter.probe((project.descriptor.get("layout") or {}).get("pdk"))
                      if getattr(adapter, "by_kit", False) else adapter.probe())
        if not tool.available:
            raise SimulationFailed(tool.detail)
        return tool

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
            # A run of a list is stopped by the list, too: once is enough to read.
            if (said := "[nanomuck] Cancellation requested") not in job.logs:
                await self._append_log(job, said)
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

        async def on_wait(what: str) -> None:
            await on_log(f"[nanomuck] {windows_wait.text(what)} Stop ends the run.")
            await self._update(job)

        try:
            if not job.toolVersions and (tool := await windows_wait.ask(
                    adapter.runtime, lambda: self._tool(adapter, project), cancel.is_set,
                    on_wait)):
                job.toolVersions = {tool.name: tool.version or "unknown"}
                # The files that it reads are those of now.
                job.inputFingerprint = await asyncio.to_thread(
                    self.projects.input_fingerprint, project)
            # After a Stop during the waiting there is no tool that could be started.
            artifacts = await adapter.run(
                job, project, cancel, on_stage, on_log) if job.toolVersions else []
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
