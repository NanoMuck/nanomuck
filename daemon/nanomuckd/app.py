from __future__ import annotations

import asyncio
import json
import re
from contextlib import asynccontextmanager, suppress
from dataclasses import asdict
from pathlib import Path
from time import monotonic
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, StrictBool

from nanomuckd import (
    __version__,
    earlier_runs,
    gds_palette,
    gds_view,
    layout_start,
    pdks,
    project_tests,
    project_trust,
    schematic_preview,
)
from nanomuckd.adapters import (
    LayoutVerificationAdapter,
    LibreLaneAdapter,
    NgSpiceAdapter,
    PostLayoutAdapter,
    RcTransientAdapter,
    VerilatorAdapter,
    conditions,
)
from nanomuckd.adapters.cace import CaceAdapter
from nanomuckd.adapters.conditions import ConditionsAdapter
from nanomuckd.adapters.digital import DigitalAdapter
from nanomuckd.adapters.icarus import IcarusAdapter
from nanomuckd.adapters.librelane import STAGES
from nanomuckd.adapters.lint import RtlLintAdapter
from nanomuckd.adapters.monte_carlo import MonteCarloAdapter
from nanomuckd.adapters.opensta import OpenStaAdapter, StaRequest
from nanomuckd.adapters.orfs import STAGES as ORFS_STAGES
from nanomuckd.adapters.orfs import OrfsAdapter
from nanomuckd.adapters.signoff import SignoffAdapter
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.ai_actions import ActionApproval, AiActions, FileProposal
from nanomuckd.ai_assistant import AiReviewRequest
from nanomuckd.ai_assistant import review as ai_review
from nanomuckd.block_files import build_router as build_block_files_router
from nanomuckd.build_info import revision as build_revision
from nanomuckd.cell_choice import CellChoice
from nanomuckd.chip import timing_names
from nanomuckd.chip.planner import DRIVE_MODES, SUPPLY, ChipPlanError, librelane_config
from nanomuckd.chip.service import GENERATED_DIR
from nanomuckd.cross_probe import probe_references
from nanomuckd.declared_files import build_router as build_declared_files_router
from nanomuckd.default_folder import router as default_folder_router
from nanomuckd.design_suite import DesignSuite
from nanomuckd.diagnostics import build_router as build_diagnostics_router
from nanomuckd.digital import timing_inventory
from nanomuckd.earlier_name import scratch_directory
from nanomuckd.events import EventHub
from nanomuckd.experiments import ExperimentConflict, ExperimentError, ExperimentManager
from nanomuckd.experiments.models import (
    ExperimentActionRequest,
    ExperimentRequest,
    PromotionRequest,
)
from nanomuckd.file_upload import build_router as build_file_upload_router
from nanomuckd.flow_steps import (
    LIVE_PREFIX,
    debug_commands,
    is_readable_file,
    list_steps,
    live_run_directory,
    media_type,
    run_directory,
)
from nanomuckd.flows import FlowFailed, FlowRegistry
from nanomuckd.freshness import bridge_decks, staleness
from nanomuckd.guide import chip_guide
from nanomuckd.import_proposal import build_router as build_import_proposal_router
from nanomuckd.inference_api import build_router as build_inference_router
from nanomuckd.interop import export_handoff, import_rtl, portability
from nanomuckd.jobs import FlowJobManager, JobManager
from nanomuckd.jobs.build_slot import BuildSlot
from nanomuckd.jobs.flow_manager import active_job_ids, owned_job_ids
from nanomuckd.jobs.manager import UNOWNED_STAGE, copies
from nanomuckd.jobs.memory_watch import MEMINFO
from nanomuckd.librelane_vars import LibreLaneCatalogue, OverrideError, resolve_overrides
from nanomuckd.microfab_data_api import build_router as build_microfab_data_router
from nanomuckd.microfabrication_device import RECORDS as micro_records
from nanomuckd.mixed_bridge import (
    BridgeError,
    SignalHandoffRequest,
    bridge_pwm,
    export_signal_handoff,
    pwm_voltage,
    signal_defaults,
)
from nanomuckd.mnt.api import build_router as build_mnt_router
from nanomuckd.models import (
    AsicFlowStartRequest,
    DigitalCheckRequest,
    EarlierRunList,
    EventEnvelope,
    FileWriteRequest,
    FlowAdapterStatus,
    Job,
    NativeProbeRequest,
    NewTimingFileRequest,
    OverrideValidationRequest,
    PortTimingFileRequest,
    PortTimingRequest,
    ProjectCreateRequest,
    ProjectFile,
    ProjectInfo,
    ProjectOpenRequest,
    ProjectSettingsRequest,
    RtlImportRequest,
    RuntimeSetupRequest,
    RuntimeSetupState,
    SimulationStartRequest,
    TimingFileRequest,
    ToolchainStatus,
    ToolLaunch,
    ToolLaunchRequest,
    ToolStatus,
)
from nanomuckd.module_parameters import build_router as build_module_parameters_router
from nanomuckd.new_test import build_router as build_new_test_router
from nanomuckd.pipeline import (
    PipelineError,
    build_pipeline,
    list_runs,
    record_external_outcome,
)
from nanomuckd.pipeline_runs import PipelineBusy, PipelineManager
from nanomuckd.project_trust_api import build_router as build_project_trust_router
from nanomuckd.projects import (
    FileChangedError,
    MissingFolderError,
    ProjectError,
    ProjectService,
)
from nanomuckd.projects.location import build_location_router
from nanomuckd.projects.plain_errors import plain
from nanomuckd.reached import build_router as build_reached_router
from nanomuckd.readiness import build_router as build_readiness_router
from nanomuckd.repair import build_router as build_repair_router
from nanomuckd.repair import busy_from_activity
from nanomuckd.run_names import TIMING_STEP
from nanomuckd.runtime import RuntimeSetupError, WslSetupManager, detect_runtime
from nanomuckd.runtime.awake import awake
from nanomuckd.runtime.base import RuntimeUnavailable
from nanomuckd.runtime.suite import SuiteRuntime, suite_scope
from nanomuckd.runtime.wsl import end_questions
from nanomuckd.service_life import (
    ServiceLife,
    build_service_router,
    end_process,
    first_shell,
    stop_all,
)
from nanomuckd.signoff import assess_signoff
from nanomuckd.sim_events import build_router as build_sim_events_router
from nanomuckd.start_checks import kept, start_question
from nanomuckd.submission import prepare_submission
from nanomuckd.sysinfo import router as sysinfo_router
from nanomuckd.targets import tinytapeout, wafer_space
from nanomuckd.targets.tt_export import ExportError, export_repository, latest_accepted_build
from nanomuckd.terminals import TerminalManager
from nanomuckd.tests_run import ListManager, build_test_lists_router, refuse_beside
from nanomuckd.timing_file import clock_source
from nanomuckd.toolchain import ToolchainService
from nanomuckd.toolchains.api import build_router as build_toolchain_router
from nanomuckd.tools import EmbeddedToolManager, InteractiveToolManager
from nanomuckd.trust import TokenGate, TrustBoundary, cors_allow_headers
from nanomuckd.updates.activity import ActivityMonitor, manager_sources, native_tools_source
from nanomuckd.updates.api import build_router as build_updates_router
from nanomuckd.updates.compat import ReleaseHealth, release_info
from nanomuckd.version_install import (
    InstallRequest,
    VersionInstallAdapter,
    VersionQuery,
    repository_versions,
)
from nanomuckd.version_install import plan as install_plan
from nanomuckd.workspace_ops import WorkspaceOps

started_at = monotonic()
projects = ProjectService()
runtime = SuiteRuntime(detect_runtime())
events = EventHub()
awake.windows = events.count
verilator = VerilatorAdapter(runtime, projects)
jobs = JobManager(verilator, events, projects)
jobs.adapters["icarus"] = IcarusAdapter(runtime, projects)
lint_jobs = JobManager(
    RtlLintAdapter(runtime, projects), events, projects,
    job_prefix="lint", job_kind="rtl_lint",
)
digital_jobs = {
    mode: JobManager(DigitalAdapter(runtime, projects, mode), events, projects,
                     job_prefix=mode, job_kind="digital_verification")
    for mode in ("formal", "equivalence", "cdc", "constraints")
}
ngspice = NgSpiceAdapter(runtime, projects)
analog_jobs = JobManager(
    ngspice, events, projects, job_prefix="spice", job_kind="analog_simulation"
)
layout_verification = LayoutVerificationAdapter(runtime, projects)
layout_jobs = JobManager(
    layout_verification, events, projects, job_prefix="layout", job_kind="layout_verification"
)
post_layout = PostLayoutAdapter(runtime, projects, layout_jobs)
post_layout_jobs = JobManager(
    post_layout, events, projects, job_prefix="postlayout", job_kind="post_layout_simulation"
)
rc_transient = RcTransientAdapter(runtime, projects, layout_jobs)
rc_jobs = JobManager(rc_transient, events, projects, job_prefix="rc", job_kind="rc_transient")
cace = CaceAdapter(runtime, projects)
cace_jobs = JobManager(cace, events, projects, job_prefix="cace", job_kind="characterization")
monte_carlo = MonteCarloAdapter(runtime, projects)
monte_carlo_jobs = JobManager(
    monte_carlo, events, projects, job_prefix="mc", job_kind="monte_carlo"
)
# Each run brings an adapter with its own choice of corners, temperatures and supplies.
conditions_jobs = JobManager(
    ConditionsAdapter(runtime, projects), events, projects, job_prefix="cond",
    job_kind="conditions"
)
signoff_jobs = JobManager(
    SignoffAdapter(runtime, projects),
    events,
    projects,
    job_prefix="signoff",
    job_kind="tapeout_signoff",
)
librelane_catalogue = LibreLaneCatalogue(runtime, projects)
cell_choice = CellChoice(runtime)
librelane = LibreLaneAdapter(runtime, projects, librelane_catalogue)
flow_registry = FlowRegistry()
flow_registry.register(librelane)
orfs = OrfsAdapter(runtime, projects)
flow_registry.register(orfs)
flow_jobs = FlowJobManager(librelane, events, projects, STAGES)
orfs_jobs = FlowJobManager(orfs, events, projects,
                           [(stage, label) for stage, _, label in ORFS_STAGES])
# A build that needs more memory than Linux has says so in its log.
flow_jobs.memory_read = orfs_jobs.memory_read = lambda: runtime.read_text(MEMINFO)
# One chip build at a time; the next one waits in line.
flow_jobs.slot = orfs_jobs.slot = BuildSlot()
runtime_setup = WslSetupManager()
toolchain = ToolchainService(runtime)
interactive_tools = InteractiveToolManager(runtime, projects)
embedded_tools = EmbeddedToolManager(runtime, projects)
terminals = TerminalManager(runtime, projects)
workspace = WorkspaceOps(projects)
design_suite = DesignSuite(projects, runtime)


def job_managers() -> tuple:
    return (jobs, lint_jobs, *digital_jobs.values(), analog_jobs, layout_jobs,
            post_layout_jobs, rc_jobs, cace_jobs, monte_carlo_jobs, conditions_jobs, signoff_jobs,
            flow_jobs)


def project_jobs_active(root: str) -> bool:
    # Between two tests of a list no job is there.
    return test_lists.active_for(root) or any(
        job.projectRoot == root and job.status in {"queued", "running"}
        for manager in job_managers() for job in manager.list())


digital_jobs["sta"] = JobManager(OpenStaAdapter(runtime, projects), events, projects,
                                job_prefix="sta", job_kind="digital_verification")
ai_actions = AiActions(projects, project_jobs_active)
digital_jobs["install"] = JobManager(VersionInstallAdapter(runtime, projects), events, projects,
                                    job_prefix="install", job_kind="digital_verification")


experiments = ExperimentManager(
    projects,
    events,
    runtime,
    flow_jobs=flow_jobs,
    librelane=librelane,
    analog_jobs=analog_jobs,
    project_busy=project_jobs_active,
)
test_lists = ListManager(jobs, events, projects)
pipelines = PipelineManager(
    projects, events, jobs, {"librelane": flow_jobs, "orfs": orfs_jobs}, flow_registry, test_lists
)


def connection_ready() -> EventEnvelope:
    """The first message to a window. It asks for the health of the service when it comes, so it is
    sent again when that has another answer about Linux."""
    return EventEnvelope(
        type="connection.ready",
        payload={"protocolVersion": 1, "daemon": "nanomuckd", "version": __version__})


@asynccontextmanager
async def lifespan(_: FastAPI):
    watching = asyncio.create_task(service_life.watch())
    loop = asyncio.get_running_loop()

    def linux_changed() -> None:
        with suppress(RuntimeError):   # the service has just ended
            loop.call_soon_threadsafe(
                lambda: loop.create_task(events.publish(connection_ready())))

    runtime.on_change(linux_changed)
    runtime.known_status()   # asked now, so the first window mostly finds the answer
    yield
    runtime.on_change(lambda: None)
    watching.cancel()
    await terminals.shutdown()
    await embedded_tools.shutdown()
    await asyncio.to_thread(awake.stop)


app = FastAPI(title="nanomuckd", version=__version__, lifespan=lifespan)
installation_gate = asyncio.Lock()
# Quantised inference lab: project scripts, synthesis statistics, lab descriptor and summary.
# Its two job managers join digital_jobs, so the job list, lookup, cancel and artifact routes
# below already cover them.
app.include_router(build_inference_router(runtime, projects, events, job_registry=digital_jobs,
                                          project_busy=project_jobs_active,
                                          live_ids=lambda: live_job_ids()))
