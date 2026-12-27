from pathlib import Path

import pytest
from nanomuckd.adapters.icarus import IcarusAdapter
from nanomuckd.blocks import no_test
from nanomuckd.events import EventHub
from nanomuckd.jobs import JobManager
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import ProcessResult
from test_jobs import LATE, DataRuntime, FakeRuntime, data_run, saved_failure


class IcarusRuntime(FakeRuntime):
    fail_compile = False
    missing_runner = False

    async def tool_version(self, name):
        if name == "vvp" and self.missing_runner:
            return None
        return "Icarus Verilog 12.0" if name in {"iverilog", "vvp"} else None

    async def run(self, command, cwd, on_output, cancel):
        await on_output("Icarus test command")
        if command[0] == "iverilog":
            return ProcessResult(1 if self.fail_compile else 0, cancel.is_set())
        assert command == ["vvp", "-N", "simulation.vvp"]
        (cwd / "counter.vcd").write_text("$enddefinitions $end\n")
        return ProcessResult(0, cancel.is_set())


async def test_icarus_uses_shared_history_and_waveforms(tmp_path):
    service = ProjectService()
    project = service.create(str(tmp_path), "IcarusCounter", "counter")
    runtime = IcarusRuntime()
    manager = JobManager(IcarusAdapter(runtime, service), EventHub(), service)
    created = await manager.create_simulation(project)
    job = await manager.wait(created.id)
    assert job.status == "succeeded"
    assert job.commands[0][:4] == ["iverilog", "-g2012", "-s", "counter_tb"]
    assert job.commands[1] == ["vvp", "-N", "simulation.vvp"]
    assert job.toolVersions == {"iverilog": "Icarus Verilog 12.0"}
    assert Path(project.root, job.artifacts[0].path).is_file()
    manager.load_history(project)
    assert manager.get(job.id).status == "succeeded"


async def test_the_frame_of_an_own_block_is_compiled(tmp_path):
    """A chip with an own block names its Verilog only in target.blocks."""
    service = ProjectService()
    project = service.create(str(tmp_path), "OwnBlock", "ws-chip")
    frame = Path(project.root, "layout", "vref.v")
    frame.parent.mkdir()
    frame.write_text("module vref (input wire en); endmodule\n")
    project.descriptor["target"]["blocks"] = [
        {"instance": "u_vref", "cell": "vref", "gds": "layout/vref.gds", "lef": "layout/vref.lef",
         "verilog": "layout/vref.v", "location": [600, 700]}]
    manager = JobManager(IcarusAdapter(IcarusRuntime(), service), EventHub(), service)
    job = await manager.wait((await manager.create_simulation(project)).id)
    assert job.status == "succeeded", job.error
    assert job.commands[0][-3:] == ["src/chip_core.sv", "layout/vref.v", "tb/chip_core_tb.sv"]
    log = "\n".join(job.logs)
    assert "vref is an empty frame in this simulation: its outputs do nothing." in log


async def test_compile_failure_does_not_run_vvp(tmp_path):
    service = ProjectService()
    project = service.create(str(tmp_path), "Failure", "counter")
    runtime = IcarusRuntime()
    runtime.fail_compile = True
    manager = JobManager(IcarusAdapter(runtime, service), EventHub(), service)
    job = await manager.wait((await manager.create_simulation(project)).id)
    assert job.status == "failed" and len(job.commands) == 1
    assert "compilation failed" in job.error


@pytest.mark.parametrize("line", [
    "WARNING: tb/counter_tb.sv:27: $readmemh: Unable to open {} for reading.",
    "ERROR: tb/counter_tb.sv:27: $readmemh: Unable to open {} for reading.",
    "$readmemh: Unable to open {} for reading."])
async def test_a_missing_data_file_fails_the_run_and_is_named(tmp_path, line):
    class Runtime(DataRuntime):
        async def tool_version(self, name):
            return "Icarus Verilog 12.0"

        def missing_line(self, name):
            return line.format(name)

    job, _root = await data_run(tmp_path, Runtime("golden.hex"), IcarusAdapter, call=LATE)
    assert job.status == "failed"
    assert "The data file golden.hex was not found" in job.error
    assert job.errorDetails.hint.startswith("It is at tb/golden.hex.")


