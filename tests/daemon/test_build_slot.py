"""A second chip build waits in line until the first has ended, unless a person starts it now."""

from __future__ import annotations

import asyncio
import json
from datetime import timedelta
from pathlib import Path

import pytest
from nanomuckd import project_trust
from nanomuckd.adapters.librelane import STAGES
from nanomuckd.events import EventHub
from nanomuckd.jobs import FlowJobManager
from nanomuckd.jobs.build_slot import BuildSlot
from nanomuckd.jobs.memory_watch import SHORT
from nanomuckd.models import FlowAdapterStatus, Job, ProjectInfo
from nanomuckd.overview import overview
from nanomuckd.pipeline import build_pipeline, list_runs
from nanomuckd.projects import ProjectService


async def _until(what) -> None:
    for _ in range(400):
        if what():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("it did not happen")


class Waiter:
    def __init__(self, slot: BuildSlot, name: str) -> None:
        self.cancel, self.heard = asyncio.Event(), []
        self.task = asyncio.create_task(slot.take(name, name.upper(), self.cancel, self.say))

    async def say(self, ahead: list[str]) -> None:
        self.heard.append(ahead)


async def test_the_line_keeps_its_order_and_says_who_is_ahead() -> None:
    slot = BuildSlot()
    one, two, three = (Waiter(slot, name) for name in ("a", "b", "c"))
    await _until(lambda: one.task.done() and three.heard)
    assert one.task.result() is True and one.heard == []
    assert (two.heard, three.heard) == ([["A"]], [["A", "B"]])
    slot.release("a")
    await _until(two.task.done)
    await _until(lambda: len(three.heard) == 2)
    assert three.heard[-1] == ["B"] and not three.task.done()
    slot.release("b")
    assert await three.task is True
    slot.release("c")
    assert await Waiter(slot, "d").task is True


async def test_a_new_build_does_not_get_in_before_the_one_that_was_woken() -> None:
    slot = BuildSlot()
    first, second = Waiter(slot, "a"), Waiter(slot, "b")
    await _until(lambda: second.heard)
    slot.release("a")  # b has the place now, but its task has not run yet
    late = Waiter(slot, "c")
    await _until(lambda: late.heard)
    assert first.task.done() and second.task.result() is True
    assert late.heard == [["B"]] and not late.task.done()
    late.cancel.set()
    assert await late.task is False


async def test_a_build_that_leaves_passes_its_place_on() -> None:
    slot = BuildSlot()
    Waiter(slot, "a")
    second, third = Waiter(slot, "b"), Waiter(slot, "c")
    await _until(lambda: third.heard)
    slot.release("a")
    second.cancel.set()  # cancelled in the moment it gets the place
    assert await second.task is False
    slot.release("b")
    assert await third.task is True


async def test_start_now_goes_past_the_line_and_the_others_still_wait_for_all() -> None:
    slot = BuildSlot()
    Waiter(slot, "a")
    second, third = Waiter(slot, "b"), Waiter(slot, "c")
    await _until(lambda: third.heard)
    assert slot.start_now("c") is True
    assert await third.task is True
    await _until(lambda: second.heard[-1] == ["A", "C"])
    slot.release("a")
    await _until(lambda: second.heard[-1] == ["C"])
    assert not second.task.done()
    slot.release("c")
    assert await second.task is True
    assert slot.start_now("b") is False and slot.start_now("nobody") is False


class Tool:
    """Builds until it is told to end, and keeps what it was given."""

    id = "tool"

    def __init__(self) -> None:
        self.running: dict[str, asyncio.Event] = {}
        self.fail = False

    async def probe(self, pdk: str, scl: str) -> FlowAdapterStatus:
        return FlowAdapterStatus(id="tool", name="Tool", available=True, toolAvailable=True,
                                 pdkAvailable=True, version="test", detail="", pdk=pdk, scl=scl,
                                 pdkRoot="/pdk")

    async def run(self, job, project, cancel, on_stage, on_log) -> None:
        end = self.running[job.id] = asyncio.Event()
        waits = [asyncio.ensure_future(event.wait()) for event in (end, cancel)]
        await asyncio.wait(waits, return_when=asyncio.FIRST_COMPLETED)
        for wait in waits:
            wait.cancel()
        if self.fail:
            raise RuntimeError("a bug")


