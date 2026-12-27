"""A run, a chip build, a pipeline run and an experiment that were started before Windows has said
which Linux it has: they are there at once, say what they wait for, and Stop ends them at once, also
when Linux then gives no answer. No wsl.exe is started."""

from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from nanomuckd import project_trust, service_life, windows_wait
from nanomuckd.adapters.librelane import STAGES, LibreLaneAdapter
from nanomuckd.adapters.ngspice import NgSpiceAdapter
from nanomuckd.adapters.verilator import VerilatorAdapter
from nanomuckd.events import EventHub
from nanomuckd.experiments.models import ExperimentRequest
from nanomuckd.experiments.service import ExperimentManager
from nanomuckd.jobs import FlowJobManager, JobManager
from nanomuckd.jobs.build_slot import BuildSlot
from nanomuckd.models import FlowAdapterStatus
from nanomuckd.pipeline import build_pipeline
from nanomuckd.pipeline_runs import PipelineManager
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime import wsl
from nanomuckd.runtime.suite import SuiteRuntime
from nanomuckd.runtime.wsl import WslRuntime
from nanomuckd.toolchains.resolve import ToolchainRefused
from test_windows_answer import windows  # noqa: F401 - the fixture

WINDOWS = "Waiting for Windows to say whether Linux is there."
LINUX = "Waiting for Linux to say which tools it has."
KINDS = ["run", "build", "pipeline", "experiment"]


async def until(what) -> None:
    for _ in range(300):
        if what():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("it did not happen")


@pytest.fixture
async def linux(windows, monkeypatch):  # noqa: F811
    """Every program in Linux hangs. ``list`` is the answer of Windows, ``started`` what Linux was
    asked."""
    windows.started = []

    async def start(*command: str, **_: object) -> SimpleNamespace:
        windows.started.append(command[command.index("--exec") + 1:])

        ended = asyncio.Event()

        async def wait() -> int:
            await ended.wait()
            return -9

        async def communicate() -> tuple[bytes, None]:
            await ended.wait()
            return b"", None

        return SimpleNamespace(pid=0, returncode=None, communicate=communicate, wait=wait,
                               stdout=None, kill=ended.set)

    monkeypatch.setattr(wsl.asyncio, "create_subprocess_exec", start)
    monkeypatch.setattr(wsl, "first_question", wsl.FirstQuestion())
    monkeypatch.setattr(wsl, "_open", {})
    yield windows
    wsl.end_questions()
    await asyncio.sleep(0.05)


class World:
    """The managers of the service with their real adapters, and one project."""

    def __init__(self, folder: Path, template: str) -> None:
        self.projects, events = ProjectService(), EventHub()
        runtime = SuiteRuntime(WslRuntime("NanoMuck"))
        flow = LibreLaneAdapter(runtime, self.projects)
        self.builds = FlowJobManager(flow, events, self.projects, STAGES)
        self.builds.memory_read, self.memory = self._memory, 0
        self.runs = JobManager(NgSpiceAdapter(runtime, self.projects), events, self.projects,
                               job_prefix="spice", job_kind="analog_simulation")
        self.tests = JobManager(VerilatorAdapter(runtime, self.projects), events, self.projects)
        self.pipelines = PipelineManager(
            self.projects, events, self.tests, {"librelane": self.builds},
            SimpleNamespace(get=lambda _: flow))
        self.experiments = ExperimentManager(
            self.projects, events, runtime, flow_jobs=self.builds, librelane=flow,
            analog_jobs=self.runs, project_busy=lambda _: False, poll_seconds=0.01)
        self.project = self.projects.create(str(folder), "P", template)

    async def _memory(self) -> None:
        self.memory += 1

    async def start(self, kind: str) -> str:
        if kind == "pipeline":
            return (await self.pipelines.start(self.project))["id"]
        if kind == "experiment":
            return (await self.experiments.create(self.project, ExperimentRequest.model_validate({
                "descriptorPath": self.project.descriptorPath, "name": "Sweep",
                "workflow": "analog",
                "parameters": [{"id": "analog.analysis.stop", "values": ["2m"]}]}))).id
        return (await (self.runs.create_simulation if kind == "run" else self.builds.create)(
            self.project)).id

    def record(self, kind: str, run: str) -> dict:
        """What is saved: the window reads it again after every event."""
        folder, name = {"pipeline": ("pipelines", "pipeline"),
                        "experiment": ("experiments", "experiment")}.get(kind, ("runs", "job"))
        return json.loads(Path(self.project.root, ".wafersmith", folder, run, f"{name}.json")
                          .read_text(encoding="utf-8"))

    def says(self, kind: str, run: str) -> str:
        """What the window says that this run does now."""
        if kind == "pipeline":
            now = build_pipeline(self.project, self.projects, run_id=run,
                                 live_pipeline_ids=self.pipelines.live_ids())["now"]
            return now["text"] if now else ""
        said = ([note["message"] for note in self.record(kind, run)["notes"]]
                if kind == "experiment" else self.record(kind, run)["logs"])
        return said[-1] if said else ""

    async def stop(self, kind: str, run: str) -> None:
        if kind == "experiment":
            await self.experiments.cancel(self.project, run)
        else:
            await {"run": self.runs, "build": self.builds, "pipeline": self.pipelines}[
                kind].cancel(run)

    def goes(self) -> bool:
        return bool(self.runs.active() or self.builds.active() or self.tests.active()
                    or self.pipelines.live_ids() or self.experiments.live_for(self.project.root))


