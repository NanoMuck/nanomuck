from __future__ import annotations

import asyncio
import json
import shutil
from collections.abc import Awaitable, Callable
from pathlib import Path

import pytest
from librelane_evidence import write_build_evidence
from nanomuckd.adapters.librelane import STAGES, LibreLaneAdapter, too_full
from nanomuckd.design_hierarchy import wrong_clock
from nanomuckd.events import EventHub
from nanomuckd.flows import FlowRegistry
from nanomuckd.jobs import FlowJobManager
from nanomuckd.models import RuntimeStatus
from nanomuckd.pipeline import read_steps
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime import ProcessResult, Runtime, RuntimeUnavailable


class FakeLibreLaneRuntime(Runtime):
    def status(self) -> RuntimeStatus:
        return RuntimeStatus(type="linux", status="available", detail="Test runtime")

    async def tool_version(self, executable: str) -> str | None:
        return "LibreLane 2.test" if executable == "librelane" else None

    async def run(
        self,
        command: list[str],
        cwd: Path,
        on_output: Callable[[str], Awaitable[None]],
        cancel: asyncio.Event,
    ) -> ProcessResult:
        if command[0] == "klayout":
            output_argument = next(
                value.removeprefix("output=") for value in command if value.startswith("output=")
            )
            output = cwd / output_argument
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_bytes(b"PNG")
            return ProcessResult(returncode=0)
        if command[0] == "yosys":
            return ProcessResult(returncode=1)  # structural CDC check: tool unavailable here
        assert command[:3] == ["librelane", "--flow", "Classic"]
        tag = command[command.index("--run-tag") + 1]
        output = cwd / "runs" / tag
        (output / "final" / "gds").mkdir(parents=True)
        (output / "final" / "gds" / "counter.gds").write_bytes(b"GDS")
        (output / "final" / "metrics.json").write_text(
            json.dumps(
                {
                    "timing__setup__ws": -0.12,
                    # Met at the checked typical corner; only the slow corner fails.
                    "timing__setup__ws__corner:nom_tt_025C_1v80": 0.4,
                    "timing__setup__ws__corner:nom_ss_100C_1v60": -0.12,
                    "timing__setup__tns": -1.3,
                    "design__instance__area": 42.5,
                    "design__instance__count": 18,
                    "route__drc_errors": 0,
                }
            ),
            encoding="utf-8",
        )
        write_build_evidence(output)
        (output / "resolved.json").write_text("{}\n", encoding="utf-8")
        for line in ("Running Yosys synthesis", "Floorplan", "Placement", "Routing", "DRC"):
            await on_output(line)
        return ProcessResult(returncode=0, cancelled=cancel.is_set())


async def test_librelane_flow_is_reproducible_and_requires_real_gds(
    tmp_path: Path, monkeypatch
) -> None:
    pdk_root = tmp_path / "pdks"
    (pdk_root / "sky130A" / "libs.tech" / "openlane").mkdir(parents=True)
    (pdk_root / "sky130A" / "libs.tech" / "openlane" / "config.tcl").touch()
    (pdk_root / "sky130A" / "libs.ref" / "sky130_fd_sc_hd").mkdir(parents=True)
    monkeypatch.setenv("NANOMUCK_PDK_ROOT", str(pdk_root))

    projects = ProjectService()
    project = projects.create(str(tmp_path), "CounterFlow", "counter")
    project.descriptor["asic"]["tuning"] = {
        "FP_CORE_UTIL": 40, "PL_TARGET_DENSITY_PCT": 55, "SYNTH_STRATEGY": "DELAY 2"
    }
    events = EventHub()
    adapter = LibreLaneAdapter(FakeLibreLaneRuntime(), projects)
    manager = FlowJobManager(adapter, events, projects, STAGES)

    registry = FlowRegistry()
    registry.register(adapter)
    assert registry.get("librelane") is adapter

    created = await manager.create(project)
    for _ in range(200):
        current = manager.get(created.id)
        assert current is not None
        if current.status not in {"queued", "running"}:
            break
        await asyncio.sleep(0.01)
    else:
        raise AssertionError("ASIC flow job did not finish")

    assert current.status == "succeeded"
    assert current.progress == 1
    assert all(stage.status == "success" for stage in current.stages)
    assert current.metrics is not None
    assert current.metrics.wns == -0.12
    assert current.metrics.cellCount == 18
    assert {artifact.name for artifact in current.artifacts} >= {
        "config.json",
        "counter.gds",
        "layout-preview.png",
        "metrics.json",
        "resolved.json",
    }

    assert current.generatedConfig is not None
    config = json.loads((Path(project.root) / current.generatedConfig).read_text(encoding="utf-8"))
    assert config["meta"] == {"version": 2, "flow": "Classic"}
    assert config["VERILOG_FILES"] == ["dir::src/counter.sv"]
    assert config["PDK"] == "sky130A"
    assert config["FP_CORE_UTIL"] == 40
    assert config["PL_TARGET_DENSITY_PCT"] == 55
    assert config["SYNTH_STRATEGY"] == "DELAY 2"
    assert config["FP_SIZING"] == "absolute"
    assert config["DIE_AREA"] == [0, 0, 100, 100]
    assert "--manual-pdk" in current.commands[0]
    assert current.commands[0][-1] == "config.json"
    assert current.buildEvidence is not None and current.buildEvidence.accepted
    setup = next(check for check in current.buildEvidence.checks if check.id == "setup")
    assert setup.status == "review"  # met at the checked tt corner, ss reported


