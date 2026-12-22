"""Reading back the environment a run recorded (``environment.json`` beside its artifacts).

The pipeline record (``pipeline.build_pipeline``) shows it as its ``environment`` block. A run that
predates toolchain locks has none, and says so: an unrecorded environment is unknown, never
assumed to be the current toolchain.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from nanomuckd.toolchains.manifest import sha256_lf

ENVIRONMENT_FILE = "environment.json"
MAX_BYTES = 512 * 1024
_RUN_ID = re.compile(r"^[A-Za-z0-9_-]+$")

UNRECORDED = {
    "schemaVersion": 1, "state": "unrecorded", "source": None, "runnable": None,
    "summary": "No toolchain environment was recorded for this run (it predates toolchain locks).",
    "pinned": None, "verified": False, "bundle": None, "tools": {}, "pdk": None, "problems": [],
    "path": None, "sha256": None,
}


def read_environment(path: Path, relative: str | None = None) -> dict[str, Any]:
    """The recorded environment at ``path`` with its file digest, or the ``unrecorded`` block."""
    try:
        raw = path.read_bytes()
    except OSError:
        return dict(UNRECORDED)
    if len(raw) > MAX_BYTES:
        return {**UNRECORDED, "state": "unreadable",
                "summary": "The recorded toolchain environment is too large to read."}
    try:
        data = json.loads(raw.decode("utf-8-sig"))
    except (UnicodeError, ValueError):
        return {**UNRECORDED, "state": "unreadable",
                "summary": "The recorded toolchain environment could not be read."}
    if not isinstance(data, dict) or "state" not in data:
        return {**UNRECORDED, "state": "unreadable",
                "summary": "The recorded toolchain environment has an unexpected shape."}
    return {**data, "path": relative or path.name, "sha256": sha256_lf(raw)}


def run_environment(root: Path, build: dict[str, Any] | None,
                    manifest: dict[str, Any] | None) -> dict[str, Any]:
    """The environment of a run: its build job's own record first, else the pipeline's."""
    for folder, record in ((".wafersmith/runs", build), (".wafersmith/pipelines", manifest)):
        name = record.get("id") if record is not None else None
        if isinstance(name, str) and _RUN_ID.match(name):
            path = root / folder / name / ENVIRONMENT_FILE
            if path.is_file():
                return read_environment(path, path.relative_to(root).as_posix())
    return dict(UNRECORDED)
