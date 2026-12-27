"""The values of the parameters of the top module: what each run is told, what a test really tried,
and why a run cannot start with them. No project file can hold them yet, so they are put in here."""

from __future__ import annotations

import copy
from collections import Counter
from pathlib import Path

import pytest
from nanomuckd import module_parameters
from nanomuckd.design_hierarchy import parse
from nanomuckd.models import ProjectInfo
from nanomuckd.module_parameters import flags, for_build, for_chip, not_yet, refusal, values
from nanomuckd.new_test import write_test
from nanomuckd.projects import ProjectService
from nanomuckd.run_verdict import verdict
from nanomuckd.targets import wafer_space

COUNTER = "src/counter.sv"
PLACE = "Project settings, RTL inputs"
# The empty frame of one test: what it declares, and what it hands on to the counter.
TEST = """module counter_tb{head};
  {body}
  counter {given} dut ();
endmodule
"""
FIFO = """module fifo #(parameter W = 4) (input clk, input [W-1:0] d, output reg [W-1:0] q);
  always @(posedge clk) q <= d;
endmodule
"""


class Lab:
    """The counter of the examples, with values for its parameters and files of its own."""

    def __init__(self, folder: Path) -> None:
        self.projects = ProjectService()
        made = self.projects.create(str(folder), "Lab", "counter")
        self.root, self.path = Path(made.root), made.descriptorPath
        self.descriptor = copy.deepcopy(made.descriptor)

    def file(self, name: str, text: str) -> None:
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8", newline="\n")

    def set(self, **given: int) -> Lab:
        self.descriptor["design"]["parameters"] = given
        return self

    def counter(self, listed: str, body: str = "") -> None:
        self.file(COUNTER, f"module counter #({listed}) (input clk, output q);\n{body}endmodule\n")

    def test(self, given: str = "", head: str = "", body: str = "") -> None:
        self.file("tb/counter_tb.sv", TEST.format(given=given, head=head, body=body))

    @property
    def project(self) -> ProjectInfo:
        return ProjectInfo(root=str(self.root.resolve()), descriptorPath=self.path,
                           descriptor=self.descriptor)

    def tested(self) -> tuple[dict, list, list]:
        found = module_parameters.tested(self.project, self.projects)
        return found.taken, found.wrong, found.unseen

    def remarks(self, kind: str = "simulation") -> list[dict[str, str]]:
        return module_parameters.remarks(self.project, self.projects, kind)

    def refused(self) -> tuple[str, str | None, str | None] | None:
        found = refusal(self.project, self.projects)
        return found and (found.message, found.hint, found.action)


@pytest.fixture
def lab(tmp_path: Path) -> Lab:
    return Lab(tmp_path)


def test_a_project_without_values_gets_nothing(lab: Lab) -> None:
    for descriptor in (lab.descriptor, {"design": {**lab.descriptor["design"], "parameters": {}}},
                       {}):
        assert (values(descriptor), for_chip(descriptor), for_build(descriptor)) == ({}, {}, [])
    assert lab.tested() == ({}, [], []) and lab.refused() is None
    assert [lab.remarks(kind) for kind in sorted(module_parameters.USES)] == [[]] * 5
    assert not any(not_yet(lab.project, what) for what in ("proof", "comparison", "estimate"))
    assert flags({}, "verilator", "counter_tb") == flags({}, "icarus", "counter_tb") == []


def test_each_tool_gets_the_values_in_its_own_way(lab: Lab) -> None:
    descriptor = lab.set(WIDTH=16, DEPTH=4).descriptor
    assert values(descriptor) == {"WIDTH": 16, "DEPTH": 4}
    assert for_build(descriptor) == ["WIDTH=16", "DEPTH=4"]
    assert flags({"WIDTH": 16, "DEPTH": 4}, "verilator", "my_test") == ["-GWIDTH=16", "-GDEPTH=4"]
    assert flags({"WIDTH": 16}, "icarus", "my_test") == ["-Pmy_test.WIDTH=16"]
    # The frame of a chip with pads hands on what the chip settings say, and the values over them.
    # They never reach a simulator: a text or a real number can be among them.
    descriptor["chip"] = {"coreParameters": {"WIDTH": 8, "NAME": '"a b"'}}
    assert for_chip(descriptor) == {"WIDTH": 16, "NAME": '"a b"', "DEPTH": 4}
    assert values(descriptor) == {"WIDTH": 16, "DEPTH": 4}
    assert for_build(descriptor) == []   # its top is the frame, and that has no WIDTH


