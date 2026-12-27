from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from pathlib import Path

from nanomuckd import build_evidence, failures, project_trust, windows_wait
from nanomuckd.design_hierarchy import wrong_clock
from nanomuckd.events import EventHub
from nanomuckd.flows import FlowAdapter, FlowFailed, cannot_start
from nanomuckd.flows.base import NOW
from nanomuckd.freshness import settings_digest
from nanomuckd.jobs import memory_watch
from nanomuckd.jobs.build_slot import BuildSlot
from nanomuckd.jobs.manager import UNOWNED_STAGE, JobManager, copies, starting
from nanomuckd.models import EventEnvelope, FlowError, FlowStage, Job, ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.run_names import TIMING_STEP
from nanomuckd.runtime.base import unless_stopped
from nanomuckd.runtime.suite import project_suite
from nanomuckd.start_checks import before_build, remarks

ACTIVE = frozenset({"queued", "running"})


def active_job_ids(managers) -> set[str]:
    """Ids of the queued or running jobs of any job managers (JobManager or FlowJobManager).

    The IDE asks every 1.5 seconds which saved records still have an owner; copying every job
    (each can hold 10,000 log lines) to read one status field cost 150 ms at 400 jobs. This reads
    one atomic snapshot of each manager's dictionary and copies nothing."""
    live: set[str] = set()
    for manager in managers:
        live.update(job.id for job in tuple(manager._jobs.values())  # noqa: SLF001
                    if job.status in ACTIVE)
    return live


def owned_job_ids(managers) -> set[str]:
    """Ids of the saved records some manager speaks for: the jobs this daemon executes or has
    executed. A record that reads queued or running and is not one of them was left by a daemon
    that stopped (``load_history`` keeps it as unowned). An id stays owned after its job ends, so
    a record that is about to be rewritten is never taken for such a run."""
    return {job.id for manager in managers
            for job in tuple(manager._jobs.values())  # noqa: SLF001
            if job.stage != UNOWNED_STAGE}


# The first words of a build in line. FlowPanel.tsx (waitsFor) looks for them.
WAITS = "[nanomuck] Waits"


def waits_for(job: dict) -> str | None:
    """What a saved build in line waits for, in the words of its log."""
    line = next((line for line in reversed(job.get("logs") or []) if line.startswith(WAITS)), None)
    return line.removeprefix("[nanomuck] ") if line and job.get("status") == "queued" else None


def _the_builds(names: list[str]) -> str:
    """In words: the build of A, the builds of A, B and C."""
    if len(names) < 2:
        return f"the build of {names[0]}" if names else "the other build"
    return f"the builds of {', '.join(names[:-1])} and {names[-1]}"


