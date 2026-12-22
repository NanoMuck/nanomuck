"""Limits on simulated curves: what passes, what fails, and what a person reads."""

import csv
import json
from pathlib import Path

import pytest
from nanomuckd.adapters import waveform_checks
from nanomuckd.adapters.verilator import SimulationFailed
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