def test_the_values_that_an_old_project_gives_librelane_itself(lab: Lab) -> None:
    lab.descriptor["asic"]["overrides"] = {"SYNTH_PARAMETERS": ["WIDTH=12", 5]}
    assert for_build(lab.descriptor) == ["WIDTH=12", "5"]
    lab.descriptor["asic"]["overrides"] = {"SYNTH_PARAMETERS": ["WIDTH=12"]}
    assert for_build(lab.descriptor) == ["WIDTH=12"]
    assert values(lab.descriptor) == {} and lab.refused() is None and lab.remarks("asic_flow") == []


@pytest.mark.parametrize("own", [5, True, "WIDTH=12", {"WIDTH": 12}, None])
def test_what_is_no_list_gives_librelane_nothing(lab: Lab, own) -> None:
    """The project file allows it, and a build stops at it with a sentence of its own."""
    lab.descriptor["asic"]["overrides"] = {"SYNTH_PARAMETERS": own}
    assert for_build(lab.descriptor) == []


# ----------------------------------------------------------------- what a test tried

OWN = " #(parameter int WIDTH = 8)"


@pytest.mark.parametrize(("given", "head", "body", "expected"), [
    # The test hands on a parameter of its own, which the simulator can set.
    ("#(.WIDTH(WIDTH))", OWN, "", ({"WIDTH": 16}, [], [])),
    ("#(.WIDTH(WIDTH))", "", "parameter WIDTH = 8;", ({"WIDTH": 16}, [], [])),
    ("#(WIDTH)", OWN, "", ({"WIDTH": 16}, [], [])),
    # A number, by name or by its place.
    ("#(.WIDTH(16))", "", "", ({}, [], [])), ("#(1_6)", "", "", ({}, [], [])),
    ("#(.WIDTH(8))", "", "", ({}, [("WIDTH", 8)], [])),
    ("#(12)", "", "", ({}, [("WIDTH", 12)], [])),
    # A number with a name that nothing outside can change.
    ("#(.WIDTH(WIDTH))", "", "localparam WIDTH = 16;", ({}, [], [])),
    ("#(.WIDTH(W))", "", "localparam int W = 4;", ({}, [("WIDTH", 4)], [])),
    ("#(.WIDTH(WIDTH))", " #(parameter N = 1)", "parameter WIDTH = 4;",
     ({}, [("WIDTH", 4)], [])),
    # Nothing: the value of the source counts.
    ("", "", "", ({}, [("WIDTH", 8)], [])), ("#(.WIDTH())", OWN, "", ({}, [("WIDTH", 8)], [])),
    # What only the simulator knows.
    ("#(.WIDTH(2 * WIDTH))", OWN, "", ({}, [], ["WIDTH"])),
    ("#(.WIDTH(N))", " #(parameter N = 16)", "", ({}, [], ["WIDTH"])),
    ("#(.WIDTH($clog2(9)))", "", "", ({}, [], ["WIDTH"])),
    ("#(.WIDTH(8'd16))", "", "", ({}, [], ["WIDTH"])),
    ("#(.WIDTH(WIDTH))", "", "localparam WIDTH = 2 * 8;", ({}, [], ["WIDTH"])),
    ("", "", "defparam dut.WIDTH = 16;", ({}, [], ["WIDTH"])),
    ("#(.WIDTH(WIDTH))", OWN, "if (WIDTH > 4)", ({}, [], ["WIDTH"])),
    ("#(.WIDTH(WIDTH))", OWN, "for (genvar i = 0; i < 2; i++)", ({}, [], ["WIDTH"])),
])
def test_what_the_test_hands_on(lab: Lab, given: str, head: str, body: str, expected) -> None:
    lab.set(WIDTH=16).test(given, head, body)
    assert lab.tested() == expected


@pytest.mark.parametrize(("own", "takes"), [
    ("logic [3:0] WIDTH = 8", False), ("logic [1:0][1:0] WIDTH = 8", False),
    ("bit WIDTH = 1", False), ('string WIDTH = "8"', False), ("real WIDTH = 8.0", False),
    ("WIDTH = 1.5", False), ("logic [4:0] WIDTH = 8", True), ("byte WIDTH = 8", True)])
def test_a_parameter_of_the_test_that_cannot_hold_the_value(
        lab: Lab, own: str, takes: bool) -> None:
    lab.set(WIDTH=16).test("#(.WIDTH(WIDTH))", f" #(parameter {own})")
    assert lab.tested() == (({"WIDTH": 16}, [], []) if takes else ({}, [], ["WIDTH"]))
    assert lab.refused() is None
    assert lab.remarks() == ([{"id": "with", "text": "With WIDTH 16."}] if takes else [{
        "id": "parameters", "text": "NanoMuck cannot see which WIDTH counter_tb tested."}])


