from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable
from pathlib import Path

import pytest
from nanomuckd.adapters import VerilatorAdapter
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.events import EventHub
from nanomuckd.failures import Reason
from nanomuckd.flows import FlowFailed
from nanomuckd.hdl import stage_data_files
from nanomuckd.jobs import FlowJobManager, JobManager
from nanomuckd.models import FlowAdapterStatus, Job, RuntimeStatus
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import ProcessResult, Runtime, RuntimeUnavailable


class FakeRuntime(Runtime):
    def status(self) -> RuntimeStatus:
        return RuntimeStatus(type="linux", status="available", detail="Test runtime")

    async def tool_version(self, executable: str) -> str | None:
        return "Verilator 5.test" if executable == "verilator" else None

    async def run(
        self,
        command: list[str],
        cwd: Path,
        on_output: Callable[[str], Awaitable[None]],
        cancel: asyncio.Event,
    ) -> ProcessResult:
        await on_output(f"running {Path(command[0]).name}")
        if command[0] != "verilator":
            (cwd / "counter.vcd").write_text("$date\n  test\n$end\n", encoding="utf-8")
        return ProcessResult(returncode=0, cancelled=cancel.is_set())


async def test_simulation_job_records_commands_logs_events_and_artifacts(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "CounterJob", "counter")
    events = EventHub()
    queue = events.subscribe()
    adapter = VerilatorAdapter(FakeRuntime(), projects)
    manager = JobManager(adapter, events, projects)

    created = await manager.create_simulation(project)
    # Completion is announced after the job record is saved: wait for the event.
    event_types: set[str] = set()
    while "job.completed" not in event_types:
        event_types.add((await asyncio.wait_for(queue.get(), timeout=5)).type)
    current = manager.get(created.id)
    assert current is not None

    assert current.status == "succeeded"
    assert current.stage == "complete"
    assert current.toolVersions == {"verilator": "Verilator 5.test"}
    assert len(current.commands) == 2
    assert current.commands[0][0] == "verilator"
    assert any("running verilator" in line for line in current.logs)
    assert [artifact.name for artifact in current.artifacts] == ["counter.vcd"]
    assert (Path(project.root) / current.artifacts[0].path).is_file()
    assert (Path(project.root) / ".wafersmith" / "runs" / current.id / "job.json").is_file()
    saved = json.loads((Path(project.root) / ".wafersmith" / "runs" / current.id / "job.json")
                       .read_text(encoding="utf-8"))
    assert saved["runName"] == created.runName
    assert "CounterJob · RTL simulation" in saved["runName"]
    restored = JobManager(adapter, events, projects)
    restored.load_history(project)
    assert restored.get(current.id).runName == current.runName

    while not queue.empty():
        event_types.add(queue.get_nowait().type)
    assert {"job.created", "job.updated", "job.log", "job.completed"} <= event_types


class FailingVerilator(FakeRuntime):
    """The built simulation stops with an error, with or without writing its trace."""

    writes_trace = True
    leftover = False

    async def run(self, command, cwd, on_output, cancel):
        if command[0] == "verilator":
            if self.leftover:
                run_dir = cwd / Path(command[command.index("--Mdir") + 1]).parent
                run_dir.mkdir(parents=True, exist_ok=True)
                (run_dir / "stale.vcd").write_text("$comment an earlier run $end\n")
            return ProcessResult(returncode=0, cancelled=False)
        await on_output("%Error: tb.sv:12: Assertion failed in tb")
        if self.writes_trace:
            (cwd / "counter.vcd").write_text("$date\n  test\n$end\n", encoding="utf-8")
        await on_output('SB_RESULT {"errors": 1}')
        return ProcessResult(returncode=134, cancelled=False)


@pytest.mark.parametrize(("fails_at", "stopped"), [
    (None, False), ("compile", False), ("run", False), (None, True)])
