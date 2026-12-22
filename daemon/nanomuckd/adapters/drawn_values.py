"""Values that Xschem leaves in a netlist in words that ngspice does not know."""
from __future__ import annotations

import re

_EXPR = re.compile(r"\bexpr\(\s*('[^']*')\s*\)")


def plain_values(text: str) -> tuple[str, int]:
    """The netlist that Xschem wrote, and how many values were changed in it.

    The transistor symbols of SKY130 say ``ad="expr('int((@nf + 1)/2) * @W / @nf * 0.29')"``.
    Xschem puts the numbers in and leaves the word ``expr``, at which ngspice stops with "Undefined
    parameter [expr]"; a formula in quotes it works out itself. A symbol placed without these
    fields keeps ``@nf`` and ``@W`` too: they are the values ``nf=`` and ``W=`` of the same part."""
    changed = 0

    def plain(match: re.Match[str]) -> str:
        nonlocal changed
        changed += 1
        return re.sub(r"@(?=[A-Za-z_])", "", match[1])

    return _EXPR.sub(plain, text), changed
