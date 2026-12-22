"""Which Magic findings are real (chip/magic_review.py). Test doubles, not EDA evidence."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from nanomuckd.chip import magic_review as mr
from nanomuckd.targets import wafer_space as ws

LINE = "-" * 40
PNP = [(320.0, 58.0, 326.0, 58.4), (320.0, 52.0, 320.4, 58.0)]
MIM = "MiM bottom plate surrounds contact < 0.4um (MIMTM.2)"


def report(path: Path, groups: dict[str, list[tuple[float, float, float, float]]]) -> Path:
    lines = ["chip_top", LINE]
    for rule, boxes in groups.items():
        lines += [rule, LINE, *(" " + " ".join(f"{value:.3f}um" for value in box)
                                for box in boxes), LINE]
    lines += [f"[INFO] COUNT: {sum(map(len, groups.values()))}", "", ""]
    path.write_text("\n".join(lines), encoding="utf-8")
    return path


def judge(tmp_path: Path, groups: dict, answer: object, *, expected: int | None = None,
          clean: bool = True, code: int = 0) -> tuple[mr.Review | None, list[list[str]]]:
    path = report(tmp_path / "drc.magic.rpt", groups)
    commands: list[list[str]] = []

    async def run(command: list[str], work: Path) -> int:
        commands.append(command)
        if answer is not None:
            (work / mr.ANSWER).write_text(json.dumps(answer), encoding="utf-8")
        return code

    total = sum(map(len, groups.values()))
    return asyncio.run(mr.review(tmp_path, path, "chip.gds", "chip_top",
                                 total if expected is None else expected, clean, run)), commands


def test_a_finding_is_a_false_alarm_only_where_the_well_was_measured(tmp_path: Path) -> None:
    result, commands = judge(tmp_path, {mr.WELL_RULE: PNP}, {"covered": [True, False]})
    assert result is not None and len(commands) == 1
    assert [item.box for item in result.false_alarms] == PNP[:1]
    assert [item.box for item in result.real] == PNP[1:]
    asked = json.loads((tmp_path / mr.BOXES).read_text(encoding="utf-8"))
    assert asked == {"layers": [[21, 0], [12, 0]], "boxes": [list(box) for box in PNP]}


def test_another_rule_is_never_a_false_alarm(tmp_path: Path) -> None:
    result, commands = judge(tmp_path, {MIM: PNP}, {"covered": [True, True]})
    assert result is not None and not commands  # nothing to measure
    assert len(result.real) == 2 and not result.false_alarms


@pytest.mark.parametrize(("answer", "options"), [
    ({"covered": [True, True]}, {"clean": False}),  # the foundry's rules found something
    ({"covered": [True, True]}, {"code": 1}),       # KLayout failed
    (None, {}),                                     # it left no answer
    ({"covered": [True]}, {}),                      # it did not answer for every place
    ({"covered": "yes"}, {}),
    ({"covered": [1, "true"]}, {}),                 # only a real "true" counts
    ([True, True], {}),
])
def test_without_proof_no_finding_is_excused(tmp_path: Path, answer: object,
                                                options: dict) -> None:
    result, _ = judge(tmp_path, {mr.WELL_RULE: PNP}, answer, **options)
    assert result is not None and result.blocking == 2 and not result.false_alarms
    check = ws.magic_check(result, 2)
    assert check.status == "failed" and check.blocking and check.value == 2
    if result.unchecked:  # nobody is told to draw a well that may be there
        assert "Draw the N-well" not in check.detail
        assert ("KLayout DRC check first" in check.detail) == (options.get("clean") is False)
        assert ("may be fine" in check.detail) == (options.get("clean") is not False)


def test_an_old_answer_is_not_used_again(tmp_path: Path) -> None:
    (tmp_path / mr.ANSWER).write_text('{"covered": [true, true]}', encoding="utf-8")
    result, _ = judge(tmp_path, {mr.WELL_RULE: PNP}, None)
    assert result is not None and len(result.unchecked) == 2


def test_an_incomplete_report_says_nothing(tmp_path: Path) -> None:
    assert judge(tmp_path, {mr.WELL_RULE: PNP}, {"covered": [True, True]}, expected=3)[0] is None
    assert judge(tmp_path, {}, None, expected=0)[0] is None
    check = ws.magic_check(None, 3)
    assert check.status == "failed" and check.blocking and check.value == 3
    assert "Build again" in check.detail


def test_real_places_are_listed_when_the_same_rule_also_has_false_alarms(tmp_path: Path) -> None:
    mixed, _ = judge(tmp_path, {mr.WELL_RULE: PNP}, {"covered": [True, False]})
    detail = ws.magic_check(mixed, 2).detail
    assert "only these are real: x 320.20, y 55.00 um." in detail
    assert "1 finding(s) are false alarms" in detail


def test_the_script_measures_the_wells_of_a_real_file(tmp_path: Path) -> None:
    db = pytest.importorskip("klayout.db")
    layout = db.Layout()
    top, part = layout.create_cell("chip_top"), layout.create_cell("part")
    part.shapes(layout.layer(21, 0)).insert(db.DBox(0, 0, 5, 10))
    part.shapes(layout.layer(12, 0)).insert(db.DBox(5, 0, 10, 10))  # deep N-well touches it
    part.shapes(layout.layer(34, 0)).insert(db.DBox(0, 0, 90, 90))  # a metal is no well
    top.insert(db.DCellInstArray(part.cell_index(), db.DTrans(db.DVector(100, 200))))
    layout.write(str(tmp_path / "chip.gds"))
    places = [(101, 201, 109, 209), (101, 201, 110.005, 209), (150, 250, 151, 251),
              (102, 202, 102, 208)]
    (tmp_path / "boxes.json").write_text(json.dumps({"layers": mr.WELL_LAYERS, "boxes": places}))
    exec(compile(mr.WELL_SCRIPT, "wells", "exec"), {  # noqa: S102 - the program's own script
        "input": str(tmp_path / "chip.gds"), "top": "chip_top",
        "boxes": str(tmp_path / "boxes.json"), "output": str(tmp_path / "answer.json")})
    answer = json.loads((tmp_path / "answer.json").read_text())
    assert answer == {"covered": [True, False, False, False]}


def test_a_runtime_that_cannot_start_loses_no_other_result(tmp_path: Path) -> None:
    from nanomuckd.adapters.librelane import LibreLaneAdapter
    from nanomuckd.runtime import RuntimeUnavailable

    class Busy:
        def __init__(self, failures: int) -> None:
            self.failures = failures

        async def run(self, _: object, work: Path, *__: object) -> SimpleNamespace:
            self.failures -= 1
            if self.failures >= 0:
                raise RuntimeUnavailable("WSL did not answer")
            (work / mr.ANSWER).write_text('{"covered": [true, true]}', encoding="utf-8")
            return SimpleNamespace(returncode=0)

    adapter = LibreLaneAdapter.__new__(LibreLaneAdapter)
    path = report(tmp_path / "drc.magic.rpt", {mr.WELL_RULE: PNP})
    log: list[str] = []

    async def on_log(line: str) -> None:
        log.append(line)

    for failures, unchecked in ((2, 0), (9, 2)):  # busy for a moment, and gone
        log.clear()
        adapter.runtime = Busy(failures)
        result = asyncio.run(adapter._review_magic(  # noqa: SLF001
            tmp_path, path, "chip.gds", 2, True, on_log, wait=0))
        assert result is not None and len(result.unchecked) == unchecked
        assert len(log) == min(failures, 3) and "WSL did not answer (" not in log[0]
        assert "WSL did not answer" in log[0]


def test_the_check_tells_a_beginner_what_it_means_and_what_to_do(tmp_path: Path) -> None:
    good, _ = judge(tmp_path, {mr.WELL_RULE: PNP}, {"covered": [True, True]})
    check = ws.magic_check(good, 2)
    assert check.status == "passed" and check.value == 0
    assert check.detail.startswith("0 real findings; 2 false alarm(s).")
    assert "the N-well is present" in check.detail and "nothing to fix" in check.detail

    mixed, _ = judge(tmp_path, {mr.WELL_RULE: PNP, MIM: [(791.8, 837.91, 792.0, 843.31)]},
                     {"covered": [True, True]})
    check = ws.magic_check(mixed, 3)
    assert check.status == "failed" and check.value == 1
    assert "1 finding(s) to fix" in check.detail
    assert "at x 791.90, y 840.61 um" in check.detail
    assert "What it means:" in check.detail and "through Metal3" in check.detail
    assert "2 finding(s) are false alarms" in check.detail


@pytest.mark.parametrize(("rule", "word"), [
    ("Metal1 width < 0.23um (M1.1)", "narrow"),
    ("Metal1 spacing < 0.23um (M1.2a)", "too close"),
    ("Via2 spacing < 0.24um (V2.2a - 2 * V2.3)", "Two vias or contacts"),
    ("Diffusion contact width < 0.23um (CO.1 + 2 * CO.6)", "one fixed size"),
    ("Diffusion contact spacing to poly < 0.145um (CO.7 - 2 * CO.6)", "Two shapes"),
    ("Unsalicided resistor spacing to poly contact must be 0.22um (HRES.7)", "exact distance"),
    ("N-well resistor cannot be in deep N-well (DN.12)", "made of N-well"),
    ("Only 45 degrees allowed on transistors (PL.6)", "right-angle bend"),
    ("Bottom plate overlap of MiM cap < 0.6um (MIMTM.3)", "around the capacitor"),
    ("MiM cap top plate spacing < 0.6um (MIMTM.6)", "Two capacitors"),
    ("MiM cap contact spacing < 0.48um (MIMTM.9 - 2 * VT.3)", "Two vias on a capacitor"),
    ("MiM cap top plate width < 5um (MIMTM.8a)", "capacitor is too small"),
    ("Diffusion spacing to tap < 0.36um (DF.3a)", "too close"),
    ("P-well must surround P-ohmic in deep N-well by 0.12um (DF.5)", "far enough"),
    ("Metal2 minimum area < 0.1444um^2 (M2.3)", "too small"),
    ("Both LV and MV devices cannot be in the same N-well (DV.9)", "same well"),
    ("Can't overlap those layers", "on top of each other"),
    ("MiM cap spacing to via4 < 0.4um (MIMTM.5)", "capacitor"),
    (mr.WELL_RULE, "no N-well"),
    ("something new", "rule of the factory"),
])
def test_every_kind_of_rule_has_plain_words(rule: str, word: str) -> None:
    meaning, action = mr.explain(rule)
    assert word in meaning and action.endswith(".")


def precheck(tmp_path: Path, flow: str, last: str = "klayout-writelayout") -> Path:
    steps = tmp_path / "precheck"
    for index, name in enumerate(("klayout-readlayout", "checker-klayoutantenna", "magic-drc",
                                  "checker-magicdrc", "klayout-drc", "checker-klayoutdrc", last)):
        (steps / f"{index + 1:02d}-{name}").mkdir(parents=True, exist_ok=True)
    (steps / "flow.log").write_text(flow, encoding="utf-8")
    return steps


WARNED = ("Check for KLayout antenna errors clear.\n2 Magic DRC errors found.\n"
          "Check for KLayout DRC errors clear.\n")


def test_the_precheck_passes_with_proven_false_alarms_only(tmp_path: Path) -> None:
    steps = precheck(tmp_path, WARNED)
    alarms = tuple(mr.Finding(mr.WELL_RULE, box) for box in PNP)
    assert ws.precheck_magic_warnings(steps, 0) == 2
    passed = ws.precheck_check("", 0, steps, mr.Review((), alarms))
    assert passed.status == "passed" and "ran to its end" in passed.detail
    for review in (None, mr.Review(alarms, ()), mr.Review(alarms[:1], alarms[1:]),
                   mr.Review((), alarms[:1]), mr.Review((), alarms[:1], alarms[1:]),
                   mr.Review((), alarms, alarms[:1])):
        failed = ws.precheck_check("", 0, steps, review)
        assert failed.status == "failed" and "precheck stopped" not in failed.detail
        assert "NanoMuck is stricter" in failed.detail


@pytest.mark.parametrize("flow", [
    WARNED.replace("Check for KLayout DRC errors clear.\n", "3 KLayout DRC errors found.\n"),
    WARNED.replace("Check for KLayout antenna errors clear.\n", ""),
    WARNED.replace("2 Magic", "Magic"),
    WARNED.replace("Check for KLayout DRC", "Check for Magic DRC"),
])
def test_other_precheck_problems_are_not_excused(tmp_path: Path, flow: str) -> None:
    steps = precheck(tmp_path, flow)
    alarms = tuple(mr.Finding(mr.WELL_RULE, box) for box in PNP)
    assert ws.precheck_magic_warnings(steps, 0) == 0
    assert ws.precheck_check("", 0, steps, mr.Review((), alarms)).status == "failed"


def test_a_stopped_precheck_is_not_excused(tmp_path: Path) -> None:
    alarms = mr.Review((), tuple(mr.Finding(mr.WELL_RULE, box) for box in PNP))
    stopped = ws.precheck_check("", 1, precheck(tmp_path / "a", WARNED), alarms)
    assert stopped.status == "failed" and "at its last step" in stopped.detail
    found = precheck(tmp_path / "c", "2 KLayout DRC errors found.\n")   # a check says why
    assert "ran to its end and found a problem (exit 1)" in ws.precheck_check("", 1, found).detail
    steps = precheck(tmp_path / "b", WARNED, last="klayout-render")
    assert ws.precheck_check("", 0, steps, alarms).status == "failed"
