"""The wires behind the pins that OpenSTA lists as too slow (max slew) or too heavily loaded
(max capacitance).

The report has one line for each pin, and every pin on one overloaded wire is in it: 93 pins of a
small CPU were six wires. A repair acts on the wire and the cell that drives it, so that is what a
person has to see. The names come from the netlist that the timing step itself has read. Synthesis
gives most wires a number; the registers a wire is made from keep the names of the source.
"""

from __future__ import annotations

import json
import re
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from nanomuckd.chip.electrical import SECTIONS

STEP = "*-openroad-stapostpnr"
MAX_NETLIST_BYTES = 120_000_000
MAX_CONE = 4000      # cells that are followed back from one wire to the registers before it
MAX_NAMES = 6        # signal names that a sentence about one wire holds
LIBRARY_HEAD = 20_000    # characters: the general numbers stand before the first cell
_ROW = re.compile(r"(\S+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+\(VIOLATED\)")
_CELL = re.compile(r"^\s*([A-Za-z_]\w*)\s+(\\\S+ |[A-Za-z_][\w$]*)\s*\(\s*(\..*)\)\s*$", re.S)
_PIN = re.compile(r"\.\s*(\\\S+ |\w+)\s*\(\s*([^()]*?)\s*\)")
_ASSIGN = re.compile(r"^\s*assign\s+(\S+)\s*=\s*(\S+)\s*$")
_BIT = re.compile(r"(.+)\[(\d+)\]")
# Names that the tools have made: _3104_, net76, clknet_leaf_3_clk, _0002_.
_MADE = re.compile(r"_\d+_|net\d+|clknet_\S+|\S*_\d+_\S*")
# Output pins of the standard cells of SKY130, GF180, IHP SG13G2 and ASAP7.
_OUT = frozenset("X Y Q Q_N QN Z ZN ZP CO CON COUT COUT_N SUM SUM_N SN HI LO H L GCLK".split())
# The cells of a pad ring: the limits of core cells are not made for them (chip/electrical.py).
_PAD = re.compile(r"_io__|IOPad", re.I)
_BUFFER = re.compile(r"buf|dly|(?:^|_)HB\d", re.I)


@dataclass
class Wire:
    """One overloaded wire. ``slew`` and ``cap``: its worst value, with the limit it breaks."""

    net: str
    driver: str = ""                       # the instance; a port of the design has no cell
    cell: str = ""
    loads: int = 0
    is_input: bool = False                 # driven by a port of the design
    root: str = ""                         # the wire that a repair has put a buffer behind
    pins: dict[str, set[str]] = field(default_factory=lambda: defaultdict(set))
    worst: dict[str, tuple[float, float, str]] = field(default_factory=dict)
    made_from: list[str] = field(default_factory=list)

    def over(self) -> float:
        """How far above the limit, as a factor: a wire can break both limits."""
        return max((value / limit for value, limit, _ in self.worst.values() if limit > 0),
                   default=0.0)

    def as_dict(self) -> dict[str, Any]:
        return {"net": self.net, "driver": self.driver, "cell": self.cell, "loads": self.loads,
                "input": self.is_input, "root": self.root or None,
                "pins": {check: len(pins) for check, pins in self.pins.items()},
                "worst": {check: {"value": value, "limit": limit, "corner": corner}
                          for check, (value, limit, corner) in self.worst.items()},
                "madeFrom": self.made_from}


@dataclass
class Overloaded:
    wires: list[Wire] = field(default_factory=list)      # the worst first
    unknown: dict[str, int] = field(default_factory=dict)  # pins that are in no netlist, by check