@pytest.fixture
def world(linux, tmp_path: Path, request) -> World:
    kind = request.node.callspec.params["kind"]
    return World(tmp_path, "counter" if kind in {"build", "pipeline"} else "rc-transient")


async def _hangs(linux, world: World, kind: str) -> str:
    """A run that was started while Windows was silent; now Linux is asked and does not answer."""
    run = await asyncio.wait_for(world.start(kind), 3)
    await until(lambda: world.says(kind, run).startswith((WINDOWS, f"[nanomuck] {WINDOWS}")))
    assert not linux.started
    linux.list = ["NanoMuck"]
    await until(lambda: linux.started)
    await until(lambda: LINUX in world.says(kind, run))
    assert "Windows" not in world.says(kind, run) and world.goes() and not world.memory
    return run


@pytest.mark.parametrize("kind", KINDS)
async def test_stop_ends_a_run_at_once_that_waits_for_the_tools_in_linux(linux, world, kind):
    """Stop did nothing until Linux had answered, and the page still named Windows."""
    run = await _hangs(linux, world, kind)
    await world.stop(kind, run)
    began, asked = time.monotonic(), len(linux.started)
    await until(lambda: not world.goes() and world.record(kind, run)["status"] != "running")
    assert time.monotonic() - began < 3  # Linux never answers
    saved = world.record(kind, run)
    assert saved["status"] == "cancelled" and len(linux.started) == asked
    assert not [job for manager in (world.runs, world.builds, world.tests)
                for job in manager.list() if job.id != run]
    if kind in {"run", "build"}:
        assert (saved["error"], saved["toolVersions"]) == ("Cancelled by user", {})
        assert saved["completedAt"] and saved["logs"][1].startswith(f"[nanomuck] {LINUX} Stop ends")
    if kind == "pipeline":
        assert not world.says(kind, run) and "waits" not in saved
        assert saved["error"] == "Cancelled before the build started."


@pytest.mark.parametrize("kind", KINDS)
async def test_the_end_of_the_program_does_not_wait_for_linux(linux, world, kind):
    """"Stop the work and close" stood still until the hard end, because Linux hung."""
    run = await _hangs(linux, world, kind)
    began, ended = time.monotonic(), []
    await service_life.stop_all(
        pipelines=world.pipelines, experiments=world.experiments,
        managers=lambda: [world.runs, world.builds, world.tests], limit=8,
        end_questions=lambda: ended.append(1), patience=5)
    assert time.monotonic() - began < 4 and not ended and not world.goes()
    assert world.record(kind, run)["status"] == "cancelled"


