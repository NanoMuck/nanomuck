"""What a Monte Carlo run says when nothing varied, and when the kit cannot vary a size.

Nothing here starts a tool: the stand-ins answer as ngspice did.
"""

from __future__ import annotations

import asyncio
import json
import re
from pathlib import Path

import pytest
from nanomuckd.adapters.monte_carlo import MonteCarloAdapter
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.models import Job
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import ProcessResult
from test_node_models import GF180, NETLIST, SKY130, Tools, project, run

LVT = "sky130_fd_pr__nfet_01v8_lvt"
CIRCUIT = f"""* A low threshold transistor of the kit, and one of the person
Vdd vdd 0 1.8
XM1 out vdd 0 0 {LVT} w=2 l=0.15
M2 out vdd 0 0 nch w=1
.end
"""
WAY = f"  m.xm1.m{LVT} out vdd 0 0 {LVT}__model l=    1.5e-01     w=    2.0e+00     nf=    1.0e+00"
MEASURED = [{"name": "final", "signal": "v(out)"}]


class Sampler(Tools):
    """An ngspice that gives these last values, one for each sample, or stops with these lines."""

    def __init__(self, *values: float, stops: tuple[str, ...] = ()) -> None:
        super().__init__()
        self.values, self.stops = list(values), stops

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        result = await super().run(command, cwd, on_output, cancel)
        if not command[-1].endswith("simulation.cir"):
            return result
        for line in self.stops:
            await on_output(line)
        if self.stops:
            ((cwd / command[-1]).parent / "waveforms.dat").unlink()
            return ProcessResult(returncode=1)
        ((cwd / command[-1]).parent / "waveforms.dat").write_text(
            f"time v(out)\n0 0\n1 {self.values.pop(0)}\n", encoding="utf-8")
        return result


def a_job(tmp_path: Path) -> Job:
    return Job(id="run", projectRoot=str(tmp_path), projectName="p")


def kept(job: Job) -> list[str]:
    """The files that the run shows, by their place in its folder."""
    return [one.path.removeprefix(".wafersmith/runs/run/") for one in job.artifacts]


def sampled(tmp_path: Path, tools: Tools, pdk: str | None, variation: str, *,
            samples: int = 1, netlist: str = CIRCUIT, job: Job | None = None,
            **settings) -> tuple[dict, list[str]]:
    """The report of the run, and its log."""
    info = project(tmp_path, pdk, netlist=netlist, monteCarlo={
        "samples": samples, "seed": 7, "variation": variation, "measurements": MEASURED,
        **settings})
    log: list[str] = []

    async def heard(line: str) -> None:
        log.append(line)

    async def ignore(*_args) -> None:
        pass

    asyncio.run(MonteCarloAdapter(tools, ProjectService()).run(
        job or a_job(tmp_path), info, asyncio.Event(), ignore, heard))
    report = tmp_path / ".wafersmith" / "runs" / "run" / "monte-carlo.json"
    return json.loads(report.read_text(encoding="utf-8")), log


# ------------------------------------------------------------- a size without process spread


def stopped(tmp_path: Path, pdk: str, variation: str, *lines: str) -> SimulationFailed:
    with pytest.raises(SimulationFailed) as caught:
        sampled(tmp_path, Sampler(stops=(*lines, "ERROR: fatal error in ngspice, exit(1)")), pdk,
                variation)
    return caught.value


NO_MODEL = ("Error on line 56 or its substitute:", WAY, "could not find a valid modelname")


@pytest.mark.parametrize("variation", ["process", "combined"])
def test_a_size_that_the_kit_does_not_vary_is_named(tmp_path: Path, variation: str) -> None:
    error = stopped(tmp_path, SKY130, variation, *NO_MODEL)
    assert str(error) == (
        "bench.cir, line 3: SkyWater SKY130 has the process spread only for some sizes. XM1 "
        f"({LVT}, w=2, l=0.15) is not one of them. (ngspice failed with exit code 1)")
    assert "w 1, 3, 5 or 7" in error.reason.hint and '"mismatch"' in error.reason.hint
    assert (error.reason.file, error.reason.line) == ("bench.cir", 3)
    assert error.reason.action == "settings.monteCarlo"


