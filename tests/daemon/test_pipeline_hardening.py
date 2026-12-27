"""Regression tests for the findings of the adversarial review of milestone 1 (the RTL-to-GDS
pipeline record and its run manager): what the header says for a run that was never judged, stage
states while a WSL build runs, cancel and start races, the record index, and a project folder
that tries to make the daemon misbehave. No EDA tools run; the run directories are written the
way LibreLane 3.0.14 leaves them (see pipeline_fixtures.py)."""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import subprocess
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from nanomuckd import job_records, pipeline
from nanomuckd.events import EventHub
from nanomuckd.flows import FlowFailed
from nanomuckd.jobs import FlowJobManager
from nanomuckd.jobs.flow_manager import active_job_ids
from nanomuckd.models import FlowAdapterStatus, Job
from nanomuckd.overview import overview
from nanomuckd.pipeline import (
    PipelineError,
    build_pipeline,
    list_runs,
    manifests,
    overall_status,
    read_manifest,
    record_external_outcome,
)
from nanomuckd.pipeline_runs import PipelineBusy, PipelineManager
from nanomuckd.projects import ProjectError
from pipeline_fixtures import (
    CLASSIC_STAGES,
    PASSING,
    SLUGS,
    evidence,
    new_project,
    stage_map,
    stamp,
    write_job,
    write_run,
)

BUILD = "asic-aaaaaaaaaaaa"


def age(path: Path, seconds: float = 60) -> None:
    """Make a file look as old as a saved record of an earlier session (the record index only
    remembers a file that has settled, see job_records.py)."""
    then = time.time() - seconds
    os.utime(path, (then, then))


def set_stage_statuses(job_json: Path, statuses: dict[str, str]) -> None:
    """The stage statuses the flow manager leaves on a running job (idle for the rest)."""
    job = json.loads(job_json.read_text(encoding="utf-8"))
    for item in job["stages"]:
        item["status"] = statuses.get(item["id"], "idle")
    job_json.write_text(json.dumps(job), encoding="utf-8")


def write_manifest(project, run_id: str, *, minutes: int, status: str = "succeeded",
                   sim: str | None = None, build: str | None = None, error: str | None = None,
                   **extra) -> Path:
    path = Path(project.root) / ".wafersmith" / "pipelines" / run_id / "pipeline.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({
        "schemaVersion": 1, "id": run_id, "projectRoot": project.root,
        "descriptorPath": project.descriptorPath, "createdAt": stamp(minutes),
        "completedAt": None, "status": status, "phase": "done",
        "options": {"simulate": sim is not None, "toStep": None},
        "simulationJobId": sim, "asicJobId": build, "error": error, **extra}), encoding="utf-8")
    return path


def to_scratch(project, job_id: str, scratch: Path) -> Path:
    """Move a build's run directory to where the managed WSL runtime keeps a running build, so
    the project holds no copy of it (LibreLane copies it back only when the flow ends)."""
    source = Path(project.root) / ".wafersmith" / "runs" / job_id / "design" / "runs" / job_id
    target = scratch / f"nanomuck-flow-{job_id}" / "runs" / job_id
    target.parent.mkdir(parents=True)
    shutil.move(str(source), str(target))
    return target


# --- UI-03: the header says only what was judged ---------------------------------------------

STAGE_TABLE = [
    # (states, judged, kwargs, expected)
    (["passed", "passed"], "passed", {}, "passed"),
    (["review", "passed"], "passed", {}, "review"),       # judged and passed, a stage to look at
    (["passed", "review"], "review", {}, "review"),       # judged, accepted with items
    (["review", "not_run"], "not_run", {}, "incomplete"),  # a partial run: never judged
    (["review", "passed"], "not_run", {"build_missing": True}, "incomplete"),  # simulation only
    (["passed", "not_run"], "not_run", {"build_missing": True}, "incomplete"),
    (["review", "not_run"], "not_run", {"build_missing": True, "sim_missing": True}, "not_run"),
    (["passed", "failed"], "passed", {}, "failed"),        # a failed stage outranks a pass
    (["passed"], "failed", {}, "failed"),
    (["passed", "running"], "running", {}, "running"),
    (["pending", "pending"], "running", {}, "running"),    # just queued: nothing running yet
    (["passed", "not_run"], "not_run", {"manifest_status": "running"}, "running"),  # between jobs
    ([], "not_run", {"build_missing": True, "sim_missing": True, "manifest_status": "failed"},
     "failed"),                                            # the run itself failed, no jobs
    (["review", "passed"], "passed", {"stale": True}, "stale"),
    (["unknown", "unknown"], "passed", {}, "passed"),      # judged by its evidence
    (["unknown", "passed"], "not_run", {}, "incomplete"),
    (["passed", "skipped"], "not_run", {"manifest_status": "cancelled"}, "cancelled"),
    (["passed", "cancelled"], "cancelled", {"cancelled": True}, "cancelled"),
    (["passed", "cancelled"], "cancelled", {"cancelled": True, "stale": True}, "cancelled"),
    (["failed", "cancelled"], "cancelled", {"cancelled": True}, "failed"),
    (["not_run"], "failed", {"manifest_status": "cancelled"}, "failed"),
    (["cancelled", "passed"], "passed", {}, "passed"),     # the simulation, not this build
]


@pytest.mark.parametrize("states,judged,kwargs,expected", STAGE_TABLE)
def test_the_overall_status_follows_what_was_judged(states, judged, kwargs, expected) -> None:
    arguments = {"build_missing": False, "sim_missing": False, "stale": False, **kwargs}
    assert overall_status(states, judged, **arguments) == expected


def test_a_partial_run_is_incomplete_not_passed_needs_review(tmp_path: Path) -> None:
    """The reviewed defect: a run stopped after Floorplan, whose build was never judged, was headed
    'Passed, needs review' because its inputs stage (no project SDC) reads 'review'."""
    projects, project = new_project(tmp_path)
    write_job(projects, project, BUILD, stage="partial", options={"toStep": "OpenROAD.Floorplan"})
    write_run(project, BUILD, upto=7, gds=False)
    record = build_pipeline(project, projects)
    assert stage_map(record)["inputs"]["state"] == "review"  # the trigger of the old verdict
    assert record["outcomes"][0]["state"] == "not_run" and record["outcomes"][0]["partial"]
    assert record["status"] == "incomplete"


