"""Clock-domain crossing (CDC) and reset structure, from the elaborated RTL.

Yosys elaborates and flattens the design (``proc; flatten``) and writes JSON. From that
netlist this finds:

* **clock domains**: the distinct nets that clock flip-flops (through buffers and
  inverters, so an inverted clock is the same domain);
* **crossings**: a flip-flop whose data input depends on a flip-flop of another domain;
* **synchronisers**: a crossing into flip-flop A with no logic in between, where A feeds
  only flip-flop B of the same domain, again with no logic (the two-flop synchroniser);
* **resets**: flip-flops with an asynchronous reset driven straight from an input port
  (its release is asynchronous to the clock unless it is synchronised);
* **start values**: registers with ``reg x = 0`` that nothing resets. An FPGA loads such a value
  when it is configured; a chip has no such moment.

It is structural: it cannot prove the protocol across a crossing (handshake, Gray code,
FIFO pointers), so multi-bit crossings are flagged for review even when every bit is
synchronised. Single-domain designs pass.
"""

from __future__ import annotations

import asyncio
import json
import re
from collections import Counter, defaultdict
from collections.abc import Collection
from pathlib import Path
from typing import Any

from nanomuckd.blocks import check_sources
from nanomuckd.hdl import compiler_options, yosys_path

FLOPS = {"$dff", "$dffe", "$adff", "$adffe", "$sdff", "$sdffe", "$sdffce", "$aldff",
         "$aldffe", "$dffsr", "$dffsre"}
TRANSPARENT = {"$buf", "$not", "$_BUF_", "$_NOT_", "$pos"}


RESET_PINS = ("ARST", "SRST", "ALOAD", "SET", "CLR")


def _constant(bits: list) -> bool:
    return bool(bits) and all(bit in ("0", "1") for bit in bits)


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
        if cell["type"] in {"$memwr", "$memwr_v2"}:
            memory = cell.get("parameters", {}).get("MEMID", "")
            written[memory] = written.get(memory, False) or _constant(cell["connections"]["DATA"])
    for cell in cells.values():
        memory = cell.get("parameters", {}).get("MEMID", "")
        if cell["type"] in {"$meminit", "$meminit_v2"} and memory in written:
            name = f"memory {memory.lstrip(chr(92))}"
            found.setdefault(name, {
                "register": name, "value": "", **_place(cell.get("attributes", {}).get("src", "")),
                "maybe": written[memory]})
    return [found[name] for name in sorted(found)]


def _place(src: str) -> dict[str, Any]:
    place = re.match(r"(.+?):(\d+)", src)
    return {"file": place[1] if place else None, "line": int(place[2]) if place else None}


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
    module = netlist["modules"].get(top) or next(
        (body for name, body in netlist["modules"].items()
         if name.startswith(f"$paramod\\{top}\\")), None)
    if module is None:
        raise ValueError(f"No module {top} in the elaborated netlist")
    names: dict[int, str] = {}
    for name, info in sorted(module.get("netnames", {}).items(),
                             key=lambda item: (item[1].get("hide_name", 0), len(item[0]))):
        for index, bit in enumerate(info["bits"]):
            if isinstance(bit, int) and bit not in names:
                names[bit] = name if len(info["bits"]) == 1 else f"{name}[{index}]"
    inputs = {bit for port in module.get("ports", {}).values() if port["direction"] == "input"
              for bit in port["bits"] if isinstance(bit, int)}
    driver: dict[int, tuple[str, dict]] = {}
    readers: dict[int, list[tuple[str, str]]] = defaultdict(list)
    cells = module.get("cells", {})
    for name, cell in cells.items():
        for port, bits in cell["connections"].items():
            direction = cell.get("port_directions", {}).get(port, "input")
            for bit in bits:
                if not isinstance(bit, int):
                    continue
                if direction == "output":
                    if cell["type"] not in own_blocks:
                        driver[bit] = (name, cell)
                else:
                    readers[bit].append((name, port))
    flops = {name: cell for name, cell in cells.items() if cell["type"] in FLOPS}

    def root(bit: Any) -> Any:
        """Follow buffers/inverters back to the clock's source net."""
        seen = set()
        while isinstance(bit, int) and bit in driver and bit not in seen:
            seen.add(bit)
            name, cell = driver[bit]
            if cell["type"] not in TRANSPARENT:
                break
            bit = next(iter(cell["connections"].get("A", [bit])), bit)
        return bit

    def label(bit: Any) -> str:
        return names.get(bit, str(bit)) if isinstance(bit, int) else f"constant {bit}"

    domain = {name: root(cell["connections"]["CLK"][0]) for name, cell in flops.items()
              if cell["connections"].get("CLK")}

    def register(flop: str) -> str:
        """A flip-flop by the register it drives (``count[3]`` rather than ``$procdff$4``)."""
        q = [bit for bit in flops[flop]["connections"].get("Q", []) if isinstance(bit, int)]
        return names.get(q[0], flop).split("[")[0] if q else flop

    def sources(bits: list) -> tuple[set[str], bool]:
        """Flip-flops feeding ``bits`` through combinational logic; True if any logic."""
        found: set[str] = set()
        logic = False
        stack = [bit for bit in bits if isinstance(bit, int)]
        seen: set[int] = set()
        while stack:
            bit = stack.pop()
            if bit in seen or bit not in driver:
                continue
            seen.add(bit)
            name, cell = driver[bit]
            if name in flops:
                found.add(name)
                continue
            if cell["type"] not in TRANSPARENT:
                logic = True
            for port, port_bits in cell["connections"].items():
                if cell.get("port_directions", {}).get(port, "input") != "output":
                    stack.extend(b for b in port_bits if isinstance(b, int))
        return found, logic

    crossings = []
    for name, cell in flops.items():
        data = list(cell["connections"].get("D", [])) + list(cell["connections"].get("EN", []))
        upstream, logic = sources(data)
        foreign = sorted(src for src in upstream if domain.get(src) != domain.get(name))
        if not foreign:
            continue
        synchronised = False
        if not logic and len(upstream) == 1:
            q_bits = [b for b in cell["connections"].get("Q", []) if isinstance(b, int)]
            loads = {reader for bit in q_bits for reader, _ in readers.get(bit, [])}
            synchronised = (len(loads) == 1 and next(iter(loads)) in flops
                            and domain.get(next(iter(loads))) == domain.get(name)
                            and not sources(flops[next(iter(loads))]["connections"]["D"])[1])
        crossings.append({
            "to": register(name), "toClock": label(domain.get(name)),
            "from": sorted({register(src) for src in foreign}),
            "fromClock": sorted({label(domain.get(src)) for src in foreign}),
            "synchronised": synchronised, "logicBeforeCapture": logic})

    resets = []
    for name, cell in flops.items():
        arst = cell["connections"].get("ARST")
        if arst and isinstance(arst[0], int) and root(arst[0]) in inputs:
            resets.append({"flop": register(name), "reset": label(root(arst[0]))})
    clocks = sorted({label(bit) for bit in domain.values()})
    return {"clocks": clocks, "flops": len(flops), "crossings": crossings,
            "asyncInputResets": sorted({entry["reset"] for entry in resets}),
            "asyncResetFlops": len(resets), "startValues": start_values(module)}


