"""Guided chip project stages (computed from descriptor and recorded jobs)."""

from __future__ import annotations

import json
from dataclasses import replace
from datetime import date, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd.app import app
from nanomuckd.freshness import settings_digest
from nanomuckd.guide import SECTIONS, chip_guide, wafer_space_build
from nanomuckd.projects import ProjectService
from nanomuckd.projects.templates import RELEASE
from nanomuckd.targets import tinytapeout as tt
from nanomuckd.targets import wafer_space
from nanomuckd.targets.tt_export import ExportError, export_repository

ACCEPTED = {"accepted": True, "policy": "", "checks": [
    {"id": "max_slew", "label": "Max slew", "status": "review"}]}


def _status(guide: dict) -> dict[int, str]:
    return {stage["number"]: stage["status"] for stage in guide["stages"]}


def _job(project, projects, job_id: str, kind: str, accepted: bool = True,
         settings: bool = True, **extra) -> None:
    """A recorded job as the job managers write it (settingsDigest at creation)."""
    run = Path(project.root) / ".wafersmith" / "runs" / job_id
    run.mkdir(parents=True, exist_ok=True)
    record = {"id": job_id, "kind": kind, "projectRoot": project.root,
              "status": "succeeded" if accepted else "failed", "stage": "gds",
              "createdAt": f"2026-10-07T00:00:{job_id[-2:]}",
              "inputFingerprint": projects.input_fingerprint(project), **extra}
    if settings:
        record["settingsDigest"] = settings_digest(project.descriptor, kind)
    (run / "job.json").write_text(json.dumps(record), encoding="utf-8")


def _tt_build(project, projects, job_id: str) -> None:
    design = Path(project.root) / ".wafersmith" / "runs" / job_id / "design"
    design.mkdir(parents=True, exist_ok=True)
    (design / "config.json").write_text(json.dumps(tt.flow_config(project.descriptor)),
                                        encoding="utf-8")
    _job(project, projects, job_id, "asic_flow", buildEvidence=ACCEPTED, toolVersions={
        "target": f"{tt.PROFILE} (1x1)", "targetBuildDigest": tt.build_digest(project.descriptor)})


def _edit(projects, project, change):
    descriptor = json.loads(json.dumps(project.descriptor))
    change(descriptor)
    return projects.save_settings(project.descriptorPath, project.descriptor, descriptor)


def _ready_tile(tmp_path: Path):
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Tile", "tt-counter")
    project = _edit(projects, project, lambda d: d["target"]["info"].update(author="Ada"))
    return projects, project


