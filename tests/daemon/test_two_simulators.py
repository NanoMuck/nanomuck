"""What the overview says when the two simulators do not agree, when a test fails beside width
warnings, and when a design has two clocks (nanomuckd/overview.py)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd import app as service
from nanomuckd.freshness import settings_digest
from nanomuckd.models import Job
from test_start_question import Lab, lab  # noqa: F401 - a fixture

START = datetime(2026, 12, 1, tzinfo=UTC)
TOOLS = {"verilator": ("Verilator 5.020", ["verilator", "--binary"]),
         "iverilog": ("Icarus Verilog version 12.0", ["iverilog", "-g2012"])}
FATAL = ["FAIL: y is 0", "[20] %Fatal: core_tb.v:6: Assertion failed in TOP.core_tb",
         "%Error: tb/core_tb.v:6: Verilog $stop"]
WIDTH = ("%Warning-WIDTHTRUNC: src/alu.v:{}:9: Operator ASSIGNW expects 4 bits on the Assign RHS, "
         "but Assign RHS's VARREF 'a' generates 8 bits.")
DIFFER = ("The two simulators do not agree on the same files: the test {} with {} and {} with {}.")


def simulated(lab, name: str, tool: str, rows: list[str], status: str = "succeeded",  # noqa: F811
              at: int = 0, **more) -> None:
    folder = lab.root / ".wafersmith" / "runs" / name
    folder.mkdir(parents=True)
    version, command = TOOLS[tool]
    job = Job(id=name, kind="simulation", projectRoot=str(lab.root.resolve()), projectName="Lab",
              status=status, stage="complete", createdAt=START + timedelta(minutes=at),
              completedAt=START + timedelta(minutes=at + 1), **{
        "inputFingerprint": service.projects.input_fingerprint(lab.project),
        "settingsDigest": settings_digest(lab.descriptor, "simulation"),
        "toolVersions": {tool: version}, "commands": [command, ["sim"]],
        "logs": ["$ " + " ".join(command), "$ sim", *rows]} | more)
    (folder / "job.json").write_text(job.model_dump_json(), encoding="utf-8")


def read(lab) -> dict:  # noqa: F811
    return TestClient(service.app).get("/api/v1/projects/overview", params={
        "descriptorPath": str(lab.path)}).json()


def simulation(body: dict) -> dict:
    return next(row for row in body["results"] if row["kind"] == "simulation")


def differing(body: dict) -> list[dict]:
    return [one for one in body["problems"] if "do not agree" in one["message"]]


@pytest.mark.parametrize("rows,status", [(["FAIL: y is 0"], "succeeded"), (FATAL, "failed")])
def test_a_test_that_passes_with_one_simulator_only_is_not_passed(lab, rows, status) -> None:  # noqa: F811
    simulated(lab, "sim-a", "verilator", rows, status)
    simulated(lab, "sim-b", "iverilog", ["PASS: 3 checks"], at=5)
    body, said = read(lab), DIFFER.format("passes", "Icarus Verilog", "fails", "Verilator")
    row = simulation(body)
    assert (row["job"], row["state"]) == ("sim-b", "review") and row["detail"].startswith(said)
    [problem] = differing(body)
    assert (problem["message"], problem["severity"], problem["job"], problem["action"]) == (
        said, "warning", "sim-a", "run.open")
    assert "no value at the start" in problem["hint"]


def test_a_failed_test_says_that_the_other_simulator_passed_it(lab) -> None:  # noqa: F811
    simulated(lab, "sim-a", "iverilog", ["PASS: 3 checks"])
    simulated(lab, "sim-b", "verilator", ["FAIL: y is 0"], at=5)
    row = simulation(read(lab))
    assert row["state"] == "failed" and row["detail"].endswith(
        DIFFER.format("fails", "Verilator", "passes", "Icarus Verilog"))


@pytest.mark.parametrize("other", [
    {"rows": ["PASS"]}, {"rows": ["done"]},   # it agrees, or says nothing of a result
    {"rows": ["FAIL"], "inputFingerprint": {"src/core.v": "older"}},
    # What Icarus cannot read is no result of the test.
    {"rows": ["src/core.v:1: syntax error"], "status": "failed", "commands": [["iverilog"]]},
    {"rows": ["FAIL"], "status": "cancelled"},
    {"rows": ["step 1"], "status": "running"},   # nobody has it any more
    {"rows": ["step 1"], "status": "failed", "error": "The disk is almost full, so NanoMuck "
     "stopped this run."},
    {"rows": ["step 1"], "status": "failed", "error": "Simulation failed with exit code 137"},
], ids=["same", "silent", "older files", "not compiled", "cancelled", "lost", "disk", "killed"])
def test_only_two_results_on_the_same_files_are_compared(lab, other) -> None:  # noqa: F811
    simulated(lab, "sim-a", "iverilog", **other)
    simulated(lab, "sim-b", "verilator", ["PASS: 3 checks"], at=5)
    body = read(lab)
    assert differing(body) == [] and simulation(body)["state"] == "passed"


@pytest.mark.parametrize("first, second, said", [(11, 22, 0), (11, None, 0), (11, 11, 1)])
def test_two_runs_with_other_random_numbers_are_not_compared(lab, first, second, said) -> None:  # noqa: F811
    lab.descriptor["simulation"]["seed"] = "new"
    lab.save()
    simulated(lab, "sim-a", "verilator", ["PASS: 3 checks"], test={"seed": first})
    simulated(lab, "sim-b", "iverilog", ["FAIL: y is 0"], at=5,
              test={"seed": second} if second else None)
    body = read(lab)
    assert len(differing(body)) == said and simulation(body)["state"] == "failed"


def test_the_newest_run_of_each_simulator_counts(lab) -> None:  # noqa: F811
    simulated(lab, "sim-a", "iverilog", ["FAIL"])
    simulated(lab, "sim-b", "iverilog", ["PASS"], at=5)
    simulated(lab, "sim-c", "verilator", ["FAIL"], at=7)
    simulated(lab, "sim-d", "verilator", ["PASS"], at=9)
    assert differing(read(lab)) == []


# ---- a failed test, in its own words, with the warnings that are often its cause


LOOK = ("This run also has 2 warnings about widths and pins, the first in src/alu.v, line 1. Look "
        "there first: they are often the cause.")


@pytest.mark.parametrize("rows,status", [(FATAL, "failed"), (["FAIL: y is 0"], "succeeded")])
def test_a_failed_test_names_the_width_warnings_of_its_run(lab, rows, status) -> None:  # noqa: F811
    logs = ["$ verilator", WIDTH.format(1), WIDTH.format(2), "$ sim", *rows]
    simulated(lab, "sim-a", "verilator", [], status, logs=logs, commands=[["verilator"], ["sim"]])
    body = read(lab)
    first = next(one for one in body["problems"] if one["severity"] == "error")
    assert "FAIL: y is 0" in first["message"] and first["hint"].endswith(LOOK)
    assert simulation(body)["detail"].endswith(LOOK)


def test_a_passed_test_and_a_circuit_that_does_not_compile_get_no_such_hint(lab) -> None:  # noqa: F811
    simulated(lab, "sim-a", "verilator", [], logs=["$ verilator", WIDTH.format(1), "$ sim", "PASS"])
    assert "Look there first" not in str(read(lab))
    simulated(lab, "sim-b", "verilator", [], "failed", at=5, commands=[["verilator"]], logs=[
        WIDTH.format(1), "%Error: src/core.v:3:1: syntax error, unexpected end",
        "%Error: src/core.v:5:1: syntax error, unexpected endmodule"])
    body = read(lab)
    assert "Look there first" not in str(body)
    # The mistakes behind the first one can follow from it.
    hints = [one["hint"] for one in body["problems"] if "syntax error" in one["message"]]
    assert ["Repair this one first" in hint for hint in hints] == [True, False]


def test_only_one_mistake_is_the_first_one(lab) -> None:  # noqa: F811
    """Two mistakes of one file often have the same words."""
    simulated(lab, "sim-a", "verilator", [], "failed", commands=[["verilator"]], logs=[
        f"%Error: src/core.v:{line}:1: syntax error, unexpected ')'" for line in (3, 5)])
    rows = [one for one in read(lab)["problems"] if "syntax error" in one["message"]]
    assert [(one["line"], "Repair this one first" in one["hint"]) for one in rows] == [
        (3, True), (5, False)]
    # Without its "end" a file makes mistakes of the next one, too.
    printed = (Path(__file__).parent / "fixtures" / "verilator-messages" /
               "no-end-icarus.txt").read_text(encoding="utf-8")
    simulated(lab, "sim-b", "iverilog", [], "failed", at=5, commands=[["iverilog"]],
              logs=printed.replace("rtl/m.v", "src/core.v").replace(
                  "tb.v", "tb/core_tb.v").splitlines())
    rows = [one for one in read(lab)["problems"] if "syntax error" in one["message"]]
    assert [(one["file"], one["line"], "Repair this one first" in (one["hint"] or ""))
            for one in rows] == [("src/core.v", 4, True), ("tb/core_tb.v", 3, False),
                                 ("tb/core_tb.v", 4, False), ("tb/core_tb.v", 5, False)]


def test_two_modules_of_one_file_with_the_same_signal_are_two_rows(lab) -> None:  # noqa: F811
    lab.file("src/alu.v", "module alu (input a, input b, output y);\n  reg [3:0] cnt;\n"
             "  always @(posedge a) cnt <= cnt + 5'd1;\n  assign y = cnt[0] ^ b;\nendmodule\n"
             "module other (input a);\n  reg [3:0] cnt;\n  always @(posedge a) cnt <= cnt + 5'd1;\n"
             "endmodule\n")
    row = ("%Warning-WIDTHEXPAND: src/alu.v:{}:36: Operator ADD expects 5 bits on the LHS, but "
           "LHS's VARREF 'cnt' generates 4 bits.\n            : ... note: In instance 'tb.dut.{}'")
    simulated(lab, "sim-a", "verilator", [], logs=["$ verilator", *(
        line for at in ((3, "a"), (4, "a"), (8, "b"), (9, "b"))
        for line in row.format(*at).splitlines()), "$ sim", "PASS"])
    rows = [one for one in read(lab)["problems"] if one.get("code") == "WIDTHEXPAND"]
    assert [(one["line"], one["message"].partition(": ")[2]) for one in rows] == [
        (2, "lines 3 and 4."), (7, "lines 8 and 9.")]


def test_problems_has_one_row_for_a_wrong_width_with_the_words_of_the_tool(lab) -> None:  # noqa: F811
    lab.file("src/alu.v", "module alu (input [7:0] a, input b, output y);\n  wire [3:0] t = a;\n"
             "  wire [3:0] u = a;\n  assign y = t[0] ^ u[0] ^ b;\nendmodule\n")
    simulated(lab, "sim-a", "verilator", [], logs=[
        "$ verilator", WIDTH.format(2), WIDTH.format(3), "$ sim", "PASS"])
    [row] = [one for one in read(lab)["problems"] if one.get("code") == "WIDTHTRUNC"]
    assert row["message"] == "a has 8 bits, and 2 places use it with 4 bits: lines 2 and 3."
    # The signal is longer than its places, so its declaration is not what opens.
    assert (row["file"], row["line"], len(row["said"])) == ("src/alu.v", 2, 2)
    assert row["hint"] == (
        "The upper bits are cut off in each place. If they are needed, the left sides are too "
        "short. If not, choose the lower ones yourself, for example a[3:0].")
    assert "2 warnings: see Problems" in simulation(read(lab))["detail"]


def test_a_signal_that_is_one_bit_short_in_a_design_of_32_bits_opens_its_declaration(lab) -> None:  # noqa: F811
    lab.file("src/alu.v", "module alu (input [31:0] a, b, output [31:0] y, output n);\n"
             "  wire [30:0] sum;\n  assign sum = a + b;\n  assign y = sum;\n"
             "  assign n = sum == a;\nendmodule\n")
    row = ("%Warning-WIDTHEXPAND: src/alu.v:{}: Operator {} expects 32 bits on the {side}, but "
           "{side}'s VARREF 'sum' generates 31 bits.\n            : ... note: In instance 'tb.u'")
    simulated(lab, "sim-a", "verilator", [], logs=["$ verilator", *(line for one in (
        row.format("4:12", "ASSIGNW", side="Assign RHS"), row.format("5:18", "EQ", side="LHS"))
        for line in one.splitlines()), "$ sim", "PASS"])
    [found] = [one for one in read(lab)["problems"] if one.get("code") == "WIDTHEXPAND"]
    assert (found["line"], found["message"]) == (
        2, "sum has 31 bits, and 2 places use it with 32 bits: lines 4 and 5.")
    assert found["hint"].startswith("If sum has to hold 32 bits, correct the width once, where it "
                                    "is declared: [31:0].")


# ---- two clocks


TWO = ("module core (input wclk, input rclk, input a, input b, output reg y);\n  reg one;\n"
       "  always @(posedge wclk) one <= a ^ b;\n  always @(posedge rclk) y <= one;\nendmodule\n")


def review(body: dict) -> dict | None:
    return next((part for row in body["results"] if row["kind"] == "digital_verification"
                 for part in row["parts"] if part["mode"] == "cdc"), None)


def test_a_design_with_two_clocks_gets_the_review_as_an_open_check(lab) -> None:  # noqa: F811
    assert review(read(lab)) is None
    lab.file("src/core.v", TWO)
    part = review(read(lab))
    assert (part["state"], part["detail"]) == ("not_run", (
        "Clock and reset review: not run yet. The design has 2 clocks: wclk and rclk."))
    assert "job" not in part
    # The answer follows the files: one clock again, and nothing is asked.
    lab.file("src/core.v", TWO.replace("rclk) y", "wclk) y"))
    assert review(read(lab)) is None


def test_a_review_that_was_made_stands_in_its_place(lab, tmp_path: Path) -> None:  # noqa: F811
    lab.file("src/core.v", TWO)
    folder = lab.root / ".wafersmith" / "runs" / "cdc-1"
    folder.mkdir(parents=True)
    job = Job(id="cdc-1", kind="digital_verification", projectRoot=str(lab.root.resolve()),
              projectName="Lab", status="cancelled", stage="cancelled", completedAt=START)
    (folder / "job.json").write_text(job.model_dump_json(), encoding="utf-8")
    assert review(read(lab))["job"] == "cdc-1"
