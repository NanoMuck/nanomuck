"""The simulators and the code check with values for the parameters of the top module: what stands
in their commands, and that a result says a value exactly when the run really had it."""

from __future__ import annotations

import pytest
from nanomuckd.adapters.icarus import IcarusAdapter
from nanomuckd.adapters.lint import RtlLintAdapter
from nanomuckd.adapters.verilator import VerilatorAdapter
from nanomuckd.events import EventHub
from nanomuckd.jobs import JobManager
from nanomuckd.models import Job
from nanomuckd.run_verdict import verdict
from test_jobs import FakeRuntime
from test_module_parameters import FIFO, OWN, WIDE, Lab, lab  # noqa: F401 - the fixture

WITH = [{"id": "with", "text": "With WIDTH 16."}]
TOOLS = {"verilator": (VerilatorAdapter, "simulation"), "icarus": (IcarusAdapter, "simulation"),
         "lint": (RtlLintAdapter, "rtl_lint")}
HANDED = "#(.WIDTH(WIDTH))"


class Ready(FakeRuntime):
    async def tool_version(self, _name: str) -> str:
        return "Test 1.0"


async def run(lab: Lab, tool: str, test: str | None = None) -> Job:  # noqa: F811
    adapter, kind = TOOLS[tool]
    jobs = JobManager(adapter(Ready(), lab.projects), EventHub(), lab.projects,
                      job_prefix=tool, job_kind=kind)
    job = await jobs.wait((await jobs.create_simulation(lab.project, test=test)).id)
    assert job.status == "succeeded", job.error
    return job


def compiled(job: Job) -> list[str]:
    return [word.replace(job.id, "RUN") for word in job.commands[0]]


PLAIN = {
    "verilator": ["verilator", "--binary", "--timing", "--assert", "-Wno-fatal", "--Mdir",
                  ".wafersmith/runs/RUN/obj_dir", "--top-module", "counter_tb", "-o",
                  "sim-counter_tb", "--trace", "--timescale", "1ns/1ps", "src/counter.sv",
                  "tb/counter_tb.sv"],
    "icarus": ["iverilog", "-g2012", "-s", "counter_tb", "-o",
               ".wafersmith/runs/RUN/simulation.vvp", "src/counter.sv", "tb/counter_tb.sv"],
    "lint": ["verilator", "--lint-only", "--timing", "-Wall", "-Wno-fatal", "--top-module",
             "counter", "src/counter.sv"]}


def same(command: list[str], tool: str) -> bool:
    """Without the ending that a program has in Windows, and wherever the build folder lies."""
    at = command.index("--Mdir") + 1 if "--Mdir" in command else None
    return [PLAIN[tool][index] if index == at else word.removesuffix(".exe")
            for index, word in enumerate(command)] == PLAIN[tool]


@pytest.mark.parametrize("given", [None, {}])
@pytest.mark.parametrize("tool", TOOLS)
async def test_without_values_each_command_is_to_the_letter_as_before(
        lab: Lab, tool: str, given: dict | None) -> None:  # noqa: F811
    if given is not None:
        lab.set(**given)
    job = await run(lab, tool)
    assert same(compiled(job), tool), compiled(job)
    assert job.remarks == []


@pytest.mark.parametrize(("tool", "flag"), [
    ("verilator", "-GWIDTH=16"), ("icarus", "-Pcounter_tb.WIDTH=16")])
async def test_a_value_that_the_test_hands_on_reaches_the_simulator(
        lab: Lab, tool: str, flag: str) -> None:  # noqa: F811
    lab.test(HANDED, OWN)
    plain = compiled(await run(lab, tool))
    job = await run(lab.set(WIDTH=16), tool)
    command = compiled(job)
    assert command.count(flag) == 1
    command.remove(flag)
    assert command == plain and job.remarks == WITH
    said = verdict(job.model_dump(mode="json"), lab.root)
    assert said is None or (said.state, said.detail.endswith("With WIDTH 16.")) == ("passed", True)


