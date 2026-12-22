"""Cells to leave out of a build (LibreLane's EXTRA_EXCLUDED_CELLS), chosen from a list.

The names come from the project's own cell library: its timing file (Liberty) at the typical corner
lists every cell with its area and the function of its outputs. The timing reports of the newest
ASIC build with timing after layout add what a beginner cannot know in advance: which cells stood on
the slowest paths, with the longest delay of one step, and how often each cell is in the chip.
"""

from __future__ import annotations

import asyncio
import re
from pathlib import Path
from typing import Any, NamedTuple

from nanomuckd import tools
from nanomuckd.job_records import read_record, readable
from nanomuckd.projects import ProjectError
from nanomuckd.runtime import Runtime

# One line per cell: name, area, the functions of its outputs. Liberty files hold several MB.
LISTING = r"""
/^[ \t]*cell[ \t]*\(/ { if (name != "") print name "\t" area "\t" functions;
  name = $0; sub(/^[ \t]*cell[ \t]*\([ \t]*"?/, "", name);
  sub(/"?[ \t]*\).*$/, "", name);
  area = ""; functions = ""; next }
name != "" && area == "" && /^[ \t]*area[ \t]*:/ {
  area = $0; sub(/^[^:]*:[ \t]*/, "", area); sub(/[ \t;]*$/, "", area) }
name != "" && /^[ \t]*function[ \t]*:/ {
  f = $0; sub(/^[^:]*:[ \t]*"?/, "", f); sub(/"?[ \t;]*$/, "", f);
  functions = functions (functions == "" ? "" : " ; ") f }
END { if (name != "") print name "\t" area "\t" functions }
"""
STEP = re.compile(r"^\s*(?P<numbers>(?:-?\d+(?:\.\d+)?\s+)+)[\^v]\s+\S+\s+"
                  r"\((?P<cell>[^()\s]+)\)\s*$")
COUNT = re.compile(r"^\W*(?P<cell>[A-Za-z0-9_$]+)\s*\W+\s*(?P<count>\d+)\s*\W*$")

KINDS = [  # name (after the library prefix) → what the cell is and does, in plain words
    (r"^clkinv", "an inverter for clock nets", ""), (r"^clkbuf", "a buffer for clock nets", ""),
    (r"^(icg|clkgate|dlclkp|sdlclkp)", "a clock gate", "it lets the clock through when enabled"),
    (r"^inv", "an inverter", ""), (r"^buf", "a buffer", "it drives a long wire or many inputs"),
    (r"^dly", "a delay cell", "it is slow on purpose, to fix hold times"),
    (r"^(fill|decap|filltie|endcap|tap|antenna|diode|tiel|tieh|tie)", "a cell for the layout",
     "a filler, tap, tie or diode, not logic"),
    (r"^(dff|sdff|df)", "a flip-flop", "it stores one bit on a clock edge"),
    (r"^(lat|dlat|dlh|dll)", "a latch", "it stores one bit while its enable is on"),
    (r"^addf|^fa", "a full adder", ""), (r"^addh|^ha", "a half adder", ""),
    (r"^mux", "a multiplexer", "it passes one of its inputs"),
    (r"^xnor", "an XNOR gate", ""), (r"^xor", "an XOR gate", ""),
    (r"^nand", "a NAND gate", ""), (r"^nor", "a NOR gate", ""),
    (r"^and", "an AND gate", ""), (r"^or", "an OR gate", ""),
    (r"^a\d+oi|^aoi", "an AND-OR-invert gate", ""), (r"^a\d", "an AND-OR gate", ""),
    (r"^o\d+ai|^oai", "an OR-AND-invert gate", ""), (r"^o\d", "an OR-AND gate", ""),
]
DRIVE = re.compile(r"_(\d+)$")
# Inverting gates, whose output is driven through transistors in a row: (n-channel, p-channel).
SERIES = [(re.compile(r"^nand(\d)b?$"), lambda d: (int(d), 1)),
          (re.compile(r"^nor(\d)b?$"), lambda d: (1, int(d))),
          (re.compile(r"^(?:aoi(\d+)|a(\d+)oi)$"), lambda d: (max(map(int, d)), len(d))),
          (re.compile(r"^(?:oai(\d+)|o(\d+)ai)$"), lambda d: (len(d), max(map(int, d))))]