async def test_without_a_size_librelane_makes_the_chip_as_large_as_it_needs(
        tmp_path: Path, monkeypatch) -> None:
    """The size of the chip is optional. Without it the configuration names none: with a mode or
    an area in it LibreLane would no longer take the use of the core that the person has set."""
    pdk_root = tmp_path / "pdks"
    (pdk_root / "sky130A" / "libs.tech" / "openlane").mkdir(parents=True)
    (pdk_root / "sky130A" / "libs.tech" / "openlane" / "config.tcl").touch()
    (pdk_root / "sky130A" / "libs.ref" / "sky130_fd_sc_hd").mkdir(parents=True)
    monkeypatch.setenv("NANOMUCK_PDK_ROOT", str(pdk_root))
    projects = ProjectService()
    project = projects.create(str(tmp_path), "NoSize", "counter")
    settings = json.loads(json.dumps(project.descriptor))
    del settings["asic"]["dieArea"]
    settings["asic"]["tuning"] = {"FP_CORE_UTIL": 40}
    project = projects.save_settings(project.descriptorPath, project.descriptor, settings)
    manager = FlowJobManager(
        LibreLaneAdapter(FakeLibreLaneRuntime(), projects), EventHub(), projects, STAGES)
    done = await manager.wait((await manager.create(project)).id)
    assert done.status == "succeeded", done.error
    config = json.loads((Path(project.root) / done.generatedConfig).read_text(encoding="utf-8"))
    assert not {"FP_SIZING", "DIE_AREA"} & set(config)
    assert config["FP_CORE_UTIL"] == 40 and config["CLOCK_PERIOD"]


class SkippedLvsRuntime(FakeLibreLaneRuntime):
    """LibreLane exits 0 although the user disabled LVS (RUN_LVS=false)."""

    async def run(self, command, cwd, on_output, cancel):
        result = await super().run(command, cwd, on_output, cancel)
        if command[0] == "librelane":
            output = cwd / "runs" / command[command.index("--run-tag") + 1]
            write_build_evidence(output, omit=("design__lvs_error__count",))
        return result


