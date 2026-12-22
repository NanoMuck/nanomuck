"""Names from the time when the program was called SiliconBench (until 0.5.0-rc.3) and then
Wafersmith (0.5.0-rc.4).

An old project keeps the files that it has. They are found, read and updated under their old name,
and nothing is renamed. Files that are new get the new name. The hidden folder ``.wafersmith`` of a
project, with its builds, keeps its name in all projects.
"""

from __future__ import annotations

from pathlib import Path

RUN_FOLDER = ".siliconbench"  # the runs and the trash of the first program: kept, never shown
LOCK = ("wafersmith.lock.json", "siliconbench.lock.json")
SUITE = ("wafersmith-suite.json", "siliconbench-suite.json")
BUNDLE = ("wafersmith-bundle.json", "siliconbench-bundle.json")


def scratch_directory(job_id: str, run: Path) -> str:
    """The Linux folder that a build worked in. The files of the finished ``run`` name it, and a
    build of 0.5.0-rc.4 has the earlier name there."""
    earlier = f"/tmp/wafersmith-flow-{job_id}"
    try:
        recorded = (run / "resolved.json").read_text(encoding="utf-8", errors="replace")
    except OSError:
        recorded = ""
    return earlier if f"{earlier}/" in recorded else f"/tmp/nanomuck-flow-{job_id}"


def kept_name(folder: str | Path, name: str, earlier: tuple[str, ...]) -> str:
    """``name``, or the newest earlier one when the folder has only a file with such a name."""
    new = Path(folder) / name
    if new.exists() or new.is_symlink():
        return name
    return next((old for old in earlier if (Path(folder) / old).is_file()), name)
