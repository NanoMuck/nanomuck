"""A decimal comma in a circuit: ngspice reads "10,5k" as 10 and goes on."""

from __future__ import annotations

import pytest
from nanomuckd.adapters.netlist_numbers import comma_problem

UNIT_COMMA = ("has a comma behind its unit. Write one number with a decimal point, such as "
              "20.5k.")


@pytest.mark.parametrize(("line", "part", "written", "sentence"), [
    ("R1 in out 10,5k", "R1", "10,5k", '"10,5k" has a comma. Write 10.5k.'),
    ("r1 in out R = 10,5K", "r1", "10,5K", '"10,5K" has a comma. Write 10.5K.'),
    ("C1 out 0 0,265u ic=0", "C1", "0,265u", '"0,265u" has a comma. Write 0.265u.'),
    ("L1 a b 1,5e-9", "L1", "1,5e-9", '"1,5e-9" has a comma. Write 1.5e-9.'),
    ("V1 in 0 DC 1,8", "V1", "1,8", '"1,8" has a comma. Write 1.8.'),
    ("V1 in 0 1,8 AC 1", "V1", "1,8", '"1,8" has a comma. Write 1.8.'),
    ("I1 0 a AC 1 dc -2,5u", "I1", "-2,5u", '"-2,5u" has a comma. Write -2.5u.'),
    ("R1 in out 1,000,000", "R1", "1,000,000",
     '"1,000,000" has more than one separator. Write it with one decimal point and no commas.'),
    ("R1 in out 1,234.5k", "R1", "1,234.5k",
     '"1,234.5k" has more than one separator. Write it with one decimal point and no commas.'),
    ("R1 in out 1.234,5", "R1", "1.234,5",
     '"1.234,5" has more than one separator. Write it with one decimal point and no commas.'),
    (".param w=1u r=1,000", ".param r", "1,000",
     '"1,000" can mean 1 or 1000. Write it with a decimal point, or without the comma.'),
    ("R1 in out 20k,5", "R1", "20k,5",
     '"20k,5" ' + UNIT_COMMA),
    ("C1 out 0 4.7n,5F", "C1", "4.7n,5F",
     '"4.7n,5F" ' + UNIT_COMMA),
    ("V1 in 0 dc 1V,8", "V1", "1V,8",
     '"1V,8" ' + UNIT_COMMA),
    (".param r=20k,5", ".param r", "20k,5",
     '"20k,5" ' + UNIT_COMMA),
])
def test_a_comma_in_a_value_is_found(line: str, part: str, written: str, sentence: str) -> None:
    text = f"* circuit\nVdd vdd 0 1.8\n{line}\n.end\n"
    assert comma_problem(text) == (3, part, written, sentence)


@pytest.mark.parametrize("line", [
    "V1 in 0 PULSE(0,1,1n)",
    "V1 in 0 PULSE(0 1,8 1n)",
    "V1 in 0 PWL(0,0 1n,1)",
    "V1 in 0 PWL(0,0, 1n,1.8 2n,1.8)",
    "V1 in 0 PWL ( 1n,1.8 2n,0 )",
    "V1 in 0 dc 0 PWL(0 0 1n,1.8)",
    "V1 in 0 PWL 0 0 1n,1.8 2n,0",
    "V1 in 0 dc 0 PWL 0 0 1n,1.8 2n,0",
    "V1 in 0 PULSE 0 1.8 1n,1n",
    ".param a=1k,b=2",
    "V1 in 0 AC 1,0",
    "B1 out 0 V=v(a,b)",
    "R1 in out {max(1,2)}",
    "R1 in out '10,5*k'",
    ".param f(x,y)=x*y",
    ".param w='max(1,2)'",
    "X1 a b amp ic=0.5,0.5,0",
    "R1 in out 10.5k ; was 10,5k",
    "R1 in out 10.5k $ was 10,5k",
    "* R1 in out 10,5k",
    ".control\nr1 in out 10,5k\n.endc",
    ".ic v(a)=1,5",
])
def test_other_commas_stay(line: str) -> None:
    assert comma_problem(f"* circuit\n{line}\n.end\n") is None


def test_a_continued_line_has_the_number_of_its_first_line() -> None:
    assert comma_problem("* circuit\nR1 in\n+ out\n+ 10,5k\n")[:2] == (2, "R1")


def test_the_title_of_a_circuit_is_no_part() -> None:
    assert comma_problem("Low pass with 1,5k\nR1 in out 1.5k\n") is None
    assert comma_problem("R2R ladder 1,5\nR1 in out 1.5k\n") is None


def test_a_part_on_the_first_line_is_looked_at() -> None:
    assert comma_problem("R1 in out 10,5k\nV1 in 0 1\n")[:3] == (1, "R1", "10,5k")
    assert comma_problem("Rload in out 10,5k\nV1 in 0 1\nC1 out 0 1u\n")[:2] == (1, "Rload")