@pytest.mark.parametrize("tool", ["verilator", "icarus"])
@pytest.mark.parametrize(("given", "head", "body", "words"), [
    ("#(.WIDTH(8))", "", "", "counter_tb tested counter with WIDTH 8, not with 16."),
    ("", "", "", "counter_tb tested counter with WIDTH 8, not with 16."),
    ("#(.WIDTH(8))", "", WIDE, "NanoMuck cannot see which WIDTH counter_tb tested."),
    # Right as it stands, and nothing to set: the test has no parameter of its own.
    ("#(.WIDTH(16))", "", "", None)])
async def test_a_value_that_no_simulator_can_set_is_not_in_the_command(
        lab: Lab, tool: str, given: str, head: str, body: str, words: str | None) -> None:  # noqa: F811
    lab.test(given, head, body)
    plain = compiled(await run(lab, tool))
    job = await run(lab.set(WIDTH=16), tool)
    assert compiled(job) == plain
    assert job.remarks == (WITH if words is None else [{"id": "parameters", "text": words}])
    # The line of a test in Run output shows the first sentence: the reason for the review.
    said = verdict(job.model_dump(mode="json"), lab.root)
    assert (said.state == "review") == (words is not None)
    assert said.detail.startswith(words or "With WIDTH") == (words is not None)


async def test_the_code_check_reads_the_design_and_so_it_has_every_value(lab: Lab) -> None:  # noqa: F811
    lab.counter("parameter WIDTH = 8, DEPTH = 2")
    plain = compiled(await run(lab, "lint"))
    job = await run(lab.set(WIDTH=16, DEPTH=4), "lint")   # whatever the test does
    command = compiled(job)
    assert [word for word in command if word not in plain] == ["-GWIDTH=16", "-GDEPTH=4"]
    assert [word for word in command if word in plain] == plain
    assert job.remarks == [{"id": "with", "text": "With WIDTH 16 and DEPTH 4."}]


@pytest.mark.parametrize("tool", ["verilator", "icarus"])
async def test_each_test_gets_what_it_hands_on_itself(lab: Lab, tool: str) -> None:  # noqa: F811
    """The remark and the command speak of the same test, also when it is not the first one."""
    lab.test("#(.WIDTH(8))")
    lab.file("tb/wide_tb.sv", f"module wide_tb{OWN};\n  counter {HANDED} dut ();\nendmodule\n")
    lab.descriptor["design"]["testbenches"].append("tb/wide_tb.sv")
    lab.descriptor["simulation"] |= {"name": "Small", "files": ["tb/counter_tb.sv"], "moreTests": [
        {"name": "Wide", "top": "wide_tb", "files": ["tb/wide_tb.sv"]}]}
    lab.set(WIDTH=16)
    small, wide = [await run(lab, tool, name) for name in ("Small", "Wide")]
    flag = "-GWIDTH=16" if tool == "verilator" else "-Pwide_tb.WIDTH=16"
    assert flag in compiled(wide) and wide.remarks == WITH
    assert not any("WIDTH" in word for word in compiled(small))
    assert small.remarks == [{"id": "parameters", "text":
                              "counter_tb tested counter with WIDTH 8, not with 16."}]


async def test_the_values_reach_a_design_with_an_own_block(lab: Lab) -> None:  # noqa: F811
    """A block that gets none of them is no reason to stop: the simulators read its source."""
    lab.file("src/fifo.sv", FIFO)
    lab.counter("parameter WIDTH = 8", "  fifo buffer (.clk(clk), .d(4'd0), .q());\n")
    lab.descriptor["blocks"] = {"fifo": {"sources": ["src/fifo.sv"], "dieArea": [0, 0, 50, 50],
                                         "clock": {"port": "clk", "periodNs": 10}}}
    lab.test(HANDED, OWN)
    lab.set(WIDTH=16)
    assert "-GWIDTH=16" in compiled(await run(lab, "verilator"))
    assert "-GWIDTH=16" in compiled(await run(lab, "lint"))


async def test_a_number_that_json_writes_with_a_point(lab: Lab) -> None:  # noqa: F811
    """16.0 is a whole number for the project file. Nobody else has to know."""
    lab.test(HANDED, OWN)
    lab.descriptor["design"]["parameters"] = {"WIDTH": 16.0}
    job = await run(lab, "verilator")
    assert "-GWIDTH=16" in compiled(job) and job.remarks == WITH