WEAK_ROW = 3   # three or more in a row, in the weakest size: slow on a long wire
INPUTS = re.compile(r"^[a-z]+?(\d+)(?:_|$)")


def short_name(name: str, library: str | None) -> str:
    if "__" in name:
        return name.split("__", 1)[1]
    for prefix in (library, library.replace("_stdcell", "") if library else None):
        if prefix and name.startswith(prefix + "_"):
            return name[len(prefix) + 1:]
    return name


def in_row(short: str) -> int:
    """How many transistors stand in a row at the output of an inverting gate (0: none of those)."""
    base = DRIVE.sub("", short)
    for pattern, depth in SERIES:
        match = pattern.match(base)
        if match:
            return max(depth(next(group for group in match.groups() if group)))
    return 0


def weak(short: str) -> bool:
    """The weakest size of a NOR or AND-OR / OR-AND-invert gate with three or more in a row.

    These were the slowest cells of the MCU chip on a long wire. A NAND gate is left alone: its row
    is of n-channel transistors, which are stronger.
    """
    drive = DRIVE.search(short)
    return (bool(drive) and int(drive.group(1)) <= 1 and in_row(short) >= WEAK_ROW
            and not short.startswith("nand"))


def describe(short: str, function: str) -> str:
    """One sentence: what the cell is, its size and, where it helps, what it does."""
    found = next(((name, what) for pattern, name, what in KINDS if re.search(pattern, short)), None)
    if found is None:
        return f"A cell whose output is {function.split(' ; ')[0]}." if function else "A cell."
    name, what = found
    words = name[0].upper() + name[1:]
    inputs = INPUTS.match(short)
    if ("gate" in name or "multiplexer" in name) and inputs and len(inputs.group(1)) == 1:
        words += f" with {inputs.group(1)} inputs"
    drive = DRIVE.search(short)
    if drive:
        words += f", size {drive.group(1)}" + (" (the weakest)" if int(drive.group(1)) <= 1 else "")
    notes = [what] if what else []
    if in_row(short) >= WEAK_ROW:
        notes.append(f"{in_row(short)} transistors stand in a row in it")
    return words + (": " + "; ".join(notes) if notes else "") + "."


def parse_listing(text: str, library: str | None) -> list[dict[str, Any]]:
    cells: dict[str, dict[str, Any]] = {}
    for line in text.splitlines():
        parts = line.split("\t")
        if len(parts) != 3 or not re.fullmatch(r"[A-Za-z0-9_$]+", parts[0]):
            continue
        name, area, function = parts
        try:
            size = float(area)
        except ValueError:
            size = None
        short = short_name(name, library)
        cells[name] = {"name": name, "short": short, "area": size, "function": function,
                       "about": describe(short, function), "inRow": in_row(short),
                       "weak": weak(short)}
    return sorted(cells.values(), key=lambda cell: cell["short"])


def slow_steps(report: str) -> dict[str, float]:
    """The longest delay of one step of each cell on the paths of an OpenSTA report (ns)."""
    worst: dict[str, float] = {}
    for line in report.splitlines():
        match = STEP.match(line)
        if not match:
            continue
        numbers = [float(value) for value in match["numbers"].split()]
        if len(numbers) < 2:
            continue
        delay = numbers[-2]
        cell = match["cell"]
        if delay > worst.get(cell, 0.0):
            worst[cell] = delay
    return worst


def cell_counts(report: str) -> dict[str, int]:
    counts: dict[str, int] = {}
    for line in report.splitlines():
        match = COUNT.match(line)
        if match and match["cell"] != "Cell":
            counts[match["cell"]] = int(match["count"])
    return counts


class Timed(NamedTuple):
    """The last timing step that a build finished; ``final``: after layout. The larger counts."""
    final: bool
    written: float
    run: Path
    step: Path


