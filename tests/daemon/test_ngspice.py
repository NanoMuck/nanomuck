from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from pathlib import Path

import pytest
from nanomuckd import pdks
from nanomuckd.adapters import NgSpiceAdapter
from nanomuckd.adapters.drawn_values import plain_values
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.events import EventHub
from nanomuckd.jobs import JobManager
from nanomuckd.models import RuntimeStatus
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import ProcessResult, Runtime


class FakeNgSpiceRuntime(Runtime):
    def __init__(self) -> None:
        self.commands: list[list[str]] = []

    def status(self) -> RuntimeStatus:
        return RuntimeStatus(type="linux", status="available", detail="Test runtime")

    async def tool_version(self, executable: str) -> str | None:
        return "ngspice-44" if executable == "ngspice" else None

    def default_pdk_root(self) -> str:
        return "/opt/siliconbench/pdks"

    async def path_is_file(self, path: str) -> bool:
        return True

    async def run(
        self,
        command: list[str],
        cwd: Path,
        on_output: Callable[[str], Awaitable[None]],
        cancel: asyncio.Event,
    ) -> ProcessResult:
        self.commands.append(command)
        await on_output("Transient analysis complete")
        if "xschem" in command:
            run_dir = cwd / command[command.index("--netlist_path") + 1]
            schematic = Path(command[-1]).stem
            (run_dir / f"{schematic}.spice").write_text("Vin in 0 1\n.end\n", encoding="utf-8")
        elif command[0] == "cp":
            (cwd / command[-1]).write_text("set ngbehavior=hsa\n", encoding="utf-8")
        else:
            run_dir = (cwd / command[-1]).parent
            (run_dir / "waveforms.dat").write_text(
                "time v(in) v(out)\n0 0 0\n0.03 1 0.5\n", encoding="utf-8"
            )
        return ProcessResult(returncode=0, cancelled=cancel.is_set())


def without_limits(project):
    """The curve of the stand-in is no circuit. Limits have their own tests: waveform_checks."""
    project.descriptor["analog"].pop("checks", None)
    return project


async def test_ngspice_explicit_compatible_executable(tmp_path: Path) -> None:
    projects = ProjectService()
    project = without_limits(
        projects.create(str(tmp_path), "Pinned simulator", "rc-transient"))
    runtime = FakeNgSpiceRuntime()
    adapter = NgSpiceAdapter(runtime, projects, executable="/usr/bin/ngspice")

    async def stage(name, command):
        pass

    async def output(line):
        pass

    from nanomuckd.models import Job

    await adapter.run(
        Job(id="pinned", projectRoot=project.root, projectName="Pinned simulator"),
        project,
        asyncio.Event(),
        stage,
        output,
    )
    assert runtime.commands[-1][0] == "/usr/bin/ngspice"


async def test_ngspice_job_creates_plot_ready_waveforms(tmp_path: Path) -> None:
    projects = ProjectService()
    project = without_limits(projects.create(str(tmp_path), "RC Lab", "rc-transient"))
    manager = JobManager(
        NgSpiceAdapter(FakeNgSpiceRuntime(), projects),
        EventHub(),
        projects,
        job_prefix="spice",
        job_kind="analog_simulation",
    )
    created = await manager.create_simulation(project)
    for _ in range(100):
        current = manager.get(created.id)
        assert current is not None
        if current.status not in {"queued", "running"}:
            break
        await asyncio.sleep(0.01)
    assert current.status == "succeeded"
    assert current.kind == "analog_simulation"
    assert current.toolVersions == {"ngspice": "ngspice-44"}
    assert current.artifacts[0].mediaType == "text/csv; profile=waveform"
    # Without a process there is no corner to name.
    assert current.runOptions["analysis"] == "transient" and current.runOptions["corner"] is None
    csv_text = (Path(project.root) / current.artifacts[0].path).read_text(encoding="utf-8")
    assert csv_text.splitlines()[0] == "time,v(in),v(out)"


