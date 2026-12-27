"""Test hot, cold, slow, fast: one circuit with its limits in every corner, temperature and supply.

Nothing here starts a tool. The stand-in for ngspice reads the corner, the temperature and the
supply from the circuit that it is given, so a value proves which circuit a case had.
"""

from __future__ import annotations

import asyncio
import json
import re
from pathlib import Path

import pytest
from nanomuckd import app as service
from nanomuckd import run_verdict
from nanomuckd.adapters import conditions
from nanomuckd.adapters.conditions import Choice, ConditionsAdapter
from nanomuckd.adapters.ngspice import NgSpiceAdapter
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.events import EventHub
from nanomuckd.jobs import JobManager
from nanomuckd.models import Job, ProjectInfo, RuntimeStatus, ToolStatus
from nanomuckd.projects import ProjectService
from nanomuckd.run_names import KIND_LABELS, run_word
from nanomuckd.runtime import ProcessResult
from test_node_models import GF180, SKY130, Tools, project

CIRCUIT = """* An inverter
Vdd vdd 0 1.8 ; the supply
Vin in 0 PULSE(0 1.8 0 1n 1n 5n)
XM1 out in 0 0 nfet w=1 l=0.15
.end
"""
SPEED = {"tt": 0.0, "ss": -0.2, "ff": 0.2, "sf": 0.05, "fs": -0.05, None: 0.0}
LOW = {"name": "level", "signal": "v(out)", "at": "1", "minimum": 1.3}
HIGH = {"name": "top", "signal": "v(out)", "at": "1", "maximum": 2.5}
ALL = {"corners": ["tt", "ss", "ff", "sf", "fs"], "temperatures": [-40, 27, 125],
       "supply": "source:vdd", "factors": [0.9, 1, 1.1]}
NO_ANSWER = ("doAnalyses: TRAN:  Timestep too small; time = 1.2e-09, timestep = 1.25e-21",
             "run simulation(s) aborted")
# A gate without a wire, as ngspice says it.
OPEN_GATE = ("Warning: singular matrix:  check node m.xm1.msky130_fd_pr__nfet_01v8#gate",
             "Transient op failed, timestep too small", "run simulation(s) aborted")


class Bench(Tools):
    """v(out) = supply + 0.2 for ff and - 0.2 for ss, and 1 mV less for each degree above 27."""

    def __init__(self, *, fails=lambda corner, degrees, volts: False,
                 said: tuple[str, ...] = NO_ANSWER, **options) -> None:
        super().__init__(**options)
        self.fails, self.said, self.seen, self.after = fails, said, [], lambda: None

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        if "xschem" in command:
            self.commands.append(command)
            (cwd / command[-2] / "test.spice").write_text(
                "** sch_path: test.sch\n**.subckt test\nVDD VCC GND 1.8\n**.ends\n"
                ".subckt gate a y\nVx y 0 0.7\n.ends\n.end\n", encoding="utf-8")
            return ProcessResult(returncode=0)
        result = await super().run(command, cwd, on_output, cancel)
        if not command[-1].endswith("simulation.cir"):
            return result
        folder = (cwd / command[-1]).parent
        deck = (folder / "simulation.cir").read_text(encoding="utf-8")
        corner = next(iter(re.findall(r'(?m)^\.lib ".*sky130\S*" (\w+)$', deck)), None)
        degrees = float(re.findall(r"(?m)^\.temp (\S+)$", deck)[-1])
        volts = float(re.search(r"(?im)^(?:vdd \S+ \S+ (?:dc )?|\.param vsup *= *)([-\d.]+)",
                                deck)[1])
        self.seen.append((corner, degrees, volts))
        self.after()
        if self.fails(corner, degrees, volts):
            (folder / "waveforms.dat").unlink()
            for line in self.said:
                await on_output(line)
            return ProcessResult(returncode=1)
        value = volts + SPEED[corner] - (degrees - 27) / 1000
        (folder / "waveforms.dat").write_text(f"time v(out)\n0 0\n0.5 {value}\n1 {value}\n",
                                              encoding="utf-8")
        return result


def bench(tmp_path: Path, pdk: str | None = SKY130, *, checks=(LOW, HIGH), netlist=CIRCUIT,
          **analog) -> ProjectInfo:
    info = project(tmp_path, pdk, netlist=netlist)
    info.descriptor["analog"].update(analog)
    if checks:
        info.descriptor["analog"]["checks"] = [*checks]
    return info