def test_tiny_tapeout_project_progresses_with_real_evidence(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Tile", "tt-counter")
    guide = chip_guide(project, projects)
    assert _status(guide) == {1: "done", 2: "todo", 3: "todo", 4: "not_applicable",
                              5: "todo", 6: "blocked", 7: "blocked"}
    assert "Author is empty" in guide["stages"][1]["detail"] and guide["next"] == 2

    project = _edit(projects, project, lambda d: d["target"]["info"].update(author="Ada"))
    _job(project, projects, "sim-01", "simulation")
    _tt_build(project, projects, "asic-02")
    guide = chip_guide(project, projects)
    assert _status(guide)[3] == "done" and _status(guide)[5] == "done"
    assert "Max slew" in guide["stages"][4]["detail"]
    assert _status(guide)[6] == "todo" and guide["next"] == 6
    assert "not exported yet" in guide["stages"][5]["detail"]
    assert not guide["readyToSubmit"]

    source = Path(project.root) / "src" / "tt_um_wafersmith_counter.v"
    source.write_text(source.read_text() + "\n// edited\n")
    guide = chip_guide(project, projects)
    assert _status(guide)[3] == "todo" and "design files changed" in guide["stages"][2]["detail"]
    assert _status(guide)[5] == "todo" and _status(guide)[6] == "blocked"


def test_changed_build_settings_make_the_build_stale_but_not_the_simulation(
        tmp_path: Path) -> None:
    projects, project = _ready_tile(tmp_path)
    _job(project, projects, "sim-01", "simulation")
    _tt_build(project, projects, "asic-02")
    assert _status(chip_guide(project, projects))[5] == "done"

    project = _edit(projects, project, lambda d: d["asic"]["clock"].update(periodNs=25))
    guide = chip_guide(project, projects)
    assert _status(guide)[3] == "done"  # simulation does not read asic settings
    assert _status(guide)[5] == "todo"
    assert "settings changed since" in guide["stages"][4]["detail"]

    project = _edit(projects, project, lambda d: d["simulation"].update(trace=False))
    assert "settings changed" in chip_guide(project, projects)["stages"][2]["detail"]


def test_a_passed_review_or_proof_is_no_simulation(tmp_path: Path) -> None:
    """A clock and reset review that passed after a failed simulation made stage 3 done, with the
    words "Latest simulation passed"."""
    projects, project = _ready_tile(tmp_path)
    _job(project, projects, "cdc-01", "digital_verification")
    stage = chip_guide(project, projects)["stages"][2]
    assert stage["status"] == "todo" and stage["detail"] == "No simulation has run yet."
    _job(project, projects, "sim-02", "simulation", accepted=False)
    _job(project, projects, "cdc-03", "digital_verification")
    _job(project, projects, "formal-04", "digital_verification")
    stage = chip_guide(project, projects)["stages"][2]
    assert stage["status"] == "todo" and "did not pass" in stage["detail"]
    _job(project, projects, "sim-05", "simulation")
    assert _status(chip_guide(project, projects))[3] == "done"


def test_jobs_without_a_settings_record_do_not_count(tmp_path: Path) -> None:
    projects, project = _ready_tile(tmp_path)
    _job(project, projects, "sim-01", "simulation", settings=False)
    _job(project, projects, "asic-02", "asic_flow", settings=False, buildEvidence=ACCEPTED)
    guide = chip_guide(project, projects)
    assert _status(guide)[3] == "todo" and _status(guide)[5] == "todo"
    assert "before settings were tracked" in guide["stages"][4]["detail"]


def test_experiment_and_partial_builds_are_not_the_project_build(tmp_path: Path) -> None:
    projects, project = _ready_tile(tmp_path)
    _job(project, projects, "asic-01", "asic_flow", buildEvidence=ACCEPTED,
         experiment={"id": "exp", "trial": "t1"})
    _job(project, projects, "asic-02", "asic_flow", buildEvidence=ACCEPTED, stage="partial")
    assert chip_guide(project, projects)["stages"][4]["detail"] == "No complete build yet."


class RepoCheckRuntime:
    """Test double for tt-repo-checks.sh: reports the given result per check."""

    def __init__(self, outcome: dict[str, str]) -> None:
        self.outcome = outcome
        self.commands: list[tuple[list[str], Path]] = []

    async def run(self, command, cwd, on_output, cancel):
        from nanomuckd.runtime import ProcessResult

        self.commands.append((command, cwd))
        await on_output("[nanomuck] Icarus Verilog version 12.0 (stable) (); cocotb 2.1.0")
        for name, result in self.outcome.items():
            await on_output(f"NANOMUCK-RESULT {name} {result}")
        return ProcessResult(returncode=0)


def _netlist(project, job_id: str) -> None:
    top = project.descriptor["design"]["top"]
    final = (Path(project.root) / ".wafersmith" / "runs" / job_id / "design" / "runs" / job_id
             / "final" / "pnl")
    final.mkdir(parents=True)
    (final / f"{top}.pnl.v").write_text("module x(); endmodule\n")


def _checks(project, projects, outcome: dict[str, str], runtime=None):
    import asyncio

    from nanomuckd.targets.tt_repo_checks import run_repo_checks

    runtime = runtime or RepoCheckRuntime(outcome)
    summary = asyncio.run(run_repo_checks(project, projects, runtime, "/pdk"))
    return summary, runtime


def _last_day(monkeypatch, project, day: str) -> None:
    """Another last day to hand in for the round of this project."""
    tile = tt.target_of(project.descriptor)
    now = (tt.shuttle_of if tile else wafer_space.run_of)(project.descriptor)
    monkeypatch.setitem(tt.SHUTTLES if tile else wafer_space.RUNS, now.profile,
                        replace(now, deadline=day))


def test_only_a_checked_unmodified_export_of_the_current_build_counts(
        tmp_path: Path, monkeypatch) -> None:
    projects, project = _ready_tile(tmp_path)
    _last_day(monkeypatch, project, "2999-12-31")
    _job(project, projects, "sim-01", "simulation")
    submissions = Path(project.root) / ".wafersmith" / "submissions"
    submissions.mkdir(parents=True)
    (submissions / f"{tt.SHUTTLE}-legacy.zip").write_bytes(b"old")
    _tt_build(project, projects, "asic-02")
    _netlist(project, "asic-02")
    guide = chip_guide(project, projects)
    assert _status(guide)[6] == "todo" and "no record" in guide["stages"][5]["detail"]

    exported = export_repository(project, projects)
    guide = chip_guide(project, projects)
    assert _status(guide)[6] == "todo" and "Run the repository checks" in guide["stages"][5][
        "detail"]

    summary, runtime = _checks(project, projects, {"test": "fail", "gl_test": "pass"})
    assert summary["checks"] == {"test": {"status": "failed"}, "gl_test": {"status": "passed"},
                                 "docs": {"status": "missing"}}
    command, cwd = runtime.commands[0]
    assert command[:2] == ["bash", "tt-repo-checks.sh"] and command[3] == "/pdk"
    assert (cwd / "test" / "gate_level_netlist.v").is_file()  # the build's powered netlist
    assert cwd != Path(project.root) / exported["path"]       # a scratch copy, not the export
    guide = chip_guide(project, projects)
    assert _status(guide)[6] == "todo"
    assert "test failed; docs did not run" in guide["stages"][5]["detail"]

    _checks(project, projects, {"test": "pass", "gl_test": "pass", "docs": "pass"})
    guide = chip_guide(project, projects)
    assert _status(guide)[6] == "done" and _status(guide)[7] == "ready"
    assert guide["readyToSubmit"] and guide["next"] is None
    assert "Push it to a public GitHub repository" in guide["stages"][5]["detail"]

    # The same export after the last day: the work is done, but nothing can be handed in.
    _last_day(monkeypatch, project, "2026-11-30")
    closed = chip_guide(project, projects)
    assert _status(closed) == _status(guide) and not closed["readyToSubmit"]
    assert "Push it" not in closed["stages"][5]["detail"]
    assert closed["stages"][5]["detail"].endswith(
        "This round closed on 2026-11-30. Keep the export and look for the next round on "
        "tinytapeout.com.")
    _last_day(monkeypatch, project, "2999-12-31")

    # The last run left tt-support-tools' read-only Git files; the checks still run again.
    left = cwd / "tt" / ".git" / "objects" / "pack" / "pack-1.idx"
    left.parent.mkdir(parents=True)
    left.write_bytes(b"x")
    left.chmod(0o444)
    summary, _ = _checks(project, projects, {"test": "pass", "gl_test": "pass", "docs": "pass"})
    assert summary["exitCode"] == 0 and not left.exists()

    # Without the internet the first run installs nothing: no check ran, and it says so.
    class Offline(RepoCheckRuntime):
        async def run(self, command, cwd, on_output, cancel):
            from nanomuckd.runtime import ProcessResult

            await on_output("[nanomuck] The test requirements could not be installed; no "
                            "check ran")
            return ProcessResult(returncode=75)

    with pytest.raises(ExportError, match="requirements could not be installed.*internet"):
        _checks(project, projects, {}, Offline({}))

    # Datasheet text does not change the build, but it does change the export.
    project = _edit(projects, project, lambda d: d["target"]["info"].update(title="New"))
    guide = chip_guide(project, projects)
    assert _status(guide)[5] == "done" and _status(guide)[6] == "todo"
    assert "datasheet" in guide["stages"][5]["detail"] and _status(guide)[7] == "blocked"
    with pytest.raises(ExportError, match="Export the current build first"):
        _checks(project, projects, {"test": "pass"})

    exported = export_repository(project, projects)
    _checks(project, projects, {"test": "pass", "gl_test": "pass", "docs": "pass"})
    assert _status(chip_guide(project, projects))[6] == "done"
    info = Path(project.root) / exported["path"] / "info.yaml"
    info.write_text(info.read_text() + "# hand edit\n")
    guide = chip_guide(project, projects)
    assert _status(guide)[6] == "todo" and "info.yaml was modified" in guide["stages"][5]["detail"]

    export_repository(project, projects)
    _tt_build(project, projects, "asic-09")  # a newer accepted build
    guide = chip_guide(project, projects)
    assert _status(guide)[6] == "todo" and "older build" in guide["stages"][5]["detail"]


def test_custom_pad_ring_project_is_honest_about_submission(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Chip", "chip-padframe")
    guide = chip_guide(project, projects)
    status = _status(guide)
    assert status[1] == "done" and status[6] == "blocked" and status[7] == "blocked"
    assert "custom pad rings" in guide["stages"][5]["detail"]
    _job(project, projects, "asic-02", "asic_flow", buildEvidence=ACCEPTED)
    guide = chip_guide(project, projects)
    assert _status(guide)[4] == "done" and _status(guide)[7] == "ready"
    assert not guide["readyToSubmit"]


def test_the_second_stage_names_the_place_of_what_is_missing_and_what_it_read(
        tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Plain", "counter")
    done = chip_guide(project, projects)["stages"][1]
    clock = project.descriptor["asic"]["clock"]
    assert done["status"] == "done" and done["section"] == "asic"
    assert done["detail"] == (
        f"Read from the project file: top module {project.descriptor['design']['top']}, clock port "
        f"{clock['port']} at {clock['periodNs']} ns. Look whether this is your design.")
    project = _edit(projects, project, lambda d: d.pop("asic"))
    stage = chip_guide(project, projects)["stages"][1]
    assert stage["status"] == "todo"
    assert (stage["action"], stage["section"]) == ("tools.settings", "asic")
    assert stage["detail"] == (
        "Missing: the clock port (Project settings, part Digital ASIC build).")
    # The parts have the names that the window gives them.
    window = (Path(__file__).parents[2] / "app/src/components/ProjectSettingsPanel.tsx").read_text(
        encoding="utf-8")
    for section, title in SECTIONS.items():
        assert f'{section}: ["{title}"' in window


def test_a_tile_without_a_clock_goes_to_the_settings_and_one_without_a_name_to_the_tile(
        tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Tile", "tt-counter")
    stage = chip_guide(project, projects)["stages"][1]
    assert (stage["action"], stage["section"]) == ("tools.tinytapeout", None)
    project.descriptor["asic"].pop("clock")
    stage = chip_guide(project, projects)["stages"][1]
    assert (stage["action"], stage["section"]) == ("tools.settings", "asic")
    assert "the clock port (Project settings" in stage["detail"]
    assert "Author is empty" in stage["detail"]


def test_guide_route(tmp_path: Path) -> None:
    client = TestClient(app)
    created = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Plain", "template": "counter"})
    response = client.get("/api/v1/projects/guide",
                          params={"descriptorPath": created.json()["descriptorPath"]})
    assert response.status_code == 200
    assert _status(response.json())[1] == "todo"


def test_job_managers_record_the_settings_digest(tmp_path: Path) -> None:
    import asyncio

    from nanomuckd.adapters import NgSpiceAdapter
    from nanomuckd.events import EventHub
    from nanomuckd.jobs import JobManager
    from test_ngspice import FakeNgSpiceRuntime

    projects = ProjectService()
    project = projects.create(str(tmp_path), "RC", "rc-transient")
    manager = JobManager(NgSpiceAdapter(FakeNgSpiceRuntime(), projects), EventHub(), projects,
                         job_prefix="spice", job_kind="analog_simulation")
    job = asyncio.run(manager.create_simulation(project))
    assert job.settingsDigest == settings_digest(project.descriptor, "analog_simulation")


def test_a_project_without_a_target_is_sent_to_an_example_that_is_offered(tmp_path: Path) -> None:
    projects = ProjectService()
    guide = chip_guide(projects.create(str(tmp_path), "Plain", "counter"), projects)
    assert guide["stages"][0]["status"] == "todo"
    folder, name = RELEASE["ttihp-counter"]
    example = json.loads((Path(__file__).parents[2] / "examples" / folder / name).read_text(
        encoding="utf-8"))
    assert f"from the example {example['name']}, or" in guide["stages"][0]["detail"]


@pytest.mark.parametrize(("days", "said"), [
    (-1, "(this round closed on {day}; check wafer.space for current dates)"),
    (0, "(hand in by {day}; check wafer.space for current dates)"),
    (30, "(hand in by {day}; check wafer.space for current dates)")])
def test_the_guide_says_when_a_due_date_has_passed(tmp_path: Path, monkeypatch, days, said) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Die", "ws-chip")
    day = date.today() + timedelta(days=days)
    _last_day(monkeypatch, project, day.isoformat())
    assert wafer_space.status(project.descriptor)["closed"] is (days < 0)
    assert said.format(day=day) in chip_guide(project, projects)["stages"][0]["detail"]


def test_the_last_day_itself_is_still_open() -> None:
    assert [tt.round_closed("2026-12-16", date(2026, 12, day)) for day in (15, 16, 17)] == [
        False, False, True]
    assert not tt.round_closed(None)


def test_wafer_space_chip_is_ready_only_after_its_official_precheck(
        tmp_path: Path, monkeypatch) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Chip", "ws-chip")
    _last_day(monkeypatch, project, "2999-12-31")
    guide = chip_guide(project, projects)
    assert _status(guide) == {1: "done", 2: "done", 3: "todo", 4: "todo", 5: "todo",
                              6: "blocked", 7: "blocked"}
    assert "wafer.space GF180MCU Run 3, 0p5x0p5 slot" in guide["stages"][0]["detail"]

    _job(project, projects, "sim-01", "simulation")
    failed_precheck = {"accepted": True, "policy": "", "checks": [
        {"id": "ws_precheck", "label": "wafer.space official precheck", "status": "failed"}]}
    _job(project, projects, "asic-02", "asic_flow", buildEvidence=failed_precheck)
    assert _status(chip_guide(project, projects))[6] == "blocked"

    passed = {"accepted": True, "policy": "", "checks": [
        {"id": "ws_precheck", "label": "wafer.space official precheck", "status": "passed"}]}
    _job(project, projects, "asic-03", "asic_flow", buildEvidence=passed)
    guide = chip_guide(project, projects)
    assert _status(guide) == {1: "done", 2: "done", 3: "done", 4: "done", 5: "done",
                              6: "done", 7: "ready"}
    detail = guide["stages"][5]["detail"]
    assert detail.startswith("Submit ") and "final/gds/chip_top.gds" in detail
    assert guide["readyToSubmit"]

    # After the last day the same chip is finished, but there is nothing to hand it in to.
    _last_day(monkeypatch, project, "2026-12-16")
    closed = chip_guide(project, projects)
    assert _status(closed) == _status(guide) and not closed["readyToSubmit"]
    detail = closed["stages"][5]["detail"]
    assert "final/gds/chip_top.gds" in detail and "Submit" not in detail
    assert detail.endswith("This round closed on 2026-12-16. Keep the file and look for the next "
                           "round on wafer.space.")
    _last_day(monkeypatch, project, "2999-12-31")

    # A second build that was cancelled takes nothing away from the finished one.
    _job(project, projects, "asic-04", "asic_flow", status="cancelled")
    assert chip_guide(project, projects) == guide
    panel = wafer_space_build(project, projects)
    assert (panel["job"], panel["state"]) == ("asic-03", "ready")

    # The slack of every corner comes from the metrics file of the build: the job record does not
    # have them, so the table of the wafer.space window never appeared for a real build.
    assert wafer_space_build(project, projects)["timing"] == {"setup": {}, "hold": {}}
    final = Path(project.root) / ".wafersmith/runs/asic-03/design/runs/asic-03/final"
    final.mkdir(parents=True)
    (final / "metrics.json").write_text(json.dumps({
        "timing__setup__ws": 4.1, "timing__setup__ws__corner:nom_tt_025C_5v00": 21.5,
        "timing__setup__ws__corner:max_ss_125C_4v50": 4.1,
        "timing__hold__ws__corner:nom_tt_025C_5v00": 0.4,
        "timing__hold__ws__corner:min_ff_n40C_5v50": float("inf"),
        "timing__hold__ws__corner:max_ss_125C_4v50": 1e39,  # OpenSTA timed no path there
        "timing__setup_r2r__ws__corner:nom_tt_025C_5v00": 9.9}), encoding="utf-8")
    assert wafer_space_build(project, projects)["timing"] == {
        "setup": {"nom_tt_025C_5v00": 21.5, "max_ss_125C_4v50": 4.1},
        "hold": {"nom_tt_025C_5v00": 0.4}}
    (final / "metrics.json").write_text("[", encoding="utf-8")
    assert wafer_space_build(project, projects)["timing"] == {"setup": {}, "hold": {}}

    # A changed core makes the checked build stale: nothing counts until it is rebuilt.
    source = Path(project.root) / "src" / "chip_core.sv"
    source.write_text(source.read_text() + "\n// edited\n")
    assert _status(chip_guide(project, projects))[6] == "blocked"