def test_a_place_in_the_list_counts_only_what_can_be_set(lab: Lab) -> None:
    lab.set(DEPTH=4, WIDTH=16)
    lab.counter("parameter WIDTH = 8, DEPTH = 2")
    lab.test("#(16, 4)")
    assert lab.tested() == ({}, [], [])
    lab.test("#(4)")
    assert lab.tested() == ({}, [("DEPTH", 2), ("WIDTH", 4)], [])
    lab.counter("parameter WIDTH = 8, localparam HALF = 4, parameter DEPTH = 2")
    lab.test("#(16, 4)")
    assert lab.tested() == ({}, [], ["DEPTH"])


def test_one_instance_with_all_values_is_enough(lab: Lab) -> None:
    lab.set(WIDTH=16).test("#(.WIDTH(8)) other (); counter #(.WIDTH(16))")
    assert lab.tested() == ({}, [], [])
    # The one with the number needs nothing, so the other keeps the width that its author chose.
    lab.test("#(.WIDTH(WIDTH)) other (); counter #(.WIDTH(16))", OWN)
    assert lab.tested() == ({}, [], [])
    lab.test("#(.WIDTH(8)) other (); counter #(.WIDTH(WIDTH))", OWN)
    assert lab.tested() == ({"WIDTH": 16}, [], [])
    # Two values in two instances were never tried together.
    lab.counter("parameter WIDTH = 8, DEPTH = 2")
    lab.set(WIDTH=16, DEPTH=4).test("#(.WIDTH(16)) other (); counter #(.DEPTH(4))")
    assert lab.tested() == ({}, [("DEPTH", 2)], [])


SMALL, TINY = "counter #(.WIDTH(8)) small ();", "counter #(.WIDTH(4)) tiny ();"
WIDE = "generate counter #(.WIDTH(16)) wide (); endgenerate"
LOOP = ("for (genvar i = 1; i < 3; i++) begin : g counter #(.WIDTH(8 * i)) dut (); end")
BOARD = "module board; counter #(.WIDTH(16)) dut (); endmodule\n"


@pytest.mark.parametrize("body", [
    f"{SMALL}\n{WIDE}", f"{WIDE}\n{SMALL}", f"{SMALL}\n{LOOP}", f"{LOOP}\n{SMALL}",
    f"{SMALL}\nif (1) begin counter #(.WIDTH(16)) wide (); end",
    f"{SMALL}\ncounter #(.WIDTH(4 * 4)) wide ();", f"{SMALL}\nboard u ();"])
def test_another_width_is_said_only_when_no_instance_can_have_the_right_one(
        lab: Lab, body: str) -> None:
    lab.set(WIDTH=16).file("tb/counter_tb.sv", f"module counter_tb;\n{body}\nendmodule\n{BOARD}")
    assert lab.tested() == ({}, [], ["WIDTH"])
    assert lab.remarks() == [{"id": "parameters", "text":
                              "NanoMuck cannot see which WIDTH counter_tb tested."}]


def test_several_instances_that_are_all_wrong(lab: Lab) -> None:
    for body in (f"{SMALL}\n{TINY}", f"{TINY}\n{SMALL}"):   # nobody places the board
        lab.set(WIDTH=16)
        lab.file("tb/counter_tb.sv", f"module counter_tb;\n{body}\nendmodule\n{BOARD}")
        assert lab.tested() == ({}, [("WIDTH", 8 if body.startswith(SMALL) else 4)], [])


def test_a_design_that_the_test_does_not_place_itself(lab: Lab) -> None:
    lab.set(WIDTH=16)
    lab.file("tb/counter_tb.sv", "module counter_tb; board u (); endmodule\n"
             "module board; counter #(.WIDTH(16)) dut (); endmodule\n")
    assert lab.tested() == ({}, [], ["WIDTH"])
    (lab.root / "tb/counter_tb.sv").unlink()
    assert lab.tested() == ({}, [], ["WIDTH"])
    lab.descriptor["simulation"]["top"] = "counter"   # it drives itself
    assert lab.tested() == ({"WIDTH": 16}, [], [])


def test_a_test_made_from_the_pins_takes_every_value(lab: Lab) -> None:
    made = write_test(lab.project, lab.projects, "counter", "my_test")
    lab.file("tb/counter_tb.sv", made["text"])
    lab.descriptor["simulation"]["top"] = "my_test"
    lab.set(WIDTH=16)
    assert lab.tested() == ({"WIDTH": 16}, [], [])
    assert lab.remarks() == [{"id": "with", "text": "With WIDTH 16."}]