def tried(info: ProjectInfo, tools: Bench, choice: dict = ALL, *, stages=None, log=None,
          cancel: asyncio.Event | None = None) -> tuple[Job, dict | None, str | None]:
    """The finished run, its table and the sentence with which it failed."""
    job = Job(id="run", kind="conditions", projectRoot=info.root, projectName="p")
    failed = None

    async def stage(name, _command) -> None:
        if stages is not None:
            stages.append(name)

    async def heard(line: str) -> None:
        if log is not None:
            log.append(line)

    try:
        asyncio.run(ConditionsAdapter(tools, ProjectService(), Choice(**choice)).run(
            job, info, cancel or asyncio.Event(), stage, heard))
    except SimulationFailed as error:
        failed = str(error)
    table = Path(info.root) / ".wafersmith/runs/run/cases.json"
    return job, json.loads(table.read_text(encoding="utf-8")) if table.is_file() else None, failed


def value_of(table: dict, name: str) -> dict:
    return next(one for one in table["values"] if one["name"] == name)


def curves(info: ProjectInfo) -> list[str]:
    folder = Path(info.root) / ".wafersmith/runs/run"
    return sorted(path.relative_to(folder).as_posix() for path in folder.rglob("waveforms.csv"))


# ---------------------------------------------------------------------------------- the cases


def test_every_combination_runs_once_the_usual_one_first(tmp_path: Path) -> None:
    tools, stages = Bench(), []
    job, table, failed = tried(bench(tmp_path), tools, stages=stages)
    assert len(tools.seen) == 45 == len(set(tools.seen)) == len(table["cases"])
    assert tools.seen[0] == ("tt", 27, 1.8)
    assert {volts for _, _, volts in tools.seen} == {1.62, 1.8, 1.98}
    assert [name for name in dict.fromkeys(stages)][:2] == ["case 1/45", "case 2/45"]
    assert stages[-1] == "case 45/45" and job.progress == 1
    assert job.runOptions["conditions"] == ALL and job.runOptions["circuit"] == "bench.cir"
    # 1.62 - 0.2 - 0.098: 1.322 V is the lowest one, and 1.98 + 0.2 + 0.067 the highest.
    level = value_of(table, "level")
    assert (level["limit"], level["lowest"], level["typical"], level["highest"]) == (
        "at least 1.3 V", "1.322 V", "1.8 V", "2.247 V")
    assert failed is None and level["verdict"] == "inside"
    worst = level["cases"][0]
    assert table["cases"][worst["case"]]["at"] == (
        "slow transistors (ss), 125 \u00b0C, supply 1.62 V")
    assert worst["room"] == "22 mV to spare" and worst["number"] == pytest.approx(1.322)
    assert [one["number"] for one in level["cases"]] == sorted(
        one["number"] for one in level["cases"])


def test_the_failure_counts_the_cases_and_names_the_worst_one(tmp_path: Path) -> None:
    limits = ({**LOW, "minimum": 1.5}, HIGH)
    _, table, failed = tried(bench(tmp_path, checks=limits), Bench())
    level = value_of(table, "level")
    assert [one["outside"] for one in level["cases"]] == [True] * 4 + [False] * 41
    assert failed == ("4 of 45 cases are outside the limits. The worst: level at slow transistors "
                      "(ss), 125 \u00b0C, supply 1.62 V: 1.322 V, at least 1.5 V.")
    assert level["cases"][0]["room"] == "178 mV under the limit" and level["verdict"] == "outside"
    assert value_of(table, "top")["verdict"] == "inside"


def test_the_words_of_a_mixed_corner_are_those_of_the_kit(tmp_path: Path) -> None:
    only = {**ALL, "corners": ["sf"], "temperatures": [27], "factors": [1]}
    for pdk, words in ((SKY130, "fast n / slow p"), (GF180, "slow n / fast p")):
        folder = tmp_path / pdk
        folder.mkdir()
        _, table, _ = tried(bench(folder, pdk), Bench(), only)
        assert table["cases"][0]["at"] == f"{words} transistors (sf), 27 \u00b0C, supply 1.8 V"


