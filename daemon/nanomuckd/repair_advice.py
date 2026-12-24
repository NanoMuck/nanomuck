"""What to try next about slow wires and late paths, for a build whose repairs are known.

The general hints (CHECK_HINTS in overview.py) name the repairs after routing. In a build that had
them on they are no advice any more: this says so and names the next real choice. A slower clock
helps a path that is too slow, and does nothing for a wire with too many inputs.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from nanomuckd import repairs_ran, wire_load, wire_report
from nanomuckd.build_evidence import _read_json
from nanomuckd.timing_check import steps_of

# The repair that is there for a check, and how far beyond the limit the repairs after routing and
# after placement go.
SWITCHES = {"setup": repairs_ran.TIMING, "max_slew": repairs_ran.DESIGN,
            "max_cap": repairs_ran.DESIGN}
MARGINS = {"max_slew": ("GRT_DESIGN_REPAIR_MAX_SLEW_PCT", "DESIGN_REPAIR_MAX_SLEW_PCT"),
           "max_cap": ("GRT_DESIGN_REPAIR_MAX_CAP_PCT", "DESIGN_REPAIR_MAX_CAP_PCT")}
NAMES = 3      # registers that one sentence names
# LibreLane lets one signal drive at most 10 inputs. For that it puts chains of weak amplifiers into
# signals with more, and on the slowest path each of them costs time. Measured on SKY130 only.
FANOUT = "MAX_FANOUT_CONSTRAINT"
MEASURED = "sky130_fd_sc_hd"
MORE_INPUTS = 40
PATH_CHARACTERS = 200_000   # one path is far shorter, the whole report has megabytes
PART = re.compile(r"^\s*\d+(?:\s+[\d.]+){4} [\^v] (\S+)/\w+ \(", re.M)
# What the larger limit alone did in three designs (docs/characterization-and-signoff.md).
TRIALS = {"max_slew": "In three trial chips that alone left less than half of the slow edges.",
          "max_cap": "In two of three trial chips that alone left less than half of the loads that "
                     "are too big. In the third one it changed little."}
FILE_LIMIT = re.compile(r"^set_max_fanout ([\d.]+)", re.M)


def told(root: str | Path, build: dict[str, Any], check: dict[str, Any], hint: str | None,
         choices: str | None = None) -> dict[str, Any]:
    """``hint`` for a finding of ``build``, or a better one, with ``tried``: the switches of the
    repairs that did not solve it, ``wires``: how many wires the finding is about, and ``inputs``:
    where the limit stands that made the slowest path long. ``choices``: what is said about a
    clock that only some cases miss (timing_check.py)."""
    kind = check.get("id", "")
    usual = kind in SWITCHES and bool(hint) and (bool(choices) or _usual(kind, str(hint)))
    # One build gets one advice: when its late path asks for more inputs, "fewer inputs" for the
    # slow wires would send the person the other way. The larger limit helps these wires too.
    late = kind == "setup" or any(
        item.get("id") == "setup" and item.get("status") not in ("passed", "not_performed")
        for item in (build.get("buildEvidence") or {}).get("checks") or [])
    more = _more_inputs(steps_of(root, build)) if usual and late else None
    answer = _repairs(root, build, check, hint, choices, more)
    if more and kind == "setup":
        answer |= {"inputs": more[2],
                   "hint": f"{answer['hint']} {more[0]} They are there because {more[1]}"}
    return answer


def _more_inputs(run: Path) -> tuple[str, str, str] | None:
    """What the limit of inputs did to the slowest path, the limit with the number to try, and where
    it stands: in the settings or in the timing file of the project. None when it made at most one
    amplifier there."""
    used = _read_json(run / "resolved.json")
    if used.get("STD_CELL_LIBRARY") != MEASURED:
        return None
    limit, place, where = used.get(FANOUT), f"({FANOUT}). Try {MORE_INPUTS}.", "setting"
    if used.get("PNR_SDC_FILE"):
        written = sorted((file for file in run.glob("*-openroad-*/*.sdc")),
                         key=lambda file: int(file.parent.name.split("-")[0]))
        found = FILE_LIMIT.findall(written[-1].read_text("utf-8", "replace")) if written else []
        limit = float(found[-1]) if found else None
        place, where = f"(set_max_fanout in your timing file). Try {MORE_INPUTS} there.", "file"
    if not isinstance(limit, int | float) or limit >= MORE_INPUTS:
        return None
    parts = _slowest_path(run)
    added = sum(part.startswith("fanout") for part in parts)
    if added < 2:
        return None
    return (f"On the slowest path, {added} of {len(parts)} parts are amplifiers.",
            f"one signal may drive at most {limit:g} inputs {place}", where)


def _slowest_path(run: Path) -> list[str]:
    """The parts of the slowest path of the slowest case, without those of the clock."""
    at = "timing__setup__ws__corner:"
    for step in sorted(run.glob("*-openroad-stapostpnr"), reverse=True):
        metrics = _read_json(step / "state_out.json").get("metrics") or {}
        slacks = {name.removeprefix(at): slack for name, slack in metrics.items()
                  if name.startswith(at) and isinstance(slack, int | float)}
        if not slacks:
            continue
        try:
            with (step / min(slacks, key=slacks.__getitem__) / "max.rpt").open(
                    encoding="utf-8", errors="replace") as report:
                text = report.read(PATH_CHARACTERS)   # the paths stand in order, the worst first
        except OSError:
            continue
        path = text.partition("Startpoint:")[2].partition("Startpoint:")[0]
        return [part for part in PART.findall(path) if not part.startswith("clkbuf")]
    return []


def _repairs(root: str | Path, build: dict[str, Any], check: dict[str, Any], hint: str | None,
             choices: str | None, more: tuple[str, str, str] | None) -> dict[str, Any]:
    """The same with ``tried`` and ``wires``, and for slow wires with ``inputs``. ``more``: the
    slowest path of the build asks for a larger limit (``_more_inputs``)."""
    kind = check.get("id", "")
    answer: dict[str, Any] = {"hint": choices or hint}
    if kind not in SWITCHES or not hint:
        return answer
    run = steps_of(root, build)
    wires = []
    if kind in MARGINS:
        found = wire_report.of_run(run, quick=True)
        wires = [wire for wire in found.get("wires", []) if kind in wire["worst"]]
        if found["state"] == "read" and not wires and not found["unknown"].get(kind):
            return answer   # only pins of the pads: their load is outside the chip
        # The page with the wires shows the whole chip, never a block or a candidate.
        if wires and not (build.get("experiment") or (build.get("runOptions") or {}).get("block")):
            answer["wires"] = len(wires)
    first = ""
    if more and kind in MARGINS:
        first = f"Allow more inputs first, as for Setup timing: {more[1]} {TRIALS[kind]}"
        answer["inputs"] = more[2]
    if not repairs_ran.did_run(run, SWITCHES[kind]) or not (choices or _usual(kind, hint)):
        return answer | {"hint": f"{first} {hint}"} if first else answer
    answer["tried"] = [SWITCHES[kind]]
    if kind == "setup":
        answer["hint"] = (
            "The timing repair after routing was on in this build and did not solve it. "
            + (choices or "The clock is faster than the slowest path. Lengthen the clock period, "
               "or shorten the path: a register in its middle gives each part a clock period of "
               "its own. Timing paths shows the path."))
    elif first:
        answer["hint"] = (
            f"The repair after routing was on in this build and did not solve it. {first} Then "
            "build again. Only a wire that is still far over its limit after that needs fewer "
            "inputs. A slower clock does not repair this.")
    else:
        used = _read_json(run / "resolved.json")
        margins = ", or ".join(name + (f", now {used[name]:g}" if isinstance(
            used.get(name), int | float) else "") for name in MARGINS[kind])
        answer["hint"] = (
            "The repair after routing was on in this build and did not solve it. "
            f"{_fewer(wires, kind)} You can also try a larger repair margin ({margins}) "
            "in small steps. That is a try and no cure: its effect on this design is not measured "
            "yet. A slower clock does not repair this.")
    return answer


def _usual(kind: str, hint: str) -> bool:
    """Whether this is the general hint, and not one about a check that measured nothing."""
    from nanomuckd.overview import CHECK_HINTS  # it imports this module

    return hint == CHECK_HINTS[kind]


def _fewer(wires: list[dict[str, Any]], kind: str) -> str:
    """The way that works on the cause: a wire with fewer inputs, by its name and registers. A
    second copy of a register is no way: the synthesis joins registers that are equal."""
    way = ("In the source, split the signal into parts, or put a register in between: work it out "
           "one clock step earlier.")
    if not wires:
        return f"Give the wire fewer inputs to drive. {way}"
    worst = max(wires, key=lambda wire: wire_load.factor(
        wire["worst"][kind]["value"], wire["worst"][kind]["limit"]))
    net, names = worst["net"], worst["madeFrom"][:NAMES]
    more = " and others" if len(worst["madeFrom"]) > NAMES else ""
    made = "" if not names or names == [net] else f", made from {', '.join(names)}{more},"
    return (f"Give the worst wire fewer inputs: {net}{made} drives {worst['loads']} "
            f"input{'s' * (worst['loads'] != 1)}. {way}")
