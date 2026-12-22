"""HTTP routes of the quantised inference lab, as an APIRouter the daemon app includes.

    from nanomuckd.inference_api import build_router
    app.include_router(build_router(runtime, projects, events, job_registry=digital_jobs,
                                    project_busy=project_jobs_active))

``job_registry`` is the app's ``digital_jobs`` dict: the router adds its two job managers to it
(keys ``script`` and ``synth``), which puts their jobs into ``job_managers()``, the job list, the
job lookup, cancellation and the artifact route that already walk ``digital_jobs.values()``.
Routes (all ``descriptorPath`` values are the project file): see docs/INFERENCE_LAB.md.
"""

from __future__ import annotations

from collections.abc import Callable, MutableMapping
from typing import Any

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

from nanomuckd import inference_lab as lab
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.events import EventHub
from nanomuckd.jobs import JobManager
from nanomuckd.models import Job, ProjectInfo
from nanomuckd.project_trust import require_trust
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.script_runner import ScriptRequest, ScriptRunner, validate_args, validate_script
from nanomuckd.synth_stats import SynthStatsAdapter, SynthStatsRequest

ACTIVE = {"queued", "running"}


class StageRequest(BaseModel):
    """Apply (or check) a lab stage with parameter values."""

    model_config = ConfigDict(extra="forbid")
    descriptorPath: str
    stage: str
    values: dict[str, Any] = Field(default_factory=dict)
    # The caller's copy of the project descriptor; a file that no longer matches is refused.
    expectedDescriptor: dict[str, Any] | None = None


class LabRouter(APIRouter):
    """The router plus the job managers it created, for an app that wants them directly."""

    script_jobs: JobManager
    synth_jobs: JobManager

    @property
    def job_managers(self) -> tuple[JobManager, JobManager]:
        return (self.script_jobs, self.synth_jobs)


def bad_request(error: Exception) -> HTTPException:
    return HTTPException(status_code=400, detail=str(error))


