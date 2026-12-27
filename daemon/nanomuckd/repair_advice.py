"""What to try next about slow wires and late paths, for a build whose repairs are known.

The general hints (CHECK_HINTS in overview.py) name the repairs after routing. In a build that had
them on they are no advice any more: this says so and names the next real choice. A slower clock
helps a path that is too slow, and does nothing for a wire with too many inputs.
"""

from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any

from nanomuckd import repairs_ran, wire_compare, wire_load, wire_report
from nanomuckd.build_evidence import _read_json
from nanomuckd.timing_check import steps_of

# The repair that is there for a check, and how far below the limit the repair after routing aims.
SWITCHES = {"setup": repairs_ran.TIMING, "max_slew": repairs_ran.DESIGN,
            "max_cap": repairs_ran.DESIGN}
MARGINS = {"max_slew": "GRT_DESIGN_REPAIR_MAX_SLEW_PCT",
           "max_cap": "GRT_DESIGN_REPAIR_MAX_CAP_PCT"}
# The numbers that are offered, one build each. Nothing above the last one was measured.
STEPS = (20, 30, 40)
HARMS = {"max_slew": "40 removed every slow edge of one trial chip and made the worst edge of "
                     "another one slower.",
         "max_cap": "with 40, a trial chip had 4 wires with too much load in place of 2."}
FEWEST = {"max_slew": "slow wires", "max_cap": "wires with too much load"}
NAMES = 3      # registers that one sentence names
# LibreLane lets one signal drive at most 10 inputs. For that it puts chains of weak amplifiers into
# signals with more, and on the slowest path each of them costs time. Measured on SKY130 only.
FANOUT = "MAX_FANOUT_CONSTRAINT"
MEASURED = "sky130_fd_sc_hd"
MORE_INPUTS = 40
# The tools call an amplifier that they put in for this limit fanout76. When such gates drive the
# slow wires, a small step was enough: one small chip was built with 16 and with 20 in place of 10,
# and both builds had the same numbers.
SHARING = "fanout"
FEW_MORE = (16, 20, MORE_INPUTS)
PATH_CHARACTERS = 200_000   # one path is far shorter, the whole report has megabytes
PART = re.compile(r"^\s*\d+(?:\s+[\d.]+){4} [\^v] (\S+)/\w+ \(", re.M)
# What the larger limit alone did in three designs (docs/characterization-and-signoff.md).
TRIALS = {"max_slew": "In three trial chips that alone left less than half of the slow edges.",
          "max_cap": "In two of three trial chips that alone left less than half of the loads that "
                     "are too big. In the third one it changed little."}
SMALL_TRIAL = {"max_slew": "In one small trial chip that alone removed every slow edge.",
               "max_cap": "What that does to the loads is not measured."}
AT_ONCE = f"You can also go to {MORE_INPUTS} at once."
SAME_TRIAL = {
    "max_slew": "In one small trial chip 16 and 20 gave the same result, so 20 can be a build for "
                "nothing. In three trial chips 40 alone left less than half of the slow edges. "
                f"{AT_ONCE}",
    "max_cap": "What 20 does to the loads is not measured. In two of three trial chips 40 alone "
               "left less than half of the loads that are too big. In the third one it changed "
               f"little. {AT_ONCE}"}
FILE_LIMIT = re.compile(r"^set_max_fanout ([\d.]+)", re.M)


def told(root: str | Path, build: dict[str, Any], check: dict[str, Any], hint: str | None,
         choices: str | None = None) -> dict[str, Any]:
    """``hint`` for a finding of ``build``, or a better one, with ``tried``: the switches of the
    repairs that did not solve it, ``wires``: how many wires the finding is about, ``inputs``:
    where the limit stands that made the slowest path long or its wires slow, and ``margin``: the
    next number for the repair margin. ``choices``: what is said about a clock that only some cases
    miss (timing_check.py)."""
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
    limit, where = _input_limit(run)
    if limit is None or limit >= MORE_INPUTS:
        return None
    parts = _slowest_path(run)
    added = sum(part.startswith(SHARING) for part in parts)
    if added < 2:
        return None
    return (f"On the slowest path, {added} of {len(parts)} parts are amplifiers.",
            _limit_said(limit, where, MORE_INPUTS), where)


def _input_limit(run: Path) -> tuple[float | None, str]:
    """How many inputs one signal could drive in this build, and where that stands. None: there is
    no such number, or this library is not the one that was measured."""
    used = _read_json(run / "resolved.json")
    limit, where = used.get(FANOUT), "setting"
    if used.get("PNR_SDC_FILE"):
        written = sorted((file for file in run.glob("*-openroad-*/*.sdc")),
                         key=lambda file: int(file.parent.name.split("-")[0]))
        found = FILE_LIMIT.findall(written[-1].read_text("utf-8", "replace")) if written else []
        limit, where = float(found[-1]) if found else None, "file"
    good = used.get("STD_CELL_LIBRARY") == MEASURED and isinstance(limit, int | float)
    return (limit if good else None), where


def _limit_said(limit: float, where: str, number: int) -> str:
    place, there = (("set_max_fanout in your timing file", " there") if where == "file"
                    else (FANOUT, ""))
    return f"one signal may drive at most {limit:g} inputs ({place}). Try {number}{there}."


