"""Lint, both simulators, the clock check, the constraints draft and the chip planner read the
blocks of a design.

A block's module is in its own files. Without them these checks stopped at the first instance
("Module `\\count4' ... is not part of the design") in every project with blocks.

The same goes for an own block of a wafer.space chip (a drawing, an analog one for example): its
module is an empty frame, and only target.blocks names it."""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
from pathlib import Path
from types import SimpleNamespace

import pytest
from nanomuckd import blocks, cdc
from nanomuckd.adapters.digital import DigitalAdapter
from nanomuckd.adapters.icarus import IcarusAdapter
from nanomuckd.adapters.lint import RtlLintAdapter
from nanomuckd.adapters.verilator import SimulationFailed, VerilatorAdapter
from nanomuckd.chip.planner import ChipPlanError
from nanomuckd.chip.service import ChipService
from nanomuckd.freshness import settings_digest
from nanomuckd.models import Job, ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime import ProcessResult
from test_chip_script_values import YosysRuntime

EXAMPLES = Path(__file__).resolve().parents[2] / "examples"


class Recorder:
    """Keeps the command and stops there: no tool is started."""

    def __init__(self) -> None:
        self.command: list[str] = []

    def status(self) -> SimpleNamespace:
        return SimpleNamespace(type="native")

    async def tool_version(self, _: str) -> str:
        return "test"

    async def run(self, command, *_: object) -> ProcessResult:  # noqa: ANN001
        self.command = command
        return ProcessResult(1, False)


async def nothing(*_: object) -> None:
    return None


@pytest.mark.parametrize("example", ["multi-block", "chip-blocks"])
@pytest.mark.parametrize("check", ["lint", "cdc", "constraints"])
async def test_a_block_is_part_of_the_design(tmp_path: Path, example: str, check: str) -> None:
    projects, runtime = ProjectService(), Recorder()
    project = projects.create(str(tmp_path), "p", example)
    adapter = (RtlLintAdapter(runtime, projects) if check == "lint"
               else DigitalAdapter(runtime, projects, check))
    job = Job(id="check-1", kind="rtl_lint", projectRoot=project.root, projectName="p")
    with pytest.raises(SimulationFailed):
        await adapter.run(job, project, asyncio.Event(), nothing, nothing)
    said = " ".join(runtime.command)
    if check != "lint":
        said = (Path(project.root) / ".wafersmith/runs/check-1/check.ys").read_text("utf-8")
    assert "blocks/count4.v" in said


@pytest.mark.parametrize("kind", ["rtl_lint", "digital_verification"])
def test_a_changed_block_makes_the_check_old_and_others_keep_their_digest(kind: str) -> None:
    plain = {"design": {"top": "a", "sources": ["a.v"]}}
    with_block = {**plain, "blocks": {"b": {"sources": ["b.v"]}}}
    other = {**plain, "blocks": {"b": {"sources": ["c.v"]}}}
    assert settings_digest(plain, kind) == settings_digest({**plain, "blocks": {}}, kind)
    assert len({settings_digest(each, kind) for each in (plain, with_block, other)}) == 3


FRAME = """(* blackbox *)
module vref (
`ifdef USE_POWER_PINS
  inout wire vdd, vss,
`endif
  input wire en,
  inout wire vbg
);
endmodule
"""
MODEL = """// module vref: how the reference behaves
module vref (input wire en, inout wire vbg);
  assign vbg = en;
endmodule
"""
CHECKS = ["lint", "cdc", "constraints"]
SIMULATORS = {"verilator": VerilatorAdapter, "icarus": IcarusAdapter}
LISTED = [{}, {"sources": ["layout/vref.v"]}, {"testbenches": ["layout/vref.v"]}]


def own_block(folder: Path, **design: list[str]) -> tuple[ProjectService, ProjectInfo]:
    """A wafer.space chip with the own block vref, placed twice; its frame is layout/vref.v."""
    projects = ProjectService()
    project = projects.create(str(folder), "own", "ws-chip")
    root = Path(project.root)
    for path, text in (("layout/vref.v", FRAME), ("tb/vref_model.v", MODEL)):
        (root / path).parent.mkdir(exist_ok=True)
        (root / path).write_text(text, encoding="utf-8")
    project.descriptor["target"]["blocks"] = [
        {"instance": name, "cell": "vref", "gds": "layout/vref.gds", "lef": "layout/vref.lef",
         "verilog": "layout/vref.v", "location": [600, 700]} for name in ("u_vref", "u_vref2")]
    for group, more in design.items():
        project.descriptor["design"][group] += more
    return projects, project


