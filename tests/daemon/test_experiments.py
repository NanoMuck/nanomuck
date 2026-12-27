"""Build experiment orchestration tests.

These use deterministic test-double runtimes that write LibreLane/ngspice-shaped
outputs. They verify NanoMuck's orchestration, isolation, provenance and
state handling only; they are NOT evidence that any real EDA tool ran.
"""

from __future__ import annotations

import asyncio
import csv
import json
import math
import os
import re
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from pathlib import Path

import pytest
from librelane_evidence import write_build_evidence
from nanomuckd.adapters.librelane import STAGES, LibreLaneAdapter
from nanomuckd.adapters.ngspice import NgSpiceAdapter, float_spice
from nanomuckd.events import EventHub
from nanomuckd.experiments import ExperimentConflict, ExperimentError, ExperimentManager
from nanomuckd.experiments.models import (
    ExperimentRecord,
    ExperimentRequest,
    PromotionRequest,
)
from nanomuckd.jobs import FlowJobManager, JobManager
from nanomuckd.models import Job, RuntimeStatus
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime import ProcessResult, Runtime
from nanomuckd.runtime.base import waits_for_the_system
from nanomuckd.runtime.wsl import WslRuntime
from nanomuckd.targets import tinytapeout, wafer_space
from test_windows_answer import windows  # noqa: F401


class FakeFlowRuntime(Runtime):
    """Test double: writes LibreLane-shaped outputs derived from config.json."""

    def __init__(self, *, block: bool = False, fail_util: float | None = None) -> None:
        self.calls: list[dict] = []
        self.active = 0
        self.max_active = 0
        self.gate = asyncio.Event()
        if not block:
            self.gate.set()
        self.started = asyncio.Event()
        self.fail_util = fail_util
        self.on_call: Callable[[int], None] | None = None

    def status(self) -> RuntimeStatus:
        return RuntimeStatus(type="linux", status="available", detail="Test double runtime")

    async def tool_version(self, executable: str) -> str | None:
        return {"librelane": "LibreLane 2.test", "ngspice": "ngspice-test"}.get(executable)

    async def run(
        self,
        command: list[str],
        cwd: Path,
        on_output: Callable[[str], Awaitable[None]],
        cancel: asyncio.Event,
    ) -> ProcessResult:
        if command[0] == "klayout":
            output = cwd / next(v.removeprefix("output=") for v in command if "output=" in v)
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_bytes(b"PNG")
            return ProcessResult(returncode=0)
        if command[0] == "yosys":
            return ProcessResult(returncode=1)  # structural CDC check: not modelled here
        assert command[0] == "librelane"
        config = json.loads((cwd / "config.json").read_text(encoding="utf-8"))
        self.calls.append({
            "config": config,
            "source": (cwd / "src" / "counter.sv").read_text(encoding="utf-8"),
            "cwd": cwd,
        })
        if self.on_call:
            self.on_call(len(self.calls))
        self.active += 1
        self.max_active = max(self.max_active, self.active)
        self.started.set()
        try:
            gate = asyncio.create_task(self.gate.wait())
            stop = asyncio.create_task(cancel.wait())
            try:
                await asyncio.wait({gate, stop}, return_when=asyncio.FIRST_COMPLETED)
            finally:
                gate.cancel()
                stop.cancel()
            if cancel.is_set():
                return ProcessResult(returncode=-1, cancelled=True)
            utilization = config.get("FP_CORE_UTIL", 50)
            await on_output("Running Yosys synthesis")
            if self.fail_util is not None and utilization == self.fail_util:
                await on_output("[ERROR GPL-0302] placement density too high")
                return ProcessResult(returncode=1)
            tag = command[command.index("--run-tag") + 1]
            output = cwd / "runs" / tag
            (output / "final" / "gds").mkdir(parents=True)
            (output / "final" / "gds" / "counter.gds").write_bytes(b"GDS")
            (output / "final" / "metrics.json").write_text(json.dumps({
                "timing__setup__ws": round(0.8 - utilization / 100, 6),
                "timing__setup__tns": 0,
                "timing__hold__ws": 0.12,
                "design__instance__area__stdcell": 700 + utilization,
                "design__instance__count__stdcell": 138,
                "design__core__area": 100000 / utilization,
                "design__instance__utilization": utilization / 200,
                "route__drc_errors": 0,
                "magic__drc_error__count": 0,
                "klayout__drc_error__count": 0,
                "design__lvs_error__count": 0,
            }), encoding="utf-8")
            write_build_evidence(output)
            return ProcessResult(returncode=0)
        finally:
            self.active -= 1


class FakeSpiceRuntime(FakeFlowRuntime):
    """Test double: Xschem copies the saved netlist; ngspice writes an RC step response."""

    async def run(self, command, cwd, on_output, cancel):
        if command[0] == "xschem":
            directory = command[command.index("--netlist_path") + 1]
            target = cwd / directory / f"{Path(command[-1]).stem}.spice"
            target.write_text((cwd / "analog" / "rc_lowpass.cir").read_text(encoding="utf-8"))
            return ProcessResult(returncode=0)
        assert command[0] == "ngspice"
        driver = (cwd / command[-1]).read_text(encoding="utf-8")
        stop = float_spice(re.search(r"^tran (\S+) (\S+)$", driver, re.M)[2])
        wrdata = re.search(r"^wrdata (\S+) ", driver, re.M)[1]
        self.calls.append({"stop": stop})
        rows = []
        for index in range(21):
            t = stop * index / 20
            rows.append(f"{t:.9g} 1 {1 - math.exp(-t / 1e-3):.9g}")
        (cwd / wrdata).write_text("\n".join(rows) + "\n", encoding="utf-8")
        return ProcessResult(returncode=0)


