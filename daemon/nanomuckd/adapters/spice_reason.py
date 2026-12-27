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
# A number of its copy in the middle of other words: nobody can find that line.
COPY_LINE = re.compile(r",? *\b(?:in|on|at) line(?: no\.?| number)?:? ?\d+", re.I)
PARAMETER = re.compile(r"Undefined parameter \[(.+?)\]", re.I)
COMMAND = re.compile(r"unimplemented (?:dot|control) (?:command|card)\W*(\.\w+)", re.I)
CIRCUIT = re.compile(r"unknown subckt: (.+)", re.I)
SIGNAL = re.compile(r"no such vector (\S+)", re.I)
MISSING_FILE = re.compile(r"Could not find (?:include|library) file (.+)", re.I)
STOPPED = re.compile(r"^doAnalyses: *(.+)", re.I)
NOTHING = re.compile(r"KLU Matrix is empty", re.I)
NO_SIZE = re.compile(r"could not find a valid modelname", re.I)
# A node without a way to ground. Often ngspice solves the circuit all the same, so it is the
# reason only when no working point was found: before the first step in time.
OPEN_NODE = re.compile(r"singular matrix: *check node (\S+)", re.I)
NO_POINT = re.compile(r"timestep too small|\bop(?:erating point)?\b.*\b(?:failed|not)\b|"
                      r"no convergence|iteration limit", re.I)
LATER = re.compile(r"\btime = ", re.I)
# It found the working point after all, by a way around: what it warned of is no reason then.
SOLVED = re.compile(r"stepping completed|op finished successfully", re.I)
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
# The transistors of a process for n and p, the smallest size of both in micrometres, the unit.
TRANSISTORS = {
    "sky130": ("sky130_fd_pr__{}fet_01v8", 0.42, 0.15, ""),
    "gf180mcu": ("{}fet_03v3", 0.22, 0.28, "u"),
    "ihp-sg13": ("sg13_lv_{}mos", 0.15, 0.13, "u"),
}
IN_MICRO = {"": 1e6, "u": 1, "n": 1e-3, "m": 1e3}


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

    def blocks(self) -> dict[str, list[tuple[int, str]]]:
        """The lines of each .subckt by its name, and under "" those outside of every one."""
        found: dict[str, list[tuple[int, str]]] = {"": []}
        within = [""]
        for number, line in self.lines:
            words = line.lower().split()
            if words[0] == ".subckt":
                within.append(words[1] if words[1:] else words[0])
                found.setdefault(within[-1], [])
            elif words[0] == ".ends":
                within = within[:-1] or [""]
            else:
                found[within[-1]].append((number, line))
        return found

    def top(self) -> list[tuple[int, str]]:
        """The lines outside every .subckt."""
        return self.blocks()[""]

    def signals(self) -> tuple[list[str], list[str]]:
        """The nodes outside every .subckt and the voltage sources there, in their order."""
        found: dict[str, None] = {}
        sources = []
        for _, line in self.top():
            if (name := line.split()[0])[0] in "vV":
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


def _micro(size: str) -> float | None:
    """A size in micrometres: "1u", "1e-6" and, as it is meant where no unit stands, "1"."""
    found = re.fullmatch(r"([\d.]+(?:e[-+]?\d+)?)([unm]?)", size, re.I)
    try:
        value = float(found[1]) if found else 0
    except ValueError:
        return None
    if not value:
        return None
    return value if not found[2] and value >= 1e-3 else value * IN_MICRO[found[2].lower()]


