"""Clock-domain crossing (CDC) and reset structure, from the elaborated RTL.

Yosys elaborates and flattens the design (``proc; flatten``) and writes JSON. From that
netlist this finds:

* **clock domains**: the distinct nets that clock flip-flops (through buffers and
  inverters, so an inverted clock is the same domain);
* **crossings**: a flip-flop whose data input depends on a flip-flop of another domain;
* **synchronisers**: a crossing into flip-flop A with no logic in between, where A feeds
  only flip-flop B of the same domain, again with no logic (the two-flop synchroniser);
* **resets**: flip-flops with an asynchronous reset that does not end in step with their clock.
  The two registers in a row that bring its end to the clock are right (``clock_net``);
* **memories**: contents that are written with one clock and read with another (``clock_net``);
* **start values**: registers with ``reg x = 0`` that nothing resets. An FPGA loads such a value
  when it is configured; a chip has no such moment;
* **registers without a reset** that nothing else sets either, in a design where others have one.

It is structural: it cannot prove the protocol across a crossing (handshake, Gray code,
FIFO pointers), so multi-bit crossings and memories between two clocks are flagged for review even
when every bit is synchronised. So is everything that it cannot read: a latch, a module without its
source. Single-domain designs pass.
"""

from __future__ import annotations

import asyncio
import json
from collections import Counter, defaultdict
from collections.abc import Collection
from pathlib import Path
from typing import Any

from nanomuckd.blocks import check_sources
from nanomuckd.chip.service import top_module, top_options
from nanomuckd.clock_net import (
    AT_ONCE,
    FLOPS,
    TRANSPARENT,
    WHY,
    ClockNet,
    and_so_on,
    bridged,
    memories_said,
    memory_report,
    number,
    shown_said,
)
from nanomuckd.clock_net import constant as _constant
from nanomuckd.clock_net import place as _place
from nanomuckd.hdl import compiler_options, yosys_path
from nanomuckd.module_parameters import for_chip

RESET_PINS = ("ARST", "SRST", "ALOAD", "SET", "CLR")