@pytest.fixture
def pdk(tmp_path: Path, monkeypatch) -> Path:
    root = tmp_path / "pdks"
    (root / "sky130A" / "libs.tech" / "openlane").mkdir(parents=True)
    (root / "sky130A" / "libs.tech" / "openlane" / "config.tcl").touch()
    (root / "sky130A" / "libs.ref" / "sky130_fd_sc_hd").mkdir(parents=True)
    (root / "sky130A" / ".config").mkdir()
    (root / "sky130A" / ".config" / "nodeinfo.json").write_text(
        json.dumps({"commit": {"open_pdks": "abc123"}}), encoding="utf-8"
    )
    monkeypatch.setenv("NANOMUCK_PDK_ROOT", str(root))
    return root


def build(runtime: Runtime, projects: ProjectService, *, busy=lambda root: False):
    events = EventHub()
    librelane = LibreLaneAdapter(runtime, projects)
    flow_jobs = FlowJobManager(librelane, events, projects, STAGES)
    analog_jobs = JobManager(NgSpiceAdapter(runtime, projects), events, projects,
                             job_prefix="spice", job_kind="analog_simulation")
    manager = ExperimentManager(projects, events, runtime, flow_jobs=flow_jobs,
                                librelane=librelane, analog_jobs=analog_jobs,
                                project_busy=busy, poll_seconds=0.01)
    return manager, flow_jobs, analog_jobs


def auto_floorplan_project(tmp_path: Path, projects: ProjectService, name: str = "Exp"):
    project = projects.create(str(tmp_path), name, "counter")
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["asic"].pop("dieArea")
    return projects.save_settings(project.descriptorPath, project.descriptor, descriptor)


def analog_project(tmp_path: Path, projects: ProjectService, checks: list | None = None):
    """The RC sample with its own limits replaced: a sweep of the stop time moves their times."""
    project = projects.create(str(tmp_path), "RC", "rc-transient")
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["analog"].pop("checks", None)
    if checks:
        descriptor["analog"]["checks"] = checks
    if descriptor == project.descriptor:
        return project
    return projects.save_settings(project.descriptorPath, project.descriptor, descriptor)


def request(project, **overrides) -> ExperimentRequest:
    values = {
        "descriptorPath": project.descriptorPath,
        "name": "Utilization sweep",
        "workflow": "asic",
        "parameters": [{"id": "asic.tuning.FP_CORE_UTIL", "values": [35, 45, 55]}],
    }
    values.update(overrides)
    return ExperimentRequest.model_validate(values)


async def settle(manager: ExperimentManager, project, experiment_id: str) -> ExperimentRecord:
    for _ in range(500):
        record = manager.get(project, experiment_id)
        if not manager.is_live(experiment_id):
            return record
        await asyncio.sleep(0.01)
    raise AssertionError("experiment did not settle")


async def until(predicate, attempts: int = 500) -> None:
    for _ in range(attempts):
        if predicate():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("condition not reached")


def test_preview_validates_parameters_units_and_run_limit(tmp_path: Path, pdk: Path) -> None:
    projects = ProjectService()
    manager, _, _ = build(FakeFlowRuntime(), projects)
    fixed = projects.create(str(tmp_path), "Fixed", "counter")
    plan = manager.plan(fixed, request(fixed))
    assert plan["runCount"] == 0
    assert "fixed die area" in " ".join(plan["errors"])

    project = auto_floorplan_project(tmp_path, projects)
    plan = manager.plan(project, request(project))
    assert plan["errors"] == []
    assert plan["runCount"] == 4
    assert [c["id"] for c in plan["candidates"]] == ["baseline", "c01", "c02", "c03"]
    assert plan["candidates"][0]["settings"] == {"asic.tuning.FP_CORE_UTIL": None}
    assert plan["candidates"][1]["label"] == "Core utilization 35 %"
    assert plan["inputs"] == ["constraints/counter.sdc", "src/counter.sv"]

    product = manager.plan(project, request(project, maxRuns=6, parameters=[
        {"id": "asic.tuning.FP_CORE_UTIL", "values": [35, 45, 55]},
        {"id": "asic.tuning.SYNTH_STRATEGY", "values": ["AREA 0", "DELAY 2"]},
    ]))
    assert product["runCount"] == 7
    assert any("exceed the run limit of 6" in error for error in product["errors"])

    bad = manager.plan(project, request(project, parameters=[
        {"id": "asic.tuning.FP_CORE_UTIL", "values": [35, 35, 120, "high"]},
        {"id": "asic.tuning.SYNTH_STRATEGY", "values": ["FAST 9"]},
        {"id": "asic.unknown", "values": [1]},
    ]))
    errors = " ".join(bad["errors"])
    assert "listed twice" in errors
    assert "must be less than 100" in errors
    assert "is not a number" in errors
    assert "FAST 9" in errors
    assert "asic.unknown is not an experiment parameter" in errors

    risky = manager.plan(project, request(project, parameters=[
        {"id": "asic.tuning.FP_CORE_UTIL", "values": [60]},
        {"id": "asic.tuning.PL_TARGET_DENSITY_PCT", "values": [40]},
    ]))
    assert any("below core utilization" in warning for warning in risky["warnings"])

    # The project names no density: 60 may be what the flow takes anyway.
    unnamed = manager.plan(project, request(project, parameters=[
        {"id": "asic.tuning.PL_TARGET_DENSITY_PCT", "values": [60]},
    ]))
    named = "Placement density: the project names no value"
    assert any(warning.startswith(named) for warning in unnamed["warnings"])
    assert not any("names no value" in warning for warning in manager.plan(project, request(
        project, parameters=[{"id": "asic.clock.periodNs", "values": [9]}]
    ))["warnings"])

    with pytest.raises(ValueError):
        request(project, workflow="mixed")
    catalogue = manager.catalogue(project)
    mixed = next(w for w in catalogue["workflows"] if w["id"] == "mixed")
    assert mixed["supported"] is False and "example-specific" in mixed["reason"]
    analog = next(w for w in catalogue["workflows"] if w["id"] == "analog")
    assert analog["supported"] is False
    asic = next(w for w in catalogue["workflows"] if w["id"] == "asic")
    clock = next(p for p in asic["parameters"] if p["id"] == "asic.clock.periodNs")
    assert clock["unit"] == "ns" and clock["baseline"] == 10


