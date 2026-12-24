"""What both clock analyses read in the netlist of Yosys: registers, memories, and what they cannot.

``cdc.analyze_netlist`` (a check of the chip build) and ``digital.structural_review`` (the check
that a person starts) judge differently and look at the same things, so the reading is here.

Yosys writes a memory in two ways: as one cell with all its ports (``$mem_v2``, after ``prep``) or
as one cell for each port (``$memrd``, ``$memwr_v2`` and ``$meminit_v2``, after ``proc``). Both
become the same ``Memory``:

* never written, it is a table: what it gives depends on its address alone;
* written, its contents belong to the clock of each write port;
* a read port without a clock is logic from the contents and the address. A read port with a clock
  is a register of that clock that takes the contents over.

What is written with one clock and read with another crosses between them. That is right in a FIFO
and wrong without one, and the structure cannot tell: a person has to judge it.

Which registers are reset out of step with their clock is judged here, once for both
(``ClockNet.resets``).
"""

from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Callable, Collection, Iterable
from dataclasses import dataclass, field
from functools import cached_property
from typing import Any

FLOPS = {"$dff", "$dffe", "$adff", "$adffe", "$sdff", "$sdffe", "$sdffce", "$aldff",
         "$aldffe", "$dffsr", "$dffsre"}
TRANSPARENT = {"$buf", "$not", "$_BUF_", "$_NOT_", "$pos"}
# The inputs of a register that work at once, without its clock; ALOAD puts in the value of AD.
AT_ONCE = ("ARST", "ALOAD", "SET", "CLR")
# What is wrong with a crossing that is not taken over by two registers in a row: behind its two
# ends in the check of a build, and as the first sentence of what to do in the review.
WHY = {
    "logic": ("with logic in front of it", "Logic stands in front of {}."),
    "memory": ("which goes straight into a memory", "It goes straight into a memory."),
    "none": ("with no second register behind it", "No second register stands behind {}."),
    "read": ("but something else reads it too",
             "Something else than a second register reads {}."),
    "several": ("but more than one register bit reads it",
                "More than one register bit reads {}."),
    "clock": ("but the register behind it has another clock",
              "The register behind {} has another clock."),
}


def is_own(kind: str, own_blocks: Collection[str]) -> bool:
    """Whether a cell is one of the chip's own blocks. With parameters its type is
    ``$paramod\\name\\...``."""
    return kind in own_blocks or (
        kind.startswith("$paramod") and kind.split("\\")[1:2] != []
        and kind.split("\\")[1] in own_blocks)


def constant(bits: Iterable) -> bool:
    bits = list(bits)
    return bool(bits) and all(bit in ("0", "1") for bit in bits)


def place(src: Any) -> dict[str, Any]:
    """File and line of a place as Yosys writes it: src/a.sv:12.3-14.6"""
    found = re.match(r"([^|]+?):(\d+)", src) if isinstance(src, str) else None
    return {"file": found[1] if found else None, "line": int(found[2]) if found else None}


@dataclass(frozen=True)
class Port:
    """One port of a memory. ``clock`` is the net of its clock, None when it has none."""

    clock: Any
    inputs: tuple = ()  # address and enable, and what a write port writes
    data: tuple = ()  # what a read port gives
    reset: tuple = ()


@dataclass
class Memory:
    name: str
    src: Any
    writes: list[Port] = field(default_factory=list)
    reads: list[Port] = field(default_factory=list)

    @property
    def understood(self) -> bool:
        """Contents that change without a clock belong to none."""
        return all(port.clock is not None for port in self.writes)


@dataclass(frozen=True)
class Reset:
    """What works on a register, or on the read port of a memory, without its clock."""

    cell: str
    nets: tuple
    clock: Any  # the net where the clock of the register begins
    # "step": it ends in step with this clock. "pin": it comes straight from an input. "gate": from
    # an input through logic. "clock": from another clock. "logic": the clock is right, but logic
    # makes it, and that can switch for a moment. "unknown": from something that is not read.
    kind: str
    pins: tuple = ()
    foreign: tuple = ()  # what comes from another clock: (register or memory, clock)


def number(value: Any) -> int:
    """A parameter as Yosys writes it: the binary digits in a text, or a plain number."""
    return int(value.strip() or "0", 2) if isinstance(value, str) else int(value or 0)


