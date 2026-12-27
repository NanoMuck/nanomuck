"""Design hierarchy and connectivity indexed from the project's own RTL."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from nanomuckd import design_hierarchy
from nanomuckd.app import app
from nanomuckd.design_hierarchy import (
    design_needs,
    hierarchy,
    module_names,
    parse,
    preprocess,
    unlisted_modules,
)
from nanomuckd.projects import ProjectService

SOURCE = """
`define WIDTH 8
module top #(parameter N = 2) (input wire clk, input wire [7:0] a, output logic [7:0] y);
  wire [7:0] t; // a comment with child c_bad (.x(1));
  /* block comment: child c_bad2 (.x(1)); */
  child #(.W(`WIDTH)) u_a (.clk(clk), .d(a), .q(t));
`ifdef SYNTHESIS
  macro_cell m0 (.A(t), .Z(y));
`else
  child u_b (clk, t, y);
`endif
  genvar i;
  generate for (i = 0; i < N; i++) begin : g
    leaf u_leaf (.*);
  end endgenerate
  assign y2 = f(a);
endmodule

module child (clk, d, q);
  input clk;
  input [7:0] d;
  output reg [7:0] q;
  always @(posedge clk) q <= d;
endmodule
"""


def test_parse_finds_modules_ports_and_connections() -> None:
    synth = {module.name: module for module in parse(SOURCE, "top.sv", {"SYNTHESIS"})}
    top = synth["top"]
    assert [(p.name, p.direction, p.range) for p in top.ports] == [
        ("clk", "input", ""), ("a", "input", "[7:0]"), ("y", "output", "[7:0]")]
    assert [(i.name, i.module, i.line) for i in top.instances] == [
        ("u_a", "child", 6), ("m0", "macro_cell", 8), ("u_leaf", "leaf", 14)]
    assert top.instances[0].params == {"W": "`WIDTH"}
    assert top.instances[0].connections == {"clk": "clk", "d": "a", "q": "t"}
    assert top.instances[2].generated and top.instances[2].connections == {"*": "*"}
    child = synth["child"]                                   # non-ANSI ports
    assert [(p.name, p.direction, p.range) for p in child.ports] == [
        ("clk", "input", ""), ("d", "input", "[7:0]"), ("q", "output", "[7:0]")]
    sim = {module.name: module for module in parse(SOURCE, "top.sv", set())}
    assert [i.name for i in sim["top"].instances] == ["u_a", "u_b", "u_leaf"]
    assert sim["top"].instances[1].positional == ["clk", "t", "y"]


def test_preprocess_keeps_line_numbers_and_nests() -> None:
    text = "`ifdef A\nx\n`ifdef B\ny\n`else\nz\n`endif\n`elsif C\nw\n`else\nv\n`endif\n"
    assert preprocess(text, {"A"}).split("\n")[1:6] == ["x", "", "", "", "z"]
    assert preprocess(text, {"C"}).split("\n")[8] == "w"
    assert preprocess(text, set()).split("\n")[10] == "v"


def test_an_empty_frame_is_told_from_a_module_that_does_something() -> None:
    text = """
(* blackbox *) module ansi #(parameter W = 8) (input wire [W-1:0] a, inout wire b); endmodule
module automatic old (a, b); parameter P = 1; input a; inout b; wire b; endmodule : old
module drives (input a, output b); assign b = a; endmodule
module wired (input a, output b); wire b = a; endmodule
module holds (input a); generate if (1) begin ansi u (.a(a)); end endgenerate endmodule
`ifdef SIM
module skipped (input a); endmodule
`endif
macromodule bare; endmodule"""
    assert module_names(text, set()) == {"ansi": False, "old": False, "drives": True,
                                         "wired": True, "holds": True, "bare": False}
    # Nets without a value and attributes are no contents either; a value or a gate is.
    empty = ("supply1 vdd; supply0 vss;", "tri b; tri0 c; tri1 d;", "wand e; wor f;",
             "(* iopad = \"a;b\", keep *) (* x *) wire b;", "reg q; logic [3:0] r;",
             "timeunit 1ns; timeprecision 1ps;", "(* iopad *) input en; ;")
    filled = ("always @(*) q = a;", "(* keep *) assign b = a;", "reg q = 0;", "supply1 v = 1;",
              "and g (b, a);", "(* keep *) inv u (.a(a), .y(b));", "initial q = 0;",
              "tri b; assign b = a;")
    for body in (*empty, *filled):
        found = module_names(f"module m (a, b); input a; inout b; {body} endmodule", set())
        assert found == {"m": body in filled}, body
    assert "skipped" in module_names(text, {"SIM"})
    assert module_names("module", set()) == module_names("a; endmodule", set()) == {}


def test_riscv_tutorial_hierarchy_ties_macros_to_their_placement(tmp_path: Path) -> None:
    client = TestClient(app)
    created = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "RV", "template": "riscv-ooo"})
    path = created.json()["descriptorPath"]
    body = client.get("/api/v1/projects/hierarchy", params={"descriptorPath": path}).json()
    assert body["top"] == "chip_core" and body["issues"] == [] and body["warnings"] == []
    soc = body["tree"]["children"][0]
    assert (soc["instance"], soc["module"]) == ("u_soc", "asic_soc")
    ram = next(child for child in soc["children"] if child["instance"] == "u_ram")
    icopy = ram["children"][0]
    macro = next(child for child in icopy["children"] if child["instance"] == "b0_0")
    assert macro["kind"] == "macro" and macro["module"] == "gf180mcu_fd_ip_sram__sram512x8m8wm1"
    assert macro["placement"] == {"location": [560, 3530], "orientation": "N"}
    assert macro["connections"]["CLK"] == "clk" and macro["instantiatedAt"] > 0
    core = next(child for child in soc["children"] if child["instance"] == "u_core")
    assert core["file"] == "rtl/ooo/rv32_core.sv" and len(core["children"]) == 10
    sim = client.get("/api/v1/projects/hierarchy",
                     params={"descriptorPath": path, "view": "simulation"}).json()
    assert sim["top"] == "chip_tb" and sim["issues"] == [] and sim["unused"] == []
    dut = next(child for child in sim["tree"]["children"] if child["module"] == "chip_core")
    ram = next(child for child in dut["children"][0]["children"] if child["instance"] == "u_ram")
    assert not any(item["kind"] == "macro" for item in ram["children"][0]["children"])
    # A placement that names no instance is caught before a build, in the target panel too.
    descriptor = json.loads(Path(path).read_text(encoding="utf-8"))
    descriptor["target"]["srams"][0]["instance"] = "u_soc.u_ram.u_icopy.b9_9"
    Path(path).write_text(json.dumps(descriptor), encoding="utf-8")
    broken = client.get("/api/v1/projects/hierarchy", params={"descriptorPath": path}).json()
    assert ("target.srams u_soc.u_ram.u_icopy.b9_9: no such instance in chip_core"
            in broken["issues"])
    assert any("b1_0: SRAM macro has no placement" in issue for issue in broken["issues"])
    status = client.get("/api/v1/targets/waferspace", params={"descriptorPath": path}).json()
    assert any("b9_9" in error for error in status["errors"])


