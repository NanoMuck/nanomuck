"""What to say about a circuit that can be simulated, but not as the person thinks.

Only what can be read for certain is judged. A hint stops no run; two temperatures do.
"""

from __future__ import annotations

import re
from collections.abc import Iterable

from nanomuckd.adapters.spice_deck import GROUND, begins_with_part, nodes, statements
from nanomuckd.adapters.spice_reason import OPEN_NODE, _Circuit, node_words
from nanomuckd.adapters.spice_times import UNKNOWN, WAVE
from nanomuckd.adapters.spice_times import _value as spice_value
from nanomuckd.adapters.verilator import failed
from nanomuckd.failures import Reason

OWN_TEMPERATURE = re.compile(r"\.temp\s+(\S+)|\.opt(?:ions?)?\b.*?\btemp\s*=\s*(\S+)", re.I)

# The transistors for a high voltage, that voltage, and the ones of the same process below it.
HIGH_VOLTAGE = (
    (re.compile(r"sky130_fd_pr__([np])fet_g5v0d10v5\S*", re.I), 5.0,
     "sky130_fd_pr__{}fet_01v8", 1.8),
    (re.compile(r"([np])fet_06v0(?!_nvt)\S*", re.I), 6.0, "{}fet_03v3", 3.3),  # nvt: on at 0 V
    (re.compile(r"sg13_hv_([np])mos", re.I), 3.3, "sg13_lv_{}mos", 1.2),
)
# Such a part can make a voltage that no source shows: a formula, a current through a resistor, a
# coil that is switched. And a file can bring sources.
UNSEEN = (".inc", ".lib", *"abefghil")
NODES_NAMED = 3


def _highest(line: str) -> float | None:
    """The highest voltage that a source gives above ground. None: its line says something that is
    not read here, or it stands below ground or on another source, so that the two add up."""
    said = UNKNOWN.sub(" ? ", " ".join(line.split()[3:])).lower().replace('"', " ")
    said = re.sub(r"\bac\s+[-+.\de]+\w*(?:\s+[-+.\de]+\w*)?", " ", said)
    levels: list[float | None] = []
    if wave := WAVE.search(said):
        first, second, *_ = [*(spice_value(one) for one in re.split(r"[\s,]+", wave[2].strip())),
                             None, None]
        both = first is not None and second is not None
        levels = [None] if not both else (
            [first, second] if wave[1] == "pulse" else [first + abs(second)])
        said = said.replace(wave[0], " ")
    levels += [spice_value(word) for word in re.sub(r"[()]|\bdc\b", " ", said).split()]
    if None in levels or min(levels, default=0.0) < 0:
        return None
    grounded = nodes(line)[1].lower() in GROUND
    return max(levels, default=0.0) if grounded or not any(levels) else None


def low_supply(text: str) -> str | None:
    """A transistor for 5 V in a circuit whose highest source gives 1.8 V. It works there badly or
    not at all, and a person looks for the mistake in the circuit."""
    titled = not begins_with_part(text)
    lines = [line for number, line in statements(text)
             if number > 1 or not titled or line.startswith(".")]
    if any(line.lower().startswith(UNSEEN) for line in lines):
        return None
    given = [_highest(line) for line in lines if line[0] in "vV" and len(nodes(line)) == 2]
    if not given or None in given or not (supply := max(given)) > 0:
        return None
    for line in lines:
        if line[0] not in "xXmM":
            continue
        for names, volts, other, its_volts in HIGH_VOLTAGE:
            found = next(filter(None, map(names.fullmatch, line.split())), None)
            if not found or supply >= volts / 2:
                continue
            # Capacitors that are switched can go higher too, and nobody sees that here.
            advice = (f"If no point of the circuit goes higher, take "
                      f"{other.format(found[1].lower())} for {its_volts:g} V, or raise the supply."
                      if supply <= its_volts * 1.1 else "Raise the supply.")
            return (f"{line.split()[0]} is a {volts:g} V transistor ({found[0]}), but no source of "
                    f"this circuit gives more than {supply:g} V. With so little it switches on "
                    f"late or not at all. {advice}")
    return None


def open_nodes(log: Iterable[str], text: str, header_lines: int = 0) -> list[str]:
    """One hint for each node that ngspice warned of, in a run that ended well: often it finds some
    voltage for a node that nothing holds, and only its log says so. ``text`` begins in ngspice's
    file behind ``header_lines`` lines."""
    ways: dict[str, str] = {}
    for row in (row for entry in log for row in entry.splitlines()):
        if match := OPEN_NODE.search(row):
            way = re.sub(r"^v\((.+)\)$", r"\1", match[1], flags=re.I)
            if "#" not in way:  # a current, or a point inside a part
                ways.setdefault(way.lower(), way)
    circuit = _Circuit(text, header_lines)
    hints = []
    for way in list(ways.values())[:NODES_NAMED]:
        shown, name, parts, _ = node_words(way, circuit)
        hints.append(f"The simulator found nothing that holds the voltage of the node {shown}"
                     f"{f' (it is at {parts})' if parts else ''}, so its curve and what depends on "
                     "it can be wrong. Connect it. If it is open on purpose, put a large resistor "
                     f"from {name} to 0 (ground), for example 1G.")
    return hints


def refuse_other_temperature(files: Iterable[tuple[str, str]], wanted: float, *,
                             drawn: bool = False, given: str = "") -> None:
    """Stop the run when the circuit sets another temperature than the analysis settings: nobody
    could tell for which one the curves are. ``given``: who else sets one, with its verb."""
    for file, text in files:
        for number, line in statements(text):
            if not (found := OWN_TEMPERATURE.match(line)):
                continue
            own = found[1] or found[2]
            if spice_value(own) != wanted:
                raise failed("", Reason(
                    f"The circuit has a temperature of its own, {own}, and "
                    f"{given or 'the analysis settings have'} {wanted:g} °C.",
                    file, None if drawn else number,
                    f"Take {'its line' if drawn else 'this line'} out for this test." if given else
                    f"Keep one of them: take {'its line' if drawn else 'this line'} out, or empty "
                    "Temperature in Analysis settings.", None if given else "settings.analog"))