@pytest.mark.parametrize("kind", ["pipeline"])
async def test_each_wait_on_the_page_has_its_own_beginning(linux, world, kind):
    """The page counts the time: a minute of Windows is no minute of Linux."""
    run = await asyncio.wait_for(world.start(kind), 3)

    def now() -> dict:
        return build_pipeline(world.project, world.projects, run_id=run,
                              live_pipeline_ids=world.pipelines.live_ids())["now"]

    first = now()
    assert first["since"] == world.record(kind, run)["createdAt"]
    await asyncio.sleep(0.05)
    linux.list = ["NanoMuck"]
    await until(lambda: now()["text"] == LINUX)
    assert now()["since"] > first["since"]
    await world.stop(kind, run)
    await asyncio.wait_for(world.pipelines.wait(run), 2)


@pytest.mark.parametrize("waits", [
    {"for": "a lie", "since": "2026-12-26T10:00:00+00:00"}, {"for": ["x"]}, "x", 7])
def test_a_page_says_no_other_wait_than_the_two(tmp_path: Path, waits) -> None:
    """The file of a run is a file of the project, so of whoever made the project."""
    projects = ProjectService()
    project = projects.create(str(tmp_path), "P", "counter")
    file = Path(project.root, ".wafersmith/pipelines/pl-0123456789ab/pipeline.json")
    file.parent.mkdir(parents=True)
    file.write_text(json.dumps({
        "schemaVersion": 1, "id": "pl-0123456789ab", "projectRoot": project.root,
        "createdAt": "2026-12-26T10:00:00+00:00", "status": "running", "phase": "build",
        "options": {"simulate": False}, "waits": waits}), encoding="utf-8")
    assert build_pipeline(project, projects, run_id="pl-0123456789ab",
                          live_pipeline_ids={"pl-0123456789ab"})["now"] is None


async def test_stop_does_not_wait_for_an_answer_of_windows_either(windows) -> None:  # noqa: F811
    stop, said, runtime = asyncio.Event(), [], WslRuntime("NanoMuck")

    async def never(*_: object) -> None:
        await asyncio.Event().wait()

    async def say(what: str) -> None:
        said.append(what)
        stop.set()

    runtime.answered_status = never
    await asyncio.wait_for(windows_wait.ask(runtime, never, stop.is_set, say), 1)
    assert said == [windows_wait.WINDOWS]


async def test_an_error_of_the_question_reaches_the_run(windows) -> None:  # noqa: F811
    said: list[str] = []

    async def say(what: str) -> None:
        said.append(what)

    async def refuse() -> None:
        raise ValueError("the tool is missing")

    windows.list = ["NanoMuck"]
    with pytest.raises(ValueError, match="the tool is missing"):
        await windows_wait.ask(WslRuntime("NanoMuck"), refuse, lambda: False, say)
    assert said == [windows_wait.LINUX]  # Windows had answered in between: it is not named


# --- Build chip --------------------------------------------------------------------------------
class LinuxFlow:
    """A chip flow in Linux, of which Windows has not said yet whether it is there."""

    id = "librelane"

    def __init__(self, tool: bool = True, kit: bool = True) -> None:
        self.runtime, self.tool, self.kit = WslRuntime("NanoMuck"), tool, kit
        self.probed, self.built = 0, []

    async def probe(self, pdk: str, scl: str) -> FlowAdapterStatus:
        self.probed += 1
        return FlowAdapterStatus(
            id="librelane", name="LibreLane", available=self.tool and self.kit,
            toolAvailable=self.tool, pdkAvailable=self.kit, version="3" if self.tool else None,
            detail="LibreLane is missing", pdk=pdk, scl=scl, pdkRoot="/pdk")

    async def run(self, job, project, cancel, on_stage, on_log) -> None:
        self.built.append(job.model_copy(deep=True))


class Building:
    def __init__(self, folder: Path, flow: LinuxFlow, slot: BuildSlot | None = None) -> None:
        self.flow, self.projects = flow, ProjectService()
        self.manager = FlowJobManager(flow, EventHub(), self.projects, STAGES)  # type: ignore[arg-type]
        self.manager.slot = slot
        self.manager.environment = SimpleNamespace(resolve=self.resolve, record=self.keep)
        self.project, self.kept = self.projects.create(str(folder), "P", "counter"), []

    async def resolve(self, _project, **more) -> dict:
        assert self.flow.probed, "the tools are asked first"
        return {"summary": "unpinned", **more}

    async def keep(self, folder: Path, environment: dict) -> dict:
        self.kept.append((folder.name, environment["run_kind"]))
        return environment


