""""Test hot, cold, slow, fast": one circuit with its limits in every corner, temperature, supply.

Each case is a run of Run SPICE with the same analysis, in a folder of its own. Its circuit is a
copy in which only the number of the supply is another one; the corner and the temperature come from
settings that exist only for this case. The project itself is never changed, and the choice of the
person stands only in the record of the run.
"""

from __future__ import annotations

import json
import math
import re
from copy import deepcopy
from dataclasses import dataclass
from itertools import product
from pathlib import Path
from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field

from nanomuckd import pdks
from nanomuckd.adapters.cace_table import corner_words
from nanomuckd.adapters.ngspice import NgSpiceAdapter
from nanomuckd.adapters.spice_deck import REMARK, begins_with_part, statements, with_included
from nanomuckd.adapters.spice_hints import refuse_other_temperature
from nanomuckd.adapters.spice_times import _value as spice_value
from nanomuckd.adapters.verilator import SimulationFailed, failed
from nanomuckd.adapters.waveform_checks import NO_BEAT, limit_words, measure, read_curves, readable
from nanomuckd.failures import Reason, sentence
from nanomuckd.models import Job, JobArtifact, ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime.base import stops_with_run

TEMPERATURES = (-40, 27, 125)
FACTORS = (0.9, 1.0, 1.1)
USUAL_TEMPERATURE = 27  # what ngspice takes without a word about it
MOST = 200
CURVES = ("waveforms.dat", "waveforms.csv", "phase.dat", "phase.csv")
# ngspice worked on the case and found no answer, which another case can have. Every other failure
# of the first case is one of the circuit or of the settings, so it would come in each of them. So
# is "found no solution at XM1.": a wire of that part is missing in every case.
UNSOLVED = ("The simulator found no solution:", "The simulator gave no number",
            "The simulation ended at")
NUMBER = r"[+-]?(?:\d|\.\d)[^\s={}']*"
SOURCE = re.compile(rf"\s*(v\S*)\s+(\S+)\s+\S+\s+(?:dc\s+)?(?:({NUMBER})|\{{\s*(\w+)\s*\}}"
                    r"|'\s*(\w+)\s*')\s*", re.I)
PARAMETER = re.compile(rf"\s*\.param\s+(\w+)\s*=\s*({NUMBER})\s*", re.I)
OWN_MODELS = re.compile(r"""\.lib\s+(?:"[^"]*"|'[^']*'|\S+)\s+\S""", re.I)  # with one word: a part
SUPPLY_NAME = re.compile(r"v(?:dd|cc|pwr|sup)|supply", re.I)
# A symbol on a sheet of Xschem, with what stands in its braces.
SYMBOL = re.compile(r"^C \{([^{}]*)\}[^{}\n]*\{((?:[^{}\\]|\\.)*)\}", re.M | re.S)
FIELD = re.compile(r"""(\w+)=(?:"((?:[^"\\]|\\.)*)"|(\S+))""", re.S)

Degrees = Annotated[float, Field(ge=-100, le=250, allow_inf_nan=False)]
Factor = Annotated[float, Field(gt=0, le=10, allow_inf_nan=False)]


class Choice(BaseModel):
    """What one run tries. ``supply`` is the ``id`` of one of ``supplies``; without it the supply
    stays as it is, and ``factors`` say nothing."""

    corners: list[Literal["tt", "ss", "ff", "sf", "fs"]] = Field(default=[], max_length=5)
    temperatures: list[Degrees] = Field(min_length=1, max_length=MOST)
    supply: str | None = Field(default=None, max_length=200)
    factors: list[Factor] = Field(default=[1.0], min_length=1, max_length=MOST)


@dataclass(frozen=True)
class Case:
    corner: str | None
    temperature: float
    factor: float | None

    @property
    def usual(self) -> bool:
        return (self.corner in {None, "tt"} and self.temperature == USUAL_TEMPERATURE
                and self.factor in {None, 1})


