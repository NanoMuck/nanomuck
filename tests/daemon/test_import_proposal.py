"""What the form of the RTL import fills in by itself, and that an import takes it as it is."""

import os

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from nanomuckd import import_proposal
from nanomuckd.hdl import include_target
from nanomuckd.import_proposal import build_router, propose
from nanomuckd.interop import import_rtl, portability
from nanomuckd.models import RtlImportRequest
from nanomuckd.overview import overview
from nanomuckd.projects import ProjectError, ProjectService

TOP = ('`include "width.vh"\nmodule top import types_pkg::*; (input clk, input rst, output led);\n'
       '  initial $readmemh("level.mem", table_);\n'
       "  blink #(.N(4)) u_blink (.clk(clk), .q(led)); // old u_old ();\nendmodule\n")
BOARD = ("# create_clock -period 5 [get_ports old]\n"
         "set_property PACKAGE_PIN W5 [get_ports clk]\n"
         "create_clock -add -name sys \\\n  -period 8.00 -waveform {0 4} [get_ports {clk}];\n")


def write(root, files):
    for name, text in files.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text)


@pytest.fixture
def folder(tmp_path):
    write(tmp_path, {
        "rtl/top.v": TOP,
        "rtl/a_blink.sv": "module blink #(parameter N = 1)(input clk, output q);\n"
                          "  import types_pkg::*;\nendmodule\n",
        "rtl/zz_types.sv": "package types_pkg; typedef logic [7:0] byte_t; endpackage\n",
        "rtl/level.mem": "01\n", "inc/width.vh": "`define WIDTH 8\n",
        "tb/top_tb.v": "module top_tb; reg clk; top dut (.clk(clk)); clock_model m (clk);\n"
                       '  initial $readmemb("golden.txt", g);\nendmodule\n',
        "tb/clock_model.v": "module clock_model(output clk); endmodule\n", "tb/golden.txt": "1\n",
        "board.xdc": BOARD, "work.runs/top_netlist.v": "module other(input a); endmodule\n",
        ".hidden/other.v": "module hidden(input a); endmodule\n"})
    return tmp_path


def test_a_folder_gives_files_top_and_clock(folder):
    assert propose(str(folder)) == {"notes": [], "tops": [{
        "top": "top", "sources": ["rtl/zz_types.sv", "rtl/a_blink.sv", "rtl/top.v"],
        "testbenches": ["tb/clock_model.v", "tb/top_tb.v"], "testbenchTop": "top_tb",
        "includeDirs": ["inc"], "dependencies": ["rtl/level.mem", "tb/golden.txt"],
        "clockPort": "clk", "clockPeriodNs": 8.0, "notes": []}]}


def test_the_import_takes_the_proposal_as_it_is(folder):
    before = {path for path in folder.rglob("*")}
    [found] = propose(str(folder))["tops"]
    assert {path for path in folder.rglob("*")} == before
    del found["notes"]
    service = ProjectService()
    project = import_rtl(RtlImportRequest(root=str(folder), name="Demo", **found), service)
    codes = [one["code"] for one in portability(project, service)["findings"]]
    assert not {"memory-file", "dependency", "top", "testbench", "missing-file"} & set(codes)


def test_two_tops_are_both_offered_the_larger_design_first(tmp_path):
    write(tmp_path, {
        "adder.v": "module adder(input a); endmodule\n",
        "uart.v": "module uart(input clk); fifo f (); clk_wiz_0 pll (); endmodule\n",
        "fifo.v": "module fifo(input clk); endmodule\n",
        "adder_tb.v": "module adder_tb; adder dut (); endmodule\n"})
    uart, adder = propose(str(tmp_path))["tops"]
    assert (uart["top"], uart["sources"], uart["testbenches"], uart["testbenchTop"]) == (
        "uart", ["fifo.v", "uart.v"], [], None)
    assert uart["notes"] == [
        "No testbench was found: the simulation has nothing that checks the design.",
        "No file that was read has the module clk_wiz_0."]
    assert (adder["top"], adder["sources"], adder["testbenchTop"]) == (
        "adder", ["adder.v"], "adder_tb")