def start_values(module: dict[str, Any]) -> list[dict[str, Any]]:
    """The registers of an elaborated module that have a start value and no reset, by name.

    After ``proc`` a synchronous reset is a ``$mux`` in front of the register that puts a constant
    in. It is one when an input port chooses, or a register that chooses for several registers
    (a reset that was brought to the clock). A register that chooses its own constant is a counter
    that begins again, unless an input port chooses too (``if (rst || n == 9) n <= 0``). When that
    is so, or another register chooses for this one only, nobody can tell: ``maybe``. So it is
    when the constant is not the start value: ``if (start) busy <= 1`` resets nothing.
    A memory is in the list when it has start contents and is written, too.
    """
    cells = {name: cell for name, cell in module.get("cells", {}).items() if "connections" in cell}
    driver = {bit: cell for cell in cells.values() for port, bits in cell["connections"].items()
              if cell.get("port_directions", {}).get(port) == "output"
              for bit in bits if isinstance(bit, int)}
    inputs = {bit for port in module.get("ports", {}).values() if port["direction"] == "input"
              for bit in port["bits"] if isinstance(bit, int)}

    def root(bit: Any) -> Any:
        for _ in range(16):
            cell = driver.get(bit)
            if cell is None or cell["type"] not in {*TRANSPARENT, "$logic_not", "$reduce_bool"}:
                break
            into = cell["connections"].get("A", [])
            if len(into) != 1:
                break
            bit = into[0]
        return bit

    def chosen(cell: dict) -> bool:
        """Whether this mux can put a constant in."""
        return cell["type"] == "$mux" and any(
            _constant(cell["connections"].get(port, [])) for port in "AB")

    choices = Counter(root(cell["connections"]["S"][0]) for cell in cells.values() if chosen(cell))

    def reaches(bit: Any) -> tuple[bool, set[int]]:
        """What a select depends on: whether an input port, and the outputs of which registers."""
        ports, registers, stack, seen = False, set(), [bit], set()
        while stack:
            at = stack.pop()
            if not isinstance(at, int) or at in seen:
                continue
            seen.add(at)
            ports = ports or at in inputs
            cell = driver.get(at)
            if cell is None:
                continue
            if cell["type"] in FLOPS:
                registers.add(at)
                continue
            stack.extend(one for port, bits in cell["connections"].items()
                         if cell.get("port_directions", {}).get(port) != "output" for one in bits)
        return ports, registers

    def puts_back(cell: dict, wanted: dict) -> bool:
        """Whether a constant of this mux is the start value, bit for bit."""
        return any(all(cell["connections"][port][at] == start for at, start in wanted.items())
                   for port in "AB" if _constant(cell["connections"].get(port, [])))

    def reset(bits: list, starts: list, own: set, depth: int = 4) -> str | None:
        """"yes" or "maybe" when a mux in front of the register can put a constant in."""
        cell = next((driver[bit] for bit in bits if bit in driver), None)
        if cell is None or cell["type"] != "$mux" or not depth:
            return None
        places = {bit: at for at, bit in enumerate(cell["connections"]["Y"])}
        wanted = {places[bit]: start for bit, start in zip(bits, starts, strict=False)
                  if start and bit in places}
        if chosen(cell):
            select = root(cell["connections"]["S"][0])
            ports, registers = reaches(select)
            if registers & own:
                if ports:
                    return "maybe"
            elif ports or choices[select] > 1:
                return "yes" if puts_back(cell, wanted) else "maybe"
            elif registers:
                return "maybe"
        ahead = [wanted.get(at) for at in range(len(cell["connections"]["Y"]))]
        found = [reset(cell["connections"][port], ahead, own, depth - 1) for port in "AB"]
        return "yes" if "yes" in found else "maybe" if "maybe" in found else None

    started = {}
    for name, net in sorted(module.get("netnames", {}).items(),
                            key=lambda item: (item[1].get("hide_name", 0), len(item[0]), item[0])):
        value = net.get("attributes", {}).get("init")
        if isinstance(value, str) and set(value) & {"0", "1"}:
            for bit, start in zip(net["bits"], reversed(value), strict=False):
                if isinstance(bit, int) and start in "01":
                    started.setdefault(
                        bit, (name, value, net["attributes"].get("src") or "", start))
    found = {}
    for cell in cells.values():
        q = [bit for bit in cell["connections"].get("Q", []) if isinstance(bit, int)]
        held = next((started[bit] for bit in q if bit in started), None)
        if cell["type"] not in FLOPS or held is None or any(
                cell["connections"].get(port) for port in RESET_PINS):
            continue
        starts = [started[bit][3] if bit in started else None for bit in cell["connections"]["Q"]]
        said = reset(cell["connections"].get("D", []), starts, set(q))
        if said == "yes":
            continue
        name, value, src, _start = held
        found[name] = {"register": name, "value": value, **_place(src), "maybe": said == "maybe"}
    # A memory that is only read is a table, and a table is right in a chip.
    written: dict[str, bool] = {}
    for cell in cells.values():
        memory = cell.get("parameters", {}).get("MEMID", "")
        if cell["type"] in {"$memwr", "$memwr_v2"}:
            written[memory] = written.get(memory, False) or _constant(cell["connections"]["DATA"])
        elif cell["type"] in {"$mem", "$mem_v2"} and (data := cell["connections"].get("WR_DATA")):
            width = number(cell["parameters"]["WIDTH"])
            written[memory] = any(_constant(data[at:at + width])
                                  for at in range(0, len(data), width))
    for cell in cells.values():
        memory = cell.get("parameters", {}).get("MEMID", "")
        if memory in written and (cell["type"] in {"$meminit", "$meminit_v2"} or set(
                str(cell["parameters"].get("INIT", ""))) & {"0", "1"}):
            name = f"memory {memory.lstrip(chr(92))}"
            found.setdefault(name, {
                "register": name, "value": "", **_place(cell.get("attributes", {}).get("src", "")),
                "maybe": written[memory]})
    return [found[name] for name in sorted(found)]


