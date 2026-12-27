"""The slowest path of a timing step, in the names of the source and with what it is made of.

OpenSTA calls a register by the name that the synthesis gave its gate (_6989_). The source knows it
by the wire at its output, which the netlist of the synthesis has, and the report too where a path
begins. All the rest is counted in the report: how many gates stand in a row, which signals drive
many inputs, and how much of the period belongs to the world outside the chip.
"""

from __future__ import annotations

import re
from functools import lru_cache
from pathlib import Path
from typing import Any

MAX_BYTES = 64_000_000   # the report of a big chip has 13 MB
SLACK = re.compile(rb"^[ \t]*([-+]?\d+(?:\.\d+)?)[ \t]+slack\b", re.M)
# Fan-out, load, slope, delay, time, edge, pin and gate of an output.
DRIVES = re.compile(r"\s*(\d+)(?:\s+-?[\d.]+){2}\s+(-?[\d.]+)\s+-?[\d.]+\s+[v^]\s+(\S+) \(\S+\)\s*")
NET = re.compile(r"\s+(\S+) \(net\)\s*")
OUTSIDE = re.compile(r"\s*(-?[\d.]+)\s+-?[\d.]+(?:\s+[v^])?\s+(?:in|out)put external delay\s*")
MADE = re.compile(r"_\d+_")   # a name that the synthesis made
# "... clocked by clk", "... clocked by clk'" and "recovery check against rising-edge clock clk".
CLOCKED = re.compile(r"\bclock(?:ed by)? ([^\s']+)'?$")
OUTPUT = re.compile(rb"\.(QN?|Q_N)\(\s*(?:\\(\S+)\s*(\[\d+\])?|([\w$]+(?:\[\d+\])?))\s*\)")
MANY = 20    # inputs behind one gate. The tools aim at 10 or fewer (MAX_FANOUT_CONSTRAINT)
LONG = 10    # gates in a row, from where on it is worth a word
PART = 0.1   # of the time of the path: what takes less is no cause


def _stamp(path: Path | None) -> tuple[str, int, int] | None:
    try:
        found = path.stat() if path else None
    except OSError:
        return None
    return (str(path), found.st_mtime_ns, found.st_size) if found and (
        found.st_size <= MAX_BYTES) else None


def describe(step: Path, corner: str, report: str = "max.rpt") -> dict[str, Any] | None:
    """The path with the smallest slack that this step reported for a case. None: it is not there.
    ``step``: the folder of the timing step. ``report``: min.rpt has the paths that are too fast."""
    netlist = next(iter(sorted(step.parent.glob("*-yosys-*/*.nl.v"))), None)
    seen = _stamp(step / corner / report)
    return _read(seen, _stamp(netlist)) if seen else None


def amplifiers_are_enough(step: Path, corner: str) -> bool:
    """Whether every late path of this case would keep the clock without the time of its signals
    that drive many inputs. The slowest one alone does not say it."""
    seen = _stamp(step / corner / "max.rpt")
    return bool(seen) and _repairable(seen)


@lru_cache(maxsize=16)
def _repairable(report: tuple[str, int, int]) -> bool:
    try:
        content = Path(report[0]).read_bytes()
    except OSError:
        return False
    late = [one for one in SLACK.finditer(content) if float(one[1]) < 0]
    for one in late:
        start = content.rfind(b"Startpoint:", 0, one.start())
        path = parse(content[start:one.end()].decode(errors="replace")) if start >= 0 else None
        if path is None or path["wideNs"] < -float(one[1]):
            return False
    return bool(late)


@lru_cache(maxsize=16)   # a finished step does not change, and the overview asks again and again
def _read(report: tuple[str, int, int], netlist: tuple[str, int, int] | None
          ) -> dict[str, Any] | None:
    try:
        content = Path(report[0]).read_bytes()
        lowest = min(SLACK.finditer(content), key=lambda one: float(one[1]), default=None)
        start = content.rfind(b"Startpoint:", 0, lowest.start()) if lowest else -1
        if start < 0:
            return None
        text = content[start:lowest.end()].decode(errors="replace")
        gates = Path(netlist[0]).read_bytes() if netlist else b""
    except OSError:
        return None
    return parse(text, gates)


