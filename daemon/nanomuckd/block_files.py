"""Block files: what a chip needs to place the layout of this project as a block.

A layout check that passed holds two files that Magic wrote from the same drawing: the GDS and the
LEF (outline, pins, closed areas). ``make`` puts them at ``layout/<cell>.gds`` and ``.lef``, where
the own blocks of a chip (``target.blocks``) expect them, and writes ``layout/<cell>.v``: the frame
of the block for Verilog, with its pins and nothing inside.

Magic writes the direction and the use of a pin only when the layout says them, and a plain label
says neither. Then the circuit that the layout was compared with counts: Xschem writes there what
each pin of the drawing is. Without that, a pin that leads only to gates is taken for an input,
every other one for an inout. Supply pins are known by their usual names. The answer says what was
concluded. The LEF gets the same words as the frame: a chip build takes a pin without a direction
for an input, so an output of the block would have no driver.

``POST /api/v1/layout/block-files`` with ``{descriptorPath, jobId, overwrite}`` answers
``{state, files, message}``: ``made``, or ``exists`` with the files that wait for a yes.
"""

from __future__ import annotations

import filecmp
import os
import re
import tempfile
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from nanomuckd.adapters.layout import OUTLINE
from nanomuckd.design_hierarchy import KEYWORDS, parse
from nanomuckd.freshness import staleness
from nanomuckd.job_records import run_folder, same_folder
from nanomuckd.jobs import JobManager
from nanomuckd.models import Job, ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.projects.plain_errors import plain
from nanomuckd.targets import wafer_space

CHECK_AGAIN = "Run DRC + Extract + LVS again, then make the block files."
NAME = re.compile(r"([A-Za-z_][A-Za-z0-9_$]*)(?:\[(\d+)\])?")
SUPPLY = re.compile(r"[ad]?(?:v(?:dd|ss|cc|ee|pwr|gnd|pb|nb|pw|nw)|gnd)(?:[ad]\d?|io|\d+)?", re.I)
GROUND = re.compile(r"[ad]?(?:v(?:ss|ee|gnd|nb|pw)|gnd)(?:[ad]\d?|io|\d+)?", re.I)  # of these
CHIP_PDK = "gf180mcuD"  # of wafer.space, the one chip that takes own blocks
DIRECTIONS = {"INPUT": "input", "OUTPUT": "output"}
DRAWN = {"I": "input", "O": "output", "B": "inout"}  # *.PININFO of Xschem
CIRCUIT = "reference.spice"  # in the run: the circuit that the layout was compared with


class BlockFilesError(ProjectError):
    pass


class BlockFilesRequest(BaseModel):
    descriptorPath: str
    jobId: str = Field(pattern=r"^layout-[0-9a-f]{12}$")
    overwrite: bool = False


@dataclass(frozen=True)
class Pin:
    name: str
    direction: str
    supply: bool
    said: bool  # the layout or the drawing names its direction, or the layout its use as a supply


def drawn_pins(circuit: str, cell: str) -> dict[str, str]:
    """What the drawing says about the pins of ``cell``, from ``*.PININFO vin:I out:O vdd:B`` in its
    circuit. Names in small letters: a comparison does not look at capitals either."""
    found: dict[str, str] = {}
    inside = False
    for line in circuit.splitlines():
        words = line.split()
        first = words[0].lower() if words else ""
        if first == ".subckt":
            inside = len(words) > 1 and words[1].lower() == cell.lower()
        elif first == ".ends":
            inside = False
        elif inside and first == "*.pininfo":
            for word in words[1:]:
                name, _, kind = word.rpartition(":")
                if name and kind.upper() in DRAWN:
                    found[name.lower()] = DRAWN[kind.upper()]
    return found


