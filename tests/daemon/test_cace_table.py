"""The table of a CACE run: each value of the data sheet with its worst case, and all its cases.

The names, the folders and the numbers are those of CACE 2.5.6 from a real comparator, whose table
says 1.043 uA and 99.916 % where the files of the cases say 1.04261E-06 and 0.999158.
"""
from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest
from nanomuckd.adapters.cace import CaceAdapter
from nanomuckd.adapters.cace_table import case_table
from nanomuckd.models import Job, ProjectInfo
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import ProcessResult
from test_node_models import Tools, ignore

SHEET = """name: comparator
PDK: sky130A
pins:
  VDD: {type: power}
  OUT: {type: signal}
default_conditions:
  corner: {typical: tt}
  temperature: {typical: 27}
  vdd: {typical: 1.8}
parameters:
  decision:
    spec:
      right: {display: Right decision, unit: '%', minimum: {value: 90}}
      delay: {display: Delay, unit: ns, maximum: {value: 10}}
      current: {display: Supply current, unit: uA, minimum: {value: 0.1}, maximum: {value: 1}}
    tool:
      ngspice: {template: decision.sch, format: ascii, suffix: .data,
                variables: [right, delay, current]}
"""
CASES = [
    ("tt", "27", "1.8", "0.999999 2.24E-10 3.92E-07"),
    ("ss", "-40", "1.62", "0.999972 5.1E-10 3.3E-07"),
    ("fs", "125", "1.98", "0.999158 4.4E-10 1.04261E-06"),
    ("sf", "125", "1.98", "0.999972 1.29E-10 6.1E-07"),
]
ROWS = [
    ("Right decision", "right", "90 %", "99.916 %", "", "", "", "", "Pass"),
    ("Delay", "delay", "", "", "", "", "10 ns", "0.510 ns", "Pass"),
    ("Supply current", "current", "0.1 uA", "0.330 uA", "", "", "1 uA", "1.043 uA", "Fail"),
]


def leave(run_dir: Path, rows: list[tuple[str, ...]] = ROWS, cases: list = CASES,
          parameter: str = "decision") -> Path:
    """What CACE leaves in the folder of a run."""
    out = run_dir / "RUN_2026-12-24_18-25-45"
    for at, (corner, temperature, supply, values) in enumerate(cases):
        case = out / "parameters" / parameter / f"run_{at:02}"
        case.mkdir(parents=True)
        (case / "conditions.yaml").write_text(
            f"DUT_path: /mnt/c/x/comparator.spice\nN: {at}\nPDK: sky130A\ncorner: {corner}\n"
            f"temperature: '{temperature}'\nvdd: '{supply}'\n", "utf-8")
        (case / f"{parameter}.spice").write_text("* circuit\n", "utf-8")
        (case / "ngspice_stdout.out").write_text("", "utf-8")
        if values is not None:
            (case / f"{parameter}_{at}.data").write_text(values, "utf-8")
    line = "| {} | ngspice | {} | {} | {} | {} | {} | {} | {} | {} |\n"
    head = ("\n# CACE Summary for comparator\n\n" + line.format(
        "Parameter", "Result", "Min Limit", "Min Value", "Typ Target", "Typ Value", "Max Limit",
        "Max Value", "Status").replace("ngspice", "Tool") + "| :--- " * 10 + "|\n")
    out.mkdir(exist_ok=True)
    (out / "summary.md").write_text(head + "".join(line.format(*(
        cell or "\u200b" for cell in row)) for row in rows), "utf-8")
    return run_dir


def table(folder: Path, rows: list = ROWS, cases: list = CASES, sheet: str = SHEET) -> dict:
    (folder / "sheet.yaml").write_text(sheet, encoding="utf-8")
    found = case_table(leave(folder / "cace", rows, cases), folder / "sheet.yaml")
    assert found is not None
    json.loads(json.dumps(found, allow_nan=False))  # the window can read it
    return found


def told(found: dict, at: int) -> list[tuple]:
    return [(case["value"], case["room"], case["outside"], found["cases"][case["case"]]["at"])
            for case in found["values"][at]["cases"]]


def test_each_value_has_its_ends_and_its_typical_case(tmp_path: Path) -> None:
    found = table(tmp_path)
    assert [[value[key] for key in ("name", "limit", "lowest", "typical", "highest", "verdict")]
            for value in found["values"]] == [
        ["Right decision", "at least 90 %", "99.916 %", "100.000 %", "100.000 %", "inside"],
        ["Delay", "at most 10 ns", "0.129 ns", "0.224 ns", "0.510 ns", "inside"],
        ["Supply current", "0.1 to 1 uA", "0.330 uA", "0.392 uA", "1.043 uA", "outside"]]


