"""The chip build and its own Yosys scripts with values for the parameters of the top module.
Without values every script and every setting stays as it is, to the letter."""

from __future__ import annotations

import asyncio
import contextlib
import json
from pathlib import Path

import pytest
from nanomuckd import cdc, gate_room
from nanomuckd.adapters.librelane import STAGES, LibreLaneAdapter
from nanomuckd.blocks import block_view
from nanomuckd.chip import service as chip_service
from nanomuckd.chip.service import ChipService
from nanomuckd.events import EventHub
from nanomuckd.jobs import FlowJobManager
from nanomuckd.models import Job, ProjectInfo
from nanomuckd.module_parameters import values
from nanomuckd.overview import overview
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import ProcessResult
from test_cdc import _netlist
from test_chip_flow import CHIP, ChipRuntime, pdk  # noqa: F401 - the fixture
from test_chip_script_values import YosysRuntime
from test_flow_jobs import StoppedRuntime, sky130
from test_room_for_gates import FIFO, HOLD, failed_in, stopped
from test_start_question import Lab, lab  # noqa: F401 - the fixture
from test_timing_check import ASIC, two_clocks
from test_timing_check import Lab as Checked

MARKED = {"attributes": {"top": f"{1:032b}"}}   # as Yosys 0.62 writes it
HEAD, SIXTEEN = "hierarchy -top counter", {"parameters": {"WIDTH": 16}}
WITH = [{"id": "with", "text": "With WIDTH 16."}]


@pytest.fixture
def ready(tmp_path: Path) -> Checked:
    """The project of the timing check, set up for a chip."""
    cpu = Checked(tmp_path)
    cpu.set(asic=ASIC, design={"top": "cpu", "sources": ["rtl/cpu.v"], "testbenches": []})
    return cpu


def counter(folder: Path, name: str = "Lab", chip: dict | None = None,
            **design) -> tuple[ProjectService, ProjectInfo]:
    projects = ProjectService()
    project = projects.create(str(folder), name, "counter")
    project.descriptor["design"].update(design)
    if chip is not None:
        project.descriptor["chip"] = chip
    return projects, project


class WideRuntime(ChipRuntime):
    """Yosys gives the module with other values its plain name and marks it as the top."""

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        if command[0] != "yosys" or command[-1].endswith("cdc.ys"):
            return await super().run(command, cwd, on_output, cancel)
        self.script = (cwd / command[-1]).read_text(encoding="utf-8")
        ports = {name: {"direction": "input", "bits": [bit]}
                 for bit, name in enumerate(("clk", "rst_n", "enable"), 2)}
        ports["count"] = {"direction": "output", "bits": list(range(5, 21))}
        (cwd / self.script.split("write_json ")[1].strip()).write_text(
            json.dumps({"modules": {"counter": {**MARKED, "ports": ports}}}), encoding="utf-8")
        return ProcessResult(0)


async def built(projects: ProjectService, project: ProjectInfo, runtime) -> tuple[Job, dict]:
    adapter = LibreLaneAdapter(runtime, projects, chip=ChipService(runtime, projects))
    manager = FlowJobManager(adapter, EventHub(), projects, STAGES)
    job = await manager.wait((await manager.create(project)).id)
    return job, json.loads((Path(project.root) / job.generatedConfig).read_text(encoding="utf-8"))


async def test_a_build_gets_the_values(tmp_path: Path, monkeypatch) -> None:
    sky130(tmp_path, monkeypatch)
    job, plain = await built(*counter(tmp_path, "Plain"), StoppedRuntime())
    assert "SYNTH_PARAMETERS" not in plain and job.remarks == []
    job, given = await built(*counter(tmp_path, "Wide", parameters={"WIDTH": 16}),
                             StoppedRuntime())
    assert given.pop("SYNTH_PARAMETERS") == ["WIDTH=16"]
    assert given == plain and job.remarks == WITH


async def test_a_build_keeps_what_an_old_project_gives_librelane(
        tmp_path: Path, monkeypatch) -> None:
    sky130(tmp_path, monkeypatch)
    own = {"SYNTH_PARAMETERS": ["WIDTH=12"]}   # the list of variables has checked it
    monkeypatch.setattr(LibreLaneAdapter, "resolved_overrides", lambda *_: (own, []))
    _job, config = await built(*counter(tmp_path), StoppedRuntime())
    assert config["SYNTH_PARAMETERS"] == ["WIDTH=12"]


