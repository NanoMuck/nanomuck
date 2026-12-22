"""The circuit of a SPICE run, made ready for ngspice."""

from __future__ import annotations

from pathlib import Path

import pytest
from nanomuckd.adapters.spice_deck import (
    IgnoredParts,
    begins_with_part,
    includes_from,
    pins,
    pins_like,
    refuse_old_order,
    statements,
    without_double,
)
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.models import ProjectInfo


@pytest.fixture
def project(tmp_path: Path) -> ProjectInfo:
    for name in ("tb/bench.cir", "reference/amp.spice", "models/corners.lib",
                 ".wafersmith/runs/spice-1/simulation.cir"):
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("* a file\n", encoding="utf-8")
    return ProjectInfo(root=str(tmp_path), descriptorPath=str(tmp_path / "x.nanomuck"),
                       descriptor={})


def rewritten(project: ProjectInfo, text: str, folder: str = ".wafersmith/runs/spice-1") -> str:
    root = Path(project.root)
    return includes_from(project, root / "tb/bench.cir", text, root / folder)


def test_an_include_beside_the_circuit_is_found(project: ProjectInfo) -> None:
    text = "* bench\n.include ../reference/amp.spice\nX1 a b amp\n"
    assert rewritten(project, text) == (
        '* bench\n.include "../../../reference/amp.spice"\nX1 a b amp\n')
    # A run without a process starts in the project folder.
    assert rewritten(project, text, ".") == (
        '* bench\n.include "reference/amp.spice"\nX1 a b amp\n')


@pytest.mark.parametrize("written", ["../../../reference/amp.spice", "reference/amp.spice"])
def test_the_paths_that_worked_before_still_work(project: ProjectInfo, written: str) -> None:
    assert rewritten(project, f'.INC "{written}"') == '.INC "../../../reference/amp.spice"'


def test_the_file_beside_the_circuit_goes_first(project: ProjectInfo) -> None:
    for name in ("tb/amp.spice", "amp.spice"):
        (Path(project.root) / name).write_text("* one of two\n", encoding="utf-8")
    assert rewritten(project, ".include amp.spice") == '.include "../../../tb/amp.spice"'


def test_a_library_section_stays(project: ProjectInfo) -> None:
    assert rewritten(project, ".lib '../models/corners.lib' tt\n") == (
        '.lib "../../../models/corners.lib" tt\n')


@pytest.mark.parametrize("line", [
    '.lib "/opt/pdks/sky130A/libs.tech/ngspice/sky130.lib.spice" tt',
    ".include ~/models/mine.spice",
    '.include "$PDK_ROOT/sky130A/x.spice"',
    ".include ../nowhere/amp.spice",  # ngspice says that it is missing
    ".lib tt",  # the head of a section
    "* .include ../reference/amp.spice",
])
def test_a_path_of_the_kit_or_an_unknown_one_is_not_touched(
    project: ProjectInfo, line: str,
) -> None:
    assert rewritten(project, f"{line}\n") == f"{line}\n"


def test_a_long_part_is_one_statement_with_the_number_of_its_first_line() -> None:
    text = ("* title\n\nR1 in\n* a remark between\n+ out ; to the load\n+ 1k\n"
            ".control\nR2 is a command here\n.endc\nC1 out 0 1n $ load\n")
    assert list(statements(text)) == [(3, "R1 in out 1k"), (10, "C1 out 0 1n")]


def test_only_the_line_of_the_pins_changes() -> None:
    text = ("* made by Magic\n.subckt other vss bias\n.ends\n"
            ".SUBCKT amp bias\n+ plus out w=1 l = 2\nX0 out plus bias other\n.ends\n")
    assert pins(text, "AMP") == ["bias", "plus", "out"]
    assert pins_like(["PLUS", "OUT", "BIAS"], text, "amp") == (
        "* made by Magic\n.subckt other vss bias\n.ends\n"
        ".SUBCKT amp plus out bias w=1 l = 2\nX0 out plus bias other\n.ends\n")
    assert pins_like(["Bias", "plus", "out"], text, "amp") == text


def test_only_a_bench_whose_names_follow_the_drawing_is_in_the_old_order() -> None:
    drawn = "bias plus minus out vss vdd".split()
    wanted = "plus minus bias out vdd vss".split()

    def check(text: str) -> None:
        refuse_old_order(text, "tb/after.cir", "comparator", drawn, wanted)

    for good in ("X1 plus minus bias out vdd 0 comparator",
                 "X1 minus plus bias out vdd 0 comparator",
                 "X1 n1 n2 n3 n4 n5 n6 comparator", "X1 bias plus minus out 0 vdd other",
                 "X1 a b comparator", "R1 bias plus 1k"):
        check(f"* bench\n{good}\n.end\n")
    with pytest.raises(SimulationFailed) as stopped:
        check("* bench\nX1 bias plus minus\n+ out 0 vdd comparator m=2\n.end\n")
    assert str(stopped.value).startswith("tb/after.cir, line 2: the pins stand in the order")
    assert stopped.value.reason.hint == (
        "Write this line instead: X1 plus minus bias out vdd 0 comparator m=2")


