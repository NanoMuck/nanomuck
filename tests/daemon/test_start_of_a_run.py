"""What the start of a run asks for, and what it writes into the record of the run."""

from __future__ import annotations

import copy
from pathlib import Path
from types import SimpleNamespace

import pytest
from nanomuckd import windows_wait
from nanomuckd.adapters.layout import LayoutVerificationAdapter
from nanomuckd.adapters.postlayout import PostLayoutAdapter
from nanomuckd.adapters.rc_transient import RcTransientAdapter
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.events import EventHub
from nanomuckd.jobs import JobManager
from nanomuckd.models import Job
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import base
from nanomuckd.runtime.suite import SuiteRuntime
from test_no_answer import Linux

LAYOUTS = {"layout_verification": LayoutVerificationAdapter,
           "post_layout_simulation": PostLayoutAdapter, "rc_transient": RcTransientAdapter}


class Drawn:
    """A project with a layout in this process, and a Linux in which one question is silent."""

    def __init__(self, folder: Path, kind: str, kit: str, question: str) -> None:
        self.projects = ProjectService()
        made = self.projects.create(str(folder), "Drawn", "sky130-inverter")
        descriptor = copy.deepcopy(made.descriptor)
        descriptor["layout"]["pdk"] = kit
        self.project = made.model_copy(update={"descriptor": descriptor})
        self.linux, self.question = Linux(silent={question: 999}), question
        runtime = SuiteRuntime(self.linux)
        self.adapter = LAYOUTS[kind](runtime, self.projects) if (
            kind == "layout_verification") else LAYOUTS[kind](
                runtime, self.projects, SimpleNamespace(list=lambda: []))
        self.adapter.run = self.ran
        self.jobs = JobManager(self.adapter, EventHub(), self.projects, job_prefix="layout",
                               job_kind=kind)

    async def ran(self, *_given) -> list:
        return []

    async def start(self) -> tuple[Job | None, str | None]:
        """The run at its end, or why it did not start; and how often the silent question came."""
        try:
            job = await self.jobs.create_simulation(self.project)
        except SimulationFailed as error:
            return None, str(error)
        return await self.jobs.wait(job.id), None

    @property
    def asked(self) -> int:
        return self.linux.asked.count(self.question)


@pytest.fixture(autouse=True)
def no_pauses(monkeypatch) -> None:
    monkeypatch.setattr(base, "ASK_AGAIN_PAUSES", (0.0, 0.0, 0.0))


@pytest.mark.parametrize("waits", [False, True], ids=["at once", "after Windows"])
@pytest.mark.parametrize("kind, kit, question", [
    ("layout_verification", "gf180mcuD", "magic --version"),
    ("layout_verification", "ihp-sg13cmos5l", "magic --version"),
    ("layout_verification", "ihp-sg13cmos5l", "netgen -batch quit"),
    ("rc_transient", "gf180mcuD", "magic --version"),
    ("rc_transient", "ihp-sg13cmos5l", "magic --version")])
async def test_a_layout_run_asks_only_for_the_tools_of_its_own_kit(
        tmp_path, monkeypatch, kind, kit, question, waits) -> None:
    drawn = Drawn(tmp_path, kind, kit, question)
    if waits:
        monkeypatch.setattr(windows_wait, "is_silent", silent_once())
    job, refused = await drawn.start()
    assert refused is None and job.status == "succeeded", refused or job.error
    assert job.toolVersions and drawn.asked == 0


@pytest.mark.parametrize("waits", [False, True], ids=["at once", "after Windows"])
@pytest.mark.parametrize("kind, question, name", [
    ("layout_verification", "magic --version", "Magic"),
    ("post_layout_simulation", "ngspice --version", "ngspice"),
    ("rc_transient", "magic --version", "Magic")])
async def test_a_silent_tool_that_the_kit_needs_stops_the_start_soon(
        tmp_path, monkeypatch, kind, question, name, waits) -> None:
    drawn = Drawn(tmp_path, kind, "sky130A", question)
    if waits:
        monkeypatch.setattr(windows_wait, "is_silent", silent_once())
    job, refused = await drawn.start()
    said = refused or job.error
    assert said == f"{name} gave no answer. Linux may be busy. Try again."
    assert drawn.asked == 1 + len(base.ASK_AGAIN_PAUSES)


def silent_once():
    """Windows has not said which Linux it has when the run is made, and has a moment later."""
    left = [True]

    async def is_silent(_runtime) -> bool:
        return left.pop() if left else False

    return is_silent


@pytest.mark.parametrize("prefix, says", [
    ("cdc", True), ("constraints", True), ("formal", False), ("equivalence", False)])
async def test_a_digital_check_that_uses_the_values_says_so(tmp_path, prefix, says) -> None:
    projects = ProjectService()
    made = projects.create(str(tmp_path), "Values", "counter")
    descriptor = copy.deepcopy(made.descriptor)

    async def nothing(*_given) -> list:
        return []

    async def ready():
        return SimpleNamespace(available=True, name="yosys", version="0.62")

    jobs = JobManager(SimpleNamespace(probe=ready, run=nothing), EventHub(), projects,
                      job_prefix=prefix, job_kind="digital_verification")
    project = made.model_copy(update={"descriptor": descriptor})
    assert (await jobs.create_simulation(project)).remarks == []
    descriptor["design"]["parameters"] = {"WIDTH": 16}
    assert (await jobs.create_simulation(project)).remarks == (
        [{"id": "with", "text": "With WIDTH 16."}] if says else [])
