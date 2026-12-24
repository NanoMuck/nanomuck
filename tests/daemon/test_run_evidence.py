"""Open evidence, below the HTTP layer: which report a finding of a saved build opens, which line of
it is named, and what is refused. The recorded build is a trimmed copy of a real one (the Counter
with a 1 ns clock, LibreLane 3.0.14, SKY130A): see evidence_fixtures.py. No EDA tool runs."""

from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest
from evidence_fixtures import FIXTURE_ID, install_counter_1ns
from nanomuckd import run_evidence
from nanomuckd.models import BuildCheck, BuildEvidence, Job
from nanomuckd.run_evidence import EvidenceError, evidence, index, list_findings, stop_reason
from pipeline_fixtures import PASSING, SLUGS, new_project, write_job, write_run
from pipeline_fixtures import evidence as build_evidence_record

JOB = FIXTURE_ID
STA = "55-openroad-stapostpnr"
NEWLINE = re.compile(r"\r\n|\r|\n")


def recorded(tmp_path: Path, **options):
    projects, project = new_project(tmp_path)
    run = install_counter_1ns(projects, project, JOB, **options)
    return projects, project, run


def load(project, job_id: str = JOB) -> Job:
    path = Path(project.root) / ".wafersmith" / "runs" / job_id / "job.json"
    return Job.model_validate_json(path.read_text(encoding="utf-8"))


def report(run: Path, corner: str = "max_ss_100C_1v60", name: str = "max.rpt") -> Path:
    return run / STA / corner / name


def rewrite(path: Path, change) -> None:
    """Edit a text file without letting the platform change its line endings."""
    path.write_bytes(change(path.read_bytes().decode("utf-8")).encode("utf-8"))


def lines_of(path: Path) -> list[str]:
    return NEWLINE.split(path.read_bytes().decode("utf-8"))


def make_link(link: Path, target: Path, kind: str) -> bool:
    """A directory link of the given kind; False where this PC does not allow it."""
    try:
        if kind == "junction":
            if os.name != "nt":
                return False
            done = subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(target)],
                                  capture_output=True, check=False)
            return done.returncode == 0
        os.symlink(target, link, target_is_directory=target.is_dir())
        return True
    except (OSError, NotImplementedError):
        return False


def tree(base: Path) -> dict[str, tuple[int, int]]:
    return {path.relative_to(base).as_posix(): (path.stat().st_size, path.stat().st_mtime_ns)
            for path in sorted(base.rglob("*")) if path.is_file()}


# --- the real failure --------------------------------------------------------------------------


def test_the_setup_failure_opens_the_worst_corner_report_at_the_line_that_carries_its_slack(
        tmp_path: Path) -> None:
    projects, project, run = recorded(tmp_path)
    answer = evidence(load(project))
    assert answer["readOnly"] is True and answer["schemaVersion"] == 1 and answer["runId"] == JOB
    assert answer["runName"] == "Counter · ASIC build (1 ns clock)"  # the readable name of the run
    assert answer["jobStatus"] == "failed"
    assert (answer["stage"], answer["stageLabel"]) == ("timing", "Timing & power analysis")
    assert answer["finding"] == {"kind": "step", "id": "72-checker-setupviolations",
                                 "label": "Setup timing", "status": "failed"}
    assert answer["step"] == {"directory": "72-checker-setupviolations",
                              "id": "Checker.SetupViolations", "name": "checker setupviolations",
                              "state": "failed"}
    # The tool's own words: LibreLane's lines under its "Running" line, not a paraphrase.
    assert answer["tool"] == "LibreLane" and answer["messageNote"] is None
    message = answer["message"].splitlines()
    assert message[0] == "Setup violations found in the following corners:"
    assert message[1:] == ["* max_ff_n40C_1v95", "* max_ss_100C_1v60", "* min_ff_n40C_1v95",
                           "* min_ss_100C_1v60", "* nom_ff_n40C_1v95", "* nom_ss_100C_1v60"]
    assert answer["hint"].startswith("Lengthen the clock period")
    path = report(run)
    assert answer["report"] == {
        "path": f".wafersmith/runs/{JOB}/design/runs/{JOB}/{STA}/max_ss_100C_1v60/max.rpt",
        "name": "max.rpt", "inRun": f"{STA}/max_ss_100C_1v60/max.rpt", "step": STA,
        "bytes": path.stat().st_size, "exists": True,
        "mediaType": "text/plain", "tool": "OpenROAD", "note": None}
    line = answer["line"]
    assert (line["confidence"], line["number"]) == ("exact", 43)
    assert "-2.787961" in line["text"] and line["text"].endswith("slack (VIOLATED)")
    assert "equals the worst setup slack the STA step recorded" in line["how"]
    # The number is the line the viewer shows: the report's own 43rd line.
    assert lines_of(path)[42].strip() == line["text"]
    assert answer["constraint"] == {
        "kind": "clock", "source": "sdc", "line": 7, "periodNs": 1.0,
        "file": f".wafersmith/runs/{JOB}/design/constraints/counter.sdc",
        "text": "create_clock -name clk -period 1 [get_ports clk]"}
    assert answer["constraintRelevant"] is True
    assert answer["alsoFailed"] == [{"kind": "step", "id": "73-checker-holdviolations",
                                     "label": "Hold timing"}]


