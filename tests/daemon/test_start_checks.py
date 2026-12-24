"""What a run asks for and the project does not have is said before a tool starts, with the way out
that one press can take. A small processor with its program in a memory file is the example."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd.adapters.digital import DigitalAdapter
from nanomuckd.adapters.icarus import IcarusAdapter
from nanomuckd.adapters.librelane import LibreLaneAdapter
from nanomuckd.adapters.lint import RtlLintAdapter
from nanomuckd.adapters.orfs import FlowFailed, OrfsAdapter
from nanomuckd.adapters.verilator import SimulationFailed, VerilatorAdapter
from nanomuckd.app import app
from nanomuckd.design_hierarchy import hierarchy
from nanomuckd.events import EventHub
from nanomuckd.freshness import settings_digest
from nanomuckd.hdl import beside_folders, compiler_options, dependencies, run_places
from nanomuckd.jobs import FlowJobManager, JobManager
from nanomuckd.models import FlowAdapterStatus, Job
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime import ProcessResult
from nanomuckd.start_checks import (
    DESIGN,
    PROOF,
    TEST,
    before_start,
    findings,
    open_points,
    project_modules,
)
from test_jobs import FakeRuntime

CPU = """module rom (input [2:0] a, output [7:0] d);
  reg [7:0] mem [0:7];
  initial begin
    $readmemb("inst_data.mem", mem);
  end
  assign d = mem[a];