async def test_a_flow_that_skipped_a_check_is_not_accepted(tmp_path: Path, monkeypatch) -> None:
    pdk_root = tmp_path / "pdks"
    (pdk_root / "sky130A" / "libs.tech" / "openlane").mkdir(parents=True)
    (pdk_root / "sky130A" / "libs.tech" / "openlane" / "config.tcl").touch()
    (pdk_root / "sky130A" / "libs.ref" / "sky130_fd_sc_hd").mkdir(parents=True)
    monkeypatch.setenv("NANOMUCK_PDK_ROOT", str(pdk_root))
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Skipped", "counter")
    manager = FlowJobManager(
        LibreLaneAdapter(SkippedLvsRuntime(), projects), EventHub(), projects, STAGES)
    created = await manager.create(project)
    for _ in range(200):
        current = manager.get(created.id)
        if current.status not in {"queued", "running"}:
            break
        await asyncio.sleep(0.01)
    assert current.status == "failed"
    assert current.errorDetails.category == "evidence"
    assert "LVS missing" in current.error
    assert current.buildEvidence is not None and not current.buildEvidence.accepted
    # The GDS and evidence stay inspectable; the record persists with the job.
    assert any(artifact.name == "counter.gds" for artifact in current.artifacts)
    record = next(Path(project.root).glob(
        ".wafersmith/runs/*/design/runs/*/wafersmith-build-evidence.json"))
    assert json.loads(record.read_text(encoding="utf-8"))["accepted"] is False


async def test_job_record_is_saved_before_completion_is_announced(tmp_path: Path) -> None:
    """Listeners (the chip guide, the IDE) read job.json when they hear job.completed."""

    class InstantAdapter:
        id = "instant"

        async def probe(self, pdk: str, scl: str):
            from nanomuckd.models import FlowAdapterStatus

            return FlowAdapterStatus(id="instant", name="Instant", available=True,
                                     toolAvailable=True, pdkAvailable=True, version="test",
                                     detail="", pdk=pdk, scl=scl, pdkRoot="/pdk")

        async def run(self, job, project, cancel, on_stage, on_log) -> None:
            await on_log("done")

    projects = ProjectService()
    project = projects.create(str(tmp_path), "Counter", "counter")
    events = EventHub()
    queue = events.subscribe()
    manager = FlowJobManager(InstantAdapter(), events, projects, STAGES)  # type: ignore[arg-type]
    job = await manager.create(project)
    record = Path(project.root) / ".wafersmith" / "runs" / job.id / "job.json"
    seen: dict[str, str] = {}
    while "job.completed" not in seen:
        event = await asyncio.wait_for(queue.get(), timeout=10)
        if event.type in {"job.completed", "job.updated"}:
            seen[event.type] = json.loads(record.read_text(encoding="utf-8"))["status"]
    assert seen["job.completed"] == "succeeded"


def test_every_log_step_maps_to_a_stage_the_job_declares() -> None:
    """A real Counter build once ran every LibreLane step and then failed with
    'coroutine raised StopIteration': the last report step was mapped to a stage id
    ("gdsii") that the job's stage list ("gds") does not contain."""
    declared = {stage_id for stage_id, _ in STAGES}
    mapped = {stage for _, stage in LibreLaneAdapter.STEP_STAGES if stage is not None}
    assert mapped <= declared, sorted(mapped - declared)
    # Lines as LibreLane 3.0.14 prints them (rich console, step.py:1138).
    expected = {
        "[03:06:59] VERBOSE  Running 'Yosys.Synthesis' at    step.py:1138": "synthesis",
        "[03:07:10] VERBOSE  Running 'OpenROAD.Floorplan' at step.py:1138": "floorplan",
        "[16:30:11] VERBOSE  Running 'Odb.CheckMacroAntennaProperties' at step.py:1127":
            "floorplan",
        "[16:30:11] VERBOSE  Running 'Odb.ManualMacroPlacement' at step.py:1127": "floorplan",
        "[16:30:13] VERBOSE  Running 'OpenROAD.GlobalPlacement' at step.py:1127": "placement",
        "[16:31:35] VERBOSE  Running 'OpenROAD.CheckAntennas' at step.py:1127": "routing",
        "[03:07:20] VERBOSE  Running 'OpenROAD.DetailedRouting' at step.py:1138": "routing",
        "[03:07:30] VERBOSE  Running 'OpenROAD.STAPostPNR' at step.py:1138": "sta",
        "[03:07:40] VERBOSE  Running 'Magic.DRC' at step.py:1138": "drc_lvs",
        "[03:07:44] VERBOSE  Running 'Netgen.LVS' at step.py:1138": "drc_lvs",
        "[03:07:50] VERBOSE  Running 'Misc.ReportManufacturability' at step.py:1138": "gds",
    }
    for line, stage in expected.items():
        assert LibreLaneAdapter._stage_from_line(line) == stage, line  # noqa: SLF001


