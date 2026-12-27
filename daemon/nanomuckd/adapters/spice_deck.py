"""The circuit of a SPICE run, made ready for ngspice.

A run gives the simulator a copy of the person's circuit, with the models of the process before it
and the commands of the analysis behind it. What has to hold for every such copy stands here.
"""

from __future__ import annotations

import os
import re
from collections.abc import Awaitable, Callable, Iterator
from pathlib import Path

from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.failures import Reason, sentence
from nanomuckd.models import ProjectInfo

# "Warning: 'r1 in out' is not a valid resistor instance line, ignored!": exit code 0 all the same.
LEFT_OUT = re.compile(r"Warning: '(.+)' is not a valid ([\w ]+?) instance line, ignored")
NEEDS = {
    "resistor": "A resistor needs a value, for example 1k.",
    "capacitor": "A capacitor needs a value, for example 10p.",
    "inductor": "An inductor needs a value, for example 1u.",
}
IS_TITLE = "If this line is the title, put a * in front of it."
PARAMETERS = re.compile(r"\s+(?:params:|\S+\s*=)", re.I)  # behind the pins of a .subckt line
REMARK = re.compile(r";|\$(?:\s|$)")  # ends a line; "$PDK_ROOT" does not
NODES_OF = {"m": 4, "e": 4, "g": 4, "s": 4, "t": 4, "q": 3, "j": 3, "z": 3}  # any other part: 2
GROUND = {"0", "gnd"}


def statements(text: str) -> Iterator[tuple[int, str]]:
    """Every line of the circuit with its number: continued lines (``+``) as one, without remarks
    and without the commands between .control and .endc."""
    number, joined, commands = 0, "", False
    for at, raw in enumerate(text.removeprefix("\ufeff").splitlines(), 1):
        line = REMARK.split(raw, maxsplit=1)[0].strip()
        if not line or line.startswith("*"):
            continue
        if line.startswith("+") and joined:
            joined += f" {line[1:].strip()}"
            continue
        if joined:
            yield number, joined
        word = line.split()[0].lower()
        commands = (commands or word == ".control") and word != ".endc"
        number, joined = at, "" if commands or word == ".endc" else line
    if joined:
        yield number, joined


def nodes(line: str) -> list[str]:
    """The nodes of a part, as they are written. A command (``.param``) has none."""
    words = PARAMETERS.split(line, maxsplit=1)[0].split()
    kind = words[0][0].lower()
    if not kind.isalpha():
        return []
    return words[1:-1 if kind == "x" else 1 + NODES_OF.get(kind, 2)]


def begins_with_part(text: str) -> bool:
    """Whether the first line is a part and not a title. ngspice always takes the first line of its
    file for the title, and behind the models of a process it reads a title as a part. The nodes
    tell: one is 0, or they stand in other lines too. One such word can be chance ("Resistor in
    series"); it is enough for a name with a digit (R1) and for a circuit with one pin."""
    lines = list(statements(text))
    if not lines or lines[0][0] != 1:
        return False
    first = lines[0][1]
    ours = [node.lower() for node in nodes(first)]
    known: set[str] = set()
    for _, line in lines[1:]:
        # With the names of the parts ("K1 L1 L2 0.9") and the nodes in a formula (v(out)).
        inside = " ".join(re.findall(r"\bv\(([^()]*)\)", line, re.I)).replace(",", " ")
        known.update(word.lower() for word in (line.split()[0], *nodes(line), *inside.split()))
    shared = known.intersection(ours)
    sure = re.search(r"\d", first.split()[0]) or (first[0] in "xX" and len(ours) == 1)
    return bool(GROUND.intersection(ours)) or len(shared) >= (1 if sure else 2)


def has_parts(text: str) -> bool:
    """Whether there is anything to simulate: a part, or a file that can bring some."""
    return any(not line.startswith(".") or line.lower().startswith((".inc", ".lib"))
               for _, line in statements(text))


def includes_from(project: ProjectInfo, source: Path, text: str, folder: Path) -> str:
    """The text with its included files named from ``folder``, where ngspice starts.

    A person names a file beside the circuit (``source``) or in the project folder; the simulator
    reads a copy that lies elsewhere. A name of the kit and one that no place knows stay as they
    are, and no line moves."""
    from nanomuckd.declared_files import IN_SPICE, existing  # it imports the adapters

    def named_from_folder(match: re.Match[str]) -> str:
        group = match.lastindex or 0
        name = match[group]
        place = None if name.startswith(("/", "~")) or "$" in name else existing(
            project, name, source.parent)
        if place is None:
            return match[0]
        path = Path(os.path.relpath(Path(project.root) / place, folder)).as_posix()
        command = match[0][:match.start(group) - match.start()].rstrip("\"'")
        return f'{command}"{path}"'

    return IN_SPICE.sub(named_from_folder, text)