def test_the_cases_of_a_value_begin_with_the_worst(tmp_path: Path) -> None:
    found = table(tmp_path)
    assert told(found, 2) == [
        ("1.043 uA", "0.0426 uA over the limit", True,
         "slow n / fast p transistors (fs), 125 \u00b0C, supply 1.98 V"),
        ("0.330 uA", "0.230 uA to spare", False,
         "slow transistors (ss), -40 \u00b0C, supply 1.62 V"),
        ("0.392 uA", "0.292 uA to spare", False,
         "typical transistors (tt), 27 \u00b0C, supply 1.8 V"),
        ("0.610 uA", "0.390 uA to spare", False,
         "fast n / slow p transistors (sf), 125 \u00b0C, supply 1.98 V")]
    assert [case["case"] for case in found["values"][1]["cases"]] == [1, 2, 0, 3]
    assert [case["case"] for case in found["values"][0]["cases"]][0] == 2


def test_a_case_names_its_files_and_its_conditions_as_the_sheet_does(tmp_path: Path) -> None:
    assert table(tmp_path)["cases"][1] == {
        "at": "slow transistors (ss), -40 \u00b0C, supply 1.62 V",
        "given": "corner ss, temperature -40, vdd 1.62",
        "folder": "RUN_2026-12-24_18-25-45/parameters/decision/run_01",
        "files": ["conditions.yaml", "decision.spice", "decision_1.data"]}


@pytest.mark.parametrize(("pdk", "corner", "words"), [
    ("sky130A", "sf", "fast n / slow p transistors (sf)"),
    ("gf180mcuD", "sf", "slow n / fast p transistors (sf)"),
    ("gf180mcuD", "ff", "fast transistors (ff)"),
    ("a-kit-of-tomorrow", "sf", "corner sf"), ("sky130A", "mos_tt", "corner mos_tt")])
def test_a_mixed_corner_is_told_as_the_kit_means_it(
        tmp_path: Path, pdk: str, corner: str, words: str) -> None:
    cases = [CASES[0], (corner, *CASES[2][1:])]
    run_dir = leave(tmp_path / "cace", ROWS, cases)
    for file in run_dir.rglob("conditions.yaml"):
        file.write_text(file.read_text("utf-8").replace("sky130A", pdk), "utf-8")
    (tmp_path / "sheet.yaml").write_text(SHEET, "utf-8")
    found = case_table(run_dir, tmp_path / "sheet.yaml")
    assert found["cases"][1]["at"].startswith(f"{words}, 125 \u00b0C")


def test_other_conditions_keep_the_name_of_the_sheet(tmp_path: Path) -> None:
    """Two supplies are told apart. A supply in another unit, and a load, are left as they are."""
    in_millivolts = SHEET.replace("  vdd: {typical", "  vdd: {unit: mV, typical")
    assert table(tmp_path, sheet=in_millivolts)["cases"][1]["at"].endswith("\u00b0C, vdd 1.62")
    run_dir = leave(tmp_path / "two", ROWS)
    for at, file in enumerate(sorted(run_dir.rglob("conditions.yaml"))):
        file.write_text(f"{file.read_text('utf-8')}avdd: '3.{at}'\ncload: 1{at}f\n", "utf-8")
    (tmp_path / "sheet.yaml").write_text(SHEET.replace(
        "  OUT:", "  AVDD: {type: power}\n  OUT:"), encoding="utf-8")
    assert case_table(run_dir, tmp_path / "sheet.yaml")["cases"][1]["at"] == (
        "slow transistors (ss), -40 \u00b0C, vdd 1.62 V, avdd 3.1 V, cload 11f")


def test_one_case_has_no_condition_that_differs(tmp_path: Path) -> None:
    rows = [("Delay", "delay", "", "", "", "", "10 ns", "0.224 ns", "Pass")]
    found = table(tmp_path, rows, CASES[:1])
    assert (found["cases"][0]["at"], found["cases"][0]["given"]) == ("", "")
    assert found["values"][0]["typical"] == "0.224 ns"


def test_without_a_case_at_the_typical_conditions_nothing_is_called_typical(tmp_path: Path) -> None:
    rows = [("Delay", "delay", "", "", "", "", "10 ns", "0.510 ns", "Pass")]
    assert table(tmp_path, rows, CASES[1:])["values"][0]["typical"] is None
    sheet = SHEET.replace("  vdd: {typical: 1.8}\n", "")
    (tmp_path / "b").mkdir()
    assert table(tmp_path / "b", rows, sheet=sheet)["values"][0]["typical"] is None