def without_reset(module: dict[str, Any]) -> list[dict[str, Any]]:
    """The registers without a reset that nothing else can set, in the order of the source: every
    next value comes from the old one, as in a pointer of a FIFO. Empty for a design in which
    nothing has a reset.

    Most registers without a reset are right: data beside a valid signal, a counter that starts
    again with the work. So this follows from the inputs what can be known after power-up, and in
    doubt a value counts as known: what a memory or a block gives, and what one known part of a
    logic cell can decide. ``start_values`` has the registers with a start value."""
    net = ClockNet(module)
    flops = [cell for cell in net.cells.values() if cell["type"] in FLOPS]
    given_by = {bit for cell in flops for bit in cell["connections"]["Q"]}

    def live(cell: dict, *pins: str) -> list[int]:
        return [bit for pin in pins for bit in cell["connections"].get(pin, [])
                if isinstance(bit, int)]

    def chooser(cell: dict, pin: str) -> Any:
        """The net that chooses at this pin, before the inverters."""
        bit = net.root(cell["connections"][pin][0])
        for _ in range(16):
            _, by, _, _ = net.driver.get(bit, (None, None, None, 0))
            if by is None or by["type"] not in {"$logic_not", "$reduce_bool"} or len(
                    by["connections"]["A"]) != 1:
                break
            bit = net.root(by["connections"]["A"][0])
        return bit

    choices = Counter(chooser(cell, "S") for cell in net.cells.values() if cell["type"] == "$mux"
                      and any(_constant(cell["connections"][side]) for side in "AB"))

    def has_reset(cell: dict) -> bool:
        """An input puts a constant in, or a register that does so for several registers."""
        if live(cell, *AT_ONCE):
            return True
        found = [chooser(cell, "SRST")] if live(cell, "SRST") else []
        waiting, seen = cell["connections"]["D"][:1], set()
        while waiting:
            bit = waiting.pop()
            _, by, _, at = net.driver.get(bit, (None, None, None, 0))
            if by is None or by["type"] != "$mux" or bit in seen:
                continue
            seen.add(bit)
            sides = [by["connections"][side][at] for side in "AB"]
            waiting += sides
            found += [chooser(by, "S")] if _constant(sides[:1]) or _constant(sides[1:]) else []
        return any(bit in net.pins or bit in given_by and choices[bit] > 1 for bit in found)

    if not any(map(has_reset, flops)):
        return []
    known = {*net.pins, *net.given, *(bit for cell in flops if live(cell, *AT_ONCE)
                                      for bit in cell["connections"]["Q"])}
    for info in module.get("netnames", {}).values():
        known.update(bit for bit, start in zip(info["bits"], reversed(
            str(info.get("attributes", {}).get("init", ""))), strict=False) if start in "01")

    def sure(bit: Any) -> bool:
        return not isinstance(bit, int) or bit in known or bit not in net.driver

    def settled(cell: dict) -> list:
        """The outputs of a cell that can be known, as far as its inputs are."""
        kind, nets = str(cell["type"]), cell["connections"]
        out = [bit for pin, way in cell.get("port_directions", {}).items() if way == "output"
               for bit in nets.get(pin, [])]
        if kind in FLOPS:
            if live(cell, "SRST") and all(map(sure, nets["SRST"])):
                return out
            on = all(map(sure, nets.get("EN", [])))
            return [q for d, q in zip(nets["D"], nets["Q"], strict=True) if on and sure(d)]
        if not kind.startswith("$") or kind.startswith(("$paramod", "$mem")) or (
                "ff" in kind or "latch" in kind or kind == "$sr"):
            return out
        if kind in {"$mux", "$pmux"}:
            return [bit for at, bit in enumerate(out) if all(map(sure, nets["S"]))
                    and any(map(sure, [nets["A"][at], *nets["B"][at::len(out)]]))]
        ways = [nets[pin] for pin in ("A", "B") if pin in nets]
        if kind in {"$and", "$or", "$xor", "$xnor", "$not", "$buf", "$pos"}:
            enough = any if kind in {"$and", "$or"} else all
            return [bit for at, bit in enumerate(out)
                    if enough(sure(way[at]) if at < len(way) else kind[1:] not in {"and", "or"}
                              for way in ways)]
        if kind in {"$logic_and", "$logic_or", "$mul"}:
            decided = any(all(map(sure, way)) for way in ways)
        elif kind in {"$reduce_and", "$reduce_or", "$reduce_bool", "$logic_not"}:
            decided = any(map(sure, nets["A"]))
        elif kind in {"$eq", "$ne"}:
            decided = any(sure(a) and sure(b) for a, b in zip(*ways, strict=False))
        else:
            decided = all(sure(bit) for pin, way in cell["port_directions"].items()
                          if way != "output" for bit in nets.get(pin, []))
        return out if decided else []

    waiting = dict.fromkeys(name for name, cell in net.cells.items() if cell.get("connections"))
    while waiting:
        name, _ = waiting.popitem()
        new = {bit for bit in settled(net.cells[name]) if isinstance(bit, int)} - known
        known |= new
        waiting.update(dict.fromkeys(reader for bit in new
                                     for reader, _, _ in net.readers.get(bit, ())))
    named: dict[Any, tuple[str, Any]] = {}
    for name, info in sorted(module.get("netnames", {}).items(),
                             key=lambda item: (item[1].get("hide_name", 0), len(item[0]), item[0])):
        for bit in info["bits"]:
            named.setdefault(bit, (name, info.get("attributes", {}).get("src")))
    found = {}
    for cell in flops:
        for bit in cell["connections"]["Q"]:
            if isinstance(bit, int) and bit not in known and bit in named:
                name, src = named[bit]
                found.setdefault(name, {"register": name, **_place(
                    cell.get("attributes", {}).get("src") or src)})
    return sorted(found.values(), key=lambda item: (item["file"] or "", item["line"] or 0,
                                                    item["register"]))