def _sharing(run: Path, wires: list[dict[str, Any]], kind: str) -> tuple[str, str] | None:
    """The same for slow wires whose driver is there only for this limit, with its reason: without
    the limit such a gate goes away. ``wires``: all of the build, so that the rows about the edges
    and about the loads say one thing. None when the gates of the design drive most slow wires."""
    slow = [wire for wire in wires if "max_slew" in wire["worst"]]
    shared = [wire for wire in slow if wire["driver"].startswith(SHARING)]
    if not shared or len(shared) * 2 < len(slow):
        return None
    limit, where = _input_limit(run)
    number = next((one for one in FEW_MORE if limit is not None and one > limit), None)
    if limit is None or number is None:
        return None
    trial = (TRIALS if number == MORE_INPUTS else SAME_TRIAL if limit >= FEW_MORE[0]
             else SMALL_TRIAL)[kind]
    asked = f"{_limit_said(limit, where, number)} {trial}"
    if kind != "max_slew":
        return f"Allow more inputs first, as for Max slew: {asked}", where
    worst = max(shared, key=lambda wire: wire_load.factor(
        wire["worst"]["max_slew"]["value"], wire["worst"]["max_slew"]["limit"]))
    gate = f"{worst['driver']}, the cell {wire_load.cell_words(worst['cell'])}"
    why = "a gate that the tools put in only to share a signal among many inputs."
    if len(shared) == 1:
        one = "the slow wire" if len(slow) == 1 else f"1 of {len(slow)} slow wires, {worst['net']},"
        said = f"{one} is driven by {gate}, {why} It is"
    else:
        # The finding beside it names the worst wire of all, which can be another one.
        many, which = (("all", "The worst one") if len(shared) == len(slow) else
                       (f"{len(shared)} of", f"The worst of these {len(shared)}"))
        said = (f"{many} {len(slow)} slow wires are driven by {why} {which} is {worst['net']}, "
                f"driven by {gate}. Such gates are")
    return f"Allow more inputs first: {said} there because {asked}", where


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
    """The same with ``tried`` and ``wires``, and for slow wires with ``inputs`` or ``margin``.
    ``more``: the slowest path of the build asks for a larger limit (``_more_inputs``)."""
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
    elif kind in MARGINS and _usual(kind, hint) and (
            sharing := _sharing(run, found.get("wires", []), kind)):
        first, answer["inputs"] = sharing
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
        answer["margin"], said = _margin(root, run, kind)
        if answer["margin"] is None:
            del answer["margin"]
        elif "wires" in answer:
            said += " The next build shows it: Show the wires compares both."
        else:
            said += " Build again and compare the two findings."
        answer["hint"] = " ".join(filter(None, (
            "The repair after routing was on in this build and did not solve it.",
            _fewer(wires, kind), said, "A slower clock does not repair this.")))
    return answer


def _margin(root: str | Path, run: Path, kind: str) -> tuple[int | None, str]:
    """The next number for the repair margin and what is said about it. A step up first; after the
    largest one a smaller one is left. A number that a build of this chip had is never offered
    again: such a build takes long and shows nothing new."""
    name = MARGINS[kind]
    used = _read_json(run / "resolved.json")
    now = used.get(name)
    if not isinstance(now, int | float):
        return None, ""
    tried = {now, *_margins_tried(root, used, name)}
    left = [number for number in STEPS if number not in tried]
    if not left:
        *most, last = (f"{number:g}" for number in sorted(tried))
        return None, (f"The repair margins {', '.join(most)} and {last} were tried for this chip "
                      f"already ({name}). Keep the one with the fewest {FEWEST[kind]}.")
    number = next((one for one in left if one > now), left[0])
    return number, (f"You can also try a repair margin of {number} ({name}, now {now:g}). It can "
                    f"help or harm: {HARMS[kind]}")


def _margins_tried(root: str | Path, chip: dict[str, Any], name: str) -> set[float]:
    """The margins of every kept build of this chip whose repair after routing ran and that was
    timed with its wires afterwards: only such a build has shown what its number does."""
    tried = set()
    for file in Path(root).glob(".wafersmith/runs/asic-*/design/runs/asic-*/resolved.json"):
        try:
            seen = file.stat()
            used = _margins_of(file, (seen.st_mtime_ns, seen.st_size))
        except (OSError, ValueError, AttributeError):
            continue
        if (isinstance(used[name], int | float)
                and all(used[key] == chip.get(key) for key in wire_compare.SAME_CHIP)
                and repairs_ran.did_run(file.parent, repairs_ran.DESIGN)
                and any(file.parent.glob(f"{wire_load.STEP}/state_out.json"))):
            tried.add(used[name])
    return tried


@lru_cache(maxsize=256)     # the list of problems is asked for often, and these files are large
def _margins_of(file: Path, _stamp: tuple[int, int]) -> dict[str, Any]:
    used = json.loads(file.read_text(encoding="utf-8"))
    return {key: used.get(key) for key in (*wire_compare.SAME_CHIP, *MARGINS.values())}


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
