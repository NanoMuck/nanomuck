"""Problems say that a simulation did not try the values of the settings, and the form in Project
settings gets what the source has, what stops the runs and what each test needs."""

from __future__ import annotations

import re
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from nanomuckd.models import ProjectInfo
from nanomuckd.module_parameters import build_router
from nanomuckd.overview import overview
from nanomuckd.projects import ProjectService
from test_module_parameters import COUNTER, OWN, Lab, lab  # noqa: F401 - the fixture
from test_module_parameters_runs import HANDED, run

ROUTE = "/api/v1/projects/module-parameters"
HINT = ("Let the test hand WIDTH on, or make a new test from the pins. Project settings, RTL "
        "inputs, shows what the test needs.")


def rows(lab: Lab) -> list[dict]:  # noqa: F811
    return [row for row in overview(lab.project, lab.projects)["problems"]
            if row["source"] == "simulation"]


async def test_a_simulation_with_other_values_is_a_row_in_problems(lab: Lab) -> None:  # noqa: F811
    await run(lab, "verilator")
    assert rows(lab) == []
    job = await run(lab.set(WIDTH=16), "verilator")
    [row] = rows(lab)
    assert row == row | {
        "id": f"simulation-{job.id}-parameters", "source": "simulation", "severity": "warning",
        "message": "counter_tb tested counter with WIDTH 8, not with 16.", "hint": HINT,
        "job": job.id, "action": "settings.design.parameters", "scope": "current"}
    lab.set(WIDTH=32)   # the run is old now, and says nothing about these settings
    assert rows(lab) == []
    # A test that hands the parameter on tried it, and nothing waits any more.
    lab.set(WIDTH=16).test(HANDED, OWN)
    job = await run(lab, "verilator")
    assert [one["id"] for one in job.remarks] == ["with"] and rows(lab) == []


async def test_each_test_has_a_row_of_its_own(lab: Lab) -> None:  # noqa: F811
    lab.counter("parameter WIDTH = 8, DEPTH = 2")
    lab.file("tb/wide_tb.sv", "module wide_tb;\n  counter #(.WIDTH(4 + 4)) dut ();\nendmodule\n")
    lab.descriptor["design"]["testbenches"].append("tb/wide_tb.sv")
    lab.descriptor["simulation"] |= {"name": "Small", "files": ["tb/counter_tb.sv"], "moreTests": [
        {"name": "Wide", "top": "wide_tb", "files": ["tb/wide_tb.sv"]}]}
    lab.test()
    lab.set(WIDTH=16, DEPTH=4)
    for name in ("Small", "Wide"):
        await run(lab, "icarus", name)
    assert [row["message"] for row in rows(lab)] == [
        "Small: counter_tb tested counter with WIDTH 8 and DEPTH 2, not with 16 and 4.",
        "Wide: wide_tb tested counter with DEPTH 2, not with 4. NanoMuck cannot see which WIDTH "
        "wide_tb tested."]
    assert {row["hint"] for row in rows(lab)} == {HINT.replace("WIDTH", "WIDTH and DEPTH")}


async def test_the_row_asks_only_for_what_the_test_does_not_hand_on(lab: Lab) -> None:  # noqa: F811
    lab.counter("parameter int WIDTH = 8, DEPTH = 2")
    lab.test(HANDED, OWN)
    await run(lab.set(WIDTH=16, DEPTH=4), "verilator")
    [row] = rows(lab)
    assert row["message"] == "counter_tb tested counter with DEPTH 2, not with 4."
    assert row["hint"] == HINT.replace("WIDTH", "DEPTH")


# ----------------------------------------------------------------- the form


@pytest.fixture
def ask(lab: Lab):  # noqa: ANN201, F811
    app = FastAPI()
    app.include_router(build_router(lab.projects))
    client = TestClient(app)

    def asked(descriptor: dict | None = None, **given: int) -> dict:
        settings = lab.descriptor if descriptor is None else descriptor
        if given:
            settings = settings | {"design": settings["design"] | {"parameters": given}}
        answer = client.post(ROUTE, json={"descriptorPath": lab.path, "descriptor": settings})
        assert answer.status_code == 200, answer.text
        return answer.json()
    asked.client = client
    return asked