def pins(text: str, cell: str) -> list[str] | None:
    """The pins of a circuit (``.subckt``) in their order, or None when it is not in the text."""
    for _, line in statements(text):
        words = PARAMETERS.split(line, maxsplit=1)[0].split()
        if words[0].lower() == ".subckt" and [cell.lower()] == [w.lower() for w in words[1:2]]:
            return words[2:]
    return None


def is_drawing(path: str) -> bool:
    """A sheet of Xschem in the place of a circuit file."""
    return path.lower().endswith(".sch")


def without_circuit(text: str, cell: str) -> str:
    """The netlist without the circuit ``cell`` (from its .subckt to its .ends). Xschem writes the
    drawn circuit under the test that uses it; a run after the layout brings the one from there."""
    kept: list[str] = []
    depth = 0
    for line in text.splitlines():
        words = line.lower().split()
        if words[:1] == [".subckt"] and (depth or words[1:2] == [cell.lower()]):
            depth += 1
        if not depth:
            kept.append(line)
        elif words[:1] == [".ends"]:
            depth -= 1
    return "\n".join(kept) + "\n"


def pins_like(wanted: list[str], text: str, cell: str) -> str:
    """The netlist with the pins of ``cell`` in the order ``wanted``. A bench connects them by
    position; inside the circuit they go by name, so only the .subckt line changes."""
    drawn = pins(text, cell)
    if drawn is None:
        raise SimulationFailed(f"The circuit read back from the drawing has no {cell}. "
                               "Run DRC + LVS again.")
    if [name.lower() for name in drawn] == [name.lower() for name in wanted]:
        return text
    if sorted(name.lower() for name in drawn) != sorted(name.lower() for name in wanted):
        ours, others = ([name for name in one if name.lower() not in {n.lower() for n in two}]
                        for one, two in ((drawn, wanted), (wanted, drawn)))
        reason = Reason("The drawing and the circuit have different pins: only in the drawing: "
                        f"{', '.join(ours) or 'none'}; only in the circuit: "
                        f"{', '.join(others) or 'none'}.", hint="Run DRC + LVS again.")
        raise SimulationFailed(sentence(reason), reason)
    spelled = {name.lower(): name for name in drawn}

    def in_order(match: re.Match[str]) -> str:
        line = re.sub(r"\n[ \t]*\+", " ", match[0])
        head = PARAMETERS.split(line, maxsplit=1)[0]
        return " ".join([*head.split()[:2], *(spelled[name.lower()] for name in wanted)]
                        ) + line[len(head):]

    return re.sub(rf"^[ \t]*\.subckt[ \t]+{re.escape(cell)}(?=\s|$)[^\n]*(?:\n[ \t]*\+[^\n]*)*",
                  in_order, text, count=1, flags=re.I | re.M)


def refuse_old_order(text: str, place: str, cell: str, drawn: list[str],
                     wanted: list[str]) -> None:
    """A bench that gives the pins in the order of the drawing, as its own names say. It was right
    until the circuit from the drawing got the order of the reference; now it would connect wrong
    pins and give a curve that means nothing. Two inputs swapped on purpose are no such bench."""
    for number, line in statements(text):
        head = PARAMETERS.split(line, maxsplit=1)[0]
        name, *given = head.split()
        if name[0].lower() != "x" or not given or given.pop().lower() != cell.lower():
            continue
        in_drawing, in_reference = (
            sum(node.lower() == pin.lower() for node, pin in zip(given, order, strict=False))
            for order in (drawn, wanted))
        if len(given) != len(drawn) or in_drawing < 2 or in_drawing <= in_reference:
            continue
        node_of = {pin.lower(): node for pin, node in zip(drawn, given, strict=True)}
        right = " ".join([name, *(node_of[pin.lower()] for pin in wanted), cell]) + line[len(head):]
        reason = Reason(f"the pins stand in the order of the drawing ({' '.join(drawn)}), but the "
                        f"order of the circuit counts ({' '.join(wanted)}).",
                        file=place, line=number, hint=f"Write this line instead: {right}")
        raise SimulationFailed(sentence(reason), reason)