def test_a_simulation_only_record_is_incomplete_not_passed_needs_review(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    write_job(projects, project, "sim-aaaaaaaaaaaa", kind="simulation")
    record = build_pipeline(project, projects)
    assert record["source"] == "simulation" and record["jobs"]["build"] is None
    assert stage_map(record)["simulation"]["state"] == "passed"
    assert record["outcomes"][0]["state"] == "not_run"
    assert record["status"] == "incomplete"


def test_a_judged_build_keeps_its_verdict(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    write_job(projects, project, BUILD, evidence=evidence(PASSING))
    write_run(project, BUILD)
    assert build_pipeline(project, projects)["status"] == "review"  # accepted, with items to see
    clean = [check for check in PASSING if check["status"] == "passed"]
    write_job(projects, project, "asic-bbbbbbbbbbbb", minutes=5, evidence=evidence(clean))
    write_run(project, "asic-bbbbbbbbbbbb")
    sdc = Path(project.root) / "constraints.sdc"
    sdc.write_text("create_clock -period 10 [get_ports clk]\n", encoding="utf-8")
    data = json.loads(Path(project.descriptorPath).read_text(encoding="utf-8"))
    data["asic"]["sdc"] = "constraints.sdc"
    Path(project.descriptorPath).write_text(json.dumps(data), encoding="utf-8")
    project = projects.open(project.descriptorPath)
    write_job(projects, project, "asic-cccccccccccc", minutes=9, evidence=evidence(clean))
    write_run(project, "asic-cccccccccccc")
    shown = build_pipeline(project, projects)
    assert shown["outcomes"][0]["state"] == "passed" and shown["status"] == "passed"


def test_a_pipeline_that_failed_before_any_job_exists_is_failed_not_not_run(
        tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    write_manifest(project, "pl-0123456789ab", minutes=1, status="failed",
                   error="Verilator is not available in the managed runtime.")
    record = build_pipeline(project, projects, run_id="pl-0123456789ab", live_pipeline_ids=set())
    assert record["status"] == "failed"
    assert record["manifest"]["error"].startswith("Verilator is not available")


# --- honesty: no green word without a step or a check behind it ---------------------------------


def test_a_stage_with_no_step_in_a_librelane_build_is_not_passed_on_the_jobs_word(
        tmp_path: Path) -> None:
    """The flow manager turns every idle stage of a job green when LibreLane exits 0, so a stage
    whose steps are all missing from the run directory (Verilator.Lint left out of the flow, say)
    read 'Passed: this flow records no per-step directories' while its siblings listed theirs."""
    projects, project = new_project(tmp_path)
    write_job(projects, project, BUILD, evidence=evidence(PASSING))
    run = write_run(project, BUILD)
    for directory in [item for item in run.iterdir() if item.is_dir() and "lint" in item.name]:
        shutil.rmtree(directory)
    record = build_pipeline(project, projects, live_job_ids=set())
    lint = stage_map(record)["rtl_checks"]
    assert lint["state"] == "not_run" and "No step of this stage is recorded" in lint["detail"]
    assert lint["steps"] == [] and "passed" not in lint["detail"].lower()
    assert stage_map(record)["synthesis"]["state"] == "passed"  # the stages that have steps stay


def test_a_flow_without_step_directories_is_still_judged_by_its_own_stages(
        tmp_path: Path) -> None:
    """ORFS records no per-step directories: the job's own stage markers are all there is, and the
    record says that is what it went by."""
    projects, project = new_project(tmp_path)
    data = json.loads(Path(project.descriptorPath).read_text(encoding="utf-8"))
    data["asic"]["flow"] = "orfs"
    Path(project.descriptorPath).write_text(json.dumps(data), encoding="utf-8")
    project = projects.open(project.descriptorPath)
    write_job(projects, project, BUILD, evidence=evidence(PASSING))
    synthesis = stage_map(build_pipeline(project, projects, live_job_ids=set()))["synthesis"]
    assert synthesis["state"] == "passed" and "no per-step directories" in synthesis["detail"]


def test_a_build_marked_accepted_with_no_check_results_is_not_judged(tmp_path: Path) -> None:
    """'Accepted' is the verdict of the checks; a record with the verdict and none of the results it
    came from is a claim. It is not a pass, and the header says the build was not judged."""
    projects, project = new_project(tmp_path)
    write_job(projects, project, BUILD, evidence=evidence([]))
    write_run(project, BUILD)
    record = build_pipeline(project, projects, live_job_ids=set())
    outcome = record["outcomes"][0]
    assert outcome["state"] == "not_run" and "no check result is recorded" in outcome["detail"]
    assert record["status"] == "incomplete"
    precheck_only = [{"id": "tt_precheck", "label": "Tiny Tapeout precheck", "status": "passed",
                      "required": True, "detail": "ok"}]
    write_job(projects, project, "asic-bbbbbbbbbbbb", minutes=5, evidence=evidence(precheck_only))
    write_run(project, "asic-bbbbbbbbbbbb")
    again = build_pipeline(project, projects, run_id="asic-bbbbbbbbbbbb", live_job_ids=set())
    assert again["outcomes"][0]["state"] == "not_run" and again["status"] == "incomplete"


# --- UI-07: the latest run is the newest run, not the newest build ----------------------------


def test_the_latest_run_is_a_newer_pipeline_run_that_never_built(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    write_job(projects, project, BUILD, minutes=0, evidence=evidence(PASSING))
    write_run(project, BUILD)
    write_job(projects, project, "sim-111111111111", kind="simulation", minutes=29,
              status="failed", error="testbench failed")
    write_manifest(project, "pl-0123456789ab", minutes=30, status="failed", sim="sim-111111111111",
                   error="The simulation did not pass, so the build was not started.")
    latest = build_pipeline(project, projects, live_job_ids=set(), live_pipeline_ids=set())
    assert latest["id"] == "pl-0123456789ab" and latest["source"] == "pipeline"
    assert latest["jobs"] == {"simulation": "sim-111111111111", "build": None}
    assert stage_map(latest)["simulation"]["state"] == "failed" and latest["status"] == "failed"
    runs = list_runs(project, projects, live_job_ids=set(), live_pipeline_ids=set())
    assert runs[0]["id"] == latest["id"]  # the picker's first entry and "Latest run" agree
    # the build stays reachable by its own id
    assert build_pipeline(project, projects, run_id=BUILD)["id"] == BUILD


def test_a_build_newer_than_every_pipeline_run_is_still_the_latest(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    write_manifest(project, "pl-0123456789ab", minutes=1, status="failed")
    write_job(projects, project, BUILD, minutes=10, evidence=evidence(PASSING))
    write_run(project, BUILD)
    assert build_pipeline(project, projects, live_job_ids=set())["id"] == BUILD


def test_a_cancelled_run_never_hides_the_build_before_it(tmp_path: Path) -> None:
    """Neither the cancelled build nor the pipeline run that started it; a running build stays in
    front, also when a newer one was stopped."""
    projects, project = new_project(tmp_path)
    write_job(projects, project, BUILD, minutes=0, evidence=evidence(PASSING))
    write_run(project, BUILD)
    stopped = "asic-ffffffffffff"
    write_job(projects, project, stopped, minutes=30, status="cancelled")
    write_manifest(project, "pl-0123456789ab", minutes=29, status="cancelled", build=stopped)
    write_manifest(project, "pl-1123456789ab", minutes=40, status="cancelled")
    assert build_pipeline(project, projects, live_job_ids=set())["id"] == BUILD
    runs = list_runs(project, projects, live_job_ids=set(), live_pipeline_ids=set())
    assert {run["buildJobId"] for run in runs} >= {BUILD, stopped}  # all of them stay in the list
    going = "asic-eeeeeeeeeeee"
    write_job(projects, project, going, minutes=20, status="running")
    assert build_pipeline(project, projects, live_job_ids={going})["id"] == going


def test_runs_with_differently_spelled_times_sort_by_when_they_happened(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    write_job(projects, project, BUILD, minutes=0, evidence=evidence(PASSING))
    write_run(project, BUILD)
    path = write_manifest(project, "pl-0123456789ab", minutes=0, status="failed")
    data = json.loads(path.read_text(encoding="utf-8"))
    data["createdAt"] = "2026-11-20T12:00:01Z"  # one second after the build, spelled with a Z
    path.write_text(json.dumps(data), encoding="utf-8")
    assert build_pipeline(project, projects, live_job_ids=set())["id"] == "pl-0123456789ab"


# --- R2: stage states while a build runs in the runtime's scratch space -----------------------


def live_build(tmp_path: Path, *, upto: int = 12, status: str = "running"):
    """A build that is in its step ``upto``+1 (cts) with its run directory only in the scratch."""
    projects, project = new_project(tmp_path)
    path = write_job(projects, project, BUILD, status=status, stage="cts", stage_status="idle")
    set_stage_statuses(path, {"lint": "success", "synthesis": "success", "floorplan": "success",
                              "pdn": "success", "placement": "success", "cts": "running"})
    write_run(project, BUILD, upto=upto, broken="openroad-cts", gds=False)
    scratch = tmp_path / "scratch"
    to_scratch(project, BUILD, scratch)
    return projects, project, scratch


def test_a_running_build_shows_the_steps_the_scratch_directory_holds(tmp_path: Path) -> None:
    """The reviewed defect: on the WSL runtime the project has no run directory until the build
    ends, so every stage read 'Waiting - Not started yet' while the header said 'Running'."""
    projects, project, scratch = live_build(tmp_path)
    blind = build_pipeline(project, projects, live_job_ids={BUILD})  # no scratch directory given
    assert stage_map(blind)["synthesis"]["state"] == "unknown"  # never "Waiting" for a stage done
    record = build_pipeline(project, projects, live_job_ids={BUILD}, scratch_root=scratch)
    states = {s["id"]: s["state"] for s in record["stages"]}
    assert record["stepsSource"] == "runtime" and record["status"] == "running"
    assert states["rtl_checks"] == states["synthesis"] == states["floorplan"] == "passed"
    assert states["placement"] == "passed" and states["cts"] == "running"
    assert states["routing"] == states["gds"] == "pending"
    synthesis = stage_map(record)["synthesis"]
    assert synthesis["seconds"] and synthesis["metrics"][0]["key"] == "design__instance__count"
    # The files a live step lists are served by the artifact route under live/ (flow_steps.py).
    paths = [item["path"] for item in synthesis["artifacts"]]
    assert paths and all(path.startswith("live/") for path in paths)
    assert stage_map(record)["cts"]["steps"][-1]["state"] == "running"
    assert record["buildStatus"] == "running"


GOING = "asic-dddddddddddd"  # its own name: the steps of a running build are remembered by it


def early_hold_fault(tmp_path: Path):
    """A build that checks its layout now, after a timing step that found a hold fault."""
    pipeline._EARLY.clear()
    projects, project = new_project(tmp_path)
    path = write_job(projects, project, GOING, status="running", stage="drc_lvs",
                     stage_status="success")
    set_stage_statuses(path, {"drc_lvs": "running", "gds": "idle"})
    after = SLUGS.index("openroad-stapostpnr") + 2
    run = write_run(project, GOING, upto=after, broken=SLUGS[after - 1], gds=False)
    step = next(run.glob("*-openroad-stapostpnr"))
    metrics = {"timing__hold__ws__corner:nom_ff_n40C_1v95": -2.4,
               "timing__hold_vio__count__corner:nom_ff_n40C_1v95": 9}
    (step / "state_out.json").write_text(json.dumps({"metrics": metrics}), encoding="utf-8")
    (step / "COMMANDS").write_text("sta\n", encoding="utf-8")
    scratch = tmp_path / "scratch"
    to_scratch(project, GOING, scratch)
    return projects, project, scratch, path


def test_a_running_build_with_a_hold_fault_is_not_green(tmp_path: Path) -> None:
    """The timing step has ended, so the stage read "Passed" for an hour, until the end of the
    build said that it had failed."""
    projects, project, scratch, _ = early_hold_fault(tmp_path)
    record = build_pipeline(project, projects, live_job_ids={GOING}, scratch_root=scratch)
    timing = stage_map(record)["timing"]
    assert timing["state"] == "failed"
    assert timing["detail"].startswith(
        "Hold timing: 9 paths change too early for the clock (Worst hold slack -2.400 ns")
    assert [check["id"] for check in timing["checks"]] == ["hold"] and timing["hint"]
    assert record["status"] == record["buildStatus"] == "running"  # it goes on
    # Read once: the step has ended and its files do not change.
    live = next(scratch.rglob("*-openroad-stapostpnr/state_out.json"))
    live.write_text("{}", encoding="utf-8")
    again = build_pipeline(project, projects, live_job_ids={GOING}, scratch_root=scratch)
    assert stage_map(again)["timing"]["state"] == "failed"


def test_a_stopped_build_keeps_the_faults_it_had_found(tmp_path: Path) -> None:
    """Its finished steps are in the project. A step that ended is no good result by itself."""
    projects, project, scratch, path = early_hold_fault(tmp_path)
    run = Path(project.root) / ".wafersmith" / "runs" / GOING / "design" / "runs" / GOING
    shutil.move(str(next(scratch.rglob("*-openroad-stapostpnr")).parent), str(run))
    # LibreLane went on after this checker had found something: only its state is not there.
    (next(run.glob("*-checker-trdrc")) / "state_out.json").unlink()
    path.write_text(json.dumps({**json.loads(path.read_text(encoding="utf-8")),
                                "status": "cancelled"}), encoding="utf-8")
    set_stage_statuses(path, {"drc_lvs": "warning"})
    record = build_pipeline(project, projects, live_job_ids=set(), scratch_root=scratch)
    stages = stage_map(record)
    assert stages["timing"]["state"] == "failed"
    assert stages["timing"]["detail"].startswith("Hold timing: 9 paths change too early")
    assert stages["routing"]["state"] == "failed"
    assert "did not finish" in stages["routing"]["detail"]
    assert stages["physical"]["state"] == "cancelled"
    assert record["outcomes"][0]["state"] == "cancelled" and record["status"] == "failed"
    assert json.loads(path.read_text(encoding="utf-8")).get("buildEvidence") is None


@pytest.mark.parametrize("change", [
    {"runOptions": {"toStep": "KLayout.DRC"}}, {"runOptions": {"block": "cpu"}},
    {"experiment": "exp-0123456789"}])
def test_no_early_word_for_blocks_and_partial_runs(tmp_path: Path, change: dict) -> None:
    projects, project, scratch, path = early_hold_fault(tmp_path)
    job = {**json.loads(path.read_text(encoding="utf-8")), **change}
    path.write_text(json.dumps(job), encoding="utf-8")
    live = next(scratch.rglob("*-openroad-stapostpnr")).parent
    assert pipeline.early_findings(job, live) == []
    rows = overview(project, projects, owned=lambda: {GOING}, scratch_root=lambda: scratch)
    assert not [row for row in rows["problems"] if row["id"].startswith("early-")]


def test_the_overview_keeps_the_fault_of_a_build_that_was_stopped(tmp_path: Path) -> None:
    projects, project, scratch, path = early_hold_fault(tmp_path)
    run = Path(project.root) / ".wafersmith" / "runs" / GOING / "design" / "runs" / GOING
    shutil.move(str(next(scratch.rglob("*-openroad-stapostpnr")).parent), str(run))
    job = {**json.loads(path.read_text(encoding="utf-8")), "status": "cancelled"}
    path.write_text(json.dumps(job), encoding="utf-8")

    def rows() -> list[dict]:
        shown = overview(project, projects, owned=set, scratch_root=None)["problems"]
        return [row for row in shown if row["id"].startswith("early-")]

    [row] = rows()
    assert (row["id"], row["severity"], row["scope"]) == (f"early-{GOING}-hold", "error", "current")
    assert row["message"].startswith(
        "Hold timing had failed when this build was stopped: 9 paths change too early")
    assert "goes on" not in row["message"] and row["hint"] and row["step"]
    # With other files it is only a note, and a newer build speaks for itself.
    source = Path(project.root) / project.descriptor["design"]["sources"][0]
    text = source.read_text(encoding="utf-8")
    source.write_text(text + "// repaired\n", encoding="utf-8")
    assert [(row["severity"], row["scope"]) for row in rows()] == [("info", "historical")]
    source.write_text(text, encoding="utf-8")
    newer = write_job(projects, project, "asic-eeeeeeeeeeee", status="succeeded")
    late = {**json.loads(newer.read_text(encoding="utf-8")), "createdAt": "2099-01-01T00:00:00Z",
            "startedAt": "2099-01-01T00:00:00Z", "completedAt": "2099-01-01T01:00:00Z"}
    newer.write_text(json.dumps(late), encoding="utf-8")
    assert rows() == []


def test_the_overview_says_which_build_is_stopping(tmp_path: Path) -> None:
    projects, project, _, _ = early_hold_fault(tmp_path)

    def run(**asked) -> dict:
        return overview(project, projects, owned=lambda: {GOING}, **asked)["runs"][0]

    assert run(stopping=lambda: {GOING})["stopping"] is True
    assert run(stopping=set)["stopping"] is False and run()["stopping"] is False


def test_the_overview_says_an_early_timing_fault(tmp_path: Path) -> None:
    projects, project, scratch, path = early_hold_fault(tmp_path)

    def rows(**asked) -> list[dict]:
        shown = overview(project, projects, **asked)["problems"]
        return [row for row in shown if row["id"].startswith("early-")]

    [row] = rows(owned=lambda: {GOING}, scratch_root=lambda: scratch)
    assert (row["id"], row["severity"], row["job"], row["check"], row["action"]) == (
        f"early-{GOING}-hold", "error", GOING, "hold", "run.steps")
    assert row["message"].startswith("Hold timing has failed already: 9 paths change too early")
    assert row["message"].endswith(" The build goes on with the other checks.") and row["hint"]
    # Nobody executes it, or the folder of the runtime cannot be asked: no word, and no error.
    assert rows(owned=set, scratch_root=lambda: scratch) == [] == rows(owned=lambda: {GOING})

    def broken() -> Path:
        raise OSError("the Linux does not answer")

    assert rows(owned=lambda: {GOING}, scratch_root=broken) == []
    # At its end the build has its own list of checks.
    job = {**json.loads(path.read_text(encoding="utf-8")), "status": "failed",
           "error": "Hold timing failed"}
    path.write_text(json.dumps(job), encoding="utf-8")
    assert rows(owned=set, scratch_root=lambda: scratch) == []


def test_the_scratch_directory_is_asked_for_only_while_a_build_needs_it(tmp_path: Path) -> None:
    projects, project, scratch = live_build(tmp_path)
    asked = []

    def where() -> Path:
        asked.append(1)
        return scratch

    build_pipeline(project, projects, live_job_ids={BUILD}, scratch_root=where)
    assert asked == [1]
    # A finished build with its own copy never looks at the runtime.
    write_job(projects, project, "asic-bbbbbbbbbbbb", minutes=9, evidence=evidence(PASSING))
    write_run(project, "asic-bbbbbbbbbbbb")
    asked.clear()
    shown = build_pipeline(project, projects, run_id="asic-bbbbbbbbbbbb", live_job_ids=set(),
                           scratch_root=where)
    assert asked == [] and shown["stepsSource"] == "project"


def test_a_build_whose_output_is_being_copied_back_is_still_read_from_the_scratch_directory(
        tmp_path: Path) -> None:
    """Seen with the real runtime: the copy into the project takes a few seconds at the end of a
    build and is partial until it ends (the first steps are there, the rest are not), and reading
    that copy made the later stages read 'waiting' for a moment while the flow was finished."""
    projects, project, scratch = live_build(tmp_path, upto=22)
    source = scratch / f"nanomuck-flow-{BUILD}" / "runs" / BUILD
    partial = (Path(project.root) / ".wafersmith" / "runs" / BUILD / "design" / "runs" / BUILD)
    partial.mkdir(parents=True)
    for directory in sorted(source.iterdir())[:3]:
        shutil.copytree(directory, partial / directory.name)
    job_json = Path(project.root) / ".wafersmith" / "runs" / BUILD / "job.json"
    set_stage_statuses(job_json, {"lint": "success", "synthesis": "success", "floorplan": "success",
                                  "pdn": "success", "placement": "success", "cts": "success",
                                  "routing": "success", "sta": "success", "drc_lvs": "success",
                                  "gds": "running"})
    copying = build_pipeline(project, projects, live_job_ids={BUILD}, scratch_root=scratch)
    states = {s["id"]: s["state"] for s in copying["stages"]}
    assert copying["stepsSource"] == "runtime" and copying["status"] == "running"
    assert states["synthesis"] == states["routing"] == states["timing"] == "passed"
    assert states["physical"] == "passed"  # not "waiting": the project copy has not got there yet
    # Once the build is over the project's own (complete) copy is the record.
    shutil.rmtree(partial)
    shutil.copytree(source, partial)
    write_job(projects, project, BUILD, evidence=evidence(PASSING))
    done = build_pipeline(project, projects, live_job_ids=set(), scratch_root=scratch)
    assert done["stepsSource"] == "project"
    assert {s["id"]: s["state"] for s in done["stages"]}["routing"] == "passed"


def test_a_build_the_daemon_lost_reads_its_steps_from_the_scratch_directory(
        tmp_path: Path) -> None:
    projects, project, scratch = live_build(tmp_path)
    record = build_pipeline(project, projects, live_job_ids=set(), scratch_root=scratch)
    states = {s["id"]: s["state"] for s in record["stages"]}
    assert record["buildStatus"] == "interrupted" and record["stepsSource"] == "runtime"
    assert states["synthesis"] == "passed"  # it ran: it is not "not reached"
    assert states["cts"] == "failed" and "interrupted" in stage_map(record)["cts"]["detail"]
    assert states["routing"] == "not_reached"
    assert record["outcomes"][0]["state"] == "failed" and record["status"] == "failed"


def test_a_lost_build_with_nothing_readable_says_unknown_not_not_reached(
        tmp_path: Path) -> None:
    """The reviewed defect: after a daemon stop the scratch copy was never copied back and every
    stage that had run read 'not reached' (and, before that, 'waiting')."""
    projects, project, _ = live_build(tmp_path)
    record = build_pipeline(project, projects, live_job_ids=set(), scratch_root=None)
    states = {s["id"]: s["state"] for s in record["stages"]}
    assert record["stepsSource"] == "none"
    assert states["synthesis"] == states["floorplan"] == states["placement"] == "unknown"
    assert states["cts"] == "unknown"  # it was running when the daemon stopped
    assert states["routing"] == states["gds"] == "not_reached"  # the job never reached them
    assert "not recorded" in stage_map(record)["synthesis"]["detail"]
    assert "passed" not in states.values()  # nothing turns green without a step to show for it
    assert record["status"] == "failed"


def test_a_running_build_whose_scratch_is_unreadable_never_shows_a_stage_as_passed(
        tmp_path: Path) -> None:
    projects, project, _ = live_build(tmp_path)
    record = build_pipeline(project, projects, live_job_ids={BUILD}, scratch_root=None)
    states = {s["id"]: s["state"] for s in record["stages"]}
    assert states["synthesis"] == "unknown" and states["cts"] == "running"
    assert states["routing"] == "pending" and "passed" not in {
        states[key] for key in ("rtl_checks", "synthesis", "floorplan", "placement", "cts")}
    assert "not confirmed" in stage_map(record)["synthesis"]["detail"]


def test_a_librelane_build_that_lost_its_run_directory_is_not_passed_on_the_jobs_word(
        tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    write_job(projects, project, BUILD, evidence=evidence(PASSING))  # no run directory at all
    record = build_pipeline(project, projects, live_job_ids=set())
    states = {s["id"]: s["state"] for s in record["stages"]}
    assert states["synthesis"] == "unknown" and "no longer in the project" in stage_map(
        record)["synthesis"]["detail"]
    assert record["status"] == "review"  # the build checks themselves are recorded and judged


def test_a_failed_librelane_job_without_steps_names_the_stage_it_failed_in(
        tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    path = write_job(projects, project, BUILD, status="failed", stage="lint",
                     error="Unresolved HDL dependencies: ['rtl/missing.sv']")
    set_stage_statuses(path, {"lint": "failed"})
    record = build_pipeline(project, projects, live_job_ids=set())
    lint = stage_map(record)["rtl_checks"]
    assert lint["state"] == "failed" and "Unresolved HDL dependencies" in lint["detail"]
    assert stage_map(record)["synthesis"]["state"] == "not_reached"


def test_the_steps_that_finished_in_the_scratch_directory_are_read_once(tmp_path: Path) -> None:
    projects, project, scratch = live_build(tmp_path)
    run = scratch / f"nanomuck-flow-{BUILD}" / "runs" / BUILD
    first = build_pipeline(project, projects, live_job_ids={BUILD}, scratch_root=scratch)
    before = stage_map(first)["synthesis"]["seconds"]
    assert before
    (run / "03-yosys-synthesis" / "runtime.txt").unlink()  # a read through the WSL file server
    second = build_pipeline(project, projects, live_job_ids={BUILD}, scratch_root=scratch)
    assert stage_map(second)["synthesis"]["seconds"] == before  # remembered, not read again
    # the step that has not finished is always read again
    (run / "12-openroad-cts" / "state_out.json").write_text("{}", encoding="utf-8")
    third = build_pipeline(project, projects, live_job_ids={BUILD}, scratch_root=scratch)
    assert stage_map(third)["cts"]["steps"][-1]["state"] == "completed"


def test_the_pipeline_route_reads_the_scratch_directory_of_a_running_build(
        tmp_path: Path, monkeypatch) -> None:
    from fastapi.testclient import TestClient
    from nanomuckd import app as daemon

    projects, project, scratch = live_build(tmp_path)
    monkeypatch.setattr(daemon, "scratch_root", lambda: scratch)
    monkeypatch.setattr(daemon, "live_job_ids", lambda: {BUILD})
    client = TestClient(daemon.app, base_url="http://127.0.0.1:8765")
    response = client.get("/api/v1/pipelines/latest",
                          params={"descriptorPath": project.descriptorPath})
    assert response.status_code == 200, response.text
    record = response.json()
    assert record["stepsSource"] == "runtime" and record["status"] == "running"
    assert {s["id"]: s["state"] for s in record["stages"]}["synthesis"] == "passed"


def test_the_scratch_folder_is_found_through_the_runtime_wrapper_the_app_really_uses(
        monkeypatch) -> None:
    """Found with the real runtime: the app's runtime is a SuiteRuntime around the WslRuntime, so
    asking it for the distribution found none and scratch_root() answered None on every Windows PC.
    No running build was ever read from the scratch space, and the unit tests above, which hand the
    route a ready-made folder, could not see it."""
    from nanomuckd import app as daemon
    from nanomuckd.models import RuntimeStatus
    from nanomuckd.runtime.suite import SuiteRuntime

    def wsl(distribution: str | None, kind: str = "wsl", state: str = "available"):
        return SimpleNamespace(distribution=distribution,
                               status=lambda: RuntimeStatus(type=kind, status=state, detail="x"))

    monkeypatch.setattr(daemon, "runtime", SuiteRuntime(wsl("NanoMuck")))
    assert daemon.scratch_root() == Path("//wsl.localhost/NanoMuck/tmp")
    monkeypatch.setattr(daemon, "runtime", SuiteRuntime(SuiteRuntime(wsl("Nested"))))
    assert daemon.scratch_root() == Path("//wsl.localhost/Nested/tmp")
    monkeypatch.setattr(daemon, "runtime", wsl("Plain"))  # an unwrapped WslRuntime, as before
    assert daemon.scratch_root() == Path("//wsl.localhost/Plain/tmp")
    monkeypatch.setattr(daemon, "runtime", SuiteRuntime(wsl(None)))  # no distribution to name
    assert daemon.scratch_root() is None
    monkeypatch.setattr(daemon, "runtime", SuiteRuntime(wsl("X", state="not_configured")))
    assert daemon.scratch_root() is None
    monkeypatch.setattr(daemon, "runtime", SuiteRuntime(wsl(None, kind="linux")))
    assert daemon.scratch_root() == Path("/tmp")


# --- R7: the record index ---------------------------------------------------------------------


def test_a_saved_record_is_parsed_once_and_again_only_when_its_file_changes(
        tmp_path: Path) -> None:
    job_records.clear()
    projects, project = new_project(tmp_path)
    path = write_job(projects, project, BUILD, evidence=evidence(PASSING))
    age(path)
    first = job_records.read_record(path)
    assert first is not None and first["id"] == BUILD and "logs" not in first
    assert job_records.read_record(path) is first
    assert job_records.counters() == {"hits": 1, "parses": 1}
    data = json.loads(path.read_text(encoding="utf-8"))
    data["status"] = "failed"
    path.write_text(json.dumps(data), encoding="utf-8")
    age(path, 30)
    changed = job_records.read_record(path)
    assert changed is not first and changed["status"] == "failed"
    assert job_records.counters()["parses"] == 2


def test_a_record_written_a_moment_ago_is_never_remembered(tmp_path: Path) -> None:
    """A running build saves its record at every stage change, and a coarse file clock can give
    two saves of the same size the same stamp: a fresh file is read afresh each time."""
    job_records.clear()
    projects, project = new_project(tmp_path)
    path = write_job(projects, project, BUILD, status="running")
    for _ in range(3):
        assert job_records.read_record(path)["status"] == "running"
    assert job_records.counters() == {"hits": 0, "parses": 3}
    data = json.loads(path.read_text(encoding="utf-8"))
    data["status"] = "succeeded"  # same instant, different content
    path.write_text(json.dumps(data), encoding="utf-8")
    assert job_records.read_record(path)["status"] == "succeeded"


def test_polling_a_long_history_parses_nothing_that_did_not_change(tmp_path: Path) -> None:
    job_records.clear()
    projects, project = new_project(tmp_path)
    for index in range(12):
        job_id = f"asic-{index:012x}"
        path = write_job(projects, project, job_id, minutes=index, evidence=evidence(PASSING))
        data = json.loads(path.read_text(encoding="utf-8"))
        data["logs"] = [f"line {number}" for number in range(300)]
        path.write_text(json.dumps(data), encoding="utf-8")
        age(path)
    write_run(project, "asic-00000000000b")
    build_pipeline(project, projects, live_job_ids=set())
    parsed = job_records.counters()["parses"]
    assert parsed >= 12
    for _ in range(5):  # five polls of the panel: the record and the run list
        build_pipeline(project, projects, live_job_ids=set())
        list_runs(project, projects, live_job_ids=set())
    assert job_records.counters()["parses"] == parsed
    assert job_records.counters()["hits"] >= 5 * 12


def test_records_that_are_not_objects_or_are_too_large_are_not_read(tmp_path: Path) -> None:
    job_records.clear()
    (tmp_path / "list.json").write_text("[1, 2]", encoding="utf-8")
    (tmp_path / "broken.json").write_text("{nope", encoding="utf-8")
    (tmp_path / "big.json").write_text(json.dumps({"id": "x", "pad": "y" * 5000}),
                                       encoding="utf-8")
    assert job_records.read_record(tmp_path / "list.json") is None
    assert job_records.read_record(tmp_path / "broken.json") is None
    assert job_records.read_record(tmp_path / "missing.json") is None
    assert job_records.read_record(tmp_path / "big.json", max_bytes=1000) is None
    assert job_records.read_record(tmp_path / "big.json")["id"] == "x"


# --- R8: listing jobs while another thread registers one --------------------------------------


def make_flow_manager(projects) -> FlowJobManager:
    return FlowJobManager(SimpleNamespace(), EventHub(), projects, [("lint", "Lint")])


def a_job(index: int, status: str = "succeeded") -> Job:
    return Job(id=f"asic-{index:012x}", kind="asic_flow", projectRoot="C:/x", projectName="p",
               status=status)


def test_listing_jobs_survives_a_job_being_registered_during_the_copy(
        tmp_path: Path, monkeypatch) -> None:
    """The reviewed defect: GET /pipelines runs in a threadpool thread and listed the jobs by
    iterating the dictionary the event loop thread adds to at the start of a build ('dictionary
    changed size during iteration', HTTP 500). The registration is made to happen in the middle of
    the copy here, which is the moment the old code failed."""
    manager = make_flow_manager(SimpleNamespace())
    for index in range(5):
        manager._jobs[a_job(index).id] = a_job(index)  # noqa: SLF001
    original = Job.model_copy
    added = []

    def copy_and_register(self, *args, **kwargs):
        if not added:
            added.append(1)
            late = a_job(99, "running")
            manager._jobs[late.id] = late  # noqa: SLF001
        return original(self, *args, **kwargs)

    monkeypatch.setattr(Job, "model_copy", copy_and_register)
    listed = manager.list()
    assert len(listed) == 5  # the snapshot taken before the registration
    assert manager.active_ids() == {"asic-000000000063"}
    assert [job.id for job in manager.list()][0] == "asic-000000000063"  # newest first


def test_live_job_ids_reads_every_manager_without_copying_a_job(monkeypatch) -> None:
    from nanomuckd.jobs import JobManager

    flow = make_flow_manager(SimpleNamespace())
    other = JobManager(SimpleNamespace(), EventHub(), SimpleNamespace())
    flow._jobs["asic-000000000001"] = a_job(1, "running")  # noqa: SLF001
    flow._jobs["asic-000000000002"] = a_job(2)  # noqa: SLF001
    other._jobs["sim-1"] = Job(id="sim-1", kind="simulation", projectRoot="C:/x",  # noqa: SLF001
                               projectName="p", status="queued")

    def forbidden(self, *args, **kwargs):
        raise AssertionError("a job was copied to read its status")

    monkeypatch.setattr(Job, "model_copy", forbidden)
    assert active_job_ids((flow, other)) == {"asic-000000000001", "sim-1"}
    assert flow.active_ids() == {"asic-000000000001"}


def test_hammering_the_job_lists_from_a_thread_while_jobs_are_added_never_fails() -> None:
    manager = make_flow_manager(SimpleNamespace())
    for index in range(40):
        job = a_job(index)
        job.logs = ["x" * 60] * 400
        manager._jobs[job.id] = job  # noqa: SLF001
    errors: list[str] = []
    stop = threading.Event()

    def poll() -> None:
        while not stop.is_set():
            try:
                manager.list()
                manager.active_ids()
                manager.active()
            except Exception as error:  # noqa: BLE001
                errors.append(repr(error))

    poller = threading.Thread(target=poll)
    poller.start()
    try:
        for index in range(1000, 1300):
            manager._jobs[a_job(index).id] = a_job(index)  # noqa: SLF001
            time.sleep(0.0005)
    finally:
        stop.set()
        poller.join()
    assert errors == []


# --- the run manager: R5, R3 / UI-04, R9 --------------------------------------------------------


class Sims:
    """The simulation job manager of a pipeline, with the time a real one needs to create a job."""

    def __init__(self, projects, create_delay: float = 0.0, run_time: float = 0.05) -> None:
        self.adapter = SimpleNamespace(probe=self._probe)
        self.projects, self.create_delay, self.run_time = projects, create_delay, run_time
        self.created, self.cancelled = 0, []
        self._events: dict[str, asyncio.Event] = {}

    async def _probe(self):
        await asyncio.sleep(0.01)
        return SimpleNamespace(available=True, detail="")

    async def create_simulation(self, project, **_):
        await asyncio.sleep(self.create_delay)
        self.created += 1
        job_id = f"sim-{self.created:012d}"
        write_job(self.projects, project, job_id, kind="simulation", minutes=self.created)
        self._events[job_id] = asyncio.Event()
        return SimpleNamespace(id=job_id)

    async def wait(self, job_id):
        try:
            await asyncio.wait_for(self._events[job_id].wait(), timeout=self.run_time)
            return SimpleNamespace(id=job_id, status="cancelled", error="Cancelled by user")
        except TimeoutError:
            return SimpleNamespace(id=job_id, status="succeeded", error=None,
                                   model_dump=lambda mode: {"id": job_id, "kind": "simulation"})

    async def cancel(self, job_id):
        self.cancelled.append(job_id)
        self._events[job_id].set()


class Builds:
    """The build job manager: a build that runs ``run_time`` seconds unless it is cancelled."""

    def __init__(self, projects, create_delay: float = 0.0, run_time: float = 0.3,
                 final: str | None = None) -> None:
        self.projects, self.create_delay, self.run_time, self.final = (
            projects, create_delay, run_time, final)
        self.created, self.cancelled = 0, []
        self._events: dict[str, asyncio.Event] = {}

    async def create(self, project, *, options=None, **_):
        await asyncio.sleep(self.create_delay)
        self.created += 1
        job_id = f"asic-{self.created:012d}"
        write_job(self.projects, project, job_id, minutes=10 + self.created,
                  evidence=evidence(PASSING))
        write_run(project, job_id)
        self._events[job_id] = asyncio.Event()
        return SimpleNamespace(id=job_id)

    async def wait(self, job_id):
        try:
            await asyncio.wait_for(self._events[job_id].wait(), timeout=self.run_time)
            return SimpleNamespace(id=job_id, status="cancelled", error="Cancelled by user")
        except TimeoutError:
            return SimpleNamespace(id=job_id, status=self.final or "succeeded", error=None)

    async def cancel(self, job_id):
        self.cancelled.append(job_id)
        self._events[job_id].set()


def flow_probe(available: bool = True, tool: bool = True, delay: float = 0.02):
    async def probe(pdk, scl):
        await asyncio.sleep(delay)  # the real probe takes about a second
        return SimpleNamespace(available=available, toolAvailable=tool,
                               detail="probe says: " + ("ready" if available else "no PDK"))

    return probe


def manager_for(projects, sims, builds, probe=None) -> PipelineManager:
    flows = SimpleNamespace(get=lambda _id: SimpleNamespace(probe=probe or flow_probe()))
    return PipelineManager(projects, EventHub(), sims, {"librelane": builds}, flows)


async def test_two_requests_for_one_project_start_one_run(tmp_path: Path) -> None:
    """The reviewed defect: the 'a run is already active' check looked only at runs that already
    had a task, so a second request that arrived while the first was still probing the tools
    started its own simulation and build."""
    projects, project = new_project(tmp_path)
    sims, builds = Sims(projects), Builds(projects, run_time=0.05)
    manager = manager_for(projects, sims, builds)
    results = await asyncio.gather(manager.start(project), manager.start(project),
                                   return_exceptions=True)
    started = [item for item in results if isinstance(item, dict)]
    refused = [item for item in results if isinstance(item, PipelineBusy)]
    assert len(started) == 1 and len(refused) == 1, results
    await manager.wait(started[0]["id"])
    assert sims.created == 1 and builds.created == 1
    assert len(list((Path(project.root) / ".wafersmith" / "pipelines").glob("pl-*"))) == 1


async def test_a_run_being_admitted_already_counts_as_live_and_is_not_called_interrupted(
        tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    manager = manager_for(projects, Sims(projects), Builds(projects),
                          probe=flow_probe(delay=0.2))
    starting = asyncio.create_task(manager.start(project))
    await asyncio.sleep(0.05)
    assert manager.active_for(project.root) and len(manager.live_ids()) == 1
    with pytest.raises(PipelineBusy):
        await manager.start(project)
    started = await starting
    assert started["id"] in manager.live_ids()
    await manager.wait(started["id"])
    assert not manager.active_for(project.root) and manager.live_ids() == set()
    # the project is free again
    again = await manager.start(project)
    await manager.wait(again["id"])


async def test_a_start_that_fails_releases_the_project(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    manager = manager_for(projects, Sims(projects), Builds(projects),
                          probe=flow_probe(available=False, tool=False))
    with pytest.raises(FlowFailed, match="probe says: no PDK"):
        await manager.start(project)
    assert not manager.active_for(project.root) and manager.live_ids() == set()
    assert manager.history(project) == []
    manager.flows = SimpleNamespace(get=lambda _id: SimpleNamespace(probe=flow_probe()))
    await manager.wait((await manager.start(project))["id"])  # not stuck "busy"


async def test_a_request_that_is_cancelled_while_starting_releases_the_project(
        tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    manager = manager_for(projects, Sims(projects), Builds(projects),
                          probe=flow_probe(delay=5))
    starting = asyncio.create_task(manager.start(project))
    await asyncio.sleep(0.05)
    starting.cancel()
    with pytest.raises(asyncio.CancelledError):
        await starting
    assert not manager.active_for(project.root)


async def test_a_missing_pdk_is_refused_before_anything_runs(tmp_path: Path) -> None:
    """The reviewed defect: only the tool was checked at the start, so a project whose PDK is not
    installed simulated for minutes and failed afterwards, while the single-stage route said so at
    once (409)."""
    projects, project = new_project(tmp_path)
    sims = Sims(projects)
    manager = manager_for(projects, sims, Builds(projects),
                          probe=flow_probe(available=False, tool=True))
    with pytest.raises(FlowFailed, match="no PDK") as refused:
        await manager.start(project)
    assert refused.value.category == "pdk"
    assert sims.created == 0 and not (Path(project.root) / ".wafersmith").exists()
    missing_tool = manager_for(projects, sims, Builds(projects),
                               probe=flow_probe(available=False, tool=False))
    with pytest.raises(FlowFailed) as no_tool:
        await missing_tool.start(project)
    assert no_tool.value.category == "missing_dependency"


async def test_a_status_without_the_pdk_field_is_judged_by_the_tool_alone(
        tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)

    async def probe(pdk, scl):
        return SimpleNamespace(toolAvailable=True, detail="")

    manager = manager_for(projects, Sims(projects), Builds(projects), probe=probe)
    await manager.wait((await manager.start(project))["id"])


async def test_cancel_while_the_simulation_is_being_created_stops_it(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    sims, builds = Sims(projects, create_delay=0.3, run_time=2), Builds(projects)
    manager = manager_for(projects, sims, builds)
    manifest = await manager.start(project)
    await asyncio.sleep(0.1)  # the job does not exist yet: nothing for cancel() to stop
    assert manager._manifests[manifest["id"]]["simulationJobId"] is None  # noqa: SLF001
    await manager.cancel(manifest["id"])
    started = time.monotonic()
    done = await manager.wait(manifest["id"])
    assert time.monotonic() - started < 1.5  # not the simulation's 2 s
    assert sims.cancelled == ["sim-000000000001"]
    assert done["status"] == "cancelled" and builds.created == 0


async def test_cancel_while_the_build_is_being_created_stops_it(tmp_path: Path) -> None:
    """The reviewed defect: a Cancel pressed while the build job was being created was lost; the
    build ran to its end and the manifest said 'cancelled' for a build that had succeeded."""
    projects, project = new_project(tmp_path)
    sims, builds = Sims(projects), Builds(projects, create_delay=0.3, run_time=5)
    manager = manager_for(projects, sims, builds)
    manifest = await manager.start(project, simulate=False)
    await asyncio.sleep(0.1)
    await manager.cancel(manifest["id"])
    started = time.monotonic()
    done = await manager.wait(manifest["id"])
    assert time.monotonic() - started < 2  # not the build's 5 s
    assert builds.cancelled == ["asic-000000000001"]
    assert done["status"] == "cancelled" and done["asicJobId"] == "asic-000000000001"
    saved = json.loads((Path(project.root) / ".wafersmith" / "pipelines" / manifest["id"]
                        / "pipeline.json").read_text(encoding="utf-8"))
    assert saved["status"] == "cancelled" and saved["phase"] == "done"


async def test_a_cancel_after_the_build_finished_does_not_rewrite_what_happened(
        tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    builds = Builds(projects, run_time=0.1)

    async def late_cancel(job_id):  # the build ignores it: it was already past its last step
        builds.cancelled.append(job_id)

    builds.cancel = late_cancel
    manager = manager_for(projects, Sims(projects), builds)
    manifest = await manager.start(project, simulate=False)
    await asyncio.sleep(0.05)
    await manager.cancel(manifest["id"])
    done = await manager.wait(manifest["id"])
    assert builds.cancelled and done["status"] == "succeeded" and done["error"] is None
    # What happened is kept, and so is the fact that Cancel was pressed and not obeyed: the panel
    # says so instead of leaving the user to wonder why the run they cancelled succeeded.
    assert done["cancelRequested"] is True
    saved = read_manifest(Path(project.root), manifest["id"])
    assert saved["status"] == "succeeded" and saved["cancelRequested"] is True
    shown = build_pipeline(project, projects, run_id=manifest["id"], live_job_ids=set(),
                           live_pipeline_ids=set())
    assert shown["manifest"]["cancelRequested"] is True


async def test_a_run_nobody_cancelled_carries_no_cancel_flag(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    manager = manager_for(projects, Sims(projects), Builds(projects, run_time=0.05))
    done = await manager.wait((await manager.start(project))["id"])
    assert done["status"] == "succeeded" and "cancelRequested" not in done
    assert "cancelRequested" not in read_manifest(Path(project.root), done["id"])


async def test_cancel_with_the_real_job_managers_stops_a_build_that_was_still_being_created(
        tmp_path: Path) -> None:
    """The same defect with the real FlowJobManager (fake flow adapter): before the fix the build
    ran its whole three seconds after the cancel."""
    projects, project = new_project(tmp_path)

    class SlowFlow:
        id = "librelane"
        name = "fake"
        ran_for = None

        async def probe(self, pdk, scl):
            await asyncio.sleep(0.4)  # the real probe takes about a second
            return FlowAdapterStatus(id="librelane", name="fake", available=True,
                                     toolAvailable=True, pdkAvailable=True, version="LibreLane",
                                     detail="", pdk=pdk, scl=scl, pdkRoot="/x")

        async def run(self, job, project, cancel, on_stage, on_log):
            loop = asyncio.get_running_loop()
            started = loop.time()
            await on_stage("lint", "start")
            try:
                await asyncio.wait_for(cancel.wait(), timeout=3.0)
            except TimeoutError:
                pass
            SlowFlow.ran_for = loop.time() - started

    flow = SlowFlow()
    events = EventHub()
    flow_jobs = FlowJobManager(flow, events, projects, CLASSIC_STAGES)
    flows = SimpleNamespace(get=lambda _id: flow)
    manager = PipelineManager(projects, events, SimpleNamespace(adapter=None),
                              {"librelane": flow_jobs}, flows)
    manifest = await manager.start(project, simulate=False)
    await asyncio.sleep(0.15)  # the build job is still in its probe
    await manager.cancel(manifest["id"])
    done = await asyncio.wait_for(manager.wait(manifest["id"]), timeout=10)
    job = flow_jobs.get(done["asicJobId"])
    assert done["status"] == "cancelled"
    assert job.status == "cancelled" and SlowFlow.ran_for < 2.0


async def test_the_manifest_is_never_written_outside_the_project(tmp_path: Path) -> None:
    (tmp_path / "project").mkdir()
    projects, project = new_project(tmp_path / "project")
    outside = tmp_path / "elsewhere"
    outside.mkdir()
    link = Path(project.root) / ".wafersmith"
    link.mkdir()
    if not make_directory_link(link / "pipelines", outside):
        pytest.skip("this account cannot create directory links")
    manager = manager_for(projects, Sims(projects), Builds(projects))
    with pytest.raises(ProjectError, match="escapes the project"):
        await manager.start(project)
    assert list(outside.iterdir()) == []
    assert not manager.active_for(project.root)


async def test_the_environment_record_of_a_run_is_never_written_outside_the_project(
        tmp_path: Path) -> None:
    """The toolchain resolver writes environment.json into the folder it is given: the run manager
    resolves that folder through the project first, so a link cannot redirect the write."""
    (tmp_path / "project").mkdir()
    projects, project = new_project(tmp_path / "project")
    outside = tmp_path / "elsewhere"
    outside.mkdir()
    link = Path(project.root) / ".wafersmith"
    link.mkdir()
    if not make_directory_link(link / "pipelines", outside):
        pytest.skip("this account cannot create directory links")
    asked: list[Path] = []

    async def resolve(project, **options):
        return {"state": "unpinned", "summary": "unpinned: default bundle X"}

    async def record(directory: Path, environment):
        asked.append(directory)
        directory.mkdir(parents=True, exist_ok=True)
        (directory / "environment.json").write_text("{}", encoding="utf-8")
        return {"file": "environment.json"}

    manager = manager_for(projects, Sims(projects), Builds(projects))
    manager.environment = SimpleNamespace(resolve=resolve, record=record)
    with pytest.raises(ProjectError, match="escapes the project"):
        await manager.start(project)
    assert asked == [] and list(outside.iterdir()) == []  # the resolver was never given the link
    assert not manager.active_for(project.root)


def make_directory_link(link: Path, target: Path) -> bool:
    """A directory link (a symbolic link, or a junction on Windows, which needs no privilege)."""
    try:
        os.symlink(target, link, target_is_directory=True)
        return True
    except (OSError, NotImplementedError):
        pass
    if os.name == "nt":
        done = subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(target)],
                              capture_output=True, check=False)
        return done.returncode == 0 and link.exists()
    return False


# --- the project folder is not trusted -------------------------------------------------------


def test_an_odd_manifest_cannot_break_the_pipeline_routes(tmp_path: Path) -> None:
    """A manifest is a file of the project. One whose createdAt is a number, whose job id is a
    list, or that carries megabytes of padding made every route answer 500 or echo the padding."""
    projects, project = new_project(tmp_path)
    write_job(projects, project, BUILD, evidence=evidence(PASSING))
    write_run(project, BUILD)
    write_manifest(project, "pl-aaaaaaaaaaaa", minutes=1, status="failed").write_text(
        json.dumps({"id": "pl-aaaaaaaaaaaa", "createdAt": 5}), encoding="utf-8")
    write_manifest(project, "pl-bbbbbbbbbbbb", minutes=2, status="failed", build=["x"])
    padded = write_manifest(project, "pl-cccccccccccc", minutes=3, status="failed",
                            pad="p" * 600_000)
    huge = write_manifest(project, "pl-dddddddddddd", minutes=4, status="failed")
    huge.write_text("{" + '"a":1,' * 100_000 + '"id":"pl-dddddddddddd"}', encoding="utf-8")
    write_manifest(project, "pl-eeeeeeeeeeee", minutes=5, status="whatever")
    write_manifest(project, "pl-ffffffffffff", minutes=6, status="failed",
                   error="x" * 5000, options={"simulate": "yes", "toStep": 7})
    seen = {item["id"]: item for item in manifests(Path(project.root))}
    assert "pl-aaaaaaaaaaaa" not in seen and "pl-eeeeeeeeeeee" not in seen  # not manifests
    assert "pl-cccccccccccc" not in seen and "pl-dddddddddddd" not in seen  # too large
    assert seen["pl-bbbbbbbbbbbb"]["asicJobId"] is None  # a list is not a job id
    odd = seen["pl-ffffffffffff"]
    assert len(odd["error"]) == 2000 and odd["options"] == {"simulate": False, "toStep": None}
    assert padded.stat().st_size > 500_000 and "pad" not in odd
    # every route still answers
    assert build_pipeline(project, projects, live_job_ids=set())["id"] == "pl-ffffffffffff"
    assert {run["id"] for run in list_runs(project, projects)} >= {BUILD, "pl-ffffffffffff"}


@pytest.mark.parametrize("strange", [
    "Reset", {"name": "Reset", "jobId": None}, [], [["Reset", None]], [{"name": "Reset"}],
    [{"name": 7, "jobId": None}], [{"name": "", "jobId": None}],
    [{"name": "x" * 61, "jobId": None}], [{"name": "Reset", "jobId": 7}],
    [{"name": "Reset", "jobId": "../../elsewhere"}],
    [{"name": "Reset", "jobId": None}, None], [{"name": "Reset", "jobId": None}] * 65])
def test_a_record_with_strange_tests_is_read_without_them(tmp_path: Path, strange) -> None:
    projects, project = new_project(tmp_path)
    write_manifest(project, "pl-aaaaaaaaaaaa", minutes=1, status="failed", tests=strange)
    [seen] = manifests(Path(project.root))
    assert "tests" not in seen and seen["status"] == "failed"
    assert build_pipeline(project, projects, live_job_ids=set())["id"] == "pl-aaaaaaaaaaaa"
    several = project.model_copy(update={"descriptor": {**project.descriptor, "simulation": {
        **project.descriptor["simulation"], "moreTests": [{"name": "Reset", "top": "reset_tb"}]}}})
    stage = next(one for one in build_pipeline(several, projects, live_job_ids=set())["stages"]
                 if one["id"] == "simulation")
    assert [test["jobId"] for test in stage["tests"]] == [None, None]


def test_only_the_name_and_the_run_of_a_test_are_read(tmp_path: Path) -> None:
    _projects, project = new_project(tmp_path)
    write_manifest(project, "pl-aaaaaaaaaaaa", minutes=1, status="failed", tests=[
        {"name": "Reset", "jobId": "sim-1", "pad": "p" * 5000}, {"name": "x" * 60, "jobId": None}])
    assert manifests(Path(project.root))[0]["tests"] == [
        {"name": "Reset", "jobId": "sim-1"}, {"name": "x" * 60, "jobId": None}]


def test_a_manifest_of_another_folder_or_another_name_is_not_this_projects(
        tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    path = write_manifest(project, "pl-0123456789ab", minutes=1)
    data = json.loads(path.read_text(encoding="utf-8"))
    data["projectRoot"] = "D:/somebody-elses-machine/project"
    path.write_text(json.dumps(data), encoding="utf-8")
    assert manifests(Path(project.root)) == []
    assert read_manifest(Path(project.root), "pl-0123456789ab") is None
    with pytest.raises(PipelineError, match="No pipeline run"):
        build_pipeline(project, projects, run_id="pl-0123456789ab")
    data["projectRoot"] = project.root
    data["id"] = "pl-ffffffffffff"  # does not match its own folder
    path.write_text(json.dumps(data), encoding="utf-8")
    assert manifests(Path(project.root)) == []
    assert read_manifest(Path(project.root), "pl-0123456789ab") is None


def test_the_outcome_a_user_reports_is_never_written_outside_the_project(
        tmp_path: Path) -> None:
    (tmp_path / "project").mkdir()
    projects, project = new_project(tmp_path / "project")
    write_job(projects, project, BUILD, evidence=evidence(PASSING))
    write_run(project, BUILD)
    outside = tmp_path / "elsewhere"
    outside.mkdir()
    base = Path(project.root) / ".wafersmith"
    base.mkdir(exist_ok=True)
    if not make_directory_link(base / "acceptance", outside):
        pytest.skip("this account cannot create directory links")
    with pytest.raises(ProjectError, match="escapes the project"):
        record_external_outcome(project, projects, BUILD, "accepted", "ref", "notes")
    assert list(outside.iterdir()) == []
    # and what a link leads to is not read back as the user's decision either
    (outside / f"{BUILD}.json").write_text(json.dumps({"status": "accepted"}), encoding="utf-8")
    assert build_pipeline(project, projects, live_job_ids=set())["outcomes"][2][
        "state"] == "not_established"


def test_the_steps_of_an_ioplacement_and_the_macro_antenna_check_belong_to_the_floorplan() -> None:
    from nanomuckd.pipeline import step_stages

    slugs = ["verilator-lint", "yosys-synthesis", "openroad-floorplan",
             "odb-checkmacroantennaproperties", "openroad-tapendcapinsertion",
             "openroad-globalplacementskipio", "openroad-ioplacement", "odb-customioplacement",
             "odb-applydeftemplate", "openroad-globalplacement", "openroad-detailedplacement",
             "openroad-cts", "openroad-globalrouting", "openroad-checkantennas"]
    stages = dict(zip(slugs, step_stages(slugs), strict=True))
    assert stages["odb-checkmacroantennaproperties"] == "floorplan"  # not routing
    assert stages["openroad-ioplacement"] == stages["odb-customioplacement"] == "floorplan"
    assert stages["odb-applydeftemplate"] == "floorplan"
    assert stages["openroad-globalplacementskipio"] == "placement"
    assert stages["openroad-globalplacement"] == stages["openroad-detailedplacement"] == (
        "placement")
    assert stages["openroad-globalrouting"] == stages["openroad-checkantennas"] == "routing"
