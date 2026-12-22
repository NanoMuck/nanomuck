from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from pathlib import Path

from nanomuckd import build_evidence, failures
from nanomuckd.events import EventHub
from nanomuckd.flows import FlowAdapter, FlowFailed
from nanomuckd.freshness import settings_digest
from nanomuckd.jobs.manager import UNOWNED_STAGE, JobManager, copies, starting
from nanomuckd.models import EventEnvelope, FlowError, FlowStage, Job, ProjectInfo
from nanomuckd.projects import ProjectService
from nanomuckd.runtime.suite import project_suite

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
        self._rechecking: set[str] = set()
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self.job_kind = "asic_flow"
        self.job_prefix = "asic"
        # The toolchain resolver (nanomuckd.toolchains.resolve), set by the daemon app: a run
        # whose project is pinned to a toolchain the runtime does not have is refused. None: off.
        self.environment = None

    def load_history(self, project: ProjectInfo) -> None:
        JobManager.load_history(self, project)

    @project_suite
    async def create(
        self,
        project: ProjectInfo,
        *,
        experiment: dict[str, str] | None = None,
        options: dict | None = None,
    ) -> Job:
        with starting(self, project) as job_id:
            return await self._create(job_id, project, experiment, options)

    async def _create(self, job_id: str, project: ProjectInfo,
                      experiment: dict[str, str] | None, options: dict | None) -> Job:
        self.load_history(project)
        descriptor = project.descriptor
        status = await self.adapter.probe(descriptor["asic"]["pdk"], descriptor["asic"]["scl"])
        if not status.available:
            category = "pdk" if status.toolAvailable else "missing_dependency"
            raise FlowFailed(status.detail, category=category)
        environment = (await self.environment.resolve(project, run_kind="asic_flow")
                       if self.environment is not None else None)
        job = Job(
            id=job_id,
            kind="asic_flow",
            projectRoot=project.root,
            projectName=descriptor["name"],
            toolVersions={"librelane": status.version or "unknown"},
            inputFingerprint=await asyncio.to_thread(
                self.projects.input_fingerprint, self._input_project(project)
            ),
            settingsDigest=settings_digest(self._input_project(project).descriptor, "asic_flow"),
            experiment=experiment,
            runOptions=options or None,
            stages=[
                FlowStage(id=stage_id, label=label) for stage_id, label in self.stage_definitions
            ],
        )
        if environment is not None:
            # Beside job.json: the toolchain this run resolved (bundle, lock, exact versions).
            job.toolVersions["toolchain"] = environment["summary"]
            await self.environment.record(
                Path(job.projectRoot) / ".wafersmith" / "runs" / job.id, environment)
        cancel = self._cancel[job.id]
        self._jobs[job.id] = job
        await self._save(job)
        await self._emit("job.created", job)
        self._tasks[job.id] = asyncio.create_task(self._run(job, project, cancel))
        return job.model_copy(deep=True)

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

        try:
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