def test_a_value_beside_its_limit_gets_the_digits_that_show_the_side(tmp_path: Path) -> None:
    only = {**ALL, "corners": ["tt"], "temperatures": [27], "factors": [1]}
    _, table, failed = tried(bench(tmp_path, checks=({**LOW, "minimum": 1.80001},)), Bench(), only)
    assert value_of(table, "level")["cases"][0]["value"] == "1.8 V"
    assert value_of(table, "level")["limit"] == "at least 1.80001 V"
    assert failed.startswith("1 of 1 case is outside the limits.")


def test_each_case_is_what_run_spice_does_with_these_settings(tmp_path: Path) -> None:
    """The circuit of ss, 125 degrees, 0.9 is letter for letter the one of Run SPICE."""
    only = {**ALL, "corners": ["ss"], "temperatures": [125], "factors": [0.9]}
    tried(bench(tmp_path), Bench(), only)
    ours = (tmp_path / ".wafersmith/runs/run/case-001/simulation.cir").read_text(encoding="utf-8")
    (tmp_path / "copy").mkdir()
    info = bench(tmp_path / "copy", corner="ss", checks=(),
                 netlist=CIRCUIT.replace("0 1.8 ;", "0 1.62 ;"))
    info.descriptor["analog"]["analysis"]["temperature"] = 125

    async def ignore(*_args) -> None:
        pass

    asyncio.run(NgSpiceAdapter(Bench(), ProjectService()).run(
        Job(id="run", projectRoot=info.root, projectName="p"), info, asyncio.Event(), ignore,
        ignore))
    assert ours == (tmp_path / "copy/.wafersmith/runs/run/simulation.cir").read_text("utf-8")


# ----------------------------------------------------------------------------- not solved


def test_a_case_that_is_not_solved_ends_no_other_and_is_never_inside(tmp_path: Path) -> None:
    tools = Bench(fails=lambda corner, degrees, volts: (corner, degrees) == ("ss", 125))
    _, table, failed = tried(bench(tmp_path), tools)
    assert len(tools.seen) == 45
    lost = [one for one in table["cases"] if one.get("problem")]
    assert len(lost) == 3 and all("no solution" in one["problem"] for one in lost)
    level = value_of(table, "level")
    assert level["verdict"] == "unclear" and level["why"] == "3 of 45 cases are not solved"
    assert [one["value"] for one in level["cases"][:4]].count(None) == 3
    assert failed.startswith("3 of 45 cases are not solved. The first: slow transistors (ss), 125")
    assert table["counts"] == {"cases": 45, "outside": 0, "notSolved": 3, "limits": 2,
                               "notChecked": 0}


def test_outside_and_not_solved_are_both_said(tmp_path: Path) -> None:
    tools = Bench(fails=lambda corner, degrees, volts: (corner, degrees, volts) == ("ff", 27, 1.8))
    _, table, failed = tried(bench(tmp_path, checks=({**LOW, "minimum": 1.33},)), tools)
    assert failed.startswith("1 of 45 cases is outside the limits. The worst: level at slow")
    assert failed.endswith("1 of 45 cases is not solved.")
    assert value_of(table, "level")["verdict"] == "outside"


def test_the_usual_case_without_a_solution_does_not_end_the_run(tmp_path: Path) -> None:
    tools = Bench(fails=lambda corner, degrees, volts: (corner, degrees, volts) == ("tt", 27, 1.8))
    _, table, failed = tried(bench(tmp_path), tools)
    assert len(tools.seen) == 45 and failed.startswith("1 of 45 cases is not solved.")
    assert value_of(table, "level")["typical"] is None


def test_without_any_solution_the_table_still_has_the_limit(tmp_path: Path) -> None:
    tools = Bench(fails=lambda *_case: True)
    _, table, failed = tried(bench(tmp_path), tools)
    assert len(tools.seen) == 45 and failed.startswith("45 of 45 cases are not solved.")
    level = value_of(table, "level")
    assert (level["limit"], level["aim"], level["verdict"], level["gone"]) == (
        "at least 1.3 V", "v(out), at 1 s", "none", 45)


@pytest.mark.parametrize("said", [
    ("Error on line 3 or its substitute:", "  xm1 out in 0 0 nfet w=1 l=0.15",
     "unknown subckt: xm1 out in 0 0 nfet"),
    OPEN_GATE, ("something that nobody knows",)])