async def test_requires_runner_and_valid_engine():
    from nanomuckd.models import SimulationStartRequest

    runtime = IcarusRuntime()
    runtime.missing_runner = True
    assert not (await IcarusAdapter(runtime, ProjectService()).probe()).available
    with pytest.raises(ValueError):
        SimulationStartRequest(descriptorPath="example.sbproj", engine="shell")


async def test_real_icarus_counter_when_installed(tmp_path):
    import asyncio

    from nanomuckd.runtime import detect_runtime

    runtime = detect_runtime()
    service = ProjectService()
    adapter = IcarusAdapter(runtime, service)
    if not (await asyncio.wait_for(adapter.probe(), timeout=20)).available:
        pytest.skip("Icarus/vvp runtime not installed")
    project = service.create(str(tmp_path), "IcarusSmoke", "counter")
    manager = JobManager(adapter, EventHub(), service)
    created = await manager.create_simulation(project)
    try:
        job = await asyncio.wait_for(manager.wait(created.id), timeout=30)
    except TimeoutError:
        await manager.cancel(created.id)
        await asyncio.wait_for(manager.wait(created.id), timeout=5)
        raise
    assert job.status == "succeeded", job.error
    assert job.artifacts
    assert "$enddefinitions" in Path(project.root, job.artifacts[0].path).read_text()


class FailingIcarus(IcarusRuntime):
    """vvp fails; ``leftover`` is a trace that was in the run folder before it started."""

    writes_trace = True
    leftover = None

    async def run(self, command, cwd, on_output, cancel):
        if command[0] == "iverilog":
            run_dir = cwd / Path(command[command.index("-o") + 1]).parent
            if self.leftover:
                (run_dir / self.leftover).write_text("$comment an earlier run $end\n")
            return ProcessResult(0, False)
        await on_output("ERROR: assertion failed")
        if self.writes_trace:
            (cwd / "counter.vcd").write_text("$enddefinitions $end\n#10\n")
            (cwd / "counter.view.vcd").write_text("$enddefinitions $end\n")
        return ProcessResult(1, False)


async def failed_icarus(tmp_path, **settings):
    service = ProjectService()
    project = service.create(str(tmp_path), "Failing", "counter")
    runtime = FailingIcarus()
    for name, value in settings.items():
        setattr(runtime, name, value)
    manager = JobManager(IcarusAdapter(runtime, service), EventHub(), service)
    job = await manager.wait((await manager.create_simulation(project)).id)
    assert job.status == "failed" and "exit code 1" in job.error
    return project, manager, job


async def test_fix2_0_failed_icarus_run_lists_the_trace_it_wrote(tmp_path):
    project, manager, job = await failed_icarus(tmp_path)
    assert [(a.name, a.mediaType) for a in job.artifacts] == [
        ("counter.vcd", "application/vnd.vcd")
    ]
    assert Path(project.root, job.artifacts[0].path).is_file()
    manager.load_history(project)  # the record on disk carries it too
    assert [a.name for a in manager.get(job.id).artifacts] == ["counter.vcd"]


async def test_fix2_0_failed_icarus_run_never_lists_a_trace_it_did_not_write(tmp_path):
    _, _, job = await failed_icarus(tmp_path, writes_trace=False, leftover="stale.vcd")
    assert job.artifacts == []


async def test_fix2_0_a_leftover_trace_is_left_out_beside_the_new_one(tmp_path):
    _, _, job = await failed_icarus(tmp_path, leftover="stale.vcd")
    assert [a.name for a in job.artifacts] == ["counter.vcd"]


async def test_fix2_0_a_trace_the_run_rewrites_is_its_own(tmp_path):
    _, _, job = await failed_icarus(tmp_path, leftover="counter.vcd")
    assert [a.name for a in job.artifacts] == ["counter.vcd"]


class SpeakingIcarus(IcarusRuntime):
    def __init__(self, compiler=(), test=(), code=1):
        self.said, self.code = {"iverilog": compiler, "vvp": test}, code

    async def run(self, command, cwd, on_output, cancel):
        for line in self.said[command[0]]:
            await on_output(line)
        failed = command[0] == ("vvp" if self.said["vvp"] else "iverilog")
        return ProcessResult(self.code if failed else 0, False)


