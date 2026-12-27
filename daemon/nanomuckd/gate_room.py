"""Whether the gates of a design fit on its chip: one answer for the card of the timing check, for
Problems and for the question before a build.

The gates are known from the earlier runs of this very design: a timing check has those of the
synthesis, and a build that found no place for them also knows what it added. A run with the size of
now knows more than any estimate: when it was accepted, or routed without an error, there was room.
A run that was stopped, one of an experiment and one of a single block say nothing about this chip.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path, PurePosixPath
from typing import Any

from nanomuckd import chip_size, failures
from nanomuckd.design_suite import suite_name
from nanomuckd.freshness import OTHER_INPUTS, changed_files, settings_digest
from nanomuckd.hdl import posix_path
from nanomuckd.job_records import read_record, readable
from nanomuckd.models import ProjectInfo
from nanomuckd.module_parameters import for_build

SAME_GATES = 0.02   # so much may two syntheses of one design differ and count as the same
LOOK_BACK = 12      # runs. The answer nearly always comes from the first or the second one
SETTINGS = ("DESIGN_NAME", "PDK", "STD_CELL_LIBRARY", "DIE_AREA", *chip_size.FRAMES,
            *(f"{side}_MARGIN_MULT" for side in chip_size.SIDES), "SYNTH_PARAMETERS")
Files = Callable[[], dict[str, str]]   # the digest of every file, asked for only when it counts


@dataclass(frozen=True)
class Run:
    """One earlier run that made the gates of this design."""

    job: dict[str, Any]
    steps: Path
    here: bool                     # with the width, height and edge that the project asks for now
    synthesis: float               # its gates in µm²
    fill: chip_size.Fill | None    # how full it was, when it ended without a place for them
    said: dict[str, Any] | None    # what its gates say about the size of now


def records(project: ProjectInfo) -> list[dict[str, Any]]:
    """The ended builds of the whole design and its timing checks, the newest first."""
    runs = Path(project.root) / ".wafersmith" / "runs"
    found = [job for path in runs.glob("asic-*/job.json") if (job := read_record(path))
             and readable(job) and job.get("projectRoot") == project.root
             and job.get("kind") == "asic_flow" and job.get("status") in {"succeeded", "failed"}
             and not job.get("experiment") and not (job.get("runOptions") or {}).get("block")]
    return sorted(found, key=lambda job: job.get("createdAt") or "", reverse=True)


@lru_cache(maxsize=64)   # it has 100 kB, and the overview asks again and again
def _resolved(path: str, _changed: int, _length: int) -> dict[str, Any]:
    try:
        made = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError, RecursionError):
        return {}
    return {key: made[key] for key in SETTINGS if key in made} if isinstance(made, dict) else {}


def _made(descriptor: dict[str, Any], steps: Path) -> dict[str, Any] | None:
    """The settings of a saved run of this design in this process. None: it is another one."""
    file, asic = steps / "resolved.json", descriptor["asic"]
    try:
        found = file.stat()
    except OSError:
        return None
    made = _resolved(str(file), found.st_mtime_ns, found.st_size)
    same = {"DESIGN_NAME": descriptor["design"]["top"], "PDK": asic["pdk"],
            "STD_CELL_LIBRARY": asic["scl"]}
    # The same source has other gates with other values for its parameters.
    return made if all(made.get(key) == value for key, value in same.items()) and sorted(
        made.get("SYNTH_PARAMETERS") or []) == sorted(for_build(descriptor)) else None


def _run(descriptor: dict[str, Any], job: dict[str, Any], steps: Path) -> Run | None:
    if (made := _made(descriptor, steps)) is None:
        return None
    fill, plain = chip_size.fill_of(steps), chip_size.gates_of(steps)
    if not (gates := fill.gates if fill and fill.counts else plain):
        return None
    edge = fill if chip_size.same_edge(descriptor, made) else None
    return Run(job, steps, chip_size.same_size(descriptor, made), plain or gates, fill,
               chip_size.advice(descriptor, steps, gates, edge))


def _had_room(run: Run) -> bool:
    """The gates of this run found a place, and their wires as well."""
    if (run.job.get("buildEvidence") or {}).get("accepted"):
        return True
    routed = (chip_size.metrics_after(run.steps, f"openroad-{step}")
              for step in ("stapostpnr", "detailedrouting"))
    # The number of the last step counts. Without one nobody knows whether the wires found a way.
    return next((found["route__drc_errors"] == 0 for found in routed
                 if found and "route__drc_errors" in found), False)


def _same_circuit(project: ProjectInfo, job: dict[str, Any], files: dict[str, str]) -> bool:
    """No file that the gates come from is another one since this run: none that it read, but for
    the timing file and the tools."""
    apart = {*OTHER_INPUTS, suite_name(project.root),
             posix_path((project.descriptor.get("asic") or {}).get("sdc") or "")}
    return not any(posix_path(name) not in apart
                   and PurePosixPath(name).suffix.lower() != ".sdc"   # one that had another name
                   for name in changed_files(job, files, project.descriptor))


def advice(project: ProjectInfo, files: Files) -> dict[str, Any] | None:
    """What a person should know about the size of the chip (``chip_size.advice``). None: the gates
    fit, or nothing is known of them."""
    run = _answer(project, files, records(project))
    return run and run.said


def _answer(project: ProjectInfo, files: Files, jobs: list[dict[str, Any]]) -> Run | None:
    """The run that knows most about the size of now, when it has something to say."""
    from nanomuckd.timing_check import same_but_size, steps_of

    descriptor = project.descriptor
    if chip_size.size(descriptor) is None or not (descriptor.get("design") or {}).get("sources"):
        return None
    runs: list[Run] = []
    for job in jobs:
        if run := _run(descriptor, job, steps_of(project.root, job)):
            runs.append(run)
        if len(runs) == LOOK_BACK:
            break
    if not any(run.said for run in runs):
        return None
    now = files()
    runs = [run for run in runs if _same_circuit(project, run.job, now)]
    if not runs:
        return None
    # Other settings can make other gates. Those of now count, else those of the newest run.
    settings = settings_digest(descriptor, "asic_flow")
    first = next((run for run in runs if run.job.get("settingsDigest") == settings
                  or same_but_size(project, run.job)), runs[0])
    runs = [run for run in runs
            if abs(run.synthesis - first.synthesis) <= SAME_GATES * first.synthesis]
    known = next((run for run in runs if run.here and (run.fill or _had_room(run))), None)
    if known and not known.fill:
        return None   # there was room with this very size
    found = known or next((run for run in runs if run.fill), first)
    return found if found.said else None


def in_problems(project: ProjectInfo, files: Files) -> dict[str, Any] | None:
    """The same for Problems, when the gates hardly fit. An empty chip is no problem, and nothing is
    said twice: a build that found no place for its gates has a row of its own there. This row says
    the same when it offers the same size, or when the answer without a size is its own."""
    from nanomuckd.timing_check import part_run, steps_of

    jobs = records(project)
    run = _answer(project, files, jobs)
    if not run or not run.said["small"]:
        return None
    whole = next((job for job in jobs if not part_run(job)), None)
    if whole and whole["status"] == "failed" and (
            failures.recorded(whole).action == "settings.asic"):
        size = run.said.get("useSize")
        row = chip_size.offered(project.descriptor, steps_of(project.root, whole))
        if (row == size) if size else (run.here and run.job["id"] == whole["id"]):
            return None
    return run.said