async def test_sky130_schematic_uses_installed_pdk_config_and_models(tmp_path: Path) -> None:
    projects = ProjectService()
    project = without_limits(
        projects.create(str(tmp_path), "CMOS Lab", "sky130-cmos-inverter"))
    runtime = FakeNgSpiceRuntime()
    manager = JobManager(
        NgSpiceAdapter(runtime, projects), EventHub(), projects,
        job_prefix="spice", job_kind="analog_simulation",
    )
    created = await manager.create_simulation(project)
    for _ in range(100):
        current = manager.get(created.id)
        assert current is not None
        if current.status not in {"queued", "running"}:
            break
        await asyncio.sleep(0.01)
    assert current.status == "succeeded"
    netlist_command = runtime.commands[0]
    assert netlist_command[:6] == [
        "env", "PDK_ROOT=/opt/siliconbench/pdks", "PDK=sky130A", "xschem", "--rcfile",
        "/opt/siliconbench/pdks/sky130A/libs.tech/xschem/xschemrc",
    ]
    driver = Path(project.root) / ".wafersmith" / "runs" / current.id / "simulation.cir"
    assert '.lib "/opt/siliconbench/pdks/sky130A/libs.tech/ngspice/sky130.lib.spice" tt' in (
        driver.read_text(encoding="utf-8")
    )
    assert runtime.commands[1][0] == "cp"
    assert runtime.commands[2] == [
        "env", "PDK_ROOT=/opt/siliconbench/pdks", "PDK=sky130A", "ngspice", "-b", "simulation.cir",
    ]
    assert (driver.parent / ".spiceinit").is_file()


PLACED = (  # what Xschem 3.4.6 writes for a SKY130 transistor that was placed by mouse
    "** sch_path: x\nXM1 out in 0 0 sky130_fd_pr__nfet_01v8 L=0.15 W=2 nf=1 "
    "ad=expr('int((1 + 1)/2) * 2 / 1 * 0.29')\n+ nrd=expr('0.29 / 2 ') m=1\n.end\n")


async def test_a_transistor_placed_from_the_library_of_sky130_is_simulated(tmp_path: Path) -> None:
    class Placed(FakeNgSpiceRuntime):
        async def run(self, command, cwd, on_output, cancel):
            result = await super().run(command, cwd, on_output, cancel)
            if "xschem" in command:
                folder = cwd / command[command.index("--netlist_path") + 1]
                (folder / f"{Path(command[-1]).stem}.spice").write_text(PLACED, encoding="utf-8")
            return result

    projects = ProjectService()
    project = without_limits(
        projects.create(str(tmp_path), "CMOS Lab", "sky130-cmos-inverter"))
    manager = JobManager(NgSpiceAdapter(Placed(), projects), EventHub(), projects,
                         job_prefix="spice", job_kind="analog_simulation")
    created = await manager.create_simulation(project)
    for _ in range(200):
        if (run := manager.get(created.id)).status not in {"queued", "running"}:
            break
        await asyncio.sleep(0.01)
    assert run.status == "succeeded", run.error
    folder = Path(project.root) / ".wafersmith" / "runs" / run.id
    for path in (folder / "simulation.cir", *folder.glob("*.spice")):
        text = path.read_text(encoding="utf-8")
        assert "ad='int((1 + 1)/2) * 2 / 1 * 0.29'\n+ nrd='0.29 / 2 ' m=1" in text
        assert "expr(" not in text
    assert "Wrote 2 formulas of the drawn parts the way ngspice reads them." in "\n".join(run.logs)


def test_only_the_word_that_ngspice_does_not_know_is_taken_out() -> None:
    plain = "* expr is a word\nR1 a 0 '2*expr'\nXM1 a b c d n ad='W * 0.29'\n"
    assert plain_values(plain) == (plain, 0)
    assert plain_values("XM2 a b c d n W=2 nf=1 ad=expr('int((@nf + 1)/2) * @W / @nf')") == (
        "XM2 a b c d n W=2 nf=1 ad='int((nf + 1)/2) * W / nf'", 1)


def test_ac_and_dc_analysis_validate_ranges_and_export_real_values(tmp_path: Path) -> None:
    command, axis, signals = NgSpiceAdapter._analysis_commands({
        "type": "ac", "source": "Vin", "start": "1", "stop": "1meg",
        "points": 40, "signals": ["v(out)"],
    })
    assert "ac dec 40 1 1meg" in command
    assert axis == "frequency_hz"
    assert signals == ["mag(v(out))"]
    for analysis in [
        {"type": "ac", "source": "Vin", "start": "0", "stop": "1meg", "points": 40},
        {"type": "dc", "source": "Vin", "start": "1", "stop": "0", "step": "0.1"},
        {"type": "dc", "source": "Vin", "start": "0", "stop": "1", "step": "0"},
    ]:
        with pytest.raises(SimulationFailed):
            NgSpiceAdapter._analysis_commands({**analysis, "signals": ["v(out)"]})
    raw = tmp_path / "ac.dat"
    raw.write_text("frequency magnitude\n1 0.999\n100 0.707\n", encoding="utf-8")
    target = tmp_path / "ac.csv"
    NgSpiceAdapter._convert_wrdata(raw, target, signals, axis)
    assert target.read_text().splitlines() == [
        "frequency_hz,mag(v(out))", "1.0,0.999", "100.0,0.707",
    ]
    raw.write_text("1 0.999\n10 nan\n100 0.707\n", encoding="utf-8")
    with pytest.raises(SimulationFailed, match="gave no number at frequency_hz 10"):
        NgSpiceAdapter._convert_wrdata(raw, target, signals, axis)