@pytest.mark.parametrize("template, now", [("tt-counter", 60), ("ttihp-counter", 60),
                                           ("ws-chip", 35)])
def test_a_run_with_the_value_of_the_round_is_built_once(
        tmp_path: Path, pdk: Path, template: str, now: int) -> None:
    density = "asic.tuning.PL_TARGET_DENSITY_PCT"
    projects = ProjectService()
    manager, _, _ = build(FakeFlowRuntime(), projects)
    project = projects.create(str(tmp_path), "Round", template)
    if project.descriptor["asic"].get("overrides"):   # their check needs an installed LibreLane
        plain = json.loads(json.dumps(project.descriptor))
        del plain["asic"]["overrides"]
        project = projects.save_settings(project.descriptorPath, project.descriptor, plain)
    listed = next(item for item in manager.catalogue(project)["workflows"] if item["id"] == "asic")
    known = {item["id"]: (item["baseline"], item["inUse"]) for item in listed["parameters"]}
    period = project.descriptor["asic"]["clock"]["periodNs"]
    assert known == {density: (None, now), "asic.tuning.FP_CORE_UTIL": (None, None),
                     "asic.tuning.SYNTH_STRATEGY": (None, None),
                     "asic.clock.periodNs": (period, period)}
    # The configuration that the flow gets is the same with this value and without one.
    target = wafer_space if template == "ws-chip" else tinytapeout
    named = json.loads(json.dumps(project.descriptor))
    named["asic"].setdefault("tuning", {})["PL_TARGET_DENSITY_PCT"] = now
    assert target.flow_config(named) == target.flow_config(project.descriptor)

    asked = [{"id": density, "values": [40, now, 70]}]
    plan = manager.plan(project, request(project, parameters=asked))
    assert [(one["id"], one["label"], one["isBaseline"]) for one in plan["candidates"]] == [
        ("baseline", f"Baseline · Placement density {now} %", True),
        ("c01", "Placement density 40 %", False), ("c02", "Placement density 70 %", False)]
    assert plan["candidates"][0]["settings"] == {density: None} and plan["errors"] == []
    said = [line for line in plan["warnings"] if "Placement density" in line]
    assert said == [f"Placement density {now} % is what the project uses now, so it is built once, "
                    "as the baseline."]
    # With two parameters only the run that changes neither of them is the baseline. A timing file
    # that sets the clock itself lets nobody compare periods (test_one_clock.py).
    if sdc := project.descriptor["asic"].get("sdc"):
        file = Path(project.root) / sdc
        file.write_text(re.sub(r"-period [\d.]+", "-period $::env(CLOCK_PERIOD)",
                               file.read_text(encoding="utf-8")), encoding="utf-8")
    both = manager.plan(project, request(project, parameters=[
        *asked, {"id": "asic.clock.periodNs", "values": [period, period + 5]}]))
    assert both["runCount"] == 6 and [one["id"] for one in both["candidates"]] == [
        "baseline", "c01", "c02", "c03", "c04", "c05"]
    alone = manager.plan(project, request(project, parameters=asked, includeBaseline=False))
    assert alone["runCount"] == 3 and not any("built once" in line for line in alone["warnings"])


def test_a_value_that_only_the_tools_know_is_not_named(tmp_path: Path, pdk: Path) -> None:
    projects = ProjectService()
    manager, _, _ = build(FakeFlowRuntime(), projects)
    project = auto_floorplan_project(tmp_path, projects)
    listed = next(item for item in manager.catalogue(project)["workflows"] if item["id"] == "asic")
    assert next(item for item in listed["parameters"]
                if item["id"] == "asic.tuning.FP_CORE_UTIL")["inUse"] is None
    plan = manager.plan(project, request(project))
    assert plan["runCount"] == 4
    assert any("the flow uses its own" in line for line in plan["warnings"])


def test_preview_rejects_includes_that_escape_the_project(tmp_path: Path, pdk: Path) -> None:
    projects = ProjectService()
    manager, _, _ = build(FakeFlowRuntime(), projects)
    project = auto_floorplan_project(tmp_path, projects)
    (tmp_path / "outside.vh").write_text("`define X 1\n", encoding="utf-8")
    source = Path(project.root) / "src" / "counter.sv"
    source.write_text('`include "../../outside.vh"\n' + source.read_text(), encoding="utf-8")
    plan = manager.plan(project, request(project))
    assert plan["runCount"] == 0
    assert any("ASIC inputs" in error for error in plan["errors"])


