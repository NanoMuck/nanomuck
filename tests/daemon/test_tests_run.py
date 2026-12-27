"""The tests of a project one after the other (nanomuckd/tests_run.py), with the real job manager
and simulators in the hands of the test. The pauses matter most: no simulation is there then."""

from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from nanomuckd import app as service
from nanomuckd import project_tests
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.events import EventHub
from nanomuckd.jobs import JobManager
from nanomuckd.project_trust import ProjectNotTrusted
from nanomuckd.tests_run import (
    BUSY,
    SOON,
    ListBusy,
    Listed,
    ListManager,
    build_test_lists_router,
    refuse_beside,
)
from test_tests_row import NAMES, ThreeTests

IDE = {"Origin": "http://tauri.localhost"}


class Simulator:
    def __init__(self, world: World, name: str) -> None:
        self.world, self.name = world, name

    async def probe(self) -> SimpleNamespace:
        self.world.asked.append(self.name)
        await self.world.answer.wait()
        return SimpleNamespace(name=self.name, version="1.0", detail=f"{self.name} is not there.",
                               available=self.name not in self.world.missing)

    async def run(self, job, _project, cancel, on_stage, on_log) -> list:
        name = (job.test or {}).get("name", "the only one")
        self.world.ran.append(name)
        await on_stage("compile", [self.name])
        await on_stage("run", ["sim"])
        while name in self.world.held and not cancel.is_set():
            await asyncio.sleep(0.01)
        if (said := self.world.says.get(name, "PASS: 3 checks")) is None:
            raise SimulationFailed("It does not compile.")
        await on_log(said)
        return []


class World:
    """Three tests, the last one in the other simulator."""

    def __init__(self, folder: Path) -> None:
        self.files = ThreeTests(folder)
        self.files.descriptor["simulation"]["moreTests"][1]["engine"] = "icarus"
        self.project, self.root = self.files.project, self.files.made.root
        self.asked: list[str] = []
        self.ran: list[str] = []
        self.missing: set[str] = set()
        self.held: set[str] = set()
        self.says: dict[str, str | None] = {}
        self.answer, self.events = asyncio.Event(), EventHub()
        self.answer.set()
        self.simulations = JobManager(Simulator(self, "verilator"), self.events,
                                      self.files.projects)
        self.simulations.adapters["icarus"] = Simulator(self, "icarus")
        self.lists = ListManager(self.simulations, self.events, self.files.projects)

    async def run(self, which: str = "all") -> dict:
        return await self.lists.wait((await self.lists.start(self.project, which))["id"])

    async def until(self, name: str) -> dict:
        """The record as soon as this test has a run that is at work."""
        while True:
            record = self.lists.at_work(self.root) or {"tests": []}
            for test in record["tests"]:
                if test["name"] == name and test["jobId"] and test["state"] == "running":
                    return test
            await asyncio.sleep(0.01)

    def free(self) -> bool:
        return not (self.lists.active_for(self.root) or self.lists.busy(self.root)
                    or self.lists.live_ids() or self.lists.at_work(self.root))


@pytest.fixture
async def world(tmp_path: Path) -> World:
    return World(tmp_path)


def said(record: dict, key: str = "state") -> list:
    return [test[key] for test in record["tests"]]


async def test_every_test_runs_once_and_in_order(world: World) -> None:
    heard = world.events.subscribe()
    record = await world.run()
    assert world.ran == list(NAMES) == said(record, "name")
    assert (record["status"], record["pipeline"], said(record)) == ("done", None, ["ended"] * 3)
    assert record["completedAt"] and world.free() and world.lists.last(world.root) == record
    runs = [world.simulations.get(job_id) for job_id in said(record, "jobId")]
    assert [run.test["name"] for run in runs] == list(NAMES)
    assert [list(run.toolVersions) for run in runs] == [["verilator"], ["verilator"], ["icarus"]]
    for before, after in zip(runs, runs[1:], strict=False):
        assert before.completedAt <= after.createdAt, "never two at once"
    told = [event for _ in range(heard.qsize()) if (event := heard.get_nowait()).type.startswith(
        "tests.")]
    assert [event.type for event in told[-2:]] == ["tests.updated", "tests.completed"]
    assert told[-1].payload == {"tests": record}
    assert all(len(event.payload["tests"]["tests"]) == 3 for event in told)