class MissingOsdiRuntime(FakeNgSpiceRuntime):
    async def path_is_file(self, path: str) -> bool:
        return not path.endswith("mosvar.osdi")


async def test_ihp_netlist_loads_corner_and_passes_pdk_environment(tmp_path: Path) -> None:
    from nanomuckd.models import Job

    async def ignore(*_args) -> None:
        pass

    projects = ProjectService()
    project = without_limits(projects.create(str(tmp_path), "IHP", "ihp-node"))
    project.descriptor["analog"]["corner"] = "ss"
    runtime = FakeNgSpiceRuntime()
    adapter = NgSpiceAdapter(runtime, projects)
    job = Job(id="ihp", projectRoot=project.root, projectName="IHP")
    await adapter.run(job, project, asyncio.Event(), ignore, ignore)
    circuit = Path(project.descriptor["analog"]["netlist"]).name
    assert job.runOptions == {"analysis": "transient", "circuit": circuit, "corner": "ss"}
    driver = Path(project.root) / ".wafersmith" / "runs" / "ihp" / "simulation.cir"
    assert "models/cornerMOSlv.lib\" mos_ss" in driver.read_text(encoding="utf-8")
    assert runtime.commands[0][1].endswith("ihp-sg13g2/libs.tech/ngspice/.spiceinit")
    # IHP's .spiceinit expands $PDK_ROOT/$PDK to find the compiled OSDI models.
    assert runtime.commands[1][:4] == ["env", "PDK_ROOT=/opt/siliconbench/pdks",
                                       "PDK=ihp-sg13g2", "ngspice"]

    with pytest.raises(SimulationFailed, match="mosvar.osdi is missing.*compiles the models"):
        await NgSpiceAdapter(MissingOsdiRuntime(), projects).run(
            Job(id="ihp2", projectRoot=project.root, projectName="IHP"), project,
            asyncio.Event(), ignore, ignore)


class TalkingRuntime(FakeNgSpiceRuntime):
    """An ngspice that says something and ends with this code; without curves when it fails."""

    def __init__(self, *says: str, returncode: int = 0) -> None:
        super().__init__()
        self.says, self.returncode = says, returncode

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        result = await super().run(command, cwd, on_output, cancel)
        if not command[-1].endswith("simulation.cir"):
            return result
        for line in self.says:
            await on_output(line)
        if self.returncode:
            (cwd / command[-1]).with_name("waveforms.dat").unlink()
        return ProcessResult(returncode=self.returncode, cancelled=False)


async def spice_run(tmp_path: Path, runtime: FakeNgSpiceRuntime, circuit: str | None = None,
                    template: str = "rc-transient", adapter=NgSpiceAdapter, **analog):
    """The finished job of one run of the sample, with another circuit in its file."""
    projects = ProjectService()
    project = without_limits(projects.create(str(tmp_path), "Spice", template))
    project.descriptor["analog"].update(analog)
    if circuit is not None:
        project.descriptor["analog"]["netlist"] = "analog/mine.cir"
        project.descriptor["analog"].pop("schematic", None)
        mine = Path(project.root) / "analog" / "mine.cir"
        mine.parent.mkdir(exist_ok=True)
        mine.write_text(circuit, encoding="utf-8")
    manager = JobManager(adapter(runtime, projects), EventHub(), projects,
                         job_prefix="spice", job_kind="analog_simulation")
    job = await manager.wait((await manager.create_simulation(project)).id)
    assert job is not None
    return project, job


async def test_a_part_that_was_left_out_fails_the_run(tmp_path: Path) -> None:
    runtime = TalkingRuntime("Warning: 'r1 in out' is not a valid resistor instance line, ignored!")
    _, job = await spice_run(tmp_path, runtime, "* filter\nVin in 0 1\nR1 in out\n.end\n")
    assert job.status == "failed"
    assert job.error == ("analog/mine.cir, line 3: R1 was left out by the simulator: R1 in out. "
                         "The result belongs to another circuit.")
    assert (job.errorDetails.file, job.errorDetails.line) == ("analog/mine.cir", 3)
    assert job.errorDetails.hint == "A resistor needs a value, for example 1k."
    # The curves stay for a look.
    assert [item.name for item in job.artifacts] == ["waveforms.csv", "simulation.cir"]