class World:
    def __init__(self, folder: Path) -> None:
        self.projects, self.tool, self.slot = ProjectService(), Tool(), BuildSlot()
        self.folder = folder
        self.manager, self.other = self._manager(), self._manager()

    def _manager(self) -> FlowJobManager:
        manager = FlowJobManager(self.tool, EventHub(), self.projects, STAGES)  # type: ignore[arg-type]
        manager.slot = self.slot
        return manager

    def project(self, name: str) -> ProjectInfo:
        return self.projects.create(str(self.folder), name, "counter")

    def job(self, started: Job) -> Job:
        found = self.manager.get(started.id) or self.other.get(started.id)
        assert found is not None
        return found


@pytest.fixture
def world(tmp_path: Path) -> World:
    return World(tmp_path)


async def test_the_second_build_waits_with_a_reason_and_starts_by_itself(world: World) -> None:
    first = await world.manager.create(world.project("CORDIC"))
    second = await world.other.create(world.project("Dice"))  # another flow, the same Linux
    await _until(lambda: world.job(second).logs and first.id in world.tool.running)
    waiting = world.job(second)
    assert waiting.status == "queued" and waiting.startedAt is None
    assert waiting.logs == ["[nanomuck] Waits until the build of CORDIC has ended. Then it starts "
                            "by itself, with your files as they are at that moment."]
    assert second.id not in world.tool.running
    assert world.other.active()  # nothing takes it for idle: updates and experiments ask this
    world.tool.running[first.id].set()
    await _until(lambda: second.id in world.tool.running)
    assert world.job(first).status == "succeeded" and world.job(second).status == "running"
    world.tool.running[second.id].set()
    done = await asyncio.wait_for(world.other.wait(second.id), 10)
    assert done is not None and done.status == "succeeded"


async def test_a_full_disk_while_it_waits_does_not_keep_a_build_from_starting(world: World) -> None:
    first = await world.manager.create(world.project("CORDIC"))
    await _until(lambda: first.id in world.tool.running)
    save, refused = world.other._save, []  # noqa: SLF001

    async def full(job) -> None:
        if job.status == "queued" and job.logs and not refused:
            refused.append(job.id)
            raise OSError(28, "No space left on device")
        await save(job)

    world.other._save = full  # type: ignore[method-assign]  # noqa: SLF001
    second = await world.other.create(world.project("Dice"))
    await _until(lambda: refused)
    world.tool.running[first.id].set()
    await _until(lambda: second.id in world.tool.running)
    world.tool.running[second.id].set()
    done = await asyncio.wait_for(world.other.wait(second.id), 10)
    assert done is not None and done.status == "succeeded"
    assert any("could not be written while it waits" in line for line in done.logs)


async def test_the_record_and_the_overview_say_what_a_build_waits_for(world: World) -> None:
    """They are read from the saved record, not from the log of the window."""
    first = await world.manager.create(world.project("CORDIC"))
    project = world.project("Dice")
    second = await world.manager.create(project)
    ids = {first.id, second.id}

    def record() -> dict:
        return build_pipeline(project, world.projects, live_job_ids=ids)

    await _until(lambda: world.job(second).logs and record()["waits"])
    said = record()
    assert said["waits"] == ("Waits until the build of CORDIC has ended. Then it starts by "
                             "itself, with your files as they are at that moment.")
    assert (said["status"], said["buildStatus"], said["waitedSeconds"]) == ("running", "queued", 0)
    assert said["outcomes"][0]["detail"] == "The build waits in line."
    [row] = [row for row in overview(project, world.projects, owned=lambda: ids)["results"]
             if row["kind"] == "asic_flow"]
    assert (row["state"], row["detail"]) == ("running", "ASIC build waits in line.")
    # Once it runs, the time in line is no time of its work.
    world.manager._jobs[second.id].createdAt -= timedelta(hours=2)
    world.tool.running[first.id].set()
    await _until(lambda: second.id in world.tool.running and record()["buildStatus"] == "running")
    said = record()
    assert said["waits"] is None and 7200 <= said["waitedSeconds"] < 7300
    [listed] = list_runs(project, world.projects, live_job_ids=ids)
    assert (listed["buildStatus"], listed["waitedSeconds"]) == ("running", said["waitedSeconds"])
    # A stop that was asked for is known until the build has ended.
    assert world.manager.stopping() == set()
    await world.manager.cancel(second.id)
    assert world.manager.stopping() == {second.id}
    await asyncio.wait_for(world.manager.wait(second.id), 10)
    assert world.manager.stopping() == set()