# Micro/nano: material property catalogue, measurement import and comparison (milestone 5).
app.include_router(build_microfab_data_router(projects))
# Readiness of app, service, runtime, tools and PDK (INS-1): GET /api/v1/readiness[/preflight] and
# the explicit POST /api/v1/runtime/wsl/verify. The probes never start an installation.
readiness_api = build_readiness_router(runtime, runtime_setup, toolchain, projects,
                                       started_at=started_at)
app.include_router(readiness_api)
# The machine's memory for the waveform viewer's budget: GET /api/v1/system/memory (sysinfo.py).
app.include_router(sysinfo_router)
# The folder suggested for new and imported projects: GET /api/v1/projects/default-folder.
app.include_router(default_folder_router)
# The files another person needs (share screen): GET /api/v1/projects/declared-files. Reads only.
app.include_router(build_declared_files_router(projects))
# Where a file of a project lies, for "Show in Explorer": GET /api/v1/projects/location.
app.include_router(build_location_router(projects))
# "Add files" for what is no text, as bytes: PUT /api/v1/projects/upload.
app.include_router(build_file_upload_router(projects))
# The GDS, the LEF and the Verilog frame of a layout that passed its check, for a chip.
app.include_router(build_block_files_router(projects, layout_jobs))
# What an RTL folder holds, for the import form: POST /api/v1/projects/import-proposal. Reads only.
app.include_router(build_import_proposal_router())
# The first failure of a simulation job, read from its log: GET /api/v1/jobs/{job_id}/sim-events.
app.include_router(build_sim_events_router(lambda job_id: get_job(job_id), projects))
# The lines that a simulation reached, and all tests together: GET /api/v1/jobs/{job_id}/reached
# and /api/v1/projects/reached.
app.include_router(build_reached_router(lambda job_id: get_job(job_id), projects))
# A new test, made from the pins of a module: POST /api/v1/projects/new-test. Reads only.
app.include_router(build_new_test_router(projects))
# The parameters of the top module, for the form in Project settings:
# POST /api/v1/projects/module-parameters. Reads only.
app.include_router(build_module_parameters_router(projects))


def toolchain_project_busy(root: str) -> bool:
    return (project_jobs_active(root) or pipelines.active_for(root)
            or experiments.live_for(root)
            or any(job.projectRoot == root and job.status in {"queued", "running"}
                   for job in orfs_jobs.list()))


# Toolchain manifests, project locks and the environment each run resolves (TC-1, TC-2,
# docs/TOOLCHAIN_PINNING.md): GET /api/v1/toolchains, GET and POST /api/v1/projects/lock. The
# resolver is shared with the run managers, which refuse a run whose project is pinned to a
# toolchain the runtime does not have and record environment.json beside the run's artifacts.
def toolchain_activity() -> list[str]:
    """Everything that must be idle before the toolchain changes (TC-4): the sources the update
    check asks (nanomuckd.updates.activity), without the toolchain installs themselves."""
    from nanomuckd.updates.activity import ActivityMonitor, manager_sources

    report = ActivityMonitor(manager_sources(
        job_managers=lambda: [manager for manager in job_managers()
                              if manager is not toolchain_api.manager.jobs],
        install_jobs=digital_jobs["install"], extra_job_managers=(orfs_jobs,),
        pipelines=pipelines, test_lists=test_lists, experiments=experiments, terminals=terminals,
        interactive_tools=interactive_tools, embedded_tools=embedded_tools,
        installation_gate=installation_gate, runtime_setup=runtime_setup,
        layout_starts=layout_start.working)).report()
    return [reason.summary for reason in report.reasons]


# Channels and the staged install (TC-3, TC-4): GET /api/v1/toolchains/channels, POST
# /api/v1/toolchains/install, /activate and /restore. An install is a job of kind
# toolchain_install, so it joins digital_jobs (job list, lookup, cancel, events).
toolchain_api = build_toolchain_router(
    runtime, projects, project_busy=toolchain_project_busy, events=events,
    job_registry=digital_jobs, activity=toolchain_activity)
app.include_router(toolchain_api)
pipelines.environment = flow_jobs.environment = orfs_jobs.environment = toolchain_api.resolver

# App and daemon updates (UPD-1 to UPD-3, docs/UPDATES.md): GET /api/v1/activity (what is running
# now), GET /api/v1/updates/pair (is the window the same release as this service) and the
# user-level settings under /api/v1/updates/. This service stores settings and answers; the desktop
# shell checks for and installs updates, after asking these routes.
updates_api = build_updates_router(
    ActivityMonitor(manager_sources(
        job_managers=job_managers, install_jobs=digital_jobs["install"],
        extra_job_managers=(orfs_jobs,), pipelines=pipelines, test_lists=test_lists,
        experiments=experiments, terminals=terminals, interactive_tools=interactive_tools,
        embedded_tools=embedded_tools,
        installation_gate=installation_gate, runtime_setup=runtime_setup,
        layout_starts=layout_start.working)),
    started_at=started_at)
app.include_router(updates_api)


async def stop_work() -> None:
    await asyncio.gather(layout_start.stop_all(), stop_all(
        pipelines=pipelines, experiments=experiments,
        managers=lambda: (*job_managers(), orfs_jobs), installs=[digital_jobs["install"]],
        end_questions=end_questions, test_lists=test_lists))


# The desktop program says when its window opens and closes; the service then ends itself, at once
# or after the work (service_life.py): POST /api/v1/service/window and /api/v1/service/end.
service_life = ServiceLife(
    updates_api.monitor, first_shell(), windows=events.count,
    outside_tools=lambda: list(interactive_tools._launches),  # noqa: SLF001
    stop_work=stop_work, end_process=end_process)
app.include_router(build_service_router(service_life))


def recent_jobs() -> list:
    return [job for manager in (*job_managers(), orfs_jobs) for job in manager.list()]


# Recovery (INS-8, docs/user-guide/TROUBLESHOOTING_TOOLS.md): GET /api/v1/repair/plan and
# POST /api/v1/repair/run run only what the plan lists, never while the activity monitor above
# reports a build, a setup or an installation, and log what they did beside runtime-setup.json.
# POST /api/v1/diagnostics/preview and /export make a local, redacted bundle in a folder the
# person chose; nothing is sent anywhere. Both writing routes need an IDE origin.
repair_api = build_repair_router(
    runtime, runtime_setup, toolchain, readiness_api.service,
    activity=lambda: busy_from_activity(updates_api.monitor.report()),
    origin_allowed=lambda origin, host: ide_origin_allowed(origin, host))
app.include_router(repair_api)
diagnostics_api = build_diagnostics_router(
    runtime, runtime_setup, readiness_api.service, resolver=toolchain_api.resolver,
    projects=projects, jobs=recent_jobs, pipelines=pipelines, version=__version__,
    repair_log=lambda: repair_api.service.read_log()[0],
    origin_allowed=lambda origin, host: ide_origin_allowed(origin, host))
app.include_router(diagnostics_api)
# "Run code from this project?" (project_trust.py): GET and POST /api/v1/projects/trust. The routes
# below that run something of a project call project_trust.require_trust first.
app.include_router(build_project_trust_router(
    projects, origin_allowed=lambda origin, host: ide_origin_allowed(origin, host)))


@app.middleware("http")
async def block_mutations_during_install(request, call_next):
    install_active = installation_gate.locked() or digital_jobs["install"].active()
    is_cancel = (request.url.path.startswith("/api/v1/jobs/")
                 and request.url.path.endswith("/cancel"))
    # Update settings are the person's own and touch no project: they stay changeable.
    is_update_setting = request.url.path.startswith("/api/v1/updates/")
    # The diagnostics bundle only reads records and writes one zip the person chose; a stuck
    # installation is exactly when it is needed. (Repair stays blocked: it is not exempt.)
    is_diagnostics = request.url.path.startswith("/api/v1/diagnostics/")
    # The window opens and closes: the installation goes on, and the service ends after it.
    is_window = request.url.path.startswith("/api/v1/service/")
    if (install_active and request.method in {"POST", "PUT", "PATCH", "DELETE"}
            and not is_cancel and not is_update_setting and not is_diagnostics
            and not is_window):
        return JSONResponse(status_code=409, content={
            "detail": "Runtime installation is active; wait before changing or running projects"
        })
    return await call_next(request)


@app.exception_handler(RequestValidationError)
async def private_ai_validation(http: Request, error: RequestValidationError):
    if http.url.path.startswith("/api/v1/ai/"):
        return JSONResponse(status_code=422, content={
            "detail": "Invalid AI request fields; credentials and context are not echoed"
        })
    return await request_validation_exception_handler(http, error)


@app.exception_handler(project_trust.ProjectNotTrusted)
async def ask_before_running(_: Request, error: project_trust.ProjectNotTrusted):
    """The window asks when it reads this code, and sends the request again after a yes."""
    return JSONResponse(status_code=409, content=error.body())


IDE_ORIGINS = [
    "http://localhost:1420",
    "http://127.0.0.1:1420",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "tauri://localhost",
]


def ide_origin_allowed(origin: str | None, host: str | None) -> bool:
    """Accept the desktop webview, the dev server, and this daemon's own served UI."""
    if not origin:
        return False
    if origin in IDE_ORIGINS:
        return True
    return bool(host) and origin in {f"http://{host}"} and host.split(":")[0] in {
        "127.0.0.1", "localhost"
    }


# Optional per-launch access token (SEC-2, docs/LOCAL_TRUST.md). Added before the CORS layer, so it
# sits just inside it: a preflight is answered by CORS (it cannot carry a token) and a refusal
# stays readable by the IDE. A pass-through unless NANOMUCK_TOKEN is set.
app.add_middleware(TokenGate)
app.add_middleware(
    CORSMiddleware,
    allow_origins=IDE_ORIGINS,
    allow_methods=["GET", "POST", "PUT"],
    allow_headers=cors_allow_headers(),
)
# Added last, so it is the outermost layer: every HTTP and WebSocket request, including routers
# included later, passes the Host and Origin checks of nanomuckd.trust before anything else.
app.add_middleware(TrustBoundary, origin_allowed=ide_origin_allowed)


def bad_request(error: ProjectError) -> HTTPException:
    return HTTPException(status_code=400, detail=plain(str(error)))


@app.get("/api/v1/health", response_model=ReleaseHealth)
def health() -> ReleaseHealth:
    # `release` is the release pair (UPD-1): this service's release and revision, its API version
    # and the shell releases it works with. The first fields keep their order and names: the
    # desktop shell reads `version` from this answer by text (src-tauri/src/updates.rs).
    return ReleaseHealth(
        status="ok",
        version=__version__,
        revision=build_revision(),
        uptimeSeconds=round(monotonic() - started_at, 3),
        # Never a question that somebody has to wait for: the window opens the last project only
        # after this answer. "unknown" until Windows has answered for the first time.
        runtime=runtime.known_status(),
        release=release_info(version=__version__, revision=build_revision()),
    )


@app.get("/api/v1/runtime/wsl", response_model=RuntimeSetupState)
def wsl_setup_status() -> RuntimeSetupState:
    return runtime_setup.status()


@app.post("/api/v1/runtime/wsl/plan", response_model=RuntimeSetupState)
def plan_wsl_setup(request: RuntimeSetupRequest) -> RuntimeSetupState:
    try:
        return runtime_setup.plan(request)
    except RuntimeSetupError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


@app.post("/api/v1/runtime/wsl/setup", response_model=RuntimeSetupState, status_code=202)
async def start_wsl_setup(request: RuntimeSetupRequest) -> RuntimeSetupState:
    try:
        return await runtime_setup.start(request)
    except RuntimeSetupError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.get("/api/v1/tools", response_model=ToolchainStatus)
async def toolchain_status() -> ToolchainStatus:
    if await asyncio.to_thread(runtime_setup.is_active):
        return toolchain.not_checked("Not checked while setup runs.")
    return await toolchain.status()


class SuiteSaveRequest(BaseModel):
    descriptorPath: str
    manifest: dict
    bindings: dict[str, str]
    expectedSha256: str


class BundleExportRequest(BaseModel):
    descriptorPath: str
    files: list[str] = Field(max_length=2000)
    acknowledged: bool = False


class BundleImportRequest(BaseModel):
    archivePath: str
    destination: str


@app.get("/api/v1/suite")
def suite_state(descriptorPath: str):
    try:
        return design_suite.state(projects.open(descriptorPath))
    except (ProjectError, ValueError, OSError) as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


def trusted_suite_request(http: Request):
    if not ide_origin_allowed(http.headers.get("origin"), http.headers.get("host")):
        raise HTTPException(status_code=403, detail="Use this action from the NanoMuck IDE")


# MNT workbench (calculators, process cross-section, masks, run cards; docs/mnt/README.md). Included
# here, after trusted_suite_request, so that every POST/PUT of the workbench must come from the IDE.
app.include_router(build_mnt_router(projects, guard=trusted_suite_request))


@app.put("/api/v1/suite")
def save_suite(request: SuiteSaveRequest, http: Request):
    trusted_suite_request(http)
    try:
        project = projects.open(request.descriptorPath)
        if project_jobs_active(project.root):
            raise ProjectError("Stop active project runs before changing tool bindings")
        return design_suite.save(
            project, request.manifest, request.bindings, request.expectedSha256
        )
    except (ProjectError, ValueError, OSError) as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