@pytest.mark.parametrize(("runtime", "error"), [
    (SpeakingIcarus(["tb/counter_tb.sv:12: syntax error",
                     "tb/counter_tb.sv:12: error: Invalid module item.", "I give up."], code=2),
     "tb/counter_tb.sv, line 12: The Verilog text has a mistake here or just before: syntax "
     "error. (Icarus compilation failed with exit code 2)"),
    (SpeakingIcarus(test=["FATAL: tb/counter_tb.sv:22: got 2", "       Time: 55  Scope: tb"]),
     "tb/counter_tb.sv, line 22: got 2. (Icarus simulation failed with exit code 1)"),
    # vvp 12 with -N: without it the run waits for a person at a prompt, and then ends with 0.
    (SpeakingIcarus(test=["ERROR: wrong", "tb/counter_tb.sv:22: $stop called at 0 (1s)"]),
     "tb/counter_tb.sv, line 22: The test bench ended this run itself, with $stop. "
     "(Icarus simulation failed with exit code 1)"),
    (SpeakingIcarus(), "Icarus compilation failed with exit code 1"),
])
async def test_the_reason_of_icarus_comes_first(tmp_path, runtime, error):
    service = ProjectService()
    project = service.create(str(tmp_path), "Reason", "counter")
    manager = JobManager(IcarusAdapter(runtime, service), EventHub(), service)
    job = await manager.wait((await manager.create_simulation(project)).id)
    assert job.status == "failed" and job.error == error


PACKAGE = "package my_pkg;\n  localparam int N = {};\nendpackage\n"


@pytest.mark.parametrize(("text", "line", "hint"), [
    ("module b;\n  wire a\n  wire c;\nendmodule\n", 3,
     "Often a ; is missing at the end of the line before (line 2)."),
    (PACKAGE.format(4), 1, "Does another file of the list have a package my_pkg, too? Then nothing "
     "is wrong in this line. Take one of the two files out of the list in Project settings, RTL "
     "inputs, or give one of the two packages another name."),
])
async def test_the_run_says_what_to_do_about_a_syntax_error(tmp_path, text, line, hint):
    """Run output shows the reason that the run keeps, with its hint, as for Verilator."""
    service = ProjectService()
    project = service.create(str(tmp_path), "Syntax", "counter")
    Path(project.root, "src", "a.sv").write_text(PACKAGE.format(3), encoding="utf-8")
    Path(project.root, "src", "b.sv").write_text(text, encoding="utf-8")
    project.descriptor["design"]["sources"] += ["src/a.sv", "src/b.sv"]
    runtime = SpeakingIcarus([f"src/b.sv:{line}: syntax error", "I give up."], code=2)
    manager = JobManager(IcarusAdapter(runtime, service), EventHub(), service)
    job = await manager.wait((await manager.create_simulation(project)).id)
    details = saved_failure(project, job.id)
    assert (details["file"], details["line"], details["hint"]) == ("src/b.sv", line, hint)
    assert job.status == "failed" and job.error == (
        f"src/b.sv, line {line}: The Verilog text has a mistake here or just before: syntax error. "
        "(Icarus compilation failed with exit code 2)")


async def test_icarus_names_a_missing_listed_file(tmp_path):
    service = ProjectService()
    project = service.create(str(tmp_path), "Missing", "counter")
    Path(project.root, "src", "counter.sv").unlink()
    manager = JobManager(IcarusAdapter(IcarusRuntime(), service), EventHub(), service)
    job = await manager.wait((await manager.create_simulation(project)).id)
    assert job.error == (
        "The file src/counter.sv is on the project's list of files, but it is not in the folder. "
        "(Simulation input does not exist: src/counter.sv)")


async def test_a_design_without_a_test_is_not_simulated_without_end(tmp_path):
    """V10: an imported design whose top is simulated by itself ran until someone stopped it."""
    service = ProjectService()
    project = service.create(str(tmp_path), "NoTest", "counter")
    project.descriptor["design"]["testbenches"] = []
    project.descriptor["simulation"]["top"] = project.descriptor["design"]["top"]
    runtime = IcarusRuntime()
    manager = JobManager(IcarusAdapter(runtime, service), EventHub(), service)
    job = await manager.wait((await manager.create_simulation(project)).id)
    assert job.status == "failed" and job.commands == []
    assert "is the design, not a test: nothing drives its inputs (clk" in job.error
    assert "(Nothing was started)" in job.error
    reason = no_test(project.root, project.descriptor, "verilator")
    assert (reason.action, reason.file) == ("settings.simulation", "src/counter.sv"), reason

    # A test that stands among the sources drives itself: it has no inputs.
    bench = Path(project.root, "src", "self.sv")
    bench.write_text("module self_test; initial $finish; endmodule\n")
    project.descriptor["design"]["sources"].append("src/self.sv")
    project.descriptor["simulation"]["top"] = "self_test"
    assert no_test(project.root, project.descriptor, "verilator") is None


