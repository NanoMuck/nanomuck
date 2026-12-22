"""Runs that came with a copied or moved project folder: shown as history, never counted.

A saved record counts only where it names the folder it is in: the job managers, the pipeline
view, the guide and the other readers compare its ``projectRoot``. A folder that was copied or
moved therefore holds records that none of them takes. This module is the one reader for those:
the well-formed ``job.json`` files in the opened project's own ``.wafersmith/runs/<id>/``
whose saved ``projectRoot`` is written differently from the opened folder. That includes a record
that only spells this folder differently (after a case-only rename, say): it is listed here with
``sameFolder``, while chip assembly and the latest netlist take it as this folder's
(job_records.same_folder).

Whoever made the folder wrote every byte of these records, and the folder name is no proof of
anything, so:

* the result (``EarlierRun``) is not a ``Job`` and never joins a job manager. It copies only the
  listed fields, bounded and without control characters, and what the record says about itself is
  called ``recordedStatus`` and ``recordedAccepted``;
* the saved ``projectRoot``, and every other saved path, is never used to reach a file. Files are
  served from the opened folder, from inside the run's own folder, under a per-folder view id.
  The saved folder is only compared with the opened one;
* nothing is written, adopted or rewritten.
"""

from __future__ import annotations

import hashlib
import os
import re
import unicodedata
from pathlib import Path
from typing import Any

from nanomuckd.job_records import (
    RUN_ID,
    VIEW_PREFIX,
    read_record,
    run_folder,
    same_folder,
)
from nanomuckd.jobs.manager import UNOWNED_ERROR
from nanomuckd.models import EarlierRun, EarlierRunList, Job, JobArtifact, ProjectInfo
from nanomuckd.run_names import run_name

MAX_RUNS = 500  # listed, newest first; the rest are counted
MAX_ARTIFACTS = 2000  # per run (a full LibreLane build lists about 200)
MAX_NAME = 200
MAX_BENCH = 240  # as saved (jobs/manager.py): the viewer's saved view is keyed by it
MAX_PATH = 1024
MAX_ERROR = 2000
# Control, formatting (which includes the bidirectional overrides), surrogate and separator
# characters: text from a record is shown as plain text and nothing in it may rearrange it.
HIDDEN = frozenset({"Cc", "Cf", "Cs", "Zl", "Zp"})
VIEW_ID = re.compile(VIEW_PREFIX + r"([0-9a-f]{12})-([A-Za-z0-9_-]+)")

# View-id folder key -> the opened folder, filled when that folder's runs are listed.
_folders: dict[str, str] = {}


def _key(root: str) -> str:
    return hashlib.sha256(os.path.normcase(root).encode("utf-8", "surrogatepass")).hexdigest()[:12]


def load(root: str, name: str) -> tuple[dict[str, Any], Job] | None:
    """The run folder ``name`` of the project at ``root`` as an earlier run: the saved record and
    the same validated as a job. None for anything else: no such run folder, a link, a record
    that is malformed, too large or names another run, or one that counts here (it names this
    folder). The listing, the overview's count and the file route all read through here."""
    if not RUN_ID.fullmatch(name):
        return None
    # Asked first because it costs one cached read: most records count here, and following the
    # links of their folders (below) takes far longer. The answer is taken again after that.
    first = read_record(Path(root) / ".wafersmith" / "runs" / name / "job.json")
    if first is None or first.get("projectRoot") == root:
        return None
    folder = run_folder(root, name)
    if folder is None:
        return None
    path = folder / "job.json"
    try:
        if path.resolve(strict=True) != path or not path.is_file():
            return None
        record = read_record(path)
        if record is None or record.get("id") != name:
            return None
        recorded = record.get("projectRoot")
        if not isinstance(recorded, str) or not recorded or recorded == root:
            return None
        return record, Job.model_validate(record)
    except Exception:  # whatever a made-up record raises, it never hides the others
        return None


def _names(root: str) -> list[str]:
    """The names in the runs folder of the project at ``root``."""
    runs = Path(root) / ".wafersmith" / "runs"
    try:
        return [entry.name for entry in runs.iterdir()] if runs.is_dir() else []
    except OSError:
        return []


def _found(root: str) -> list[tuple[int, str, dict[str, Any], Job]]:
    """Every earlier run of the project at ``root``, the newest saved record first."""
    runs = Path(root) / ".wafersmith" / "runs"
    found = []
    for name in _names(root):
        loaded = load(root, name)
        if loaded is None:
            continue
        try:
            saved = (runs / name / "job.json").stat().st_mtime_ns
        except OSError:
            continue
        found.append((saved, name, *loaded))
    return sorted(found, key=lambda item: item[:2], reverse=True)


