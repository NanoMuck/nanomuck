"""Why ngspice could not simulate a circuit, from its log or from the circuit itself.

ngspice says the reason early, in the middle of other lines, and ends with "fatal error in ngspice".
Its line numbers count in the copy that it was given (adapters/spice_deck.py): the models of the
process stand before the person's circuit, and a number can also mean an included file. So a number
counts only when the line that it names holds the part that ngspice speaks of.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from pathlib import PurePosixPath

from nanomuckd import pdks
from nanomuckd.adapters.spice_deck import (
    GROUND,
    IS_TITLE,
    PARAMETERS,
    begins_with_part,
    has_parts,
    nodes,
    statements,
)
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.failures import Reason, sentence

QUOTE_CHARS = 120
SIGNALS_NAMED = 12
# How ngspice ends, whatever the reason was.
ENDINGS = re.compile(r"fatal error in ngspice|^run simulation\(s\) aborted|^Simulation interrupted",
                     re.I)
ON_LINE = re.compile(r"^Error on line (\d{1,9}) or its substitute", re.I)
LINE_NUMBER = re.compile(r"^(?:Netlist|Original) line no\.?:? ?(\d{1,9})", re.I)
PARAMETER = re.compile(r"Undefined parameter \[(.+?)\]", re.I)
COMMAND = re.compile(r"unimplemented (?:dot|control) (?:command|card)\W*(\.\w+)", re.I)
CIRCUIT = re.compile(r"unknown subckt: (.+)", re.I)
SIGNAL = re.compile(r"no such vector (\S+)", re.I)
MISSING_FILE = re.compile(r"Could not find (?:include|library) file (.+)", re.I)
STOPPED = re.compile(r"^doAnalyses: *(.+)", re.I)
NOTHING = re.compile(r"KLU Matrix is empty", re.I)
NO_SIZE = re.compile(r"could not find a valid modelname", re.I)
ANY_ERROR = re.compile(r"\berror\b|PPerror", re.I)
# How the names of a kit's parts begin, how its name in NanoMuck begins, and what people call it.
PROCESSES = (
    (re.compile(r"sky130_", re.I), "sky130", "SKY130"),
    (re.compile(r"gf180mcu|[np]fet_\d\dv\d", re.I), "gf180mcu", "GF180MCU"),
    (re.compile(r"sg13", re.I), "ihp-sg13", "IHP SG13G2"),
)
TRANSISTOR = re.compile(r"[np]fet|[np]mos|npn|pnp", re.I)
# How the sizes of a transistor are written, by the begin of the process: only sizes that its
# models cover are found, and these two processes count differently.
SIZES = {
    "sky130": "SKY130 takes micrometres and no unit, for example w=1 l=0.15. Its 1.8 V transistors "
              "begin at w=0.42 and l=0.15.",
    "gf180mcu": "GF180MCU needs the unit u for micrometres, for example w=1u l=0.28u. Its 3.3 V "
                "transistors begin at w=0.22u and l=0.28u.",
}


class _Circuit:
    """The person's text, and which of its lines a message means."""

    def __init__(self, text: str, header_lines: int) -> None:
        # Without models before it, the first line is the title for ngspice, whatever it says.
        part = header_lines > 0 and begins_with_part(text)
        self.lines = [(number, line) for number, line in statements(text)
                      if number > 1 or part or line.startswith(".")]
        self.first, self.length = header_lines, text.count("\n") + 1

    def at(self, printed: int | None) -> tuple[int, str] | None:
        number = (printed or 0) - self.first
        if not 1 <= number <= self.length:
            return None
        return next((item for item in reversed(self.lines) if item[0] <= number), None)

    def same(self, line: str) -> tuple[int, str] | None:
        words = line.lower().split()
        return next((item for item in self.lines if item[1].lower().split() == words), None)

    def place(self, word: str, printed: int | None = None, part: str = "",
              ) -> tuple[int, str] | None:
        """The line with this word: the one that ngspice names, else the first (of this part)."""
        holds = re.compile(rf"(?<![\w.]){re.escape(word)}(?!\w)", re.I)
        named = self.at(printed)
        if named and holds.search(named[1]):
            return named
        found = [item for item in self.lines if holds.search(item[1])]
        return next((item for item in found if _first(item[1]) == part.lower()),
                    found[0] if found else None)

    def signals(self) -> tuple[list[str], list[str]]:
        """The nodes outside every .subckt and the voltage sources there, in their order."""
        found: dict[str, None] = {}
        sources, depth = [], 0
        for _, line in self.lines:
            name = line.split()[0]
            depth += {".subckt": 1, ".ends": -1}.get(name.lower(), 0)
            if depth:
                continue
            if name[0] in "vV":
                sources.append(name)
            found.update(dict.fromkeys(node for node in nodes(line) if node.lower() not in GROUND))
        return list(found), sources


