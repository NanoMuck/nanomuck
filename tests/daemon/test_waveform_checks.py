"""Limits on simulated curves: what passes, what fails, and what a person reads."""

import csv
import json
import math
import re
from pathlib import Path

import pytest
from nanomuckd.adapters import waveform_checks
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.adapters.waveform_checks import measure
from nanomuckd.models import Job

TRANSIENT = {"type": "transient", "step": "1n", "stop": "10u", "signals": ["v(out)"]}


class Run:
    def __init__(self, tmp_path: Path) -> None:
        self.root = tmp_path
        self.job = Job(id="j", projectRoot=str(tmp_path), projectName="p")
        self.log: list[str] = []
        self.curves = tmp_path / "waveforms.csv"

    async def __call__(self, rows, checks=None, analysis=TRANSIENT, header=("time", "v(out)")):
        with self.curves.open("w", encoding="utf-8", newline="") as handle:
            csv.writer(handle).writerows([header, *rows])

        async def on_log(line: str) -> None:
            self.log.append(line)

        return await waveform_checks.finish(
            self.job, [], self.curves, analysis, checks, self.root, self.root, on_log
        )

    def report(self) -> dict:
        return json.loads((self.root / "checks.json").read_text(encoding="utf-8"))


@pytest.fixture
def run(tmp_path: Path) -> Run:
    return Run(tmp_path)


@pytest.mark.parametrize(
    ("text", "value"),
    [
        ("10.24u", 10.24e-6),
        ("910n", 910e-9),
        ("1.5meg", 1.5e6),
        ("5m", 5e-3),
        ("-0.2", -0.2),
        ("3", 3.0),
        ("2g", 2e9),
        ("7p", 7e-12),
    ],
)
def test_the_numbers_of_a_project_file(text, value):
    assert waveform_checks.number(text) == pytest.approx(value, rel=1e-12, abs=0)


@pytest.mark.asyncio
async def test_the_mean_is_weighted_with_time(run):
    # 1 V for 9 us and 0 V for 1 us, with many points in the short part: a plain average of the
    # points would say 0.2 V.
    low = [[9.000001e-6 + i * 1e-7, 0.0] for i in range(10)]
    rows = [[0, 1.0], [9e-6, 1.0], *low, [10e-6, 0.0]]
    check = {
        "name": "Mean",
        "signal": "v(out)",
        "from": "0",
        "to": "10u",
        "statistic": "mean",
        "minimum": 0.89,
        "maximum": 0.91,
    }
    [report] = await run(rows, [check])
    assert report.name == "checks.json"
    assert run.report()["checks"][0]["value"] == pytest.approx(0.9, abs=1e-5)
    assert run.log[0].startswith("[nanomuck] PASS Mean: v(out) mean from 0 s to 10 us: ")


@pytest.mark.asyncio
async def test_a_value_between_two_points_lies_on_the_line(run):
    check = {
        "name": "Half way",
        "signal": "v(out)",
        "at": "5u",
        "minimum": 0.8999,
        "maximum": 0.9001,
    }
    await run([[0, 0.0], [10e-6, 1.8]], [check])
    assert run.report()["checks"][0]["value"] == pytest.approx(0.9)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("statistic", "value"), [("minimum", 0.2), ("maximum", 1.4), ("peakToPeak", 1.2)]
)
async def test_the_other_statistics_see_the_edges_of_the_window(run, statistic, value):
    # A triangle: 0 V, 1.4 V at 4 us, 0 V. The window starts and ends between two points.
    rows = [[0, 0.0], [4e-6, 1.4], [8e-6, 0.0], [10e-6, 0.0]]
    start = 4 * 0.2 / 1.4
    check = {
        "name": "x",
        "signal": "v(out)",
        "from": f"{start:.6f}u",
        "to": "6u",
        "statistic": statistic,
        "minimum": value - 1e-5,
        "maximum": value + 1e-5,
    }
    await run(rows, [check])