def test_the_result_says_what_was_tried(lab: Lab) -> None:
    lab.set(WIDTH=16)   # the test of the example hands nothing on
    assert lab.remarks() == [{"id": "parameters", "text":
                              "counter_tb tested counter with WIDTH 8, not with 16."}]
    lab.set(WIDTH=8)    # the value of the source
    assert lab.remarks() == [{"id": "with", "text": "With WIDTH 8."}]
    lab.set(WIDTH=16).test("#(.WIDTH(4 * 4))")
    assert lab.remarks() == [{"id": "parameters", "text":
                              "NanoMuck cannot see which WIDTH counter_tb tested."}]
    lab.counter("parameter WIDTH = 8, DEPTH = 2, SIZE = 3, STEP = 1")
    lab.set(WIDTH=16, DEPTH=4, SIZE=5, STEP=6).test("#(.SIZE(1 + 4), .STEP(3 * 2))")
    assert [one["text"] for one in lab.remarks()] == [
        "counter_tb tested counter with WIDTH 8 and DEPTH 2, not with 16 and 4.",
        "NanoMuck cannot see which SIZE and STEP counter_tb tested."]
    # The other runs of the design use the values, whatever the test does.
    for kind in ("rtl_lint", "asic_flow", "cdc", "constraints"):
        assert lab.remarks(kind) == [
            {"id": "with", "text": "With WIDTH 16, DEPTH 4, SIZE 5 and STEP 6."}]
    assert lab.remarks("formal") == lab.remarks("equivalence") == lab.remarks("monte_carlo") == []
    lab.set(LENGTH=3)   # this run is refused, so it used nothing
    assert lab.remarks() == lab.remarks("rtl_lint") == []


def test_every_value_is_named(lab: Lab) -> None:
    names = "ABCDEF"
    lab.counter("parameter " + ", ".join(f"{name} = 1" for name in names))
    lab.set(**dict.fromkeys(names, 2)).test()
    assert lab.remarks("rtl_lint") == [
        {"id": "with", "text": "With A 2, B 2, C 2, D 2, E 2 and F 2."}]
    assert lab.remarks() == [{"id": "parameters", "text": (
        "counter_tb tested counter with A 1, B 1, C 1, D 1, E 1 and F 1, "
        "not with 2, 2, 2, 2, 2 and 2.")}]
    lab.test(f"#({', '.join(f'.{name}(1 + 1)' for name in names)})")
    assert lab.remarks() == [{"id": "parameters", "text": (
        "NanoMuck cannot see which A, B, C, D, E and F counter_tb tested.")}]
    lab.descriptor["target"] = {"profile": "tinytapeout-sky130-ttsky26d"}
    assert lab.refused() == (
        "Tiny Tapeout builds from your source and does not know A 2, B 2, C 2, D 2, E 2 and F 2.",
        f"Write A = 2, B = 2, C = 2, D = 2, E = 2 and F = 2 into {COUNTER}, and take them out of "
        f"{PLACE}.", "settings.design.parameters")


def test_a_test_of_another_width_is_not_passed(lab: Lab) -> None:
    def said(**more) -> tuple[str, str]:
        found = verdict({"id": "lint-1", "kind": "rtl_lint", "status": "succeeded", **more},
                        lab.root)
        return found.state, found.detail

    lab.file(".wafersmith/runs/lint-1/rtl-lint.json",
             '{"status": "clean", "passed": true, "diagnostics": []}')
    state, plain = said()
    assert state == "passed" and said(remarks=[]) == (state, plain)
    assert said(remarks=[{"id": "with", "text": "With WIDTH 16."}]) == (
        "passed", f"{plain} With WIDTH 16.")
    wrong = "counter_tb tested counter with WIDTH 8, not with 16."
    assert said(remarks=[{"id": "parameters", "text": wrong}]) == ("review", f"{wrong} {plain}")


# ----------------------------------------------------------------- why a run cannot start