def parse(text: str, netlist: bytes = b"") -> dict[str, Any] | None:
    """``text``: one path of the report, from its Startpoint to its slack. ``clocks``: what the
    tools call the clock of its first and of its last end, once when it is the same. ``pins``: the
    "input" where it begins and the "output" where it ends, when these are pins of the chip."""
    # Behind a long name the words stand in the next line.
    ends = [re.search(rf"^{what}: (\S+)(?:\s+\((.*)\))?", text, re.M)
            for what in ("Startpoint", "Endpoint")]
    if not all(ends):
        return None
    first, last = ends[0][1], ends[1][1]   # type: ignore[index]
    lines = text.partition("data arrival time")[0].splitlines()
    drives = [(at, found) for at, line in enumerate(lines) if (found := DRIVES.fullmatch(line))]
    # Behind the layout a path begins with the gates of the clock tree. They are no part of it.
    begin = next((at for at, found in drives if found[3] == first
                  or found[3].startswith(f"{first}/")), 0)
    drives = [(at, found) for at, found in drives if at >= begin]
    seen = next((found[1] for line in lines[begin + 1:begin + 2]
                 if (found := NET.fullmatch(line))), None)
    wide = [found for _, found in drives if int(found[1]) >= MANY]
    one = next((at for at, found in drives if found in wide), None) if len(wide) == 1 else None
    name = NET.fullmatch(lines[one + 1]) if one is not None and one + 1 < len(lines) else None
    clocks = [found[1] for one in ends if (found := CLOCKED.search(one[2] or ""))]  # type: ignore[index]
    return {"clocks": list(dict.fromkeys(clocks)),
            "pins": {kind: one[1] for kind, one in zip(("input", "output"), ends, strict=True)
                     if (one[2] or "").startswith(f"{kind} port")},   # type: ignore[index]
            "from": _end(first, ends[0][2] or "", netlist, seen),   # type: ignore[index]
            "to": _end(last, ends[1][2] or "", netlist),            # type: ignore[index]
            "gates": sum("/" in found[3] and not found[3].startswith(f"{first}/")
                         for _, found in drives),
            "ns": sum(float(found[2]) for _, found in drives),
            "wide": len(wide), "inputs": max((int(found[1]) for found in wide), default=0),
            "wideNs": sum(float(found[2]) for found in wide),
            "signal": name[1] if name and not MADE.fullmatch(name[1]) else None,
            "outsideNs": sum(abs(float(found[1])) for line in text.splitlines()
                             if (found := OUTSIDE.fullmatch(line)))}


def _end(name: str, what: str, netlist: bytes, seen: str | None = None) -> str:
    """One end of the path in words. ``seen``: the wire that the report shows behind it."""
    for kind in ("input", "output"):
        if what.startswith(f"{kind} port"):
            return f"the {kind} {name}"
    if not MADE.fullmatch(name.rpartition("/")[2]):
        return name   # a register or a block that the source names itself
    wire = _wire(name, netlist) or (seen if seen and not MADE.fullmatch(seen) else None)
    return f"the register {wire}" if wire else "a register without a name of its own"


def _wire(gate: str, netlist: bytes) -> str | None:
    """The name in the source of the wire at the output of a register."""
    at = netlist.find(f" {gate} (".encode())
    if at < 0:
        return None
    found = {pin: ((escaped or b"") + (bit or b"") or plain).decode(errors="replace")
             for pin, escaped, bit, plain in OUTPUT.findall(netlist, at, netlist.find(b");", at))}
    return next((found[pin] for pin in (b"Q", b"QN", b"Q_N")
                 if pin in found and not MADE.fullmatch(found[pin])), None)


def words(path: dict[str, Any], late: bool, routed: bool = False) -> str:
    """The path in short sentences. What it is made of is said when it is ``late``."""
    gates, wide, inputs = path["gates"], path["wide"], path["inputs"]
    through = f", through {gates} gate{'s' * (gates > 1)}" + " in a row" * (gates > 1)
    said = [f"The slowest path goes from {path['from']} to {path['to']}{through * bool(gates)}."]
    if not late:
        return said[0]
    if gates >= LONG:
        said.append("So many gates usually come from a wide addition, a multiplication or many "
                    "conditions in one clock period.")
    if wide and path["wideNs"] >= PART * path["ns"]:
        whose = (f"The signal {path['signal']}" if path["signal"] else "One signal on this path"
                 ) + f" drives {inputs} inputs"
        if wide > 1:
            whose = f"{wide} signals on this path drive many inputs, up to {inputs}"
        said.append(f"{whose}, which takes {path['wideNs']:.1f} ns.")
        if not routed:
            said.append("The build puts amplifiers there.")
    if path["outsideNs"]:
        said.append(f"{path['outsideNs']:.3g} ns of the period belong to what is outside the chip "
                    "(input and output delay).")
    return " ".join(said)