def _text(value: str, limit: int) -> str:
    """``value`` as one line of at most ``limit`` characters, without hidden characters."""
    return "".join(
        " " if char in "\t\r\n" else char for char in value[: limit * 4]
        if char in "\t\r\n" or unicodedata.category(char) not in HIDDEN)[:limit]


def _in_run(path: str, prefix: str) -> bool:
    """Whether a listed (forward slash) path stays under the run's own folder, as written."""
    if len(path) > MAX_PATH or not path.startswith(prefix) or _text(path, MAX_PATH) != path:
        return False
    parts = path[len(prefix):].split("/")
    # A colon is never part of a file name on Windows: a drive or a hidden stream.
    return not any(part in {"", ".", ".."} or (os.name == "nt" and ":" in part)
                   for part in parts)


def _listed(job: Job) -> tuple[list[JobArtifact], int]:
    """The files of a record that may be shown, and how many it lists that are not."""
    prefix = f".wafersmith/runs/{job.id}/"
    kept: list[JobArtifact] = []
    for item in job.artifacts:
        path = item.path.replace("\\", "/")
        if len(kept) < MAX_ARTIFACTS and _in_run(path, prefix):
            kept.append(JobArtifact(name=_text(item.name, MAX_NAME), path=path,
                                    mediaType=_text(item.mediaType, MAX_NAME)))
    return kept, len(job.artifacts) - len(kept)


def _view(root: str, record: dict[str, Any], job: Job) -> EarlierRun:
    """Built field by field from the validated record; nothing else of it is passed on."""
    unknown = job.status in {"queued", "running"}  # nobody here is executing it
    artifacts, hidden = _listed(job)
    evidence = job.buildEvidence
    return EarlierRun(
        id=f"{VIEW_PREFIX}{_key(root)}-{job.id}",
        runId=job.id,
        projectRoot=root,
        recordedIn=_text(record["projectRoot"], MAX_PATH),  # shown only, never opened
        sameFolder=same_folder(record["projectRoot"], root),
        kind=job.kind,
        runName="Earlier run · " + _text(run_name(record), MAX_NAME),
        projectName=_text(job.projectName, MAX_NAME),
        # A job without a saved date is given today's: an earlier run says it has none.
        createdAt=job.createdAt if record.get("createdAt") is not None else None,
        startedAt=job.startedAt,
        completedAt=job.completedAt,
        recordedStatus="unknown" if unknown else job.status,
        recordedAccepted=bool(job.kind == "asic_flow" and job.status == "succeeded"
                              and evidence and evidence.accepted and evidence.checks),
        error=UNOWNED_ERROR if unknown
        else _text(job.error, MAX_ERROR) if job.error else None,
        benchId=_text(job.benchId, MAX_BENCH) if job.benchId else None,
        artifacts=artifacts,
        filesNotShown=hidden,
    )


def count(project: ProjectInfo) -> int:
    """How many earlier runs an opened project holds. Part of every Overview, so no run is
    kept or ordered."""
    return sum(load(project.root, name) is not None for name in _names(project.root))


def listing(project: ProjectInfo) -> EarlierRunList:
    """The newest ``MAX_RUNS`` earlier runs of an opened project and how many more there are.
    Remembers the folder, so that ``artifact`` can serve their files."""
    found = _found(project.root)
    _folders[_key(project.root)] = project.root
    return EarlierRunList(
        runs=[_view(project.root, record, job) for _, _, record, job in found[:MAX_RUNS]],
        notShown=max(0, len(found) - MAX_RUNS))


def artifact(view_id: str, path: str) -> Path | None:
    """The file ``path`` of the earlier run ``view_id``, in the folder that was listed. None
    unless the record still is an earlier run there, lists the file, and the file is a regular
    file inside that run's own folder with every link followed."""
    match = VIEW_ID.fullmatch(view_id)
    root = _folders.get(match[1]) if match else None
    loaded = load(root, match[2]) if match and root is not None else None
    if loaded is None or all(item.path != path for item in _listed(loaded[1])[0]):
        return None
    folder = run_folder(root, match[2])
    if folder is None:
        return None
    try:
        # A listed path starts with the run's own folder, as written (see _listed). The folder
        # may be elsewhere in the project, behind a linked .wafersmith or runs.
        inside = path.removeprefix(f".wafersmith/runs/{match[2]}/")
        target = (folder / inside).resolve(strict=True)
        return target if folder in target.parents and target.is_file() else None
    except (OSError, ValueError, RuntimeError):
        return None
