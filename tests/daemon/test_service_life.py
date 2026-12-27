"""When the background service ends itself (nanomuckd/service_life.py): with the last window when
nothing runs, after the work otherwise, and never too early. The last tests use the real service."""

from __future__ import annotations

import asyncio
import contextlib
import os
import subprocess
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from nanomuckd import service_life
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.events import EventHub
from nanomuckd.flows import FlowFailed
from nanomuckd.jobs import FlowJobManager, JobManager
from nanomuckd.pipeline_runs import PipelineManager
from nanomuckd.tests_run import ListManager
from nanomuckd.updates.activity import ActivityMonitor, Reason, manager_sources
from pipeline_fixtures import CLASSIC_STAGES, new_project
from test_service_start import free_port, start_service, stop_tree
from test_tests_row import NAMES, ThreeTests

GONE = 0xFFFFFFF0                       # no process of Windows has a number like this


class World:
    """The service's surroundings in the hands of the test: what runs, which windows are open."""

    def __init__(self, *, managed: bool = True) -> None:
        self.running: list[Reason] = []
        self.sockets = 0
        self.outside: list[str] = []
        self.ended = 0
        self.stopped = 0
        self.looks = 0
        self.may_look = 0
        self.stopping: asyncio.Event | None = None
        self.shell = os.getpid()         # a process that lives as long as the test
        self.life = service_life.ServiceLife(
            ActivityMonitor({"work": lambda: list(self.running)}),
            self.shell if managed else None,
            windows=lambda: self.sockets, outside_tools=lambda: self.outside,
            stop_work=self.stop_work, end_process=self.end_process, sleep=self.sleep)

    async def stop_work(self) -> None:
        self.stopped += 1
        if self.stopping is not None:
            await self.stopping.wait()
        self.running = [reason for reason in self.running if reason.kind != "job"]

    def end_process(self) -> None:
        self.ended += 1

    async def sleep(self, seconds: float) -> None:
        if seconds == service_life.LOOK_SECONDS:
            self.looks += 1
            if self.looks > self.may_look:
                await asyncio.Event().wait()
        await asyncio.sleep(0)

    async def look(self, times: int) -> None:
        """The watch looks so many times, and the end that it decided has come."""
        self.looks, self.may_look = 0, times
        watch = asyncio.create_task(self.life.watch())
        for _ in range(4 * times + 10):
            await asyncio.sleep(0)
        await self.settle()
        watch.cancel()

    async def settle(self) -> None:
        if self.life.state == "ending":
            await asyncio.sleep(0.3)


def reason(kind: str = "job", name: str = "asic-1") -> Reason:
    return Reason(kind=kind, id=name, summary=f"Stopwatch: {name} is running")


async def test_an_idle_service_ends_when_its_window_closes() -> None:
    world = World()
    assert await world.life.end(world.shell, "finish") == "ending"
    assert world.ended == 0, "the answer goes out first"
    await world.settle()
    assert world.ended == 1 and world.stopped == 0
    assert await world.life.end(world.shell, "finish") == "ending"      # asked again: one end
    await asyncio.sleep(0.3)
    assert world.ended == 1


@pytest.mark.parametrize("state", ["is running", "is waiting to start"])
async def test_a_running_build_is_finished_first_and_then_the_service_ends(state) -> None:
    world = World()
    world.running = [Reason(kind="job", id="asic-1", summary=f"Stopwatch: chip build {state}")]
    assert await world.life.end(world.shell, "finish") == "finishing"
    await world.look(50)
    assert world.ended == 0 and world.stopped == 0
    world.running = []
    await world.look(2)
    assert world.ended == 0
    await world.look(1)
    assert world.ended == 1


async def test_a_pause_between_two_builds_is_not_the_end() -> None:
    world = World()
    world.running = [reason()]
    await world.life.end(world.shell, "finish")
    for _ in range(4):
        world.running = []
        await world.look(2)
        world.running = [reason(name="asic-2")]
        await world.look(1)
    assert world.life.state == "running"


