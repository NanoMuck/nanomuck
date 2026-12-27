"""Yosys synthesis statistics for the quantised inference lab: estimates with provenance.

``SynthStatsAdapter`` is a JobManager adapter (job_kind "digital_verification", job_prefix
"synth"). It builds one Yosys script from the project's design sources, include directories and
defines (the inputs the LibreLane adapter uses), runs it once and parses ``stat -json``:

* ``generic``  ``synth -flatten``: technology-independent gate cells.
* ``ice40``    ``synth_ice40``: SB_LUT4 / SB_CARRY / SB_DFF* mapping (flattened by default).
* ``xc7``      ``synth_xilinx -family xc7 -flatten -noiopad -noclkbuf``: LUT / FD* / CARRY4 mapping.

The numbers are estimates: Yosys technology mapping only, no placement, no routing, no timing and
no vendor tool. The record says so and carries its provenance (tool, version, the exact script,
defines, SHA-256 of every input file, time).

``parse_librelane_stat`` reads the same kind of report from a LibreLane run
(``06-yosys-synthesis/reports/stat.json``: SKY130A cells and area before placement).
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict

from nanomuckd.adapters.digital import quote
from nanomuckd.adapters.verilator import SimulationFailed, failed
from nanomuckd.hdl import dependencies
from nanomuckd.models import Job, JobArtifact, ProjectInfo, ToolStatus
from nanomuckd.module_parameters import not_yet, refusal
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime.base import RuntimeUnavailable, stops_with_run
from nanomuckd.script_runner import relabel_run
from nanomuckd.tool_ready import tool_status

TARGETS = ("generic", "ice40", "xc7")
MAX_LOG_LINES = 20000
TOP_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_$]*$")
OPTION_VALUE = re.compile(r"[A-Za-z0-9_./+-]+")
SYNTH_COMMAND = {
    "generic": "synth -flatten -top {top}",
    "ice40": "synth_ice40 -top {top}",
    "xc7": "synth_xilinx -family xc7 -flatten -noiopad -noclkbuf -top {top}",
}
MAPPING = {
    "generic": "technology-independent gate cells ($_AND_, $_DFF_*, ...)",
    "ice40": "Lattice iCE40 HX cells (SB_LUT4, SB_CARRY, SB_DFF*, SB_RAM40_4K)",
    "xc7": "Xilinx 7-series cells (LUT1-6, FD*, CARRY4, RAMB*, DSP48E1), I/O and clock "
           "buffers not inserted",
}
SCOPE = "estimate"
NOT_INCLUDED = (
    "Yosys technology mapping only: no placement, no routing and no timing analysis are "
    "included, and no vendor tool ran. FPGA numbers are LUT-mapping estimates that say nothing "
    "about fit, timing closure or board bring-up; generic numbers count technology-independent "
    "gates."
)
LIBRELANE_NOT_INCLUDED = (
    "Standard-cell area straight after Yosys synthesis in the LibreLane flow, before floorplan, "
    "placement, clock-tree synthesis, routing and filler/tap cells; it is not the final "
    "layout area and says nothing about timing."
)


class SynthStatsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    descriptorPath: str
    target: Literal["generic", "ice40", "xc7"] = "generic"


def read_stat_json(text: str) -> dict:
    """Parse Yosys ``stat -json`` output; raises ValueError when it is not a statistics report."""
    try:
        data = json.loads(text)
    except (ValueError, RecursionError) as error:
        raise ValueError(f"Yosys statistics are not valid JSON: {error}") from error
    if not isinstance(data, dict) or not isinstance(data.get("modules", {}), dict):
        raise ValueError("Yosys statistics have an unexpected layout")
    return data


def design_stat(data: dict, top: str | None = None) -> tuple[str | None, dict]:
    """The design-level statistics and the top module name they describe.

    ``design`` carries the hierarchy-wide numbers; without it the top module (or the only
    module) is used. Yosys writes ``"modules": {}`` and no ``design`` for a design that ended
    up with no cells at all (everything optimised away): that is zero cells, not an error."""
    modules = data.get("modules") or {}
    if "modules" in data and not modules and not data.get("design"):
        return top, {"num_cells": 0, "num_cells_by_type": {}}
    name = next((key for key in (f"\\{top}", top) if top and key in modules), None)
    if name is None and len(modules) == 1:
        name = next(iter(modules))
    design = data.get("design")
    if isinstance(design, dict) and "num_cells" in design:
        return (name or "").lstrip("\\") or top, design
    if name is not None and isinstance(modules[name], dict):
        return name.lstrip("\\"), modules[name]
    raise ValueError("Yosys statistics name neither a design nor a top module")


def cell_counts(stat: dict) -> tuple[int, dict[str, int]]:
    """Total cells and cells by type, checked against each other."""
    raw = stat.get("num_cells_by_type") or {}
    by_type = {str(name): int(count) for name, count in sorted(raw.items())}
    total = int(stat.get("num_cells", sum(by_type.values())))
    if total != sum(by_type.values()):
        raise ValueError(
            f"Yosys reports {total} cells but {sum(by_type.values())} by type; not used")
    return total, by_type


FLIP_FLOP = re.compile(r"^\$_(?:DFF|SDFF|ADFF|ALDFF|DLATCH|SR_)")
XC7_LUT = re.compile(r"^(?:LUT[1-6]|INV)$")
XC7_FF = re.compile(r"^(?:FD[CPRS]E?(?:_1)?|LD[CP]E?(?:_1)?)$")
XC7_MEMORY = re.compile(r"^(?:RAMB(?:18|36)\w*|RAM(?:32|64|128|256)(?:X1[DS]|M|M16|M8)\w*|"
                        r"SRL\w+)$")


def summarise(target: str, by_type: dict[str, int]) -> dict:
    """Convenience grouping of ``byType`` for display; ``byType`` stays authoritative."""
    groups = {"logicCells": 0, "flipFlops": 0, "carryCells": 0, "memoryCells": 0,
              "dspCells": 0, "otherCells": 0}
    for name, count in by_type.items():
        if target == "generic":
            if FLIP_FLOP.match(name):
                key = "flipFlops"
            elif name.startswith("$mem"):
                key = "memoryCells"
            elif name.startswith("$_"):
                key = "logicCells"
            else:
                key = "otherCells"
        elif target == "ice40":
            key = ("logicCells" if name == "SB_LUT4" else "carryCells" if name == "SB_CARRY"
                   else "flipFlops" if name.startswith("SB_DFF")
                   else "memoryCells" if name.startswith(("SB_RAM40", "SB_SPRAM"))
                   else "dspCells" if name == "SB_MAC16" else "otherCells")
        else:
            key = ("logicCells" if XC7_LUT.match(name) else "carryCells" if name == "CARRY4"
                   else "flipFlops" if XC7_FF.match(name)
                   else "memoryCells" if XC7_MEMORY.match(name)
                   else "dspCells" if name.startswith("DSP48") else "otherCells")
        groups[key] += count
    return {**groups, "logicKind": "gates" if target == "generic" else "LUTs"}


def parse_yosys_stat(text: str, target: str, top: str | None = None) -> dict:
    """Parsed statistics of one Yosys run: total, by type, grouping and (with a liberty) area."""
    data = read_stat_json(text)
    name, stat = design_stat(data, top)
    total, by_type = cell_counts(stat)
    area = stat.get("area")
    return {
        "target": target,
        "top": name,
        "cells": total,
        "byType": by_type,
        "summary": summarise(target, by_type),
        "areaUm2": float(area) if area is not None else None,
        "creator": data.get("creator"),
    }


def find_job_record(start: Path, depth: int = 8) -> tuple[Path, dict] | None:
    """The nearest ancestor directory holding a readable ``job.json`` and that record."""
    for directory in [start, *list(start.parents)[:depth]]:
        record = directory / "job.json"
        if record.is_file():
            try:
                value = json.loads(record.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                return None
            return (directory, value) if isinstance(value, dict) else None
    return None


def parse_librelane_stat(path: str | Path, job: dict | None = None) -> dict:
    """Cells, area (um^2) and cells by type from a LibreLane ``stat.json``, with provenance.

    ``path`` is the run's ``06-yosys-synthesis/reports/stat.json`` (a synthesis-only partial run
    is enough). The run id and LibreLane version come from the job record (``job``, or the
    ``job.json`` found above the report). Raises ValueError when the file is unreadable."""
    report = Path(path)
    try:
        text = report.read_text(encoding="utf-8")
    except OSError as error:
        raise ValueError(f"Cannot read the synthesis report: {error}") from error
    data = read_stat_json(text)
    name, stat = design_stat(data)
    total, by_type = cell_counts(stat)
    area, sequential = stat.get("area"), stat.get("sequential_area")
    found = find_job_record(report.parent) if job is None else None
    record = job if job is not None else (found[1] if found else {})
    run_directory = found[0] if found else None
    reported = str(report)
    project_root = record.get("projectRoot")
    if project_root:
        try:
            reported = report.resolve().relative_to(Path(project_root).resolve()).as_posix()
        except (ValueError, OSError):
            pass
    libraries = {name.split("__", 1)[0] for name in by_type if "__" in name}
    versions = record.get("toolVersions") or {}
    return {
        "target": "asic",
        "top": name,
        "cells": total,
        "byType": by_type,
        "areaUm2": float(area) if area is not None else None,
        "sequentialAreaUm2": float(sequential) if sequential is not None else None,
        "library": next(iter(libraries)) if len(libraries) == 1 else None,
        "provenance": {
            "tool": "Yosys",
            "version": data.get("creator"),
            "command": data.get("invocation"),
            "source": "LibreLane synthesis step report (06-yosys-synthesis/reports/stat.json)",
            "runId": record.get("id") or (run_directory.name if run_directory else None),
            "libreLaneVersion": versions.get("librelane"),
            "reportPath": reported,
            "reportSha256": _sha256(report),
            "scope": SCOPE,
            "notIncluded": LIBRELANE_NOT_INCLUDED,
        },
    }


def _sha256(path: Path) -> str | None:
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest()
    except OSError:
        return None


def read_arguments(design: dict) -> list[str]:
    """``read_verilog`` arguments for include directories and defines: ``-Idir`` ``-Dname=value``.

    Yosys keeps the quotes of a quoted option or option value (a quoted ``"-Dx=1"`` is read as a
    file name and ``-I "inc"`` searches a directory literally called ``"inc"``), and has no
    escape for a space. Only plain characters are therefore accepted here."""
    tokens: list[str] = []
    for directory in design.get("includeDirs", []):
        if not OPTION_VALUE.fullmatch(directory):
            raise SimulationFailed(
                f"Yosys cannot take the include directory {directory!r}: use letters, digits "
                "and _ . / + - only (no spaces or quotes)")
        tokens.append(f"-I{directory}")
    for name, value in sorted((design.get("defines") or {}).items()):
        if not OPTION_VALUE.fullmatch(str(value)):
            raise SimulationFailed(
                f"Yosys cannot take the define {name}={value!r}: use letters, digits and "
                "_ . / + - only")
        tokens.append(f"-D{name}={value}")
    return tokens


class SynthStatsAdapter:
    """JobManager adapter (job_kind "digital_verification", job_prefix "synth")."""

    def __init__(self, runtime, projects: ProjectService, target: str | None = None) -> None:
        self.runtime, self.projects, self.target = runtime, projects, target

    async def probe(self) -> ToolStatus:
        return await tool_status(self.runtime, "yosys", "Yosys is ready.")

    def script(self, project: ProjectInfo, target: str, output: str) -> tuple[str, dict, dict]:
        """The Yosys script, the defines it uses and the SHA-256 of every input file."""
        design = project.descriptor.get("design")
        if not design:
            raise SimulationFailed("Synthesis statistics need a digital design")
        top = design["top"]
        if target not in TARGETS:
            raise ProjectError(f"Unknown synthesis target {target!r}; use generic, ice40 or xc7")
        if not TOP_NAME.match(top):
            raise SimulationFailed("Unsupported design top name")
        arguments = read_arguments(design)
        root = Path(project.root)
        sources = []
        for name in design["sources"]:
            path = self.projects._inside_root(project.root, name)  # noqa: SLF001
            if not path.is_file():
                raise SimulationFailed(f"Missing digital input: {name}")
            sources.append(path.relative_to(root.resolve()).as_posix())
        if not sources:
            raise SimulationFailed("No digital sources configured")
        inputs, missing = dependencies(project, self.projects, design["sources"])
        if missing:
            from nanomuckd.interop import not_there  # it needs this module, too

            raise SimulationFailed(
                f"{' '.join(not_there(project, one) for one in sorted(missing))} "
                "(Unresolved HDL dependencies)")
        hashes = {}
        for name in sorted(inputs):
            if not self.projects._inside_root(project.root, name).is_file():  # noqa: SLF001
                raise SimulationFailed(f"Missing digital input: {name}")
            hashes[name] = self.projects.file_sha256(project.root, name)
        if wrong := refusal(project, self.projects) or not_yet(project, "estimate"):
            raise failed("Nothing was started", wrong)
        read = " ".join(["read_verilog -sv", *arguments, *(quote(path) for path in sources)])
        script = (f"{read}\nhierarchy -check -top {top}\n{SYNTH_COMMAND[target].format(top=top)}\n"
                  f"tee -q -o {quote(output)} stat -json\n")
        return script, dict(sorted((design.get("defines") or {}).items())), hashes

    @stops_with_run
    async def run(self, job: Job, project: ProjectInfo, cancel: asyncio.Event,
                  on_stage, on_log) -> list[JobArtifact]:
        target = self.target
        if target is None:
            raise ProjectError("No synthesis target was requested")
        root = Path(project.root).resolve()
        directory = root / ".wafersmith" / "runs" / job.id
        directory.mkdir(parents=True, exist_ok=True)
        stat_file = directory / "stat.json"
        script, defines, hashes = self.script(
            project, target, stat_file.relative_to(root).as_posix())
        top = project.descriptor["design"]["top"]
        relabel_run(job, f"Yosys synthesis estimate ({target})")
        job.runOptions = {"target": target, "top": top}
        script_file = directory / "synth.ys"
        self.projects._atomic_write(script_file, script)  # noqa: SLF001
        command = ["yosys", "-Q", "-T", "-s", script_file.relative_to(root).as_posix()]
        lines: list[str] = []

        async def capture(line: str) -> None:
            if len(lines) < MAX_LOG_LINES:
                lines.append(line)
            await on_log(line)

        ran_at = datetime.now(UTC).isoformat()
        await on_stage("synthesize", command)
        try:
            result = await self.runtime.run(command, root, capture, cancel)
        except RuntimeUnavailable as error:
            raise SimulationFailed(str(error)) from error
        if len(lines) >= MAX_LOG_LINES:
            lines.append(f"[nanomuck] log cut after {MAX_LOG_LINES} lines")
        self.projects._atomic_write(directory / "synth.log", "\n".join(lines) + "\n")  # noqa: SLF001
        log_artifacts = [
            JobArtifact(name=name, path=(directory / name).relative_to(root).as_posix(),
                        mediaType="text/plain")
            for name in ("synth.ys", "synth.log")
        ]
        if result.cancelled:
            return []
        if result.returncode != 0:
            job.artifacts = log_artifacts
            errors = [line for line in lines if "ERROR" in line][-3:]
            raise SimulationFailed(
                f"Yosys synthesis failed with exit code {result.returncode}"
                + (": " + " | ".join(errors) if errors else ""))
        try:
            parsed = parse_yosys_stat(stat_file.read_text(encoding="utf-8"), target, top)
        except (OSError, ValueError) as error:
            job.artifacts = log_artifacts
            raise SimulationFailed(f"Yosys finished without usable statistics: {error}") from error
        version = job.toolVersions.get("yosys") or await self.runtime.tool_version("yosys")
        creator = parsed.pop("creator", None)
        record = {
            "schemaVersion": 1,
            **parsed,
            "scope": SCOPE,
            "provenance": {
                "tool": "Yosys",
                "version": version,
                "statCreator": creator,
                "command": script,
                "commandLine": command,
                "synthesis": SYNTH_COMMAND[target].format(top=top),
                "mapping": MAPPING[target],
                "defines": defines,
                "includeDirs": list(project.descriptor["design"].get("includeDirs", [])),
                "sourceHashes": hashes,
                "ranAt": ran_at,
                "scope": SCOPE,
                "notIncluded": NOT_INCLUDED,
            },
        }
        self.projects._atomic_write(  # noqa: SLF001
            directory / "synth-stat.json", json.dumps(record, indent=2) + "\n")
        return [
            JobArtifact(name="synth-stat.json",
                        path=(directory / "synth-stat.json").relative_to(root).as_posix(),
                        mediaType="application/json"),
            JobArtifact(name="stat.json", path=stat_file.relative_to(root).as_posix(),
                        mediaType="application/json"),
            *log_artifacts,
        ]