def test_a_case_that_stopped_stands_first_and_the_others_keep_their_values(tmp_path: Path) -> None:
    cases = [*CASES[:2], (*CASES[2][:3], None), (*CASES[3][:3], "0.999972 nan 6.1E-07")]
    rows = [("Delay", "delay", "", "", "", "", "10 ns", "", "Error \u2757"),
            ("Supply current", "current", "", "", "", "", "1 uA", "0.610 uA", "Pass")]
    found = table(tmp_path, rows, cases)
    delay, current = found["values"]
    assert (delay["verdict"], delay["lowest"], delay["highest"]) == ("none", None, None)
    assert [(case["case"], case["value"]) for case in delay["cases"]] == [
        (2, None), (3, None), (1, "0.510 ns"), (0, "0.224 ns")]
    assert [(case["case"], case["value"]) for case in current["cases"]][:2] == [
        (2, None), (3, "0.610 uA")]
    assert (delay["gone"], current["gone"]) == (2, 1)


def test_no_case_is_named_when_cace_did_not_take_its_value(tmp_path: Path) -> None:
    """A mean of all cases is no value of one of them."""
    rows = [("Delay", "delay", "", "", "", "", "10 ns", "0.326 ns", "Pass")]
    value = table(tmp_path, rows)["values"][0]
    assert (value["lowest"], value["highest"]) == (None, "0.326 ns")
    assert [(case["case"], case["value"], case["room"]) for case in value["cases"]] == [
        (at, None, None) for at in range(4)]


@pytest.mark.parametrize("values", ["1e-9 2e-9", "0 1e-9 2 1 1e-9 2"])
def test_curves_have_no_worst_case(tmp_path: Path, values: str) -> None:
    rows = [("Delay", "delay", "", "", "", "", "10 ns", "2.000 ns", "Pass")]
    value = table(tmp_path, rows, [(*case[:3], values) for case in CASES])["values"][0]
    assert {case["value"] for case in value["cases"]} == {None}
    # Each case gave its curve, so none is missing.
    assert (value["highest"], value["gone"], value["verdict"]) == ("2.000 ns", 0, "inside")


def test_a_value_of_zero_is_read_by_its_unit(tmp_path: Path) -> None:
    """A comparator that decides wrong in one case: 0 % says nothing about the factor."""
    cases = [(*CASES[0][:3], "1 1e-9 0"), (*CASES[1][:3], "0 1e-9 0")]
    rows = [("Right decision", "right", "90 %", "0.000 %", "", "", "", "", "Fail"),
            ("Supply current", "current", "", "", "", "", "1 uA", "0.000 uA", "Pass")]
    found = table(tmp_path, rows, cases)
    assert told(found, 0)[0][:3] == ("0.000 %", "90.000 % under the limit", True)
    assert found["values"][0]["highest"] == "100.000 %"
    assert found["values"][1]["cases"][0]["room"] == "1.000 uA to spare"


def test_a_value_without_a_limit_is_not_called_inside(tmp_path: Path) -> None:
    rows = [("Delay", "delay", "any", "0.129 ns", "", "", "any", "0.510 ns", "Pass"),
            ("Supply current", "current", "", "", "0.4 uA", "0.594 uA", "", "", "Fail")]
    delay, current = table(tmp_path, rows)["values"]
    assert (delay["limit"], delay["verdict"], delay["cases"][0]["value"]) == (
        None, "unlimited", "0.510 ns")
    assert delay["cases"][0]["room"] is None
    assert (current["limit"], current["verdict"]) == ("typical 0.4 uA", "outside")


@pytest.mark.parametrize(("target", "said", "limit", "aim"), [
    ("any", "{value: any}", "at most 1 uA", None),
    ("0.4 uA", "{value: 0.4, fail: true}", "at most 1 uA, typical 0.4 uA",
     "CACE compared 0.594 uA with the typical target"),
    ("0.4 uA", "{value: 0.4}", "at most 1 uA, typical 0.4 uA",
     "CACE's number for the typical target: 0.594 uA, not compared"),
    ("0.4 uA", "{value: 0.4, fail: false}", "at most 1 uA, typical 0.4 uA",
     "CACE's number for the typical target: 0.594 uA, not compared"),
    ("0.4 uA", "0.4", "at most 1 uA, typical 0.4 uA",  # nobody can tell
     "CACE's number for the typical target: 0.594 uA")])