async def test_an_undeclared_stage_report_is_ignored_not_fatal(tmp_path: Path) -> None:
    class ChattyAdapter:
        id = "chatty"

        async def probe(self, pdk: str, scl: str):
            from nanomuckd.models import FlowAdapterStatus

            return FlowAdapterStatus(id="chatty", name="Chatty", available=True,
                                     toolAvailable=True, pdkAvailable=True, version="test",
                                     detail="", pdk=pdk, scl=scl, pdkRoot="/pdk")

        async def run(self, job, project, cancel, on_stage, on_log) -> None:
            await on_stage("not-a-stage", "adapter bug")
            await on_stage("synthesis", "real stage")

    projects = ProjectService()
    project = projects.create(str(tmp_path), "Counter", "counter")
    manager = FlowJobManager(ChattyAdapter(), EventHub(), projects, STAGES)  # type: ignore[arg-type]
    job = await manager.create(project)
    for _ in range(100):
        current = manager.get(job.id)
        if current.status not in {"queued", "running"}:
            break
        await asyncio.sleep(0.05)
    assert current.status == "succeeded", current.error


def _failed_placement(run: Path, error: str, used: str = "") -> Path:
    step = run / "28-openroad-globalplacement"
    step.mkdir(parents=True)
    (run / "error.log").write_text(error + "\n", encoding="utf-8")
    (step / "openroad-globalplacement.log").write_text(used + "\n", encoding="utf-8")
    return run


def test_a_design_too_big_for_its_tile_is_said_in_plain_words(tmp_path: Path) -> None:
    """Lines from real runs of LibreLane 3.0.14 (SKY130) and 3.1.0rc1 (IHP)."""
    over = _failed_placement(tmp_path / "over", "[GPL-0301] Utilization 159.776 % exceeds 100%.")
    assert too_full(over, "2x2") == (
        "The design does not fit in its 2x2 tile: its cells need about 160 % of the room. "
        "Choose a larger tile, or make the design smaller.")
    tight = _failed_placement(tmp_path / "tight", "[DPL-0036] Detailed placement failed.",
                              "[INFO GPL-0019] Utilization:                    95.947 %")
    assert "too full for its 1x1 tile" in (too_full(tight, "1x1") or "")
    assert "about 96 % of the room. Give it more area" in (too_full(tight, None) or "")


@pytest.mark.parametrize(("error", "used"), [
    ("[DPL-0036] Detailed placement failed.", "[INFO GPL-0019] Utilization:     41.000 %"),
    ("[DPL-0036] Detailed placement failed.", ""),
    ("[GRT-0118] Routing congestion too high.", "[INFO GPL-0019] Utilization:     95.947 %"),
])
def test_other_failures_are_not_called_too_full(tmp_path: Path, error: str, used: str) -> None:
    assert too_full(_failed_placement(tmp_path / "run", error, used), "1x1") is None


def test_too_full_needs_an_error_log(tmp_path: Path) -> None:
    assert too_full(tmp_path, "1x1") is None


def sky130(tmp_path: Path, monkeypatch) -> None:
    pdk_root = tmp_path / "pdks"
    (pdk_root / "sky130A" / "libs.tech" / "openlane").mkdir(parents=True)
    (pdk_root / "sky130A" / "libs.tech" / "openlane" / "config.tcl").touch()
    (pdk_root / "sky130A" / "libs.ref" / "sky130_fd_sc_hd").mkdir(parents=True)
    monkeypatch.setenv("NANOMUCK_PDK_ROOT", str(pdk_root))


class StoppedRuntime(FakeLibreLaneRuntime):
    """LibreLane stops in a step with these logs and leaves no result."""

    logs = {"yosys-jsonheader.log": "Parsing\nsrc/counter.sv:4: ERROR: Can not open file "
                                    "`level.mem` for \\$readmemh.\n"}

    async def run(self, command, cwd, on_output, cancel):
        if command[0] != "librelane":
            return await super().run(command, cwd, on_output, cancel)
        run = cwd / "runs" / command[command.index("--run-tag") + 1]
        (run / "01-verilator-lint").mkdir(parents=True)
        (run / "01-verilator-lint" / "state_out.json").write_text("{}")
        (run / "05-yosys-jsonheader").mkdir()
        for name, text in self.logs.items():
            log = run / "05-yosys-jsonheader" / name
            log.parent.mkdir(exist_ok=True)
            log.write_text(text, encoding="utf-8")
        return ProcessResult(returncode=2)