async def test_a_failed_test_does_not_end_the_list(world: World, monkeypatch) -> None:
    world.says = {NAMES[0]: "FAIL: y is 0"}
    create = world.simulations.create_simulation

    async def refuses(project, *, test, **stop):
        if test == NAMES[1]:
            raise SimulationFailed("The file tb/reset_tb.sv is not there.")
        return await create(project, test=test, **stop)

    monkeypatch.setattr(world.simulations, "create_simulation", refuses)
    record = await world.run()
    assert (record["status"], said(record)) == ("done", ["ended", "not_started", "ended"])
    assert said(record, "error") == [None, "The file tb/reset_tb.sv is not there.", None]
    assert world.ran == [NAMES[0], NAMES[2]]


async def test_between_two_tests_the_project_is_busy_and_stop_ends_the_list(world: World) -> None:
    seen = []

    async def told(record: dict) -> None:
        if record["tests"][0]["state"] != "ended" or seen:
            return
        seen.append(record)
        assert not world.simulations.active() and not world.simulations._starting
        assert world.lists.active_for(world.root) and world.lists.busy(world.root)
        with pytest.raises(ListBusy, match=f"^{BUSY}$"):
            await world.lists.start(world.project)
        with pytest.raises(ListBusy, match=f"^{BUSY}$"):
            refuse_beside(world.lists, None, world.project)
        await world.lists.cancel(record["id"])

    started = await world.lists.start(world.project, told=told)
    record = await world.lists.wait(started["id"])
    assert seen and world.ran == [NAMES[0]]
    assert (record["status"], said(record)) == ("cancelled", ["ended", "left_out", "left_out"])
    assert world.free() and await world.lists.cancel(record["id"]) is None


async def test_stop_on_a_run_ends_the_list(world: World) -> None:
    world.held = {NAMES[1]}
    started = await world.lists.start(world.project)
    at_work = await world.until(NAMES[1])
    await world.simulations.cancel(at_work["jobId"])      # Stop in the run, not in the list
    record = await world.lists.wait(started["id"])
    assert (record["status"], said(record)) == ("cancelled", ["ended", "ended", "left_out"])
    assert "stopping" not in record
    assert world.simulations.get(at_work["jobId"]).status == "cancelled"
    assert world.ran == list(NAMES[:2])


async def test_stop_while_a_run_is_being_created(world: World, monkeypatch) -> None:
    creating, go, create = asyncio.Event(), asyncio.Event(), world.simulations.create_simulation

    async def slowly(project, *, test, **stop):
        if test == NAMES[1]:
            creating.set()
            await go.wait()
        return await create(project, test=test, **stop)

    monkeypatch.setattr(world.simulations, "create_simulation", slowly)
    world.held = {NAMES[1]}
    started = await world.lists.start(world.project)
    await creating.wait()
    assert "stopping" not in world.lists.at_work(world.root)
    assert (await world.lists.cancel(started["id"]))["stopping"] is True   # so no Stop is offered
    assert world.lists.at_work(world.root)["stopping"] is True
    go.set()
    record = await asyncio.wait_for(world.lists.wait(started["id"]), 5)
    assert (record["status"], said(record)) == ("cancelled", ["ended", "ended", "left_out"])
    assert world.simulations.get(record["tests"][1]["jobId"]).status == "cancelled"


async def test_stop_while_the_simulators_are_asked(world: World) -> None:
    world.answer.clear()
    start = asyncio.create_task(world.lists.start(world.project))
    while not world.asked:
        await asyncio.sleep(0)
    [list_id] = world.lists.live_ids()
    assert world.lists.at_work(world.root) is None and world.lists.busy(world.root)
    await world.lists.cancel(list_id)
    world.answer.set()
    record = await world.lists.wait((await start)["id"])
    assert (record["status"], said(record), world.ran) == ("cancelled", ["left_out"] * 3, [])
    assert not world.simulations.list()