def _flag(value: Any, at: int) -> bool:
    """Bit ``at`` of a parameter with one bit for each port."""
    if isinstance(value, str):
        return at < len(value) and value[-1 - at] == "1"
    return bool(int(value or 0) >> at & 1)


def memories_of(module: dict[str, Any]) -> list[Memory]:
    """The memories of a module, each with all its ports."""
    found: dict[str, Memory] = {}
    listed = module.get("memories", {})
    for cell_name, cell in module.get("cells", {}).items():
        kind = str(cell["type"])
        if not kind.startswith("$mem"):
            continue
        params, nets = cell.get("parameters", {}), cell.get("connections", {})
        name = str(params.get("MEMID") or cell_name).strip().lstrip("\\")
        src = listed.get(name, {}).get("attributes", {}).get("src") or cell.get(
            "attributes", {}).get("src")
        memory = found.setdefault(name, Memory(name, src))
        if kind.startswith("$meminit"):
            continue
        if kind.startswith(("$memrd", "$memwr")):
            clock = nets.get("CLK") if _flag(params.get("CLK_ENABLE"), 0) else None
            reads = kind.startswith("$memrd")
            given = [bit for port in (("ADDR", "EN", "SRST") if reads else ("ADDR", "EN", "DATA"))
                     for bit in nets.get(port, [])]
            (memory.reads if reads else memory.writes).append(Port(
                clock[0] if clock else None, tuple(given),
                tuple(nets.get("DATA", [])) if reads else (), tuple(nets.get("ARST", []))))
            continue
        width, address = number(params.get("WIDTH")), number(params.get("ABITS"))

        def part(port: str, size: int, at: int, nets: dict = nets) -> tuple:
            return tuple(nets.get(port, [])[at * size:(at + 1) * size])

        for at in range(number(params.get("RD_PORTS"))):
            clocked = _flag(params.get("RD_CLK_ENABLE"), at)
            memory.reads.append(Port(
                part("RD_CLK", 1, at)[0] if clocked else None,
                (*part("RD_ADDR", address, at), *part("RD_EN", 1, at), *part("RD_SRST", 1, at)),
                part("RD_DATA", width, at), part("RD_ARST", 1, at)))
        for at in range(number(params.get("WR_PORTS"))):
            clocked = _flag(params.get("WR_CLK_ENABLE"), at)
            memory.writes.append(Port(
                part("WR_CLK", 1, at)[0] if clocked else None,
                (*part("WR_ADDR", address, at), *part("WR_EN", width, at),
                 *part("WR_DATA", width, at))))
    return list(found.values())


