"""Where two clocks could be claimed for one: experiments, Problems, the log of a build, and the
route that the window asks before it changes the period."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd import app as service
from nanomuckd import timing_file
from nanomuckd.experiments import ExperimentConflict
from nanomuckd.projects import ProjectService
from test_experiments import (  # noqa: F401
    FakeFlowRuntime,
    auto_floorplan_project,
    build,
    pdk,
    request,
    settle,
)

FIXED = "create_clock -name clk -period 10 [get_ports clk]\n"
FOLLOWS = "create_clock -name clk -period $::env(CLOCK_PERIOD) [get_ports clk]\n"
PERIODS = [{"id": "asic.clock.periodNs", "values": [8, 12]}]


def with_file(tmp_path: Path, projects: ProjectService, text: str):
    project = auto_floorplan_project(tmp_path, projects)
    (Path(project.root) / "constraints/counter.sdc").write_text(text, encoding="utf-8")
    return project


def period_of(manager, project) -> dict:
    asic = next(w for w in manager.catalogue(project)["workflows"] if w["id"] == "asic")
    return next(p for p in asic["parameters"] if p["id"] == "asic.clock.periodNs")


async def test_periods_are_not_compared_while_the_file_sets_one(tmp_path: Path, pdk) -> None:  # noqa: F811
    projects = ProjectService()
    runtime = FakeFlowRuntime()
    manager, _, _ = build(runtime, projects)
    project = with_file(tmp_path, projects, "# clock\n" + FIXED)
    said = period_of(manager, project)
    assert not said["applicable"] and said["caution"] is None
    assert said["note"] == (
        "The timing file constraints/counter.sdc sets the clock itself, in line 2 (10 ns). Every "
        "build would get the same clock. To compare several, write -period $::env(CLOCK_PERIOD) "
        "there: then the file takes the settings.")
    plan = manager.plan(project, request(project, parameters=PERIODS))
    assert plan["runCount"] == 0 and said["note"] in " ".join(plan["errors"])
    # The other settings can still be compared.
    assert manager.plan(project, request(project))["errors"] == []


async def test_periods_are_compared_when_the_file_takes_the_settings(tmp_path: Path, pdk) -> None:  # noqa: F811
    projects = ProjectService()
    runtime = FakeFlowRuntime()
    manager, _, _ = build(runtime, projects)
    project = with_file(tmp_path, projects, FOLLOWS)
    said = period_of(manager, project)
    assert said["applicable"] and said["caution"] is None
    record = await manager.create(project, request(project, parameters=PERIODS))
    record = await settle(manager, project, record.id)
    assert [call["config"]["CLOCK_PERIOD"] for call in runtime.calls][1:] == [8, 12]
    # The same record beside a file with a number, as an older version could make it.
    snapshot = Path(project.root) / record.inputs.directory / "constraints/counter.sdc"
    snapshot.write_text(FIXED, encoding="utf-8")
    candidate = manager._candidate(manager.get(project, record.id), "c01")  # noqa: SLF001
    candidate.status = "failed"
    with pytest.raises(ExperimentConflict, match="Then start a new experiment"):
        await manager.retry(project, record.id, "c01")
    (Path(project.root) / "constraints/counter.sdc").write_text(FIXED, encoding="utf-8")
    preview = manager.promotion_preview(project, record.id, "c02")
    assert any("that changes the file too" in one for one in preview["blockers"])


@pytest.mark.parametrize("text, note, caution", [
    ("set p $::env(CLOCK_PERIOD)\ncreate_clock -period $p [get_ports clk]\n", None, True),
    ("source more.sdc\n", None, True),
    ("set p 7\ncreate_clock -period $p [get_ports clk]\n", "in line 2. Every build", False),
    ("set_max_fanout 10 [current_design]\n", "sets no clock", False),
], ids=["perhaps", "another file", "another number", "no clock"])
def test_what_is_not_known_is_said_and_not_refused(tmp_path: Path, pdk, text, note,  # noqa: F811
                                                   caution) -> None:
    projects = ProjectService()
    manager, _, _ = build(FakeFlowRuntime(), projects)
    said = period_of(manager, with_file(tmp_path, projects, text))
    assert said["applicable"] is (note is None) and bool(said["caution"]) is caution
    assert (note or "") in (said["note"] or "")


def two(tmp_path: Path, projects: ProjectService, text: str = FIXED, period: float = 12):
    project = with_file(tmp_path, projects, text)
    changed = json.loads(json.dumps(project.descriptor))
    changed["asic"]["clock"]["periodNs"] = period
    return projects.save_settings(project.descriptorPath, project.descriptor, changed)


@pytest.mark.parametrize("text, there", [(FIXED, True), (FOLLOWS, False)])
async def test_a_build_with_two_clocks_says_so_in_its_log(tmp_path: Path, pdk, text,  # noqa: F811
                                                          there) -> None:
    projects = ProjectService()
    _, jobs, _ = build(FakeFlowRuntime(), projects)
    job = await jobs.create(two(tmp_path, projects, text))
    while jobs.get(job.id).status in {"queued", "running"}:
        await asyncio.sleep(0.01)
    log = "\n".join(jobs.get(job.id).logs)
    assert ("The clock stands in two places: the settings say 12 ns" in log) is there
    assert (timing_file.WHICH in log) is there


def test_problems_shows_the_two_clocks_with_the_line(tmp_path: Path) -> None:
    from nanomuckd.start_checks import open_points

    projects = ProjectService()
    rows = open_points(two(tmp_path, projects), projects)
    assert [(row["file"], row["line"], row["severity"]) for row in rows if row.get("clocks")] == [
        ("constraints/counter.sdc", 1, "warning")]
    (tmp_path / "Exp" / "constraints/counter.sdc").write_text(FOLLOWS, encoding="utf-8")
    assert not [row for row in open_points(projects.open(next((tmp_path / "Exp").glob(
        "*.nanomuck")).as_posix()), projects) if row.get("clocks")]


def test_every_page_names_the_clock_that_the_chip_gets(tmp_path: Path) -> None:
    """The settings say 12 ns and the file 10 ns: the person may leave it so."""
    from nanomuckd.guide import chip_guide
    from nanomuckd.overview import overview
    from nanomuckd.pipeline import build_pipeline

    projects = ProjectService()
    project = two(tmp_path, projects)

    def pages() -> tuple:
        stage = next(one for one in build_pipeline(project, projects)["stages"]
                     if one["id"] == "inputs")
        text = chip_guide(project, projects)["stages"][1]["detail"]
        return [(one["label"], one["value"]) for one in stage["metrics"]], text

    metrics, text = pages()
    assert metrics == [("Clock clk", 10)] and "clock port clk at 10 ns" in text
    rows = overview(project, projects)["problems"]
    assert [row["line"] for row in rows if row.get("clocks")] == [1]   # the window needs the word
    file = Path(project.root) / "constraints/counter.sdc"
    file.write_text(FOLLOWS, encoding="utf-8")
    metrics, text = pages()
    assert metrics == [("Clock clk", 12)] and "clock port clk at 12 ns" in text
    # A period that the file works out is known to nobody here.
    file.write_text("create_clock -name clk -period $p [get_ports clk]\n", encoding="utf-8")
    metrics, text = pages()
    assert metrics == [] and "clock port clk (constraints/counter.sdc sets its period)" in text


def test_the_route_answers_from_the_text_of_the_editor_and_writes_nothing(tmp_path: Path) -> None:
    project = two(tmp_path, ProjectService())
    file = Path(project.root) / "constraints/counter.sdc"
    client = TestClient(service.app, headers={"origin": "http://localhost:1420"})
    body = {"descriptorPath": project.descriptorPath, "text": "# typed\n" + FIXED, "periodNs": 9}
    answer = client.post("/api/v1/projects/timing-file", json=body)
    assert answer.status_code == 200, answer.text
    said = answer.json()
    assert said["change"]["line"] == 2 and said["change"]["text"].startswith("# typed\n")
    assert said["two"]["settingsNs"] == 12 and file.read_text(encoding="utf-8") == FIXED
    assert client.post("/api/v1/projects/timing-file", json=body | {"periodNs": 0}
                       ).status_code == 422