endmodule
module small_cpu (input clk, output [7:0] out);
  rom u_rom (.a(3'd0), .d(out));
endmodule
"""
BENCH = """module small_cpu_tb;
  reg clk = 0;
  small_cpu dut (.clk(clk), .out());
  initial #10 $finish;
endmodule
"""
OFFER_CPU = {"useTop": {"at": DESIGN, "names": ["small_cpu"]}}


class Quiet(FakeRuntime):
    """Tools that are there and end well at once."""

    def __init__(self) -> None:
        self.commands: list[list[str]] = []

    async def tool_version(self, _name):
        return "Test 1.0"

    async def run(self, command, _cwd, on_output, _cancel):
        self.commands.append(command)
        if command[-1] == "help chformal":
            await on_output("    -lower")
        return ProcessResult(0, False)


@pytest.fixture
def cpu(tmp_path: Path):
    """The project, its service, and a writer for its files."""
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Small", "counter")
    root = Path(project.root)
    for old in ("src/counter.sv", "tb/counter_tb.sv", "constraints/counter.sdc"):
        (root / old).unlink()
    del project.descriptor["asic"]["sdc"]   # the timing file of another design is a point itself

    def write(**files: str) -> None:
        for name, text in files.items():
            path = root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")

    write(**{"src/simple_cpu.v": CPU, "tb/cpu_test.sv": BENCH, "inst_data.mem": "00000001\n" * 8})
    project.descriptor["design"] = {"top": "small_cpu", "sources": ["src/simple_cpu.v"],
                                    "testbenches": ["tb/cpu_test.sv"]}
    project.descriptor["simulation"] = {"engine": "verilator", "top": "small_cpu_tb",
                                        "trace": True}
    project.descriptor["digitalVerification"] = {"formal": {
        "sources": ["src/simple_cpu.v"], "top": "small_cpu", "depth": 4}}
    return project, projects, write


def files_of(project, *more: str) -> list[str]:
    design = project.descriptor["design"]
    return [*design["sources"], *more]


def simulation(project, projects, tool="verilator"):
    return findings(project, projects, files_of(project, *project.descriptor["design"][
        "testbenches"]), tool, TEST, project.descriptor["simulation"]["top"])


def everything(project, projects) -> list[dict]:
    return open_points(project, projects)


# ------------------------------------------------------------------------- the module at the top


def test_modules_with_other_names_than_their_files_are_no_finding(cpu) -> None:
    project, projects, _write = cpu
    assert everything(project, projects) == []


@pytest.mark.parametrize("tool", ["verilator", "icarus"])
def test_a_wrong_top_of_the_simulation_says_what_there_is_and_offers_the_test(cpu, tool) -> None:
    project, projects, _write = cpu
    project.descriptor["simulation"]["top"] = "cpu_tb"
    [found] = simulation(project, projects, tool)
    assert found.reason.message == (
        "No file of the simulation has the module cpu_tb. src/simple_cpu.v has rom and small_cpu, "
        "tb/cpu_test.sv has small_cpu_tb.")
    assert found.reason.hint == (
        "Take small_cpu_tb as the top module, or change the name in the file.")
    assert (found.reason.severity, found.reason.action) == ("error", "settings.simulation")
    assert found.offer == {"useTop": {"at": TEST, "names": ["small_cpu_tb"]}}


def test_the_design_and_the_proof_are_offered_the_circuit_and_not_its_parts(cpu) -> None:
    project, projects, _write = cpu
    [design] = findings(project, projects, files_of(project), "chip", DESIGN, "top")
    assert design.reason.message.startswith("No file of the design has the module top. ")
    assert design.offer == OFFER_CPU
    [proof] = findings(project, projects, files_of(project), "proof", PROOF, "cpu_formal")
    assert "No file of the proof has the module cpu_formal." in proof.reason.message
    assert proof.offer == {"useTop": {"at": PROOF, "names": ["small_cpu"]}}
    assert proof.reason.action == "settings.digitalVerification"


def test_several_that_fit_are_offered_with_the_nearest_name_first(cpu) -> None:
    project, projects, write = cpu
    write(**{"tb/other_test.sv": BENCH.replace("small_cpu_tb", "reset_check")})
    project.descriptor["design"]["testbenches"].append("tb/other_test.sv")
    project.descriptor["simulation"]["top"] = "reset_checks"
    [found] = simulation(project, projects)
    assert found.offer["useTop"]["names"] == ["reset_check", "small_cpu_tb"]
    assert found.reason.hint.startswith("Take one of them as the top module")


def test_a_top_in_a_file_that_no_list_names_offers_the_file(cpu) -> None:
    project, projects, _write = cpu
    project.descriptor["design"]["testbenches"] = []
    [found] = simulation(project, projects)
    assert found.reason.message == ("The module small_cpu_tb is in tb/cpu_test.sv, which the "
                                    "project does not use yet.")
    assert found.offer == {"useFile": "tb/cpu_test.sv", "useFor": "test"}


def test_without_a_test_the_way_out_is_to_write_one(cpu) -> None:
    project, projects, write = cpu
    write(**{"tb/cpu_test.sv": "// nothing yet\n"})
    [found] = simulation(project, projects)
    assert found.offer == {} and found.reason.hint.startswith("Write a test file")


@pytest.mark.parametrize("text", [
    "`define MAKE(n) module n; initial $finish; endmodule\n`MAKE(cpu_tb)\n",
    "`include `BENCH_FILE\nmodule other; endmodule\n",
])
def test_a_module_that_a_macro_writes_is_not_called_missing(cpu, text) -> None:
    project, projects, write = cpu
    write(**{"tb/cpu_test.sv": text})
    project.descriptor["simulation"]["top"] = "cpu_tb"
    assert simulation(project, projects) == []


def test_a_top_inside_an_included_file_or_the_branch_of_this_tool_is_there(cpu) -> None:
    project, projects, write = cpu
    write(**{"tb/cpu_test.sv": '`ifdef VERILATOR\n`include "real_test.svh"\n`endif\n',
             "tb/real_test.svh": BENCH})
    assert simulation(project, projects) == []
    assert "small_cpu_tb" in simulation(project, projects, "icarus")[0].reason.message


# -------------------------------------------------------------------------------- the data files


def test_an_unlisted_data_file_is_used_by_every_run_and_belongs_to_its_inputs(cpu) -> None:
    project, projects, _write = cpu
    places, notes = run_places(project, projects)
    assert set(places) == {"inst_data.mem"}
    assert notes == ["inst_data.mem is not on the project's list of files. The code reads it by "
                     "name, so this run uses it."]
    assert "inst_data.mem" in dependencies(project, projects, ["src/simple_cpu.v"])[0]
    assert "inst_data.mem" in projects.input_fingerprint(project)
    project.descriptor["design"]["dependencies"] = ["inst_data.mem"]
    assert run_places(project, projects) == (places, [])


@pytest.mark.parametrize("name, file", [
    ("rom/program.hex", "rom/program.hex"), ("./program.hex", "src/program.hex"),
    ("program.hex", "src/program.hex"),
])
def test_one_name_works_in_the_simulation_the_proof_and_the_chip(cpu, name, file) -> None:
    project, projects, write = cpu
    write(**{file: "01\n", "src/simple_cpu.v": CPU.replace("inst_data.mem", name)})
    assert everything(project, projects) == []
    places, _notes = run_places(project, projects)
    assert places[name.removeprefix("./")] == Path(project.root) / file
    assert file in LibreLaneAdapter(None, projects).input_files(project)


@pytest.mark.parametrize("spelled", ["rom/program.hex", "rom\\program.hex", "./rom/program.hex"])
async def test_a_listed_data_file_is_found_however_the_list_spells_it(cpu, spelled) -> None:
    """The settings take "rom\\program.hex" without a remark, and the simulation finds it. The
    chip build was refused: "on the project's list, but not in the folder"."""
    project, projects, write = cpu
    write(**{"rom/program.hex": "01\n",
             "src/simple_cpu.v": CPU.replace("inst_data.mem", "rom/program.hex")})
    project.descriptor["design"]["dependencies"] = [spelled]
    assert findings(project, projects, files_of(project), "chip", DESIGN, "small_cpu") == []
    assert everything(project, projects) == []
    # Its name in the records of the runs stays the one of the list: they do not go out of date.
    assert spelled in projects.input_fingerprint(project)
    # The build for ASAP7 has one folder, and the source looks for the file below it.
    project.descriptor["asic"]["pdk"] = "asap7"
    with pytest.raises(Exception, match="no 6_final.gds"):
        await OrfsAdapter(Quiet(), projects).run(
            Job(id="asic-1", kind="asic_flow", projectRoot=project.root, projectName="Small"),
            project, asyncio.Event(), *[_nothing] * 2)
    placed = Path(project.root) / ".wafersmith/runs/asic-1/design/src"
    assert (placed / "rom" / "program.hex").is_file() and not (placed / "program.hex").exists()


@pytest.mark.parametrize("listed", [[], ["inst_data.mem"]])
def test_a_data_file_that_is_nowhere_is_named_with_the_line_that_reads_it(cpu, listed) -> None:
    project, projects, _write = cpu
    (Path(project.root) / "inst_data.mem").unlink()
    project.descriptor["design"]["dependencies"] = listed
    [found] = everything(project, projects)   # the simulation, the proof and the chip: once
    assert found["message"] == (
        "The data file inst_data.mem is on the project's list, but not in the folder." if listed
        else "The data file inst_data.mem was not found. Put it beside src/simple_cpu.v.")
    assert (found["file"], found["line"], found["severity"]) == ("src/simple_cpu.v", 4, "error")
    assert "plus button" in found["hint"]
    for tool, at, top in (("verilator", TEST, "small_cpu_tb"), ("proof", PROOF, "small_cpu"),
                          ("chip", DESIGN, "small_cpu")):
        files = files_of(project, *(["tb/cpu_test.sv"] if at == TEST else []))
        assert before_start(project, projects, files, tool, at, top).line == 4


def test_a_data_file_of_the_test_in_another_folder_is_offered_for_the_list(cpu) -> None:
    project, projects, write = cpu
    write(**{"data/golden.hex": "01\n", "tb/cpu_test.sv": BENCH.replace(
        "initial", 'reg [7:0] g [0:0];\n  initial $readmemh("golden.hex", g);\n  initial', 1)})
    [found] = everything(project, projects)
    assert found["message"] == (
        "The data file golden.hex lies in data/. A simulation finds it there only when it is on "
        "the project's list. Add it to the list.")
    assert (found["useFile"], found["useFor"], found["line"]) == ("data/golden.hex", "data", 5)
    project.descriptor["design"]["dependencies"] = ["data/golden.hex"]
    assert everything(project, projects) == []


def test_a_data_file_of_the_chip_in_another_folder_has_to_move(cpu) -> None:
    """The chip build reads it only beside the source or under its path, listed or not."""
    project, projects, write = cpu
    root = Path(project.root)
    write(**{"data/inst_data.mem": "00000001\n"})
    (root / "inst_data.mem").unlink()
    [found] = everything(project, projects)
    assert found["message"] == (
        "The data file inst_data.mem lies in data/, and the chip build does not look there. Move "
        "it beside src/simple_cpu.v.")
    assert "useFile" not in found


@pytest.mark.parametrize("line", [
    '// initial $readmemh("gone.hex", mem);', '/* $readmemh("gone.hex", mem); */',
    '`ifdef NEVER\n  initial $readmemh("gone.hex", mem);\n`endif',
    'string f = "gone.hex"; initial $readmemh(f, mem);',
    'initial $readmemh({"go", "ne.hex"}, mem);', 'initial $readmemh(`ROM_FILE, mem);',
    'initial $readmemh("C:/elsewhere/gone.hex", mem);',
])
def test_what_cannot_be_known_or_is_not_read_is_not_called_missing(cpu, line) -> None:
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": CPU.replace("  assign d", f"  {line}\n  assign d")})
    assert everything(project, projects) == []


def chip(project, projects) -> list[str]:
    """What the chip build is told: "error" stops it."""
    return [one.reason.severity for one in
            findings(project, projects, files_of(project), "chip", DESIGN, "small_cpu")]


ROM = '  initial $readmemh("gone.hex", mem);\n'
OFF, ON = "// synthesis translate_off\n", "// synthesis translate_on\n"


@pytest.mark.parametrize("text", [
    OFF + ROM + ON,
    "// synopsys translate_off\n" + ROM + "// synopsys translate_on\n",
    "//synopsys translate_off\n" + ROM + ON,                          # the two words can be mixed
    "/* synthesis translate_off */\n" + ROM + "/* synthesis translate_on */\n",
    "//\t synthesis \t translate_off \t\r\n" + ROM + ON,
    "  reg z; // synthesis translate_off\n" + ROM + ON,
    OFF + "`ifdef NEVER\n" + ON + "`endif\n" + ROM + ON,              # that one does not end it
    '`include "off.vh"\n' + ROM + ON,
    OFF + '`include "names.vh"\n' + ON + "`ifndef FROM_HEADER\n" + ROM + "`endif\n",
])
def test_what_yosys_leaves_out_stops_no_chip_build(cpu, text) -> None:
    """Every case went through the real Yosys 0.62 without the file. The build was refused, and
    nobody could repair it: the design is right."""
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": CPU.replace("  assign d", text + "  assign d"),
             "src/off.vh": OFF, "src/names.vh": "`define FROM_HEADER\n"})
    assert chip(project, projects) == []
    for tool in ("yosys", "proof"):    # the same tool, and its -formal does the same
        assert findings(project, projects, files_of(project), tool, DESIGN, "small_cpu") == []


def test_a_missing_include_in_a_region_stops_only_what_verilator_reads_first(cpu) -> None:
    """Yosys skips it. The chip build of LibreLane begins with Verilator, which ends there with
    "Cannot find include file" (5.020, 5.044 and 5.054)."""
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": CPU.replace(
        "  assign d", OFF + '`include "gone.vh"\n' + ON + "  assign d")})
    assert chip(project, projects) == ["error"]
    for tool in ("yosys", "proof"):
        assert findings(project, projects, files_of(project), tool, DESIGN, "small_cpu") == []
    asic = project.descriptor["asic"]
    asic["overrides"] = {"RUN_LINTER": False}
    assert chip(project, projects) == []
    project.descriptor["asic"] = asic | {"overrides": {}, "flow": "orfs"}
    assert chip(project, projects) == []


@pytest.mark.parametrize("text", [
    "// pragma translate_off\n" + ROM + "// pragma translate_on\n",
    "// synthesis translate_off for simulation\n" + ROM + ON,
    "// SYNTHESIS TRANSLATE_OFF\n" + ROM + "// SYNTHESIS TRANSLATE_ON\n",
    "// synthesis synthesis_off\n" + ROM, "// a synthesis translate_off\n" + ROM + ON,
    '  initial $display("// synthesis translate_off");\n' + ROM,
    "/// synthesis translate_off\n" + ROM + ON, "// synthesis: translate_off\n" + ROM + ON,
    "`ifdef NEVER\n" + OFF + "`endif\n" + ROM,
    OFF + "`define SIM\n" + ON + "`ifdef SIM\n" + ROM + "`endif\n",
    OFF + ON + ROM,
])
def test_what_yosys_reads_all_the_same_still_stops_the_chip_build(cpu, text) -> None:
    """The real Yosys ended here with "Can not open file"."""
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": CPU.replace("  assign d", text + "  assign d")})
    assert chip(project, projects) == ["error"]


def test_two_directives_on_one_line_stop_nothing(cpu) -> None:
    """The check reads line by line, so what the second one ends is not known to it. It took the
    whole rest of the file for left out, and said that there is no module."""
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": "`ifdef FOO module x(); endmodule `endif\n" + CPU})
    assert chip(project, projects) == []
    assert simulation(project, projects) == []


def test_a_region_ends_with_its_file_and_hides_the_module_at_the_top(cpu) -> None:
    project, projects, write = cpu
    write(**{"src/a.v": OFF + "module z; endmodule\n", "src/b.v": CPU})
    (Path(project.root) / "src/simple_cpu.v").unlink()
    design = project.descriptor["design"]
    design["sources"] = ["src/a.v", "src/b.v"]
    assert chip(project, projects) == []
    write(**{"src/a.v": "module other(input a); endmodule\n", "src/b.v": OFF + CPU + ON})
    [found] = findings(project, projects, design["sources"], "chip", DESIGN, "small_cpu")
    assert found.reason.message.startswith("No file of the design has the module small_cpu.")
    # A simulator reads the same file as it stands.
    assert findings(project, projects, design["sources"], "icarus", DESIGN, "small_cpu") == []


def under(name: str, word: str = "ifndef") -> str:
    return CPU.replace("  assign d", f"`{word} {name}\n{ROM}`endif\n  assign d")


@pytest.mark.parametrize("name", ["__librelane__", "__pnr__", "PDK_ihp_sg13g2",
                                  "SCL_sg13g2_stdcell", "MINE", "SYNTHESIS"])
def test_the_chip_build_knows_the_names_that_librelane_defines(cpu, name) -> None:
    project, projects, write = cpu
    asic = project.descriptor["asic"]
    asic |= {"pdk": "ihp-sg13g2", "scl": "sg13g2_stdcell", "overrides": {
        "VERILOG_DEFINES": ["MINE=1"]}}
    write(**{"src/simple_cpu.v": under(name)})
    assert chip(project, projects) == []
    write(**{"src/simple_cpu.v": under(name, "ifdef")})
    assert chip(project, projects) == ["error"]
    write(**{"src/simple_cpu.v": f"`ifdef {name}\n{CPU}`endif\n"})   # the module at the top
    assert chip(project, projects) == []
    # The build for ASAP7 has none of them, but Yosys' own.
    asic["flow"] = "orfs"
    assert chip(project, projects) == ([] if name == "SYNTHESIS" else ["error"])


@pytest.mark.parametrize("name", ["__openlane__", "PDK_sky130B", "NEVER"])
def test_a_name_that_librelane_does_not_define_changes_nothing(cpu, name) -> None:
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": under(name)})
    assert chip(project, projects) == ["error"]


def test_a_name_that_only_the_tools_know_is_a_warning(cpu) -> None:
    """LibreLane 3.1 gives the library of the pads as PAD_<name>, which stands in its kit."""
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": under("PAD_sg13g2_io")})
    assert chip(project, projects) == ["warning"]
    write(**{"src/simple_cpu.v": f"`ifdef PAD_sg13g2_io\n{CPU}`endif\n"})
    assert chip(project, projects) == []


def test_a_data_file_named_by_a_parameter_is_used_and_never_called_missing(cpu) -> None:
    """Who uses the module can give the parameter another value, so its own value is no claim."""
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": CPU.replace(
        "module rom (", 'module rom #(parameter W = 8, parameter FILE = "inst_data.mem") (')
        .replace('"inst_data.mem", mem', "FILE, mem")})
    assert set(run_places(project, projects)[0]) == {"inst_data.mem"}
    assert "inst_data.mem" in dependencies(project, projects, ["src/simple_cpu.v"])[0]
    (Path(project.root) / "inst_data.mem").unlink()
    assert everything(project, projects) == []


def test_a_module_with_an_unusual_header_is_there(cpu) -> None:
    project, projects, write = cpu
    write(**{"tb/cpu_test.sv": "`ifdef NEVER\n`endif\n(* keep *) module automatic small_cpu_tb\n  "
             "import kit::*;\n  #(parameter type T = logic);\n  initial $finish;\nendmodule\n"})
    assert simulation(project, projects) == []


def test_a_file_that_the_test_writes_itself_is_not_missing(cpu) -> None:
    project, projects, write = cpu
    write(**{"tb/cpu_test.sv": BENCH.replace("  initial #10", '  reg [7:0] g [0:0];\n  initial '
             'begin $writememh("out.hex", g); $readmemh("out.hex", g); end\n  initial #10')})
    assert everything(project, projects) == []


def test_a_line_that_may_not_run_is_a_warning_and_stops_nothing(cpu) -> None:
    project, projects, write = cpu
    write(**{"tb/cpu_test.sv": BENCH.replace("  initial #10", '  reg [7:0] g [0:0];\n  initial '
             'if ($test$plusargs("g")) $readmemh("golden.hex", g);\n  initial #10')})
    [found] = simulation(project, projects)
    assert found.reason.severity == "warning"
    assert found.reason.message.endswith(
        "This line runs only in some cases, so the run starts all the same.")
    assert before_start(project, projects, files_of(project, "tb/cpu_test.sv"), "verilator", TEST,
                        "small_cpu_tb") is None


def test_a_name_with_other_capitals_is_not_used(cpu) -> None:
    """Windows finds it, the Linux of the chip build does not."""
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": CPU.replace("inst_data.mem", "Inst_Data.mem")})
    [found] = findings(project, projects, files_of(project), "chip", DESIGN, "small_cpu")
    assert found.reason.severity == "error" and "inst_data.mem" in found.reason.message


# ---------------------------------------------------------------------------- the included files


def test_an_include_that_is_nowhere_and_one_in_another_folder(cpu) -> None:
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": '// first line\n`include "widths.vh"\n' + CPU})
    [found] = everything(project, projects)
    assert found["message"] == ("src/simple_cpu.v includes widths.vh, which was not found. Put the "
                                "file beside src/simple_cpu.v.")
    assert (found["line"], found["severity"]) == (2, "error")
    write(**{"headers/widths.vh": "`define W 8\n"})
    [found] = everything(project, projects)
    assert (found["useFile"], found["useFor"]) == ("headers", "headers")
    project.descriptor["design"]["includeDirs"] = ["headers"]
    assert everything(project, projects) == []


def test_an_include_beside_its_source_is_found_by_the_simulators_too(cpu) -> None:
    """Yosys looks there by itself, Verilator and Icarus only when they are told (measured with
    Verilator 5.020, Icarus 12.0 and Yosys 0.62)."""
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": '`include "widths.vh"\n' + CPU, "src/widths.vh": "`define W 8\n"})
    assert everything(project, projects) == []
    assert beside_folders(project, projects, ["src/simple_cpu.v"]) == ["src"]
    runtime = Quiet()
    job(RtlLintAdapter(runtime, projects), project)
    assert "-Isrc" in runtime.commands[0]
    # Already on the list: nothing is said twice.
    project.descriptor["design"]["includeDirs"] = ["src"]
    assert beside_folders(project, projects, ["src/simple_cpu.v"]) == []
    assert compiler_options(project.descriptor["design"], []) == ["-Isrc"]


def test_two_files_with_one_name_are_never_mixed_up(cpu) -> None:
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": '`include "widths.vh"\n' + CPU, "src/widths.vh": "`define W 8\n",
             "tb/cpu_test.sv": '`include "widths.vh"\n' + BENCH, "tb/widths.vh": "`define W 9\n"})
    assert beside_folders(project, projects, ["src/simple_cpu.v", "tb/cpu_test.sv"]) == []


# ---------------------------------------------------------------------- the runs themselves stop


def job(adapter, project, kind="rtl_lint"):
    async def quiet(*_words):
        return None

    record = Job(id="check-1", kind=kind, projectRoot=project.root, projectName="Small")
    return asyncio.run(adapter.run(record, project, asyncio.Event(), quiet, quiet)), record


@pytest.mark.parametrize("adapter", [VerilatorAdapter, IcarusAdapter])
async def test_a_simulation_with_a_wrong_top_starts_nothing(cpu, adapter) -> None:
    project, projects, _write = cpu
    project.descriptor["simulation"]["top"] = "cpu_tb"
    runtime = Quiet()
    manager = JobManager(adapter(runtime, projects), EventHub(), projects)
    ended = await manager.wait((await manager.create_simulation(project)).id)
    assert ended.status == "failed" and ended.commands == []
    assert runtime.commands == []
    assert ended.error.endswith("(Nothing was started)")
    assert ended.errorDetails.hint.startswith("Take small_cpu_tb as the top module")


@pytest.mark.parametrize("adapter", [
    lambda runtime, projects: RtlLintAdapter(runtime, projects),
    lambda runtime, projects: DigitalAdapter(runtime, projects, "cdc"),
    lambda runtime, projects: DigitalAdapter(runtime, projects, "constraints"),
    lambda runtime, projects: DigitalAdapter(runtime, projects, "formal"),
])
def test_the_lint_and_the_checks_of_yosys_say_it_before_they_start(cpu, adapter) -> None:
    project, projects, _write = cpu
    project.descriptor["design"]["top"] = "top"
    project.descriptor["digitalVerification"]["formal"]["top"] = "top"
    runtime = Quiet()
    with pytest.raises(SimulationFailed) as refused:
        job(adapter(runtime, projects), project)
    assert runtime.commands == [] and "has the module top." in str(refused.value)
    assert "src/simple_cpu.v has rom and small_cpu." in str(refused.value)


def test_the_comparison_says_which_of_the_two_designs_lacks_its_top(cpu) -> None:
    project, projects, _write = cpu
    project.descriptor["digitalVerification"]["equivalence"] = {
        "referenceSources": ["src/simple_cpu.v"], "referenceTop": "golden",
        "candidateSources": ["src/simple_cpu.v"], "candidateTop": "small_cpu"}
    adapter = DigitalAdapter(Quiet(), projects, "equivalence")
    with pytest.raises(SimulationFailed, match="No file of the reference design has the module"):
        job(adapter, project)


def test_the_lint_needs_no_contents_of_memories(cpu) -> None:
    project, projects, _write = cpu
    (Path(project.root) / "inst_data.mem").unlink()
    runtime = Quiet()
    job(RtlLintAdapter(runtime, projects), project)
    assert len(runtime.commands) == 1


def test_another_name_than_the_file_is_a_quiet_note_of_the_lint(cpu) -> None:
    project, projects, _write = cpu
    log = []

    class Verilator(Quiet):
        async def run(self, command, cwd, on_output, cancel):
            await on_output("%Warning-DECLFILENAME: src/simple_cpu.v:8:8: Filename 'simple_cpu' "
                            "does not match MODULE name: 'small_cpu'")
            return await super().run(command, cwd, on_output, cancel)

    async def on_log(line):
        log.append(line)

    async def quiet(*_words):
        return None

    asyncio.run(RtlLintAdapter(Verilator(), projects).run(
        Job(id="check-1", kind="rtl_lint", projectRoot=project.root, projectName="Small"),
        project, asyncio.Event(), quiet, on_log))
    report = json.loads((Path(project.root) / ".wafersmith/runs/check-1/rtl-lint.json")
                        .read_text())
    assert (report["status"], report["passed"], report["diagnostics"]) == ("clean", True, [])
    assert [item["line"] for item in report["fileNames"]] == [8]   # what was not counted is said
    assert any("another name than its file, which is allowed" in line for line in log)


class Flow:
    id = "librelane"
    started = False

    async def probe(self, pdk, scl):
        return FlowAdapterStatus(id="librelane", name="LibreLane", available=True,
                                 toolAvailable=True, pdkAvailable=True, version="test",
                                 detail="Test", pdk=pdk, scl=scl, pdkRoot="/pdk")

    async def run(self, *_words):
        self.started = True


async def test_the_chip_build_is_refused_before_there_is_a_run(cpu) -> None:
    project, projects, write = cpu
    flow = Flow()
    manager = FlowJobManager(flow, EventHub(), projects, [("synthesis", "Synthesis")])
    (Path(project.root) / "inst_data.mem").unlink()
    with pytest.raises(ProjectError, match=r"src/simple_cpu.v, line 4: The data file "
                       r"inst_data.mem was not found"):
        await manager.create(project)
    write(**{"inst_data.mem": "00000001\n"})
    project.descriptor["design"]["top"] = "chip"
    with pytest.raises(ProjectError, match="No file of the design has the module chip"):
        await manager.create(project)
    assert not flow.started and not (Path(project.root) / ".wafersmith" / "runs").exists()
    project.descriptor["design"]["top"] = "small_cpu"
    assert (await manager.wait((await manager.create(project)).id)).status == "succeeded"


async def test_the_learning_build_gets_the_files_that_the_sources_read(cpu) -> None:
    project, projects, write = cpu
    write(**{"src/simple_cpu.v": '`include "widths.vh"\n' + CPU, "src/widths.vh": "`define W 8\n"})
    project.descriptor["asic"]["pdk"] = "asap7"
    adapter = OrfsAdapter(Quiet(), projects)
    with pytest.raises(Exception, match="no 6_final.gds"):
        await adapter.run(Job(id="asic-1", kind="asic_flow", projectRoot=project.root,
                              projectName="Small"), project, asyncio.Event(), *[_nothing] * 2)
    placed = Path(project.root) / ".wafersmith/runs/asic-1/design/src"
    assert sorted(path.name for path in placed.iterdir()) == [
        "inst_data.mem", "simple_cpu.v", "widths.vh"]


async def test_the_learning_build_leaves_out_a_listed_file_that_no_source_names(cpu) -> None:
    """Its one folder has no place for two files of one name. That matters only for a file that a
    source reads: two notes of one name stopped the build."""
    project, projects, write = cpu
    write(**{"a/notes.txt": "1\n", "b/notes.txt": "2\n", "info.yaml": "x\n",
             "config.json": "{}\n"})
    project.descriptor["asic"]["pdk"] = "asap7"
    project.descriptor["design"]["dependencies"] = [
        "a/notes.txt", "b/notes.txt", "config.json", "docs/gone.txt", "info.yaml"]
    log: list[str] = []

    async def note(line: str) -> None:
        log.append(line)

    def build():
        return OrfsAdapter(Quiet(), projects).run(
            Job(id="asic-1", kind="asic_flow", projectRoot=project.root, projectName="Small"),
            project, asyncio.Event(), _nothing, note)

    with pytest.raises(Exception, match="no 6_final.gds"):
        await build()
    placed = Path(project.root) / ".wafersmith/runs/asic-1/design/src"
    assert sorted(path.name for path in placed.iterdir()) == [
        "config.json", "info.yaml", "inst_data.mem", "notes.txt", "simple_cpu.v"]
    assert (placed / "notes.txt").read_text(encoding="utf-8") == "1\n"
    assert [line for line in log if "leaves out" in line] == [
        "[nanomuck] This build leaves out b/notes.txt: no source names it, and its one folder has "
        "no place for a second file of that name.",
        "[nanomuck] This build leaves out docs/gone.txt: no source names it, and it is not in the "
        "project folder."]
    # A file that a source reads is never left out.
    write(**{"src/simple_cpu.v": '`include "../b/notes.txt"\n' + CPU, "b/notes.txt": "\n"})
    with pytest.raises(FlowFailed, match="puts every file into one folder"):
        await build()


async def _nothing(*_words) -> None:
    return None


# ------------------------------------------------------------------------ Problems and settings


def saved(project, projects) -> str:
    path = Path(project.descriptorPath)
    path.write_text(json.dumps(project.descriptor), encoding="utf-8")
    return str(path)


def listed(project, projects, **run) -> list[dict]:
    """What Problems says, with a failed run in the project when one is given."""
    path = saved(project, projects)
    if run:
        opened = projects.open(path)
        folder = Path(project.root) / ".wafersmith" / "runs" / run["id"]
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "job.json").write_text(json.dumps({
            "status": "failed", "projectRoot": project.root, "projectName": "Small",
            "createdAt": "2026-12-23T00:00:00Z",
            "inputFingerprint": projects.input_fingerprint(opened),
            "settingsDigest": settings_digest(opened.descriptor, run["kind"]), **run}),
            encoding="utf-8")
    answer = TestClient(app).get("/api/v1/projects/overview", params={"descriptorPath": path})
    assert answer.status_code == 200, answer.text
    return answer.json()["problems"]


def test_problems_offers_the_top_before_and_after_a_run(cpu) -> None:
    project, projects, _write = cpu
    project.descriptor["simulation"]["top"] = "cpu_tb"
    offer = {"at": TEST, "names": ["small_cpu_tb"]}
    [before] = [one for one in listed(project, projects) if one["severity"] == "error"]
    assert (before["source"], before["useTop"]) == ("design", offer)
    assert before["message"].startswith("No file of the simulation has the module cpu_tb.")
    reason = simulation(project, projects)[0].reason
    [after] = [one for one in listed(
        project, projects, id="sim-1", kind="simulation", error=f"{reason.message} (Nothing)",
        errorDetails={"message": reason.message, "hint": reason.hint, "action": reason.action})
        if one["severity"] == "error"]
    # The refused run says it now, with the same offer; the same words do not stand there twice.
    assert (after["job"], after["useTop"], after["message"]) == ("sim-1", offer, reason.message)


def test_the_design_index_offers_the_top_as_well(cpu) -> None:
    project, projects, _write = cpu
    project.descriptor["design"]["top"] = "top"
    [index] = [one for one in hierarchy(project, projects)["problems"]
               if one["severity"] == "error"]
    assert index["message"] == "The design top top is not defined in the sources"
    assert index["useTop"] == OFFER_CPU["useTop"]
    assert "src/simple_cpu.v has rom and small_cpu." in index["hint"]
    reason = before_start(project, projects, files_of(project), "verilator", DESIGN, "top")
    found = [one for one in listed(
        project, projects, id="lint-1", kind="rtl_lint", error=f"{reason.message} (Nothing)",
        errorDetails={"message": reason.message, "hint": reason.hint, "action": reason.action})
        if one["severity"] == "error"]
    assert [(one.get("job"), one["useTop"]) for one in found] == [
        (None, OFFER_CPU["useTop"]), ("lint-1", OFFER_CPU["useTop"])]


def test_the_settings_get_every_module_with_its_file_and_its_kind(cpu) -> None:
    project, projects, write = cpu
    write(**{"spare/adder.sv": "module adder (input a, output y); endmodule\n"})
    answer = TestClient(app).get("/api/v1/projects/modules", params={
        "descriptorPath": saved(project, projects)})
    assert answer.status_code == 200, answer.text
    said = answer.json()
    assert (said["complete"], said["included"]) == (True, [])
    assert {(one["name"], one["file"], one["test"], one["used"]) for one in said["modules"]} == {
        ("rom", "src/simple_cpu.v", False, True), ("small_cpu", "src/simple_cpu.v", False, False),
        ("small_cpu_tb", "tb/cpu_test.sv", True, False), ("adder", "spare/adder.sv", False, False)}
    write(**{"spare/macro.sv": "`define M(n) module n; endmodule\n`M(hidden)\n",
             "src/top.v": '`include "parts.vh"\n', "src/parts.vh": "module part; endmodule\n"})
    said = project_modules(project, projects)
    assert (said["complete"], said["included"]) == (False, ["src/parts.vh"])


def test_no_sample_project_is_refused() -> None:
    """The samples build and simulate; each finding here would be a false one."""
    projects, seen = ProjectService(), 0
    for path in sorted((Path(__file__).parents[2] / "examples").glob("*/*.sbproj")):
        project = projects.open(str(path))
        assert open_points(project, projects) == [], path.name
        seen += 1
    assert seen > 20