BENCH = """`timescale 1ns/1ps
module dice_tb;
  reg clk = 0, rst = 1; wire [2:0] face; integer i, errors = 0;
  dice #(.SEED(3)) dut (.clk(clk), .rst(rst), .face(face));
  watch u_watch (.clk(clk));
  always #5 clk = ~clk;
  task check(input [2:0] want); if (face !== want) begin errors = errors + 1; end endtask
  task automatic pulse(int n); repeat (n) @(posedge clk); endtask
  initial begin : run
    $dumpfile("wave.vcd"); $dumpvars(0, dice_tb);
    pulse (2); rst = 0; #1 check (3'd1);
    for (i = 0; i < 6; i = i + 1) begin @(negedge clk); wait (face != 0); check(face); end
    if (errors == 0) $display("PASS"); else $fatal(1, "FAIL");
    $finish;
  end
endmodule
module watch (input clk); endmodule
"""


def _dice(tmp_path: Path, **design: Any) -> tuple[ProjectService, Any, Path]:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Dice", "counter")
    root, path = Path(project.root), Path(project.descriptorPath)
    (root / "rtl").mkdir()
    (root / "rtl" / "dice.v").write_text(
        "module dice #(parameter SEED = 1) (input clk, input rst, output [2:0] face);\n"
        "  lfsr u_lfsr (.clk(clk), .q(face));\nendmodule\n", encoding="utf-8")
    (root / "rtl" / "lfsr.v").write_text(
        "module lfsr (input clk, output [2:0] q); assign q = 1; endmodule\n"
        "module spare; endmodule\n", encoding="utf-8")
    (root / "tb" / "dice_tb.v").write_text(BENCH, encoding="utf-8")
    (root / "tb" / "lfsr_tb.v").write_text(
        "module lfsr_tb; reg clk; wire [2:0] q; lfsr dut (clk, q); endmodule\n", encoding="utf-8")
    descriptor = json.loads(path.read_text(encoding="utf-8"))
    descriptor["design"] = {"top": "dice", "sources": ["rtl/dice.v", "rtl/lfsr.v"],
                            "testbenches": ["tb/dice_tb.v", "tb/lfsr_tb.v"], **design}
    descriptor["simulation"] = {"engine": "verilator", "top": "dice_tb", "trace": True}
    path.write_text(json.dumps(descriptor), encoding="utf-8")
    return projects, projects.open(str(path)), path


def test_the_simulation_view_starts_at_the_test(tmp_path: Path) -> None:
    projects, project, path = _dice(tmp_path)
    synthesis = hierarchy(project, projects)
    assert (synthesis["top"], synthesis["tree"]["module"], synthesis["unused"]) == (
        "dice", "dice", ["spare"])
    assert not {"dice_tb", "watch"} & synthesis["definitions"].keys()

    seen = hierarchy(project, projects, "simulation")
    assert seen["top"] == "dice_tb" and seen["issues"] == [] and seen["warnings"] == []
    assert [(one["path"], one["module"], one["kind"]) for one in seen["tree"]["children"]] == [
        ("dice_tb.dut", "dice", "module"), ("dice_tb.u_watch", "watch", "module")]
    assert seen["tree"]["file"] == "tb/dice_tb.v" and seen["instances"] == 4
    assert seen["tree"]["children"][0]["children"][0]["path"] == "dice_tb.dut.u_lfsr"
    # What the test does not use is still a part of the design, and another test is no waste.
    assert seen["unused"] == ["spare"]
    descriptor = json.loads(path.read_text(encoding="utf-8"))
    descriptor["simulation"]["top"] = "lfsr_tb"
    path.write_text(json.dumps(descriptor), encoding="utf-8")
    part = hierarchy(projects.open(str(path)), projects, "simulation")
    assert part["instances"] == 2 and part["unused"] == ["spare"]


UNITS_BENCH = """
interface dice_if #(parameter W = 3) (input logic clk); logic rst; logic [W-1:0] face; endinterface
program drive (input clk); endprogram
checker chk (logic clk); endchecker
primitive mymux (output y, input a, b); table 0 0 : 0; 1 1 : 1; endtable endprimitive
module dice_tb;
  logic clk = 0; wire y;
  virtual interface other_if seen;
  covergroup cg (int a) @(posedge clk); endgroup
  covergroup cg2 (int a); coverpoint a; endgroup
  dice dut (.clk(clk), .rst(bus.rst), .face(bus.face));
  sequence s1 (x); x; endsequence : s1
  dice_if bus (clk);
  drive p (clk);
  chk c1 (clk);
  mymux m1 (y, clk, clk);
endmodule
"""


def test_what_a_test_file_defines_beside_modules_is_not_missing(tmp_path: Path) -> None:
    projects, project, path = _dice(tmp_path)
    bench = Path(project.root) / "tb" / "dice_tb.v"
    bench.write_text(UNITS_BENCH, encoding="utf-8")
    seen = hierarchy(project, projects, "simulation")
    assert (seen["issues"], seen["warnings"]) == ([], [])
    assert [(one["instance"], one["kind"]) for one in seen["tree"]["children"]] == [
        ("dut", "module"), ("bus", "interface"), ("p", "program"), ("c1", "checker"),
        ("m1", "primitive")]
    bus = seen["tree"]["children"][1]
    assert (bus["file"], bus["line"], bus["connections"]) == ("tb/dice_tb.v", 2, {"clk": "clk"})
    # The window calls each of these a module, and in the build the test is not there.
    assert not {"dice_if", "drive", "chk", "mymux"} & seen["definitions"].keys()
    assert seen["modules"] == 5 and seen["unused"] == ["spare"]

    # A type that is only named defines nothing.
    bench.write_text(UNITS_BENCH.replace("dice_if bus", "other_if bus"), encoding="utf-8")
    assert hierarchy(project, projects, "simulation")["issues"] == [
        "dice_tb.bus: module other_if is not defined in any source"]


def test_a_module_can_have_the_name_of_a_word_that_only_systemverilog_keeps() -> None:
    top = parse("module top; checker u_c (.a(1)); sequence u_s (1); endmodule", "a.v", set())[0]
    assert [one.module for one in top.instances] == ["checker", "sequence"]