def _no_model(number: int, line: str, circuit: _Circuit, file: str, pdk: str | None,
              drawn: bool) -> Reason | None:
    """A transistor (``M``) whose model nobody has. None for another part."""
    words = PARAMETERS.split(line, maxsplit=1)[0].split()
    if len(words) < 6 or words[0][0] not in "mM":
        return None
    part, name = words[0], words[5]
    behind = line[len(PARAMETERS.split(line, maxsplit=1)[0]):]
    size = {one.lower(): value for one, value in
            re.findall(r"(?<![\w.])([wl])\s*=\s*(\S+)", behind, re.I)}
    if any(re.match(rf"\.model\s+{re.escape(name)}(?:\.\d+)?\s", other, re.I)
           for _, other in circuit.lines):
        told = ", " + " ".join(f"{one}={value}" for one, value in size.items()) if size else ""
        return Reason(f"The model {name} has no transistor of this size{told}.", file, number,
                      "Check w and l, and their units.")
    # Only a name that says it tells n from p: "power" is no p transistor.
    kind = next((one for one in "np" if re.search(
        rf"{one}(?:mos|fet)|(?<![a-z]){one}ch|^{one}$", name, re.I)), "")
    ours = next((begins for begins in TRANSISTORS if (pdk or "").startswith(begins)), None)
    if not ours:
        other = "" if kind else ", or pmos for a p transistor"
        hint = (f"Write a line .model {name} {kind or 'n'}mos into the circuit{other}, or include "
                "the file that holds the model.")
        if not pdk:
            hint += " For a transistor of a process, choose the process first."
    else:
        called, least_w, least_l, unit = TRANSISTORS[ours]
        title = next(title for _, begins, title in PROCESSES if begins == ours)
        its_own = any(begins == ours and names.match(name) for names, begins, _ in PROCESSES)
        right = name if its_own else called.format(kind or "n")
        also = "" if kind or its_own else f" For a p transistor: {called.format('p')}."
        if drawn:
            hint = (f"Take a transistor of {title} in the drawing, for example {right}, in place "
                    f"of {part}.{also}")
        else:
            sizes = [_micro(size[one]) if one in size else least
                     for one, least in (("w", least_w), ("l", least_l))]
            exact = bool((kind or its_own) and None not in sizes)
            wide, long = (max(one, least) for one, least in zip(
                sizes, (least_w, least_l), strict=True)) if exact else (least_w, least_l)
            # Areas and edges stay out: they would keep a unit that the process may not take.
            rest = re.sub(r"""(?<![\w.])(?:[wl]|[ap][ds])\s*=\s*(?:'[^']*'|"[^"]*"|\S+)\s*""", "",
                          behind, flags=re.I).split()
            new = " ".join([f"X{part}", *words[1:5], right, f"w={wide:g}{unit}",
                            f"l={long:g}{unit}",
                            *(rest if exact else [])])
            hint = (f"A transistor of {title} is written with an X in front" + (
                f". Write this line in place of it: {new}" if exact else
                f", for example {new}.{also}"))
    return Reason(f"There is no transistor model {name}: {_quoted(line)}", file, number, hint)


def _name(place: tuple[int, str] | None, other: str) -> str:
    """The part of this line as the person writes it; ngspice writes small letters."""
    return place[1].split()[0] if place else other


def node_words(way: str, circuit: _Circuit) -> tuple[str, str, str, tuple[int, str] | None]:
    """A node by ngspice's way to it, for a person: what to call it, its name alone, the parts at
    it, and its first line. For one in a block (x1.mid) that is the line of the block."""
    block, _, name = way.rpartition(".")
    if block:
        first = block.split(".")[0]
        there = [item for item in circuit.top() if _first(item[1]) == first.lower()][:1]
        return (f"{name} in {there[0][1].split()[0] if there else first}", name, "",
                there[0] if there else None)
    there = [(number, line) for number, line in circuit.top()
             if way.lower() in map(str.lower, nodes(line))]
    parts = [line.split()[0] for _, line in there[:4]]
    return (way, way, " and ".join([", ".join(parts[:-1]), parts[-1]] if len(parts) > 1 else parts),
            there[0] if there else None)


def _open_node(node: str, circuit: _Circuit, file: str) -> Reason:
    """A node that hangs in the air, or "v2#branch": the current of a source in a loop."""
    way, _, inner = node.partition("#")
    if inner and inner.lower() != "branch":
        # A point inside a part, by ngspice's way to it: m.x1.xm1.msky130_...#gate is xm1 in x1.
        # Behind the letter of its kind the way begins outside of every block, and each part on it
        # says in which block it goes on. A name that is there twice says too little: then the part
        # around it is named.
        names, blocks, place = way.lower().split("."), circuit.blocks(), None
        every, here = [_first(line) for _, line in circuit.lines], blocks[""]
        for name in names[len(names) > 1:]:
            found = [item for item in here if _first(item[1]) == name]
            if len(found) != 1:
                break
            if not place or every.count(name) == 1:
                place = found[0]
            block = PARAMETERS.split(found[0][1], maxsplit=1)[0].split()[-1].lower()
            here = blocks.get(block, [])
        return Reason(f"The simulator found no solution at {_name(place, way)}.",
                      file if place else None, place[0] if place else None,
                      "Look at its wires: one of them can hang in the air.")
    if inner.lower() == "branch":
        name = way.rsplit(".", 1)[-1]
        place = circuit.place(name, part=name)
        return Reason(f"{_name(place, name)} stands in a loop of only voltage "
                      "sources or coils, so its current has no single value.",
                      file if place else None, place[0] if place else None,
                      "Take a part out of the loop, or put a small resistor into it, for example "
                      "1m.")
    shown, name, at, place = node_words(way, circuit)
    return Reason(f"The node {shown} hangs in the air, so the simulator found no solution.",
                  file if place else None, place[0] if place else None,
                  (f"It is at {at}. " if at else "") + "Connect it, or give it a way to ground, "
                  f"for example a resistor of 1G from {name} to 0.")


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
                 pdk: str | None, *, settings: str = "settings.analog",
                 drawn: bool = False) -> Reason | None:
    """The first line of the log that says something, as a sentence with the line of the circuit.

    ``source_text`` begins in ngspice's file behind ``header_lines`` lines. ``settings``: where the
    process and the signals of this run are chosen. ``drawn``: the circuit comes from a drawing."""
    circuit = _Circuit(source_text, header_lines)
    every = [row.strip() for entry in lines for row in entry.splitlines()
             if row.strip() and not ENDINGS.search(row)]
    rows = [row for row in every if not row.startswith("Note:")]
    solved = any(SOLVED.search(row) for row in every)

    def located(message: str, place: tuple[int, str] | None, hint: str | None = None) -> Reason:
        return Reason(message, source_path if place else None, place[0] if place else None, hint)

    without_curve: str | None = None
    open_node: str | None = None
    for index, row in enumerate(rows):
        after = rows[index + 1:index + 3]
        if match := OPEN_NODE.search(row):
            open_node = open_node or (None if solved else match[1])
            continue
        if open_node and NO_POINT.search(row) and not LATER.search(row) and (
                not row.lower().startswith("warning")):
            return _open_node(open_node, circuit, source_path)
        if match := ON_LINE.match(row):
            number = int(match[1])
            place = circuit.at(number)
            # Some versions repeat the line of the circuit before they say what is wrong with it.
            echo = after[0] if len(after) > 1 and not COMMAND.search(after[0]) else ""
            if echo and (place is None or _first(place[1]) != _first(echo)):
                place = circuit.same(echo)
            said = (after[1] if echo else after[0] if after else
                    f"ngspice stopped at {'this' if place else 'one'} line and did not say why"
                    ).rstrip(":")
            if NO_SIZE.search(said) and echo and (
                    size := _no_such_size(echo, circuit, source_path, pdk)):
                return size
            if NO_SIZE.search(said):
                # In a block ngspice names the way to the part: m.x1.m2 out in 0 0 nch
                part = place or next((item for item in circuit.lines if echo and _first(
                    item[1]) == _first(echo).rsplit(".", 1)[-1]), None)
                if part and (model := _no_model(*part, circuit, source_path, pdk, drawn)):
                    return model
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
            said = COPY_LINE.sub("", re.sub(r"^error: *", "", row, flags=re.I))
            if after and re.search(r"(?::|\bline)$", said):
                said = f"{said.rstrip(':')}: {_quoted(after[0])}"
            return Reason(said)
    if open_node:
        return _open_node(open_node, circuit, source_path)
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


