"""Timing-constraint assistant: a starting SDC written from the design's real ports.

LibreLane's default constraints treat every input and output alike (a fixed percentage of
the clock period). That is a reasonable placeholder, but it is not your interface. This
writes an explicit, commented SDC with one line per port group so a beginner can see each
assumption and replace it with the timing of the devices the chip talks to. Build
acceptance (``constraints`` check) then reports unconstrained endpoints and missing delays
against this file.

``timing_text`` writes the file from the times that a person gave each port in Project settings.

A chip with pads has a top module of its own, and its pins have other names than the ports of
the design inside. ``chip_timing`` says whether a timing file names those pins.
"""

from __future__ import annotations

import math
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
CHIP_PIN_ENDING = "_pad"   # as chip/planner.py names the pin of a pad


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


UNCERTAINTY_NS, TRANSITION_NS, LOAD_PF = 0.25, 0.15, 0.033  # what LibreLane takes
IO_PERCENT, DERATE_PERCENT, FANOUT = 20, 5, 10


class Kit(NamedTuple):
    """What LibreLane's own timing file (scripts/base.sdc of 3.0.14) takes from a process kit."""

    transition_ns: float | None    # None: the kit names none, so that file sets none
    capacitance_pf: float | None
    driver: tuple[str, str]        # the gate that drives an input, and its output pin
    load_pf: float


# Read in config.tcl of each library in the pinned kits (sky130 8afc8346, IHP e73adb40). A kit that
# is not here, such as gf180mcuD, was not at hand: nothing is written or said for it.
KITS = {
    ("sky130A", "sky130_fd_sc_hd"): Kit(0.75, 0.2, ("sky130_fd_sc_hd__inv_2", "Y"), 0.033442),
    ("ihp-sg13g2", "sg13g2_stdcell"): Kit(None, None, ("sg13g2_buf_4", "X"), 0.006),
    ("ihp-sg13cmos5l", "sg13cmos5l_stdcell"): Kit(None, None, ("sg13cmos5l_buf_4", "X"), 0.006),
}


def usual_limits(pdk: str | None, scl: str | None) -> dict[str, str | None]:
    """The limits that LibreLane's own timing file sets, by the names of timing_file.LIMITS, with
    their value for this process. None: set, but the value of this process is not recorded here."""
    kit = KITS.get((pdk or "", scl or ""))
    if kit is None:
        return dict.fromkeys(("fanout", "derate", "driver", "load"))
    return {
        **({"transition": f"{kit.transition_ns:g} ns"} if kit.transition_ns else {}),
        **({"capacitance": f"{kit.capacitance_pf:g} pF"} if kit.capacitance_pf else {}),
        "fanout": "10 inputs", "derate": "5 %", "driver": kit.driver[0],
        "load": f"{kit.load_pf:.4g} pF"}


Overrides = dict[str, Any] | None   # ``asic.overrides`` of the project (Key parameters)


def _own(overrides: Overrides, name: str, usual: float) -> float:
    """The value of a limit in the build settings, else the usual one. LibreLane's own timing file
    takes it from there, and the project's file counts in its place: without it a limit that the
    person has set would be gone. Only a number gets into the file."""
    value = (overrides or {}).get(name)
    return value if (isinstance(value, int | float) and not isinstance(value, bool)
                     and 0 < value < math.inf) else usual


def _safety(overrides: Overrides) -> list[str]:
    """LibreLane's own timing file has these for every process, and ``_kit_limits`` for some; a
    project's file must not be softer there."""
    percent = _own(overrides, "TIME_DERATING_CONSTRAINT", DERATE_PERCENT)
    percent = percent if percent < 100 else DERATE_PERCENT
    fanout = _own(overrides, "MAX_FANOUT_CONSTRAINT", FANOUT)
    usual = (percent, fanout) == (DERATE_PERCENT, FANOUT)
    return [
        f"# Safety margin: count every delay as {percent:g} % faster and {percent:g} % slower, and "
        "let one output drive",
        f"# at most {fanout:g} inputs. " + (
            "The flow's own timing file sets the same, so keep them here." if usual else
            "Your build settings say so, and this file counts in their place."),
        f"set_timing_derate -early {1 - percent / 100:g}",
        f"set_timing_derate -late {1 + percent / 100:g}",
        f"set_max_fanout {fanout:g} [current_design]",
        "",
    ]


def _kit_limits(kit: Kit | None, overrides: Overrides) -> list[str]:
    edge = _own(overrides, "MAX_TRANSITION_CONSTRAINT", kit and kit.transition_ns or 0)
    charge = _own(overrides, "MAX_CAPACITANCE_CONSTRAINT", kit and kit.capacitance_pf or 0)
    lines = []
    if edge:
        lines += ["# How slow an edge may be: a slow edge makes the gate behind it late.",
                  f"set_max_transition {edge:g} [current_design]"]
    if charge:
        lines += ["# How much one output may charge: the wire and all inputs on it together.",
                  f"set_max_capacitance {charge:g} [current_design]"]
    return [*lines, ""] if lines else []