async def test_a_waiting_build_can_be_cancelled_without_a_tool(world: World) -> None:
    first = await world.manager.create(world.project("CORDIC"))
    second = await world.manager.create(world.project("Dice"))
    third = await world.manager.create(world.project("Traffic"))
    await _until(lambda: world.job(third).logs)
    assert "the builds of CORDIC and Dice have ended" in world.job(third).logs[0]
    await world.manager.cancel(second.id)
    done = await asyncio.wait_for(world.manager.wait(second.id), 10)
    assert done is not None and done.status == "cancelled" and done.completedAt is not None
    assert second.id not in world.tool.running
    assert world.job(first).status == "running"
    await _until(lambda: "the build of CORDIC has ended" in world.job(third).logs[-1])
    world.tool.running[first.id].set()
    await _until(lambda: third.id in world.tool.running)
    world.tool.running[third.id].set()
    await asyncio.wait_for(world.manager.wait(third.id), 10)


async def test_start_now_starts_it_beside_the_other(world: World) -> None:
    first = await world.manager.create(world.project("CORDIC"))
    second = await world.manager.create(world.project("Dice"))
    await _until(lambda: world.job(second).logs)
    third = await world.manager.create(world.project("Traffic"))
    await _until(lambda: world.job(third).logs)
    said = await world.manager.start_now(third.id)  # Dice waits too, so it is not named
    assert said is not None
    await _until(lambda: third.id in world.tool.running)
    assert world.job(third).logs[-1] == "[nanomuck] Started at once, beside the build of CORDIC"
    world.tool.running[third.id].set()
    await asyncio.wait_for(world.manager.wait(third.id), 10)
    assert await world.manager.start_now(second.id) is not None
    await _until(lambda: second.id in world.tool.running)
    assert world.job(first).status == world.job(second).status == "running"
    assert "[nanomuck] Started at once, beside the build of CORDIC" in world.job(second).logs
    again = await world.manager.start_now(second.id)
    assert again is not None and len(again.logs) == len(world.job(second).logs)
    assert await world.manager.start_now("nobody") is None
    for job in (first, second):
        world.tool.running[job.id].set()
        await asyncio.wait_for(world.manager.wait(job.id), 10)