@pytest.mark.parametrize(("listed", "body", "given", "message", "hint"), [
    ("parameter WIDTH = 8", "", {"WIDTH": 16, "DEPTH": 4}, "counter has no parameter DEPTH.",
     f"Take it out of {PLACE}."),
    ("parameter DEPTH = 8, localparam WIDTH = 8", "", {"WIDTH": 16},
     "WIDTH of counter has a fixed value in the source, so nothing outside can set it.",
     f"Take it out of {PLACE}."),
    ("parameter DEPTH = 8", "parameter WIDTH = 8;\n", {"WIDTH": 16},
     "WIDTH of counter has a fixed value in the source, so nothing outside can set it.",
     f"Take it out of {PLACE}."),
    *((listed, "", {"INIT": 1}, f"INIT of counter {kind}. NanoMuck can set whole numbers only.",
       f"Take it out of {PLACE}, and write the value into the source.") for listed, kind in (
        ('parameter INIT = "a.mem"', "is a text"), ("parameter string INIT = NAME", "is a text"),
        ("parameter real INIT = 1", "is a real number"),
        ("parameter INIT = 1.5", "is a real number"), ("parameter type INIT = logic", "is a type"),
        ("parameter INIT [2] = '{1, 2}", "is an array"),
        ("parameter pkg::mode_t INIT = pkg::FAST", "has a type of its own, pkg::mode_t"))),
    ("parameter logic [3:0] WIDTH = 8", "", {"WIDTH": 16},
     "16 does not fit into WIDTH of counter: it has 4 bits in the source.",
     "Give it more bits there, or choose a number up to 15."),
    ("parameter bit WIDTH = 0", "", {"WIDTH": 2},
     "2 does not fit into WIDTH of counter: it has 1 bit in the source.",
     "Give it more bits there, or choose a number up to 1."),
    ("parameter byte WIDTH = 8", "", {"WIDTH": 128},
     "128 does not fit into WIDTH of counter: it has 8 bits in the source.",
     "Give it more bits there, or choose a number up to 127."),
    *((f"parameter {type_} WIDTH = 8", "", {"WIDTH": 300},
       f"300 does not fit into WIDTH of counter: it has {bits} bits in the source.",
       f"Give it more bits there, or choose a number up to {most}.") for type_, bits, most in (
        ("logic [7 : 0]", 8, 255), ("logic [ 0:7 ]", 8, 255), ("[7 :0]", 8, 255),
        ("logic [1:0][3:0]", 8, 255), ("bit signed [1:0] [0 : 3]", 8, 127))),
])
def test_a_value_that_the_module_cannot_take(lab: Lab, listed: str, body: str, given: dict,
                                             message: str, hint: str) -> None:
    lab.counter(listed, body)
    assert lab.set(**given).refused() == (message, hint, "settings.design.parameters")


@pytest.mark.parametrize("listed", [
    "parameter WIDTH = 8", "parameter int WIDTH = 8", "parameter int unsigned WIDTH = 8",
    "parameter WIDTH = 4'd8", "parameter WIDTH = 8'h1E", "parameter [7:0] WIDTH = 8",
    "parameter signed WIDTH = 8", "parameter byte unsigned WIDTH = 8", "parameter WIDTH = 2 * 4",
    "parameter N = 2, parameter logic [N:0] WIDTH = 8", "parameter logic [1:0][3:0] WIDTH = 8",
    # How many bits these have only a tool knows.
    "parameter N = 7, parameter logic [1:0][N:0] WIDTH = 8", "parameter logic [4-1:0] WIDTH = 8",
    "parameter logic [99999:0][99999:0][99999:0] WIDTH = 8"])
def test_a_value_that_the_module_takes(lab: Lab, listed: str) -> None:
    lab.counter(listed)
    assert lab.set(WIDTH=200).refused() is None


def test_a_module_that_cannot_be_read(lab: Lab) -> None:
    said = ("NanoMuck could not read the parameters of counter.",
            f"Look at the beginning of this module, or take the values out of {PLACE}.",
            "settings.design.parameters")
    lab.set(WIDTH=16)
    for text in ("module other; endmodule\n", "module counter #(parameter\nendmodule\n"):
        lab.file(COUNTER, text)
        assert lab.refused() == said, text
    (lab.root / COUNTER).unlink()
    assert lab.refused() == said