async def test_candidates_run_sequentially_from_an_immutable_snapshot(
    tmp_path: Path, pdk: Path
) -> None:
    projects = ProjectService()
    runtime = FakeFlowRuntime(block=True)
    manager, flow_jobs, _ = build(runtime, projects)
    project = auto_floorplan_project(tmp_path, projects)
    descriptor_bytes = Path(project.descriptorPath).read_bytes()
    source = Path(project.root) / "src" / "counter.sv"
    original_source = source.read_text(encoding="utf-8")

    record = await manager.create(project, request(project))
    await until(lambda: runtime.started.is_set())
    # Edits to the working tree after creation must not reach any candidate.
    source.write_text(original_source + "\n// edited after experiment start\n", encoding="utf-8")
    runtime.gate.set()
    record = await settle(manager, project, record.id)

    assert record.status == "completed"
    assert runtime.max_active == 1
    assert [call["config"].get("FP_CORE_UTIL") for call in runtime.calls] == [None, 35, 45, 55]
    assert all(call["source"] == original_source for call in runtime.calls)
    assert Path(project.descriptorPath).read_bytes() == descriptor_bytes

    snapshot = Path(project.root) / record.inputs.directory
    assert (snapshot / "src" / "counter.sv").read_text(encoding="utf-8") == original_source
    assert record.inputs.mode == "snapshot"
    assert set(record.inputs.files) == {"constraints/counter.sdc", "src/counter.sv"}
    assert {r.kind for r in record.inputs.referenced} == {"pdk", "tool"}
    assert record.environment["toolVersions"] == {"librelane": "LibreLane 2.test"}
    assert record.environment["pdkNodeInfo"] == {"commit": {"open_pdks": "abc123"}}

    job_ids = [candidate.jobId for candidate in record.candidates]
    assert len(set(job_ids)) == 4
    for candidate in record.candidates:
        job = flow_jobs.get(candidate.jobId)
        assert job.experiment == {"experimentId": record.id, "candidateId": candidate.id}
        assert job.inputFingerprint["src/counter.sv"] == record.inputs.files["src/counter.sv"]
        assert candidate.configSha256 and candidate.generatedConfig
        assert candidate.startedAt and candidate.completedAt
        assert candidate.attempts[-1].status == "succeeded"
        assert candidate.evidence.processCompleted == "yes"
        assert candidate.evidence.timing == "met"
        assert candidate.evidence.verification == "clean_reported"
        assert "counter.gds" in candidate.evidence.artifactsGenerated
        power = next(m for m in candidate.measurements if m.id == "power_total")
        assert power.value is None and "not reported" in power.note
        wns = next(m for m in candidate.measurements if m.id == "setup_wns")
        assert wns.unit == "ns" and "timing__setup__ws" in wns.origin
    utilization = next(m for m in record.candidates[1].measurements if m.id == "utilization")
    assert utilization.value == pytest.approx(17.5) and utilization.unit == "%"

    stored = json.loads(
        (Path(project.root) / ".wafersmith" / "experiments" / record.id / "experiment.json")
        .read_text(encoding="utf-8")
    )
    assert stored["schemaVersion"] == 1 and stored["kind"] == "wafersmith.experiment"
    assert stored["baseline"]["descriptor"] == project.descriptor
    assert not (Path(project.root) / ".wafersmith" / "experiments" / record.id / "owner.json"
                ).exists()


async def test_partial_failure_and_snapshot_tampering_are_recorded(
    tmp_path: Path, pdk: Path
) -> None:
    projects = ProjectService()
    runtime = FakeFlowRuntime(fail_util=45)
    manager, _, _ = build(runtime, projects)
    project = auto_floorplan_project(tmp_path, projects)
    holder: dict = {}

    def tamper(call: int) -> None:
        if call == 2:  # while c02 runs, corrupt the snapshot that c03 would use
            snapshot = Path(project.root) / holder["record"].inputs.directory
            (snapshot / "src" / "counter.sv").write_text("module tampered; endmodule\n")

    runtime.on_call = tamper
    holder["record"] = await manager.create(project, request(project, includeBaseline=False))
    record = await settle(manager, project, holder["record"].id)

    statuses = {c.id: c.status for c in record.candidates}
    assert statuses == {"c01": "succeeded", "c02": "failed", "c03": "failed"}
    assert record.status == "completed_with_failures"
    failed = record.candidates[1]
    assert "exited with code 1" in failed.error
    assert failed.evidence.processCompleted == "no"
    assert all(m.value is None for m in failed.measurements)
    assert "was modified" in record.candidates[2].error
    assert record.candidates[2].jobId is None
    assert len(runtime.calls) == 2


@pytest.mark.parametrize("workflow", ["asic", "analog"])
async def test_an_experiment_waits_for_windows_like_every_run(
        tmp_path: Path, pdk: Path, workflow: str) -> None:
    """Right after the start nothing knows yet which Linux there is, and it was refused."""
    class Late(FakeSpiceRuntime if workflow == "analog" else FakeFlowRuntime):
        asked: list[bool] = []
        there = False

        async def tool_version(self, executable: str) -> str | None:
            self.asked.append(waits_for_the_system())
            return await super().tool_version(executable) if self.there else None

    projects, runtime = ProjectService(), Late()
    manager, _, _ = build(runtime, projects)
    project = (analog_project if workflow == "analog" else auto_floorplan_project)(
        tmp_path, projects)
    asked = request(project, workflow=workflow, parameters=[
        {"id": "analog.analysis.stop", "values": ["2m"]}] if workflow == "analog" else [
        {"id": "asic.tuning.FP_CORE_UTIL", "values": [35]}])
    with pytest.raises(ExperimentConflict):
        await manager.create(project, asked)
    assert runtime.asked and all(runtime.asked) and not waits_for_the_system()
    runtime.there = True
    record = await settle(manager, project, (await manager.create(project, asked)).id)
    assert record.status == "completed"


def late(runtime: FakeFlowRuntime, there: bool = True) -> FakeFlowRuntime:
    """The tools of this runtime lie in a Linux that Windows has not named yet (``windows``)."""
    linux, version, status = WslRuntime("NanoMuck"), runtime.tool_version, runtime.status

    async def tool_version(executable: str) -> str | None:
        assert linux.status().status != "unknown", "no tool is asked before Windows has answered"
        return await version(executable) if there else None

    runtime.status = lambda: status() if linux.status().status != "unknown" else linux.status()
    runtime.answered_status, runtime.tool_version = linux.answered_status, tool_version
    return runtime