def cases_of(choice: Choice) -> list[Case]:
    """Every combination once. The usual one comes first: it says at once whether the circuit runs
    at all."""
    every = product(dict.fromkeys(choice.corners) or [None], dict.fromkeys(choice.temperatures),
                    dict.fromkeys(choice.factors) if choice.supply else [None])
    return sorted((Case(*one) for one in every), key=lambda case: not case.usual)


# ---------------------------------------------------------------------------------- the supply


@dataclass(frozen=True)
class Supply:
    """A source with one constant value, or the one .param that gives it. ``place``: where its
    number stands in the text."""

    id: str
    name: str
    node: str
    value: float
    place: tuple[int, int]

    def at(self, factor: float) -> str:
        return f"{self.value * factor:.10g}"  # 1.8 * 1.1 is 1.98, not 1.9800000000000002


def supplies(text: str, kit: bool, analysis: dict[str, Any], beside: str = "") -> list[Supply]:
    """What can be changed for certain: a source outside of every .subckt whose line holds a name,
    two nodes and one number, or the name of a .param that stands alone on its line and only once,
    also not in the included files (``beside``). A source that the analysis sweeps has no value of
    its own."""
    lines, depth, commands, at = [], 0, False, 0
    for number, raw in enumerate(text.splitlines(keepends=True), 1):
        start, at = at, at + len(raw)
        line = REMARK.split(raw, maxsplit=1)[0]
        word = (line.split() or [""])[0].lower()
        if not word or word.startswith("*"):
            continue
        if word.startswith("+"):
            if lines:
                lines[-1] = None  # it goes on: more than one value, or a formula
            continue
        depth += {".subckt": 1, ".ends": -1}.get(word, 0)
        commands = (commands or word == ".control") and word != ".endc"
        title = number == 1 and not (kit and begins_with_part(text))
        lines.append(None if depth or commands or title else (start, line))
    outside = [one for one in lines if one]
    given = [name.lower() for whole in (text, beside) for _, line in statements(whole)
             if line.lower().startswith(".param") for name in re.findall(r"(\w+)\s*=", line)]
    alone = {match[1].lower(): (match, start) for start, line in outside
             if (match := PARAMETER.fullmatch(line)) and given.count(match[1].lower()) == 1}
    swept = str(analysis.get("source")).lower() if analysis.get("type") == "dc" else None
    found: dict[str, Supply] = {}
    for start, line in outside:
        if not (match := SOURCE.fullmatch(line)) or match[1].lower() == swept:
            continue
        node, kind, shown, group = match[2], "source", match[1], 3
        if parameter := match[4] or match[5]:
            if parameter.lower() not in alone:
                continue
            match, start = alone[parameter.lower()]
            kind, shown, group = "param", f".param {match[1]}", 2
        if value := spice_value(match[group]):
            name = f"{kind}:{match[1].lower()}"
            found.setdefault(name, Supply(name, shown, node, value, (
                start + match.start(group), start + match.end(group))))
    return list(found.values())


def changed(text: str, supply: Supply, factor: float) -> str:
    if factor == 1:
        return text
    start, end = supply.place
    return text[:start] + supply.at(factor) + text[end:]


def _on_the_sheet(drawing: str) -> str:
    """The sources and the lines of code on a sheet of Xschem as a circuit, to show the supplies
    before a run. The run looks again in the netlist that Xschem writes."""
    lines = ["* from the drawing"]
    for symbol, inside in SYMBOL.findall(drawing):
        about = {name: re.sub(r"\\(.)", r"\1", quoted or plain)
                 for name, quoted, plain in FIELD.findall(re.sub(r"\\([{}])", r"\1", inside))}
        if Path(symbol).name == "vsource.sym":
            lines.append(f"{about.get('name')} drawn 0 {about.get('value')}")
        elif Path(symbol).name.startswith("code"):
            lines.append(about.get("value", ""))
    return "\n".join(lines) + "\n"