class ClockNet:
    """Who drives and who reads each net of an elaborated and flattened module."""

    def __init__(self, module: dict[str, Any], own_blocks: Collection[str] = ()) -> None:
        self.cells: dict[str, dict] = module.get("cells", {})
        self.memories = memories_of(module)
        ports = module.get("ports", {})
        self.outputs: dict[Any, set[str]] = defaultdict(set)
        for name, port in ports.items():
            for bit in port["bits"] if port["direction"] != "input" else ():
                self.outputs[bit].add(name)
        self.pins = {bit for port in ports.values() if port["direction"] != "output"
                     for bit in port["bits"] if isinstance(bit, int)}
        self.given = {bit: (memory, port) for memory in self.memories for port in memory.reads
                      for bit in port.data}
        self.driver: dict[Any, tuple[str, dict, str, int]] = {}
        self.readers: dict[Any, list[tuple[str, str, int]]] = defaultdict(list)
        for name, cell in self.cells.items():
            directions = cell.get("port_directions", {})
            for port, bits in cell.get("connections", {}).items():
                for at, bit in enumerate(bits):
                    if not isinstance(bit, int):
                        continue
                    if directions.get(port, "input") != "output":
                        self.readers[bit].append((name, port, at))
                    elif not is_own(cell["type"], own_blocks):
                        self.driver[bit] = (name, cell, port, at)

    def root(self, bit: Any) -> Any:
        """Follow buffers and inverters back to the net where a clock begins."""
        seen = set()
        while isinstance(bit, int) and bit in self.driver and bit not in seen:
            seen.add(bit)
            cell = self.driver[bit][1]
            if cell["type"] not in TRANSPARENT:
                break
            bit = next(iter(cell["connections"].get("A", [bit])), bit)
        return bit

    @staticmethod
    def _other_side(cell: dict, port: str, at: int) -> Any:
        return cell["connections"]["B" if port == "A" else "A"][at]

    def way(self, bit: Any) -> tuple[Any, list]:
        """The net that a register takes over at ``bit`` when no logic is on the way, else the net
        behind the last logic; and what chooses on the way. A reset is no logic here:
        ``if (!rst_n) q <= 0; else q <= d;`` is a mux that puts a constant in or lets d through,
        and ``!rst_n`` chooses. It may only do that in step with the register's own clock."""
        selects: list = []
        for _ in range(16):
            _, cell, _, at = self.driver.get(bit, (None, None, None, 0))
            if cell is None:
                break
            into = cell["connections"].get("A", [])
            if cell["type"] in TRANSPARENT and at < len(into):
                bit = into[at]
                continue
            if cell["type"] != "$mux":
                break
            sides = [side for side in (into[at], cell["connections"]["B"][at])
                     if side not in ("0", "1")]
            if len(sides) != 1:
                break
            selects += cell["connections"]["S"]
            bit = sides[0]
        return bit, selects

    def _read_by(self, bit: Any) -> tuple[set[tuple[str, int]], set[str], bool]:
        """Who sees ``bit`` before a register has taken it over: the register bits that do so with
        no logic on the way (a reset is none), the outputs of the design that show it, and whether
        anything else reads it."""
        found, shown, other, waiting, seen = set(), set(), False, [bit], set()
        while waiting:
            at_net = waiting.pop()
            if at_net in seen:
                continue
            seen.add(at_net)
            if at_net in self.outputs:
                shown |= self.outputs[at_net]
            for name, port, at in self.readers.get(at_net, ()):
                cell = self.cells[name]
                out = cell["connections"].get("Y", [])
                if cell["type"] in FLOPS and port == "D":
                    found.add((name, at))
                elif at < len(out) and (cell["type"] in TRANSPARENT or (
                        cell["type"] == "$mux" and port in "AB"
                        and self._other_side(cell, port, at) in ("0", "1"))):
                    waiting.append(out[at])
                else:
                    other = True
        return found, shown, other

    def next_stage(self, bit: Any) -> tuple[str, int] | None:
        """The one register bit that takes ``bit`` over with no logic on the way (a reset is none).
        None when anything else reads it, logic or an output of the design: that may see it before
        it has settled."""
        found, shown, other = self._read_by(bit)
        return found.pop() if len(found) == 1 and not shown and not other else None

    def second(self, bit: Any, same_clock: Callable[[str], bool],
               ) -> tuple[str | None, str | None, set[str]]:
        """The second of two registers in a row, seen from what the first one gives: its cell, else
        what is wrong (``WHY``), and the outputs of the design that show the first one, too. Two
        registers are there then, and still the output can show what has not settled."""
        found, shown, other = self._read_by(bit)
        why = ("read" if other else "none" if not found else "several" if len(found) > 1
               else None if same_clock(next(iter(found))[0]) else "clock")
        return (None, why, set()) if why else (found.pop()[0], None, shown)

    def _reset_of(self, name: str, at: int) -> tuple | None:
        """The clock of a register bit with its edge, its asynchronous reset with its level, and
        the value that this puts in. None without one."""
        cell = self.cells[name]
        nets, params = cell["connections"], cell.get("parameters", {})
        if (cell["type"] not in FLOPS or not nets.get("ARST") or "ARST_VALUE" not in params
                or not constant(nets.get("EN", ["1"]))):
            return None
        return (tuple(nets["CLK"]), _flag(params.get("CLK_POLARITY"), 0), tuple(nets["ARST"]),
                _flag(params.get("ARST_POLARITY"), 0), _flag(params["ARST_VALUE"], at))

    @cached_property
    def reset_synchronisers(self) -> list[list[tuple[str, int]]]:
        """Two or more register bits in a row that bring the end of a reset to their clock. The
        first takes over a constant, the opposite of its reset value, and only the second reads it;
        each one behind takes over the one before. One reset puts all of them in at once, and they
        leave it one after the other. The last ones give a reset that ends in step."""
        def behind(one: tuple[str, int], other: tuple[str, int]) -> bool:
            given = self.cells[one[0]]["connections"]["Q"][one[1]]
            return (self.cells[other[0]]["connections"]["D"][other[1]] == given
                    and self._reset_of(*one) == self._reset_of(*other))

        found = []
        for name, cell in self.cells.items():
            for at, taken in enumerate(cell.get("connections", {}).get("D", [])):
                here = self._reset_of(name, at) if taken in ("0", "1") else None
                if here is None or here[-1] == (taken == "1"):
                    continue
                after = self.next_stage(cell["connections"]["Q"][at])
                if after is None or not behind((name, at), after):
                    continue
                chain, waiting = [(name, at)], [after]
                while waiting:
                    stage = waiting.pop()
                    chain.append(stage)
                    given = self.cells[stage[0]]["connections"]["Q"][stage[1]]
                    waiting += [(reader, place_in) for reader, port, place_in in
                                self.readers.get(given, ()) if port == "D"
                                and (reader, place_in) not in chain
                                and self._reset_of(reader, place_in) is not None
                                and behind(stage, (reader, place_in))]
                found.append(chain)
        return found

    def _begins(self, nets: Iterable) -> tuple[set, set[tuple[str, Any]], bool]:
        """Where nets come from, also through logic: the inputs of the design, the registers and
        memories with the clock of each, and whether something is there that is not read."""
        pins, launched, unknown = set(), set(), False
        waiting, seen = [bit for bit in nets if isinstance(bit, int)], set()
        while waiting:
            bit = waiting.pop()
            if bit in seen:
                continue
            seen.add(bit)
            if bit in self.pins:
                pins.add(bit)
            elif bit in self.given:
                memory, port = self.given[bit]
                if port.clock is not None:
                    launched.add((memory.name, self.root(port.clock)))
                    continue
                launched |= {(memory.name, self.root(write.clock)) for write in memory.writes
                             if write.clock is not None}
                unknown = unknown or not memory.understood
                waiting += [one for one in port.inputs if isinstance(one, int)]
            elif bit not in self.driver:
                unknown = True
            else:
                name, cell, _, _ = self.driver[bit]
                kind, given = str(cell["type"]), cell["connections"]
                if kind in FLOPS and given.get("CLK"):
                    launched.add((name, self.root(given["CLK"][0])))
                elif (not kind.startswith("$") or kind.startswith("$paramod")
                      or "ff" in kind.lower() or "latch" in kind.lower() or kind == "$sr"):
                    unknown = True
                else:
                    ways = cell.get("port_directions", {})
                    waiting += [one for port, bits in given.items()
                                if ways.get(port, "input") != "output"
                                for one in bits if isinstance(one, int)]
        return pins, launched, unknown

    def resets(self) -> list[Reset]:
        """Each register, and each read port of a memory, on which something works without its
        clock, and whether that ends in step with this clock. For the registers of a right reset
        synchroniser it does: that is their work."""
        right = {stage for chain in self.reset_synchronisers for stage in chain}
        found = []
        for name, cell in self.cells.items():
            given = cell.get("connections", {})
            if cell["type"] in FLOPS and given.get("CLK"):
                found.append((name, given["CLK"][0],
                              [bit for port in AT_ONCE for bit in given.get(port, [])],
                              given.get("AD", []),
                              all((name, at) in right for at in range(len(given["Q"])))))
        found += [(memory.name, port.clock, port.reset, (), False) for memory in self.memories
                  for port in memory.reads if port.clock is not None]
        judged = []
        for name, clock, given, value, inside in found:
            here, nets = self.root(clock), tuple(bit for bit in given if isinstance(bit, int))
            if not nets:
                continue
            pins, launched, unknown = self._begins(nets)
            foreign = sorted({item for item in launched | self._begins(value)[1]
                              if item[1] != here}, key=repr)
            begin = {self.root(net) for net in nets}
            if inside:
                kind = "step"
            elif pins:
                kind = "pin" if begin <= self.pins else "gate"
            elif foreign:
                kind = "clock"
            elif unknown:
                kind = "unknown"
            else:
                kind = "step" if all(self._from_register(net) for net in begin) else "logic"
            judged.append(Reset(name, nets, here, kind, tuple(sorted(pins)), tuple(foreign)))
        return judged

    def _from_register(self, net: Any) -> bool:
        if net in self.given:
            return self.given[net][1].clock is not None
        return net in self.driver and self.driver[net][1]["type"] in FLOPS

    def _plain(self, bit: Any) -> Any:
        """Through copies and shifts by a fixed number of places: both only name a net again."""
        for _ in range(16):
            _, cell, _, at = self.driver.get(bit, (None, None, None, 0))
            if cell is None:
                break
            into = cell["connections"].get("A", [])
            shift = cell["connections"].get("B", [])
            if cell["type"] == "$shr" and constant(shift):
                at += number("".join(reversed(shift)))
                bit = into[at] if at < len(into) else "0"
            elif cell["type"] in {"$buf", "$pos"} and at < len(into):
                bit = into[at]
            else:
                break
        return bit

    def _halves(self, name: str, at: int) -> set:
        """The nets whose exclusive or a register bit takes over; one net when it is a copy. The
        ways to a reset value and to its own old value are left out."""
        nets = self.cells[name]["connections"]
        bit = nets["D"][at]
        for _ in range(16):
            _, cell, _, place_in = self.driver.get(bit, (None, None, None, 0))
            if cell is None or cell["type"] not in {"$mux", "$xor", "$buf", "$pos"}:
                break
            sides = [cell["connections"].get(port, []) for port in "AB"]
            sides = [side[place_in] if place_in < len(side) else "0" for side in sides if side]
            if cell["type"] == "$xor":
                return {self._plain(side) for side in sides} - {"0"}
            if cell["type"] == "$mux":
                sides = [side for side in sides if side not in ("0", "1", nets["Q"][at])]
                if len(sides) != 1:
                    break
            bit = sides[0]
        return {self._plain(bit)}

    def gray(self, bits: list) -> bool:
        """Whether these register bits are the Gray code of a number: each is the exclusive or of
        two neighbours of the number, and the highest is the highest bit alone. A Gray code that is
        made in another way (a table, for example) is not recognised."""
        halves = []
        for bit in bits:
            name, cell, port, at = self.driver.get(bit, (None, None, None, 0))
            if cell is None or cell["type"] not in FLOPS or port != "Q":
                return False
            halves.append(self._halves(name, at))
        if len(halves) < 2 or len(halves[-1]) != 1:
            return False
        (above,) = halves[-1]
        seen = {above}
        for pair in reversed(halves[:-1]):
            if len(pair) != 2 or above not in pair:
                return False
            (above,) = pair - {above}
            if above in seen:
                return False
            seen.add(above)
        return True

    def not_read(self, name_of: Callable[[list], str | None],
                 own_blocks: Collection[str] = ()) -> list[dict[str, Any]]:
        """What neither analysis can read, each with a name that stands in the source."""
        found = []
        for name, cell in self.cells.items():
            kind, nets = str(cell["type"]), cell.get("connections", {})
            block = not kind.startswith("$") or kind.startswith("$paramod")
            if kind.startswith("$mem") or (block and is_own(kind, own_blocks)):
                continue
            if "dff" in kind.lower() and not block:
                if all(nets.get(port) for port in ("CLK", "D", "Q")):
                    continue
                what = "cell"
            elif block:
                what = "block"
            elif "latch" in kind.lower() or kind == "$sr":
                what = "latch"
            elif "ff" in kind.lower():
                what = "cell"
            else:
                continue
            called = (name_of(nets.get("Q", [])) if what != "block" else None) or name
            found.append({"cell": name, "kind": what,
                          # A word of a memory that became latches: store[3] is a part of store.
                          "name": re.sub(r"\[\d+\]$", "", called) if what == "latch" else called,
                          "type": kind, **place(cell.get("attributes", {}).get("src"))})
        return found + [{"cell": memory.name, "kind": "memory", "name": memory.name,
                         "type": "memory", **place(memory.src)}
                        for memory in self.memories if not memory.understood]