def test_the_hold_failure_opens_the_min_report_though_libreLane_wrote_no_message(
        tmp_path: Path) -> None:
    projects, project, run = recorded(tmp_path)
    answer = evidence(load(project), step="73-checker-holdviolations")
    assert answer["finding"]["label"] == "Hold timing" and answer["step"]["id"] == (
        "Checker.HoldViolations")
    assert answer["message"] == ""
    assert answer["messageNote"] == "LibreLane wrote no message for this step in flow.log."
    assert answer["report"]["path"].endswith(f"{STA}/max_ss_100C_1v60/min.rpt")
    assert (answer["line"]["confidence"], answer["line"]["number"]) == ("exact", 44)
    assert "-1.136978" in answer["line"]["text"]
    assert answer["alsoFailed"][0]["id"] == "72-checker-setupviolations"


def test_the_findings_are_listed_for_the_run_review_and_a_selector_must_name_one(
        tmp_path: Path) -> None:
    projects, project, run = recorded(tmp_path)
    job = load(project)
    assert [(f.kind, f.id) for f in list_findings(job)] == [
        ("step", "72-checker-setupviolations"), ("step", "73-checker-holdviolations")]
    assert index(job)[0] == {"kind": "step", "id": "72-checker-setupviolations",
                             "label": "Setup timing", "stage": "timing",
                             "stageLabel": "Timing & power analysis", "status": "failed"}
    for selector, status in (
            ({"step": "55-openroad-stapostpnr"}, 404),  # a step that did finish is no finding
            ({"step": "../x"}, 422), ({"step": "72-checker-setupviolations/.."}, 422),
            ({"check": "setup"}, 404), ({"check": "lvs"}, 404), ({"check": "a b"}, 404),
            ({"check": "setup", "step": "72-checker-setupviolations"}, 422)):
        with pytest.raises(EvidenceError) as raised:
            evidence(job, **selector)
        assert raised.value.status == status, selector


# --- which corner, which line --------------------------------------------------------------------


def test_a_corner_the_tool_named_is_preferred_then_the_corners_the_policy_judges(
        tmp_path: Path) -> None:
    projects, project, run = recorded(tmp_path)
    log = run / "flow.log"
    rewrite(log, lambda text: text.replace("* max_ss_100C_1v60", "* x_unrelated")
            .replace("* max_ff_n40C_1v95", "* nom_ff_n40C_1v95").replace(
                "* nom_ff_n40C_1v95\n* x_unrelated", "* x_unrelated"))
    named = evidence(load(project))
    # nom_ff is named and has a report; the worse max_ss is not named, so it is not chosen.
    assert named["report"]["path"].endswith("nom_ff_n40C_1v95/max.rpt")
    assert named["line"]["number"] == 43 and "-1.765445" in named["line"]["text"]
    # Not one named corner has a report: the corners the build's policy judges (*tt*) follow.
    rewrite(log, lambda text: re.sub(r"^\* \S+$", "* min_ff_n40C_1v95", text, flags=re.M))
    policy = evidence(load(project))
    assert policy["report"]["path"].endswith("max_tt_025C_1v80/max.rpt")
    assert policy["line"]["number"] == 43 and "-2.040492" in policy["line"]["text"]


def test_only_the_line_that_equals_the_recorded_slack_is_named(tmp_path: Path) -> None:
    projects, project, run = recorded(tmp_path)
    path = report(run)
    rewrite(path, lambda text: text.replace(
        "Startpoint: _39_", "-0.500000   slack (VIOLATED)\nStartpoint: _39_", 1))
    moved = evidence(load(project))
    assert (moved["line"]["confidence"], moved["line"]["number"]) == ("exact", 44)
    assert moved["line"]["text"].startswith("-2.787961")
    rewrite(path, lambda text: text + "-2.787961   slack (VIOLATED)\n")
    twice = evidence(load(project))
    assert twice["line"]["number"] == 44 and "first of 2 lines" in twice["line"]["how"]