def pins(macro: str, drawn: dict[str, str] | None = None) -> list[Pin]:
    """The pins of one MACRO section of a LEF, each name once."""
    drawn = drawn or {}
    found: dict[str, Pin] = {}
    for name, body in re.findall(r"^\s*PIN\s+(\S+)\s*$(.*?)^\s*END\s+\1\s*$", macro, re.M | re.S):
        words = dict(re.findall(r"^\s*(DIRECTION|USE)\s+(\w+)", body, re.M))
        supply = words.get("USE") in {"POWER", "GROUND"} or (
            "USE" not in words and SUPPLY.fullmatch(name) is not None
            and drawn.get(name.lower()) != "output")  # such as the output of a regulator
        only_gates = "ANTENNAGATEAREA" in body and "ANTENNADIFFAREA" not in body
        direction = ("inout" if supply else
                     DIRECTIONS.get(words["DIRECTION"], "inout") if "DIRECTION" in words else
                     drawn.get(name.lower()) or ("input" if only_gates else "inout"))
        found.setdefault(name, Pin(name, direction, supply, "USE" in words if supply else
                                   "DIRECTION" in words or name.lower() in drawn))
    return list(found.values())


def _outline(text: str, macro: str, found: list[Pin], file: str | None, cell: str) -> str:
    """The LEF with a direction and a use at every pin that has none. ``file`` is a frame that a
    person can have corrected: it stays, and its directions count here too."""
    corrected = _ports(file, cell) or {} if file is not None else {}
    known = {pin.name: pin for pin in found}

    def told(match: re.Match[str]) -> str:
        head, name, body = match.groups()
        pin, words = known[name], set(re.findall(r"^\s*(DIRECTION|USE)\s", body, re.M))
        direction = pin.direction if pin.said else corrected.get(
            name.split("[")[0], ("", pin.direction))[1]
        use = ("SIGNAL" if not pin.supply else
               "GROUND" if GROUND.fullmatch(name) else "POWER")
        lines = [f"    {word} {value} ;\n" for word, value in (
            ("DIRECTION", direction.upper()), ("USE", use)) if word not in words]
        return head + "".join(lines) + body

    pattern = r"(^[ \t]*PIN[ \t]+(\S+)[ \t]*\n)(.*?^[ \t]*END[ \t]+\2[ \t]*$)"
    return text.replace(macro, re.sub(pattern, told, macro, flags=re.M | re.S), 1)


def some(names: Iterable[str]) -> str:
    names = list(names)
    if len(names) > 6:
        return f"{', '.join(names[:5])} and {len(names) - 5} more"
    return " and ".join(filter(None, (", ".join(names[:-1]), names[-1])))


def frame(cell: str, found: list[Pin]) -> str:
    """The Verilog frame of a block. Pins like d[0] and d[1] become one port d[1:0]."""
    if cell in KEYWORDS or "$" in cell:
        raise BlockFilesError(f"Verilog cannot have a module called {cell}. Give the cell another "
                              "name in Magic and in Project settings, then run the check again.")
    ports: dict[tuple[str, bool], dict[int | None, Pin]] = {}
    unusable = []
    for pin in found:
        name = NAME.fullmatch(pin.name)
        if name is None or name[1] in KEYWORDS:
            unusable.append(pin.name)
            continue
        ports.setdefault((name[1], pin.supply), {})[name[2] and int(name[2])] = pin
    twice = [name for name, supply in ports if supply and (name, False) in ports]
    for (name, _), bits in ports.items():
        if len(bits) > 1 and (None in bits or len(bits) != max(bits) - min(bits) + 1):
            unusable.append(name)
    if unusable or twice:
        raise BlockFilesError(
            f"Verilog cannot have these pins: {some(unusable or twice)}. Use letters, digits and _ "
            "in a name, and number the wires of a bus without a gap, like d[0] and d[1]. Change "
            "the labels in Magic, then run the check again.")

    def line(name: str, bits: dict[int | None, Pin]) -> str:
        directions = {pin.direction for pin in bits.values()}
        width = "" if None in bits else f"[{max(bits)}:{min(bits)}] "
        return f"  {directions.pop() if len(directions) == 1 else 'inout'} wire {width}{name}"

    supplies = [line(name, bits) for (name, supply), bits in ports.items() if supply]
    others = [line(name, bits) for (name, supply), bits in ports.items() if not supply]
    power = ["`ifdef USE_POWER_PINS", ",\n".join(supplies) + ("," if others else ""), "`endif"]
    return "\n".join([
        f"// {cell} as seen from outside: only its pins. The inside is the layout {cell}.gds.",
        "(* blackbox *)", f"module {cell} (", *(power if supplies else []),
        *([",\n".join(others)] if others else []), ");", "endmodule", ""])


