"""Timing-constraint assistant: a starting SDC written from the design's real ports.

LibreLane's default constraints treat every input and output alike (a fixed percentage of
the clock period). That is a reasonable placeholder, but it is not your interface. This
writes an explicit, commented SDC with one line per port group so a beginner can see each
assumption and replace it with the timing of the devices the chip talks to. Build
acceptance (``constraints`` check) then reports unconstrained endpoints and missing delays
against this file.

A chip with pads has a top module of its own, and its pins have other names than the ports of
the design inside. ``chip_timing`` says whether a timing file names those pins.
"""

from __future__ import annotations

import re
from collections.abc import Collection
from typing import Any, NamedTuple

RESET_NAMES = ("rst", "reset", "rst_n", "reset_n", "rstn", "resetn", "nrst", "nreset")


# Commands that give a file more than plain lines: which names it uses is then not known.
MORE_TCL = re.compile(r"(?:^|[;{\[])\s*(?:foreach|for|while|if|proc|eval|source)\s", re.MULTILINE)
GET_PORTS = re.compile(r"""\bget_ports\b((?:[ \t]+-\w+)*)[ \t]*
                           (\{[^{}]*\}|"[^"]*"|[^\s;"{}\[\]]+(?:\[[^\s\]]*\])*)?""", re.VERBOSE)
PORT_NAME = re.compile(r"([A-Za-z_]\w*)(?:\[(?:\*|\d+(?::\d+)?)\])*")


def port_names(sdc: str) -> set[str] | None:
    """The ports that an SDC file names in get_ports, without their bits. None: not known,
    because it names none or uses variables, patterns or loops."""
    text = re.sub(r"\\\r?\n", " ", sdc)
    text = re.sub(r"(^|;)[ \t]*#.*$", "", text, flags=re.MULTILINE)
    if MORE_TCL.search(text):
        return None
    names: set[str] = set()
    for option, group in GET_PORTS.findall(text):
        words = group.strip('{}"').replace("\\", "").split()
        found = [PORT_NAME.fullmatch(word) for word in words]
        if set(option.split()) - {"-quiet"} or not words or None in found:
            return None
        names.update(match[1] for match in found if match)
    return names or None


# These words also tell the window which advice helps (app/src/ide/problemFixes.ts).
NOT_PINS = "does not name the pins of the chip"


class ChipTiming(NamedTuple):
    """Whether a chip with pads is built with the project's timing file."""

    used: bool
    note: str | None = None    # for the window and the log
    record: str | None = None  # for the record of the build


def _some(names: Collection[str]) -> str:
    listed = list(names)
    return ", ".join(listed[:4]) + (f" and {len(listed) - 4} more" if len(listed) > 4 else "")


def chip_timing(name: str, sdc: str, pins: Collection[str], clock: bool = True) -> ChipTiming:
    """``name``: the timing file ``sdc`` in the project; ``pins``: the ports of the chip;
    ``clock``: one of them is its clock pin.

    A file for the ports of the inner design would leave the whole chip without a clock."""
    names = port_names(sdc)
    if names is None:
        return ChipTiming(True, f"The names in {name} could not be compared with the pins of the "
                                "chip. The build uses the file as it is.")
    if other := sorted(names - set(pins)):
        return ChipTiming(
            False, f"{name} names {_some(other)}. The pins of the chip have other names: "
                   f"{_some(pins)}. So the build does not use this file. It uses the "
                   f"{'clock and the ' if clock else ''}I/O timing of Chip & pads.",
            f"generic ({name} {NOT_PINS})")
    return ChipTiming(True)


def unused_timing(record: str | None) -> str | None:
    """The timing file that a build left out, from its record. None: it left none out."""
    match = re.fullmatch(rf"generic \((.+) {NOT_PINS}\)", record or "")
    return match[1] if match else None


def _ports(names: list[str], ports: dict[str, dict[str, Any]]) -> str:
    """get_ports for a group: buses as name[*], so every bit is covered."""
    spelled = [f"{name}[*]" if ports[name].get("width", 1) > 1 else name for name in names]
    return "[get_ports {" + " ".join(spelled) + "}]"


def sdc_template(top: str, ports: dict[str, dict[str, Any]], clock_port: str,
                 period_ns: float, *, io_percent: float = 20, uncertainty_ns: float = 0.25,
                 transition_ns: float = 0.15, load_pf: float = 0.033) -> str:
    if clock_port not in ports:
        raise ValueError(f"Clock port {clock_port} is not a port of {top}")
    io_delay = round(period_ns * io_percent / 100, 4)
    inputs = [name for name, port in ports.items()
              if port["direction"] == "input" and name != clock_port]
    outputs = [name for name, port in ports.items() if port["direction"] == "output"]
    inouts = [name for name, port in ports.items() if port["direction"] == "inout"]
    resets = [name for name in inputs if name.lower() in RESET_NAMES]
    data = [name for name in inputs if name not in resets]
    lines = [
        f"# Timing constraints for {top}.",
        "# Written by NanoMuck as a starting point from the design's ports. Each value",
        "# below is an ASSUMPTION: replace it with the timing of the devices this chip",
        "# talks to. Build acceptance reports any port or register left unconstrained.",
        "",
        f"# Clock: {1000 / period_ns:.4g} MHz on {clock_port}.",
        f"create_clock -name {clock_port} -period {period_ns:g} [get_ports {clock_port}]",
        f"set_clock_uncertainty {uncertainty_ns:g} [all_clocks]",
        f"set_clock_transition {transition_ns:g} [all_clocks]",
        "",
        "# Safety margin: count every delay as 5 % faster and 5 % slower, and let one output drive",
        "# at most 10 inputs. The flow's own timing file sets the same two, so keep them here.",
        "set_timing_derate -early 0.95",
        "set_timing_derate -late 1.05",
        "set_max_fanout 10 [current_design]",
        "",
    ]
    if data or inouts:
        group = data + inouts
        lines += [
            "# Inputs: how long after the clock edge the driving device's data is valid.",
            f"# Assumed {io_percent:g} % of the period ({io_delay:g} ns), as LibreLane assumes.",
            f"set_input_delay -clock {clock_port} -max {io_delay:g} {_ports(group, ports)}",
            f"set_input_delay -clock {clock_port} -min 0 {_ports(group, ports)}",
            f"set_input_transition {transition_ns:g} {_ports(group, ports)}",
            "",
        ]
    if resets:
        lines += [
            "# Reset: timed like any input here. If the reset is asynchronous to the clock and",
            "# synchronised inside the design, replace these with:",
            f"#   set_false_path -from {_ports(resets, ports)}",
            f"set_input_delay -clock {clock_port} -max {io_delay:g} {_ports(resets, ports)}",
            f"set_input_delay -clock {clock_port} -min 0 {_ports(resets, ports)}",
            "",
        ]
    if outputs or inouts:
        group = outputs + inouts
        lines += [
            "# Outputs: the setup time (max) and hold time (min) the receiving device needs.",
            f"# Assumed {io_percent:g} % of the period ({io_delay:g} ns) setup and 0 ns hold.",
            f"set_output_delay -clock {clock_port} -max {io_delay:g} {_ports(group, ports)}",
            f"set_output_delay -clock {clock_port} -min 0 {_ports(group, ports)}",
            f"# Load on each output: {load_pf * 1000:g} fF (a pad or a short board trace is",
            "# much larger; use the real value).",
            f"set_load {load_pf:g} {_ports(group, ports)}",
            "",
        ]
    return "\n".join(lines)