def test_a_mistake_in_the_circuit_is_said_once(tmp_path: Path, said: tuple[str, ...]) -> None:
    tools = Bench(fails=lambda *_case: True, said=said)
    _, table, failed = tried(bench(tmp_path), tools)
    assert len(tools.seen) == 1 and table is None and "cases" not in failed


def test_a_gate_without_a_wire_ends_the_run_with_its_place_and_advice(tmp_path: Path) -> None:
    info, tools = bench(tmp_path), Bench(fails=lambda *_case: True, said=OPEN_GATE)

    async def ignore(*_args) -> None:
        pass

    with pytest.raises(SimulationFailed) as caught:
        asyncio.run(ConditionsAdapter(tools, ProjectService(), Choice(**ALL)).run(
            Job(id="run", projectRoot=info.root, projectName="p"), info, asyncio.Event(), ignore,
            ignore))
    assert len(tools.seen) == 1
    reason = caught.value.reason
    assert str(caught.value).startswith(
        "bench.cir, line 4: The simulator found no solution at XM1.")
    assert (reason.file, reason.line, reason.hint) == (
        "bench.cir", 4, "Look at its wires: one of them can hang in the air.")


def test_a_case_that_stays_not_solved_keeps_the_advice_of_its_reason(tmp_path: Path) -> None:
    tools, log = Bench(fails=lambda corner, degrees, volts: (corner, degrees, volts) == (
        "ss", 125, 1.62), said=OPEN_GATE), []
    _, table, failed = tried(bench(tmp_path), tools, log=log)
    said = ("The simulator found no solution at XM1. Look at its wires: one of them can hang in "
            "the air.")
    assert [one["problem"] for one in table["cases"] if one.get("problem")] == [said]
    assert len(tools.seen) == 45 and failed.endswith(f"supply 1.62 V: {said}")
    assert any(line.endswith(f"is not solved: {said}") for line in log)


def test_a_limit_that_no_case_can_answer_is_said_once(tmp_path: Path) -> None:
    tools = Bench()
    _, table, failed = tried(bench(tmp_path, checks=({**LOW, "signal": "v(other)"},)), tools)
    assert failed == "level: v(other) is not one of the signals of this analysis."
    assert len(tools.seen) == 1 and table is None


def test_a_curve_without_a_beat_is_outside_and_the_worst(tmp_path: Path) -> None:
    beat = {"name": "beat", "signal": "v(out)", "statistic": "frequency", "from": "0", "to": "1",
            "minimum": 5}
    only = {**ALL, "corners": ["tt"], "factors": [1]}
    _, table, failed = tried(bench(tmp_path, checks=(beat,)), Bench(), only)
    assert failed == ("3 of 3 cases are outside the limits. The worst: beat at typical transistors "
                      "(tt), 27 \u00b0C, supply 1.8 V: no regular beat found, at least 5 Hz.")
    assert value_of(table, "beat")["verdict"] == "outside"


# ----------------------------------------------------------------------- files, Stop, the record


def test_only_the_usual_curves_and_the_worst_ones_stay(tmp_path: Path) -> None:
    info = bench(tmp_path)
    job, table, _ = tried(info, Bench())
    low, high = (value_of(table, name)["cases"][0]["case"] for name in ("level", "top"))
    kept = [f"case-{at + 1:03d}/waveforms.csv" for at in sorted({0, low, high})]
    assert curves(info) == kept
    assert [one.path.removeprefix(".wafersmith/runs/run/") for one in job.artifacts] == [
        "cases.json", *kept]
    assert table["cases"][low]["files"] == ["simulation.cir", "waveforms.csv"]
    assert table["cases"][1]["files"] == ["simulation.cir"]
    assert len(list(tmp_path.rglob("waveforms.dat"))) == 3


def test_stop_ends_the_run_between_two_cases(tmp_path: Path) -> None:
    tools, cancel = Bench(), asyncio.Event()
    tools.after = lambda: len(tools.seen) == 4 and cancel.set()
    job, table, failed = tried(bench(tmp_path), tools, cancel=cancel)
    assert len(tools.seen) == 4 and (table, failed, job.artifacts) == (None, None, [])