def _first(line: str) -> str:
    return line.split()[0].lower() if line.split() else ""


def _quoted(line: str) -> str:
    line = " ".join(line.split())
    return line if len(line) <= QUOTE_CHARS else line[:QUOTE_CHARS - 1] + "\u2026"


def _unknown_circuit(said: str, circuit: _Circuit, file: str, pdk: str | None,
                     settings: str) -> Reason:
    words = PARAMETERS.split(said, maxsplit=1)[0].split()
    part, name = words[0], words[-1]
    place = circuit.place(name, part=part)
    at = (file, place[0]) if place else (None, None)
    kit = next((item for item in PROCESSES if item[0].match(name)), None)
    if kit and not (pdk or "").startswith(kit[1]):
        ours = next((title for _, begins, title in PROCESSES if (pdk or "").startswith(begins)),
                    None) or (profile.title if pdk and (profile := pdks.node(pdk)) else pdk)
        return Reason(f"This {'transistor' if TRANSISTOR.search(name) else 'part'} belongs to "
                      f"{kit[2]}, " + (f"the project is set to {ours}." if ours
                                       else "and the project has no process."), *at,
                      hint=f"Choose the process {kit[2]}, or take a part of the process that is "
                           "set.", action=settings)
    return Reason(f"There is no model or circuit {name}: {_quoted(place[1] if place else said)}",
                  *at, hint="Check the name, or include the file that holds it.")


def _no_such_size(echo: str, circuit: _Circuit, file: str, pdk: str | None) -> Reason | None:
    """The kit has the transistor, but not in this size. None when no part of a kit is meant.

    ngspice names the way to it, ``m.x1.xm1.msky130_...``, and a line of the kit's own file."""
    way = _first(echo).split(".")
    part = next((name for name in reversed(way[1:-1]) if name.startswith("x")), None)
    place = part and next((item for item in circuit.lines if _first(item[1]) == part), None)
    if not place:
        return None
    number, line = place
    sizes = re.findall(r"(?<![\w.])([wl]\s*=\s*\S+)", line, re.I)
    kit = next((begins for begins in SIZES if (pdk or "").startswith(begins)), None)
    size = " ".join(re.sub(r"\s", "", one) for one in sizes)
    return Reason(f"{line.split()[0]}: the process has no transistor of this size"
                  f"{f', {size}' if size else ''}.", file, number,
                  SIZES[kit] if kit else "Check w and l, and their units.")


def _signal(vector: str) -> tuple[str, str]:
    """What a name of ngspice means: "v1#branch" is i(v1), "out" and "v(out)" are v(out)."""
    wrapped = re.fullmatch(r"([vi])\((.+)\)", vector, re.I)
    kind, name = (wrapped[1].lower(), wrapped[2]) if wrapped else ("v", vector)
    return ("i", name[:-7]) if name.lower().endswith("#branch") else (kind, name)


def _unknown_signal(vector: str, circuit: _Circuit, settings: str) -> Reason | None:
    """None when the circuit has it: then the run stopped before there was a curve."""
    kind, name = _signal(vector)
    there = circuit.signals()[kind == "i"]
    if name.lower() in {item.lower() for item in there}:
        return None
    title = "Currents" if kind == "i" else "Signals"
    listed = ", ".join(f"{kind}({item})" for item in there[:SIGNALS_NAMED])
    return Reason(f"There is no signal {kind}({name}).", action=settings,
                  hint=f"{title} of this circuit: {listed}." if listed else None)