WIDTH = {"name": "WIDTH", "type": "int", "source": "8", "number": 8, "line": 4, "why": None}
PLAIN = {"module": "counter", "unread": None, "blocked": None, "parameters": [WIDTH], "gone": [],
         "tests": []}


def test_the_form_gets_the_parameters_of_the_source(ask) -> None:
    line = next(number for number, text in enumerate(
        Path(__file__).parents[2].joinpath("examples/counter/src/counter.sv").read_text(
            encoding="utf-8").splitlines(), 1) if "WIDTH" in text)
    assert ask() == PLAIN | {"parameters": [WIDTH | {"line": line}]}
    assert ask(WIDTH=16) == ask() | {"tests": [{
        "test": "counter_tb", "said": "counter_tb tests counter with WIDTH 8, not with 16.",
        "missing": ["WIDTH"], "fixed": [], "moved": [], "listed": False,
        "lines": ["parameter int WIDTH = 8;"], "old": "", "hand": "#(.WIDTH(WIDTH))"}]}


def test_the_saved_settings_do_when_the_window_sends_none(ask, lab: Lab) -> None:  # noqa: F811
    answer = ask.client.post(ROUTE, json={"descriptorPath": lab.path})
    assert answer.json() == ask()
    assert ask.client.post(ROUTE, json={"descriptorPath": f"{lab.root}/not.nanomuck"}
                           ).status_code == 400
    assert ask.client.post(ROUTE, json={"descriptorPath": lab.path, "more": 1}).status_code == 422


def test_a_parameter_that_is_no_whole_number_says_so(ask, lab: Lab) -> None:  # noqa: F811
    lab.counter('parameter WIDTH = 1_6, INIT = "a", parameter type T = logic, '
                "parameter real F = 0.5, parameter int LIST [2] = '{1, 2}, "
                "parameter pkg::s_t S = A, parameter HALF = WIDTH / 2, localparam FIXED = 3")
    found = {one["name"]: (one["number"], one["why"]) for one in ask()["parameters"]}
    only = "NanoMuck can set whole numbers only."
    assert found == {
        "WIDTH": (16, None), "HALF": (None, None),
        "INIT": (None, f"INIT of counter is a text. {only}"),
        "T": (None, f"T of counter is a type. {only}"),
        "F": (None, f"F of counter is a real number. {only}"),
        "LIST": (None, f"LIST of counter is an array. {only}"),
        "S": (None, f"S of counter has a type of its own, pkg::s_t. {only}")}


def test_a_name_that_the_source_does_not_have_can_be_taken_out(ask) -> None:
    answer = ask(DEPTH=4, WIDTH=16)
    # Said at its row, and not a second time above all of them.
    assert answer["gone"] == [{"name": "DEPTH", "said": "counter has no parameter DEPTH."}]
    assert (answer["blocked"], answer["tests"]) == (None, [])
    assert [one["name"] for one in answer["parameters"]] == ["WIDTH"]


def test_a_parameter_that_is_fixed_now_says_so(ask, lab: Lab) -> None:  # noqa: F811
    lab.counter("localparam WIDTH = 8")
    assert ask() == PLAIN | {"parameters": []}
    assert ask(WIDTH=16)["gone"] == [{"name": "WIDTH", "said":
                                      "WIDTH of counter has a fixed value in the source, so "
                                      "nothing outside can set it."}]


@pytest.mark.parametrize(("source", "words"), [
    ("module other; endmodule\n", "The module counter was not found in the circuit files, so its "
                                  "parameters are not known here."),
    ("module counter #(\n`include \"more.vh\"\n) (input clk);\nendmodule\n",
     "NanoMuck could not read the parameters of counter."),
    ("module counter (input clk);\n`include \"more.vh\"\nendmodule\n",
     "NanoMuck could not read the parameters of counter.")])