async def test_a_simulation_in_the_linux_environment_removes_its_build_folder(
        tmp_path: Path, fails_at: str | None, stopped: bool) -> None:
    """Each run left up to 150 MB in /tmp. It goes when the run passes, fails or is stopped."""
    seen: list[tuple[list[str], bool]] = []

    class LinuxEnvironment(FakeRuntime):
        def status(self):
            return super().status().model_copy(update={"type": "wsl"})

        async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
            seen.append((command, cancel.is_set()))
            if command[0] == "rm":
                raise RuntimeUnavailable("gone")  # a failed clean-up changes nothing
            step = "compile" if command[0] == "verilator" else "run"
            return ProcessResult(returncode=1 if step == fails_at else 0, cancelled=cancel.is_set())

    projects = ProjectService()
    project = projects.create(str(tmp_path), "CounterTidy", "counter")
    cancel, log = asyncio.Event(), []
    if stopped:
        cancel.set()
    job = Job(id="sim-0123456789ab", kind="simulation", status="running", stage="compile",
              projectRoot=project.root, projectName="CounterTidy")

    async def stage(_name, _command) -> None:
        return None

    async def note(line: str) -> None:
        log.append(line)

    run = VerilatorAdapter(LinuxEnvironment(), projects).run(job, project, cancel, stage, note)
    if fails_at:
        with pytest.raises(SimulationFailed, match="exit code 1"):
            await run
    else:
        await run
    folder = f"/tmp/nanomuck-{job.id}-obj"
    assert folder in seen[0][0]
    assert seen[-1] == (["rm", "-rf", "--", folder], False)  # not the event of the stopped run
    assert [command[0] for command, _ in seen].count("rm") == 1
    assert not any("rm" in line for line in log)


async def failed_verilator(tmp_path: Path, **settings: bool):
    service = ProjectService()
    project = service.create(str(tmp_path), "Failing", "counter")
    runtime = FailingVerilator()
    # A runtime of type "linux" with the build folder inside the project, as on Linux.
    for name, value in settings.items():
        setattr(runtime, name, value)
    manager = JobManager(VerilatorAdapter(runtime, service), EventHub(), service)
    job = await manager.wait((await manager.create_simulation(project)).id)
    assert job.status == "failed" and "exit code 134" in (job.error or "")
    return job


def test_a_list_can_be_of_one_project_and_without_the_logs(tmp_path: Path) -> None:
    projects, events = ProjectService(), EventHub()
    adapter = VerilatorAdapter(FakeRuntime(), projects)
    for manager in (
        JobManager(adapter, events, projects),
        FlowJobManager(adapter, events, projects, stages=()),
    ):
        for name, root in (("sim-1", "A"), ("sim-2", "B")):
            manager._jobs[name] = Job(
                id=name, projectRoot=root, projectName="P", kind="simulation",
                status="succeeded", logs=[f"line {n}" for n in range(500)],
            )
        assert {job.id for job in manager.list()} == {"sim-1", "sim-2"}
        [mine] = manager.list("A", logs=0)
        assert (mine.id, mine.logs) == ("sim-1", [])
        assert manager.list("A", logs=2)[0].logs == ["line 498", "line 499"]
        assert len(manager.list("A")[0].logs) == 500
        mine.commands.append(["changed"])
        kept = manager.get("sim-1")
        assert (len(kept.logs), kept.commands) == (500, [])


def test_a_record_of_another_manager_is_not_even_read(tmp_path: Path, monkeypatch) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Many", "counter")
    runs = Path(project.root) / ".wafersmith" / "runs"
    for name in ("sim-1", "asic-1", "lint-1", "sim-odd name"):
        (runs / name).mkdir(parents=True)
        (runs / name / "job.json").write_text(
            Job(id=name, projectRoot=project.root, projectName="Many", kind="simulation",
                status="succeeded").model_dump_json(), encoding="utf-8")
    read = []
    inside = projects._inside_root
    monkeypatch.setattr(projects, "_inside_root",
                        lambda root, path: read.append(path) or inside(root, path))
    manager = JobManager(VerilatorAdapter(FakeRuntime(), projects), EventHub(), projects)
    manager.load_history(project)
    assert [job.id for job in manager.list()] == ["sim-1"]
    assert read == [".wafersmith/runs/sim-1/job.json"]


async def test_fix2_0_failed_verilator_run_lists_the_trace_it_wrote(tmp_path: Path) -> None:
    job = await failed_verilator(tmp_path)
    assert [artifact.name for artifact in job.artifacts] == ["counter.vcd", "sb-result.json"]
    assert job.artifacts[0].mediaType == "application/vnd.vcd"
    assert Path(job.projectRoot, job.artifacts[0].path).is_file()


async def test_fix2_0_failed_verilator_run_never_lists_a_stale_trace(tmp_path: Path) -> None:
    job = await failed_verilator(tmp_path, writes_trace=False, leftover=True)
    assert [artifact.name for artifact in job.artifacts] == ["sb-result.json"]