async def said_by(check: str, projects: ProjectService, project: ProjectInfo,
                  runtime: Recorder) -> tuple[str, list[str]]:
    """The command of a check, or the script that it wrote for Yosys, and its log."""
    log: list[str] = []

    async def on_log(line: str) -> None:
        log.append(line)

    native = {"lint": RtlLintAdapter, **SIMULATORS}.get(check)
    adapter = (native(runtime, projects) if native
               else DigitalAdapter(runtime, projects, check))
    job = Job(id="check-1", kind="rtl_lint", projectRoot=project.root, projectName="p")
    with contextlib.suppress(SimulationFailed):
        await adapter.run(job, project, asyncio.Event(), nothing, on_log)
    # A proof reads the design with a script of its own.
    script = (Path(project.root) / ".wafersmith/runs/check-1"
              / ("read.ys" if check == "formal" else "check.ys"))
    return " ".join(runtime.command) if native else script.read_text("utf-8"), log


@pytest.mark.parametrize("listed", LISTED)
@pytest.mark.parametrize("check", CHECKS)
async def test_the_frame_of_an_own_block_is_read_once(tmp_path: Path, check: str,
                                                      listed: dict) -> None:
    projects, project = own_block(tmp_path, **listed)
    said, log = await said_by(check, projects, project, Recorder())
    assert said.count("layout/vref.v") == 1
    assert log[0] == "[nanomuck] vref is an empty frame in this check: nobody looks inside it."


@pytest.mark.parametrize("check", CHECKS)
async def test_a_model_of_the_block_wins_over_its_frame(tmp_path: Path, check: str) -> None:
    projects, project = own_block(tmp_path, sources=["tb/vref_model.v"])
    said, log = await said_by(check, projects, project, Recorder())
    assert "layout/vref.v" not in said and said.count("tb/vref_model.v") == 1
    assert log[0] == ("[nanomuck] The frame of vref is left out, because tb/vref_model.v "
                      "describes vref.")


@pytest.mark.parametrize("listed", LISTED)
@pytest.mark.parametrize("simulator", SIMULATORS)
async def test_a_simulation_compiles_the_frame_once(tmp_path: Path, simulator: str,
                                                    listed: dict) -> None:
    projects, project = own_block(tmp_path, **listed)
    said, log = await said_by(simulator, projects, project, Recorder())
    assert said.count("layout/vref.v") == 1
    assert said.count("src/chip_core.sv") == said.count("tb/chip_core_tb.sv") == 1
    assert log == ["[nanomuck] vref is an empty frame in this simulation: its outputs do nothing."]


@pytest.mark.parametrize("simulator", SIMULATORS)
async def test_a_simulation_takes_the_model_of_the_test_bench(tmp_path: Path,
                                                              simulator: str) -> None:
    projects, project = own_block(tmp_path, testbenches=["layout/vref.v", "tb/vref_model.v"])
    said, log = await said_by(simulator, projects, project, Recorder())
    assert "layout/vref.v" not in said and said.count("tb/vref_model.v") == 1
    assert log == ["[nanomuck] The frame of vref is left out, because tb/vref_model.v "
                   "describes vref."]
    # The checks of the design alone never read the test bench, so they still need the frame.
    said, _ = await said_by("lint", projects, project, Recorder())
    assert said.count("layout/vref.v") == 1 and "tb/vref_model.v" not in said


@pytest.mark.parametrize("simulator", SIMULATORS)
async def test_a_simulation_never_compiles_a_file_twice(tmp_path: Path, simulator: str) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "p", "counter")
    design = project.descriptor["design"]
    design["testbenches"] = [*design["testbenches"], *design["sources"]]
    said, log = await said_by(simulator, projects, project, Recorder())
    assert [said.count(path) for path in design["sources"]] == [1] * len(design["sources"])
    assert log == []