def test_a_missing_module_with_a_similar_name_is_named_as_it_is_written(tmp_path):
    def missing(files, name="cpu"):
        write(tmp_path, files)
        [top] = [one for one in propose(str(tmp_path))["tops"] if one["top"] == name]
        return [note for note in top["notes"] if note.startswith("No file that was read")]

    assert missing({
        "cpu.v": "module cpu(input clk); fifo_syncc f (); clk_wiz_0 pll (); endmodule\n",
        "fifo.v": "module fifo_sync(input clk); endmodule\n",
        "cpu_tb.v": "module cpu_tb; cpu dut (); endmodule\n"}) == [
        "No file that was read has the module fifo_syncc, clk_wiz_0. Did you mean fifo_sync for "
        "fifo_syncc?"]
    assert missing({"cpu.v": "module cpu(input clk); fifo_syncc f (); endmodule\n"}) == [
        "No file that was read has the module fifo_syncc. Did you mean fifo_sync?"]
    # Neither the test nor a module that needs the missing one can be meant.
    assert missing({
        "cpu.v": "module cpu(input clk); cpu_core c (); endmodule\n",
        "wrap.v": "module cpu_cores(input clk); cpu u (); endmodule\n",
        "cpu_tb.v": "module cpu_core_tb; cpu_cores dut (); endmodule\n"}, "cpu_cores") == [
        "No file that was read has the module cpu_core."]


def test_what_cannot_be_decided_is_said(tmp_path):
    write(tmp_path, {
        "a/top.v": "module top(input clk, input clk2);\n"
                   'initial $readmemh("gone.hex", x);\nendmodule',
        "b/top.v": "module top(input clk); endmodule\n", "old.vhd": "entity old is end;",
        "check_top.sv": "module check_top; top dut (); endmodule\n",   # a test by what it does
        "tb_top.sv": "module tb_top; top dut (); endmodule\n",
        "pins.sdc": "create_clock -period 10 [get_ports clk2]\n"
                    "create_clock [get_ports clk] -period 20\n"
                    "create_clock -period 5 [get_ports x]"})
    found = propose(str(tmp_path))
    assert found["notes"] == [
        "VHDL files are left out, for example old.vhd: this import takes Verilog and "
        "SystemVerilog.",
        "More than one file has the module top: a/top.v, b/top.v. a/top.v is filled in."]
    [top] = found["tops"]
    assert (top["testbenches"], top["clockPort"], top["clockPeriodNs"]) == (
        ["tb_top.sv"], "clk2", 10.0)
    assert top["notes"] == [
        "More than one testbench uses top: tb_top, check_top. tb_top is filled in.",
        "Not in the folder, but read by the design or its test: gone.hex.",
        "The design has more than one clock: clk2, clk. clk2 is filled in."]


def test_every_test_of_the_same_name_is_looked_at(tmp_path):
    """As in PicoRV32: many files have a module testbench. The form took the first one that it read
    for the only one, and said of the board hx8kdemo that it has no test."""
    for name, text in {
        "soc/core.v": "module core(input clk);\nendmodule\n",
        "soc/board.v": "module board(input clk);\n  core c(.clk(clk));\nendmodule\n",
        "soc/other.v": "module other(input clk);\n  core c(.clk(clk));\nendmodule\n",
        "soc/board_tb.v": "module testbench;\n  reg clk;\n  board b(.clk(clk));\nendmodule\n",
        "soc/other_tb.v": "module testbench;\n  reg clk;\n  other o(.clk(clk));\nendmodule\n",
        "a_first_tb.v": "module testbench;\n  reg clk;\n  core c(.clk(clk));\nendmodule\n",
    }.items():
        (tmp_path / name).parent.mkdir(exist_ok=True)
        (tmp_path / name).write_text(text, encoding="utf-8")
    found = propose(str(tmp_path))
    assert found["notes"] == []  # each one belongs to another circuit; none was left out
    assert [(top["top"], top["testbenches"], top["testbenchTop"], top["notes"])
            for top in found["tops"]] == [
        ("board", ["soc/board_tb.v"], "testbench", []),
        ("other", ["soc/other_tb.v"], "testbench", [])]