async def test_the_failed_ones_run_again_after_a_change(world: World) -> None:
    world.says = {NAMES[1]: "FAIL: y is 0"}
    await world.run()
    world.ran.clear()
    world.asked.clear()
    world.files.change("src/counter.sv")
    record = await world.run("failed")
    assert world.ran == said(record, "name") == [NAMES[1]], "the others are only out of date"
    world.says = {}
    await world.run("failed")
    assert set(world.asked) == {"verilator"}, "no simulator that none of them needs"
    with pytest.raises(ListBusy, match="^No test has to run again.$"):
        await world.lists.start(world.project, "failed")
    assert world.free()


async def test_a_missing_simulator_starts_nothing(world: World) -> None:
    world.missing = {"icarus"}
    with pytest.raises(SimulationFailed) as refused:
        await world.lists.start(world.project)
    assert str(refused.value) == ('Icarus is not ready, and the test "Random steps" needs it. '
                                  "icarus is not there.")
    assert world.free() and world.ran == [] and not world.simulations.list()
    assert world.asked == ["verilator", "icarus"], "each is asked once"


async def test_a_request_that_goes_away_leaves_the_project_free(world: World) -> None:
    world.answer.clear()
    start = asyncio.create_task(world.lists.start(world.project))
    while not world.asked:
        await asyncio.sleep(0)
    start.cancel()
    with pytest.raises(asyncio.CancelledError):
        await start
    assert world.free()


async def test_no_list_beside_a_run_of_the_same_project(world: World) -> None:
    world.held = {NAMES[1], "the only one"}
    job = await world.simulations.create_simulation(world.project, test=NAMES[1])
    with pytest.raises(ListBusy, match=f"^{BUSY}$"):
        await world.lists.start(world.project)
    await world.simulations.cancel(job.id)
    await world.simulations.wait(job.id)
    # A trial of an experiment is no test of the project.
    trial = await world.simulations.create_simulation(
        world.project, test=NAMES[1], experiment={"id": "exp-1", "candidate": "a"})
    assert not world.lists.busy(world.root)
    await world.simulations.cancel(trial.id)
    await world.simulations.wait(trial.id)


def test_one_run_does_not_take_the_place_of_a_list(tmp_path: Path) -> None:
    """A build that is about to run several tests could not begin its list any more. With one test
    nothing is refused, as before."""
    world, soon = ThreeTests(tmp_path), SimpleNamespace(tests_to_come=lambda _root: True)
    nothing = SimpleNamespace(active_for=lambda _root: False)
    with pytest.raises(ListBusy, match=f"^{SOON}$"):
        refuse_beside(nothing, soon, world.project)
    refuse_beside(nothing, soon, world.made)
    refuse_beside(nothing, SimpleNamespace(tests_to_come=lambda _root: False), world.project)


async def test_the_list_is_in_no_file(world: World) -> None:
    record = await world.run()
    root = Path(world.root)
    held = [path for path in root.rglob("*") if record["id"] in path.name or (
        path.is_file() and record["id"] in path.read_text(encoding="utf-8", errors="replace"))]
    assert held == []


async def test_a_list_that_nobody_can_follow_ends(world: World) -> None:
    """The record of the build cannot be written any more."""
    world.held = {NAMES[0]}

    async def told(record: dict) -> None:
        if record["tests"][0]["jobId"]:
            raise OSError("The disk is full.")

    started = await world.lists.start(world.project, told=told)
    with pytest.raises(OSError, match="The disk is full"):
        await world.lists.wait(started["id"])
    record = world.lists.last(world.root)
    assert (record["status"], said(record)) == ("cancelled", ["ended", "left_out", "left_out"])
    ended = await asyncio.wait_for(world.simulations.wait(record["tests"][0]["jobId"]), 5)
    assert ended.status == "cancelled" and world.free()