@pytest.mark.parametrize(("raised", "said"), [
    (RuntimeUnavailable("The Linux runtime is missing"), "The Linux runtime is missing"),
    (KeyError("cwd"), "Internal error in NanoMuck: KeyError: 'cwd'"),
])
async def test_a_simulation_whose_runtime_goes_away_ends_as_failed(
        tmp_path: Path, raised: Exception, said: str) -> None:
    """The Linux environment can vanish between the check and the run."""

    class GoneRuntime(FakeRuntime):
        async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
            raise raised

    projects = ProjectService()
    project = projects.create(str(tmp_path), "CounterGone", "counter")
    manager = JobManager(VerilatorAdapter(GoneRuntime(), projects), EventHub(), projects)
    created = await manager.create_simulation(project)
    finished = await asyncio.wait_for(manager.wait(created.id), timeout=5)
    assert (finished.status, finished.stage, finished.error) == ("failed", "complete", said)
    assert not manager.active()
    record = Path(project.root) / ".wafersmith" / "runs" / created.id / "job.json"
    assert json.loads(record.read_text(encoding="utf-8"))["status"] == "failed"


def saved_failure(project, job_id: str) -> dict:
    record = Path(project.root) / ".wafersmith" / "runs" / job_id / "job.json"
    return json.loads(record.read_text(encoding="utf-8"))["errorDetails"]


WRONG = Reason("syntax error, unexpected end", "src/counter.sv", 32,
               hint="Often a ; is missing at the end of the line before (line 31).",
               action="open.file")


async def test_a_failed_run_says_where_and_what_to_do(tmp_path: Path) -> None:
    class Wrong(VerilatorAdapter):
        async def run(self, job, project, cancel, on_stage, on_log):
            await on_stage("compile", ["verilator", "--binary"])
            raise SimulationFailed("It stopped", reason=WRONG)

    projects = ProjectService()
    project = projects.create(str(tmp_path), "Wrong", "counter")
    manager = JobManager(Wrong(FakeRuntime(), projects), EventHub(), projects)
    job = await manager.wait((await manager.create_simulation(project)).id)
    assert (job.status, job.stage, job.error) == ("failed", "complete", "It stopped")
    saved = saved_failure(project, job.id)
    # The step in which it stopped: the job itself says "complete" by now.
    assert (saved["stage"], saved["tool"], saved["category"]) == (
        "compile", "verilator", "runtime")
    assert saved["message"] == "It stopped"
    assert saved["rawLogReference"] == f".wafersmith/runs/{job.id}/job.json"
    assert (saved["file"], saved["line"], saved["hint"], saved["action"]) == (
        WRONG.file, WRONG.line, WRONG.hint, WRONG.action)


async def test_a_fault_of_nanomuck_is_recorded_as_one(tmp_path: Path) -> None:
    class Broken(VerilatorAdapter):
        async def run(self, job, project, cancel, on_stage, on_log):
            raise KeyError("cwd")

    projects = ProjectService()
    project = projects.create(str(tmp_path), "Broken", "counter")
    manager = JobManager(Broken(FakeRuntime(), projects), EventHub(), projects)
    job = await manager.wait((await manager.create_simulation(project)).id)
    saved = saved_failure(project, job.id)
    assert saved["category"] == "unknown"
    assert saved["message"] == job.error == "Internal error in NanoMuck: KeyError: 'cwd'"


async def test_a_failed_build_says_where_and_what_to_do(tmp_path: Path) -> None:
    class Wrong:
        id = "librelane"

        async def probe(self, pdk, scl):
            return FlowAdapterStatus(id="librelane", name="LibreLane", available=True,
                                     toolAvailable=True, pdkAvailable=True, version="test",
                                     detail="Test", pdk=pdk, scl=scl, pdkRoot="/pdk")

        async def run(self, job, project, cancel, on_stage, on_log):
            raise FlowFailed("It stopped", stage="synthesis", category="synthesis", reason=WRONG)

    projects = ProjectService()
    project = projects.create(str(tmp_path), "WrongBuild", "counter")
    manager = FlowJobManager(Wrong(), EventHub(), projects, [("synthesis", "Synthesis")])
    job = await manager.wait((await manager.create(project)).id)
    saved = saved_failure(project, job.id)
    assert (saved["stage"], saved["tool"], saved["category"], saved["message"]) == (
        "synthesis", "librelane", "synthesis", "It stopped")
    assert (saved["file"], saved["line"], saved["hint"], saved["action"]) == (
        WRONG.file, WRONG.line, WRONG.hint, WRONG.action)