def spice_reason(lines: Iterable[str], source_text: str, source_path: str, header_lines: int,
                 pdk: str | None, *, settings: str = "settings.analog") -> Reason | None:
    """The first line of the log that says something, as a sentence with the line of the circuit.

    ``source_text`` begins in ngspice's file behind ``header_lines`` lines. ``settings``: where the
    process and the signals of this run are chosen."""
    circuit = _Circuit(source_text, header_lines)
    rows = [row.strip() for entry in lines for row in entry.splitlines()
            if row.strip() and not row.startswith("Note:") and not ENDINGS.search(row)]

    def located(message: str, place: tuple[int, str] | None, hint: str | None = None) -> Reason:
        return Reason(message, source_path if place else None, place[0] if place else None, hint)

    without_curve: str | None = None
    for index, row in enumerate(rows):
        after = rows[index + 1:index + 3]
        if match := ON_LINE.match(row):
            number = int(match[1])
            place = circuit.at(number)
            # Some versions repeat the line of the circuit before they say what is wrong with it.
            echo = after[0] if len(after) > 1 and not COMMAND.search(after[0]) else ""
            if echo and (place is None or _first(place[1]) != _first(echo)):
                place = circuit.same(echo)
            said = (after[1] if echo else after[0] if after else row).rstrip(":")
            if NO_SIZE.search(said) and echo and (
                    size := _no_such_size(echo, circuit, source_path, pdk)):
                return size
            if command := COMMAND.search(said):
                return _unknown_command(command[1], circuit, number, located)
            quote = place[1] if place else echo
            return located(f"{said}: {_quoted(quote)}" if quote else said, place)
        if match := PARAMETER.search(row):
            beside = [LINE_NUMBER.match(other) for other in (*rows[max(0, index - 1):index],
                                                             *after[:1])]
            number = next((int(found[1]) for found in beside if found), None)
            place = circuit.place(match[1], number)
            message = f"The parameter {match[1]} is not defined"
            return located(f"{message}: {_quoted(place[1])}" if place else f"{message}.", place)
        if (match := LINE_NUMBER.match(row)) and after and not PARAMETER.search(after[0]):
            if after[0].lower().startswith("warning"):
                continue
            place = circuit.at(int(match[1]))
            said = after[0].rstrip(":")
            return located(f"{said}: {_quoted(place[1])}" if place else said, place)
        if match := COMMAND.search(row):
            return _unknown_command(match[1], circuit, None, located)
        if match := CIRCUIT.search(row):
            return _unknown_circuit(match[1], circuit, source_path, pdk, settings)
        if match := MISSING_FILE.search(row):
            name = match[1].strip(" \"'")
            return located(f"The file {name} was not found.", circuit.place(name),
                           "A file is looked for beside the circuit and in the project folder.")
        if match := STOPPED.match(row):
            return Reason(f"The simulator found no solution: {' '.join(match[1].split())}")
        if NOTHING.search(row):
            return Reason("No part of the circuit reached the simulator.", source_path)
        if match := SIGNAL.search(row):
            if unknown := _unknown_signal(match[1], circuit, settings):
                return unknown
            without_curve = without_curve or match[1]
        elif ANY_ERROR.search(row) and not row.lower().startswith("warning"):
            said = re.sub(r"^error: *", "", row, flags=re.I)
            if after and re.search(r"(?::|\bline)$", said):
                said = f"{said.rstrip(':')}: {_quoted(after[0])}"
            return Reason(said)
    if not without_curve:
        return None
    kind, name = _signal(without_curve)
    return Reason(f"The run gave no curve for {kind}({name}).")


def _unknown_command(command: str, circuit: _Circuit, number: int | None, located) -> Reason:
    sweep = (" Analysis settings can sweep a source, and Statistical variation in Project settings "
             "varies a value." if command.lower() == ".step" else "")
    return located(f"ngspice does not know the command {command}.",
                   circuit.place(command, number), f"Take the line out.{sweep}")


def _ends_the_run(text: str) -> int | None:
    """The line in a .control part of the circuit that always ends ngspice."""
    commands, depth = False, 0
    for number, line in enumerate(text.splitlines(), 1):
        word = _first(line)
        if word in {".control", ".endc"}:
            commands, depth = word == ".control", 0
        elif commands and word in {"if", "while", "dowhile", "repeat", "foreach"}:
            depth += 1
        elif commands and word == "end":
            depth -= 1
        elif commands and not depth and word in {"quit", "exit"}:
            return number
    return None