@pytest.mark.parametrize(("kind", "holds"), [
    ("job", True), ("pipeline", True), ("toolchain_install", True), ("runtime_setup", True),
    ("unknown", True), ("terminal", False)])
async def test_what_holds_the_service(kind, holds) -> None:
    world = World()
    world.running = [reason(kind)]
    assert await world.life.end(world.shell, "finish") == ("finishing" if holds else "ending")


async def test_a_tool_holds_it_only_in_a_window_of_its_own() -> None:
    """The person sees that window and may have a drawing in it."""
    world = World()
    world.running, world.outside = [reason("native_tool", "tool-1")], ["tool-1"]
    assert await world.life.end(world.shell, "finish") == "finishing"
    world = World()
    world.running, world.outside = [reason("native_tool", "embed-1")], ["tool-1"]
    assert await world.life.end(world.shell, "finish") == "ending"


async def test_an_unreadable_source_counts_as_work() -> None:
    world = World()
    world.life._monitor.sources["work"] = lambda: 1 / 0
    assert await world.life.end(world.shell, "finish") == "finishing"


async def test_a_stop_ends_the_work_and_then_the_service() -> None:
    world = World()
    world.running, world.stopping = [reason()], asyncio.Event()
    assert await world.life.end(world.shell, "stop") == "stopping"
    await world.look(50)
    assert world.ended == 0, "the finished steps are still being saved"
    world.stopping.set()
    await asyncio.sleep(0.01)
    await world.settle()
    assert world.ended == 1 and world.stopped == 1


async def test_an_installation_beside_a_stopped_build_is_finished() -> None:
    world = World()
    world.running = [reason(), reason("toolchain_install", "install-1")]
    world.stopping = asyncio.Event()
    assert await world.life.end(world.shell, "stop") == "stopping"
    world.stopping.set()
    await world.look(50)
    assert world.ended == 0
    world.running = []
    await world.look(3)
    assert world.ended == 1


async def test_a_stop_counts_although_another_window_is_open() -> None:
    world = World()
    world.running, world.sockets = [reason()], 1
    assert await world.life.end(world.shell, "stop") == "in_use"
    await asyncio.sleep(0.01)
    assert world.stopped == 1 and world.running == []
    await world.look(50)
    assert world.ended == 0
    world.sockets = 0
    await world.look(3)
    assert world.ended == 1


async def test_an_update_ends_the_service_while_its_own_window_is_still_connected() -> None:
    """The installer follows at once, so the page is still there. A second window counts."""
    world = World()
    world.sockets = 1
    assert await world.life.end(world.shell, "finish", connected=1) == "ending"
    world = World()
    world.sockets = 2
    assert await world.life.end(world.shell, "finish", connected=1) == "in_use"


async def test_a_window_can_join_while_a_build_is_being_stopped() -> None:
    world = World()
    world.running, world.stopping = [reason()], asyncio.Event()
    await world.life.end(world.shell, "stop")
    world.life.register(world.shell)
    assert world.life.state == "running"
    world.stopping.set()
    await world.look(50)
    assert world.ended == 0


async def test_a_window_that_comes_back_keeps_the_service() -> None:
    world = World()
    world.running = [reason()]
    await world.life.end(world.shell, "finish")
    await world.look(2)
    world.life.register(world.shell)
    world.running = []
    await world.look(50)
    assert world.ended == 0
    assert await world.life.end(world.shell, "finish") == "ending"


async def test_a_second_living_window_keeps_it_and_a_crashed_one_does_not() -> None:
    world = World()
    other = subprocess.Popen([sys.executable, "-c", "input()"], stdin=subprocess.PIPE)
    try:
        world.life.register(other.pid)
        assert await world.life.end(world.shell, "finish") == "in_use"
        await world.look(50)
        assert world.ended == 0
    finally:
        stop_tree(other)
    await world.look(3)
    assert world.ended == 1


