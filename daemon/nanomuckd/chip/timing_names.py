"""A timing file for a chip with pads, made from the one of the design inside.

The build leaves out a timing file with the names of the inner ports (constraints.chip_timing). The
person can have the same file with the names of the pads: ``offer`` writes its text, and the window
shows it before anything is saved. The old file stays as it is.

Only the names change, with two exceptions. A clock without a name of its own is called after its
port: its line gets that name (``-name clk``), because the other lines of the file say it. And what
drives a port and what a port drives was said for a port deep inside the chip; at a pad it is the
world outside. These lines are left out, and the values of Chip & pads (I/O timing assumptions) take
their place: a pad with the load of one small gate would look faster than it is.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from nanomuckd.chip.planner import ChipPlan
from nanomuckd.constraints import GET_PORTS, port_names
from nanomuckd.timing_file import (
    code_of,
    command_end,
    one_line,
    read_inside,
    the_clock,
    unsure,
)

# Things inside the design: in the chip they have another name, and nothing here knows it.
INSIDE = re.compile(r"\b(?:get_pins|get_cells|get_nets|all_registers|current_instance)\b")
COMMAND = re.compile(r"[A-Za-z_]\w*")
OUTSIDE = {"set_load", "set_driving_cell", "set_input_transition", "set_drive"}
CLOCKS = {"create_clock", "create_generated_clock"}
NAMED = re.compile(r"(?<!\S)-n\w*")            # OpenSTA takes a shortened option too
SOURCE = re.compile(r"(?<!\S)-s\w*\s+\[\s*$")   # what a clock is made from is not its port
NAME = re.compile(r"([A-Za-z_]\w*)(?:\[(?:(\*)|(\d+)(?::(\d+))?)\])?")


def _pads(plan: ChipPlan, ports: dict[str, dict[str, Any]]) -> dict[str, str]:
    """The pin of the chip for each bit of the inner ports. The one that switches a pad between in
    and out has none."""
    found = {}
    for pad in plan.pads:
        for role, signal in pad.core.items():
            name = NAME.fullmatch(signal)
            if pad.port and role != "oe" and name and name[1] in ports:
                found[f"{name[1]}[{name[3] or 0}]"] = pad.port
    return found


def _bits(word: str, ports: dict[str, dict[str, Any]]) -> list[str] | None:
    match = NAME.fullmatch(word)
    if not match or match[1] not in ports:
        return None
    if match[3] is None:   # the name alone and name[*] are the whole port
        numbers = range(ports[match[1]].get("width", 1))
    else:
        first, last = int(match[3]), int(match[4] or match[3])
        numbers = range(first, last + 1) if first <= last else range(first, last - 1, -1)
    return [f"{match[1]}[{number}]" for number in numbers]


def _port_of(clock: str) -> str | None:
    """The first port of a line that makes a clock: OpenSTA calls the clock after it."""
    ports = (found for found in GET_PORTS.finditer(clock)
             if not SOURCE.search(clock[:found.start()]))
    words = [found[2].strip('{}"').replace("\\", "").split() for found in ports if found[2]]
    return words[0][0] if words and words[0] else None


def _commands(text: str, code: str) -> list[tuple[int, int]]:
    found, at = [], 0
    while at < len(code):
        if code[at] in " \t\r\n;":
            at += 1
            continue
        end = max(command_end(code, at), at + 1)
        found.append((at, end))
        at = end
    return found


def translate(text: str, plan: ChipPlan, ports: dict[str, dict[str, Any]],
              load_pf: float, driver: str) -> dict[str, Any] | None:
    """The text with the names of the pads, and the lines it leaves out. None: the file has more
    than plain names, or its clock comes in through no pad."""
    code = code_of(text)
    if port_names(text) is None or INSIDE.search(code):
        return None
    pads, mine = _pads(plan, ports), {pad.port for pad in plan.pads if pad.port}
    made, at, left, outside = [], 0, [], []
    for start, end in _commands(text, code):
        piece, names, gone = text[start:end], [], []

        def pins(match: re.Match[str], names: list[str] = names,
                 gone: list[str] = gone) -> str:
            group, new = match[2] or "", []
            for word in group.strip('{}"').replace("\\", "").split():
                if word in mine:
                    new.append(word)
                    continue
                bits = _bits(word, ports)
                new += [pads[bit] for bit in bits or [] if bit in pads]
                if bits is None or any(bit not in pads for bit in bits):
                    gone.append(word)
            new = list(dict.fromkeys(new))
            names.append(" ".join(new))
            return f"get_ports{match[1]} {{{' '.join(new)}}}"

        changed = GET_PORTS.sub(pins, piece)
        kind = found[0] if (found := COMMAND.match(piece)) else ""
        if kind in OUTSIDE or any(not one for one in names):
            if kind == "create_clock":
                return None
            shown = one_line(piece)
            (outside if kind in OUTSIDE else left).append(shown)
            changed = "# Not for the pads: " + shown
        elif gone:
            left.append(f"{', '.join(gone)} in: {one_line(piece)}")
        if kind in CLOCKS and changed.startswith(kind) and not NAMED.search(code[start:end]):
            port = _port_of(piece)
            if port is None or len(_bits(port, ports) or [port]) > 1:
                return None   # nothing here knows how this clock is called
            changed = f"{kind} -name {f'{{{port}}}' if '[' in port else port}{changed[len(kind):]}"
        made += [text[at:start], changed]
        at = end
    gate, _, pin = driver.partition("/")
    tail = ("\n# What drives the pads and what they drive, from Chip & pads (I/O timing).\n"
            f"set_driving_cell -lib_cell {gate} -pin {pin or 'X'} [all_inputs]\n"
            f"set_load {load_pf:g} [all_outputs]\n")
    return {"text": "".join(made) + text[at:].rstrip() + "\n" + tail, "left": left,
            "outside": bool(outside)}


def offer(root: str, sdc: str | None, plan: ChipPlan, ports: dict[str, dict[str, Any]],
          config: dict[str, Any]) -> dict[str, Any] | None:
    """The file for the pads, under a name that is free. ``config``: the settings of the chip build
    (planner.librelane_config), which hold the load and the driver of Chip & pads."""
    text = read_inside(root, sdc)
    if text is None:
        return None
    names = port_names(text)
    if names is None or names <= {pad.port for pad in plan.pads}:
        return None   # not known, or right already
    made = translate(text, plan, ports, float(config["OUTPUT_CAP_LOAD"]) / 1000,
                     config["SYNTH_DRIVING_CELL"])
    if made is None:
        return None
    path, number = f"constraints/{plan.top}.sdc", 1
    while (Path(root) / path).exists():
        number += 1
        path = f"constraints/{plan.top}_{number}.sdc"
    head = (f"# Timing of the chip {plan.top}, with the names of its pads.\n"
            f"# Written by NanoMuck from {sdc}. That file stays as it is.\n\n")
    clock = None if unsure(made["text"]) else the_clock(made["text"], plan.clock_port)
    return {**made, "from": sdc, "path": path, "text": head + made["text"],
            "periodNs": clock and clock.period}