def start_verdict(report: dict[str, Any]) -> tuple[str, str]:
    """(status, detail) for build evidence. A person decides: a design may start by itself."""
    found = report.get("startValues") or []
    if not found:
        return "passed", "No register needs a start value that only an FPGA gives."
    names = [item["register"] + (" (maybe)" if item["maybe"] else "") for item in found]
    listed = ", ".join(names[:4]) + (f" and {len(names) - 4} more" if len(names) > 4 else "")
    one = len(names) == 1
    return "review", (f"{len(names)} register{'' if one else 's'} get{'s' * one} "
                      f"{'its' if one else 'their'} start value only in an FPGA: {listed}. In the "
                      f"chip {'it starts' if one else 'they start'} at random. Add a reset."
                      + (f" The first is in {found[0]['file']}, line {found[0]['line']}."
                         if found[0].get("file") else ""))


def analyze_netlist(netlist: dict[str, Any], top: str,
                    own_blocks: Collection[str] = ()) -> dict[str, Any]:
    """``own_blocks`` are cells of which only the pins are known. What leaves one starts there: a
    way through it would be a guess."""
    module = top_module(netlist["modules"], top)
    if module is None:
        raise ValueError(f"No module {top} in the elaborated netlist")
    names: dict[int, str] = {}
    own: dict[int, str] = {}  # without the ports: an output that shows a register is another name
    ports = module.get("ports", {})
    for name, info in sorted(module.get("netnames", {}).items(),
                             key=lambda item: (item[1].get("hide_name", 0), len(item[0]))):
        for index, bit in enumerate(info["bits"]):
            if isinstance(bit, int) and bit not in names:
                names[bit] = name if len(info["bits"]) == 1 else f"{name}[{index}]"
            if isinstance(bit, int) and name not in ports and not info.get("hide_name"):
                own.setdefault(bit, name)
    net = ClockNet(module, own_blocks)
    flops = {name: cell for name, cell in net.cells.items() if cell["type"] in FLOPS}

    def label(bit: Any) -> str:
        return names.get(bit, str(bit)) if isinstance(bit, int) else f"constant {bit}"

    def register(nets: Any) -> str | None:
        """A register by the net it drives (``count`` rather than ``$procdff$4``)."""
        return next((own[bit] for bit in nets if bit in own),
                    next((names[bit].split("[")[0] for bit in nets if bit in names), None))

    # What takes a value over at the edge of a clock: a register, and a port of a memory with a
    # clock. The write ports of a memory with the same clock are one.
    domain = {name: net.root(cell["connections"]["CLK"][0]) for name, cell in flops.items()
              if cell["connections"].get("CLK")}
    taken = {name: [*cell["connections"].get("D", []), *cell["connections"].get("EN", [])]
             for name, cell in flops.items()}
    called = {name: register(cell["connections"].get("Q", [])) or name
              for name, cell in flops.items()}
    given: dict[Any, tuple[str, Any]] = {}  # the bits that a memory gives: its name and the port
    for memory in net.memories:
        for ports, kind in ((memory.reads, "read"), (memory.writes, "write")):
            for port in ports:
                key = f"memory {memory.name}, {kind} {port.clock}"
                given.update((bit, (memory.name, key, port)) for bit in port.data)
                if port.clock is not None:
                    domain[key] = net.root(port.clock)
                    taken.setdefault(key, []).extend(port.inputs)
                    called[key] = register(port.data) or f"memory {memory.name}"

    def sources(bits: list) -> tuple[set[str], set[str]]:
        """The registers, and the memories, on which ``bits`` depend through logic."""
        found: set[str] = set()
        contents: set[str] = set()
        stack = [bit for bit in bits if isinstance(bit, int)]
        seen: set[int] = set()
        while stack:
            bit = stack.pop()
            if bit in seen or (bit not in net.driver and bit not in given):
                continue
            seen.add(bit)
            if bit in given:
                memory, key, port = given[bit]
                if port.clock is not None:
                    found.add(key)
                else:
                    contents.add(memory)
                    stack.extend(one for one in port.inputs if isinstance(one, int))
                continue
            name, cell, _, _ = net.driver[bit]
            if name in flops:
                found.add(name)
                continue
            for port_name, port_bits in cell["connections"].items():
                if cell.get("port_directions", {}).get(port_name, "input") != "output":
                    stack.extend(b for b in port_bits if isinstance(b, int))
        return found, contents

    def crossing(name: str, foreign: list[str]) -> dict[str, Any]:
        """How the register ``name`` takes over what comes from another clock, bit by bit."""
        here, cell, found, behind = domain[name], flops.get(name), set(), []
        # An enable on the first register, or a memory that takes the value over, is logic.
        direct = cell is not None and _constant(cell["connections"].get("EN", ["1"]))
        faults, second, shown = set(), set(), set()
        for at, bit in enumerate(cell["connections"].get("D", []) if cell else []):
            away = {src for src in sources([bit])[0] if domain.get(src) != here}
            if not away:
                continue
            found |= away
            source_bit, selects = net.way(bit)
            behind.append(source_bit)
            source, _, port, _ = net.driver.get(source_bit, (None, None, None, 0))
            choosing, held = sources(selects)
            direct = direct and port == "Q" and away == {source} and not held and all(
                domain.get(src) == here for src in choosing)
            follows, fault, seen = net.second(cell["connections"]["Q"][at],
                                              lambda other: domain.get(other) == here)
            faults.add(fault)
            second.add(follows)
            shown |= seen
        direct = direct and found == set(foreign)
        why = ("memory" if cell is None else "logic" if not direct else
               next((fault for fault in WHY if fault in faults), None))
        return {"to": called[name], "toClock": label(here),
                "from": sorted({called[src] for src in foreign}),
                "fromClock": sorted({label(domain.get(src)) for src in foreign}),
                "synchronised": not why and not shown, "logicBeforeCapture": not direct,
                "why": why or ("shown" if shown else None), "shownBy": [] if why else sorted(shown),
                "second": and_so_on(sorted({called[item] for item in second if item})),
                "bits": len(behind) or len(taken[name]), "gray": direct and net.gray(behind)}

    crossings = []
    readers: dict[tuple[str, Any], set[str]] = defaultdict(set)
    choosers = {memory.name: {domain[src] for port in memory.reads if port.clock is None
                              for src in sources(list(port.inputs))[0] if src in domain}
                for memory in net.memories}
    for name in taken:
        upstream, contents = sources(taken[name])
        # A word that resets the register is taken over, too: at once, without its clock.
        given_at_once = flops[name]["connections"] if name in flops else {}
        for memory in contents | sources([bit for pin in (*AT_ONCE, "AD")
                                          for bit in given_at_once.get(pin, [])])[1]:
            readers[memory, domain.get(name)].add(called[name])
        foreign = sorted(src for src in upstream if domain.get(src) != domain.get(name))
        if foreign and name in domain:
            crossings.append(crossing(name, foreign))
    for memory in net.memories:
        for port in memory.reads:
            if port.clock is not None:
                readers[memory.name, net.root(port.clock)].add(
                    register(port.data) or f"memory {memory.name}")
    links = [{"signal": source, "from": clock, "to": item["toClock"], "bits": item["bits"],
              "gray": item["gray"]}
             for item in crossings if item["synchronised"] or item["shownBy"]
             for source in item["from"] for clock in item["fromClock"]]
    memories, between = memory_report(net.memories, readers, net.root, label, links, choosers)

    known = set(domain.values())

    def made_from(clock: Any, before: frozenset = frozenset()) -> set:
        """The nets from which a clock is made, by gates and by registers. At the inputs of a gate
        a net that is a clock elsewhere is the clock, and the others only enable it. When there is
        none, any input can be the clock, and all of them count."""
        waiting, seen, clocks, ends = [clock], set(), set(), set()
        while waiting:
            bit = waiting.pop()
            if bit in seen or not isinstance(bit, int):
                continue
            seen.add(bit)
            by = net.driver[bit][1] if bit in net.driver else None
            if bit in known and bit != clock:
                clocks.add(bit)
            elif by is None:
                ends.add((bit, None))
            elif by["type"] in FLOPS:
                ends.add((bit, by["connections"]["CLK"][0]))
            else:
                waiting += [one for pin, bits in by["connections"].items()
                            if by.get("port_directions", {}).get(pin) != "output" for one in bits]
        before |= {clock}
        return set().union(*(made_from(bit, before) if bit not in before else {bit}
                             for bit in clocks)) if clocks else set().union(*(
            {bit} if by is None or by in before else made_from(by, before) for bit, by in ends))

    # A memory takes a value straight from another clock. A signal that goes between the two clocks
    # through two registers can keep the value still, as in a handshake, and so can two clocks that
    # are made from one: a person has to judge it. Else nothing in the design can, and the memory
    # also takes the value while it changes.
    origins = {label(bit): made_from(bit) for bit in known}
    for item in crossings:
        ways = [[link for link in links if {link["from"], link["to"]} == {clock, item["toClock"]}]
                for clock in item["fromClock"]]
        own = origins[item["toClock"]]
        shared = [origins[clock] & own for clock in item["fromClock"]]
        may = item["why"] == "memory" and all(
            way or same for way, same in zip(ways, shared, strict=True))
        item["held"] = {
            "signals": sum(ways, []),
            "madeFrom": sorted({label(bit) for bit in set().union(*shared)}),
            "sure": len(own) == 1 and all(origins[clock] == own for clock in item["fromClock"]),
        } if may else None

    resets = [{"register": called.get(item.cell, f"memory {item.cell}"),
               "clock": label(item.clock), "kind": item.kind,
               "inputs": sorted({label(pin) for pin in item.pins}),
               "from": sorted({called.get(source, source) for source, _ in item.foreign}),
               "fromClock": sorted({label(clock) for _, clock in item.foreign})}
              for item in net.resets() if item.kind not in {"step", "unknown"}]
    clocks = sorted({label(bit) for bit in domain.values()})
    return {"clocks": clocks, "flops": len(flops), "crossings": crossings,
            "memories": memories, "memoryCrossings": between,
            "notRead": net.not_read(register, own_blocks), "resets": resets,
            "startValues": start_values(module)}