async def failed_build(tmp_path: Path, monkeypatch, runtime: Runtime, **asic):
    sky130(tmp_path, monkeypatch)
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Stopped", "counter")
    project.descriptor["asic"].update(asic)
    manager = FlowJobManager(LibreLaneAdapter(runtime, projects), EventHub(), projects, STAGES)
    job = await manager.wait((await manager.create(project)).id)
    return job, project, manager


async def test_a_failed_step_says_its_error_line(tmp_path: Path, monkeypatch) -> None:
    job, _project, _manager = await failed_build(tmp_path, monkeypatch, StoppedRuntime())
    assert job.status == "failed"
    assert job.error == ("src/counter.sv, line 4: The data file level.mem was not found. "
                         "(LibreLane exited with code 2)")
    assert (job.errorDetails.file, job.errorDetails.line) == ("src/counter.sv", 4)
    assert job.errorDetails.hint == "Add it in Project settings, RTL inputs, dependencies."


async def test_a_failed_step_without_an_error_line_keeps_the_exit_code(
        tmp_path: Path, monkeypatch) -> None:
    runtime = StoppedRuntime()
    runtime.logs = {"yosys-jsonheader.log": "Parsing\n"}
    job, _project, _manager = await failed_build(tmp_path, monkeypatch, runtime)
    assert job.error == "LibreLane exited with code 2" and job.errorDetails.file is None


async def test_a_gate_of_another_process_in_the_timing_file_is_the_reason(
        tmp_path: Path, monkeypatch) -> None:
    """The timing tool runs once for each corner and writes its error one folder deeper."""
    from nanomuckd.overview import overview

    sky130(tmp_path, monkeypatch)
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Stopped", "counter")
    sdc = Path(project.root) / "constraints" / "counter.sdc"
    sdc.parent.mkdir(exist_ok=True)
    sdc.write_text("create_clock -period 10 [get_ports clk]\n"
                   "set_driving_cell -lib_cell sg13cmos5l_buf_4 -pin X [all_inputs]\n")
    project.descriptor["asic"]["sdc"] = "constraints/counter.sdc"
    runtime = StoppedRuntime()
    runtime.logs = {f"{corner}/sta.log": "+ read_sdc counter.sdc\nError 453: counter.sdc line 2, "
                    "'sg13cmos5l_buf_4' not found.\n" for corner in ("nom_fast", "nom_slow")}
    manager = FlowJobManager(LibreLaneAdapter(runtime, projects), EventHub(), projects, STAGES)
    job = await manager.wait((await manager.create(project)).id)
    why = ("The timing file names the gate sg13cmos5l_buf_4, and the process of this chip has no "
           "such gate.")
    assert why in job.error and "(LibreLane exited with code 2)" in job.error
    assert (job.errorDetails.file, job.errorDetails.line) == ("constraints/counter.sdc", 2)
    seen = overview(project, projects)["problems"]
    problem = next(item for item in seen if item.get("job") == job.id)
    assert why in problem["message"] and "Create timing constraints" in problem["hint"]


async def test_a_chip_that_is_too_small_leads_to_its_size(tmp_path: Path, monkeypatch) -> None:
    from nanomuckd.overview import overview

    runtime = StoppedRuntime()
    runtime.logs = {"openroad-generatepdn.log": "[ERROR PDN-0185] Insufficient width (15.18 um) to "
                    "add straps on layer met4 in grid \"stdcell_grid\" with total strap width 4.9 "
                    "um and offset 16.3 um.\n"}
    monkeypatch.setattr("nanomuckd.chip_size.gates_of", lambda _run: 1129.0)
    job, project, manager = await failed_build(tmp_path, monkeypatch, runtime,
                                               dieArea=[0, 0, 40, 40])
    assert job.error.startswith("The chip area is too small for the power lines.")
    assert job.errorDetails.action == "settings.asic"
    assert job.errorDetails.hint == (
        "Give the chip more area: Size of the chip, under Digital ASIC build in Project settings, "
        "width and height. 100 x 100 µm is enough for the gates of this design.")
    seen = overview(project, manager.projects)["problems"]
    problem = next(item for item in seen if item.get("job") == job.id)
    assert problem["action"] == "settings.asic" and "100 x 100 µm" in problem["hint"]


