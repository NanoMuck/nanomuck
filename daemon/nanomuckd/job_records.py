"""Saved job records, parsed once and remembered for as long as their file does not change.

The IDE re-reads the pipeline record every 1.5 seconds while a build runs, and the lab summary
reads the newest records of a project. Both need the ``job.json`` files of a project, which grow
with its history: a record carries up to 10,000 log lines, so a project with hundreds of builds
holds tens of megabytes of JSON that no reader of ours needs (the logs are served by the job
routes). Parsing all of it on every poll cost about 0.8 s of CPU at 400 builds (measured with
2,000 log lines each), and the cost grew with every run the user made.

``read_record`` parses a file when its stamp (modification time, size, file id) is new, drops the
``logs`` key, and returns the same dictionary until the file is replaced. Callers must treat the
result as read-only. A file modified within the last ``SETTLE_NS`` is never remembered: file
systems stamp with a coarse clock, so two writes in one tick with the same size would look
identical, and the record being written right now (a running build saves on every stage change)
is exactly the one that must be read afresh.
"""

from __future__ import annotations

import json
import os
import re
import threading
import time
from collections import OrderedDict
from pathlib import Path
from typing import Any

MAX_RECORD_BYTES = 64 * 1024 * 1024  # a file larger than any real record is not read at all
MAX_ENTRIES = 4096
SETTLE_NS = 2_500_000_000  # younger than this: read again next time
RUN_ID = re.compile(r"[A-Za-z0-9_-]+")
# The ids under which the files of earlier runs are viewed (earlier_runs.py). No saved record may
# claim one.
VIEW_PREFIX = "earlier-"

_lock = threading.Lock()
_cache: OrderedDict[str, tuple[tuple[int, int, int], dict[str, Any]]] = OrderedDict()
_counters = {"hits": 0, "parses": 0}


def run_folder(root: str | Path, name: Any) -> Path | None:
    """``<root>/.wafersmith/runs/<name>`` with links followed, when ``name`` is a run id.
    ``.wafersmith`` or ``runs`` may be a link or junction that stays inside the project, not
    one that leads out of it. The run folder itself may be neither: being somewhere inside the
    project is not enough, since such a link could stand in for another run."""
    if not isinstance(name, str) or not RUN_ID.fullmatch(name):
        return None
    try:
        project = Path(root).resolve(strict=True)
        runs = (project / ".wafersmith" / "runs").resolve(strict=True)
        expected = runs / name
        found = (project in runs.parents and expected.resolve(strict=True) == expected
                 and expected.is_dir())
    except (OSError, ValueError, RuntimeError):
        return None
    return expected if found else None


def _plain_path(path: str) -> str:
    """``path`` without the differences of spelling other than letter case: slashes, a trailing
    separator, dot segments and, on Windows, the ``\\\\?\\`` prefix of a drive or share path."""
    if os.name == "nt":
        path = path.replace("/", "\\")
        if path[:8].upper() == "\\\\?\\UNC\\":
            path = "\\\\" + path[8:]
        elif path.startswith("\\\\?\\") and path[5:6] == ":":
            path = path[4:]
    return os.path.normpath(path)


def same_folder(recorded: Any, root: str) -> bool:
    """Whether a saved ``projectRoot`` names the opened folder ``root``, in the same spelling or
    another: slashes, a trailing separator, dot segments, a ``\\\\?\\`` prefix, and letter case
    where the filesystem says that both spellings are one folder.

    The text decides first: only a path that reads as ``root`` apart from letter case is ever
    looked up, so a record cannot make the service open another path, such as a network share.
    A link, or any other path that merely leads to the folder, does not count. The job managers
    and most other readers are stricter and compare the saved text as written."""
    if not isinstance(recorded, str) or not recorded or "\x00" in recorded:  # not a path
        return False
    saved, here = _plain_path(recorded), _plain_path(root)
    if saved == here:
        return True
    if saved.lower() != here.lower():
        return False
    try:  # a case-sensitive directory can hold both spellings as two folders
        return os.path.samefile(saved, here)
    except (OSError, ValueError):
        return False