def _ports(text: str, cell: str, power: bool = True) -> dict[str, tuple[str, str]] | None:
    return next(({port.name: (port.range, port.direction) for port in module.ports}
                 for module in parse(text, "", {"USE_POWER_PINS"} if power else set())
                 if module.name == cell), None)


def _same_pins(file: Path, text: str, cell: str, found: list[Pin]) -> bool:
    """Whether a frame that is there has the pins of the new one. It stays then: somebody can have
    put the right directions into it. What the drawing says itself must stand in it."""
    try:
        old = file.read_text(encoding="utf-8")
    except (OSError, UnicodeError):
        return False
    there, new, plain_there = _ports(old, cell), _ports(text, cell), _ports(old, cell, power=False)
    if there is None or new is None or plain_there is None or (
            {name: size for name, (size, _) in there.items()}
            != {name: size for name, (size, _) in new.items()}):
        return False
    said = {pin.name.split("[")[0]: pin.supply for pin in found if pin.said}
    return all(name not in plain_there if supply else there[name][1] == new[name][1]
               for name, supply in said.items())


def _way_into_a_chip(descriptor: dict[str, Any], cell: str) -> str:
    if descriptor["layout"]["pdk"] != CHIP_PDK:
        return ("NanoMuck itself places such a block only in a wafer.space chip, which is made "
                "in GF180MCU.")
    target = wafer_space.target_of(descriptor)
    if target is None:
        return ("To use them, add the three files to the project of your chip (Add files in the "
                "Explorer). There, open wafer.space target and press Add own block.")
    for block in target.get("blocks") or []:
        if isinstance(block, dict) and block.get("cell") == cell:
            other = next((str(block[key]) for key, ending in (
                ("gds", ".gds"), ("lef", ".lef"), ("verilog", ".v"))
                if block.get(key) and block[key] != f"layout/{cell}{ending}"), None)
            return (f"But the own block {cell} of your chip still uses {other}. Choose the new "
                    "files for it in wafer.space target." if other else
                    "The next build of the chip uses them.")
    return "To use them, open wafer.space target and press Add own block."


def _conclusions(found: list[Pin], file: str) -> list[str]:
    said = []
    unsaid = [pin for pin in found if not pin.said and not pin.supply]
    if unsaid:
        kinds = [f"{word}: {some(names)}" for word, names in (
            ("input, because the outline shows gates on them and no output of a transistor; it "
             "does not show a resistor",
             [pin.name for pin in unsaid if pin.direction == "input"]),
            ("inout", [pin.name for pin in unsaid if pin.direction == "inout"])) if names]
        said.append("The drawing does not say the direction of every pin. Look at them once in "
                    f"{file} ({'; '.join(kinds)}).")
    if supplies := [pin.name for pin in found if pin.supply and not pin.said]:
        said.append(f"Taken for supply pins because of their names: {some(supplies)}.")
    return said