async def test_a_crashed_window_is_noticed() -> None:
    crashed = subprocess.Popen([sys.executable, "-c", "pass"])
    crashed.wait(timeout=60)
    world = World()
    world.life._shells = {crashed.pid: service_life.ShellProcess(crashed.pid)}
    await world.look(2)
    assert world.ended == 0
    await world.look(1)
    assert world.ended == 1


def test_a_process_is_known_by_more_than_its_number() -> None:
    assert service_life.ShellProcess(os.getpid()).alive()
    assert not service_life.ShellProcess(GONE).alive()
    process = subprocess.Popen([sys.executable, "-c", "input()"], stdin=subprocess.PIPE)
    seen = service_life.ShellProcess(process.pid)
    assert seen.alive()
    stop_tree(process)
    assert not seen.alive()
    seen.close()
    assert not seen.alive()


async def test_a_living_window_without_a_connection_is_never_left() -> None:
    """Minimised, asleep, or slow to show its first page."""
    world = World()
    await world.look(100)
    assert world.ended == 0 and world.life.state == "running"


async def test_one_look_that_fails_does_not_end_the_watch() -> None:
    world = World()
    world.life._shells.clear()
    world.life._outside_tools = lambda: 1 / 0
    await world.look(10)
    assert world.ended == 0
    world.life._outside_tools = lambda: []
    await world.look(3)
    assert world.ended == 1


async def test_a_service_started_by_hand_is_never_ended() -> None:
    world = World(managed=False)
    world.life.register(world.shell)
    assert await world.life.end(world.shell, "stop") == "not_ours"
    await world.look(50)
    assert world.ended == 0 and world.stopped == 0


def test_the_number_of_the_program_is_not_inherited(monkeypatch) -> None:
    monkeypatch.setenv(service_life.SHELL_PID, "4242")
    assert service_life.first_shell() == 4242
    assert service_life.SHELL_PID not in os.environ
    for text in (None, "", "0", "-5", "x", "1 2"):
        if text is not None:
            monkeypatch.setenv(service_life.SHELL_PID, text)
        assert service_life.first_shell() is None, text


# ------------------------------------------------------------------------------ stopping the work


class Jobs:
    """A job manager: its jobs end some moments after they were cancelled."""

    def __init__(self, order: list[str], *names: str, kind: str = "asic_flow") -> None:
        self.order = order
        self._jobs = {name: SimpleNamespace(id=name, status="running", kind=kind)
                      for name in names}

    async def cancel(self, job_id: str) -> None:
        self.order.append(job_id)
        if job_id == "broken":
            raise RuntimeError("it does not answer")
        asyncio.get_running_loop().call_later(0.05, self.finish, job_id)

    def finish(self, job_id: str) -> None:
        self._jobs[job_id].status = "cancelled"


class Runs:
    """The pipelines, and the experiments."""

    def __init__(self, order: list[str], *names: str, jobs: Jobs | None = None) -> None:
        self.order, self.live, self.jobs = order, set(names), jobs
        self._records = {name: SimpleNamespace(
            id=name, projectRoot="C:/chips/a", descriptorPath="a.sbproj",
            candidates=[SimpleNamespace(jobId=None)]) for name in names}

    def live_ids(self) -> set[str]:
        return set(self.live)

    def is_live(self, name: str) -> bool:
        return name in self.live

    async def cancel(self, *given) -> None:
        self.order.append(given[-1])
        if self.jobs is None:
            self.live.discard(given[-1])
            return
        # The experiment was creating its next job at this moment.
        assert given[0].root == "C:/chips/a"
        self.jobs._jobs["late"] = SimpleNamespace(id="late", status="running", kind="asic_flow")
        self._records[given[-1]].candidates.append(SimpleNamespace(jobId="late"))
        asyncio.get_running_loop().call_later(0.1, self.live.discard, given[-1])


