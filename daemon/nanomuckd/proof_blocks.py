"""What each block of a design does, in the form that Yosys makes of it (``blocks.il``, before
``proc``): loops are unrolled and functions are put in place, and each bit is still named.

Four things are the same in the text of a block and not in the gates: a value that a block uses
before it sets it, a value that a block keeps and uses, a word of a memory that two blocks write at
one moment, and a value that one block sets with = while another one takes it over at the same clock
edge.
"""

from __future__ import annotations

import re
from collections.abc import Collection, Iterable, Iterator
from dataclasses import dataclass, field

from nanomuckd.failures import Reason
from nanomuckd.proof_cells import End, goes_past
from nanomuckd.proof_design import CELL, WIDTH, WIRE, Netlist, Register, bits_of, halves, place
from nanomuckd.proof_reason import UNCHECKED
from nanomuckd.proof_source import STORE
from nanomuckd.proof_tree import Block, Tree

SOURCE = re.compile(r'^\s*attribute \\src "([^"|]*)')
CLOCKED = re.compile(r"^    sync (?:posedge|negedge) ")
TEMPORARY = re.compile(r"\$\d+(\\\S+?)\[(\d+):(\d+)\](?:\$\d+)?$")
# The address with which Yosys chooses one of the registers that it made of a memory.
ADDRESS = re.compile(r"\$mem2reg_(?:rd|wr)\$(?P<memory>\\\S+?)\$(?P<place>\S+:\d+)\$\d+_ADDR")
Bit = tuple[str, int] | str


@dataclass
class Write:
    memory: str
    address: str
    enable: str
    place: str


@dataclass
class Process:
    module: str
    name: str
    place: str
    clocked: bool
    pairs: list[tuple[str, str]] = field(default_factory=list)  # each assign
    asked: list[str] = field(default_factory=list)  # behind each switch
    updates: list[tuple[str, str]] = field(default_factory=list)
    writes: list[Write] = field(default_factory=list)

    @property
    def spot(self) -> tuple[str | None, int | None]:
        file, _, rest = self.place.rpartition(":")
        return file or None, int(rest.partition(".")[0] or 0) or None


@dataclass
class Cell:
    kind: str
    place: str
    made: set[str]  # its outputs
    nets: dict[str, str] = field(default_factory=dict)
    memory: str = ""


@dataclass
class Module:
    name: str
    widths: dict[str, int] = field(default_factory=dict)
    places: dict[str, str] = field(default_factory=dict)  # of its signals
    cells: dict[str, Cell] = field(default_factory=dict)
    processes: list[Process] = field(default_factory=list)
    memories: dict[str, End] = field(default_factory=dict)
    joined: list[tuple[str, str]] = field(default_factory=list)  # each assign outside of a block

    def bits(self, signal: str) -> list[Bit]:
        return bits_of(signal, self.widths)

    def reads(self, cell: Cell) -> list[Bit]:
        return [bit for port, signal in cell.nets.items() if port not in cell.made
                for bit in self.bits(signal)]


def modules(design: str, outputs: dict[str, set[str]]) -> list[Module]:
    """``outputs``: the outputs of each type of cell."""
    found: list[Module] = []
    process, cell, source = None, None, ""
    for row in design.split("\n"):
        if match := SOURCE.match(row):
            source = match[1]
        elif row.startswith("module "):
            found.append(Module(row[7:]))
        elif match := WIRE.match(row):
            width = WIDTH.search(row[:match.start(1)])
            found[-1].widths[match[1]] = int(width[1]) if width else 1
            found[-1].places[match[1]] = source
        elif match := STORE.match(row):
            first = int(match["offset"] or 0)
            found[-1].memories[match["name"]] = End(match["name"].removeprefix("\\"), first,
                                                    first + int(match["size"]) - 1)
            found[-1].places[match["name"]] = source
        elif match := CELL.match(row):
            cell = found[-1].cells[match[2]] = Cell(
                match[1], source, outputs.get(match[1], {"Y", "Q", "DATA"}))
        elif cell is not None and row.startswith("    connect \\"):
            port, _, signal = row[13:].partition(" ")
            cell.nets[port] = signal
        elif cell is not None and row.startswith("    parameter \\MEMID "):
            cell.memory = row[21:].strip('"').replace("\\\\", "\\")
        elif row.startswith("  process "):
            process = Process(found[-1].name, row[10:], source, False)
            found[-1].processes.append(process)
        elif row == "  end":
            process = cell = None
        elif row.startswith("  connect "):
            found[-1].joined.append(halves(row[10:]))
        elif process is not None:
            _row(process, row.strip(), source)
            process.clocked |= bool(CLOCKED.match(row))
    return found