async def test_a_transistor_for_five_volts_at_a_low_supply_is_a_hint(tmp_path: Path) -> None:
    circuit = ("* inverter\nVdd vdd 0 1.8\nVin in 0 0\nR1 vdd out 1k\n"
               "XM1 out in 0 0 sky130_fd_pr__nfet_g5v0d10v5 w=1 l=0.5\n")
    _, job = await spice_run(tmp_path, TalkingRuntime(), circuit, pdk="sky130A")
    assert job.status == "succeeded"
    assert [line for line in job.logs if "XM1 is a 5 V transistor" in line and "Hint: " in line]


AIR = "* c\nVin in 0 1\nR1 in out 1k\nC1 out net1 1n\nI1 0 net1 1u\n"
AIR_WARNING = "Warning: singular matrix:  check node net1"


def hints(job) -> list[str]:
    return [line for line in job.logs if "Hint: " in line]


async def test_a_node_that_nothing_holds_is_a_hint_when_the_run_ended_well(tmp_path: Path) -> None:
    """ngspice says it again at every step and at every point of a sweep."""
    _, job = await spice_run(tmp_path, TalkingRuntime(*[AIR_WARNING] * 40), AIR)
    assert job.status == "succeeded"
    assert len(hints(job)) == 1 and "the node net1 (it is at C1 and I1)" in hints(job)[0]
    (tmp_path / "b").mkdir()
    _, job = await spice_run(tmp_path / "b", TalkingRuntime(
        AIR_WARNING, "Transient op failed, timestep too small", returncode=1), AIR)
    assert "The node net1 hangs in the air" in job.error and not hints(job)
    (tmp_path / "c").mkdir()
    _, job = await spice_run(tmp_path / "c", TalkingRuntime(), AIR)
    assert job.status == "succeeded" and not hints(job)


async def test_the_first_line_behind_the_models_counts(tmp_path: Path) -> None:
    circuit = "C1 out net1 1n\nI1 0 net1 1u\nVin in 0 1\nR1 in out 1k\n"
    _, job = await spice_run(tmp_path, TalkingRuntime(AIR_WARNING), circuit, pdk="sky130A")
    assert [line for line in hints(job) if "(it is at C1 and I1)" in line], job.logs[-5:]


async def test_the_samples_of_a_statistical_run_do_not_say_it_one_by_one(tmp_path: Path) -> None:
    class Sample(NgSpiceAdapter):
        async def run(self, *arguments, **more):
            return await super().run(*arguments, random_seed=7, **more)

    _, job = await spice_run(tmp_path, TalkingRuntime(AIR_WARNING), AIR, adapter=Sample)
    assert job.status == "succeeded" and not hints(job)


async def test_the_part_that_was_left_out_is_the_reason_of_a_stopped_run(tmp_path: Path) -> None:
    runtime = TalkingRuntime("Warning: 'r1 in out' is not a valid resistor instance line, ignored!",
                             "Transient op failed, timestep too small", returncode=1)
    _, job = await spice_run(tmp_path, runtime, "* filter\nVin in 0 1\nR1 in out\n")
    assert "line 3: R1 was left out" in job.error
    assert job.error.endswith("(ngspice failed with exit code 1)")
    assert [item.name for item in job.artifacts] == ["simulation.cir"]


@pytest.mark.parametrize(("circuit", "part"), [
    ("R1 in out 1k\nV1 in 0 PULSE(0 1 0 1u 1u 5m 10m)\nC1 out 0 1u\n", "R1"),
    ("V1 in 0 1\nR1 in out 1k\nC1 out 0 1u\n", "V1"),
])
async def test_a_part_in_the_place_of_the_title_stops_the_run(
    tmp_path: Path, circuit: str, part: str,
) -> None:
    runtime = FakeNgSpiceRuntime()
    _, job = await spice_run(tmp_path, runtime, circuit)
    assert job.status == "failed"
    assert job.error == ("analog/mine.cir, line 1: The first line of a circuit file is its title, "
                         f"so {part} would be left out.")
    assert (job.errorDetails.file, job.errorDetails.line) == ("analog/mine.cir", 1)
    assert job.errorDetails.hint == ("Write a title line above it, for example * RC filter. If "
                                     "this line is the title, put a * in front of it.")
    assert runtime.commands == []
    (tmp_path / "titled").mkdir()
    _, job = await spice_run(tmp_path / "titled", FakeNgSpiceRuntime(), "R2R ladder\n" + circuit)
    assert job.status == "succeeded", job.error