@pytest.mark.parametrize("listed", LISTED)
async def test_the_ports_of_the_core_are_read_with_the_frame_once(tmp_path: Path,
                                                                  listed: dict) -> None:
    projects, project = own_block(tmp_path, **listed)
    runtime = YosysRuntime()
    with contextlib.suppress(ChipPlanError):  # it answers for another module
        await ChipService(runtime, projects).core_ports(project)
    assert runtime.scripts[0].count("layout/vref.v") == 1


def test_only_a_module_that_the_tool_reads_wins_over_the_frame(tmp_path: Path) -> None:
    """A comment, a text or a part that this tool skips describes nothing."""
    _, project = own_block(tmp_path)
    design = project.descriptor["design"]
    design["sources"].append("src/extra.sv")

    def read(text: str, tool: str) -> blocks.SourceList:
        (Path(project.root) / "src/extra.sv").write_text(text, encoding="utf-8")
        return blocks.check_sources(project.root, project.descriptor, tool)

    for text in ("/* module vref (); endmodule */\n",
                 'module extra; initial $display("module vref is here"); endmodule\n',
                 "module vref_other (input wire en); endmodule\n"):
        found = read(text, "yosys")
        assert found.frames == {"layout/vref.v": ("vref",)} and not found.replaced
    guarded = "`ifndef SYNTHESIS\n" + MODEL + "`endif\n"  # Yosys sets SYNTHESIS by itself
    assert "layout/vref.v" in read(guarded, "yosys").files
    assert read(guarded, "verilator").replaced == {"vref": "src/extra.sv"}
    design["defines"] = {"SYNTHESIS": 1}
    assert not read(guarded, "verilator").replaced


def test_a_block_file_with_a_model_in_it_is_no_empty_frame(tmp_path: Path) -> None:
    _, project = own_block(tmp_path)
    (Path(project.root) / "layout/vref.v").write_text(
        "`ifdef SYNTHESIS\n" + FRAME + "`else\n" + MODEL + "`endif\n", encoding="utf-8")
    simulated = blocks.check_sources(project.root, project.descriptor, "verilator")
    assert "layout/vref.v" in simulated.files and simulated.own_blocks == []
    assert blocks.frame_notes(simulated) == []
    assert blocks.check_sources(project.root, project.descriptor, "yosys").own_blocks == ["vref"]


async def test_a_model_for_one_of_two_frames_in_a_file_stops_the_check(tmp_path: Path) -> None:
    """Both files together would define vref twice, and without the frames vbias is unknown."""
    projects, project = own_block(tmp_path, testbenches=["tb/vref_model.v"])
    vref = project.descriptor["target"]["blocks"][0]
    project.descriptor["target"]["blocks"] = [vref, {**vref, "instance": "u_b", "cell": "vbias"}]
    frames = Path(project.root) / "layout/vref.v"
    frames.write_text(FRAME + FRAME.replace("vref", "vbias"), encoding="utf-8")
    runtime = Recorder()
    for simulator in SIMULATORS:
        with pytest.raises(ProjectError) as stopped:
            await said_by(simulator, projects, project, runtime)
        assert str(stopped.value) == (
            "layout/vref.v holds the frames of vref and vbias, and tb/vref_model.v describes vref "
            "too. Give each block a file of its own.")
    assert runtime.command == []

    def read(tool: str, **asked: bool) -> blocks.SourceList:
        return blocks.check_sources(project.root, project.descriptor, tool, **asked)

    assert read("yosys").own_blocks == ["vbias", "vref"]  # the model is for the simulation only
    # With a model for both, the frames are left out; and one that is not there is no second one.
    model = Path(project.root) / "tb/vref_model.v"
    model.write_text(MODEL + MODEL.replace("vref", "vbias"), encoding="utf-8")
    assert "layout/vref.v" not in read("icarus", testbenches=True).files
    model.write_text(MODEL, encoding="utf-8")
    frames.write_text(FRAME.replace("vref", "vbias"), encoding="utf-8")
    assert {"layout/vref.v", "tb/vref_model.v"} <= set(read("icarus", testbenches=True).files)


@pytest.mark.parametrize("path", ["../outside.v", "/outside.v", "//server/share/outside.v",
                                  "layout/../../outside.v"])
