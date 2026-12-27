from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from nanomuckd.run_names import run_name


class RuntimeStatus(BaseModel):
    type: Literal["linux", "wsl", "unsupported"]
    # unknown: the system has not answered yet. It never means "not installed".
    status: Literal["available", "not_configured", "unsupported", "unknown"]
    detail: str


class RuntimeSetupRequest(BaseModel):
    installLocation: str
    distribution: str = "Ubuntu-24.04"
    distributionName: str = Field(
        default="NanoMuck", pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$"
    )
    installToolchain: bool = True
    installSky130: bool = True


class RuntimeSetupState(BaseModel):
    platform: str
    supported: bool
    wslInstalled: bool
    distributionInstalled: bool
    distributionName: str = "NanoMuck"
    installLocation: str | None = None
    status: Literal[
        "not_started",
        "starting",
        "installing_wsl",
        "reboot_required",
        "installing_distribution",
        "installing_toolchain",
        "verifying",
        "ready",
        "failed",
    ] = "not_started"
    progress: float = Field(default=0, ge=0, le=1)
    detail: str
    commands: list[list[str]] = Field(default_factory=list)
    logs: list[str] = Field(default_factory=list)
    error: str | None = None
    updatedAt: datetime = Field(default_factory=lambda: datetime.now(UTC))
    # Windows has started again since setup asked for a restart. The setup script keeps it in the
    # record until WSL works.
    windowsRestarted: bool = False
    # Worked out by the service when the record is read; the setup script does not write them.
    cause: str | None = None  # what the log says about a failed step
    startedAt: datetime | None = None  # of the run this service started


class ToolProbe(BaseModel):
    id: str
    name: str
    domain: Literal["digital", "mixed_signal", "analog", "verification"]
    available: bool
    version: str | None = None
    detail: str
    state: Literal["ready", "off", "missing", "other_version", "no_answer"] | None = None


class RuntimeCheck(BaseModel):
    """A setting of the managed runtime that keeps large builds alive."""
    id: str
    label: str
    ok: bool
    detail: str


class ToolchainStatus(BaseModel):
    ready: bool
    runtime: RuntimeStatus
    tools: list[ToolProbe]
    checks: list[RuntimeCheck] = Field(default_factory=list)


class ToolLaunchRequest(BaseModel):
    tool: Literal["xschem", "magic", "klayout", "openroad", "yosys", "gtkwave"]
    projectRoot: str
    path: str | None = None
    pdk: Literal["sky130A", "gf180mcuD", "ihp-sg13g2", "ihp-sg13cmos5l"] | None = None
    scl: str | None = None
    top: str | None = None
    focus: str | None = None
    focusNets: list[str] = Field(default_factory=list, max_length=256)
    # KLayout: a DRC marker database (.lyrdb) to load with ``focus`` = "x1,y1,x2,y2" (um).
    markers: str | None = None
    # The place for the tool in the window, in real pixels; the tool gets a screen of that size.
    width: int | None = Field(default=None, ge=1024, le=3840)
    height: int | None = Field(default=None, ge=640, le=2160)


class ToolLaunch(BaseModel):
    id: str
    tool: str
    status: Literal["starting", "running", "exited", "failed", "cancelled"]
    command: list[str]
    projectRoot: str
    path: str | None = None
    pdk: str | None = None
    logs: list[str] = Field(default_factory=list)
    error: str | None = None
    viewerUrl: str | None = None
    selectedNets: list[str] = Field(default_factory=list)


class NativeProbeRequest(BaseModel):
    signal: str = Field(min_length=1, max_length=256)


class HealthResponse(BaseModel):
    status: Literal["ok", "degraded"]
    daemon: str = "nanomuckd"
    version: str
    revision: str = "unknown"
    apiVersion: int = 1
    uptimeSeconds: float
    runtime: RuntimeStatus


class EventEnvelope(BaseModel):
    type: str
    timestamp: datetime = Field(default_factory=lambda: datetime.now(UTC))
    payload: dict[str, Any] = Field(default_factory=dict)


