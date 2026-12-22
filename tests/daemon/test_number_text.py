"""The service reads a typed number by the same rule as the window: one table for both."""

import json
from pathlib import Path

import pytest
from nanomuckd.number_text import NumberText, plain_number, with_point

CASES = json.loads((Path(__file__).resolve().parents[1] / "number-text-cases.json")
                   .read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", CASES, ids=lambda case: ascii(case["text"]))
def test_every_case_of_the_shared_table(case: dict) -> None:
    if "says" in case:
        with pytest.raises(NumberText) as refused:
            plain_number(case["text"])
        assert str(refused.value) == case["says"]
    else:
        assert plain_number(case["text"]) == case["value"]


def test_letters_behind_the_number_keep_their_place() -> None:
    assert with_point("10,5u") == "10.5u"
    assert with_point("0,265meg") == "0.265meg"
    assert with_point("v(a,b)") == "v(a,b)"
    with pytest.raises(NumberText, match='"1,000k" can mean 1k or 1000k'):
        with_point("1,000k")
    with pytest.raises(NumberText, match="is not a number"):
        plain_number("5\n6")


def test_a_pasted_file_is_refused_without_being_repeated() -> None:
    assert plain_number("0." + "3" * 300) == pytest.approx(1 / 3)
    with pytest.raises(NumberText) as refused:
        plain_number("1" * 100_000 + "x")
    assert str(refused.value) == "This text is too long for a number."