@pytest.mark.parametrize("workflow", ["asic", "analog"])
async def test_an_experiment_is_there_with_stop_while_windows_has_not_answered(
        windows, tmp_path: Path, pdk: Path, workflow: str) -> None:  # noqa: F811
    """For up to a minute the button did nothing: no experiment, no word and no Stop."""
    projects = ProjectService()
    runtime = late(FakeSpiceRuntime() if workflow == "analog" else FakeFlowRuntime())
    manager, _, _ = build(runtime, projects)
    project = (analog_project if workflow == "analog" else auto_floorplan_project)(
        tmp_path, projects)
    asked = request(project, workflow=workflow, parameters=[
        {"id": "analog.analysis.stop", "values": ["2m"]}] if workflow == "analog" else [
        {"id": "asic.tuning.FP_CORE_UTIL", "values": [35]}])
    record = await asyncio.wait_for(manager.create(project, asked), 3)
    await asyncio.sleep(0.1)
    assert manager.is_live(record.id) and record.status == "queued" and not runtime.calls
    assert record.notes[-1].waitsFor == "Windows to say whether Linux is there"
    windows.list = ["NanoMuck"]
    done = await settle(manager, project, record.id)
    assert done.status == "completed", [one.error for one in done.candidates]
    assert done.notes[-1].waitsFor is None  # the window says what the last note waits for
    tool = "ngspice" if workflow == "analog" else "librelane"
    assert done.environment["toolVersions"][tool].endswith("test")
    assert tool in [one.name for one in done.inputs.referenced]
    # Again after Windows has answered: the same record, made at once.
    after = await settle(manager, project, (await manager.create(project, asked)).id)
    assert after.environment == done.environment
    assert after.inputs.referenced == done.inputs.referenced


async def test_stop_ends_an_experiment_that_waits_for_windows(
        windows, tmp_path: Path, pdk: Path) -> None:  # noqa: F811
    projects, runtime = ProjectService(), late(FakeFlowRuntime())
    manager, _, _ = build(runtime, projects)
    project = auto_floorplan_project(tmp_path, projects)
    record = await asyncio.wait_for(manager.create(project, request(project)), 3)
    await asyncio.sleep(0.05)
    await manager.cancel(project, record.id)
    done = await asyncio.wait_for(settle(manager, project, record.id), 5)
    assert done.status == "cancelled" and not runtime.calls
    assert {one.status for one in done.candidates} == {"cancelled"}
    # No tool was asked, so the record names none. It can be exported and read again.
    assert done.environment == {} and manager.export(project, record.id)
    assert ExperimentRecord.model_validate(done.model_dump(mode="json")) == done


async def test_an_experiment_that_waited_for_nothing_says_what_is_missing(
        windows, tmp_path: Path, pdk: Path) -> None:  # noqa: F811
    projects, runtime = ProjectService(), late(FakeFlowRuntime(), there=False)
    manager, _, _ = build(runtime, projects)
    project = auto_floorplan_project(tmp_path, projects)
    record = await asyncio.wait_for(manager.create(project, request(project)), 3)
    windows.list = []
    done = await settle(manager, project, record.id)
    assert done.status == "completed_with_failures" and not runtime.calls
    assert {one.status for one in done.candidates} == {"failed"}
    missing = {one.error for one in done.candidates}
    assert len(missing) == 1 and "LibreLane" in missing.pop()
    # When Windows has answered, a missing tool is said before there is an experiment, as ever.
    with pytest.raises(ExperimentConflict, match="LibreLane"):
        await manager.create(project, request(project))
    # Once the tool is there, Retry asks again.
    runtime.tool_version = FakeFlowRuntime().tool_version
    await manager.retry(project, record.id, "c01")
    done = await settle(manager, project, record.id)
    assert next(one for one in done.candidates if one.id == "c01").status == "succeeded"
    assert done.environment["toolVersions"] == {"librelane": "LibreLane 2.test"}


async def test_a_waiting_experiment_names_what_it_waits_for(tmp_path: Path, pdk: Path) -> None:
    """It said "another run of this tool", folded away, while a build of another project ran."""
    projects = ProjectService()
    manager, flow_jobs, _ = build(FakeFlowRuntime(), projects)
    project = auto_floorplan_project(tmp_path, projects)

    def other(number: int) -> Job:
        return Job(id=f"asic-other{number}", kind="asic_flow", status="running",
                   projectRoot="/other", projectName="Stopwatch",
                   startedAt=datetime(2026, 12, 22, 14, number, tzinfo=UTC))

    flow_jobs._jobs["one"] = other(1)  # noqa: SLF001
    record = await manager.create(project, request(project))
    notes = lambda: [n for n in manager.get(project, record.id).notes if n.waitsFor]  # noqa: E731
    await until(lambda: len(notes()) == 1)
    assert notes()[0].waitsFor == "Stopwatch (ASIC build)"
    assert notes()[0].since == datetime(2026, 12, 22, 14, 1, tzinfo=UTC)
    assert notes()[0].message.startswith("Waits for Stopwatch (ASIC build).")
    await asyncio.sleep(0.05)
    assert len(notes()) == 1  # said once

    flow_jobs._jobs["two"] = flow_jobs._jobs.pop("one").model_copy(  # noqa: SLF001
        update={"id": "asic-other2"})
    await until(lambda: len(notes()) == 2)  # and again when it is another run
    flow_jobs._jobs.clear()  # noqa: SLF001
    assert (await settle(manager, project, record.id)).status == "completed"