def _beside(files: list[tuple[str, str]]) -> str:
    return "\n".join(text for _, text in files[1:])


def offer(project: ProjectInfo, projects: ProjectService) -> dict[str, Any]:
    """What a person can choose from, read from the files of the project. It starts no tool."""
    analog = project.descriptor.get("analog") or {}
    pdk, drawing = analog.get("pdk"), analog.get("schematic")
    try:
        circuit = drawing or analog["netlist"]
        text = projects._inside_root(project.root, circuit).read_text(  # noqa: SLF001
            encoding="utf-8")
        found = supplies(_on_the_sheet(text) if drawing else text, bool(pdk),
                         analog.get("analysis") or {},
                         "" if drawing else _beside([*with_included(project, circuit)]))
    except (KeyError, OSError, ValueError, ProjectError):
        found = []  # Run SPICE says what is wrong with the circuit
    known = [one for one in found if SUPPLY_NAME.search(f"{one.name} {one.node}")]
    first = known[0] if known else found[0] if len(found) == 1 else None
    kit = pdks.node(pdk) if pdk else None
    return {"corners": [{"id": corner, "words": corner_words(pdk, corner)}
                        for corner in (kit.analog.corners if kit and kit.analog else ())],
            "temperatures": TEMPERATURES, "factors": FACTORS, "most": MOST,
            "supplies": [{"id": one.id, "name": one.name, "value": one.value} for one in found],
            "supply": first.id if first else None}


# ------------------------------------------------------------------------------- before the run


def check(project: ProjectInfo, choice: Choice) -> None:
    """Refuse what the settings and the choice alone show, before there is a run at all."""
    analog = project.descriptor.get("analog") or {}
    if not analog.get("analysis") or not (analog.get("schematic") or analog.get("netlist")):
        raise SimulationFailed("This project has no circuit for a simulation yet. Set one in "
                               "Project settings, Analog simulation.")
    if not _limits(analog)[0]:
        raise failed("", Reason(
            "The limits of this project belong to another kind of analysis than the one that is "
            "set, so no case could be judged." if analog.get("checks") else
            "There are no limits yet, so no case could be judged. Add one in Project settings, "
            "Analog simulation: Limits on the curves.", action="settings.analog"))
    kit = pdks.node(analog["pdk"]) if analog.get("pdk") else None
    corners = kit.analog.corners if kit and kit.analog else ()
    if choice.corners and not corners:
        raise SimulationFailed("This circuit uses no process kit, so there are no corners.")
    if corners and not choice.corners:
        raise SimulationFailed("Choose at least one corner.")
    if unknown := set(choice.corners) - {*corners}:
        raise SimulationFailed(f"This process kit has no corner {', '.join(sorted(unknown))}.")
    if (count := len(cases_of(choice))) > MOST:
        raise SimulationFailed(f"{count} cases are too many for one run: at most {MOST}. Take out "
                               "some corners, temperatures or supply voltages.")


def _limits(analog: dict[str, Any]) -> tuple[list[dict], list[dict]]:
    """The limits of the analysis that is set, and the others."""
    kind, checks = analog["analysis"]["type"], analog.get("checks") or []
    return ([one for one in checks if one.get("analysis", "transient") == kind],
            [one for one in checks if one.get("analysis", "transient") != kind])


# ---------------------------------------------------------------------------------- the result


def _room(result: dict) -> tuple[float, str]:
    """How far a value is from its nearer limit, and the word for the other side of it."""
    value, low, high = result["value"], result["minimum"], result["maximum"]
    return min(([(value - low, "under")] if low is not None else [])
               + ([(high - value, "over")] if high is not None else []))


def _shown(result: dict) -> str:
    """Four digits, or as many as show on which side of a limit the value is."""
    value, unit = result["value"], result["unit"]
    ends = [end for end in (result["minimum"], result["maximum"]) if end is not None]
    side = [(value > end) - (value < end) for end in ends]
    for digits in (4, 6, 9):
        rounded = float(f"{value:.{digits}g}")
        if side == [(rounded > end) - (rounded < end) for end in ends]:
            return readable(value, unit, digits)
    return readable(value, unit, 17)