def test_the_simulation_view_of_a_project_without_a_test_is_the_design(tmp_path: Path) -> None:
    projects, project, path = _dice(tmp_path)
    descriptor = json.loads(path.read_text(encoding="utf-8"))
    del descriptor["simulation"]
    path.write_text(json.dumps(descriptor), encoding="utf-8")
    seen = hierarchy(projects.open(str(path)), projects, "simulation")
    assert seen["top"] == "dice" and seen["tree"]["module"] == "dice"
    descriptor["simulation"] = {"engine": "verilator", "top": "dise_tb", "trace": True}
    path.write_text(json.dumps(descriptor), encoding="utf-8")
    wrong = hierarchy(projects.open(str(path)), projects, "simulation")
    assert wrong["tree"] is None and wrong["warnings"] == [
        "The top of the test dise_tb is not defined in the test files"]
    assert hierarchy(projects.open(str(path)), projects)["warnings"] == []


@pytest.mark.parametrize("template", [
    "counter", "inference-mac", "multi-block", "tiny8-processor", "ws-chip", "mcu-chip",
    "chip-blocks", "ttihp-mcu", "sine-dac"])
def test_the_simulation_view_of_a_template_has_no_findings(tmp_path: Path, template: str) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Demo", template)
    before = hierarchy(project, projects)
    seen = hierarchy(project, projects, "simulation")
    design, top = project.descriptor["design"]["top"], project.descriptor["simulation"]["top"]
    assert seen["tree"]["module"] == seen["top"] == top
    assert any(one["module"] == design for one in seen["tree"]["children"])
    assert (seen["issues"], seen["warnings"]) == (before["issues"], before["warnings"]) == ([], [])
    assert set(seen["unused"]) <= set(before["unused"])


def test_own_blocks_are_tied_to_their_placement(tmp_path: Path) -> None:
    client = TestClient(app)
    created = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "MS", "template": "ws-chip"})
    path = Path(created.json()["descriptorPath"])
    core = path.parent / "src" / "chip_core.sv"
    text = core.read_text(encoding="utf-8")
    blocks = ("    vref_block u_vref (.ana(analog[0]), .en(input_in[2]));\n"
              "    vref_block u_spare (.ana(analog[1]), .en(input_in[3]));\n")
    text = text.replace("    wire _unused", blocks + "    wire _unused", 1)
    core.write_text(text, encoding="utf-8")
    descriptor = json.loads(path.read_text(encoding="utf-8"))
    block = {"instance": "u_vref", "cell": "vref_block", "gds": "layout/vref_block.gds",
             "lef": "layout/vref_block.lef", "verilog": "layout/vref_block.v",
             "location": [700, 700]}
    descriptor["target"]["blocks"] = [block, {**block, "instance": "u_gone",
                                              "location": [900, 700]}]
    path.write_text(json.dumps(descriptor), encoding="utf-8")
    body = client.get("/api/v1/projects/hierarchy", params={"descriptorPath": str(path)}).json()
    vref = next(child for child in body["tree"]["children"] if child["instance"] == "u_vref")
    assert vref["kind"] == "macro" and vref["placement"] == {"location": [700, 700],
                                                             "orientation": None}
    assert "target.blocks u_gone: no such instance in chip_core" in body["issues"]
    assert "chip_core.u_spare: own block has no placement in target.blocks" in body["issues"]
    status = client.get("/api/v1/targets/waferspace",
                        params={"descriptorPath": str(path)}).json()
    assert any("u_gone" in error for error in status["errors"])
    assert any("u_spare" in error for error in status["errors"])


FRAME = """// The reference as seen from outside.
(* blackbox *)
module vref (
  input wire en, vdd, vss,
  inout wire vbg
);
endmodule
module vref_probe (input wire a); endmodule
"""


def _own_block(folder: Path, instance: str = "vref u_vref (.en(input_in[2]), .vbg(analog[0]));",
               frame: str | None = FRAME, **design: list[str]) -> tuple[ProjectService, Path]:
    """A wafer.space chip that places the own block vref; returns its descriptor's path too."""
    projects = ProjectService()
    folder.mkdir(exist_ok=True)
    path = Path(projects.create(str(folder), "MS", "ws-chip").descriptorPath)
    core = path.parent / "src" / "chip_core.sv"
    text = core.read_text(encoding="utf-8")
    core.write_text(text.replace("    wire _unused", f"    {instance}\n    wire _unused", 1),
                    encoding="utf-8")
    (path.parent / "layout").mkdir()
    if frame is not None:
        (path.parent / "layout" / "vref.v").write_text(frame, encoding="utf-8")
    descriptor = json.loads(path.read_text(encoding="utf-8"))
    descriptor["design"]["sources"] += design.get("sources", [])
    descriptor["target"]["blocks"] = [
        {"instance": "u_vref", "cell": "vref", "gds": "layout/vref.gds", "lef": "layout/vref.lef",
         "verilog": "layout/vref.v", "location": [700, 700], "power": ["vdd", "vss"]}]
    path.write_text(json.dumps(descriptor), encoding="utf-8")
    return projects, path


def test_the_frame_of_an_own_block_is_found_and_stays_a_macro(tmp_path: Path) -> None:
    projects, path = _own_block(tmp_path)
    body = hierarchy(projects.open(str(path)), projects)
    # What "Go to Definition" opens.
    found = body["definitions"]["vref"]
    assert (found["file"], found["line"]) == ("layout/vref.v", 3)
    assert [port["name"] for port in found["ports"]] == ["en", "vdd", "vss", "vbg"]
    vref = next(child for child in body["tree"]["children"] if child["instance"] == "u_vref")
    assert (vref["kind"], vref["file"], vref["line"]) == ("macro", "layout/vref.v", 3)
    assert vref["placement"]["location"] == [700, 700] and vref["ports"] == found["ports"]
    assert body["issues"] == body["warnings"] == body["unused"] == body["problems"] == []


def test_a_frame_in_the_sources_is_not_a_second_module(tmp_path: Path) -> None:
    projects, path = _own_block(tmp_path / "a")
    alone = hierarchy(projects.open(str(path)), projects)
    projects, path = _own_block(tmp_path / "b", sources=["layout/vref.v"])
    listed = hierarchy(projects.open(str(path)), projects)
    assert listed["tree"] == alone["tree"] and listed["issues"] == listed["warnings"] == []
    assert listed["definitions"]["vref"] == alone["definitions"]["vref"]
    # Only the other module of that file counts: the design's sources define it.
    assert listed["modules"] == alone["modules"] + 1 and listed["unused"] == ["vref_probe"]