def test_what_cannot_be_read_is_said_and_a_value_can_still_be_taken_out(
        ask, lab: Lab, source: str, words: str) -> None:  # noqa: F811
    lab.file(COUNTER, source)
    lab.file("src/more.vh", "parameter WIDTH = 8;\n")
    assert ask() == PLAIN | {"unread": words, "parameters": []}
    assert ask(WIDTH=16) == PLAIN | {"unread": words, "parameters": [],
                                     "gone": [{"name": "WIDTH", "said": None}]}


def test_a_project_without_a_design_has_no_parameters(ask) -> None:
    settings = {"schemaVersion": 1, "name": "Empty"}
    assert ask(settings) == PLAIN | {"module": "", "parameters": [], "unread":
                                     "The project has no digital design, so there are no "
                                     "parameters."}


def test_what_stops_every_run_is_said_before_the_settings_are_saved(ask, lab: Lab) -> None:  # noqa: F811
    lab.descriptor["target"] = {"profile": "tinytapeout-sky130-ttsky26d"}
    assert ask()["blocked"] is None
    answer = ask(WIDTH=16)
    assert answer["blocked"] == (
        "Tiny Tapeout builds from your source and does not know WIDTH 16. Write WIDTH = 16 into "
        "src/counter.sv, and take it out of Project settings, RTL inputs.")
    assert answer["tests"] == []   # no test runs with it
    assert "parameters" not in ProjectService().open(lab.path).descriptor["design"]


def test_a_mistake_in_another_part_of_the_window_hides_nothing(ask, lab: Lab) -> None:  # noqa: F811
    settings = lab.descriptor | {"asic": {"flow": "nothing"}}
    assert ask(settings, WIDTH=16)["tests"][0]["missing"] == ["WIDTH"]
    # The lists of files themselves have one: then the saved ones count.
    settings = lab.descriptor | {"design": lab.descriptor["design"] | {"sources": ["../out.sv"]}}
    assert ask(settings, WIDTH=16) == ask(ProjectService().open(lab.path).descriptor)


@pytest.mark.parametrize(("given", "head", "missing", "fixed", "lines"), [
    (HANDED, OWN, None, [], []),
    ("#(.WIDTH(16))", "", None, [], []),
    ("#(8)", "", ["WIDTH"], [], ["parameter int WIDTH = 8;"]),
    ("#(.WIDTH(2 * W))", "", ["WIDTH"], [], ["parameter int WIDTH = 8;"]),
    ("", OWN, ["WIDTH"], [], []),   # it is there, and only not handed on
    (HANDED, " #(localparam int WIDTH = 8)", ["WIDTH"], ["WIDTH"], ["parameter int WIDTH = 8"])])
def test_what_the_test_needs(ask, lab: Lab, given: str, head: str, missing: list | None,  # noqa: F811
                             fixed: list, lines: list) -> None:
    lab.test(given, head)
    said = ask(WIDTH=16)["tests"]
    assert [(one["missing"], one["fixed"], one["lines"]) for one in said] == (
        [] if missing is None else [(missing, fixed, lines)])


def test_the_lines_for_a_test_make_it_try_the_values(ask, lab: Lab) -> None:  # noqa: F811
    """What a person copies is what the reader of the test looks for."""
    lab.counter("parameter W = 8, parameter logic [3:0] N = 4'd2, parameter [W-1:0] M = W")
    given = {"W": 16, "N": 5, "M": 9}
    lab.test()
    [need] = ask(**given)["tests"]
    assert need["lines"] == ["parameter W = 8;", "parameter logic [3:0] N = 5;", "parameter M = 9;"]
    assert need["hand"] == "#(.W(W), .N(N), .M(M))"
    lab.test(need["hand"], body="\n  ".join(need["lines"]))
    assert ask(**given)["tests"] == []
    assert lab.set(**given).remarks() == [{"id": "with", "text": "With W 16, N 5 and M 9."}]


