"""A simulation that measures which lines its test reaches, and one that does not
(adapters/verilator.py, jobs/manager.py, tests_run.py)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd import app as service
from nanomuckd import reached
from nanomuckd.adapters import VerilatorAdapter
from nanomuckd.adapters.icarus import IcarusAdapter
from nanomuckd.adapters.verilator import NOT_MEASURED, SimulationFailed
from nanomuckd.events import EventHub
from nanomuckd.job_records import readable
from nanomuckd.jobs import JobManager
from nanomuckd.models import RuntimeStatus
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import ProcessResult
from test_jobs import FakeRuntime, saved_failure
from test_tests_row import NAMES
from test_tests_run import IDE, World, said

COUNTS = (Path(__file__).parent / "fixtures" / "reached" / "counter-failed.dat").read_bytes()


class Counting(FakeRuntime):
    """Verilator, and a test that writes its counts at the end as the helper makes it do."""

    def __init__(self, code: int = 0, compiler: str = "", type: str = "linux") -> None:
        self.code, self.compiler, self.type = code, compiler, type
        self.commands, self.lay_there = [], None

    def status(self) -> RuntimeStatus:
        return RuntimeStatus(type=self.type, status="available", detail="Test runtime")

    async def tool_version(self, executable: str) -> str | None:
        return "1.0"

    async def run(self, command, cwd, on_output, cancel):
        self.commands.append(command)
        if command[0] in {"verilator", "iverilog"}:
            if self.compiler:
                await on_output(self.compiler)
            return ProcessResult(int(bool(self.compiler)), cancel.is_set())
        if command[0] == "rm":
            return ProcessResult(0, False)
        self.lay_there = (cwd / reached.COUNTS).exists()
        if (cwd / reached.HELPER).exists() and not cancel.is_set():
            (cwd / reached.COUNTS).write_bytes(COUNTS)
        return ProcessResult(self.code, cancel.is_set())


class Counter:
    def __init__(self, folder: Path, runtime: Counting, adapter=VerilatorAdapter) -> None:
        folder.mkdir(exist_ok=True)
        self.projects, self.runtime = ProjectService(), runtime
        self.project = self.projects.create(str(folder), "Counted", "counter")
        self.root = Path(self.project.root)
        self.jobs = JobManager(adapter(runtime, self.projects), EventHub(), self.projects)

    async def run(self, **measure):
        job = await self.jobs.wait((await self.jobs.create_simulation(
            self.project, **measure)).id)
        return job, self.root / ".wafersmith" / "runs" / job.id


def without_id(command: list[str], job_id: str) -> list[str]:
    return [word.replace(job_id, "ID") for word in command]


async def test_without_the_box_a_run_is_to_the_letter_as_it_was(tmp_path: Path) -> None:
    counter = Counter(tmp_path, Counting(type="wsl"))
    job, folder = await counter.run()
    assert without_id(job.commands[0], job.id) == [
        "verilator", "--binary", "--timing", "--assert", "-Wno-fatal", "--Mdir",
        "/tmp/nanomuck-ID-obj", "--top-module", "counter_tb", "-o", "sim-counter_tb",
        "--trace", "--timescale", "1ns/1ps", "src/counter.sv", "tb/counter_tb.sv"]
    assert not {reached.HELPER, reached.COUNTS, reached.REPORT} & {
        path.name for path in folder.iterdir()}
    assert json.loads((folder / "job.json").read_text(encoding="utf-8"))["runOptions"] is None


async def test_with_the_box_there_is_one_flag_and_one_file_more(tmp_path: Path) -> None:
    counter = Counter(tmp_path, Counting())
    plain, _ = await counter.run()
    job, folder = await counter.run(measure=True)
    before, now = (without_id(one.commands[0], one.id) for one in (plain, job))
    helper = f".wafersmith/runs/ID/{reached.HELPER}"
    assert now[-1] == helper and now.count("--coverage-line") == 1
    assert [word for word in now if word not in {helper, "--coverage-line"}] == before
    assert job.commands[1:] == [plain.commands[1]]
    assert (job.status, job.runOptions) == ("succeeded", {"measure": True})
    assert job.settingsDigest == plain.settingsDigest
    assert job.inputFingerprint == plain.inputFingerprint
    assert reached.HELPER not in str(job.artifacts) and reached.REPORT not in str(job.artifacts)
    record = json.loads((folder / "job.json").read_text(encoding="utf-8"))
    assert readable(record) and record["runOptions"] == {"measure": True}
    report = reached.answer(job, counter.projects)
    assert report["changed"] == [] and report["report"]["tests"] == ["counter_tb"]
    assert [one["reached"] for one in report["report"]["files"]] == [4]


@pytest.mark.parametrize("scales, helper, flag", [
    (("", ""), None, None), (("`timescale 10 ns / 1ps", ""), "10ns/1ps", "10ns/1ps"),
    (("", "`timescale 1ns/1ps"), "1ns/1ps", "1ns/1ps"),
    (("`timescale 1us/1ns", "`timescale 1ns/1ps"), "1us/1ns", None)])
async def test_the_helper_has_the_time_scale_of_the_files(
        tmp_path: Path, scales, helper, flag) -> None:
    counter = Counter(tmp_path, Counting())
    for name, scale in zip(("src/counter.sv", "tb/counter_tb.sv"), scales, strict=True):
        path = counter.root / name
        lines = [line for line in path.read_text(encoding="utf-8").splitlines()
                 if not line.startswith("`timescale")]
        path.write_text("\n".join([scale, *lines, ""]), encoding="utf-8")
    job, folder = await counter.run(measure=True)
    text = (folder / reached.HELPER).read_text(encoding="utf-8")
    assert text.startswith(f"`timescale {helper}\n" if helper else "// NanoMuck")
    command = job.commands[0]
    assert (command[command.index("--timescale") + 1] if "--timescale" in command else None) == flag


async def test_the_helper_is_the_one_that_was_tried_with_the_real_tools(tmp_path: Path) -> None:
    text = reached.begin(tmp_path, "counter_tb", None).read_text(encoding="utf-8")
    write = 'Verilated::threadContextp()->coveragep()->write(\\"nanomuck_reached.dat\\");'
    assert text.splitlines()[1:] == [
        "// verilator tracing_off", "// verilator coverage_off", "module nanomuck_reached;",
        f'  initial $c("Verilated::addExitCb([](void*) {{ {write} }}, nullptr);");',
        f'  final $c("{write}");', "endmodule",
        "bind counter_tb nanomuck_reached nanomuck_reached_i ();"]


async def test_a_failed_test_has_its_lines_too(tmp_path: Path) -> None:
    counter = Counter(tmp_path, Counting(code=134))
    job, _ = await counter.run(measure=True)
    assert (job.status, job.error) == ("failed", "Simulation failed with exit code 134")
    assert reached.answer(job, counter.projects)["report"]["files"][0]["never"] == [
        {"module": "counter", "line": 15, "last": 15}]


async def test_a_stopped_test_has_none(tmp_path: Path) -> None:
    class Stopped(Counting):
        async def run(self, command, cwd, on_output, cancel):
            if command[0] != "verilator":
                (job_id,) = (job.id for job in counter.jobs.list())
                await counter.jobs.cancel(job_id)
                await cancel.wait()
            return await super().run(command, cwd, on_output, cancel)

    counter = Counter(tmp_path, Stopped())
    job, folder = await counter.run(measure=True)
    assert job.status == "cancelled" and not (folder / reached.REPORT).exists()
    assert reached.answer(job, counter.projects)["report"] is None


async def test_a_data_file_with_this_name_is_not_read_as_counts(tmp_path: Path) -> None:
    class Silent(Counting):
        async def run(self, command, cwd, on_output, cancel):
            result = await super().run(command, cwd, on_output, cancel)
            if command[0] != "verilator":
                (cwd / reached.COUNTS).unlink()   # this test wrote nothing
            return result

    counter = Counter(tmp_path, Silent())
    (counter.root / reached.COUNTS).write_bytes(COUNTS)
    source = counter.root / "src/counter.sv"
    source.write_text(source.read_text(encoding="utf-8").replace(
        "endmodule", f'logic [7:0] m [4];\ninitial $readmemh("{reached.COUNTS}", m);\nendmodule'),
        encoding="utf-8")
    await counter.run()
    assert counter.runtime.lay_there is True
    job, _ = await counter.run(measure=True)
    assert counter.runtime.lay_there is False
    assert reached.answer(job, counter.projects)["report"]["why"] == reached.NO_COUNTS


async def test_a_project_folder_with_a_blank(tmp_path: Path) -> None:
    counter = Counter(tmp_path / "my chips", Counting(type="wsl"))
    job, _ = await counter.run(measure=True)
    assert job.commands[0][-1] == f".wafersmith/runs/{job.id}/{reached.HELPER}"
    assert reached.answer(job, counter.projects)["report"]["files"]


async def test_a_design_that_cannot_be_measured_says_which_box_to_switch_off(
        tmp_path: Path) -> None:
    class Refuses(Counting):
        async def run(self, command, cwd, on_output, cancel):
            self.compiler = f"%Error: {command[-1]}:5:11: Unsupported: something"
            return await super().run(command, cwd, on_output, cancel)

    counter = Counter(tmp_path, Refuses())
    job, _ = await counter.run(measure=True)
    assert job.error == f"{NOT_MEASURED} (Verilator compilation failed with exit code 1)"
    assert saved_failure(counter.project, job.id)["file"] is None
    assert reached.answer(job, counter.projects) == {
        "measured": True, "report": None, "changed": []}


async def test_a_fault_of_the_design_is_still_said_as_before(tmp_path: Path) -> None:
    fault = "%Error: src/counter.sv:32:7: Cannot find: carry"
    said = [(await Counter(tmp_path / name, Counting(compiler=fault)).run(**more))[0].error
            for name, more in (("a", {}), ("b", {"measure": True}))]
    assert said[0] == said[1] and said[0].startswith("src/counter.sv, line 32:")


async def test_a_run_in_icarus_does_not_say_that_it_measures(tmp_path: Path) -> None:
    counter = Counter(tmp_path, Counting(), IcarusAdapter)
    job, folder = await counter.run(measure=True)
    assert job.runOptions is None and not (folder / reached.HELPER).exists()


# ------------------------------------------------------------------ the list and the one start


async def test_the_list_measures_every_test_that_can_be_measured(tmp_path: Path) -> None:
    world = World(tmp_path)
    world.simulations.adapter.measures = True
    for measure, options in ((True, [{"measure": True}, {"measure": True}, None]),
                             (False, [None] * 3)):
        record = await world.lists.wait((await world.lists.start(
            world.project, measure=measure))["id"])
        assert [world.simulations.get(job_id).runOptions
                for job_id in said(record, "jobId")] == options


def test_the_starts_hand_the_box_on(tmp_path: Path, monkeypatch) -> None:
    world, asked = World(tmp_path), []
    world.files.save()

    async def nothing_against(*_given) -> None:
        return None

    async def create(_self, _project, **given):
        asked.append(given)
        raise SimulationFailed("only looked at")

    async def start(_self, _project, which="all", **given) -> dict:
        asked.append({"which": which, **given})
        return {}

    monkeypatch.setattr(service.project_trust, "require_trust", lambda _project: None)
    monkeypatch.setattr(service, "ask_before", nothing_against)
    # Among their own values, so that nothing stays there, in front of the class, for other tests.
    monkeypatch.setitem(vars(service.jobs), "create_simulation", create.__get__(service.jobs))
    monkeypatch.setitem(vars(service.test_lists), "start", start.__get__(service.test_lists))
    client = TestClient(service.app, headers=IDE)

    def ask(path: str, **more) -> str:
        return client.post(path, json={
            "descriptorPath": world.files.made.descriptorPath, **more}).json().get("detail")

    assert ask("/api/v1/simulations") == "only looked at"
    assert ask("/api/v1/simulations", measure=True) == "only looked at"
    assert "measure" not in asked[0] and asked[1]["measure"] is True
    for more in ({"test": NAMES[2]}, {"engine": "iverilog"}):
        assert ask("/api/v1/simulations", measure=True, **more) == (
            "Icarus cannot measure which lines a test reaches. Use Verilator for this test.")
    assert len(asked) == 2
