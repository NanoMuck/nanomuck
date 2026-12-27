"""Project overview (dashboard, Problems panel) and waivers of review findings."""

from __future__ import annotations

import json
import re
import shutil
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd.app import app
from nanomuckd.failures import SYNTAX_HINT
from nanomuckd.freshness import settings_digest
from nanomuckd.models import Job
from nanomuckd.overview import CHECK_HINTS, _result, simulation_rows
from nanomuckd.projects import ProjectService
from nanomuckd.start_checks import start_question
from nanomuckd.targets.tt_export import ExportError, export_repository
from nanomuckd.tool_words import MISSING_HINT


def _job(root: Path, job_id: str, checks: list[dict], accepted: bool, **extra) -> None:
    directory = root / ".wafersmith" / "runs" / job_id
    directory.mkdir(parents=True)
    job = {"id": job_id, "kind": "asic_flow", "status": "succeeded" if accepted else "failed",
           "projectRoot": str(root), "projectName": "RV", "createdAt": "2026-10-11T00:00:00Z",
           "buildEvidence": {"accepted": accepted, "policy": "p", "checks": checks}, **extra}
    (directory / "job.json").write_text(json.dumps(job), encoding="utf-8")


def _project(tmp_path: Path, template: str = "riscv-ooo") -> tuple[TestClient, dict]:
    client = TestClient(app)
    created = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "RV", "template": template})
    assert created.status_code == 201, created.text
    return client, created.json()


def test_overview_states_and_located_problems(tmp_path: Path) -> None:
    client, project = _project(tmp_path)
    root, path = Path(project["root"]), project["descriptorPath"]
    body = client.get("/api/v1/projects/overview", params={"descriptorPath": path}).json()
    assert body["target"]["kind"] == "waferspace" and body["technology"]["clockNs"] == 150
    states = {result["kind"]: result["state"] for result in body["results"]}
    assert states["simulation"] == "not_run" and states["asic_flow"] == "not_run"
    assert body["problems"] == [] and body["next"]["number"] == 3     # simulate next
    # A broken instantiation becomes a located problem in the right file and line.
    soc = root / "rtl" / "asic" / "asic_soc.sv"
    text = soc.read_text(encoding="utf-8")
    soc.write_text(text.replace("endmodule", "    missing_block u_gone (.clk(clk));\nendmodule",
                                1), encoding="utf-8")
    body = client.get("/api/v1/projects/overview", params={"descriptorPath": path}).json()
    problem = next(item for item in body["problems"] if "missing_block" in item["message"])
    assert problem["severity"] == "error" and problem["file"] == "rtl/asic/asic_soc.sv"
    assert problem["line"] > 0 and problem["action"] == "open.file"
    assert body["counts"]["error"] >= 1


def test_overview_runs_say_which_belong_to_an_experiment(tmp_path: Path) -> None:
    client, project = _project(tmp_path)
    root, path = Path(project["root"]), project["descriptorPath"]
    tag = {"experimentId": "exp-1", "candidateId": "c1"}
    _job(root, "asic-own", [], accepted=True)
    _job(root, "asic-candidate", [], accepted=True, experiment=tag)
    body = client.get("/api/v1/projects/overview", params={"descriptorPath": path}).json()
    runs = {item["id"]: item for item in body["runs"]}
    assert runs["asic-candidate"]["experiment"] == tag
    assert runs["asic-own"]["experiment"] is None


def test_review_findings_can_be_waived_for_one_build(tmp_path: Path) -> None:
    client, project = _project(tmp_path)
    root, path = Path(project["root"]), project["descriptorPath"]
    checks = [{"id": "lvs", "label": "LVS", "status": "passed", "detail": "0 findings."},
              {"id": "max_slew", "label": "Max slew", "status": "review", "detail": "24621 pins"}]
    _job(root, "asic-a", checks, accepted=True)
    body = client.get("/api/v1/projects/overview", params={"descriptorPath": path}).json()
    build = next(result for result in body["results"] if result["kind"] == "asic_flow")
    assert build["state"] in {"review", "stale"}
    slew = next(item for item in body["problems"] if item.get("check") == "max_slew")
    assert slew["severity"] == "warning" and slew["waivable"] and slew["waiver"] is None
    short = client.post("/api/v1/projects/waivers", json={
        "descriptorPath": path, "jobId": "asic-a", "check": "max_slew", "reason": "ok",
        "author": "me"})
    assert short.status_code == 400                                   # reason too short
    waived = client.post("/api/v1/projects/waivers", json={
        "descriptorPath": path, "jobId": "asic-a", "check": "max_slew", "author": "Ada",
        "reason": "Timing passes at all corners with these slews included."})
    assert waived.status_code == 200, waived.text
    assert waived.json()["waivers"][0]["label"] == "Max slew"
    body = client.get("/api/v1/projects/overview", params={"descriptorPath": path}).json()
    slew = next(item for item in body["problems"] if item.get("check") == "max_slew")
    assert slew["severity"] == "info" and slew["waiver"]["author"] == "Ada"
    # Passed checks cannot be waived; nor can a waiver carry over to another build.
    refused = client.post("/api/v1/projects/waivers", json={
        "descriptorPath": path, "jobId": "asic-a", "check": "lvs", "author": "me",
        "reason": "This should never be accepted."})
    assert refused.status_code == 409
    _job(root, "asic-b", checks, accepted=True, createdAt="2026-10-12T00:00:00Z")
    body = client.get("/api/v1/projects/overview", params={"descriptorPath": path}).json()
    slew = next(item for item in body["problems"] if item.get("check") == "max_slew")
    assert slew["job"] == "asic-b" and slew["severity"] == "warning"
    removed = client.post("/api/v1/projects/waivers/remove", json={
        "descriptorPath": path, "jobId": "asic-a", "check": "max_slew"})
    assert removed.json()["waivers"] == []


def test_old_build_findings_survive_newer_clean_run(tmp_path: Path) -> None:
    client, project = _project(tmp_path)
    root = Path(project["root"])
    _job(root, "asic-old", [{"id": "custom_check", "label": "Old warning", "status": "review"}],
         True)
    _job(root, "asic-new", [], True, createdAt="2026-10-12T00:00:00Z")
    body = client.get("/api/v1/projects/overview",
                      params={"descriptorPath": project["descriptorPath"]}).json()
    assert any(problem.get("job") == "asic-old" and problem.get("check") == "custom_check"
               for problem in body["problems"])
    old = next(problem for problem in body["problems"] if problem.get("job") == "asic-old")
    # Kept for history, but an earlier build's finding is not a blocker of the newer build.
    assert old["severity"] == "info" and old["message"].startswith("Earlier build asic-old: ")
    assert not old["waivable"]
    assert old["scope"] == "historical"


def test_old_sram_failure_does_not_block_newer_build_but_stays_visible(tmp_path: Path) -> None:
    client, project = _project(tmp_path)
    root = Path(project["root"])
    _job(root, "asic-old-sram", [], False, buildEvidence=None,
         error="SRAM u_mem.a is outside the core area")
    _job(root, "asic-new", [{"id": "max_slew", "label": "Slew", "status": "review",
                              "detail": "Pins exceed the library limit"}], True,
         createdAt="2026-10-12T00:00:00Z")
    body = client.get("/api/v1/projects/overview",
                      params={"descriptorPath": project["descriptorPath"]}).json()
    old = next(item for item in body["problems"] if item.get("job") == "asic-old-sram")
    assert old["severity"] == "info" and old["scope"] == "historical"
    assert "SRAM" in old["message"] and old["action"] == "run.steps"
    current = next(item for item in body["problems"] if item.get("check") == "max_slew")
    assert current["severity"] == "warning" and current["scope"] == "current"
    assert "good timing alone is no reason to accept it" in current["hint"]
    assert body["counts"]["error"] == 0 and body["counts"]["warning"] == 1


def test_failed_simulation_points_at_the_source_line(tmp_path: Path) -> None:
    client, project = _project(tmp_path, "counter")
    root, path = Path(project["root"]), project["descriptorPath"]
    directory = root / ".wafersmith" / "runs" / "sim-x"
    directory.mkdir(parents=True)
    (directory / "job.json").write_text(json.dumps({
        "id": "sim-x", "kind": "simulation", "status": "failed", "projectRoot": str(root),
        "projectName": "C", "createdAt": "2026-10-11T00:00:00Z", "error": "compile failed",
        "logs": ["%Error: tb/counter_tb.sv:12:5: syntax error, unexpected endmodule"]}),
        encoding="utf-8")
    body = client.get("/api/v1/projects/overview", params={"descriptorPath": path}).json()
    problem = next(item for item in body["problems"] if item["source"] == "simulation")
    assert (problem["file"], problem["line"]) == ("tb/counter_tb.sv", 12)
    assert problem["message"].endswith("just before: syntax error, unexpected endmodule.")


def test_a_syntax_error_says_where_the_semicolon_is_probably_missing(tmp_path: Path) -> None:
    client, project = _project(tmp_path, "counter")
    root, bench = Path(project["root"]), Path(project["root"]) / "tb/counter_tb.sv"
    bench.write_text("module counter_tb;\n  initial begin\n    $display(1)\n  end\nendmodule\n",
                     encoding="utf-8")
    run = {"id": "sim-x", "kind": "simulation", "status": "failed", "projectRoot": str(root),
           "projectName": "C", "createdAt": "2026-10-11T00:00:00Z", "error": "compile failed",
           "logs": ["%Error: tb/counter_tb.sv:4:3: syntax error, unexpected end"]}

    def hint(record: dict) -> str | None:
        directory = root / ".wafersmith" / "runs" / "sim-x"
        directory.mkdir(parents=True, exist_ok=True)
        (directory / "job.json").write_text(json.dumps(record), encoding="utf-8")
        body = _overview(client, project["descriptorPath"])
        return next(item for item in body["problems"] if item["source"] == "simulation")["hint"]

    current = {**run, **_today(project, "simulation")}
    assert hint(current) == SYNTAX_HINT  # line 3 ends with a bracket: it could be complete
    bench.write_text(bench.read_text(encoding="utf-8").replace("$display(1)", "x = 1"),
                     encoding="utf-8")
    assert hint({**run, **_today(project, "simulation")}) == (
        "Often a ; is missing at the end of the line before (line 3).")
    bench.write_text("module counter_tb;\n  logic clk\n  logic before;\nendmodule\n",
                     encoding="utf-8")
    assert hint({**run, **_today(project, "simulation"), "logs": [
        "%Error: tb/counter_tb.sv:3:9: syntax error, unexpected before"]}) == (
        "'before' is a word of the language. Choose another name.")
    bench.write_text(bench.read_text(encoding="utf-8") + "// later\n", encoding="utf-8")
    assert "older state" in hint(current)  # the file is not the one that the run has read


