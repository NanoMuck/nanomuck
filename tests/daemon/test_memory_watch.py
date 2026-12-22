"""One step of a build can take all memory of Linux: its log says so while it happens."""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest
from nanomuckd.adapters.librelane import STAGES
from nanomuckd.events import EventHub
from nanomuckd.jobs import FlowJobManager
from nanomuckd.jobs.memory_watch import (
    FREE,
    FULL,
    GB,
    SHORT,
    UNKNOWN,
    Memory,
    MemoryWords,
    advice,
    read_meminfo,
    running_step,
    watch,
)
from nanomuckd.models import FlowAdapterStatus
from nanomuckd.projects import ProjectService


def meminfo(ram: float, used: float, swap: float = 0, swap_used: float = 0) -> str:
    kb = [int(value * 1024 * 1024) for value in (ram, ram - used, swap, swap - swap_used)]
    return (f"MemTotal: {kb[0]} kB\nMemFree: 1000 kB\nMemAvailable: {kb[1]} kB\nBuffers: 1 kB\n"
            f"SwapCached: 5 kB\nSwapTotal: {kb[2]} kB\nSwapFree: {kb[3]} kB\n")


# The Linux of the build that used all of it: 7.6 GB of memory and 10 GB on the disk.
def pc(used: float, swap_used: float = 0) -> Memory:
    memory = read_meminfo(meminfo(7.6, used, 10, swap_used))
    assert memory is not None
    return memory


def test_memory_and_the_part_on_the_disk_are_read() -> None:
    memory = pc(7.4, 5.8)
    assert memory.words() == "13.2 of 17.6 GB"
    assert read_meminfo("") is None
    assert read_meminfo(None) is None
    assert read_meminfo(meminfo(16, 4)).words() == "4.0 of 16.0 GB"  # type: ignore[union-attr]


@pytest.mark.parametrize(("memory", "short"), [
    (pc(5.1), False),  # the most that the same chip needs with the usual settings
    (pc(7.0), False),
    (pc(7.2, 0.5), True),  # more than the real memory holds
    (pc(7.4, 7.0), True),
    (pc(3.0, 6.0), False),  # an earlier program left this on the disk; there is room in memory
    (read_meminfo(meminfo(16, 12.7)), False),
    (read_meminfo(meminfo(16, 12.9)), True),  # 80 % without a part on the disk
    (read_meminfo(meminfo(8, 7.9, 2, 0.2)), True),
])
def test_when_memory_is_short(memory: Memory, short: bool) -> None:
    assert memory.short is short


def test_it_is_said_once_and_again_for_every_gigabyte() -> None:
    words = MemoryWords()
    said = [words.hear(pc(used, swap), at) for at, (used, swap) in enumerate([
        (3, 0), (6, 0), (7.3, 0.5), (7.3, 0.6), (7.4, 1.4), (7.4, 1.5), (7.5, 9.4), (7.5, 9.0),
        (6, 5), (5.0, 4), (5.0, 4)])]
    assert [line and line.split(":")[0] + ":" for line in said] == [
        None, None, SHORT, None, SHORT, None, FULL, None, None, FREE, None]
    assert said[2] == (f"{SHORT} Linux uses 7.8 of 17.6 GB, and only 7.6 GB of that are real "
                       "memory. The rest lies on the disk, so everything gets slow.")
    assert said[6] == (f"{FULL} Linux uses 16.9 of 17.6 GB. When nothing is left, Linux ends the "
                       "step and the build fails.")
    assert said[9] == f"{FREE} Linux uses 9.0 of 17.6 GB."


def test_it_is_said_again_after_five_minutes_because_a_long_log_loses_old_lines() -> None:
    words = MemoryWords()
    said = [at for at in range(0, 700, 10) if words.hear(pc(7.4, 2), at)]
    assert said == [0, 300, 600]


def test_almost_used_up_is_said_only_while_it_is_so() -> None:
    words = MemoryWords()
    said = [(words.hear(pc(used, swap), at) or "").split(" Linux")[0] for at, (used, swap) in
            enumerate([(7.5, 9.4), (7.4, 8.6), (7.4, 7.0), (7.4, 0.3), (7.5, 9.4)])]
    # A small step below the limit is the same state; 82 % and 44 % are not.
    assert said == [FULL, "", SHORT, "", FULL]


def test_room_for_some_minutes_ends_the_warning_although_the_real_memory_is_well_used() -> None:
    words = MemoryWords()
    assert (words.hear(pc(7.5, 9.4), 0) or "").startswith(FULL)
    assert words.hear(pc(5.7, 0.4), 10) is None
    assert words.hear(pc(7.5, 9.4), 60) is None  # the same, and just said
    said = {at: line for at in range(70, 4000, 10) if (line := words.hear(pc(5.7, 0.4), at))}
    assert said == {180: f"{FREE} Linux uses 6.1 of 17.6 GB."}
    assert (words.hear(pc(7.4, 2), 4000) or "").startswith(SHORT)


def test_without_a_part_on_the_disk_the_sentence_is_short() -> None:
    assert MemoryWords().hear(Memory(16 * GB, 13 * GB), 0) == f"{SHORT} Linux uses 13.0 of 16.0 GB."