async def test_the_frame_of_a_chip_with_pads_hands_the_values_on(
        tmp_path: Path, pdk: None) -> None:  # noqa: F811
    """LibreLane sets the parameters of the module at the top. That is the frame, without any."""
    chip = {key: value for key, value in CHIP.items() if key != "coreParameters"}
    projects, project = counter(tmp_path, chip=chip, **SIXTEEN)
    del project.descriptor["asic"]["dieArea"]
    job, config = await built(projects, project, runtime := WideRuntime())
    assert job.status == "succeeded", job.error
    assert f"{HEAD} -chparam WIDTH 16\n" in runtime.script
    assert config["DESIGN_NAME"] == "chip_top" and "SYNTH_PARAMETERS" not in config
    frame = (Path(project.root) / "chip/generated/chip_top.v").read_text(encoding="utf-8")
    assert ".WIDTH(16)" in frame


async def test_the_frame_keeps_what_only_the_chip_settings_have(
        tmp_path: Path, pdk: None) -> None:  # noqa: F811
    projects, project = counter(tmp_path, chip=CHIP | {
        "coreParameters": {"WIDTH": 8, "INIT": "4'b1010"}}, **SIXTEEN)
    del project.descriptor["asic"]["dieArea"]
    await ChipService(runtime := WideRuntime(), projects).generate(project)
    assert f"{HEAD} -chparam WIDTH 16 -chparam INIT 4'b1010\n" in runtime.script
    frame = (Path(project.root) / "chip/generated/chip_top.v").read_text(encoding="utf-8")
    assert ".WIDTH(16)" in frame and ".INIT(4'b1010)" in frame


async def scripts(projects: ProjectService, project: ProjectInfo) -> list[str]:
    """What Yosys is asked for the pins and for the clocks."""
    await ChipService(runtime := YosysRuntime(), projects).core_ports(project)
    with contextlib.suppress(ValueError, KeyError):   # its answer has no gates
        await cdc.analyze(Path(project.root), project.descriptor, runtime,
                          projects._atomic_write, asyncio.Event())  # noqa: SLF001
    return runtime.scripts


async def test_the_scripts_without_values_stay_to_the_letter(tmp_path: Path) -> None:
    assert await scripts(*counter(tmp_path)) == [
        "read_verilog -sv  src/counter.sv\nhierarchy -top counter\nproc\n"
        "write_json .wafersmith/chip/core-ports.json\n",
        'read_verilog -sv  "src/counter.sv"\nhierarchy -top counter\nproc\nflatten\nopt_clean\n'
        "write_json .wafersmith/cdc/elaborated.json\n"]


async def test_the_pins_and_the_clocks_are_read_with_the_values(tmp_path: Path) -> None:
    assert [script.splitlines()[1] for script in await scripts(*counter(tmp_path, **SIXTEEN))] == [
        f"{HEAD} -chparam WIDTH 16"] * 2
    # In a chip with pads the clock check reads the design with the values that the frame gives it.
    chip = {"coreParameters": {"WIDTH": 4, "NAME": '"a b"'}}
    for name, given, wide in (("Pads", {}, 4), ("Both", SIXTEEN, 16)):
        assert [script.splitlines()[1] for script in await scripts(
            *counter(tmp_path, name, chip, **given))] == [
                f"{HEAD} -chparam WIDTH {wide} -chparam NAME '\"a b\"'"] * 2


async def test_a_value_adds_no_command_to_the_clock_check(tmp_path: Path) -> None:
    projects, project = counter(tmp_path, chip={"coreParameters": {"WIDTH": "8\n!touch pwned"}})
    runtime = YosysRuntime()
    with pytest.raises(ValueError, match="coreParameters"):   # the build says "Not analysed"
        await cdc.analyze(Path(project.root), project.descriptor, runtime,
                          projects._atomic_write)  # noqa: SLF001
    assert runtime.scripts == []


DERIVED, HASHED = "$paramod\\counter\\WIDTH=s32'00010000", "$paramod$00b1c2d3e4f5\\counter"


@pytest.mark.parametrize(("modules", "found"), [
    ({"counter2": {}, "counter": {}}, "counter"), ({"counter2": {}, DERIVED: {}}, DERIVED),
    ({"counter2": {}, HASHED: {}}, HASHED), ({"counter2": {}, "$paramod\\counter2\\W=1": {}}, None),
    ({"$paramod$00b1\\my\\counter2": {}, "$paramod\\top\\counter": {}}, None), ({}, None),
    # A module that places itself again with another width: the one at the top is marked.
    ({DERIVED: {}, "counter": MARKED}, "counter"), ({"counter": {}, DERIVED: MARKED}, DERIVED),
    ({"counter": {"attributes": {"top": f"{0:032b}"}}, HASHED: MARKED}, HASHED),
    ({"counter2": MARKED, "counter": {}}, "counter")])
def test_the_module_at_the_top_is_found_under_each_name(modules: dict, found: str | None) -> None:
    named = {name: body | {"name": name} for name, body in modules.items()}
    assert chip_service.top_module(named, "counter") == (named[found] if found else None)