def test_without_a_name_in_the_log_it_is_one_of_the_transistors(tmp_path: Path) -> None:
    error = stopped(tmp_path, SKY130, "process", "Error on line 56 or its substitute:",
                    "could not find a valid modelname")
    assert "only for some sizes. A transistor of this circuit has another one." in str(error)
    assert '"mismatch"' in error.reason.hint


def test_a_size_in_the_wrong_unit_keeps_the_reason_about_the_unit(tmp_path: Path) -> None:
    in_metres = WAY.replace("1.5e-01", "1.5e-07").replace("2.0e+00", "2.0e-06")
    error = stopped(tmp_path, SKY130, "process", NO_MODEL[0], in_metres, NO_MODEL[2])
    assert "no transistor of this size" in str(error) and "micrometres" in error.reason.hint


def test_the_wrong_corner_leads_to_its_field(tmp_path: Path) -> None:
    info = project(tmp_path, SKY130, corner="ss", monteCarlo={
        "samples": 1, "seed": 7, "variation": "process", "measurements": MEASURED})
    with pytest.raises(SimulationFailed, match="PDK corner in Analysis settings") as caught:
        run(MonteCarloAdapter(Tools(), ProjectService()), info)
    assert caught.value.reason.action == "settings.analog"


@pytest.mark.parametrize(("pdk", "variation"), [(SKY130, "mismatch"), (GF180, "process")])
def test_other_runs_keep_the_reason_about_the_size(tmp_path: Path, pdk: str,
                                                   variation: str) -> None:
    error = stopped(tmp_path, pdk, variation, *NO_MODEL)
    assert "the process has no transistor of this size" in str(error)
    assert "process spread" not in str(error) + error.reason.hint


@pytest.mark.parametrize("lines", [
    ("Error on line 40 or its substitute:", "  m2 out vdd 0 0 nch w=1"),
    ("Error on line 40 or its substitute:", "  m.x1.m2 out vdd 0 0 nch w=1"),
    # Without the part, but the line is one of the circuit: the models before it are four lines.
    ("Error on line 8 or its substitute:",)])
def test_a_part_that_is_not_of_the_kit_is_not_blamed_on_it(tmp_path: Path,
                                                          lines: tuple[str, ...]) -> None:
    error = stopped(tmp_path, SKY130, "process", *lines, "could not find a valid modelname")
    assert "There is no transistor model nch: M2 out vdd 0 0 nch w=1" in str(error)
    assert "XM2 out vdd 0 0 sky130_fd_pr__nfet_01v8 w=1 l=0.15" in error.reason.hint
    assert "process spread" not in f"{error}{error.reason.hint}"


def test_another_mistake_in_a_process_run_keeps_its_own_reason(tmp_path: Path) -> None:
    error = stopped(tmp_path, SKY130, "process", "Undefined parameter [wide]",
                    "Netlist line no. 8")
    assert "The parameter wide is not defined" in str(error)


# ----------------------------------------------------------------------- samples without spread

SAME = "All 3 samples gave exactly the same values, so this run says nothing about the spread."


def test_equal_samples_of_a_kit_are_not_a_success_without_a_word(tmp_path: Path) -> None:
    report, log = sampled(tmp_path, Sampler(0.5, 0.5, 0.5), SKY130, "process", samples=3)
    assert report["note"].startswith(SAME) and "process kit" in report["note"]
    assert report["noSpread"] == report["note"] and log[-1] == report["note"]


def test_equal_samples_of_a_tolerance_name_the_numbers_that_nothing_uses(tmp_path: Path) -> None:
    report, log = sampled(
        tmp_path, Sampler(0.5, 0.5, 0.5), None, "tolerance", samples=3,
        netlist=NETLIST.replace("Rl vdd out 10k", ".param r=1\nRl vdd out 10k"),
        parameters={"r": {"distribution": "uniform", "minimum": 1, "maximum": 2}})
    assert report["note"].startswith(SAME) and "{r}" in report["note"]
    assert log[-1] == report["note"]