def test_a_module_with_a_part_from_another_file(lab: Lab) -> None:
    said = ("NanoMuck could not read the parameters of counter.",
            "A part of this module comes in with `include. Write the parameter DEPTH into "
            f"{COUNTER} itself, or take it out of {PLACE}.", "settings.design.parameters")
    lab.file("src/p.vh", "parameter DEPTH = 4;\n")
    new, old = "module counter (input clk, output q);\n", (
        "module counter (clk, q);\ninput clk; output q;\n")
    part = '`include "p.vh"\n'
    for text in (f"{new}{part}endmodule\n", f"{old}{part}endmodule\n",
                 f"{new}{part}assign q = clk;\nendmodule\n",
                 f"{new}assign q = clk;\n\n  {part}\nendmodule : counter\n",
                 f"module counter #(\n{part}) (input clk);\nendmodule\n",
                 f"module counter (clk, q);\n{part}endmodule\n"):
        lab.file(COUNTER, text)
        assert lab.set(DEPTH=8).refused() == said, text
    # What stands in the file itself is known all the same.
    lab.file(COUNTER, f"{new}parameter WIDTH = 8;\n{part}endmodule\n")
    assert lab.set(WIDTH=16).refused() is None
    assert lab.set(WIDTH=16, DEPTH=8).refused() == said
    # A part of another module, or of none, says nothing about this one.
    gone = ("counter has no parameter DEPTH.", f"Take it out of {PLACE}.",
            "settings.design.parameters")
    for text in (f"{part}{new}endmodule\n", f"{new}endmodule\n{part}",
                 f"{new}endmodule\nmodule other;\n{part}endmodule\n",
                 f"{new}`ifdef NEVER\n{part}`endif\nendmodule\n"):
        lab.file(COUNTER, text)
        assert lab.set(DEPTH=8).refused() == gone, text


def test_a_build_that_cannot_take_a_value_stops_every_run(lab: Lab) -> None:
    """Else the test would be about another circuit than the chip."""
    asic = lab.descriptor["asic"]
    write = f"Write WIDTH = 16 into {COUNTER}, and take it out of {PLACE}."
    assert lab.set(WIDTH=16).refused() is None
    lab.descriptor["target"] = {"profile": "tinytapeout-sky130-ttsky26d"}
    assert lab.refused() == ("Tiny Tapeout builds from your source and does not know WIDTH 16.",
                             write, "settings.design.parameters")
    lab.descriptor["target"] = {"profile": "wafer-space-gf180-run3"}
    assert lab.refused() == ("The build for wafer.space does not know WIDTH 16.", write,
                             "settings.design.parameters")
    del lab.descriptor["target"]
    lab.descriptor["asic"] = asic | {"flow": "orfs"}
    assert lab.refused() == ("The build with ORFS cannot set parameters yet.", write,
                             "settings.design.parameters")
    lab.descriptor["asic"] = asic | {"overrides": {"SYNTH_PARAMETERS": ["WIDTH=12"]}}
    assert lab.refused() == (
        "Two places set parameters for the build: RTL inputs and SYNTH_PARAMETERS.",
        "Take SYNTH_PARAMETERS out of the LibreLane variables in Project settings, Digital ASIC "
        "build.", "settings.asic")
    lab.descriptor["asic"] = asic
    lab.descriptor["chip"] = {"coreParameters": {"WIDTH": 8}}
    assert lab.refused() == (
        "WIDTH is 16 in RTL inputs and 8 in the settings of the chip.", "Keep one of them. The "
        "second one stands in the project file under chip, coreParameters.",
        "settings.design.parameters")
    for same in ({"WIDTH": 16}, {"WIDTH": "16"}, {"DEPTH": 8}, {}):
        lab.descriptor["chip"] = {"coreParameters": same}
        assert lab.refused() is None


def test_the_frame_of_wafer_space_sets_the_number_of_the_pads(lab: Lab) -> None:
    """A number in the source would change a test, and nothing in the chip."""
    lab.file("src/chip_core.sv", (
        Path(__file__).parents[2] / "examples/ws-chip/src/chip_core.sv").read_text(
            encoding="utf-8").replace("NUM_ANALOG_PADS = 4", "NUM_ANALOG_PADS = 4, WIDTH = 8"))
    lab.descriptor["design"] |= {"top": "chip_core", "sources": ["src/chip_core.sv"]}
    lab.descriptor["target"] = {"profile": "wafer-space-gf180-run3"}
    assert lab.set(NUM_INPUT_PADS=6).refused() == (
        "The frame of wafer.space sets NUM_INPUT_PADS itself, from the size of the slot.",
        f"Take it out of {PLACE}.", "settings.design.parameters")
    assert lab.set(NUM_ANALOG_PADS=2, WIDTH=16, NUM_BIDIR_PADS=8).refused() == (
        "The frame of wafer.space sets NUM_ANALOG_PADS and NUM_BIDIR_PADS itself, from the size "
        "of the slot.", f"Take them out of {PLACE}.", "settings.design.parameters")
    assert lab.set(WIDTH=16).refused() == (
        "The build for wafer.space does not know WIDTH 16.",
        f"Write WIDTH = 16 into src/chip_core.sv, and take it out of {PLACE}.",
        "settings.design.parameters")