# ------------------------------------------------------------------------------------ the routes


async def test_the_routes(world: World) -> None:
    """One question for the whole project. What cannot start is not asked, and it is looked at
    again behind the question."""
    asked, soon, trusted = [], [], [False]

    def require_trust(project) -> None:
        if not trusted[0]:
            raise ProjectNotTrusted(project.root, "Several", project.descriptorPath)

    async def ask_before(project, kind, anyway) -> None:
        asked.append((project.root, kind, anyway))

    app = FastAPI()
    app.include_router(build_test_lists_router(
        world.lists, SimpleNamespace(tests_to_come=lambda _root: bool(soon)), world.files.projects,
        SimpleNamespace(require_trust=require_trust), ask_before))
    path = "/api/v1/test-lists"
    body = {"descriptorPath": world.files.made.descriptorPath}
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://it") as web:
        assert (await web.get(path, params=body)).json() is None
        with pytest.raises(ProjectNotTrusted):   # the service answers it with the question
            await web.post(path, json=body)
        trusted[0] = True
        soon.append(1)
        refused = await web.post(path, json=body)
        assert (refused.status_code, refused.json()["detail"], asked) == (409, SOON, [])
        soon.clear()
        world.held = set(NAMES)
        world.files.save()  # what the route starts stands in the project file
        started = await web.post(path, json={**body, "anyway": True})
        assert started.status_code == 202 and asked == [(world.root, "simulation", True)]
        record = started.json()
        assert [test["name"] for test in record["tests"]] == list(NAMES)
        refused = await web.post(path, json=body)
        assert (refused.status_code, refused.json()["detail"]) == (409, BUSY) and len(asked) == 1
        assert (await web.get(path, params=body)).json()["id"] == record["id"]
        assert (await web.post(f"{path}/{record['id']}/cancel")).status_code == 200
        await world.lists.wait(record["id"])
        assert (await web.post(f"{path}/{record['id']}/cancel")).status_code == 404
        assert (await web.get(path, params=body)).json()["status"] == "cancelled"
        nothing = await web.post(path, json={**body, "which": "failed"})
        assert (nothing.status_code, nothing.json()["detail"]) == (409,
                                                                   "No test has to run again.")
        assert (await web.get(path, params={"descriptorPath": "C:/gone/x.sbproj"})
                ).status_code == 400
        # A build that begins while the person reads the question.

        async def slow_question(*_args) -> None:
            soon.append(1)

        app.router.routes.clear()
        app.include_router(build_test_lists_router(
            world.lists, SimpleNamespace(tests_to_come=lambda _root: bool(soon)),
            world.files.projects, SimpleNamespace(require_trust=require_trust), slow_question))
        refused = await web.post(path, json=body)
        assert (refused.status_code, refused.json()["detail"]) == (409, SOON) and world.free()


def test_the_service_knows_the_pause_between_two_tests(tmp_path: Path, monkeypatch) -> None:
    """No simulation is there then: every place that asks what runs has to ask for the list."""
    world = ThreeTests(tmp_path)
    root, body = world.made.root, {"descriptorPath": world.made.descriptorPath}
    monkeypatch.setattr(service.project_trust, "require_trust", lambda _project: None)
    monkeypatch.setattr(service, "trusted_suite_request", lambda _http: None)
    assert not service.project_jobs_active(root)
    listed = Listed("tl-pause", world.project, asyncio.Event(), None, {
        "id": "tl-pause", "status": "running", "pipeline": None, "tests": [
            {"name": NAMES[0], "jobId": "sim-1", "state": "ended", "error": None},
            {"name": NAMES[1], "jobId": None, "state": "waiting", "error": None}]})
    monkeypatch.setitem(service.test_lists._at_work, root, listed)
    assert service.project_jobs_active(root) and service.toolchain_project_busy(root)
    assert "The tests of Several are running" in service.toolchain_activity()
    seen = [item for item in service.service_life.holds() if item.id == "tl-pause"]
    assert [(item.kind, item.projectRoot) for item in seen] == [("job", root)]
    client = TestClient(service.app, headers=IDE)
    refused = client.post("/api/v1/simulations", json=body)
    assert (refused.status_code, refused.json()["detail"]) == (409, BUSY)
    refused = client.post("/api/v1/pipelines", json=body)
    assert refused.status_code == 409 and refused.json()["detail"] == (
        "The tests of this project are running. Wait for them, or press Stop.")
    refused = client.post("/api/v1/suite/install", json={
        **body, "approved": True, "tool": "yosys", "version": "0.62"})
    assert refused.status_code == 409 and "Stop all IDE runs" in refused.json()["detail"]
    # The run on which Stop was pressed has just ended: the person means what still runs.
    client.post("/api/v1/jobs/sim-1/cancel")
    assert listed.cancel.is_set()


