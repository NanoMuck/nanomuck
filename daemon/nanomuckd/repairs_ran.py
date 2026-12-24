"""Which repair steps of a chip build really ran, and what each one says that it changed.

OpenROAD repairs a chip at four places of the flow. Each has a switch in the settings, and a build
can stop before it. The answer comes from the step folders and the settings that the build itself
has written (resolved.json), never from the project as it is now. A number that a step does not
record is None: never 0, and never "nothing to repair".
"""

from __future__ import annotations

import re
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from nanomuckd.build_evidence import _latest_step, _read_json, step_performed

DESIGN, TIMING = "RUN_POST_GRT_DESIGN_REPAIR", "RUN_POST_GRT_RESIZER_TIMING"
# The switch, the step, its name in words, and a step that comes after it in the flow.
STEPS = (
    ("RUN_POST_GPL_DESIGN_REPAIR", "openroad-repairdesignpostgpl",
     "Repair of the wires after placement", "openroad-detailedplacement"),
    ("RUN_POST_CTS_RESIZER_TIMING", "openroad-resizertimingpostcts",
     "Timing repair after the clock tree", "openroad-globalrouting"),
    (DESIGN, "openroad-repairdesignpostgrt",
     "Repair of the wires after routing", "openroad-detailedrouting"),
    (TIMING, "openroad-resizertimingpostgrt",
     "Timing repair after routing", "openroad-detailedrouting"),
)
MAX_LOG_BYTES = 30_000_000
MAX_LOG_LINES = 400_000

# What OpenROAD (rsz) writes at the end of a repair, in every version seen: 2024 to 2026.
_BUFFERS = re.compile(r"Inserted (\d+) (hold )?buffers(?: in \d+ nets|, \d+ to split loads)?\.")
_AT_PORTS = re.compile(r"Inserted (\d+) \S+ (?:input|output) buffers\.")
_NAMED = {"resized": re.compile(r"Resized (\d+) instances\b"),
          "copied": re.compile(r"Cloned (\d+) instances\b"),
          "swapped": re.compile(r"Swapped pins on (\d+) instances\b"),
          "removed": re.compile(r"Removed (\d+) buffers\b")}
# The same in the last row of its table. The column "Nets repaired" is no proof of a change: a
# repair with nine there had left the netlist as it was.
_COLUMNS = {"buffers": ("Buffers", "Inserted"), "resized": ("Resized",),
            "copied": ("Cloned", "Cloned Gates"), "swapped": ("Pin",), "removed": ("Removed",)}
_FOUND = re.compile(r"Found (\d+) (?:endpoints with )?(slew|capacitance|fanout|setup|hold) violat")
_FAULTS = {"slew": ("slow edge", "slow edges"),
           "capacitance": ("load that is too big", "loads that are too big"),
           "fanout": ("wire with too many inputs", "wires with too many inputs"),
           "setup": ("path that is too late", "paths that are too late"),
           "hold": ("path that is too early", "paths that are too early")}
_CLEAN = re.compile(r"No (setup|hold) violations found")
_LEFT = re.compile(r"Unable to repair all (setup|hold) ")
_FINAL = re.compile(r"\s*final \|")


@dataclass
class Repair:
    """``state``: "ran"; "stopped" when it began and did not end; "off" when its switch was off;
    "not_reached" when the build ended before it; "left_out" when the build went past it although
    its switch was on; "unknown" when nothing about it is recorded."""

    setting: str
    label: str
    state: str
    buffers: int | None = None
    resized: int | None = None
    left: tuple[str, ...] = ()    # "setup", "hold": it says itself that it could not repair all
    copied: int = 0
    swapped: int = 0              # gates with two of their inputs swapped
    removed: int = 0              # buffers taken out
    found: str = ""               # what it had to repair, in words

    @property
    def said(self) -> str:
        if self.state != "ran":
            return {"stopped": "It began and did not end.", "off": "It was off.",
                    "not_reached": "The build did not get that far.",
                    "left_out": "It was on, and this build left the step out."
                    }.get(self.state, "Not recorded.")
        parts = [text for number, text in (
            (self.buffers, f"{_count(self.buffers or 0, 'buffer')} put in"),
            (self.resized, f"{_count(self.resized or 0, 'gate')} made another size"),
            (self.copied, f"{_count(self.copied, 'gate')} copied"),
            (self.swapped, f"inputs swapped at {_count(self.swapped, 'gate')}"),
            (self.removed, f"{_count(self.removed, 'buffer')} taken out")) if number]
        if self.buffers is None or self.resized is None:
            said = (f"It ran{f' and found {self.found}' if self.found else ''}. "
                    "What it changed is not recorded.")
        elif parts:
            said = f"It ran: {', '.join(parts)}."
        elif self.found:
            said = f"It ran, found {self.found}, and changed nothing."
        else:
            said = f"It ran and {'changed nothing' if self.left else 'found nothing to change'}."
        kinds = {"setup": "too late", "hold": "too early"}
        if self.left:
            said += (" It says itself that it could not repair every path that is "
                     f"{' or '.join(kinds[kind] for kind in self.left)}.")
        return said

    def as_dict(self) -> dict[str, Any]:
        return {**asdict(self), "left": list(self.left), "said": self.said}


