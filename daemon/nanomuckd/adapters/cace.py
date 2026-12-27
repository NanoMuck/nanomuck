from __future__ import annotations

import asyncio
import contextlib
import json
import os
import re
from collections.abc import Awaitable, Callable
from pathlib import Path

import yaml

from nanomuckd import pdks
from nanomuckd.adapters.cace_table import CASES, SUMMARY, case_table, outside, summary_rows
from nanomuckd.adapters.drawn_values import PLAIN_LINE, PLAIN_SCRIPT
from nanomuckd.adapters.verilator import SimulationFailed, failed
from nanomuckd.failures import Reason
from nanomuckd.models import Job, JobArtifact, ProjectInfo, ToolStatus
from nanomuckd.projects import ProjectService
from nanomuckd.readiness import SystemHost
from nanomuckd.runtime import Runtime
from nanomuckd.runtime.base import stops_with_run
from nanomuckd.sysinfo import read_memory
from nanomuckd.tool_ready import tool_status

LIMIT_MISSED = 2  # how CACE ends when every case ran and a value is outside its limits
MISSES_NAMED = 3
# What CACE measures, by its own short names.
MEASURED = {
    "schematic": "the drawing",
    "layout": "the layout without the effect of its wires",
    "pex": "the layout with the capacitance of its wires",
    "rcx": "the layout with the capacitance and the resistance of its wires",
}
# In a drawing from Xschem the word is taken out before ngspice reads it (drawn_values.py). This is
# for a formula that stands anywhere else.
EXPR_LEFT = (
    "ngspice does not know the word expr in a formula. In a drawing from Xschem NanoMuck takes it "
    "out itself, so this formula stands in another file. Take the word expr, its brackets and "
    "each @ out of it, for example ad='int((nf+1)/2) * W/nf * 0.29'. The value stays the same. ")