class FlowJobManager:
    def __init__(
        self,
        adapter: FlowAdapter,
        events: EventHub,
        projects: ProjectService,
        stages: list[tuple[str, str]],
    ) -> None:
        self.adapter = adapter
        self.events = events
        self.projects = projects
        self.stage_definitions = stages
        self._jobs: dict[str, Job] = {}
        self._cancel: dict[str, asyncio.Event] = {}
        self._starting: dict[str, ProjectInfo] = {}
        self._whole: set[str] = set()   # those of them that are full builds of a chip
        self._rechecking: set[str] = set()
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self.job_kind = "asic_flow"
        self.job_prefix = "asic"
        # The toolchain resolver (nanomuckd.toolchains.resolve), set by the daemon app: a run
        # whose project is pinned to a toolchain the runtime does not have is refused. None: off.
        self.environment = None
        # Reads /proc/meminfo of the Linux that builds, set by the daemon app. None: not watched.
        self.memory_read: Callable[[], Awaitable[str | None]] | None = None
        self.memory_every = 10.0
        # One build at a time, for all managers that share the slot, set by the daemon app. None:
        # every build starts at once.
        self.slot: BuildSlot | None = None

    def load_history(self, project: ProjectInfo) -> None:
        JobManager.load_history(self, project)

    def beginning(self, root: str) -> str | None:
        """The id of a full build in this folder that was asked for and has no job yet."""
        return next((job_id for job_id in tuple(self._whole) if job_id not in self._jobs
                     and self._starting[job_id].root == root), None)

    @project_suite
    async def create(
        self,
        project: ProjectInfo,
        *,
        experiment: dict[str, str] | None = None,
        options: dict | None = None,
        stop: asyncio.Event | None = None,
    ) -> Job:
        """``stop``: see ``starting``."""
        with starting(self, project, stop) as job_id:
            # Known before the first wait: the tools need a moment to answer, and a second press
            # in this moment has to see this build.
            if not (experiment or (options or {}).get("toStep") or (options or {}).get("block")):
                self._whole.add(job_id)
            try:
                return await self._create(job_id, project, experiment, options)
            finally:
                self._whole.discard(job_id)

    async def _create(self, job_id: str, project: ProjectInfo,
                      experiment: dict[str, str] | None, options: dict | None) -> Job:
        self.load_history(project)
        # As long as Windows is silent no tool can be asked: then the build is there at once with
        # its log and Stop, and asks for them itself (``_build``).
        waits = await windows_wait.is_silent(getattr(self.adapter, "runtime", None))
        cancel = self._cancel[job_id]
        version = "" if waits else await unless_stopped(cancel, self._version(project))
        stopped = version is None  # its job is there all the same, and it ends as cancelled
        if not stopped and (wrong := await asyncio.to_thread(
                self.impossible, project, (options or {}).get("toStep"))):
            raise ProjectError(wrong)
        environment = None if waits or stopped else await self._environment(project)
        job = Job(
            id=job_id,
            kind="asic_flow",
            projectRoot=project.root,
            projectName=project.descriptor["name"],
            toolVersions={"librelane": version} if version else {},
            inputFingerprint=await asyncio.to_thread(
                self.projects.input_fingerprint, self._input_project(project)
            ),
            settingsDigest=settings_digest(self._input_project(project).descriptor, "asic_flow"),
            experiment=experiment,
            runOptions=options or None,
            remarks=await asyncio.to_thread(remarks, project, self.projects, "asic_flow"),
            stages=[
                FlowStage(id=stage_id, label=label) for stage_id, label in self.stage_definitions
            ],
        )
        await self._record_environment(job, environment)
        self.projects.keep_good(project)
        self._jobs[job.id] = job
        await self._save(job)
        await self._emit("job.created", job)
        self._tasks[job.id] = asyncio.create_task(self._run(job, project, cancel))
        return job.model_copy(deep=True)

    async def _version(self, project: ProjectInfo) -> str:
        asic = project.descriptor["asic"]
        status = await self.adapter.probe(asic["pdk"], asic["scl"])
        if not status.available:
            raise cannot_start(status)
        return status.version or "unknown"

    async def _environment(self, project: ProjectInfo) -> dict | None:
        return (await self.environment.resolve(project, run_kind="asic_flow")
                if self.environment is not None else None)

    async def _record_environment(self, job: Job, environment: dict | None) -> None:
        if environment is not None:
            # Beside job.json: the toolchain this run resolved (bundle, lock, exact versions).
            job.toolVersions["toolchain"] = environment["summary"]
            await self.environment.record(
                Path(job.projectRoot) / ".wafersmith" / "runs" / job.id, environment)

    def impossible(self, project: ProjectInfo, to_step: str | None = None) -> str | None:
        """Why no tool can make this build, in words, or None. It reads the files only, so a start
        can ask it before anything else (app.refuse_impossible)."""
        # The timing check ends before the size of the chip counts.
        return wrong_clock(project, self.projects) or before_build(
            self._input_project(project), self.projects, to_step != TIMING_STEP)

    def _input_project(self, project: ProjectInfo) -> ProjectInfo:
        view = getattr(self.adapter, "input_project", None)
        return view(project) if view else project

    def active(self) -> bool:
        return any(job.status in ACTIVE for job in tuple(self._jobs.values()))

    async def wait(self, job_id: str) -> Job | None:
        """Wait for a job owned by this process to reach a terminal state."""
        task = self._tasks.get(job_id)
        if task is not None:
            await asyncio.shield(task)
        return self.get(job_id)

    def list(self, root: str | None = None, logs: int | None = None) -> list[Job]:
        # tuple() takes the snapshot in one step: a route running in the threadpool lists the
        # jobs while the event loop thread may be registering a new one, and iterating the
        # dictionary lazily raised "dictionary changed size during iteration" (HTTP 500).
        return copies(reversed(tuple(self._jobs.values())), root, logs)

    def active_ids(self) -> set[str]:
        """Ids of the queued or running jobs, without copying any job (see active_job_ids)."""
        return active_job_ids((self,))

    def stopping(self) -> set[str]:
        """Ids of the jobs that were told to stop and have not ended yet. A build copies its
        finished steps first, which can take minutes."""
        return {job.id for job in tuple(self._jobs.values()) if job.status in ACTIVE
                and (cancel := self._cancel.get(job.id)) is not None and cancel.is_set()}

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

    async def start_now(self, job_id: str) -> Job | None:
        """Starts a build that waits in line, beside those that run."""
        job = self._jobs.get(job_id)
        if job is not None and self.slot is not None:
            beside = self.slot.running()  # the others in line wait on
            if self.slot.start_now(job_id):
                await self._append_log(
                    job, f"[nanomuck] Started at once, beside {_the_builds(beside)}")
        return job.model_copy(deep=True) if job else None

    async def recheck(self, job_id: str, project: ProjectInfo) -> Job | None:
        """Re-assess a finished build's acceptance with the current rules, from its own run
        outputs (see LibreLaneAdapter.recheck_acceptance). A build that failed only on
        acceptance becomes succeeded when the recomputed evidence is complete; a build that
        failed for another reason keeps its failure. A job held from another folder is not this
        project's: the check reads and rewrites the job's own folder under the requesting
        project's rules, so it answers None."""
        self.load_history(project)
        job = self._jobs.get(job_id)
        if (job is None or job.kind != self.job_kind or job.status in {"queued", "running"}
                or job.projectRoot != project.root):
            return None
        if job_id in self._rechecking:
            raise ValueError("This build is being checked again already")

        async def on_log(line: str) -> None:
            await self._append_log(job, line)

        self._rechecking.add(job_id)
        try:
            evidence = await self.adapter.recheck_acceptance(job, project, on_log)
        finally:
            self._rechecking.discard(job_id)
        before = job.buildEvidence.accepted if job.buildEvidence else False
        job.buildEvidence = evidence
        # A build that stopped at a failed DRC check has succeeded only if it had its outputs.
        category = job.errorDetails.category if job.errorDetails else None
        # One that LibreLane ended with an error never has: only its list of checks is newer.
        acceptance_only = not build_evidence.ended_by_tool(job) and (
            category == "evidence" or (category == "drc" and bool(job.artifacts)))
        when = datetime.now(UTC).strftime("%Y-%m-%d %H:%M UTC")
        if evidence.accepted and acceptance_only:
            job.status, job.error, job.errorDetails, job.progress = "succeeded", None, None, 1
            for stage in job.stages:
                if stage.status in {"failed", "idle", "running"}:
                    stage.status = "success"
        elif not evidence.accepted and job.status == "succeeded":
            job.status = "failed"
            job.error = "Build not accepted: " + build_evidence.summary(evidence)
            # With its category: a later check that finds everything in order accepts it again.
            job.errorDetails = FlowError(
                stage="drc_lvs", tool=self.adapter.id, message=job.error, category="evidence")
        verdict = "accepted" if evidence.accepted else "not accepted"
        earlier = "accepted" if before else "not accepted"
        await self._append_log(job, f"[nanomuck] Re-checked acceptance on {when} with the "
                                    f"current rules: {verdict} (was {earlier}); nothing was "
                                    "built again.")
        await self._update(job)
        return job.model_copy(deep=True)

    async def _run(self, job: Job, project: ProjectInfo, cancel: asyncio.Event) -> None:
        trusted = project_trust.trust_of(project.root) is not None
        if self.slot is None:
            return await self._build(job, project, cancel, trusted=trusted)
        waited = False
        settings = self._settings_now(project)

        async def say(ahead: list[str]) -> None:
            nonlocal waited
            waited = True
            await self._append_log(
                job, f"{WAITS} until {_the_builds(ahead)} {'has' if len(ahead) == 1 else 'have'} "
                     "ended. Then it starts by itself, with your files as they are at that moment.")
            try:  # the overview and the record of the run read it there
                await self._save(job)
            except OSError as error:  # only for display: the build waits on and starts by itself
                await self._append_log(job, f"[nanomuck] The record of this build could not be "
                                            f"written while it waits: {error}")

        async def hear(line: str) -> None:
            await self._append_log(job, line)

        try:
            if not await self.slot.take(job.id, job.projectName, cancel, say, hear):
                job.status, job.error = "cancelled", "Cancelled by user"
                job.completedAt = datetime.now(UTC)
                await self._save(job)
                await self._emit("job.completed", job)
                await self._emit("job.updated", job)
                return
            if waited and self._settings_now(project) != settings:
                await self._append_log(
                    job, "[nanomuck] The settings of the project were changed while this build "
                         "waited. It still uses the ones from when it was asked for.")
            await self._build(job, project, cancel, waited=waited, trusted=trusted)
        finally:
            self.slot.release(job.id)

    def _settings_now(self, project: ProjectInfo) -> str | None:
        """What the project file says about a build. A build that waits keeps the settings it was
        asked for with."""
        try:
            return settings_digest(self.projects.open(project.descriptorPath).descriptor,
                                   "asic_flow")
        except (OSError, ValueError):
            return None

    async def _inputs_after_waiting(self, job: Job, project: ProjectInfo, trusted: bool) -> None:
        """Hours can lie between the button and the start: the record names what is built, and
        files that came from elsewhere in between are not built without the question."""
        if trusted and project_trust.trust_of(project.root) is None:
            raise FlowFailed("Files from elsewhere came into this project while the build waited. "
                             "Build it again: NanoMuck then asks whether you trust them.",
                             category="runtime")
        now = await asyncio.to_thread(self.projects.input_fingerprint, self._input_project(project))
        if job.experiment and now != job.inputFingerprint:
            raise FlowFailed("The files were changed while this build waited, so its numbers "
                             "could not be compared with the others. Start it again.",
                             category="runtime")
        job.inputFingerprint = now

    async def _build(self, job: Job, project: ProjectInfo, cancel: asyncio.Event, *,
                     waited: bool = False, trusted: bool = False) -> None:
        job.status = "running"
        job.startedAt = datetime.now(UTC)
        await self._update(job)

        async def on_stage(stage_id: str, detail: str) -> None:
            now = datetime.now(UTC)
            target_index = next(
                (index for index, stage in enumerate(job.stages) if stage.id == stage_id), None
            )
            if target_index is None:
                # An adapter named a stage this job does not track. The log line is already
                # recorded; a stage-id mismatch must never fail a finished flow.
                return
            started =[index for index, stage in enumerate(job.stages) if stage.status != "idle"]
            furthest_index = max(started, default=-1)
            if target_index >= furthest_index:
                for index, stage in enumerate(job.stages):
                    if index < target_index and stage.status in {"idle", "running"}:
                        stage.status = "success"
                        stage.startedAt = stage.startedAt or now
                        stage.completedAt = now
                    elif index == target_index and stage.status == "idle":
                        stage.status = "running"
                        stage.startedAt = now
                job.stage = stage_id
            completed = sum(stage.status == "success" for stage in job.stages)
            job.progress = completed / len(job.stages)
            await self._append_log(job, f"[stage:{stage_id}] {detail}")
            await self._update(job)

        async def on_log(line: str) -> None:
            await self._append_log(job, line)
            if line.startswith(NOW):   # the pipeline page reads it from the saved record
                await self._update(job)

        async def on_memory(line: str) -> None:
            settings = (project.descriptor.get("asic") or {}).get("overrides") or {}
            free = line.startswith(memory_watch.FREE)
            advice = "" if free else memory_watch.advice(
                memory_watch.running_step(job.logs), settings)
            await self._append_log(job, line + advice)
            if self.slot is not None:
                await self.slot.tell(
                    job.id, memory_watch.for_the_line(line, job.projectName), over=free)

        async def on_wait(what: str) -> None:
            await on_log(f"[nanomuck] {windows_wait.text(what)} Stop ends the build.")
            await self._update(job)

        async def tools() -> tuple[str, dict | None]:
            return await self._version(project), await self._environment(project)

        watching = None
        try:
            if not job.toolVersions and (found := await windows_wait.ask(
                    self.adapter.runtime, tools, cancel.is_set, on_wait)):
                job.toolVersions, waited = {"librelane": found[0]}, True
                await self._record_environment(job, found[1])
            if waited:
                await self._inputs_after_waiting(job, project, trusted)
            if job.toolVersions:  # after a Stop during the waiting there is none
                if self.memory_read:
                    watching = asyncio.create_task(memory_watch.watch(
                        self.memory_read, on_memory, every=self.memory_every))
                await self.adapter.run(job, project, cancel, on_stage, on_log)
            if cancel.is_set():
                job.status = "cancelled"
                job.error = "Cancelled by user"
                for stage in job.stages:
                    if stage.status == "running":
                        stage.status = "warning"
                        stage.completedAt = datetime.now(UTC)
            elif job.stage == "partial":
                # Stopped after a requested step: started stages finished, the rest never ran.
                now = datetime.now(UTC)
                for stage in job.stages:
                    if stage.status == "running":
                        stage.status = "success"
                        stage.completedAt = now
                job.status = "succeeded"
            else:
                now = datetime.now(UTC)
                for stage in job.stages:
                    if stage.status in {"idle", "running"}:
                        stage.status = "success"
                        stage.startedAt = stage.startedAt or now
                        stage.completedAt = now
                job.status = "succeeded"
                job.progress = 1
        except (FlowFailed, OSError, ValueError) as error:
            job.status = "failed"
            job.error = str(error)
            stage_id = error.stage if isinstance(error, FlowFailed) else job.stage
            category = error.category if isinstance(error, FlowFailed) else "runtime"
            for stage in job.stages:
                if stage.id == stage_id or stage.status == "running":
                    stage.status = "failed"
                    stage.completedAt = datetime.now(UTC)
            job.errorDetails = FlowError(**failures.details(
                error, stage=stage_id, tool="librelane", category=category,
                log=f".wafersmith/runs/{job.id}/job.json"),
                errorCode=getattr(error, "code", None))
            await self._append_log(job, f"[nanomuck] {error}")
        except Exception as error:  # noqa: BLE001 - never leave a job "running" on a bug
            job.status = "failed"
            job.error = f"Internal error in the flow adapter: {type(error).__name__}: {error}"
            for stage in job.stages:
                if stage.status == "running":
                    stage.status = "failed"
                    stage.completedAt = datetime.now(UTC)
            job.errorDetails = FlowError(**failures.details(
                job.error, stage=job.stage, tool="nanomuck", category="unknown",
                log=f".wafersmith/runs/{job.id}/job.json"))
            await self._append_log(job, f"[nanomuck] {job.error}")
        finally:
            if watching is not None:  # whatever became of the watch, the build ends as it did
                watching.cancel()
                (end,) = await asyncio.gather(watching, return_exceptions=True)
                if isinstance(end, Exception):
                    await self._append_log(
                        job, f"[nanomuck] The memory of Linux was not watched to the end: {end}")
            job.completedAt = datetime.now(UTC)
            # Persist before announcing: listeners (the chip guide, the UI) read job.json.
            await self._save(job)
            await self._emit("job.completed", job)
            await self._emit("job.updated", job)

    async def _append_log(self, job: Job, line: str) -> None:
        job.logs.append(line)
        if len(job.logs) > 10000:
            del job.logs[: len(job.logs) - 10000]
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
        await asyncio.to_thread(
            self.projects._atomic_write,  # noqa: SLF001
            path,
            job.model_dump_json(indent=2) + "\n",
        )