@pytest.mark.parametrize("profile", wafer_space.RUNS)
def test_these_are_the_parameters_that_the_frame_hands_on(profile: str) -> None:
    frame = wafer_space.assets(wafer_space.RUNS[profile]) / "template/src/chip_top.sv"
    [chip] = parse(frame.read_text(encoding="utf-8"), "chip_top.sv", {"SYNTHESIS"})
    [core] = [one for one in chip.instances if one.module == wafer_space.CORE]
    assert core.params == {name: name for name in module_parameters.FRAME_SETS}


@pytest.mark.parametrize("macro", [False, True])
@pytest.mark.parametrize(("placed", "value"), [
    ("fifo #(.W(WIDTH)) u ();", "WIDTH"), ("fifo #(WIDTH + 1) u ();", "WIDTH"),
    ("localparam HALF = WIDTH / 2; localparam N = HALF - 1; fifo #(.W(N)) u ();", "WIDTH"),
    ("middle #(.N(DEPTH)) u ();", "DEPTH"), ("middle #(DEPTH) u ();", "DEPTH"),
    ("fifo #(.W(8)) u ();", None), ("fifo u ();", None), ("middle #(.M(WIDTH)) u ();", None)])
def test_a_finished_block_has_the_value_that_it_was_built_with(
        lab: Lab, placed: str, value: str | None, macro: bool) -> None:
    lab.file("src/fifo.v", FIFO)
    lab.file("src/middle.v", "module middle #(parameter N = 2, M = 1) (); fifo #(.W(N)) u (); "
                             "endmodule\n")
    lab.descriptor["design"]["sources"].append("src/middle.v")
    lab.counter("parameter WIDTH = 8, DEPTH = 2", f"{placed}\n")
    assert lab.set(WIDTH=16, DEPTH=4).refused() is None
    block = {"fifo": {"sources": ["src/fifo.v"], "dieArea": [0, 0, 50, 50],
                      "clock": {"port": "clk", "periodNs": 10}}}
    if macro:   # one that the project gives LibreLane itself
        lab.descriptor["asic"]["overrides"] = {"MACROS": {"fifo": {"gds": ["dir::fifo.gds"]}}}
    else:
        lab.descriptor["blocks"] = block
    # A macro has no source here, so nobody knows the name that stands at its first place.
    own = "parameter 1" if macro and placed.startswith("fifo #(WIDTH") else "W"
    assert lab.refused() == (value and (
        f"The finished block fifo gets {value}, and it was built with the value of its source.",
        f"Write {value} = {lab.descriptor['design']['parameters'][value]} into {COUNTER}, and "
        f"take it out of {PLACE}. Then give {own} of fifo the value that it gets now, in its own "
        "source, and build the block again.", "settings.design.parameters"))
    if value:   # which is enough: the other value can stay where it is
        del lab.descriptor["design"]["parameters"][value]
        assert lab.refused() is None


def with_a_finished_block(lab: Lab, fifo: str = FIFO) -> Lab:
    lab.file("src/fifo.v", fifo)
    lab.descriptor["blocks"] = {"fifo": {"sources": ["src/fifo.v"], "dieArea": [0, 0, 50, 50],
                                         "clock": {"port": "clk", "periodNs": 10}}}
    return lab


def test_a_finished_block_that_gets_two_values(lab: Lab) -> None:
    with_a_finished_block(lab, FIFO.replace("W = 4", "W = 4, D = 2, K = 1"))
    for given in ("#(.W(WIDTH), .K(3), .D(DEPTH))", "#(WIDTH, DEPTH + 1, 3)"):
        lab.counter("parameter WIDTH = 8, DEPTH = 2", f"fifo {given} u ();\n")
        assert lab.set(WIDTH=16, DEPTH=4).refused() == (
            "The finished block fifo gets WIDTH and DEPTH, and it was built with the values of its "
            "source.", f"Write WIDTH = 16 and DEPTH = 4 into {COUNTER}, and take them out of "
            f"{PLACE}. Then give W and D of fifo the values that they get now, in its own source, "
            "and build the block again.", "settings.design.parameters")
    lab.counter("parameter WIDTH = 8, DEPTH = 2, K = 1, TOTAL = WIDTH * 2",
                "fifo #(.W(TOTAL * DEPTH)) u ();\n")
    assert lab.set(DEPTH=4, K=3, WIDTH=16).refused() == (
        "The finished block fifo gets DEPTH and WIDTH, and it was built with the value of its "
        "source.", f"Write DEPTH = 4 and WIDTH = 16 into {COUNTER}, and take them out of {PLACE}. "
        "Then give W of fifo the value that it gets now, in its own source, and build the block "
        "again.", "settings.design.parameters")