def timed(run: Path) -> Timed | None:
    """A step that was stopped has the reports of only some cases, and the timing steps between
    placement and routing list no paths."""
    steps = [step for step in run.glob("*-openroad-sta*")
             if (step / "state_out.json").is_file() and any(step.glob("*/max.rpt"))]
    if not steps:
        return None
    last = max(steps, key=lambda step: int(step.name.split("-")[0]))
    return Timed("stapostpnr" in last.name, run.stat().st_mtime, run, last)


def newest_build(root: Path) -> Timed | None:
    """The project's newest ASIC build with timing after layout; without one, the newest with an
    earlier estimate. A build of one block or of a candidate says nothing about this chip."""
    found = []
    for run in {step.parent for step in (root / ".wafersmith" / "runs").glob(
            "asic-*/design/runs/*/*-openroad-sta*")}:
        job = read_record(run.parents[2] / "job.json")
        if job and (not readable(job) or job.get("experiment")
                    or (job.get("runOptions") or {}).get("block")):
            continue
        if build := timed(run):
            found.append(build)
    return max(found, default=None)


def build_facts(root: Path, library: str | None) -> dict[str, Any] | None:
    """Slow steps and cell counts of the newest build, read from its own reports."""
    build = newest_build(root)
    if build is None:
        return None
    run = build.run
    worst: dict[str, float] = {}
    corners = []
    for report in sorted(build.step.glob("*/max.rpt")):
        corners.append(report.parent.name)
        for cell, delay in slow_steps(report.read_text(encoding="utf-8", errors="replace")).items():
            worst[cell] = max(delay, worst.get(cell, 0.0))
    counts: dict[str, int] = {}
    for table in run.glob("*-odb-cellfrequencytables/cell.rpt"):
        counts = cell_counts(table.read_text(encoding="utf-8", errors="replace"))
    ranked = sorted(worst.items(), key=lambda item: -item[1])
    return {"run": run.name, "step": build.step.name, "final": build.final, "corners": corners,
            "slowest": [{"name": cell, "short": short_name(cell, library),
                         "delayNs": round(delay, 3), "count": counts.get(cell, 0)}
                        for cell, delay in ranked],
            "counts": counts}


class CellChoice:
    """The cells of a library are read once per library and kept: they do not change."""

    def __init__(self, runtime: Runtime) -> None:
        self.runtime = runtime
        self._libraries: dict[tuple[str, str], list[dict[str, Any]]] = {}
        self._builds: dict[tuple[str, str], tuple[Timed | None, dict[str, Any] | None]] = {}

    async def library(self, pdk: str | None, scl: str | None) -> list[dict[str, Any]]:
        key = (pdk or "", scl or "")
        if key not in self._libraries:
            path = await tools.cell_library(pdk, scl, self.runtime)
            lines: list[str] = []

            async def keep(line: str) -> None:
                lines.append(line)

            result = await self.runtime.run_read_only(["awk", LISTING, path], Path.home(), keep,
                                                      asyncio.Event(), limit=60)
            if result.returncode != 0:
                raise ProjectError(f"The cell library {scl} could not be read "
                                         f"(exit code {result.returncode}).")
            cells = parse_listing("\n".join(lines), scl)
            if not cells:  # not kept: a later try may find the file complete
                raise ProjectError(f"The cell library {scl} lists no cells.")
            self._libraries[key] = cells
        return self._libraries[key]

    def _facts(self, root: Path, library: str | None) -> dict[str, Any] | None:
        """The reports of a build do not change: read again only when a newer build is there."""
        build = newest_build(root)
        key = (str(root), library or "")
        if build is None or key not in self._builds or self._builds[key][0] != build:
            self._builds[key] = (build, build_facts(root, library))
        return self._builds[key][1]

    async def choices(self, root: Path, asic: dict[str, Any]) -> dict[str, Any]:
        pdk, scl = asic.get("pdk"), asic.get("scl")
        cells: list[dict[str, Any]] = []
        error = None
        try:
            cells = await self.library(pdk, scl)
        except Exception as problem:  # noqa: BLE001 - the list from the build still helps
            error = str(problem) or type(problem).__name__
        facts = await asyncio.to_thread(self._facts, root, scl)
        return {"pdk": pdk, "library": scl, "cells": cells, "error": error, "build": facts}
