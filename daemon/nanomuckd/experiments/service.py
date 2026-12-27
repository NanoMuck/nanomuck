"""Build experiments: controlled candidate runs through the existing job managers.

Candidates never edit the working project. Each candidate is an in-memory
descriptor derived from a recorded baseline and is executed by the ordinary
ASIC/ngspice job manager, so logs, artifacts, cancellation and history behave
exactly like a manual run. Digital inputs are read from an immutable, hashed
snapshot; analog inputs are hash-verified in place before every candidate.
"""

from __future__ import annotations

import asyncio
import copy
import csv
import hashlib
import io
import itertools
import json
import os
import re
import shutil
from collections.abc import Callable, Iterable
from contextlib import suppress
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

from nanomuckd import __version__, pdks, timing_file, windows_wait
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.events import EventHub
from nanomuckd.experiments import metrics
from nanomuckd.experiments.models import (
    HARD_MAX_RUNS,
    Baseline,
    Candidate,
    CandidateAttempt,
    ExperimentRecord,
    ExperimentRequest,
    InputSnapshot,
    Note,
    ParameterSnapshot,
    PromotionRequest,
    ReferencedInput,
)
from nanomuckd.experiments.parameters import (
    CLOCK_PERIOD,
    MIXED_SIGNAL_REASON,
    UNSET,
    WORKFLOWS,
    ParameterSpec,
    applicability,
    caution,
    describe,
    get_path,
    normalize,
    set_path,
)
from nanomuckd.flows import FlowFailed
from nanomuckd.models import EventEnvelope, Job, ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.run_names import run_word
from nanomuckd.runtime import Runtime
from nanomuckd.runtime.base import a_person_started
from nanomuckd.targets import tinytapeout, wafer_space


class ExperimentError(ValueError):
    """Invalid experiment request (HTTP 400)."""


class ExperimentConflict(RuntimeError):
    """Valid request that cannot run in the current state (HTTP 409)."""


TERMINAL_JOB = {"succeeded", "failed", "cancelled"}
EXPERIMENTS_DIR = Path(".wafersmith") / "experiments"
EXPORT_DIR = "experiment-exports"

COMMON_LIMITATIONS = [
    "Exploratory comparison of tool runs; not a tapeout certificate, signoff report or "
    "foundry acceptance.",
    "No overall winner is inferred. Deltas are arithmetic differences from the baseline "
    "candidate; whether a change is better depends on your objective.",
    "Unavailable measurements were not reported by the tool and are never treated as zero.",
]
ASIC_LIMITATIONS = [
    "Timing comes from the flow's own STA corners and parasitics against CLOCK_PERIOD/SDC; "
    "it is not full PVT or signoff timing.",
    "DRC/LVS/antenna counts are LibreLane-reported checks with the installed PDK decks.",
    "The PDK and LibreLane are referenced from the runtime, not copied; a runtime upgrade "
    "between candidates would not be detected beyond the recorded version strings.",
]
ANALOG_LIMITATIONS = [
    "Analog inputs are hash-verified in place (declared schematic/netlist and descriptor "
    "inputs). Local symbols and .include files outside those declarations are not covered.",
    "A model-corner sweep is not Monte Carlo, mismatch or full PVT characterization.",
    "Measurements are statistics over exported waveform samples; they are only as accurate "
    "as the analysis step and stop settings.",
]


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def descriptor_hash(descriptor: dict[str, Any]) -> str:
    return _sha256_bytes(json.dumps(descriptor, sort_keys=True).encode())


def _pid_alive(pid: int) -> bool:
    """Conservatively report whether a process exists, without signalling it."""
    if pid <= 0:
        return False
    if os.name == "nt":
        import ctypes

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        handle = kernel32.OpenProcess(0x1000, False, pid)  # QUERY_LIMITED_INFORMATION
        if not handle:
            return ctypes.get_last_error() == 5  # access denied: the process exists
        try:
            code = ctypes.c_ulong()
            if not kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
                return True
            return code.value == 259  # STILL_ACTIVE
        finally:
            kernel32.CloseHandle(handle)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def _format_value(value: Any, unit: str) -> str:
    if value is UNSET:
        return "default"
    return f"{value} {unit}".strip() if unit and unit not in {"s | V | Hz", "s | V"} else str(value)