def test_typical_is_the_typical_case_and_never_the_number_that_cace_made_of_all_cases(
        tmp_path: Path, target: str, said: str, limit: str, aim: str | None) -> None:
    """Its number has another name, with the word whether it was compared."""
    rows = [("Supply current", "current", "", "", target, "0.594 uA", "1 uA", "1.043 uA", "Fail")]
    sheet = SHEET.replace("minimum: {value: 0.1}", f"typical: {said}")
    value = table(tmp_path, rows, sheet=sheet)["values"][0]
    assert (value["typical"], value["limit"], value["aim"]) == ("0.392 uA", limit, aim)
    (tmp_path / "b").mkdir()
    without = table(tmp_path / "b", rows, CASES[1:], sheet)["values"][0]  # none is the typical one
    assert (without["typical"], without["aim"]) == (None, aim)


def test_the_typical_case_has_its_value_also_when_another_case_stopped(tmp_path: Path) -> None:
    rows = [("Delay", "delay", "", "", "", "", "10 ns", "", "Error \u2757")]
    value = table(tmp_path, rows, [CASES[0], (*CASES[1][:3], None)])["values"][0]
    assert (value["typical"], value["lowest"], value["verdict"]) == ("0.224 ns", None, "none")


@pytest.mark.parametrize(("unit", "limit", "cases", "status", "ends", "worst", "other"), [
    ("A", "1e-10 A", ("1e-11", "1.5e-10"), "Fail", ("1e-11 A", "1.5e-10 A"),
     ("1.5e-10 A", "5e-11 A over the limit", True), ("1e-11 A", "9e-11 A to spare", False)),
    ("A", "1e-09 A", ("1e-10", "1.4e-9"), "Fail", ("1e-10 A", "1.4e-09 A"),
     ("1.4e-09 A", "4e-10 A over the limit", True), ("1e-10 A", "9e-10 A to spare", False)),
    ("F", "1e-14 F", ("5e-15", "9e-15"), "Pass", ("5e-15 F", "9e-15 F"),
     ("9e-15 F", "1e-15 F to spare", False), ("5e-15 F", "5e-15 F to spare", False)),
    # As far as the numbers are exact, this one is at its limit: 0.1 * 3 is a little more than 0.3.
    ("A", "0.3 A", ("0.1", "0.30000000000000004"), "Pass", ("0.100 A", "0.300 A"),
     ("0.300 A", "exactly at the limit", False), ("0.100 A", "0.200 A to spare", False)),
])
def test_a_small_number_in_a_plain_unit_keeps_its_distance_to_the_limit(
        tmp_path: Path, unit: str, limit: str, cases: tuple, status: str, ends: tuple,
        worst: tuple, other: tuple) -> None:
    """CACE writes three places: 0.000 A."""
    sheet = SHEET.replace("unit: ns", f"unit: {unit}")
    shown = f"{float(cases[1]):.3f} {unit}"
    rows = [("Delay", "delay", "", "", "", "", limit, shown, status)]
    found = table(tmp_path, rows, [
        (*case[:3], f"1 {value} 1") for case, value in zip(CASES, cases, strict=False)], sheet)
    value = found["values"][0]
    assert (value["lowest"], value["highest"]) == ends
    assert [one[:3] for one in told(found, 0)] == [worst, other]


@pytest.mark.parametrize(("unit", "side", "limit", "cases", "said"), [
    ("", 6, "1.0004", ("1.00012", "1.00045"), [("1.00045", "5e-05 over the limit", True),
                                               ("1.00012", "0.00028 to spare", False)]),
    ("", 2, "0.9995", ("0.99971", "0.99945"), [("0.99945", "5e-05 under the limit", True),
                                               ("0.99971", "0.00021 to spare", False)]),
    ("", 6, "5", ("0", "1234567"), [
        ("1234567", "1234562 over the limit", True), ("0", "5 to spare", False)]),
    # With a unit CACE writes 10.000 ns: that would stand at the limit, or on its other side.
    ("ns", 6, "10 ns", ("9.9996e-9", "1.00004e-8"), [
        ("10.0004 ns", "0.0004 ns over the limit", True),
        ("9.9996 ns", "0.0004 ns to spare", False)]),
    ("ns", 6, "1.0004 ns", ("1e-9", "1.00045e-9"), [
        ("1.00045 ns", "5e-05 ns over the limit", True),
        ("1.000 ns", "0.0004 ns to spare", False)]),
])
def test_a_number_keeps_the_digits_that_say_on_which_side_of_the_limit_it_is(
        tmp_path: Path, unit: str, side: int, limit: str, cases: tuple, said: list) -> None:
    """CACE rounds only a value with a unit."""
    worst = float(cases[1]) * (1e9 if unit else 1)
    row = ["Delay", "delay", *[""] * 6, "Fail"]
    row[side:side + 2] = limit, f"{worst:.3f} ns" if unit else cases[1]
    found = table(tmp_path, [tuple(row)], [
        (*case[:3], f"1 {value} 1") for case, value in zip(CASES, cases, strict=False)],
        SHEET.replace("unit: ns", f"unit: {unit}"))
    assert [one[:3] for one in told(found, 0)] == said
    assert found["values"][0]["lowest" if side == 2 else "highest"] == said[0][0]