@dataclass
class Answer:
    """What a case gave: its measured limits, or why it is not solved."""

    results: list[dict]
    problem: str | None = None

    def rank(self, limit: int) -> tuple[int, float]:
        """The worst case of a limit has the lowest one. A curve without a beat has no number."""
        if self.problem:
            return 0, 0.0
        one = self.results[limit]
        return (1, 0.0) if one["value"] is None else (2, _room(one)[0])


def _count(some: int, all_: int, rest: str) -> str:
    return (f"{some} of {all_} {'case' if all_ == 1 else 'cases'} {'is' if some == 1 else 'are'} "
            f"{rest}")


def _value(check: dict, kind: str, limit: int, answers: list[Answer], usual: bool) -> dict:
    """One limit in the form of ``cace_table``: its ends, and every case, the worst first."""
    rows, solved = [], []
    for at in sorted(range(len(answers)), key=lambda at: answers[at].rank(limit)):
        row = {"case": at, "value": None, "number": None, "room": None, "outside": False}
        if not answers[at].problem:
            one = answers[at].results[limit]
            row["outside"] = not one["passed"]
            if one["value"] is None:
                row["room"] = "no regular beat found"
            else:
                room, word = _room(one)
                size = readable(abs(room), one["unit"])
                row |= {"value": _shown(one), "number": one["value"], "room": (
                    f"{size} to spare" if room > 0 else f"{size} {word} the limit" if room else
                    "exactly at the limit")}
            solved.append(one)
        rows.append(row)
    numbers = [one for one in solved if one["value"] is not None]
    lost = len(answers) - len(solved)
    outside = any(row["outside"] for row in rows)
    first = answers[0].results[limit] if usual and not answers[0].problem else None
    ends = [_shown(end(numbers, key=lambda one: one["value"])) if numbers else None
            for end in (min, max)]
    # Without any solution there is still the limit, with its unit and its place on the curve.
    about = solved[0] if solved else measure(check, [""], [[0.0], [1.0]], kind)
    return {"name": check["name"], "limit": limit_words(about, 9),
            "lowest": ends[0], "highest": ends[1],
            "typical": _shown(first) if first and first["value"] is not None else None,
            "verdict": "outside" if outside else "none" if not solved else
            "unclear" if lost else "inside",
            "why": _count(lost, len(answers), "not solved") if lost else None,
            "aim": f"{about['signal']}, {about['where']}",
            "gone": lost, "cases": rows}


def _worst(answers: list[Answer], words: list[str]) -> str:
    """The case that misses its limit by most, counted in parts of the limit."""
    def missed(at: int, one: dict) -> float:
        if one["value"] is None:
            return math.inf
        room, word = _room(one)
        limit = one["minimum" if word == "under" else "maximum"]
        return -room / (abs(limit) or abs(one["value"]))

    at, one = max(((at, one) for at, answer in enumerate(answers) for one in answer.results
                   if not one["passed"]), key=lambda found: missed(*found))
    said = "no regular beat found" if one["value"] is None else _shown(one)
    return f"The worst: {one['name']} at {words[at]}: {said}, {limit_words(one, 9)}."


# ------------------------------------------------------------------------------------- the run