@pytest.mark.parametrize(("samples", "values"), [(3, (0.5, 0.5, 0.6)), (1, (0.5,))])
def test_samples_that_differ_and_one_alone_say_nothing_about_it(
        tmp_path: Path, samples: int, values: tuple[float, ...]) -> None:
    report, log = sampled(tmp_path, Sampler(*values), SKY130, "process", samples=samples)
    assert "noSpread" not in report and "it is not a manufacturing yield" in report["note"]
    assert not any("exactly the same" in line for line in log)


# ----------------------------------------------------------------- all samples in one start


class Common(Tools):
    """An ngspice whose curves end at a number made from the seed of the sample.

    ``wrong``: samples that end otherwise in the common run; ``says``: what is heard before the
    mark of a sample there; ``always``: what it says in every run; ``short``: samples whose curves
    end too early, alone and together; ``silent``: a sample that makes no curve alone;
    ``unheard``: samples whose mark is lost."""

    def __init__(self, *, wrong=(), says=None, always=(), short=(), silent: int | None = None,
                 unheard=(), stops_at: int | None = None) -> None:
        super().__init__()
        self.wrong, self.says, self.short, self.stops_at = wrong, says or {}, short, stops_at
        self.always, self.silent, self.unheard = always, silent, unheard
        self.numbers: dict[str, int] = {}

    def curve(self, seed: str, shift: float = 0) -> str:
        end = 0.4 if self.numbers.get(seed) in self.short else 1
        return f"time v(out)\n0 0\n{end} {int(seed) % 1000 + shift}\n"

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        if "stdbuf" not in command:
            folder = (cwd / command[-1]).parent
            if (command[-1].endswith("simulation.cir")
                    and folder.name == f"sample-{self.silent or 0:04}"):
                self.commands.append(command)
                return ProcessResult(returncode=0)
            result = await super().run(command, cwd, on_output, cancel)
            if command[-1].endswith("simulation.cir"):
                seed = re.search(r"setseed (\d+)", (cwd / command[-1]).read_text("utf-8"))[1]
                self.numbers[seed] = int(folder.name.removeprefix("sample-"))
                for line in self.always:
                    await on_output(line)
                (folder / "waveforms.dat").write_text(self.curve(seed), encoding="utf-8")
            return result
        self.commands.append(command)
        deck = (cwd / "simulation.cir").read_text(encoding="utf-8")
        for number, (seed, place) in enumerate(re.findall(
                r"setseed (\d+)\nreset\ntran 1n 1\nwrdata (\S+)/waveforms\.dat v\(out\)\n"
                r"destroy all\necho nanomuck-sample \d+\n", deck), 1):
            if number == self.stops_at:
                return ProcessResult(returncode=1)
            self.numbers.setdefault(seed, number)
            (cwd / place / "waveforms.dat").write_text(
                self.curve(seed, number in self.wrong), encoding="utf-8")
            for line in (*self.always, *self.says.get(number, ())):
                await on_output(line)
            await on_output(("(" if number in self.unheard else "") + f"nanomuck-sample {number}")
            if cancel.is_set():
                return ProcessResult(returncode=-1, cancelled=True)
        return ProcessResult(returncode=0)

    def alone(self) -> int:
        return sum(command[-1].endswith("simulation.cir") and "stdbuf" not in command
                   for command in self.commands)


def test_the_samples_after_the_second_come_from_one_start_of_ngspice(tmp_path: Path) -> None:
    tools = Common()
    report, log = sampled(tmp_path, tools, SKY130, "process", samples=6)
    assert tools.alone() == 2 and len([c for c in tools.commands if "stdbuf" in c]) == 1
    assert [one["measurements"]["final"] for one in report["records"]] == [
        one["seed"] % 1000 for one in report["records"]]
    run_dir = tmp_path / ".wafersmith" / "runs" / "run"
    assert all((run_dir / f"sample-{n:04d}" / name).is_file()
               for n in range(1, 7) for name in ("bench.cir", "waveforms.csv"))
    assert (run_dir / "together" / ".spiceinit").is_file()
    assert any("Samples 3 to 6 run in one start of ngspice" in line for line in log)