class ProjectCreateRequest(BaseModel):
    parentPath: str
    name: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9][A-Za-z0-9 _.-]*$")
    template: Literal[
        "counter",
        "rc-transient",
        "sky130-cmos-inverter",
        "sky130-inverter",
        "sky130-ota",
        "tiny8-processor",
        "pwm-analog-chip",
        "digital-verification",
        "digital-mux",
        "digital-alu",
        "digital-pwm",
        "digital-traffic",
        "digital-fifo",
        "digital-uart",
        "inference-mac",
        "build-experiment",
        "chip-padframe",
        "tt-counter",
        "gf180-node",
        "ihp-node",
        "multi-block",
        "ttgf-counter",
        "ttihp-counter",
        "ws-chip",
        "microfabrication-process",
        "riscv-ooo",
        "empty",
        "asap7-counter",
        "chip-blocks",
        "pwm-analog-lab",
        "sine-dac",
        "optical-filter",
        "pressure-sensor",
        "nanowire-sensor",
        "ttihp-uart",
        "ttihp-mcu",
        "mcu-chip",
    ] = "counter"

    @field_validator("name")
    @classmethod
    def _windows_can_use_it(cls, name: str) -> str:
        """The rule of app/src/ide/fileNames.ts, in the same words."""
        device = re.match(r"(?i)(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?=\.|$)", name)
        if device:
            raise ValueError(f"Windows keeps the name {device[1]} for itself. Choose another name.")
        if name[-1] in " .":
            raise ValueError("Do not end the name with a space or a dot.")
        return name


class ProjectSettingsRequest(BaseModel):
    descriptorPath: str
    expectedDescriptor: dict[str, Any]
    descriptor: dict[str, Any]


class PortTimingRequest(BaseModel):
    descriptorPath: str
    #: The settings as they stand in the window; without them the saved ones count.
    descriptor: dict[str, Any] | None = None


class TimingFileRequest(BaseModel):
    descriptorPath: str
    #: The timing file as it stands in the editor; without it the saved one counts.
    text: str | None = Field(default=None, max_length=5_000_000)
    #: The clock period that the person wants now.
    periodNs: float | None = Field(default=None, gt=0, allow_inf_nan=False)


class NewTimingFileRequest(BaseModel):
    descriptorPath: str
    #: The timing file that is there goes to the trash of the project.
    replace: bool = False


class PortTimingFileRequest(ProjectSettingsRequest):
    #: Another text in the timing file goes to the trash of the project.
    replace: bool = False


class ProjectOpenRequest(BaseModel):
    descriptorPath: str


class RtlImportRequest(BaseModel):
    root: str = Field(min_length=1)
    name: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9][A-Za-z0-9 _.-]*$")
    top: str = Field(pattern=r"^[A-Za-z_][A-Za-z0-9_]*$")
    sources: list[str] = Field(min_length=1, max_length=512)
    testbenches: list[str] = Field(default_factory=list, max_length=512)
    testbenchTop: str | None = Field(default=None, pattern=r"^[A-Za-z_][A-Za-z0-9_]*$")
    includeDirs: list[str] = Field(default_factory=list, max_length=128)
    dependencies: list[str] = Field(default_factory=list, max_length=512)
    defines: dict[str, str] = Field(default_factory=dict)
    clockPort: str | None = Field(default=None, pattern=r"^[A-Za-z_][A-Za-z0-9_]*$")
    clockPeriodNs: float | None = Field(default=None, gt=0)


class ProjectInfo(BaseModel):
    root: str
    descriptorPath: str
    descriptor: dict[str, Any]
    # Internal: read design inputs from an immutable snapshot (build experiments)
    # while job records/artifacts stay under ``root``. Never serialized.
    inputRoot: str | None = Field(default=None, exclude=True)


class ProjectFile(BaseModel):
    path: str
    kind: Literal["file", "directory"]


