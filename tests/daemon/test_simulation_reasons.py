"""What a simulation says when it stops, and that a warning of the compiler does not stop it."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from nanomuckd.adapters import VerilatorAdapter
from nanomuckd.events import EventHub
from nanomuckd.failures import IGNORED_HINT
from nanomuckd.jobs import JobManager
from nanomuckd.overview import FIRST, overview
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import ProcessResult, Runtime
from test_jobs import FakeRuntime, saved_failure

LOOP = "%Warning-UNOPTFLAT: src/counter.sv:10:14: Signal unoptimizable: Circular logic: 'carry'"
MESSAGES = Path(__file__).parent / "fixtures" / "verilator-messages"


def real(name: str, file: str) -> list[str]:
    """What Verilator 5.020 printed, about ``file`` of the project."""
    lines = (MESSAGES / f"{name}.txt").read_text(encoding="utf-8").splitlines()
    own = lines[0].split(": ")[1].partition(":")[0]
    return [line.replace(f": {own}:", f": {file}:") for line in lines]


class Verilator5020(FakeRuntime):
    """Says ``compiler`` lines while it compiles, and ends with 1 at a warning unless it was told
    not to; then the test prints ``test`` lines and ends with ``code``."""

    def __init__(self, compiler: list[str], test: list[str] | None = None, code: int = 0) -> None:
        self.compiler, self.test, self.code = compiler, test or [], code

    async def run(self, command, cwd, on_output, cancel):
        for line in self.compiler if command[0] == "verilator" else self.test:
            await on_output(line)
        if command[0] != "verilator":
            return ProcessResult(self.code, False)
        errors = sum(line.startswith("%Error") for line in self.compiler)
        warnings = sum(line.startswith("%Warning") for line in self.compiler)
        if errors or (warnings and "-Wno-fatal" not in command):
            await on_output(f"%Error: Exiting due to {errors or warnings} "
                            f"{'error' if errors else 'warning'}(s)")
            return ProcessResult(1, False)
        return ProcessResult(0, False)


async def simulated(tmp_path: Path, runtime: Runtime, missing: tuple[str, ...] = ()):
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Stopwatch", "counter")
    for name in missing:
        (Path(project.root) / name).unlink()
    manager = JobManager(VerilatorAdapter(runtime, projects), EventHub(), projects)
    job = await manager.wait((await manager.create_simulation(project)).id)
    return project, job


async def test_a_verilator_warning_does_not_stop_the_simulation(tmp_path: Path) -> None:
    _, job = await simulated(tmp_path, Verilator5020([LOOP], ["42 checks, 0 wrong"]))
    assert job.status == "succeeded", job.error
    assert [command[0] for command in job.commands][0] == "verilator" and len(job.commands) == 2
    assert LOOP in job.logs and "42 checks, 0 wrong" in job.logs


async def test_a_compile_error_says_its_file_and_line_first(tmp_path: Path) -> None:
    project, job = await simulated(tmp_path, Verilator5020([
        LOOP, "%Error: src/counter.sv:32:7: syntax error, unexpected end", "   32 |   end",
        "%Error: Cannot continue"]))
    assert job.error == ("src/counter.sv, line 32: The Verilog text has a mistake here or just "
                         "before: syntax error, unexpected end. "
                         "(Verilator compilation failed with exit code 1)")
    saved = saved_failure(project, job.id)
    assert saved["message"] == job.error and saved["stage"] == "compile"
    assert (saved["file"], saved["line"], saved["action"]) == ("src/counter.sv", 32, None)


async def test_a_compile_error_says_that_a_name_is_taken(tmp_path: Path) -> None:
    class Named(Verilator5020):
        async def run(self, command, cwd, on_output, cancel):
            (cwd / "src/counter.sv").write_text("module counter;\n  logic before;\nendmodule\n",
                                                encoding="utf-8")
            return await super().run(command, cwd, on_output, cancel)

    project, job = await simulated(tmp_path, Named([
        "%Error: src/counter.sv:2:9: syntax error, unexpected before"]))
    assert job.error.startswith("src/counter.sv, line 2: The Verilog text has a mistake here or "
                                "just before: syntax error, unexpected before.")
    assert saved_failure(project, job.id)["hint"] == (
        "'before' is a word of the language. Choose another name.")


async def test_a_failed_check_of_the_test_is_the_reason(tmp_path: Path) -> None:
    """Verilator prints the file of a $fatal without its folder."""
    project, job = await simulated(tmp_path, Verilator5020([LOOP], [
        "cycle 1", "[55000] %Fatal: counter_tb.sv:22: Assertion failed in counter_tb: got 4",
        "%Error: tb/counter_tb.sv:22: Verilog $stop", "Aborting..."], 134))
    assert job.error == "tb/counter_tb.sv, line 22: got 4. (Simulation failed with exit code 134)"
    saved = saved_failure(project, job.id)
    assert (saved["stage"], saved["file"], saved["line"]) == ("run", "tb/counter_tb.sv", 22)


async def test_a_run_without_a_reason_says_how_it_ended(tmp_path: Path) -> None:
    project, job = await simulated(tmp_path, Verilator5020([LOOP], ["Killed"], 137))
    assert job.error == "Simulation failed with exit code 137"
    assert saved_failure(project, job.id)["file"] is None


async def test_a_long_run_does_not_push_the_warnings_out_of_the_log(tmp_path: Path) -> None:
    """The job keeps the last 5000 lines; the compiler spoke first."""
    chatter = [f"cycle {number}" for number in range(6000)]
    _, job = await simulated(tmp_path, Verilator5020([LOOP, "      : ... note"], chatter))
    assert job.status == "succeeded" and len(job.logs) == 5000
    assert LOOP in job.logs and job.logs[-3] == "cycle 5999"
    (tmp_path / "short").mkdir()
    _, short = await simulated(tmp_path / "short", Verilator5020([LOOP], chatter[:50]))
    assert short.logs.count(LOOP) == 1


async def test_a_missing_listed_file_names_the_file_and_the_settings(tmp_path: Path) -> None:
    runtime = Verilator5020([])
    project, job = await simulated(tmp_path, runtime, ("src/counter.sv", "tb/counter_tb.sv"))
    assert job.commands == [] and job.error == (
        "The files src/counter.sv and tb/counter_tb.sv are on the project's list of files, but "
        "they are not in the folder. "
        "(Simulation input does not exist: src/counter.sv, tb/counter_tb.sv)")
    saved = saved_failure(project, job.id)
    assert (saved["file"], saved["hint"], saved["action"]) == (
        "src/counter.sv", "Put the file back, or take it off the list.", "settings.design")


async def test_a_missing_frame_of_an_own_block_leads_to_the_blocks(tmp_path: Path) -> None:
    """Its file stands with the block, not on the list of files."""
    projects = ProjectService()
    project = projects.create(str(tmp_path), "OwnBlock", "ws-chip")
    project.descriptor["target"]["blocks"] = [{
        "instance": "u_vref", "cell": "vref", "gds": "layout/vref.gds", "lef": "layout/vref.lef",
        "verilog": "layout/vref.v", "location": [600, 700]}]
    manager = JobManager(VerilatorAdapter(FakeRuntime(), projects), EventHub(), projects)
    job = await manager.wait((await manager.create_simulation(project)).id)
    assert job.error == ("The file layout/vref.v describes the own block vref, but it is not in "
                         "the folder. (Simulation input does not exist: layout/vref.v)")
    assert saved_failure(project, job.id)["action"] == "tools.waferspace"


async def test_a_stop_of_the_test_says_what_to_write_instead(tmp_path: Path) -> None:
    project, job = await simulated(tmp_path, Verilator5020([], [
        "%Error: tb/counter_tb.sv:21: Verilog $stop", "Aborting..."], 134))
    assert job.error == ("tb/counter_tb.sv, line 21: The test bench ended this run itself, with "
                         "$stop. (Simulation failed with exit code 134)")
    saved = saved_failure(project, job.id)
    assert (saved["file"], saved["line"]) == ("tb/counter_tb.sv", 21)
    assert "Write $finish instead" in saved["hint"]


async def test_a_compile_error_names_the_two_parts_without_an_operator(tmp_path: Path) -> None:
    class Typed(Verilator5020):
        async def run(self, command, cwd, on_output, cancel):
            (cwd / "src/counter.sv").write_text(
                "module counter;\n  zero =   ( ~(|a[3:0]) ~(|b[15:0]) );\nendmodule\n",
                encoding="utf-8")
            return await super().run(command, cwd, on_output, cancel)

    project, job = await simulated(tmp_path, Typed([
        "%Error: src/counter.sv:2:25: syntax error, unexpected '~'"]))
    assert saved_failure(project, job.id)["hint"] == (
        "Between ~(|a[3:0]) and ~(|b[15:0]) an operator is missing, such as & or |.")


async def test_a_rule_that_verilator_ignores_is_no_pass(tmp_path: Path) -> None:
    rules = real("constraint", "tb/counter_tb.sv")
    rules[6:7] = [rules[6].replace(":1:77:", ":2:12:")]
    project, job = await simulated(tmp_path, Verilator5020(rules, ["x 2037806020", "PASS"]))
    assert job.status == "succeeded"
    report = json.loads((Path(project.root) / ".wafersmith" / "runs" / job.id
                         / "simulation-report.json").read_text(encoding="utf-8"))
    assert report["ignored"] == [
        {"code": "CONSTRAINTIGN", "file": "tb/counter_tb.sv", "line": line, "column": column}
        for line, column in ((1, 52), (2, 12))]
    seen = overview(project, ProjectService())
    row = next(item for item in seen["results"] if item["kind"] == "simulation")
    assert (row["state"], row["checked"]) == ("review", False)
    assert row["detail"].startswith("The simulator ignored 2 rules for random numbers, the first "
                                    "in tb/counter_tb.sv, line 1. ")
    [listed] = [item for item in seen["runs"] if item["id"] == job.id]
    assert (listed["state"], listed["short"]) == ("review", "Rules ignored")
    problems = [item for item in seen["problems"] if item["source"] == "simulation"]
    assert [(item["file"], item["line"], item["severity"]) for item in problems] == [
        ("tb/counter_tb.sv", 1, "warning"), ("tb/counter_tb.sv", 2, "warning")]
    assert {item["hint"] for item in problems} == {
        "This version of Verilator leaves this rule out, so the random values can break it. Write "
        "the limits yourself, for example value = 10 + $urandom_range(20) for 10 to 30."}


async def test_a_run_without_ignored_rules_writes_the_report_of_before(tmp_path: Path) -> None:
    project, job = await simulated(tmp_path, Verilator5020([LOOP], ["42 checks, 0 wrong"]))
    report = json.loads((Path(project.root) / ".wafersmith" / "runs" / job.id
                         / "simulation-report.json").read_text(encoding="utf-8"))
    assert report == {"schemaVersion": 1, "lastLine": "42 checks, 0 wrong", "frames": []}


async def test_an_ignored_call_is_no_rule(tmp_path: Path) -> None:
    """Verilator warns with the same code about both, and names the calls first."""
    project, job = await simulated(tmp_path, Verilator5020(
        real("constraint-mode", "tb/counter_tb.sv"), ["x 196", "PASS"]))
    report = json.loads((Path(project.root) / ".wafersmith" / "runs" / job.id
                         / "simulation-report.json").read_text(encoding="utf-8"))
    place = {"code": "CONSTRAINTIGN", "file": "tb/counter_tb.sv"}
    assert report["ignored"] == [
        {**place, "line": 6, "column": 18, "call": "constraint_mode"},
        {**place, "line": 6, "column": 42, "call": "rand_mode"}, {**place, "line": 2, "column": 41}]
    seen = overview(project, ProjectService())
    row = next(item for item in seen["results"] if item["kind"] == "simulation")
    assert (row["state"], row["checked"]) == ("review", False)
    assert row["detail"].startswith(
        "The simulator ignored 1 rule for random numbers, 1 call of constraint_mode and 1 call of "
        "rand_mode, the first in tb/counter_tb.sv, line 2. ")
    assert {(item["line"], item["message"], item["hint"]) for item in seen["problems"]
            if item["source"] == "simulation"} == {
        (2, "Constraint ignored (unsupported)", IGNORED_HINT),
        (6, "constraint_mode ignored (unsupported)",
         "This version of Verilator leaves this call out, and the rule itself, too. Use an if in "
         "the test to choose which limits count."),
        (6, "rand_mode ignored (unsupported)",
         "This version of Verilator leaves this call out, so the variable stays random or fixed as "
         "it was. To keep a value, write it again after randomize().")}


DELAY = ("This version of Verilator does not know ## in a check such as assert, not even ##1. For "
         "exactly one clock later, write a |=> b in place of a |-> ##1 b. For more clocks or a "
         "range, write the check in an always block, and count the clocks there with a variable.")


@pytest.mark.parametrize(("name", "message", "hint"), [
    ("unsupported-covergroup", "Unsupported: covergroup",
     "This version of Verilator does not know covergroup. Count the cases yourself with a "
     "variable."),
    ("unsupported-delay", "Unsupported: ## range cycle delay range expression", DELAY),
    ("unsupported-delay-one", "Unsupported: ## () cycle delay range expression", DELAY),
])
async def test_an_unsupported_line_says_what_to_write_instead(
        tmp_path: Path, name: str, message: str, hint: str) -> None:
    project, job = await simulated(tmp_path, Verilator5020(real(name, "tb/counter_tb.sv")))
    line = 2 if name.endswith("one") else 1
    assert job.error == (f"tb/counter_tb.sv, line {line}: {message}. (Verilator compilation failed "
                         "with exit code 1)")
    saved = saved_failure(project, job.id)
    assert (saved["file"], saved["line"], saved["hint"]) == ("tb/counter_tb.sv", line, hint)
    problems = [item for item in overview(project, ProjectService())["problems"]
                if item["source"] == "simulation"]
    first, *others = [item["hint"] for item in problems]
    assert set(others) <= {hint} and first == (f"{hint} {FIRST}" if others else hint)