def follow(text: str, need: dict) -> str:
    """What the form says, done to the letter."""
    first = f"module {need['test']}"

    def into_the_list(line: str) -> None:
        nonlocal text
        before, behind = text.split(f"{first} #(")
        text = f"{before}{first} #({line}{'' if behind.startswith(')') else ', '}{behind}"

    for name in need["fixed"]:
        text, found = re.subn(rf"localparam int {name} = \d+;?", "", text)
        assert found == 1
    for name in need["moved"]:
        [line] = re.findall(rf"^ *(parameter .*\b{name} = .*);$", text, re.M)
        text = text.replace(f"{line};", "")
        into_the_list(line)
    if need["listed"]:
        for line in need["lines"]:
            into_the_list(line)
    else:
        text = text.replace(f"{first};", "\n  ".join([f"{first};", *need["lines"]]))
    if need["hand"]:
        old = f"counter {need['old']}" if need["old"] else "counter"
        text, found = re.subn(rf"(?<=^  ){re.escape(old)}(?= dut)", f"counter {need['hand']}",
                              text, flags=re.M)
        assert found == 1
    return text


LISTED = "module counter_tb #(parameter int CYCLES = 100);"
LINE = "parameter int WIDTH = 8"


@pytest.mark.parametrize(("text", "expected"), [
    ("module counter_tb;\n  counter dut ();", {"lines": [f"{LINE};"], "hand": HANDED}),
    # Beside a list in the head only a parameter in this list can be set, also when it is empty.
    (f"{LISTED}\n  counter dut ();", {"listed": True, "lines": [LINE], "hand": HANDED}),
    ("module counter_tb #();\n  counter #() dut ();", {
        "listed": True, "lines": [LINE], "old": "#()", "hand": HANDED}),
    (f"{LISTED}\n  {LINE};\n  counter {HANDED} dut ();", {"listed": True, "moved": ["WIDTH"]}),
    (f"{LISTED}\n  {LINE};\n  counter dut ();", {
        "listed": True, "moved": ["WIDTH"], "hand": HANDED}),
    (f"{LISTED}\n  localparam int WIDTH = 8;\n  counter {HANDED} dut ();", {
        "listed": True, "fixed": ["WIDTH"], "lines": [LINE]}),
    ("module counter_tb #(localparam int WIDTH = 8);\n  counter dut ();", {
        "listed": True, "fixed": ["WIDTH"], "lines": [LINE], "hand": HANDED}),
    (f"module counter_tb;\n  localparam int WIDTH = 8;\n  counter {HANDED} dut ();", {
        "fixed": ["WIDTH"], "lines": [f"{LINE};"]}),
    # One of the two is there already.
    (f"module counter_tb;\n  {LINE};\n  counter dut ();", {"hand": HANDED}),
    (f"module counter_tb;\n  counter {HANDED} dut ();", {"lines": [f"{LINE};"]}),
    # The new list keeps what the test sets beside it, as it is written there.
    ("module counter_tb;\n  counter #(.WIDTH(8), .DEPTH($clog2(1 + 7))) dut ();", {
        "lines": [f"{LINE};"], "old": "#(.WIDTH(8), .DEPTH($clog2(1 + 7)))",
        "hand": "#(.WIDTH(WIDTH), .DEPTH($clog2(1 + 7)))"}),
    ("module counter_tb;\n  counter #(.DEPTH(`DEEP)) dut ();", {
        "lines": [f"{LINE};"], "old": "#(.DEPTH(`DEEP))",
        "hand": "#(.DEPTH(`DEEP), .WIDTH(WIDTH))"}),
    # Values that go by their place get their names: the language refuses both in one list.
    ("module counter_tb;\n  counter #(8) dut ();", {
        "lines": [f"{LINE};"], "old": "#(8)", "hand": HANDED}),
    ("module counter_tb;\n  counter #(8, 4) dut ();", {
        "lines": [f"{LINE};"], "old": "#(8, 4)", "hand": "#(.WIDTH(WIDTH), .DEPTH(4))"})])