async def test_stop_cancels_pipelines_before_jobs_and_never_an_installation() -> None:
    order: list[str] = []
    builds, installs = Jobs(order, "asic-1", "broken", "asic-2"), Jobs(order, "install-1")
    toolchain = Jobs(order, "bundle-1", kind="toolchain_install")
    began = time.monotonic()
    await service_life.stop_all(
        pipelines=Runs(order, "run-1"), experiments=Runs(order, "exp-1", jobs=builds),
        managers=lambda: (builds, installs, toolchain), installs=[installs, None], limit=1.5)
    assert order == ["run-1", "exp-1", "asic-1", "broken", "asic-2", "late"]
    assert time.monotonic() - began >= 1.5, "one that does not end is waited for, up to the limit"
    assert builds._jobs["late"].status == builds._jobs["asic-2"].status == "cancelled"


async def test_what_a_new_window_starts_during_a_stop_is_not_stopped() -> None:
    order: list[str] = []
    builds = Jobs(order, "asic-1")
    stop = asyncio.create_task(service_life.stop_all(
        pipelines=Runs(order), experiments=Runs(order), managers=lambda: [builds]))
    await asyncio.sleep(0.01)
    builds._jobs["asic-9"] = SimpleNamespace(id="asic-9", status="running", kind="asic_flow")
    await asyncio.wait_for(stop, 5)
    assert order == ["asic-1"] and builds._jobs["asic-9"].status == "running"


# ------------------------------------------------------------- work that is only just beginning


class SlowTool:
    """The tools answer when the test says so. A run takes a moment, or ends when it is
    cancelled."""

    id = "librelane"

    def __init__(self, *, available: bool = True) -> None:
        self.available, self.ran = available, []
        self.asked, self.answer = asyncio.Event(), asyncio.Event()

    async def probe(self, *_) -> SimpleNamespace:
        self.asked.set()
        await self.answer.wait()
        return SimpleNamespace(available=self.available, toolAvailable=self.available,
                               name="tool", version="1", detail="no tool")

    async def run(self, job, _project, cancel, _on_stage, _on_log) -> list:
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(cancel.wait(), 0.2)
        self.ran.append((job.id, "stopped" if cancel.is_set() else "to its end"))
        return []


class Real(World):
    """The same surroundings with the real managers in them."""

    def __init__(self, folder: Path, *, available: bool = True) -> None:
        super().__init__()
        projects, self.project = new_project(folder)
        self.tool, events = SlowTool(available=available), EventHub()
        self.simulations = JobManager(self.tool, events, projects)
        self.builds = FlowJobManager(self.tool, events, projects, CLASSIC_STAGES)
        self.lists = ListManager(self.simulations, events, projects)
        self.pipelines = PipelineManager(projects, events, self.simulations,
                                         {"librelane": self.builds},
                                         SimpleNamespace(get=lambda _id: self.tool), self.lists)
        managers = (self.simulations, self.builds)
        self.life._monitor = ActivityMonitor(manager_sources(
            job_managers=lambda: managers, pipelines=self.pipelines, test_lists=self.lists))
        self.life._stop_work = lambda: service_life.stop_all(
            pipelines=self.pipelines, experiments=Runs([]), managers=lambda: managers,
            test_lists=self.lists)

    def hang(self) -> list[int]:
        """Linux gives no answer any more, until the question is ended. Says how often it was."""
        ended: list[int] = []

        def end_questions() -> None:
            ended.append(len(ended))
            self.tool.available = False    # "no answer" reads as: this tool is not there
            self.tool.answer.set()

        managers = (self.simulations, self.builds)
        self.life._stop_work = lambda: service_life.stop_all(
            pipelines=self.pipelines, experiments=Runs([]), managers=lambda: managers,
            end_questions=end_questions, patience=0.6)
        return ended

    async def begin(self, kind: str) -> tuple[JobManager | FlowJobManager, asyncio.Task]:
        """A run was started, and its tools are still being asked."""
        manager = self.simulations if kind == "simulation" else self.builds
        create = manager.create_simulation if kind == "simulation" else manager.create
        task = asyncio.create_task(create(self.project))
        await self.tool.asked.wait()
        return manager, task


STARTS = {"simulation": "p: RTL simulation is starting",
          "build": "p: chip build (ASIC flow) is starting"}