async def test_a_clock_that_is_no_pin_is_refused_before_the_build(tmp_path: Path, monkeypatch
                                                                  ) -> None:
    sky130(tmp_path, monkeypatch)
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Clock", "counter")
    manager = FlowJobManager(LibreLaneAdapter(StoppedRuntime(), projects), EventHub(), projects,
                             STAGES)
    asic = project.descriptor["asic"]
    asic.pop("sdc", None)
    asic["clock"]["port"] = "clock"
    with pytest.raises(ProjectError, match="is called clock, but counter has no pin .* inputs are"):
        await manager.create(project)
    # A timing file can make the clock itself, and a design without registers has none.
    asic["sdc"] = "constraints/counter.sdc"
    assert wrong_clock(project, projects) is None
    del asic["sdc"]
    source = Path(project.root) / project.descriptor["design"]["sources"][0]
    source.write_text("module counter (input a, output b); assign b = ~a; endmodule\n",
                      encoding="utf-8")
    assert wrong_clock(project, projects) is None


class FaultyRuntime(FakeLibreLaneRuntime):
    """LibreLane counts faults, goes on to the end and then ends with code 2."""

    numbers = {"timing__hold__ws": -2.4, "timing__hold__ws__corner:nom_tt_025C_1v80": -2.4,
               "timing__setup__ws": 1.0, "timing__setup__ws__corner:nom_tt_025C_1v80": 1.0,
               "design__max_slew_violation__count": 1745}

    async def run(self, command, cwd, on_output, cancel):
        if command[0] != "librelane":
            return await super().run(command, cwd, on_output, cancel)
        run = cwd / "runs" / command[command.index("--run-tag") + 1]
        write_build_evidence(run, **self.numbers)
        (run / "final" / "gds").mkdir()
        (run / "final" / "gds" / "counter.gds").write_bytes(b"GDS")
        (run / "resolved.json").write_text("{}", encoding="utf-8")
        checker = run / "72-checker-holdviolations"
        checker.mkdir()
        (checker / "config.json").write_text("{}", encoding="utf-8")
        return ProcessResult(returncode=2)


async def test_a_failed_build_keeps_all_its_checks(tmp_path: Path, monkeypatch) -> None:
    job, _project, _manager = await failed_build(tmp_path, monkeypatch, FaultyRuntime())
    assert job.status == "failed" and not job.buildEvidence.accepted
    states = {check.id: check.status for check in job.buildEvidence.checks}
    assert (states["hold"], states["max_slew"], states["lvs"]) == ("failed", "review", "passed")
    # What needs a tool of its own is named, too: the list must not look complete.
    assert (states["cdc"], states["start_values"]) == ("not_performed", "not_performed")
    assert job.error == "Hold timing failed. (LibreLane exited with code 2)"
    assert (job.errorDetails.errorCode, job.errorDetails.category) == (
        "librelane-exit-2", "runtime")
    assert job.metrics.wns is not None and any(item.name == "counter.gds"
                                               for item in job.artifacts)


async def test_a_recheck_never_accepts_a_build_that_stopped(tmp_path: Path, monkeypatch) -> None:
    runtime = FaultyRuntime()
    runtime.numbers = {}
    job, project, manager = await failed_build(tmp_path, monkeypatch, runtime)
    assert job.status == "failed" and job.error == "LibreLane exited with code 2"
    assert not [check for check in job.buildEvidence.checks if check.blocking]
    for category in ("drc", "evidence"):
        manager._jobs[job.id].errorDetails.category = category
        again = await manager.recheck(job.id, project)
        assert again.status == "failed" and not again.buildEvidence.accepted