async def test_cancel_running_and_queued_candidates(tmp_path: Path, pdk: Path) -> None:
    projects = ProjectService()
    runtime = FakeFlowRuntime(block=True)
    manager, flow_jobs, _ = build(runtime, projects)
    project = auto_floorplan_project(tmp_path, projects)
    record = await manager.create(project, request(project))
    await until(lambda: runtime.started.is_set())
    await manager.cancel(project, record.id)
    record = await settle(manager, project, record.id)

    assert record.status == "cancelled"
    assert [c.status for c in record.candidates] == ["cancelled"] * 4
    assert flow_jobs.get(record.candidates[0].jobId).status == "cancelled"
    assert all(c.jobId is None for c in record.candidates[1:])
    assert len(runtime.calls) == 1
    with pytest.raises(ExperimentConflict):
        await manager.resume(project, record.id)


async def test_restart_reconciles_interrupted_runs_without_rerunning(
    tmp_path: Path, pdk: Path
) -> None:
    projects = ProjectService()
    runtime = FakeFlowRuntime(block=True)
    manager, flow_jobs, _ = build(runtime, projects)
    project = auto_floorplan_project(tmp_path, projects)
    record = await manager.create(project, request(project))
    await until(lambda: runtime.started.is_set())
    running_job = record.candidates[0].jobId
    # Simulate the daemon process dying: its tasks stop without any cleanup.
    manager._tasks[record.id].cancel()  # noqa: SLF001
    flow_jobs._tasks[running_job].cancel()  # noqa: SLF001
    await asyncio.sleep(0.05)
    directory = Path(project.root) / ".wafersmith" / "experiments" / record.id
    assert (directory / "owner.json").exists()

    restarted_runtime = FakeFlowRuntime()
    restarted, restarted_flow, _ = build(restarted_runtime, projects)
    restarted_flow.load_history(project)
    [loaded] = restarted.load(project)
    assert loaded.status == "interrupted"
    assert loaded.candidates[0].status == "interrupted"
    assert loaded.candidates[0].evidence.processCompleted == "unknown"
    assert [c.status for c in loaded.candidates[1:]] == ["pending"] * 3
    assert "Nothing was rerun automatically" in loaded.notes[-1].message
    assert restarted_runtime.calls == []
    assert not (directory / "owner.json").exists()
    persisted = ExperimentRecord.model_validate_json(
        (directory / "experiment.json").read_text(encoding="utf-8")
    )
    assert persisted.status == "interrupted"

    await restarted.resume(project, loaded.id)
    final = await settle(restarted, project, loaded.id)
    assert [c.status for c in final.candidates] == ["interrupted", "succeeded", "succeeded",
                                                   "succeeded"]
    assert final.status == "interrupted"
    assert len(restarted_runtime.calls) == 3

    await restarted.retry(project, final.id, "baseline")
    final = await settle(restarted, project, final.id)
    assert final.status == "completed"
    assert [a.status for a in final.candidates[0].attempts] == ["interrupted", "succeeded"]


async def test_restart_adopts_a_finished_job_record(tmp_path: Path, pdk: Path) -> None:
    projects = ProjectService()
    manager, flow_jobs, _ = build(FakeFlowRuntime(), projects)
    project = auto_floorplan_project(tmp_path, projects)
    record = await settle(
        manager, project, (await manager.create(project, request(project))).id
    )
    path = Path(project.root) / ".wafersmith" / "experiments" / record.id / "experiment.json"
    stale = json.loads(path.read_text(encoding="utf-8"))
    stale["status"] = "running"
    stale["candidates"][-1]["status"] = "running"
    stale["candidates"][-1]["measurements"] = []
    path.write_text(json.dumps(stale), encoding="utf-8")

    restarted, _, _ = build(FakeFlowRuntime(), projects)
    [loaded] = restarted.load(project)
    assert loaded.candidates[-1].status == "succeeded"
    assert loaded.candidates[-1].measurements
    assert loaded.status == "completed"
    assert "adopted from persisted job records" in loaded.notes[-1].message


async def test_experiment_owned_by_another_live_process_is_read_only(
    tmp_path: Path, pdk: Path
) -> None:
    projects = ProjectService()
    manager, _, _ = build(FakeFlowRuntime(), projects)
    project = auto_floorplan_project(tmp_path, projects)
    record = await settle(
        manager, project, (await manager.create(project, request(project))).id
    )
    directory = Path(project.root) / ".wafersmith" / "experiments" / record.id
    stale = json.loads((directory / "experiment.json").read_text(encoding="utf-8"))
    stale["status"] = "running"
    stale["candidates"][-1]["status"] = "running"
    (directory / "experiment.json").write_text(json.dumps(stale), encoding="utf-8")
    (directory / "owner.json").write_text(
        json.dumps({"pid": os.getppid(), "token": "other-daemon"}), encoding="utf-8"
    )

    other, _, _ = build(FakeFlowRuntime(), projects)
    [loaded] = other.load(project)
    assert loaded.ownedElsewhere is True
    assert loaded.status == "running"
    assert loaded.view()["ownedElsewhere"] is True
    with pytest.raises(ExperimentConflict):
        await other.cancel(project, loaded.id)
    assert json.loads((directory / "experiment.json").read_text())["status"] == "running"