def _load(kit: Kit | None, overrides: Overrides, usual: float = LOAD_PF) -> float:
    """What each output drives, in pF. The settings have it in fF."""
    return _own(overrides, "OUTPUT_CAP_LOAD", 1000 * (kit.load_pf if kit else usual)) / 1000


PLAIN_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")


class TimingText(NamedTuple):
    """A timing file from the settings, and what it leaves out."""

    text: str
    clock: str | None = None       # what is wrong with the clock: then the file has no times
    without: tuple[str, ...] = ()  # inputs and outputs that nobody gave a time
    both_ways: tuple[str, ...] = ()  # the settings have no times for these
    strange: tuple[str, ...] = ()  # names in the settings that are no input or output


def timing_text(top: str, ports: dict[str, dict[str, Any]], clock: dict[str, Any] | None,
                config: dict[str, Any] | None = None, more_clocks: Collection[str] = (), *,
                pdk: str | None = None, scl: str | None = None,
                overrides: Overrides = None) -> TimingText:
    """The timing file from ``digitalVerification.constraints``. It invents no time: a port without
    one is named in the file and in the answer. ``more_clocks``: inputs that are clocks as well;
    the settings have a period for one clock only. ``pdk``, ``scl`` and ``overrides``: as in
    ``sdc_template``."""
    from nanomuckd.timing_check import speed  # it needs this module itself

    config, kit = config or {}, KITS.get((pdk or "", scl or ""))
    delays = config.get("ioDelays", {})
    port = (clock or {}).get("port", "")
    plain = {name: item for name, item in ports.items()
             if name != port and (name not in more_clocks or name in delays)}
    more = [name for name in more_clocks if name != port and name not in delays]
    without = tuple(name for name, item in plain.items()
                    if item["direction"] in {"input", "output"} and name not in delays)
    both_ways = tuple(name for name, item in plain.items() if item["direction"] == "inout")
    head = [f"# Timing constraints for {top}." if top else "# Timing constraints.",
            "# Written by NanoMuck from Project settings: the clock, its safety margins and the",
            '# table "Times outside the chip". Change them there and write this file again.', ""]
    problem = None
    if not clock:
        problem = "No clock configured in asic.clock"
    elif not PLAIN_NAME.fullmatch(port):
        problem = "Clock port needs manual Tcl quoting; no SDC generated"
    elif ports.get(port, {}).get("direction") != "input":
        problem = "Configured clock is not a top-level input"
    if problem:
        return TimingText("\n".join(head), problem, without, both_ways)
    period, margin = clock["periodNs"], config.get("uncertaintyNs", {})
    usual = _own(overrides, "CLOCK_UNCERTAINTY_CONSTRAINT", UNCERTAINTY_NS)
    edge = _own(overrides, "CLOCK_TRANSITION_CONSTRAINT", TRANSITION_NS)
    known = {name: item for name, item in plain.items()
             if name in delays and item["direction"] in {"input", "output"}
             and PLAIN_NAME.fullmatch(name)}
    lines = [*head, f"# Clock: {speed(period)} on {port}.",
             f"create_clock -name {port} -period {period:g} [get_ports {{{port}}}]",
             *(f"set_clock_uncertainty -{check} {margin.get(check, usual):g} "
               f"[get_clocks {{{port}}}]" for check in ("setup", "hold")),
             f"set_clock_transition {edge:g} [get_clocks {{{port}}}]", "", *_safety(overrides),
             *_kit_limits(kit, overrides)]
    load = _load(kit, overrides)
    said = {"input": ("# Inputs: after a clock edge a new value comes at the earliest (min) and at",
                      "# the latest (max)."),
            "output": ("# Outputs: the parts outside need the value this long before the next",
                       "# clock edge (max). With a min of 0 it may change right after the edge.")}
    for direction, about in said.items():
        group = [name for name, item in known.items() if item["direction"] == direction]
        if not group:
            continue
        lines += about
        for name in group:
            lines += [f"set_{direction}_delay -{limit} {delays[name][limit + 'Ns']:g} "
                      f"-clock [get_clocks {{{port}}}] {_ports([name], ports)}"
                      for limit in ("min", "max")]
        lines += ["# General value: how steep these signals are." if direction == "input" else
                  "# General value: what each output drives. A pad or a board needs more.",
                  f"set_input_transition {TRANSITION_NS:g} {_ports(group, ports)}"
                  if direction == "input" else f"set_load {load:g} {_ports(group, ports)}", ""]
    for names, why in ((more, "Clocks too. Write a create_clock line for each by hand"),
                       (without, "No times yet, so nothing checks them"),
                       (both_ways, "These go both ways. Write their lines by hand")):
        if names:
            lines += [f"# {why}:", *(f"#   {name}" for name in names), ""]
    return TimingText("\n".join(lines), None, without, both_ways,
                      tuple(name for name in delays if name not in known))


