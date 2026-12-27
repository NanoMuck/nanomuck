"""The parameters and the pins of a module, cut out of its source as they are written there."""

from __future__ import annotations

from pathlib import Path

import pytest
from nanomuckd.module_header import Header, Parameter, Pin, given_to, header, headers_of
from nanomuckd.projects import ProjectService

EXAMPLES = Path(__file__).parents[2] / "examples"


def read(text: str, name: str = "m", *defines: str) -> Header:
    found = headers_of(text, "src/m.sv", {*defines})
    assert list(found) == [name], text
    return found[name]


def written(head: Header) -> list[tuple]:
    return [(one.name, one.type, one.value, one.local) for one in head.parameters]


def pins(text: str, *defines: str) -> list[tuple]:
    return [(pin.name, pin.direction, pin.type, pin.signed, pin.range, pin.array)
            for pin in read(text, "m", *defines).pins]


def test_the_counter_of_the_examples() -> None:
    text = (EXAMPLES / "counter/src/counter.sv").read_text(encoding="utf-8")
    head = read(text, "counter")
    assert (head.module, head.file) == ("counter", "src/m.sv")
    assert head.parameters == (Parameter("WIDTH", "int", "8", 4, False),)
    assert head.pins == (Pin("clk", "input", "", False, "", "", 6),
                         Pin("rst_n", "input", "", False, "", "", 7),
                         Pin("enable", "input", "", False, "", "", 8),
                         Pin("count", "output", "", False, "[WIDTH-1:0]", "", 9))
    assert "    if (!rst_n)\n      count <= '0;\n" in head.body and "enable is 1" not in head.body


@pytest.mark.parametrize(("listed", "expected"), [
    ("parameter int A = 1, B = 2", [("A", "int", "1", False), ("B", "int", "2", False)]),
    ("parameter int A = 1, logic [3:0] B = 2, C = 3",
     [("A", "int", "1", False), ("B", "logic [3:0]", "2", False),
      ("C", "logic [3:0]", "3", False)]),
    ("parameter int A = 1, parameter B = 2", [("A", "int", "1", False), ("B", "", "2", False)]),
    ("A = 1, B = 2", [("A", "", "1", False), ("B", "", "2", False)]),
    ("parameter W = 8'd16", [("W", "", "8'd16", False)]),
    ("parameter logic [7:0] INIT = '0", [("INIT", "logic [7:0]", "'0", False)]),
    ('parameter NAME = "a,  b)"', [("NAME", "", '"a,  b)"', False)]),
    ("parameter type T = logic, U = logic [3:0]",
     [("T", "type", "logic", False), ("U", "type", "logic [3:0]", False)]),
    ("parameter DEPTH = 16, localparam int AW = $clog2(DEPTH), BW = $clog2((DEPTH+1)*2)",
     [("DEPTH", "", "16", False), ("AW", "int", "$clog2(DEPTH)", True),
      ("BW", "int", "$clog2((DEPTH+1)*2)", True)]),
    ("parameter A = 3 & &4'hF, B = 1 -\n   -1, real R = 1.5e-3",
     [("A", "", "3 & &4'hF", False), ("B", "", "1 - -1", False), ("R", "real", "1.5e-3", False)]),
    ("parameter pkg::mode_t M = pkg::FAST, int N", [("M", "pkg::mode_t", "pkg::FAST", False),
                                                    ("N", "int", "", False)]),
    ("parameter signed [7:0] LOW = -8'sd3", [("LOW", "signed [7:0]", "-8'sd3", False)]),
    ("", []),
])
def test_the_parameters_of_the_header(listed: str, expected: list[tuple]) -> None:
    head = read(f"module m #({listed}) (input a);\nendmodule\n")
    assert written(head) == expected
    assert [pin.name for pin in head.pins] == ["a"]


def test_a_parameter_that_is_an_array() -> None:
    first, second = read("module m #(parameter int T [2] = '{1, 2}, U = 3) (input a); endmodule"
                         ).parameters
    assert (first.name, first.type, first.array, first.value) == ("T", "int", "[2]", "'{1, 2}")
    assert (second.name, second.type, second.array) == ("U", "int", "")


BODY = """  parameter int A = 1, B = A + 1;
  localparam C = 3;
  function int f(input int x);
    localparam INSIDE = 1;
    f = x;
  endfunction
  generate if (A) begin localparam IN_GENERATE = 1; end endgenerate
  if (A) begin : g  begin localparam IN_BLOCK = 1; end localparam TOO = 1; end
  always_comb begin : named  localparam NOR_HERE = 2; end
  localparam LAST = C;
"""