@pytest.mark.parametrize("kind", STARTS)
async def test_a_run_that_is_only_just_starting_is_finished_first(tmp_path, kind) -> None:
    world = Real(tmp_path)
    manager, start = await world.begin(kind)
    [seen] = world.life.holds()
    assert (seen.kind, seen.summary, seen.projectRoot) == (
        "job", STARTS[kind], world.project.root)
    assert await world.life.end(world.shell, "finish") == "finishing"
    world.tool.answer.set()
    job = await start
    assert [item.id for item in world.life.holds()] == [seen.id] == [job.id], "one run, one line"
    assert (await manager.wait(job.id)).status == "succeeded"
    assert world.tool.ran == [(job.id, "to its end")] and world.ended == 0
    await world.look(service_life.LOOKS)
    assert world.ended == 1


@pytest.mark.parametrize("kind", STARTS)
async def test_a_stop_reaches_a_run_that_is_only_just_starting(tmp_path, kind) -> None:
    world = Real(tmp_path)
    manager, start = await world.begin(kind)
    assert await world.life.end(world.shell, "stop") == "stopping"
    world.tool.answer.set()
    job = await start
    assert (await manager.wait(job.id)).status == "cancelled"
    assert world.tool.ran == [(job.id, "stopped")]
    await asyncio.sleep(0.8)
    assert world.ended == 1


@pytest.mark.parametrize("kind", STARTS)
async def test_a_stop_ends_a_start_that_linux_never_answers(tmp_path, kind) -> None:
    world = Real(tmp_path)
    ended = world.hang()
    _, start = await world.begin(kind)
    assert await world.life.end(world.shell, "stop") == "stopping"
    await asyncio.sleep(0.3)
    assert not ended and world.ended == 0, "Linux gets a moment to answer"
    with pytest.raises((SimulationFailed, FlowFailed)):
        await asyncio.wait_for(start, 5)
    await asyncio.sleep(0.8)
    assert ended and world.ended == 1 and not world.life.holds()


async def test_a_stop_never_ends_the_questions_of_a_run_that_is_really_going(tmp_path) -> None:
    order: list[str] = []
    builds, ended = Jobs(order, "asic-1"), []
    builds.finish = lambda job_id: None    # it brings its finished steps in and takes its time
    await service_life.stop_all(pipelines=Runs(order), experiments=Runs(order),
                                managers=lambda: [builds], limit=1.0, patience=0.2,
                                end_questions=lambda: ended.append(1))
    assert order == ["asic-1"] and not ended


@pytest.mark.parametrize("kind", STARTS)
async def test_a_start_that_fails_does_not_hold_the_service(tmp_path, kind) -> None:
    world = Real(tmp_path, available=False)
    manager, start = await world.begin(kind)
    assert await world.life.end(world.shell, "finish") == "finishing"
    world.tool.answer.set()
    with pytest.raises((SimulationFailed, FlowFailed)):
        await start
    assert world.life.holds() == [] and not manager._cancel
    await world.look(service_life.LOOKS)
    assert world.ended == 1


@pytest.mark.parametrize("simulate", [True, False])
async def test_a_stop_reaches_a_pipeline_that_is_still_asking_the_tools(
        tmp_path, simulate) -> None:
    world = Real(tmp_path)
    start = asyncio.create_task(world.pipelines.start(world.project, simulate=simulate))
    await world.tool.asked.wait()
    assert await world.life.end(world.shell, "stop") == "stopping"
    world.tool.answer.set()
    done = await world.pipelines.wait((await start)["id"])
    assert (done["status"], done["phase"]) == ("cancelled", "done")
    assert not world.simulations._jobs and not world.builds._jobs, "nothing was begun any more"
    await asyncio.sleep(0.8)
    assert world.ended == 1


# ---------------------------------------------------------------------- a list of several tests