READS_SEED = """module counter_tb;
  integer seed;
  initial begin
    if (!$value$plusargs("seed=%d", seed)) seed = 1;
    $display("%0d", $random(seed));
    $finish;
  end
endmodule
"""


class NumberedIcarus(FakeRuntime):
    async def tool_version(self, name):
        return "Icarus Verilog 12.0" if name in {"iverilog", "vvp"} else None


async def numbered(tmp_path, bench=None, adapter=None, **simulation):
    service = ProjectService()
    project = service.create(str(tmp_path), "Numbered", "counter")
    if bench is not None:
        Path(project.root, "tb/counter_tb.sv").write_text(bench, encoding="utf-8")
    project.descriptor["simulation"] |= {"engine": "icarus"} | simulation
    manager = JobManager(IcarusAdapter(NumberedIcarus(), service), EventHub(), service)
    return await manager.wait((await manager.create_simulation(project, adapter=adapter)).id)


async def test_the_number_and_the_options_reach_the_simulator(tmp_path):
    job = await numbered(tmp_path, READS_SEED, seed=1234, plusargs=["+LEN=20"])
    assert job.status == "succeeded", job.error
    assert job.commands[-1] == ["vvp", "-N", "simulation.vvp", "+LEN=20", "+seed=1234"]
    assert (job.test, job.remarks) == ({"seed": 1234, "plusargs": ["+LEN=20"]}, [])
    assert list(job.toolVersions) == ["iverilog"]   # what "Run again with this number" starts


@pytest.mark.parametrize(("bench", "said"), [
    (READS_SEED, False), (None, True),
    ('// $value$plusargs("seed=%d", seed)\nmodule counter_tb; initial $finish; endmodule\n', True),
    ("module counter_tb;\n  `include \"number.vh\"\nendmodule\n", False),
    ('module counter_tb; int n; initial begin\n  void\'($value$plusargs("LEN=%d", n));\n'
     '  $display("seed is fixed");\nend endmodule\n', True),
    ('module counter_tb; int n; initial void\'($value$plusargs("seeds=%d", n)); endmodule\n', True),
    ('module counter_tb; int n; initial void\'($value$plusargs ( "seed=%d", n)); endmodule\n',
     False),
    ('module counter_tb; initial if ($test$plusargs("seed")) $finish; endmodule\n', False)],
    ids=["read", "of the template", "only in a comment", "in an included file", "another text",
         "another option", "with blanks", "only asked for"])
async def test_an_unread_number_is_said(tmp_path, monkeypatch, bench, said):
    """Icarus gives $random the same values whatever the number is, so the test has to read it."""
    real = ProjectService.create

    def create(self, *given):
        project = real(self, *given)
        Path(project.root, "tb/number.vh").write_text(
            'initial begin : number\n  integer n;\n  void\'($value$plusargs("seed=%d", n));\nend\n',
            encoding="utf-8")
        return project
    monkeypatch.setattr(ProjectService, "create", create)
    job = await numbered(tmp_path, bench, seed=5)
    assert job.remarks == ([{"id": "seed", "text": "The test does not read +seed, so the random "
                             "number changes nothing in Icarus."}] if said else [])
    plain = tmp_path / "none"
    plain.mkdir()
    assert (await numbered(plain, bench)).remarks == []    # no number, no word


async def test_the_simulator_of_the_run_decides_what_is_said(tmp_path):
    """A test for Verilator can be run in Icarus once, and the other way round."""
    from nanomuckd.adapters import VerilatorAdapter
    other = VerilatorAdapter(FakeRuntime(), ProjectService())
    assert (await numbered(tmp_path, adapter=other, seed=5)).remarks == []
    service = ProjectService()
    project = service.create(str(tmp_path), "Once", "counter")
    project.descriptor["simulation"]["seed"] = 5
    manager = JobManager(other, EventHub(), service)
    job = await manager.wait((await manager.create_simulation(
        project, adapter=IcarusAdapter(NumberedIcarus(), service))).id)
    assert [one["id"] for one in job.remarks] == ["seed"]