def _row(process: Process, row: str, source: str) -> None:
    word, _, rest = row.partition(" ")
    if word == "assign" and not rest.startswith("{ } "):
        process.pairs.append(halves(rest))
    elif word == "switch":
        process.asked.append(rest)
    elif word == "update":
        process.updates.append(halves(rest))
    elif word == "memwr":
        memory, _, rest = rest.partition(" ")
        address, rest = halves(rest)
        data, rest = halves(rest)
        enable, _ = halves(rest)
        process.writes.append(Write(memory, address, enable, source))


# --- a value that is used before it is set -------------------------------------------------------

def used_before(module: Module, blocks: dict[str, Block]) -> Iterator[Reason]:
    """In a block without a clock: ``y = t; t = a;``. A simulation takes the t of the last time, and
    does not start the block again for the new one. The gates have only one t."""
    made = {}
    for name, cell in module.cells.items():
        made |= {bit: name for port in cell.made & {*cell.nets} for bit in module.bits(
            cell.nets[port]) if isinstance(bit, tuple) and bit[0].startswith("$")}
    for process in module.processes:
        block = blocks.get(process.place)
        if process.clocked or block and block.node.kind == "initial":
            continue
        sets = {bit for to, _ in process.updates for bit in module.bits(to)
                if isinstance(bit, tuple) and bit[0].startswith("\\")}
        # What is set only with <= starts the block again.
        if block is not None:
            sets = {bit for bit in sets if own_name(bit[0]) in block.now}
        if not sets:
            continue
        reads = [bit for asked in process.asked for bit in module.bits(asked)]
        for to, given in process.pairs:
            reads += [bit for target, bit in zip(module.bits(to), module.bits(given), strict=False)
                      if not _keeps(target, bit)]
            rule = module.cells.get(to.removesuffix("_EN"))
            if rule is not None and to.endswith("_EN"):
                reads += module.reads(rule)
        seen: set[Bit] = set()
        while reads:
            bit = reads.pop()
            if bit in seen or not isinstance(bit, tuple):
                continue
            seen.add(bit)
            if name := made.get(bit):
                reads += module.reads(module.cells[name])
        if early := {own_name(name) for name, _ in sets & seen}:
            name = min(early).removeprefix("\\")
            yield Reason(
                f"Not checked, because this block uses {name} before it sets {name}. A simulation "
                "takes the value of the last time there, and the tool takes the new one.",
                *process.spot, category=UNCHECKED,
                hint=f"Set {name} first, and use it in a line below.")