def test_the_common_run_sets_the_numbers_of_each_sample(tmp_path: Path) -> None:
    report, _ = sampled(
        tmp_path, Common(), None, "tolerance", samples=5,
        netlist=NETLIST.replace("Rl vdd out 10k", ".param Rx=1\nRl vdd out {Rx}"),
        parameters={"Rx": {"distribution": "uniform", "minimum": 1, "maximum": 2}})
    folder = tmp_path / ".wafersmith" / "runs" / "run"
    deck = (folder / "together" / "simulation.cir").read_text(encoding="utf-8")
    for one in report["records"]:
        value = f"{one['parameters']['Rx']:.17g}"
        assert f"alterparam rx={value}\nsetseed {one['seed']}\nreset\n" in deck
        bench = folder / f"sample-{one['sample']:04d}" / "bench.cir"
        assert f".param Rx={value}" in bench.read_text(encoding="utf-8")


@pytest.mark.parametrize(("tools", "alone", "told"), [
    (Common(wrong=(2,)), 6, "Sample 2 gave other digits there than alone"),
    (Common(wrong=(1,)), 6, "Sample 1 gave other digits there than alone"),
    (Common(says={4: ("doAnalyses: TRAN:  Timestep too small",)}), 5,
     'ngspice said "doAnalyses: TRAN:  Timestep too small" there, so the samples from 4 on run'),
    # The curves of the first two are the same, so only its words show that it changed nothing.
    (Common(says={1: ("Error: parameter 'vth' not found,",)}), 6,
     "Error: parameter 'vth' not found,\" there, so the samples from 3 on run alone."),
    (Common(stops_at=5), 4, "ngspice ended there too early, so the samples from 5 on run alone."),
    (Common(stops_at=6), 3, "ngspice ended there too early, so sample 6 runs alone."),
    (Common(stops_at=1), 6, "ngspice ended there too early, so the samples from 3 on run alone.")])
def test_a_sample_that_is_not_sure_runs_alone(tmp_path: Path, tools: Common, alone: int,
                                              told: str) -> None:
    report, log = sampled(tmp_path, tools, SKY130, "process", samples=6)
    assert tools.alone() == alone
    assert [one["measurements"]["final"] for one in report["records"]] == [
        one["seed"] % 1000 for one in report["records"]]
    assert any(told in line for line in log)


@pytest.mark.parametrize("tools", [
    Common(always=("Note: no error handler set",)),
    Common(says={4: ("error                                0.0312", "failed  -1.2e-05")})],
    ids=["said alone, too", "nets with these names"])
def test_a_line_that_says_nothing_new_stops_nothing(tmp_path: Path, tools: Common) -> None:
    sampled(tmp_path, tools, SKY130, "process", samples=6)
    assert tools.alone() == 2


def test_a_number_of_a_block_is_not_set_from_outside(tmp_path: Path) -> None:
    """alterparam finds only what stands outside of .subckt. Alone the text itself is changed."""
    tools = Common()
    block = ".subckt load a b\n.param Rx=1\nR1 a b {Rx}\n.ends\nX1 vdd out load"
    _, log = sampled(tmp_path, tools, None, "tolerance", samples=5,
                     netlist=NETLIST.replace("Rl vdd out 10k", block),
                     parameters={"Rx": {"distribution": "uniform", "minimum": 1, "maximum": 2}})
    assert tools.alone() == 5 and not any("stdbuf" in command for command in tools.commands)
    assert len([line for line in log if line.startswith("Rx stands inside a .subckt.")]) == 1


@pytest.mark.parametrize(("lost", "alone", "told"), [
    ((1, 2), 6, "Sample 1 gave no answer there, so the samples from 3 on run alone."),
    ((5,), 4, "Sample 5 gave no answer there, so the samples from 5 on run alone."),
    ((6,), 3, "ngspice ended there too early, so sample 6 runs alone.")])