@app.post("/api/v1/suite/check")
async def inspect_suite(request: ProjectOpenRequest, http: Request):
    trusted_suite_request(http)
    try:
        return await design_suite.inspect(projects.open(request.descriptorPath))
    except (ProjectError, ValueError, OSError) as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


@app.post("/api/v1/suite/export")
def export_suite_bundle(request: BundleExportRequest, http: Request):
    trusted_suite_request(http)
    try:
        project = projects.open(request.descriptorPath)
        if project_jobs_active(project.root):
            raise ProjectError("Stop active project runs before creating a consistent bundle")
        return design_suite.export(project, request.files, request.acknowledged)
    except (ProjectError, ValueError, OSError) as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


@app.post("/api/v1/suite/import")
def import_suite_bundle(request: BundleImportRequest, http: Request):
    trusted_suite_request(http)
    try:
        if not Path(request.destination).expanduser().exists():  # a folder that is there is refused
            project_trust.forget(request.destination)  # files from elsewhere: ask again
        return design_suite.import_bundle(request.archivePath, request.destination)
    except (ProjectError, ValueError, OSError) as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


@app.post("/api/v1/ai/review")
async def review_with_ai(request: AiReviewRequest, http: Request):
    trusted_suite_request(http)
    try:
        return await ai_review(request, projects)
    except ProjectError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


@app.post("/api/v1/ai/proposals")
def prepare_ai_proposal(request: FileProposal, http: Request):
    trusted_suite_request(http)
    try:
        return ai_actions.prepare(request)
    except (ProjectError, OSError, ValueError) as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


@app.post("/api/v1/ai/proposals/approve")
def approve_ai_proposal(request: ActionApproval, http: Request):
    trusted_suite_request(http)
    try:
        return ai_actions.approve(request)
    except (ProjectError, OSError) as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.post("/api/v1/ai/proposals/reject")
def reject_ai_proposal(request: ActionApproval, http: Request):
    trusted_suite_request(http)
    return ai_actions.reject(request.id)


@app.post("/api/v1/timing/sta", response_model=Job, status_code=202)
async def start_standalone_sta(request: StaRequest, http: Request):
    trusted_suite_request(http)
    try:
        if not request.trustedInputs:
            raise ProjectError("Approve trusted SDC/Tcl inputs before timing analysis")
        project = projects.open(request.descriptorPath)
        project_trust.require_trust(project)
        return await digital_jobs["sta"].create_simulation(
            project, adapter=OpenStaAdapter(runtime, projects, request))
    except (ProjectError, SimulationFailed, OSError) as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.post("/api/v1/suite/install-plan")
async def preview_tool_install(request: InstallRequest, http: Request):
    trusted_suite_request(http)
    try:
        return await asyncio.wait_for(install_plan(runtime, projects.open(request.descriptorPath),
                                                  request, asyncio.Event()), timeout=30)
    except (ProjectError, OSError, TimeoutError) as error:
        raise HTTPException(
            status_code=400, detail=str(error) or "Package preview timed out"
        ) from error


@app.post("/api/v1/suite/available-versions")
async def discover_tool_versions(request: VersionQuery, http: Request):
    trusted_suite_request(http)
    try:
        project = projects.open(request.descriptorPath)
        return await asyncio.wait_for(
            repository_versions(runtime, project, request.tool, asyncio.Event()), timeout=15
        )
    except (ProjectError, OSError, TimeoutError) as error:
        raise HTTPException(
            status_code=400, detail=str(error) or "Repository discovery timed out"
        ) from error


@app.post("/api/v1/suite/install", response_model=Job, status_code=202)
async def install_tool_version(request: InstallRequest, http: Request):
    trusted_suite_request(http)
    try:
        if not request.approved:
            raise ProjectError("Explicit installation approval is required")
        if test_lists.live() or any(manager.active() for manager in job_managers()):
            raise ProjectError("Stop all IDE runs before modifying the shared runtime")
        async with installation_gate:
            if test_lists.live() or any(manager.active() for manager in job_managers()):
                raise ProjectError("Stop all IDE runs before modifying the shared runtime")
            return await digital_jobs["install"].create_simulation(
                projects.open(request.descriptorPath),
                adapter=VersionInstallAdapter(runtime, projects, request),
            )
    except (ProjectError, SimulationFailed, OSError) as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.post("/api/v1/tools/launch", response_model=ToolLaunch, status_code=202)
async def launch_tool(request: ToolLaunchRequest) -> ToolLaunch:
    try:
        project_trust.require_trust(request.projectRoot)
        return await interactive_tools.launch(request)
    except (ProjectError, OSError) as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.get("/api/v1/tools/launch/{launch_id}", response_model=ToolLaunch)
def get_tool_launch(launch_id: str) -> ToolLaunch:
    launch = interactive_tools.get(launch_id)
    if not launch:
        raise HTTPException(status_code=404, detail="Tool launch not found")
    return launch


@app.post("/api/v1/tools/launch/{launch_id}/cancel", response_model=ToolLaunch)
async def cancel_tool_launch(launch_id: str) -> ToolLaunch:
    launch = await interactive_tools.cancel(launch_id)
    if not launch:
        raise HTTPException(status_code=404, detail="Tool launch not found")
    return launch


@app.post("/api/v1/tools/embedded", response_model=ToolLaunch, status_code=202)
async def launch_embedded_tool(request: ToolLaunchRequest) -> ToolLaunch:
    try:
        project_trust.require_trust(request.projectRoot)
        return await embedded_tools.launch(request)
    except (ProjectError, OSError) as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.get("/api/v1/tools/embedded/{launch_id}", response_model=ToolLaunch)
def get_embedded_tool(launch_id: str) -> ToolLaunch:
    launch = embedded_tools.get(launch_id)
    if not launch:
        raise HTTPException(status_code=404, detail="Embedded tool not found")
    return launch


@app.post("/api/v1/tools/embedded/{launch_id}/stop", response_model=ToolLaunch)
async def stop_embedded_tool(launch_id: str) -> ToolLaunch:
    launch = await embedded_tools.stop(launch_id)
    if not launch:
        raise HTTPException(status_code=404, detail="Embedded tool not found")
    return launch


@app.post("/api/v1/tools/embedded/{launch_id}/probe", response_model=ToolLaunch)
def probe_native_net(launch_id: str, request: NativeProbeRequest) -> ToolLaunch:
    try:
        return embedded_tools.probe_net(launch_id, request.signal)
    except (ProjectError, OSError) as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


def new_project_refused(error: ProjectError | OSError) -> HTTPException:
    if isinstance(error, MissingFolderError):
        # The create card offers to make this one folder (POST /api/v1/projects/folder).
        return HTTPException(400, {"code": "folder_missing", "message": str(error),
                                   "folder": str(error.folder), "canCreate": error.can_create})
    return bad_request(ProjectError(str(error)))


@app.post("/api/v1/projects", response_model=ProjectInfo, status_code=201)
def create_project(request: ProjectCreateRequest) -> ProjectInfo:
    try:
        created = projects.create(request.parentPath, request.name, request.template)
        # A new project is pinned to the default bundle when the daemon already knows its
        # toolchain (never probes here, never fails the creation).
        toolchain_api.resolver.pin_new_project(created)
        project_trust.record_created(created)
        return created
    except (ProjectError, OSError) as error:
        raise new_project_refused(error) from error


@app.post("/api/v1/projects/check")
def check_new_project(request: ProjectCreateRequest) -> dict[str, str]:
    """The refusals of ``create_project`` before anything is made: the window asks before it
    opens the longer form of an empty project."""
    try:
        return {"path": str(projects.check_new(request.parentPath, request.name,
                                               request.template))}
    except (ProjectError, OSError) as error:
        raise new_project_refused(error) from error


@app.post("/api/v1/projects/open", response_model=ProjectInfo)
def open_project(request: ProjectOpenRequest) -> ProjectInfo:
    try:
        project = projects.open(request.descriptorPath)
        for manager in job_managers():
            manager.load_history(project)
        experiments.load(project)
        from nanomuckd.microfabrication_device import load_history
        load_history(project)
        return project
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.get("/api/v1/projects/settings-schema")
def project_settings_schema():
    return projects.settings_schema()


def refuse_while_running(project: ProjectInfo) -> None:
    if project_jobs_active(project.root):
        raise HTTPException(
            409, "Wait for this project's active runs before changing settings."
        )
    if experiments.live_for(project.root):
        raise HTTPException(
            409, "A build experiment is running for this project. Wait for it or cancel it "
            "before changing settings."
        )


@app.put("/api/v1/projects/settings", response_model=ProjectInfo)
def update_project_settings(request: ProjectSettingsRequest):
    try:
        refuse_while_running(projects.open(request.descriptorPath))
        return projects.save_settings(request.descriptorPath, request.expectedDescriptor,
                                      request.descriptor)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.post("/api/v1/projects/import-rtl", response_model=ProjectInfo, status_code=201)
def import_rtl_project(request: RtlImportRequest):
    try:
        return import_rtl(request, projects)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.get("/api/v1/projects/portability")
def project_portability(descriptorPath: str = Query()):
    try:
        return portability(projects.open(descriptorPath), projects)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.post("/api/v1/projects/handoff")
def project_handoff(request: ProjectOpenRequest):
    try:
        return export_handoff(projects.open(request.descriptorPath), projects)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.get("/api/v1/projects/files", response_model=list[ProjectFile])
def list_project_files(root: str = Query()) -> list[ProjectFile]:
    try:
        return projects.list_files(root)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.get("/api/v1/projects/latest-synthesis", response_model=ProjectFile | None)
def latest_project_synthesis(root: str = Query()) -> ProjectFile | None:
    try:
        return projects.latest_synthesis(root)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.get("/api/v1/projects/signoff")
def project_signoff(descriptorPath: str = Query()) -> dict:
    try:
        return assess_signoff(projects.open(descriptorPath), projects)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.get("/api/v1/projects/cross-probe")
def cross_probe(descriptorPath: str = Query(), signal: str = Query(max_length=256)) -> dict:
    try:
        return probe_references(projects.open(descriptorPath), projects, signal)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


#: A saved waveform view (docs/WAVEFORM_V2.md PER-01); most traces never had one saved.
SAVED_VIEW = re.compile(r"waveform-views/.+\.sbview\.json")


@app.get("/api/v1/projects/file", response_class=PlainTextResponse, response_model=None)
def read_project_file(root: str = Query(), path: str = Query()) -> str | Response:
    """A project file as text. A waveform view that was never saved is "no content",
    not an error: the viewer asks for it on every first open of a trace."""
    try:
        if SAVED_VIEW.fullmatch(path) and not projects._inside_root(root, path).exists():  # noqa: SLF001
            return Response(status_code=204)
        return projects.read_file(root, path)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


RAW_MEDIA = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
             ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp",
             ".svg": "image/svg+xml", ".pdf": "application/pdf",
             ".vcd": "application/vnd.vcd", ".csv": "text/csv"}


@app.get("/api/v1/projects/raw")
@app.head("/api/v1/projects/raw")
def read_project_raw(root: str = Query(), path: str = Query()) -> FileResponse:
    """A project file as bytes, for the types the IDE displays itself (images, PDF) and its
    waveform viewer (VCD, CSV). Answers ``Range`` (206) and ``HEAD`` (the length), so a large
    trace is read in pieces."""
    try:
        target = projects._inside_root(root, path)  # noqa: SLF001
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    media = RAW_MEDIA.get(target.suffix.lower())
    if media is None:
        raise HTTPException(
            status_code=415, detail="Only images, PDF and waveform files are served raw")
    if not target.is_file():
        raise HTTPException(status_code=404, detail="Project file does not exist")
    # SVG is served as an image: the IDE shows it in <img>, where scripts never run.
    return FileResponse(target, media_type=media,
                        headers={"Content-Security-Policy": "script-src 'none'"})


@app.put("/api/v1/projects/file", status_code=204)
def write_project_file(request: FileWriteRequest) -> None:
    try:
        projects.write_file(request.root, request.path, request.content, request.expected)
    except FileChangedError as error:
        raise HTTPException(409, {"code": "file_changed", "message": str(error)}) from error
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


XSCHEM_RUNS_PROJECT_CODE = (
    "Nothing was run. Xschem runs Tcl code that a schematic, its symbols or the project's "
    "xschemrc can contain, so render only a project you trust.")


class SchematicRenderRequest(BaseModel):
    root: str
    path: str = Field(min_length=1, max_length=1024)
    # The person's go-ahead, given in the preview. Only a real boolean counts.
    runProjectCode: StrictBool = False


# A POST: an image address, a link or a plain page request cannot start this, and a browser sends
# the Origin with another page's POST, which trust.py refuses.
@app.post("/api/v1/projects/schematic")
async def render_project_schematic(request: SchematicRenderRequest) -> FileResponse:
    if not request.runProjectCode:
        raise HTTPException(status_code=409, detail=XSCHEM_RUNS_PROJECT_CODE)
    root, path = request.root, request.path
    try:
        project_trust.require_trust(root)
        picture = await schematic_preview.render(runtime, projects, root, path)
        return FileResponse(picture, media_type="image/svg+xml",
                            headers={"Cache-Control": "no-store"})
    except schematic_preview.SheetNotDrawn as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.get("/api/v1/tools/verilator", response_model=ToolStatus)
async def verilator_status(descriptorPath: str | None = None) -> ToolStatus:
    return await suite_probe(verilator, descriptorPath)


@app.get("/api/v1/tools/yosys", response_model=ToolStatus)
async def yosys_status(descriptorPath: str | None = None) -> ToolStatus:
    """What the formal, equivalence, clock/reset and constraint checks run."""
    return await suite_probe(DigitalAdapter(runtime, projects, "formal"), descriptorPath)