def test_a_model_of_an_own_block_in_the_sources_is_its_definition(tmp_path: Path) -> None:
    """As in the checks: a model that the design lists wins over the empty frame."""
    projects, path = _own_block(tmp_path, sources=["src/vref_model.v"])
    (path.parent / "src/vref_model.v").write_text(
        "module vref (input wire en, inout wire vbg); half u_h (.a(en)); endmodule\n"
        "module half (input wire a); endmodule\n", encoding="utf-8")
    body = hierarchy(projects.open(str(path)), projects)
    assert body["definitions"]["vref"]["file"] == "src/vref_model.v"
    vref = next(child for child in body["tree"]["children"] if child["instance"] == "u_vref")
    assert vref["kind"] == "macro" and body["unused"] == body["warnings"] == []


def test_an_open_input_of_an_own_block_is_named(tmp_path: Path) -> None:
    """Its supply pins are no open inputs: the build connects them."""
    projects, path = _own_block(tmp_path, instance="vref u_vref (.vbg(analog[0]));")
    assert hierarchy(projects.open(str(path)), projects)["issues"] == [
        "chip_core.u_vref: input en is not connected"]


@pytest.mark.parametrize("verilog", ["layout/vref.v", "../outside.v", "//server/share/a.v"])
def test_a_frame_that_cannot_be_read_is_named_and_stops_nothing(tmp_path: Path,
                                                                verilog: str) -> None:
    projects, path = _own_block(tmp_path, frame=None)
    (tmp_path / "outside.v").write_text(FRAME, encoding="utf-8")
    project = projects.open(str(path))
    project.descriptor["target"]["blocks"][0]["verilog"] = verilog
    body = hierarchy(project, projects)
    assert body["warnings"] == [f"The frame {verilog} of the own block vref cannot be read"]
    assert body["issues"] == [] and "vref" not in body["definitions"]
    project.descriptor["design"]["sources"].append("layout/vref.v")
    project.descriptor["target"]["blocks"][0]["verilog"] = "layout/vref.v"
    assert hierarchy(project, projects)["warnings"] == ["Source layout/vref.v cannot be read"]


def test_a_genvar_loop_counts_as_generated_without_the_word_generate() -> None:
    (top,) = parse("""
module top (input wire [7:0] a, output wire [7:0] y);
  for (genvar i = 0; i < 8; i++) begin : bits
    if (1) begin leaf u_leaf (.a(a[i]), .y(y[i])); end
  end
  for (genvar i = 0; i < 8; i++) leaf u_short (.a(a[i]), .y());
  leaf u_alone (.a(a[0]), .y());
  always_comb begin
    for (int i = 0; i < 2; i++) begin end
  end
  leaf u_last (.a(a[1]), .y());
endmodule
""", "top.sv", set())
    assert {item.name: item.generated for item in top.instances} == {
        "u_leaf": True, "u_short": True, "u_alone": False, "u_last": False}


def test_an_instance_says_in_which_branch_of_the_code_it_stands() -> None:
    (top,) = parse("""
module top #(parameter FAST = 1, W = 8) (input wire clk, input wire [7:0] a, output reg [7:0] y);
  always @(posedge clk) if (a[0]) case (a) 8'h01: y <= 1; default: begin y <= 2; end endcase
    else for (int i = 0; i < 2; i++) y <= 3;
  leaf u_first (.a(a));
  generate
    if (FAST) begin : g_fast
      fast_mul u_mul (.a(a));
      if (W > 16) wide u_wide (.a(a)); leaf u_after (.a(a));
    end : g_fast
    else begin : g_small small_mul u_mul (.a(a)); end
  endgenerate
  leaf u_between (.a(a));
  if (FAST) one u_s (.a(a)); else if (W == 8) two u_s (.a(a)); else three u_s (.a(a));
  case (W)
    8, 16: begin : g_w leaf u_w (.a(a[W-1:0])); end : g_w
    32: leaf u_w (.a(a));
    default leaf u_w (.a(a));
  endcase
  for (genvar i = 0; i < 4; i++) begin : bits
    if (i == 0) leaf u_low (.a(a)); else leaf u_high (.a(a));
    leaf u_each (.a(a));
  end
  if (A) if (B) if (C) if (D) leaf u_deep (.a(a));
  leaf u_last (.a(a));
endmodule
""", "top.sv", set())
    assert [(item.name, item.module, item.branch, item.generated) for item in top.instances] == [
        ("u_first", "leaf", "", False),
        ("u_mul", "fast_mul", "if (FAST)", True),
        ("u_wide", "wide", "if (FAST), if (W>16)", True), ("u_after", "leaf", "if (FAST)", True),
        ("u_mul", "small_mul", "else of if (FAST)", True),
        ("u_between", "leaf", "", False),
        ("u_s", "one", "if (FAST)", False),
        ("u_s", "two", "else of if (FAST), if (W==8)", False),
        ("u_s", "three", "else of if (FAST), else of if (W==8)", False),
        ("u_w", "leaf", "case (W) 8,16", False), ("u_w", "leaf", "case (W) 32", False),
        ("u_w", "leaf", "case (W) default", False),
        ("u_low", "leaf", "if (i==0)", True), ("u_high", "leaf", "else of if (i==0)", True),
        ("u_each", "leaf", "", True),
        ("u_deep", "leaf", "..., if (B), if (C), if (D)", False),
        ("u_last", "leaf", "", False)]


@pytest.mark.parametrize("text", [
    "case (W)", "case (W) 8", "case (W) 8 begin", "case (W) ; endcase", "if (", "if (A)", "end end",
    "if (A) begin", "endcase", "else", "for (", "case (W) default", "case (W) 8: end endcase",
    "case (W) 8;", "case (W) (", "case (W) 8, (", "case (W) [", "case (W) begin if (",
    "end :", "; :",
])
def test_a_module_that_is_still_being_written_keeps_its_instances(text: str) -> None:
    body = f"""module top; leaf u_a (); {text} leaf u_b (); leaf u_c (); {text} endmodule
        module next (input a); ) ] 8: ; leaf u_d (.a(a)); endmodule"""
    top, after = parse(body, "top.v", set())
    assert {"u_a", "u_c"} <= {item.name for item in top.instances}
    assert [item.name for item in after.instances] == ["u_d"]