def test_when_the_tool_output_names_no_line_the_report_still_opens_and_says_so(
        tmp_path: Path) -> None:
    projects, project, run = recorded(tmp_path)
    rewrite(report(run), lambda text: text.replace("-2.787961", "-2.780000"))
    answer = evidence(load(project))
    assert answer["report"]["path"].endswith("max_ss_100C_1v60/max.rpt")
    assert answer["report"]["exists"] is True
    assert answer["line"]["confidence"] == "none" and answer["line"]["number"] is None
    assert answer["line"]["text"] is None and answer["line"]["how"] is None
    assert "-2.787961" in answer["line"]["reason"]


def test_a_report_with_a_lone_carriage_return_is_numbered_as_the_viewer_numbers_it(
        tmp_path: Path) -> None:
    projects, project, run = recorded(tmp_path)
    rewrite(report(run), lambda text: text.replace("\r\n", "\n").replace(
        "Path Group: clk\n", "Path Group: clk\r", 1))
    answer = evidence(load(project))  # the editor breaks a line at a lone CR as well
    assert answer["line"]["number"] == 43
    rewrite(report(run), lambda text: text.replace("\n", "\r\n"))
    assert evidence(load(project))["line"]["number"] == 43
    rewrite(run / "flow.log", lambda text: text.replace("\n", "\r\n"))
    assert evidence(load(project))["message"].splitlines()[0].startswith("Setup violations")


# --- reports that are missing ----------------------------------------------------------------


def test_a_missing_report_gives_way_to_the_next_best_one_and_finally_to_the_log(
        tmp_path: Path) -> None:
    projects, project, run = recorded(tmp_path)
    report(run).unlink()  # the worst corner's report is gone: the next named corner is used
    assert evidence(load(project))["report"]["path"].endswith("nom_ff_n40C_1v95/max.rpt")
    for corner in ("nom_ff_n40C_1v95", "max_tt_025C_1v80"):
        shutil.rmtree(run / STA / corner)
    shutil.rmtree(run / STA / "max_ss_100C_1v60")
    summary = evidence(load(project))  # no corner report: the step's own summary, no line
    assert summary["report"]["name"] == "summary.rpt" and summary["line"]["confidence"] == "none"
    (run / STA / "summary.rpt").unlink()
    log = evidence(load(project))  # no report at all: the run's log, where LibreLane says it
    assert log["report"]["name"] == "flow.log" and "flow.log" in log["report"]["note"]
    assert log["report"]["step"] is None and log["report"]["inRun"] == "flow.log"
    assert (log["line"]["confidence"], log["line"]["number"]) == ("exact", 280)
    assert log["line"]["text"] == "Setup violations found in the following corners:"
    assert "LibreLane quotes the finding here" in log["line"]["how"]
    assert lines_of(run / "flow.log")[279].strip() == log["line"]["text"]


