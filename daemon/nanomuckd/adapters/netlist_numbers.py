"""A number with a decimal comma in a person's circuit.

ngspice takes a comma for a space: "R1 in out 10,5k" is a resistor of 10 or 5k, without a word.
A circuit is never rewritten: the run does not begin, and the line is named. Only places where a
single number stands are looked at, so ``PULSE(0,1,1n)``, ``v(a,b)`` and ``{max(1,2)}`` stay free.
"""

from __future__ import annotations

import re
from collections.abc import Iterator

from nanomuckd.adapters.spice_deck import begins_with_part, statements
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.failures import Reason, sentence
from nanomuckd.number_text import NumberText, with_point

# "1,000,000" and "1.234,5" too: with_point has a sentence for them.
COMMA = re.compile(r"[+-]?[\d.]*\d,[\d.,]*\d(?:e[+-]?\d+)?[a-zµμΩ]*", re.I)
# "20k,5" is 20k for ngspice. What was meant is not known: 20.5k, or two numbers.
BEHIND_UNIT = re.compile(r"[+-]?\d[\d.]*[a-zµμΩ]+,[\d.,]*\d[a-zµμΩ]*", re.I)


def _values(line: str) -> Iterator[tuple[str, str]]:
    """The part and the text of every place in this line that holds one number."""
    words = re.sub(r"\s*=\s*", "=", line).split()
    part, kind = words[0], words[0][0].lower()
    if part.lower() == ".param":
        for word in words[1:]:
            name, _, value = word.partition("=")
            yield f"{part} {name}", value
    elif kind in "rcl":
        yield from ((part, word) for word in words[3:4])
        yield from ((part, word[2:]) for word in words[3:] if word.lower().startswith(f"{kind}="))
    elif kind in "vi":
        yield from ((part, word) for word in words[3:4])
        yield from ((part, word) for before, word in zip(words[3:], words[4:], strict=False)
                    if before.lower() == "dc")


def comma_problem(text: str) -> tuple[int, str, str, str] | None:
    """The first such number: its line, the part, the text of the number, and what to write."""
    titled = not begins_with_part(text)
    for number, line in statements(text):
        if number == 1 and titled and not line.startswith("."):
            continue
        for part, written in _values(line):
            if BEHIND_UNIT.fullmatch(written):
                return number, part, written, (f'"{written}" has a comma behind its unit. Write '
                                               "one number with a decimal point, such as 20.5k.")
            if not COMMA.fullmatch(written):
                continue
            try:
                said = f'"{written}" has a comma. Write {with_point(written)}.'
            except NumberText as error:
                said = str(error)
            return number, part, written, said
    return None


def refuse_comma(text: str, file: str, *, drawn: bool = False) -> None:
    """Stop the run before it begins. The netlist of a drawing (``drawn``) has line numbers that
    nobody sees, so there the part is named."""
    if found := comma_problem(text):
        number, part, _, said = found
        reason = Reason(f"Part {part}: {said}" if drawn else said, file, None if drawn else number)
        raise SimulationFailed(sentence(reason), reason)
