from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

from nanomuckd.models import JobArtifact

EXPERIMENT_SCHEMA_VERSION = 1
HARD_MAX_RUNS = 64

Scalar = float | int | str
WorkflowId = Literal["asic", "analog"]
CandidateStatus = Literal["pending", "running", "succeeded", "failed", "cancelled", "interrupted"]
ExperimentStatus = Literal[
    "queued", "running", "completed", "completed_with_failures", "cancelled", "interrupted"
]


def _now() -> datetime:
    return datetime.now(UTC)


class ParameterChoice(BaseModel):
    id: str = Field(min_length=1, max_length=128)
    values: list[Scalar] = Field(min_length=1, max_length=16)


class AnalogMeasurementSpec(BaseModel):
    name: str = Field(pattern=r"^[A-Za-z][A-Za-z0-9_]{0,47}$")
    signal: str = Field(pattern=r"^[vViI]\([A-Za-z0-9_.:+-]+\)$", max_length=128)
    statistic: Literal["final", "minimum", "maximum", "mean"] = "final"


class ExperimentRequest(BaseModel):
    descriptorPath: str
    name: str = Field(min_length=1, max_length=80, pattern=r"^[A-Za-z0-9][A-Za-z0-9 _.,()%+-]*$")
    workflow: WorkflowId
    parameters: list[ParameterChoice] = Field(min_length=1, max_length=4)
    includeBaseline: bool = True
    maxRuns: int = Field(default=8, ge=1, le=HARD_MAX_RUNS)
    measurements: list[AnalogMeasurementSpec] = Field(default_factory=list, max_length=16)


class ExperimentActionRequest(BaseModel):
    descriptorPath: str


class PromotionRequest(BaseModel):
    descriptorPath: str
    candidateId: str
    expectedDescriptor: dict[str, Any]
    confirm: bool = False


class Measurement(BaseModel):
    id: str
    label: str
    unit: str
    value: float | None = None
    origin: str
    note: str | None = None


class Evidence(BaseModel):
    processCompleted: Literal["yes", "no", "unknown"]
    processDetail: str
    artifactsGenerated: list[str] = Field(default_factory=list)
    timing: Literal["met", "violated", "unavailable", "not_applicable"]
    timingDetail: str
    verification: Literal["clean_reported", "violations_reported", "unavailable", "not_applicable"]
    verificationDetail: str


class CandidateAttempt(BaseModel):
    jobId: str
    status: str
    createdAt: datetime = Field(default_factory=_now)
    completedAt: datetime | None = None
    error: str | None = None


class Candidate(BaseModel):
    id: str
    label: str
    isBaseline: bool = False
    settings: dict[str, Scalar | None]
    descriptorSha256: str
    status: CandidateStatus = "pending"
    jobId: str | None = None
    attempts: list[CandidateAttempt] = Field(default_factory=list)
    startedAt: datetime | None = None
    completedAt: datetime | None = None
    error: str | None = None
    generatedConfig: str | None = None
    configSha256: str | None = None
    toolVersions: dict[str, str] = Field(default_factory=dict)
    inputFingerprint: dict[str, str] = Field(default_factory=dict)
    measurements: list[Measurement] = Field(default_factory=list)
    evidence: Evidence | None = None
    artifacts: list[JobArtifact] = Field(default_factory=list)


class ParameterSnapshot(BaseModel):
    id: str
    label: str
    unit: str
    consumedBy: str
    values: list[Scalar]
    baseline: Scalar | None = None


class ReferencedInput(BaseModel):
    kind: str
    name: str
    location: str
    note: str


class InputSnapshot(BaseModel):
    mode: Literal["snapshot", "verified-in-place"]
    directory: str | None = None
    files: dict[str, str] = Field(default_factory=dict)
    combinedSha256: str
    referenced: list[ReferencedInput] = Field(default_factory=list)


class Baseline(BaseModel):
    descriptorSha256: str
    settings: dict[str, Scalar | None]
    descriptor: dict[str, Any]


class Note(BaseModel):
    at: datetime = Field(default_factory=_now)
    message: str
    # A note that the experiment waits: for which run, and when that run began.
    waitsFor: str | None = None
    since: datetime | None = None


class ExperimentRecord(BaseModel):
    schemaVersion: Literal[1] = EXPERIMENT_SCHEMA_VERSION
    kind: Literal["wafersmith.experiment"] = "wafersmith.experiment"
    id: str = Field(pattern=r"^exp-[0-9a-f]{10}$")
    name: str
    workflow: WorkflowId
    workflowLabel: str
    projectRoot: str
    descriptorPath: str
    projectName: str
    createdAt: datetime = Field(default_factory=_now)
    updatedAt: datetime = Field(default_factory=_now)
    status: ExperimentStatus = "queued"
    cancelRequested: bool = False
    maxRuns: int
    executionPolicy: dict[str, Any] = Field(
        default_factory=lambda: {"mode": "sequential", "maxConcurrent": 1}
    )
    parameters: list[ParameterSnapshot]
    baseline: Baseline
    inputs: InputSnapshot
    environment: dict[str, Any] = Field(default_factory=dict)
    measurementsConfig: list[AnalogMeasurementSpec] = Field(default_factory=list)
    candidates: list[Candidate]
    notes: list[Note] = Field(default_factory=list)
    limitations: list[str] = Field(default_factory=list)
    ownedElsewhere: bool = Field(default=False, exclude=True)

    def view(self) -> dict[str, Any]:
        data = self.model_dump(mode="json")
        data["ownedElsewhere"] = self.ownedElsewhere
        return data