class Netlist:
    """The connections of a flat gate netlist: only what is needed to go from a pin to its wire,
    from a wire to its driver, and back to the registers before it."""

    def __init__(self, text: str) -> None:
        self.cells: dict[str, tuple[str, dict[str, str]]] = {}
        self.driver: dict[str, tuple[str, str]] = {}
        self.loads: dict[str, int] = defaultdict(int)
        self.same: dict[str, str] = {}
        self.ports: set[str] = set()
        self.at_pads: set[str] = set()     # wires with a pin of a pad cell on them
        text = re.sub(r"/\*.*?\*/|\(\*.*?\*\)|//[^\n]*", " ", text, flags=re.S)
        for statement in text.split(";"):
            if match := _CELL.match(statement):
                self._cell(match[1], _plain(match[2]), match[3])
            elif match := _ASSIGN.match(statement):
                self.same[_plain(match[1])] = _plain(match[2])
            elif match := re.match(r"\s*input\s+(?:wire\s+)?(?:\[(\d+):(\d+)\]\s*)?(.+)",
                                   statement, re.S):
                self._inputs(match)

    def _inputs(self, match: re.Match[str]) -> None:
        for name in match[3].split(","):
            plain = _plain(name)
            if match[1] is None:
                self.ports.add(plain)
            else:
                low, high = sorted((int(match[1]), int(match[2])))
                self.ports.update(f"{plain}[{bit}]" for bit in range(low, high + 1))

    def _cell(self, cell: str, name: str, body: str) -> None:
        pins = {_plain(pin): _plain(net) for pin, net in _PIN.findall(body)}
        self.cells[name] = (cell, pins)
        for pin, net in pins.items():
            if not net:
                continue
            if _PAD.search(cell):
                self.at_pads.add(net)
            if is_output(cell, pin):
                self.driver[net] = (name, pin)
            else:
                self.loads[net] += 1

    def wire(self, pin: str) -> str | None:
        """The wire at ``instance/pin`` or at a port, as OpenSTA writes them."""
        name, slash, end = pin.replace("\\", "").rpartition("/")
        if not slash:
            return end if end in self.ports or end in self.driver or end in self.same else None
        return self.cells.get(name, ("", {}))[1].get(end)

    def on_pad(self, pin: str) -> bool:
        """Whether this is a pin of the pad ring, or a port with a pad behind it."""
        name, slash, _ = pin.replace("\\", "").rpartition("/")
        return (_PAD.search(self.cells.get(name, ("", {}))[0]) is not None if slash
                else pin.replace("\\", "") in self.at_pads)

    def root(self, net: str) -> str:
        """The wire before the buffers that drive this one, or the wire itself."""
        for _ in range(100):
            cell, pins = self.cells.get(self.driver.get(net, ("", ""))[0], ("", {}))
            before = [other for pin, other in pins.items() if other and not is_output(cell, pin)]
            if not _BUFFER.search(cell) or "inv" in cell.lower() or len(before) != 1:
                break
            net = before[0]
        return net

    def made_from(self, net: str) -> list[str]:
        """The registers and inputs whose values decide this wire, with the names of the source, the
        registers first: they are what a person can change. Empty when there are too many to say
        something with them."""
        found: set[str] = set()
        seen: set[str] = set()
        waiting = [net]
        while waiting:
            here = waiting.pop()
            here = self.same.get(here, here)
            if here in seen:
                continue
            seen.add(here)
            if len(seen) > MAX_CONE:
                return []
            driver = self.driver.get(here)
            if driver is None or self._is_register(driver[0]):
                # A register whose wire has a made name says nothing to a reader.
                if not _MADE.fullmatch(here) and "'" not in here:
                    found.add(here)
                continue
            cell, pins = self.cells[driver[0]]
            waiting += [other for pin, other in pins.items()
                        if other and not is_output(cell, pin)]
        inputs = {name for name in found if name.split("[")[0] in self.ports or name in self.ports}
        return short_names(found - inputs) + short_names(inputs)

    def _is_register(self, name: str) -> bool:
        """A cell that keeps a value: its clock pin says so in every library used here."""
        pins = self.cells[name][1]
        return not {"CLK", "CLK_N", "CLKN", "GATE", "GATE_N", "GN", "E_CLK"}.isdisjoint(pins)


def is_made(net: str) -> bool:
    """Whether a tool gave this name, so that it means nothing outside its build."""
    return _MADE.fullmatch(net) is not None


def is_output(cell: str, pin: str) -> bool:
    # S is the sum of an adder and the select input of a multiplexer.
    return pin in _OUT or (pin == "S" and re.search(r"add[fh]|_[fh]a_", cell) is not None)


def _plain(name: str) -> str:
    return name.strip().removeprefix("\\").rstrip().replace("\\", "")


def short_names(names: Iterable[str]) -> list[str]:
    """Bits of one bus as one name: IR[27], IR[28], IR[30] become IR[28:27] and IR[30]. A memory
    of registers (GPR[3][0]) is named once, without its words."""
    buses: dict[str, set[int]] = defaultdict(set)
    plain: set[str] = set()
    for name in names:
        if match := _BIT.fullmatch(name):
            if deeper := _BIT.fullmatch(match[1]):
                plain.add(deeper[1])
            else:
                buses[match[1]].add(int(match[2]))
        else:
            plain.add(name)
    said = sorted(plain)
    for bus, bits in sorted(buses.items()):
        ordered = sorted(bits, reverse=True)
        start = last = ordered[0]
        for bit in [*ordered[1:], None]:
            if bit is not None and bit == last - 1:
                last = bit
                continue
            said.append(f"{bus}[{start}]" if start == last else f"{bus}[{start}:{last}]")
            if bit is not None:
                start = last = bit
    return said


def rows(run: Path) -> dict[tuple[str, str], tuple[float, float, str]]:
    """(check, pin) -> the worst value over all corners, its limit and the corner."""
    found: dict[tuple[str, str], tuple[float, float, str]] = {}
    for report in sorted(run.glob(f"{STEP}/*/checks.rpt")):
        section = None
        with report.open(encoding="utf-8", errors="replace") as lines:
            for line in lines:
                text = line.strip()
                if text in SECTIONS:
                    section = SECTIONS[text]
                elif text.startswith("====") or "violation count" in text:
                    section = None
                elif section and (match := _ROW.match(text)):
                    limit, value = float(match[2]), float(match[3])
                    key = (section, match[1])
                    # Two corners can have two limits: the pin that breaks its own one most counts.
                    if key not in found or factor(value, limit) > factor(*found[key][:2]):
                        found[key] = (value, limit, report.parent.name)
    return found