def test_whoever_follows_the_form_has_nothing_left_to_do(
        ask, lab: Lab, text: str, expected: dict) -> None:  # noqa: F811
    lab.counter("parameter int WIDTH = 8, parameter int DEPTH = 8")
    text = f"`define DEEP 4\n{text}\nendmodule\n"
    lab.file("tb/counter_tb.sv", text)
    [need] = ask(WIDTH=16)["tests"]
    plain = {"fixed": [], "moved": [], "listed": False, "lines": [], "old": "", "hand": ""}
    assert {name: need[name] for name in plain} == plain | expected
    assert need["said"] == "counter_tb tests counter with WIDTH 8, not with 16." or (
        need["said"], expected) == ("NanoMuck cannot see which WIDTH counter_tb tests.",
                                    {"lines": [f"{LINE};"]})
    lab.file("tb/counter_tb.sv", follow(text, need))
    assert ask(WIDTH=16)["tests"] == []
    assert lab.set(WIDTH=16).remarks() == [{"id": "with", "text": "With WIDTH 16."}]


def test_two_values_and_two_instances(ask, lab: Lab) -> None:  # noqa: F811
    """The list is that of the instance that needs least, wherever it stands."""
    lab.counter("parameter int WIDTH = 8, parameter int DEPTH = 8")
    text = (f"{LISTED}\n  {LINE};\n  counter #(.WIDTH(4)) small ();\n"
            "  if (1) begin counter #(.WIDTH(2)) dut (); end\n"
            "  counter #(.WIDTH(WIDTH),\n    .DEPTH(4)) dut ();\nendmodule\n")
    lab.file("tb/counter_tb.sv", text)
    [need] = ask(WIDTH=16, DEPTH=4)["tests"]
    assert (need["moved"], need["lines"], need["old"], need["hand"]) == (
        ["WIDTH"], ["parameter int DEPTH = 8"], "#(.WIDTH(WIDTH), .DEPTH(4))",
        "#(.WIDTH(WIDTH), .DEPTH(DEPTH))")
    lab.file("tb/counter_tb.sv", follow(text.replace(",\n    ", ", "), need))
    assert ask(WIDTH=16, DEPTH=4)["tests"] == []


CANNOT = "NanoMuck cannot follow the value there."
BLOCK = (f"counter stands in a generate block of counter_tb (generate, if, case or for). {CANNOT} "
         "Put counter straight into the test, outside of such a block.")


@pytest.mark.parametrize(("text", "why"), [
    (f"module counter_tb;\n  generate counter {HANDED} dut (); endgenerate\nendmodule\n", BLOCK),
    (f"module counter_tb;\n  if (1) begin : g counter {HANDED} dut (); end\nendmodule\n", BLOCK),
    ("module counter_tb;\n  board u ();\nendmodule\n"
     "module board;\n  counter dut ();\nendmodule\n",
     f"counter stands in board, a module between it and counter_tb. {CANNOT} Put counter straight "
     "into counter_tb."),
    ("module counter_tb;\nendmodule\n",
     "NanoMuck sees no counter in counter_tb. Put counter straight into the test."),
    ("module other;\nendmodule\n",
     "NanoMuck sees no counter in counter_tb. Put counter straight into the test."),
    ("module counter_tb;\n  counter dut ();\n  defparam dut.WIDTH = 8;\nendmodule\n",
     "counter_tb sets parameters with defparam, and NanoMuck cannot follow that. Take the "
     "defparam out: then the lines for the test stand here.")])
def test_where_no_line_helps_the_reason_stands_in_its_place(
        ask, lab: Lab, text: str, why: str) -> None:  # noqa: F811
    lab.file("tb/counter_tb.sv", text)
    [need] = ask(WIDTH=16)["tests"]
    assert need["said"] == f"NanoMuck cannot see which WIDTH counter_tb tests. {why}"
    assert (need["fixed"], need["moved"], need["lines"], need["hand"]) == ([], [], [], "")


def test_an_instance_that_can_be_read_counts_before_one_that_cannot(ask, lab: Lab) -> None:  # noqa: F811
    lab.file("tb/counter_tb.sv", "module counter_tb;\n  if (1) begin counter small (); end\n"
                                 "  counter dut ();\nendmodule\n")
    [need] = ask(WIDTH=16)["tests"]
    assert (need["said"], need["hand"]) == (
        "NanoMuck cannot see which WIDTH counter_tb tests.", HANDED)