# The module between: N comes from the design, and M is worked out from it when nobody sets it.
MIDDLE = "module middle #(parameter N = 2, M = N * 2) (); fifo #(.W(M)) u (); endmodule\n"


@pytest.mark.parametrize(("listed", "placed", "value"), [
    ("parameter WIDTH = 8, TOTAL = WIDTH * 2", "fifo #(.W(TOTAL)) u ();", "WIDTH"),
    ("parameter WIDTH = 8, TOTAL = WIDTH * 2, localparam AW = $clog2(TOTAL)", "fifo #(AW) u ();",
     "WIDTH"),
    ("parameter WIDTH = 8", "parameter TOTAL = WIDTH * 2; fifo #(.W(TOTAL)) u ();", "WIDTH"),
    ("parameter WIDTH = 8, TOTAL = 2 * 8", "fifo #(.W(TOTAL)) u ();", None),
    ("parameter WIDTH = 8", "middle #(.N(WIDTH)) u ();", "WIDTH"),
    ("parameter WIDTH = 8", "middle #(WIDTH) u ();", "WIDTH"),
    ("parameter WIDTH = 8", "middle #(.N(WIDTH), .M()) u ();", "WIDTH"),
    ("parameter WIDTH = 8", "middle #(.N(WIDTH), .M(4)) u ();", None),
    ("parameter WIDTH = 8", "middle #(WIDTH, 4) u ();", None),
    ("parameter WIDTH = 8", "middle #(.N(WIDTH), .M(4)) a (); middle #(.N(WIDTH)) b ();", "WIDTH"),
    ("parameter WIDTH = 8", "middle #(.N(WIDTH)) b (); middle #(.N(WIDTH), .M(4)) a ();", "WIDTH")])
def test_a_value_that_reaches_a_finished_block_through_another_parameter(
        lab: Lab, listed: str, placed: str, value: str | None) -> None:
    with_a_finished_block(lab).file("src/middle.v", MIDDLE)
    lab.descriptor["design"]["sources"].append("src/middle.v")
    lab.counter(listed, f"{placed}\n")
    said = lab.set(WIDTH=16).refused()
    assert (said and said[0]) == (value and f"The finished block fifo gets {value}, and it was "
                                  "built with the value of its source.")


def test_a_value_of_its_own_comes_from_no_other_parameter(lab: Lab) -> None:
    with_a_finished_block(lab).counter("parameter WIDTH = 8, AMOUNT = WIDTH * 2",
                                       "fifo #(.W(AMOUNT)) u ();\n")
    assert "gets AMOUNT," in lab.set(WIDTH=16, AMOUNT=4).refused()[0]
    assert "gets WIDTH," in lab.set(WIDTH=16).refused()[0]


def test_the_files_are_read_once_however_deep_a_block_stands(lab: Lab, monkeypatch) -> None:
    real, read = Path.read_text, []

    def counted(path: Path, *more, **named) -> str:
        read.append(path.name)
        return real(path, *more, **named)

    monkeypatch.setattr(Path, "read_text", counted)
    with_a_finished_block(lab).counter("parameter WIDTH = 8", "m0 #(.W(WIDTH)) u ();\n")
    lab.set(WIDTH=16)
    for last in (1, 6):
        for at in range(last + 1):
            lab.file(f"src/m{at}.v", f"module m{at} #(parameter W = 4) (); "
                     f"{'fifo' if at == last else f'm{at + 1}'} #(W) u (); endmodule\n")
        lab.descriptor["design"]["sources"] = [
            COUNTER, *(f"src/m{at}.v" for at in range(last + 1))]
        read.clear()
        assert "The finished block fifo gets WIDTH," in lab.refused()[0]
        # Once for what each module places, and once for its parameters.
        assert {*Counter(read).values()} <= {1, 2}, Counter(read)


def test_the_tools_that_cannot_use_values_say_so(lab: Lab) -> None:
    said = {what: not_yet(lab.set(WIDTH=16, DEPTH=4).project, what)
            for what in ("proof", "comparison", "estimate")}
    for what in ("proof", "comparison"):
        assert (said[what].message, said[what].hint, said[what].action) == (
            f"The {what} cannot use WIDTH 16 and DEPTH 4 yet, so it would be about another "
            f"circuit.", f"Write the values into the source, or take them out of {PLACE}.",
            "settings.design.parameters")
    assert (said["estimate"].message, said["estimate"].hint, said["estimate"].action) == (
        "The estimate of the gates cannot use WIDTH 16 and DEPTH 4 yet.",
        "Use the timing check before the layout: it can.", "settings.design.parameters")
