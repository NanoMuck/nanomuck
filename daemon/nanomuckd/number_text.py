"""Reading a number that a person typed: with a point or a comma, never by guessing.

The window reads numbers by the same rule and says the same sentences (app/src/ui/numberText.ts);
tests/number-text-cases.json holds both to it.
"""

from __future__ import annotations

import math
import re


class NumberText(ValueError):
    """Why a text cannot be read as a number, in one sentence."""


LONGEST = 400  # characters; the largest number has 309 digits, and a pasted file is not searched
_LEAD = re.compile(r"\s*[+\-−]?[0-9.,]*")
_NUMBER = re.compile(r"[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:e[+-]?[0-9]+)?", re.IGNORECASE)
# 10^18 and 5*10^17, as they stand in papers and data sheets.
_POWER = re.compile(r"([+-]?)(?:([0-9]+\.?[0-9]*|\.[0-9]+)\s*[*x×·]\s*)?10\^([+-]?[0-9]+)",
                    re.IGNORECASE)


def with_point(text: str) -> str:
    """The comma rule alone: "10,5u" becomes "10.5u". For numbers with letters behind them.

    One comma with exactly three digits behind it can also be a thousands separator ("1,000"), so
    it is refused, except behind a lone 0 or nothing: nobody writes 265 as "0,265".
    """
    lead = _LEAD.match(text)[0]
    if "," not in lead:
        return text
    written, number, rest = text.strip(), lead.strip(), text[len(lead):].rstrip()
    if number.count(",") > 1 or "." in number:
        raise NumberText(f'"{written}" has more than one separator. Write it with one decimal '
                         "point and no commas.")
    whole, decimals = number.split(",")
    if len(decimals) == 3 and not re.fullmatch(r"[+\-−]?0?", whole):
        small = f"{whole}.{decimals}".rstrip("0").rstrip(".")
        raise NumberText(f'"{written}" can mean {small}{rest} or {whole}{decimals}{rest}. Write '
                         "it with a decimal point, or without the comma.")
    return text.replace(",", ".", 1)


def plain_number(text: str) -> float:
    """The number that stands in ``text``; ``NumberText`` says why it cannot be read."""
    written = text.strip()
    if not written:
        raise NumberText("Enter a number.")
    if len(written) > LONGEST:
        raise NumberText("This text is too long for a number.")
    plain = with_point(written).replace("−", "-")
    power = _POWER.fullmatch(plain)
    number = f"{power[1]}{power[2] or 1}e{power[3]}" if power else plain
    if not _NUMBER.fullmatch(number):
        raise NumberText(f'"{written}" is not a number. Write a number such as 10.5.')
    value = float(number)
    if not math.isfinite(value):
        raise NumberText(f'"{written}" is too large for the computer to handle.')
    return value or 0.0  # "-0" is 0
