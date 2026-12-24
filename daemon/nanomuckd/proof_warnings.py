"""Which warnings of Yosys are harmless for a proof. All others are not.

A proof says "Proven" only when everything that the tool said about the design is of a kind that is
known here: Yosys does the same as a simulation then, or it lets the solver choose freely, which is
stricter. With any other warning the best answer is "Not checked", with this warning in it. The
texts are those of Yosys 0.62; when a new version says one in other words, it counts as unknown.
"""

from __future__ import annotations

import re
from collections.abc import Iterable

from nanomuckd.failures import Reason
from nanomuckd.proof_reason import UNCHECKED

PRINTS = "|".join(("display", "write", "strobe", "monitor", "monitoron", "monitoroff", "time",
                   "dumpfile", "dumpvars", "dumpon", "dumpoff", "dumpall", "dumpflush",
                   "dumplimit", "timeformat", "info", "warning"))
HARMLESS = {rf"(?:{text})\s*": why for text, why in {
    r"found logic loop in module .*":
        "what comes out of gates in a circle is unknown, and an unknown value hides no rule "
        "(formal.UNKNOWN_COUNTS)",
    r"Wire .+ is used but has no driver\.":
        "nobody sets it, so the solver may choose any value",
    r"Range select(?: \[.*\])? out of bounds on signal .*: Setting (?:all \d+ )?result bits? to "
    r"undef\.":
        "a place outside a signal has any value",
    r"Range \[.*\] select out of bounds on signal .*: Setting \d+ [ML]SB bits to undef\.":
        "a place outside a signal has any value",
    r"Yosys has only limited support for tri-state logic at the moment\.":
        "a wire that nobody drives has any value, and two drivers are refused "
        "(proof_design.set_twice)",
    r"Replacing memory .+ with list of registers\..*":
        "the same words, only stored in another way; an address that goes past the last word is a "
        "doubt of its own (proof_blocks.past_the_end)",
    r"Identifier `(?!\\?\$)[^'.]*' is implicitly declared\.":
        "a wire of one bit, also in a simulation; when nobody sets it, it has any value. With a "
        "point in its name it is a signal of another module, and then this is not the signal",
    r"Resizing cell port .+ from \d+ bits to \d+ bits\.":
        "a connection of another width is cut or filled with 0, also in a simulation",
    r"Literal has a width of \d+ bit, but value requires \d+ bit\.":
        "a number that is too long loses its upper bits, also in a simulation",
    r"Complex async reset for dff `.*'\.":
        "the cell that Yosys makes there is a doubt of its own, with its place "
        "(proof_cells.strange)",
    r"Async reset value `.*' is not constant!":
        "the cell that Yosys makes there is a doubt of its own, with its place "
        "(proof_cells.strange)",
    rf"Ignoring call to system task \\?\$(?:{PRINTS})\.":
        "it only prints",
}.items()}
# Words for a warning that says something a beginner can change.
PLAIN = {
    r"Identifier `\\?(?P<name>\$[^']*)' is implicitly declared\.":
        "the tool does not know {name}. Take this line out of the design",
    r"Identifier `\\?(?P<name>[^'$][^']*\.[^']*)' is implicitly declared\.":
        "this line reads {name} inside another module, and the tool cannot look in there. Bring "
        "the signal out of that module through a port",
    r"Widening signal (?P<name>\S+) .*":
        "a line reads {name} inside another module, and the tool took only a part of it. Bring "
        "the signal out of that module through a port",
    r"Ignoring call to system task \\?(?P<name>\S+)\.":
        "the tool leaves out {name}, but a simulation does not. Take this line out of the design",
}
WARNING = re.compile(r"^(?:(?P<file>.+?):(?P<line>\d+): )?(?:Warning: |WARNING: )(?P<said>.+)$")
REPLACED = re.compile(r"Warning: Replacing memory \\?(\S+) with list of registers")
# The tool can also leave something out without the word "Warning".
LEFT_OUT = re.compile(r"^\s*(?:(?P<file>.+?):(?P<line>\d+): )?(?P<said>(?:Ignoring|Skipping) .+)$")


def made_of_registers(lines: Iterable[str]) -> set[str]:
    """The memories that Yosys has replaced while it read the text."""
    return {match[1] for line in lines if (match := REPLACED.search(line))}


def unknown(lines: Iterable[str]) -> list[Reason]:
    """A reason for each warning that is not known to be harmless, each one once."""
    found: dict[str, Reason] = {}
    for line in lines:
        match = WARNING.match(line) or LEFT_OUT.match(line)
        if match is None or any(re.fullmatch(text, match["said"]) for text in HARMLESS):
            continue
        said, where = match["said"].strip(), int(match["line"] or 0) or None
        plain = next((words.format(**{"name": "", **hit.groupdict()})
                      for text, words in PLAIN.items() if (hit := re.fullmatch(text, said))), None)
        found.setdefault(said, Reason(
            f"Not checked, because {plain}." if plain else
            f'Not checked, because the tool gave a warning: "{said.rstrip(".")}".', match["file"],
            where,
            category=UNCHECKED, hint=None if plain else
            "A proof counts only when every warning is known to be harmless, and this one is not. "
            "Change what it names, then run the check again."))
    return list(found.values())