class Several(Real):
    """A project with three tests. ``between`` is called when the first of them has ended and the
    second has not begun: no job is there then."""

    def __init__(self, folder: Path, between) -> None:
        super().__init__(folder)
        self.project = ThreeTests(folder).project
        self.tool.answer.set()
        wait, self.paused = self.simulations.wait, 0

        async def ended(job_id: str):
            job = await wait(job_id)
            if not self.paused:
                self.paused += 1
                assert not self.simulations.active() and not self.simulations._starting
                await between(self)
            return job

        self.simulations.wait = ended


async def test_a_pause_between_two_tests_is_not_the_end(tmp_path) -> None:
    async def between(world: Several) -> None:
        [seen] = world.life.holds()
        assert (seen.kind, seen.id, seen.summary) == (
            "job", started["id"], "The tests of Several are running")
        assert await world.life.end(world.shell, "finish") == "finishing"

    world = Several(tmp_path, between)
    started = await world.lists.start(world.project)
    record = await world.lists.wait(started["id"])
    assert world.paused and record["status"] == "done", record
    assert [how for _job, how in world.tool.ran] == ["to its end"] * 3 and world.ended == 0
    await world.look(service_life.LOOKS)
    assert world.ended == 1


async def test_a_stop_ends_a_list_before_its_run() -> None:
    order: list[str] = []
    lists, tests = Runs(order, "tl-1"), Jobs(order, "sim-1", kind="simulation")
    await service_life.stop_all(pipelines=Runs(order, "run-1"), experiments=Runs(order),
                                managers=lambda: [tests], test_lists=lists)
    assert order == ["tl-1", "run-1", "sim-1"]


async def test_a_stop_between_two_tests_of_a_pipeline_starts_nothing_more(tmp_path) -> None:
    async def between(world: Several) -> None:
        stopping.append(asyncio.create_task(world.life._stop_work()))
        while not world.lists._at_work[world.project.root].cancel.is_set():
            await asyncio.sleep(0)

    stopping: list[asyncio.Task] = []
    world = Several(tmp_path, between)
    run = await world.pipelines.start(world.project)
    done = await world.pipelines.wait(run["id"])
    await asyncio.wait_for(stopping[0], 5)
    assert (done["status"], done["error"]) == ("cancelled", "Cancelled.")
    assert [test["name"] for test in done["tests"] if test["jobId"]] == [NAMES[0]]
    assert len(world.simulations._jobs) == 1 and not world.builds._jobs
    assert not world.lists.live_ids() and not world.pipelines.live_ids()


# --------------------------------------------------------------------------------- the two routes


def test_only_the_desktop_program_is_answered() -> None:
    world = World()
    app = FastAPI()
    app.include_router(service_life.build_service_router(world.life))
    with TestClient(app) as client:
        body = {"pid": world.shell, "work": "finish"}
        for origin in ("http://tauri.localhost", "http://127.0.0.1:8765", "null", ""):
            for path in ("window", "end"):
                refused = client.post(f"/api/v1/service/{path}", json=body,
                                      headers={"Origin": origin})
                assert refused.status_code == 403, origin
        assert world.life.state == "running"
        for wrong in ({}, {"pid": 0, "work": "finish"}, {"pid": 5, "work": "kill"},
                      {"pid": 5, "work": "finish", "connected": -1}):
            assert client.post("/api/v1/service/end", json=wrong).status_code == 422
        assert client.post("/api/v1/service/window", json={"pid": world.shell}).json() == {
            "managed": True, "state": "running"}
        world.running = [reason()]
        assert client.post("/api/v1/service/end", json=body).json() == {
            "state": "finishing", "running": ["Stopwatch: asic-1 is running"]}
        world.running = []
        assert client.post("/api/v1/service/end", json=body).json() == {
            "state": "ending", "running": []}


# ------------------------------------------------------------------------------- the real process