def test_a_reference_with_more_than_the_circuit_stays(project: ProjectInfo) -> None:
    # The bench may use the other circuits of that file; ngspice takes the first of two.
    root = Path(project.root)
    (root / "reference/amp.spice").write_text(
        ".subckt load a\n.ends\n.subckt amp a b\n.ends\n", encoding="utf-8")
    bench = "* bench\n.include ../reference/amp.spice\nX1 a b amp\n"
    (root / "tb/bench.cir").write_text(bench, encoding="utf-8")
    text, note = without_double(project, root / "tb/bench.cir", "amp", "reference/amp.spice")
    assert text == bench
    assert note == "reference/amp.spice also has amp: ngspice uses the one from the drawing"


async def said(*lines: str) -> IgnoredParts:
    kept: list[str] = []

    async def log(line: str) -> None:
        kept.append(line)

    parts = IgnoredParts(log)
    for line in lines:
        await parts(line)
    assert kept == list(lines)
    return parts


R1 = "Warning: 'r1 in out' is not a valid resistor instance line, ignored!"
CIRCUIT = "* filter\nVin in 0 1\n\nR1  in\n+ out\nC1 out 0 10n\n"


async def test_a_part_that_was_left_out_is_found_in_the_persons_text() -> None:
    reason = (await said("Circuit: * filter", R1, R1)).reason(CIRCUIT, "analog/filter.cir")
    assert (reason.file, reason.line) == ("analog/filter.cir", 4)
    assert reason.message == ("R1 was left out by the simulator: R1 in out. "
                              "The result belongs to another circuit.")
    assert reason.hint == "A resistor needs a value, for example 1k."


async def test_a_part_of_an_included_file_has_no_line() -> None:
    parts = await said("Warning: 'c.x1.c7 x1.a 0' is not a valid capacitor instance line, ignored!")
    reason = parts.reason(CIRCUIT, "analog/filter.cir")
    assert (reason.file, reason.line) == (None, None)
    assert reason.message.startswith("C.X1.C7 was left out by the simulator")
    # A drawing has no lines, but it is the place to look.
    assert (await said(R1)).reason(None, "analog/filter.sch").file == "analog/filter.sch"


async def test_a_title_and_other_warnings_leave_no_part_out() -> None:
    # Behind the models of a process the title of a circuit is read as a line of the circuit.
    title = "Warning: 'rc low pass' is not a valid resistor instance line, ignored!"
    other = "Warning: m=xx on .subckt line will override multiplier m hierarchy!"
    parts = await said(title, other)
    assert parts.reason("RC low pass\nVin in 0 1\n", "analog/filter.cir") is None


@pytest.mark.parametrize(("first", "rest"), [
    ("R1 in out 1k", "V1 in 0 1\nC1 out 0 1u"),
    ("r1 in out", "Vin in 0 1"),
    ("V1 in 0 1", "R1 in out 1k\nC1 out 0 1u"),
    ("Vin IN gnd 1", "R1 out x 1k"),
    ("Rload in out {load}", "V1 IN 0 1\nC1 Out 0 1u"),
    ("Rload in out 1k", "V1 in 0 1\nB1 x 0 V=2*v(out)"),
    ("K1 L1 L2 0.9", "L1 a 0 1u\nL2 b 0 1u"),
    ("Xload out load", "V1 in 0 1\nR1 in out 1k"),
    ("R1 in\n+ out 1k", "V1 in 0 1"),
    ("\ufeffR1 in out 1k", "V1 in 0 1"),
])
def test_a_part_on_the_first_line_is_known_by_its_nodes(first: str, rest: str) -> None:
    assert begins_with_part(f"{first}\n{rest}\n.end\n")


@pytest.mark.parametrize("first", [
    "R2R ladder DAC", "C2MOS latch", "RC low pass", "Lab 3", "Lab 3 filter", "Resistor in series",
    "X-coupled pair in SKY130", "module test of the amplifier", "* R1 in out 1k", "", "3 stages",
    ".include parts/amp.spice",
])
def test_a_title_is_no_part(first: str) -> None:
    assert not begins_with_part(f"{first}\nV1 in 0 1\nR1 in out 1k\nR3 out 3 1k\nC1 3 0 1u\n")


async def test_a_digit_in_the_title_makes_no_part_of_it() -> None:
    rest = "\nVin in 0 1\nR9 in out 1k\n"
    for title, kind in {"R2R ladder DAC": "resistor", "C2MOS latch": "capacitor"}.items():
        parts = await said(f"Warning: '{title.lower()}' is not a valid {kind} instance line, "
                           "ignored!")
        assert parts.reason(title + rest, "analog/dac.cir") is None
    reason = (await said(R1)).reason("R1 in out" + rest, "analog/dac.cir")
    assert (reason.file, reason.line) == ("analog/dac.cir", 1)
    assert reason.hint == ("A resistor needs a value, for example 1k. If this line is the title, "
                           "put a * in front of it.")