async def suite_probe(adapter, descriptor_path, *args):
    if descriptor_path is None:
        return await adapter.probe(*args)
    try:
        with suite_scope(projects.open(descriptor_path)):
            return await adapter.probe(*args)
    except (ProjectError, OSError, TimeoutError) as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


async def layout_probe(adapter, descriptor_path):
    """Are the tools and the files of this project's process there for its layout?"""
    if descriptor_path is None:
        return await adapter.probe()
    try:
        project = projects.open(descriptor_path)
        with suite_scope(project):
            return await adapter.probe((project.descriptor.get("layout") or {}).get("pdk"))
    except (ProjectError, OSError, TimeoutError) as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


@app.get("/api/v1/tools/ngspice", response_model=ToolStatus)
async def ngspice_status(descriptorPath: str | None = None) -> ToolStatus:
    return await suite_probe(ngspice, descriptorPath)


@app.get("/api/v1/tools/layout", response_model=ToolStatus)
async def layout_status(descriptorPath: str | None = None) -> ToolStatus:
    return await layout_probe(layout_verification, descriptorPath)


@app.get("/api/v1/tools/post-layout", response_model=ToolStatus)
async def post_layout_status(descriptorPath: str | None = None) -> ToolStatus:
    return await layout_probe(post_layout, descriptorPath)


@app.get("/api/v1/tools/rc-transient", response_model=ToolStatus)
async def rc_transient_status(descriptorPath: str | None = None) -> ToolStatus:
    return await layout_probe(rc_transient, descriptorPath)


@app.get("/api/v1/tools/cace", response_model=ToolStatus)
async def cace_status() -> ToolStatus:
    return await cace.probe()


@app.get("/api/v1/pdks")
async def list_pdks() -> list[dict]:
    """Process nodes, what each supports per domain, and what is installed in the runtime."""
    found = await pdks.installations(runtime)
    return [{**profile.summary(), "installation": one}
            for profile, one in zip(pdks.NODES.values(), found, strict=True)]


@app.get("/api/v1/tools/librelane", response_model=FlowAdapterStatus)
async def librelane_status(
    pdk: str = Query(default="sky130A"), scl: str = Query(default="sky130_fd_sc_hd")
) -> FlowAdapterStatus:
    return await librelane.probe(pdk, scl)


@app.get("/api/v1/flows/adapters", response_model=list[FlowAdapterStatus])
async def list_flow_adapters(
    pdk: str = Query(default="sky130A"), scl: str = Query(default="sky130_fd_sc_hd"),
    descriptorPath: str | None = None,
) -> list[FlowAdapterStatus]:
    return [await suite_probe(adapter, descriptorPath, pdk, scl)
            for adapter in flow_registry.list()]


@app.post("/api/v1/simulations", response_model=Job, status_code=202)
async def start_simulation(request: SimulationStartRequest) -> Job:
    try:
        project = projects.open(request.descriptorPath)
        project_trust.require_trust(project)
        if not project.descriptor.get("design") or not project.descriptor.get("simulation"):
            raise HTTPException(status_code=409, detail=(
                "Nothing to simulate yet: add RTL inputs and Digital simulation in "
                "Project settings (project switcher)"))
        tests = project_tests.tests_of(project.descriptor)
        test = (tests[0] if request.test is None else
                project_tests.named(project.descriptor, request.test))
        if test is None:
            raise HTTPException(status_code=404, detail=project_tests.unknown(request.test))
        engine = {"iverilog": "icarus"}.get(request.engine, request.engine) or test.settings[
            "engine"]
        if request.measure and engine == "icarus":
            raise HTTPException(status_code=409, detail=(
                "Icarus cannot measure which lines a test reaches. Use Verilator for this test."))
        refuse_beside(test_lists, pipelines, project)
        await ask_before(project_tests.view(project, test), "simulation", request.anyway,
                         "icarus" if engine == "icarus" else "")
        refuse_beside(test_lists, pipelines, project)   # the question took its time
        return await jobs.create_simulation(
            project, test=test.name, adapter=jobs.adapters.get(engine, jobs.adapter),
            seed=request.seed, **({"measure": True} if request.measure else {}))
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    except SimulationFailed as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.post("/api/v1/simulations/spice", response_model=Job, status_code=202)
async def start_spice_simulation(request: SimulationStartRequest) -> Job:
    try:
        project = projects.open(request.descriptorPath)
        project_trust.require_trust(project)
        return await analog_jobs.create_simulation(project)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    except SimulationFailed as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.post("/api/v1/engineering/rtl-lint", response_model=Job, status_code=202)
async def start_rtl_lint(request: SimulationStartRequest) -> Job:
    try:
        project = projects.open(request.descriptorPath)
        project_trust.require_trust(project)
        await ask_before(project, "rtl_lint", request.anyway)
        return await lint_jobs.create_simulation(project)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    except SimulationFailed as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.post("/api/v1/engineering/digital", response_model=Job, status_code=202)
async def start_digital_check(request: DigitalCheckRequest) -> Job:
    try:
        project = projects.open(request.descriptorPath)
        project_trust.require_trust(project)
        return await digital_jobs[request.mode].create_simulation(project)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    except SimulationFailed as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.post("/api/v1/engineering/timing-paths")
def inspect_timing_paths(request: SimulationStartRequest) -> dict:
    try:
        return timing_inventory(projects.open(request.descriptorPath), projects)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.post("/api/v1/mixed/bridge-pwm")
def bridge_digital_pwm(request: SimulationStartRequest) -> dict[str, str | int | list[str]]:
    try:
        project = projects.open(request.descriptorPath)
        analog = project.descriptor.get("analog")
        if not project.descriptor.get("simulation") or not analog or not analog.get("netlist"):
            raise BridgeError("This project needs both a digital simulation and an analog netlist")
        # The first test of the project speaks for its digital part.
        test, said = project_tests.tests_of(project.descriptor)[0], {"id", "kind", "test",
                                                                     "settingsDigest", "benchId"}
        source_job = next(
            (
                candidate
                for candidate in jobs.list()
                if candidate.projectRoot == project.root
                and candidate.kind == "simulation"
                and candidate.status == "succeeded"
                and any(artifact.name.endswith(".vcd") for artifact in candidate.artifacts)
                and project_tests.owner_of(candidate.model_dump(include=said),
                                           project.descriptor) == test
            ),
            None,
        )
        several = project_tests.several(project.descriptor)
        if source_job is None:
            raise BridgeError(f"Run the {f'test {test.name}' if several else 'digital simulation'} "
                              "first. It must pass.")
        old = staleness(
            source_job.model_dump(), project.descriptor, projects.input_fingerprint(project)
        )
        if old:
            raise BridgeError(
                f"The last {f'run of the test {test.name}' if several else 'digital simulation'} "
                f"is out of date: {old}. Run it again.")
        artifact = next(a for a in source_job.artifacts if a.name.endswith(".vcd"))
        vcd = projects._inside_root(project.root, artifact.path)  # noqa: SLF001
        targets = bridge_decks(project.descriptor)
        count = bridge_pwm(projects, project.root, targets, vcd, pwm_voltage(project.descriptor))
        return {"edges": count, "paths": targets, "sourceJob": source_job.id,
                **({"test": test.name} if several else {})}
    except (ProjectError, BridgeError, OSError) as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


@app.get("/api/v1/mixed/defaults")
def digital_signal_defaults(descriptorPath: str = Query(), job: str | None = Query(default=None),
                            artifactPath: str | None = Query(default=None)) -> dict:
    """The voltage of a 1 in this project, a recorded simulation and the names of its signals."""
    try:
        project = projects.open(descriptorPath)
        return signal_defaults(projects, project, jobs.list(), job, artifactPath)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.post("/api/v1/mixed/signal-handoff")
def export_digital_signals(request: SignalHandoffRequest, http: Request) -> dict:
    trusted_suite_request(http)
    try:
        project = projects.open(request.descriptorPath)
        if project_jobs_active(project.root):
            raise BridgeError("Stop active project runs before preparing a handoff")
        source = next((job for job in jobs.list() if job.id == request.sourceJob
                       and job.projectRoot == project.root and job.status == "succeeded"), None)
        if source is None:
            raise BridgeError("Select a successful digital simulation from this project")
        if not any(artifact.path == request.artifactPath and artifact.path.lower().endswith(".vcd")
                   for artifact in source.artifacts):
            raise BridgeError("Select a recorded VCD artifact from that simulation")
        old = staleness(
            source.model_dump(), project.descriptor, projects.input_fingerprint(project)
        )
        if not source.inputFingerprint or old:
            raise BridgeError("This simulation is out of date: "
                              f"{old or 'its files are not known'}. Run it again.")
        path = projects._inside_root(project.root, request.artifactPath)  # noqa: SLF001
        return export_signal_handoff(projects, project, request, path)
    except (ProjectError, BridgeError, OSError, UnicodeError) as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


@app.post("/api/v1/submission/prepare")
def prepare_target_submission(request: SimulationStartRequest) -> dict:
    try:
        return prepare_submission(projects.open(request.descriptorPath), projects)
    except (ProjectError, OSError, UnicodeError) as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


@app.get("/api/v1/layout/start")
async def can_start_layout(descriptorPath: str) -> dict:
    """Whether the window offers it. Only reads the project."""
    try:
        reason = layout_start.reason_against(projects.open(descriptorPath), projects)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    return {"possible": reason is None, "reason": reason}