def _shown(memory: Memory) -> str:
    """The name of a memory for a person. A table that Yosys made of a ``case`` has none."""
    if "$auto$" not in memory.name:
        return memory.name
    at = place(memory.src)
    return f"the case in {at['file']}, line {at['line']}" if at["file"] else "a case"


def memory_report(memories: list[Memory], readers: dict[tuple[str, Any], set[str]],
                  clock_of: Callable[[Any], Any], label: Callable[[Any], str],
                  links: list[dict[str, Any]], choosers: dict[str, set] | None = None,
                  ) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """(each memory that was understood, the contents that go from one clock to another).

    ``readers`` are the registers that take the contents over, by memory and clock. ``choosers``
    are the clocks of the registers that choose the word at a read port without a clock: such a
    word can go to an output and meet no register, and it is read with that clock. ``links`` are
    the signals that go to another clock through two registers in a row: signal, from, to, bits,
    gray. Those between the clocks of a memory can be the pointers of a FIFO."""
    looked_at, crossings = [], []
    for memory in memories:
        if not memory.understood:
            continue
        where = {"memory": memory.name, **place(memory.src)}
        writers = {clock_of(port.clock) for port in memory.writes}
        reading = {clock: set() for clock in (choosers or {}).get(memory.name, ())}
        reading.update((clock, names) for (name, clock), names in readers.items()
                       if name == memory.name)
        looked_at.append({"name": _shown(memory), **place(memory.src), "table": not memory.writes,
                          "writeClocks": sorted(map(label, writers)),
                          "readClocks": sorted(map(label, reading))})
        found = [{**where, "writeClocks": sorted(label(clock) for clock in writers - {here}),
                  "readClock": label(here), "readers": sorted(names)}
                 for here, names in sorted(reading.items(), key=lambda item: label(item[0]))
                 if writers - {here}]
        if len(writers) > 1 and not found:
            found = [{**where, "writeClocks": sorted(map(label, writers)), "readClock": None,
                      "readers": []}]
        for item in found:
            clocks = {*item["writeClocks"], item["readClock"]} - {None}
            item["synchronised"] = [link for link in links
                                    if link["from"] != link["to"]
                                    and {link["from"], link["to"]} <= clocks]
        crossings += found
    return looked_at, crossings