def test_the_manager_keeps_the_choice_in_the_record_and_leaves_the_project_alone(
        tmp_path: Path) -> None:
    info = bench(tmp_path)
    before = json.dumps(info.descriptor, sort_keys=True)

    async def whole() -> Job:
        projects = ProjectService()
        adapter = ConditionsAdapter(Bench(), projects, Choice(**ALL))

        async def probe() -> ToolStatus:
            return ToolStatus(name="ngspice", available=True, version="44", detail="")

        adapter.probe = probe
        manager = JobManager(adapter, EventHub(), projects, job_prefix="cond",
                             job_kind="conditions")
        made = await manager.create_simulation(info, adapter=adapter)
        await manager._tasks[made.id]
        return manager.get(made.id)

    job = asyncio.run(whole())
    assert (job.kind, job.status) == ("conditions", "succeeded") and job.id.startswith("cond-")
    saved = json.loads((tmp_path / ".wafersmith/runs" / job.id / "job.json").read_text("utf-8"))
    assert saved["runOptions"]["conditions"] == ALL
    assert len(saved["commands"]) < 4   # those of one case: the others differ only in the folder
    assert json.dumps(info.descriptor, sort_keys=True) == before


def test_a_stop_while_the_run_waits_for_linux_keeps_the_choice(tmp_path: Path) -> None:
    """Nothing has begun then, and Run again still starts what was chosen."""
    class Silent(Bench):
        def status(self) -> RuntimeStatus:
            return RuntimeStatus(type="linux", status="unknown", detail="")

        async def answered_status(self, *_args) -> RuntimeStatus:
            await asyncio.Event().wait()

    info, projects, wanted = bench(tmp_path), ProjectService(), {
        "corners": ["ss"], "temperatures": [85], "supply": "source:vdd", "factors": [0.9, 1.1]}

    async def record(tools: Bench, choice: dict, stop: bool) -> dict:
        adapter = ConditionsAdapter(tools, projects, Choice(**choice))
        manager = JobManager(adapter, EventHub(), projects, job_prefix="cond",
                             job_kind="conditions")
        made = await manager.create_simulation(info, adapter=adapter)
        if stop:
            await manager.cancel(made.id)
        await asyncio.wait_for(manager._tasks[made.id], 10)
        return json.loads((tmp_path / ".wafersmith/runs" / made.id / "job.json").read_text("utf-8"))

    silent, tools = Silent(), Bench()
    stopped = asyncio.run(record(silent, wanted, True))
    assert (stopped["status"], silent.seen, stopped["toolVersions"]) == ("cancelled", [], {})
    assert stopped["runOptions"] == {"circuit": "bench.cir", "conditions": wanted}
    again = asyncio.run(record(tools, stopped["runOptions"]["conditions"], False))
    assert again["status"] == "succeeded" and tools.seen == [("ss", 85, 1.62), ("ss", 85, 1.98)]


def test_the_verdict_of_a_finished_run(tmp_path: Path) -> None:
    info = bench(tmp_path, checks=(LOW, {**HIGH, "analysis": "ac"}))
    job, table, failed = tried(info, Bench())
    assert failed is None and value_of(table, "top")["verdict"] == "unchecked"
    assert value_of(table, "top")["why"] == ("It belongs to the AC analysis, and this run is a "
                                             "transient one")
    said = run_verdict.verdict({**job.model_dump(mode="json"), "status": "succeeded"}, tmp_path)
    assert (said.state, said.checked, said.short) == ("passed", True,
                                                      "45 of 45 cases inside the limits")
    assert said.detail == ("45 of 45 cases inside the limits. 1 limit belongs to another kind of "
                           "analysis and was not checked.")


def test_the_kind_has_a_name(tmp_path: Path) -> None:
    assert KIND_LABELS["conditions"] == "Test hot, cold, slow, fast"
    assert run_word("conditions") == "test hot, cold, slow, fast"


# --------------------------------------------------------------------- what is refused, and once


def refused(info: ProjectInfo, choice: dict = ALL, tools: Bench | None = None) -> str:
    tools = tools or Bench()
    _, table, failed = tried(info, tools, choice)
    assert not tools.seen and table is None
    return failed