def test_a_mark_that_was_not_heard_ends_the_common_run(
        tmp_path: Path, lost: tuple[int, ...], alone: int, told: str) -> None:
    """Without the marks of the first two samples nothing was checked, so nothing is taken."""
    tools = Common(wrong=(3, 4, 5, 6) if 1 in lost else (), unheard=lost)
    report, log = sampled(tmp_path, tools, SKY130, "process", samples=6)
    assert tools.alone() == alone and told in log
    assert [one["measurements"]["final"] for one in report["records"]] == [
        int(one["seed"]) % 1000 for one in report["records"]]


def test_the_curves_of_a_common_run_that_was_given_up_are_no_answer(tmp_path: Path) -> None:
    tools = Common(short=(3,), silent=3)  # the common run made a curve for it, and it alone none
    with pytest.raises(SimulationFailed, match="without producing waveform data"):
        sampled(tmp_path, tools, SKY130, "process", samples=6)
    left = tmp_path / ".wafersmith/runs/run/sample-0003"
    assert left.is_dir() and not [one.name for one in left.iterdir() if one.stem == "waveforms"]


def test_a_sample_that_ends_too_early_gives_the_reason_of_the_single_run(tmp_path: Path) -> None:
    tools = Common(short=(4,))
    with pytest.raises(SimulationFailed) as caught:
        sampled(tmp_path, tools, SKY130, "process", samples=6)
    assert tools.alone() == 3 and "ended at 400 ms of 1 s" in str(caught.value)


def test_a_short_run_starts_no_common_run(tmp_path: Path) -> None:
    tools = Common()
    sampled(tmp_path, tools, SKY130, "process", samples=3)
    assert tools.alone() == 3 and not any("stdbuf" in command for command in tools.commands)


def test_stop_ends_the_common_run(tmp_path: Path) -> None:
    cancel = asyncio.Event()

    class Stopped(Common):
        async def run(self, command, cwd, on_output, stop) -> ProcessResult:
            if "stdbuf" not in command:
                return await super().run(command, cwd, on_output, stop)
            self.commands.append(command)
            cancel.set()
            await asyncio.wait_for(stop.wait(), 5)
            return ProcessResult(returncode=-1, cancelled=True)

    info = project(tmp_path, SKY130, netlist=CIRCUIT, monteCarlo={
        "samples": 9, "seed": 7, "variation": "process", "measurements": MEASURED})
    tools = Stopped()

    async def ignore(*_args) -> None:
        pass

    assert asyncio.run(MonteCarloAdapter(tools, ProjectService()).run(
        Job(id="run", projectRoot=info.root, projectName="p"), info, cancel, ignore, ignore)) == []
    assert tools.alone() == 2


# ------------------------------------------------------------------- the frequency of a sample


class Ringing(Sampler):
    """An ngspice whose curve is a clock with so many periods in the run. 0: it does not start."""

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        periods = self.values[0] if self.values else 0
        result = await super().run(command, cwd, on_output, cancel)
        if command[-1].endswith("simulation.cir"):
            rows = [f"{i / 1000} {int(i * periods / 1000 % 1 >= 0.5)}\n" for i in range(1001)]
            ((cwd / command[-1]).parent / "waveforms.dat").write_text(
                "time v(out)\n" + "".join(rows), encoding="utf-8")
        return result


CLOCK = {"name": "clock", "signal": "v(out)", "statistic": "frequency"}


def test_the_frequency_of_the_samples_is_measured(tmp_path: Path) -> None:
    report, _ = sampled(tmp_path, Ringing(10, 12, 14), SKY130, "process", samples=3,
                        measurements=[CLOCK | {"minimum": 9, "maximum": 15}])
    assert [one["measurements"]["clock"] for one in report["records"]] == pytest.approx(
        [10, 12, 14], rel=0.01)
    assert report["summary"]["clock"]["unit"] == "Hz" and report["passed"] == 3


