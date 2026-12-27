"""Stop while a start still asks Linux for its tools, before there is a job.

A tool that gives no answer is asked again for some seconds. A list of tests, a pipeline and a
single start have a Stop from their first moment, and it ends that waiting at once. What was
stopped is stopped: no text says then that something has failed."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest
from nanomuckd.adapters.icarus import IcarusAdapter
from nanomuckd.adapters.layout import LayoutVerificationAdapter
from nanomuckd.adapters.librelane import STAGES, LibreLaneAdapter
from nanomuckd.adapters.verilator import VerilatorAdapter
from nanomuckd.events import EventHub
from nanomuckd.flows import FlowFailed
from nanomuckd.jobs import FlowJobManager, JobManager
from nanomuckd.pipeline_runs import PipelineManager
from nanomuckd.runtime import base
from nanomuckd.runtime.suite import SuiteRuntime
from nanomuckd.tests_run import ListManager
from pipeline_fixtures import new_project
from test_no_answer import ERROR, Linux
from test_tests_row import NAMES, ThreeTests


class Quiet(Linux):
    """It answers until ``hush``, and then no question gets an answer."""

    def __init__(self, hangs: bool) -> None:
        super().__init__()
        self.hush, self.hangs, self.in_vain = False, hangs, asyncio.Event()

    async def _capture(self, command, limit=None):
        if not self.hush:
            return await super()._capture(command, limit)
        self.in_vain.set()
        if self.hangs:
            await asyncio.Event().wait()
        return ERROR

    _read = _capture


class Passes(VerilatorAdapter):
    """Its simulation needs no tool. After it Linux says nothing when ``then_silent``."""

    then_silent = False

    async def run(self, job, project, cancel, on_stage, on_log) -> list:
        await on_stage("run", ["sim"])
        await on_log("PASS: 3 checks")
        self.runtime.delegate.hush = self.then_silent
        return []


class World:
    def __init__(self, folder, hangs: bool, several: bool = False) -> None:
        if several:
            made = ThreeTests(folder)
            self.projects, self.project = made.projects, made.project
        else:
            self.projects, self.project = new_project(folder)
        self.linux, events = Quiet(hangs), EventHub()
        runtime = SuiteRuntime(self.linux)
        self.simulator = Passes(runtime, self.projects)
        self.simulations = JobManager(self.simulator, events, self.projects)
        self.simulations.adapters["icarus"] = IcarusAdapter(runtime, self.projects)
        flow = LibreLaneAdapter(runtime, self.projects)
        self.builds = FlowJobManager(flow, events, self.projects, STAGES)
        self.layouts = JobManager(
            LayoutVerificationAdapter(runtime, self.projects), events, self.projects,
            job_prefix="layout", job_kind="layout_verification")
        self.lists = ListManager(self.simulations, events, self.projects)
        self.pipelines = PipelineManager(
            self.projects, events, self.simulations, {"librelane": self.builds},
            SimpleNamespace(get=lambda _name: flow), self.lists)

    async def asks_in_vain(self) -> None:
        await asyncio.wait_for(self.linux.in_vain.wait(), 10)
        await asyncio.sleep(0.05)

    def nothing_failed(self) -> None:
        for job in (*self.simulations.list(), *self.builds.list(), *self.layouts.list()):
            assert job.status in {"succeeded", "cancelled"}, job.error
            assert job.errorDetails is None and "no answer" not in " ".join(job.logs)


@pytest.fixture(params=[False, True], ids=["in the pause", "in the question"])
def hangs(request, monkeypatch) -> bool:
    monkeypatch.setattr(base, "ASK_AGAIN_PAUSES", (30.0,))
    return request.param


@pytest.mark.parametrize("moment", ["before the list", "the first test", "the second test"])
async def test_stop_of_a_list(tmp_path, hangs, moment) -> None:
    world = World(tmp_path, hangs, several=True)
    root = world.project.root
    if moment == "before the list":
        world.linux.hush = True
        starts = asyncio.create_task(world.lists.start(world.project))
    else:
        await world.lists.start(world.project)
        world.linux.hush = moment == "the first test"
        world.simulator.then_silent = True
    await world.asks_in_vain()
    (list_id,) = world.lists.live_ids()
    await world.lists.cancel(list_id)
    if moment == "before the list":
        await asyncio.wait_for(starts, 2)
    ended = await asyncio.wait_for(world.lists.wait(list_id), 2)
    begun = ["before the list", "the first test", "the second test"].index(moment)
    assert ended["status"] == "cancelled"
    assert [test["name"] for test in ended["tests"]] == list(NAMES)
    assert [test["state"] for test in ended["tests"]] == (
        ["ended"] * begun + ["left_out"] * (3 - begun))
    assert [test["error"] for test in ended["tests"]] == [None] * 3
    assert not world.lists.busy(root)
    world.nothing_failed()


@pytest.mark.parametrize("moment", ["before the run", "the simulation", "after a simulation"])
@pytest.mark.parametrize("several", [False, True], ids=["one test", "three tests"])
async def test_stop_of_a_pipeline(tmp_path, hangs, several, moment) -> None:
    """``after a simulation`` the build asks for its tools, or the second test does."""
    world = World(tmp_path, hangs, several)
    if moment == "before the run":
        world.linux.hush = True
        starts = asyncio.create_task(world.pipelines.start(world.project))
    else:
        await world.pipelines.start(world.project)
        world.linux.hush = moment == "the simulation"
        world.simulator.then_silent = True
    await world.asks_in_vain()
    (run_id,) = world.pipelines.live_ids()
    await world.pipelines.cancel(run_id)
    if moment == "before the run":
        await asyncio.wait_for(starts, 2)
    ended = await asyncio.wait_for(world.pipelines.wait(run_id), 2)
    assert ended["status"] == "cancelled" and ended["error"].startswith("Cancelled")
    assert not world.pipelines.active_for(world.project.root)
    assert not world.lists.busy(world.project.root)
    world.nothing_failed()


@pytest.mark.parametrize("what", ["simulations", "builds", "layouts"])
async def test_stop_of_a_single_start(tmp_path, hangs, what) -> None:
    world = World(tmp_path, hangs)
    world.linux.hush, manager = True, getattr(world, what)
    starts = asyncio.create_task(getattr(manager, "create", None) and manager.create(world.project)
                                 or manager.create_simulation(world.project))
    await world.asks_in_vain()
    (job_id,) = manager._starting  # noqa: SLF001
    assert await manager.cancel(job_id) is None
    job = await asyncio.wait_for(starts, 2)
    ended = await asyncio.wait_for(manager.wait(job.id), 2)
    assert (ended.id, ended.status, ended.error) == (job_id, "cancelled", "Cancelled by user")
    assert ended.toolVersions == {} and not manager.active()
    world.nothing_failed()


@pytest.mark.parametrize("what", ["builds", "pipelines"])
async def test_stop_does_not_end_the_look_at_what_is_installed(tmp_path, what) -> None:
    """What the toolchain resolver finds is kept for the next runs, also for those of others. A
    question that Stop ended there would be kept as "not there"."""
    world, seen = World(tmp_path, False), []

    async def resolve(_project, **_more) -> dict:
        for table in (world.builds._cancel, world.pipelines._cancel):  # noqa: SLF001
            for stop in table.values():
                stop.set()
        seen.append(await SuiteRuntime(world.linux).path_is_file("/there"))
        return {"summary": "x"}

    async def record(*_) -> dict:
        return {}

    environment = SimpleNamespace(resolve=resolve, record=record, hand_off=lambda *_: None,
                                  clear_handoff=lambda *_: None)
    manager = getattr(world, what)
    manager.environment = environment
    await (manager.create if what == "builds" else manager.start)(world.project)
    await asyncio.gather(*manager._tasks.values())  # noqa: SLF001
    assert seen == [True]
    world.nothing_failed()


@pytest.mark.parametrize("silent, category", [(True, "runtime"), (False, "missing_dependency")])
async def test_a_build_that_silence_refused_misses_nothing(tmp_path, monkeypatch, silent,
                                                           category) -> None:
    monkeypatch.setattr(base, "ASK_AGAIN_PAUSES", (0.0,))
    world = World(tmp_path, False)
    world.linux.hush = silent
    world.linux.gone |= {"librelane"}

    async def runs(project) -> None:
        """Linux can also fall silent between the start and the run."""
        await world.builds.adapter.run(None, project, asyncio.Event(), None, None)

    for start in (world.builds.create, world.pipelines.start, runs):
        with pytest.raises(FlowFailed) as refused:
            await start(world.project)
        assert refused.value.category == category
        assert ("gave no answer" if silent else "was not found") in str(refused.value)