def test_without_limits_nothing_runs(tmp_path: Path) -> None:
    assert refused(bench(tmp_path, checks=())) == (
        "There are no limits yet, so no case could be judged. Add one in Project settings, Analog "
        "simulation: Limits on the curves.")
    assert "belong to another kind of analysis" in refused(
        bench(tmp_path, checks=({**LOW, "analysis": "ac"},)))


def test_more_than_200_cases_are_refused_with_the_number(tmp_path: Path) -> None:
    many = {**ALL, "temperatures": list(range(14))}
    assert refused(bench(tmp_path), many).startswith("210 cases are too many for one run")


def test_the_corners_are_those_of_the_kit(tmp_path: Path) -> None:
    assert "no process kit" in refused(bench(tmp_path, None))
    assert refused(bench(tmp_path), {**ALL, "corners": []}) == "Choose at least one corner."


def test_a_missing_kit_is_said_once_in_the_words_of_run_spice(tmp_path: Path) -> None:
    said = refused(bench(tmp_path), tools=Bench(absent="sky130.lib.spice"))
    assert said.startswith("SkyWater SKY130 model library is missing: ")


@pytest.mark.parametrize(("line", "said", "hint"), [
    (".temp 85", "bench.cir, line 5: The circuit has a temperature of its own, 85, and this test "
     "has -40", "Take this line out for this test."),
    ('.lib "models/own.lib" tt', "bench.cir, line 5: The circuit loads models of its own (.lib)",
     "Take this line out")])
def test_a_line_that_is_against_the_cases_is_named(tmp_path: Path, line: str, said: str,
                                                   hint: str) -> None:
    info = bench(tmp_path, netlist=CIRCUIT.replace(".end\n", f"{line}\n.end\n"))
    job = Job(id="run", projectRoot=info.root, projectName="p")

    async def ignore(*_args) -> None:
        pass

    tools = Bench()
    with pytest.raises(SimulationFailed) as caught:
        asyncio.run(ConditionsAdapter(tools, ProjectService(), Choice(**ALL)).run(
            job, info, asyncio.Event(), ignore, ignore))
    assert str(caught.value).startswith(said) and hint in caught.value.reason.hint
    assert not tools.seen


# ---------------------------------------------------------------------------------- the supply


def supplies(text: str, *, kit: bool = True, analysis: dict | None = None) -> dict[str, float]:
    return {one.id: one.value for one in conditions.supplies(text, kit, analysis or {
        "type": "transient"})}


def test_only_a_source_with_one_constant_value_is_offered() -> None:
    text = "* title\n" + "\n".join((
        "Vdd vdd 0 1.8", "Vcc vcc 0 dc 3.3V $ remark", "Vss vss 0 -1.8",
        "Vp in 0 PULSE(0 1.8 0 1n)", "Vw in 0 pwl(0 0 1n 1)", "Vs in 0 sin(0 1 1k)",
        "Va in 0 ac 1", "Vb in 0 dc 0.9 ac 1",
        "Vz sense 0 0", "Vd in 0 dc 1.8", "+ pulse(0 1 0 1n)", "Ib vdd 0 1m", "Ve in 0 {2*VSUP}",
        ".subckt cell a", "Vq a 0 1.2", ".ends", ".control", "Vr a 0 1.2", ".endc"))
    assert supplies(text) == {"source:vdd": 1.8, "source:vcc": 3.3, "source:vss": -1.8}


def test_a_parameter_of_a_source_is_offered_when_it_stands_alone_and_once() -> None:
    text = "* title\n.param VSUP=1.8\nVdd vdd 0 {VSUP}\nVcc vcc 0 'vsup'\n"
    assert supplies(text) == {"param:vsup": 1.8}
    assert supplies(text + ".param a=1 VSUP = 2\n") == {}
    assert supplies(text.replace("=1.8", "=1.8 b=2")) == {}
    assert supplies(text.replace("=1.8", "='0.9*2'")) == {}
    assert conditions.supplies(text, True, {}, ".param vsup = 2\n") == []   # an included file


def test_the_title_and_a_swept_source_are_no_supply() -> None:
    assert supplies("Vdd vdd 0 1.8\nR1 vdd 0 1k\n", kit=False) == {}
    assert supplies("Vdd vdd 0 1.8\nR1 vdd 0 1k\n") == {"source:vdd": 1.8}
    assert supplies("* t\nVdd vdd 0 1.8\nVin in 0 1\n",
                    analysis={"type": "dc", "source": "VDD"}) == {"source:vin": 1.0}


