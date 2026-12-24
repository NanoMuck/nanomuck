"""The design of a proof as Yosys has read it, before anything is made smaller: its clocks, the
signals that two parts of it set, and the rules that a step of the solver cannot judge.

``cells.txt`` is what ``write_json`` wrote: every signal has one number there, whatever its names
are. ``read.il`` is what ``write_rtlil`` wrote: only it still shows each line that sets a signal.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Collection, Iterable, Iterator
from dataclasses import dataclass, field
from typing import Any

from nanomuckd.failures import Reason
from nanomuckd.proof_reason import UNCHECKED, listed

WIRE = re.compile(r"^  wire (?:.* )?(\\\S+|\$\S+)$")
WIDTH = re.compile(r"\bwidth (\d+)\b")
SIGNAL = re.compile(r"(?P<name>[\\$]\S+)(?: \[(?P<high>\d+)(?::(?P<low>\d+))?\])?"
                    r"|(?P<size>\d+)'(?P<bits>\S+)|(?P<number>-?\d+)")
CELL = re.compile(r"^  cell (\S+) (\S+)$")
KEPT = re.compile(r"Creating register for signal `(?P<signal>.+)' using process "
                  r"`(?P<process>.+)'\.$")
OPEN = re.compile(r"Latch inferred for signal `(?P<signal>.+)' from process `(?P<process>.+)': ")
MADE = re.compile(r"\s+created \$\w+ cell `(.+)' with ")
ASYNCHRONOUS = {"ARST", "ALOAD", "SET", "CLR"}
# Cells of which one input switches the output to 0 or to 1, whatever the others are.
ONE_IS_ENOUGH = (("$and", "$logic_and", "$reduce_and"),
                 ("$or", "$logic_or", "$reduce_or", "$reduce_bool"))
SAMPLED = ("D", "EN", "SRST", "AD", "ADDR", "DATA", "A")


# --- a signal that two parts of the design set ---------------------------------------------------

def bits_of(written: str, widths: dict[str, int]) -> list[tuple[str, int] | str]:
    """The bits of a signal as Yosys writes it, the highest one first: (name, place) or 0, 1, x, z.
    A part of a signal is counted from 0, whatever numbers it has in the source."""
    found: list[tuple[str, int] | str] = []
    for part in SIGNAL.finditer(written):
        if part["name"]:
            low = int(part["low"] or part["high"] or 0)
            high = int(part["high"]) if part["high"] else widths.get(part["name"], 1) - 1
            found += [(part["name"], place) for place in range(high, low - 1, -1)]
        elif part["size"]:
            size, bits = int(part["size"]), part["bits"].replace("-", "x")
            found += bits.rjust(size, bits[0] if bits[:1] in ("x", "z") else "0")[-size:]
        else:
            found += f"{int(part['number']) & 0xffffffff:032b}"
    return found


def set_twice(design: str, outputs: dict[str, set[str]],
              counters: Collection[str] = ()) -> tuple[list[str], str]:
    """The signals that more than one line, cell or input sets, and the design without the lines
    that only let go of a signal (z) that another one sets. The solver would look only at the cases
    in which both agree, and Yosys says nothing about two constants. ``outputs``: the outputs of
    each type of cell. ``counters``: the places of names that only count loops. The loops are
    unrolled, so nobody reads what each block leaves in such a name."""
    rows = _without_counters(design.split("\n"), outputs, counters)
    widths: dict[str, int] = {}
    makers: dict[tuple[str, int], int] = {}
    loose: list[tuple[int, list]] = []
    kind = None

    def makes(written: str) -> None:
        for bit in bits_of(written, widths):
            if isinstance(bit, tuple):
                makers[bit] = makers.get(bit, 0) + 1

    for row in rows:
        if match := WIRE.match(row):
            width = WIDTH.search(row[:match.start(1)])
            widths[match[1]] = int(width[1]) if width else 1
            if " input " in row[:match.start(1)]:
                makes(match[1])
    for at, row in enumerate(rows):
        if row.startswith("  connect "):
            to, given = halves(row[10:])
            if set(bits_of(given, widths)) == {"z"}:
                loose.append((at, bits_of(to, widths)))
            else:
                makes(to)
        elif match := CELL.match(row):
            kind = match[1]
        elif kind and row.startswith("    connect \\"):
            port, _, signal = row[13:].partition(" ")
            if port in outputs.get(kind, ()):
                makes(signal)
        elif row == "  end":
            kind = None
    for at, bits in loose:
        if any(makers.get(bit) for bit in bits):
            rows[at] = ""
    twice = dict.fromkeys(name for (name, _), count in makers.items() if count > 1)
    return [name.removeprefix("\\") for name in twice], "\n".join(rows)


def _without_counters(rows: list[str], outputs: dict[str, set[str]],
                      counters: Collection[str]) -> list[str]:
    widths: dict[str, int] = {}
    source, start = "", None
    for at, row in enumerate(rows if counters else ()):
        if row.startswith('  attribute \\src "'):
            source = row[18:].rstrip('"').partition("|")[0]
        elif row.startswith("  attribute \\init "):
            start = at
        elif match := WIRE.match(row):
            if source in counters:
                width = WIDTH.search(row[:match.start(1)])
                widths[match[1]] = int(width[1]) if width else 1
                if start is not None:
                    rows[start] = ""
        if not row.startswith("  attribute "):
            source, start = "", None
    if not widths:
        return rows
    out, wires, kind = [], [], None
    for row in rows:
        if match := CELL.match(row):
            kind = match[1]
        elif row == "  end":
            kind = None
        if row.startswith("  connect ") and halves(row[10:])[0] in widths:
            continue
        if kind and row.startswith("    connect \\"):
            port, _, signal = row[13:].partition(" ")
            if port in outputs.get(kind, ()) and signal in widths:
                name = f"$nanomuck$loop${len(wires)}"
                wires.append(f"  wire width {widths[signal]} {name}")
                row = f"    connect \\{port} {name}"
        out.append(row)
    first = next((at for at, row in enumerate(out) if row.startswith("module ")), 0)
    return [*out[:first + 1], *wires, *out[first + 1:]]


def halves(row: str) -> tuple[str, str]:
    """The two signals of a ``connect``: ``\\a [3:0] { \\b \\c }``."""
    depth = 0
    words = row.split(" ")
    for at, word in enumerate(words):
        depth += (word == "{") - (word == "}")
        following = words[at + 1] if at + 1 < len(words) else ""
        if not depth and not following.startswith("["):
            return " ".join(words[:at + 1]), " ".join(words[at + 1:])
    return row, ""


# --- the clocks ----------------------------------------------------------------------------------

@dataclass
class Look:
    several: bool = False  # the proof needs the mode for several clocks
    # The one clock of a design with an asynchronous reset or a latch, and its edge. It ticks by
    # itself, with steps between two edges in which the reset can come and go.
    alone: tuple[str, int] | None = None
    changes: int = 0  # so many steps between two edges change registers or latches
    clocks: list[str] = field(default_factory=list)
    ticking: list[tuple[str, int]] = field(default_factory=list)  # clock inputs and their edge
    clocked: set[str] = field(default_factory=set)  # the rules with a clock, as Yosys names them
    notes: list[str] = field(default_factory=list)  # what the reader of the result has to know
    doubts: list[Reason] = field(default_factory=list)  # a proof would say more than it knows
    splits: bool = False  # a rule stands in a block with a clock and an asynchronous reset

    @property
    def between(self) -> int:
        """The steps of the solver from one clock edge to the next: the edge itself, together with
        the first change that needs no clock, the other changes, and the values that the next edge
        takes over."""
        return 1 + max(self.changes, 1) if self.several or self.alone else 1

    def frames(self, steps: int) -> int:
        """So many steps of the solver show every way with this number of clock edges. Resets and
        latches can change before the first edge and behind the last one too. With one clock a rule
        in a clocked block is judged one step after its edge. Several clocks need only one step
        before the first edge when nothing changes without them."""
        return self.between * (steps + 1) - self._less

    def steps(self, frames: int) -> int:
        """The clock edges that so many steps of the solver show completely."""
        return max((frames + self._less) // self.between - 1, 0)

    @property
    def _less(self) -> int:
        return int(self.several and not self.changes)


@dataclass(frozen=True)
class Register:
    """A signal that a block with a clock keeps, as ``proc`` says it."""

    signal: str
    process: tuple[str, str]  # its module and the name of the block


def registers(lines: Iterable[str]) -> dict[str, Register]:
    """By the name of the cell that Yosys made."""
    found, last = {}, None
    for line in lines:
        if match := KEPT.match(line):
            module, _, name = match["process"].partition(".$proc$")
            last = Register(match["signal"].removeprefix(f"{module}.").partition(" ")[0],
                            (module, f"$proc${name}"))
        elif last and (match := MADE.match(line)):
            found[match[1]] = last
    return found


def latches(lines: Iterable[str]) -> set[tuple[str, str, str]]:
    """The signals that a block without a clock keeps, each with its module and its block."""
    found = set()
    for line in lines:
        if match := OPEN.match(line):
            module, _, name = match["process"].partition(".$proc$")
            found.add((module, f"$proc${name}",
                       match["signal"].removeprefix(f"{module}.").partition(" ")[0]))
    return found


def number(value: Any) -> int:
    return value if isinstance(value, int) else int(value or "0", 2)


class Netlist:
    def __init__(self, module: dict[str, Any]):
        self.cells = {name: cell for name, cell in module["cells"].items()
                      if cell["type"] != "$print"}
        self.inputs = {bit: port for port, item in module["ports"].items()
                       if item["direction"] == "input" for bit in item["bits"]}
        self.names: dict[Any, str] = {}
        own = [(name, item["bits"]) for name, item in module["netnames"].items()
               if not item.get("hide_name") and not name.startswith("$")]
        ports = [(name, item["bits"]) for name, item in module["ports"].items()]
        for name, bits in [*ports, *sorted(own, key=lambda item: (len(item[0]), item[0]))]:
            for at, bit in enumerate(bits):
                self.names.setdefault(bit, name if len(bits) == 1 else f"{name}[{at}]")
        self.maker: dict[Any, str] = {}
        self.readers: dict[Any, set[str]] = {}
        self.writers: dict[str, list[str]] = {}  # of each memory
        for name, cell in self.cells.items():
            for port, bits in cell["connections"].items():
                if cell.get("port_directions", {}).get(port) == "output":
                    self.maker.update(dict.fromkeys(bits, name))
                else:
                    for bit in bits:
                        self.readers.setdefault(bit, set()).add(name)
            if cell["type"].startswith("$memwr"):
                self.writers.setdefault(cell["parameters"]["MEMID"], []).append(name)

    def ticks(self, name: str) -> list[tuple[Any, int]]:
        """The clocks of a cell, each with its edge (1: rising)."""
        cell = self.cells[name]
        given, nets = cell["parameters"], cell["connections"]
        if cell["type"] == "$check":
            edges = str(given["TRG_POLARITY"])[::-1]
            return [(bit, int(edges[at:at + 1] == "1")) for at, bit in enumerate(nets["TRG"])
                    ] if number(given["TRG_ENABLE"]) else []
        if "CLK" not in nets or not number(given.get("CLK_ENABLE", 1)):
            return []
        return [(nets["CLK"][0], number(given["CLK_POLARITY"]))]

    def sampled(self, name: str) -> list[Any]:
        """What a clocked cell takes over at its clock edge."""
        nets = self.cells[name]["connections"]
        return [bit for port in SAMPLED for bit in nets.get(port, [])]

    def behind(self, bits: Iterable[Any]) -> tuple[set[str], set[Any]]:
        """The registers and memory writes, and all signals, from which these ones are made without
        a clock edge between."""
        kept: set[str] = set()
        seen: set[Any] = set()
        left = [bit for bit in bits if isinstance(bit, int)]
        while left:
            bit = left.pop()
            if bit in seen:
                continue
            seen.add(bit)
            name = self.maker.get(bit)
            if name is None:
                continue
            cell = self.cells[name]
            if cell["type"].startswith("$memrd"):
                kept |= set(self.writers.get(cell["parameters"]["MEMID"], []))
            elif self.ticks(name) or cell["type"] == "$ff":
                kept.add(name)
                continue
            left += [other for port, others in cell["connections"].items() if port != "CLK"
                     and cell.get("port_directions", {}).get(port) != "output"
                     for other in others if isinstance(other, int)]
        return kept, seen

    def used_as_value(self, clock: Any) -> bool:
        """Whether a clock also comes to a register, a rule or a latch as a value. An output that
        only carries it out of the design counts for nothing."""
        seen, left = {clock}, [clock]
        while left:
            bit = left.pop()
            for name in self.readers.get(bit, ()):
                cell = self.cells[name]
                ports = {port for port, bits in cell["connections"].items() if bit in bits}
                keeps = (self.ticks(name) or "latch" in cell["type"] or cell["type"] in (
                    "$check", "$ff", "$sr", "$assert", "$assume", "$cover")
                         or cell["type"].startswith("$memwr"))
                if keeps:
                    if ports - {"CLK", "TRG"}:
                        return True
                    continue
                for port, bits in cell["connections"].items():
                    if cell.get("port_directions", {}).get(port) == "output":
                        fresh = [other for other in bits if other not in seen]
                        seen.update(fresh)
                        left += fresh
        return False

    def named(self, bit: Any) -> str:
        if bit in self.names:
            return self.names[bit]
        name = self.maker.get(bit)
        file, line = place(self.cells[name]) if name else (None, None)
        return f"the one made in {file}, line {line}" if file else "one without a name"

    def sources(self, bits: Iterable[Any]) -> list[str]:
        """The names of the inputs and registers from which these signals are made."""
        kept, seen = self.behind(bits)
        seen |= {bit for name in kept for bit in self.cells[name]["connections"].get("Q", [])}
        return list(dict.fromkeys(self.names[bit] for bit in sorted(seen) if bit in self.names and (
            bit in self.inputs or self.maker.get(bit) in kept)))

    def under(self, bit: Any, clock: Any, level: int, known: dict[Any, str] | None = None) -> str:
        """The value of a signal while ``clock`` is at this level: 0, 1, or x when it is open."""
        known = {clock: str(level)} if known is None else known
        if bit in known or not isinstance(bit, int):
            return known.get(bit, bit if bit in ("0", "1") else "x")
        known[bit] = "x"
        if name := self.maker.get(bit):
            known[bit] = self._value(self.cells[name], bit, lambda other: self.under(
                other, clock, level, known))
        return known[bit]

    @staticmethod
    def _value(cell: dict[str, Any], bit: Any, value: Callable[[Any], str]) -> str:
        nets, kind = cell["connections"], cell["type"]
        if "Y" not in nets or bit not in nets["Y"]:
            return "x"
        at = nets["Y"].index(bit)

        def one(port: str) -> str:
            return value(nets[port][at]) if at < len(nets[port]) else "x"

        def any_of(port: str) -> str:
            values = {value(other) for other in nets[port]}
            return "1" if "1" in values else "x" if "x" in values else "0"

        if kind == "$mux":
            picked = value(nets["S"][0])
            sides = {one(port) for port, when in (("A", "0"), ("B", "1")) if picked in (when, "x")}
            return sides.pop() if len(sides) == 1 else "x"
        if kind == "$not":
            return {"0": "1", "1": "0"}.get(one("A"), "x")
        if kind == "$and":
            return "0" if "0" in (one("A"), one("B")) else (
                "1" if one("A") == one("B") == "1" else "x")
        if kind not in ("$logic_not", "$reduce_bool", "$reduce_or", "$logic_and", "$eq"):
            return "x"
        if at:
            return "0"
        first = any_of("A")
        if kind == "$logic_not":
            return {"0": "1", "1": "0"}.get(first, "x")
        if kind == "$logic_and":
            return "0" if "0" in (first, any_of("B")) else (
                "1" if first == any_of("B") == "1" else "x")
        if kind == "$eq":
            pair = (first, any_of("B")) if len(nets["A"]) == len(nets["B"]) == 1 else ("x", "x")
            return "x" if "x" in pair else str(int(pair[0] == pair[1]))
        return first


def place(cell: dict[str, Any]) -> tuple[str | None, int | None]:
    match = re.match(r"([^|:]+):(\d+)", cell.get("attributes", {}).get("src", ""))
    return (match[1], int(match[2])) if match else (None, None)


def look(module: dict[str, Any], ticked: bool) -> Look:
    """``ticked``: the project says that there is more than one clock."""
    net = Netlist(module)
    clocked = {name: ticks for name in net.cells if (ticks := net.ticks(name))}
    pairs = list(dict.fromkeys(pair for name, ticks in clocked.items() for pair in ticks
                               if net.cells[name]["type"] != "$check" or len(ticks) == 1))
    pairs += [pair for name, ticks in clocked.items() if len(ticks) > 1 for pair in ticks
              if not pairs and pair not in pairs]
    bits = list(dict.fromkeys(bit for bit, _ in pairs))
    found = Look(clocks=[net.named(bit) for bit in bits],
                 clocked={name for name in clocked if net.cells[name]["type"] == "$check"},
                 splits=any(len(ticks) > 1 for ticks in clocked.values()))
    made = [bit for bit in bits if bit not in net.inputs]
    names = listed(found.clocks)
    everywhere = any(cell["type"] == "$ff" for cell in net.cells.values())
    why = (f"This design has more than one clock: {names}." if len(bits) > 1 else
           f"This design uses both edges of its clock {names}." if len(pairs) > 1 else
           f"This design makes its clock itself: {names}." if made else
           f"This design uses $global_clock beside {names}." if bits and everywhere else
           f"This design uses its clock {names} also as a value." if any(
               map(net.used_as_value, bits)) else None)
    held, found.changes = _held(net), _changes(net)
    if (held or found.splits) and not ticked and why is None and len(bits) == 1 and (
            len(module["ports"][net.inputs[bits[0]]]["bits"]) == 1):
        found.alone = (net.inputs[bits[0]], pairs[0][1])
        found.doubts = [*_mixed(net, clocked), *_in_a_row(net, bits)]
        if held:
            found.notes.append(f"In this proof {listed(held)} can change at any time, also between "
                               f"two edges of the clock {names}.")
        return found
    found.several = ticked or why is not None or bool(bits and (held or found.splits))
    if not found.several:
        return found
    found.notes.insert(0, (f"{why} " if why else "") +
                       "Every clock ticks at its own time in this proof.")
    edges = {bit: edge for bit, edge in reversed(pairs)}
    inputs = [bit for bit in bits if bit in net.inputs]
    found.ticking = [(net.names[bit], edges[bit]) for bit in inputs or made if bit in net.names]
    found.doubts = [*_races(net, clocked, made), *_mixed(net, clocked), *_in_a_row(net, bits)]
    return found


def _held(net: Netlist) -> list[str]:
    """What can change registers and latches without a clock edge."""
    resets = [bit for cell in net.cells.values() for port, nets in cell["connections"].items()
              if port in ASYNCHRONOUS for bit in nets if isinstance(bit, int)]
    latches = [cell["connections"] for cell in net.cells.values() if "latch" in cell["type"]]
    return [*(f"the asynchronous reset {name}" for name in net.sources(resets)),
            *dict.fromkeys(f"the latch {net.named(nets['Q'][0])}" for nets in latches)]


def _changes(net: Netlist) -> int:
    """So many steps show everything that can happen between two clock edges without a clock. A
    reset only takes registers to one value, so all resets that can be on together need one step.
    They can when each one is an input, some inputs of which one is enough, or comes from a register
    that switches it on when it is reset itself (the reset synchronizer). Each other one gets a step
    of its own, and also each input when an assumption could forbid two of them at once. A latch
    needs one to take a value."""
    inputs: set[tuple[Any, int]] = set()
    others = {cell["connections"]["EN"][0] for cell in net.cells.values()
              if "latch" in cell["type"] and "EN" in cell["connections"]}
    left = [(bit, number(cell["parameters"].get(f"{port}_POLARITY", 1)))
            for cell in net.cells.values() for port in ASYNCHRONOUS & {*cell["connections"]}
            for bit in cell["connections"][port]]
    seen = set()
    while left:
        bit, level = left.pop()
        if (bit, level) in seen or not isinstance(bit, int):
            continue
        seen.add((bit, level))
        cell = net.cells.get(net.maker.get(bit, ""), {"type": ""})
        kind = cell["type"]
        if bit in net.inputs:
            inputs.add((bit, level))
        elif kind in ("$not", "$logic_not") and len(cell["connections"]["A"]) == 1:
            left.append((cell["connections"]["A"][0], 1 - level))
        elif (kind in ONE_IS_ENOUGH[level] or kind in ("$reduce_or", "$reduce_and")
              and len(cell["connections"]["A"]) == 1) and len(cell["connections"]["Y"]) == 1:
            left += [(source, level) for port in "AB"
                     for source in cell["connections"].get(port, [])]
        elif kind != "$adff" or str(level) != str(cell["parameters"]["ARST_VALUE"])[::-1][
                cell["connections"]["Q"].index(bit):][:1]:
            others.add(bit)
    apart = len({bit for bit, _ in inputs}) < len(inputs) or any(
        cell["type"] == "$assume" or cell["parameters"].get("FLAVOR") == "assume"
        for cell in net.cells.values())
    return len(others) + (len(inputs) if apart else min(len(inputs), 1))


def _in_a_row(net: Netlist, clocks: list[Any]) -> Iterator[Reason]:
    """Latches that take values from one another: between two clock edges a value can run through
    any number of them, and no number of steps shows every way. When only the clocks open them,
    each opening is an edge."""
    opened = {bit: cell["connections"]["EN"][0] for cell in net.cells.values()
              if cell["type"] == "$dlatch" for bit in cell["connections"]["Q"]}

    def by_clock(enable: Any) -> bool:
        kept, seen = net.behind([enable])
        return not kept and {bit for bit in seen if bit in net.inputs} <= {*clocks}

    for cell in net.cells.values():
        if cell["type"] != "$dlatch":
            continue
        nets = cell["connections"]
        seen = net.behind([*nets["D"], *nets["EN"]])[1]
        before = [bit for bit, enable in opened.items() if bit in seen and (
            bit in nets["Q"] or enable != nets["EN"][0]) and not (
            by_clock(enable) and by_clock(nets["EN"][0]))]
        if before:
            file, line = place(cell)
            yield Reason(
                f"Not checked, because the latch {net.named(nets['Q'][0])} takes its value from "
                f"the latch {net.named(before[0])}. Between two clock edges any number of values "
                "can run through them, and a proof looks only at a few.", file, line,
                category=UNCHECKED, hint="Use a register for one of them: always @(posedge clk).")
            return


def _races(net: Netlist, clocked: dict[str, list[tuple[Any, int]]],
           made: list[Any]) -> Iterator[Reason]:
    """A register that makes a clock changes at the same moment as the others of its own clock.
    What the new clock takes over from them is the old value for the solver, the new one in a
    simulation, and one of both in a chip. The same with a clock that is also a value."""
    changing: dict[Any, set[str]] = {}

    def movers(clock: Any, above: tuple[Any, ...] = ()) -> set[str]:
        if clock in changing or clock in above:
            return changing.get(clock, set())
        found: set[str] = set()
        for name in net.behind([clock])[0]:
            for pair in clocked.get(name, []):
                found |= {other for other, ticks in clocked.items() if pair in ticks}
                found |= movers(pair[0], (*above, clock))
        changing[clock] = found
        return found

    for name, ticks in clocked.items():
        if len(ticks) > 1:
            continue
        clock = ticks[0][0]
        kept, signals = net.behind(net.sampled(name))
        moving = kept & movers(clock) if clock in made else set()
        if not moving and clock not in signals:
            continue
        cell = net.cells[name]
        file, line = place(cell)
        titled = next((net.names[bit] for bit in cell["connections"].get("Q", [])
                       if bit in net.names), None)
        what = titled or ("the rule" if cell["type"] == "$check" else "a memory")
        if clock in signals and not moving:
            yield Reason(
                f"Not checked, because {what} takes over the clock {net.named(clock)} as a value "
                "at the edge of this clock. A simulation takes the value after the edge, a chip "
                "mostly the one before it.", file, line, category=UNCHECKED,
                hint="Use the clock only behind posedge or negedge, and a register for the value.")
        else:
            first = next((net.names[bit] for other in sorted(moving) for bit in
                          net.cells[other]["connections"].get("Q", []) if bit in net.names),
                         "a value")
            yield Reason(
                f"Not checked, because a register makes the clock {net.named(clock)}, and {what} "
                f"takes over {first}, which changes at the same moment. A simulation takes the new "
                "value, a chip can take the old one.", file, line, category=UNCHECKED,
                hint="Use the first clock everywhere, and the signal of the slow one only as a "
                     "condition: always @(posedge clk) if (slow) ...")
        return


def _mixed(net: Netlist, clocked: dict[str, list[tuple[Any, int]]]) -> Iterator[Reason]:
    """A rule in a block with a clock and an asynchronous reset is judged with the values before the
    edge. That is right for the part behind ``else``, which does nothing while the reset is on. For
    a rule about the reset itself it is wrong."""
    for name, ticks in clocked.items():
        cell = net.cells[name]
        if len(ticks) < 2:
            continue
        on, about = cell["connections"]["EN"][0], net.behind(net.sampled(name))[1]
        if all(clock not in about or net.under(on, clock, edge) == "0" for clock, edge in ticks):
            continue
        file, line = place(cell)
        yield Reason("Not checked, because this rule stands in the reset part of a block with an "
                     "asynchronous reset. The solver cannot judge it there.", file, line,
                     category=UNCHECKED,
                     hint="Write the rule in a block of its own, with only the clock: "
                          "always @(posedge clk) if (reset) assert (...);")
        return


def split_rules(design: str) -> str:
    """``design``: as ``write_rtlil`` wrote it before ``proc``. In a block with a clock and an
    asynchronous reset ``proc`` keeps only the part without the reset, also of the signal that says
    when a rule in it counts. So this signal gets a block of its own, without a clock."""
    rows, out, at = design.split("\n"), [], 0
    signals = set(re.findall(
        r"^    parameter \\TRG_WIDTH (?:[2-9]|\d\d+)\n(?:    .*\n)*?    connect \\EN (\S+)$",
        design, re.MULTILINE))
    number = 0
    while at < len(rows):
        if not rows[at].startswith("  process "):
            out.append(rows[at])
            at += 1
            continue
        end = rows.index("  end", at)
        block = rows[at:end + 1]
        at = end + 1
        mine = [row.startswith("    ") and row.split()[:1] == ["assign"] and
                row.split()[1] in signals for row in block]
        if not any(mine):
            out += block
            continue
        out += [row for row, own in zip(block, mine, strict=True) if not own]
        number += 1
        body = [row for row, own in zip(block[1:-1], mine[1:-1], strict=True)
                if own or row.split()[:1] in (["switch"], ["case"], ["end"])]
        out += [f"  process $nanomuck$rules${number}", *body, "    sync always", "  end"]
    return "\n".join(out)