@pytest.mark.asyncio
async def test_one_bad_value_fails_the_run_and_the_curves_stay(run):
    checks = [
        {"name": "Code 8", "signal": "v(out)", "at": "5u", "minimum": 0.84, "maximum": 0.96},
        {
            "name": "Never above supply",
            "signal": "v(out)",
            "from": "0",
            "to": "10u",
            "statistic": "maximum",
            "maximum": 1.8,
        },
    ]
    with pytest.raises(SimulationFailed) as failure:
        await run([[0, 0.0], [10e-6, 1.0]], checks)
    assert str(failure.value) == (
        "1 of 2 checks failed. Code 8: 500 mV is outside 840 mV to 960 mV. "
        "Look at the curves and at checks.json."
    )
    assert [artifact.name for artifact in run.job.artifacts] == ["checks.json"]
    assert run.report()["passed"] is False
    assert [entry["passed"] for entry in run.report()["checks"]] == [False, True]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("change", "said"),
    [
        ({"at": "11u"}, "outside the run, which goes from 0 s to 10 us"),
        ({"signal": "v(other)"}, "v(other) is not one of the signals of this analysis"),
        (
            {"at": None, "from": "5u", "to": "5u", "statistic": "mean"},
            "its end is not after its start",
        ),
    ],
)
async def test_a_point_that_cannot_be_read_is_a_failure_not_a_skip(run, change, said):
    check = {"name": "x", "signal": "v(out)", "at": "5u", "minimum": 0} | change
    check = {key: value for key, value in check.items() if value is not None}
    with pytest.raises(SimulationFailed, match="1 of 1 checks failed"):
        await run([[0, 1.0], [10e-6, 1.0]], [check])
    assert run.report()["checks"][0]["problem"] == said


@pytest.mark.asyncio
async def test_a_limit_of_another_analysis_is_named_and_left_out(run):
    check = {"name": "Gain", "signal": "v(out)", "analysis": "ac", "at": "1k", "minimum": 70}
    await run([[0, 1.0], [10e-6, 1.0]], [check])
    assert run.log == [
        "[nanomuck] Not checked: Gain belongs to the ac analysis, this run is transient"
    ]
    assert run.report()["skipped"] == ["Gain"]
    assert run.report()["passed"] is False  # nothing was checked, so nothing has passed


@pytest.mark.asyncio
async def test_the_gain_of_an_ac_run(run):
    analysis = {"type": "ac", "source": "Vin", "start": "1k", "stop": "100k", "points": 1}
    check = {"name": "Gain", "signal": "v(out)", "analysis": "ac", "at": "10k", "minimum": 70}
    await run(
        [[1e3, 72.0], [1e4, 71.0], [1e5, 30.0]], [check], analysis, ("frequency_hz", "mag(v(out))")
    )
    assert run.report()["checks"][0]["value"] == pytest.approx(71.0)


@pytest.mark.asyncio
async def test_a_run_that_stops_early_fails_without_any_limit(run):
    with pytest.raises(SimulationFailed) as failure:
        await run([[0, 0.0], [3.1e-6, 1.0]])
    assert str(failure.value) == "The simulation ended at 3.1 us of 10 us. Its log says why."


@pytest.mark.asyncio
async def test_the_number_ngspice_writes_without_a_solution_is_not_a_value(run):
    # Recorded: an exponential source over 1 V after 5 us. ngspice-44 ends with exit code 0.
    said = r"found no solution: v\(out\) is 1e\+99 at 5.1 us"
    with pytest.raises(SimulationFailed, match=said):
        await run([[0, 0.0], [5.1e-6, 1e99], [10e-6, 1e99]])


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("analysis", "last", "complete"),
    [
        ({"type": "dc", "source": "V1", "start": "0", "stop": "1.8", "step": "0.1"}, 1.7, True),
        ({"type": "dc", "source": "V1", "start": "0", "stop": "1.8", "step": "0.1"}, 1.5, False),
        ({"type": "ac", "source": "V1", "start": "1", "stop": "1k", "points": 10}, 800.0, True),
        ({"type": "ac", "source": "V1", "start": "1", "stop": "1k", "points": 10}, 700.0, False),
    ],
)
async def test_sweeps_may_end_one_step_before_their_stop(run, analysis, last, complete):
    header = ("sweep_V" if analysis["type"] == "dc" else "frequency_hz", "v(out)")
    if complete:
        assert await run([[0, 0.0], [last, 1.0]], None, analysis, header) == []
    else:
        with pytest.raises(SimulationFailed, match="The simulation ended at"):
            await run([[0, 0.0], [last, 1.0]], None, analysis, header)


# ------------------------------------------------------------------- the frequency of a curve

BEAT = {"name": "Clock", "signal": "v(out)", "from": "0", "to": "10u", "statistic": "frequency"}
NONE = "no regular beat found (let the run hold at least 5 equal periods, up to its end)"


def swing(wave, points: int = 4000) -> list[list[float]]:
    """A curve over 10 us, from a function of the time."""
    return [[10e-6 * i / points, wave(10e-6 * i / points)] for i in range(points + 1)]