def _memory_point(item: dict[str, Any]) -> str:
    where = f" ({item['file']}, line {item['line']})" if item.get("file") else ""
    clocks = (f"written by {and_so_on(item['writeClocks'])} and read by {item['readClock']}"
              if item["readClock"] else f"written by {and_so_on(item['writeClocks'])}")
    return (f"memory {item['memory']}{where} is {clocks}. A person must judge it: the structure "
            f"cannot show that a word is read only after it was written ({bridged(item)})")


def _not_read_point(items: list[dict[str, Any]]) -> str:
    said = [{"latch": f"latch {item['name']}",
             "block": f"{item['name']} of the type {item['type']}",
             "memory": f"memory {item['name']}, which is written without a clock"}.get(
                 item["kind"], f"cell {item['name']}")
            + (f" ({item['file']}, line {item['line']})" if item.get("file") else "")
            for item in items]
    # One name can stand for several cells: the words of a memory that became latches.
    return ("not read, so nothing is known about the clocks of "
            f"{and_so_on(list(dict.fromkeys(said)), 4)}")


def _bus_points(crossings: list[dict[str, Any]]) -> list[str]:
    """Several bits that cross together, each through its two registers."""
    buses = [item for item in crossings if item.get("bits", 1) > 1]
    gray = sorted({name for item in buses if item["gray"] for name in item["from"]})
    plain = sorted({name for item in buses if not item["gray"] for name in item["from"]})
    points = []
    if gray:
        behind = "number behind it moves" if len(gray) == 1 else "numbers behind them move"
        points.append(f"{and_so_on(gray)} cross{'es' * (len(gray) == 1)} in Gray code: confirm "
                      f"that the {behind} by one step at a time")
    if plain:
        points.append(f"no Gray code was found in {and_so_on(plain)}: the bits can arrive one "
                      "clock apart, so a wrong number can be taken over. Use Gray code, or confirm "
                      "that a handshake holds the value still or that the bits are no number")
    single = [item for item in crossings if item.get("bits", 1) == 1]
    if len(single) > 1:
        names = sorted({name for item in single for name in item["from"]})
        points.append(f"{len(single)} single bits cross on their own (from {and_so_on(names)}): "
                      "when they are one number, a wrong number can be taken over. Use Gray code "
                      "or a handshake for it, or confirm that they are no number")
    return points