def build_router(
    runtime,
    projects: ProjectService,
    events: EventHub,
    *,
    job_registry: MutableMapping[str, Any] | None = None,
    project_busy: Callable[[str], bool] | None = None,
    live_ids: Callable[[], set[str]] | None = None,
) -> LabRouter:
    """``live_ids`` returns the ids of the jobs the running daemon owns (the app's
    ``live_job_ids``). The summary uses it to tell a run that is going from a record that a
    stopped daemon left saying "running"; without it every saved status is taken as saved."""
    router = LabRouter()
    router.script_jobs = JobManager(
        ScriptRunner(runtime, projects), events, projects,
        job_prefix="script", job_kind="digital_verification")
    router.synth_jobs = JobManager(
        SynthStatsAdapter(runtime, projects), events, projects,
        job_prefix="synth", job_kind="digital_verification")
    if job_registry is not None:
        job_registry["script"] = router.script_jobs
        job_registry["synth"] = router.synth_jobs
    # Project folders whose script job is being created. Creating a job probes python3 through
    # wsl.exe (a few tenths of a second) before the job exists to be counted, so the "a script is
    # already running" check was passed by a second request that arrived in that window.
    starting: set[str] = set()

    def script_active(root: str) -> bool:
        return root in starting or any(job.projectRoot == root and job.status in ACTIVE
                                       for job in router.script_jobs.list())

    def project_active(root: str) -> bool:
        own = root in starting or any(job.projectRoot == root and job.status in ACTIVE
                                      for manager in router.job_managers
                                      for job in manager.list())
        return own or bool(project_busy and project_busy(root))

    def open_project(descriptor_path: str) -> ProjectInfo:
        try:
            return projects.open(descriptor_path)
        except (ProjectError, OSError) as error:
            raise bad_request(error) from error

    @router.get("/api/v1/inference/lab")
    def lab_info(descriptorPath: str = Query()) -> dict:
        """The lab descriptor, its problems, the values in effect and the generated files."""
        project = open_project(descriptorPath)
        load = lab.load_lab(projects, project)
        stage_id = values = violations = generated = None
        if load.lab is not None:
            stage_id = lab.stage_of(load.lab, project.descriptor)
            values = lab.current_values(load.lab, project.descriptor, stage_id)
            violations = load.lab.violations(
                stage_id, {item["id"]: item["value"] for item in values
                           if item["value"] is not None})
            generated = lab.generated_files(load.lab, projects, project, stage_id)
        return {
            "present": load.present,
            "labPath": load.path,
            "sha256": load.sha256,
            "descriptor": load.data,
            "errors": load.errors,
            "warnings": load.warnings,
            "stage": stage_id,
            "values": values or [],
            "ruleViolations": violations or [],
            "generated": generated or [],
        }

    @router.post("/api/v1/inference/apply", response_model=ProjectInfo)
    def apply_stage(request: StageRequest) -> ProjectInfo:
        """Set the project's design top, simulation top and lab defines (stale views refused)."""
        project = open_project(request.descriptorPath)
        if project_active(project.root):
            raise HTTPException(
                status_code=409,
                detail="Wait for this project's active runs before changing settings.")
        try:
            return lab.apply(projects, project, request.stage, request.values,
                             expected=request.expectedDescriptor)
        except (ProjectError, OSError) as error:
            raise bad_request(error) from error

    @router.post("/api/v1/inference/check")
    def check_stage(request: StageRequest) -> dict:
        """What apply would write and every problem with the values; nothing is written."""
        project = open_project(request.descriptorPath)
        try:
            lab_data = lab.require_lab(projects, project)
        except ProjectError as error:
            raise bad_request(error) from error
        values, problems = lab.check(lab_data, project.descriptor, request.stage, request.values)
        return {"ok": not problems, "errors": problems, "values": values}

    @router.get("/api/v1/inference/summary")
    def lab_summary(descriptorPath: str = Query()) -> dict:
        """Results of the current stage from recorded runs only, each with its freshness."""
        project = open_project(descriptorPath)
        try:
            return lab.summary(projects, project, lab.require_lab(projects, project),
                               live_ids() if live_ids is not None else None)
        except (ProjectError, OSError) as error:
            raise bad_request(error) from error

    @router.post("/api/v1/scripts/run", response_model=Job, status_code=202)
    async def run_script(request: ScriptRequest) -> Job:
        """Run one project Python script in the managed runtime (an explicit user action).

        The script executes with the user's permissions: python3 -I -B under ``timeout -s
        KILL``. The caller (the IDE) must have asked the user first."""
        project = open_project(request.descriptorPath)
        require_trust(project)
        try:
            validate_script(projects, project, request.script)
            validate_args(request.args)
        except (ProjectError, OSError) as error:
            raise bad_request(error) from error
        if script_active(project.root):
            raise HTTPException(
                status_code=409,
                detail="A script is already running for this project; wait or cancel it.")
        starting.add(project.root)  # reserved before the first await: nothing above awaited
        try:
            return await router.script_jobs.create_simulation(
                project, adapter=ScriptRunner(runtime, projects, request))
        except (ProjectError, OSError) as error:
            raise bad_request(error) from error
        except SimulationFailed as error:
            raise HTTPException(status_code=409, detail=str(error)) from error
        finally:
            starting.discard(project.root)  # the job now exists and counts by itself

    @router.post("/api/v1/engineering/synth-stats", response_model=Job, status_code=202)
    async def run_synth_stats(request: SynthStatsRequest) -> Job:
        """Yosys synthesis statistics (generic, ice40 or xc7): an estimate with provenance."""
        project = open_project(request.descriptorPath)
        require_trust(project)
        if not project.descriptor.get("design"):
            raise HTTPException(
                status_code=409, detail="Nothing to synthesise: the project has no digital design")
        try:
            return await router.synth_jobs.create_simulation(
                project, adapter=SynthStatsAdapter(runtime, projects, request.target))
        except (ProjectError, OSError) as error:
            raise bad_request(error) from error
        except SimulationFailed as error:
            raise HTTPException(status_code=409, detail=str(error)) from error

    return router