async def test_a_build_that_stopped_early_has_no_list_of_checks(
        tmp_path: Path, monkeypatch) -> None:
    job, _project, _manager = await failed_build(tmp_path, monkeypatch, StoppedRuntime())
    assert job.buildEvidence is None and job.errorDetails.errorCode == "librelane-exit-2"


async def test_an_error_while_judging_never_hides_the_failure(tmp_path: Path, monkeypatch) -> None:
    def broken(*_args, **_options):
        raise RuntimeError("no such report")
    monkeypatch.setattr("nanomuckd.build_evidence.evaluate", broken)
    job, _project, _manager = await failed_build(tmp_path, monkeypatch, FaultyRuntime())
    assert job.error == "LibreLane exited with code 2" and job.buildEvidence is None
    assert any("could not be judged: no such report" in line for line in job.logs)


class LinuxFolder(FakeLibreLaneRuntime):
    """A runtime with a Linux folder of its own: LibreLane works there, and what it made comes to
    the project with the copy. LibreLane is stopped in its routing step."""

    code = copy_code = 0
    works = True  # LibreLane got as far as its run folder

    def __init__(self, linux: Path) -> None:
        self.linux, self.seen = linux, []
        self.stop_in = "librelane"
        self.manager: FlowJobManager | None = None
        self.copying: Callable[[asyncio.Event], Awaitable[None]] | None = None

    def status(self) -> RuntimeStatus:
        return RuntimeStatus(type="wsl", status="available", detail="Test runtime")

    async def run(self, command, cwd, on_output, cancel):
        self.seen.append(command)
        if command[0] == "cp":
            if self.stop_in == "cp":
                await self.stop()
                return ProcessResult(returncode=-1, cancelled=True)
            return ProcessResult(returncode=0)
        if "librelane" in command:
            tag = command[command.index("--run-tag") + 1]
            if self.works:
                for name in ("01-verilator-lint", "06-yosys-synthesis"):
                    (self.linux / tag / name).mkdir(parents=True)
                    (self.linux / tag / name / "state_out.json").write_text("{}")
                (self.linux / tag / "44-openroad-detailedrouting").mkdir()
            if self.stop_in == "librelane":
                await self.stop()
                return ProcessResult(returncode=-1, cancelled=True)
            return ProcessResult(returncode=self.code)
        if "nanomuck-copy-back" in command:
            if self.copying is not None:
                await self.copying(cancel)
            if cancel.is_set():
                return ProcessResult(returncode=-1, cancelled=True)
            run = self.linux / Path(command[-1]).name
            if not run.is_dir():
                return ProcessResult(returncode=3)
            if self.copy_code == 0:
                shutil.copytree(run, cwd / "runs" / run.name)
            return ProcessResult(returncode=self.copy_code)
        return ProcessResult(returncode=0)

    async def stop(self) -> None:
        await self.manager.cancel(self.manager.list()[0].id)

    def folder_deleted(self) -> bool:
        return any(command[:2] == ["rm", "-rf"] for command in self.seen)


async def stopped_build(tmp_path: Path, monkeypatch, runtime: LinuxFolder):
    sky130(tmp_path, monkeypatch)
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Stopped", "counter")
    manager = FlowJobManager(LibreLaneAdapter(runtime, projects), EventHub(), projects, STAGES)

    runtime.manager = manager
    job = await manager.wait((await manager.create(project)).id)
    return job, project, manager


async def test_a_stopped_build_brings_its_finished_steps_into_the_project(
        tmp_path: Path, monkeypatch) -> None:
    runtime = LinuxFolder(tmp_path / "linux")
    during: list[tuple[str, bool]] = []

    async def copying(cancel: asyncio.Event) -> None:
        during.extend((job.status, cancel.is_set()) for job in runtime.manager.list())

    runtime.copying = copying
    job, project, manager = await stopped_build(tmp_path, monkeypatch, runtime)
    assert during == [("running", False)]  # so nothing ends the service in the middle of the copy
    assert (job.status, job.error, job.errorDetails) == ("cancelled", "Cancelled by user", None)
    states = {step["slug"]: step["state"] for step in read_steps(
        Path(project.root), {"id": job.id}, job.status, None)}
    assert states == {"verilator-lint": "completed", "yosys-synthesis": "completed",
                      "openroad-detailedrouting": "cancelled"}
    assert "[nanomuck] Stopping. The finished steps are being copied to the project." in job.logs
    assert "[nanomuck] Finished steps kept in the project: 2." in job.logs
    assert runtime.folder_deleted()
    # Steps in the project are no verdict: nothing judges a stopped build, now or later.
    assert job.buildEvidence is None
    with pytest.raises(ValueError, match="no recorded evidence"):
        await manager.recheck(job.id, project)