def test_a_failed_test_shows_what_the_testbench_said(tmp_path: Path) -> None:
    """Verilator ends a $fatal with a second line, "Verilog $stop", which says nothing."""
    client, project = _project(tmp_path, "counter")
    root = Path(project["root"])
    directory = root / ".wafersmith" / "runs" / "sim-y"
    directory.mkdir(parents=True)
    (directory / "job.json").write_text(json.dumps({
        "id": "sim-y", "kind": "simulation", "status": "failed", "projectRoot": str(root),
        "projectName": "C", "createdAt": "2026-10-11T00:00:00Z", "error": "The test failed",
        **_today(project, "simulation"),
        "logs": ["[15] %Fatal: counter_tb.sv:31: Assertion failed in counter_tb: "
                 "count mismatch at cycle 1: got 255",
                 "%Error: tb/counter_tb.sv:31: Verilog $stop", "Aborting..."]}),
        encoding="utf-8")
    body = client.get("/api/v1/projects/overview",
                      params={"descriptorPath": project["descriptorPath"]}).json()
    found = [item for item in body["problems"] if item["source"] == "simulation"]
    assert [(item["severity"], item["message"], item["file"], item["line"]) for item in found] == [
        ("error", "count mismatch at cycle 1: got 255", "tb/counter_tb.sv", 31)]


@pytest.mark.parametrize(("logs", "inputs", "file"), [
    # A $fatal names no folder. Nothing in the log says it: the file of the run with that name.
    ([], {"descriptor": "x", "src/counter.sv": "a", "tb/counter_tb.sv": "b"}, "tb/counter_tb.sv"),
    ([], None, "tb/counter_tb.sv"),  # an old record without its inputs: the files of the project
    ([], {"a/counter_tb.sv": "a", "b/counter_tb.sv": "b"}, "counter_tb.sv"),  # two: no guess
    (["%Error: b/counter_tb.sv:31: Verilog $stop"],  # the log itself says which of the two
     {"a/counter_tb.sv": "a", "b/counter_tb.sv": "b"}, "b/counter_tb.sv"),
    (["%Error: b/counter_tb.sv:9: other"],  # another line of the log is no proof
     {"a/counter_tb.sv": "a", "b/counter_tb.sv": "b"}, "counter_tb.sv"),
])
def test_a_fatal_without_its_folder_finds_its_file(
        tmp_path: Path, logs: list[str], inputs: dict | None, file: str) -> None:
    client, project = _project(tmp_path, "counter")
    root = Path(project["root"])
    directory = root / ".wafersmith" / "runs" / "sim-z"
    directory.mkdir(parents=True)
    record = {"id": "sim-z", "kind": "simulation", "status": "failed", "projectRoot": str(root),
              "projectName": "C", "createdAt": "2026-10-11T00:00:00Z", "error": "The test failed",
              "logs": ["%Fatal: counter_tb.sv:31: Assertion failed in counter_tb: wrong", *logs]}
    if inputs is not None:
        record["inputFingerprint"] = inputs
    (directory / "job.json").write_text(json.dumps(record), encoding="utf-8")
    body = client.get("/api/v1/projects/overview",
                      params={"descriptorPath": project["descriptorPath"]}).json()
    found = next(item for item in body["problems"] if item["source"] == "simulation")
    assert (found["message"], found["file"]) == ("wrong", file)


def _today(project: dict, kind: str) -> dict:
    """What a run of today records about the files and settings it used."""
    projects = ProjectService()
    opened = projects.open(project["descriptorPath"])
    return {"inputFingerprint": projects.input_fingerprint(opened),
            "settingsDigest": settings_digest(opened.descriptor, kind)}


def _seen(tmp_path: Path, files: dict[str, str] | None = None,
          **record) -> tuple[list[dict], dict]:
    """The problems and the result of a project whose one saved run is ``record``."""
    client, project = _project(tmp_path, {
        "analog_simulation": "rc-transient", "layout_verification": "sky130-inverter",
    }.get(record["kind"], "counter"))
    root = Path(project["root"])
    directory = root / ".wafersmith" / "runs" / record["id"]
    directory.mkdir(parents=True)
    for name, text in (files or {}).items():
        (directory / name).write_text(text, encoding="utf-8")
    (directory / "job.json").write_text(json.dumps({
        "projectRoot": str(root), "projectName": "C", "createdAt": "2026-10-11T00:00:00Z",
        **_today(project, record["kind"]), **record}), encoding="utf-8")
    body = client.get("/api/v1/projects/overview",
                      params={"descriptorPath": project["descriptorPath"]}).json()
    return ([item for item in body["problems"] if item.get("job") == record["id"]
             and item["source"] == "simulation"],
            next((item for item in body["results"] if item["kind"] == record["kind"]), {}))


def _problems(tmp_path: Path, **record) -> list[dict]:
    return _seen(tmp_path, **record)[0]


def _details(**fields) -> dict:
    return {"stage": "run", "tool": "ngspice", "message": "It stopped", "category": "runtime",
            **fields}


def test_a_failure_of_any_kind_carries_its_place(tmp_path: Path) -> None:
    said = "analog/amp.cir, line 8: Undefined parameter. (ngspice failed with exit code 1)"
    [problem] = _problems(
        tmp_path, id="spice-x", kind="analog_simulation", status="failed", error=said,
        errorDetails=_details(message=said, file="analog/amp.cir", line=8, hint="Give it a value."))
    assert (problem["file"], problem["line"], problem["action"]) == (
        "analog/amp.cir", 8, "open.file")
    assert problem["message"] == f"SPICE simulation: {said}"
    assert problem["hint"] == "Give it a value." and problem["severity"] == "error"


def test_a_layout_check_that_breaks_a_rule_leads_to_the_places(tmp_path: Path) -> None:
    """One that failed only against the circuit has no places: its log says more."""
    record = {"id": "layout-0123456789ab", "kind": "layout_verification", "status": "failed",
              "error": "2 findings"}
    for name in ("lvs", "drc"):
        (tmp_path / name).mkdir()
    [problem] = _problems(tmp_path / "lvs", **record)
    assert problem["action"] == "run.open"
    places = ("<report-database><items><item><category>'m1.1'</category><cell>'top'</cell>"
              "<values><value>edge: (1,2;1,3)</value></values></item></items></report-database>")
    [problem] = _problems(tmp_path / "drc", files={"drc.lyrdb": places}, **record)
    assert problem["action"] == "drc.locations"


def test_a_failure_that_belongs_to_the_settings_leads_there(tmp_path: Path) -> None:
    """The missing file itself cannot be opened."""
    [problem] = _problems(
        tmp_path, id="lint-x", kind="rtl_lint", status="failed", error="Missing",
        errorDetails=_details(file="src/gone.sv", action="settings.design"))
    assert problem["action"] == "settings.design" and not problem.get("file")


def test_a_simulation_without_a_located_line_says_its_own_reason(tmp_path: Path) -> None:
    [problem] = _problems(
        tmp_path, id="sim-x", kind="simulation", status="failed", error="Missing",
        logs=["[nanomuck] Missing"], errorDetails=_details(
            message="The file src/gone.sv is not in the folder.", file="src/gone.sv",
            hint="Put it back.", action="settings.design"))
    assert (problem["message"], problem["hint"], problem["action"]) == (
        "The file src/gone.sv is not in the folder.", "Put it back.", "settings.design")
    assert not problem.get("file") and problem["severity"] == "error"


def test_a_warning_alone_does_not_stand_for_the_failure(tmp_path: Path) -> None:
    found = _problems(
        tmp_path, id="sim-x", kind="simulation", status="failed", error="Killed", logs=[
            "%Warning-WIDTH: src/counter.sv:3:4: odd", "[nanomuck] Killed"])
    assert [(item["severity"], item["message"]) for item in found] == [
        ("error", "Killed"), ("warning", "odd")]


@pytest.mark.parametrize("details", ["text", ["list"], {"file": 3, "line": [], "hint": {}}])
def test_a_damaged_reason_never_stops_a_project_from_opening(tmp_path: Path, details) -> None:
    [problem] = _problems(tmp_path, id="spice-x", kind="analog_simulation", status="failed",
                          error="It stopped", errorDetails=details)
    assert problem["message"] == "SPICE simulation: It stopped"
    assert problem["action"] == "run.open" and not problem.get("file")


LOOP = "%Warning-UNOPTFLAT: src/counter.sv:10:14: Circular combinational logic: 'carry'"
RAN = [["iverilog", "tb/counter_tb.sv"], ["vvp", "-N", "simulation.vvp"]]   # what the lines follow


def test_warnings_of_a_passed_simulation_are_listed(tmp_path: Path) -> None:
    """They stand at the start of the log, before thousands of lines of the test."""
    found, result = _seen(tmp_path, id="sim-x", kind="simulation", status="succeeded", logs=[
        LOOP, "                        : ... In instance counter_tb.dut", LOOP,
        "%Warning-WIDTH: tb/counter_tb.sv:7:3: Operator ASSIGN expects 8 bits",
        "%Warning: golden.hex:0: $readmem file not found", "$ vvp -N simulation.vvp",
        *(f"cycle {number}" for number in range(3000)), "PASS: 9 checks"], commands=RAN)
    assert [(item["severity"], item["message"], item["file"], item["line"], item["action"])
            for item in found] == [
        ("warning", "Circular combinational logic: 'carry'", "src/counter.sv", 10, "open.file"),
        ("warning", "Operator ASSIGN expects 8 bits", "tb/counter_tb.sv", 7, "open.file")]
    assert (result["state"], result["checked"]) == ("passed", True)
    assert result["detail"].startswith("RTL simulation passed. 2 warnings: see Problems.")


def test_an_error_line_of_a_test_that_went_on_is_a_failure(tmp_path: Path) -> None:
    """Icarus ends with 0 after $error or a failed assert, where Verilator stops the same test:
    such a run read "passed"."""
    found, result = _seen(tmp_path, id="sim-x", kind="simulation", status="succeeded", logs=[
        LOOP, "$ vvp -N simulation.vvp", "ERROR: tb/counter_tb.sv:12: expected 5 got 4",
        "ERROR: tb/counter_tb.sv:13: expected 6 got 4"], commands=RAN)
    assert [(item["severity"], item["kind"], item["message"], item["line"]) for item in found] == [
        ("error", "broken", "expected 5 got 4", 12), ("error", "broken", "expected 6 got 4", 13),
        ("warning", "warning", "Circular combinational logic: 'carry'", 10)]
    assert (result["state"], result["status"]) == ("failed", "succeeded")
    assert result["detail"] == ("The test says that it failed: ERROR: tb/counter_tb.sv:12: "
                                "expected 5 got 4.")