@pytest.mark.parametrize("name", [
    "single", "$paramod\\single\\W=s32'10000", "$paramod$1a2b\\single"])
def test_the_clock_check_reads_a_module_with_other_values(name: str) -> None:
    read = _netlist("single")
    plain = cdc.analyze_netlist(read, "single")
    assert cdc.analyze_netlist({"modules": {name: read["modules"]["single"]}}, "single") == plain


def test_a_block_of_the_design_has_no_values(tmp_path: Path) -> None:
    project = ProjectService().create(str(tmp_path), "Blocks", "multi-block")
    project.descriptor["design"]["parameters"] = {"WIDTH": 16}
    view = block_view(project, next(iter(project.descriptor["blocks"])))
    assert values(view.descriptor) == {}


def test_gates_of_other_values_say_nothing_about_the_size(lab: Lab) -> None:  # noqa: F811
    steps = failed_in(lab, dieArea=[0, 0, 100, 100])
    stopped(steps, "37-openroad-resizertimingpostcts", FIFO, HOLD.format("+19.2%"))
    resolved = json.loads((steps / "resolved.json").read_text(encoding="utf-8"))

    def said(made, now: dict | None = None, own=None) -> bool:
        (steps / "resolved.json").write_text(json.dumps(resolved | made), encoding="utf-8")
        project = lab.project
        if now:
            project.descriptor["design"]["parameters"] = now
        if own:
            project.descriptor["asic"]["overrides"] = {"SYNTH_PARAMETERS": own}
        return gate_room.advice(project, lambda: ProjectService().input_fingerprint(
            lab.project)) is not None

    # LibreLane writes null for a build without values, and an old record has no line for it.
    assert said({}) and said({"SYNTH_PARAMETERS": None})
    made = {"SYNTH_PARAMETERS": ["WIDTH=8", "DEPTH=2"]}
    assert said(made, {"DEPTH": 2, "WIDTH": 8})
    assert not said(made, {"WIDTH": 64, "DEPTH": 2}) and not said(made)
    assert not said({}, {"WIDTH": 8})
    # The values that an old project gives LibreLane itself.
    assert said(made, own=["WIDTH=8", "DEPTH=2"]) and not said(made, own=["WIDTH=9", "DEPTH=2"])
    assert not said({"SYNTH_PARAMETERS": None}, own=["WIDTH=9"])


@pytest.mark.parametrize("own", [5, True, "WIDTH=12"])
def test_a_wrong_setting_for_librelane_leaves_the_overview(lab: Lab, own) -> None:  # noqa: F811
    """No build starts with it, and it says why. The rest of the project can still be seen."""
    steps = failed_in(lab, dieArea=[0, 0, 100, 100])
    stopped(steps, "37-openroad-resizertimingpostcts", FIFO, HOLD.format("+19.2%"))
    lab.descriptor["asic"]["overrides"] = {"SYNTH_PARAMETERS": own}
    lab.save()
    projects = ProjectService()
    assert overview(lab.project, projects)["results"]
    said = gate_room.advice(lab.project, lambda: projects.input_fingerprint(lab.project))
    assert said and "140 x 140 µm" in said["hint"]


def test_the_timing_check_says_its_values(ready: Checked) -> None:
    ready.check()
    plain = ready.overview()["timingCheck"]["detail"]
    ready.check(remarks=WITH)
    assert ready.overview()["timingCheck"]["detail"] == f"{plain} With WIDTH 16."
    # What else a build says with its result is no news for the times.
    ready.check(remarks=[{"id": "top", "text": "board is not part of this."}])
    assert ready.overview()["timingCheck"]["detail"] == plain
    ready.check(status="failed", error="It stopped.", remarks=WITH)
    assert ready.overview()["timingCheck"]["detail"] == "It stopped."


def test_the_values_stand_before_a_line_to_copy(ready: Checked) -> None:
    plain = two_clocks(ready, "create_clock -name wclk -period 8 [get_ports {wclk}]\n")[
        "timingCheck"]["detail"]
    said, line = plain.split(" Add this line")
    newest = max((ready.root / ".wafersmith/runs").glob("asic-*/job.json"))
    job = json.loads(newest.read_text(encoding="utf-8"))
    newest.write_text(json.dumps(job | {"remarks": WITH}), encoding="utf-8")
    assert ready.overview()["timingCheck"]["detail"] == f"{said} With WIDTH 16. Add this line{line}"
    ready.set(asic=ready.descriptor["asic"] | {"tuning": {"SYNTH_STRATEGY": "AREA 0"}})
    assert ready.overview()["timingCheck"]["detail"] == (
        f"{said} With WIDTH 16. Out of date: settings changed since. Add this line{line}")