async def test_the_nodes_of_an_included_file_tell_a_part_from_a_title(tmp_path: Path) -> None:
    for number, (first, error) in enumerate({"Rload in out 1k": "analog/mine.cir, line 1: The ",
                                             "R2R ladder DAC": "None"}.items()):
        projects = ProjectService()
        project = without_limits(projects.create(str(tmp_path), f"Rest {number}", "rc-transient"))
        project.descriptor["analog"]["netlist"] = "analog/mine.cir"
        project.descriptor["analog"].pop("schematic", None)
        for name, text in {"parts/rest.cir": "V1 in 0 1\nC1 out 0 1u\n",
                           "analog/mine.cir": f"{first}\n.include ../parts/rest.cir\n"}.items():
            (Path(project.root) / name).parent.mkdir(exist_ok=True)
            (Path(project.root) / name).write_text(text, encoding="utf-8")
        manager = JobManager(NgSpiceAdapter(FakeNgSpiceRuntime(), projects), EventHub(), projects,
                             job_prefix="spice", job_kind="analog_simulation")
        job = await manager.wait((await manager.create_simulation(project)).id)
        assert str(job.error).startswith(error)


async def test_a_part_left_out_on_the_first_line_is_known_by_an_included_file(
    tmp_path: Path,
) -> None:
    runtime = TalkingRuntime("Warning: 'r1 a b' is not a valid resistor instance line, ignored!")
    projects = ProjectService()
    project = without_limits(projects.create(str(tmp_path), "Rest", "rc-transient"))
    project.descriptor["analog"].update(netlist="analog/mine.cir", pdk="sky130A")
    project.descriptor["analog"].pop("schematic", None)
    analog = Path(project.root) / "analog"
    analog.mkdir(exist_ok=True)
    (analog / "mine.cir").write_text("R1 a b\n.include rest.cir\n", encoding="utf-8")
    (analog / "rest.cir").write_text("V1 a 0 1\nC1 b 0 1u\n", encoding="utf-8")
    manager = JobManager(NgSpiceAdapter(runtime, projects), EventHub(), projects,
                         job_prefix="spice", job_kind="analog_simulation")
    job = await manager.wait((await manager.create_simulation(project)).id)
    assert job.status == "failed"
    assert job.error.startswith("analog/mine.cir, line 1: R1 was left out by the simulator")


async def test_behind_the_models_the_first_line_is_a_part_like_any_other(tmp_path: Path) -> None:
    runtime = FakeNgSpiceRuntime()
    _, job = await spice_run(tmp_path, runtime, "V1 in 0 1\nR1 in out 1k\nC1 out 0 1u\n",
                             pdk="sky130A")
    assert job.status == "succeeded", job.error


async def test_a_file_included_beside_the_circuit_reaches_the_simulator(tmp_path: Path) -> None:
    projects = ProjectService()
    project = without_limits(projects.create(str(tmp_path), "Include", "rc-transient"))
    root = Path(project.root)
    for name, text in {"parts/filter.spice": "* parts\n",
                       "tb/bench.cir": "* bench\n.include ../parts/filter.spice\n"}.items():
        (root / name).parent.mkdir(exist_ok=True)
        (root / name).write_text(text, encoding="utf-8")
    project.descriptor["analog"]["netlist"] = "tb/bench.cir"
    project.descriptor["analog"].pop("schematic", None)
    manager = JobManager(NgSpiceAdapter(FakeNgSpiceRuntime(), projects), EventHub(), projects,
                         job_prefix="spice", job_kind="analog_simulation")
    job = await manager.wait((await manager.create_simulation(project)).id)
    driver = root / ".wafersmith" / "runs" / job.id / "simulation.cir"
    assert '.include "parts/filter.spice"' in driver.read_text(encoding="utf-8")


async def test_a_comma_in_a_value_stops_the_run_before_it_begins(tmp_path: Path) -> None:
    runtime = FakeNgSpiceRuntime()
    _, job = await spice_run(tmp_path, runtime, "* filter\nVin in 0 1\nR1 in out 10,5k\n")
    assert job.status == "failed"
    assert job.error == 'analog/mine.cir, line 3: "10,5k" has a comma. Write 10.5k.'
    assert (job.errorDetails.file, job.errorDetails.line) == ("analog/mine.cir", 3)
    assert runtime.commands == []


class DrawingRuntime(FakeNgSpiceRuntime):
    """An Xschem that says these lines and writes this netlist."""

    def __init__(self, netlist: str, *said: str) -> None:
        super().__init__()
        self.netlist, self.said = netlist, said

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        result = await super().run(command, cwd, on_output, cancel)
        if "xschem" in command:
            for line in self.said:
                await on_output(line)
            folder = cwd / command[command.index("--netlist_path") + 1]
            (folder / f"{Path(command[-1]).stem}.spice").write_text(self.netlist, encoding="utf-8")
        return result


async def test_a_comma_in_a_drawing_names_the_part(tmp_path: Path) -> None:
    runtime = DrawingRuntime("** sch_path: x.sch\nVin in 0 1\nR1 in out 10,5k\n.end\n")
    _, job = await spice_run(tmp_path, runtime)
    assert job.error == ('schematic/rc_lowpass.sch: Part R1: "10,5k" has a comma. Write 10.5k.')
    assert job.errorDetails.line is None
    assert [command[0] for command in runtime.commands] == ["xschem"]