def test_a_test_that_prints_fail_is_failed_everywhere(tmp_path: Path) -> None:
    """The simulator ended with 0, so the row was green and Problems was empty."""
    found, result = _seen(
        tmp_path, id="sim-x", kind="simulation", status="succeeded", commands=RAN, logs=[
            "$ vvp -N simulation.vvp", "FAIL: address 00", "FAIL: 2 errors", "PASS: end"])
    said = "The test says that it failed: FAIL: address 00."
    assert (result["state"], result["detail"]) == ("failed", said)
    [problem] = found
    assert (problem["severity"], problem["kind"], problem["scope"], problem["message"]) == (
        "error", "broken", "current", said)
    assert problem["action"] == "run.log" and "Run output" in problem["hint"]
    path, projects = str(next(tmp_path.glob("*/*.nanomuck"))), ProjectService()
    [run] = _overview(TestClient(app), path)["runs"]
    assert (run["state"], run["status"], run["short"]) == (
        "failed", "succeeded", "The test says that it failed")
    [asked] = [one for one in start_question(projects.open(path), projects, "asic_flow")
               if one["id"] == "test"]           # the question before a chip build
    assert asked["message"] == f"The newest simulation failed: {said}"


def test_a_failed_test_of_older_files_is_a_note(tmp_path: Path) -> None:
    [problem], result = _seen(
        tmp_path, id="sim-x", kind="simulation", status="succeeded", commands=RAN,
        inputFingerprint={"src/counter.sv": "x"}, logs=[
            "$ vvp -N simulation.vvp", "FAIL: 2 errors"])
    assert (problem["severity"], problem["scope"]) == ("info", "historical")
    assert (result["state"], result["underlying"]) == ("stale", "failed")


def test_a_test_that_said_nothing_is_finished(tmp_path: Path) -> None:
    logs = [LOOP, "$ vvp -N simulation.vvp", "count is 5"]
    found, result = _seen(tmp_path, id="sim-x", kind="simulation", status="succeeded",
                          commands=RAN, logs=logs)
    assert (result["state"], result["checked"]) == ("passed", True)   # its bench has a $fatal
    assert result["detail"].startswith("RTL simulation passed. 1 warning: see Problems.")
    (tmp_path / "ring").mkdir()
    client, project = _project(tmp_path / "ring", "chip-padframe")    # its bench only runs
    _record(Path(project["root"]), "sim-x", "simulation", "succeeded", "2026-10-11T00:00:00Z",
            commands=RAN, logs=logs, benchId="counter_tb", **_today(project, "simulation"))
    body = _overview(client, project["descriptorPath"])
    result = next(item for item in body["results"] if item["kind"] == "simulation")
    assert (result["state"], result["checked"]) == ("passed", False)
    assert result["detail"].startswith("Finished. The test did not say whether it passed. Let it ")
    assert "see Problems" not in result["detail"] and "$fatal" in result["detail"]
    assert [(item["severity"], item["file"]) for item in body["problems"]
            if item.get("job") == "sim-x"] == [("warning", "src/counter.sv")]    # no error


def test_a_passed_simulation_without_a_warning_says_nothing_more(tmp_path: Path) -> None:
    found, result = _seen(tmp_path, id="sim-x", kind="simulation", status="succeeded",
                          logs=["42 checks, 0 wrong"])
    assert found == [] and result["detail"].startswith("RTL simulation passed.")
    assert "warning" not in result["detail"]
    (tmp_path / "one").mkdir()
    assert "1 warning: see Problems." in _seen(
        tmp_path / "one", id="sim-x", kind="simulation", status="succeeded",
        logs=[LOOP])[1]["detail"]


def test_many_warnings_never_hide_the_error(tmp_path: Path) -> None:
    found = _problems(
        tmp_path, id="sim-x", kind="simulation", status="failed", error="Stopped", logs=[
            *(f"%Warning-WIDTH: src/counter.sv:{line}:1: odd" for line in range(1, 31)),
            *(f"cycle {number}" for number in range(1000)),
            "%Fatal: counter_tb.sv:31: Assertion failed in counter_tb: got 255"])
    assert (found[0]["severity"], found[0]["message"], found[0]["file"]) == (
        "error", "got 255", "tb/counter_tb.sv")
    assert [item["severity"] for item in found[1:]] == ["warning"] * 19 + ["info"]
    assert found[-1]["message"] == "11 more messages are in the log of this simulation."
    assert found[-1]["action"] == "run.open"


def test_two_builds_compare_by_parameters_and_files(tmp_path: Path) -> None:
    client, project = _project(tmp_path)
    root, path = Path(project["root"]), project["descriptorPath"]
    for job_id, period, digest in (("asic-old", 100, "aaa"), ("asic-new", 150, "bbb")):
        design = root / ".wafersmith" / "runs" / job_id / "design"
        design.mkdir(parents=True)
        (design / "config.json").write_text(json.dumps(
            {"meta": {"flow": "Chip"}, "CLOCK_PERIOD": period, "DIE_AREA": [0, 0, 1, 1]}),
            encoding="utf-8")
        (root / ".wafersmith" / "runs" / job_id / "job.json").write_text(json.dumps({
            "id": job_id, "kind": "asic_flow", "status": "succeeded", "projectRoot": str(root),
            "projectName": "RV", "createdAt": f"2026-10-1{period // 100}T00:00:00Z",
            "generatedConfig": f".wafersmith/runs/{job_id}/design/config.json",
            "settingsDigest": digest,
            "metrics": {"wns": period / 100, "areaUm2": period * 2,
                        "utilizationPercent": 0.5 if period == 100 else 0.568115},
            "buildEvidence": {"accepted": True, "policy": "test", "checks": [
                {"id": "drc", "label": "Routing DRC", "status": "passed"},
                {"id": "sdc", "label": "Timing file",
                 "status": "review" if period == 100 else "passed"}]},
            "inputFingerprint": {"descriptor": "x", "rtl/a.sv": digest, "rtl/b.sv": "same"}}),
            encoding="utf-8")
    client.post("/api/v1/projects/open", json={"descriptorPath": path})   # loads the history
    body = client.get("/api/v1/jobs/asic-new/compare", params={"other": "asic-old"}).json()
    assert body["parameters"] == [{"name": "CLOCK_PERIOD", "before": 100, "after": 150}]
    assert body["files"] == [{"path": "rtl/a.sv", "change": "modified"}]
    assert body["settingsChanged"] and body["configsRecorded"]
    wns = next(item for item in body["measurements"] if item["name"] == "wns")
    assert wns == {"name": "wns", "label": "Worst time reserve (WNS)", "unit": "ns",
                   "before": 1.0, "after": 1.5, "delta": 0.5}
    # A record keeps LibreLane's part of one; the screen says percent.
    density = next(item for item in body["measurements"] if item["unit"] == "%")
    assert (density["before"], density["after"], density["delta"]) == (50.0, 56.8115, 6.8115)
    assert body["checks"] == [
        {"name": "drc", "label": "Routing DRC", "before": "passed", "after": "passed"},
        {"name": "sdc", "label": "Timing file", "before": "review", "after": "passed"}]


def test_a_density_that_is_a_percent_already_stays_as_it_is() -> None:
    from nanomuckd.run_compare import percent

    assert [percent(value) for value in (0.433212, 1, 43.3212, 0, None)] == [
        43.3212, 100, 43.3212, 0, None]


def test_analog_failure_is_in_shared_problems(tmp_path: Path) -> None:
    client, project = _project(tmp_path, "rc-transient")
    root = Path(project["root"])
    directory = root / ".wafersmith" / "runs" / "mc-failed"
    directory.mkdir(parents=True)
    (directory / "job.json").write_text(json.dumps({
        "id": "mc-failed", "kind": "analog_simulation", "status": "failed",
        "projectRoot": str(root), "projectName": "C", "createdAt": "2026-10-11T00:00:00Z",
        "error": "Measurement absent", **_today(project, "analog_simulation"),
    }), encoding="utf-8")
    body = client.get("/api/v1/projects/overview",
                      params={"descriptorPath": project["descriptorPath"]}).json()
    problem = next(item for item in body["problems"] if item.get("job") == "mc-failed")
    assert problem["action"] == "run.open"
    assert problem["severity"] == "error"
    assert "Measurement absent" in problem["message"]


@pytest.mark.parametrize("line", [
    "%Error: src/counter.sv:2:3: Cannot find file containing module: 'debounce'",
    "src/counter.sv:2: error: Unknown module type: debounce"])
def test_a_module_in_a_file_that_the_project_does_not_use_can_be_used(
        tmp_path: Path, line: str) -> None:
    client, project = _project(tmp_path, "counter")
    root = Path(project["root"])
    directory = root / ".wafersmith" / "runs" / "sim-u"
    directory.mkdir(parents=True)

    def run() -> None:
        (directory / "job.json").write_text(json.dumps({
            "id": "sim-u", "kind": "simulation", "status": "failed", "projectRoot": str(root),
            "projectName": "C", "createdAt": "2026-10-11T00:00:00Z", "error": "Verilator failed",
            "logs": [line], **_today(project, "simulation")}), encoding="utf-8")

    def failed() -> dict:
        body = _overview(client, project["descriptorPath"])
        return next(item for item in body["problems"] if item.get("job") == "sim-u")

    run()
    found = failed()
    assert "useFile" not in found and found["hint"] == MISSING_HINT   # no file holds it
    (root / "src" / "debounce.sv").write_text("module debounce; endmodule\n", encoding="utf-8")
    found = failed()
    assert found["useFile"] == "src/debounce.sv" and found["file"] == "src/counter.sv"
    assert found["useFor"] == "test"   # only the run asked for it, no source of the design does
    assert found["hint"] == ("The module debounce is in src/debounce.sv, which the project does "
                             "not use yet. Add it and run again.")
    # The design index says the same about the design itself, in the same entry.
    counter = root / "src" / "counter.sv"
    counter.write_text(counter.read_text(encoding="utf-8").replace(
        "endmodule", "  debounce u_d ();\nendmodule", 1), encoding="utf-8")
    run()
    body = _overview(client, project["descriptorPath"])
    [design] = [item for item in body["problems"] if "debounce" in item["message"]]
    assert design["useFile"] == "src/debounce.sv" and design["severity"] == "error"
    assert design["useFor"] == "design"
    assert (failed()["useFile"], failed()["useFor"]) == ("src/debounce.sv", "design")
    # Listed as a test bench, the design still lacks it: Problems says where it is and what to do.
    path = Path(project["descriptorPath"])
    descriptor = json.loads(path.read_text(encoding="utf-8"))
    descriptor["design"]["testbenches"].append("src/debounce.sv")
    path.write_text(json.dumps(descriptor), encoding="utf-8")
    design = next(item for item in _overview(client, str(path))["problems"]
                  if item["source"] == "design")
    assert design["message"].endswith("in src/debounce.sv, which is listed only as a test bench")
    assert design["hint"].startswith("The design is built only from its sources.")
    assert "useFile" not in design


