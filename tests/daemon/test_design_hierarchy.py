"""Design hierarchy and connectivity indexed from the project's own RTL."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd.app import app
from nanomuckd.design_hierarchy import hierarchy, module_names, parse, preprocess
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
    assert sim["instances"] == body["instances"] - 16 and sim["issues"] == []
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