def sine(frequency: float, size: float = 0.9):
    return lambda t: 0.9 + size * math.sin(2 * math.pi * frequency * t)


@pytest.mark.asyncio
@pytest.mark.parametrize(("wave", "frequency"), [
    (sine(1.25e6), 1.25e6),
    (lambda t: 1.8 * ((t * 2e6) % 1 < 0.2), 2e6),  # a clock that is high for a fifth of the time
    # Noise of 40 mV on the slow edges crosses the middle many times: it is one edge.
    (lambda t: sine(5e5)(t) + 0.04 * math.sin(2 * math.pi * 47e6 * t), 5e5),
    # It starts late and slower than it runs in the end: the last periods count.
    (lambda t: 0 if t < 2e-6 else sine(5e5)(t) if t < 5e-6 else sine(2e6)(t - 5e-6), 2e6),
    (lambda t: -0.001 * sine(1e6)(t), 1e6)], ids=["sine", "clock", "noise", "late", "small"])
async def test_the_frequency_of_a_curve_is_read_from_its_last_periods(run, wave, frequency):
    await run(swing(wave), [BEAT | {"minimum": frequency * 0.99, "maximum": frequency * 1.01}])
    [found] = run.report()["checks"]
    assert found["unit"] == "Hz" and found["value"] == pytest.approx(frequency, rel=0.01)


@pytest.mark.asyncio
async def test_a_frequency_is_written_in_hertz(run):
    with pytest.raises(SimulationFailed) as failure:
        await run(swing(sine(1.25e6)), [BEAT | {"minimum": 2e6}])
    assert str(failure.value) == ("1 of 1 checks failed. Clock: 1.25 MHz is outside at least "
                                  "2 MHz. Look at the curves and at checks.json.")
    assert run.log == ["[nanomuck] FAIL Clock: v(out) frequency from 0 s to 10 us: 1.25 MHz, "
                       "limits at least 2 MHz"]


@pytest.mark.asyncio
@pytest.mark.parametrize("wave", [
    lambda t: 0.9,
    lambda t: 0.9 * (1 - math.exp(-t / 1e-6)),
    lambda t: 0.9 + 1e-9 * math.sin(2 * math.pi * 1e6 * t),  # the last digits of the simulator
    lambda t: 1.8 * (int(t * 1e6) in {1, 2, 5, 7}),  # bits, and no clock
    lambda t: sine(1e6)(t) if t < 6e-6 else 0.9,  # it stopped
    lambda t: sine(2e5)(t)], ids=["flat", "charging", "digits", "bits", "stopped", "two periods"])
async def test_a_curve_without_a_beat_is_a_miss_with_its_own_words(run, wave):
    with pytest.raises(SimulationFailed) as failure:
        await run(swing(wave), [BEAT | {"minimum": 1}])
    assert str(failure.value) == (f"1 of 1 checks failed. Clock: {NONE}. "
                                  "Look at the curves and at checks.json.")
    [found] = run.report()["checks"]
    assert (found["value"], found["passed"], found["problem"]) == (None, False, NONE)


def test_the_number_of_periods_that_is_asked_for_is_always_enough():
    """Wherever in its period the curve begins, and whether it is a sine or a clock."""
    asked = int(re.search(r"at least (\d+) equal", NONE)[1]) * 1e-6
    axis = [asked * i / 4000 for i in range(4001)]
    for part in range(40):
        for wave in (lambda t: math.sin(2 * math.pi * t), lambda t: float(t % 1 < 0.5),
                     lambda t: float(t % 1 < 0.1), lambda t: float(t % 1 < 0.9), lambda t: t % 1):
            rows = [[t, wave(t * 1e6 + part / 40)] for t in axis]
            found = measure({"name": "Clock", "signal": "v(out)", "statistic": "frequency"},
                            ["time_s", "v(out)"], rows, "transient")
            assert found["value"] == pytest.approx(1e6, rel=0.01), (part, found.get("problem"))


@pytest.mark.asyncio
async def test_only_a_curve_over_time_has_a_frequency(run):
    analysis = {"type": "dc", "source": "V1", "start": "0", "stop": "10", "step": "1"}
    with pytest.raises(SimulationFailed, match="1 of 1 checks failed"):
        await run([[i, i % 2] for i in range(11)],
                  [BEAT | {"to": "10", "analysis": "dc", "minimum": 0}], analysis,
                  ("sweep_V", "v(out)"))
    assert run.report()["checks"][0]["problem"] == (
        "only a transient analysis, a curve over time, has a frequency")
