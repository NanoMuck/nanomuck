"""Asking once before NanoMuck runs code that came with a project.

A project can bring code: testbenches, scripts, constraint files (Tcl) and commands in its project
file. Simulating, building or checking it runs that code with the person's own rights, and the Linux
runtime reaches the Windows files. So every route that runs something of a project first calls
``require_trust``. Only a project that this service made from a built-in template passes without a
question; every other one needs the person's yes (project_trust_api.py), once per folder.

This is consent, not a sandbox: it limits nothing that the code does after the yes.

The answer is one small file per project folder in the person's own settings folder, beside the
tool bindings: ``project-trust/<sha256 of the folder's path>.json``. It is never inside the project,
so it cannot arrive with a copy, a ZIP or a USB stick. It also holds the folder's identity on the
disk, so another folder that later takes the same path is asked about again.
"""

from __future__ import annotations

import json
import logging
import os
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from nanomuckd.design_suite import binding_path
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.projects.project_file import project_files

SCHEMA = 1
CODE = "project-not-trusted"
NOT_TRUSTED = (
    "Nothing was started: NanoMuck has no record of making this project on this PC, and nobody "
    "has said that they trust it. Start it from the NanoMuck window and answer the question.")

logger = logging.getLogger(__name__)


class ProjectNotTrusted(Exception):
    """The project needs the person's yes first. Derived from Exception alone: the run routes turn
    ValueError, RuntimeError, OSError and KeyError into other answers, which would lose the code
    that makes the window ask."""

    def __init__(self, root: str, name: str, descriptor_path: str | None) -> None:
        super().__init__(NOT_TRUSTED)
        self.root, self.name, self.descriptor_path = root, name, descriptor_path

    def body(self) -> dict[str, Any]:
        return {"detail": NOT_TRUSTED, "code": CODE, "root": self.root, "name": self.name,
                "descriptorPath": self.descriptor_path}


def record_path(root: str | Path) -> Path:
    """Where the answer for this folder is kept: the same folder and name rule as binding_path."""
    binding = binding_path(Path(root).expanduser())
    return binding.parent.parent / "project-trust" / binding.name


def folder_identity(root: str | Path) -> dict[str, int]:
    """What tells this folder from another one that had or gets the same path."""
    info = os.stat(root)
    created = getattr(info, "st_birthtime_ns", None)
    if created is None:  # Python 3.11 on Windows; on Linux the change time moves with every file
        created = info.st_ctime_ns if os.name == "nt" else 0
    return {"index": info.st_ino, "created": created}


def trust_of(root: str | Path) -> dict[str, Any] | None:
    """The record of this folder, or None. A record that cannot be read, is not one of ours or
    belongs to another folder counts as no record."""
    try:
        record = json.loads(record_path(root).read_text(encoding="utf-8"))
        if (isinstance(record, dict) and record.get("schemaVersion") == SCHEMA
                and record.get("how") in ("created", "asked")
                and os.path.normcase(str(record.get("root")))
                == os.path.normcase(str(Path(root).resolve()))
                and record.get("folder") == folder_identity(root)):
            return record
    except (OSError, ValueError):
        pass
    return None


def record_trust(root: str | Path, how: Literal["created", "asked"]) -> None:
    """Write the record (atomically). Raises OSError when it cannot be written."""
    folder = Path(root).resolve(strict=True)
    path = record_path(folder)
    path.parent.mkdir(parents=True, exist_ok=True)
    ProjectService._atomic_write(path, json.dumps({  # noqa: SLF001
        "schemaVersion": SCHEMA, "root": str(folder), "how": how,
        "at": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "folder": folder_identity(folder)}, indent=2) + "\n")


def record_created(project: ProjectInfo) -> None:
    """After POST /api/v1/projects made the project. Never fails: without the record the first run
    asks, which is no reason to call a project that exists a failure."""
    try:
        record_trust(project.root, "created")
    except (OSError, ValueError) as error:
        logger.warning("Could not record that NanoMuck made this project, so its first run "
                       "will ask: %s", error)


def forget(root: str | Path) -> None:
    """Remove the record of a path that is about to receive files from somewhere else."""
    record_path(root).unlink(missing_ok=True)


def project_folder(root: str) -> Path:
    """The resolved folder, when it holds a NanoMuck project."""
    folder = Path(root).expanduser().resolve(strict=True)
    if not project_files(folder):
        raise ProjectError("This folder holds no NanoMuck project.")
    return folder


def require_trust(project: ProjectInfo | str) -> None:
    """Raise ProjectNotTrusted unless the person made or trusted this project. Takes a project, or
    the folder for the routes that know only that (a folder that does not exist raises OSError, as
    it does in those routes without this check)."""
    if isinstance(project, str):
        folder = Path(project).expanduser().resolve(strict=True)
        found = project_files(folder)
        root, path = str(folder), str(found[0]) if len(found) == 1 else None
        name = found[0].stem if path else folder.name
    else:
        root, path = project.root, project.descriptorPath
        name = str(project.descriptor.get("name") or Path(project.root).name)
    if trust_of(root) is None:
        raise ProjectNotTrusted(root, name, path)