def _own_lines(circuit: str, file: str) -> list[str]:
    """The lines of the drawing itself, without those of the blocks that it uses: each block has a
    wire "in" and a "net1" of its own."""
    blocks = _Circuit(circuit, 1).blocks()
    return [line for _, line in blocks[""] + blocks.get(PurePosixPath(file).stem.lower(), [])]


def _text_source(wire: str, lines: list[str], drawing: str) -> str | None:
    """The source that gives the wire its voltage and stands in a text block of the drawing only.
    Xschem looks at drawn pins. The first two nodes of a source are its output: the others of an E
    source only listen."""
    for line in lines:
        name, *rest = line.split()
        if (name[0] in "vVeEbBhH" and wire.lower() in (node.lower() for node in rest[:2])
                and not re.search(rf"\bname={re.escape(name)}(?=[\s}}])", drawing, re.I)):
            return name
    return None


def open_input(lines: Iterable[str], file: str, circuit: str, drawing: str) -> Reason | None:
    """The inputs of a drawing that nothing drives, for example a gate without its wire. Xschem
    calls the first one "undriven node: #net1", a name that stands nowhere in the drawing, and
    ends with an error. ``circuit``: what it wrote all the same."""
    open_ = list(dict.fromkeys(found[1] for line in lines
                               if (found := re.search(r"undriven node: (\S+)", line))))
    if not open_:
        return None
    wire = open_[0].removeprefix("#")
    own = _own_lines(circuit, file)
    parts = [line.split()[0] for line in own
             if wire.lower() in {node.lower() for node in nodes(line)}]
    source = None if open_[0].startswith("#") else _text_source(wire, own, drawing)
    # The X in front of a transistor comes from its symbol: in the drawing it is M1, not XM1.
    parts = [name[1:] if name[0] in "xX" and re.search(
        rf"\bname={re.escape(name[1:])}(?=[\s}}])", drawing) else name for name in parts]
    shown = ", ".join(parts[:4]) + (" and more" if len(parts) > 4 else "")
    hint = ("Open the drawing and connect it with a wire, or give it the same label as the wire "
            "that drives it.")
    if source:
        what = (f"Xschem sees nothing that gives the wire {wire} a voltage. The circuit has "
                f"{source} there, but only as text.")
        hint = (f"Draw {source} as a source, connect it to this wire and take its line out of "
                "the text.")
    elif open_[0].startswith("#"):
        what = f"An input of {shown} is not connected." if parts else "An input is not connected."
    else:
        what = (f"Xschem sees nothing that gives the wire {wire} a voltage."
                + (f" It leads to {shown}." if parts else ""))
        hint += (" Xschem does not count a source that stands only as text or in an included "
                 "file: draw it.")
    if more := len(open_) - 1:
        what += f" Xschem sees no voltage for {more} more wire{'s' if more > 1 else ''}."
    return Reason(what, file, hint=hint)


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