async def test_an_empty_drawing_is_refused(tmp_path: Path) -> None:
    runtime = DrawingRuntime("** sch_path: x.sch\n**.subckt rc_lowpass\n**.ends\n.end\n")
    _, job = await spice_run(tmp_path, runtime)
    assert job.status == "failed"
    assert job.error == ("The drawing schematic/rc_lowpass.sch has no parts, so there is nothing "
                         "to simulate.")
    assert job.errorDetails.file == "schematic/rc_lowpass.sch"
    assert [command[0] for command in runtime.commands] == ["xschem"]


@pytest.mark.parametrize("parts", ["", "Vin in 0 1\n"])
async def test_a_part_that_xschem_does_not_find_fails_the_run(tmp_path: Path, parts: str) -> None:
    """Xschem ends with 0 and leaves the part out: without this the run said "has no parts", or it
    showed the curve of another circuit."""
    runtime = DrawingRuntime(
        f"** sch_path: x.sch\n**.subckt rc_lowpass\n{parts}*  R1 -  my_res  IS MISSING !!!!\n"
        "**.ends\n.end\n", *["l_s_d(): Symbol not found: my_res.sym"] * 3)
    _, job = await spice_run(tmp_path, runtime)
    assert job.status == "failed"
    assert job.error.startswith("Xschem did not find the symbol my_res.sym in "
                                "schematic/rc_lowpass.sch.")
    assert job.errorDetails.file == "schematic/rc_lowpass.sch" and job.errorDetails.hint
    assert [command[0] for command in runtime.commands] == ["xschem"]


async def test_the_lost_symbols_are_the_reason_when_xschem_ends_with_an_error(
        tmp_path: Path) -> None:
    class Unhappy(DrawingRuntime):
        async def run(self, *words) -> ProcessResult:
            await super().run(*words)
            return ProcessResult(returncode=10, cancelled=False)   # as Xschem 3.4.6 does

    _, job = await spice_run(tmp_path, Unhappy(".end\n", "l_s_d(): Symbol not found: a.sym",
                                               "l_s_d(): Symbol not found: b.sym"))
    assert job.error == ("Xschem did not find 2 symbols of schematic/rc_lowpass.sch: a.sym and "
                         "b.sym. What they stand for is missing in the circuit. (Xschem "
                         "netlisting failed with exit code 10)")


async def test_a_title_that_xschem_does_not_find_stops_nothing(tmp_path: Path) -> None:
    runtime = DrawingRuntime("** sch_path: x.sch\nVin in 0 1\n*  l9 -  title  IS MISSING !!!!\n"
                             ".end\n", "l_s_d(): Symbol not found: lost/title.sym")
    _, job = await spice_run(tmp_path, runtime)
    assert job.status == "succeeded", job.error


async def test_a_drawing_that_only_includes_a_circuit_is_not_empty(tmp_path: Path) -> None:
    runtime = DrawingRuntime("** sch_path: x.sch\n.include /kit/circuit.spice\n.end\n")
    _, job = await spice_run(tmp_path, runtime)
    assert job.status == "succeeded", job.error


FAILED = "ERROR: fatal error in ngspice, exit(1)"


async def test_a_failed_run_names_the_part(tmp_path: Path) -> None:
    runtime = TalkingRuntime("Undefined parameter [expr]", "Netlist line no. 3", FAILED,
                             returncode=1)
    _, job = await spice_run(tmp_path, runtime,
                             "* c\nVin in 0 1\nM1 out in 0 0 nch ad={expr}\n.end\n")
    assert job.status == "failed"
    assert job.error == ("analog/mine.cir, line 3: The parameter expr is not defined: M1 out in 0 "
                         "0 nch ad={expr}. (ngspice failed with exit code 1)")
    assert (job.errorDetails.file, job.errorDetails.line) == ("analog/mine.cir", 3)
    assert [item.name for item in job.artifacts] == ["simulation.cir"]