def _lint(tmp_path: Path, *lines: int, current: bool = True) -> tuple[list[dict], dict, dict]:
    """Problems, result row and run row of a project whose lint run left these warnings."""
    client, project = _project(tmp_path, "counter")
    projects = ProjectService()
    opened = projects.open(project["descriptorPath"])
    directory = Path(project["root"]) / ".wafersmith" / "runs" / "lint-1"
    directory.mkdir(parents=True)
    (directory / "rtl-lint.json").write_text(json.dumps({"diagnostics": [
        {"severity": "warning", "code": "UNUSED", "path": "src/counter.sv", "line": line,
         "column": 1, "message": "Signal is not used"} for line in lines]}), encoding="utf-8")
    (directory / "job.json").write_text(json.dumps({
        "id": "lint-1", "kind": "rtl_lint", "status": "succeeded", "projectRoot": project["root"],
        "projectName": "C", "createdAt": "2026-10-11T00:00:00Z",
        "inputFingerprint": projects.input_fingerprint(opened) if current else {},
        "settingsDigest": settings_digest(opened.descriptor, "rtl_lint")}), encoding="utf-8")
    body = _overview(client, project["descriptorPath"])
    return ([item for item in body["problems"] if item.get("job") == "lint-1"
             and item["source"] == "simulation"],
            next(item for item in body["results"] if item["kind"] == "rtl_lint"), body["runs"][0])


def test_a_lint_run_with_warnings_waits_for_review(tmp_path: Path) -> None:
    _found, result, run = _lint(tmp_path, 3, 9)
    assert (result["state"], result["checked"], result["counts"], result["detail"]) == (
        "review", True, {"warnings": 2}, "RTL lint found 2 warnings. They stand in Problems.")
    assert (run["state"], run["checked"], run["short"]) == ("review", True, "2 warnings")


def test_lint_warnings_stand_in_problems_with_their_line(tmp_path: Path) -> None:
    found, _result, _run = _lint(tmp_path, 3, 9)
    assert [(item["severity"], item["file"], item["line"], item["action"], item["message"])
            for item in found] == [
        ("warning", "src/counter.sv", line, "open.file", "Signal is not used") for line in (3, 9)]
    (tmp_path / "old").mkdir()
    found, result, _run = _lint(tmp_path / "old", 3, current=False)
    # Said about other files: a note that marks no line, until the lint runs again.
    assert result["state"] == "stale"
    assert [(item["severity"], item["scope"]) for item in found] == [("info", "historical")]


def test_an_accepted_build_counts_its_checks(tmp_path: Path) -> None:
    client, project = _project(tmp_path)
    good = [{"id": f"c{n}", "label": f"C{n}", "status": "passed"} for n in range(3)]
    slew = {"id": "max_slew", "label": "Max slew", "status": "review"}
    left_out = {"id": "ir_drop", "label": "IR drop", "status": "not_performed"}

    def detail(checks: list[dict]) -> str:
        shutil.rmtree(Path(project["root"], ".wafersmith", "runs"), ignore_errors=True)
        _job(Path(project["root"]), "asic-1", checks, True)
        row = next(item for item in _overview(client, project["descriptorPath"])["results"]
                   if item["kind"] == "asic_flow")
        return row["detail"].split(" Out of date")[0]

    assert detail(good) == "Accepted. All 3 checks passed."
    assert detail([*good, left_out]) == "Accepted. 3 checks passed, 1 was not performed."
    path = Path(project["descriptorPath"])
    descriptor = json.loads(path.read_text(encoding="utf-8"))
    descriptor["waivers"] = [{"check": "max_slew", "job": "asic-1", "reason": "Pads only here.",
                              "author": "A", "date": "2026-10-11"}]
    path.write_text(json.dumps(descriptor), encoding="utf-8")
    assert detail([*good, slew]) == "Accepted. 3 checks passed, 1 accepted by you."


def test_a_chip_without_metal_fill_is_not_simply_passed(tmp_path: Path) -> None:
    client, project = _project(tmp_path, "counter")
    fill = {"id": "metal_fill", "label": "Metal fill", "status": "not_performed",
            "required": False, "detail": "Left out: it is off in the chip settings."}
    lvs = {"id": "lvs", "label": "LVS", "status": "passed", "required": True, "detail": "0"}
    _job(Path(project["root"]), "asic-1", [lvs, fill], True)

    def state() -> tuple[dict, list[dict]]:
        body = _overview(client, project["descriptorPath"])
        return (next(item for item in body["results"] if item["kind"] == "asic_flow"),
                [item for item in body["problems"] if item.get("check") == "metal_fill"])

    row, [problem] = state()
    assert row["underlying"] == "review" and "Metal fill (left out)" in row["detail"]
    assert (problem["severity"], problem["waivable"]) == ("warning", True)
    assert "Turn the metal fill on" in problem["hint"] and "refuses" in problem["hint"]
    ask = {"descriptorPath": project["descriptorPath"], "jobId": "asic-1", "author": "A",
           "reason": "Only a test of the timing."}
    assert client.post("/api/v1/projects/waivers", json={**ask, "check": "lvs"}).status_code == 409
    taken = client.post("/api/v1/projects/waivers", json={**ask, "check": "metal_fill"})
    assert taken.status_code == 200, taken.text
    row, [problem] = state()
    assert row["detail"].startswith("Accepted. 1 check passed, 1 accepted by you.")
    assert problem["severity"] == "info" and problem["waiver"]["reason"] == ask["reason"]


def test_a_fill_that_a_stopped_build_did_not_reach_cannot_be_accepted(tmp_path: Path) -> None:
    client, project = _project(tmp_path, "counter")
    fill = {"id": "metal_fill", "label": "Metal fill", "status": "not_performed",
            "required": True, "detail": "The build stopped before this check."}
    _job(Path(project["root"]), "asic-1", [fill], False, error="LibreLane exited with code 2")
    refused = client.post("/api/v1/projects/waivers", json={
        "descriptorPath": project["descriptorPath"], "jobId": "asic-1", "check": "metal_fill",
        "author": "A", "reason": "Only a test of the timing."})
    assert refused.status_code == 409


def _digital(tmp_path: Path, *runs: tuple[str, str], settings: dict | None = None,
             kind: str = "digital_verification", files: dict[str, str] | None = None) -> dict:
    """The overview of a project with these runs, one after the other, all on today's files."""
    client, project = _project(tmp_path, "counter")
    root, path = Path(project["root"]), Path(project["descriptorPath"])
    descriptor = json.loads(path.read_text(encoding="utf-8"))
    if settings is not None:
        descriptor["digitalVerification"] = settings
        path.write_text(json.dumps(descriptor), encoding="utf-8")
    projects = ProjectService()
    opened = projects.open(str(path))
    for minute, (job_id, status) in enumerate(runs):
        _record(root, job_id, kind, status, f"2026-10-11T10:{minute:02}:00Z",
                error=None if status == "succeeded" else "It broke.",
                inputFingerprint=projects.input_fingerprint(opened),
                settingsDigest=settings_digest(opened.descriptor, kind))
        (root / ".wafersmith" / "runs" / job_id / f"{job_id.partition('-')[0]}-report.json"
         ).write_text('{"passed": true, "crossings": []}', encoding="utf-8")
    for name, text in (files or {}).items():
        (root / name).write_text(text, encoding="utf-8")
    body = _overview(client, str(path))
    body["row"] = next((item for item in body["results"] if item["kind"] == kind), None)
    body["found"] = [item for item in body["problems"] if item.get("job") in dict(runs)
                     and item["source"] == "simulation"]
    return body


FORMAL = {"formal": {"top": "counter_formal", "sources": ["src/counter.sv"], "depth": 5}}


def test_a_failed_formal_check_stays_when_the_clock_review_passes(tmp_path: Path) -> None:
    body = _digital(tmp_path, ("formal-1", "failed"), ("cdc-1", "succeeded"), settings=FORMAL)
    row = body["row"]
    assert (row["state"], row["job"]) == ("failed", "formal-1")
    assert [(part["mode"], part["state"], part["job"]) for part in row["parts"]] == [
        ("formal", "failed", "formal-1"), ("cdc", "passed", "cdc-1")]
    assert row["detail"] == ("Formal check: It broke. Clock and reset review: nothing found. It "
                             "reads the structure and is no proof.")
    assert [(item["job"], item["severity"], item["scope"]) for item in body["found"]] == [
        ("formal-1", "error", "current")]


def test_a_cancelled_check_does_not_stand_before_one_with_an_answer(tmp_path: Path) -> None:
    row = _digital(tmp_path, ("formal-1", "cancelled"), ("cdc-1", "failed"), settings=FORMAL)["row"]
    assert (row["state"], row["status"], row["job"]) == ("failed", "failed", "cdc-1")
    assert row["detail"] == "Formal check: cancelled. Clock and reset review: It broke."
    assert [part["status"] for part in row["parts"]] == ["cancelled", "failed"]


def test_open_points_of_the_clock_review_are_listed(tmp_path: Path) -> None:
    body = _digital(tmp_path, ("cdc-1", "succeeded"), files={
        ".wafersmith/runs/cdc-1/cdc-report.json": json.dumps({
            "crossings": [{"cell": "r1", "signal": "seen", "clock": "clk",
                           "source": "src/counter.sv:12.3", "from": ["from the clock slow"]}],
            "startValues": [{"register": "light", "file": "src/gone.sv", "line": 3}],
            "unclassifiedInputs": ["button"], "items": []})})
    assert [(item["severity"], item["message"], item["action"], item.get("file"),
             item.get("line")) for item in body["found"]] == [
        ("warning", "seen works with the clock clk and takes a value from the clock slow.",
         "open.file", "src/counter.sv", 12),
        ("warning", "light has a start value and no reset. A chip does not load start values.",
         "tools.characterization", None, None)]
    assert all(item["hint"] for item in body["found"])