def and_so_on(names: list[str], most: int = 5) -> str:
    """a, b and c; a long list is cut with the number of the others."""
    names = [*names[:most], f"{len(names) - most} more"] if len(names) > most else names
    return " and ".join([", ".join(names[:-1]), names[-1]]) if len(names) > 1 else "".join(names)


def shown_said(first: str, second: str, outputs: Collection[str], takes: str = "") -> str:
    """That an output of the design shows the first of two registers, and what to do. ``takes``
    says what the first one takes over, and stands behind its name."""
    others = sorted(set(outputs) - {first})
    also = (f"it also drives the output{'s' * (len(others) > 1)} {and_so_on(others)}" if others
            else "it is an output of the design, too")
    return (f"{first} {takes}is the first of two registers, and {also}, which can show a value "
            "that is not settled yet. Take the output from the second register"
            + (f", {second}" if second and second != first else ""))


def bridged(item: dict[str, Any]) -> str:
    """How the two clocks of a memory know of each other: what goes from one to the other through
    two registers in a row."""
    ways: dict[str, list[str]] = {}
    for link in item.get("synchronised") or []:
        if link["signal"] not in ways.setdefault(link["to"], []):
            ways[link["to"]].append(link["signal"])
    if not ways:
        return "no signal goes from one of its clocks to the other through two registers in a row"
    said = [f"{and_so_on(names)} go{'es' * (len(names) == 1)} to {clock}"
            for clock, names in ways.items()]
    return (f"through two registers in a row {and_so_on(said)}"
            + (", as the pointers of a FIFO do" if len(ways) > 1 else ""))