def factor(value: float, limit: float) -> float:
    return value / limit if limit > 0 else value


def netlist_file(run: Path) -> Path | None:
    """The netlist that the timing step has read. The build ran in a folder inside Linux, so only
    the end of the recorded path counts."""
    for step in sorted(run.glob(STEP)):
        try:
            recorded = json.loads((step / "state_in.json").read_text(encoding="utf-8")).get("nl")
        except (OSError, ValueError, AttributeError):
            continue
        if isinstance(recorded, str) and len(parts := recorded.split("/")) >= 2:
            file = run / parts[-2] / parts[-1]
            if ".." not in parts[-2:] and file.is_file():
                return file
    return None


def library_slew(run: Path) -> float | None:
    """The slowest edge in ns that the cell library itself allows, from the copy that LibreLane
    keeps in the run. The limit of a build is often stricter. None: the run does not hold it."""
    try:
        used = json.loads((run / "resolved.json").read_text(encoding="utf-8"))
        library = used.get("STD_CELL_LIBRARY")
        files = sorted((run / "tmp").glob("*.lib")) if isinstance(library, str) and library else []
    except (OSError, ValueError, AttributeError):
        return None
    for file in files:     # pads and blocks have libraries of their own there
        try:
            with file.open(encoding="utf-8", errors="replace") as lines:
                head = lines.read(LIBRARY_HEAD)
        except OSError:
            continue
        name = re.search(r'^\s*library\s*\(\s*"?([^")]+)', head, re.M)
        limit = re.search(r"^\s*default_max_transition\s*:\s*([\d.]+)\s*;", head, re.M)
        if (name and limit and name[1].strip().startswith(library)
                and re.search(r'^\s*time_unit\s*:\s*"1ns"', head, re.M)):
            return float(limit[1])
    return None


def overloaded(run: Path, checks: Iterable[str] = ("max_slew", "max_cap")) -> Overloaded | None:
    """The wires of the run folder of LibreLane that break a limit, without those of the pad ring.
    None: there is no netlist to look at, so only the pins are known."""
    wanted = set(checks)
    listed = {key: value for key, value in rows(run).items() if key[0] in wanted}
    if not listed:
        return Overloaded()
    file = netlist_file(run)
    try:
        if file is None or file.stat().st_size > MAX_NETLIST_BYTES:
            return None
        netlist = Netlist(file.read_text(encoding="utf-8", errors="replace"))
    except OSError:
        return None
    result = Overloaded()
    wires: dict[str, Wire] = {}
    for (check, pin), (value, limit, corner) in listed.items():
        if netlist.on_pad(pin):
            continue
        net = netlist.wire(pin)
        if net is None:
            result.unknown[check] = result.unknown.get(check, 0) + 1
            continue
        wire = wires.setdefault(net, Wire(net))
        wire.pins[check].add(pin)
        if check not in wire.worst or factor(value, limit) > factor(*wire.worst[check][:2]):
            wire.worst[check] = (value, limit, corner)
    for net, wire in wires.items():
        wire.driver = netlist.driver.get(net, ("", ""))[0]
        wire.cell = netlist.cells[wire.driver][0] if wire.driver else ""
        wire.loads = netlist.loads.get(net, 0)
        wire.is_input = not wire.cell and net in netlist.ports
        wire.root = root if (root := netlist.root(net)) != net else ""
        wire.made_from = [net] if not _MADE.fullmatch(net) else netlist.made_from(net)
    result.wires = sorted(wires.values(), key=lambda wire: (-wire.over(), wire.net))
    return result


def cell_words(cell: str) -> str:
    """sky130_fd_sc_hd__or4_2 -> or4_2: the part that a reader compares."""
    return cell.rsplit("__", 1)[-1]


def sentence(wire: Wire) -> str:
    """One wire in plain words."""
    named = wire.made_from[:MAX_NAMES]
    more = len(wire.made_from) - len(named)
    if named == [wire.net]:
        what = wire.net
    elif named:
        what = f"{wire.net} (made from {', '.join(named)}{f' and {more} more' if more else ''})"
    else:
        what = wire.net
    if not wire.cell and not wire.is_input:   # the output pin of a pad or a block is not known
        return f"{what}: a pad or a block drives it, and {wire.loads} pins of cells are on it"
    by = f"the cell {cell_words(wire.cell)}" if wire.cell else "an input of the design"
    return f"{what}: {by} drives {wire.loads} input{'s' * (wire.loads != 1)}"