class FileWriteRequest(BaseModel):
    root: str
    path: str
    content: str
    # The text the caller last read or wrote there. When the file holds another one now, nothing is
    # written (409, code "file_changed"). Without it the file is replaced as it is.
    expected: str | None = None


JobStatus = Literal["queued", "running", "succeeded", "failed", "cancelled"]
StageStatus = Literal["idle", "queued", "running", "success", "warning", "failed"]


class JobArtifact(BaseModel):
    name: str
    path: str
    mediaType: str
    # Of the waveforms of a simulation, when it ended. Any other record stays as it was.
    bytes: int | None = Field(default=None, exclude_if=lambda size: size is None)


class FlowStage(BaseModel):
    id: str
    label: str
    status: StageStatus = "idle"
    startedAt: datetime | None = None
    completedAt: datetime | None = None


class FlowError(BaseModel):
    stage: str
    tool: str
    errorCode: str | None = None
    message: str
    category: Literal[
        "configuration",
        "missing_dependency",
        "rtl_syntax",
        "synthesis",
        "timing",
        "placement",
        "routing",
        "drc",
        "lvs",
        "evidence",
        "runtime",
        "pdk",
        "unknown",
        # The three ways in which a proof can end without its result (proof_reason.py).
        "rule_broken",
        "not_decided",
        "not_checked",
    ] = "unknown"
    confirmed: bool = True
    rawLogReference: str | None = None
    file: str | None = None
    line: int | None = None
    hint: str | None = None
    action: str | None = None


class FlowMetrics(BaseModel):
    wns: float | None = None
    tns: float | None = None
    areaUm2: float | None = None
    cellCount: int | None = None
    utilizationPercent: float | None = None
    wirelengthUm: float | None = None
    drcCount: int | None = None


class BuildCheck(BaseModel):
    """One required or advisory result behind build acceptance (see build_evidence.py)."""

    id: str
    label: str
    status: Literal["passed", "failed", "missing", "review", "not_performed"]
    required: bool = True
    value: float | None = None
    detail: str = ""
    step: str | None = None

    @property
    def blocking(self) -> bool:
        return self.required and self.status in {"failed", "missing"}


class BuildEvidence(BaseModel):
    accepted: bool
    policy: str
    checks: list[BuildCheck] = Field(default_factory=list)
    # learning: a node no foundry makes (ASAP7); accepted means the learning flow closed.
    scope: Literal["fabrication", "learning"] = "fabrication"


class Job(BaseModel):
    id: str
    runName: str | None = None
    kind: Literal[
        "simulation",
        "analog_simulation",
        "layout_verification",
        "post_layout_simulation",
        "rc_transient",
        "asic_flow",
        "characterization",
        "monte_carlo",
        "conditions",
        "tapeout_signoff",
        "rtl_lint",
        "digital_verification",
        "microfabrication",
        "toolchain_install",
    ] = "simulation"
    projectRoot: str
    projectName: str
    status: JobStatus = "queued"
    stage: str = "queued"
    progress: float = Field(default=0, ge=0, le=1)
    createdAt: datetime = Field(default_factory=lambda: datetime.now(UTC))
    startedAt: datetime | None = None
    completedAt: datetime | None = None
    commands: list[list[str]] = Field(default_factory=list)
    toolVersions: dict[str, str] = Field(default_factory=dict)
    inputFingerprint: dict[str, str] = Field(default_factory=dict)
    # Digest of the descriptor sections this kind of job reads (see freshness.py).
    settingsDigest: str | None = None
    # The testbench a simulation ran: the viewer keeps a saved view per bench (benches may share
    # file names).
    benchId: str | None = None
    # What was open when it began and belongs to its result: a module that stands in two files, or
    # parts of the design that it does not have. Each has an "id" and a "text". Left out when
    # there is none, so any other record stays as it was.
    remarks: list[dict[str, str]] = Field(default_factory=list, exclude_if=lambda said: not said)
    # Which test of the project a simulation ran: its "name", in a project that names its tests, and
    # what it was given: its random number "seed" and its options "plusargs". Without any of them
    # (project_tests.record_of) it is left out, so any other record stays as it was.
    test: dict[str, Any] | None = Field(default=None, exclude_if=lambda value: value is None)
    logs: list[str] = Field(default_factory=list)
    # What a simulation has written into its folder so far; it grows while the test runs.
    writtenBytes: int | None = None
    artifacts: list[JobArtifact] = Field(default_factory=list)
    stages: list[FlowStage] = Field(default_factory=list)
    metrics: FlowMetrics | None = None
    generatedConfig: str | None = None
    error: str | None = None
    errorDetails: FlowError | None = None
    experiment: dict[str, str] | None = None
    runOptions: dict[str, Any] | None = None
    buildEvidence: BuildEvidence | None = None

    @model_validator(mode="after")
    def readable_run_name(self) -> Job:
        if not self.runName:
            self.runName = run_name(self.model_dump())
        return self