SMALL = """
import asyncio, os, sys, threading, time
from contextlib import asynccontextmanager
import uvicorn
from fastapi import FastAPI
from nanomuckd import service_life
from nanomuckd.updates.activity import ActivityMonitor

async def nothing(): pass

@asynccontextmanager
async def lifespan(_):
    watch = asyncio.create_task(life.watch())
    yield
    watch.cancel()
    open(sys.argv[2], "w").write("tidied")

service_life.LOOK_SECONDS = 0.1
end = service_life.end_process
if "hangs" in sys.argv:
    threading.Thread(target=time.sleep, args=(600,)).start()
    end = lambda: service_life.end_process(3)
life = service_life.ServiceLife(ActivityMonitor({}), service_life.first_shell(),
    windows=lambda: 0, outside_tools=lambda: [], stop_work=nothing, end_process=end)
app = FastAPI(lifespan=lifespan)
app.include_router(service_life.build_service_router(life))
options = dict(host="127.0.0.1", port=int(sys.argv[1]), log_config=None)
if "signal" in sys.argv:
    uvicorn.run(app, **options)
else:
    service_life.serve(uvicorn.Server(uvicorn.Config(app, **options)))
"""


def windowless() -> str:
    """Python without a console, as the packed service is (a hidden console is one too)."""
    program = Path(sys.executable).with_name("pythonw.exe")
    return str(program) if program.is_file() else sys.executable


@pytest.mark.parametrize("way", ["asked", "crashed", "hangs", "signal"])
def test_the_process_ends_without_a_console_and_tidies_up(tmp_path, way) -> None:
    port, note = free_port(), tmp_path / "tidied.txt"
    shell = subprocess.Popen([sys.executable, "-c", "input()"], stdin=subprocess.PIPE)
    environment = {**os.environ, service_life.SHELL_PID: str(shell.pid),
                   "PYTHONPATH": os.pathsep.join(sys.path)}
    service = subprocess.Popen(
        [windowless(), "-c", SMALL, str(port), str(note), way], env=environment,
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        ask(service, port, "window", {"pid": shell.pid})
        if way == "crashed":
            stop_tree(shell)
        else:
            answer = ask(service, port, "end", {"pid": shell.pid, "work": "finish"})
            assert answer.json()["state"] == "ending"
        assert service.wait(timeout=60) == 0
        assert note.read_text() == "tidied"
        with pytest.raises(httpx.HTTPError):
            httpx.get(f"http://127.0.0.1:{port}/", timeout=3)
    finally:
        stop_tree(service)
        stop_tree(shell)


def ask(service: subprocess.Popen, port: int, path: str, body: dict) -> httpx.Response:
    deadline = time.monotonic() + 120
    while True:
        assert service.poll() is None, "the service ended before it answered"
        try:
            return httpx.post(f"http://127.0.0.1:{port}/api/v1/service/{path}", json=body,
                              timeout=10)
        except httpx.HTTPError:
            assert time.monotonic() < deadline, "the service did not answer within 120 s"
            time.sleep(0.25)


def test_the_real_service_ends_after_its_window_is_gone(tmp_path, monkeypatch) -> None:
    port = free_port()
    shell = subprocess.Popen([sys.executable, "-c", "input()"], stdin=subprocess.PIPE)
    monkeypatch.setenv(service_life.SHELL_PID, str(shell.pid))
    service = start_service(tmp_path, port)
    try:
        joined = ask(service, port, "window", {"pid": shell.pid})
        assert joined.status_code == 200 and joined.json() == {"managed": True,
                                                               "state": "running"}
        stop_tree(shell)
        assert service.wait(timeout=60) == 0
    finally:
        stop_tree(service)
        stop_tree(shell)
    said = (tmp_path / "NanoMuck/logs/nanomuckd.log").read_text(encoding="utf-8")
    assert "The window is closed and nothing runs: the service ends." in said
    assert "Traceback" not in said


def test_the_end_is_let_through_during_an_installation(monkeypatch) -> None:
    import nanomuckd.app as service

    monkeypatch.setattr(service.digital_jobs["install"], "active", lambda: True)
    client = TestClient(service.app)
    assert client.post("/api/v1/projects/open", json={"path": "x"}).status_code == 409
    answer = client.post("/api/v1/service/end", json={"pid": os.getpid(), "work": "finish"})
    assert answer.status_code == 200 and answer.json()["state"] == "not_ours"