def _shown_points(crossings: list[dict[str, Any]]) -> list[str]:
    """Crossings whose first register an output of the design shows, too. Two registers are there,
    so it is no missing synchroniser: a person has to judge who uses the output."""
    return ["the register " + shown_said(
                item["to"], item["second"], item["shownBy"], f"({item['toClock']}) takes "
                f"{and_so_on(item['from'])} ({and_so_on(item['fromClock'])}) over and ")
            for item in crossings if item.get("shownBy")]


def _held_points(crossings: list[dict[str, Any]]) -> list[str]:
    """Values that a memory takes straight from another clock, where a handshake can hold them."""
    points = []
    for item in crossings:
        if held := item.get("held"):
            ways = list(dict.fromkeys(f"{link['signal']} goes to {link['to']}"
                                      for link in held["signals"]))
            made = and_so_on(held["madeFrom"])
            points.append(
                f"{item['to']} ({item['toClock']}) takes {and_so_on(item['from'])} "
                f"({and_so_on(item['fromClock'])}) over with no register between them. Confirm "
                "that the value stands still at that moment"
                + (f", as after a handshake: {and_so_on(ways)}, through two registers in a row"
                   if ways else f": the two clocks are made from {made}, so the time between them "
                   "is fixed" if held["sure"] else
                   f": both clocks depend on {made}, and the time between them is fixed only when "
                   f"{'one of these' if held['madeFrom'][1:] else made} is the clock of both"))
    return points