def test_a_failed_clock_review_counts_without_a_settings_section(tmp_path: Path) -> None:
    body = _digital(tmp_path, ("cdc-1", "failed"))
    assert (body["row"]["state"], len(body["row"]["parts"])) == ("failed", 1)
    assert [item["severity"] for item in body["found"]] == ["error"]


def test_a_kind_that_left_the_settings_is_history(tmp_path: Path) -> None:
    body = _digital(tmp_path, ("formal-1", "failed"))
    assert body["row"] is None
    assert [(item["severity"], item["scope"]) for item in body["found"]] == [("info", "historical")]
    (tmp_path / "b").mkdir()
    body = _digital(tmp_path / "b", ("mc-1", "failed"), kind="monte_carlo")
    assert [(item["severity"], item["scope"]) for item in body["found"]] == [("info", "historical")]


@pytest.mark.parametrize(("kind", "job_id"), [
    ("rtl_lint", "lint-1"), ("simulation", "sim-1"), ("digital_verification", "cdc-1")])
def test_an_old_failure_does_not_block_after_the_files_changed(
        tmp_path: Path, kind: str, job_id: str) -> None:
    now, then = tmp_path / "now", tmp_path / "then"
    now.mkdir()
    then.mkdir()
    [item] = _digital(now, (job_id, "failed"), kind=kind)["found"]
    assert (item["severity"], item["scope"]) == ("error", "current")
    [item] = _digital(then, (job_id, "failed"), kind=kind,
                      files={"src/counter.sv": "module counter; endmodule\n"})["found"]
    assert (item["severity"], item["scope"]) == ("info", "historical")
    assert item["hint"].startswith("This belongs to an older state of the project. Run it again.")


def test_a_cancelled_build_does_not_hide_the_finished_one(tmp_path: Path) -> None:
    client, project = _project(tmp_path)
    root, path = Path(project["root"]), project["descriptorPath"]
    evidence = {"accepted": True, "policy": "p", "checks": [
        {"id": "max_slew", "label": "Max slew", "status": "review", "detail": "3 pins"}]}
    _record(root, "asic-1", "asic_flow", "succeeded", "2026-10-11T08:00:00Z",
            completedAt="2026-10-11T09:00:00Z", buildEvidence=evidence)
    _record(root, "asic-2", "asic_flow", "cancelled", "2026-10-11T10:00:00Z")
    body = _overview(client, path)
    row = next(item for item in body["results"] if item["kind"] == "asic_flow")
    assert (row["job"], row["status"]) == ("asic-1", "succeeded")
    [slew] = [item for item in body["problems"] if item.get("check") == "max_slew"]
    assert (slew["scope"], slew["severity"]) == ("current", "warning")
    assert [item["id"] for item in body["runs"]] == ["asic-2", "asic-1"]  # both stay in the list


def test_a_run_whose_limits_were_not_checked_does_not_read_passed(tmp_path: Path) -> None:
    client, project = _project(tmp_path, "rc-transient")
    root = Path(project["root"])
    directory = root / ".wafersmith" / "runs" / "spice-dc"
    directory.mkdir(parents=True)
    record = {
        "id": "spice-dc", "kind": "analog_simulation", "status": "succeeded",
        "projectRoot": str(root), "projectName": "C", "createdAt": "2026-10-11T00:00:00Z",
        "logs": ["[nanomuck] Not checked: the limits are for transient, this run was dc"]}

    def detail() -> str:
        (directory / "job.json").write_text(json.dumps(record), encoding="utf-8")
        body = client.get("/api/v1/projects/overview",
                          params={"descriptorPath": project["descriptorPath"]}).json()
        return json.dumps(body)

    assert "limits belong to another kind of analysis and were not checked" in detail()
    record["logs"] = []
    said = json.loads(detail())["results"]
    row = next(item for item in said if item["kind"] == "analog_simulation")
    assert row["checked"] is False and row.get("underlying", row["state"]) == "passed"
    assert row["detail"].startswith("The simulation finished. The project has no limits, so "
                                    "nothing was checked.")


def test_build_problems_say_what_to_try_next(tmp_path: Path) -> None:
    client, project = _project(tmp_path)
    root, path = Path(project["root"]), project["descriptorPath"]
    _job(root, "asic-h", [{"id": "setup", "label": "Setup timing", "status": "failed",
                           "detail": "Worst -19 ns at max_ss_125C_4v50"}], accepted=False)
    body = client.get("/api/v1/projects/overview", params={"descriptorPath": path}).json()
    setup = next(item for item in body["problems"] if item.get("check") == "setup")
    assert setup["severity"] == "error" and not setup["waivable"]
    assert "clock period" in setup["hint"]


def test_build_stopped_by_target_settings_opens_the_target_panel(tmp_path: Path) -> None:
    """A slot change the SRAM placements do not fit fails the build before any tool runs;
    the problem belongs to the wafer.space panel, not to a LibreLane step."""
    client, project = _project(tmp_path)
    root = Path(project["root"])
    directory = root / ".wafersmith" / "runs" / "asic-slot"
    directory.mkdir(parents=True)
    (directory / "job.json").write_text(json.dumps({
        "id": "asic-slot", "kind": "asic_flow", "status": "failed", "projectRoot": str(root),
        "projectName": "RV", "createdAt": "2026-10-11T00:00:00Z", "buildEvidence": None,
        "error": "wafer.space target: SRAM u_soc.b1_0 (560, 4095)–(991.86, 4579.88) is outside "
                 "the core area (442, 442)–(3490, 2089)"}), encoding="utf-8")
    body = client.get("/api/v1/projects/overview",
                      params={"descriptorPath": project["descriptorPath"]}).json()
    problem = next(item for item in body["problems"] if item.get("job") == "asic-slot")
    assert (problem["source"], problem["action"]) == ("target", "tools.waferspace")
    assert problem["message"].startswith("Build asic-slot stopped before it started.")


def test_a_build_without_checks_names_the_check_that_stopped_it(tmp_path: Path) -> None:
    """A LibreLane run that exits writes no build checks: the finding names the failing step."""
    client, project = _project(tmp_path)
    root, path = Path(project["root"]), project["descriptorPath"]
    for job_id, step in (("asic-timing", "55-checker-setupviolations"),
                         ("asic-route", "40-openroad-detailedrouting"),
                         # Filed under LVS, but it stops the build long before LVS runs.
                         ("asic-pins", "49-checker-disconnectedpins")):
        directory = root / ".wafersmith" / "runs" / job_id
        run = directory / "design" / "runs" / job_id
        (run / step).mkdir(parents=True)          # no state_out.json: this step did not finish
        (directory / "job.json").write_text(json.dumps({
            "id": job_id, "kind": "asic_flow", "status": "failed", "projectRoot": str(root),
            "projectName": "RV", "createdAt": "2026-10-11T00:00:00Z",
            "error": "LibreLane exited with code 2"}), encoding="utf-8")
    body = client.get("/api/v1/projects/overview", params={"descriptorPath": path}).json()
    said = {item["job"]: item["message"]
            for item in body["problems"] if "LibreLane" in item["message"]}
    assert said["asic-timing"].endswith("Setup timing failed: LibreLane exited with code 2")
    assert said["asic-route"].endswith(
        "Step openroad detailedrouting failed: LibreLane exited with code 2")
    assert said["asic-pins"].endswith("Disconnected pins failed: LibreLane exited with code 2")
    assert "LVS" not in said["asic-pins"]


def test_the_journey_and_the_guide_name_what_stopped_a_failed_build(
        tmp_path: Path, monkeypatch) -> None:
    """The overview's result and the chip guide say the same sentence as Problems, not only
    the tool's exit code."""
    client, project = _project(tmp_path, "counter")
    # The recorded builds count as made on the current files, so the guide reads their result.
    monkeypatch.setattr("nanomuckd.guide.staleness", lambda *_: None)
    root, path = Path(project["root"]), project["descriptorPath"]
    directory = root / ".wafersmith" / "runs" / "asic-timing"
    (directory / "design" / "runs" / "asic-timing" / "55-checker-setupviolations").mkdir(
        parents=True)  # no state_out.json: this step did not finish
    record = {"id": "asic-timing", "kind": "asic_flow", "status": "failed",
              "projectRoot": str(root), "projectName": "RV", "createdAt": "2026-10-11T00:00:00Z",
              "error": "LibreLane exited with code 2"}
    (directory / "job.json").write_text(json.dumps(record), encoding="utf-8")

    def read() -> tuple[dict, str]:
        body = client.get("/api/v1/projects/overview", params={"descriptorPath": path}).json()
        result = next(item for item in body["results"] if item["kind"] == "asic_flow")
        return result, " ".join(stage["detail"] for stage in body["guide"])

    result, guide = read()
    assert result["failedCheck"] == "Setup timing"
    assert result["detail"].startswith("Setup timing failed: LibreLane exited with code 2")
    assert "Setup timing failed: LibreLane exited with code 2" in guide
    # A build its checks did not accept names the first check that failed.
    checks = [{"id": "lvs", "label": "LVS", "status": "failed", "detail": "1 error"}]
    _job(root, "asic-lvs", checks, False, createdAt="2026-10-12T00:00:00Z")
    result, _ = read()
    assert result["failedCheck"] == "LVS" and result["detail"].startswith("LVS failed.")
    # A cancelled build proves nothing: the one before it still counts.
    cancelled = {**record, "id": "asic-stop", "status": "cancelled", "error": "Cancelled",
                 "createdAt": "2026-10-13T00:00:00Z"}
    stopped = root / ".wafersmith" / "runs" / "asic-stop"
    (stopped / "design" / "runs" / "asic-stop" / "55-checker-setupviolations").mkdir(parents=True)
    (stopped / "job.json").write_text(json.dumps(cancelled), encoding="utf-8")
    assert read()[0] == result
    # Alone it failed nothing: no check is named.
    for old in (root / ".wafersmith" / "runs").iterdir():
        if old != stopped:
            shutil.rmtree(old)
    result, _ = read()
    assert "failedCheck" not in result and result["detail"].startswith("Cancelled")