def test_a_value_of_zero_without_a_unit_is_known(tmp_path: Path) -> None:
    rows = [("Wrong decisions", "delay", "", "", "", "", "0", "0.0", "Pass")]
    found = table(tmp_path, rows, [(*case[:3], "1 0 1") for case in CASES],
                  SHEET.replace("unit: ns, ", ""))
    assert found["values"][0]["highest"] == "0"
    assert {one[:3] for one in told(found, 0)} == {("0", "exactly at the limit", False)}


def test_a_limit_without_a_unit_is_in_the_unit_of_the_value(tmp_path: Path) -> None:
    rows = [("Supply current", "current", "", "", "", "", "1", "1.043 uA", "Fail")]
    found = table(tmp_path, rows)
    assert found["values"][0]["highest"] == "1.043 uA"
    assert told(found, 0)[0][:3] == ("1.043 uA", "0.0426 uA over the limit", True)


UNCHECKED = SHEET.replace("maximum: {value: 10}", "maximum: {value: 10, fail: false}")


LOOSE = "the data sheet sets fail: false"
OVER = "CACE says Pass, but a case is outside"
UNSAID = "CACE says Pass. The data sheet does not say if CACE compared the value"


@pytest.mark.parametrize(("loose", "highest", "slow", "verdict", "why"), [
    (True, "12.000 ns", "12e-9", "unchecked", LOOSE),  # over the limit, and CACE says Pass
    # Nobody knows why CACE says Pass here, so nothing is said of what it did.
    (False, "12.000 ns", "12e-9", "unclear", OVER),
    (True, "9.000 ns", "9e-9", "inside", None),  # not compared, but the numbers say it
    (True, "5.500 ns", "9e-9", "unchecked", LOOSE),  # a mean: no number says where the value is
    (False, "5.500 ns", "9e-9", "inside", None),
    # CACE says Pass also for a case with an empty file.
    (True, "2.000 ns", "", "unchecked", LOOSE),
    (False, "2.000 ns", "", "unclear", "CACE says Pass, but 1 of 2 cases gave no value"),
    (False, "2.000 ns", "nan", "unclear", "CACE says Pass, but 1 of 2 cases gave no value"),
])
def test_what_nobody_compared_is_not_called_inside(
        tmp_path: Path, loose: bool, highest: str, slow: str, verdict: str,
        why: str | None) -> None:
    rows = [("Delay", "delay", "", "", "", "", "10 ns", highest, "Pass")]
    cases = [(*CASES[0][:3], "1 2e-9 1"), (*CASES[1][:3], slow and f"1 {slow} 1")]
    value = table(tmp_path, rows, cases, UNCHECKED if loose else SHEET)["values"][0]
    assert (value["verdict"], value["why"]) == (verdict, why)


def test_a_run_without_a_single_number_is_not_inside(tmp_path: Path) -> None:
    rows = [("Delay", "delay", "", "", "", "", "10 ns", "", "Pass")]
    for sheet, verdict, why in ((UNCHECKED, "unchecked", LOOSE), (
            SHEET, "unclear", "CACE says Pass, but 4 of 4 cases gave no value")):
        folder = tmp_path / verdict
        folder.mkdir()
        value = table(folder, rows, [(*case[:3], "") for case in CASES], sheet)["values"][0]
        assert (value["verdict"], value["why"]) == (verdict, why)
    # Without any .data file the cases can have written another one, so nothing is said of them.
    (tmp_path / "b").mkdir()
    value = table(tmp_path / "b", rows, [(*case[:3], None) for case in CASES])["values"][0]
    assert (value["verdict"], value["why"], value["gone"]) == (
        "unclear", "CACE says Pass, but gives no number", 0)


TARGET = ("CACE did not compare the typical target. Give the value a minimum and a maximum in the "
          "data sheet")


@pytest.mark.parametrize(("target", "verdict", "why"), [
    ("{value: 3, fail: true}", "inside", None), ("{value: 3}", "unchecked", TARGET),
    ("{value: 3, fail: false}", "unchecked", TARGET), ("3", "unclear", UNSAID)])