def _reset_points(resets: list[dict[str, Any]]) -> list[str]:
    """Registers whose asynchronous reset does not end in step with their clock, by name."""
    points = []

    resets = sorted(resets, key=lambda item: item["register"])
    if pins := [item for item in resets if item["kind"] in {"pin", "gate"}]:
        straight = "straight " * all(item["kind"] == "pin" for item in pins)
        inputs = and_so_on(sorted({name for item in pins for name in item["inputs"]}))
        points.append(
            f"{len(pins)} register(s) reset asynchronously {straight}from input {inputs}: "
            f"{and_so_on([item['register'] for item in pins])}. This "
            "reset ends at any time. Bring its end to the clock with two registers in a row, or "
            "make sure on the board that the clock stands still while it ends")
    if others := [item for item in resets if item["kind"] == "clock"]:
        said = [f"{item['register']} ({item['clock']}) from {and_so_on(item['from'])} "
                f"({and_so_on(item['fromClock'])})" for item in others]
        points.append(
            f"{len(others)} register(s) reset asynchronously by another clock: {and_so_on(said)}. "
            "This check does not judge it: such a reset must end in step with the clock of the "
            "register")
    if made := [item for item in resets if item["kind"] == "logic"]:
        points.append(
            f"{len(made)} register(s) reset asynchronously by logic: "
            f"{and_so_on([item['register'] for item in made])}. Logic can switch for a moment "
            "while its inputs change, and that resets them, too. Let a register give the reset")
    return points