class ConditionsAdapter(NgSpiceAdapter):
    """One run of ``choice``."""

    def __init__(self, runtime, projects: ProjectService, choice: Choice | None = None) -> None:
        super().__init__(runtime, projects)
        self.choice = choice

    def run_options(self, project: ProjectInfo) -> dict[str, Any]:
        """What the record holds from its creation on: a run that never began is started again with
        the same choice."""
        analog = project.descriptor["analog"]
        return {"circuit": Path(analog.get("schematic") or analog["netlist"]).name,
                "conditions": self.choice.model_dump()}

    @stops_with_run
    async def run(self, job, project, cancel, on_stage, on_log):
        choice = self.choice
        check(project, choice)
        analog = project.descriptor["analog"]
        kind, pdk, drawing = analog["analysis"]["type"], analog.get("pdk"), analog.get("schematic")
        circuit = drawing or analog["netlist"]  # the one that Run SPICE takes
        job.runOptions = self.run_options(project)
        root = Path(project.root)
        run_dir = root / ".wafersmith" / "runs" / job.id
        run_dir.mkdir(parents=True, exist_ok=True)
        if drawing:
            source = await self.export_drawing(root, project, drawing, pdk, run_dir, cancel,
                                               on_stage, on_log)
            if source is None:
                return []
        else:
            source = self.projects._inside_root(project.root, circuit)
            if not source.is_file():
                raise SimulationFailed(f"Analog netlist does not exist: {circuit}")
        text = source.read_text(encoding="utf-8")
        files = [(circuit, text)] if drawing else [*with_included(project, circuit)]
        self._refuse_own_settings(files, bool(drawing), bool(pdk))
        supply = None
        if choice.supply:
            supply = next((one for one in supplies(text, bool(pdk), analog["analysis"],
                                                   _beside(files)) if one.id == choice.supply),
                          None)
            if supply is None:
                raise SimulationFailed(
                    f"The circuit has no {choice.supply.partition(':')[2]} with one constant value "
                    "that this test could change. Choose the supply again.")
        cases = cases_of(choice)
        words = [", ".join([
            *([corner_words(pdk, case.corner)] if case.corner else []),
            f"{case.temperature:g} \u00b0C",
            *([f"supply {supply.at(case.factor)} V"] if supply else [])]) for case in cases]
        checks, others = _limits(analog)
        await on_log(f"{len(cases)} cases of {circuit}, one after the other.")
        folders = [run_dir / f"case-{at:03d}" for at in range(1, len(cases) + 1)]
        answers: list[Answer] = []
        hints: set[str] = set()

        async def heard(line: str) -> None:
            if line.startswith("Hint: "):
                if line in hints:
                    return
                hints.add(line)
            await on_log(line)

        async def alone(at: int, case: Case) -> Answer:
            """This case as Run SPICE does it."""
            stage, began = f"case {at + 1}/{len(cases)}", False
            await on_stage(stage, None)
            await on_log(f"Case {at + 1}/{len(cases)}: {words[at]}")
            folders[at].mkdir(exist_ok=True)
            netlist = folders[at] / "bench.cir"
            self.projects._atomic_write(
                netlist, changed(text, supply, case.factor) if supply else text)
            descriptor = deepcopy(project.descriptor)
            own = descriptor["analog"]
            own.pop("schematic", None)
            own.pop("checks", None)  # they are looked at here; a missed one would end the case
            own["netlist"] = netlist.relative_to(root).as_posix()
            own["analysis"]["temperature"] = case.temperature
            if case.corner:
                own["corner"] = case.corner

            async def staged(name: str, command: list[str] | None) -> None:
                nonlocal began
                began = began or name == kind
                await on_stage(stage, None if at else command)  # the others: only another folder

            try:
                await super(ConditionsAdapter, self).run(
                    Job(id=f"{job.id}/{folders[at].name}", projectRoot=project.root,
                        projectName=project.descriptor["name"]),
                    ProjectInfo(root=project.root, descriptorPath=project.descriptorPath,
                                descriptor=descriptor),
                    cancel, staged, heard, written_in=circuit, drawn=bool(drawing))
                if cancel.is_set():
                    return Answer([])
                header, rows = read_curves(folders[at] / "waveforms.csv")
            except SimulationFailed as error:
                if cancel.is_set():
                    return Answer([])
                said = error.reason.message if error.reason else str(error)
                if not began or not at and not said.startswith(UNSOLVED):
                    raise
                if error.reason and error.reason.hint:
                    said = f"{sentence(Reason(said))} {error.reason.hint}"
                await on_log(f"Case {at + 1}/{len(cases)} is not solved: {said}")
                return Answer([], said)
            results = [measure(one, header, rows, kind) for one in checks]
            for one in results:
                if one.get("problem") not in {None, NO_BEAT}:
                    raise SimulationFailed(f"{one['name']}: {one['problem']}.")
            return Answer(results)

        with_curves: set[int] = set()
        for at, case in enumerate(cases):
            if cancel.is_set():
                return []
            answer = await alone(at, case)
            if cancel.is_set():
                return []
            answers.append(answer)
            solved = [one for one, answer in enumerate(answers) if not answer.problem]
            keep = {0} if cases[0].usual else set()
            for limit in range(len(checks)) if solved else ():
                keep.add(min(solved, key=lambda one, limit=limit: answers[one].rank(limit)))
            for gone in (with_curves | {at}) - keep:
                for name in CURVES:
                    (folders[gone] / name).unlink(missing_ok=True)
            with_curves = (with_curves | {at}) & keep
            job.progress = len(answers) / len(cases)

        outside = sum(any(not one["passed"] for one in answer.results) for answer in answers)
        lost = [at for at, answer in enumerate(answers) if answer.problem]
        table = {
            "cases": [{
                "at": words[at], "given": words[at], "folder": folders[at].name,
                "files": ["simulation.cir", *(name for name in CURVES if name.endswith(".csv")
                                              and (folders[at] / name).is_file())],
                **({"problem": answers[at].problem} if answers[at].problem else {}),
            } for at in range(len(cases))],
            "values": [
                *(_value(one, kind, limit, answers, cases[0].usual)
                  for limit, one in enumerate(checks)),
                *({"name": one["name"], "limit": None, "lowest": None, "typical": None,
                   "highest": None, "verdict": "unchecked", "cases": [], "why": (
                       f"It belongs to the {_kind(one.get('analysis', 'transient'))} analysis, and "
                       f"this run is a {_kind(kind)} one")} for one in others)],
            "counts": {"cases": len(cases), "outside": outside, "notSolved": len(lost),
                       "limits": len(checks), "notChecked": len(others)},
        }
        path = run_dir / "cases.json"
        self.projects._atomic_write(path, json.dumps(table, indent=1, allow_nan=False) + "\n")
        job.artifacts = [
            JobArtifact(name=path.name, path=path.relative_to(root).as_posix(),
                        mediaType="application/json"),
            *(JobArtifact(name=name, path=(folders[at] / name).relative_to(root).as_posix(),
                          mediaType="text/csv; profile=waveform")
              for at in sorted(with_curves) for name in table["cases"][at]["files"][1:])]
        said = []
        if outside:
            said += [_count(outside, len(cases), "outside the limits."), _worst(answers, words)]
        if lost:
            said.append(_count(len(lost), len(cases), "not solved."))
            if not outside:
                said.append(f"The first: {words[lost[0]]}: {answers[lost[0]].problem}")
        if said:
            raise SimulationFailed(" ".join(said))
        await on_log(f"Inside the limits in all {len(cases)} cases.")
        return job.artifacts

    def _refuse_own_settings(self, files: list[tuple[str, str]], drawn: bool, kit: bool) -> None:
        """A line of the circuit that would win against the corner or the temperature of a case."""
        for wanted in dict.fromkeys(self.choice.temperatures):
            refuse_other_temperature(files, wanted, drawn=drawn, given="this test has")
        for file, text in files if kit else ():
            for number, line in statements(text):
                if OWN_MODELS.match(line):
                    raise failed("", Reason(
                        "The circuit loads models of its own (.lib), so this test cannot change "
                        "the corner.", file, None if drawn else number,
                        "Take this line out: with a process kit in the settings the models of each "
                        "corner are loaded without it."))


def _kind(analysis: str) -> str:
    return {"dc": "DC", "ac": "AC"}.get(analysis, analysis)
