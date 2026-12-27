"""The RTL-to-GDSII pipeline record and its run manager (no EDA tools: run directories are
written the way LibreLane 3.0.14 leaves them, with the step names and messages of real runs)."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.events import EventHub
from nanomuckd.flows import FlowFailed
from nanomuckd.job_records import read_record
from nanomuckd.jobs import FlowJobManager
from nanomuckd.jobs.flow_manager import owned_job_ids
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
from nanomuckd.runtime.base import waits_for_the_system
from nanomuckd.runtime.wsl import WslRuntime
from nanomuckd.toolchains.resolve import ToolchainRefused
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
from test_tests_row import FAIL, NAMES, PASS, SILENT, ThreeTests
from test_tests_run import World
from test_windows_answer import windows  # noqa: F401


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
    ("count is 3", "Passed with the files of this build. The newest test ended, but it does not "
     "count as passed."),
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


def test_a_simulation_with_another_frame_of_a_hard_block_is_not_the_one_of_the_build(
        tmp_path: Path) -> None:
    """The page said "matched by its identical source files" and "design files changed since"."""
    projects, project = new_project(tmp_path)
    frame = Path(project.root) / "hard" / "pll.v"
    frame.parent.mkdir()
    frame.write_text("module pll(input a); endmodule\n", encoding="utf-8")
    project = project.model_copy(update={"descriptor": project.descriptor | {
        "target": {"blocks": [{"verilog": "hard/pll.v", "cell": "pll"}]}}})
    bench_said(projects, project, "sim-aaaaaaaaaaaa", "PASS: 9 checks")
    write_job(projects, project, "asic-aaaaaaaaaaaa", evidence=evidence(PASSING))
    write_run(project, "asic-aaaaaaaaaaaa")
    assert stage_map(build_pipeline(project, projects))["simulation"]["state"] == "passed"
    frame.write_text("module pll(input a, input b); endmodule\n", encoding="utf-8")
    write_job(projects, project, "asic-aaaaaaaaaaaa", evidence=evidence(PASSING))
    record = build_pipeline(project, projects)
    stage = stage_map(record)["simulation"]
    assert (stage["jobId"], stage["state"], stage.get("stale")) == (None, "not_run", None)
    assert record["stale"] is None and record["link"] == "none"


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
    assert [r["toStep"] for r in runs] == [None, None]
    with pytest.raises(PipelineError, match="No ASIC build"):
        build_pipeline(project, projects, run_id="asic-000000000000")
    with pytest.raises(PipelineError, match="No pipeline run"):
        build_pipeline(project, projects, run_id="pl-000000000000")


def test_the_list_says_after_which_step_a_run_was_to_end(tmp_path: Path) -> None:
    """A timing check that was stopped or failed has no other mark: it read "Build"."""
    projects, project = new_project(tmp_path)
    timing = {"toStep": "OpenROAD.STAPrePNR"}
    write_job(projects, project, "asic-aaaaaaaaaaaa", status="failed", options=timing)
    write_job(projects, project, "asic-bbbbbbbbbbbb", minutes=9)
    write_job(projects, project, "asic-cccccccccccc", minutes=12, status="cancelled",
              options=timing)
    folder = Path(project.root) / ".wafersmith" / "pipelines" / "pl-0123456789ab"
    folder.mkdir(parents=True)
    (folder / "pipeline.json").write_text(json.dumps({
        "schemaVersion": 1, "id": "pl-0123456789ab", "projectRoot": project.root,
        "createdAt": stamp(11), "status": "cancelled", "options": {"simulate": True, **timing},
        "asicJobId": "asic-cccccccccccc"}), encoding="utf-8")
    assert {run["id"]: run["toStep"] for run in list_runs(project, projects)} == {
        "asic-aaaaaaaaaaaa": "OpenROAD.STAPrePNR", "asic-bbbbbbbbbbbb": None,
        "pl-0123456789ab": "OpenROAD.STAPrePNR"}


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

    async def create_simulation(self, project: ProjectInfo, **_):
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

    async def create(self, project: ProjectInfo, *, options=None, **_):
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


async def test_a_pipeline_run_waits_for_windows_like_every_run(tmp_path: Path) -> None:
    """Right after the start nothing knows yet which Linux there is, and it was refused."""
    asked = []

    def noted(answer):
        async def probe(*_: str) -> SimpleNamespace:
            asked.append(waits_for_the_system())
            return answer
        return probe

    projects, project = new_project(tmp_path)
    manager, sims, _ = make_manager(projects, project)
    sims.adapter.probe = noted(SimpleNamespace(available=True, detail=""))
    manager.flows = SimpleNamespace(get=lambda _: SimpleNamespace(
        probe=noted(SimpleNamespace(toolAvailable=True, detail=""))))
    await manager.wait((await manager.start(project))["id"])
    assert asked == [True, True] and not waits_for_the_system()


def late_linux(tmp_path: Path, there: bool = True):
    """A project, and a manager whose tools lie in a Linux that Windows has not named yet."""
    projects, project = new_project(tmp_path)
    manager, sims, builds = make_manager(projects, project)
    asked: list[bool] = []

    async def probe(*_: str) -> SimpleNamespace:
        asked.append(waits_for_the_system())
        return SimpleNamespace(toolAvailable=there, detail="LibreLane is missing")

    async def resolve(*_, **more) -> dict:
        assert asked, "the tools are asked first"
        return {"state": "unpinned", **more}

    async def record(folder: Path, environment: dict) -> dict:
        return {"file": folder.name, "state": environment["state"]}

    flow = SimpleNamespace(probe=probe, runtime=WslRuntime("NanoMuck"))
    manager.flows = SimpleNamespace(get=lambda _: flow)
    manager.environment = SimpleNamespace(
        resolve=resolve, record=record, hand_off=lambda *_: None, clear_handoff=lambda _: None)
    return projects, project, manager, sims, builds, asked


@pytest.mark.parametrize("simulate", [True, False])
async def test_a_pipeline_run_is_there_with_stop_while_windows_has_not_answered(
        windows, tmp_path: Path, simulate: bool) -> None:  # noqa: F811
    """For up to a minute the button did nothing: no run, no word and no Stop."""
    projects, project, manager, _, builds, asked = late_linux(tmp_path)
    manifest = await asyncio.wait_for(manager.start(project, simulate=simulate), 3)
    await asyncio.sleep(0.1)
    live = manager.live_ids()
    assert live == {manifest["id"]} and not asked
    record = build_pipeline(project, projects, run_id=manifest["id"], live_pipeline_ids=live)
    assert record["status"] == "running" and record["now"] == {
        "text": "Waiting for Windows to say whether Linux is there.",
        "since": manifest["createdAt"]}
    # The service ended during the waiting: nothing waits any more.
    assert build_pipeline(project, projects, run_id=manifest["id"],
                          live_pipeline_ids=set())["now"] is None
    with pytest.raises(PipelineBusy):
        await manager.start(project)
    windows.list = ["NanoMuck"]
    done = await asyncio.wait_for(manager.wait(manifest["id"]), 5)
    assert done["status"] == "succeeded" and asked == [True] and builds.options is None
    assert done["environment"] == {"file": manifest["id"], "state": "unpinned"}
    assert build_pipeline(project, projects, run_id=manifest["id"])["now"] is None
    assert bool(done["simulationJobId"]) is simulate


async def test_stop_ends_a_pipeline_run_that_waits_for_windows(
        windows, tmp_path: Path) -> None:  # noqa: F811
    projects, project, manager, _, builds, asked = late_linux(tmp_path)
    manifest = await asyncio.wait_for(manager.start(project), 3)
    await asyncio.sleep(0.05)
    await manager.cancel(manifest["id"])
    done = await asyncio.wait_for(manager.wait(manifest["id"]), 5)
    assert done["status"] == "cancelled" and not asked
    assert done["simulationJobId"] is None and done["asicJobId"] is None
    assert not manager.active_for(project.root)
    assert build_pipeline(project, projects, run_id=manifest["id"])["now"] is None


@pytest.mark.parametrize("there,why", [
    (False, "LibreLane is missing"), (True, "This project is pinned to other versions.")])
async def test_a_pipeline_run_that_waited_for_nothing_says_what_is_missing(
        windows, tmp_path: Path, there: bool, why: str) -> None:  # noqa: F811
    _, project, manager, _, _, _ = late_linux(tmp_path, there)

    async def refuse(*_, **more) -> dict:
        raise ToolchainRefused({"message": why, "state": "refused", "problems": [], "options": []})

    manager.environment.resolve = refuse
    manifest = await asyncio.wait_for(manager.start(project), 3)
    windows.list = ["NanoMuck"] if there else []
    done = await asyncio.wait_for(manager.wait(manifest["id"]), 5)
    assert (done["status"], done["error"]) == ("failed", why)
    assert done["simulationJobId"] is None and done["asicJobId"] is None
    # When Windows has answered, this is said before there is a run, as ever.
    with pytest.raises(FlowFailed, match=why):
        await manager.start(project)
    assert not manager.active_for(project.root) and len(manager.history(project)) == 1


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


# ------------------------------------------------------------------------ several tests


class Several(World):
    """A project with three tests, its pipeline and a build that only counts how often it began."""

    def __init__(self, folder: Path) -> None:
        super().__init__(folder)
        self.builds, projects = FakeBuilds(self.files.projects, self.project), self.files.projects
        self.pipelines = PipelineManager(
            projects, self.events, self.simulations, {"librelane": self.builds},
            SimpleNamespace(get=lambda _id: SimpleNamespace(probe=_probe_flow)), self.lists)

    def record(self, run_id: str | None = None) -> dict:
        return build_pipeline(
            self.project, self.files.projects, run_id=run_id,
            live_job_ids=owned_job_ids([self.simulations]),
            live_pipeline_ids=self.pipelines.live_ids(),
            at_work=lambda: self.lists.at_work(self.root))

    async def build(self) -> tuple[dict, dict]:
        """A whole run: its manifest at the end, and the stage of the simulation."""
        done = await self.pipelines.wait((await self.pipelines.start(self.project))["id"])
        return done, stage_map(self.record(done["id"]))["simulation"]

    async def until(self, name: str) -> dict:
        """Also the records on the disk have it, which are written a moment later: the one of its
        last step and the one of the build."""
        test = await super().until(name)
        run = Path(self.root, ".wafersmith/runs", test["jobId"], "job.json")
        while (read_record(run) or {}).get("stage") != "run":
            await asyncio.sleep(0.01)
        for run_id in self.pipelines.live_ids():
            while self.saved(run_id)["simulationJobId"] != test["jobId"]:
                await asyncio.sleep(0.05)
        return test

    def saved(self, run_id: str) -> dict:
        return json.loads(Path(self.root, ".wafersmith/pipelines", run_id, "pipeline.json")
                          .read_text(encoding="utf-8"))


@pytest.fixture
async def several(tmp_path: Path) -> Several:
    return Several(tmp_path)


def told(stage: dict, key: str = "state") -> list:
    return [test[key] for test in stage["tests"]]


async def test_a_build_waits_for_every_test(several: Several) -> None:
    several.held = {NAMES[2]}
    manifest = await several.pipelines.start(several.project)
    assert manifest["tests"] == [{"name": name, "jobId": None} for name in NAMES]
    assert several.pipelines.tests_to_come(several.root)
    going = await several.until(NAMES[2])
    assert several.builds.options is None and not list(Path(
        several.root, ".wafersmith/runs").glob("asic-*")), "the build waits"
    saved = several.saved(manifest["id"])
    assert [test["name"] for test in saved["tests"] if test["jobId"]] == list(NAMES)
    assert saved["simulationJobId"] == saved["tests"][2]["jobId"] == going["jobId"]
    record = several.record(manifest["id"])
    stage = stage_map(record)["simulation"]
    assert (record["status"], stage["state"], stage["jobId"]) == (
        "running", "running", going["jobId"])
    assert stage["detail"] == "Test 3 of 3 is running: Random steps."
    assert told(stage) == ["passed", "passed", "running"] and stage["completedAt"] is None
    several.held.clear()
    done = await several.pipelines.wait(manifest["id"])
    assert (done["status"], done["asicJobId"]) == ("succeeded", "asic-222222222222")
    assert not several.pipelines.tests_to_come(several.root)
    record = several.record(manifest["id"])
    stage = stage_map(record)["simulation"]
    assert (stage["state"], stage["detail"]) == ("passed", "All 3 tests passed.")
    assert told(stage, "jobId") == [test["jobId"] for test in done["tests"]]
    assert {"verilator", "icarus", "librelane"} <= record["tools"].keys()
    assert record["jobs"] == {"simulation": stage["jobId"], "build": "asic-222222222222"}
    assert stage["jobId"] == done["tests"][0]["jobId"], "the first one that is so"


async def test_a_build_runs_the_tests_that_the_project_file_names(several: Several) -> None:
    several.files.save()
    project = several.files.projects.open(several.files.made.descriptorPath)
    done = await several.pipelines.wait((await several.pipelines.start(project))["id"])
    assert several.ran == [test["name"] for test in done["tests"]] == list(NAMES)
    assert done["asicJobId"] == "asic-222222222222"
    stage = stage_map(build_pipeline(project, several.files.projects, run_id=done["id"]))[
        "simulation"]
    assert (stage["state"], stage["detail"]) == ("passed", "All 3 tests passed.")


async def test_a_failed_test_starts_no_build_and_the_others_still_run(several: Several) -> None:
    several.says = {NAMES[0]: FAIL[0], NAMES[1]: None}      # one says it, one does not compile
    done, stage = await several.build()
    assert several.ran == list(NAMES) and done["asicJobId"] is None
    assert (done["status"], done["error"]) == ("failed", (
        "2 of 3 tests failed: Counts up and Reset. So the build was not started."))
    assert (stage["state"], stage["detail"]) == ("failed",
                                                 "2 of 3 tests failed: Counts up and Reset.")
    assert told(stage) == ["failed", "failed", "passed"]
    assert stage["jobId"] == done["simulationJobId"] == done["tests"][0]["jobId"]
    assert several.record(done["id"])["status"] == "failed"


async def test_a_test_that_cannot_start_starts_no_build(several: Several, monkeypatch) -> None:
    create = several.simulations.create_simulation

    async def refuses(project, *, test, **stop):
        if test == NAMES[1]:
            raise SimulationFailed("The file tb/reset_tb.sv is not there.")
        return await create(project, test=test, **stop)

    monkeypatch.setattr(several.simulations, "create_simulation", refuses)
    alone = ('The test "Reset" could not be started: The file tb/reset_tb.sv is not there. '
             "So the build was not started.")
    done, stage = await several.build()
    assert (done["status"], done["error"], done["asicJobId"]) == ("failed", alone, None)
    assert told(stage) == ["passed", "not_run", "passed"]
    assert stage["tests"][1]["detail"] == "This test did not run."
    several.says = {NAMES[2]: FAIL[0]}
    done, stage = await several.build()
    assert done["error"] == f"1 of 3 tests failed: Random steps. {alone}"


async def test_the_next_step_after_silent_tools_is_said_once_and_last(
        several: Several, monkeypatch) -> None:
    create, silent = several.simulations.create_simulation, (
        "Verilator gave no answer. Linux may be busy. Try again.")
    why = {NAMES[1]: silent}

    async def refuses(project, *, test, **stop):
        if test in why:
            raise SimulationFailed(why[test])
        return await create(project, test=test, **stop)

    monkeypatch.setattr(several.simulations, "create_simulation", refuses)
    for said, words in ((silent, "Verilator gave no answer. Linux may be busy."),
                        ("The file tb/random_tb.sv is not there.",
                         "The file tb/random_tb.sv is not there.")):
        why[NAMES[2]] = said
        done, _stage = await several.build()
        assert done["error"] == (
            'The test "Reset" could not be started: Verilator gave no answer. Linux may be busy. '
            f'The test "Random steps" could not be started: {words} '
            "So the build was not started. Try again.")


async def test_a_test_that_says_nothing_lets_the_build_start(several: Several) -> None:
    several.says = {NAMES[1]: SILENT[0]}
    done, stage = await several.build()
    assert done["status"] == "succeeded" and stage["state"] == "review"
    assert stage["detail"] == "2 of 3 tests passed. Reset did not say whether it passed."
    assert told(stage) == ["passed", "review", "passed"]


async def test_a_test_without_an_end_starts_no_build(several: Several, monkeypatch) -> None:
    """Whatever became of its run: without a result the build does not start."""
    wait = several.simulations.wait

    async def lost(job_id: str):
        job = await wait(job_id)
        return job.model_copy(update={"status": "running", "completedAt": None}) if (
            job.test == {"name": NAMES[1]}) else job

    monkeypatch.setattr(several.simulations, "wait", lost)
    done, _stage = await several.build()
    assert done["status"] == "failed" and done["asicJobId"] is None
    assert done["error"].endswith("So the build was not started.")


async def test_cancel_ends_the_list_and_the_run(several: Several) -> None:
    several.held = {NAMES[1]}
    manifest = await several.pipelines.start(several.project)
    going = await several.until(NAMES[1])
    await several.pipelines.cancel(manifest["id"])
    done = await asyncio.wait_for(several.pipelines.wait(manifest["id"]), 5)
    assert (done["status"], done["error"], done["asicJobId"]) == ("cancelled", "Cancelled.", None)
    assert several.ran == list(NAMES[:2]) and several.free()
    stopped = several.simulations.get(going["jobId"])
    assert stopped.status == "cancelled"
    assert stopped.logs.count("[nanomuck] Cancellation requested") == 1
    stage = stage_map(several.record(manifest["id"]))["simulation"]
    assert stage["state"] == "cancelled" and told(stage) == ["passed", "cancelled", "not_run"]
    # Stop on the run of a test means the same.
    manifest = await several.pipelines.start(several.project)
    await several.simulations.cancel((await several.until(NAMES[1]))["jobId"])
    done = await asyncio.wait_for(several.pipelines.wait(manifest["id"]), 5)
    assert (done["status"], done["error"], done["asicJobId"]) == ("cancelled", "Cancelled.", None)


async def test_a_cancel_while_the_list_starts(several: Several) -> None:
    manifest = await several.pipelines.start(several.project)
    several.answer.clear()                     # now the list asks the simulators for itself
    while not several.lists.live_ids():
        await asyncio.sleep(0)
    await several.pipelines.cancel(manifest["id"])
    several.answer.set()
    done = await asyncio.wait_for(several.pipelines.wait(manifest["id"]), 5)
    assert (done["status"], done["asicJobId"], several.ran) == ("cancelled", None, [])
    assert several.free() and not several.pipelines.active_for(several.root)


async def test_a_running_list_refuses_the_pipeline(several: Several) -> None:
    several.held = {NAMES[0]}
    busy = "^The tests of this project are running. Wait for them, or press Stop.$"
    listed = await several.lists.start(several.project)
    for simulate in (True, False):
        with pytest.raises(PipelineBusy, match=busy):
            await several.pipelines.start(several.project, simulate=simulate)
    await several.lists.cancel(listed["id"])
    await several.lists.wait(listed["id"])
    # One test alone: the list of the pipeline could not begin beside it.
    job = await several.simulations.create_simulation(several.project)
    with pytest.raises(PipelineBusy, match=busy):
        await several.pipelines.start(several.project)
    several.pipelines.refuse(several.project, simulate=False)
    await several.simulations.cancel(job.id)
    await several.simulations.wait(job.id)
    several.pipelines.refuse(several.project)


async def test_a_missing_simulator_of_a_further_test_starts_nothing(several: Several) -> None:
    several.missing = {"icarus"}
    with pytest.raises(SimulationFailed, match='and the test "Random steps" needs it'):
        await several.pipelines.start(several.project)
    assert several.ran == [] and not several.pipelines.active_for(several.root)
    assert not Path(several.root, ".wafersmith/pipelines").exists()


async def test_one_test_writes_the_record_of_before(tmp_path: Path) -> None:
    projects, project = new_project(tmp_path)
    manager, _sims, _builds = make_manager(projects, project)
    done = await manager.wait((await manager.start(project))["id"])
    assert list(done) == ["schemaVersion", "id", "projectRoot", "descriptorPath", "createdAt",
                          "completedAt", "status", "phase", "options", "simulationJobId",
                          "asicJobId", "error", "flow"]
    stage = stage_map(build_pipeline(project, projects, run_id=done["id"]))["simulation"]
    assert "tests" not in stage and stage["jobId"] == "sim-111111111111"
    # Its own simulator is asked, not the one that most projects have.
    async def gone():
        return SimpleNamespace(available=False, detail="Icarus is not there.")

    manager.simulations.adapters = {"icarus": SimpleNamespace(probe=gone)}
    project.descriptor["simulation"]["engine"] = "icarus"
    with pytest.raises(SimulationFailed, match="Icarus is not there"):
        await manager.start(project)


def test_tests_without_a_build_are_all_shown(tmp_path: Path) -> None:
    several = ThreeTests(tmp_path)

    def seen(at_work: dict | None = None) -> tuple[dict, dict]:
        record = build_pipeline(several.project, several.projects, at_work=lambda: at_work)
        return record, stage_map(record)["simulation"]

    record, stage = seen()
    assert (record["status"], stage["state"], stage["jobId"]) == ("not_run", "not_run", None)
    assert "testList" not in record
    assert stage["detail"] == "None of the 3 tests has run yet."
    several.run(NAMES[0], PASS)
    failed = several.run(NAMES[1], FAIL)
    record, stage = seen()
    assert (record["source"], record["status"], stage["state"], stage["jobId"]) == (
        "simulation", "failed", "failed", failed)
    assert stage["detail"] == "1 of 3 tests failed: Reset."
    assert told(stage) == ["passed", "failed", "not_run"]
    several.run(NAMES[1], PASS)
    several.run(NAMES[2], PASS)
    record, stage = seen()
    assert (record["status"], stage["state"]) == ("incomplete", "passed"), "nothing was built"
    several.change("tb/reset_tb.sv")
    record, stage = seen()
    assert stage["state"] == "passed" and stage["stale"] == "design files changed since"
    assert stage["detail"] == "All 3 tests passed. (Reset: design files changed since.)"
    # The list that runs now speaks, also between two of its tests.
    began = "2026-10-16T01:00:00+00:00"
    record, stage = seen({"id": "tl-1", "status": "running", "pipeline": None, "createdAt": began,
                          "tests": [
        {"name": name, "jobId": None, "state": state, "error": None}
        for name, state in zip(NAMES, ("ended", "waiting", "waiting"), strict=True)]})
    assert (record["status"], stage["state"], stage["detail"]) == (
        "running", "running", "Test 2 of 3 is running: Reset.")
    # Its Stop needs the list: until the first run is there, the record names one from before.
    assert record["testList"] == {"id": "tl-1", "createdAt": began, "stopping": False}


def test_a_build_without_a_record_has_the_runs_of_its_files(tmp_path: Path) -> None:
    several = ThreeTests(tmp_path)
    ran = [several.run(name, PASS) for name in NAMES]
    write_job(several.projects, several.project, "asic-aaaaaaaaaaaa", evidence=evidence(PASSING))
    write_run(several.project, "asic-aaaaaaaaaaaa")
    several.change("tb/reset_tb.sv")
    several.run(NAMES[1], FAIL)        # on other files than those of the build
    record = build_pipeline(several.project, several.projects)
    stage = stage_map(record)["simulation"]
    assert record["link"] == "fingerprint" and told(stage, "jobId") == ran
    assert told(stage) == ["passed"] * 3 and "Reset: " in stage["detail"]
    # A list that a person starts now is none of this build, however the build is asked for.
    working = {"id": "tl-1", "status": "running", "pipeline": None, "createdAt": "", "tests": [
        {"name": name, "jobId": None, "state": state, "error": None}
        for name, state in zip(NAMES, ("running", "waiting", "waiting"), strict=True)]}
    for run_id in (None, "asic-aaaaaaaaaaaa"):
        beside = build_pipeline(several.project, several.projects, run_id=run_id,
                                at_work=lambda: working)
        assert beside["status"] == record["status"] == "review" and "testList" not in beside
        assert stage_map(beside)["simulation"] == stage


async def test_a_build_names_tests_with_long_names(several: Several) -> None:
    """A test without a name is called by its top module, and that can be as long as it likes."""
    first = several.project.descriptor["simulation"]
    del first["name"]
    first["top"] = "t" * 64
    several.held = {NAMES[2]}
    manifest = await several.pipelines.start(several.project)
    await several.until(NAMES[2])
    assert told(stage_map(several.record(manifest["id"]))["simulation"]) == [
        "passed", "passed", "running"]
    several.held.clear()
    done = await several.pipelines.wait(manifest["id"])
    stage = stage_map(several.record(done["id"]))["simulation"]
    assert told(stage) == ["passed"] * 3 and stage["tests"][0]["name"] == "t" * 64
    assert told(stage, "jobId") == [test["jobId"] for test in done["tests"]]


def test_a_stage_names_three_tests_that_are_out_of_date(tmp_path: Path) -> None:
    several = ThreeTests(tmp_path)
    more = several.descriptor["simulation"]["moreTests"]
    more += [{"name": f"Extra {number}", "top": "random_tb", "files": ["tb/random_tb.sv"]}
             for number in range(4)]
    for name in (*NAMES, *(f"Extra {number}" for number in range(4))):
        several.run(name, PASS)
    several.change("tb/random_tb.sv")
    stage = stage_map(build_pipeline(several.project, several.projects))["simulation"]
    assert stage["detail"] == ("All 7 tests passed. (Random steps, Extra 0, Extra 1 and 2 more: "
                               "design files changed since.)")


async def test_only_a_build_that_simulates_has_tests_to_come(several: Several) -> None:
    """Also while its tools are being asked and there is no record yet."""
    for simulate in (False, True):
        several.answer.clear()
        flow = asyncio.Event()

        async def slowly(*_given, wait=flow):
            await wait.wait()
            return await _probe_flow(*_given)

        several.pipelines.flows = SimpleNamespace(get=lambda _id, ask=slowly: SimpleNamespace(
            probe=ask))
        start = asyncio.create_task(several.pipelines.start(several.project, simulate=simulate))
        while not several.pipelines.active_for(several.root):
            await asyncio.sleep(0)
        assert several.pipelines.tests_to_come(several.root) is simulate
        flow.set()
        several.answer.set()
        await several.pipelines.wait((await start)["id"])
        assert not several.pipelines.tests_to_come(several.root)


async def test_a_record_outlives_the_tests_it_names(several: Several) -> None:
    """A test that is new says that it did not run; with one test left its own run speaks."""
    several.says = {NAMES[2]: FAIL[0]}
    done, _stage = await several.build()
    more = several.project.descriptor["simulation"]["moreTests"]
    more.append({"name": "Overflow", "top": "random_tb", "files": ["tb/random_tb.sv"]})
    stage = stage_map(several.record(done["id"]))["simulation"]
    assert told(stage) == ["passed", "passed", "failed", "not_run"]
    assert stage["tests"][3]["detail"] == "This test did not run."
    del several.project.descriptor["simulation"]["moreTests"]
    stage = stage_map(several.record(done["id"]))["simulation"]
    assert stage["jobId"] == done["tests"][0]["jobId"] and "tests" not in stage


def test_the_run_of_a_removed_test_is_not_shown(tmp_path: Path) -> None:
    several = ThreeTests(tmp_path)
    mine = several.run(NAMES[0], PASS)
    several.run(NAMES[2], FAIL)
    del several.descriptor["simulation"]["moreTests"]
    stage = stage_map(build_pipeline(several.project, several.projects))["simulation"]
    assert (stage["state"], stage["jobId"]) == ("passed", mine)


async def test_an_interrupted_test_is_no_result(several: Several) -> None:
    several.held = {NAMES[1]}
    manifest = await several.pipelines.start(several.project)
    await several.until(NAMES[1])
    # Another service reads the same project: nobody there runs it.
    record = build_pipeline(several.project, several.files.projects, run_id=manifest["id"],
                            live_job_ids=set(), live_pipeline_ids=set())
    stage = stage_map(record)["simulation"]
    assert told(stage) == ["passed", "not_run", "not_run"]
    assert stage["tests"][1]["detail"] == "It was interrupted. Run it again."
    assert stage["state"] == "not_run" and record["manifest"]["status"] == "interrupted"
    await several.pipelines.cancel(manifest["id"])
    await several.pipelines.wait(manifest["id"])