def test_the_parameters_of_the_body() -> None:
    assert written(read(f"module m (input a);\n{BODY}endmodule")) == [
        ("A", "int", "1", False), ("B", "int", "A + 1", False), ("C", "", "3", True),
        ("LAST", "", "C", True)]


@pytest.mark.parametrize("listed", ["parameter W = 4", ""])
def test_beside_a_header_list_the_body_has_only_local_ones(listed: str) -> None:
    found = written(read(f"module m #({listed}) (input a);\n{BODY}endmodule"))
    assert [name for name, *_, local in found if local] == ["A", "B", "C", "LAST"]


@pytest.mark.parametrize(("ports", "expected"), [
    ("input wire a, b, output reg [3:0] c, d",
     [("a", "input", "", False, "", ""), ("b", "input", "", False, "", ""),
      ("c", "output", "", False, "[3:0]", ""), ("d", "output", "", False, "[3:0]", "")]),
    ("input logic signed [7:0] a, b, input logic c, inout tri [1:0] pad",
     [("a", "input", "", True, "[7:0]", ""), ("b", "input", "", True, "[7:0]", ""),
      ("c", "input", "", False, "", ""), ("pad", "inout", "", False, "[1:0]", "")]),
    ("input signed a, [3:0] b", [("a", "input", "", True, "", ""),
                                 ("b", "input", "", False, "[3:0]", "")]),
    ("input logic [3:0][7:0] a, output bit [1:0] [W-1 :\n 0] b",
     [("a", "input", "", False, "[3:0][7:0]", ""),
      ("b", "output", "", False, "[1:0] [W-1 : 0]", "")]),
    ("input logic [$clog2(W)-1:0] a", [("a", "input", "", False, "[$clog2(W)-1:0]", "")]),
    ("input logic [7:0] a [0:3], b", [("a", "input", "", False, "[7:0]", "[0:3]"),
                                      ("b", "input", "", False, "[7:0]", "")]),
    ("input pkg::state_t s, output pkg::word_t [1:0] w, input int n",
     [("s", "input", "pkg::state_t", False, "", ""),
      ("w", "output", "pkg::word_t", False, "[1:0]", ""), ("n", "input", "int", False, "", "")]),
    ("input state_t s, output enum logic [1:0] {A, B} e",
     [("s", "input", "state_t", False, "", ""),
      ("e", "output", "enum logic [1:0] {A, B}", False, "", "")]),
    ("bus.master b, input logic clk, bus_t c", [("b", "", "bus.master", False, "", ""),
                                                ("clk", "input", "", False, "", ""),
                                                ("c", "input", "bus_t", False, "", "")]),
    ("interface b, input clk", [("b", "", "interface", False, "", ""),
                                ("clk", "input", "", False, "", "")]),
    ("input logic a = 1'b0, input logic [`W-1:0] b",
     [("a", "input", "", False, "", ""), ("b", "input", "", False, "[`W-1:0]", "")]),
    ('(* keep, mark = "a, b" *) input a, (* x *) output [1:0] b',
     [("a", "input", "", False, "", ""), ("b", "output", "", False, "[1:0]", "")]),
    ("logic a, input b", [("a", "inout", "", False, "", ""), ("b", "input", "", False, "", "")]),
])
def test_the_pins_of_the_header(ports: str, expected: list[tuple]) -> None:
    assert pins(f"module automatic m import pkg::*, q::*; #(parameter W = 8) ({ports});\n"
                "endmodule") == expected


def test_the_old_way_to_write_pins() -> None:
    text = """module m(a, b, c, d);
      parameter W = 4;
      function [3:0] f; input [7:0] a; f = a[3:0]; endfunction
      input [W-1:0] a, b;
      output c; reg c;
      %s
      always @(*) c = a[0];
    endmodule"""
    assert pins(text % "inout wire signed [1:0] d;") == [
        ("a", "input", "", False, "[W-1:0]", ""), ("b", "input", "", False, "[W-1:0]", ""),
        ("c", "output", "", False, "", ""), ("d", "inout", "", True, "[1:0]", "")]
    assert written(read(text % "input d;")) == [("W", "", "4", False)]
    assert pins(text % "") == []   # nobody says what d is


def test_what_an_ifdef_leaves_out_does_not_count() -> None:
    text = """module m #(
      parameter A = 1
    `ifdef WIDE
      , parameter B = 2
    `endif
    ) (
    `ifdef POWER
      inout vdd,
    `endif
      input a);
    endmodule"""
    assert written(read(text)) == [("A", "", "1", False)] and len(pins(text)) == 1
    assert [name for name, *_ in written(read(text, "m", "WIDE"))] == ["A", "B"]
    assert [name for name, *_ in pins(text, "POWER")] == ["vdd", "a"]