async def test_a_frame_outside_the_project_is_never_read(tmp_path: Path, path: str) -> None:
    projects, project = own_block(tmp_path)
    (tmp_path / "outside.v").write_text(FRAME, encoding="utf-8")
    project.descriptor["target"]["blocks"][0]["verilog"] = path
    runtime = Recorder()
    for check in (*CHECKS, *SIMULATORS):
        with pytest.raises(ProjectError):
            await said_by(check, projects, project, runtime)
    with pytest.raises(ChipPlanError):  # what a build expects of it
        await ChipService(runtime, projects).core_ports(project)
    with pytest.raises(ValueError):  # what the build's own check of the clocks expects
        await cdc.analyze(Path(project.root), project.descriptor, runtime, projects._atomic_write)
    assert runtime.command == []


@pytest.mark.skipif(os.name != "nt", reason="drive letters exist on Windows only")
@pytest.mark.parametrize("path", ["C:/outside.v", "C:outside.v", "c:\\outside.v"])
async def test_a_drive_letter_never_reaches_a_tool(tmp_path: Path, path: str) -> None:
    """Joined to the project it is a place inside; as a text a tool would read the other place."""
    projects, project = own_block(tmp_path)
    root = Path(project.root)
    path = path.replace("C", root.drive[0]).replace("c:", root.drive.lower())
    (root / "outside.v").write_text(FRAME, encoding="utf-8")
    project.descriptor["target"]["blocks"] = [
        {**project.descriptor["target"]["blocks"][0], "verilog": path}]
    said = [(await said_by(check, projects, project, Recorder()))[0]
            for check in (*CHECKS, *SIMULATORS)]
    with pytest.raises(ValueError, match="could not elaborate"):
        await cdc.analyze(root, project.descriptor, Recorder(), projects._atomic_write)
    said.append((root / ".wafersmith/cdc/cdc.ys").read_text("utf-8"))
    yosys = YosysRuntime()
    with contextlib.suppress(ChipPlanError):
        await ChipService(yosys, projects).core_ports(project)
    said += yosys.scripts
    for text in said:
        assert text.count("outside.v") == 1 and root.drive.lower() not in text.lower()


def test_a_way_through_an_own_block_is_not_guessed() -> None:
    """Its output starts there, so the synchroniser behind it is judged as one of a pin."""
    def flop(clock: int, d: int, q: int) -> dict:
        return {"type": "$dff", "connections": {"CLK": [clock], "D": [d], "Q": [q]},
                "port_directions": {"CLK": "input", "D": "input", "Q": "output"}}

    module = {"ports": {"clk_a": {"direction": "input", "bits": [2]},
                        "clk_b": {"direction": "input", "bits": [3]}},
              "cells": {"code": flop(2, 10, 11), "first": flop(3, 12, 13),
                        "second": flop(3, 13, 14),
                        "u_vref": {"type": "vref", "connections": {"en": [11], "ok": [12]},
                                   "port_directions": {"en": "input", "ok": "output"}}}}
    netlist = {"modules": {"top": module}}
    report = cdc.analyze_netlist(netlist, "top", ["vref"])
    assert report["crossings"] == [] and len(report["clocks"]) == report["flops"] - 1 == 2
    # A cell of the design itself is looked through, as ever.
    assert cdc.analyze_netlist(netlist, "top")["crossings"][0]["from"] == ["code"]


async def test_only_unused_and_undriven_of_a_frame_are_set_aside(tmp_path: Path) -> None:
    projects, project = own_block(tmp_path)

    class Lint(Recorder):
        async def run(self, command, root, output, cancel) -> ProcessResult:  # noqa: ANN001
            for line in ("%Warning-UNUSEDSIGNAL: layout/vref.v:6:14: Signal is not used: 'en'",
                         "%Warning-UNDRIVEN: layout/vref.v:7:14: Signal is not driven: 'vbg'",
                         "%Warning-WIDTH: layout/vref.v:6:14: Width mismatch",
                         "%Warning-UNUSEDSIGNAL: src/chip_core.sv:9:3: Signal is not used: 'a'"):
                await output(line)
            return ProcessResult(0, False)

    _, log = await said_by("lint", projects, project, Lint())
    report = json.loads((Path(project.root) / ".wafersmith/runs/check-1/rtl-lint.json")
                        .read_text("utf-8"))
    assert [(item["code"], item["path"]) for item in report["diagnostics"]] == [
        ("WIDTH", "layout/vref.v"), ("UNUSEDSIGNAL", "src/chip_core.sv")]
    assert report["blockFrames"] == {"files": ["layout/vref.v"], "blocks": ["vref"], "count": 2}
    assert report["status"] == "warnings" and report["passed"] is False
    assert ("[nanomuck] 2 warnings about unused or undriven pins of the empty frame of vref not "
            "counted.") in log