def test_a_failed_check_and_its_step_are_one_finding(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    checks = [{"id": "setup", "label": "Setup timing", "status": "failed", "required": True},
              {"id": "hold", "label": "Hold timing", "status": "failed", "required": True}]
    write_job(projects, project, JOB, status="failed", error="LibreLane exited with code 2",
              evidence=build_evidence_record(checks, accepted=False))
    write_run(project, JOB, broken="checker-setupviolations")
    job = load(project)
    assert [item["id"] for item in index(job)] == ["setup", "hold"]
    first = evidence(job)
    assert first["finding"]["id"] == "setup"
    assert [item["label"] for item in first["alsoFailed"]] == ["Hold timing"]
    step = f"{SLUGS.index('checker-setupviolations') + 1:02d}-checker-setupviolations"
    assert evidence(job, step=step)["finding"]["id"] == step  # a step can still be asked for


def test_the_answer_names_its_check(tmp_path: Path) -> None:
    _projects, project, _run = recorded(tmp_path)
    job = load(project)
    assert evidence(job)["check"] == "setup"
    hold = evidence(job, step="73-checker-holdviolations")
    assert hold["check"] == "hold" and hold["constraintRelevant"] is True


def stopped(tmp_path: Path, logs: dict[str, str]):
    """A build that ended in its fifth step with these files in the folder of the step."""
    projects, project = new_project(tmp_path)
    write_job(projects, project, JOB, status="failed", error="LibreLane exited with code 2")
    run = write_run(project, JOB, upto=5, broken=SLUGS[4], gds=False)
    step = run / f"05-{SLUGS[4]}"
    shutil.rmtree(step / "reports")
    for name, text in logs.items():
        (step / name).write_text(text, encoding="utf-8")
    return evidence(load(project)), step


def test_the_error_line_of_a_report_is_the_exact_line(tmp_path: Path) -> None:
    said = "src/counter.sv:4: ERROR: Can not open file `level.mem` for $readmemh"
    answer, step = stopped(tmp_path, {"yosys.log": f"Parsing\nERROR: earlier\n{said}\nEnd\n"})
    assert (answer["line"]["number"], answer["line"]["text"], answer["line"]["confidence"]) == (
        3, said, "exact")
    assert answer["source"] == {"file": "src/counter.sv", "line": 4}
    assert (answer["tool"], answer["message"]) == ("NanoMuck", "The data file level.mem was not "
                                                               "found.")
    assert answer["hint"] == "Add it in Project settings, RTL inputs, dependencies."


def test_the_error_line_is_found_in_another_report_of_the_step(tmp_path: Path) -> None:
    answer, step = stopped(tmp_path, {
        "a.rpt": "a table\n", "b.log": "fine\n", "c.log": "[ERROR STA-0402] no such clock\n"})
    assert answer["report"]["inRun"] == f"{step.name}/c.log" and answer["line"]["number"] == 1
    assert answer["message"] == "no such clock" and answer["tool"] != "NanoMuck"
    assert answer["source"] is None


def test_a_counted_lint_error_is_found_in_the_report_of_the_linter(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    write_job(projects, project, JOB, status="failed", error="LibreLane exited with code 2")
    run = write_run(project, JOB, upto=2, broken="checker-linterrors", gds=False)
    said = "%Error: src/counter.sv:3:4: Can't find definition of 'x'"
    (run / "01-verilator-lint" / "verilator-lint.log").write_text(said + "\n", encoding="utf-8")
    answer = evidence(load(project))
    assert answer["message"] == "Can't find definition of 'x'"
    assert answer["source"] == {"file": "src/counter.sv", "line": 3}
    assert answer["report"]["inRun"] == "01-verilator-lint/verilator-lint.log"
    assert stop_reason(run, ["src/counter.sv"]).line == 3


def test_a_step_that_runs_once_for_each_corner_says_why_it_stopped(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    write_job(projects, project, JOB, status="failed", error="LibreLane exited with code 2")
    step = write_run(project, JOB, upto=2, gds=False) / "53-openroad-rcx"
    run = step.parent
    for corner in ("max", "nom"):
        (step / corner).mkdir(parents=True)
        (step / corner / "rcx.log").write_text(
            "reading\n[ERROR ODB-0420] tmg_conn::detachTilePins: tilepin inside iterm.\n",
            encoding="utf-8")
    assert "tilepin inside iterm" in stop_reason(run, []).message


def test_the_numbered_error_of_the_timing_tool_is_marked(tmp_path: Path) -> None:
    """The process was changed and the timing file kept its old gate. The build said only
    "LibreLane exited with code 2", and the page of the evidence marked no line."""
    projects, project = new_project(tmp_path)
    sdc = Path(project.root) / "constraints" / "counter.sdc"
    sdc.parent.mkdir(exist_ok=True)
    sdc.write_text("# old\n" * 3, encoding="utf-8")
    path = Path(project.descriptorPath)
    data = json.loads(path.read_text(encoding="utf-8"))
    data["asic"]["sdc"] = "constraints/counter.sdc"
    path.write_text(json.dumps(data), encoding="utf-8")
    project = projects.open(str(path))
    write_job(projects, project, JOB, status="failed", error="LibreLane exited with code 2")
    run = write_run(project, JOB, upto=5, broken=SLUGS[4], gds=False)
    said = "Error 453: counter.sdc line 3, 'sky130_fd_sc_hd__inv_2' not found."
    shutil.rmtree(run / f"05-{SLUGS[4]}" / "reports")
    for corner in ("nom_fast", "nom_slow"):
        folder = run / f"05-{SLUGS[4]}" / corner
        folder.mkdir()
        (folder / "sta.log").write_text(f"+ read_sdc counter.sdc\n{said}\n", encoding="utf-8")
    why = stop_reason(run, ["constraints/counter.sdc"])
    assert (why.file, why.line) == ("constraints/counter.sdc", 3)
    assert "the gate sky130_fd_sc_hd__inv_2" in why.message
    answer = evidence(load(project))
    assert (answer["line"]["number"], answer["line"]["text"]) == (2, said)
    assert answer["source"] == {"file": "constraints/counter.sdc", "line": 3}


def test_a_step_without_an_error_line_says_so_as_before(tmp_path: Path) -> None:
    answer, _step = stopped(tmp_path, {"a.rpt": "a table\n", "b.log": "fine\n"})
    assert answer["line"]["confidence"] == "none" and answer["source"] is None
    assert answer["report"]["name"] == "a.rpt"


def test_a_run_without_any_report_still_says_what_failed(tmp_path: Path) -> None:
    projects, project, run = recorded(tmp_path)
    shutil.rmtree(run)
    answer = evidence(load(project))
    assert answer["finding"] == {"kind": "job", "id": "job", "label": "Build failed",
                                 "status": "failed"}
    assert answer["message"] == "LibreLane exited with code 2"
    # No step to quote, so the words are the build record's, and are not called LibreLane's.
    assert answer["tool"] == "NanoMuck build record"
    assert answer["report"] is None and answer["line"]["confidence"] == "none"
    assert "No report" in answer["line"]["reason"]
    assert answer["constraint"] is None and answer["constraintRelevant"] is False
    assert answer["stage"] is None and answer["stageLabel"] is None
    only_log = tmp_path / "second"
    only_log.mkdir()
    projects, project, run = recorded(only_log)
    (run / "flow.log").unlink()
    shutil.rmtree(run / STA / "max_ss_100C_1v60")
    log_gone = evidence(load(project), step="73-checker-holdviolations")
    assert log_gone["message"] == "" and log_gone["report"]["name"] != "flow.log"


# --- what is refused -------------------------------------------------------------------------


def test_a_corner_name_that_leaves_the_run_is_never_used(tmp_path: Path) -> None:
    projects, project, run = recorded(tmp_path)
    outside = Path(project.root) / "outside"
    (outside / "x").mkdir(parents=True)
    (outside / "x" / "max.rpt").write_text("-9.000000   slack (VIOLATED)\n", encoding="utf-8")
    state = run / STA / "state_out.json"
    metrics = json.loads(state.read_text(encoding="utf-8"))
    for name in ("../../../../../outside/x", "..", "a/b", "a\\b", ".hidden", "C:x", ""):
        metrics["metrics"][f"timing__setup__ws__corner:{name}"] = -9.0
    state.write_text(json.dumps(metrics), encoding="utf-8")
    answer = evidence(load(project))
    assert answer["report"]["path"].endswith("max_ss_100C_1v60/max.rpt")
    assert "outside" not in json.dumps(answer)


def test_a_check_whose_step_is_not_a_step_directory_is_not_followed(tmp_path: Path) -> None:
    projects, project, run = recorded(tmp_path)
    (Path(project.root) / "secret.rpt").write_text("secret\n", encoding="utf-8")
    check = BuildCheck(id="setup", label="Setup timing", status="failed", value=-2.04,
                       step="../../../../secret.rpt", detail="Worst setup slack -2.040 ns.")
    job = load(project).model_copy(update={
        "status": "succeeded", "error": None,
        "buildEvidence": BuildEvidence(accepted=False, policy="p", checks=[check])})
    answer = evidence(job, check="setup")
    assert "secret" not in json.dumps(answer) and answer["report"]["step"] == STA


@pytest.mark.parametrize("kind", ["symlink", "junction"])
def test_a_link_in_the_run_is_refused_as_a_report_a_step_or_the_run(
        tmp_path: Path, kind: str) -> None:
    projects, project, run = recorded(tmp_path)
    outside = tmp_path / "elsewhere"
    outside.mkdir()
    (outside / "max.rpt").write_text("-2.787961   slack (VIOLATED)\nHELLO-FROM-OUTSIDE\n",
                                     encoding="utf-8")
    corner = run / STA / "max_ss_100C_1v60"
    shutil.rmtree(corner)
    if not make_link(corner, outside, kind):
        pytest.skip(f"this PC does not allow a {kind} here")
    answer = evidence(load(project))  # the linked corner is skipped, the next one is used
    assert answer["report"]["path"].endswith("nom_ff_n40C_1v95/max.rpt")
    assert "HELLO" not in json.dumps(answer)
    # The whole run directory is a link: nothing in it is read, not even to say what failed.
    copy = tmp_path / "copy"
    shutil.copytree(run, copy)
    shutil.rmtree(run)
    if not make_link(run, copy, kind):
        pytest.skip(f"this PC does not allow a {kind} here")
    unread = evidence(load(project))
    assert unread["finding"]["kind"] == "job" and unread["report"] is None
    assert unread["constraint"] is None


def test_a_linked_report_file_and_a_linked_log_are_refused(tmp_path: Path) -> None:
    projects, project, run = recorded(tmp_path)
    outside = tmp_path / "outside.txt"
    outside.write_text("-2.787961   slack (VIOLATED)\nOUTSIDE\n", encoding="utf-8")
    path = report(run)
    path.unlink()
    try:
        os.symlink(outside, path)
    except (OSError, NotImplementedError):
        pytest.skip("this PC does not allow a file symlink here")
    answer = evidence(load(project))
    assert answer["report"]["path"].endswith("nom_ff_n40C_1v95/max.rpt")
    (run / "flow.log").unlink()
    os.symlink(outside, run / "flow.log")
    assert evidence(load(project))["message"] == ""  # a linked log is not read for the message


# --- size ----------------------------------------------------------------------------------------


def test_a_huge_report_is_searched_only_as_far_as_the_cap_and_says_so(
        tmp_path: Path, monkeypatch) -> None:
    projects, project, run = recorded(tmp_path)
    monkeypatch.setattr(run_evidence, "MAX_SCAN_BYTES", 40_000)  # more than flow.log's 26 KB
    path = report(run)
    filler = "".join(f"{index:6d} {'x' * 70}\n" for index in range(600))
    path.write_bytes((filler + "-2.787961   slack (VIOLATED)\n").encode("utf-8"))
    assert path.stat().st_size > 40_000
    beyond = evidence(load(project))
    assert beyond["report"]["bytes"] == path.stat().st_size  # the true size, not the scanned part
    assert beyond["line"]["confidence"] == "none" and beyond["line"]["number"] is None
    assert beyond["line"]["reason"].endswith("Only the start of the report was searched.")
    path.write_bytes(("-2.787961   slack (VIOLATED)\n" + filler).encode("utf-8"))
    before = evidence(load(project))
    assert (before["line"]["confidence"], before["line"]["number"]) == ("exact", 1)


def test_a_log_longer_than_the_cap_does_not_claim_the_tool_wrote_nothing(
        tmp_path: Path, monkeypatch) -> None:
    projects, project, run = recorded(tmp_path)
    monkeypatch.setattr(run_evidence, "MAX_SCAN_BYTES", 4096)  # the failing step is further on
    answer = evidence(load(project))
    assert answer["message"] == ""
    assert "longer than the part that is searched" in answer["messageNote"]
    assert answer["report"]["path"].endswith("max_tt_025C_1v80/max.rpt")  # the policy corner


def test_a_long_message_is_bounded(tmp_path: Path) -> None:
    projects, project, run = recorded(tmp_path)
    rewrite(run / "flow.log", lambda text: text.replace(
        "* nom_ss_100C_1v60", "\n".join(f"* corner_{n:03d}_{'z' * 40}" for n in range(300))))
    answer = evidence(load(project))
    assert len(answer["message"]) <= run_evidence.MAX_MESSAGE_CHARS
    assert answer["message"].endswith("…") and answer["message"].count("\n") < 40
    assert answer["message"].startswith("Setup violations found")


# --- builds judged by their checks ---------------------------------------------------------


def judged(project, checks: list[BuildCheck], accepted: bool = False) -> Job:
    return load(project).model_copy(update={
        "status": "succeeded", "error": None,
        "buildEvidence": BuildEvidence(accepted=accepted, policy="p", checks=checks)})


def test_a_failed_check_opens_the_corner_its_value_belongs_to_with_the_checks_own_words(
        tmp_path: Path) -> None:
    projects, project, run = recorded(tmp_path)
    state = json.loads((run / STA / "state_out.json").read_text(encoding="utf-8"))["metrics"]
    check = BuildCheck(id="setup", label="Setup timing", status="failed", required=True,
                       value=state["timing__setup__ws__corner:max_tt_025C_1v80"], step=STA,
                       detail="Worst setup slack -2.040 ns at max_tt_025C_1v80.")
    job = judged(project, [check])
    assert [(f.kind, f.id, f.stage) for f in list_findings(job)] == [("check", "setup", "timing")]
    answer = evidence(job)
    assert answer["tool"] == "NanoMuck build check"
    assert answer["message"] == check.detail and answer["step"] is None
    assert answer["report"]["path"].endswith("max_tt_025C_1v80/max.rpt")
    assert (answer["line"]["confidence"], answer["line"]["number"]) == ("exact", 43)
    assert answer["hint"].startswith("Lengthen the clock period")
    assert answer["constraint"]["periodNs"] == 1.0


def test_a_review_item_has_evidence_too_and_a_passed_check_has_none(tmp_path: Path) -> None:
    projects, project, run = recorded(tmp_path)
    job = judged(project, [
        BuildCheck(id="constraints", label="Timing constraints", status="review",
                   step=STA, detail="Complete, but generic."),
        BuildCheck(id="lvs", label="LVS", status="passed", detail="0 findings.",
                   step="70-netgen-lvs")], accepted=True)
    assert [f.id for f in list_findings(job)] == ["constraints"]
    answer = evidence(job, check="constraints")
    assert (answer["stage"], answer["constraintRelevant"]) == ("inputs", True)
    assert answer["report"]["step"] == STA and answer["line"]["confidence"] == "none"
    with pytest.raises(EvidenceError) as passed:
        evidence(job, check="lvs")
    assert passed.value.status == 404 and "did not fail" in str(passed.value)


def test_a_check_in_a_step_that_has_a_report_opens_it_without_a_line(tmp_path: Path) -> None:
    projects, project, run = recorded(tmp_path)
    step = run / "44-openroad-detailedrouting"
    (step / "reports").mkdir(parents=True)
    (step / "reports" / "drc.rpt").write_text("violation type: Short\n", encoding="utf-8")
    (step / "COMMANDS").write_text("openroad\n", encoding="utf-8")
    job = judged(project, [BuildCheck(id="route_drc", label="Routing DRC", status="failed",
                                      value=3, step=step.name, detail="3 finding(s).")])
    answer = evidence(job)
    assert (answer["stage"], answer["stageLabel"]) == ("routing", "Routing")
    assert answer["report"]["name"] == "drc.rpt" and answer["report"]["tool"] == "OpenROAD"
    assert answer["line"]["confidence"] == "none" and answer["constraintRelevant"] is False


# --- runs with nothing to open ------------------------------------------------------------------


def test_a_passing_build_has_no_findings_and_no_evidence(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    passed = [check for check in PASSING if check["status"] == "passed"]
    write_job(projects, project, "asic-passing000001", evidence=build_evidence_record(passed))
    write_run(project, "asic-passing000001")
    job = load(project, "asic-passing000001")
    assert list_findings(job) == [] and index(job) == []
    with pytest.raises(EvidenceError) as none:
        evidence(job)
    assert none.value.status == 404 and "no failing finding" in str(none.value)


def test_only_a_finished_asic_build_has_evidence(tmp_path: Path) -> None:
    projects, project, run = recorded(tmp_path)
    running = load(project).model_copy(update={"status": "running"})
    assert list_findings(running) == []
    with pytest.raises(EvidenceError) as live:
        evidence(running)
    assert live.value.status == 409
    simulation = load(project).model_copy(update={"kind": "simulation"})
    assert index(simulation) == []
    with pytest.raises(EvidenceError) as other:
        evidence(simulation)
    assert other.value.status == 404 and "ASIC builds" in str(other.value)


# --- the clock constraint -----------------------------------------------------------------------


def design(tmp_path: Path, config: dict | None, sdc: str | None,
           sdc_path: str = "constraints/c.sdc") -> tuple[Job, Path]:
    projects, project = new_project(tmp_path)
    root = Path(project.root)
    folder = root / ".wafersmith" / "runs" / "asic-clock0000001" / "design"
    folder.mkdir(parents=True)
    if config is not None:
        (folder / "config.json").write_text(json.dumps(config), encoding="utf-8")
    if sdc is not None:
        (folder / sdc_path).parent.mkdir(parents=True, exist_ok=True)
        (folder / sdc_path).write_bytes(sdc.encode("utf-8"))
    job = Job(id="asic-clock0000001", kind="asic_flow", projectRoot=str(root), projectName="p",
              status="failed")
    return job, root


def test_the_clock_is_the_create_clock_line_of_the_constraints_the_run_staged(
        tmp_path: Path) -> None:
    sdc = ("# the second clock\ncreate_clock -name aux -period 40 [get_ports aux_clk]\n"
           "create_clock -name clk \\\n    -period 12.5 \\\n    [get_ports clk]\n")
    job, root = design(tmp_path, {"CLOCK_PORT": "clk", "CLOCK_PERIOD": 99,
                                  "PNR_SDC_FILE": "dir::constraints/c.sdc"}, sdc)
    clock = run_evidence._clock(job, root)  # noqa: SLF001
    assert clock == {"kind": "clock", "source": "sdc", "line": 3, "periodNs": 12.5,
                     "file": ".wafersmith/runs/asic-clock0000001/design/constraints/c.sdc",
                     "text": "create_clock -name clk -period 12.5 [get_ports clk]"}


def test_a_clock_without_a_number_is_quoted_without_a_period(tmp_path: Path) -> None:
    job, root = design(tmp_path, {"CLOCK_PORT": "clk", "SIGNOFF_SDC_FILE": "dir::c.sdc"},
                       "create_clock -period $period [get_ports clk]\n", "c.sdc")
    clock = run_evidence._clock(job, root)  # noqa: SLF001
    assert clock["source"] == "sdc" and clock["periodNs"] is None
    assert clock["text"] == "create_clock -period $period [get_ports clk]"


@pytest.mark.parametrize("config, sdc", [
    ({"CLOCK_PORT": "clk", "CLOCK_PERIOD": 25.0, "PNR_SDC_FILE": "dir::constraints/c.sdc"}, None),
    ({"CLOCK_PORT": "clk", "CLOCK_PERIOD": 25.0, "PNR_SDC_FILE": "dir::../outside.sdc"},
     "# no clock here\n"),
    ({"CLOCK_PORT": "clk", "CLOCK_PERIOD": 25.0}, "create_clock -period 3 [get_ports clk]\n"),
    ({"CLOCK_PORT": "clk", "CLOCK_PERIOD": 25.0, "PNR_SDC_FILE": "dir::constraints/c.sdc"},
     "set_clock_uncertainty 0.25 [all_clocks]\n"),
])
def test_without_a_usable_constraints_file_the_recorded_clock_period_is_used(
        tmp_path: Path, config: dict, sdc: str | None) -> None:
    job, root = design(tmp_path, config, sdc)
    clock = run_evidence._clock(job, root)  # noqa: SLF001
    assert clock == {"kind": "clock", "source": "config", "line": None, "periodNs": 25.0,
                     "file": ".wafersmith/runs/asic-clock0000001/design/config.json",
                     "text": "CLOCK_PERIOD = 25 ns on port clk"}


@pytest.mark.parametrize("config", [None, {"CLOCK_PORT": "clk"}, {"CLOCK_PERIOD": "fast"},
                                    {"CLOCK_PERIOD": 0}, {"CLOCK_PERIOD": True}])
def test_a_clock_that_was_not_recorded_is_not_made_up(tmp_path: Path, config: dict | None) -> None:
    job, root = design(tmp_path, config, None)
    assert run_evidence._clock(job, root) is None  # noqa: SLF001


def test_a_huge_constraints_file_is_not_read(tmp_path: Path) -> None:
    job, root = design(tmp_path, {"CLOCK_PORT": "clk", "CLOCK_PERIOD": 7,
                                  "PNR_SDC_FILE": "dir::constraints/c.sdc"},
                       "create_clock -period 3 [get_ports clk]\n" + "# pad\n" * 60_000)
    clock = run_evidence._clock(job, root)  # noqa: SLF001
    assert clock["source"] == "config" and clock["periodNs"] == 7.0


# --- nothing is run and nothing is written ------------------------------------------------------


def test_asking_for_evidence_runs_nothing_writes_nothing_and_answers_the_same_again(
        tmp_path: Path, monkeypatch) -> None:
    projects, project, run = recorded(tmp_path)
    job = load(project)
    before = tree(Path(project.root) / ".wafersmith")

    def refuse(*args, **kwargs):
        raise AssertionError("evidence must not start a process")

    monkeypatch.setattr(subprocess, "Popen", refuse)
    monkeypatch.setattr(subprocess, "run", refuse)
    monkeypatch.setattr(asyncio, "create_subprocess_exec", refuse)
    monkeypatch.setattr(asyncio, "create_subprocess_shell", refuse)
    monkeypatch.setattr(os, "system", refuse)
    first = evidence(job)
    second = evidence(job)
    evidence(job, step="73-checker-holdviolations")
    index(job)
    assert first == second
    assert tree(Path(project.root) / ".wafersmith") == before


# --- files that go away or cannot be read ---------------------------------------------------------


def test_a_report_that_cannot_be_read_is_said_so_and_the_log_still_answers(
        tmp_path: Path, monkeypatch) -> None:
    projects, project, run = recorded(tmp_path)
    real = run_evidence._scan  # noqa: SLF001

    def denied(path: Path):
        if path.name == "max.rpt":
            raise PermissionError(13, "Permission denied")
        return real(path)

    monkeypatch.setattr(run_evidence, "_scan", denied)
    answer = evidence(load(project))
    assert answer["report"] is None
    assert answer["line"]["confidence"] == "none"
    assert answer["line"]["reason"] == "The saved report could not be read."
    assert answer["message"].startswith("Setup violations found")


def test_a_run_that_cannot_be_listed_answers_with_a_status_and_lists_no_findings(
        tmp_path: Path, monkeypatch) -> None:
    projects, project, run = recorded(tmp_path)

    def broken(*args, **kwargs):
        raise OSError(5, "Input/output error")

    monkeypatch.setattr(run_evidence.pipeline, "read_steps", broken)
    with pytest.raises(EvidenceError) as raised:
        evidence(load(project))
    assert raised.value.status == 500 and "could not be read" in str(raised.value)
    assert index(load(project)) == []  # the run review shows no findings rather than failing