def verdict(report: dict[str, Any]) -> tuple[str, str]:
    """(status, detail) for build evidence."""
    crossings = report["crossings"]
    unsafe = [c for c in crossings if not c["synchronised"]]
    clocks = report["clocks"]
    parts = [f"{report['flops']} register(s) in {len(clocks)} clock domain(s) "
             f"({', '.join(clocks[:4]) or 'none'})"]
    if own_blocks := report.get("ownBlocks"):
        parts[0] += (f", without a look inside the own block{'s' * (len(own_blocks) > 1)} "
                     f"{', '.join(own_blocks)}")
    if unsafe:
        examples = "; ".join(f"{c['to']} ({c['toClock']}) from {', '.join(c['from'][:2])} "
                             f"({', '.join(c['fromClock'])})" for c in unsafe[:3])
        return "failed", (f"{parts[0]}; {len(unsafe)} unsynchronised crossing(s): {examples}. "
                          "Add a two-flop synchroniser (no logic between the domains) or a "
                          "handshake/FIFO.")
    status = "passed"
    if crossings:
        parts.append(f"{len(crossings)} crossing(s), each through a two-flop synchroniser")
        if len(crossings) > 1:
            status = "review"
            parts.append("several synchronised bits may form a bus: confirm it is Gray-coded "
                         "or qualified by a handshake")
    if report["asyncInputResets"]:
        status = "review" if status == "passed" else status
        parts.append(f"{report['asyncResetFlops']} register(s) reset asynchronously straight "
                     f"from input {', '.join(report['asyncInputResets'])}: its release must be "
                     "synchronous to the clock (synchronise it, or guarantee it on the board)")
    return status, "; ".join(parts) + "."


async def analyze(project_root: Path, descriptor: dict, runtime: Any,
                  write: Any) -> dict[str, Any]:
    """Elaborate the top with Yosys in the runtime and analyse it."""
    design = descriptor["design"]
    sources = check_sources(str(project_root), descriptor, "yosys")
    names = " ".join(yosys_path(path) for path in sources.files)
    work = project_root / ".wafersmith" / "cdc"
    work.mkdir(parents=True, exist_ok=True)
    output = work / "elaborated.json"
    output.unlink(missing_ok=True)
    options = " ".join(compiler_options(design))
    script = (f"read_verilog -sv {options} {names}\n"
              f"hierarchy -top {design['top']}\nproc\nflatten\nopt_clean\n"
              f"write_json {output.relative_to(project_root).as_posix()}\n")
    write(work / "cdc.ys", script)
    lines: list[str] = []

    async def collect(line: str) -> None:
        if len(lines) < 400:
            lines.append(line)

    result = await runtime.run(["yosys", "-q", "-s", (work / "cdc.ys").relative_to(
        project_root).as_posix()], project_root, collect, asyncio.Event())
    if result.returncode != 0 or not output.is_file():
        raise ValueError("Yosys could not elaborate the design: "
                         + " ".join(line for line in lines if "ERROR" in line.upper())[-400:])
    report = analyze_netlist(json.loads(output.read_text(encoding="utf-8")), design["top"],
                             sources.own_blocks)
    if sources.own_blocks:
        report["ownBlocks"] = sources.own_blocks
    write(work / "report.json", json.dumps(report, indent=2) + "\n")
    return report