class ExperimentManager:
    def __init__(
        self,
        projects: ProjectService,
        events: EventHub,
        runtime: Runtime,
        *,
        flow_jobs,
        librelane,
        analog_jobs,
        project_busy: Callable[[str], bool],
        poll_seconds: float = 2.0,
    ) -> None:
        self.projects = projects
        self.events = events
        self.runtime = runtime
        self.flow_jobs = flow_jobs
        self.librelane = librelane
        self.analog_jobs = analog_jobs
        self.project_busy = project_busy
        self.poll_seconds = poll_seconds
        self._records: dict[str, ExperimentRecord] = {}
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._save_locks: dict[str, asyncio.Lock] = {}
        self._slot: asyncio.Lock | None = None
        self._owner_token = uuid4().hex

    # ------------------------------------------------------------------ catalogue
    def _workflow_support(self, workflow: str, descriptor: dict[str, Any]) -> tuple[bool, str]:
        if workflow == "asic":
            if not descriptor.get("asic") or not descriptor.get("design"):
                return False, "This project has no digital design with an asic section."
            if descriptor["asic"].get("flow") != "librelane":
                return False, "Only the LibreLane flow adapter is available."
            if "chip" in descriptor:
                return False, (
                    "Experiments on chip (pad ring) builds are not supported yet: the pad-ring "
                    "files are generated at build time. Run experiments on a copy of the "
                    "project without the chip section."
                )
            return True, "Runs Build ASIC once per candidate (LibreLane Classic)."
        if workflow == "analog":
            if not descriptor.get("analog"):
                return False, "This project has no analog (ngspice) section."
            return True, "Runs Run SPICE once per candidate (ngspice batch analysis)."
        return False, MIXED_SIGNAL_REASON

    def catalogue(self, project: ProjectInfo) -> dict[str, Any]:
        descriptor = project.descriptor
        workflows = []
        for workflow in WORKFLOWS.values():
            supported, reason = self._workflow_support(workflow.id, descriptor)
            parameters = []
            if supported:
                in_use = self._in_use(descriptor, workflow.parameters)
                for spec in workflow.parameters:
                    applicable, note = applicability(spec, descriptor, project)
                    parameters.append({
                        **describe(spec, self.projects),
                        "applicable": applicable,
                        "note": note,
                        "caution": caution(spec, project),
                        "baseline": get_path(descriptor, spec.path),
                        "inUse": in_use[spec.id],
                    })
            workflows.append({
                "id": workflow.id,
                "label": workflow.label,
                "supported": supported,
                "reason": reason,
                "parameters": parameters,
                "measurementSignals": (
                    descriptor.get("analog", {}).get("analysis", {}).get("signals", [])
                    if workflow.id == "analog" else []
                ),
                "analysisType": descriptor.get("analog", {}).get("analysis", {}).get("type"),
            })
        workflows.append({
            "id": "mixed",
            "label": "Mixed-signal",
            "supported": False,
            "reason": MIXED_SIGNAL_REASON,
            "parameters": [],
            "measurementSignals": [],
            "analysisType": None,
        })
        return {
            "workflows": workflows,
            "hardMaxRuns": HARD_MAX_RUNS,
            "defaultMaxRuns": 8,
            "execution": "sequential",
        }

    # ------------------------------------------------------------------ planning
    @staticmethod
    def _in_use(descriptor: dict[str, Any], specs: Iterable[ParameterSpec]) -> dict[str, Any]:
        """What a build takes now, by parameter: the value of the project, else the one that the
        round (Tiny Tapeout, wafer.space) brings. None when only the tools know it."""
        config: dict[str, Any] = {}
        with suppress(ValueError, KeyError, OSError):   # the target's own check says what is wrong
            for target in (tinytapeout, wafer_space):
                if target.target_of(descriptor):
                    config = target.flow_config(descriptor)
        return {spec.id: config.get(spec.path[-1])
                if (own := get_path(descriptor, spec.path)) is UNSET
                and spec.path[:2] == ("asic", "tuning") else own for spec in specs}

    @staticmethod
    def _apply(descriptor: dict[str, Any], specs: dict[str, ParameterSpec],
               settings: dict[str, Any]) -> dict[str, Any]:
        result = copy.deepcopy(descriptor)
        for parameter_id, value in settings.items():
            path = specs[parameter_id].path
            if value is UNSET:
                node = result
                for part in path[:-1]:
                    node = node.get(part, {})
                if isinstance(node, dict):
                    node.pop(path[-1], None)
                continue
            result = set_path(result, path, value)
        return result

    @staticmethod
    def _label(specs: dict[str, ParameterSpec], settings: dict[str, Any]) -> str:
        return " · ".join(
            f"{specs[key].label} {_format_value(value, specs[key].unit)}"
            for key, value in settings.items()
        )

    def plan(self, project: ProjectInfo, request: ExperimentRequest) -> dict[str, Any]:
        descriptor = project.descriptor
        errors: list[str] = []
        warnings: list[str] = []
        empty = {"candidates": [], "runCount": 0, "maxRuns": request.maxRuns,
                 "errors": errors, "warnings": warnings, "inputs": []}
        workflow = WORKFLOWS.get(request.workflow)
        supported, reason = self._workflow_support(request.workflow, descriptor)
        if workflow is None or not supported:
            errors.append(reason)
            return empty
        specs = {spec.id: spec for spec in workflow.parameters}
        chosen: list[tuple[ParameterSpec, list[Any]]] = []
        for choice in request.parameters:
            spec = specs.get(choice.id)
            if spec is None:
                errors.append(f"{choice.id} is not an experiment parameter for {workflow.label}.")
                continue
            if any(existing.id == spec.id for existing, _ in chosen):
                errors.append(f"{spec.label} is selected more than once.")
                continue
            applicable, note = applicability(spec, descriptor, project)
            if not applicable:
                errors.append(f"{spec.label}: {note}")
                continue
            if warning := caution(spec, project):
                warnings.append(warning)
            values: list[Any] = []
            for raw in choice.values:
                try:
                    value = normalize(spec, raw, self.projects)
                except ValueError as error:
                    errors.append(str(error))
                    continue
                if value in values:
                    errors.append(f"{spec.label}: value {value} is listed twice.")
                    continue
                values.append(value)
            chosen.append((spec, values))

        if request.workflow == "analog":
            names = [m.name for m in request.measurements]
            if len(set(names)) != len(names):
                errors.append("Measurement names must be unique.")
            exported = descriptor["analog"]["analysis"]["signals"]
            for measurement in request.measurements:
                if measurement.signal not in exported:
                    errors.append(
                        f"Measurement {measurement.name}: {measurement.signal} is not exported; "
                        f"choose one of {', '.join(exported)}."
                    )
            if not request.measurements:
                warnings.append(
                    "No measurements are configured; the comparison will show run status and "
                    "waveforms only."
                )
        elif request.measurements:
            errors.append("Configured waveform measurements apply only to analog experiments.")

        inputs: list[str] = []
        if request.workflow == "asic":
            try:
                inputs = sorted(self.librelane.input_files(project))
            except (FlowFailed, ProjectError, OSError) as error:
                errors.append(f"ASIC inputs: {error}")
            for relative in inputs:
                try:
                    if not self.projects._inside_root(project.root, relative).is_file():  # noqa: SLF001
                        errors.append(f"ASIC input does not exist: {relative}")
                except ProjectError as error:
                    errors.append(f"Unsafe ASIC input {relative}: {error}")
        else:
            fingerprint = self.projects.input_fingerprint(project)
            inputs = sorted(key for key in fingerprint if key != "descriptor")
            missing = [key for key, value in fingerprint.items() if value == "missing"]
            if missing:
                errors.append(f"Analog inputs are missing: {', '.join(missing)}")

        if errors or not chosen or any(not values for _, values in chosen):
            if not chosen and not errors:
                errors.append("Select at least one parameter with candidate values.")
            return {**empty, "errors": errors, "warnings": warnings, "inputs": inputs}

        ids = [spec.id for spec, _ in chosen]
        baseline_settings = {spec.id: get_path(descriptor, spec.path) for spec, _ in chosen}
        in_use = self._in_use(descriptor, [spec for spec, _ in chosen])
        runs = [dict(zip(ids, combination, strict=True))
                for combination in itertools.product(*(values for _, values in chosen))]
        if request.includeBaseline and in_use != baseline_settings and in_use in runs:
            runs.remove(in_use)
            warnings.append(f"{self._label(specs, in_use)} is what the project uses now, so it is "
                            "built once, as the baseline.")
        candidates: list[dict[str, Any]] = []
        for index, settings in enumerate(runs, start=1):
            candidate_descriptor = self._apply(descriptor, specs, settings)
            try:
                self.projects._validate(candidate_descriptor)  # noqa: SLF001
            except ProjectError as error:
                errors.append(f"Candidate c{index:02d}: {error}")
            candidates.append({
                "id": f"c{index:02d}",
                "label": self._label(specs, settings),
                "isBaseline": settings == baseline_settings,
                "settings": settings,
                "descriptorSha256": descriptor_hash(candidate_descriptor),
            })
        if request.includeBaseline and not any(c["isBaseline"] for c in candidates):
            candidates.insert(0, {
                "id": "baseline",
                "label": f"Baseline · {self._label(specs, in_use)}",
                "isBaseline": True,
                "settings": baseline_settings,
                "descriptorSha256": descriptor_hash(descriptor),
            })
        if not request.includeBaseline:
            for candidate in candidates:
                candidate["isBaseline"] = False
            warnings.append("No baseline run: deltas will be unavailable.")
        unnamed = [specs[key].label for key, value in in_use.items() if value is None]
        if unnamed and request.includeBaseline:
            warnings.append(
                f"{' and '.join(unnamed)}: the project names no value, so the flow uses its own. "
                "A run with that same value builds the same result twice."
            )

        if "asic.tuning.PL_TARGET_DENSITY_PCT" in ids or "asic.tuning.FP_CORE_UTIL" in ids:
            tuning = descriptor["asic"].get("tuning", {})
            risky = []
            for candidate in candidates:
                settings = candidate["settings"]
                utilization = settings.get(
                    "asic.tuning.FP_CORE_UTIL", tuning.get("FP_CORE_UTIL")
                )
                density = settings.get(
                    "asic.tuning.PL_TARGET_DENSITY_PCT", tuning.get("PL_TARGET_DENSITY_PCT")
                )
                if utilization is not None and density is not None and density < utilization:
                    risky.append(candidate["id"])
            if risky:
                warnings.append(
                    f"Placement density is below core utilization for {', '.join(risky)}; "
                    "global placement commonly fails for such candidates."
                )

        for candidate in candidates:
            candidate["changes"] = [
                {"parameter": key, "label": specs[key].label, "unit": specs[key].unit,
                 "baseline": baseline_settings[key], "value": value}
                for key, value in candidate["settings"].items()
                if value != baseline_settings[key]
            ]
        if len(candidates) > request.maxRuns:
            errors.append(
                f"{len(candidates)} runs exceed the run limit of {request.maxRuns}. Remove values "
                f"or raise the limit (maximum {HARD_MAX_RUNS})."
            )
        return {
            "workflow": request.workflow,
            "workflowLabel": workflow.label,
            "candidates": candidates,
            "runCount": len(candidates),
            "maxRuns": request.maxRuns,
            "errors": errors,
            "warnings": warnings,
            "inputs": inputs,
            "parameters": [
                {**describe(spec, self.projects), "values": values,
                 "baseline": baseline_settings[spec.id]}
                for spec, values in chosen
            ],
        }

    # ------------------------------------------------------------------ creation
    async def _tools(self, workflow: str,
                     descriptor: dict[str, Any]) -> tuple[dict[str, Any], list[ReferencedInput]]:
        """What the runs of an experiment are made with. Refuses when its tool is missing."""
        with a_person_started():
            if workflow == "asic":
                asic = descriptor["asic"]
                tool = await self.librelane.probe(asic["pdk"], asic["scl"])
            else:
                tool = await self.analog_jobs.adapter.probe()
        if not tool.available:
            raise ExperimentConflict(tool.detail)
        environment = await self._environment(workflow, descriptor)
        if workflow == "asic":
            return environment, [
                ReferencedInput(
                    kind="pdk",
                    name=f"{descriptor['asic']['pdk']}/{descriptor['asic']['scl']}",
                    location=environment.get("pdkRoot", ""),
                    note="Referenced from the runtime PDK root; not copied.",
                ),
                ReferencedInput(
                    kind="tool", name="librelane",
                    location=environment["toolVersions"]["librelane"],
                    note="Runtime installation; version string recorded at experiment start.",
                ),
            ]
        referenced = [ReferencedInput(
            kind="tool", name="ngspice", location=environment["toolVersions"]["ngspice"],
            note="Runtime installation; version string recorded at experiment start.",
        )]
        if environment.get("pdk"):
            referenced.append(ReferencedInput(
                kind="pdk", name=environment["pdk"], location=environment.get("pdkRoot", ""),
                note="Model library referenced from the runtime PDK root; not copied.",
            ))
        return environment, referenced

    async def _environment(self, record_workflow: str, descriptor: dict[str, Any]) -> dict:
        environment: dict[str, Any] = {"runtime": self.runtime.status().model_dump()}
        if record_workflow == "asic":
            asic = descriptor["asic"]
            status = await self.librelane.probe(asic["pdk"], asic["scl"])
            environment.update({
                "toolVersions": {"librelane": status.version or "unknown"},
                "pdk": descriptor["asic"]["pdk"],
                "scl": descriptor["asic"]["scl"],
                "pdkRoot": status.pdkRoot,
            })
            pdk = descriptor["asic"]["pdk"]
            pdk_root = status.pdkRoot
        else:
            tool = await self.analog_jobs.adapter.probe()
            environment["toolVersions"] = {"ngspice": tool.version or "unknown"}
            pdk = descriptor["analog"].get("pdk")
            pdk_root = pdks.pdk_root(pdk, self.runtime)
            if pdk:
                environment.update({"pdk": pdk, "pdkRoot": pdk_root})
        if pdk:
            separator = "/" if pdk_root.startswith("/") else os.sep
            text = await self.runtime.read_text(
                separator.join((pdk_root.rstrip("/\\"), pdk, ".config", "nodeinfo.json"))
            )
            environment["pdkNodeInfo"] = None
            if text:
                environment["pdkNodeInfoSha256"] = _sha256_bytes(text.encode())
                try:
                    info = json.loads(text)
                    environment["pdkNodeInfo"] = {
                        key: info[key] for key in ("commit", "reference") if key in info
                    } or None
                except ValueError:
                    pass
        return environment

    async def create(self, project: ProjectInfo, request: ExperimentRequest) -> ExperimentRecord:
        plan = await asyncio.to_thread(self.plan, project, request)
        if plan["errors"]:
            raise ExperimentError(" ".join(plan["errors"]))
        descriptor = project.descriptor
        # As long as Windows is silent no tool can be asked: then the experiment is there at once
        # with its Cancel, and asks for them itself (_ask_late).
        environment, referenced = ({}, []) if await windows_wait.is_silent(
            self.runtime) else await self._tools(request.workflow, descriptor)

        experiment_id = f"exp-{uuid4().hex[:10]}"
        root = Path(project.root)
        directory = root / EXPERIMENTS_DIR / experiment_id
        directory.mkdir(parents=True, exist_ok=False)
        workflow = WORKFLOWS[request.workflow]
        inputs = await asyncio.to_thread(
            self._snapshot_inputs, project, directory, request.workflow, plan["inputs"]
        )
        inputs.referenced = referenced
        record = ExperimentRecord(
            id=experiment_id,
            name=request.name.strip(),
            workflow=request.workflow,
            workflowLabel=workflow.label,
            projectRoot=project.root,
            descriptorPath=Path(project.descriptorPath).name,
            projectName=descriptor["name"],
            maxRuns=request.maxRuns,
            parameters=[
                ParameterSnapshot(
                    id=item["id"], label=item["label"], unit=item["unit"],
                    consumedBy=item["consumedBy"], values=item["values"],
                    baseline=item["baseline"],
                )
                for item in plan["parameters"]
            ],
            baseline=Baseline(
                descriptorSha256=descriptor_hash(descriptor),
                settings={item["id"]: item["baseline"] for item in plan["parameters"]},
                descriptor=copy.deepcopy(descriptor),
            ),
            inputs=inputs,
            environment=environment,
            measurementsConfig=request.measurements,
            candidates=[
                Candidate(
                    id=item["id"], label=item["label"], isBaseline=item["isBaseline"],
                    settings=item["settings"], descriptorSha256=item["descriptorSha256"],
                )
                for item in plan["candidates"]
            ],
            limitations=COMMON_LIMITATIONS
            + (ASIC_LIMITATIONS if request.workflow == "asic" else ANALOG_LIMITATIONS),
        )
        for warning in plan["warnings"]:
            record.notes.append(Note(message=f"Warning at creation: {warning}"))
        self._records[record.id] = record
        await self._save(record)
        self._start(record)
        return record

    def _snapshot_inputs(self, project: ProjectInfo, directory: Path, workflow: str,
                         relatives: list[str]) -> InputSnapshot:
        if workflow == "asic":
            snapshot = directory / "inputs"
            files: dict[str, str] = {}
            for relative in relatives:
                source = self.projects._inside_root(project.root, relative)  # noqa: SLF001
                target = snapshot / self.projects._safe_relative(relative)  # noqa: SLF001
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(source, target)
                files[relative] = _sha256_file(target)
            return InputSnapshot(
                mode="snapshot",
                directory=snapshot.relative_to(project.root).as_posix(),
                files=files,
                combinedSha256=_sha256_bytes(json.dumps(files, sort_keys=True).encode()),
            )
        fingerprint = self.projects.input_fingerprint(project)
        files = {key: value for key, value in fingerprint.items() if key != "descriptor"}
        return InputSnapshot(
            mode="verified-in-place",
            files=files,
            combinedSha256=_sha256_bytes(json.dumps(files, sort_keys=True).encode()),
        )

    # ------------------------------------------------------------------ execution
    def _start(self, record: ExperimentRecord) -> None:
        if record.id in self._tasks:
            return
        self._tasks[record.id] = asyncio.create_task(self._drive(record))

    def is_live(self, experiment_id: str) -> bool:
        task = self._tasks.get(experiment_id)
        return task is not None and not task.done()

    def live_for(self, project_root: str) -> bool:
        return any(
            self.is_live(record.id)
            for record in self._records.values()
            if record.projectRoot == project_root
        )

    def _manager(self, record: ExperimentRecord):
        return self.flow_jobs if record.workflow == "asic" else self.analog_jobs

    async def _drive(self, record: ExperimentRecord) -> None:
        if self._slot is None:
            self._slot = asyncio.Lock()
        await asyncio.to_thread(self._write_owner, record)
        errored = False
        try:
            record.status = "queued"
            await self._save(record)
            if not record.environment:
                await self._ask_late(record)
            async with self._slot:
                while not record.cancelRequested:
                    candidate = next((c for c in record.candidates if c.status == "pending"), None)
                    if candidate is None:
                        break
                    if not await self._wait_for_idle(record):
                        break
                    record.status = "running"
                    await self._run_candidate(record, candidate)
        except asyncio.CancelledError:
            raise
        except Exception as error:  # noqa: BLE001 - record the failure honestly, never hide it
            errored = True
            for candidate in record.candidates:
                if candidate.status == "running":
                    candidate.status = "failed"
                    candidate.error = f"Experiment scheduler error: {error}"
                    candidate.completedAt = datetime.now(UTC)
            record.notes.append(Note(message=f"Scheduler stopped after an internal error: {error}"))
        finally:
            if not asyncio.current_task().cancelling():  # type: ignore[union-attr]
                if record.cancelRequested:
                    self._cancel_pending(record)
                record.status = self._derive_status(record, live=False)  # type: ignore[assignment]
                await self._save(record)
                await asyncio.to_thread(self._remove_owner, record)
                # Release ownership only after the final state is durable.
                self._tasks.pop(record.id, None)
                # A user Retry that arrived during the final save still gets a driver.
                if not errored and not record.cancelRequested and any(
                    c.status == "pending" for c in record.candidates
                ):
                    self._start(record)

    async def _ask_late(self, record: ExperimentRecord) -> None:
        """For an experiment that was made before Windows had said which Linux it has."""
        def pending() -> list[Candidate]:
            return [] if record.cancelRequested else [
                candidate for candidate in record.candidates if candidate.status == "pending"]

        async def on_wait(what: str) -> None:
            record.notes.append(Note(message=windows_wait.text(what), waitsFor=what,
                                     since=datetime.now(UTC)))
            await self._save(record)

        try:
            found = await windows_wait.ask(
                self.runtime,
                lambda: self._tools(record.workflow, record.baseline.descriptor),
                lambda: not pending(), on_wait)
            if found:
                record.environment, record.inputs.referenced = found
        except (ExperimentConflict, FlowFailed, SimulationFailed, ProjectError, OSError) as error:
            for candidate in pending():
                self._fail_before_start(record, candidate, str(error))
        if record.notes and record.notes[-1].waitsFor:  # the window says what the last note does
            record.notes.append(Note(message="The waiting is over."))
        await self._save(record)

    async def _wait_for_idle(self, record: ExperimentRecord) -> bool:
        manager = self._manager(record)
        noted = None
        while manager.active():
            if record.cancelRequested:
                return False
            # The run it waits for can be one of another project; it is told again when it changes.
            other = next((job for job in tuple(manager._jobs.values())  # noqa: SLF001
                          if job.status == "running"), None)
            if noted is None or (other is not None and other.id != noted):
                name = f"{other.projectName or 'another project'} ({run_word(other.kind)})" \
                    if other else "another run"
                record.notes.append(Note(
                    message=f"Waits for {name}. One run of this tool goes at a time.",
                    waitsFor=name, since=(other.startedAt or other.createdAt) if other else None))
                await self._save(record)
                noted = other.id if other else ""
            await asyncio.sleep(self.poll_seconds)
        return not record.cancelRequested

    def candidate_descriptor(self, record: ExperimentRecord, candidate: Candidate) -> dict:
        specs = {spec.id: spec for spec in WORKFLOWS[record.workflow].parameters}
        return self._apply(record.baseline.descriptor, specs, candidate.settings)

    def _verify_inputs(self, record: ExperimentRecord) -> str | None:
        try:
            return self._check_inputs(record)
        except (ProjectError, OSError) as error:
            return f"Experiment inputs are unsafe or unreadable ({error}); candidate not run."

    def _check_inputs(self, record: ExperimentRecord) -> str | None:
        root = Path(record.projectRoot)
        if record.inputs.mode == "snapshot":
            snapshot = self.projects._inside_root(record.projectRoot, record.inputs.directory or "")  # noqa: SLF001
            for relative, expected in record.inputs.files.items():
                target = snapshot / self.projects._safe_relative(relative)  # noqa: SLF001
                if not target.is_file():
                    return f"Experiment input snapshot is missing {relative}; candidate not run."
                if _sha256_file(target) != expected:
                    return f"Experiment input snapshot {relative} was modified; candidate not run."
            return None
        project = ProjectInfo(
            root=str(root), descriptorPath=record.descriptorPath,
            descriptor=record.baseline.descriptor,
        )
        try:
            current = self.projects.input_fingerprint(project)
        except (ProjectError, OSError) as error:
            return f"Inputs could not be verified: {error}"
        changed = [key for key, value in record.inputs.files.items() if current.get(key) != value]
        if changed:
            return (
                f"Inputs changed since the experiment started ({', '.join(sorted(changed))}); "
                "candidate not run, so results stay comparable."
            )
        return None

    async def _run_candidate(self, record: ExperimentRecord, candidate: Candidate) -> None:
        candidate.error = None
        candidate.startedAt = datetime.now(UTC)
        descriptor = self.candidate_descriptor(record, candidate)
        problem = None
        if descriptor_hash(descriptor) != candidate.descriptorSha256:
            problem = "Candidate configuration no longer matches its recorded hash; not run."
        problem = problem or await asyncio.to_thread(self._verify_inputs, record)
        if problem:
            self._fail_before_start(record, candidate, problem)
            await self._save(record)
            return
        input_root = None
        if record.inputs.mode == "snapshot":
            input_root = str(
                self.projects._inside_root(record.projectRoot, record.inputs.directory or "")  # noqa: SLF001
            )
        project = ProjectInfo(
            root=record.projectRoot,
            descriptorPath=str(Path(record.projectRoot) / record.descriptorPath),
            descriptor=descriptor,
            inputRoot=input_root,
        )
        tag = {"experimentId": record.id, "candidateId": candidate.id}
        manager = self._manager(record)
        try:
            if record.workflow == "asic":
                job = await manager.create(project, experiment=tag)
            else:
                job = await manager.create_simulation(project, experiment=tag)
        except (FlowFailed, SimulationFailed, ProjectError, OSError) as error:
            self._fail_before_start(record, candidate, f"Run could not start: {error}")
            await self._save(record)
            return
        candidate.jobId = job.id
        candidate.status = "running"
        candidate.toolVersions = dict(job.toolVersions)
        candidate.inputFingerprint = dict(job.inputFingerprint)
        candidate.attempts.append(CandidateAttempt(jobId=job.id, status="running"))
        await self._save(record)
        mismatched = [key for key, value in record.inputs.files.items()
                      if job.inputFingerprint.get(key) != value]
        if mismatched:
            await manager.cancel(job.id)
            record.notes.append(Note(
                message=f"{candidate.id}: job inputs differed from the experiment inputs "
                        f"({', '.join(mismatched)}); the run was cancelled."
            ))
        elif record.cancelRequested:
            await manager.cancel(job.id)
        final = await manager.wait(job.id)
        self._harvest(record, candidate, final)
        if mismatched:
            candidate.status = "failed"
            candidate.error = "Job inputs differed from the recorded experiment inputs."
        await self._save(record)

    def _fail_before_start(self, record: ExperimentRecord, candidate: Candidate,
                           message: str) -> None:
        candidate.status = "failed"
        candidate.error = message
        candidate.completedAt = datetime.now(UTC)
        candidate.measurements = self._measurements(record, None)
        candidate.evidence = self._evidence(record, candidate, None)

    def _measurements(self, record: ExperimentRecord, job: Job | None):
        root = Path(record.projectRoot)
        if record.workflow == "asic":
            if job is None:
                return []
            return metrics.asic_measurements(root, job)
        analysis_type = record.baseline.descriptor["analog"]["analysis"]["type"]
        return metrics.analog_measurements(root, job, record.measurementsConfig, analysis_type)

    def _evidence(self, record: ExperimentRecord, candidate: Candidate, job: Job | None):
        if record.workflow == "asic":
            return metrics.asic_evidence(candidate.status, job, candidate.measurements)
        return metrics.analog_evidence(candidate.status, job)

    def _harvest(self, record: ExperimentRecord, candidate: Candidate, job: Job | None) -> None:
        if job is None or job.status not in TERMINAL_JOB or job.stage == "owner_unavailable":
            candidate.status = "interrupted"
            candidate.error = (
                "NanoMuck stopped while this candidate was running; outcome unknown. "
                "Inspect its logs, then retry explicitly."
            )
        else:
            candidate.status = job.status  # type: ignore[assignment]
            candidate.error = job.error
        candidate.completedAt = (job.completedAt if job and job.completedAt
                                 else datetime.now(UTC))
        if job is not None:
            candidate.artifacts = list(job.artifacts)
            candidate.toolVersions = dict(job.toolVersions) or candidate.toolVersions
            config = job.generatedConfig or next(
                (a.path for a in job.artifacts if a.name == "simulation.cir"), None
            )
            candidate.generatedConfig = config
            candidate.configSha256 = None
            if config:
                try:
                    path = self.projects._inside_root(record.projectRoot, config)  # noqa: SLF001
                    if path.is_file():
                        candidate.configSha256 = _sha256_file(path)
                except ProjectError:
                    pass
        for attempt in candidate.attempts:
            if job is not None and attempt.jobId == job.id:
                attempt.status = candidate.status
                attempt.completedAt = candidate.completedAt
                attempt.error = candidate.error
        candidate.measurements = self._measurements(
            record, job if candidate.status != "interrupted" else None
        )
        candidate.evidence = self._evidence(record, candidate, job)

    @staticmethod
    def _cancel_pending(record: ExperimentRecord) -> None:
        for candidate in record.candidates:
            if candidate.status == "pending":
                candidate.status = "cancelled"
                candidate.error = "Cancelled before start."
                candidate.completedAt = datetime.now(UTC)
                candidate.evidence = (
                    metrics.asic_evidence("cancelled", None, [])
                    if record.workflow == "asic" else metrics.analog_evidence("cancelled", None)
                )

    def _derive_status(self, record: ExperimentRecord, live: bool | None = None) -> str:
        statuses = [candidate.status for candidate in record.candidates]
        live = self.is_live(record.id) if live is None else live
        if "running" in statuses:
            return "running" if live else "interrupted"
        if "pending" in statuses:
            return "queued" if live else "interrupted"
        if record.cancelRequested and "cancelled" in statuses:
            return "cancelled"
        if "interrupted" in statuses:
            return "interrupted"
        if all(status == "succeeded" for status in statuses):
            return "completed"
        return "completed_with_failures"

    # ------------------------------------------------------------------ persistence
    def _directory(self, record: ExperimentRecord) -> Path:
        return Path(record.projectRoot) / EXPERIMENTS_DIR / record.id

    async def _save(self, record: ExperimentRecord) -> None:
        record.updatedAt = datetime.now(UTC)
        content = record.model_dump_json(indent=2) + "\n"
        lock = self._save_locks.setdefault(record.id, asyncio.Lock())
        async with lock:
            await asyncio.to_thread(
                self.projects._atomic_write,  # noqa: SLF001
                self._directory(record) / "experiment.json",
                content,
            )
        await self.events.publish(
            EventEnvelope(type="experiment.updated", payload={"experiment": record.view()})
        )

    def _write_owner(self, record: ExperimentRecord) -> None:
        self.projects._atomic_write(  # noqa: SLF001
            self._directory(record) / "owner.json",
            json.dumps({"pid": os.getpid(), "token": self._owner_token,
                        "startedAt": datetime.now(UTC).isoformat()}) + "\n",
        )

    def _remove_owner(self, record: ExperimentRecord) -> None:
        try:
            (self._directory(record) / "owner.json").unlink()
        except FileNotFoundError:
            pass

    def _foreign_owner(self, directory: Path) -> bool:
        try:
            owner = json.loads((directory / "owner.json").read_text(encoding="utf-8"))
            pid, token = int(owner["pid"]), str(owner["token"])
        except (OSError, ValueError, KeyError, TypeError):
            return False
        if token == self._owner_token or pid == os.getpid():
            return False  # stale record from this process (or a replaced manager)
        return _pid_alive(pid)

    def _read_job(self, root: str, job_id: str | None) -> Job | None:
        if not job_id or not re.fullmatch(r"[A-Za-z0-9_-]+", job_id):
            return None
        try:
            path = self.projects._inside_root(root, f".wafersmith/runs/{job_id}/job.json")  # noqa: SLF001
            job = Job.model_validate_json(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        return job if job.id == job_id and job.projectRoot == root else None

    def load(self, project: ProjectInfo) -> list[ExperimentRecord]:
        """Load this project's experiments and reconcile runs whose owner is gone."""
        directory = Path(project.root) / EXPERIMENTS_DIR
        for path in sorted(directory.glob("exp-*/experiment.json")):
            experiment_id = path.parent.name
            if self.is_live(experiment_id):
                continue
            try:
                safe = self.projects._inside_root(  # noqa: SLF001
                    project.root, path.relative_to(project.root).as_posix()
                )
                record = ExperimentRecord.model_validate_json(safe.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if record.id != experiment_id or record.projectRoot != project.root:
                continue
            if self._foreign_owner(path.parent):
                record.ownedElsewhere = True
            elif self._reconcile(record):
                record.updatedAt = datetime.now(UTC)
                self.projects._atomic_write(path, record.model_dump_json(indent=2) + "\n")  # noqa: SLF001
                self._remove_owner(record)
            self._records[record.id] = record
        return self.list(project.root)

    def _reconcile(self, record: ExperimentRecord) -> bool:
        if record.status not in {"queued", "running"} and not any(
            c.status == "running" for c in record.candidates
        ):
            return False
        adopted, interrupted = 0, 0
        for candidate in record.candidates:
            if candidate.status != "running":
                continue
            job = self._read_job(record.projectRoot, candidate.jobId)
            self._harvest(record, candidate, job)
            if candidate.status == "interrupted":
                interrupted += 1
            else:
                adopted += 1
        pending = sum(c.status == "pending" for c in record.candidates)
        record.status = self._derive_status(record)  # type: ignore[assignment]
        parts = ["The daemon that owned this experiment is no longer running."]
        if adopted:
            parts.append(f"{adopted} finished result(s) were adopted from persisted job records.")
        if interrupted:
            parts.append(
                f"{interrupted} run(s) have an unknown outcome and are marked interrupted."
            )
        if pending:
            parts.append(f"{pending} candidate(s) never started.")
        parts.append("Nothing was rerun automatically; use Resume or Retry explicitly.")
        record.notes.append(Note(message=" ".join(parts)))
        return True

    # ------------------------------------------------------------------ queries & actions
    def list(self, project_root: str) -> list[ExperimentRecord]:
        return sorted(
            (r for r in self._records.values() if r.projectRoot == project_root),
            key=lambda record: record.createdAt,
            reverse=True,
        )

    def get(self, project: ProjectInfo, experiment_id: str) -> ExperimentRecord:
        record = self._records.get(experiment_id)
        if record is None or record.projectRoot != project.root:
            self.load(project)
            record = self._records.get(experiment_id)
        if record is None or record.projectRoot != project.root:
            raise KeyError(experiment_id)
        return record

    def _mutable(self, project: ProjectInfo, experiment_id: str) -> ExperimentRecord:
        record = self.get(project, experiment_id)
        if record.ownedElsewhere:
            raise ExperimentConflict(
                "Another running NanoMuck daemon owns this experiment. Use that window."
            )
        return record

    async def cancel(self, project: ProjectInfo, experiment_id: str) -> ExperimentRecord:
        record = self._mutable(project, experiment_id)
        record.cancelRequested = True
        self._cancel_pending(record)
        manager = self._manager(record)
        for candidate in record.candidates:
            if candidate.status == "running" and candidate.jobId:
                await manager.cancel(candidate.jobId)
        record.notes.append(Note(message="Cancellation requested by user."))
        if not self.is_live(record.id):
            record.status = self._derive_status(record)  # type: ignore[assignment]
        await self._save(record)
        return record

    async def cancel_candidate(self, project: ProjectInfo, experiment_id: str,
                               candidate_id: str) -> ExperimentRecord:
        record = self._mutable(project, experiment_id)
        candidate = self._candidate(record, candidate_id)
        if candidate.status == "pending":
            candidate.status = "cancelled"
            candidate.error = "Cancelled before start."
            candidate.completedAt = datetime.now(UTC)
            candidate.evidence = self._evidence(record, candidate, None)
        elif candidate.status == "running" and candidate.jobId:
            await self._manager(record).cancel(candidate.jobId)
        else:
            raise ExperimentConflict(f"Candidate {candidate_id} is not queued or running.")
        if not self.is_live(record.id):
            record.status = self._derive_status(record)  # type: ignore[assignment]
        await self._save(record)
        return record

    async def resume(self, project: ProjectInfo, experiment_id: str) -> ExperimentRecord:
        record = self._mutable(project, experiment_id)
        if self.is_live(record.id):
            raise ExperimentConflict("This experiment is already running.")
        if not any(c.status == "pending" for c in record.candidates):
            raise ExperimentConflict(
                "No candidates are waiting to start. Use Retry on a candidate."
            )
        self._refuse_one_clock(project, record)
        record.cancelRequested = False
        record.notes.append(Note(message="Resumed by user; pending candidates will run."))
        self._start(record)
        return record

    def _refuse_one_clock(self, project: ProjectInfo, record: ExperimentRecord) -> None:
        """An older experiment can still hold several clock periods for equal builds."""
        if not any(one.id == CLOCK_PERIOD for one in record.parameters):
            return
        built = ProjectInfo(root=str(Path(project.root) / (record.inputs.directory or "")),
                            descriptorPath=record.descriptorPath,
                            descriptor=record.baseline.descriptor)
        if timing_file.follows(built) is False:
            raise ExperimentConflict(timing_file.fixed_words(built)
                                     + " Then start a new experiment.")

    async def retry(self, project: ProjectInfo, experiment_id: str,
                    candidate_id: str) -> ExperimentRecord:
        record = self._mutable(project, experiment_id)
        candidate = self._candidate(record, candidate_id)
        if candidate.status not in {"failed", "cancelled", "interrupted"}:
            raise ExperimentConflict("Only failed, cancelled or interrupted candidates can retry.")
        self._refuse_one_clock(project, record)
        candidate.status = "pending"
        candidate.jobId = None
        candidate.error = None
        candidate.measurements = []
        candidate.evidence = None
        candidate.artifacts = []
        candidate.completedAt = None
        candidate.generatedConfig = None
        candidate.configSha256 = None
        record.cancelRequested = False
        record.notes.append(Note(message=f"{candidate_id} queued for retry by user."))
        if self.is_live(record.id):
            await self._save(record)
        else:
            self._start(record)
        return record

    @staticmethod
    def _candidate(record: ExperimentRecord, candidate_id: str) -> Candidate:
        candidate = next((c for c in record.candidates if c.id == candidate_id), None)
        if candidate is None:
            raise KeyError(candidate_id)
        return candidate

    # ------------------------------------------------------------------ promotion
    def promotion_preview(self, project: ProjectInfo, experiment_id: str,
                          candidate_id: str) -> dict[str, Any]:
        record = self.get(project, experiment_id)
        candidate = self._candidate(record, candidate_id)
        specs = {spec.id: spec for spec in WORKFLOWS[record.workflow].parameters}
        current = project.descriptor
        proposed = self._apply(current, specs, candidate.settings)
        changes = []
        drift = []
        for parameter in record.parameters:
            now = get_path(current, specs[parameter.id].path)
            target = candidate.settings.get(parameter.id)
            if now != target:
                changes.append({"parameter": parameter.id, "label": parameter.label,
                                "unit": parameter.unit, "current": now, "proposed": target})
            if now != record.baseline.settings.get(parameter.id):
                drift.append({"parameter": parameter.id, "label": parameter.label,
                              "unit": parameter.unit,
                              "baseline": record.baseline.settings.get(parameter.id),
                              "current": now})
        changed_sections = sorted(
            key for key in set(current) | set(record.baseline.descriptor)
            if current.get(key) != record.baseline.descriptor.get(key)
        )
        input_drift: list[str] = []
        try:
            if record.workflow == "asic":
                for relative, expected in record.inputs.files.items():
                    path = self.projects._inside_root(project.root, relative)  # noqa: SLF001
                    if not path.is_file() or _sha256_file(path) != expected:
                        input_drift.append(relative)
            else:
                fingerprint = self.projects.input_fingerprint(project)
                input_drift = [key for key, value in record.inputs.files.items()
                               if fingerprint.get(key) != value]
        except (ProjectError, OSError):
            input_drift.append("(inputs could not be read)")
        blockers = []
        warnings = []
        if record.ownedElsewhere:
            blockers.append("Another running NanoMuck daemon owns this experiment.")
        if self.is_live(record.id):
            blockers.append("Wait for this experiment to finish or cancel it before promoting.")
        if candidate.status != "succeeded":
            blockers.append("Only candidates whose run completed can be promoted.")
        if not changes:
            blockers.append("The working project already uses these settings.")
        if self.project_busy(project.root):
            blockers.append("Wait for this project's active runs before changing settings.")
        try:
            self.projects._validate(proposed)  # noqa: SLF001
        except ProjectError as error:
            blockers.append(str(error))
        if changed_sections:
            warnings.append(
                "The working descriptor changed since the experiment baseline in: "
                f"{', '.join(changed_sections)}. Only the experiment parameters are applied; "
                "other current settings are preserved."
            )
        if input_drift:
            warnings.append(
                "Design inputs changed since the experiment snapshot "
                f"({', '.join(input_drift)}). The candidate's results describe the snapshot, "
                "not the current sources."
            )
        if any(one["parameter"] == CLOCK_PERIOD for one in changes) and (
                timing_file.follows(project) is False):
            blockers.append(timing_file.fixed_words(project) + " To take another clock, change it "
                            "in Project settings: that changes the file too.")
        if candidate.evidence and candidate.evidence.timing == "violated":
            warnings.append("This candidate reported negative slack (timing not met).")
        return {
            "experimentId": record.id,
            "candidateId": candidate.id,
            "candidateLabel": candidate.label,
            "currentDescriptor": current,
            "proposedDescriptor": proposed,
            "changes": changes,
            "baselineDrift": drift,
            "changedSections": changed_sections,
            "inputDrift": input_drift,
            "blockers": blockers,
            "warnings": warnings,
        }

    async def promote(self, project: ProjectInfo, experiment_id: str,
                      request: PromotionRequest) -> dict[str, Any]:
        if not request.confirm:
            raise ExperimentError("Promotion requires explicit confirmation.")
        record = self._mutable(project, experiment_id)
        if project.descriptor != request.expectedDescriptor:
            raise ProjectError("Project settings changed on disk. Review the promotion again.")
        preview = self.promotion_preview(project, experiment_id, request.candidateId)
        if preview["blockers"]:
            raise ExperimentConflict(preview["blockers"][0])
        # save_settings re-reads the descriptor under its lock and rejects stale state.
        saved = await asyncio.to_thread(
            self.projects.save_settings,
            project.descriptorPath,
            request.expectedDescriptor,
            preview["proposedDescriptor"],
        )
        summary = ", ".join(
            f"{change['label']} {_format_value(change['current'], change['unit'])} → "
            f"{_format_value(change['proposed'], change['unit'])}"
            for change in preview["changes"]
        )
        record.notes.append(Note(
            message=f"Promoted {request.candidateId} settings to {record.descriptorPath}: "
                    f"{summary}. Earlier outputs remain historical; rerun to obtain current "
                    "evidence."
        ))
        await self._save(record)
        return {"project": saved.model_dump(mode="json"), "changes": preview["changes"]}

    # ------------------------------------------------------------------ export
    @staticmethod
    def comparison_rows(record: ExperimentRecord) -> list[dict[str, Any]]:
        baseline = next((c for c in record.candidates if c.isBaseline), None)
        baseline_values = {m.id: m.value for m in baseline.measurements} if baseline else {}
        rows = []
        for candidate in record.candidates:
            common = {
                "experiment_id": record.id,
                "experiment_name": record.name,
                "workflow": record.workflow,
                "candidate_id": candidate.id,
                "candidate_label": candidate.label,
                "is_baseline": candidate.isBaseline,
                "status": candidate.status,
                "job_id": candidate.jobId or "",
                "settings": json.dumps(candidate.settings, sort_keys=True),
                "descriptor_sha256": candidate.descriptorSha256,
                "config_sha256": candidate.configSha256 or "",
                "input_snapshot_sha256": record.inputs.combinedSha256,
                "process_completed": candidate.evidence.processCompleted
                if candidate.evidence else "unknown",
                "timing": candidate.evidence.timing if candidate.evidence else "unavailable",
                "verification": candidate.evidence.verification
                if candidate.evidence else "unavailable",
                "error": candidate.error or "",
            }
            if not candidate.measurements:
                rows.append({**common, "metric_id": "", "metric_label": "", "value": None,
                             "unit": "", "baseline_value": None, "delta_vs_baseline": None,
                             "origin": "", "note": "No measurements recorded."})
                continue
            for measurement in candidate.measurements:
                base = baseline_values.get(measurement.id)
                delta = (
                    measurement.value - base
                    if measurement.value is not None and base is not None
                    and not candidate.isBaseline
                    else None
                )
                rows.append({
                    **common,
                    "metric_id": measurement.id,
                    "metric_label": measurement.label,
                    "value": measurement.value,
                    "unit": measurement.unit,
                    "baseline_value": base,
                    "delta_vs_baseline": delta,
                    "origin": measurement.origin,
                    "note": measurement.note or ("" if measurement.value is not None
                                                 else "Unavailable"),
                })
        return rows

    def export(self, project: ProjectInfo, experiment_id: str) -> dict[str, Any]:
        record = self.get(project, experiment_id)
        rows = self.comparison_rows(record)
        payload = {
            "kind": "wafersmith.experiment-export",
            "exportVersion": 1,
            "generatedAt": datetime.now(UTC).isoformat(),
            "generator": f"nanomuckd {__version__}",
            "readyForTapeout": False,
            "statement": (
                "Comparison of exploratory build runs. This is not a tapeout certificate, "
                "signoff report or foundry acceptance."
            ),
            "experiment": record.view(),
            "comparison": rows,
            "limitations": record.limitations,
        }
        buffer = io.StringIO()
        fields = list(rows[0].keys()) if rows else ["experiment_id"]
        writer = csv.DictWriter(buffer, fieldnames=fields, lineterminator="\n")
        writer.writeheader()
        for row in rows:
            writer.writerow({key: "" if value is None else value for key, value in row.items()})
        directory = f"{EXPORT_DIR}/{record.id}"
        outputs = {
            f"{directory}/experiment.json": json.dumps(payload, indent=2) + "\n",
            # BOM so spreadsheet tools on Windows read µm² and · correctly.
            f"{directory}/comparison.csv": chr(0xFEFF) + buffer.getvalue(),
        }
        hashes = {}
        for relative, content in outputs.items():
            target = self.projects._inside_root(project.root, relative)  # noqa: SLF001
            target.parent.mkdir(parents=True, exist_ok=True)
            self.projects._atomic_write(target, content)  # noqa: SLF001
            hashes[relative] = _sha256_bytes(content.encode())
        return {"directory": directory, "files": hashes, "readyForTapeout": False}