@pytest.mark.parametrize("slot", [False, True])
async def test_a_build_is_there_with_stop_while_windows_has_not_answered(
        windows, tmp_path: Path, slot: bool) -> None:  # noqa: F811
    """For up to a minute the button did nothing: no build, no word and no Stop."""
    world = Building(tmp_path, LinuxFlow(), BuildSlot() if slot else None)
    job = await asyncio.wait_for(world.manager.create(world.project), 3)
    await asyncio.sleep(0.2)
    now = world.manager.get(job.id)
    assert now.status == "running" and now.logs == [f"[nanomuck] {WINDOWS} Stop ends the build."]
    assert not world.flow.probed and not world.kept
    source = Path(world.project.root, world.project.descriptor["design"]["sources"][0])
    source.write_text(source.read_text(encoding="utf-8") + "// new\n", encoding="utf-8")
    windows.list = ["NanoMuck"]
    done = await asyncio.wait_for(world.manager.wait(job.id), 5)
    assert done.status == "succeeded" and world.kept == [(job.id, "asic_flow")]
    # What the record names is there before the flow begins, with the files as they are then.
    [built] = world.flow.built
    assert built.toolVersions == {"librelane": "3", "toolchain": "unpinned"} == done.toolVersions
    assert built.inputFingerprint == world.projects.input_fingerprint(
        world.manager._input_project(world.project))  # noqa: SLF001


@pytest.mark.parametrize("tool,kit,category", [
    (False, True, "missing_dependency"), (True, False, "pdk")])
async def test_a_build_that_waited_for_nothing_says_what_is_missing(
        windows, tmp_path: Path, tool: bool, kit: bool, category: str) -> None:  # noqa: F811
    world = Building(tmp_path, LinuxFlow(tool, kit))
    job = await asyncio.wait_for(world.manager.create(world.project), 3)
    windows.list = []
    done = await asyncio.wait_for(world.manager.wait(job.id), 5)
    assert (done.status, done.error) == ("failed", "LibreLane is missing")
    assert done.errorDetails.category == category and not world.flow.built and not world.kept
    assert not any(LINUX in line for line in done.logs)  # Windows said that there is none


async def test_a_build_that_waited_keeps_to_its_pinned_versions(
        windows, tmp_path: Path) -> None:  # noqa: F811
    world, why = Building(tmp_path, LinuxFlow()), "This project is pinned to other versions."

    async def refuse(*_, **__) -> dict:
        raise ToolchainRefused({"message": why, "state": "refused", "problems": [], "options": []})

    world.manager.environment.resolve = refuse
    job = await asyncio.wait_for(world.manager.create(world.project), 3)
    windows.list = ["NanoMuck"]
    done = await asyncio.wait_for(world.manager.wait(job.id), 5)
    assert (done.status, done.error) == ("failed", why) and not world.flow.built


async def test_files_from_elsewhere_are_not_built_unasked_after_the_waiting(
        windows, tmp_path: Path, monkeypatch) -> None:  # noqa: F811
    world, trust = Building(tmp_path, LinuxFlow()), ["asked"]
    monkeypatch.setattr(project_trust, "trust_of", lambda _: trust[0])
    job = await asyncio.wait_for(world.manager.create(world.project), 3)
    await asyncio.sleep(0.05)
    trust[0] = None
    windows.list = ["NanoMuck"]
    done = await asyncio.wait_for(world.manager.wait(job.id), 5)
    assert done.status == "failed" and "asks whether you trust them" in done.error
    assert not world.flow.built


async def test_a_design_that_cannot_be_built_is_refused_without_waiting(
        windows, tmp_path: Path, monkeypatch) -> None:  # noqa: F811
    world = Building(tmp_path, LinuxFlow())
    monkeypatch.setattr(world.manager, "impossible", lambda *_: "The chip is too small.")
    with pytest.raises(ProjectError, match="too small"):
        await asyncio.wait_for(world.manager.create(world.project), 3)
    assert not world.manager.list()