def test_only_the_number_changes_and_the_usual_case_nothing(tmp_path: Path) -> None:
    text = "* t\r\n  .PARAM Vsup = 1.8 ; volts\r\nVdd vdd 0 {vsup}\r\n"
    [one] = conditions.supplies(text, True, {"type": "transient"})
    assert conditions.changed(text, one, 1) is text
    assert conditions.changed(text, one, 1.1) == text.replace("1.8", "1.98")


def test_a_parameter_and_a_negative_supply_reach_the_circuit(tmp_path: Path) -> None:
    only = {"corners": ["tt"], "temperatures": [27], "supply": "param:vsup", "factors": [0.9, 1]}
    tools, rest = Bench(), "R1 vdd out 1k\n.end\n"
    tried(bench(tmp_path, netlist=f"* t\n.param VSUP = 1.8\nVdd vdd 0 {{VSUP}}\n{rest}"), tools,
          only)
    assert [volts for _, _, volts in tools.seen] == [1.8, 1.62]
    tools = Bench()
    _, table, _ = tried(bench(tmp_path, netlist=f"* t\nVdd vdd 0 -1.8\n{rest}"), tools,
                        {**only, "supply": "source:vdd", "factors": [1.1]})
    assert [volts for _, _, volts in tools.seen] == [-1.98]
    assert table["cases"][0]["at"].endswith("supply -1.98 V")


def test_a_parameter_that_an_included_file_gives_too_is_not_offered(tmp_path: Path) -> None:
    (tmp_path / "more.inc").write_text(".param VSUP=2\n", encoding="utf-8")
    info = bench(tmp_path, netlist='* t\n.param VSUP=1.8\nVdd vdd 0 {VSUP}\n.include "more.inc"\n')
    assert conditions.offer(info, ProjectService())["supplies"] == []
    assert "The circuit has no vsup" in refused(info, {**ALL, "supply": "param:vsup"})


def test_a_supply_that_is_gone_is_said_before_the_first_case(tmp_path: Path) -> None:
    said = refused(bench(tmp_path), {**ALL, "supply": "source:vcc"})
    assert said.startswith("The circuit has no vcc with one constant value")


def test_without_a_supply_the_circuit_stays_as_it_is(tmp_path: Path) -> None:
    tools = Bench()
    job, table, _ = tried(bench(tmp_path, None), tools,
                          {"corners": [], "temperatures": [27, 125], "supply": None,
                           "factors": [0.9, 1.1]})
    assert tools.seen == [(None, 27, 1.8), (None, 125, 1.8)]
    assert [one["at"] for one in table["cases"]] == ["27 \u00b0C", "125 \u00b0C"]
    assert "corner" not in job.runOptions   # the lists would show it as the one of the run


# --------------------------------------------------------------------------- a drawing, the list

DRAWING = """v {xschem version=3.4.4 file_version=1.2}
C {devices/vsource.sym} 0 -320 0 0 {name=VDD value=1.8 savecurrent=false}
C {devices/vsource.sym} 10 -320 0 0 {name=VCC
value="\\{VSUP\\}"}
C {devices/vsource.sym} 160 -140 0 0 {name=Vin value="PULSE(0 1.8 0 20p 20p 1n 2n)"}
C {devices/code_shown.sym} 1 2 0 0 {name=s1 only_toplevel=false value=".param VSUP=3.3
.option gmin=1e-12"}
"""


def drawn(tmp_path: Path) -> ProjectInfo:
    (tmp_path / "test.sch").write_text(DRAWING, encoding="utf-8")
    return bench(tmp_path, schematic="test.sch")


def test_a_drawing_is_exported_once_and_comes_before_the_netlist(tmp_path: Path) -> None:
    tools = Bench()
    job, table, failed = tried(drawn(tmp_path), tools)
    assert failed is None and sum("xschem" in one for one in tools.commands) == 1
    assert len(tools.seen) == 45 and job.runOptions["circuit"] == "test.sch"
    assert "VDD VCC GND 1.62" in "".join(
        path.read_text("utf-8") for path in tmp_path.rglob("simulation.cir"))