async def test_the_clock_review_names_the_own_blocks_it_did_not_look_into(tmp_path: Path) -> None:
    projects, project = own_block(tmp_path)
    cells = {"u_vref": {"type": "vref", "connections": {"en": [2], "vbg": [3]}},
             "u_x.y": {"type": "strange", "connections": {"a": [2]}}}

    class Yosys(Recorder):
        async def run(self, command, root, output, cancel) -> ProcessResult:  # noqa: ANN001
            (Path(root) / ".wafersmith/runs/check-1/structural.json").write_text(
                json.dumps({"modules": {"chip_core": {"cells": cells}}}), encoding="utf-8")
            return ProcessResult(0, False)

    await said_by("cdc", projects, project, Yosys())
    report = json.loads((Path(project.root) / ".wafersmith/runs/check-1/cdc-report.json")
                        .read_text("utf-8"))
    assert report["ownBlocks"] == ["vref"] and report["ownBlockInstances"] == ["u_vref"]
    assert report["unsupportedCells"] == ["u_vref", "u_x.y"]


@pytest.mark.parametrize("listed", LISTED)
async def test_the_clock_review_of_a_build_reads_the_frame_once(tmp_path: Path,
                                                                listed: dict) -> None:
    projects, project = own_block(tmp_path, **listed)
    root = Path(project.root)
    project.descriptor["design"]["sources"].append("src/a file.v")

    class Yosys(Recorder):
        async def run(self, command, folder, output, cancel) -> ProcessResult:  # noqa: ANN001
            (Path(folder) / ".wafersmith/cdc/elaborated.json").write_text(
                json.dumps({"modules": {"chip_core": {"cells": {}}}}), encoding="utf-8")
            return ProcessResult(0, False)

    report = await cdc.analyze(root, project.descriptor, Yosys(), projects._atomic_write)
    script = (root / ".wafersmith/cdc/cdc.ys").read_text("utf-8")
    assert script.count('"layout/vref.v"') == 1 and '"src/a file.v"' in script
    assert report["ownBlocks"] == ["vref"]
    assert cdc.verdict(report) == ("passed", "0 register(s) in 0 clock domain(s) (none), without "
                                             "a look inside the own block vref.")
    project.descriptor["design"]["sources"].append('src/a"b.v')
    with pytest.raises(ValueError, match="Unsupported character"):  # never another error
        await cdc.analyze(root, project.descriptor, Yosys(), projects._atomic_write)


async def test_a_formal_check_reads_its_own_files_only(tmp_path: Path) -> None:
    """A frame that is not there does not stop a check that never reads it."""
    projects, project = own_block(tmp_path)
    (Path(project.root) / "layout/vref.v").unlink()
    project.descriptor["digitalVerification"] = {
        "formal": {"top": "vref", "depth": 4, "sources": ["tb/vref_model.v"]}}

    class Yosys(Recorder):
        async def run(self, command, folder, output, cancel) -> ProcessResult:  # noqa: ANN001
            return ProcessResult(0 if "help chformal" in command else 1, False)

    said, _ = await said_by("formal", projects, project, Yosys())
    assert "tb/vref_model.v" in said and "layout/vref.v" not in said


async def test_a_cell_model_of_the_equivalence_check_wins_over_the_frame(tmp_path: Path) -> None:
    projects, project = own_block(tmp_path)
    settings = {"referenceTop": "vref", "referenceSources": ["tb/vref_model.v"]}
    project.descriptor["digitalVerification"] = {"equivalence": settings}

    async def candidate() -> str:
        said, _ = await said_by("equivalence", projects, project, Recorder())
        return said.split("design -stash reference")[1]

    assert (await candidate()).count("layout/vref.v") == 1
    settings["cellModels"] = ["layout/vref.v"]
    assert (await candidate()).count("layout/vref.v") == 1
    settings["cellModels"] = ["tb/vref_model.v"]
    assert "layout/vref.v" not in await candidate()