class DataRuntime(FakeRuntime):
    """A test that reads data files: what is not in the folder of the run is reported, as the real
    simulators do it, and the run still ends well."""

    def __init__(self, *asked: str, returncode: int = 0) -> None:
        self.asked, self.returncode = asked, returncode
        self.found: dict[str, bytes] = {}

    async def run(self, command, cwd, on_output, cancel):
        if command[0] in {"verilator", "iverilog"}:
            return ProcessResult(returncode=0, cancelled=False)
        for name in self.asked:
            if (cwd / name).is_file():
                self.found[name] = (cwd / name).read_bytes()
            else:
                await on_output(self.missing_line(name))
        return ProcessResult(returncode=self.returncode, cancelled=False)

    def missing_line(self, name: str) -> str:
        return f"%Warning: {name}:0: $readmem file not found"


# The name is known only while the test runs, so nothing can be said before it.
LATE = 'string f = "golden.hex"; initial $readmemh(f, m);'


async def data_run(tmp_path: Path, runtime: Runtime, adapter=VerilatorAdapter,
                   call='initial $readmemh("golden.hex", m);', **design):
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Data", "counter")
    root = Path(project.root)
    (root / "tb" / "golden.hex").write_text("0f\n")
    bench = root / "tb" / "counter_tb.sv"
    bench.write_text(bench.read_text() + '// data\nmodule d; reg [7:0] m [0:0];\n'
                     f'{call} endmodule\n')
    project.descriptor["design"].update(design)
    manager = JobManager(adapter(runtime, projects), EventHub(), projects)
    return await manager.wait((await manager.create_simulation(project)).id), root


async def test_a_missing_data_file_fails_the_run_and_is_named(tmp_path: Path) -> None:
    job, root = await data_run(tmp_path, DataRuntime("golden.hex"), call=LATE)
    assert job.status == "failed"
    assert "The data file golden.hex was not found, so the memory stayed empty and the test " \
        "proves nothing." in job.error
    assert job.errorDetails.file == "tb/counter_tb.sv"
    lines = (root / "tb" / "counter_tb.sv").read_text().splitlines()
    assert "$readmemh" in lines[job.errorDetails.line - 1]
    assert job.errorDetails.action == "settings.design"
    assert job.errorDetails.hint == (
        "It is at tb/golden.hex. Add it in Project settings, RTL inputs, dependencies.")


async def test_a_missing_data_file_is_the_reason_of_a_failed_test_too(tmp_path: Path) -> None:
    job, _root = await data_run(tmp_path, DataRuntime("weights.mem", returncode=1))
    assert "weights.mem was not found" in job.error
    assert "(Simulation failed with exit code 1)" in job.error
    assert job.errorDetails.hint == (
        "Put it into the project and add it in Project settings, RTL inputs, dependencies.")
    assert job.errorDetails.action == "settings.design" and job.errorDetails.line is None


async def test_a_data_file_that_is_nowhere_leads_to_the_line_with_its_name(tmp_path: Path) -> None:
    """The name can be written wrong: the list of files in the settings does not show that."""
    job, _root = await data_run(tmp_path, DataRuntime("weights.mem", returncode=1),
                                call=LATE.replace("golden.hex", "weights.mem"))
    assert job.errorDetails.file == "tb/counter_tb.sv" and job.errorDetails.line
    assert job.errorDetails.action is None
    assert job.errorDetails.hint == (
        "Is the name in this line right? If it is, put the file into the project and add it in "
        "Project settings, RTL inputs, dependencies.")


async def test_a_data_file_that_no_list_names_is_used_and_the_log_says_so(tmp_path: Path) -> None:
    runtime = DataRuntime("golden.hex", "tb/golden.hex")
    job, root = await data_run(tmp_path, runtime)
    assert job.status == "succeeded", job.error
    assert runtime.found["golden.hex"] == (root / "tb" / "golden.hex").read_bytes()
    assert any("tb/golden.hex is not on the project's list of files. The code reads it by name, "
               "so this run uses it." in line for line in job.logs)
    assert "tb/golden.hex" in job.inputFingerprint   # a change of it makes the result old