def test_the_window_gets_the_corners_and_the_supplies_without_starting_a_tool(
        tmp_path: Path) -> None:
    offer = conditions.offer(drawn(tmp_path), ProjectService())
    assert offer["supplies"] == [{"id": "source:vdd", "name": "VDD", "value": 1.8},
                                 {"id": "param:vsup", "name": ".param VSUP", "value": 3.3}]
    assert offer["corners"][1] == {"id": "ss", "words": "slow transistors (ss)"}
    assert (offer["supply"], offer["most"]) == ("source:vdd", 200)
    plain = conditions.offer(bench(tmp_path, None), ProjectService())
    assert plain["corners"] == [] and plain["supply"] == "source:vdd"


def test_two_sources_without_a_known_name_leave_the_choice_open(tmp_path: Path) -> None:
    text = "* t\nVa a 0 1\nVb b 0 2\nR1 a b 1k\n.end\n"
    offer = conditions.offer(bench(tmp_path, netlist=text), ProjectService())
    assert len(offer["supplies"]) == 2 and offer["supply"] is None
    (tmp_path / "bench.cir").unlink()
    info = ProjectInfo(root=str(tmp_path), descriptorPath="", descriptor=bench(
        tmp_path).descriptor)
    (tmp_path / "bench.cir").unlink()
    assert conditions.offer(info, ProjectService())["supplies"] == []


# ------------------------------------------------------------------------------------ the service


def test_the_run_belongs_to_every_list_of_the_service() -> None:
    assert service.conditions_jobs in service.job_managers()
    made = Job(id="cond-1", kind="conditions", projectRoot="/nowhere", projectName="p",
               status="succeeded")
    service.conditions_jobs._jobs[made.id] = made
    try:
        assert service.get_job("cond-1").kind == "conditions"
        assert "cond-1" in {job.id for job in service.list_jobs(None, 0)}
        assert asyncio.run(service.cancel_job("cond-1")).id == "cond-1"
    finally:
        del service.conditions_jobs._jobs[made.id]


def test_a_recorded_run_changes_no_other_row_and_keeps_its_choice(tmp_path: Path) -> None:
    from nanomuckd.models import Job as Record
    from nanomuckd.overview import overview

    info, projects = bench(tmp_path), ProjectService()

    def rows() -> dict[str, dict]:
        return {row["kind"]: row for row in overview(info, projects)["results"]
                if row["kind"] != "conditions"}

    before = rows()
    job, _, _ = tried(info, Bench())
    job.inputFingerprint = projects.input_fingerprint(info)
    path = Path(info.root) / ".wafersmith/runs/run/job.json"
    path.write_text(job.model_dump_json(), encoding="utf-8")
    assert rows() == before and "analog_simulation" in before
    kept = Record.model_validate_json(path.read_text(encoding="utf-8")).runOptions
    assert kept == {"circuit": "bench.cir", "conditions": ALL}
    assert conditions.cases_of(Choice(**kept["conditions"])) == conditions.cases_of(Choice(**ALL))


def test_the_overview_has_a_row_only_after_such_a_run(tmp_path: Path) -> None:
    from nanomuckd.freshness import settings_digest
    from nanomuckd.overview import overview

    info, projects = bench(tmp_path), ProjectService()

    def rows() -> dict[str, dict]:
        return {row["kind"]: row for row in overview(info, projects)["results"]}

    before = rows()
    assert "analog_simulation" in before and "conditions" not in before
    done = {"id": "cond-1", "kind": "conditions", "status": "succeeded", "projectRoot": info.root,
            "projectName": "p", "createdAt": "2026-12-27T10:00:00+00:00", "artifacts": [],
            "inputFingerprint": dict(projects.input_fingerprint(info)),
            "settingsDigest": settings_digest(info.descriptor, "conditions")}
    folder = Path(info.root) / ".wafersmith/runs/cond-1"
    folder.mkdir(parents=True)
    (folder / "job.json").write_text(json.dumps(done), encoding="utf-8")
    after = rows()
    assert (after["conditions"]["label"], after["conditions"]["state"]) == (
        "Test hot, cold, slow, fast", "passed")
    assert after.keys() - before.keys() == {"conditions"}
    assert {kind: row for kind, row in after.items() if kind != "conditions"} == before
    info.descriptor["analog"]["checks"] = [LOW]
    assert rows()["conditions"]["state"] == "stale"