def _clock_lines(names: list[str], first: str) -> list[str]:
    """A prepared line for each further clock. As data of the first clock it would look timed."""
    if not names:
        return []
    return [f"# {name} is a clock too, and only you know its period." for name in names] + [
        "# A build is not accepted without it: write the period in ns for <ns>, and take the",
        "# sign # away.",
        *(f"#   create_clock -name {name} -period <ns> [get_ports {name}]" for name in names),
        f"# The inputs and outputs below are all timed from {first}. Change -clock for those",
        "# that belong to another clock. How the clocks fit together is not known here either.",
    ]


def more_clocks_said(names: Collection[str]) -> str:
    """What the window says after it made the file."""
    if not names:
        return ""
    return (f"{_some(names)} {'are clocks' if len(names) > 1 else 'is a clock'} too. NanoMuck does "
            f"not know {'their periods: write them' if len(names) > 1 else 'its period: write it'} "
            f"in the file, in the line{'s' * (len(names) > 1)} create_clock that "
            f"{'are' if len(names) > 1 else 'is'} prepared there.")


def sdc_template(top: str, ports: dict[str, dict[str, Any]], clock_port: str,
                 period_ns: float, *, io_percent: float = IO_PERCENT,
                 uncertainty_ns: float = UNCERTAINTY_NS, transition_ns: float = TRANSITION_NS,
                 load_pf: float = LOAD_PF, pdk: str | None = None, scl: str | None = None,
                 more_clocks: Collection[str] = (), overrides: Overrides = None) -> str:
    """``pdk`` and ``scl``: the process and its library. For a known one the file sets every limit
    that LibreLane's own timing file sets: this file takes its place, and they would be gone.
    ``overrides``: the build settings, whose limits would be gone too.
    ``more_clocks``: inputs that clock registers as well. Nobody gave their period."""
    from nanomuckd.timing_check import speed  # it needs this module itself

    if clock_port not in ports:
        raise ValueError(f"Clock port {clock_port} is not a port of {top}")
    kit = KITS.get((pdk or "", scl or ""))
    load_pf = _load(kit, overrides, load_pf)
    uncertainty_ns = _own(overrides, "CLOCK_UNCERTAINTY_CONSTRAINT", uncertainty_ns)
    edge_ns = _own(overrides, "CLOCK_TRANSITION_CONSTRAINT", transition_ns)
    usual, io_percent = io_percent, _own(overrides, "IO_DELAY_CONSTRAINT", io_percent)
    says = "LibreLane assumes" if io_percent == usual else "your build settings say"
    io_delay = round(period_ns * io_percent / 100, 4)
    inputs = [name for name, port in ports.items()
              if port["direction"] == "input" and name != clock_port]
    outputs = [name for name, port in ports.items() if port["direction"] == "output"]
    inouts = [name for name, port in ports.items() if port["direction"] == "inout"]
    resets = [name for name in inputs if name.lower() in RESET_NAMES]
    more = [name for name in inputs if name in more_clocks]
    resets = [name for name in resets if name not in more]
    data = [name for name in inputs if name not in resets and name not in more]
    lines = [
        f"# Timing constraints for {top}.",
        "# Written by NanoMuck as a starting point from the design's ports. Each value",
        "# below is an ASSUMPTION: replace it with the timing of the devices this chip",
        "# talks to. Build acceptance reports any port or register left unconstrained.",
        "",
        f"# Clock: {speed(period_ns)} on {clock_port}.",
        f"create_clock -name {clock_port} -period {period_ns:g} [get_ports {clock_port}]",
        *_clock_lines(more, clock_port),
        f"set_clock_uncertainty {uncertainty_ns:g} [all_clocks]",
        f"set_clock_transition {edge_ns:g} [all_clocks]",
        "",
        *_safety(overrides),
        *_kit_limits(kit, overrides),
    ]
    if kit:
        gate, pin = kit.driver
        lines += [
            f"# What drives each input: one gate of this process ({gate}). It decides how steep",
            "# the signals come in. A pad or a board drives in another way.",
            f"set_driving_cell -lib_cell {gate} -pin {pin} "
            f"{_ports([clock_port, *inputs, *inouts], ports)}",
            "",
        ]
    if data or inouts:
        group = data + inouts
        lines += [
            "# Inputs: how long after the clock edge the driving device's data is valid.",
            f"# Assumed {io_percent:g} % of the period ({io_delay:g} ns), as {says}.",
            f"set_input_delay -clock {clock_port} -max {io_delay:g} {_ports(group, ports)}",
            f"set_input_delay -clock {clock_port} -min 0 {_ports(group, ports)}",
            *([] if kit else [f"set_input_transition {transition_ns:g} {_ports(group, ports)}"]),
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