def make(projects: ProjectService, project: ProjectInfo, job: Job,
         overwrite: bool = False) -> dict[str, Any]:
    """Makes the files, or answers ``exists`` with those that would be replaced."""
    if job.kind != "layout_verification" or not same_folder(job.projectRoot, project.root):
        raise BlockFilesError("Block files are made from a layout check of this project.")
    if job.status != "succeeded":
        raise BlockFilesError("Block files are made from a layout check that passed. Correct what "
                              f"it found first. {CHECK_AGAIN}")
    old = staleness(job.model_dump(), project.descriptor, projects.input_fingerprint(project))
    if old or not job.inputFingerprint:
        raise BlockFilesError("This layout check is out of date: "
                              f"{old or 'its files are not known'}. {CHECK_AGAIN}")
    cell, run = project.descriptor["layout"]["cell"], run_folder(project.root, job.id)
    macro = None
    outline = ""
    if run and (run / "layout.gds").is_file() and (run / OUTLINE).is_file():
        outline = (run / OUTLINE).read_text(encoding="utf-8", errors="replace")
        macro = wafer_space.lef_macro(outline, cell)
    if run is None or macro is None:
        raise BlockFilesError(f"This check has no layout with an outline (LEF). {CHECK_AGAIN}")
    try:
        circuit = (run / CIRCUIT).read_text(encoding="utf-8", errors="replace")
    except OSError:
        circuit = ""  # an old run; then the rules without a drawing count
    reference = (project.descriptor["layout"].get("reference") or {}).get("cell") or cell
    found = pins(macro, drawn_pins(circuit, reference))
    if not found:
        raise BlockFilesError("This layout has no ports. Mark its pins as ports in Magic, then "
                              "run the check again.")
    text = frame(cell, found)
    names = [f"layout/{cell}{ending}" for ending in (".gds", ".lef", ".v")]
    gds, lef, verilog = (projects._inside_root(project.root, name) for name in names)  # noqa: SLF001
    parts: dict[Path, Path] = {}
    aside: dict[Path, Path] = {}  # what was there, until all three are in their place
    with projects._settings_lock:  # noqa: SLF001
        for name, target in zip(names, (gds, lef, verilog), strict=True):
            if target.is_dir():
                raise BlockFilesError(f"{name} is a folder. Give it another name first.")
        keeps = _same_pins(verilog, text, cell, found)
        written = {verilog: text.encode(), lef: _outline(
            outline, macro, found, verilog.read_text(encoding="utf-8") if keeps else None,
            cell).encode()}
        same = {gds: gds.exists() and filecmp.cmp(run / "layout.gds", gds, shallow=False),
                lef: lef.exists() and lef.read_bytes() == written[lef], verilog: keeps}
        taken = [name for name, target in zip(names, (gds, lef, verilog), strict=True)
                 if target.exists() and not same[target]]
        if taken and not overwrite:
            one = len(taken) == 1
            return {"state": "exists", "files": taken, "message":
                    f"The project has {some(taken)} already, with other content."
                    f" Replace {'it' if one else 'them'}?"}
        gds.parent.mkdir(parents=True, exist_ok=True)
        try:
            for target in (gds, lef, *(() if keeps else (verilog,))):
                handle, part = tempfile.mkstemp(prefix=".adding.", dir=gds.parent)
                parts[target] = Path(part)
                with os.fdopen(handle, "wb") as file:
                    if target in written:
                        file.write(written[target])
                    else:
                        with (run / "layout.gds").open("rb") as source:
                            while piece := source.read(2**20):
                                file.write(piece)
            at, placed = gds, []
            try:
                for at in parts:
                    if at.exists():
                        # A name that no other file has: the finished part's own, with an ending.
                        before = parts[at].with_name(f"{parts[at].name}.old")
                        projects._into_place(at, before)  # noqa: SLF001
                        aside[at] = before
                for at, new in parts.items():
                    projects._into_place(new, at)  # noqa: SLF001
                    placed.append(at)
            except OSError as error:
                for target in placed:
                    target.unlink(missing_ok=True)
                for target, before in aside.items():
                    projects._into_place(before, target)  # noqa: SLF001
                raise BlockFilesError(
                    f"layout/{at.name} is write-protected or in use by another program. Close it "
                    "there and press the button again. Nothing was changed.") from error
        finally:
            for part in (*parts.values(), *aside.values()):
                part.unlink(missing_ok=True)
    said = ([f"{names[0]} and {names[1]} are made from this check. {names[2]} stays as it was: it "
             "has the same pins."] if keeps else
            [f"{some(names)} are made from this check.", *_conclusions(found, names[2])])
    return {"state": "made", "files": names,
            "message": " ".join([*said, _way_into_a_chip(project.descriptor, cell)])}


def build_router(projects: ProjectService, layout_jobs: JobManager) -> APIRouter:
    router = APIRouter()

    @router.post("/api/v1/layout/block-files")
    def block_files(request: BlockFilesRequest) -> dict[str, Any]:
        try:
            project = projects.open(request.descriptorPath)
            job = layout_jobs.get(request.jobId)
            if job is None:
                raise BlockFilesError(f"This layout check is not there any more. {CHECK_AGAIN}")
            return make(projects, project, job, request.overwrite)
        except (ProjectError, OSError) as error:
            raise HTTPException(status_code=400, detail=plain(str(error))) from error

    return router