class EarlierRun(BaseModel):
    """A saved run that came with a copied or moved project folder (earlier_runs.py).
    Deliberately not a ``Job``: it counts nowhere, and what its record says about the outcome is
    only that (``recordedStatus``, ``recordedAccepted``)."""

    id: str  # the view id its files are read under; it names no job
    runId: str
    projectRoot: str  # the opened folder, where the files are
    recordedIn: str  # the folder the record names; shown, never opened
    sameFolder: bool  # recordedIn is another spelling of the opened folder
    kind: str
    runName: str
    projectName: str
    createdAt: datetime | None = None
    startedAt: datetime | None = None
    completedAt: datetime | None = None
    recordedStatus: Literal["succeeded", "failed", "cancelled", "unknown"]
    recordedAccepted: bool = False
    error: str | None = None
    benchId: str | None = None
    artifacts: list[JobArtifact] = Field(default_factory=list)
    filesNotShown: int = 0


class EarlierRunList(BaseModel):
    runs: list[EarlierRun] = Field(default_factory=list)
    notShown: int = 0


class SimulationStartRequest(BaseModel):
    descriptorPath: str
    # Without them it is the first test, in the simulator that its settings name.
    engine: Literal["verilator", "iverilog"] | None = None
    test: str | None = Field(default=None, max_length=60)
    # The random number of this one run, in place of the one that the settings of the test give.
    seed: int | None = Field(default=None, ge=1, le=2147483647)
    # The person has read the question before the start (start_checks.start_question).
    anyway: bool = False
    # Count which lines of the design the test reaches (reached.py).
    measure: bool = False


class AsicFlowStartRequest(BaseModel):
    descriptorPath: str
    toStep: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_.]+$", max_length=80)
    skipSteps: list[str] = Field(default_factory=list, max_length=40)
    # Harden one block of the project (``blocks``) instead of the top design.
    block: str | None = Field(default=None, pattern=r"^[A-Za-z_][A-Za-z0-9_$]*$", max_length=80)
    # Start a full build although one of this chip is running.
    again: bool = False
    # The person has read the question before the start (start_checks.start_question).
    anyway: bool = False


class OverrideValidationRequest(BaseModel):
    descriptorPath: str
    overrides: dict[str, Any] = Field(default_factory=dict)


class DigitalCheckRequest(BaseModel):
    descriptorPath: str
    mode: Literal["formal", "equivalence", "cdc", "constraints"]


class ToolStatus(BaseModel):
    name: str
    available: bool
    version: str | None = None
    detail: str
    state: Literal["ready", "off", "missing", "other_version", "no_answer"] | None = None
    asked: str | None = None


class FlowAdapterStatus(BaseModel):
    id: str
    name: str
    available: bool
    toolAvailable: bool
    pdkAvailable: bool
    state: Literal["ready", "off", "missing", "other_version", "no_answer"] | None = None
    version: str | None = None
    detail: str
    pdk: str
    scl: str
    pdkRoot: str