def test_no_answer_is_said_once_and_the_next_answer_ends_it() -> None:
    words = MemoryWords()
    assert words.hear(None, 100) is None  # never answered: nothing is claimed
    assert words.hear(pc(6), 110) is None
    assert words.hear(None, 130) is None
    assert words.hear(None, 145) == (
        f"{UNKNOWN} Linux has not answered for 35 s. Before that it used 6.0 of 17.6 GB.")
    assert words.hear(None, 200) is None
    assert words.hear(pc(6), 210) == f"{FREE} Linux uses 6.0 of 17.6 GB."
    words.hear(pc(7.4, 2), 220)
    words.hear(None, 260)
    assert (words.hear(pc(7.4, 2), 270) or "").startswith(SHORT)  # still short: said again


# From the log of that build. Step 31 runs; the folder of step 27 is named after it.
LOG = [
    "[06:33:22] VERBOSE  Running 'OpenROAD.STAMidPNR' at                 step.py:1138",
    "[06:33:22] VERBOSE  Running 'OpenROAD.RepairDesignPostGPL' at       step.py:1138",
    "[stage:placement] [06:33:22] VERBOSE  Running 'OpenROAD.RepairDesignPostGPL' at step.py:1138",
    "                    'runs/asic-b0cb65fbc453/31-openroad-repairdesig",
    "'/tmp/nanomuck-flow-asic-b0cb65fbc453/runs/asic-b0cb65fbc453/27-openroad-globalp",
    "        0 |     +0.0% |       0 |       0 |             0 |     73635",
]


def test_the_step_is_named_and_the_setting_that_can_be_the_reason() -> None:
    step = running_step(LOG)
    assert step == "OpenROAD.RepairDesignPostGPL"
    assert running_step(LOG[3:]) is None
    assert advice(None, {}) == ""
    plain = " The step that began last is OpenROAD.RepairDesignPostGPL."
    assert advice(step, {}) == plain
    usual = {"DESIGN_REPAIR_MAX_SLEW_PCT": 20, "DESIGN_REPAIR_MAX_CAP_PCT": "x"}
    assert advice(step, usual) == plain
    assert advice(step, {"DESIGN_REPAIR_MAX_SLEW_PCT": 50}) == plain + (
        " Your setting DESIGN_REPAIR_MAX_SLEW_PCT = 50 can make this step endless; "
        "LibreLane uses 20.")
    assert "Your setting" not in advice("OpenROAD.DetailedRouting",
                                        {"DESIGN_REPAIR_MAX_SLEW_PCT": 50})


async def test_only_one_question_is_open_while_linux_does_not_answer() -> None:
    asked = 0

    async def read() -> str:
        nonlocal asked
        asked += 1
        await asyncio.Event().wait()
        raise AssertionError

    async def say(line: str) -> None:
        raise AssertionError(line)

    task = asyncio.create_task(watch(read, say, every=0.01))
    await asyncio.sleep(0.2)
    assert asked == 1
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)


class Building:
    """Runs until ``end`` is set."""

    id = "building"

    def __init__(self) -> None:
        self.end = asyncio.Event()

    async def probe(self, pdk: str, scl: str) -> FlowAdapterStatus:
        return FlowAdapterStatus(id="building", name="Building", available=True, toolAvailable=True,
                                 pdkAvailable=True, version="test", detail="", pdk=pdk, scl=scl,
                                 pdkRoot="/pdk")

    async def run(self, job, project, cancel, on_stage, on_log) -> None:
        for line in LOG:
            await on_log(line)
        await self.end.wait()


async def _until(what) -> None:
    for _ in range(400):
        if what():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("it did not happen")


async def test_a_running_build_says_it_in_its_log(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Counter", "counter")
    project.descriptor["asic"]["overrides"] = {"DESIGN_REPAIR_MAX_SLEW_PCT": 50}
    tool = Building()
    manager = FlowJobManager(tool, EventHub(), projects, STAGES)  # type: ignore[arg-type]
    looks = 0

    async def read() -> str:
        nonlocal looks
        looks += 1
        if looks == 1:
            raise OSError("no wsl.exe")
        return meminfo(7.6, 7.4, 10, 5.8)

    manager.memory_read = read
    manager.memory_every = 0.01
    job = await manager.create(project)
    await _until(lambda: any(SHORT in line for line in manager.get(job.id).logs))
    line = next(line for line in manager.get(job.id).logs if SHORT in line)
    assert line == (f"{SHORT} Linux uses 13.2 of 17.6 GB, and only 7.6 GB of that are real memory. "
                    "The rest lies on the disk, so everything gets slow. The step that began last "
                    "is OpenROAD.RepairDesignPostGPL. Your setting DESIGN_REPAIR_MAX_SLEW_PCT = 50 "
                    "can make this step endless; LibreLane uses 20.")
    assert manager.get(job.id).status == "running"  # nothing is stopped by itself
    tool.end.set()
    done = await manager.wait(job.id)
    assert done is not None and done.status == "succeeded"
    before = looks
    await asyncio.sleep(0.1)
    assert looks == before  # the watch has ended with the build


async def test_a_watch_that_breaks_never_ends_the_build(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Counter", "counter")
    tool = Building()
    manager = FlowJobManager(tool, EventHub(), projects, STAGES)  # type: ignore[arg-type]

    async def read() -> object:
        return 7  # not a text: the watch itself fails

    manager.memory_read, manager.memory_every = read, 0.01
    job = await manager.create(project)
    await asyncio.sleep(0.1)
    tool.end.set()
    done = await manager.wait(job.id)
    assert done is not None and done.status == "succeeded"
    assert "The memory of Linux was not watched to the end" in done.logs[-1]