async def test_promotion_is_explicit_scoped_and_rejects_stale_state(
    tmp_path: Path, pdk: Path
) -> None:
    projects = ProjectService()
    busy = {"value": False}
    manager, _, _ = build(FakeFlowRuntime(fail_util=55), projects,
                          busy=lambda root: busy["value"])
    project = auto_floorplan_project(tmp_path, projects)
    record = await settle(
        manager, project, (await manager.create(project, request(project))).id
    )
    preview = manager.promotion_preview(project, record.id, "c01")
    assert preview["blockers"] == []
    assert preview["changes"] == [{"parameter": "asic.tuning.FP_CORE_UTIL",
                                   "label": "Core utilization", "unit": "%",
                                   "current": None, "proposed": 35}]
    assert "Only candidates whose run completed" in " ".join(
        manager.promotion_preview(project, record.id, "c03")["blockers"]
    )
    assert "already uses" in " ".join(
        manager.promotion_preview(project, record.id, "baseline")["blockers"]
    )

    def promotion(expected, confirm=True, candidate="c01"):
        return PromotionRequest(descriptorPath=project.descriptorPath, candidateId=candidate,
                                expectedDescriptor=expected, confirm=confirm)

    with pytest.raises(ExperimentError, match="explicit confirmation"):
        await manager.promote(project, record.id, promotion(project.descriptor, confirm=False))

    edited = json.loads(json.dumps(project.descriptor))
    edited["description"] = "Edited elsewhere"
    edited["asic"]["clock"]["periodNs"] = 12
    current = projects.save_settings(project.descriptorPath, project.descriptor, edited)
    with pytest.raises(ProjectError, match="changed on disk"):
        await manager.promote(current, record.id, promotion(project.descriptor))

    busy["value"] = True
    with pytest.raises(ExperimentConflict, match="active runs"):
        await manager.promote(current, record.id, promotion(current.descriptor))
    busy["value"] = False
    with pytest.raises(ExperimentConflict, match="Only candidates"):
        await manager.promote(current, record.id, promotion(current.descriptor, candidate="c03"))

    preview = manager.promotion_preview(current, record.id, "c01")
    assert preview["changedSections"] == ["asic", "description"]
    result = await manager.promote(current, record.id, promotion(current.descriptor))
    saved = projects.open(project.descriptorPath).descriptor
    assert saved["asic"]["tuning"] == {"FP_CORE_UTIL": 35}
    assert saved["description"] == "Edited elsewhere"
    assert saved["asic"]["clock"]["periodNs"] == 12
    assert saved["design"] == project.descriptor["design"]
    assert result["changes"][0]["proposed"] == 35
    assert "Promoted c01" in manager.get(current, record.id).notes[-1].message


async def test_export_writes_json_and_csv_with_provenance(tmp_path: Path, pdk: Path) -> None:
    projects = ProjectService()
    manager, _, _ = build(FakeFlowRuntime(fail_util=55), projects)
    project = auto_floorplan_project(tmp_path, projects)
    record = await settle(
        manager, project, (await manager.create(project, request(project))).id
    )
    exported = manager.export(project, record.id)
    root = Path(project.root)
    payload = json.loads((root / exported["directory"] / "experiment.json").read_text())
    assert payload["readyForTapeout"] is False
    assert "not a tapeout certificate" in payload["statement"]
    assert payload["experiment"]["inputs"]["combinedSha256"] == record.inputs.combinedSha256
    assert payload["limitations"]
    csv_path = root / exported["directory"] / "comparison.csv"
    assert csv_path.read_bytes().startswith(bytes([0xEF, 0xBB, 0xBF]))  # UTF-8 BOM
    rows = list(csv.DictReader(csv_path.open(encoding="utf-8-sig")))
    c01_wns = next(r for r in rows if r["candidate_id"] == "c01" and r["metric_id"] == "setup_wns")
    assert float(c01_wns["value"]) == pytest.approx(0.45)
    assert c01_wns["unit"] == "ns" and "timing__setup__ws" in c01_wns["origin"]
    # Baseline has no override, so the test double uses its default of 50 % (WNS 0.30 ns).
    assert float(c01_wns["delta_vs_baseline"]) == pytest.approx(0.15)
    power = next(r for r in rows if r["candidate_id"] == "c01" and r["metric_id"] == "power_total")
    assert power["value"] == "" and power["delta_vs_baseline"] == ""
    failed = [r for r in rows if r["candidate_id"] == "c03"]
    assert {r["status"] for r in failed} == {"failed"}
    assert all(r["value"] == "" for r in failed)
    for relative, digest in exported["files"].items():
        import hashlib

        assert hashlib.sha256((root / relative).read_bytes()).hexdigest() == digest


async def test_unsafe_manifest_input_paths_fail_the_candidate(tmp_path: Path, pdk: Path) -> None:
    projects = ProjectService()
    runtime = FakeFlowRuntime(block=True)
    manager, _, _ = build(runtime, projects)
    project = auto_floorplan_project(tmp_path, projects)
    record = await manager.create(project, request(project))
    await until(lambda: runtime.started.is_set())
    record.inputs.files["../escape.sv"] = "0" * 64
    runtime.gate.set()
    record = await settle(manager, project, record.id)
    assert record.candidates[0].status == "succeeded"
    assert all("unsafe" in c.error for c in record.candidates[1:])
    assert len(runtime.calls) == 1