def test_a_typical_target_counts_only_when_cace_compares_it(
        tmp_path: Path, target: str, verdict: str, why: str | None) -> None:
    rows = [("Delay", "delay", "", "", "3 ns", "0.367 ns", "", "", "Pass")]
    sheet = SHEET.replace("maximum: {value: 10}", f"typical: {target}")
    value = table(tmp_path, rows, sheet=sheet)["values"][0]
    assert (value["verdict"], value["why"]) == (verdict, why)


def test_a_maximum_counts_beside_a_target_that_is_not_compared(tmp_path: Path) -> None:
    rows = [("Delay", "delay", "", "", "3 ns", "0.367 ns", "10 ns", "0.510 ns", "Pass")]
    sheet = SHEET.replace("maximum: {value: 10}", "typical: {value: 3}, maximum: {value: 10}")
    value = table(tmp_path, rows, sheet=sheet)["values"][0]
    assert (value["verdict"], value["why"]) == ("inside", None)
    assert value["aim"] == "CACE's number for the typical target: 0.367 ns, not compared"


def test_a_number_that_misses_its_target_by_little_does_not_look_like_it(tmp_path: Path) -> None:
    """CACE writes 3.000 ns, and compares the number with all its digits."""
    rows = [("Delay", "delay", "", "", "3 ns", "3.000 ns", "", "", "Fail")]
    cases = [(*case[:3], f"1 {value} 1") for case, value in zip(
        CASES, ("3.0004e-9", "3.2e-9", "2.8e-9"), strict=False)]
    sheet = SHEET.replace("maximum: {value: 10}", "typical: {value: 3, fail: true}")
    value = table(tmp_path, rows, cases, sheet)["values"][0]
    assert (value["verdict"], value["typical"], value["aim"]) == (
        "outside", "3.0004 ns", "CACE compared 3.0004 ns with the typical target")
    assert [case["value"] for case in value["cases"]] == ["3.200 ns", "3.0004 ns", "2.800 ns"]


@pytest.mark.parametrize(("how", "values", "cell", "shown"), [
    ("average", ("1e-9", "1e-9", "1.6e-9"), "0.000 A", "1.2e-09 A"),
    ("median", ("1e-9", "9e-9", "1.1e-9"), "0.000 A", "1.1e-09 A"),
    # Then nobody can say what CACE took, or how it made the number.
    ("average", ("1e-9", "nan", "1.6e-9"), "0.000 A", "0.000 A"),
    ("average", ("1e-9", None, "1.6e-9"), "0.000 A", "0.000 A"),
    ("average", ("1e-9", "1e-9", "1.6e-9"), "0.002 A", "0.002 A"),
    ("average", ("1e-9", "1e-9", "1.6e-9"), "nan A", "nan A"),
    ("spread", ("1e-9", "1e-9", "1.6e-9"), "0.000 A", "0.000 A"),
    ("[average]", ("1e-9", "1e-9", "1.6e-9"), "0.000 A", "0.000 A")])
def test_a_small_mean_that_misses_its_limit_shows_its_digits(
        tmp_path: Path, how: str, values: tuple, cell: str, shown: str) -> None:
    """0.000 A beside "at most 1e-09 A" and "Outside" looks like a mistake."""
    small = [(*case[:3], value and f"1 {value} 1") for case, value in zip(
        CASES, values, strict=False)]
    for end, limit, column in (("minimum", 2, "lowest"), ("typical", 4, "aim"),
                               ("maximum", 6, "highest")):
        row = ["Leak", "delay", *[""] * 6, "Fail"]
        row[limit:limit + 2] = "1e-09 A", cell
        (tmp_path / end).mkdir()
        value = table(tmp_path / end, [tuple(row)], small, SHEET.replace(
            "unit: ns, maximum: {value: 10}",
            f"unit: A, {end}: {{value: 1e-9, fail: true, calculation: {how}}}"))["values"][0]
        assert (value["verdict"], value[column]) == ("outside", {
            "typical": f"CACE compared {shown} with the typical target"}.get(end, shown))
        if end != "typical":  # no case is called the worst: CACE compared none of them
            assert {(case["value"], case["room"]) for case in value["cases"]} == {(None, None)}


@pytest.mark.parametrize(("unit", "limit", "mean", "shown"), [
    ("A", "1e-09 A", "0.000 A", "7.5e-10 A"), ("nA", "1 nA", "0.750 nA", "0.750 nA")])