@pytest.mark.parametrize(("detail", "said"), [
    ("Accepted; 1 item(s) to review: Clock domains (structural CDC)", "(structural CDC)."),
    ("Accepted. All 2 checks passed.", "checks passed."),
])
def test_out_of_date_starts_its_own_sentence(detail: str, said: str, tmp_path: Path) -> None:
    review = [{"id": "cdc", "label": "Clock domains (structural CDC)", "status": "review"}]
    evidence = {"accepted": True, "checks": review if "review" in detail
                else [{**review[0], "status": "passed"}] * 2}
    job = {"id": "asic-1", "status": "succeeded", "inputFingerprint": {"rtl": "old"},
           "buildEvidence": evidence}
    result = _result(job, "asic_flow", {}, {"rtl": "new"}, tmp_path)
    assert result["state"] == "stale"
    assert result["detail"].startswith(detail)
    assert f"{said} Out of date: " in result["detail"] and ".." not in result["detail"]


def test_a_build_names_the_layout_it_recorded(tmp_path: Path) -> None:
    job = {"id": "asic-1", "status": "succeeded", "artifacts": [
        {"name": "synthesis-counter.nl.v", "path": "runs/a/counter.nl.v"},
        {"name": "counter.gds", "path": "runs/a/final/gds/counter.gds"}]}
    assert _result(job, "asic_flow", {}, {}, tmp_path)["layout"] == "runs/a/final/gds/counter.gds"
    job["artifacts"] = job["artifacts"][:1]
    assert _result(job, "asic_flow", {}, {}, tmp_path)["layout"] is None


def test_a_simulation_names_its_waveform_only_when_it_recorded_one(tmp_path: Path) -> None:
    job = {"id": "sim-1", "status": "failed", "artifacts": [
        {"name": "sb-result.json", "path": "runs/a/sb-result.json"},
        {"name": "counter.vcd", "path": "runs/a/counter.vcd"}]}
    assert _result(job, "simulation", {}, {}, tmp_path)["waveform"] == "runs/a/counter.vcd"
    for recorded in ([], None, job["artifacts"][:1]):  # it never compiled, or wrote no trace
        job["artifacts"] = recorded
        assert _result(job, "simulation", {}, {}, tmp_path)["waveform"] is None


@pytest.mark.parametrize("text", [
    "[]", "7", "null", '"text"', '{"id": "asic-bad", "status"', "", "[" * 100_000 + "]" * 100_000,
    '{"id": "asic-bad", "log": ' + "[" * 100_000 + "]" * 100_000 + "}", '{"projectRoot": "ROOT"}',
], ids=["list", "number", "null", "text", "cut off", "empty", "deep list", "deep object", "no id"])
def test_a_damaged_record_never_stops_a_project_from_opening(text: str, tmp_path: Path) -> None:
    client = TestClient(app)
    project = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Counter", "template": "counter"}).json()
    root = Path(project["root"])
    _record(root, "asic-good", "asic_flow", "succeeded", "2026-12-01T10:00:00Z")
    bad = root / ".wafersmith" / "runs" / "asic-bad" / "job.json"
    bad.parent.mkdir(parents=True)
    bad.write_text(text.replace("ROOT", json.dumps(str(root))[1:-1]), encoding="utf-8")
    where = {"descriptorPath": project["descriptorPath"]}
    opened = client.post("/api/v1/projects/open", json=where)
    assert opened.status_code == 200, opened.text
    body = client.get("/api/v1/projects/overview", params=where).json()
    assert [run["id"] for run in body["runs"]] == ["asic-good"]
    assert _left_out(body) == [LEFT_OUT]
    assert client.get("/api/v1/projects/guide", params=where).status_code == 200
    assert bad.is_file()


LEFT_OUT = ("info", "1 saved run could not be read and is left out: asic-bad. Nothing was deleted; "
            "the files are in .wafersmith/runs.")


def _left_out(body: dict) -> list[tuple[str, str]]:
    return [(item["severity"], item["message"]) for item in body["problems"]
            if "could not be read" in item["message"]]


@pytest.mark.parametrize("kind", ["asic_flow", "simulation"])
@pytest.mark.parametrize("wrong", [
    {"artifacts": ["a"]}, {"artifacts": {"a": 1}}, {"artifacts": "text"}, {"artifacts": 5},
    {"logs": None}, {"logs": 5}, {"logs": [5]},
    {"status": None}, {"status": 7}, {"status": []}, {"kind": None}, {"kind": []},
    {"error": 5}, {"error": ["x"]}, {"stage": {}}, {"createdAt": 5}, {"metrics": [1]},
    {"runOptions": 5}, {"runOptions": ["a"]}, {"inputFingerprint": 5},
    {"buildEvidence": 5}, {"buildEvidence": {"checks": None}}, {"buildEvidence": {"checks": ["x"]}},
    {"buildEvidence": {"checks": [{"id": "lvs", "status": "failed"}]}},
], ids=str)
def test_a_record_with_a_value_of_the_wrong_type_is_left_out_as_well(
        wrong: dict, kind: str, tmp_path: Path) -> None:
    """The window cannot draw such a record either: a status of null took the whole window down."""
    client, project = _project(tmp_path, "counter")
    root, path = Path(project["root"]), project["descriptorPath"]
    _record(root, "asic-good", "asic_flow", "succeeded", "2026-12-01T10:00:00Z")
    _record(root, "asic-bad", **{"kind": kind, "status": "failed",
                                 "created": "2026-12-02T10:00:00Z", "error": "x"} | wrong)
    assert client.post("/api/v1/projects/open", json={"descriptorPath": path}).status_code == 200
    body = _overview(client, path)
    assert [run["id"] for run in body["runs"]] == ["asic-good"]
    assert _left_out(body) == [LEFT_OUT]
    guide = client.get("/api/v1/projects/guide", params={"descriptorPath": path})
    assert guide.status_code == 200, guide.text


def test_no_record_that_nanomuck_writes_is_called_unreadable(tmp_path: Path) -> None:
    client, project = _project(tmp_path, "counter")
    runs = Path(project["root"]) / ".wafersmith" / "runs"
    evidence = {"accepted": False, "policy": "p", "checks": [
        {"id": "setup", "label": "Setup timing", "status": "failed"},
        {"id": "lvs", "label": "LVS", "status": "passed", "step": "70-netgen-lvs", "value": 0}]}
    for number, more in enumerate((
            {}, {"status": "running", "startedAt": "2026-12-01T10:00:00Z", "progress": 0.5},
            {"kind": "asic_flow", "status": "failed", "error": "x", "logs": ["a"],
             "metrics": {"wns": -1.0}, "runOptions": {"block": "alu"}, "buildEvidence": evidence,
             "artifacts": [{"name": "a.gds", "path": "a.gds", "mediaType": "x"}],
             "experiment": {"experimentId": "e", "candidateId": "c"}})):
        (runs / f"run-{number}").mkdir(parents=True)
        job = Job(id=f"run-{number}", projectRoot=project["root"], projectName="RV", **more)
        (runs / f"run-{number}" / "job.json").write_text(job.model_dump_json(), encoding="utf-8")
    body = _overview(client, project["descriptorPath"])
    assert (len(body["runs"]), _left_out(body)) == (3, [])