async def test_steps_that_could_not_be_copied_stay_in_linux(tmp_path: Path, monkeypatch) -> None:
    async def gone(cancel: asyncio.Event) -> None:
        raise RuntimeUnavailable("Linux does not answer")

    for case in ("full disk", "gone"):
        runtime = LinuxFolder(tmp_path / f"linux {case}")
        runtime.copy_code, runtime.copying = 1, gone if case == "gone" else None
        home = tmp_path / case
        home.mkdir()
        job, _project, _manager = await stopped_build(home, monkeypatch, runtime)
        assert job.status == "cancelled" and not runtime.folder_deleted()
        assert any(f"They are still in Linux, in /tmp/nanomuck-flow-{job.id}" in line
                   for line in job.logs)


async def test_a_copy_that_does_not_end_after_a_stop_has_a_limit(
        tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr("nanomuckd.adapters.librelane.COPY_AFTER_STOP", 0.05)
    runtime = LinuxFolder(tmp_path / "linux")

    async def hangs(cancel: asyncio.Event) -> None:
        await asyncio.wait_for(cancel.wait(), 5)

    runtime.copying = hangs
    job, _project, _manager = await stopped_build(tmp_path, monkeypatch, runtime)
    assert job.status == "cancelled" and not runtime.folder_deleted()


async def test_a_finished_build_whose_output_cannot_be_copied_keeps_it_in_linux(
        tmp_path: Path, monkeypatch) -> None:
    runtime = LinuxFolder(tmp_path / "linux")
    runtime.copy_code, runtime.stop_in = 1, ""
    job, _project, _manager = await stopped_build(tmp_path, monkeypatch, runtime)
    assert job.status == "failed" and not runtime.folder_deleted()
    assert job.error == (
        "The WSL flow finished, but its output could not be copied to the project. "
        f"It is still in Linux, in /tmp/nanomuck-flow-{job.id}.")


async def test_a_stop_while_the_finished_build_is_copied_is_a_stop(
        tmp_path: Path, monkeypatch) -> None:
    runtime = LinuxFolder(tmp_path / "linux")
    runtime.stop_in = ""

    async def copying(cancel: asyncio.Event) -> None:
        await runtime.stop()

    runtime.copying = copying
    job, _project, _manager = await stopped_build(tmp_path, monkeypatch, runtime)
    assert (job.status, job.buildEvidence) == ("cancelled", None)
    assert runtime.folder_deleted()
    runtime = LinuxFolder(tmp_path / "linux 2")  # LibreLane had failed by itself before the stop
    runtime.stop_in, runtime.code, runtime.copying = "", 2, copying
    home = tmp_path / "failed"
    home.mkdir()
    job, _project, _manager = await stopped_build(home, monkeypatch, runtime)
    assert (job.status, job.error) == ("failed", "LibreLane exited with code 2")


async def test_a_stop_before_the_first_step_leaves_nothing_behind(
        tmp_path: Path, monkeypatch) -> None:
    for stop_in, works in (("cp", True), ("librelane", False)):
        runtime = LinuxFolder(tmp_path / f"linux-{stop_in}")
        runtime.stop_in, runtime.works = stop_in, works
        home = tmp_path / stop_in
        home.mkdir()
        job, _project, _manager = await stopped_build(home, monkeypatch, runtime)
        assert (job.status, job.error) == ("cancelled", "Cancelled by user")
        assert runtime.folder_deleted()
        assert not any("kept in the project: " in line or "still in Linux" in line
                       for line in job.logs)