def test_two_instances_of_one_name_both_keep_what_is_said_about_them(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Twins", "counter")
    source = Path(project.root) / project.descriptor["design"]["sources"][0]

    def index(text: str) -> dict[str, Any]:
        source.write_text(f"""
module leaf (input wire a, output wire y); assign y = a; endmodule
module add (input wire cin, output wire cout); assign cout = cin; endmodule
module {project.descriptor["design"]["top"]} #(parameter FAST = 1) (input wire [3:0] a);
  wire [4:0] c; wire [7:0] data;
  {text}
endmodule""", encoding="utf-8")
        return hierarchy(project, projects)

    # The bits of a bus stay as they are written: the drawing ties blocks only by the same bits.
    add, both = index("add u0 (.cin(c[0]), .cout(c[1])); "
                      "leaf u1 (.a(data[7:4]), .y({c[2], data[3]}));")["tree"]["children"]
    assert add["connections"] == {"cin": "c[0]", "cout": "c[1]"} and "branch" not in add
    assert both["connections"] == {"a": "data[7:4]", "y": "{c[2],data[3]}"}

    twins = "if (FAST) {} u (.a(a[0]), .y()); else {} u (.a(a[1]), .y());"
    body = index(twins.format("gone", "leaf"))
    path = f"{body['top']}.u"
    assert [(one["path"], one["module"], one["branch"]) for one in body["tree"]["children"]] == [
        (path, "gone", "if (FAST)"), (path, "leaf", "else of if (FAST)")]
    answer = TestClient(app).get("/api/v1/projects/hierarchy",
                                 params={"descriptorPath": project.descriptorPath}).json()
    assert answer["tree"] == body["tree"]   # the window gets the branches too
    said = "not defined in any source. This branch of the code uses it: if (FAST)"
    assert body["issues"] == [f"{path}: module gone is {said}"]
    (missing,) = (one for one in body["problems"] if "gone" in one["message"])
    assert (missing["severity"], missing["message"], missing["line"]) == (
        "warning", f"Module gone is {said}", 6)   # the other branch can be the one that is built
    (missing,) = (one for one in index(twins.format("leaf", "gone"))["problems"]
                  if "gone" in one["message"])
    assert (missing["severity"], missing["message"]) == (
        "error", "Module gone is not defined in any source")
    assert [one["severity"] for one in index(twins.format("gone", "lost"))["problems"]
            if "not defined" in one["message"]] == ["error", "error"]

    # What stands behind the branch is true of this place, also when another one needs the module.
    body = index(twins.format("gone", "leaf") + " gone sure (.a(a[2]), .y());")
    assert [(one["severity"], one["message"]) for one in body["problems"]
            if "gone" in one["message"]] == [
        ("error", "Module gone is not defined in any source"),
        ("warning", f"Module gone is {said}")]
    body = index("if (V == 1) gone u (.a(a[0])); else if (V == 2) gone u (.a(a[1])); "
                 "else leaf u (.a(a[2]), .y());")
    assert [one["message"].partition("source. ")[2] for one in body["problems"]
            if "gone" in one["message"]] == [
        "This branch of the code uses it: if (V==1)",
        "This branch of the code uses it: else of if (V==1), if (V==2)"]


def _never_together(text: str) -> set[str]:
    """The pairs of instances that the index keeps apart: "a b"."""
    (top,) = parse(f"module top #(parameter FAST = 1, W = 8) (input wire a); {text} endmodule",
                   "top.sv", set())
    return {f"{one.name} {two.name}" for at, one in enumerate(top.instances)
            for two in top.instances[at + 1:]
            if any(key == same and branch != other for key, branch in one.under
                   for same, other in two.under)}


def test_of_the_branches_of_one_condition_only_one_is_built() -> None:
    assert _never_together("""leaf free (.a(a));
        if (FAST) begin leaf f (.a(a)); if (W == 8) leaf f8 (.a(a)); else leaf f9 (.a(a)); end
        else if (W == 8) leaf s8 (.a(a)); else leaf s9 (.a(a));""") == {
        "f s8", "f s9", "f8 f9", "f8 s8", "f8 s9", "f9 s8", "f9 s9", "s8 s9"}
    # The same condition in another place has the same value, also turned round.
    assert _never_together("""if (FAST) leaf one (.a(a)); else leaf two (.a(a));
        if ((FAST)) leaf three (.a(a)); if (!(FAST)) leaf four (.a(a)); if (!FAST) ; else
        leaf five (.a(a)); if (SLOW) leaf six (.a(a));""") == {
        "one two", "one four", "two three", "two five", "three four", "four five"}
    # Two cases of one value can both be right: "8, 16" and "8".
    assert _never_together("""case (W) 8, 16: leaf a (.a(a)); 32: leaf b (.a(a));
        default leaf c (.a(a)); endcase case (W) 8: leaf d (.a(a)); default: ; endcase""") == {
        "a b", "a c", "b c"}
    # A name that a block gives a value of its own is another one in the next block.
    assert _never_together("""
        if (A) begin localparam D = 1; if (D) leaf a1 (.a(a)); else leaf a2 (.a(a)); end
        if (B) begin localparam D = 0; if (D) leaf b1 (.a(a)); else leaf b2 (.a(a)); end
        """) == {"a1 a2", "b1 b2"}
    # One that it only uses is the same everywhere.
    assert _never_together("""if (A) begin localparam D = FAST ? 1 : 2, E = W; leaf in (.a(a)); end
        if (FAST) leaf one (.a(a)); else leaf two (.a(a)); if (!FAST) leaf three (.a(a));
        if (W == 8) leaf six (.a(a)); else leaf seven (.a(a));""") == {
        "one two", "one three", "six seven"}


LOOPS = ["genvar i; for (i = 0; i < 4; i = i + 1) begin : g",
         "for (genvar i = 0; i < 4; i++) begin"]


@pytest.mark.parametrize("head", LOOPS)
@pytest.mark.parametrize("more", [
    "", ", LSB = i * W, DEPTH = FAST ? 512 : 16; localparam [W-1:0] FIRST = {FAST, 1'b0}",
    "; function [W-1:0] turned(input [3:0] FAST); turned = W; endfunction"])
def test_each_copy_of_a_loop_can_take_another_branch(head: str, more: str) -> None:
    assert _never_together(f"""{head} localparam LOW = i < 2{more};
        if (i == 0) leaf a1 (.a(a)); else leaf a2 (.a(a));
        if (LOW) leaf b1 (.a(a)); else leaf b2 (.a(a));
        if (`FIRST) leaf c1 (.a(a)); else leaf c2 (.a(a));
        case (i) 0: leaf d1 (.a(a)); default: leaf d2 (.a(a)); endcase
        case (1) i == 2: leaf e1 (.a(a)); default: leaf e2 (.a(a)); endcase
        if (FAST) leaf x1 (.a(a)); else leaf x2 (.a(a));
        case (W) 8: leaf y1 (.a(a)); default: leaf y2 (.a(a)); endcase
        end""") == {"x1 x2", "y1 y2"}


@pytest.mark.parametrize("head", LOOPS)
def test_a_branch_that_each_copy_chooses_has_a_name_of_its_own(head: str) -> None:
    """Else such a block looks like one that is always there."""
    (top,) = parse(f"""module top #(parameter FAST = 1) (input wire a); {head}
        if (i == 0) begin leaf a1 (.a(a)); leaf a2 (.a(a)); end else leaf b (.a(a));
        if (i == 0) leaf c (.a(a));
        case (i) 0: begin leaf d1 (.a(a)); leaf d2 (.a(a)); end default: leaf e (.a(a)); endcase
        if (FAST) leaf f (.a(a)); leaf g (.a(a));
        end endmodule""", "top.sv", set())
    under = {one.name: one.under for one in top.instances}
    assert under["a1"] == under["a2"] and under["d1"] == under["d2"]
    different = [tuple(under[name]) for name in ("a1", "b", "c", "d1", "e", "f", "g")]
    assert len(set(different)) == 7 and [len(one) for one in different] == [1, 1, 1, 1, 1, 1, 0]
    assert under["f"] == [("FAST", "yes")]


def test_both_views_know_the_place_of_a_block_that_is_built_on_its_own() -> None:
    """Its place counts from the design, also when a test stands above it."""
    projects = ProjectService()
    file = Path(__file__).parents[2] / "examples/chip-blocks/chip-blocks.sbproj"
    project = projects.open(str(file))
    macros = {"u_a": {"block": "count4", "location": [30, 50], "orientation": "FN"},
              "dut": {"block": "count4", "location": [1, 1]}}   # no such instance, but a name above
    project = project.model_copy(update={"descriptor": {
        **project.descriptor, "asic": {**project.descriptor["asic"], "macros": macros}}})

    def places(node: dict[str, Any]) -> dict[str, Any]:
        found = {node["path"]: node["placement"]} if "placement" in node else {}
        for child in node["children"]:
            found |= places(child)
        return found
    place = {"location": [30, 50], "orientation": "FN"}
    assert places(hierarchy(project, projects)["tree"]) == {"chip_core.u_a": place}
    assert places(hierarchy(project, projects, "simulation")["tree"]) == {
        "chip_core_tb.dut.u_a": place}


def test_the_window_gets_the_branches_and_what_the_code_drives_itself(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Own", "counter")
    top = project.descriptor["design"]["top"]
    (Path(project.root) / project.descriptor["design"]["sources"][0]).write_text(f"""
module {top} (input wire clk, a, output wire [3:0] y, output reg z, output c, s, n,
              output wire [3:0] q, r, inout wire io);
  assign y[a] = a, {{c, s}} = a + clk;
  assign io = q == 4'd3 ? r <= 2 : 1'b0;
  always @(posedge clk) if (q >= 1) z <= a;
  not (n, a);
  if (FAST) fast_ram u (.q(q)); else small_ram u (.q(q));
  probe p (.q(r));
endmodule""", encoding="utf-8")
    tree = TestClient(app).get("/api/v1/projects/hierarchy",
                               params={"descriptorPath": project.descriptorPath}).json()["tree"]
    assert tree["assigned"] == ["y", "z", "c", "s", "n"]
    one, two, free = tree["children"]
    assert one["under"][0][0] == two["under"][0][0] and one["under"] != two["under"]
    assert "under" not in free and "assigned" not in free


@pytest.mark.parametrize(("code", "drives"), [
    ("always @(posedge clk) y++;", "y"),
    ("always @(posedge clk) if (a) y[1]--; else z.b[a]++;", "yz"),
    ("always @(posedge clk) begin ++y; if (a) --z; end", "yz"), ("always_comb y++;", "y"),
    ("always @(posedge clk) w <= mem[y++];", "y"),
    # A task can give each signal in its brackets a value, wherever it is declared.
    ("task go(output v); v = a; endtask always @(posedge clk) go(y);", "y"),
    ("always_comb go(f(a), {y, z});", "yz"), ("initial go(.v(y));", "y"),
    ("always @* p::go(y);", "y"),
    ("always @(posedge clk) case (a) 0: go(y); default: u.go(z); endcase", "yz"),
    ("always @* display(a, y); task automatic display(input i, output v); v = i; endtask", "y"),
    ("`FF(y, a)\n vendor u (.q(z));", "y"), ("tran (y, a); pullup (z);", "yz"),
    ("always @(posedge clk) if (a) y >>= 1; else z >>>= 1;", "yz"),
    ("always @* for (y = 0; y < 1; y = y + 1) w = z;", "y"),
    ("always @(posedge clk) begin void'(go(y)); #1 u.go(z); end", "yz"),
    ("always @clk go(y);", "y"), ("initial begin w = @clk f(y); end", ""),
    ("initial begin w <= @clk f(y); end", ""),
    # A head without a start value: what stands behind it is only read.
    ("always @* for (; k < 3; k++) if (y) w = a;", ""),
    ("initial for (;;) begin @(posedge clk); if (y) w = 1; end", ""),
    ("always @* for (; k < y; k = k + 1) w = a;", ""),
    ("always begin : b ++y; @(clk) --z; end", "yz"),
    ("always @clk ++y; always #1 --z;", "yz"),
    # Behind a property the code drives something again, also behind one that has no end yet.
    ("assert property (@(posedge clk) $rose(y)) else z <= 1;", "z"),
    ("property p; @(posedge clk) y; endproperty always @(posedge clk) z <= y;", "z"),
    ("assert property (@(posedge clk) a; always @(posedge clk) y <= a;", "y"),
    ("reg property; always @(posedge clk) begin property <= a; y <= property; end", "y"),
    # What only prints or reads them drives nothing.
    ("assert property (@(posedge clk) $rose(y) |-> z);", ""),
    ("cover property (@(posedge clk) disable iff (!a) y <= 1 |=> f(z));", ""),
    ("property p; @(posedge clk) $past(y) |=> a; endproperty assert property (p);", ""),
    ("sequence s; @(posedge clk) $stable(y) ##1 z <= 1; endsequence", ""),
    ("always @(posedge clk) w <= a + +y - -z - -1;", ""),
    ("always @(posedge clk) w <= y - -1; assign v = y >= z;", ""),
    ("always @(posedge clk) w <= #1 f(y);", ""),
    ('always @(posedge clk) begin $display("%d", y); if (a) $fwrite(1, z); end', ""),
    ('assert property (@(posedge clk) y) else $error("wrong", z);', ""),
    ("assign w = f(y) + z; vendor u (.q(y)); always @(posedge clk) if (y > z) w <= y;", "")])
def test_all_that_the_code_drives_itself_is_known(code: str, drives: str) -> None:
    """Else the drawing gives a block at such an output an arrow that it does not have."""
    (top,) = parse(f"module top (input wire clk, a, output reg y, z); {code} endmodule", "top.sv",
                   set())
    assert top.assigned & {"y", "z"} == {*drives}


def test_the_window_gets_the_branches_of_a_case_when_one_is_always_built(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Cases", "counter")
    (Path(project.root) / project.descriptor["design"]["sources"][0]).write_text(f"""
module {project.descriptor["design"]["top"]} #(parameter W = 8) (input wire a);
  case (W) 8, 16: ram u (.a(a)); 32: ; default: rom u (.a(a)); endcase
  case (W) 8: ram v (.a(a)); 16: rom v (.a(a)); endcase
  for (genvar i = 0; i < 4; i++) case (i) 0: ram w (.a(a)); default rom w (.a(a)); endcase
  always @* case (a) 0: ; default: ; endcase
endmodule""", encoding="utf-8")
    tree = hierarchy(project, projects)["tree"]
    one, _, _, _, loop, _ = (child["under"][0] for child in tree["children"])
    (key, branch), (each, nothing) = one, loop
    assert (branch, each.partition(" ")[2], nothing) == ("8,16", "0", "")
    assert tree["cases"] == {key: ["8,16", "32", "default"],
                             each.partition(" ")[0]: ["0", "default"]}


def test_an_assumption_for_a_proof_is_no_part_of_the_design() -> None:
    (top,) = parse("""module top (input wire clk, a);
  always @(posedge clk) begin restrict property (@(posedge clk) a); end
  restrict property (@(posedge clk) a);
  restrict property ((a));
  part property (.a(a));
  restrict u (.a(a));
endmodule""", "top.sv", set())
    assert [(one.module, one.name) for one in top.instances] == [
        ("part", "property"), ("restrict", "u")]


def test_missing_modules_are_reported(tmp_path: Path) -> None:
    project = ProjectService().create(str(tmp_path), "C", "counter")
    from nanomuckd.design_hierarchy import hierarchy
    body = hierarchy(project, ProjectService())
    assert body["tree"] is not None and body["issues"] == []
    source = Path(project.root) / project.descriptor["design"]["sources"][0]
    text = source.read_text(encoding="utf-8")
    source.write_text(text.replace("endmodule", "  nowhere u_x (.a(1'b0));\nendmodule", 1),
                      encoding="utf-8")
    body = hierarchy(project, ProjectService())
    assert any("nowhere is not defined" in issue for issue in body["issues"])


def _with_debounce(tmp_path: Path, *files: str, text: str = "module debounce; endmodule\n",
                   ) -> tuple[Any, ProjectService]:
    """A counter whose source uses the module debounce, with files that no list names."""
    projects = ProjectService()
    project = projects.create(str(tmp_path), "C", "counter")
    root = Path(project.root)
    source = root / project.descriptor["design"]["sources"][0]
    source.write_text(source.read_text(encoding="utf-8").replace(
        "endmodule", "  debounce u_d ();\nendmodule", 1), encoding="utf-8")
    for name in files:
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text, encoding="utf-8")
    return project, projects


def _missing(project: Any, projects: ProjectService) -> dict:
    return next(item for item in hierarchy(project, projects)["problems"]
                if item.get("instance", "").endswith(".u_d"))


def test_a_missing_module_in_an_unlisted_file_is_named(tmp_path: Path) -> None:
    project, projects = _with_debounce(tmp_path, "src/debounce.sv")
    said = "is in src/debounce.sv, which the project does not use yet"
    found = _missing(project, projects)
    assert (found["message"], found["useFile"]) == (f"Module debounce {said}", "src/debounce.sv")
    top = project.descriptor["design"]["top"]
    assert f"{top}.u_d: module debounce {said}" in hierarchy(project, projects)["issues"]
    # In the list it is a module like the others, however its path is written there.
    project.descriptor["design"]["sources"].append("src\\debounce.sv")
    assert hierarchy(project, projects)["issues"] == []


def test_two_files_with_the_module_offer_none(tmp_path: Path) -> None:
    project, projects = _with_debounce(tmp_path, "src/debounce.sv", "old/debounce.v")
    found = _missing(project, projects)
    assert found["message"] == ("Module debounce is in 2 files that the project does not use yet: "
                                "old/debounce.v, src/debounce.sv")
    assert "useFile" not in found


@pytest.mark.parametrize(("name", "text"), [
    ("src/debounce_tb.sv", "module debounce; endmodule\n"),       # a test is no part of a design
    (".wafersmith/runs/x/debounce.v", "module debounce; endmodule\n"),   # what a run wrote
    (".hidden/debounce.v", "module debounce; endmodule\n"),
    ("src/debounce.txt", "module debounce; endmodule\n"),
    ("src/debounce.sv", "// module debounce;\nmodule debounce_x; endmodule\n"),
    ("src/debounce.sv", "`ifdef OFF\nmodule debounce; endmodule\n`endif\n"),
])
def test_a_file_that_would_not_help_is_not_offered(tmp_path: Path, name: str, text: str) -> None:
    found = _missing(*_with_debounce(tmp_path, name, text=text))
    assert found["message"] == "Module debounce is not defined in any source"
    assert "useFile" not in found


def _lines(project: Any, projects: ProjectService) -> list[tuple[str, str]]:
    return [(item["severity"], item["message"]) for item in hierarchy(project, projects)["problems"]
            if "debounce" in item["message"]]


def _put(project: Any, name: str, text: str, end: str = "") -> None:
    """Writes a text in front of a file of the project, and another one behind it."""
    path = Path(project.root) / name
    path.write_text(text + path.read_text(encoding="utf-8") + end, encoding="utf-8")


@pytest.mark.parametrize(("directories", "written"), [
    (["src"], "debounce.v"), ([], "debounce.v"), (["lib"], "lib/debounce.v")])
def test_a_module_that_comes_in_with_an_include_is_there(
        tmp_path: Path, directories: list[str], written: str) -> None:
    folder = "src/lib" if "/" in written else "src"
    project, projects = _with_debounce(tmp_path, f"{folder}/debounce.v",
                                       text="module debounce;\n  helper u_h ();\nendmodule\n")
    project.descriptor["design"]["includeDirs"] = directories
    source = project.descriptor["design"]["sources"][0]
    _put(project, source, f'`include "{written}"\n')
    found = hierarchy(project, projects)
    assert _lines(project, projects) == []
    assert found["definitions"]["debounce"]["file"] == f"{folder}/debounce.v"
    assert [item["message"] for item in found["problems"] if item["severity"] == "error"] == [
        "Module helper is not defined in any source"]   # it is read like a source
    # A simulator that did not get the file is no reason to list it: then it is defined twice.
    assert unlisted_modules(project, projects, {"debounce"}, "simulation") == {}


def test_only_what_an_include_brings_in_counts_as_used(tmp_path: Path) -> None:
    project, projects = _with_debounce(tmp_path, "src/debounce.v")
    project.descriptor["design"]["includeDirs"] = ["src"]   # it lies there, and nothing reads it
    assert _missing(project, projects)["useFile"] == "src/debounce.v"
    source = project.descriptor["design"]["sources"][0]
    _put(project, source, '// `include "debounce.v"\n`include "../../outside.v"\n`include "no.v"\n')
    assert _missing(project, projects)["useFile"] == "src/debounce.v"
    _put(project, source, '`ifdef FPGA\n`include "debounce.v"\n`endif\n')
    found = _missing(project, projects)   # off in this view, and in the list it would come twice
    assert found["message"] == "Module debounce is not defined in any source"
    assert "useFile" not in found


def test_files_that_include_each_other_come_to_an_end(tmp_path: Path) -> None:
    project, projects = _with_debounce(tmp_path, "src/debounce.v",
                                       text='`include "back.vh"\nmodule debounce; endmodule\n')
    (Path(project.root) / "src/back.vh").write_text('`include "debounce.v"\n', encoding="utf-8")
    _put(project, project.descriptor["design"]["sources"][0], '`include "debounce.v"\n')
    assert _lines(project, projects) == []


def test_a_header_with_a_guard_keeps_its_module(tmp_path: Path) -> None:
    """The headers of the include folders are read first for what they define, the guard too."""
    project, projects = _with_debounce(
        tmp_path, "inc/debounce.svh",
        text="`ifndef D_SVH\n`define D_SVH\nmodule debounce; endmodule\n`endif\n")
    project.descriptor["design"]["includeDirs"] = ["inc"]
    _put(project, project.descriptor["design"]["sources"][0],
         '`include "debounce.svh"\n`include "debounce.svh"\n')
    assert _lines(project, projects) == []


def test_a_file_that_is_listed_and_included_defines_its_module_twice(tmp_path: Path) -> None:
    project, projects = _with_debounce(tmp_path, "src/debounce.v")
    _put(project, project.descriptor["design"]["sources"][0], '`include "debounce.v"\n')
    project.descriptor["design"]["sources"].append("src/debounce.v")
    assert _lines(project, projects) == [("warning", "Module debounce is defined twice: "
                                          "src/debounce.v is a source and also comes in with "
                                          "`include")]


def test_a_module_in_a_declared_dependency_offers_no_second_place(tmp_path: Path) -> None:
    project, projects = _with_debounce(tmp_path, "src/debounce.v")
    project.descriptor["design"]["dependencies"] = ["src/debounce.v"]
    found = _missing(project, projects)
    assert "useFile" not in found
    assert found["message"] == ("Module debounce is in src/debounce.v, which is listed only as a "
                                "dependency")
    # This include cannot be followed, and the list of dependencies says which file it means.
    _put(project, project.descriptor["design"]["sources"][0], "`include `DEBOUNCE\n")
    assert _lines(project, projects) == []


def test_a_module_in_a_test_bench_is_named_as_such(tmp_path: Path) -> None:
    project, projects = _with_debounce(tmp_path, "tb/debounce.sv")
    found = _missing(project, projects)
    assert (found["useFile"], found["useFor"]) == ("tb/debounce.sv", "design")
    project.descriptor["design"]["testbenches"].append("tb/debounce.sv")
    found = _missing(project, projects)
    assert found["message"] == ("Module debounce is in tb/debounce.sv, which is listed only as a "
                                "test bench")
    assert "useFile" not in found
    assert found["hint"] == ("The design is built only from its sources. Move the module there: "
                             "Project settings, RTL inputs.")


def test_who_needs_a_module_is_told_from_the_design(tmp_path: Path) -> None:
    project, projects = _with_debounce(tmp_path)
    design = project.descriptor["design"]
    _put(project, design["sources"][0], "", "`ifndef SYNTHESIS\nmodule probe;\n  model u_m ();\n"
                                            "endmodule\n`endif\n")
    _put(project, design["testbenches"][0], "", "module more;\n  uart_model u_u ();\nendmodule\n")
    assert [design_needs(project, projects, name) for name in (
        "debounce", design["top"], "model", "uart_model")] == [True, True, False, False]


def test_the_design_top_in_an_unlisted_file_is_named(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "C", "counter")
    source = project.descriptor["design"]["sources"].pop()
    top = project.descriptor["design"]["top"]
    found = next(item for item in hierarchy(project, projects)["problems"] if item.get("useFile"))
    assert found["useFile"] == source
    assert found["message"] == (f"The design top {top} is in {source}, which the project does not "
                                "use yet")


def test_the_search_for_a_module_has_limits(tmp_path: Path,
                                            monkeypatch: pytest.MonkeyPatch) -> None:
    project, projects = _with_debounce(tmp_path, "src/debounce.sv")
    want = {"debounce": ["src/debounce.sv"]}
    assert unlisted_modules(project, projects, {"debounce"}) == want
    for limit, value in (("UNLISTED_FILES", 0), ("UNLISTED_BYTES", 5), ("UNLISTED_SECONDS", -1)):
        with monkeypatch.context() as patch:
            patch.setattr(design_hierarchy, limit, value)
            assert unlisted_modules(project, projects, {"debounce"}) == {}, limit
    assert unlisted_modules(project, projects, {"debounce"}) == want


def test_unconnected_inputs_and_unused_modules_are_reported(tmp_path: Path) -> None:
    from nanomuckd.design_hierarchy import hierarchy
    projects = ProjectService()
    project = projects.create(str(tmp_path), "C", "counter")
    source = Path(project.root) / project.descriptor["design"]["sources"][0]
    source.write_text(source.read_text(encoding="utf-8").replace(
        "endmodule", "  gate u_g (.a(1'b0), .y());\nendmodule", 1) + """
module gate (input wire a, input wire b, output wire y);
  assign y = a & b;
endmodule
module spare (input wire x);
endmodule
""", encoding="utf-8")
    body = hierarchy(project, projects)
    top = project.descriptor["design"]["top"]
    assert f"{top}.u_g: input b is not connected" in body["issues"]
    assert not any("input a" in issue or " y " in issue for issue in body["issues"])
    assert body["unused"] == ["spare"]