def test_a_test_with_the_name_of_another_file_is_not_called_the_one_that_was_taken(tmp_path):
    write(tmp_path, {"a_tb.v": "module testbench; top t(); endmodule\n",
                     "proof.v": "module testbench(input clk); part p(); endmodule\n",
                     "top.v": "module top(input clk); part p(); endmodule\n",
                     "part.v": "module part; endmodule\n"})
    assert propose(str(tmp_path))["notes"] == [
        "More than one file has the module testbench: a_tb.v, proof.v."]


def test_two_tests_of_the_same_name_for_one_circuit_are_told_apart(tmp_path):
    """The one that uses the circuit itself goes first, then the one beside it."""
    top = "module top(input clk);\n  part p(.clk(clk));\nendmodule\n"
    bench = "module testbench;\n  reg clk;\n  {} u(.clk(clk));\nendmodule\n"
    for name, text in {"rtl/top.v": top, "rtl/part.v": "module part(input clk);\nendmodule\n",
                       "rtl/wrap_tb.v": bench.format("wrap"), "sim/run_tb.v": bench.format("top"),
                       "rtl/quick_tb.v": bench.format("top"),
                       "sim/wrap.v": "module wrap(input clk);\n  top t(.clk(clk));\nendmodule\n",
                       }.items():
        (tmp_path / name).parent.mkdir(exist_ok=True)
        (tmp_path / name).write_text(text, encoding="utf-8")
    found = propose(str(tmp_path))["tops"][0]
    assert (found["top"], found["testbenches"], found["testbenchTop"]) == (
        "top", ["rtl/quick_tb.v"], "testbench")
    assert found["notes"] == [
        "More than one testbench uses top: testbench (rtl/quick_tb.v), testbench (sim/run_tb.v), "
        "testbench (rtl/wrap_tb.v). testbench (rtl/quick_tb.v) is filled in."]


NO_TEST = "No testbench was found: the simulation has nothing that checks the design."
ALU = "module alu(input a, output b); endmodule\n"
COUNTER = ("module counter(input clk, output reg [3:0] q);\n"
           "  always @(posedge clk) q <= q + 1;\nendmodule\n")


def test_a_module_that_comes_in_by_include_is_not_listed_twice(tmp_path):
    write(tmp_path, {"rtl/top.v": '`include "../lib/part.v"\n'
                                  "module top(input c); part p (.c(c)); endmodule",
                     "lib/part.v": "module part(input c); half h (.c(c)); endmodule\n",
                     "lib/half.v": "module half(input c); endmodule\n"})
    [top] = propose(str(tmp_path))["tops"]
    assert (top["sources"], top["includeDirs"], top["notes"]) == (
        ["lib/half.v", "rtl/top.v"], ["rtl"], [NO_TEST])
    # What the program proposes, it can also work with.
    del top["notes"]
    service = ProjectService()
    project = import_rtl(RtlImportRequest(root=str(tmp_path), name="Demo", **top), service)
    assert "dependency" not in {one["code"] for one in portability(project, service)["findings"]}
    assert "lib/part.v" in service.input_fingerprint(project)
    assert overview(project, service)["problems"] == []


def test_a_test_that_includes_the_design_does_not_hide_it(tmp_path):
    write(tmp_path, {"counter.v": COUNTER,
                     "counter_tb.v": '`include "counter.v"\nmodule counter_tb; reg clk;\n'
                                     "  counter dut (clk, ); endmodule\n"})
    found = propose(str(tmp_path))
    [top] = found["tops"]
    assert (found["notes"], top["top"], top["sources"], top["testbenches"]) == (
        [], "counter", ["counter.v"], ["counter_tb.v"])
    assert top["notes"] == ["counter_tb.v includes counter.v, so a simulation gets that file "
                            "twice. Take the `include line out of counter_tb.v."]


def test_a_file_that_only_collects_the_others_does_not_hide_them(tmp_path):
    write(tmp_path, {"all.v": '`include "a.v"\n`include "b.v"\n',
                     "a.v": "module a(input c); b u (c); endmodule\n",
                     "b.v": "module b(input c); endmodule\n"})
    found = propose(str(tmp_path))
    [top] = found["tops"]
    assert (found["notes"], top["top"], top["sources"], top["notes"]) == (
        [], "a", ["b.v", "a.v"], [NO_TEST])