def verdict(report: dict[str, Any]) -> tuple[str, str]:
    """(status, detail) for build evidence. Whatever a person has to judge, or could not be read,
    is a review: only a design where nothing of that is found passes."""
    crossings = report["crossings"]
    unsafe = [c for c in crossings
              if not (c["synchronised"] or c.get("shownBy") or c.get("held"))]
    clocks = report["clocks"]
    parts = [f"{report['flops']} register(s) in {len(clocks)} clock domain(s) "
             f"({', '.join(clocks[:4]) or 'none'})"]
    if own_blocks := report.get("ownBlocks"):
        parts[0] += (f", without a look inside the own block{'s' * (len(own_blocks) > 1)} "
                     f"{', '.join(own_blocks)}")
    if said := memories_said(report):
        parts.append(said)
    judge = [*_shown_points(crossings), *_held_points(crossings),
             *(_memory_point(item) for item in report.get("memoryCrossings") or [])]
    if not_read := report.get("notRead"):
        judge.append(_not_read_point(not_read))
    judge += _reset_points(report.get("resets") or [])
    if unsafe:
        examples = "; ".join(
            f"{c['to']} ({c['toClock']}) from {', '.join(c['from'][:2])} "
            f"({', '.join(c['fromClock'])})" + (f", {WHY[c['why']][0]}" if c.get("why") else "")
            for c in unsafe[:3])
        return "failed", (f"{parts[0]}; {len(unsafe)} unsynchronised crossing(s): {examples}. "
                          "Take one bit over with two registers in a row and nothing between them, "
                          "several bits with a handshake or a FIFO."
                          + "".join(f" {point[0].upper()}{point[1:]}." for point in judge))
    if through := sum(c["synchronised"] for c in crossings):
        parts.append(f"{through} crossing(s), each through a two-flop synchroniser")
    if crossings:
        judge = [*_bus_points([c for c in crossings if not c.get("held")]), *judge]
    return "review" if judge else "passed", "; ".join([*parts, *judge]) + "."


async def analyze(project_root: Path, descriptor: dict, runtime: Any, write: Any,
                  cancel: asyncio.Event | None = None) -> dict[str, Any]:
    """Elaborate the top with Yosys in the runtime and analyse it. ``cancel``: ends Yosys, for a
    build that somebody stops."""
    design = descriptor["design"]
    sources = check_sources(str(project_root), descriptor, "yosys")
    names = " ".join(yosys_path(path) for path in sources.files)
    work = project_root / ".wafersmith" / "cdc"
    work.mkdir(parents=True, exist_ok=True)
    output = work / "elaborated.json"
    output.unlink(missing_ok=True)
    options = " ".join(compiler_options(design))
    script = (f"read_verilog -sv {options} {names}\n"
              f"hierarchy -top {design['top']}{top_options(for_chip(descriptor))}\n"
              "proc\nflatten\nopt_clean\n"
              f"write_json {output.relative_to(project_root).as_posix()}\n")
    write(work / "cdc.ys", script)
    lines: list[str] = []

    async def collect(line: str) -> None:
        if len(lines) < 400:
            lines.append(line)

    result = await runtime.run(["yosys", "-q", "-s", (work / "cdc.ys").relative_to(
        project_root).as_posix()], project_root, collect, cancel or asyncio.Event())
    if result.returncode != 0 or not output.is_file():
        raise ValueError("Yosys could not elaborate the design: "
                         + " ".join(line for line in lines if "ERROR" in line.upper())[-400:])
    report = analyze_netlist(json.loads(output.read_text(encoding="utf-8")), design["top"],
                             sources.own_blocks)
    if sources.own_blocks:
        report["ownBlocks"] = sources.own_blocks
    write(work / "report.json", json.dumps(report, indent=2) + "\n")
    return report
