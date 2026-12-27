"""User-owned LibreLane variables, step inspection and partial debug runs.

The catalogue below is a trimmed copy of the shape produced by
runtime/linux/librelane-catalogue.py; runtimes are deterministic test doubles.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest
from nanomuckd.adapters.librelane import STAGES, LibreLaneAdapter
from nanomuckd.events import EventHub
from nanomuckd.flow_steps import list_steps
from nanomuckd.flows import FlowFailed
from nanomuckd.jobs import FlowJobManager
from nanomuckd.librelane_vars import (
    LibreLaneCatalogue,
    OverrideError,
    editable,
    parse_type,
    resolve_overrides,
)
from nanomuckd.models import Job
from nanomuckd.projects import ProjectService
from nanomuckd.runtime.base import ProcessResult, ToolAnswer
from test_flow_jobs import FakeLibreLaneRuntime

CATALOGUE = {"version": "3.0.14", "flows": {"Classic": {
    "steps": [{"id": "Yosys.Synthesis", "name": "Synthesis"},
              {"id": "OpenROAD.Floorplan", "name": "Floorplan"},
              {"id": "OpenROAD.STAMidPNR", "name": "STA mid-PnR"}],
    "variables": [
        {"name": "GRT_ADJUSTMENT", "type": "Decimal", "default": 0.3, "units": None},
        {"name": "RUN_KLAYOUT_DRC", "type": "bool", "default": True, "units": None},
        {"name": "MAX_FANOUT_CONSTRAINT", "type": "int", "default": None, "units": "cells"},
        {"name": "PDN_VPITCH", "type": "Decimal", "default": None, "units": "µm"},
        {"name": "FP_IO_MODE", "type": "Literal['matching', 'random_equidistant']",
         "default": "matching", "units": None},
        {"name": "EXTRA_LEFS", "type": "Optional[List[librelane.common.types.Path]]",
         "default": None, "units": None},
        {"name": "FP_PIN_ORDER_CFG", "type": "Optional[librelane.common.types.Path]",
         "default": None, "units": None},
        {"name": "CORE_AREA", "type": "Optional[Tuple[Decimal, Decimal, Decimal, Decimal]]",
         "default": None, "units": "µm"},
        {"name": "MACROS", "type": "Optional[Dict[str, Macro]]", "default": None,
         "units": None},
        {"name": "MANUAL_INSTANCES", "type": "Optional[Dict[str, Instance]]",
         "default": None, "units": None},
    ],
}}}


def test_type_parser_follows_librelane_type_strings() -> None:
    assert parse_type("Decimal") == ("decimal", ["Decimal"])
    assert parse_type("Literal['a', 'b']") == ("literal", ["a", "b"])
    assert parse_type("Optional[List[librelane.common.types.Path]]")[0] == "optional"
    assert editable("Optional[Tuple[Decimal, Decimal, Decimal, Decimal]]")
    assert not editable("Optional[Dict[str, Macro]]")
    assert editable("Union[NoneType, str, List[str]]")


def test_overrides_are_type_checked_and_owned_fields_rejected(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Vars", "counter")
    (Path(project.root) / "constraints").mkdir(exist_ok=True)
    (Path(project.root) / "constraints" / "pins.cfg").write_text("#N\nclk\n", encoding="utf-8")
    config, paths = resolve_overrides(
        {"GRT_ADJUSTMENT": "0.25", "RUN_KLAYOUT_DRC": False, "MAX_FANOUT_CONSTRAINT": 8.0,
         "FP_IO_MODE": "random_equidistant", "FP_PIN_ORDER_CFG": "constraints/pins.cfg",
         "CORE_AREA": [5, 5, 95, 95]},
        CATALOGUE, "Classic", projects, project.root,
    )
    assert config == {"GRT_ADJUSTMENT": 0.25, "RUN_KLAYOUT_DRC": False,
                      "MAX_FANOUT_CONSTRAINT": 8, "FP_IO_MODE": "random_equidistant",
                      "FP_PIN_ORDER_CFG": "dir::constraints/pins.cfg",
                      "CORE_AREA": [5, 5, 95, 95]}
    assert paths == ["constraints/pins.cfg"]

    cases = [
        ({"CLOCK_PERIOD": 5}, "owned by asic.clock.periodNs"),
        ({"FP_CORE_UTIL": 40}, "owned by asic.tuning.FP_CORE_UTIL"),
        ({"PAD_SOUTH": ["a"]}, "pad planner"),
        ({"NOT_A_VAR": 1}, "not a variable"),
        ({"lowercase": 1}, "not a LibreLane variable name"),
        ({"RUN_KLAYOUT_DRC": "yes"}, "true or false"),
        ({"MAX_FANOUT_CONSTRAINT": 2.5}, "integer"),
        ({"GRT_ADJUSTMENT": "lots"}, "number"),
        ({"FP_IO_MODE": "spiral"}, "one of"),
        ({"FP_PIN_ORDER_CFG": "../../etc/passwd"}, "project-relative"),
        ({"FP_PIN_ORDER_CFG": "missing.cfg"}, "not a file"),
        ({"CORE_AREA": [1, 2, 3]}, "exactly 4"),
        ({"MACROS": {}}, "owned by asic.macros"),
        ({"MANUAL_INSTANCES": {}}, "not editable"),
    ]
    for overrides, message in cases:
        with pytest.raises(OverrideError, match=message):
            resolve_overrides(overrides, CATALOGUE, "Classic", projects, project.root)
    with pytest.raises(OverrideError, match="catalogue is unavailable"):
        resolve_overrides({"GRT_ADJUSTMENT": 1}, None, "Classic", projects, project.root)
    assert resolve_overrides({}, None, "Classic", projects, project.root) == ({}, [])


class CatalogueRuntime(FakeLibreLaneRuntime):
    """Test double: answers the catalogue script, then behaves like LibreLane."""

    def __init__(self) -> None:
        self.catalogue_calls = 0
        self.commands: list[list[str]] = []

    async def run(self, command, cwd, on_output, cancel):
        self.commands.append(command)
        if command[:2] == ["bash", "-c"] and "librelane-catalogue" in command:
            self.catalogue_calls += 1
            output = cwd / command[5]
            output.write_text(json.dumps(CATALOGUE), encoding="utf-8")
            return await asyncio.sleep(0, result=type("R", (), {"returncode": 0,
                                                                "cancelled": False})())
        if command[0] == "librelane" and "--to" in command:
            tag = command[command.index("--run-tag") + 1]
            step = cwd / "runs" / tag / "06-yosys-synthesis"
            step.mkdir(parents=True)
            (step / "COMMANDS").write_text("yosys -y synth.py\n", encoding="utf-8")
            (step / "state_out.json").write_text("{}", encoding="utf-8")
            (step / "runtime.txt").write_text("00:00:01.500\n", encoding="utf-8")
            (step / "yosys-synthesis.log").write_text("ok\n", encoding="utf-8")
            (step / "reports").mkdir()
            (step / "reports" / "stat.rpt").write_text("cells 10\n", encoding="utf-8")
            await on_output("Running Yosys synthesis")
            from nanomuckd.runtime import ProcessResult

            return ProcessResult(returncode=0)
        return await super().run(command, cwd, on_output, cancel)


async def _finish(manager: FlowJobManager, job_id: str) -> Job:
    for _ in range(300):
        job = manager.get(job_id)
        if job and job.status not in {"queued", "running"}:
            return job
        await asyncio.sleep(0.01)
    raise AssertionError("flow did not finish")


@pytest.fixture
def pdk(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "pdks"
    (root / "sky130A" / "libs.tech" / "openlane").mkdir(parents=True)
    (root / "sky130A" / "libs.tech" / "openlane" / "config.tcl").touch()
    (root / "sky130A" / "libs.ref" / "sky130_fd_sc_hd").mkdir(parents=True)
    monkeypatch.setenv("NANOMUCK_PDK_ROOT", str(root))


async def test_overrides_reach_config_and_partial_run_is_not_a_build(
    tmp_path: Path, pdk: None
) -> None:
    projects = ProjectService()
    runtime = CatalogueRuntime()
    adapter = LibreLaneAdapter(runtime, projects, LibreLaneCatalogue(runtime, projects))
    manager = FlowJobManager(adapter, EventHub(), projects, STAGES)
    project = projects.create(str(tmp_path), "Partial", "counter")
    project.descriptor["asic"]["overrides"] = {"GRT_ADJUSTMENT": 0.2, "RUN_KLAYOUT_DRC": False}

    created = await manager.create(project, options={"toStep": "Yosys.Synthesis"})
    job = await _finish(manager, created.id)
    assert job.status == "succeeded"
    assert job.stage == "partial"
    assert job.progress < 1
    assert not any(a.name.endswith(".gds") for a in job.artifacts)
    assert any(stage.status == "idle" for stage in job.stages)
    assert "Stopped after Yosys.Synthesis" in "\n".join(job.logs)
    command = job.commands[0]
    assert command[command.index("--to") + 1] == "Yosys.Synthesis"
    config = json.loads((Path(project.root) / job.generatedConfig).read_text(encoding="utf-8"))
    assert config["GRT_ADJUSTMENT"] == 0.2 and config["RUN_KLAYOUT_DRC"] is False
    assert runtime.catalogue_calls == 1

    steps = list_steps(job, CATALOGUE["flows"]["Classic"]["steps"])
    [step] = steps["steps"]
    assert step["id"] == "Yosys.Synthesis"
    assert step["status"] == "completed"
    assert step["runtime"] == "00:00:01.500"
    assert step["commands"].startswith("yosys")
    assert {f["name"] for f in step["files"]} >= {"COMMANDS", "reports/stat.rpt"}

    project.descriptor["asic"]["overrides"] = {"CLOCK_PERIOD": 3}
    rejected = await manager.create(project)
    failed = await _finish(manager, rejected.id)
    assert failed.status == "failed"
    assert failed.errorDetails.category == "configuration"
    assert "owned by asic.clock.periodNs" in failed.error


def test_failed_step_status_and_unknown_dirs(tmp_path: Path) -> None:
    job = Job(id="asic-abc", kind="asic_flow", projectRoot=str(tmp_path), projectName="x",
              status="failed")
    run = tmp_path / ".wafersmith" / "runs" / "asic-abc" / "design" / "runs" / "asic-abc"
    for name, done in (("01-verilator-lint", True), ("13-openroad-floorplan", True),
                       ("31-openroad-stamidpnr", True), ("36-openroad-stamidpnr-1", False)):
        (run / name).mkdir(parents=True)
        if done:
            (run / name / "state_out.json").write_text("{}", encoding="utf-8")
    (run / "notes").mkdir()
    (run / "flow.log").write_text("log\n", encoding="utf-8")
    result = list_steps(job, CATALOGUE["flows"]["Classic"]["steps"])
    assert [s["slug"] for s in result["steps"]] == [
        "verilator-lint", "openroad-floorplan", "openroad-stamidpnr", "openroad-stamidpnr-1"]
    assert [s["status"] for s in result["steps"]] == ["completed"] * 3 + ["failed"]
    assert result["steps"][3]["id"] == "OpenROAD.STAMidPNR"
    assert result["steps"][0]["id"] is None
    assert result["flowFiles"][0]["name"] == "flow.log"


def test_job_directory_files_are_served_but_contained(tmp_path: Path) -> None:
    from fastapi.testclient import TestClient
    from nanomuckd import app as app_module

    job = Job(id="asic-cont0001", kind="asic_flow", projectRoot=str(tmp_path.resolve()),
              projectName="x", status="failed")
    run = tmp_path / ".wafersmith" / "runs" / job.id / "design" / "runs" / job.id / "06-x"
    run.mkdir(parents=True)
    (run / "COMMANDS").write_bytes(b"yosys\n")
    (tmp_path / "secret.txt").write_text("no", encoding="utf-8")
    other = tmp_path / ".wafersmith" / "runs" / "asic-other"
    other.mkdir(parents=True)
    (other / "job.json").write_text("{}", encoding="utf-8")
    app_module.flow_jobs._jobs[job.id] = job  # noqa: SLF001
    try:
        client = TestClient(app_module.app)
        base = f"/api/v1/jobs/{job.id}/artifacts/"
        ok = client.get(base + f".wafersmith/runs/{job.id}/design/runs/{job.id}/06-x/COMMANDS")
        assert ok.status_code == 200 and ok.text == "yosys\n"
        assert client.get(base + "secret.txt").status_code == 404
        assert client.get(base + ".wafersmith/runs/asic-other/job.json").status_code == 404
        escape = client.get(base + f".wafersmith/runs/{job.id}/../asic-other/job.json")
        assert escape.status_code in {400, 404}
        steps = client.get(f"/api/v1/jobs/{job.id}/steps").json()
        assert steps["steps"][0]["commands"] == "yosys\n"
        assert "librelane.steps eject" in steps["steps"][0]["debug"]["eject"]
    finally:
        app_module.flow_jobs._jobs.pop(job.id, None)  # noqa: SLF001


def test_partial_flow_requires_catalogue_for_overrides(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "NoCat", "counter")
    project.descriptor["asic"]["overrides"] = {"GRT_ADJUSTMENT": 0.2}
    adapter = LibreLaneAdapter(CatalogueRuntime(), projects)
    with pytest.raises(FlowFailed, match="catalogue is unavailable"):
        adapter.input_files(project)


# Word for word from LibreLane 3.0.14.
WRONG = {
    "RUN_POST_GRT_DESIGN_REPAIR": "Enables resizer design repair after global placement using the "
    "OpenROAD.RepairDesignPostGPL step. This is experimental and may result in hangs and/or "
    "extended run times.",
    "MAX_FANOUT_CONSTRAINT": "The max load that the output ports can drive to be used as a "
    "constraint on Synthesis and CTS.",
    **{f"{at}DESIGN_REPAIR_MAX_WIRE_LENGTH": "Specifies the maximum wire length cap used by "
       f"resizer to insert buffers during {kind}design repair. If set to 0, no buffers will be "
       "inserted." for at, kind in (("", ""), ("GRT_", "post-grt "))}}
RIGHT = "Enables resizer timing optimizations after global routing using the step."


def test_a_wrong_text_of_librelane_is_corrected_wherever_it_is_shown() -> None:
    """The switch of the repair for slow wires said "after global placement", and the limit of
    inputs spoke of output ports: both are fields that a finding sends a person to."""
    class Reads(FakeLibreLaneRuntime):
        async def run(self, command, cwd, on_output, cancel):
            variables = [{"name": name, "type": "bool", "default": False, "units": "cells",
                          "pdk": False, "steps": [], "description": text} for name, text in
                         (*WRONG.items(), ("RUN_POST_GRT_RESIZER_TIMING", RIGHT))]
            (Path(cwd) / "librelane-catalogue.json").write_text(json.dumps(
                {"version": "3.0.14", "flows": {flow: {"steps": [], "variables": variables}
                                                for flow in ("Classic", "Chip")}}), "utf-8")
            return ProcessResult(0)

    found = asyncio.run(LibreLaneCatalogue(Reads(), ProjectService()).get("any"))
    assert found is not None
    for flow in found["flows"].values():
        said = {one["name"]: one["description"] for one in flow["variables"]}
        # A row of Key parameters shows the first sentence only.
        first = {name: text.split(". ")[0] for name, text in said.items()}
        assert "repair for slow wires after routing" in first["RUN_POST_GRT_DESIGN_REPAIR"]
        assert "placement" not in said["RUN_POST_GRT_DESIGN_REPAIR"]
        assert "experimental" in said["RUN_POST_GRT_DESIGN_REPAIR"]    # the warning stays
        assert "how many inputs one signal may drive" in first["MAX_FANOUT_CONSTRAINT"].lower()
        assert "output ports" not in said["MAX_FANOUT_CONSTRAINT"]
        for name in ("DESIGN_REPAIR_MAX_WIRE_LENGTH", "GRT_DESIGN_REPAIR_MAX_WIRE_LENGTH"):
            assert "0 for no limit" in first[name] and "no buffers" not in said[name]
        assert said["RUN_POST_GRT_RESIZER_TIMING"] == RIGHT
        units = {one["name"]: one["units"] for one in flow["variables"]}
        assert units["MAX_FANOUT_CONSTRAINT"] is None    # it counts inputs, not cells


def test_a_refused_runtime_answers_the_catalogue_with_409_and_why(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from fastapi.testclient import TestClient
    from nanomuckd import app as app_module
    from nanomuckd.runtime import RuntimeUnavailable

    async def answer_of(_executable: str) -> ToolAnswer:
        return ToolAnswer("ready", "3.0.0-refused")

    async def refused(*_args, **_kwargs):
        raise RuntimeUnavailable("This stand-in runs no tool.")

    catalogue = app_module.librelane_catalogue
    monkeypatch.setattr(catalogue, "_cache", {})
    monkeypatch.setattr(catalogue.runtime, "tool_answer", answer_of)
    monkeypatch.setattr(catalogue.runtime, "run", refused)
    client = TestClient(app_module.app, raise_server_exceptions=False)
    created = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Counter", "template": "counter"})
    assert created.status_code == 201, created.text
    answer = client.get("/api/v1/flows/librelane/catalogue",
                        params={"descriptorPath": created.json()["descriptorPath"]})
    assert answer.status_code == 409, answer.text
    assert answer.json()["detail"] == (
        "Could not read the LibreLane catalogue: This stand-in runs no tool.")


def test_a_missing_librelane_is_said_in_twelve_words(tmp_path: Path) -> None:
    class NoLibreLane(FakeLibreLaneRuntime):
        async def tool_version(self, executable: str) -> str | None:
            return None

    adapter = LibreLaneAdapter(NoLibreLane(), ProjectService())
    status = asyncio.run(adapter.probe("sky130A", "sky130_fd_sc_hd"))
    assert not status.available and status.detail.startswith("LibreLane was not found.")
    assert len(status.detail.split()) <= 12, status.detail
    assert "Setup and health" in status.detail