def test_an_included_part_is_not_called_missing_and_is_no_top(tmp_path):
    write(tmp_path, {"alu.v": ALU + "module spare(input a); endmodule\n",
                     "mul.vh": "module mul(input a); endmodule\n",
                     "top.v": '`include "alu.v"\n`include "mul.vh"\n'
                              "module top(input clk, output b); alu u (clk, b); mul m (clk);\n"
                              "endmodule\n",
                     "top_tb.v": "module top_tb; top dut (); alu model (); endmodule\n",
                     "width.vh": "`define W 4\n"})
    [top] = propose(str(tmp_path))["tops"]
    assert (top["top"], top["sources"], top["testbenches"], top["notes"]) == (
        "top", ["top.v"], ["top_tb.v"], [])
    for name in ("top.v", "top_tb.v"):   # a header may be read by both, a module may not
        write(tmp_path, {name: '`include "width.vh"\n' + (tmp_path / name).read_text()})
    assert propose(str(tmp_path))["tops"][0]["notes"] == []
    write(tmp_path, {"top_tb.v": '`include "alu.v"\n' + (tmp_path / "top_tb.v").read_text()})
    [note] = propose(str(tmp_path))["tops"][0]["notes"]
    assert note.startswith("top_tb.v includes alu.v, so a simulation gets that file twice.")


def test_the_include_of_another_test_takes_nothing_from_the_design(tmp_path):
    write(tmp_path, {"rtl/alu.v": ALU,
                     "rtl/top.v": "module top(input clk, output b); alu u (clk, b); endmodule\n",
                     "tb/alu_tb.v": '`include "../rtl/alu.v"\n'
                                    "module alu_tb; alu u (,); endmodule\n",
                     "tb/top_tb.v": "module top_tb; top u (,); endmodule\n"})
    [top] = propose(str(tmp_path))["tops"]
    assert (top["sources"], top["testbenches"], top["notes"]) == (
        ["rtl/alu.v", "rtl/top.v"], ["tb/top_tb.v"], [])


def test_a_circuit_and_its_test_in_one_file(tmp_path):
    write(tmp_path, {"counter.v": COUNTER + "module counter_tb; reg clk; counter dut (clk, );\n"
                                            "endmodule\n"})
    found = propose(str(tmp_path))
    [top] = found["tops"]
    assert (found["notes"], top["top"], top["sources"]) == ([], "counter", ["counter.v"])
    assert (top["testbenches"], top["testbenchTop"]) == ([], "counter_tb")
    assert top["notes"] == ["counter.v holds the circuit and its test. Put the test into a file of "
                            "its own."]


def test_a_design_in_a_folder_for_tests_is_offered(tmp_path):
    write(tmp_path, {"test/counter.v": COUNTER})
    found = propose(str(tmp_path))
    assert ([one["top"] for one in found["tops"]], found["notes"], found["tops"][0]["notes"]) == (
        ["counter"], [], [NO_TEST])


def test_an_include_that_leads_out_of_the_folder_is_named(tmp_path):
    write(tmp_path, {"shared/part.vh": "`define W 4\n",
                     "core/rtl/top.v": '`include "../../shared/part.vh"\n'
                                       "module top(input c); endmodule\n"})
    [top] = propose(str(tmp_path / "core"))["tops"]
    assert top["notes"] == [NO_TEST, (
        "rtl/top.v includes ../../shared/part.vh, which lies outside this folder. Choose the "
        "folder that holds both, or copy the file into this one.")]
    del top["notes"]
    service = ProjectService()
    project = import_rtl(RtlImportRequest(root=str(tmp_path / "core"), name="Demo", **top), service)
    with pytest.raises(ProjectError, match=r"rtl/top\.v includes \.\./\.\./shared/part\.vh, which "
                                           "lies outside the project folder"):
        portability(project, service)