def _count(number: int, what: str) -> str:
    return f"{number:,} {what}{'s' * (number != 1)}"


def of_run(run: Path) -> list[Repair]:
    """The four repairs of the run folder of LibreLane, in the order of the flow."""
    resolved = _read_json(run / "resolved.json")
    return [_one(run, resolved.get(setting), setting, step, label, later)
            for setting, step, label, later in STEPS]


def _one(run: Path, switch: Any, setting: str, step: str, label: str, later: str) -> Repair:
    folder = _latest_step(run, step)
    if did_run(run, setting):
        return Repair(setting, label, "ran", **_changes(folder))
    if step_performed(folder):
        return Repair(setting, label, "stopped")
    if switch is False:
        return Repair(setting, label, "off")
    if switch is not True:
        return Repair(setting, label, "unknown")
    past = step_performed(_latest_step(run, later))
    return Repair(setting, label, "left_out" if past else "not_reached")


def _changes(folder: Path) -> dict[str, Any]:
    """The numbers of a Repair, what it found and what it could not repair, from the log of a step.
    The tool names only what it has changed, so zero is said only when the last row of its table,
    or its own sentence about both kinds of timing, says so."""
    named, table = dict.fromkeys(_COLUMNS, 0), dict.fromkeys(_COLUMNS, 0)
    at_ports, seen, rows, clean = 0, False, False, set()
    left: dict[str, None] = {}
    faults: dict[str, int] = {}
    columns: list[str] = []
    for line in _lines(folder):
        if found := _AT_PORTS.search(line):
            at_ports += int(found[1])
        elif found := _BUFFERS.search(line):
            named["buffers"] += int(found[1])
            seen = True
        elif hit := next(((key, found) for key, pattern in _NAMED.items()
                          if (found := pattern.search(line))), None):
            named[hit[0]] += int(hit[1][1])
            seen = True
        elif found := _FOUND.search(line):
            faults[found[2]] = max(faults.get(found[2], 0), int(found[1]))
        elif found := _LEFT.search(line):
            left[found[1]] = None
        elif found := _CLEAN.search(line):
            clean.add(found[1])
        elif _FINAL.match(line):
            row = dict(zip(columns, (cell.strip() for cell in line.split("|")), strict=False))
            for key, names in _COLUMNS.items():
                value = next((row[name] for name in names if name in row), "")
                if value.isdigit():
                    table[key] += int(value)
                    rows = True
        elif "Resized" in line and "Iter" in line:
            columns = [cell.strip() for cell in line.split("|")]
    what = [f"{faults[kind]:,} {words[faults[kind] != 1]}" for kind, words in _FAULTS.items()
            if faults.get(kind)]
    said = {"left": tuple(left), "found": " and ".join(filter(None, (
        ", ".join(what[:-1]), *what[-1:])))}
    if not (seen or rows or clean == {"setup", "hold"}):
        return said
    numbers = {key: max(named[key], table[key]) for key in _COLUMNS}
    return {**said, **numbers, "buffers": at_ports + numbers["buffers"]}


def _lines(folder: Path) -> list[str]:
    said: list[str] = []
    for log in sorted(folder.glob("*.log")):
        try:
            if log.stat().st_size > MAX_LOG_BYTES:
                continue
            with log.open(encoding="utf-8", errors="replace") as lines:
                said += [line for line in lines if "RSZ-" in line or "final |" in line
                         or "Resized |" in line]
        except OSError:
            continue
        if len(said) > MAX_LOG_LINES:
            break
    return said


def did_run(run: Path, setting: str) -> bool:
    """Whether this repair ran to its end. Reads no log, for a list that is asked for often."""
    folder = _latest_step(run, next(step for name, step, _, _ in STEPS if name == setting))
    return step_performed(folder) and (folder / "state_out.json").is_file()