async def test_a_build_in_line_hears_that_the_running_one_uses_up_the_memory(world: World) -> None:
    """The window follows the build that was asked for last, and that one waits."""
    linux = {"used": 13}

    async def read() -> str:
        gb = 1024 ** 2
        return f"MemTotal: {16 * gb} kB\nMemAvailable: {(16 - linux['used']) * gb} kB\n"

    # Only the first one watches: what the others say comes from the line.
    world.manager.memory_read, world.manager.memory_every = read, 0.01
    first = await world.manager.create(world.project("CORDIC"))
    second = await world.other.create(world.project("Dice"))  # another flow, the same line
    heard = "[nanomuck] The build of CORDIC runs. Memory is "

    def last(job: Job) -> str:
        return (world.job(job).logs or [""])[-1]

    await _until(lambda: last(second).startswith(heard))
    assert last(second) == f"{heard}short: Linux uses 13.0 of 16.0 GB."
    assert last(first).startswith(SHORT) and not any(
        "runs. Memory" in line for line in world.job(first).logs)
    # One that comes later hears it too, after what it waits for.
    third = await world.other.create(world.project("Traffic"))
    await _until(lambda: last(third).startswith(heard))
    assert world.job(third).logs[0].startswith("[nanomuck] Waits until the builds of ")
    linux["used"] = 4
    await _until(lambda: "free again" in last(second) and "free again" in last(third))
    linux["used"] = 13
    await _until(lambda: "is short" in last(second) and "is short" in last(third))
    world.tool.running[first.id].set()
    await _until(lambda: second.id in world.tool.running)
    # The memory of a build that has ended is not told any more.
    await _until(lambda: "until the build of Dice has ended" in last(third))
    world.tool.running[second.id].set()
    await _until(lambda: third.id in world.tool.running)
    world.tool.running[third.id].set()
    await asyncio.wait_for(world.other.wait(third.id), 10)


async def test_a_build_that_breaks_gives_the_place_back(world: World) -> None:
    world.tool.fail = True
    first = await world.manager.create(world.project("CORDIC"))
    second = await world.manager.create(world.project("Dice"))
    await _until(lambda: first.id in world.tool.running and world.job(second).logs)
    world.tool.running[first.id].set()
    await _until(lambda: second.id in world.tool.running)
    assert world.job(first).status == "failed"
    world.tool.running[second.id].set()
    await asyncio.wait_for(world.manager.wait(second.id), 10)


async def test_the_record_names_the_files_that_were_really_built(world: World) -> None:
    """Hours can lie between the button and the start, and people go on writing."""
    first = await world.manager.create(world.project("CORDIC"))
    project = world.project("Dice")
    second = await world.manager.create(project)
    await _until(lambda: world.job(second).logs)
    source = Path(project.root) / project.descriptor["design"]["sources"][0]
    source.write_text(source.read_text(encoding="utf-8") + "// later\n", encoding="utf-8")
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["asic"]["clock"]["periodNs"] = 25
    world.projects.replace_descriptor(project, descriptor)
    world.tool.running[first.id].set()
    await _until(lambda: second.id in world.tool.running)
    job = world.job(second)
    now = world.projects.input_fingerprint(project)
    assert job.inputFingerprint == now and now != second.inputFingerprint
    assert job.logs[-1] == ("[nanomuck] The settings of the project were changed while this build "
                            "waited. It still uses the ones from when it was asked for.")
    world.tool.running[second.id].set()
    await asyncio.wait_for(world.manager.wait(second.id), 10)


async def test_files_from_elsewhere_are_not_built_because_the_build_waited(world: World) -> None:
    first = await world.manager.create(world.project("CORDIC"))
    project = world.project("Dice")
    project_trust.record_trust(project.root, "asked")
    second = await world.manager.create(project)
    await _until(lambda: world.job(second).logs)
    project_trust.forget(project.root)  # what an import into the folder does
    world.tool.running[first.id].set()
    done = await asyncio.wait_for(world.manager.wait(second.id), 10)
    assert done is not None and done.status == "failed" and second.id not in world.tool.running
    assert "came into this project while the build waited" in (done.error or "")


async def test_a_candidate_of_an_experiment_does_not_build_other_files(world: World) -> None:
    first = await world.manager.create(world.project("CORDIC"))
    project = world.project("Dice")
    second = await world.manager.create(project, experiment={"id": "exp-1", "candidate": "c1"})
    await _until(lambda: world.job(second).logs)
    source = Path(project.root) / project.descriptor["design"]["sources"][0]
    source.write_text("// other\n", encoding="utf-8")
    world.tool.running[first.id].set()
    done = await asyncio.wait_for(world.manager.wait(second.id), 10)
    assert done is not None and done.status == "failed" and second.id not in world.tool.running
    assert "changed while this build waited" in (done.error or "")