def may_be_this_folders(run: Path, root: str) -> bool:
    """Whether the files of the run folder ``run`` may stand for the project at ``root``: its
    record names that folder (see same_folder), or it holds no record. False for a run that
    came with a copied or moved project, and for a record that cannot be read."""
    path = run / "job.json"
    if not path.is_file():
        return True
    record = read_record(path)
    return record is not None and same_folder(record.get("projectRoot"), root)


def read_record(path: Path, *, max_bytes: int = MAX_RECORD_BYTES,
                drop: tuple[str, ...] = ("logs",)) -> dict[str, Any] | None:
    """The JSON object saved at ``path`` without the ``drop`` keys; None when the file is missing,
    larger than ``max_bytes``, not JSON or not an object. Read-only: do not modify the result."""
    try:
        stat = path.stat()
    except OSError:
        return None
    if stat.st_size > max_bytes:
        return None
    key = str(path)
    stamp = (stat.st_mtime_ns, stat.st_size, stat.st_ino)
    with _lock:
        entry = _cache.get(key)
        if entry is not None and entry[0] == stamp:
            _cache.move_to_end(key)
            _counters["hits"] += 1
            return entry[1]
    try:
        record = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, RecursionError):
        return None
    if not isinstance(record, dict):
        return None
    for name in drop:
        record.pop(name, None)
    settled = time.time_ns() - stat.st_mtime_ns >= SETTLE_NS
    with _lock:
        _counters["parses"] += 1
        if settled:
            _cache[key] = (stamp, record)
            _cache.move_to_end(key)
            while len(_cache) > MAX_ENTRIES:
                _cache.popitem(last=False)
        else:
            _cache.pop(key, None)
    return record


# The types of the values that the readers of a saved record use. Every record NanoMuck writes
# fits (models.Job is stricter); one that does not was damaged or edited by hand.
_TEXT, _FIELDS = (str, type(None)), (dict, type(None))
_RECORD = {"id": str, "kind": str, "status": str, "stage": _TEXT, "error": _TEXT,
           "createdAt": _TEXT, "startedAt": _TEXT, "completedAt": _TEXT, "runOptions": _FIELDS,
           "metrics": _FIELDS, "inputFingerprint": _FIELDS, "buildEvidence": _FIELDS,
           "toolVersions": _FIELDS}
_ARTIFACT = {"name": str, "path": str}
_STAGE = {"id": str, "status": _TEXT, "startedAt": _TEXT, "completedAt": _TEXT}
_CHECK = {"id": str, "label": str, "status": str, "detail": _TEXT, "step": _TEXT}


def _fits(value: Any, shape: dict[str, Any]) -> bool:
    return isinstance(value, dict) and all(
        isinstance(value.get(key), kinds) for key, kinds in shape.items())


def _all_fit(value: Any, shape: dict[str, Any]) -> bool:
    return isinstance(value, list) and all(_fits(item, shape) for item in value)


def _all_text(value: Any) -> bool:
    return isinstance(value, list) and {type(item) for item in value} <= {str}


def readable(job: dict[str, Any]) -> bool:
    """Whether the overview, the chip guide, the run records and the window can use this saved
    record. One that does not fit is left out wherever runs are read, and never deleted."""
    if not _fits(job, _RECORD):
        return False
    options, evidence = job.get("runOptions") or {}, job.get("buildEvidence") or {}
    return (_all_text(job.get("logs", [])) and _all_text(options.get("skipSteps", []))
            and _all_fit(job.get("artifacts", []), _ARTIFACT)
            and _all_fit(job.get("stages", []), _STAGE)
            and _all_fit(evidence.get("checks", []), _CHECK))


def clear() -> None:
    """Forget everything (tests; a project folder that was replaced wholesale)."""
    with _lock:
        _cache.clear()
        _counters.update(hits=0, parses=0)


def counters() -> dict[str, int]:
    """How many reads were answered from memory and how many parsed a file (tests, benchmarks)."""
    with _lock:
        return dict(_counters)