async def test_analog_experiment_measures_configured_signals(tmp_path: Path) -> None:
    projects = ProjectService()
    runtime = FakeSpiceRuntime()
    manager, _, analog_jobs = build(runtime, projects)
    project = analog_project(tmp_path, projects)
    analog = {
        "descriptorPath": project.descriptorPath,
        "name": "Stop time",
        "workflow": "analog",
        "parameters": [{"id": "analog.analysis.stop", "values": ["2m", "5m"]}],
        "measurements": [{"name": "vout_final", "signal": "v(out)", "statistic": "final"}],
    }
    corner = manager.plan(project, ExperimentRequest.model_validate(
        {**analog, "parameters": [{"id": "analog.corner", "values": ["ss"]}]}
    ))
    assert any("sky130A" in error for error in corner["errors"])
    unexported = manager.plan(project, ExperimentRequest.model_validate(
        {**analog, "measurements": [{"name": "x", "signal": "v(mid)"}]}
    ))
    assert any("not exported" in error for error in unexported["errors"])

    record = await manager.create(project, ExperimentRequest.model_validate(analog))
    record = await settle(manager, project, record.id)
    assert record.status == "completed"
    assert record.inputs.mode == "verified-in-place"
    assert [call["stop"] for call in runtime.calls] == [0.03, 0.002, 0.005]
    values = {c.id: c.measurements[0].value for c in record.candidates}
    assert values["c01"] == pytest.approx(1 - math.exp(-2))
    assert values["baseline"] == pytest.approx(1 - math.exp(-30))
    measurement = record.candidates[1].measurements[0]
    assert measurement.unit == "V" and "column v(out)" in measurement.origin
    assert record.candidates[1].evidence.timing == "not_applicable"
    assert analog_jobs.get(record.candidates[1].jobId).experiment["candidateId"] == "c01"
    rows = manager.comparison_rows(record)
    delta = next(r for r in rows if r["candidate_id"] == "c01")["delta_vs_baseline"]
    assert delta == pytest.approx(math.exp(-30) - math.exp(-2))


async def test_a_limit_stays_active_for_every_point_of_a_sweep(tmp_path: Path) -> None:
    projects = ProjectService()
    manager, _, _ = build(FakeSpiceRuntime(), projects)
    project = analog_project(tmp_path, projects, [
        {"name": "Settled", "signal": "v(out)", "at": "5m", "minimum": 0.9}])
    record = await manager.create(project, ExperimentRequest.model_validate({
        "descriptorPath": project.descriptorPath, "name": "Stop", "workflow": "analog",
        "parameters": [{"id": "analog.analysis.stop", "values": ["2m", "6m"]}],
    }))
    record = await settle(manager, project, record.id)
    assert [c.status for c in record.candidates] == ["succeeded", "failed", "succeeded"]
    assert "Settled" in record.candidates[1].error


async def test_analog_inputs_changed_mid_experiment_are_not_run(tmp_path: Path) -> None:
    projects = ProjectService()
    runtime = FakeSpiceRuntime()
    manager, _, _ = build(runtime, projects)
    project = projects.create(str(tmp_path), "RC", "rc-transient")
    record = await manager.create(project, ExperimentRequest.model_validate({
        "descriptorPath": project.descriptorPath, "name": "Stop", "workflow": "analog",
        "parameters": [{"id": "analog.analysis.stop", "values": ["2m", "5m"]}],
    }))
    netlist = Path(project.root) / "analog" / "rc_lowpass.cir"
    netlist.write_text(netlist.read_text() + "* edited\n", encoding="utf-8")
    record = await settle(manager, project, record.id)
    assert all(c.status == "failed" and "Inputs changed" in c.error for c in record.candidates)
    assert runtime.calls == []


def test_experiment_routes_preview_without_running_tools(tmp_path: Path) -> None:
    from fastapi.testclient import TestClient
    from nanomuckd.app import app

    client = TestClient(app)
    projects = ProjectService()
    project = auto_floorplan_project(tmp_path, projects, "Routes")
    catalogue = client.get("/api/v1/experiments/catalogue",
                           params={"descriptorPath": project.descriptorPath})
    assert catalogue.status_code == 200
    assert [w["id"] for w in catalogue.json()["workflows"]] == ["asic", "analog", "mixed"]
    period = catalogue.json()["workflows"][0]["parameters"][-1]
    assert period["id"] == "asic.clock.periodNs" and period["inUse"] == period["baseline"] > 0

    body = {"descriptorPath": project.descriptorPath, "name": "Sweep", "workflow": "asic",
            "parameters": [{"id": "asic.tuning.PL_TARGET_DENSITY_PCT", "values": [40, 60]}]}
    preview = client.post("/api/v1/experiments/preview", json=body)
    assert preview.status_code == 200
    assert preview.json()["runCount"] == 3 and preview.json()["errors"] == []
    too_many = client.post("/api/v1/experiments/preview", json={**body, "maxRuns": 65})
    assert too_many.status_code == 422
    assert client.post("/api/v1/experiments/preview",
                       json={**body, "name": "../../etc"}).status_code == 422
    missing = client.get("/api/v1/experiments/exp-0000000000",
                         params={"descriptorPath": project.descriptorPath})
    assert missing.status_code == 404
    assert client.get("/api/v1/experiments",
                      params={"descriptorPath": project.descriptorPath}).json() == []
    promote = client.post("/api/v1/experiments/exp-0000000000/promote", json={
        "descriptorPath": project.descriptorPath, "candidateId": "c01",
        "expectedDescriptor": project.descriptor, "confirm": True,
    })
    assert promote.status_code == 404


def test_the_average_of_a_curve_is_weighted_with_time(tmp_path: Path) -> None:
    from nanomuckd.experiments.metrics import analog_measurements
    from nanomuckd.experiments.models import AnalogMeasurementSpec
    from nanomuckd.models import Job, JobArtifact

    (tmp_path / "waveforms.csv").write_text(
        "time,v(out)\n0,0\n1e-9,1\n1,0\n", encoding="utf-8")
    job = Job(id="spice-1", projectRoot=str(tmp_path), projectName="p", artifacts=[
        JobArtifact(name="waveforms.csv", path="waveforms.csv", mediaType="text/csv")])
    specs = [AnalogMeasurementSpec(name=name, signal="v(out)", statistic=name)
             for name in ("mean", "final", "maximum")]
    values = [item.value for item in analog_measurements(tmp_path, job, specs, "transient")]
    assert values == [pytest.approx(0.5), 0, 1]