def test_a_mean_is_no_value_of_a_case_whatever_the_unit_is(
        tmp_path: Path, unit: str, limit: str, mean: str, shown: str) -> None:
    """0.000 A fits every small number. CACE compared the mean, and it is inside."""
    sheet = SHEET.replace("unit: ns, maximum: {value: 10}",
                          f"unit: {unit}, maximum: {{value: 1, calculation: average}}")
    rows = [("Delay", "delay", "", "", "", "", limit, mean, "Pass")]
    small = [(*CASES[0][:3], "1 1e-10 1"), (*CASES[1][:3], "1 1.4e-9 1")]
    value = table(tmp_path, rows, small, sheet)["values"][0]
    assert (value["verdict"], value["why"], value["highest"]) == ("inside", None, shown)
    assert {(case["value"], case["room"], case["outside"]) for case in value["cases"]} == {
        (None, None, False)}
    (tmp_path / "b").mkdir()
    # The mean of one case is that case.
    alone, cell = {"A": ("1e-10 A", "0.000 A"), "nA": ("0.100 nA", "0.100 nA")}[unit]
    one = table(tmp_path / "b", [(*rows[0][:7], cell, "Pass")], small[:1], sheet)["values"][0]
    assert (one["verdict"], one["cases"][0]["value"]) == ("inside", alone)


def test_a_value_that_the_sheet_does_not_have_is_inside_only_when_its_numbers_say_so(
        tmp_path: Path) -> None:
    """The sheet can change while CACE runs."""
    rows = [("Old", "old", "", "", "", "", "10 ns", "9.000 ns", "Pass"),
            ("Old", "old", "", "", "", "", "10 ns", "12.000 ns", "Pass"),
            ("Old", "old", "1 V", "0.500 V", "", "", "", "", "Pass"),
            ("Old", "old", "", "", "3 ns", "3.000 ns", "", "", "Pass"),
            ("Old", "old", "", "", "", "", "0", "0", "Pass")]
    assert [(value["verdict"], value["why"]) for value in table(tmp_path, rows)["values"]] == [
        ("inside", None), *[("unclear", UNSAID)] * 3, ("inside", None)]


def test_a_check_without_cases_has_what_the_sheet_says_of_it(tmp_path: Path) -> None:
    """A design-rule check of the layout is a value too, and no ngspice makes it."""
    sheet = SHEET + ("  rules:\n    spec:\n      errors: {maximum: {value: 0, fail: false}}\n"
                     "    tool: magic_drc\n")
    rows = [("rules", "errors", "", "", "", "", "0", "3", "Pass"), *ROWS]
    found = table(tmp_path, rows, sheet=sheet)
    assert (found["values"][0]["verdict"], found["values"][0]["why"]) == ("unchecked", LOOSE)
    assert (found["values"][0]["cases"], len(found["values"][1]["cases"])) == ([], 4)


@pytest.mark.parametrize("columns", ["variables: [time, vout], script: fit.py, "
                                     "script_variables: [right, delay, current]", "script: fit.py"])
def test_a_value_from_a_script_keeps_its_cases_without_a_number(
        tmp_path: Path, columns: str) -> None:
    sheet = SHEET.replace("variables: [right, delay, current]", columns)
    found = table(tmp_path, cases=[(*case[:3], "0 1") for case in CASES], sheet=sheet)
    assert (len(found["cases"]), found["cases"][2]["files"][-1]) == (4, "decision_2.data")
    for value, highest in zip(found["values"], (None, "0.510 ns", "1.043 uA"), strict=True):
        assert [(case["case"], case["value"], case["room"]) for case in value["cases"]] == [
            (at, None, None) for at in range(4)]
        assert (value["highest"], value["typical"], value["gone"]) == (highest, None, 0)


def test_two_parameters_with_the_same_result_keep_their_own_cases(tmp_path: Path) -> None:
    again = SHEET[SHEET.index("  decision:"):].replace("  decision:", "  after:")
    (tmp_path / "sheet.yaml").write_text(SHEET + again, encoding="utf-8")
    run_dir = leave(tmp_path / "cace", [])
    slow = [(*case[:3], "1 9E-09 5E-07") for case in CASES[:2]]
    rows = [("Delay", "delay", "", "", "", "", "10 ns", "0.510 ns", "Pass"),
            ("Delay", "delay", "", "", "", "", "10 ns", "9.000 ns", "Pass")]
    found = case_table(leave(run_dir, rows, slow, "after"), tmp_path / "sheet.yaml")
    assert [value["cases"][0]["value"] for value in found["values"]] == ["0.510 ns", "9.000 ns"]
    folder = found["cases"][found["values"][1]["cases"][0]["case"]]["folder"]
    assert folder.endswith("/parameters/after/run_00")