async def test_the_line_is_the_one_of_the_persons_file(tmp_path: Path, monkeypatch) -> None:
    async def nothing_missing(*_, **__) -> dict[str, str]:
        return {}

    monkeypatch.setattr(pdks, "missing_analog_files", nothing_missing)
    for name in "ab":
        (tmp_path / name).mkdir()
    header = pdks.spice_model_header("gf180mcuD", "/pdk", "tt").count("\n")
    assert header >= 2
    circuit = "* c\nVin in 0 1\nXMN out in 0 0 sky130_fd_pr__nfet_01v8 w=1\n.step param w 1 2\n"
    step = TalkingRuntime(f"Error on line {header + 4} or its substitute:",
                          "  .step param w 1 2", "unimplemented dot command '.step'", FAILED,
                          returncode=1)
    _, job = await spice_run(tmp_path / "a", step, circuit, pdk="gf180mcuD", corner="tt")
    assert job.error == ("analog/mine.cir, line 4: ngspice does not know the command .step. "
                         "(ngspice failed with exit code 1)")
    other = TalkingRuntime("Error: unknown subckt: xmn out in 0 0 sky130_fd_pr__nfet_01v8 w=1",
                           FAILED, returncode=1)
    _, job = await spice_run(tmp_path / "b", other, circuit, pdk="gf180mcuD", corner="tt")
    assert job.error.startswith("analog/mine.cir, line 3: This transistor belongs to SKY130, the "
                                "project is set to GF180MCU.")
    assert (job.errorDetails.line, job.errorDetails.action) == (3, "settings.analog")


async def test_a_failed_run_of_a_drawing_names_the_line_of_the_recorded_circuit(
    tmp_path: Path,
) -> None:
    runtime = TalkingRuntime("Undefined parameter [expr]", FAILED, returncode=1)
    drawn = DrawingRuntime("** sch_path: x.sch\nVin in 0 1\nM1 out in 0 0 nch ad={expr}\n.end\n")
    runtime.run = _drawn_by(drawn, runtime.run)
    project, job = await spice_run(tmp_path, runtime)
    file = f".wafersmith/runs/{job.id}/simulation.cir"
    assert (job.errorDetails.file, job.errorDetails.line) == (file, 3)
    lines = (Path(project.root) / file).read_text(encoding="utf-8").splitlines()
    assert lines[2].startswith("M1 ")


def _drawn_by(drawing: DrawingRuntime, simulate):
    async def run(command, cwd, on_output, cancel) -> ProcessResult:
        return await (drawing.run if "xschem" in command else simulate)(
            command, cwd, on_output, cancel)

    return run


async def test_a_wrong_signal_is_said_also_when_the_simulator_ends_well(tmp_path: Path) -> None:
    class NoCurve(TalkingRuntime):
        async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
            result = await super().run(command, cwd, on_output, cancel)
            (cwd / command[-1]).with_name("waveforms.dat").unlink(missing_ok=True)
            return result

    _, job = await spice_run(tmp_path, NoCurve("Error: no such vector ouut"),
                             "* c\nVin in 0 1\nR1 in out 1k\n")
    assert job.error == ("There is no signal v(ouut). (ngspice completed without producing "
                         "waveform data)")
    assert job.errorDetails.hint == "Signals of this circuit: v(in), v(out)."


@pytest.mark.parametrize(("circuit", "said"), [
    ("", "analog/mine.cir: This circuit file has no parts."),
    ("module lamp(input a);\nendmodule\n",
     "analog/mine.cir: This is a Verilog file, not a circuit."),
    ("* c\nVin in 0 1\n.control\ntran 1u 1m\nquit\n.endc\n",
     "analog/mine.cir, line 5: The circuit file has its own .control part that ends the run, so "
     "there would be no curve."),
])
async def test_a_file_without_a_usable_circuit_does_not_reach_the_simulator(
    tmp_path: Path, circuit: str, said: str,
) -> None:
    runtime = FakeNgSpiceRuntime()
    _, job = await spice_run(tmp_path, runtime, circuit)
    assert (job.status, job.error) == ("failed", said)
    assert runtime.commands == []


async def test_a_drawing_with_two_names_on_a_wire_says_so(tmp_path: Path) -> None:
    """The window showed "undriven node: vin", the first line with an error."""
    class ShortedXschem(FakeNgSpiceRuntime):
        async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
            await on_output("Error: undriven node: vin")
            await on_output("Error: Net shorted: in - vin")
            return ProcessResult(returncode=10, cancelled=False)

    project, job = await spice_run(tmp_path, ShortedXschem())
    drawing = project.descriptor["analog"]["schematic"]
    assert job.status == "failed"
    assert job.error == (f"{drawing}: One wire has two names: in and vin. "
                         "(Xschem netlisting failed with exit code 10)")
    assert (job.errorDetails.file, job.errorDetails.stage) == (drawing, "netlist")
    assert "one of the two labels" in job.errorDetails.hint


async def test_a_drawing_with_an_open_input_names_the_part(tmp_path: Path) -> None:
    class OpenGate(FakeNgSpiceRuntime):
        async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
            await on_output("Error: undriven node: #net1")
            folder = Path(cwd, command[command.index("--netlist_path") + 1])
            Path(folder, f"{Path(command[-1]).stem}.spice").write_text(
                "** a\nXM1 out net1 0 0 nfet_01v8\n.end\n", encoding="utf-8")
            return ProcessResult(returncode=10, cancelled=False)

    project, job = await spice_run(tmp_path, OpenGate())
    drawing = project.descriptor["analog"]["schematic"]
    assert job.error == (f"{drawing}: An input of XM1 is not connected. "
                         "(Xschem netlisting failed with exit code 10)")
    assert "connect it with a wire" in job.errorDetails.hint