@pytest.mark.parametrize(("listed", "given"), [
    ("parameter int WIDTH = 8, localparam int HALF = 4, parameter int DEPTH = 8", "#(8, 4)"),
    ("parameter int WIDTH = 8", "#(8, 4)")])
def test_values_by_their_place_that_nobody_can_name(
        ask, lab: Lab, listed: str, given: str) -> None:  # noqa: F811
    lab.counter(listed)
    lab.test(given)
    [need] = ask(WIDTH=16)["tests"]
    assert need["said"] == (
        "counter_tb tests counter with WIDTH 8, not with 16. NanoMuck cannot tell which parameters "
        "the values in #(8, 4) stand for. Write each of them with its name, for example "
        ".WIDTH(WIDTH).")
    assert (need["lines"], need["hand"]) == ([], "")


def test_a_parameter_of_the_test_that_is_too_small_has_its_line(ask, lab: Lab) -> None:  # noqa: F811
    lab.test(HANDED, " #(parameter bit [3:0] WIDTH = 8)")
    [need] = ask(WIDTH=16)["tests"]
    assert need["said"] == (
        "NanoMuck cannot see which WIDTH counter_tb tests. 16 does not fit into WIDTH of "
        "counter_tb: it has 4 bits in the source. Write parameter int WIDTH = 8 in its place.")
    assert (need["lines"], need["hand"]) == ([], "")
    lab.test(HANDED, " #(parameter int WIDTH = 8)")
    assert ask(WIDTH=16)["tests"] == []


def test_each_test_of_the_project_says_what_it_needs(ask, lab: Lab) -> None:  # noqa: F811
    lab.test()
    lab.file("tb/wide_tb.sv", f"module wide_tb{OWN};\n  counter {HANDED} dut ();\nendmodule\n")
    lab.descriptor["design"]["testbenches"].append("tb/wide_tb.sv")
    lab.descriptor["simulation"] |= {"files": ["tb/counter_tb.sv"], "moreTests": [
        {"name": "Wide", "top": "wide_tb", "files": ["tb/wide_tb.sv"]}]}
    assert [one["test"] for one in ask(WIDTH=16)["tests"]] == ["counter_tb"]


@pytest.mark.parametrize("place", ["sources", "testbenches", "includeDirs", "include"])
@pytest.mark.parametrize("absolute", [False, True])
def test_nothing_is_read_outside_the_project(ask, lab: Lab, place: str, absolute: bool) -> None:  # noqa: F811
    root = Path(lab.path).parent
    outside = root.parent / "outside" / "secret.sv"
    outside.parent.mkdir()
    outside.write_text("module counter #(parameter SECRET = 77) (input logic clk);\nendmodule\n"
                       "module counter_tb;\n  counter #(.WIDTH(77)) dut ();\nendmodule\n")
    name = outside.as_posix() if absolute else "../outside/secret.sv"
    design = dict(lab.descriptor["design"], parameters={"WIDTH": 16})
    if place == "include":
        lab.file("src/counter.sv", f'`include "{name}"\n')
    elif place == "includeDirs":
        lab.file("src/counter.sv", '`include "secret.sv"\n')
        design["includeDirs"] = [name.rsplit("/", 1)[0]]
    else:
        design[place] = [name]
    answer = ask.client.post(ROUTE, json={
        "descriptorPath": lab.path, "descriptor": lab.descriptor | {"design": design}})
    assert answer.status_code in {200, 400}
    assert "SECRET" not in answer.text and "77" not in answer.text


def test_the_form_changes_nothing(ask, lab: Lab) -> None:  # noqa: F811
    def there() -> dict[str, bytes]:
        return {str(path): path.read_bytes() for path in lab.root.rglob("*") if path.is_file()}

    before = there()
    ask(WIDTH=16)
    assert there() == before and isinstance(lab.project, ProjectInfo)
