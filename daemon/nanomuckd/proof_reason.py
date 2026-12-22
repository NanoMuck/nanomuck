"""Why a proof with Yosys did not succeed, in a sentence with its place.

A rule that is broken, a proof without an answer and a script that the tool could not read are three
different things for the person who wrote the rule. Only the words are made here: whether a check
has passed is decided from the tool's own lines in ``adapters/digital.py``.
"""

from __future__ import annotations

import re
from collections.abc import Collection

from nanomuckd import counterexample
from nanomuckd.failures import Reason

SETTINGS = "settings.digitalVerification"
# "src/a.sv:3: ERROR: syntax error"; the words can also stand behind a half line of a table, because
# they come from another output of the tool.
ERROR = re.compile(r"^(?P<before>.*?)(?::(?P<line>\d{1,9}): )?ERROR: (?P<said>.+)$")
PLACE = re.compile(r"(?P<file>[^\s:$]+\.s?vh?):(?P<line>\d{1,9})\b")
NO_RULE = "selection contains 0 elements"
MESSAGE_CHARS = 400


def tool_error(lines: Collection[str], names: Collection[str]) -> Reason | None:
    """What stopped Yosys, with the file and line when it names one."""
    match = next((match for line in lines if (match := ERROR.match(line))), None)
    if match is None:
        return None
    said = match["said"].strip()[:MESSAGE_CHARS]
    if match["line"]:
        # A name with a space is one of the files of the run; else the last word is the name.
        file = next((name for name in sorted(names, key=len, reverse=True)
                     if match["before"].endswith(name)), (match["before"].split() or [""])[-1])
        return Reason(f"The tool stopped: {said}", file or None, int(match["line"]))
    if place := PLACE.search(said):
        return Reason(f"The tool stopped: {said}", place["file"], int(place["line"]))
    return Reason(f"The tool stopped: {said}")


def of_equivalence(lines: Collection[str], names: Collection[str]) -> Reason | None:
    if match := re.search(r"Found (\d+) unproven \$equiv", "\n".join(lines)):
        count = int(match[1])
        return Reason(
            f"Not proven equal: {count} compared signal{'s' if count > 1 else ''} can differ or "
            "could not be decided. The lines with 'Unproven' in the log name them.")
    return tool_error(lines, names)


def of_formal(lines: Collection[str], names: Collection[str], *, top: str, depth: int,
              induction: bool, dump: str, wave: str) -> Reason | None:
    """``dump`` and ``wave`` are what the run wrote about its rules and its counterexample."""
    log = re.sub(r"ERROR: .*\n?", "", "\n".join(lines))
    stopped = tool_error(lines, names)
    if re.search(r"SAT proof finished - model found: FAIL!|model found for base case: FAIL!", log):
        return _broken(counterexample.rules(dump), wave)
    if "SAT solver: TIMEOUT!" in log:
        return Reason("Not decided within 60 seconds. Use a smaller depth.", action=SETTINGS)
    if stopped and "proof did fail" in stopped.message:
        if not induction:
            return _broken(counterexample.rules(dump), wave)
        return Reason(
            f"Not proven: induction over {depth} step{'s' if depth > 1 else ''} is not enough, and "
            "no broken case was found. Use a larger depth, or add a rule about the registers.",
            action=SETTINGS)
    if stopped and NO_RULE in stopped.message:
        return Reason(f"{top} has no rule, so nothing was checked. Write one with assert.",
                      action=SETTINGS)
    if stopped:
        return stopped
    if "SAT solving finished - no model found" in log:
        return Reason("The assumptions exclude every case, so nothing was checked. "
                      "Make the assume lines weaker.")
    return None


def _broken(found: list[counterexample.Rule], wave: str) -> Reason:
    look = "Open the counterexample."
    hits = counterexample.broken(found, wave) or (found if len(found) == 1 else [])
    if hits:
        first = hits[0]
        rule = f"The rule {first.name}" if first.name else "This rule"
        others = ", ".join(counterexample.places(hits, first.file)[1:])
        more = f" Also broken: {others}." if others else ""
        return Reason(f"{rule} is broken.{more} {look}", first.file, first.line)
    if found:
        one_of = ", ".join(counterexample.places(found, found[0].file))
        return Reason(f"One of these rules is broken: {one_of}. {look}", found[0].file)
    return Reason(f"A rule is broken. {look}")