def test_an_include_from_the_project_folder_is_named(tmp_path):
    write(tmp_path, {"rtl/defs.vh": "`define W 4\n",
                     "rtl/core.v": '`include "rtl/defs.vh"\nmodule core(input c); endmodule\n'})
    [top] = propose(str(tmp_path))["tops"]
    assert (top["includeDirs"], top["notes"]) == (["rtl"], [NO_TEST, (
        "rtl/core.v includes rtl/defs.vh. The file is there, but an include counts from an include "
        'folder, not from the project folder. Write "defs.vh" in rtl/core.v.')])


def test_an_include_may_go_up_but_not_out_of_the_project(tmp_path):
    write(tmp_path, {"secret.vh": "", "p/rtl/top.v": "module top(input c); endmodule\n",
                     "p/lib/part.vh": "", "p/inc/deep/x.vh": ""})
    service = ProjectService()
    project = import_rtl(RtlImportRequest(root=str(tmp_path / "p"), name="Demo", top="top",
                                          sources=["rtl/top.v"], includeDirs=["inc/deep"]), service)
    for wanted, file in {"../lib/part.vh": "lib/part.vh", "x.vh": "inc/deep/x.vh",
                         "../lib/gone.vh": None, "C:/gone/part.vh": None}.items():
        assert include_target(project, service, "rtl/top.v", wanted) == file, wanted
    for wanted in ("../../secret.vh", "../../gone.vh", "/secret.vh", "//server/share/x.vh",
                   "..\\..\\secret.vh", (tmp_path / "secret.vh").as_posix()):
        with pytest.raises(ProjectError, match="lies outside the project folder"):
            include_target(project, service, "rtl/top.v", wanted)


def test_modules_that_use_each_other_come_to_an_end(tmp_path):
    write(tmp_path, {"a.v": "module a(input c); b x (); a y (); endmodule\n",
                     "b.v": "module b(input c); c x (); endmodule\n",
                     "c.v": "module c(input c); b x (); endmodule\n"})
    [top] = propose(str(tmp_path))["tops"]
    assert top["sources"] == ["c.v", "b.v", "a.v"]


def test_links_out_of_the_folder_and_big_folders(tmp_path, monkeypatch):
    inside, outside = tmp_path / "in", tmp_path / "out"
    write(outside, {"far.v": "module far(input a); endmodule\n", "far.mem": "1\n"})
    write(inside, {"near.v": 'module near(input a); initial $readmemh("../out/far.mem", m);\n'
                             "endmodule"})
    try:
        os.symlink(outside, inside / "link", target_is_directory=True)
        os.symlink(outside / "far.v", inside / "far.v")
    except OSError:
        import _winapi
        _winapi.CreateJunction(str(outside), str(inside / "link"))
    [top] = propose(str(inside))["tops"]
    assert (top["top"], top["dependencies"]) == ("near", [])
    monkeypatch.setattr(import_proposal, "MOST_NAMES", 3)
    write(inside, {f"part{one}.v": f"module part{one}(input a); endmodule" for one in range(9)})
    found = propose(str(inside))
    assert len(found["tops"]) <= 3
    assert "Choose the folder of the design itself." in found["notes"][0]
    monkeypatch.setattr(import_proposal, "MOST_NAMES", 2000)
    monkeypatch.setattr(import_proposal, "MOST_BYTES", 100)
    write(inside, {"large.v": f"module large(input a); endmodule // {'x' * 100}"})
    assert "large.v is larger than 1 MB and was not read." in propose(str(inside))["notes"]


def test_a_folder_without_a_design_says_so(tmp_path):
    assert propose(str(tmp_path)) == {
        "tops": [], "notes": ["No Verilog or SystemVerilog design was found in this folder."]}
    with pytest.raises((ProjectError, OSError)):
        propose(str(tmp_path / "gone"))


def test_the_route_answers_and_refuses(folder):
    app = FastAPI()
    app.include_router(build_router())
    client, route = TestClient(app), "/api/v1/projects/import-proposal"
    assert client.post(route, json={"root": str(folder)}).json()["tops"][0]["top"] == "top"
    assert client.post(route, json={"root": str(folder / "rtl/top.v")}).status_code == 400
    assert client.post(route, json={"root": str(folder / "gone")}).status_code == 400
    assert client.post(route, json={"root": ""}).status_code == 422
