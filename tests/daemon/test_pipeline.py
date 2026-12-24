"""The RTL-to-GDSII pipeline record and its run manager (no EDA tools: run directories are
written the way LibreLane 3.0.14 leaves them, with the step names and messages of real runs)."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from nanomuckd.events import EventHub
from nanomuckd.jobs import FlowJobManager
from nanomuckd.models import FlowAdapterStatus, ProjectInfo
from nanomuckd.pipeline import (
    STAGE_IDS,
    PipelineError,
    _stage_metrics,
    build_pipeline,
    list_runs,
    record_external_outcome,
    step_stages,
)
from nanomuckd.pipeline_runs import PipelineBusy, PipelineManager
from nanomuckd.projects import ProjectService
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


def test_constraints_that_the_target_brings_are_no_open_point(tmp_path: Path) -> None:
    """A whole chip for wafer.space has no constraints file of its own: the template brings one, and
    the build found it complete. The window still said that generic assumptions were used."""
    projects, project = new_project(tmp_path)
    complete = {"id": "constraints", "label": "Timing constraints", "status": "passed",
                "required": True, "detail": "SDC chip_top.sdc: complete for every digital path."}
    checks = [c for c in PASSING if c["id"] != "constraints"]
    write_job(projects, project, "asic-aaaaaaaaaaaa", evidence=evidence([*checks, complete]))
    write_run(project, "asic-aaaaaaaaaaaa")
    record = build_pipeline(project, projects)
    inputs = next(stage for stage in record["stages"] if stage["id"] == "inputs")
    assert inputs["state"] == "passed" and "chip_top.sdc" in inputs["detail"]


def test_the_top_cell_is_the_one_of_the_final_layout(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    write_job(projects, project, "asic-aaaaaaaaaaaa", evidence=evidence(PASSING))
    write_run(project, "asic-aaaaaaaaaaaa")
    folder = Path(project.root) / ".wafersmith/runs/asic-aaaaaaaaaaaa/design/runs"
    (layout,) = (folder / "asic-aaaaaaaaaaaa/final/gds").glob("*.gds")
    layout.rename(layout.with_name("chip_top.gds"))
    assert build_pipeline(project, projects)["gds"]["top"] == "chip_top"


def test_every_step_lands_in_the_stage_that_judges_it() -> None:
    stages = dict(zip(SLUGS, step_stages(SLUGS), strict=True))
    assert stages["verilator-lint"] == "lint" and stages["yosys-synthesis"] == "synthesis"
    assert stages["openroad-floorplan"] == "floorplan" and stages["openroad-cts"] == "cts"
    assert stages["openroad-detailedrouting"] == "routing"
    assert stages["openroad-stapostpnr"] == "sta" and stages["magic-drc"] == "drc_lvs"
    # Checkers belong to the stage whose result they read (they are not "physical checks").
    assert stages["checker-setupviolations"] == "sta"
    assert stages["checker-powergridviolations"] == "pdn"
    assert stages["openroad-checksdcfiles"] == "floorplan"
    assert stages["misc-reportmanufacturability"] == "gds"


def test_an_accepted_build_lists_every_stage_artifact_and_three_separate_outcomes(
        tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    write_job(projects, project, "asic-aaaaaaaaaaaa", evidence=evidence(PASSING))
    write_run(project, "asic-aaaaaaaaaaaa")
    record = build_pipeline(project, projects)
    assert record["id"] == "asic-aaaaaaaaaaaa" and record["source"] == "build"
    assert [s["id"] for s in record["stages"]] == list(STAGE_IDS)
    states = {s["id"]: s["state"] for s in record["stages"]}
    assert states["simulation"] == "not_run"  # never simulated: not hidden, not green
    assert states["inputs"] == "review"  # constraints are the generic ones
    assert all(states[s] == "passed" for s in
               ("rtl_checks", "synthesis", "floorplan", "placement", "cts", "routing",
                "timing", "physical", "gds"))
    assert states["synthesis"] == "passed"
    stages = stage_map(record)
    assert stages["timing"]["steps"][-1]["name"] == "checker setupviolations"
    assert stages["synthesis"]["metrics"][0] == {
        "key": "design__instance__count", "label": "Cells", "value": 30, "unit": ""}
    # Artifacts are attributed to the stage of the step that wrote them, and the final layout
    # files (with checksums) belong to the gds stage.
    assert any(a["role"] == "report" and a["step"] == "yosys-synthesis"
               for a in stages["synthesis"]["artifacts"])
    gds_artifacts = {a["name"]: a for a in stages["gds"]["artifacts"] if a["role"] == "gds"}
    assert gds_artifacts["counter.gds"]["sha256"] and record["gds"]["name"] == "counter.gds"
    assert record["gds"]["sha256"] == gds_artifacts["counter.gds"]["sha256"]
    # Three distinct outcomes.
    outcomes = {o["id"]: o for o in record["outcomes"]}
    assert [o["id"] for o in record["outcomes"]] == ["build", "target", "external"]
    assert outcomes["build"]["state"] == "review" and outcomes["build"]["counts"]["review"] == 1
    assert outcomes["target"]["state"] == "not_applicable"
    assert outcomes["external"]["state"] == "not_established"
    assert record["tools"]["yosys"] == "Yosys 0.62" and "open_pdks" in record["tools"]["pdk"]
    assert record["technology"]["title"] == "SkyWater SKY130" and record["status"] == "review"


def test_a_failed_checker_names_the_step_quotes_librelane_and_offers_the_fix(
        tmp_path: Path) -> None:
    """The real 1 ns Counter run: LibreLane exits 2 after Checker.SetupViolations raised; the
    flow still ran its later steps. No build evidence exists for such a run."""
    projects, project = new_project(tmp_path)
    write_job(projects, project, "asic-bbbbbbbbbbbb", status="failed", stage="gds",
              error="LibreLane exited with code 2")
    log = ("Running 'Checker.SetupViolations' at 'runs/asic-bbbbbbbbbbbb/21-checker-"
           "setupviolations'…\nSetup violations found in the following corners:\n"
           "* max_ss_100C_1v60\n* nom_ss_100C_1v60\n"
           "Running 'Misc.ReportManufacturability' at 'runs/x/22-misc-reportmanufacturability'…\n")
    run = write_run(project, "asic-bbbbbbbbbbbb", broken="checker-setupviolations",
                    flow_log=log)
    (run / "21-checker-setupviolations" / "state_out.json").unlink(missing_ok=True)
    record = build_pipeline(project, projects)
    timing = stage_map(record)["timing"]
    assert timing["state"] == "failed"
    assert "checker setupviolations did not finish" in timing["detail"]
    assert "Setup violations found in the following corners" in timing["detail"]
    assert "max_ss_100C_1v60" in timing["detail"]
    assert "Lengthen the clock period" in timing["hint"]
    assert timing["steps"][-1]["state"] == "failed" and timing["steps"][-1]["message"]
    # Stages before it ran and passed; later stages that LibreLane still ran are not hidden.
    assert stage_map(record)["routing"]["state"] == "passed"
    assert stage_map(record)["gds"]["state"] == "passed"
    build = record["outcomes"][0]
    assert build["state"] == "failed" and "checker setupviolations" in build["detail"]
    # The sentences are not run together ("...exited with code 2 The step that did not finish...").
    assert "exited with code 2. The step that did not finish: checker setupviolations" in (
        build["detail"])
    assert "Setup violations found" in build["detail"] and "Lengthen" in build["hint"]
    assert record["status"] == "failed"


def test_a_failed_acceptance_check_fails_its_own_stage_with_that_checks_hint(
        tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    failing = [*PASSING[1:], {"id": "route_drc", "label": "Routing DRC", "status": "failed",
                             "required": True, "detail": "12 findings.",
                             "step": "OpenROAD.DetailedRouting"}]
    write_job(projects, project, "asic-cccccccccccc", status="failed",
              error="Build not accepted: Routing DRC (failed)",
              evidence=evidence(failing, accepted=False))
    write_run(project, "asic-cccccccccccc")
    record = build_pipeline(project, projects)
    routing = stage_map(record)["routing"]
    assert routing["state"] == "failed" and "12 findings" in routing["detail"]
    assert "Lower the placement density" in routing["hint"]
    assert stage_map(record)["timing"]["state"] == "passed"  # not blamed for another stage
    assert record["outcomes"][0]["state"] == "failed"
    assert "Routing DRC (failed)" in record["outcomes"][0]["detail"]


def test_a_partial_run_marks_later_stages_skipped_not_failed(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    write_job(projects, project, "asic-dddddddddddd", stage="partial",
              options={"toStep": "OpenROAD.Floorplan"}, stage_status="success")
    write_run(project, "asic-dddddddddddd", upto=7, gds=False)  # up to openroad-floorplan
    record = build_pipeline(project, projects)
    states = {s["id"]: s["state"] for s in record["stages"]}
    assert states["synthesis"] == "passed" and states["floorplan"] == "passed"
    assert states["placement"] == states["routing"] == states["gds"] == "skipped"
    assert "Stopped after OpenROAD.Floorplan as requested" in stage_map(record)["cts"]["detail"]
    assert record["gds"] is None
    build = record["outcomes"][0]
    # A partial run is not a failed build: it was stopped on request and is never accepted.
    assert build["state"] == "not_run" and build["partial"] is True
    assert "never judged for acceptance" in build["detail"]


def test_a_running_build_says_what_it_does_after_the_last_step(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    path = write_job(projects, project, "asic-eeeeeeeeeeee", status="running", stage="gds")
    doing = "checking the metal fill with the foundry KLayout deck. This can take several minutes."

    def now(live: set[str], **changes) -> dict | None:
        path.write_text(json.dumps({**json.loads(path.read_text(encoding="utf-8")), **changes}),
                        encoding="utf-8")
        return build_pipeline(project, projects, live_job_ids=live)["now"]

    going = {"asic-eeeeeeeeeeee"}
    assert now(going, logs=["x"]) is None
    line = f"[nanomuck] Now: {doing} Since 2026-11-20T12:30:00Z."
    assert now(going, logs=[line, "Running 'KLayout.DRC'"]) == {
        "text": doing, "since": "2026-11-20T12:30:00Z"}
    assert now(set()) is None  # nobody works on it any more
    assert now(going, status="succeeded") is None


def test_an_interrupted_run_is_never_reported_as_passing(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    path = write_job(projects, project, "asic-eeeeeeeeeeee", status="running", stage="cts",
                     stage_status="idle")
    job = json.loads(path.read_text(encoding="utf-8"))
    for item in job["stages"]:  # as the live flow records them: done, the current one, idle
        item["status"] = {"lint": "success", "synthesis": "success", "floorplan": "success",
                          "pdn": "success", "placement": "success", "cts": "running"
                          }.get(item["id"], "idle")
    path.write_text(json.dumps(job), encoding="utf-8")
    write_run(project, "asic-eeeeeeeeeeee", upto=12, broken="openroad-cts", gds=False)
    live = build_pipeline(project, projects, live_job_ids={"asic-eeeeeeeeeeee"})
    assert stage_map(live)["cts"]["state"] == "running"
    assert stage_map(live)["gds"]["state"] == "pending"
    assert live["status"] == "running"
    orphan = build_pipeline(project, projects, live_job_ids=set())  # the daemon restarted
    assert stage_map(orphan)["cts"]["state"] == "failed"
    assert "interrupted" in stage_map(orphan)["cts"]["detail"]
    assert orphan["outcomes"][0]["state"] == "failed"
    assert "outcome is unknown" in orphan["outcomes"][0]["detail"]
    assert orphan["status"] == "failed"
    assert stage_map(orphan)["routing"]["state"] == "not_reached"


async def cancelled_build(projects: ProjectService, project: ProjectInfo,
                          up_to: str = "routing") -> str:
    """A build that was cancelled while ``up_to`` ran, saved by the real job manager."""
    class Flow:
        id = "librelane"
        name = "fake"

        async def probe(self, pdk, scl):
            return FlowAdapterStatus(id="librelane", name="fake", available=True,
                                     toolAvailable=True, pdkAvailable=True, version="LibreLane",
                                     detail="", pdk=pdk, scl=scl, pdkRoot="/x")

        async def run(self, job, project, cancel, on_stage, on_log):
            ids = [stage_id for stage_id, _ in CLASSIC_STAGES]
            for stage_id in ids[:ids.index(up_to) + 1]:
                await on_stage(stage_id, "start")
            reached.set()
            await cancel.wait()

    reached = asyncio.Event()
    manager = FlowJobManager(Flow(), EventHub(), projects, CLASSIC_STAGES)
    job = await manager.create(project)
    await asyncio.wait_for(reached.wait(), timeout=10)
    await manager.cancel(job.id)
    done = await asyncio.wait_for(manager.wait(job.id), timeout=10)
    assert done.status == "cancelled"
    return job.id


def timed(project: ProjectInfo, job_id: str, minutes: int) -> None:
    path = Path(project.root) / ".wafersmith" / "runs" / job_id / "job.json"
    job = json.loads(path.read_text(encoding="utf-8"))
    job["startedAt"], job["completedAt"] = stamp(0), stamp(minutes)
    path.write_text(json.dumps(job), encoding="utf-8")


async def test_a_cancelled_build_without_step_folders_is_cancelled_and_not_failed(
        tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    job_id = await cancelled_build(projects, project)
    timed(project, job_id, 20)
    record = build_pipeline(project, projects, live_job_ids=set())
    states = {s["id"]: s["state"] for s in record["stages"]}
    assert record["status"] == record["buildStatus"] == "cancelled"
    assert "failed" not in states.values()
    assert states["routing"] == "cancelled"
    assert stage_map(record)["routing"]["detail"] == "The run was cancelled during this stage."
    assert states["synthesis"] == "unknown"  # it ran, and nothing here shows with what result
    assert states["timing"] == states["gds"] == "not_reached"
    assert stage_map(record)["gds"]["detail"] == "The run was cancelled before this stage."
    build = record["outcomes"][0]
    assert build["state"] == "cancelled" and build["detail"] == "Cancelled by you after 20 min."


async def test_the_step_that_a_cancel_cut_short_is_cancelled_and_the_finished_ones_stay(
        tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    job_id = await cancelled_build(projects, project)
    log = "[ERROR] openroad-globalrouting: stopped by a signal"
    write_run(project, job_id, upto=13, broken="openroad-globalrouting", flow_log=log, gds=False)
    record = build_pipeline(project, projects, live_job_ids=set())
    stages = stage_map(record)
    assert record["status"] == "cancelled"
    assert stages["routing"]["state"] == "cancelled" and stages["routing"]["hint"] is None
    assert stages["routing"]["detail"].startswith("Step openroad globalrouting was cancelled.")
    assert [step["state"] for step in stages["routing"]["steps"]] == ["cancelled"]
    for stage_id in ("rtl_checks", "synthesis", "floorplan", "placement", "cts"):
        assert stages[stage_id]["state"] == "passed", stage_id
    assert stages["timing"]["state"] == "not_reached"


async def test_a_cancel_between_two_steps_does_not_make_the_stage_a_pass(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    job_id = await cancelled_build(projects, project)
    write_run(project, job_id, upto=13, gds=False)  # global routing done, detailed never begun
    routing = stage_map(build_pipeline(project, projects, live_job_ids=set()))["routing"]
    assert routing["state"] == "cancelled"
    assert routing["detail"] == "1 step(s) completed, then the run was cancelled."


async def test_what_failed_before_the_cancel_stays_failed(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    failing = [{**PASSING[0], "status": "failed", "detail": "12 findings."}, *PASSING[1:]]
    job_id = "asic-eeeeeeeeeeee"
    write_job(projects, project, job_id, status="cancelled", error="Cancelled by user",
              evidence=evidence(failing, accepted=False))
    write_run(project, job_id, upto=18, broken="magic-drc", gds=False)
    record = build_pipeline(project, projects, live_job_ids=set())
    assert stage_map(record)["routing"]["state"] == "failed"
    assert "12 findings" in stage_map(record)["routing"]["detail"]
    assert stage_map(record)["physical"]["state"] == "cancelled"
    assert record["outcomes"][0]["state"] == "cancelled" and record["status"] == "failed"


def test_a_build_cancelled_before_it_started_names_no_time(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    path = write_job(projects, project, "asic-eeeeeeeeeeee", status="cancelled",
                     stage="queued", stage_status="idle")
    job = json.loads(path.read_text(encoding="utf-8"))
    job["startedAt"] = None
    path.write_text(json.dumps(job), encoding="utf-8")
    record = build_pipeline(project, projects, live_job_ids=set())
    assert record["outcomes"][0]["detail"] == "Cancelled by you."
    assert record["status"] == "cancelled"
    assert {s["state"] for s in record["stages"][2:]} == {"not_reached"}


def test_a_cancelled_simulation_is_cancelled_and_not_failed(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    write_job(projects, project, "sim-aaaaaaaaaaaa", kind="simulation", status="cancelled",
              stage="complete", error="Cancelled by user")
    record = build_pipeline(project, projects, live_job_ids=set())
    simulation = stage_map(record)["simulation"]
    assert simulation["state"] == "cancelled" and simulation["detail"] == "Cancelled by you."
    assert record["status"] == "cancelled"
    # It is no result: a build of the same files that was accepted keeps its verdict.
    write_job(projects, project, "asic-aaaaaaaaaaaa", minutes=5, evidence=evidence(PASSING))
    write_run(project, "asic-aaaaaaaaaaaa")
    built = build_pipeline(project, projects, live_job_ids=set())
    assert stage_map(built)["simulation"]["state"] == "cancelled" and built["status"] == "review"


@pytest.mark.parametrize(("before", "head"), [("failed", "failed"), ("succeeded", "review")])
def test_a_cancelled_simulation_does_not_hide_the_result_before_it(
        tmp_path: Path, before: str, head: str) -> None:
    projects, project = new_project(tmp_path)
    write_job(projects, project, "asic-aaaaaaaaaaaa", evidence=evidence(PASSING))
    write_run(project, "asic-aaaaaaaaaaaa")
    write_job(projects, project, "sim-aaaaaaaaaaaa", kind="simulation", status=before,
              stage="complete", minutes=5)
    write_job(projects, project, "sim-bbbbbbbbbbbb", kind="simulation", status="cancelled",
              stage="complete", minutes=9, error="Cancelled by user")
    record = build_pipeline(project, projects, live_job_ids=set())
    simulation = stage_map(record)["simulation"]
    assert simulation["jobId"] == "sim-aaaaaaaaaaaa"
    assert simulation["state"] == ("failed" if before == "failed" else "passed")
    assert record["status"] == head
    # The same before the first build.
    (Path(project.root) / ".wafersmith" / "runs" / "asic-aaaaaaaaaaaa" / "job.json").unlink()
    alone = build_pipeline(project, projects, live_job_ids=set())
    assert stage_map(alone)["simulation"]["jobId"] == "sim-aaaaaaaaaaaa"


def test_a_stage_that_a_flow_without_step_folders_finished_was_reached(tmp_path: Path) -> None:
    """ORFS keeps no folder per step: its own stages say what was finished before the end."""
    projects, project = new_project(tmp_path)
    descriptor = json.loads(Path(project.descriptorPath).read_text(encoding="utf-8"))
    descriptor["asic"]["flow"] = "orfs"
    Path(project.descriptorPath).write_text(json.dumps(descriptor), encoding="utf-8")
    project = projects.open(project.descriptorPath)
    for number, (status, marker, shown) in enumerate((
            ("cancelled", "warning", "cancelled"), ("failed", "failed", "failed"))):
        job_id = f"asic-{number:012d}"
        path = write_job(projects, project, job_id, status=status, stage="cts",
                         minutes=number, stage_status="idle")
        job = json.loads(path.read_text(encoding="utf-8"))
        for item in job["stages"][:5]:
            item["status"] = "success"
        job["stages"][5]["status"] = marker
        path.write_text(json.dumps(job), encoding="utf-8")
        states = {s["id"]: s["state"] for s in build_pipeline(
            project, projects, run_id=job_id, live_job_ids=set())["stages"]}
        assert states["synthesis"] == states["placement"] == "passed", status
        assert states["cts"] == shown and states["routing"] == "not_reached"


def test_a_build_that_was_just_queued_has_a_record_before_it_has_a_command(
        tmp_path: Path) -> None:
    """The IDE polls the record from the moment the run starts: a build job exists on disk
    with no command, no step directory and every stage idle (found by a real daemon run)."""
    projects, project = new_project(tmp_path)
    path = write_job(projects, project, "asic-aaaaaaaaaaaa", status="queued", stage="queued",
                     stage_status="idle")
    job = json.loads(path.read_text(encoding="utf-8"))
    job["commands"] = []
    path.write_text(json.dumps(job), encoding="utf-8")
    record = build_pipeline(project, projects, live_job_ids={"asic-aaaaaaaaaaaa"})
    assert record["command"] is None and record["status"] != "failed"
    states = {s["id"]: s["state"] for s in record["stages"]}
    assert states["synthesis"] == "pending" and states["gds"] == "pending"
    assert record["outcomes"][0]["state"] == "running"


def test_editing_the_design_after_a_run_marks_it_stale(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    write_job(projects, project, "asic-ffffffffffff", evidence=evidence(PASSING))
    write_run(project, "asic-ffffffffffff")
    source = Path(project.root) / "src" / "counter.sv"
    source.write_text(source.read_text(encoding="utf-8") + "\n// edited\n", encoding="utf-8")
    record = build_pipeline(project, projects)
    assert record["stale"] == "design files changed since" and record["status"] == "stale"
    assert stage_map(record)["routing"]["stale"] == "design files changed since"
    assert record["outcomes"][0]["stale"] == "design files changed since"


def test_a_simulation_of_the_same_files_is_linked_and_its_failure_is_shown(
        tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    write_job(projects, project, "sim-aaaaaaaaaaaa", kind="simulation", minutes=-5,
              tools={"Verilator": "Verilator 5.020"},
              artifacts=[{"name": "counter.vcd", "path": ".wafersmith/runs/sim-aaaaaaaaaaaa/"
                          "counter.vcd", "mediaType": "application/vnd.vcd"}])
    write_job(projects, project, "asic-aaaaaaaaaaaa", evidence=evidence(PASSING))
    write_run(project, "asic-aaaaaaaaaaaa")
    record = build_pipeline(project, projects)
    sim = stage_map(record)["simulation"]
    assert record["link"] == "fingerprint" and record["jobs"]["simulation"] == "sim-aaaaaaaaaaaa"
    assert sim["state"] == "passed" and sim["artifacts"][0]["role"] == "waveform"
    assert record["tools"]["Verilator"] == "Verilator 5.020"
    write_job(projects, project, "sim-bbbbbbbbbbbb", kind="simulation", minutes=-1,
              status="failed", error="%Error: counter_tb.sv:12: assertion failed")
    failed = build_pipeline(project, projects)
    assert stage_map(failed)["simulation"]["state"] == "failed"
    assert "assertion failed" in stage_map(failed)["simulation"]["detail"]


def bench_said(projects, project, job_id: str, *printed: str, minutes: int = -5) -> None:
    """A simulation whose test printed these lines and ended well."""
    path = write_job(projects, project, job_id, kind="simulation", minutes=minutes)
    job = json.loads(path.read_text(encoding="utf-8"))
    job |= {"commands": [["iverilog", "tb/counter_tb.sv"], ["vvp", "-N", "simulation.vvp"]],
            "logs": ["$ vvp -N simulation.vvp", *printed]}
    path.write_text(json.dumps(job), encoding="utf-8")


@pytest.mark.parametrize(("line", "state", "head", "said"), [
    ("PASS: 9 checks", "passed", "review", "The testbench finished without a failure."),
    ("FAIL: 2 errors", "failed", "failed", "The test says that it failed: FAIL: 2 errors."),
    ("11 of 12 tests passed", "review", "review", 'Finished. The test printed "11 of 12 tests'),
])
def test_the_simulation_stage_takes_the_word_of_the_test(
        tmp_path: Path, line: str, state: str, head: str, said: str) -> None:
    """The simulator ends with 0 when a test prints FAIL, and the stage was green."""
    projects, project = new_project(tmp_path)
    bench_said(projects, project, "sim-aaaaaaaaaaaa", line)
    write_job(projects, project, "asic-aaaaaaaaaaaa", evidence=evidence(PASSING))
    write_run(project, "asic-aaaaaaaaaaaa")
    record = build_pipeline(project, projects)
    simulation = stage_map(record)["simulation"]
    assert (simulation["state"], record["status"]) == (state, head)
    assert simulation["detail"].startswith(said)


def test_a_test_that_took_one_of_two_files_is_not_plainly_green(tmp_path: Path) -> None:
    """The overview asks for a look at such a run, and so does its stage."""
    projects, project = new_project(tmp_path)
    bench_said(projects, project, "sim-aaaaaaaaaaaa", "PASS: 9 checks")
    path = Path(project.root) / ".wafersmith" / "runs" / "sim-aaaaaaaaaaaa" / "job.json"
    told = "The module alu stands in a.v and b.v. This run used a.v."
    path.write_text(json.dumps({**json.loads(path.read_text(encoding="utf-8")),
                                "remarks": [{"id": "double", "text": told}]}), encoding="utf-8")
    simulation = stage_map(build_pipeline(project, projects))["simulation"]
    assert simulation["state"] == "review" and told in simulation["detail"]


@pytest.mark.parametrize(("newest", "said"), [
    ("FAIL: 2 errors", "Passed with the files of this build. The newest test failed."),
    ("count is 3", "Passed with the files of this build. The newest test did not say whether it "
     "passed."),
    ("PASS: 9 checks", "Passed with the files of this build. The newest test passed, too."),
])
def test_the_test_of_a_build_and_a_newer_one_are_told_apart(
        tmp_path: Path, newest: str, said: str) -> None:
    """The pipeline said "passed" beside an overview with the failure of the newest test."""
    projects, project = new_project(tmp_path)
    bench_said(projects, project, "sim-aaaaaaaaaaaa", "PASS: 9 checks")
    write_job(projects, project, "asic-aaaaaaaaaaaa", evidence=evidence(PASSING))
    write_run(project, "asic-aaaaaaaaaaaa")
    bench = Path(project.root) / "tb" / "counter_tb.sv"
    bench.write_text("module counter_tb; initial $finish; endmodule\n", encoding="utf-8")
    bench_said(projects, project, "sim-bbbbbbbbbbbb", newest, minutes=5)
    simulation = stage_map(build_pipeline(project, projects))["simulation"]
    assert (simulation["jobId"], simulation["state"]) == ("sim-aaaaaaaaaaaa", "passed")
    assert simulation["detail"] == f"{said} (design files changed since.)"
    assert simulation["completedAt"] == stamp(-4)      # the window shows the time of day
    write_job(projects, project, "sim-cccccccccccc", kind="simulation", minutes=9, status="running")
    for live, said in (({"sim-cccccccccccc"}, "A newer test is running."),
                       (set(), "The newest test was interrupted.")):
        simulation = stage_map(build_pipeline(project, projects, live_job_ids=live))["simulation"]
        assert said in simulation["detail"]


def test_a_new_timing_file_leaves_the_simulation_with_the_build(tmp_path: Path) -> None:
    """The clock was made slower and the chip built again: the page said that no simulation of
    these files had been recorded, and no simulation reads the timing file."""
    projects, project = new_project(tmp_path)
    path, root = Path(project.descriptorPath), Path(project.root)
    data = json.loads(path.read_text(encoding="utf-8"))
    data["asic"]["sdc"] = "constraints/counter.sdc"
    path.write_text(json.dumps(data), encoding="utf-8")
    sdc = root / "constraints" / "counter.sdc"
    sdc.parent.mkdir(exist_ok=True)
    sdc.write_text("create_clock -period 10 [get_ports clk]\n", encoding="utf-8")
    project = projects.open(str(path))
    bench_said(projects, project, "sim-aaaaaaaaaaaa", "PASS: 9 checks")
    sdc.write_text("create_clock -period 20 [get_ports clk]\n", encoding="utf-8")
    data["asic"]["clock"]["periodNs"] = 20
    path.write_text(json.dumps(data), encoding="utf-8")
    project = projects.open(str(path))
    write_job(projects, project, "asic-aaaaaaaaaaaa", evidence=evidence(PASSING))
    write_run(project, "asic-aaaaaaaaaaaa")

    def simulation() -> tuple[str | None, str]:
        stage = stage_map(build_pipeline(project, projects))["simulation"]
        return stage["jobId"], stage["state"]

    assert simulation() == ("sim-aaaaaaaaaaaa", "passed")
    # A simulation of another circuit or with another test is not the one of this build.
    for name in ("src/counter.sv", "tb/counter_tb.sv"):
        file = root / name
        before = file.read_text(encoding="utf-8")
        file.write_text(before + "\n// another one\n", encoding="utf-8")
        write_job(projects, project, "asic-aaaaaaaaaaaa", evidence=evidence(PASSING))
        assert simulation() == (None, "not_run"), name
        file.write_text(before, encoding="utf-8")
    # A file that no part of the project names today may have been read.
    write_job(projects, project, "asic-aaaaaaaaaaaa", evidence=evidence(PASSING))
    record = root / ".wafersmith" / "runs" / "asic-aaaaaaaaaaaa" / "job.json"
    saved = json.loads(record.read_text(encoding="utf-8"))
    saved["inputFingerprint"]["src/older.sv"] = "0" * 64
    record.write_text(json.dumps(saved), encoding="utf-8")
    assert simulation() == (None, "not_run")


def test_the_age_of_the_simulation_is_not_the_age_of_the_build(tmp_path: Path) -> None:
    """A build on the present files and settings was called out of date with "Run again", because
    the simulation before it was older."""
    projects, project = new_project(tmp_path)
    bench_said(projects, project, "sim-aaaaaaaaaaaa", "PASS: 9 checks")
    path = Path(project.descriptorPath)
    data = json.loads(path.read_text(encoding="utf-8"))
    data["simulation"]["trace"] = not data["simulation"].get("trace", True)
    path.write_text(json.dumps(data), encoding="utf-8")
    project = projects.open(str(path))
    write_job(projects, project, "asic-aaaaaaaaaaaa", status="running", stage="routing")
    record = build_pipeline(project, projects, live_job_ids={"asic-aaaaaaaaaaaa"})
    assert (record["status"], record["stale"]) == ("running", None)
    assert stage_map(record)["simulation"]["stale"] == "settings changed since"
    write_job(projects, project, "asic-aaaaaaaaaaaa", evidence=evidence(PASSING))
    write_run(project, "asic-aaaaaaaaaaaa")
    record = build_pipeline(project, projects)
    assert (record["status"], record["stale"]) == ("review", None)
    # Without a build the record is the simulation's, and so is its age.
    (Path(project.root) / ".wafersmith" / "runs" / "asic-aaaaaaaaaaaa" / "job.json").unlink()
    alone = build_pipeline(project, projects)
    assert (alone["status"], alone["stale"]) == ("stale", "settings changed since")


def test_a_project_without_a_testbench_says_so_instead_of_inventing_a_pass(
        tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    descriptor = Path(project.descriptorPath)
    data = json.loads(descriptor.read_text(encoding="utf-8"))
    del data["simulation"]
    descriptor.write_text(json.dumps(data), encoding="utf-8")
    project = projects.open(str(descriptor))
    write_job(projects, project, "asic-aaaaaaaaaaaa", evidence=evidence(PASSING))
    write_run(project, "asic-aaaaaaaaaaaa")
    sim = stage_map(build_pipeline(project, projects))["simulation"]
    assert sim["state"] == "skipped" and "no simulation" in sim["detail"]


def test_target_precheck_is_its_own_outcome(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path, "tt-counter")
    precheck = {"id": "tt_precheck", "label": "Tiny Tapeout official precheck",
                "status": "passed", "required": True, "detail": "All 15 checks passed."}
    write_job(projects, project, "asic-aaaaaaaaaaaa", evidence=evidence([*PASSING, precheck]))
    write_run(project, "asic-aaaaaaaaaaaa")
    record = build_pipeline(project, projects)
    outcomes = {o["id"]: o for o in record["outcomes"]}
    assert outcomes["target"]["state"] == "passed" and "Tiny Tapeout" in outcomes["target"][
        "target"]
    assert "tt_precheck" not in json.dumps(outcomes["build"]["counts"])
    assert sum(outcomes["build"]["counts"].values()) == len(PASSING)  # prechecks not counted
    failed = {**precheck, "status": "failed", "detail": "DRC: 3 errors."}
    write_job(projects, project, "asic-bbbbbbbbbbbb", minutes=10, status="failed",
              evidence=evidence([*PASSING, failed], accepted=False))
    write_run(project, "asic-bbbbbbbbbbbb")
    latest = build_pipeline(project, projects)
    assert {o["id"]: o["state"] for o in latest["outcomes"]}["target"] == "failed"
    write_job(projects, project, "asic-cccccccccccc", minutes=20, evidence=evidence(PASSING))
    write_run(project, "asic-cccccccccccc")
    assert {o["id"]: o["state"] for o in build_pipeline(project, projects)["outcomes"]}[
        "target"] == "not_run"  # a build without the precheck has not run it


def test_external_acceptance_is_only_ever_self_reported_and_tracks_the_layout(
        tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    write_job(projects, project, "asic-aaaaaaaaaaaa", evidence=evidence(PASSING))
    run = write_run(project, "asic-aaaaaaaaaaaa")
    assert build_pipeline(project, projects)["outcomes"][2]["state"] == "not_established"
    record = record_external_outcome(project, projects, "asic-aaaaaaaaaaaa", "submitted",
                                     "shuttle ticket 42", "sent on Monday")
    assert record["verifiedByNanoMuck"] is False and record["recordedBy"] == "user"
    external = build_pipeline(project, projects)["outcomes"][2]
    assert external["state"] == "self_reported" and not external["stale"]
    assert "cannot verify" in external["detail"]
    # Changing the layout makes the record about an older file.
    gds = run / "final" / "gds" / "counter.gds"
    gds.write_bytes(gds.read_bytes() + b"\0\0")
    assert build_pipeline(project, projects)["outcomes"][2]["stale"] is True
    with pytest.raises(PipelineError, match="submitted, accepted or rejected"):
        record_external_outcome(project, projects, "asic-aaaaaaaaaaaa", "tapeout-ready", "", "")
    with pytest.raises(PipelineError, match="Invalid build id"):
        record_external_outcome(project, projects, "../evil", "accepted", "", "")
    write_job(projects, project, "asic-bbbbbbbbbbbb", minutes=5, status="running")
    with pytest.raises(PipelineError, match="finished ASIC build"):
        record_external_outcome(project, projects, "asic-bbbbbbbbbbbb", "accepted", "", "")


def test_a_flow_without_step_directories_uses_the_jobs_own_stages(tmp_path: Path) -> None:
    """ASAP7 (learning) goes through OpenROAD-flow-scripts: no LibreLane step directories."""
    projects, project = new_project(tmp_path, "asap7-counter")
    job = write_job(projects, project, "asic-aaaaaaaaaaaa", tools={"openroad": "OpenROAD"},
                    evidence={"accepted": True, "policy": "learning", "checks": [PASSING[0]],
                              "scope": "learning"})
    data = json.loads(job.read_text(encoding="utf-8"))
    data["stages"] = [{"id": s, "label": s, "status": "success"}
                      for s in ("synthesis", "floorplan", "placement", "cts", "routing", "gds")]
    job.write_text(json.dumps(data), encoding="utf-8")
    record = build_pipeline(project, projects)
    states = {s["id"]: s["state"] for s in record["stages"]}
    assert states["synthesis"] == states["routing"] == "passed"
    assert states["physical"] == "skipped" and states["timing"] == "skipped"  # not in this flow
    assert "never accepted for fabrication" in record["technology"]["scope"]
    assert "Learning scope" in record["outcomes"][0]["detail"]


def test_a_refused_build_says_what_is_good(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    checks = [{"id": f"c{index}", "label": f"C{index}", "status": "passed", "required": True}
              for index in range(15)] + [
        {"id": "max_slew", "label": "Max slew", "status": "review", "required": False},
        {"id": "constraints", "label": "Constraints", "status": "failed", "required": True}]
    write_job(projects, project, "asic-aaaaaaaaaaaa", status="failed",
              evidence=evidence(checks, accepted=False), error="Build not accepted: Constraints")
    write_run(project, "asic-aaaaaaaaaaaa")
    outcome = build_pipeline(project, projects)["outcomes"][0]
    assert outcome["detail"] == ("Not accepted. 15 of 17 checks passed, 1 to review, 1 open: "
                                 "Constraints (failed).")


def test_runs_can_be_listed_and_reopened_by_id(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    write_job(projects, project, "asic-aaaaaaaaaaaa", minutes=0, evidence=evidence(PASSING))
    write_run(project, "asic-aaaaaaaaaaaa")
    write_job(projects, project, "asic-bbbbbbbbbbbb", minutes=9, status="failed",
              error="LibreLane exited with code 2")
    write_run(project, "asic-bbbbbbbbbbbb", upto=6, gds=False)
    runs = list_runs(project, projects, live_job_ids=set())
    assert [r["id"] for r in runs] == ["asic-bbbbbbbbbbbb", "asic-aaaaaaaaaaaa"]
    assert build_pipeline(project, projects, run_id="asic-aaaaaaaaaaaa")["id"] == \
        "asic-aaaaaaaaaaaa"
    assert build_pipeline(project, projects)["id"] == "asic-bbbbbbbbbbbb"  # newest by default
    with pytest.raises(PipelineError, match="No ASIC build"):
        build_pipeline(project, projects, run_id="asic-000000000000")
    with pytest.raises(PipelineError, match="No pipeline run"):
        build_pipeline(project, projects, run_id="pl-000000000000")


# --- the run manager -------------------------------------------------------------------


class FakeSimulations:
    def __init__(self, projects: ProjectService, project: ProjectInfo, passes: bool,
                 gate: asyncio.Event | None = None) -> None:
        self.printed: tuple[str, ...] = ("PASS: all of it",)
        self.adapter = SimpleNamespace(probe=self._probe)
        self.projects, self.project, self.passes, self.gate = projects, project, passes, gate
        self.cancelled: list[str] = []

    async def _probe(self):
        return SimpleNamespace(available=True, detail="")

    async def create_simulation(self, project: ProjectInfo):
        write_job(self.projects, project, "sim-111111111111", kind="simulation",
                  status="succeeded" if self.passes else "failed",
                  error=None if self.passes else "testbench failed")
        return SimpleNamespace(id="sim-111111111111")

    async def wait(self, job_id: str):
        if self.gate is not None:
            await self.gate.wait()
        status = "succeeded" if self.passes else "failed"
        record = {"id": job_id, "kind": "simulation", "status": status, "completedAt": "now",
                  "commands": [["verilator"], ["./Vtop"]], "logs": ["$ ./Vtop", *self.printed]}
        return SimpleNamespace(id=job_id, status=status, model_dump=lambda mode: record)

    async def cancel(self, job_id: str):
        self.cancelled.append(job_id)
        if self.gate is not None:
            self.gate.set()


class FakeBuilds:
    def __init__(self, projects: ProjectService, project: ProjectInfo) -> None:
        self.projects, self.project, self.options = projects, project, None

    async def create(self, project: ProjectInfo, *, options=None):
        self.options = options
        write_job(self.projects, project, "asic-222222222222", minutes=3,
                  evidence=evidence(PASSING))
        write_run(project, "asic-222222222222")
        return SimpleNamespace(id="asic-222222222222")

    async def wait(self, job_id: str):
        return SimpleNamespace(id=job_id, status="succeeded", error=None)

    async def cancel(self, job_id: str):
        return None


def make_manager(projects, project, *, passes=True, gate=None):
    sims = FakeSimulations(projects, project, passes, gate)
    builds = FakeBuilds(projects, project)
    flows = SimpleNamespace(get=lambda _id: SimpleNamespace(probe=_probe_flow))
    return PipelineManager(projects, EventHub(), sims, {"librelane": builds}, flows), sims, builds


async def _probe_flow(pdk: str, scl: str):
    return SimpleNamespace(toolAvailable=True, detail="")


async def test_a_pipeline_run_simulates_then_builds_and_can_be_reopened(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    manager, _, builds = make_manager(projects, project)
    manifest = await manager.start(project, simulate=True, to_step="OpenROAD.CTS")
    assert manifest["status"] == "running" and manifest["phase"] == "simulation"
    done = await manager.wait(manifest["id"])
    assert done["status"] == "succeeded" and done["phase"] == "done"
    assert done["simulationJobId"] == "sim-111111111111"
    assert done["asicJobId"] == "asic-222222222222" and builds.options == {
        "toStep": "OpenROAD.CTS"}
    saved = json.loads((Path(project.root) / ".wafersmith" / "pipelines" / manifest["id"] /
                        "pipeline.json").read_text(encoding="utf-8"))
    assert saved["status"] == "succeeded"
    record = build_pipeline(project, projects, run_id=manifest["id"])
    assert record["source"] == "pipeline" and record["link"] == "pipeline"
    assert record["jobs"] == {"simulation": "sim-111111111111", "build": "asic-222222222222"}
    assert stage_map(record)["simulation"]["state"] == "passed"
    assert [r["source"] for r in list_runs(project, projects)] == ["pipeline"]


async def test_a_failed_simulation_stops_the_run_and_the_build_is_shown_as_not_run(
        tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    manager, _, builds = make_manager(projects, project, passes=False)
    manifest = await manager.start(project)
    done = await manager.wait(manifest["id"])
    assert done["status"] == "failed" and done["asicJobId"] is None and builds.options is None
    assert "simulation did not pass" in done["error"]
    record = build_pipeline(project, projects, run_id=manifest["id"])
    states = {s["id"]: s["state"] for s in record["stages"]}
    assert states["simulation"] == "failed" and states["synthesis"] == "not_run"
    assert record["outcomes"][0]["state"] == "not_run" and record["status"] == "failed"


@pytest.mark.parametrize(("printed", "built"), [
    (("FAIL: 153 errors",), False), (("PASS: all of it",), True), (("done",), True)])
async def test_a_test_that_says_fail_stops_the_run_before_the_build(
        tmp_path: Path, printed: tuple[str, ...], built: bool) -> None:
    """The simulator itself ends without an error when the test only prints FAIL."""
    projects, project = new_project(tmp_path)
    manager, sims, builds = make_manager(projects, project)
    sims.printed = printed
    done = await manager.wait((await manager.start(project))["id"])
    assert (done["asicJobId"] is not None) is built
    assert done["status"] == ("succeeded" if built else "failed")
    assert built or done["error"] == (
        "The test says that it failed: FAIL: 153 errors. So the build was not started.")


async def test_one_run_at_a_time_and_cancel_stops_the_child_job(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    gate = asyncio.Event()
    manager, sims, _ = make_manager(projects, project, gate=gate)
    manifest = await manager.start(project)
    await asyncio.sleep(0.05)
    with pytest.raises(PipelineBusy):
        await manager.start(project)
    await manager.cancel(manifest["id"])
    done = await manager.wait(manifest["id"])
    assert sims.cancelled == ["sim-111111111111"] and done["status"] == "cancelled"
    assert build_pipeline(project, projects, run_id=manifest["id"])["status"] == "cancelled"


async def test_a_run_left_running_by_a_stopped_daemon_is_reported_interrupted(
        tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    path = Path(project.root) / ".wafersmith" / "pipelines" / "pl-abcdefabcdef"
    path.mkdir(parents=True)
    (path / "pipeline.json").write_text(json.dumps({
        "schemaVersion": 1, "id": "pl-abcdefabcdef", "projectRoot": project.root,
        "createdAt": stamp(0), "status": "running", "phase": "build", "simulationJobId": None,
        "asicJobId": None, "options": {}}), encoding="utf-8")
    manager, _, _ = make_manager(projects, project)  # a new process: nothing is live
    history = manager.history(project)
    assert history[0]["status"] == "interrupted" and "unknown" in history[0]["error"]
    record = build_pipeline(project, projects, run_id="pl-abcdefabcdef", live_pipeline_ids=set())
    assert record["manifest"]["status"] == "interrupted"
    assert list_runs(project, projects, live_pipeline_ids=set())[0]["status"] == "interrupted"


async def test_a_pipeline_is_refused_for_a_project_without_a_build(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path, "empty")
    manager, _, _ = make_manager(projects, project)
    with pytest.raises(PipelineError, match="needs RTL inputs and an ASIC build"):
        await manager.start(project)


def test_every_check_of_a_build_says_what_to_do_next() -> None:
    """A finding without a next step leaves a person alone with it."""
    from nanomuckd.overview import CHECK_HINTS
    from nanomuckd.pipeline import CHECK_STAGE

    assert sorted(set(CHECK_STAGE) - set(CHECK_HINTS)) == []


def test_a_frame_brings_its_timing_file_also_before_the_first_build(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    project.descriptor["target"] = {"profile": "wafer-space-gf180-run3", "slot": "0p5x0p5"}
    inputs = next(stage for stage in build_pipeline(project, projects)["stages"]
                  if stage["id"] == "inputs")
    assert inputs["state"] == "passed"
    assert "brings its own timing file (chip_top.sdc)" in inputs["detail"]
    assert "constraints/counter.sdc is not used." in inputs["detail"]
    # Without a target the flow really has only its generic assumptions.
    del project.descriptor["target"]
    inputs = next(stage for stage in build_pipeline(project, projects)["stages"]
                  if stage["id"] == "inputs")
    assert inputs["state"] == "review" and "generic" in inputs["detail"]


@pytest.mark.parametrize("record, state, says", [
    (None, "review", "constraints/counter.sdc is used only when it names the pins of the chip"),
    ("generic (constraints/counter.sdc does not name the pins of the chip)", "review",
     "constraints/counter.sdc does not name the pins of the chip, so the build does not use it"),
    ("constraints/earlier.sdc", "review", "is used only when it names the pins of the chip"),
    ("constraints/counter.sdc", "passed", "constraints constraints/counter.sdc."),
])
def test_a_timing_file_is_named_as_used_only_when_the_chip_uses_it(tmp_path: Path, record, state,
                                                                   says) -> None:
    projects, project = new_project(tmp_path)
    project.descriptor["asic"]["sdc"] = "constraints/counter.sdc"
    project.descriptor["chip"] = {}

    def inputs() -> dict:
        return next(stage for stage in build_pipeline(project, projects)["stages"]
                    if stage["id"] == "inputs")

    if record:
        write_job(projects, project, "asic-aaaaaaaaaaaa", status="running",
                  tools={"constraints": record})
    assert inputs()["state"] == state and says in inputs()["detail"]
    del project.descriptor["chip"]  # without pads the file of the design is the file of the build
    assert inputs()["state"] == "passed"


@pytest.mark.parametrize("stage", ["floorplan", "placement"])
def test_the_utilisation_of_a_stage_is_a_percent(tmp_path: Path, stage: str) -> None:
    found = _stage_metrics(tmp_path, None, "asic-1", [], stage,
                           {"design__instance__utilization": 0.568115})
    assert found == [{"key": "design__instance__utilization", "label": "Utilisation",
                      "value": 56.8115, "unit": "%"}]
