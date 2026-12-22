"""Reading a table that a person pasted: every line is a row, the heading, a remark or a mistake.

Nothing is cut and nothing is guessed. A line that can mean two things is refused with its number
and with what to do, and the answer says which line was taken as the heading.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass

from nanomuckd.number_text import NumberText, plain_number

POINT = "Write decimals with a point."
FIX = "Write decimals with a point, or put a semicolon between the columns."
ONE = "Write one value per line."
_DIGIT_FIRST = re.compile(r"[+\-−]?[.,]?[0-9]")
_NOT_FINITE = re.compile(r"[+\-−]?(?:nan|inf|infinity)", re.IGNORECASE)  # a gap in the data
_TWO_THETA = re.compile(r"2[\s·-]?(?:theta|θ|ϑ)", re.IGNORECASE)  # the angle of an X-ray scan
_THOUSANDS = re.compile(r"[+\-−]?[0-9]{1,3}(?:,[0-9]{3}){2,}")
# 96,377 can mean two numbers and is refused behind a semicolon as well (number_text); 0,265 is not.
_TWO_MEANINGS = re.compile(r"(?<![0-9])(?!0,)[0-9]+,[0-9]{3}(?![0-9])")
# 1,38 but not the 38,0 of "1.38,0.1": a number with a point has no decimal comma.
_DECIMAL_COMMA = re.compile(r"(?<![0-9.])[0-9]+,[0-9]+(?![0-9.])")
_WITH_UNIT = re.compile(r"(.*?[0-9.,])\s*([^\W\d_]+|%|°)")
_SAME_UNIT = str.maketrans({"\u00b5": "u", "\u03bc": "u", "\u2126": "\u03a9"})


class TableError(ValueError):
    """Why a table cannot be read; begins with the row, for a person who looks at the text."""


@dataclass(frozen=True)
class TableText:
    rows: list[tuple[float, ...]]
    heading: str | None = None
    heading_line: int | None = None


def _is_number(cell: str) -> bool:
    try:
        plain_number(cell)
    except NumberText:
        return False
    return True


def _is_heading(cells: list[str], width: int) -> bool:
    """Names in every column that is read, and no plain number behind them."""
    read, rest = cells[:width], cells[width:]
    return (
        any(read)
        and not any(_DIGIT_FIRST.match(cell) and not _TWO_THETA.match(cell) for cell in read)
        and not any(_NOT_FINITE.fullmatch(cell) for cell in read)
        and not any(_is_number(cell) for cell in rest)
    )


def _unit(text: str) -> str:
    unit = text.translate(_SAME_UNIT)
    return "\u03a9" if unit.casefold() in ("ohm", "ohms") else unit


def _value(cell: str, column: str, unit: str) -> float:
    if not cell:
        raise TableError(f"column {column} is empty")
    if _NOT_FINITE.fullmatch(cell):
        raise TableError(f"column {column} is not finite")
    try:
        return plain_number(cell)
    except NumberText as error:
        written = _WITH_UNIT.fullmatch(cell)
        # "1O" is a zero that was typed as a letter, not an amount of O. A unit of several words
        # ("as measured") names no unit.
        if written and written[2] not in ("O", "o", "l", "I") and unit and " " not in unit:
            if _unit(written[2]) != _unit(unit):
                raise TableError(
                    f'column {column} is in {unit}, "{cell[:30]}" is not. '
                    f"Write the value in {unit}."
                ) from error
            try:
                return plain_number(written[1])
            except NumberText as inner:
                raise TableError(f"column {column}: {inner}") from inner
        raise TableError(
            f"column {column}: {str(error).replace(chr(34) + cell + chr(34), repr(cell[:30]))}"
        ) from error


def _one_value(line: str, column: str, unit: str) -> float:
    """The only column of a table: here a comma can only be a decimal comma."""
    cell = line.rstrip(", ")
    try:
        return _value(cell, column, unit)
    except TableError as error:
        parts = [part for part in re.split(r"[,\s]+", cell) if part]
        if len(parts) > 1 and all(_is_number(part) for part in parts):
            if _THOUSANDS.fullmatch(cell):
                raise TableError(f"{error} {ONE}") from error
            if cell.count(",") > 1 or "." in parts[0] or re.search(r"[0-9.,]\s+[0-9]", cell):
                raise TableError(
                    f'column {column}: "{cell[:30]}" is more than one value. {ONE}'
                ) from error
        raise


def read(text: str, columns: Sequence[str], units: Sequence[str], most: int) -> TableText:
    """The rows of numbers in ``text``. Columns are separated by a tab, else a semicolon, else a
    comma, else blanks. A line that starts with # is a remark."""
    lines = [
        (number, line.strip(" "))
        for number, line in enumerate(re.split(r"\r\n|\r|\n", text.removeprefix("\ufeff")), start=1)
        if line.strip() and not line.lstrip().startswith("#")
    ]
    if len(lines) > most + 1:  # with the heading; checked before any row is read
        raise TableError(f"there are more than {most} rows")
    width = len(columns)
    units = [*units, *[""] * (width - len(units))]
    rows: list[tuple[float, ...]] = []
    heading: str | None = None
    heading_line: int | None = None
    named, named_by_blanks = 0, False  # the columns that the heading names

    def fix() -> str:
        if width == 1:
            return ONE
        return POINT if any(_TWO_MEANINGS.search(line) for _, line in lines) else FIX

    for index, (number, line) in enumerate(lines):
        separator = next((sign for sign in "\t;," if sign in line), None)
        if width == 1 and separator == ",":
            separator = None
        cells = [cell.strip() for cell in (
            [line] if separator is None and width == 1 else line.split(separator)
        )]
        while len(cells) > width and not cells[-1]:
            cells.pop()  # a separator at the end of the line
        if index == 0 and _is_heading(cells, width):
            heading, heading_line = ", ".join(cells) if separator else line, number
            named, named_by_blanks = len(cells), separator is None
            continue
        row = len(rows) + 1
        where = f"row {row}" if number == row else f"row {row} (line {number})"
        if separator == ",":
            together, apart = _DECIMAL_COMMA.search(line), re.search(r",\s", line)
            if together and apart:
                raise TableError(
                    f'{where} mixes two uses of the comma ("{together[0]}" and ", "). {fix()}'
                )
        known = 0 if named_by_blanks and separator is not None else named
        if len(cells) > max(known, width):
            if known > width:
                raise TableError(
                    f"{where} has {len(cells)} values, but the heading names {known} columns. "
                    f"{fix()} If your table has more columns, name them all in the heading line."
                )
            raise TableError(
                f"{where} has {len(cells)} values, {width} {'is' if width == 1 else 'are'} "
                f"expected ({', '.join(columns)}). {fix()} If your table has more columns, add a "
                "heading line that names them."
            )
        if len(cells) < width:
            raise TableError(
                f"{where} has {len(cells)} values; expected {width} ({', '.join(columns)})"
            )
        try:
            rows.append(
                (_one_value(cells[0], columns[0], units[0]),)
                if width == 1
                else tuple(_value(*of) for of in zip(cells, columns, units, strict=False))
            )
        except TableError as error:
            raise TableError(f"{where}, {error}") from error
    return TableText(rows, heading, heading_line)