async def test_a_run_of_millions_of_periods_does_not_begin(tmp_path: Path) -> None:
    circuit = "* t\nVin in 0 PULSE(0 1.8 0 1n 1n 5n 10n)\nR1 in out 1k\nC1 out 0 1p\n"
    runtime = FakeNgSpiceRuntime()
    _, job = await spice_run(tmp_path, runtime, circuit)
    assert job.status == "failed" and runtime.commands == []
    assert job.error.startswith("analog/mine.cir, line 2: Vin repeats every 10 ns, so 0 to 30 ms")
    assert job.errorDetails.action == "settings.analog"
    # The curve of a run that stepped over its sine stays for a look.
    (tmp_path / "sine").mkdir()
    _, job = await spice_run(tmp_path / "sine", FakeNgSpiceRuntime(),
                             circuit.replace("PULSE(0 1.8 0 1n 1n 5n 10n)", "SIN(0 1 100k)"))
    assert job.error == ("analog/mine.cir, line 2: Vin repeats every 10 us, but the run has only 2 "
                         "points from 0 to 30 ms: the curve is wrong.")
    assert [item.name for item in job.artifacts] == ["waveforms.csv", "simulation.cir"]
    # Other kinds of analysis do not go through the time.
    (tmp_path / "ac").mkdir()
    _, job = await spice_run(tmp_path / "ac", FakeNgSpiceRuntime(), circuit, analysis={
        "type": "dc", "source": "Vin", "start": "0", "stop": "0.03", "step": "0.01",
        "signals": ["v(in)", "v(out)"]})
    assert job.status == "succeeded", job.error


# ----------------------------------------------------------------- the temperature of an analysis

WARM = "* divider\nVin in 0 1\nR1 in out 1k\nR2 out 0 1k\n{}.end\n"


def at(degrees: float, **more) -> dict:
    return {"type": "transient", "step": "50u", "stop": "30m", "signals": ["v(in)", "v(out)"],
            "temperature": degrees, **more}


def deck(project, job) -> str:
    return (Path(project.root) / ".wafersmith/runs" / job.id / "simulation.cir").read_text("utf-8")


@pytest.mark.parametrize(("degrees", "written"), [(125, "125"), (-40, "-40"), (0, "0"),
                                                  (36.6, "36.6")])
async def test_the_temperature_of_the_settings_stands_behind_the_circuit(
        tmp_path: Path, degrees: float, written: str) -> None:
    project, job = await spice_run(tmp_path, TalkingRuntime(), WARM.format(""),
                                   analysis=at(degrees))
    assert job.status == "succeeded"
    # Behind the last line of the circuit, so that the numbers of its lines stay the same.
    assert f"R2 out 0 1k\n.temp {written}\n.control\n" in deck(project, job)
    assert job.runOptions["temperature"] == degrees
    assert any(f"Temperature: {written} °C." in line for line in job.logs)


async def test_without_a_temperature_nothing_is_written(tmp_path: Path) -> None:
    project, job = await spice_run(tmp_path, TalkingRuntime(), WARM.format(".temp 85\n"))
    assert deck(project, job).count(".temp") == 1 and "temperature" not in job.runOptions


@pytest.mark.parametrize(("own", "said"), [
    (".temp 85\n", "85"), (".options reltol=1e-4 TEMP = 85\n", "85"), (".temp {t}\n", "{t}")])
async def test_two_temperatures_are_refused_before_the_run(tmp_path: Path, own: str,
                                                           said: str) -> None:
    runtime = TalkingRuntime()
    _, job = await spice_run(tmp_path, runtime, WARM.format(own), analysis=at(125))
    assert job.status == "failed" and not runtime.commands
    assert job.error == (f"analog/mine.cir, line 5: The circuit has a temperature of its own, "
                         f"{said}, and the analysis settings have 125 °C.")
    assert job.errorDetails.hint == (
        "Keep one of them: take this line out, or empty Temperature in Analysis settings.")


@pytest.mark.parametrize("own", [".temp 125.0\n", ".option temp=125\n", "* .temp 85\n"])
async def test_the_same_temperature_twice_is_no_mistake(tmp_path: Path, own: str) -> None:
    _, job = await spice_run(tmp_path, TalkingRuntime(), WARM.format(own), analysis=at(125))
    assert job.status == "succeeded"