def test_the_routes_start_the_tests_that_the_project_file_names(tmp_path: Path, monkeypatch
                                                               ) -> None:
    """One test by its name, and a build with all of them. Each route opens the file itself."""
    files, started = ThreeTests(tmp_path), []
    files.descriptor["simulation"]["moreTests"][1]["engine"] = "icarus"
    files.save()

    async def create(self, project, *, test, adapter, seed) -> None:
        assert seed is None
        started.append((project_tests.named(project.descriptor, test).settings["top"],
                        adapter is self.adapters["icarus"]))
        raise SimulationFailed("only looked at")

    async def start(_self, project, **_how) -> dict:
        return {"tests": [test.name for test in project_tests.tests_of(project.descriptor)]}

    async def nothing_against(*_given) -> None:
        return None

    monkeypatch.setattr(service.project_trust, "require_trust", lambda _project: None)
    monkeypatch.setattr(service, "refuse_impossible", nothing_against)
    # On the objects: another test that did so leaves the real ones there, in front of the class.
    monkeypatch.setattr(service.jobs, "create_simulation", create.__get__(service.jobs))
    monkeypatch.setattr(service.pipelines, "start", start.__get__(service.pipelines))
    client = TestClient(service.app, headers=IDE)
    body = {"descriptorPath": files.made.descriptorPath, "anyway": True}
    for more, seen in (({"test": "random steps"}, ("random_tb", True)), ({"test": NAMES[1]}, (
            "reset_tb", False)), ({}, ("counter_tb", False))):
        answer = client.post("/api/v1/simulations", json=body | more)
        assert (answer.status_code, answer.json()["detail"], started.pop()) == (
            409, "only looked at", seen)
    unknown = client.post("/api/v1/simulations", json=body | {"test": "Gone"})
    assert (unknown.status_code, started) == (404, [])
    build = client.post("/api/v1/pipelines", json=body)
    assert (build.status_code, build.json()) == (202, {"tests": list(NAMES)})


def test_the_list_at_work_reaches_all_that_show_the_tests(tmp_path: Path, monkeypatch) -> None:
    world = ThreeTests(tmp_path)
    record = {"id": "tl-1", "status": "running", "pipeline": None, "tests": []}
    monkeypatch.setitem(service.test_lists._at_work, world.made.root, Listed(
        "tl-1", world.project, asyncio.Event(), None, record))
    seen = []

    def reads(*_given, at_work, **_more) -> dict:
        seen.append(at_work())
        return {}

    monkeypatch.setattr("nanomuckd.overview.overview", reads)
    monkeypatch.setattr(service, "build_pipeline", reads)
    monkeypatch.setattr(service, "start_question", lambda *given: seen.append(given[-1]()) or [])
    client, where = TestClient(service.app, headers=IDE), {
        "descriptorPath": world.made.descriptorPath}
    assert client.get("/api/v1/projects/overview", params=where).status_code == 200
    assert client.get("/api/v1/pipelines/latest", params=where).status_code == 200
    asyncio.run(service.ask_before(world.made, "simulation", False))
    assert seen == [record] * 3