def memories_said(report: dict[str, Any]) -> str:
    """One sentence that the memories were looked at, "" when the design has none that works with
    one clock. A memory between two clocks is a point of its own."""
    crossing = {item["memory"] for item in report.get("memoryCrossings") or []}
    calm = [item for item in report.get("memories") or [] if item["name"] not in crossing]
    written = [item["name"] for item in calm if not item["table"] and item["readClocks"]]
    unseen = [item["name"] for item in calm if not item["table"] and not item["readClocks"]]
    # A module that is there twice has its case twice, at one place of the source.
    tables = list(dict.fromkeys(item["name"] for item in calm if item["table"]))
    if not calm:
        return ""
    said = []
    if written:
        said.append(f"{and_so_on(written)} work{'s' * (len(written) == 1)} with one clock")
    if unseen:
        said.append(f"{and_so_on(unseen)} {'is' if len(unseen) == 1 else 'are'} written with one "
                    "clock and read by nothing that has a clock")
    if tables:
        said.append(f"{and_so_on(tables)} {'is a table' if len(tables) == 1 else 'are tables'} "
                    f"that {'is' if len(tables) == 1 else 'are'} never written")
    one = len(calm) == 1
    return (f"{len(calm)} memor{'y was' if one else 'ies were'} looked at: {'; '.join(said)}")