@pytest.mark.parametrize("ports", [
    "input a, .b(c)", "input a, `MORE", "input a, , b", "a, input b", "{a, b}", "input [3:0]",
    "input a `DIM"])
def test_one_pin_that_cannot_be_read_leaves_no_list_with_a_hole(ports: str) -> None:
    assert pins(f"module m({ports});\nendmodule") == []


def test_pins_that_another_file_brings_are_not_left_out_silently() -> None:
    text = "module m(\n  input a,\n%s  output b);\n%sendmodule"
    include = '`include "more.svh"\n'
    assert pins(text % (include, "")) == []
    assert [name for name, *_ in pins(text % ("", include))] == ["a", "b"]


def test_two_modules_and_words_that_only_look_like_one() -> None:
    found = headers_of('// module no (input x);\nmodule one(input a);\n  initial $display("module '
                       'two (input b);");\n  sub #(.W(1)) u_sub (.*);\nendmodule : one\n'
                       'macromodule three;\nendmodule\nmodule one(input later); endmodule\n',
                       "a.sv", set())
    assert list(found) == ["one", "three"] and [pin.name for pin in found["one"].pins] == ["a"]
    assert found["three"].pins == () and found["three"].body.split() == ["macromodule", "three;"]


def test_a_source_that_is_written_wrong_brings_no_exception() -> None:
    text = ("module m import p::*; #(parameter int W = $clog2(8), type T = logic) (input logic "
            "signed [W-1:0] a [0:1], b, bus.x c, output q);\n  (* keep *) localparam X = {1'b1, "
            "2'd2};\n  function f(input z); endfunction\n  import \"DPI-C\" function int g(int "
            "x);\n  parameter Y = 1;\nendmodule\n")
    whole = read(text)
    assert [one.name for one in whole.parameters] == ["W", "T", "X", "Y"] and len(whole.pins) == 4
    for cut in range(len(text)):
        found = headers_of(text[:cut], "a.sv", set())
        assert not found or len(found["m"].pins) in {0, 4}, text[:cut]
        for middle in (")", "(", ";", "=", "["):
            headers_of(text[:cut] + middle + text[cut:], "a.sv", set())
            headers_of(text[:cut] + text[cut + 1:], "a.sv", set())


@pytest.fixture
def make(tmp_path: Path):
    service = ProjectService()
    project = service.create(str(tmp_path), "Pins", "counter")

    def use(files: dict[str, str], sources: list[str], **design):
        for name, text in files.items():
            path = Path(project.root) / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8", newline="\n")
        return service, service.replace_descriptor(project, {**project.descriptor, "design": {
            "top": "m", "sources": sources, "testbenches": [], **design}})
    return use


def test_the_module_of_a_project(make) -> None:
    service, project = make({"src/m.sv": "module m(input a);\nendmodule\n"}, ["src/m.sv"])
    found = header(project, service, "m")
    assert (found.file, [pin.name for pin in found.pins]) == ("src/m.sv", ["a"])
    assert header(project, service, "counter") is None
    (Path(project.root) / "src/m.sv").unlink()
    assert header(project, service, "m") is None


PINS = ("module m(\n`ifdef FAST\n  input quick,\n`endif\n`ifdef SYNTHESIS\n  input chip,\n`endif\n"
        "  input a);\nendmodule\n")


@pytest.mark.parametrize(("files", "sources", "design", "expected"), [
    ({"src/m.sv": PINS}, ["src/m.sv"], {}, ["chip", "a"]),
    ({"src/m.sv": PINS}, ["src/m.sv"], {"defines": {"FAST": "1"}}, ["quick", "chip", "a"]),
    # What the file includes itself, through a second file and a folder of the settings.
    ({"src/m.sv": '`include "set.svh"\n' + PINS, "inc/set.svh": '`include "deep.svh"\n',
      "inc/deep.svh": "`define FAST\n"}, ["src/m.sv"], {"includeDirs": ["inc"]},
     ["quick", "chip", "a"]),
    # The tools read one source after the other, so a name of an earlier one still counts.
    ({"src/first.sv": "`define FAST\n", "src/m.sv": PINS}, ["src/first.sv", "src/m.sv"], {},
     ["quick", "chip", "a"]),
    ({"src/last.sv": "`define FAST\n", "src/m.sv": PINS}, ["src/m.sv", "src/last.sv"], {},
     ["chip", "a"]),
    # The module stands in a file that a source includes, and files that include each other end.
    ({"src/all.sv": '`define FAST\n`include "m.svh"\n', "src/m.svh": '`include "all.sv"\n' + PINS},
     ["src/all.sv"], {}, ["quick", "chip", "a"]),
])
def test_names_are_defined_as_the_tools_see_them(make, files, sources, design, expected) -> None:
    service, project = make(files, sources, **design)
    assert [pin.name for pin in header(project, service, "m").pins] == expected


