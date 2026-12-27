"""The checks before a chip build with values for the parameters of the top module: the clock check
and the draft of the timing file use them, the proof and the comparison refuse. When the build
cannot take a value, no run of the design starts."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from nanomuckd.adapters.digital import DigitalAdapter
from nanomuckd.adapters.icarus import IcarusAdapter
from nanomuckd.adapters.lint import RtlLintAdapter
from nanomuckd.adapters.verilator import SimulationFailed, VerilatorAdapter
from nanomuckd.models import Job
from nanomuckd.runtime import ProcessResult
from nanomuckd.start_checks import CANDIDATE, DESIGN, TEST, before_build, before_start, open_points
from nanomuckd.start_checks import remarks as said
from test_cdc import _netlist
from test_module_parameters import COUNTER, FIFO, Lab, lab  # noqa: F401 - the fixture

SIMULATORS = {"verilator": VerilatorAdapter, "icarus": IcarusAdapter, "lint": RtlLintAdapter}
OWN = ("The comparison used its own files. The values of Project settings do not reach them.")
WITH = [{"id": "with", "text": "With WIDTH 16."}]
REFERENCE = {"referenceSources": ["formal/gold.v"], "referenceTop": "gold"}
RUNS = ".wafersmith/runs"
PLACE = "Write the value into the source, or take it out of Project settings, RTL inputs."


class Tools:
    """Every tool ends well at once. Yosys writes the module at the top under ``name``."""

    def __init__(self, name: str = "counter", marked: bool = True, ends: int = 0) -> None:
        body = _netlist("single")["modules"]["single"]
        self.modules = {"counter4": {}, name: body | (
            {"attributes": {"top": f"{1:032b}"}} if marked else {})}
        self.commands: list[list[str]] = []
        self.ends = ends

    def status(self) -> SimpleNamespace:
        return SimpleNamespace(type="native")

    async def tool_version(self, _name: str) -> str:
        return "Test 1.0"

    async def run(self, command, cwd, on_output, _cancel) -> ProcessResult:  # noqa: ANN001
        self.commands.append(command)
        if command[0] == "yosys":
            (Path(cwd) / command[-1]).with_name("structural.json").write_text(
                json.dumps({"modules": self.modules}), encoding="utf-8")
            await on_output("Equivalence successfully proven!")
        return ProcessResult(self.ends, False)


async def run(lab: Lab, check: str, tools: Tools | None = None):  # noqa: F811
    """The error of one check or None, its script, its log and its report."""
    tools, log = tools or Tools(), []

    async def on_log(line: str) -> None:
        log.append(line)

    async def quiet(*_: object) -> None:
        return None

    native = SIMULATORS.get(check)
    adapter = native(tools, lab.projects) if native else DigitalAdapter(tools, lab.projects, check)
    job = Job(id=f"{check}-1", kind="digital_verification", projectRoot=lab.project.root,
              projectName="Lab")
    error = None
    try:
        await adapter.run(job, lab.project, asyncio.Event(), quiet, on_log)
    except SimulationFailed as failure:
        error = failure
    folder = lab.root / ".wafersmith/runs" / job.id
    script, report = folder / "check.ys", folder / f"{check}-report.json"
    return (error, script.read_text(encoding="utf-8") if script.is_file() else "", log,
            json.loads(report.read_text(encoding="utf-8")) if report.is_file() else {})


@pytest.mark.parametrize("check", ["cdc", "constraints"])
async def test_a_check_without_values_stays_to_the_letter(lab: Lab, check: str) -> None:  # noqa: F811
    error, script, _log, report = await run(lab, check, Tools(marked=False))
    assert error is None and report["exitCode"] == 0
    assert script == ('read_verilog -sv  "src/counter.sv"\nprep -top counter -flatten\n'
                      f'write_json "{RUNS}/{check}-1/structural.json"\n')


@pytest.mark.parametrize("name", ["counter", "$paramod\\counter\\WIDTH=s32'10000"])
@pytest.mark.parametrize("check", ["cdc", "constraints"])
async def test_the_clocks_and_the_draft_use_the_values(lab: Lab, check: str, name: str) -> None:  # noqa: F811
    _error, _script, _log, plain = await run(lab, check)
    lab.set(WIDTH=16)
    # What only the frame of a chip has is no value for the design by itself.
    lab.descriptor["chip"] = {"coreParameters": {"NAME": '"a b"'}}
    error, script, _log, report = await run(lab, check, Tools(name))
    assert error is None and report == plain
    assert script == ('read_verilog -sv  "src/counter.sv"\n'
                      "hierarchy -top counter -chparam WIDTH 16\nprep -flatten\n"
                      f'write_json "{RUNS}/{check}-1/structural.json"\n')


async def test_an_answer_without_the_module_is_an_error_in_words(lab: Lab) -> None:  # noqa: F811
    error, *_rest = await run(lab, "cdc", Tools("other"))
    assert "counter" in str(error) and "KeyError" not in repr(error)


# ----------------------------------------------------------------- the comparison and the proof


def compared(lab: Lab, own_files: bool, own_top: bool) -> Lab:  # noqa: F811
    lab.file("formal/gold.v", FIFO.replace("fifo", "gold"))
    lab.file("formal/own.v", FIFO.replace("fifo", "mine") + FIFO.replace("fifo", "counter"))
    lab.descriptor["digitalVerification"] = {"equivalence": {
        **REFERENCE, **({"candidateSources": ["formal/own.v"]} if own_files else {}),
        **({"candidateTop": "mine" if own_files else "counter"} if own_top else {})}}
    return lab


@pytest.mark.parametrize("own_top", [False, True])
async def test_a_comparison_of_the_design_is_refused(lab: Lab, own_top: bool) -> None:  # noqa: F811
    compared(lab, False, own_top)
    error, script, _log, plain = await run(lab, "equivalence", Tools())
    assert error is None and plain["passed"] and "-chparam" not in script
    (lab.root / ".wafersmith/runs/equivalence-1/check.ys").unlink()
    tools = Tools()
    error, script, _log, _report = await run(lab.set(WIDTH=16), "equivalence", tools)
    assert str(error) == ("The comparison cannot use WIDTH 16 yet, so it would be about another "
                          "circuit. (Nothing was started)")
    assert (error.reason.hint, error.reason.action) == (PLACE, "settings.design.parameters")
    assert script == "" and tools.commands == []


@pytest.mark.parametrize("own_top", [False, True])
async def test_a_comparison_of_other_files_runs_and_says_so(lab: Lab, own_top: bool) -> None:  # noqa: F811
    compared(lab, True, own_top)
    _error, plain_script, plain_log, plain = await run(lab, "equivalence")
    assert plain["passed"] and OWN not in plain["scope"]
    # Not even a value that the build cannot take stops it: it reads no file of the design.
    for given in ({"WIDTH": 16}, {"DEPTH": 4}):
        error, script, log, report = await run(lab.set(**given), "equivalence")
        assert error is None and script == plain_script
        assert log == [f"[nanomuck] {OWN}", *plain_log]
        assert report == plain | {"scope": f"{plain['scope']}. {OWN}"}


async def test_a_proof_of_the_design_is_refused_and_one_of_its_own_module_is_not(lab: Lab) -> None:  # noqa: F811
    def proof(source: str, top: str) -> None:
        lab.descriptor["digitalVerification"] = {"formal": {
            "sources": [source], "top": top, "depth": 4}}

    proof(COUNTER, "counter")
    tools = Tools(ends=1)
    await run(lab, "formal", tools)
    assert tools.commands   # without values it begins
    tools = Tools()
    error, _script, _log, _report = await run(lab.set(WIDTH=16), "formal", tools)
    assert str(error) == ("The proof cannot use WIDTH 16 yet, so it would be about another "
                          "circuit. (Nothing was started)")
    assert (error.reason.hint, error.reason.action) == (PLACE, "settings.design.parameters")
    assert tools.commands == []
    lab.file("formal/rules.sv", "module rules (input clk); always @(posedge clk) assert (1); "
                                "endmodule\n")
    proof("formal/rules.sv", "rules")
    tools = Tools(ends=1)
    error, *_rest = await run(lab, "formal", tools)
    assert tools.commands and "WIDTH" not in str(error)


# ----------------------------------------------------------------- a value that nobody can take

GONE = "counter has no parameter DEPTH."
TAKE = "Take it out of Project settings, RTL inputs."


@pytest.mark.parametrize("check", ["verilator", "icarus", "lint", "cdc", "constraints"])
async def test_no_tool_starts_with_a_value_that_the_build_cannot_take(lab: Lab, check: str) -> None:  # noqa: F811
    tools = Tools()
    error, script, _log, _report = await run(lab.set(DEPTH=4), check, tools)
    assert str(error) == f"{GONE} (Nothing was started)"
    assert (error.reason.hint, error.reason.action) == (TAKE, "settings.design.parameters")
    assert script == "" and tools.commands == []


def test_the_build_and_problems_say_it_too(lab: Lab) -> None:  # noqa: F811
    assert before_build(lab.project, lab.projects) is None
    assert open_points(lab.project, lab.projects) == []
    assert open_points(lab.set(WIDTH=16).project, lab.projects) == []
    lab.set(DEPTH=4)
    assert before_build(lab.project, lab.projects) == f"{GONE} {TAKE}"
    # One row, although the test, the code check and the build would each stop at it.
    [row] = open_points(lab.project, lab.projects)
    assert (row["severity"], row["message"], row["hint"], row["action"]) == (
        "error", GONE, TAKE, "settings.design.parameters")


def test_a_design_that_is_not_there_is_said_first(lab: Lab) -> None:  # noqa: F811
    """What a person has to correct first is the name, and not what NanoMuck reads of it."""
    lab.set(WIDTH=16).descriptor["design"]["top"] = "count"
    assert "No file of the design has the module count." in before_build(lab.project, lab.projects)
    assert [row["message"] for row in open_points(lab.project, lab.projects)
            if "parameters" in row["message"]] == []


def test_only_the_runs_of_the_design_are_refused(lab: Lab) -> None:  # noqa: F811
    project, projects, files = lab.set(DEPTH=4).project, lab.projects, [COUNTER, "tb/counter_tb.sv"]
    assert before_start(project, projects, files, "verilator", TEST, "counter_tb").message == GONE
    assert before_start(project, projects, files, "chip", DESIGN, "counter").message == GONE
    assert before_start(project, projects, files, "yosys", CANDIDATE, "counter") is None
    assert before_start(project, projects, files, "yosys", DESIGN, "counter", values=False) is None


def test_the_result_of_each_run_says_the_values(lab: Lab) -> None:  # noqa: F811
    kinds = ("simulation", "rtl_lint", "asic_flow", "cdc", "constraints", "formal", "equivalence",
             "digital_verification")
    assert not any(said(lab.project, lab.projects, kind) for kind in kinds)
    lab.set(WIDTH=16)
    assert {kind: said(lab.project, lab.projects, kind) for kind in kinds} == {
        "simulation": [{"id": "parameters",
                        "text": "counter_tb tested counter with WIDTH 8, not with 16."}],
        **dict.fromkeys(("rtl_lint", "asic_flow", "cdc", "constraints"), WITH),
        **dict.fromkeys(("formal", "equivalence", "digital_verification"), [])}


def test_the_values_stand_beside_what_else_a_result_says(lab: Lab) -> None:  # noqa: F811
    lab.set(WIDTH=16).file("src/again.sv", "module counter #(parameter int WIDTH = 4) (input a);\n"
                           "endmodule\n")
    lab.descriptor["design"]["sources"].append("src/again.sv")
    assert [one["id"] for one in said(lab.project, lab.projects, "simulation")] == [
        "double", "parameters"]
    assert said(lab.project, lab.projects, "cdc") == WITH   # it has no other remark yet