@pytest.mark.parametrize("refusals", [1, 99], ids=["one moment", "always"])
def test_a_record_that_is_being_replaced_is_read_a_moment_later(
        refusals: int, tmp_path: Path, monkeypatch) -> None:
    """Windows refuses to read job.json in the moment a running build replaces it: that record is
    healthy. One that stays refused is left out, and Problems says so."""
    client, project = _project(tmp_path, "counter")
    _record(Path(project["root"]), "asic-bad", "asic_flow", "succeeded", "2026-12-01T10:00:00Z")
    read, opened = Path.read_text, []

    def refused(path: Path, *args, **kwargs) -> str:
        if path.name == "job.json":
            opened.append(path)
            if len(opened) <= refusals:
                raise PermissionError(13, "Permission denied")
        return read(path, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", refused)
    body = _overview(client, project["descriptorPath"])
    healthy = refusals == 1
    assert [run["id"] for run in body["runs"]] == (["asic-bad"] if healthy else [])
    assert _left_out(body) == ([] if healthy else [LEFT_OUT])


def _record(root: Path, job_id: str, kind: str, status: str, created: str, **extra) -> None:
    directory = root / ".wafersmith" / "runs" / job_id
    directory.mkdir(parents=True)
    job = {"id": job_id, "kind": kind, "status": status, "projectRoot": str(root),
           "projectName": "RV", "createdAt": created, **extra}
    (directory / "job.json").write_text(json.dumps(job), encoding="utf-8")


def _overview(client: TestClient, path: str) -> dict:
    response = client.get("/api/v1/projects/overview", params={"descriptorPath": path})
    assert response.status_code == 200, response.text
    return response.json()


def test_a_saved_run_nobody_is_executing_never_reads_running(tmp_path: Path) -> None:
    """A service that stopped leaves job.json saying running. The job manager calls such a run
    failed with an unknown outcome (in memory only); the overview must not call it running."""
    client, project = _project(tmp_path)
    root, path = Path(project["root"]), project["descriptorPath"]
    _record(root, "asic-0000000000aa", "asic_flow", "running", "2026-11-10T00:00:00Z")
    _record(root, "asic-0000000000bb", "asic_flow", "succeeded", "2026-11-20T00:00:00Z",
            buildEvidence={"accepted": True, "policy": "p", "checks": []})
    _record(root, "mc-0000000000cc", "monte_carlo", "queued", "2026-11-21T00:00:00Z")
    unopened = _overview(client, path)       # before the project is opened nothing loaded them
    opened = client.post("/api/v1/projects/open", json={"descriptorPath": path})
    assert opened.status_code == 200, opened.text
    for body in (unopened, _overview(client, path)):
        runs = {item["id"]: item for item in body["runs"]}
        for orphan in ("asic-0000000000aa", "mc-0000000000cc"):
            assert (runs[orphan]["status"], runs[orphan]["stage"]) == ("failed",
                                                                       "owner_unavailable")
            assert "outcome unknown" in runs[orphan]["error"]
        assert runs["asic-0000000000bb"]["status"] == "succeeded"
    # Reading never rewrites the saved record.
    record = root / ".wafersmith" / "runs" / "asic-0000000000aa" / "job.json"
    assert json.loads(record.read_text(encoding="utf-8"))["status"] == "running"
    # As the newest build it is an unknown outcome: not running, and no check is named for it.
    _record(root, "asic-0000000000dd", "asic_flow", "running", "2026-11-22T00:00:00Z")
    build = next(item for item in _overview(client, path)["results"]
                 if item["kind"] == "asic_flow")
    assert build["job"] == "asic-0000000000dd" and build["status"] == "failed"
    assert "outcome unknown" in build["detail"] and "failedCheck" not in build


def test_a_run_this_service_is_executing_still_reads_running(tmp_path: Path) -> None:
    from nanomuckd.app import flow_jobs, orfs_jobs
    from nanomuckd.models import Job

    client, project = _project(tmp_path)
    root, path = Path(project["root"]), project["descriptorPath"]
    job_id = "asic-0000000000ee"
    _record(root, job_id, "asic_flow", "running", "2026-11-10T00:00:00Z")
    job = Job(id=job_id, kind="asic_flow", projectRoot=str(root), projectName="RV",
              status="running")
    try:
        orfs_jobs._jobs[job_id] = job      # as a manager holds a run it is executing
        # The other flow manager loads the same record and, not owning it, calls it unowned.
        client.post("/api/v1/projects/open", json={"descriptorPath": path})
        assert _overview(client, path)["runs"][0]["status"] == "running"
        # Finished in memory, job.json not rewritten yet: that is not an interrupted run.
        job.status = "succeeded"
        assert _overview(client, path)["runs"][0]["status"] == "running"
    finally:
        orfs_jobs._jobs.pop(job_id, None)
        flow_jobs._jobs.pop(job_id, None)


def test_installs_and_lab_runs_are_not_the_projects_verification(tmp_path: Path) -> None:
    """Tool installs and the inference lab's script and synthesis runs share the kind."""
    client, project = _project(tmp_path)
    root, path = Path(project["root"]), project["descriptorPath"]
    descriptor = json.loads(Path(path).read_text(encoding="utf-8"))
    descriptor["digitalVerification"] = {"constraints": {"uncertaintyNs": {"setup": 0.1}}}
    Path(path).write_text(json.dumps(descriptor), encoding="utf-8")
    _record(root, "install-0000000000aa", "digital_verification", "succeeded",
            "2026-11-20T00:00:00Z")
    body = _overview(client, path)
    verification = next(item for item in body["results"]
                        if item["kind"] == "digital_verification")
    assert verification["state"] == "not_run"
    assert body["guide"][2]["detail"] == "No simulation has run yet."
    _record(root, "cdc-0000000000bb", "digital_verification", "succeeded",
            "2026-11-21T00:00:00Z")
    for day, prefix in ((22, "install"), (23, "script"), (24, "synth")):
        _record(root, f"{prefix}-0000000000cc", "digital_verification", "failed",
                f"2026-11-{day}T00:00:00Z")
    body = _overview(client, path)
    verification = next(item for item in body["results"]
                        if item["kind"] == "digital_verification")
    assert verification["job"] == "cdc-0000000000bb"
    assert {item["id"]: item["support"] for item in body["runs"]} == {
        "cdc-0000000000bb": False, "install-0000000000aa": True,
        "install-0000000000cc": True, "script-0000000000cc": True, "synth-0000000000cc": True}
    # A review is no simulation of the design: stage 3 of the guide still asks for one.
    assert body["guide"][2]["detail"] == "No simulation has run yet."


def _target_problems(client: TestClient, path: str) -> list[tuple[str, str]]:
    return [(item["severity"], item["message"]) for item in _overview(client, path)["problems"]
            if item["source"] == "target"]


def test_a_new_tile_reminds_of_the_name_and_still_refuses_without_it(tmp_path: Path) -> None:
    client, project = _project(tmp_path, "tt-counter")
    path = project["descriptorPath"]
    body = _overview(client, path)
    assert _target_problems(client, path) == [("info", "Enter your name before the export.")]
    assert body["counts"]["error"] == body["counts"]["warning"] == 0
    reminder = next(item for item in body["problems"] if item["source"] == "target")
    assert reminder["action"] == "tools.tinytapeout"
    # What refuses without a name refuses as before: the guide, the tile window, the export.
    stage = body["guide"][1]
    assert stage["status"] == "todo" and "Author is empty" in stage["detail"]
    window = client.get("/api/v1/targets/tinytapeout", params={"descriptorPath": path}).json()
    assert window["infoErrors"] == ["Author is empty"] and not window["ready"]
    projects = ProjectService()
    with pytest.raises(ExportError, match="Author is empty"):
        export_repository(projects.open(path), projects)


@pytest.mark.parametrize("extra", [
    {}, {"status": "failed"}, {"status": "queued"}, {"status": "cancelled"}, {"stage": "partial"}])
def test_the_missing_name_is_an_error_once_there_is_a_build(tmp_path: Path, extra: dict) -> None:
    client, project = _project(tmp_path, "tt-counter")
    _job(Path(project["root"]), "asic-a", [], True, **extra)
    assert ("error", "Author is empty") in _target_problems(client, project["descriptorPath"])


def test_only_the_name_is_a_reminder(tmp_path: Path) -> None:
    client, project = _project(tmp_path, "tt-counter")
    path = Path(project["descriptorPath"])
    descriptor = json.loads(path.read_text(encoding="utf-8"))
    descriptor["target"]["info"].update(title="", description=" ")
    descriptor["target"]["tiles"] = "4x2"
    path.write_text(json.dumps(descriptor), encoding="utf-8")
    assert sorted(_target_problems(client, str(path))) == [
        ("error", "One-line description is empty"), ("error", "Title is empty"),
        ("info", "Enter your name before the export.")]


def test_the_standing_process_statement_is_information(tmp_path: Path) -> None:
    client, project = _project(tmp_path, "microfabrication-process")
    body = _overview(client, project["descriptorPath"])
    [statement] = [item for item in body["problems"] if item["source"] == "target"]
    assert statement["severity"] == "info"
    assert statement["message"].startswith("Microfabrication process has ")
    assert statement["message"].endswith(
        " unconfirmed values. No fabrication authorization has been established.")
    # The stage that stands for the lab's own answer stays closed.
    assert body["guide"][0]["status"] == body["guide"][3]["status"] == "blocked"
    # A process file that cannot be read is still an error.
    profile = project["descriptor"]["microfabrication"]["profile"]
    Path(project["root"], profile).write_text("{", encoding="utf-8")
    assert [severity for severity, _ in _target_problems(client, project["descriptorPath"])] == [
        "error"]


@pytest.mark.parametrize("manager", ["flow_jobs", "orfs_jobs"])
def test_the_same_chip_is_not_built_twice_unless_asked(
        manager: str, tmp_path: Path, monkeypatch) -> None:
    from nanomuckd import app as app_module

    client, project = _project(tmp_path, "counter")
    started: list[dict] = []

    async def create(_self, info, *, options=None, **_more) -> Job:
        started.append(options or {})
        return Job(id="asic-new", kind="asic_flow", projectRoot=info.root, projectName="x")

    monkeypatch.setattr(type(app_module.flow_jobs), "create", create)
    monkeypatch.setattr("nanomuckd.blocks.block_view", lambda info, _name: info)
    jobs = getattr(app_module, manager)._jobs  # noqa: SLF001
    root = str(Path(project["root"]).resolve())

    def ask(**more) -> object:
        return client.post("/api/v1/flows/asic",
                           json={"descriptorPath": project["descriptorPath"], **more})

    def running(**more) -> None:
        jobs["asic-going"] = Job(id="asic-going", kind="asic_flow", status="running",
                                 projectRoot=root, projectName="x", **more)

    try:
        running()
        refused = ask()
        assert refused.status_code == 409, refused.text
        assert refused.json()["detail"]["code"] == "already_building"
        assert refused.json()["detail"]["job"] == "asic-going"
        assert refused.json()["detail"]["status"] == "running"
        running(startedAt="2026-12-22T10:00:00Z")
        assert ask().json()["detail"]["startedAt"].startswith("2026-12-22T10:00:00")
        # One that waits in line has not begun: no time is given for it.
        jobs["asic-going"].status, jobs["asic-going"].startedAt = "queued", None
        waits = ask().json()["detail"]
        assert (waits["status"], waits["startedAt"]) == ("queued", None)
        assert waits["message"].startswith("This chip waits in line to be built already. Watch")
        running()
        assert started == []
        assert [ask(again=True).status_code, ask(block="alu").status_code] == [202, 202]
        # Other work of the same project is no build of the chip.
        for other in ({"runOptions": {"toStep": "Yosys.Synthesis"}}, {"runOptions": {"block": "a"}},
                      {"experiment": {"experimentId": "e", "candidateId": "c"}}):
            running(**other)
            assert ask().status_code == 202, other
        running()
        jobs["asic-going"].status = "succeeded"
        assert ask().status_code == 202
    finally:
        jobs.pop("asic-going", None)


def test_a_missing_file_that_came_back_makes_the_failed_run_old(
        tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr("nanomuckd.overview.staleness", lambda *_: None)  # nothing else changed
    client, project = _project(tmp_path, "counter")
    root = Path(project["root"])
    _record(root, "sim-1", "simulation", "failed", "2026-12-01T10:00:00Z")
    record = root / ".wafersmith" / "runs" / "sim-1" / "job.json"
    saved = json.loads(record.read_text(encoding="utf-8"))
    saved["errorDetails"] = {"message": "src/more.sv is not there.", "file": "src/more.sv",
                             "action": "settings.design"}
    record.write_text(json.dumps(saved), encoding="utf-8")

    def simulation() -> dict:
        body = _overview(client, project["descriptorPath"])
        return next(item for item in body["results"] if item["kind"] == "simulation")

    assert simulation()["state"] == "failed"
    (root / "src").mkdir(exist_ok=True)
    (root / "src" / "more.sv").write_text("module more; endmodule\n", encoding="utf-8")
    again = simulation()
    assert (again["state"], again["staleReason"]) == ("stale", "the missing file is there again")


def test_a_memory_file_that_is_still_missing_is_not_back(tmp_path: Path) -> None:
    """The reason names the source that asks for the file, with its line. That one is always there,
    so the run was called old and Problems had no error."""
    said = ("The data file programm.hex was not found, so the memory stayed empty and the test "
            "proves nothing.")
    [problem], result = _seen(
        tmp_path, id="sim-x", kind="simulation", status="failed", error=said,
        logs=["%Warning: programm.hex:0: $readmem file not found"], errorDetails=_details(
            message=said, file="src/counter.sv", line=4, action="settings.design",
            hint="Put it into the project."))
    assert (result["state"], result.get("staleReason")) == ("failed", None)
    assert (problem["severity"], problem["scope"], problem["message"], problem["action"]) == (
        "error", "current", said, "settings.design")


@pytest.mark.parametrize("action", [None, "settings.design"])
def test_the_reason_of_a_run_stands_before_what_followed_from_it(tmp_path: Path, action) -> None:
    """A memory stayed empty, so the test ended with $fatal. Problems had only the $fatal, with the
    advice to compare values that no data had made."""
    said = ("The data file programm.hex was not found, so the memory stayed empty and the test "
            "proves nothing.")
    whole = f"src/counter.sv, line 4: {said} (Simulation failed with exit code 134)"
    hint = "Is the name in this line right?"
    found, result = _seen(
        tmp_path, id="sim-x", kind="simulation", status="failed", error=whole, logs=[
            "%Warning: programm.hex:0: $readmem file not found", "FAIL: no answer in time",
            "[2000] %Fatal: counter_tb.sv:22: Assertion failed in TOP.counter_tb: no answer",
            "%Error: tb/counter_tb.sv:22: Verilog $stop", "Aborting..."],
        errorDetails=_details(message=whole, file="src/counter.sv", line=4, hint=hint,
                              action=action))
    first, second = found
    assert (first["message"], first["file"], first["line"], first["hint"]) == (
        said, "src/counter.sv", 4, hint)
    assert first["cause"] and first["severity"] == "error"
    assert first["action"] == (action or "open.file")
    assert (second["message"], second["file"], second["line"]) == (
        "no answer", "tb/counter_tb.sv", 22)
    assert not second.get("hint") and "cause" not in second
    assert result["state"] == "failed" and said in result["detail"]


def test_a_reason_that_a_line_of_the_simulator_has_already_is_listed_once(tmp_path: Path) -> None:
    [problem] = _problems(
        tmp_path, id="sim-x", kind="simulation", status="failed",
        error="tb/counter_tb.sv, line 22: got 4. (Simulation failed with exit code 134)", logs=[
            "[2000] %Fatal: counter_tb.sv:22: Assertion failed in TOP.counter_tb: got 4",
            "%Error: tb/counter_tb.sv:22: Verilog $stop"],
        errorDetails=_details(message="tb/counter_tb.sv, line 22: got 4. (Simulation failed with "
                              "exit code 134)", file="tb/counter_tb.sv", line=22))
    assert problem["message"] == "got 4" and "Compare the values" in problem["hint"]
    assert "cause" not in problem


def test_an_empty_drawing_is_named(tmp_path: Path) -> None:
    client, project = _project(tmp_path, "counter")
    root = Path(project["root"])
    descriptor = {**project["descriptor"], "layout": {
        "engine": "magic", "source": "layout/cell.mag", "cell": "cell", "pdk": "sky130A",
        "reference": {"spice": "reference/cell.spice", "cell": "cell"}}}
    (root / "layout").mkdir()
    (root / "reference").mkdir()
    (root / "reference/cell.spice").write_text(".subckt cell\n.ends\n", encoding="utf-8")
    drawing = root / "layout/cell.mag"
    drawing.write_text("magic\ntech sky130A\ntimestamp 0\n<< end >>\n", encoding="utf-8")
    Path(project["descriptorPath"]).write_text(json.dumps(descriptor), encoding="utf-8")

    def row() -> dict:
        body = client.get("/api/v1/projects/overview",
                          params={"descriptorPath": project["descriptorPath"]}).json()
        return next(item for item in body["results"] if item["kind"] == "layout_verification")

    assert row()["empty"] == "layout/cell.mag"
    drawing.write_text("magic\ntech sky130A\n<< metal1 >>\nrect 0 0 10 10\n<< end >>\n",
                       encoding="utf-8")
    assert "empty" not in row()


def test_a_failed_build_with_checks_lists_every_fault_with_its_advice(tmp_path: Path) -> None:
    client, project = _project(tmp_path, "counter")
    checks = [
        {"id": "lvs", "label": "LVS", "status": "passed", "required": True, "detail": "0"},
        {"id": "hold", "label": "Hold timing", "status": "failed", "required": True,
         "detail": "9 pins change too early for the clock, worst bidir_PAD[2] by 2.447 ns."},
        {"id": "max_slew", "label": "Max slew", "status": "review", "required": False,
         "detail": "1745 finding(s)"}]
    _job(Path(project["root"]), "asic-hold", checks, False,
         error="Hold timing failed. (LibreLane exited with code 2)")
    body = client.get("/api/v1/projects/overview",
                      params={"descriptorPath": project["descriptorPath"]}).json()
    rows = [item for item in body["problems"] if item["source"] == "build"]
    assert [(row["check"], row["severity"]) for row in rows] == [
        ("hold", "error"), ("max_slew", "warning")]
    assert "worst bidir_PAD[2] by 2.447 ns" in rows[0]["message"] and all(
        row["hint"] for row in rows)


@pytest.mark.parametrize("checks", [
    [{"id": "lvs", "label": "LVS", "status": "passed", "required": True, "detail": "0"}],
    [{"id": "power_grid", "label": "Power grid", "status": "failed", "required": True,
      "detail": "1 finding(s)."},
     {"id": "lvs", "label": "LVS", "status": "not_performed", "required": True,
      "detail": "The build stopped before this check."}]])
def test_a_build_that_stopped_without_a_failed_check_is_still_listed(
        tmp_path: Path, checks: list[dict]) -> None:
    client, project = _project(tmp_path, "counter")
    root = Path(project["root"])
    _job(root, "asic-crash", checks, False, error="LibreLane exited with code 2")
    (root / ".wafersmith" / "runs" / "asic-crash" / "design" / "runs" / "asic-crash"
     / "40-openroad-detailedrouting").mkdir(parents=True)
    body = client.get("/api/v1/projects/overview",
                      params={"descriptorPath": project["descriptorPath"]}).json()
    said = "Step openroad detailedrouting failed: LibreLane exited with code 2"
    rows = [item["message"] for item in body["problems"] if item["source"] == "build"]
    assert [row for row in rows if row == said] == [said]
    assert len(rows) == 1 + sum(check["status"] == "failed" for check in checks)
    outcome = client.get("/api/v1/pipelines/asic-crash", params={
        "descriptorPath": project["descriptorPath"]}).json()["outcomes"]
    build = next(item for item in outcome if item["id"] == "build")
    assert build["state"] == "failed" and "openroad detailedrouting" in build["detail"]


def test_a_hint_names_only_settings_that_the_panel_has() -> None:
    """A finding says "switch on X": X must be one of the settings under Key parameters."""
    panel = (Path(__file__).parents[2] / "app/src/components/KeyParameters.tsx").read_text(
        encoding="utf-8")
    named = {name for hint in CHECK_HINTS.values()
             for name in re.findall(r"\b(?:RUN|GRT|PL|FP|RT|DRT)_[A-Z_]+\b", hint)}
    assert "RUN_POST_GRT_DESIGN_REPAIR" in named
    assert not {name for name in named if f'"{name}"' not in panel}
    assert "only for a test" in CHECK_HINTS["fill_drc"]


def test_one_test_gives_the_row_of_before(tmp_path: Path) -> None:
    """No entry for each test, and the same words. A run of a test that the project has no more, as
    after a way back to an older version, does not hide the one of before."""
    client, project = _project(tmp_path, "counter")
    root, path = Path(project["root"]), project["descriptorPath"]

    def row() -> dict:
        return next(item for item in _overview(client, path)["results"]
                    if item["kind"] == "simulation")

    assert row() == {"kind": "simulation", "label": "RTL simulation", "state": "not_run",
                     "detail": "Not run yet."}
    projects = ProjectService()
    opened = projects.open(path)
    good = {"stage": "complete", "benchId": "counter_tb", "commands": [["verilator"], ["sim"]],
            "logs": ["$ verilator", "$ sim", "PASS: 3 checks"],
            "settingsDigest": settings_digest(opened.descriptor, "simulation"),
            "inputFingerprint": projects.input_fingerprint(opened)}
    _record(root, "sim-1", "simulation", "succeeded", "2026-12-01T00:00:00Z", **good)
    one = row()
    assert (one["state"], one["job"], one["checked"]) == ("passed", "sim-1", True)
    assert "parts" not in one and one["detail"].startswith("RTL simulation passed.")
    _record(root, "sim-2", "simulation", "failed", "2026-12-02T00:00:00Z",
            **good | {"test": {"name": "Reset"}, "settingsDigest": "of another test"})
    assert row() == one
    seen = _overview(client, path)
    assert all(item.get("job") != "sim-2" for item in seen["problems"])
    assert (seen["guide"][2]["status"], seen["guide"][2]["evidence"]) == ("done", "sim-1")
    [only] = simulation_rows(opened, [json.loads((root / ".wafersmith/runs/sim-1/job.json")
                                                 .read_text(encoding="utf-8"))],
                             projects.input_fingerprint(opened))
    assert (only["label"], only["state"], only["job"]) == ("counter_tb", "passed",
                                                               "sim-1")


def test_a_failed_build_leads_to_the_line_that_the_tool_named(tmp_path: Path) -> None:
    client, project = _project(tmp_path, "counter")
    root, path = Path(project["root"]), project["descriptorPath"]
    projects = ProjectService()
    opened = projects.open(path)
    now = {"settingsDigest": settings_digest(opened.descriptor, "asic_flow"),
           "inputFingerprint": projects.input_fingerprint(opened), "stage": "lint"}
    place = {"message": "src/counter.sv, line 12: The Verilog text has a mistake here.",
             "file": "src/counter.sv", "line": 12}

    def row(job_id: str) -> dict:
        return next(one for one in _overview(client, path)["problems"]
                    if one["source"] == "build" and one.get("job") == job_id)

    _record(root, "asic-1", "asic_flow", "failed", "2026-12-01T00:00:00Z", **now,
            error=place["message"], errorDetails=place)
    one = row("asic-1")
    assert (one["action"], one["file"], one["line"]) == ("open.file", "src/counter.sv", 12)
    # The settings or the command that it names come first, and without either it is the steps.
    _record(root, "asic-2", "asic_flow", "failed", "2026-12-02T00:00:00Z", **now, error="No Magic.",
            errorDetails=place | {"action": "tools.readiness"})
    assert row("asic-2")["action"] == "tools.readiness" and "file" not in row("asic-2")
    _record(root, "asic-3", "asic_flow", "failed", "2026-12-03T00:00:00Z", **now, error="No Magic.")
    assert row("asic-3")["action"] == "run.steps"
    # What an earlier build named can stand in another line by now.
    assert row("asic-1")["action"] == "run.steps" and "file" not in row("asic-1")