def cases_at_once() -> tuple[int, str]:
    """How many, and what limits it. Each case loads the models of the kit anew, and one ngspice
    with those of SKY130 takes about 380 MB. At least one, and at most eight."""
    memory, processors = read_memory(), os.cpu_count() or 1
    free = memory.availableBytes or 0
    # What Linux may take of it: the limit that somebody has set, or half of all, as WSL does it.
    own = SystemHost().wslconfig_memory()
    linux = own or (os.name == "nt" and (memory.totalBytes or 0) // 2) or free
    room, pairs = min(free, linux) // (450 * 1024**2), processors // 2
    cases = max(1, min(8, pairs, room))
    if not free:
        why = "the free memory could not be read"
    elif cases == 8:
        why = "that is the most that NanoMuck starts"
    elif pairs <= room:
        why = f"each takes two processors, and this PC has {processors}"
    elif linux < free:
        why = f"Linux may take only {linux / 1024**3:.2g} GB of memory" + (
            " (memory= in .wslconfig)" if own else "")
    else:
        why = "more do not fit into the free memory of this PC"
    return cases, why


def missed_limits(run_dir: Path, table: dict | None) -> str:
    """Which limits were missed, by which value and in which case, from CACE's own table.
    ``table``: what ``case_table`` read of this run. Without it no case is named."""
    rows = summary_rows(run_dir)
    values = table["values"] if table else [{"cases": []} for _ in rows]
    said = []
    for (name, _, _, least, low, _, _, most, high, verdict), value in zip(
            rows, values, strict=True):
        if not verdict.startswith("Fail"):
            continue
        # A mean, for example, is not the highest value.
        made = value["cases"] and all(case["value"] is None for case in value["cases"])
        sides = [f"{'' if made else word}value {measured}, limit at {end} {limit}"
                 for limit, measured, highest, word, end in (
                     (least, value.get("lowest") or low, False, "lowest ", "least"),
                     (most, value.get("highest") or high, True, "highest ", "most"))
                 if outside(limit, measured, highest)]
        worst = next((case["case"] for case in value["cases"] if case["outside"]), None)
        where = table["cases"][worst]["given"] if len(sides) == 1 and worst is not None else ""
        said.append(f"{name}: " + ("; ".join(sides) or "outside its limits")
                    + (f" ({where})" if where else "") + ".")
    if not said:
        return ""
    more = len(said) - MISSES_NAMED
    many = f"{len(said)} values are outside their" if len(said) > 1 else "1 value is outside its"
    return " ".join([
        f"Every case ran. {many} limits.", *said[:MISSES_NAMED],
        *([f"And {more} more."] if more > 0 else []),
        f"{SUMMARY} in the outputs has all values."])


def layout_folder_missing(project: ProjectInfo, datasheet: Path) -> Reason | None:
    """A sheet that does not say where the layout is, with the line that it lacks. CACE needs it
    for every run after the layout."""
    text = datasheet.read_text(encoding="utf-8")
    try:
        paths = yaml.safe_load(text)["paths"]
        if "magic" in paths or "layout" in paths:
            return None
        base = datasheet.parent / str(paths.get("root") or ".")
    except (AttributeError, KeyError, TypeError, yaml.YAMLError):
        return None  # CACE says what is wrong with such a sheet
    place = datasheet.relative_to(project.root).as_posix()
    source = (project.descriptor.get("layout") or {}).get("source")
    folder = Path(os.path.relpath((Path(project.root) / source).parent, base)
                  ).as_posix() if source else "layout"
    rows = text.splitlines()
    number = next((number for number, line in enumerate(rows, 1)
                   if re.match(r"paths\s*:", line)), None)
    # The new line needs the spaces of the lines beside it: with others the sheet cannot be read.
    beside = next((line for line in rows[number:] if line.split("#")[0].strip()), "") if (
        number and re.fullmatch(r"paths\s*:\s*(?:#.*)?", rows[number - 1])) else ""
    spaces = beside[:len(beside) - len(beside.lstrip())]
    return Reason("The data sheet does not say in which folder the Magic layout is.", place, number,
                  f'Add the line "{spaces}magic: {folder}" under paths: in {place}, with the same '
                  "spaces in front as the lines there." if spaces else
                  f'Add "magic: {folder}" to paths: in {place}.')


def first_error(run_dir: Path) -> tuple[str, Path] | None:
    """What ngspice said first in the first case that stopped, and the file with the rest."""
    for log in sorted(run_dir.glob("*/parameters/*/run_*/ngspice_stderr.out")):
        for line in log.read_text(encoding="utf-8", errors="replace").splitlines():
            if re.search(r"undefined|error|unknown|can't|cannot|could not", line, re.I):
                return (f"ngspice stopped in {log.parent.parent.name}, {log.parent.name}: "
                        f"{line.strip()[:200].rstrip('.')}. "
                        + (EXPR_LEFT if "[expr]" in line else "")
                        + f"{log.name} in the outputs has all its messages.", log)
    return None


class CaceAdapter:
    """Run a project-owned CACE datasheet with the installed native toolchain."""

    def __init__(self, runtime: Runtime, projects: ProjectService) -> None:
        self.runtime = runtime
        self.projects = projects

    async def probe(self) -> ToolStatus:
        return await tool_status(self.runtime, "cace", "CACE characterization is available.")

    @stops_with_run
    async def run(
        self,
        job: Job,
        project: ProjectInfo,
        cancel: asyncio.Event,
        on_stage: Callable[[str, list[str] | None], Awaitable[None]],
        on_log: Callable[[str], Awaitable[None]],
    ) -> list[JobArtifact]:
        config = project.descriptor.get("characterization")
        if not config:
            raise SimulationFailed(
                "Add a characterization.datasheet to the project descriptor first."
            )
        datasheet = self.projects._inside_root(project.root, config["datasheet"])  # noqa: SLF001
        if not datasheet.is_file() or datasheet.suffix.lower() not in {".yaml", ".yml"}:
            raise SimulationFailed("CACE datasheet must be a project-contained YAML file.")
        root = Path(project.root)
        run_dir = root / ".wafersmith" / "runs" / job.id / "cace"
        run_dir.mkdir(parents=True, exist_ok=True)
        named = (project.descriptor.get("analog") or {}).get("pdk")
        pdk = named or "sky130A"
        if named:
            # CACE takes the PDK of the datasheet, whatever the environment says.
            sheet = re.search(r"(?m)^PDK:[ \t]*[\"']?([\w-]+)",
                              datasheet.read_text(encoding="utf-8"))
            if sheet and sheet[1] != named:
                raise SimulationFailed(
                    f"The CACE datasheet says PDK: {sheet[1]}, but analog.pdk of this project is "
                    f"{named}. Set both to the same process node."
                )
        startup = await self._startup_settings(named, pdk, run_dir.parent / "init", root, cancel,
                                               on_stage, on_log)
        if cancel.is_set():
            return []
        source = config.get("source", "schematic")
        await on_log(f"This run measures {MEASURED[source]} ({source}).")
        lacks = layout_folder_missing(project, datasheet) if source != "schematic" else None
        if lacks:
            await on_log(f"{lacks.message} {lacks.hint}")
        there = {path.name for path in root.iterdir()}
        at_once, limited_by = cases_at_once()
        command = [
            *startup,
            "env",
            f"PDK_ROOT={pdks.pdk_root(pdk, self.runtime)}",
            f"PDK={pdk}",
            "cace",
            datasheet.relative_to(root).as_posix(),
            "--source",
            source,
            "--run-path",
            run_dir.relative_to(root).as_posix(),
            "--no-progress-bar",
            *(["--jobs", str(at_once)] if at_once > 1 else ["--sequential"]),
        ]
        if config.get("parameter"):
            command += ["--parameter", config["parameter"]]
        await on_log(
            (f"Up to {at_once} cases run at the same time" if at_once > 1 else
             "The cases run one after the other") + f": {limited_by}.")
        await on_stage("characterization", command)
        result = await self.runtime.run(command, root, on_log, cancel)
        if result.cancelled:
            return []
        table = await asyncio.to_thread(self._write_table, run_dir, datasheet)
        artifacts = self._artifacts(root, run_dir)
        made = sorted(path.name for path in root.glob("gds/*") if path.is_file())
        if source != "schematic" and made and "gds" not in there:
            await on_log(f"CACE made the folder gds in your project. It holds {' and '.join(made)},"
                         " which it wrote from the Magic layout. Delete it if you like: a run "
                         "after the layout makes it again.")
        if result.returncode != 0:
            reason, stopped = "", None
            if result.returncode == LIMIT_MISSED:
                reason = missed_limits(run_dir, table)
            else:
                stopped = first_error(run_dir)
            if stopped is not None:
                reason, log = stopped
                artifacts.insert(0, JobArtifact(
                    name=log.name, path=log.relative_to(root).as_posix(), mediaType="text/plain"))
            job.artifacts = artifacts  # for a look, not as an answer
            if lacks and not reason:
                raise failed(f"CACE exited with code {result.returncode}", lacks)
            raise SimulationFailed(
                reason or f"CACE exited with code {result.returncode}; inspect the run log.")
        return artifacts

    @staticmethod
    def _write_table(run_dir: Path, datasheet: Path) -> dict | None:
        """A file or a number that cannot be read costs the table, not the run."""
        table = None
        with contextlib.suppress(ArithmeticError, OSError, ValueError):
            if table := case_table(run_dir, datasheet):
                (run_dir / CASES).write_text(json.dumps(table, ensure_ascii=False), "utf-8")
        return table

    @staticmethod
    def _artifacts(root: Path, run_dir: Path) -> list[JobArtifact]:
        """The files of the run: the table with the worst value of each limit first, because a run
        with many cases has more files than the list takes."""
        artifacts: list[JobArtifact] = []
        for path in sorted(run_dir.rglob("*"), key=lambda path: (
                path.name != SUMMARY, len(path.relative_to(run_dir).parts), path)):
            if not path.is_file() or len(artifacts) >= 200:
                continue
            suffix = path.suffix.lower()
            if suffix not in {
                ".yaml",
                ".yml",
                ".json",
                ".csv",
                ".svg",
                ".png",
                ".txt",
                ".log",
                ".md",
                ".data",
                ".spice",
            }:
                continue
            media = {
                ".json": "application/json",
                ".csv": "text/csv",
                ".svg": "image/svg+xml",
                ".png": "image/png",
            }.get(suffix, "text/plain")
            artifacts.append(
                JobArtifact(name=path.name, path=path.relative_to(root).as_posix(), mediaType=media)
            )
        return artifacts

    async def _startup_settings(
        self,
        named: str | None,
        pdk: str,
        folder: Path,
        root: Path,
        cancel: asyncio.Event,
        on_stage: Callable[[str, list[str] | None], Awaitable[None]],
        on_log: Callable[[str], Awaitable[None]],
    ) -> list[str]:
        """Command prefix that gives every ngspice of the run the PDK's start-up settings.

        CACE runs ngspice in a folder of its own for each case, so a .spiceinit beside the deck is
        not found. ngspice also looks in the folder named by SPICE_USERINIT_DIR.
        """
        profile = pdks.node(pdk)
        drawn = profile is not None and profile.family == "sky130"  # its symbols say expr('...')
        target = folder / ".spiceinit"
        if named is None:
            if not drawn:
                return []
            folder.mkdir(parents=True, exist_ok=True)
            target.write_text("", encoding="utf-8")
            return self._startup_command(folder, root, drawn)
        if profile is None or profile.analog is None:
            raise SimulationFailed(f"{pdk} has no analog model support in NanoMuck")
        missing = await pdks.missing_analog_files(pdk, self.runtime, schematic=True)
        for label, path in missing.items():
            raise SimulationFailed(f"{profile.title} {label} is missing: {path}. "
                                   f"{pdks.install_hint(profile, label)}")
        if profile.analog.spinit is None:
            return []
        folder.mkdir(parents=True, exist_ok=True)
        copy = ["cp", f"{pdks.pdk_root(pdk, self.runtime)}/{pdk}/{profile.analog.spinit}",
                target.relative_to(root).as_posix()]
        await on_stage("pdk_config", copy)
        result = await self.runtime.run(copy, root, on_log, cancel)
        if result.cancelled:
            return []
        if result.returncode != 0 or not target.is_file():
            raise SimulationFailed(f"Could not load the {pdk} ngspice startup settings")
        return self._startup_command(folder, root, drawn)

    @staticmethod
    def _startup_command(folder: Path, root: Path, drawn: bool) -> list[str]:
        script = ""
        if drawn:
            with (folder / ".spiceinit").open("a", encoding="utf-8", newline="\n") as startup:
                startup.write(f"\n{PLAIN_LINE}\n")
            (folder / "plain_values.sh").write_text(PLAIN_SCRIPT, encoding="utf-8", newline="\n")
            script = 'NANOMUCK_PLAIN_VALUES="$(cat "$1/plain_values.sh")" '
        # The command starts in the project folder, so $PWD is that folder as the tools see it.
        return ["bash", "-c", f'SPICE_USERINIT_DIR="$PWD/$1" {script}exec "${{@:2}}"',
                "cace-startup", folder.relative_to(root).as_posix()]