def test_a_simulation_sees_other_pins(make) -> None:
    service, project = make({"src/m.sv": PINS}, ["src/m.sv"])
    assert [pin.name for pin in header(project, service, "m", "simulation").pins] == ["a"]


@pytest.mark.parametrize(("source", "bare"), [
    ("module m;\nendmodule", True), ("module m();\nendmodule", True),
    ("module m #(parameter W = 1) ( );\n  wire a;\nendmodule", True),
    ("module m(input a);\nendmodule", False),
    # Something stands there, and it cannot be read.
    ("module m(a, b);\nendmodule", False), ("module m(`PINS);\nendmodule", False),
    ("module m;\n  input a;\nendmodule", False), ("module m(", False),
    ('module m(\n`include "pins.svh"\n);\nendmodule', False)])
def test_a_module_without_pins_is_not_one_whose_pins_were_not_read(source, bare) -> None:
    head = read(source)
    assert (head.bare, head.pins == ()) == (bare, "input a)" not in source)


def test_one_reading_gives_each_head_as_a_reading_of_its_own(make) -> None:
    from nanomuckd.design_hierarchy import index_project
    from nanomuckd.module_header import headers

    service, project = make({
        "src/a.sv": '`include "set.svh"\nmodule a(input x);\nendmodule\n' + PINS,
        "inc/set.svh": "`define FAST\n",
        # A second module of the same name does not count, and one name is known only from here on.
        "src/b.sv": "module b #(parameter W = 2)(input y);\nendmodule\n`define LATE\n"
                    "module a(input other);\nendmodule\n",
        "src/c.sv": "module c(\n`ifdef LATE\n  input late,\n`endif\n  input z);\nendmodule\n"
                    '`include "d.svh"\n', "src/d.svh": "module d;\nendmodule\n",
        "src/e.sv": "module (input unread);\nendmodule\n"},
        ["src/a.sv", "src/b.sv", "src/c.sv", "src/e.sv"], includeDirs=["inc"])
    for view in ("synthesis", "simulation"):
        modules = index_project(project, service, view)[0]
        assert {*modules} == {"a", "m", "b", "c", "d"}
        found = headers(project, service, modules, view)
        assert found == {name: header(project, service, name, view) for name in modules}
        assert [pin.name for pin in found["c"].pins] == ["late", "z"]
        assert [pin.name for pin in found["a"].pins] == ["x"]
        # Only those that are asked for, although a stands beside m, and c in a later file.
        some = {name: modules[name] for name in ("a", "c")}
        assert headers(project, service, some, view) == {name: found[name] for name in some}
        assert headers(project, service, {}, view) == {}


@pytest.mark.parametrize(("listed", "expected"), [
    ("", (False, [("A", False, False), ("B", True, False)])),
    ("#()", (True, [("A", True, True), ("B", True, False)])),
    ("#(int C = 1)", (True, [("C", False, False), ("A", True, True), ("B", True, False)]))])
def test_a_list_in_the_head_fixes_the_parameters_below_it(listed: str, expected: tuple) -> None:
    head = read(f"module m {listed};\n  parameter A = 1;\n  localparam B = 2;\nendmodule\n")
    assert (head.listed, [(one.name, one.local, one.beside) for one in head.parameters]) == expected


def test_the_list_of_an_instance_as_the_source_writes_it() -> None:
    head = read("// first\nmodule m;\n  sub #(.A(8), /* two */ .B($clog2(1 + 7))) one ();\n"
                "  sub two ();\n  sub #(4,\n    3) three ();\n  sub #() four ();\nendmodule\n")
    named = [("A", ".A(8)"), ("B", ".B($clog2(1 + 7))")]
    assert given_to(head, "sub", "one", 2) == ("#(.A(8), .B($clog2(1 + 7)))", named)
    assert given_to(head, "sub", "three", 5) == ("#(4, 3)", [("", "4"), ("", "3")])
    assert given_to(head, "sub", "four", 6) == ("#()", [])
    assert given_to(head, "sub", "two", 3) == given_to(head, "sub", "one", 9) == ("", [])