async def test_a_declared_data_file_is_found_under_both_names(tmp_path: Path) -> None:
    runtime = DataRuntime("golden.hex", "tb/golden.hex")
    job, _root = await data_run(tmp_path, runtime, dependencies=["tb/golden.hex"])
    assert job.status == "succeeded", job.error
    assert set(runtime.found) == {"golden.hex", "tb/golden.hex"}
    # Declared, but the test asks for a place where it is not: the path is what is wrong.
    (tmp_path / "other").mkdir()
    job, _root = await data_run(tmp_path / "other", DataRuntime("data/golden.hex"),
                                dependencies=["tb/golden.hex"])
    assert job.errorDetails.hint == "It is at tb/golden.hex. Write this path in the test."


async def test_a_bare_name_of_two_data_files_is_never_guessed(tmp_path: Path) -> None:
    runtime = DataRuntime("golden.hex", "cpu1/golden.hex")
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Data", "counter")
    root = Path(project.root)
    for core in ("cpu0", "cpu1"):
        (root / core).mkdir()
        (root / core / "golden.hex").write_text(core)
    project.descriptor["design"]["dependencies"] = ["cpu0/golden.hex", "cpu1/golden.hex"]
    manager = JobManager(VerilatorAdapter(runtime, projects), EventHub(), projects)
    job = await manager.wait((await manager.create_simulation(project)).id)
    assert runtime.found == {"cpu1/golden.hex": b"cpu1"} and job.status == "failed"
    assert any("golden.hex belongs to more than one file: cpu0/golden.hex, cpu1/golden.hex" in line
               for line in job.logs)
    assert job.errorDetails.hint == (
        "Several files have this name: cpu0/golden.hex, cpu1/golden.hex. Write the path of the "
        "right one in the test.")


async def test_a_data_file_never_replaces_a_file_of_the_run(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Names", "counter")
    root, run = Path(project.root), tmp_path / "run"
    run.mkdir()
    (run / "job.json").write_text("the record")
    names = ["data/job.json", "data/checks.json", "data/counter.vcd", "data/simulation.vvp",
             "data/a.hex", "more/a.hex", "obj_dir/a.hex", "gone.hex", "src/counter.sv"]
    for name in names[:-2]:
        (root / name).parent.mkdir(exist_ok=True)
        (root / name).write_text(name)
    project.descriptor["design"]["dependencies"] = names
    assert stage_data_files(project, projects, run) == [
        "The name a.hex belongs to more than one file: data/a.hex, more/a.hex. A test finds each "
        "of them under this path, and none under the bare name."]
    assert (run / "job.json").read_text() == "the record"
    assert (run / "more/a.hex").read_text() == "more/a.hex"
    assert sorted(path.relative_to(run).as_posix() for path in run.rglob("*") if path.is_file()) \
        == ["data/a.hex", "data/checks.json", "data/counter.vcd", "data/job.json",
            "data/simulation.vvp", "job.json", "more/a.hex"]
    # Too many: nothing is copied, and that is said.
    project.descriptor["design"]["dependencies"] = [f"many/{n}.hex" for n in range(65)]
    (root / "many").mkdir()
    for name in project.descriptor["design"]["dependencies"]:
        (root / name).write_text("0")
    note, = stage_data_files(project, projects, run)
    assert "65 files" in note and "64" in note
    assert not (run / "many").exists()


async def test_a_simulation_keeps_the_last_line_of_its_test(tmp_path: Path) -> None:
    class Runtime(FakeRuntime):
        async def run(self, command, cwd, on_output, cancel):
            for line in ("42 checks, 0 wrong", "", "- tb/counter_tb.sv:20: Verilog $finish",
                         "tb/counter_tb.sv:20: $finish called at 100 (1ps)",
                         "- S i m u l a t i o n   R e p o r t: Verilator 5.020",
                         "- Verilator: $finish at 1us; walltime 0.001 s"):
                await on_output(line)
            return ProcessResult(returncode=0, cancelled=False)

    job, root = await data_run(tmp_path, Runtime())
    assert job.status == "succeeded" and job.artifacts == []
    report = json.loads((root / ".wafersmith" / "runs" / job.id / "simulation-report.json")
                        .read_text(encoding="utf-8"))
    assert report == {"schemaVersion": 1, "lastLine": "42 checks, 0 wrong", "frames": []}