def with_included(project: ProjectInfo, place: str) -> Iterator[tuple[str, str]]:
    """A SPICE file of the project and the project files that it includes, each with its text."""
    from nanomuckd.declared_files import IN_SPICE, existing  # it imports the adapters

    pending, seen = [place], set()
    while pending:
        place = pending.pop(0)
        if place in seen:
            continue
        seen.add(place)
        path = Path(project.root) / place
        text = path.read_text(encoding="utf-8", errors="replace")
        yield place, text
        pending += [file for match in IN_SPICE.finditer(text)
                    if (file := existing(project, match[match.lastindex or 0], path.parent))]


def _holds_only(text: str, cell: str) -> bool:
    depth = 0
    for _, line in statements(text):
        words = line.lower().split()
        if words[0] == ".subckt":
            if not depth and words[1:2] != [cell.lower()]:
                return False
            depth += 1
        elif words[0] == ".ends":
            depth -= 1
        elif not depth and words[0] != ".end":
            return False
    return True


def without_double(project: ProjectInfo, bench: Path, cell: str, reference: str | None,
                   ) -> tuple[str, str | None]:
    """The text of a bench without a second circuit ``cell``, and a note for the log. A run after
    the layout brings the one from the drawing, and ngspice takes the first of two without a word.
    The bench of the run before the layout includes the reference: that line is taken out."""
    from nanomuckd.declared_files import IN_SPICE, existing  # it imports the adapters

    text = bench.read_text(encoding="utf-8")
    file = bench.relative_to(project.root).as_posix()
    ours = Path(reference).as_posix().casefold() if reference else None
    notes: list[str] = []

    def twice(said: str, line: int) -> SimulationFailed:
        reason = Reason(f"{said} Take it out: this run uses the one from the drawing.", file, line)
        return SimulationFailed(sentence(reason), reason)

    for number, line in statements(text):
        if pins(line, cell) is not None:
            raise twice(f"A circuit {cell} stands here.", number)

    def checked(match: re.Match[str]) -> str:
        place = existing(project, match[match.lastindex or 0], bench.parent)
        for part, content in with_included(project, place) if place else ():
            if pins(content, cell) is None:
                continue
            if part != place or part.casefold() != ours:
                line = text.count("\n", 0, match.start()) + 1
                raise twice(f"{part} brings a circuit {cell}.", line)
            if _holds_only(content, cell):
                notes.append(f"{part} is left out: this run uses the {cell} from the drawing")
                return "* (the circuit from the drawing is used here)"
            notes.append(f"{part} also has {cell}: ngspice uses the one from the drawing")
        return match[0]

    text = IN_SPICE.sub(checked, text)
    return text, "; ".join(dict.fromkeys(notes)) or None


class IgnoredParts:
    """Forward what ngspice says to the job log, and keep the parts that it left out: it goes on
    without them, and its result belongs to another circuit. ``said`` is the begin of its log: the
    reason of a stopped run stands there."""

    def __init__(self, on_log: Callable[[str], Awaitable[None]]) -> None:
        self._on_log = on_log
        self.found: dict[tuple[str, str], None] = {}
        self.said: list[str] = []

    async def __call__(self, line: str) -> None:
        if len(self.said) < 20_000:
            self.said.append(line)
        for row in line.splitlines():
            if match := LEFT_OUT.search(row):
                self.found[match[1], match[2]] = None
        await self._on_log(line)

    def reason(self, text: str | None, file: str, whole: str = "") -> Reason | None:
        """The first of them, with its line in the person's circuit. ``text`` is None for a drawing,
        which has no lines. ``whole``: the text with its included files."""
        titled = not begins_with_part(whole or text or "")
        lines = {" ".join(line.lower().split()): (number, line)
                 for number, line in statements(text or "")}
        for said, kind in self.found:
            number, line = lines.get(" ".join(said.lower().split()), (None, said))
            part = line.split()[0]
            if number == 1 and titled:
                continue
            if number is None:
                part = part.upper()  # ngspice writes everything in small letters
            hint = NEEDS.get(kind, "Compare its line with the other parts: a node, a value or a "
                                   "model is missing.")
            return Reason(f"{part} was left out by the simulator: {' '.join(line.split())}. "
                          "The result belongs to another circuit.",
                          file if number or text is None else None, number,
                          f"{hint} {IS_TITLE}" if number == 1 else hint)
        return None
