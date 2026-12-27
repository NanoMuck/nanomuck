"""Values that Xschem leaves in a netlist in words that ngspice does not know."""
from __future__ import annotations

import re

_EXPR = re.compile(r"\bexpr\(\s*('[^']*')\s*\)")

# The same for a tool that writes and reads its netlists itself (CACE). ngspice runs the line from
# its start-up file before it reads the circuit. It cannot name a folder with a space in it, so the
# script comes in an environment variable. It runs in the folder of the circuit and changes only
# files that Xschem wrote: the circuit and what it includes.
PLAIN_LINE = "shell printenv NANOMUCK_PLAIN_VALUES | sh"
PLAIN_SCRIPT = r"""# Cases that run at the same time share the netlist of the drawing: one after the other.
lock="${TMPDIR:-/tmp}/nanomuck-plain-values.lock"
if command -v flock >/dev/null && (: >>"$lock") 2>/dev/null; then exec 9>>"$lock"; flock -w 60 9; fi
for circuit in *.spice; do
  { printf '%s\n' "$circuit"
    sed -nE 's/^[[:space:]]*\.inc(lude)?[[:space:]]+"?([^"]*[^"[:space:]])"?[[:space:]]*$/\2/pI' "$circuit"
  }
done | sort -u | while IFS= read -r file; do
  head -n 1 "$file" 2>/dev/null | grep -q '^\*\* sch_path:' && grep -q 'expr(' "$file" || continue
  for again in 1 2 3; do  # another program may hold the file for a moment
    sed -i -E ":a
s/\bexpr\(([[:space:]]*'[^'@]*)@([A-Za-z_][^']*')/expr(\1\2/
ta
s/\bexpr\([[:space:]]*('[^']*')[[:space:]]*\)/\1/g" "$file" && break
    sleep 1
  done
done
"""  # noqa: E501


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