@pytest.mark.parametrize("display", ["    display: {} gain\n", ""])
def test_the_row_of_a_parameter_that_did_not_run_leaves_the_others_as_they_are(
        tmp_path: Path, display: str) -> None:
    """A row has the name of the value, or else that of its parameter, or else its key."""
    (tmp_path / "sheet.yaml").write_text("parameters:\n" + "".join(
        f"  {name.lower()}:\n{display.format(name)}    spec:\n      gain: {{unit: dB, minimum: "
        f"{{value: {least}}}}}\n    tool: {{ngspice: {{variables: [gain]}}}}\n"
        for name, least in (("Early", "20, fail: false"), ("Late", "30"))), "utf-8")
    early, late = ("Early gain", "Late gain") if display else ("early", "late")
    rows = [(early, "gain", "20 dB", "", "", "", "", "", "Skip"),
            (late, "gain", "30 dB", "31.000 dB", "", "", "", "", "Pass")]
    cases = [(*case[:3], value) for case, value in zip(CASES, ("31", "33"), strict=False)]
    found = case_table(leave(tmp_path / "cace", rows, cases, "late"), tmp_path / "sheet.yaml")
    assert [(value["verdict"], value["why"], len(value["cases"])) for value in found["values"]] == [
        ("none", None, 0), ("inside", None, 2)]


def test_a_case_with_its_numbers_one_folder_deeper_is_not_called_empty(tmp_path: Path) -> None:
    """With ``collate`` CACE gives the runs of several folders to one script. Here it stopped."""
    sheet = SHEET.replace("variables: [right, delay, current]",
                          "collate: iterations, variables: [vout], script: fit.py")
    (tmp_path / "sheet.yaml").write_text(sheet, "utf-8")
    rows = [("Delay", "delay", "", "", "", "", "10 ns", "", "Error \u2757")]
    run_dir = leave(tmp_path / "cace", rows, [(*case[:3], None) for case in CASES])
    deeper = [case / "run_0" / "decision_0.data" for case in run_dir.rglob("run_0?")]
    for file in deeper:
        file.parent.mkdir()
        file.write_text("1.1", "utf-8")
    value = case_table(run_dir, tmp_path / "sheet.yaml")["values"][0]
    assert (value["verdict"], len(value["cases"]), value["gone"]) == ("none", 4, 0)
    deeper[1].unlink()  # this one has none at all
    assert case_table(run_dir, tmp_path / "sheet.yaml")["values"][0]["gone"] == 1


@pytest.mark.parametrize("sheet", ["", "- a", "parameters: [", "parameters: [a]",
                                   "parameters: {decision: {tool: magic_drc}}", "a: \x00"])
def test_an_unreadable_sheet_leaves_what_cace_says(tmp_path: Path, sheet: str) -> None:
    found = table(tmp_path, sheet=sheet)
    assert found["cases"] == [] and [value["cases"] for value in found["values"]] == [[], [], []]
    assert found["values"][2]["highest"] == "1.043 uA"
    assert [value["verdict"] for value in found["values"]] == ["inside", "inside", "outside"]


class Cace(Tools):
    async def run(self, command, cwd, on_log, cancel, **others):
        if "cace" not in command:
            return await super().run(command, cwd, on_log, cancel, **others)
        many = [(*CASES[at % 4][:2], f"{1.6 + at / 1000}", CASES[at % 4][3]) for at in range(90)]
        leave(Path(cwd) / command[command.index("--run-path") + 1], ROWS[:2], many)
        return ProcessResult(returncode=0)


def test_a_good_run_has_the_table_and_it_knows_more_files_than_the_list(tmp_path: Path) -> None:
    (tmp_path / "sheet.yaml").write_text(SHEET, encoding="utf-8")
    project = ProjectInfo(name="x", root=str(tmp_path), descriptorPath=str(tmp_path / "x.nanomuck"),
                          sources=[], descriptor={"characterization": {"datasheet": "sheet.yaml"}})
    artifacts = asyncio.run(CaceAdapter(Cace(), ProjectService()).run(
        Job(id="run", projectRoot=str(tmp_path), projectName="x"), project, asyncio.Event(),
        ignore, ignore))
    assert [artifact.name for artifact in artifacts[:2]] == ["summary.md", "cases.json"]
    assert (artifacts[1].mediaType, len(artifacts)) == ("application/json", 200)
    place = tmp_path / artifacts[1].path
    found = json.loads(place.read_text(encoding="utf-8"))
    assert len(found["cases"]) == 90
    last = found["cases"][-1]
    assert all((place.parent / last["folder"] / name).is_file() for name in last["files"])
