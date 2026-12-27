"""One entry for one problem, with the runs that saw it (nanomuckd/problem_rows.py), and what a
test bench or a loop says about itself (nanomuckd/failures.py)."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd import failures
from nanomuckd.adapters.verilator import CompilerOutput
from nanomuckd.app import app
from nanomuckd.failures import Reason, diagnostics, first_error, sentence
from nanomuckd.freshness import settings_digest
from nanomuckd.problem_rows import MEANING, one_per_problem
from nanomuckd.projects import ProjectService
from nanomuckd.sim_events import LOG_LINES_KEPT

MESSAGES = Path(__file__).parent / "fixtures" / "verilator-messages"
MISTAKE = "The Verilog text has a mistake here or just before: syntax error"


def printed(name: str) -> list[str]:
    return (MESSAGES / f"{name}.txt").read_text(encoding="utf-8").splitlines()


# ---- what the test bench says about itself


@pytest.mark.parametrize("name", ["stop", "stop-quiet"])
def test_a_stop_is_explained_with_the_next_step(name: str) -> None:
    [found] = diagnostics(printed(name), ())
    assert found.message == "The test bench ended this run itself, with $stop"
    assert found.line in (4, 5) and found.severity == "error"
    assert "Write $finish instead" in found.hint and "that check failed" in found.hint
    # It never says that the checks passed: a check that only prints is not seen.
    assert "a check that only prints is not counted" in found.hint
    assert "passed" not in found.hint
    assert first_error(printed(name), (), running=True) == found
    assert sentence(found, "Simulation failed with exit code 134") == (
        f"{found.file}, line {found.line}: The test bench ended this run itself, with $stop. "
        "(Simulation failed with exit code 134)")


@pytest.mark.parametrize(("name", "said", "task"), [
    ("fatal", "MOV R1 FAILED", "$fatal"), ("fatal-bare", "$fatal called", "$fatal"),
    ("error", "R1 is 9, expected 10", "$error or an assert"),
    ("error-bare", "$error called", "$error or an assert"),
    ("assert", "'assert' failed.", "$error or an assert"),
])
def test_a_stop_behind_an_error_is_told_by_the_error(name: str, said: str, task: str) -> None:
    [found] = diagnostics(printed(name), ())
    assert (found.message, found.line) == (said, 4 if "bare" in name else 5)
    assert found.hint == (f"The test bench reports this itself, with {task}. Compare the values at "
                          "this moment with what you expect.")
    assert first_error(printed(name), (), running=True) == found


# ---- the way of a loop


def test_a_loop_is_a_way_through_both_modules() -> None:
    [found] = diagnostics(printed("loop-two-modules"), ("loop_top.sv", "loop_part.sv"))
    assert found.code == "UNOPTFLAT" and found.hint == failures.LOOP_HINT
    assert [(step["file"], step["line"], step["text"]) for step in found.loop] == [
        ("loop_top.sv", 2, "back"),
        ("loop_top.sv", 4, "Here sum is made from back."),
        ("loop_top.sv", 2, "sum"),
        ("loop_part.sv", 7, "Here back is made from sum."),
    ]


def test_a_loop_of_one_signal_and_one_that_does_not_come_back() -> None:
    [bits] = diagnostics(printed("loop-bits"), ())
    assert [step["text"] for step in bits.loop] == ["chain", "Here chain is made from itself."]
    # The log of a first CPU: the last step leads back to the first signal.
    lines = [
        "%Warning-UNOPTFLAT: src/c.v:79:39: Signal unoptimizable: Circular combinational logic: "
        "'c_tb.dut.carry'", "   79 | reg carry = 0;",
        "                    src/c.v:79:39:      Example path: c_tb.dut.carry",
        "                    src/c.v:438:1:      Example path: ALWAYS",
        "                    src/c.v:74:12:      Example path: c_tb.dut.high",
        "                    src/c.v:438:1:      Example path: ALWAYS"]
    [found] = diagnostics(lines, ("src/c.v",))
    assert [(step["line"], step["text"]) for step in found.loop] == [
        (79, "carry"), (438, "Here high is made from carry."), (74, "high"),
        (438, "Here carry is made from high.")]
    assert diagnostics(["\n".join(lines)], ("src/c.v",))[0].loop == found.loop


def test_a_step_outside_the_project_has_no_place_and_a_long_way_is_cut() -> None:
    head = "%Warning-UNOPTFLAT: a.v:1:1: Signal unoptimizable: Circular logic: 't.a'"
    step = "   {}:{}:1:      Example path: t.s{}"
    [found] = diagnostics([head, step.format("/usr/lib/x.v", 3, 0)], ("a.v",))
    assert found.loop == ({"file": None, "line": None, "text": "s0"},)
    [found] = diagnostics([head, *(step.format("a.v", n + 1, n) for n in range(70))], ("a.v",))
    assert len(found.loop) == failures.MAX_LOOP + 1
    assert found.loop[-1]["text"] == "10 more steps stand in the log of the run."


def test_the_way_is_said_again_behind_a_long_log() -> None:
    said: list[str] = []

    async def log(line: str) -> None:
        said.append(line)

    async def compile_and_run() -> None:
        compiler = CompilerOutput(log)
        for line in printed("loop-two-modules"):
            await compiler(line)
        said.clear()
        await compiler.repeat_warnings(("loop_top.sv", "loop_part.sv"), LOG_LINES_KEPT)

    asyncio.run(compile_and_run())
    [found] = diagnostics(said, ("loop_top.sv", "loop_part.sv"))
    assert [step["line"] for step in found.loop] == [2, 4, 2, 7]


def test_other_warnings_have_no_way() -> None:
    found = diagnostics(printed("width"), ())
    assert [(item.code, item.line, item.loop) for item in found] == [
        ("WIDTHTRUNC", 2, ()), ("WIDTHTRUNC", 3, ()), ("UNUSEDSIGNAL", 1, ())]
    assert found[0].message == ("This place chooses one of 16, which needs 4 bits, and the number "
                                "in the brackets has 16.")
    # The new fields say more about a reason; they do not make it another one.
    assert found[0] == Reason(found[0].message, "width.sv", 2, found[0].hint, severity="warning")


# ---- one entry for one problem


def row(message: str, job: str | None, **more) -> dict:
    return {"id": f"r-{message}-{job}", "source": "simulation", "severity": "warning",
            "scope": "current", "message": message, "file": "src/a.v", "line": 3, "job": job,
            "hint": None, **more}


RUNS = {"sim-1": (1.0, "RTL simulation"), "lint-1": (2.0, "RTL lint"),
        "formal-1": (3.0, "Formal check")}


def merged(*rows: dict) -> list[dict]:
    return one_per_problem(list(rows), RUNS)


def test_the_same_words_at_the_same_line_are_one_entry_of_the_newest_run() -> None:
    loop = "Signal unoptimizable: Circular combinational logic: '{}'"
    [one] = merged(row(loop.format("a_tb.dut.carry"), "sim-1", code="UNOPTFLAT", loop=["way"]),
                   row(loop.format("a.carry"), "lint-1", code="UNOPTFLAT", hint="Do this."))
    assert one["job"] == "lint-1" and one["message"].endswith("'a.carry'")
    assert one["hint"] == "Do this." and one["loop"] == ["way"]  # the other run has the way
    assert one["seen"] == [{"job": "lint-1", "label": "RTL lint"},
                           {"job": "sim-1", "label": "RTL simulation"}]


def test_different_problems_stay_apart() -> None:
    warn = "Signal unoptimizable: '{}'"
    rows = [row(warn.format("t.carry"), "sim-1", code="X"), row(warn.format("t.sign"), "sim-1",
                                                               code="X"),
            row(warn.format("t.carry"), "sim-1", code="Y"),
            row(warn.format("t.carry"), "sim-1", code="X", line=4),
            row(warn.format("t.carry"), "sim-1", code="X", file="src/b.v")]
    assert merged(*rows) == rows and not any("seen" in item for item in rows)
    # Findings of a build and rows without a place are never joined: each has its own button.
    build = [row("Max slew", "sim-1", source="build", check="max_slew"),
             row("Max slew", "lint-1", source="build", check="max_slew"),
             row("Stopped", "sim-1", file=None), row("Stopped", "lint-1", file=None)]
    assert merged(*build) == build


def test_a_syntax_error_is_one_mistake_whatever_a_tool_calls_it() -> None:
    [one] = merged(
        row("syntax error, unexpected '~'", "sim-1", severity="error"),
        row("Formal check: src/a.v, line 3: syntax error, unexpected TOK_ID", "formal-1",
            severity="error", hint="This says nothing about your design."))
    # The words about the line, not the ones about how the proof ended.
    assert (one["job"], one["hint"]) == ("sim-1", None)
    assert [item["label"] for item in one["seen"]] == ["RTL simulation", "Formal check"]


def test_an_error_is_not_hidden_by_a_newer_warning_about_the_same_line() -> None:
    [one] = merged(row("odd", "sim-1", severity="error", code="X"), row("odd", "lint-1", code="X"))
    assert (one["severity"], one["job"]) == ("error", "sim-1")
    assert [item["job"] for item in one["seen"]] == ["sim-1", "lint-1"]


def test_a_missing_module_is_named_once_and_keeps_its_run() -> None:
    """The index of the design says the same as the simulator; the run has the way to its log."""
    [one] = merged(
        row("Module gone is not defined in any source", None, source="design", severity="error"),
        row("Cannot find file containing module: 'gone'", "sim-1", severity="error"))
    assert one["job"] == "sim-1" and "seen" not in one


def test_an_entry_of_now_wins_over_a_newer_note_about_an_older_file() -> None:
    [one] = merged(row("odd", "sim-1"),
                   row("odd", "lint-1", scope="historical", severity="info"))
    assert (one["job"], one["severity"]) == ("sim-1", "warning") and "seen" not in one


# ---- in the overview


def project(tmp_path: Path) -> tuple[Path, str]:
    made = TestClient(app).post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "C", "template": "counter"}).json()
    return Path(made["root"]), made["descriptorPath"]


WIDTH = "%Warning-WIDTHTRUNC: src/counter.sv:4:3: Operator ADD expects 4 bits."
UNUSED = "%Warning-UNUSEDSIGNAL: src/counter.sv:6:3: Signal is not used: 'x'"


def run(path: str, job: str, kind: str, minute: int, logs: list[str], status: str = "succeeded",
        **more) -> None:
    projects = ProjectService()
    opened = projects.open(path)
    directory = Path(opened.root) / ".wafersmith" / "runs" / job
    directory.mkdir(parents=True)
    if kind == "rtl_lint" and status == "succeeded":
        (directory / "rtl-lint.json").write_text(json.dumps(
            {"diagnostics": failures.parse_diagnostics(logs)}), encoding="utf-8")
    (directory / "job.json").write_text(json.dumps({
        "id": job, "kind": kind, "status": status, "projectRoot": opened.root, "projectName": "C",
        "createdAt": f"2026-10-11T10:{minute:02}:00Z", "error": "It broke",
        "commands": [["verilator", "--x", "src/counter.sv", "tb/counter_tb.sv"]], "logs": logs,
        "inputFingerprint": projects.input_fingerprint(opened),
        "settingsDigest": settings_digest(opened.descriptor, kind), **more}), encoding="utf-8")


def found(path: str) -> list[dict]:
    body = TestClient(app).get("/api/v1/projects/overview", params={"descriptorPath": path}).json()
    assert len({item["id"] for item in body["problems"]}) == len(body["problems"])
    assert body["counts"]["warning"] == sum(
        item["severity"] == "warning" for item in body["problems"])
    return [item for item in body["problems"] if item["source"] == "simulation"]


def test_a_warning_of_two_tools_is_one_entry_in_problems(tmp_path: Path) -> None:
    _root, path = project(tmp_path)
    run(path, "sim-1", "simulation", 1, [WIDTH])
    run(path, "lint-1", "rtl_lint", 2, [WIDTH, UNUSED])
    first, second = found(path)
    assert (first["job"], first["line"], [item["job"] for item in first["seen"]]) == (
        "lint-1", 4, ["lint-1", "sim-1"])
    assert second["line"] == 6 and "seen" not in second
    assert {first["kind"], second["kind"]} == {"warning"}


def test_a_syntax_error_that_two_tools_met_is_one_entry(tmp_path: Path) -> None:
    _root, path = project(tmp_path)
    logs = ["%Error: src/counter.sv:4:3: syntax error, unexpected '~'"]
    run(path, "sim-1", "simulation", 1, logs, "failed")
    run(path, "lint-1", "rtl_lint", 2, logs, "failed")
    [one] = found(path)
    assert (one["message"], one["file"], one["line"], one["severity"], one["kind"]) == (
        f"{MISTAKE}, unexpected '~'.", "src/counter.sv", 4, "error", "broken")
    assert [item["label"] for item in one["seen"]] == ["RTL lint", "RTL simulation"]


def test_a_warning_about_an_older_file_is_marked_until_the_lint_has_read_the_new_one(
        tmp_path: Path) -> None:
    root, path = project(tmp_path)
    source = root / "src/counter.sv"
    run(path, "sim-1", "simulation", 1, [WIDTH])
    run(path, "lint-0", "rtl_lint", 2, [UNUSED])
    assert {item["severity"] for item in found(path)} == {"warning"}
    source.write_text(source.read_text(encoding="utf-8") + "// changed\n", encoding="utf-8")
    for one in found(path):  # both stay: a person repairs one after the other
        assert (one["severity"], one["scope"], one["kind"]) == ("info", "historical", "note")
        assert one["hint"].startswith("The file has changed since this run")
    run(path, "lint-1", "rtl_lint", 3, [])
    assert found(path) == []  # the lint has read the new file and says nothing of it


def test_a_warning_stays_while_its_own_file_is_the_same(tmp_path: Path) -> None:
    root, path = project(tmp_path)
    run(path, "sim-1", "simulation", 1, [WIDTH])
    run(path, "lint-1", "rtl_lint", 2, [UNUSED])
    bench = root / "tb/counter_tb.sv"
    bench.write_text(bench.read_text(encoding="utf-8") + "// changed\n", encoding="utf-8")
    assert [(item["line"], item["severity"], item["scope"]) for item in found(path)] == [
        (4, "warning", "current"), (6, "warning", "current")]


def test_a_lint_takes_nothing_away_while_the_file_is_the_same(tmp_path: Path) -> None:
    """The simulation sees more than the lint, for example with the values of the test bench."""
    _root, path = project(tmp_path)
    run(path, "sim-1", "simulation", 1, [WIDTH])
    run(path, "lint-1", "rtl_lint", 2, [])
    assert [(item["line"], item["scope"]) for item in found(path)] == [(4, "current")]
    descriptor = json.loads(Path(path).read_text(encoding="utf-8"))
    descriptor["simulation"]["trace"] = not descriptor["simulation"].get("trace", True)
    Path(path).write_text(json.dumps(descriptor), encoding="utf-8")
    [one] = found(path)
    assert (one["file"], one["line"], one["scope"]) == ("src/counter.sv", 4, "historical")
    assert one["hint"] == "The settings have changed since this run. Run it again."


def test_the_reason_of_a_failed_run_stays_while_its_file_is_the_same(tmp_path: Path) -> None:
    root, path = project(tmp_path)
    run(path, "sim-1", "simulation", 1,
        ["%Error-PINNOTFOUND: src/counter.sv:4:3: Pin not found: 'x'"], "failed")
    run(path, "lint-1", "rtl_lint", 2, [])
    bench = root / "tb/counter_tb.sv"
    bench.write_text(bench.read_text(encoding="utf-8") + "// changed\n", encoding="utf-8")
    [one] = found(path)
    assert (one["message"], one["line"], one["scope"]) == (
        "The pin x is not in this module.", 4, "historical")


@pytest.mark.parametrize(("status", "files"), [
    ("failed", ["src/counter.sv"]),        # it stopped before it came to such warnings
    ("succeeded", ["src/other.sv"]),       # it did not read this file
])
def test_a_lint_that_cannot_know_takes_nothing_away(
        tmp_path: Path, status: str, files: list[str]) -> None:
    root, path = project(tmp_path)
    source = root / "src/counter.sv"
    run(path, "sim-1", "simulation", 1, [WIDTH])
    source.write_text(source.read_text(encoding="utf-8") + "// changed\n", encoding="utf-8")
    run(path, "lint-1", "rtl_lint", 2, [], status, commands=[["verilator", *files]])
    assert [item["scope"] for item in found(path) if item["job"] == "sim-1"] == ["historical"]


def test_a_newer_simulation_does_not_settle_what_only_the_lint_looks_for(tmp_path: Path) -> None:
    root, path = project(tmp_path)
    source = root / "src/counter.sv"
    run(path, "lint-1", "rtl_lint", 1, [UNUSED])
    source.write_text(source.read_text(encoding="utf-8") + "// changed\n", encoding="utf-8")
    run(path, "sim-1", "simulation", 2, [])
    assert [(item["job"], item["scope"]) for item in found(path)] == [("lint-1", "historical")]


def test_the_way_of_a_loop_reaches_problems_from_both_tools(tmp_path: Path) -> None:
    _root, path = project(tmp_path)
    logs = [line.replace("loop_top.sv", "src/counter.sv").replace("loop_part.sv", "src/counter.sv")
            for line in printed("loop-two-modules")]
    run(path, "lint-1", "rtl_lint", 1, logs)
    [one] = found(path)
    assert [step["line"] for step in one["loop"]] == [2, 4, 2, 7]
    assert one["hint"] == failures.LOOP_HINT and one["code"] == "UNOPTFLAT"


# ---- one word for one kind


def test_each_finding_says_what_kind_it_is(tmp_path: Path) -> None:
    root, path = project(tmp_path)
    run(path, "formal-1", "digital_verification", 1, [], "failed", errorDetails={
        "stage": "run", "tool": "yosys", "message": "Not checked", "category": "not_checked"})
    run(path, "asic-1", "asic_flow", 2, [], buildEvidence={"accepted": True, "policy": "p",
        "checks": [{"id": "max_slew", "label": "Max slew", "status": "review", "detail": "3 pins"},
                   {"id": "lvs", "label": "LVS", "status": "missing", "detail": "No result",
                    "required": True},
                   {"id": "magic_drc", "label": "DRC", "status": "failed", "detail": "2"}]})
    body = TestClient(app).get("/api/v1/projects/overview", params={"descriptorPath": path}).json()
    kinds = {item.get("check") or item["job"]: item["kind"] for item in body["problems"]
             if item.get("job")}
    assert {name: kinds[name] for name in ("max_slew", "lvs", "magic_drc")} == {
        "max_slew": "judge", "lvs": "tool", "magic_drc": "broken"}
    assert {item["kind"] for item in body["problems"]} <= set(MEANING)


def test_a_proof_that_could_not_read_the_file_leaves_the_better_words(tmp_path: Path) -> None:
    """The mistake is in the file: a newer proof that stopped there says only "not checked"."""
    root, path = project(tmp_path)
    (root / "src/counter.sv").write_text("module counter;\nassign y = ( ~(a) ~(b) );\nendmodule\n",
                                         encoding="utf-8")
    descriptor = json.loads(Path(path).read_text(encoding="utf-8"))
    descriptor["digitalVerification"] = {"formal": {
        "sources": ["src/counter.sv"], "top": "counter", "depth": 5}}
    Path(path).write_text(json.dumps(descriptor), encoding="utf-8")
    run(path, "sim-1", "simulation", 1,
        ["%Error: src/counter.sv:2:19: syntax error, unexpected '~'"], "failed")
    said = "Not checked, because the tool stopped: syntax error, unexpected '~'"
    run(path, "formal-1", "digital_verification", 2, [], "failed", error=said, errorDetails={
        "stage": "run", "tool": "yosys", "message": said, "category": "not_checked",
        "file": "src/counter.sv", "line": 2, "hint": "This says nothing about your design."})
    [one] = found(path)
    assert (one["message"], one["kind"], one["job"]) == (
        f"{MISTAKE}, unexpected '~'.", "broken", "sim-1")
    assert one["hint"] == "Between ~(a) and ~(b) an operator is missing, such as & or |."
    assert [item["label"] for item in one["seen"]] == ["RTL simulation", "Formal check"]


def test_an_error_of_a_test_that_went_on_is_something_wrong(tmp_path: Path) -> None:
    """The simulator ended with 0, and still an assert of the test failed."""
    _root, path = project(tmp_path)
    run(path, "sim-1", "simulation", 1, [
        WIDTH, "$ vvp -N simulation.vvp", "ERROR: tb/counter_tb.sv:9: R1 is wrong"],
        commands=[["iverilog", "tb/counter_tb.sv"], ["vvp", "-N", "simulation.vvp"]])
    assert [(item["severity"], item["kind"]) for item in found(path)] == [
        ("error", "broken"), ("warning", "warning")]


@pytest.mark.parametrize(("category", "kind"), [
    ("rule_broken", "broken"), ("not_decided", "undecided"), ("not_checked", "tool"),
    ("runtime", "broken")])
def test_the_endings_of_a_proof_are_different_kinds(
        tmp_path: Path, category: str, kind: str) -> None:
    _root, path = project(tmp_path)
    descriptor = json.loads(Path(path).read_text(encoding="utf-8"))
    descriptor["digitalVerification"] = {"formal": {
        "sources": ["src/counter.sv"], "top": "counter", "depth": 5}}
    Path(path).write_text(json.dumps(descriptor), encoding="utf-8")
    run(path, "formal-1", "digital_verification", 1, [], "failed", errorDetails={
        "stage": "run", "tool": "yosys", "message": "It ended", "category": category})
    [one] = found(path)
    assert (one["severity"], one["kind"]) == (
        "warning" if category == "not_decided" else "error", kind)