def _no_ground(text: str) -> bool:
    """Whether no part touches 0 V. ngspice then calls the run good, with a curve of noise. An
    included file can hold the ground, so a circuit with one is left alone, and so is a file that
    only describes blocks."""
    lines = [line for _, line in statements(text)]
    if any(line.lower().startswith((".inc", ".lib")) for line in lines):
        return False
    used, top, depth = set(), set(), 0
    for line in lines:
        word = line.split()[0].lower()
        depth += (word == ".subckt") - (word == ".ends")
        here = {node.lower() for node in nodes(line)}
        used |= here
        if not depth:
            top |= here
    return bool(top) and not used & GROUND


def drawing_reason(lines: Iterable[str], file: str) -> Reason | None:
    """Why Xschem could not read a drawing. The cause comes after what follows from it: a wire with
    the names in and vin is first "undriven node: vin", and only then "Net shorted: in - vin"."""
    for line in lines:
        if found := re.search(r"Net shorted: (\S+) - (\S+)", line):
            return Reason(f"One wire has two names: {found[1]} and {found[2]}.", file,
                          hint="Remove one of the two labels, or part the wire between them.")
    return None


# Symbols of Xschem that write no part and no name into a circuit: without them it is the same.
ONLY_DRAWN = {"title", "title-2", "title-3", "launcher", "noconn", "lab_show", "ngspice_probe",
              "ngspice_get_value", "ngspice_get_expr", "device_param_probe"}


def lost_symbols(lines: Iterable[str], file: str, pdk: str | None) -> Reason | None:
    """The symbols of a drawing that Xschem did not find. It leaves them out and ends as if all was
    well: the netlist is empty, or it is another circuit."""
    names = [found[1] for line in lines
             if (found := re.search(r"Symbol not found: (.+\S)", line))]
    names = [name for name in dict.fromkeys(names)
             if PurePosixPath(name).stem.lower() not in ONLY_DRAWN]
    if not names:
        return None
    if len(names) == 1:
        what = f"the symbol {names[0]} in {file}. What it stands for is"
    else:
        shown, more = names[:5], len(names) - 5
        last = f"{more} more" if more > 0 else shown.pop()
        what = (f"{len(names)} symbols of {file}: {', '.join(shown)} and {last}. "
                "What they stand for is")
    if not pdk and all(name.startswith("devices/") for name in names):
        hint = ("Without a process, Xschem finds its own parts by the short name. Write "
                f"{PurePosixPath(names[0]).name} and not {names[0]} in the source of the drawing.")
    else:
        hint = "Put the symbol file into the project folder, or take another part."
        if not pdk:
            hint += (" A part of a process is only found when Project settings, Analog "
                     "simulation, name that process.")
    return Reason(f"Xschem did not find {what} missing in the circuit.", file, hint=hint)


def refuse_unusable(text: str, file: str, *, drawn: bool = False, titled: str = "") -> None:
    """Stop the run before it begins when the text can never give a curve, or that of another
    circuit. ``titled``: the text with its included files, when ngspice takes the first line for
    the title."""
    reason = None
    if re.search(r"^\s*module\s+\w", text, re.M) and re.search(r"^\s*endmodule\b", text, re.M):
        reason = Reason("This is a Verilog file, not a circuit.", file,
                        hint="Choose a circuit file (.cir, .sp or .spice).")
    elif not has_parts(text):
        reason = Reason(f"The drawing {file} has no parts, so there is nothing to simulate."
                        if drawn else "This circuit file has no parts.", file)
    elif line := _ends_the_run(text):
        reason = Reason(f"The {'drawing' if drawn else 'circuit file'} has its own .control part "
                        "that ends the run, so there would be no curve.", file,
                        None if drawn else line,
                        "Take the .control part out: NanoMuck adds its own.")
    elif begins_with_part(titled):
        part = next(statements(text))[1].split()[0]
        reason = Reason("The first line of a circuit file is its title, so "
                        f"{part} would be left out.", file, 1,
                        f"Write a title line above it, for example * RC filter. {IS_TITLE}")
    elif _no_ground(text):
        reason = Reason("This circuit has no ground, so no point in it is 0 V and every voltage "
                        "would be noise.", file,
                        hint="Press GND above the drawing and connect it to the point that is 0 V."
                        if drawn else "Call the node that is 0 V by the name 0.")
    if reason:
        raise SimulationFailed(sentence(reason), reason)