@app.post("/api/v1/layout/start")
async def start_layout_from_drawing(request: SimulationStartRequest) -> dict:
    """The parts of the drawing as the beginning of a layout by hand (``layout_start``)."""
    try:
        project = projects.open(request.descriptorPath)
        project_trust.require_trust(project)
        return asdict(await layout_start.start(
            runtime, projects, project, native_tools_source(interactive_tools, embedded_tools)))
    except (ProjectError, SimulationFailed, RuntimeUnavailable, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.post("/api/v1/layout/verify", response_model=Job, status_code=202)
async def start_layout_verification(request: SimulationStartRequest) -> Job:
    try:
        project = projects.open(request.descriptorPath)
        project_trust.require_trust(project)
        return await layout_jobs.create_simulation(project)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    except SimulationFailed as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.post("/api/v1/layout/transient", response_model=Job, status_code=202)
async def start_post_layout_transient(request: SimulationStartRequest) -> Job:
    try:
        project = projects.open(request.descriptorPath)
        project_trust.require_trust(project)
        if not project.descriptor.get("layout", {}).get("postLayout"):
            raise ProjectError("This project has no post-layout transient bench")
        return await post_layout_jobs.create_simulation(project)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    except SimulationFailed as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.post("/api/v1/layout/rc-transient", response_model=Job, status_code=202)
async def start_rc_transient(request: SimulationStartRequest) -> Job:
    try:
        project = projects.open(request.descriptorPath)
        project_trust.require_trust(project)
        if not project.descriptor.get("layout", {}).get("postLayout"):
            raise ProjectError("This project has no post-layout transient bench")
        return await rc_jobs.create_simulation(project)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    except SimulationFailed as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.post("/api/v1/characterization/cace", response_model=Job, status_code=202)
async def start_cace(request: SimulationStartRequest) -> Job:
    try:
        project = projects.open(request.descriptorPath)
        project_trust.require_trust(project)
        return await cace_jobs.create_simulation(project)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    except SimulationFailed as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.post("/api/v1/characterization/monte-carlo", response_model=Job, status_code=202)
async def start_monte_carlo(request: SimulationStartRequest) -> Job:
    try:
        project = projects.open(request.descriptorPath)
        project_trust.require_trust(project)
        if not project.descriptor.get("monteCarlo"):
            raise ProjectError("This project has no Monte Carlo settings")
        return await monte_carlo_jobs.create_simulation(project)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    except SimulationFailed as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


class ConditionsStartRequest(BaseModel):
    descriptorPath: str
    choice: conditions.Choice


@app.get("/api/v1/characterization/conditions")
def shown_conditions(descriptorPath: str = Query()) -> dict[str, Any]:
    """The corners of the kit and the supplies of the circuit, to choose from."""
    try:
        return conditions.offer(projects.open(descriptorPath), projects)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.post("/api/v1/characterization/conditions", response_model=Job, status_code=202)
async def start_conditions(request: ConditionsStartRequest) -> Job:
    try:
        project = projects.open(request.descriptorPath)
        project_trust.require_trust(project)
        conditions.check(project, request.choice)
        refuse_beside(test_lists, pipelines, project)
        return await conditions_jobs.create_simulation(
            project, adapter=ConditionsAdapter(runtime, projects, request.choice))
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    except SimulationFailed as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.post("/api/v1/signoff/run", response_model=Job, status_code=202)
async def start_signoff(request: SimulationStartRequest) -> Job:
    try:
        project = projects.open(request.descriptorPath)
        project_trust.require_trust(project)
        config = project.descriptor.get("signoff", {})
        if not config.get("target") or not config.get("ruleReference") or not config.get("checks"):
            raise ProjectError(
                "Configure the target's acceptance rules and checks before running signoff"
            )
        return await signoff_jobs.create_simulation(project)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    except SimulationFailed as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


# The points that a person has seen and kept while this service runs (start_checks.kept).
ANSWERED: set[tuple[str, str]] = set()


async def refuse_impossible(project: ProjectInfo, to_step: str | None) -> None:
    """Says why this build cannot be made at all: before any question, whose yes would only end in
    the refusal, and before a simulation that the build waits for."""
    manager = orfs_jobs if project.descriptor["asic"]["flow"] == "orfs" else flow_jobs
    if wrong := await asyncio.to_thread(manager.impossible, project, to_step):
        raise ProjectError(wrong)


async def ask_before(project: ProjectInfo, kind: str, anyway: bool, tool: str = "",
                     simulate: bool = False) -> None:
    """One question with all that a person should know before this run. ``anyway`` answers it."""
    try:
        points = await asyncio.to_thread(
            start_question, project, projects, kind,
            lambda: owned_job_ids((*job_managers(), orfs_jobs)), tool, simulate,
            lambda: test_lists.at_work(project.root))
    except (ProjectError, OSError, ValueError):
        return   # the run itself says what is wrong with the files
    keys = await asyncio.to_thread(lambda: [(project.root, kept(project, one)) for one in points])
    if anyway:
        ANSWERED.update(key for key in keys if key[1])
        return
    points = [one for one, key in zip(points, keys, strict=True) if key not in ANSWERED]
    if points:
        raise HTTPException(409, {"code": "ask_before_start", "points": points,
                                  "message": " ".join(one["message"] for one in points)})


# Every test of a project, one after the other: GET and POST /api/v1/test-lists and
# /api/v1/test-lists/{id}/cancel.
app.include_router(build_test_lists_router(test_lists, pipelines, projects, project_trust,
                                           ask_before))


def _build_under_way(root: Path) -> Job | None:
    """The full build of this chip that waits or runs. A step, a block and a candidate of an
    experiment are other work. A build that was told to stop still copies its finished steps, which
    can take minutes: the next one waits in line for it and is no second one."""
    stopped = flow_jobs.stopping() | orfs_jobs.stopping()
    for manager in (flow_jobs, orfs_jobs):
        for job in manager.list(str(root), logs=0):
            options = job.runOptions or {}
            if (job.status in {"queued", "running"} and job.id not in stopped
                    and not job.experiment
                    and not options.get("toStep") and not options.get("block")):
                return job
    return None


def _refuse_second_build(root: str) -> None:
    """Says which build of this chip is under way, also one that was asked for a moment ago."""
    going = _build_under_way(root)
    begun = None if going else flow_jobs.beginning(root) or orfs_jobs.beginning(root)
    if going or begun:
        status = going.status if going else "starting"
        raise HTTPException(409, {
            "code": "already_building", "job": going.id if going else begun,
            "startedAt": going.startedAt.isoformat() if going and going.startedAt else None,
            "status": status,
            "message": f"This chip {'waits in line to be' if status == 'queued' else 'is being'}"
            " built already. Watch that build, or start another one with Build chip."})


@app.post("/api/v1/flows/asic", response_model=Job, status_code=202)
async def start_asic_flow(request: AsicFlowStartRequest) -> Job:
    try:
        project = projects.open(request.descriptorPath)
        project_trust.require_trust(project)
        adapter_id = project.descriptor["asic"]["flow"]
        if flow_registry.get(adapter_id) is None:
            raise ProjectError(f"Unknown ASIC flow adapter: {adapter_id}")
        full = not request.toStep and not request.block
        if full and not request.again:
            _refuse_second_build(project.root)
        options = {}
        if request.toStep:
            options["toStep"] = request.toStep
        if request.skipSteps:
            for step in request.skipSteps:
                if not step.replace(".", "").replace("_", "").isalnum():
                    raise ProjectError(f"Invalid step id: {step}")
            options["skipSteps"] = request.skipSteps
        if adapter_id == "orfs" and (options or request.block):
            raise ProjectError("Partial runs and blocks are LibreLane features")
        if options:
            catalogue = await librelane_catalogue.get(project.root)
            known = {step["id"] for step in (catalogue or {}).get("flows", {})
                     .get("Classic", {}).get("steps", [])}
            for step in [request.toStep, *request.skipSteps]:
                if step and known and step not in known:
                    raise ProjectError(f"{step} is not a step of the installed LibreLane flow")
        if request.block:
            from nanomuckd.blocks import BlockError, block_view

            try:
                project = block_view(project, request.block)
            except BlockError as error:
                raise ProjectError(str(error)) from error
            options["block"] = request.block
        manager = orfs_jobs if adapter_id == "orfs" else flow_jobs
        if full or request.toStep == TIMING_STEP and not request.block:
            await refuse_impossible(project, request.toStep)
            await ask_before(project, "asic_flow" if full else "timing", request.anyway)
        if full and not request.again:
            _refuse_second_build(project.root)   # nothing waits between this and the new build
        return await manager.create(project, options=options or None)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    except FlowFailed as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.get("/api/v1/jobs", response_model=list[Job])
def list_jobs(
    root: str | None = Query(None), logs: int | None = Query(None, ge=0, le=10_000)
) -> list[Job]:
    """All runs, newest first. ``root`` keeps the runs of one project folder, ``logs`` the last
    lines of each log: a window that shows a list asks for both."""
    managers = (jobs, lint_jobs, *digital_jobs.values(), analog_jobs, layout_jobs,
                post_layout_jobs, rc_jobs, cace_jobs, monte_carlo_jobs, conditions_jobs,
                signoff_jobs, flow_jobs, orfs_jobs)
    return sorted(
        [job for manager in managers for job in manager.list(root, logs)]
        + copies(tuple(micro_records.values()), root, logs),
        key=lambda job: job.createdAt,
        reverse=True,
    )


def _build_jobs(job_id: str) -> JobManager:
    """The manager that runs this build. Both read the saved records of a project, and the one that
    does not run the build holds a copy that says so."""
    held = [(manager, job) for manager in (flow_jobs, orfs_jobs) if (job := manager.get(job_id))]
    return next((manager for manager, job in held if job.stage != UNOWNED_STAGE),
                held[0][0] if held else flow_jobs)


@app.get("/api/v1/jobs/{job_id}", response_model=Job)
def get_job(job_id: str) -> Job:
    job = (
        jobs.get(job_id)
        or lint_jobs.get(job_id)
        or next((m.get(job_id) for m in digital_jobs.values() if m.get(job_id)), None)
        or analog_jobs.get(job_id)
        or layout_jobs.get(job_id)
        or post_layout_jobs.get(job_id)
        or rc_jobs.get(job_id)
        or cace_jobs.get(job_id)
        or monte_carlo_jobs.get(job_id)
        or conditions_jobs.get(job_id)
        or signoff_jobs.get(job_id)
        or _build_jobs(job_id).get(job_id)
        or micro_records.get(job_id)
    )
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    return job


class RecheckRequest(BaseModel):
    descriptorPath: str


@app.post("/api/v1/jobs/{job_id}/recheck", response_model=Job)
async def recheck_job(job_id: str, request: RecheckRequest) -> Job:
    """Re-assess a finished ASIC build's acceptance with the current rules from its own run
    outputs (nothing is rerun); the job log records the re-check."""
    try:
        project = projects.open(request.descriptorPath)
        job = await flow_jobs.recheck(job_id, project)
    except (ProjectError, OSError, ValueError) as error:
        raise bad_request(ProjectError(str(error))) from error
    if job is None:
        raise HTTPException(status_code=404, detail="No finished ASIC build with that id")
    return job


@app.post("/api/v1/jobs/{job_id}/start-now", response_model=Job)
async def start_job_now(job_id: str) -> Job:
    """Starts a chip build that waits in line, beside the one that runs."""
    job = await _build_jobs(job_id).start_now(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    return job


@app.post("/api/v1/jobs/{job_id}/cancel", response_model=Job)
async def cancel_job(job_id: str) -> Job:
    installation = digital_jobs["install"].get(job_id)
    if installation and installation.status == "running" and installation.stage == "run":
        raise HTTPException(status_code=409, detail=(
            "Package installation cannot be cancelled once apt starts; wait for completion"
        ))
    # Stop on a test ends its list, also when this test has ended in the meantime.
    if list_id := test_lists.of_job(job_id):
        await test_lists.cancel(list_id)
    job = await jobs.cancel(job_id)
    if not job:
        job = await lint_jobs.cancel(job_id)
    for manager in digital_jobs.values():
        if not job:
            job = await manager.cancel(job_id)
    if not job:
        job = await analog_jobs.cancel(job_id)
    if not job:
        job = await layout_jobs.cancel(job_id)
    if not job:
        job = await post_layout_jobs.cancel(job_id)
    if not job:
        job = await rc_jobs.cancel(job_id)
    if not job:
        job = await cace_jobs.cancel(job_id)
    if not job:
        job = await monte_carlo_jobs.cancel(job_id)
    if not job:
        job = await conditions_jobs.cancel(job_id)
    if not job:
        job = await signoff_jobs.cancel(job_id)
    if not job:
        job = await _build_jobs(job_id).cancel(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    return job


@app.get("/api/v1/jobs/{job_id}/artifacts/{artifact_path:path}")
@app.head("/api/v1/jobs/{job_id}/artifacts/{artifact_path:path}")
def get_job_artifact(job_id: str, artifact_path: str, view: bool = Query(False),
                     tail: int = Query(0, ge=0, le=1_000_000)) -> Response:
    """A job's output file. ``view=true`` on a VCD returns the same waveform without empty
    timestamps (see waveforms.py), which is what the IDE's viewer loads. ``tail=N`` returns
    the last N bytes as text (a live log). Paths starting with ``live/`` read a running
    build's scratch directory. An ``earlier-`` id reads a run that came with the folder."""
    if job_id.startswith(earlier_runs.VIEW_PREFIX):
        return _earlier_artifact(job_id, artifact_path, tail)
    if artifact_path.startswith(LIVE_PREFIX):
        return _live_artifact(job_id, artifact_path[len(LIVE_PREFIX):], tail)
    job = (
        jobs.get(job_id)
        or lint_jobs.get(job_id)
        or next((m.get(job_id) for m in digital_jobs.values() if m.get(job_id)), None)
        or analog_jobs.get(job_id)
        or layout_jobs.get(job_id)
        or post_layout_jobs.get(job_id)
        or rc_jobs.get(job_id)
        or cace_jobs.get(job_id)
        or monte_carlo_jobs.get(job_id)
        or conditions_jobs.get(job_id)
        or signoff_jobs.get(job_id)
        or flow_jobs.get(job_id)
        or micro_records.get(job_id)
    )
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    known = next((artifact for artifact in job.artifacts if artifact.path == artifact_path), None)
    job_prefix = f".wafersmith/runs/{job.id}/"
    if not known and not artifact_path.startswith(job_prefix):
        raise HTTPException(status_code=404, detail="Artifact not found")
    try:
        target = projects._inside_root(job.projectRoot, artifact_path)  # noqa: SLF001
        job_directory = projects._inside_root(job.projectRoot, job_prefix.rstrip("/"))  # noqa: SLF001
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    if not known and job_directory not in Path(target).parents:
        # Any file inside this job's own run directory (step logs, configs, reports).
        raise HTTPException(status_code=404, detail="Artifact not found")
    if not is_readable_file(Path(target)):
        raise HTTPException(status_code=404, detail="Artifact file no longer exists")
    if tail:
        return PlainTextResponse(_tail(Path(target), tail))
    if view and Path(target).suffix.lower() == ".vcd":
        from nanomuckd.waveforms import compacted

        return FileResponse(compacted(Path(target)), media_type="application/vnd.vcd",
                            filename=Path(target).name)
    if known:
        return FileResponse(target, media_type=known.mediaType, filename=known.name)
    return FileResponse(target, media_type=media_type(Path(target)), filename=Path(target).name)


def _earlier_artifact(view_id: str, relative: str, tail: int) -> Response:
    """A file of an earlier run (earlier_runs.py), served from the opened folder as data: its
    type comes from its name, never from the record, a browser may not run it, and the
    waveform is served as saved (``view=true`` would write a compacted copy)."""
    target = earlier_runs.artifact(view_id, relative)
    if target is None:
        raise HTTPException(status_code=404, detail="Artifact not found")
    headers = {"X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox"}
    if tail:
        return PlainTextResponse(_tail(target, tail), headers=headers)
    media = "application/vnd.vcd" if target.suffix.lower() == ".vcd" else media_type(target)
    return FileResponse(target, media_type=media, filename=target.name, headers=headers)


def scratch_root() -> Path | None:
    """Where the runtime keeps running builds, as a path this process can read."""
    status = runtime.status()
    if status.status != "available":
        return None
    if status.type == "wsl":
        # The app's runtime is wrapped (SuiteRuntime holds the WslRuntime as its delegate): asking
        # the wrapper for the distribution found none, so this answered None on every Windows PC
        # and no running build was ever read from the runtime's scratch space.
        holder = runtime
        distribution = getattr(holder, "distribution", None)
        for _ in range(4):
            if distribution or not hasattr(holder, "delegate"):
                break
            holder = holder.delegate
            distribution = getattr(holder, "distribution", None)
        return Path(f"//wsl.localhost/{distribution}/tmp") if distribution else None
    return Path("/tmp")


def _tail(path: Path, size: int) -> str:
    with path.open("rb") as handle:
        handle.seek(0, 2)
        length = handle.tell()
        handle.seek(max(0, length - size))
        data = handle.read()
    text = data.decode("utf-8", errors="replace")
    # Drop the partial first line when the tail starts mid-file.
    return text.split("\n", 1)[1] if length > size and "\n" in text else text


def _live_artifact(job_id: str, relative: str, tail: int) -> Response:
    job = flow_jobs.get(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    live = live_run_directory(job, scratch_root())
    if live is None:
        raise HTTPException(status_code=404, detail="The build is no longer running here; "
                                                    "reopen the steps for its saved outputs")
    target = (live / relative).resolve()
    if live.resolve() not in target.parents or not target.is_file():
        raise HTTPException(status_code=404, detail="Artifact not found")
    if tail:
        return PlainTextResponse(_tail(target, tail))
    return FileResponse(target, media_type=media_type(target), filename=target.name)


def _flow_job(job_id: str) -> Job:
    job = flow_jobs.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="ASIC job not found")
    return job


@app.get("/api/v1/jobs/{job_id}/steps")
async def job_steps(job_id: str) -> dict:
    job = _flow_job(job_id)
    catalogue = librelane_catalogue.cached()
    flow = "Classic"
    if job.generatedConfig:
        try:
            config_path = projects._inside_root(job.projectRoot, job.generatedConfig)  # noqa: SLF001
            flow = json.loads(config_path.read_text(encoding="utf-8"))["meta"]["flow"]
        except (OSError, ValueError, KeyError, TypeError, ProjectError):
            flow = "Classic"
    steps = (catalogue or {}).get("flows", {}).get(flow, {}).get("steps")
    running = job.status in {"queued", "running"}
    # In a thread: Windows can need seconds to say which Linux there is.
    live = (live_run_directory(job, await asyncio.to_thread(scratch_root)) if running else None)
    result = await asyncio.to_thread(list_steps, job, steps, live)
    for step in result["steps"]:
        step["debug"] = debug_commands(job, step, "")
    result["debugAliasSupported"] = runtime.known_status().type == "wsl"
    return result


@app.get("/api/v1/jobs/{job_id}/findings")
async def job_findings(job_id: str) -> dict:
    from nanomuckd.run_findings import review_run
    return await asyncio.to_thread(review_run, get_job(job_id))


@app.get("/api/v1/jobs/{job_id}/evidence")
async def job_evidence(
    job_id: str,
    check: str | None = Query(None, pattern=r"^[a-z0-9_]{1,40}$"),
    step: str | None = Query(None, pattern=r"^[0-9]{1,4}-[a-z0-9_-]{1,100}$"),
) -> dict:
    """Open evidence: where one finding of a saved ASIC build is (the stage, the tool's message,
    the report and the line when the tool's output names it, the clock constraint). It reads the
    run's saved files only: no tool, no job, no write."""
    from nanomuckd.run_evidence import EvidenceError, evidence
    try:
        return await asyncio.to_thread(evidence, get_job(job_id), check, step)
    except EvidenceError as error:
        raise HTTPException(status_code=error.status, detail=str(error)) from error


@app.get("/api/v1/jobs/{job_id}/compare")
def compare_jobs(job_id: str, other: str = Query()) -> dict:
    """LibreLane parameters and input files that differ between two ASIC builds."""
    from nanomuckd.run_compare import compare

    newer, older = _flow_job(job_id), _flow_job(other)
    if newer.projectRoot != older.projectRoot:
        raise HTTPException(status_code=400, detail="The builds belong to different projects")
    return compare(newer, older)


@app.post("/api/v1/jobs/{job_id}/debug-alias")
async def job_debug_alias(job_id: str) -> dict:
    job = _flow_job(job_id)
    design = Path(job.projectRoot) / ".wafersmith" / "runs" / job.id / "design"
    created = await librelane.ensure_debug_alias(job.id, design)
    return {"alias": scratch_directory(job.id, run_directory(job)), "created": created}


@app.get("/api/v1/flows/librelane/catalogue")
async def librelane_variables(descriptorPath: str = Query(), refresh: bool = False) -> dict:
    try:
        project = projects.open(descriptorPath)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    catalogue = await librelane_catalogue.get(project.root, refresh=refresh)
    if catalogue is None:
        raise HTTPException(status_code=409, detail=librelane_catalogue.last_error)
    return catalogue


@app.get("/api/v1/flows/cells")
async def cells_to_leave_out(descriptorPath: str = Query()) -> dict:
    """The cells of the project's library, and the slow ones of its newest build, to choose from."""
    try:
        project = projects.open(descriptorPath)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    return await cell_choice.choices(Path(project.root), project.descriptor.get("asic") or {})


@app.post("/api/v1/flows/librelane/validate-overrides")
async def validate_librelane_overrides(request: OverrideValidationRequest) -> dict:
    try:
        project = projects.open(request.descriptorPath)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    catalogue = await librelane_catalogue.get(project.root)
    try:
        config, paths = resolve_overrides(request.overrides, catalogue, "Classic", projects,
                                          project.root)
    except OverrideError as error:
        return {"valid": False, "error": str(error), "config": {}, "paths": []}
    return {"valid": True, "error": None, "config": config, "paths": paths}


def _experiment_project(descriptor_path: str) -> ProjectInfo:
    try:
        project = projects.open(descriptor_path)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    experiments.load(project)
    return project


def _experiment_error(error: Exception) -> HTTPException:
    if isinstance(error, KeyError):
        return HTTPException(status_code=404, detail="Experiment or candidate not found")
    if isinstance(error, ExperimentConflict):
        return HTTPException(status_code=409, detail=str(error))
    return HTTPException(status_code=400, detail=str(error))


EXPERIMENT_ERRORS = (ExperimentError, ExperimentConflict, ProjectError, OSError, KeyError)


@app.get("/api/v1/experiments/catalogue")
def experiment_catalogue(descriptorPath: str = Query()) -> dict:
    return experiments.catalogue(_experiment_project(descriptorPath))


@app.post("/api/v1/experiments/preview")
def preview_experiment(request: ExperimentRequest) -> dict:
    project = _experiment_project(request.descriptorPath)
    try:
        return experiments.plan(project, request)
    except EXPERIMENT_ERRORS as error:
        raise _experiment_error(error) from error


@app.post("/api/v1/experiments", status_code=201)
async def create_experiment(request: ExperimentRequest) -> dict:
    project = _experiment_project(request.descriptorPath)
    project_trust.require_trust(project)
    try:
        return (await experiments.create(project, request)).view()
    except EXPERIMENT_ERRORS as error:
        raise _experiment_error(error) from error


@app.get("/api/v1/experiments")
def list_experiments(descriptorPath: str = Query()) -> list[dict]:
    project = _experiment_project(descriptorPath)
    return [record.view() for record in experiments.list(project.root)]


@app.get("/api/v1/experiments/{experiment_id}")
def get_experiment(experiment_id: str, descriptorPath: str = Query()) -> dict:
    project = _experiment_project(descriptorPath)
    try:
        return experiments.get(project, experiment_id).view()
    except EXPERIMENT_ERRORS as error:
        raise _experiment_error(error) from error


@app.post("/api/v1/experiments/{experiment_id}/cancel")
async def cancel_experiment(experiment_id: str, request: ExperimentActionRequest) -> dict:
    project = _experiment_project(request.descriptorPath)
    try:
        return (await experiments.cancel(project, experiment_id)).view()
    except EXPERIMENT_ERRORS as error:
        raise _experiment_error(error) from error


@app.post("/api/v1/experiments/{experiment_id}/resume")
async def resume_experiment(experiment_id: str, request: ExperimentActionRequest) -> dict:
    project = _experiment_project(request.descriptorPath)
    project_trust.require_trust(project)
    try:
        return (await experiments.resume(project, experiment_id)).view()
    except EXPERIMENT_ERRORS as error:
        raise _experiment_error(error) from error


@app.post("/api/v1/experiments/{experiment_id}/candidates/{candidate_id}/cancel")
async def cancel_experiment_candidate(
    experiment_id: str, candidate_id: str, request: ExperimentActionRequest
) -> dict:
    project = _experiment_project(request.descriptorPath)
    try:
        return (await experiments.cancel_candidate(project, experiment_id, candidate_id)).view()
    except EXPERIMENT_ERRORS as error:
        raise _experiment_error(error) from error


@app.post("/api/v1/experiments/{experiment_id}/candidates/{candidate_id}/retry")
async def retry_experiment_candidate(
    experiment_id: str, candidate_id: str, request: ExperimentActionRequest
) -> dict:
    project = _experiment_project(request.descriptorPath)
    project_trust.require_trust(project)
    try:
        return (await experiments.retry(project, experiment_id, candidate_id)).view()
    except EXPERIMENT_ERRORS as error:
        raise _experiment_error(error) from error


@app.get("/api/v1/experiments/{experiment_id}/promotion")
def experiment_promotion_preview(
    experiment_id: str, descriptorPath: str = Query(), candidateId: str = Query()
) -> dict:
    project = _experiment_project(descriptorPath)
    try:
        return experiments.promotion_preview(project, experiment_id, candidateId)
    except EXPERIMENT_ERRORS as error:
        raise _experiment_error(error) from error


@app.post("/api/v1/experiments/{experiment_id}/promote")
async def promote_experiment_candidate(experiment_id: str, request: PromotionRequest) -> dict:
    project = _experiment_project(request.descriptorPath)
    try:
        return await experiments.promote(project, experiment_id, request)
    except EXPERIMENT_ERRORS as error:
        raise _experiment_error(error) from error


@app.post("/api/v1/experiments/{experiment_id}/export")
def export_experiment(experiment_id: str, request: ExperimentActionRequest) -> dict:
    project = _experiment_project(request.descriptorPath)
    try:
        return experiments.export(project, experiment_id)
    except EXPERIMENT_ERRORS as error:
        raise _experiment_error(error) from error


class ChipPlanRequest(BaseModel):
    descriptorPath: str
    chip: dict | None = None


def _chip_reference() -> dict:
    return {
        "driveModes": {key: {"dm": dm, "description": text}
                       for key, (dm, text) in DRIVE_MODES.items()},
        "supplies": {key: {"master": master, "description": text}
                     for key, (master, text) in SUPPLY.items()},
    }


@app.post("/api/v1/chip/plan")
async def chip_plan(request: ChipPlanRequest) -> dict:
    """Validate a saved or draft chip plan against the core ports and the PDK pad LEF."""
    try:
        project = projects.open(request.descriptorPath)
        project_trust.require_trust(project)
        if request.chip is not None:
            draft = {**project.descriptor, "chip": request.chip}
            projects._validate(draft)  # noqa: SLF001 - schema check without saving
            project = ProjectInfo(root=project.root, descriptorPath=project.descriptorPath,
                                  descriptor=draft)
    except (ProjectError, OSError) as error:
        return {"valid": False, "error": str(error), **_chip_reference()}
    if "chip" not in project.descriptor:
        return {"valid": False, "error": "This project has no chip section.", **_chip_reference()}
    try:
        plan, ports = await librelane.chip.plan(project)
    except (ChipPlanError, ProjectError, OSError) as error:
        return {"valid": False, "error": str(error), "fault": getattr(error, "fault", None),
                "size": getattr(error, "size", None), **_chip_reference()}
    config = librelane_config(plan, project.descriptor["chip"], GENERATED_DIR)
    return {
        "valid": True,
        "error": None,
        "corePorts": ports,
        "plan": plan.summary(),
        "config": config,
        "timingFile": timing_names.offer(project.root, (project.descriptor.get("asic") or {}).get(
            "sdc"), plan, ports, config),
        "clock": clock_source(project),
        **_chip_reference(),
    }


@app.get("/api/v1/projects/drc-findings")
def project_drc_findings(descriptorPath: str = Query(), jobId: str = Query(
        pattern=r"^(asic|layout)-[0-9a-f]{12}$")) -> dict:
    """Every located DRC finding of an ASIC run or a layout check, to open in KLayout."""
    from nanomuckd.drc_findings import drawing_findings, run_findings

    try:
        project = projects.open(descriptorPath)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    root = Path(project.root)
    if jobId.startswith("layout-"):
        folder = root / ".wafersmith" / "runs" / jobId
        if not folder.is_dir():
            raise HTTPException(status_code=404, detail=f"No saved run {jobId}")
        return drawing_findings(root, folder)
    runs = sorted((root / ".wafersmith" / "runs" / jobId / "design" / "runs").glob("*"))
    if not runs:
        raise HTTPException(status_code=404, detail=f"No LibreLane run for {jobId}")
    return run_findings(root, runs[-1])


@app.post("/api/v1/projects/sdc-template")
async def create_sdc_template(request: NewTimingFileRequest) -> dict:
    """Write a commented starting SDC from the design's real ports and use it for builds."""
    from nanomuckd.constraints import more_clocks_said, sdc_template
    from nanomuckd.port_timing import FileInTheWay, more_clocks, write_new

    try:
        project = projects.open(request.descriptorPath)
        project_trust.require_trust(project)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    descriptor = project.descriptor
    asic = descriptor.get("asic") or {}
    if not asic or not descriptor.get("design"):
        raise HTTPException(status_code=409, detail="The project has no ASIC build")
    if descriptor.get("chip"):
        raise HTTPException(status_code=409, detail="Chip projects get their constraints "
                            "from the pad plan; edit the core's timing in the chip settings")
    if wafer_space.target_of(descriptor):
        raise HTTPException(status_code=409, detail="The frame of wafer.space brings the timing "
                            "rules of the whole chip, chip_top.sdc")
    try:
        ports = await librelane.chip.core_ports(project)
        clocks = [name for name in more_clocks(project, projects) if name in ports]
        text = sdc_template(descriptor["design"]["top"], ports, asic["clock"]["port"],
                            float(asic["clock"]["periodNs"]), pdk=asic.get("pdk"),
                            scl=asic.get("scl"), more_clocks=clocks,
                            overrides=asic.get("overrides"))
    except (ChipPlanError, ValueError, KeyError) as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    try:
        made = write_new(project, projects, workspace, ports, text, request.replace)
    except FileInTheWay as error:
        raise HTTPException(409, {"code": "timing_file_in_the_way", "file": error.file,
                                  "fits": error.fits, "message": str(error)}) from error
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    more = "" if made["existing"] else more_clocks_said(clocks)
    return {**made, "ports": len(ports), "note": " ".join(filter(None, (made["note"], more)))}


@app.post("/api/v1/projects/timing-file")
def project_timing_file(request: TimingFileRequest) -> dict:
    """Which clock the timing file of the project sets, the text with another period, and which of
    the usual limits it has. Reads only: the window shows the change and saves it as an edit."""
    from nanomuckd import timing_file

    try:
        return timing_file.inspect(projects.open(request.descriptorPath), projects, request.text,
                                   request.periodNs)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.post("/api/v1/projects/port-timing")
def project_port_timing(request: PortTimingRequest) -> dict:
    """The ports and clocks of the design for the tables of Project settings, the timing file from
    the first table, and which times the chip build uses. Reads files only."""
    from nanomuckd import port_timing

    try:
        return port_timing.describe(projects.open(request.descriptorPath), projects,
                                    request.descriptor)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.post("/api/v1/projects/port-timing/file")
def write_port_timing(request: PortTimingFileRequest) -> dict:
    """Saves the settings of the window and makes the table the timing file of the chip build."""
    from nanomuckd import port_timing

    try:
        project = projects.open(request.descriptorPath)
        refuse_while_running(project)
        return port_timing.write(project, projects, workspace, request.expectedDescriptor,
                                 request.descriptor, request.replace)
    except port_timing.FileInTheWay as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.get("/api/v1/chip/core-ports")
async def chip_core_ports(descriptorPath: str = Query()) -> dict:
    try:
        project = projects.open(descriptorPath)
        project_trust.require_trust(project)
        if "design" not in project.descriptor:
            raise ProjectError("This project has no digital design")
        if "chip" not in project.descriptor:
            project = ProjectInfo(root=project.root, descriptorPath=project.descriptorPath,
                                  descriptor={**project.descriptor, "chip": {}})
        return {"top": project.descriptor["design"]["top"],
                "ports": await librelane.chip.core_ports(project), **_chip_reference()}
    except (ChipPlanError, ProjectError, OSError) as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


class FileOperationRequest(BaseModel):
    descriptorPath: str
    op: Literal["create_file", "create_folder", "rename", "trash", "restore"]
    path: str = Field(min_length=1, max_length=1024)
    newPath: str | None = Field(default=None, max_length=1024)
    #: rename and trash: change the project settings that name the file as well.
    updateSettings: bool = False


@app.post("/api/v1/projects/file-ops")
def project_file_operation(request: FileOperationRequest) -> dict:
    try:
        project = projects.open(request.descriptorPath)
        root, descriptor = project.root, project.descriptorPath
        if request.op == "create_file":
            return {"path": workspace.create_file(root, request.path)}
        if request.op == "create_folder":
            return {"path": workspace.create_folder(root, request.path)}
        if request.op == "rename":
            if not request.newPath:
                raise ProjectError("Rename needs a new path")
            if request.updateSettings:
                refuse_while_running(project)
                path, changed = workspace.rename_with_settings(project, request.path,
                                                               request.newPath)
                return {"path": path, "project": changed}
            return {"path": workspace.rename(root, request.path, request.newPath, descriptor)}
        if request.op == "trash" and request.updateSettings:
            refuse_while_running(project)
            moved, changed, stay = workspace.trash_with_settings(project, request.path)
            return moved | {"project": changed, "left": stay}
        if request.op == "trash":
            return workspace.trash(root, request.path, descriptor)
        return {"path": workspace.restore(root, request.path)}
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.get("/api/v1/projects/trash")
def project_trash(descriptorPath: str = Query()) -> dict:
    """What can be brought back with the file operation ``restore``. Reads only."""
    try:
        return workspace.trashed(projects.open(descriptorPath).root)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.get("/api/v1/projects/search")
async def project_search(
    descriptorPath: str = Query(), query: str = Query(max_length=200),
    regex: bool = False, caseSensitive: bool = False,
) -> dict:
    try:
        project = projects.open(descriptorPath)
        return await asyncio.to_thread(workspace.search, project.root, query, regex=regex,
                                       case_sensitive=caseSensitive)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


class TerminalCreateRequest(BaseModel):
    descriptorPath: str
    cwd: str = Field(default="", max_length=1024)
    command: str = Field(default="", max_length=4000)


@app.post("/api/v1/terminals", status_code=201)
async def create_terminal(request: TerminalCreateRequest, http: Request) -> dict:
    origin = http.headers.get("origin")
    if origin is not None and not ide_origin_allowed(origin, http.headers.get("host")):
        raise HTTPException(status_code=403, detail="Terminals are only available to the IDE")
    if not http.headers.get("content-type", "").startswith("application/json"):
        raise HTTPException(status_code=415, detail="Expected application/json")
    try:
        project = projects.open(request.descriptorPath)
        if request.command:
            project_trust.require_trust(project)
        session = await terminals.create(project, request.cwd, request.command)
    except (ProjectError, OSError, RuntimeUnavailable) as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    return {**session.view(), "token": session.token}


@app.get("/api/v1/terminals")
def list_terminals(descriptorPath: str = Query()) -> list[dict]:
    try:
        project = projects.open(descriptorPath)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    return terminals.list(project.root)


@app.post("/api/v1/terminals/{terminal_id}/close")
async def close_terminal(terminal_id: str) -> dict:
    return {"closed": await terminals.close(terminal_id)}


@app.websocket("/ws/v1/terminals/{terminal_id}")
async def terminal_stream(websocket: WebSocket, terminal_id: str) -> None:
    origin = websocket.headers.get("origin")
    if not ide_origin_allowed(origin, websocket.headers.get("host")):
        await websocket.close(code=4403)
        return
    session = terminals.authorize(terminal_id, websocket.query_params.get("token"))
    if session is None:
        await websocket.close(code=4401)
        return
    await websocket.accept()
    await terminals.attach(websocket, session)


@app.websocket("/ws/v1/events")
async def event_stream(websocket: WebSocket) -> None:
    await websocket.accept()
    await websocket.send_json(connection_ready().model_dump(mode="json"))
    queue = events.subscribe()
    send_lock = asyncio.Lock()

    async def send_event(event: EventEnvelope) -> None:
        async with send_lock:
            await websocket.send_json(event.model_dump(mode="json"))

    async def forward_events() -> None:
        while True:
            await send_event(await queue.get())

    sender = asyncio.create_task(forward_events())
    try:
        while True:
            try:
                message = await asyncio.wait_for(websocket.receive_json(), timeout=20)
            except TimeoutError:
                await send_event(EventEnvelope(type="connection.keepalive"))
                continue
            except ValueError:
                await send_event(
                    EventEnvelope(type="client.error", payload={"message": "Malformed JSON"})
                )
                continue
            if message.get("type") == "ping":
                await send_event(EventEnvelope(type="connection.pong"))
            else:
                await send_event(
                    EventEnvelope(
                        type="client.error", payload={"message": "Unsupported client event"}
                    )
                )
    except WebSocketDisconnect:
        return
    finally:
        # First: a cancelled handler stops at the await, and the window would count for ever.
        events.unsubscribe(queue)
        sender.cancel()
        await asyncio.gather(sender, return_exceptions=True)


def _frontend_directory() -> Path | None:
    """The built interface beside the source, for work on the program. The packed service has none:
    the interface is in the window (scripts/build-windows.ps1 says why)."""
    source = Path(__file__).resolve().parents[2] / "app" / "dist"
    return source if (source / "index.html").is_file() else None




class TargetExportRequest(BaseModel):
    descriptorPath: str


@app.get("/api/v1/targets/tinytapeout")
def tinytapeout_status(descriptorPath: str = Query()) -> dict:
    """Readiness of the Tiny Tapeout target: pinned assets, project info, fresh build."""
    try:
        project = projects.open(descriptorPath)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    target = tinytapeout.target_of(project.descriptor)
    # Without a target the window recommends one: the shuttle that closes last.
    shuttle = (tinytapeout.SHUTTLES[target["profile"]] if target
               else max(tinytapeout.SHUTTLES.values(), key=lambda item: item.deadline or ""))
    status: dict = {"profile": shuttle.profile, "shuttle": shuttle.shuttle,
                    "process": shuttle.title, "deadline": shuttle.deadline, "fab": shuttle.fab,
                    "librelane": shuttle.librelane,
                    "tiles": list(shuttle.tiles), "target": target, "ready": False,
                    "profiles": tinytapeout.rounds()}
    try:
        status["assets"] = tinytapeout.manifest(verify=True, shuttle=shuttle)["sources"]
    except tinytapeout.TargetError as error:
        status["assetsError"] = str(error)
    if target is None:
        status["reason"] = "This project has no Tiny Tapeout target."
        return status
    status["infoErrors"] = tinytapeout.info_errors(project.descriptor)
    try:
        status["flowConfig"] = tinytapeout.flow_config(project.descriptor)
    except tinytapeout.TargetError as error:
        status["infoErrors"].append(str(error))
    try:
        job = latest_accepted_build(project, projects)
        status["build"] = {"job": job["id"], "accepted": True, "fresh": True}
    except ExportError as error:
        status["build"] = {"accepted": False, "reason": str(error)}
    status["ready"] = bool(status["build"].get("accepted") and not status["infoErrors"]
                           and "assetsError" not in status)
    return status


@app.post("/api/v1/targets/tinytapeout/export")
def tinytapeout_export(request: TargetExportRequest) -> dict:
    try:
        project = projects.open(request.descriptorPath)
        return export_repository(project, projects)
    except (ExportError, ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error



@app.post("/api/v1/targets/tinytapeout/repo-checks")
async def tinytapeout_repo_checks(request: TargetExportRequest) -> dict:
    """Run the exported repository's test, gl_test and docs workflows locally."""
    from nanomuckd.targets.tt_export import ExportError
    from nanomuckd.targets.tt_repo_checks import run_repo_checks

    try:
        project = projects.open(request.descriptorPath)
        project_trust.require_trust(project)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    if tinytapeout.target_of(project.descriptor) is None:
        raise HTTPException(status_code=409, detail="The project has no Tiny Tapeout target")
    if runtime.status().status != "available":
        raise HTTPException(status_code=409, detail="The EDA runtime is not available")
    try:
        pdk = (project.descriptor.get("asic") or {}).get("pdk")
        return await run_repo_checks(project, projects, runtime, pdks.pdk_root(pdk, runtime))
    except ExportError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


class GitHubCheckRequest(BaseModel):
    descriptorPath: str
    repository: str = Field(max_length=200)


@app.post("/api/v1/targets/tinytapeout/github")
async def tinytapeout_github(request: GitHubCheckRequest) -> dict:
    """Read the official workflow results for the pushed export (public repository)."""
    from nanomuckd.targets.tt_export import ExportError
    from nanomuckd.targets.tt_github import GitHubError
    from nanomuckd.targets.tt_repo_checks import check_github

    try:
        project = projects.open(request.descriptorPath)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    try:
        return await asyncio.to_thread(check_github, project, projects, request.repository)
    except (ExportError, GitHubError) as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.get("/api/v1/targets/waferspace")
def waferspace_status(descriptorPath: str = Query()) -> dict:
    """The wafer.space target: run, slots, domains, pinned upstream, the project's settings
    with their validation, and the latest build with per-corner timing and the precheck."""
    from nanomuckd.guide import wafer_space_build
    from nanomuckd.pad_signals import pad_signals

    try:
        project = projects.open(descriptorPath)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    status = wafer_space.status(project.descriptor)
    if status["target"] is not None:
        build = status["build"] = wafer_space_build(project, projects)
        if build.get("job"):
            build["stopping"] = build["job"] in flow_jobs.stopping()
        status["padSignals"] = pad_signals(project, projects)
        if status["target"].get("blocks") and not status["errors"]:
            # Own blocks: their sizes from the LEF for the floorplan, and the checks a build
            # makes before it starts (LEF, Metal4 power pins, core area, overlaps).
            status["blockSizes"] = wafer_space.block_sizes(project.descriptor, Path(project.root))
            status["errors"] += wafer_space.block_placement_errors(project.descriptor,
                                                                   Path(project.root))
        # Placement entries must name real SRAM macro (and own block) instances of the
        # synthesised RTL.
        if status["target"].get("srams") or status["target"].get("blocks"):
            from nanomuckd.design_hierarchy import hierarchy

            status["errors"] += [issue for issue in hierarchy(project, projects)["issues"]
                                 if "target.srams" in issue or "target.blocks" in issue
                                 or "no placement" in issue]
    return status


@app.get("/api/v1/projects/earlier-runs", response_model=EarlierRunList)
def project_earlier_runs(descriptorPath: str = Query()) -> EarlierRunList:
    """Runs that came with a copied or moved folder: listed read-only and counted nowhere."""
    try:
        return earlier_runs.listing(projects.open(descriptorPath))
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.get("/api/v1/projects/overview")
def project_overview(descriptorPath: str = Query()) -> dict:
    """Target, technology, the state of every result, every problem with its location and
    the next guide stage: what the dashboard and the Problems panel show."""
    from nanomuckd.overview import overview

    try:
        project = projects.open(descriptorPath)
        return overview(project, projects,
                        owned=lambda: owned_job_ids((*job_managers(), orfs_jobs)),
                        scratch_root=scratch_root,  # asked only while a build runs
                        stopping=lambda: flow_jobs.stopping() | orfs_jobs.stopping(),
                        at_work=lambda: test_lists.at_work(project.root))
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


class PipelineStartRequest(BaseModel):
    descriptorPath: str
    simulate: bool = True
    toStep: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_.]+$", max_length=80)
    anyway: bool = False   # the answer to "ask_before_start"


class ExternalOutcomeRequest(BaseModel):
    descriptorPath: str
    jobId: str = Field(max_length=64)
    status: Literal["submitted", "accepted", "rejected"]
    reference: str = Field(default="", max_length=300)
    notes: str = Field(default="", max_length=2000)


def live_job_ids() -> set[str]:
    """Jobs this daemon is executing now; a saved record that says running but is not here
    belongs to a daemon that stopped. Read from an atomic snapshot of each manager's jobs without
    copying them: this runs in a threadpool thread while the event loop registers new jobs, and
    listing (deep-copied) every job iterated the dictionary lazily and failed with HTTP 500 at
    the start of a build."""
    return active_job_ids((*job_managers(), orfs_jobs))


@app.post("/api/v1/pipelines", status_code=202)
async def start_pipeline(request: PipelineStartRequest) -> dict:
    """Run the project's simulation and then its ASIC build as one recorded run."""
    try:
        project = projects.open(request.descriptorPath)
        project_trust.require_trust(project)
        # What cannot start at all is not asked.
        pipelines.refuse(project, request.toStep, request.simulate)
        await refuse_impossible(project, request.toStep)
        simulate = request.simulate and bool(project.descriptor.get("simulation"))
        if not request.toStep or request.toStep == TIMING_STEP:
            await ask_before(project, "timing" if request.toStep else "asic_flow",
                             request.anyway, simulate=simulate)
        elif simulate:
            await ask_before(project, "simulation", request.anyway)
        return await pipelines.start(project, simulate=request.simulate, to_step=request.toStep)
    except PipelineBusy as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    except (FlowFailed, SimulationFailed) as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.get("/api/v1/pipelines")
def list_pipelines(descriptorPath: str = Query()) -> dict:
    """Every run that can be reopened (pipeline runs and builds), newest first."""
    try:
        project = projects.open(descriptorPath)
        return {"runs": list_runs(project, projects, live_job_ids=live_job_ids(),
                                  live_pipeline_ids=pipelines.live_ids())}
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.get("/api/v1/pipelines/{run_id}")
def get_pipeline(run_id: str, descriptorPath: str = Query()) -> dict:
    """The record of one run: stages, artifacts, tools and the three distinct outcomes.
    ``run_id`` is a pipeline id, a build id, or ``latest``."""
    try:
        project = projects.open(descriptorPath)
        catalogue = librelane_catalogue.cached() or {}
        steps = catalogue.get("flows", {}).get("Classic", {}).get("steps")
        return build_pipeline(project, projects, run_id=None if run_id == "latest" else run_id,
                              live_job_ids=live_job_ids(),
                              live_pipeline_ids=pipelines.live_ids(), catalogue_steps=steps,
                              scratch_root=scratch_root,  # read only for a build that is going
                              at_work=lambda: test_lists.at_work(project.root))
    except PipelineError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.post("/api/v1/pipelines/{run_id}/cancel")
async def cancel_pipeline(run_id: str) -> dict:
    manifest = await pipelines.cancel(run_id)
    if manifest is None:
        raise HTTPException(status_code=404, detail="No active pipeline run with that id")
    return manifest


@app.post("/api/v1/pipelines/external-outcome")
def external_outcome(request: ExternalOutcomeRequest) -> dict:
    """Record what a foundry or shuttle operator told the user about a build. NanoMuck
    stores it as self-reported; it never becomes a NanoMuck result."""
    try:
        return record_external_outcome(projects.open(request.descriptorPath), projects,
                                       request.jobId, request.status, request.reference,
                                       request.notes)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


async def _pdk_palette(project, path: Path) -> tuple[dict | None, str]:
    """The names and colours of the layers of a layout file, and where they come from."""
    return await gds_palette.palette(project, path, runtime)


def _layout_file(descriptor_path: str, path: str) -> tuple:
    project = projects.open(descriptor_path)
    target = Path(projects._inside_root(project.root, path))  # noqa: SLF001
    if target.suffix.lower() not in {".gds", ".oas", ".gds2"} or not target.is_file():
        raise ProjectError("The path is not a GDSII or OASIS file inside this project")
    return project, target


@app.get("/api/v1/gds/info")
async def gds_info(descriptorPath: str = Query(), path: str = Query(),
                   top: str | None = Query(None, max_length=200)) -> dict:
    """Cells, bounding box and layers (with the PDK's names and colours) of a layout file."""
    try:
        project, target = _layout_file(descriptorPath, path)
        layers, note = await _pdk_palette(project, target) or (None, None)
        return await asyncio.to_thread(gds_view.info, target, top=top, palette=layers, note=note)
    except gds_view.GdsError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.get("/api/v1/gds/window")
async def gds_window(request: Request, descriptorPath: str = Query(), path: str = Query(),
                     x0: float = Query(), y0: float = Query(), x1: float = Query(),
                     y1: float = Query(), minSize: float = Query(0, ge=0),
                     maxShapes: int = Query(gds_view.DEFAULT_SHAPES, ge=1,
                                            le=gds_view.MAX_SHAPES),
                     layers: str | None = Query(None, max_length=4000, pattern=r"^[0-9/,]*$"),
                     top: str | None = Query(None, max_length=200),
                     cells: bool = Query(False)) -> dict:
    """The shapes of a layout file inside a window, in micrometres, for the IDE viewer. Windows
    are computed one at a time, and one whose client already closed the request is skipped.
    ``cells=true`` adds the instances of the top cell in the window."""
    try:
        _, target = _layout_file(descriptorPath, path)
        # An empty list asks for no layer: the outlines of the cells alone.
        wanted = None if layers is None else {item for item in layers.split(",") if item}
        return await gds_view.window_async(
            target, (x0, y0, x1, y1), disconnected=request.is_disconnected, top=top,
            min_size_um=minSize, max_shapes=maxShapes, layers=wanted, cells=cells)
    except gds_view.GdsAbandoned as error:
        raise HTTPException(status_code=499, detail=str(error)) from error
    except gds_view.GdsError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


class WaiverRequest(BaseModel):
    descriptorPath: str
    jobId: str = Field(max_length=64)
    check: str = Field(max_length=64)
    reason: str = Field(default="", max_length=2000)
    author: str = Field(default="", max_length=120)


class ProcessProfileRequest(BaseModel):
    descriptorPath: str
    profile: dict | None = None
    expectedSha256: str = ""


@app.get("/api/v1/microfabrication/profile")
def process_profile(descriptorPath: str = Query()) -> dict:
    from nanomuckd.microfabrication import inspect
    try:
        return inspect(projects.open(descriptorPath), projects)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.post("/api/v1/microfabrication/profile")
def initialize_process_profile(request: ProcessProfileRequest) -> dict:
    from nanomuckd.microfabrication import initialize
    try:
        return initialize(projects.open(request.descriptorPath), projects)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.put("/api/v1/microfabrication/profile")
def save_process_profile(request: ProcessProfileRequest) -> dict:
    from nanomuckd.microfabrication import save
    try:
        if request.profile is None:
            raise ProjectError("A process profile is required")
        return save(projects.open(request.descriptorPath), projects,
                    request.profile, request.expectedSha256)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


class MicroDeviceRequest(BaseModel):
    descriptorPath: str
    device: dict
    expectedSha256: str = ""


class CouponRequest(BaseModel):
    descriptorPath: str
    coupon: dict
    expectedSha256: str = ""


class CouponExportRequest(BaseModel):
    descriptorPath: str
    profileSha256: str
    couponSha256: str


@app.get("/api/v1/microfabrication/coupon")
def micro_coupon(descriptorPath: str = Query()) -> dict:
    from nanomuckd.microfabrication_coupon_project import coupon_state
    try:
        return coupon_state(projects.open(descriptorPath), projects)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.put("/api/v1/microfabrication/coupon")
def save_micro_coupon(request: CouponRequest) -> dict:
    from nanomuckd.microfabrication_coupon_project import save_coupon
    try:
        return save_coupon(projects.open(request.descriptorPath), projects, request.coupon,
                           request.expectedSha256)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.post("/api/v1/microfabrication/coupon/preview")
def preview_micro_coupon(request: CouponRequest) -> dict:
    from nanomuckd.microfabrication_coupon_project import preview_coupon
    try:
        return preview_coupon(projects.open(request.descriptorPath), projects, request.coupon)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.post("/api/v1/microfabrication/coupon/export")
def export_micro_coupon(request: CouponExportRequest) -> dict:
    """A new recorded run; the output directory is chosen by the daemon, never the caller."""
    from nanomuckd.microfabrication_coupon_project import export_coupon_run
    try:
        return export_coupon_run(projects.open(request.descriptorPath), projects,
                                 request.profileSha256, request.couponSha256)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


class MicroExportRequest(BaseModel):
    descriptorPath: str
    profileSha256: str
    deviceSha256: str


@app.get("/api/v1/microfabrication/device")
def micro_device(descriptorPath: str = Query()) -> dict:
    from nanomuckd.microfabrication_device import device_state
    try:
        return device_state(projects.open(descriptorPath), projects)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.put("/api/v1/microfabrication/device")
def save_micro_device(request: MicroDeviceRequest) -> dict:
    from nanomuckd.microfabrication_device import save_device
    try:
        return save_device(projects.open(request.descriptorPath), projects,
                           request.device, request.expectedSha256)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.post("/api/v1/microfabrication/preview")
def preview_micro_device(request: MicroDeviceRequest) -> dict:
    from nanomuckd.microfabrication_device import preview
    try:
        return preview(projects.open(request.descriptorPath), projects, request.device)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.post("/api/v1/microfabrication/export")
def export_micro_device(request: MicroExportRequest) -> dict:
    from nanomuckd.microfabrication_device import export_review
    try:
        return export_review(projects.open(request.descriptorPath), projects,
                             request.profileSha256, request.deviceSha256)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error


@app.post("/api/v1/projects/waivers")
def add_waiver(request: WaiverRequest) -> dict:
    """Record that someone reviewed a *review* finding of one build and accepts it."""
    from datetime import UTC, datetime

    from nanomuckd.guide import _jobs
    from nanomuckd.run_verdict import is_open

    try:
        project = projects.open(request.descriptorPath)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    job = next((item for item in _jobs(project) if item["id"] == request.jobId), None)
    check = next((item for item in ((job or {}).get("buildEvidence") or {}).get("checks", [])
                  if item["id"] == request.check), None)
    if check is None:
        raise HTTPException(status_code=404, detail="No such check in that build")
    if not is_open(check):
        raise HTTPException(status_code=409, detail=(
            f"Only findings to look at can be accepted; {check['label']} is {check['status']}: "
            "fix it instead"))
    if len(request.reason.strip()) < 10 or not request.author.strip():
        raise HTTPException(status_code=400, detail="Accepting needs a reason (at least 10 "
                                                    "characters) and an author")
    descriptor = dict(project.descriptor)
    waivers = [item for item in descriptor.get("waivers") or []
               if not (item["job"] == request.jobId and item["check"] == request.check)]
    waivers.append({"check": request.check, "job": request.jobId, "label": check["label"],
                    "reason": request.reason.strip(), "author": request.author.strip(),
                    "date": datetime.now(UTC).strftime("%Y-%m-%d %H:%M UTC")})
    descriptor["waivers"] = waivers
    try:
        saved = projects.replace_descriptor(project, descriptor)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    return {"waivers": saved.descriptor.get("waivers", [])}


@app.post("/api/v1/projects/waivers/remove")
def remove_waiver(request: WaiverRequest) -> dict:
    try:
        project = projects.open(request.descriptorPath)
        descriptor = dict(project.descriptor)
        descriptor["waivers"] = [item for item in descriptor.get("waivers") or []
                                 if not (item["job"] == request.jobId
                                         and item["check"] == request.check)]
        if not descriptor["waivers"]:
            del descriptor["waivers"]
        saved = projects.replace_descriptor(project, descriptor)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    return {"waivers": saved.descriptor.get("waivers", [])}


@app.get("/api/v1/projects/hierarchy")
def project_hierarchy(descriptorPath: str = Query(), view: str = Query("synthesis")) -> dict:
    """Instance tree of the design from its own RTL (no EDA tools): modules, ports, port
    connections, hard macros and their placement, plus integration issues."""
    from nanomuckd.design_hierarchy import hierarchy

    if view not in {"synthesis", "simulation"}:
        raise HTTPException(status_code=400, detail="view must be synthesis or simulation")
    try:
        project = projects.open(descriptorPath)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error
    return hierarchy(project, projects, view)


@app.get("/api/v1/projects/guide")
def project_guide(descriptorPath: str = Query()) -> dict:
    """Seven-stage guided chip project computed from the descriptor and recorded jobs."""
    try:
        return chip_guide(projects.open(descriptorPath), projects)
    except (ProjectError, OSError) as error:
        raise bad_request(ProjectError(str(error))) from error

# Keep this last: the UI mount at "/" matches every path, so routes registered after it
# would be unreachable (tests/daemon/test_api.py checks the order).
frontend_directory = _frontend_directory()
if frontend_directory:
    app.mount("/", StaticFiles(directory=frontend_directory, html=True), name="frontend")