def kept_and_used(module: Module, latches: Collection[tuple[str, str, str]]) -> Iterator[Reason]:
    """``if (en) t = a; y = t & b;``: t keeps its value while en is off. What comes to t then makes
    no difference for t, so the tool puts a there, and y gets this a too. ``latches``: see
    ``proof_design.latches``."""
    if module.name not in {name for name, _, _ in latches}:
        return
    makers: dict[Bit, set[Bit]] = {}
    users: dict[Bit, set[Bit]] = {}

    def goes(to: Iterable[Bit], given: Iterable[Bit]) -> None:
        for target, bit in zip(to, given, strict=False):
            makers.setdefault(target, set()).add(bit)
            users.setdefault(bit, set()).add(target)

    used: list[Bit] = []
    for to, given in (*module.joined, *(pair for process in module.processes
                                        for pair in process.pairs)):
        goes(module.bits(to), module.bits(given))
    for cell in module.cells.values():
        if cell.kind in ("$mux", "$pmux"):
            to = module.bits(cell.nets["Y"])
            goes(to, module.bits(cell.nets["A"]))
            goes(to * (len(module.bits(cell.nets["B"])) // len(to)), module.bits(cell.nets["B"]))
            used += module.bits(cell.nets["S"])
        else:
            used += module.reads(cell)
    for process in module.processes:
        for asked in (*process.asked, *(part for write in process.writes
                                        for part in (write.address, write.enable))):
            used += module.bits(asked)
    for bit in used:
        users.setdefault(bit, set()).add("used")
    for process in module.processes:
        for to, given in process.updates:
            for target, bit in zip(module.bits(to), module.bits(given), strict=False):
                if (module.name, process.name, target[0]) not in latches:
                    continue
                way = _reached(bit, makers, target) & _reached(target, users, bit) - {target}
                if any(users.get(one, set()) - way - {target} for one in way):
                    name = own_name(target[0]).removeprefix("\\")
                    yield Reason(
                        f"Not checked, because this block keeps the old value of {name} in some "
                        "cases, and other lines use this value on its way there. The tool gives "
                        "them another value.", *process.spot, category=UNCHECKED,
                        hint=f"Set {name} in every case, for example with {name} = 0; as the first "
                             f"line. Or use {name} only in other blocks.")
                    return


def _reached(start: Bit, ways: dict[Bit, set[Bit]], last: Bit) -> set[Bit]:
    """All bits on the ways from ``start``. The ways end at ``last``."""
    left, seen = [start], set()
    while left:
        bit = left.pop()
        if bit not in seen:
            seen.add(bit)
            left += ways.get(bit, ()) if bit != last else ()
    return seen


def _keeps(target: Bit, given: Bit) -> bool:
    """The line keeps a bit as it is: ``assign $1\\q[1:0] \\q``."""
    if not isinstance(target, tuple) or not isinstance(given, tuple):
        return False
    match = TEMPORARY.search(target[0])
    return bool(match) and (match[1], int(match[3]) + target[1]) == given


def own_name(name: str) -> str:
    """The name in its own module or generate block: ``\\g[0].p`` is ``\\p`` there."""
    return f"\\{name.removeprefix(chr(92)).rpartition('.')[2]}"


# --- a word that two blocks write ----------------------------------------------------------------

def written_twice(module: Module) -> Iterator[Reason]:
    """Two blocks that can write one bit of a memory at one moment. In a simulation the last block
    wins, and nobody knows which one that is."""
    writes: dict[str, list[tuple[Process, Write]]] = {}
    for process in module.processes:
        for write in process.writes:
            writes.setdefault(write.memory, []).append((process, write))
    for memory, parts in writes.items():
        known = [(process, write, _values(module, process, write.address),
                  _values(module, process, write.enable)) for process, write in parts]
        for at, (one, _, first, mask) in enumerate(known):
            for other, write, second, others in known[at + 1:]:
                if other is one or _apart(first, second) or not any(
                        a != {"0"} and b != {"0"} for a, b in zip(mask, others, strict=False)):
                    continue
                name = memory.removeprefix("\\")
                file, _, spot = write.place.rpartition(":")
                yield Reason(
                    f"Not checked, because two blocks write the memory {name}. When both write one "
                    "word at the same moment, nobody knows which one is the last.",
                    file or None, int(spot.partition(".")[0] or 0) or None, category=UNCHECKED,
                    hint=f"Write {name} in one always block only. There the last line wins.")
                return


def _values(module: Module, process: Process, signal: str) -> list[set[str]]:
    """For each bit what it can be: 0, 1, or ? for all else."""
    given: dict[Bit, set[Bit]] = {}
    for to, value in (*process.pairs, *process.updates):
        for target, bit in zip(module.bits(to), module.bits(value), strict=False):
            given.setdefault(target, set()).add(bit)
    found = []
    for bit in module.bits(signal):
        left, seen, values = [bit], set(), set()
        while left:
            bit = left.pop()
            if bit in seen:
                continue
            seen.add(bit)
            if bit in ("0", "1", "x"):
                values |= {bit} - {"x"}
            elif bit in given:
                left += given[bit]
            else:
                values.add("?")
        found.append(values)
    return found


def _apart(one: list[set[str]], other: list[set[str]]) -> bool:
    """Two addresses that are never the same: one bit is always 0 here and always 1 there."""
    return any({*a, *b} == {"0", "1"} and len(a) == len(b) == 1
               for a, b in zip(one[::-1], other[::-1], strict=False))


# --- behind the last word of a memory that became registers ---------------------------------------

def kept(found: Iterable[Module]) -> set[str]:
    """The places of the memories that Yosys has not made of registers."""
    return {module.places[name] for module in found for name in module.memories}


def past_the_end(found: Iterable[Module], gone: set[str], still: set[str]) -> list[Reason]:
    """``found``: the design with all of its memories. ``gone``: the names of those that Yosys has
    made of registers with a word about it, ``still``: the places of those that stay memories. For
    registers an address loses its upper bits, and nothing in the design shows it. With the bits
    that stay, a word that is not there reads any value, and a write to it does nothing."""
    for module in found:
        used = [(cell.memory, cell.place, [{bit} if bit in ("0", "1") else {"?"}
                                           for bit in module.bits(cell.nets["ADDR"])])
                for cell in module.cells.values() if cell.memory and "ADDR" in cell.nets
                and not cell.kind.startswith("$meminit")]
        used += [(write.memory, write.place, _values(module, process, write.address))
                 for process in module.processes for write in process.writes]
        for memory, spot, address in used:
            end = module.memories.get(memory)
            if end is None or end.name not in gone and module.places[memory] in still:
                continue
            low = sum((values == {"1"}) << at for at, values in enumerate(address[::-1]))
            high = sum(bool(values - {"0"}) << at for at, values in enumerate(address[::-1]))
            if high >> max(end.last.bit_length(), 1) if end.first == 0 else goes_past(
                    low, high, end):
                file, _, where = spot.rpartition(":")
                size = end.last - end.first + 1
                return [Reason(
                    f"Not checked, because an address can go past the last word of {end.title}. A "
                    "simulation writes nothing then, and the tool begins again at the first word.",
                    file or None, int(where.partition(".")[0] or 0) or None, category=UNCHECKED,
                    hint=f"Give the address only as many bits as {size} words need, or give "
                         f"{end.name} so many words that every address has one.")]
    return []


def nobody_knows_the_end(found: Iterable[Module], tree: Tree) -> list[Reason]:
    """The same for a design that Yosys can only read with registers, because it sets a word of a
    memory without a block (an array of wires). Here the address has already lost its upper bits,
    so only a whole signal is known to have lost none."""
    for module in found:
        for to, given in (*module.joined, *(pair for process in module.processes
                                            for pair in process.pairs)):
            address = ADDRESS.search(to)
            if address is None:
                continue
            bits = module.bits(given)
            name = next((bit[0] for bit in bits if isinstance(bit, tuple)), "")
            if {*bits} == {"x"} or name.startswith("$") and ADDRESS.search(name):
                continue  # what Yosys puts there itself
            while bits and bits[0] == "0":
                bits.pop(0)
            if tree.by_name(address["memory"], address["place"]) and bits == module.bits(name):
                continue
            file, _, line = address["place"].rpartition(":")
            words = address["memory"].removeprefix("\\")
            return [Reason(
                f"Not checked, because nobody knows if this address goes past the last word of "
                f"{words}. A simulation has no word there, and the tool can begin again at the "
                "first one.", file or None, int(line), category=UNCHECKED,
                hint=f"Put the address into a signal of its own, with only as many bits as the "
                     f"words of {words} need, and write {words}[signal].")]
    return []


# --- a value that changes with = at the edge at which another block takes it ---------------------

def races(net: Netlist, registers: dict[str, Register], found: list[Module],
          blocks: dict[str, Block], counters: Collection[str] = ()) -> Iterator[Reason]:
    """A register that a block sets with = has its new value at once. Another block that takes it
    at the same edge, also for a rule, gets the old value or the new one, depending on which block
    comes first. ``counters``: the places of names that only count loops."""
    places = {(module.name, process.name): process.place
              for module in found for process in module.processes}
    counting = {(module.name, name) for module in found
                for name, source in module.places.items() if source in counters}
    enables: dict[str, tuple[str, str]] = {}
    writing: dict[str, set[tuple[str, str]]] = {}
    for module in found:
        for process in module.processes:
            for to, _ in process.pairs:
                enables[to.partition(" ")[0]] = (module.name, process.name)
            for write in process.writes:
                writing.setdefault(write.place, set()).add((module.name, process.name))

    def writers(name: str) -> set[tuple[str, str]]:
        """The blocks that a memory write can come from; more when a module is used with several
        parameters."""
        source = net.cells[name].get("attributes", {}).get("src", "")
        return writing.get(source.partition("|")[0], set())

    def owner(name: str) -> tuple[str, tuple[str, str] | None]:
        """The part of the design and the block that a clocked cell comes from."""
        part, own = _apart_from_its_part(name)
        if own in registers:
            return part, registers[own].process
        if net.cells[name]["type"] == "$check":
            return part, enables.get(f"{own}_EN")
        makers = writers(name)
        return part, next(iter(makers)) if len(makers) == 1 else None

    def at_once(name: str) -> str | None:
        """The signal that this cell keeps, when its block sets it with =."""
        own = _apart_from_its_part(name)[1]
        if own in registers:
            signal, makers = registers[own].signal, {registers[own].process}
        elif net.cells[name]["type"].startswith("$memwr"):
            signal, makers = net.cells[name]["parameters"]["MEMID"], writers(name)
        else:
            return None
        if any((module, signal) in counting for module, _ in makers):
            return None
        # A block that is not known counts as one that does.
        found = [blocks.get(places.get(process, "")) for process in makers] or [None]
        return own_name(signal).removeprefix("\\") if any(
            block is None or own_name(signal) in block.now for block in found) else None

    clocked = {name: ticks for name in net.cells if (ticks := net.ticks(name))}
    now = {name: signal for name in clocked if (signal := at_once(name))}
    for name, ticks in clocked.items() if now else ():
        mine = owner(name)
        behind = net.behind(net.sampled(name))[0] & {*now}
        for other in sorted(behind):
            if owner(other) == mine and mine[1] is not None or not {*ticks} & {*clocked[other]}:
                continue
            cell = net.cells[name]
            file, line = place(cell)
            taker = "a rule" if cell["type"] == "$check" else "another block"
            yield Reason(
                f"Not checked, because one block sets {now[other]} with = and {taker} uses it at "
                f"the same edge of {net.named(ticks[0][0])}. Nobody knows if it gets the old value "
                "or the new one.", file, line, category=UNCHECKED,
                hint=f"Set {now[other]} with <= . In a block with a clock that is always right.")
            return


def _apart_from_its_part(name: str) -> tuple[str, str]:
    """``$flatten\\k.$procdff$7`` is the cell ``$procdff$7`` in the part ``k``."""
    if not name.startswith("$flatten\\"):
        return "", name
    part, _, own = name[len("$flatten\\"):].rpartition(".$")
    return part, f"${own}"


def of_blocks(found: Iterable[Module], blocks: dict[str, Block],
              latches: Collection[tuple[str, str, str]]) -> list[Reason]:
    return [reason for module in found
            for reason in (*used_before(module, blocks), *kept_and_used(module, latches),
                           *written_twice(module))]