def test_a_sample_without_a_beat_counts_as_missed_and_the_others_stay(tmp_path: Path) -> None:
    job = a_job(tmp_path)
    with pytest.raises(SimulationFailed) as caught:
        sampled(tmp_path, Ringing(10, 0, 14), SKY130, "process", samples=3, job=job,
                measurements=[CLOCK, *MEASURED])
    assert str(caught.value) == "1 of 3 samples found no regular beat; see monte-carlo.json"
    # The curve that has no beat is there for a look, beside one that has.
    assert kept(job) == ["monte-carlo.json", "samples.csv", "sample-0001/waveforms.csv",
                         "sample-0002/waveforms.csv"]
    folder = tmp_path / ".wafersmith/runs/run"
    report = json.loads((folder / "monte-carlo.json").read_text(encoding="utf-8"))
    # The window draws every number of a record, so a sample without one has no record.
    assert [one["sample"] for one in report["records"]] == [1, 3]
    assert (report["samples"], report["passed"]) == (3, 2)
    assert report["summary"]["clock"]["mean"] == pytest.approx(12, rel=0.01)
    assert report["withoutBeat"] == [2] and report["note"].startswith(
        "Sample 2 has no regular beat, so it counts as missed and is not in the table or in the "
        "average.")
    rows = (folder / "samples.csv").read_text(encoding="utf-8").splitlines()
    assert len(rows) == 4 and rows[2].split(",")[2:] == ["0", "", "0.0"]


def test_samples_outside_the_limits_and_without_a_beat_are_both_named(tmp_path: Path) -> None:
    with pytest.raises(SimulationFailed) as caught:
        sampled(tmp_path, Ringing(10, 0, 14), SKY130, "process", samples=3,
                measurements=[CLOCK | {"maximum": 12}])
    assert str(caught.value) == ("1 of 3 samples are outside the limits and 1 found no regular "
                                 "beat; see monte-carlo.json")


def test_a_run_in_which_no_sample_has_a_beat_says_so(tmp_path: Path) -> None:
    job = a_job(tmp_path)
    with pytest.raises(SimulationFailed) as caught:
        sampled(tmp_path, Ringing(0, 0), SKY130, "process", samples=2, job=job,
                measurements=[CLOCK, *MEASURED])
    assert str(caught.value) == (
        "No sample has a regular beat in v(out), so there is no frequency to compare. Look at the "
        "curve: does the circuit start to swing, and does the run hold at least 5 equal periods?")
    # The curve that the sentence speaks of, and what else was measured.
    assert kept(job) == ["samples.csv", "sample-0001/waveforms.csv"]
    assert all((tmp_path / one.path).is_file() for one in job.artifacts)
    rows = (tmp_path / job.artifacts[0].path).read_text(encoding="utf-8").splitlines()
    assert rows[0] == "sample,seed,passed,clock,final"
    assert [row.split(",")[2:] for row in rows[1:]] == [["0", "", "0.0"], ["0", "", "0.0"]]


def test_a_first_sample_without_a_beat_is_shown_once(tmp_path: Path) -> None:
    job = a_job(tmp_path)
    with pytest.raises(SimulationFailed, match="1 of 2 samples found no regular beat"):
        sampled(tmp_path, Ringing(0, 10), SKY130, "process", samples=2, job=job,
                measurements=[CLOCK])
    assert kept(job)[2:] == ["sample-0001/waveforms.csv"]


def test_the_common_run_keeps_a_sample_without_a_beat(tmp_path: Path) -> None:
    """Its curves are complete, so it has nothing to say again alone."""
    tools = Common()
    with pytest.raises(SimulationFailed, match="No sample has a regular beat"):
        sampled(tmp_path, tools, SKY130, "process", samples=6, measurements=[CLOCK])
    assert tools.alone() == 2


def test_the_temperature_of_the_analysis_counts_for_every_sample(tmp_path: Path) -> None:
    """In a sample that runs alone and in the common run: both get the same circuit."""
    info = project(tmp_path, SKY130, netlist=CIRCUIT, monteCarlo={
        "samples": 6, "seed": 7, "variation": "process", "measurements": MEASURED})
    info.descriptor["analog"]["analysis"]["temperature"] = 85
    run(MonteCarloAdapter(Common(), ProjectService()), info)
    folder = tmp_path / ".wafersmith/runs/run"
    for name in ("sample-0001", "sample-0002", "together"):
        text = (folder / name / "simulation.cir").read_text(encoding="utf-8")
        assert text.count("\n.temp 85\n.control\n") == 1, name
    assert json.loads((folder / "monte-carlo.json").read_text("utf-8"))["temperature"] == 85
