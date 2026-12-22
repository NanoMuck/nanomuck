"""IDE file operations and project search, confined to the project and reversible.

Deletion moves files into ``.wafersmith/trash/<stamp>/`` instead of erasing them,
so an accidental delete can be restored. Internal directories are never modified.
"""

from __future__ import annotations

import re
import shutil
import time
from collections.abc import Callable
from contextlib import suppress
from datetime import UTC, datetime
from itertools import islice
from pathlib import Path, PurePosixPath
from typing import Any
from uuid import uuid4

from nanomuckd.declared_files import FileUse, with_path_changed, without_path
from nanomuckd.earlier_name import RUN_FOLDER
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.projects.service import walk_project

PROTECTED = {".wafersmith", RUN_FOLDER, ".git"}
SKIP_SEARCH = {
    ".wafersmith", RUN_FOLDER, ".git", "node_modules", "__pycache__", "target",
    "experiment-exports",
}
MAX_RESULTS = 500
MAX_FILE_BYTES = 2 * 1024 * 1024
SEARCH_BUDGET_SECONDS = 5.0
MAX_TRASHED = 200


def trashed_at(stamp: str) -> str | None:
    """The time in the name of a folder of the trash. None for a folder of another name."""
    try:
        moved = datetime.strptime(stamp[:15], "%Y%m%dT%H%M%S").replace(tzinfo=UTC)
    except ValueError:
        return None
    return moved.isoformat().replace("+00:00", "Z")


class WorkspaceOps:
    def __init__(self, projects: ProjectService) -> None:
        self.projects = projects

    def _target(self, root: str, relative: str, descriptor: str | None = None) -> Path:
        target = self.projects._inside_root(root, relative)  # noqa: SLF001
        base = Path(root).resolve()
        parts = target.relative_to(base).parts
        if not parts or parts[0] in PROTECTED:
            raise ProjectError("NanoMuck internal folders cannot be changed from the explorer")
        if descriptor and target == Path(descriptor).resolve():
            raise ProjectError("The open project descriptor cannot be renamed or moved to trash")
        return target

    def create_file(self, root: str, relative: str) -> str:
        target = self._target(root, relative)
        if target.exists():
            raise ProjectError(f"{relative} already exists")
        target.parent.mkdir(parents=True, exist_ok=True)
        self.projects._atomic_write(target, "")  # noqa: SLF001
        return target.relative_to(Path(root).resolve()).as_posix()

    def create_folder(self, root: str, relative: str) -> str:
        target = self._target(root, relative)
        if target.exists():
            raise ProjectError(f"{relative} already exists")
        target.mkdir(parents=True)
        return target.relative_to(Path(root).resolve()).as_posix()

    def rename(self, root: str, relative: str, new_relative: str, descriptor: str) -> str:
        source = self._target(root, relative, descriptor)
        destination = self._target(root, new_relative, descriptor)
        if not source.exists():
            raise ProjectError(f"{relative} does not exist")
        if destination.exists():
            # Windows finds alu.sv under the name ALU.sv, too: other capitals are a new name.
            wanted = destination.with_name(PurePosixPath(new_relative.replace("\\", "/")).name)
            if not destination.samefile(source) or wanted.name == source.name:
                raise ProjectError(f"{new_relative} already exists")
            destination = wanted
        if source in destination.parents:
            raise ProjectError("A folder cannot be moved inside itself")
        destination.parent.mkdir(parents=True, exist_ok=True)
        source.rename(destination)
        return destination.relative_to(Path(root).resolve()).as_posix()

    def trash(self, root: str, relative: str, descriptor: str) -> dict[str, str]:
        source = self._target(root, relative, descriptor)
        if not source.exists():
            raise ProjectError(f"{relative} does not exist")
        base = Path(root).resolve()
        stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%S") + "-" + uuid4().hex[:6]
        destination = base / ".wafersmith" / "trash" / stamp / source.relative_to(base)
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(source), str(destination))
        return {"original": source.relative_to(base).as_posix(),
                "trashed": destination.relative_to(base).as_posix()}

    def rename_with_settings(self, project: ProjectInfo, relative: str, new_relative: str,
                             ) -> tuple[str, ProjectInfo]:
        """The file or folder under its new path, and the project settings that name it there."""
        root, descriptor = project.root, project.descriptorPath
        base = Path(root).resolve()
        old, new = (self._target(root, name, descriptor).relative_to(base).as_posix()
                    for name in (relative, new_relative))
        if old == new:  # only other capitals: resolving gives the name that is on the disk
            new = PurePosixPath(old).with_name(
                PurePosixPath(new_relative.replace("\\", "/")).name).as_posix()
        settings = with_path_changed(project.descriptor, old, new)
        self.projects._validate(settings)  # noqa: SLF001
        path = self.rename(root, relative, new_relative, descriptor)
        return path, self._settings_or_back(
            project, settings, lambda: self.rename(root, path, old, descriptor))

    def trash_with_settings(self, project: ProjectInfo, relative: str,
                            ) -> tuple[dict[str, str], ProjectInfo, list[FileUse]]:
        """As ``trash``, and taken out of the project settings. The third part of the answer is
        what stays named there, because a project without it would not be valid."""
        root, descriptor = project.root, project.descriptorPath
        old = self._target(root, relative, descriptor).relative_to(Path(root).resolve()).as_posix()
        settings, stay = without_path(project.descriptor, old,
                                      self.projects._validate)  # noqa: SLF001
        moved = self.trash(root, relative, descriptor)
        return moved, self._settings_or_back(
            project, settings, lambda: self.restore(root, moved["trashed"])), stay

    def _settings_or_back(self, project: ProjectInfo, settings: dict,
                          back: Callable[[], object]) -> ProjectInfo:
        """Writes the settings, or puts the file back where it was: never one without the other."""
        if settings == project.descriptor:
            return project
        file = Path(project.descriptorPath)
        try:
            before = file.read_bytes()
        except OSError:
            back()
            raise
        try:
            return self.projects.replace_descriptor(project, settings)
        except (ProjectError, OSError):
            # They can be written already: what failed may have been reading them again.
            with suppress(OSError):
                if file.read_bytes() != before:
                    self.projects._atomic_write(file, before.decode("utf-8"))  # noqa: SLF001
            back()
            raise

    def restore(self, root: str, trashed: str) -> str:
        base = Path(root).resolve()
        source = self.projects._inside_root(root, trashed)  # noqa: SLF001
        trash = base / ".wafersmith" / "trash"
        if trash not in source.parents or not source.exists():
            raise ProjectError("Not an item in this project's trash")
        relative = source.relative_to(trash).parts[1:]
        if not relative:
            raise ProjectError("Not an item in this project's trash")
        destination = self._target(root, Path(*relative).as_posix())
        if destination.exists():
            raise ProjectError(f"{Path(*relative).as_posix()} already exists; rename it first")
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(source), str(destination))
        for folder in source.parents:  # the folders it stood in, as far as nothing else is in them
            if folder == trash or any(folder.iterdir()):
                break
            folder.rmdir()
        return destination.relative_to(base).as_posix()

    def trashed(self, root: str) -> dict[str, Any]:
        """What lies in the project's trash, the newest first, and how many older ones are not
        named. Which item was moved needs no record: below its stamp each folder holds only the
        next one, down to the file or folder itself. Bringing that back gives the same files."""
        base = Path(root).resolve()
        trash = base / ".wafersmith" / "trash"
        stamps = sorted((path for path in trash.iterdir() if path.is_dir()),
                        key=lambda path: path.name, reverse=True) if trash.is_dir() else []
        items: list[dict[str, Any]] = []
        more = 0
        for stamp in stamps:
            item = stamp
            while item.is_dir() and not item.is_symlink() and not item.is_junction():
                inside = list(islice(item.iterdir(), 2))
                if len(inside) != 1:
                    break
                item = inside[0]
            if item == stamp and not inside:
                continue  # an empty folder that an earlier version left behind
            if len(items) == MAX_TRASHED:
                more += 1
                continue
            folder = item.is_dir()
            # A person can put things there by hand: a folder with many items has no one name.
            original = item.relative_to(stamp).as_posix()
            items.append({
                "trashed": item.relative_to(base).as_posix(), "original": original,
                "when": trashed_at(stamp.name), "kind": "directory" if folder else "file",
                "files": sum(not inner for _, inner in walk_project(item, set())) if folder else 1,
            })
        return {"items": items, "more": more}

    def search(self, root: str, query: str, *, regex: bool = False,
               case_sensitive: bool = False) -> dict[str, Any]:
        if not query or len(query) > 200:
            raise ProjectError("Search text must be 1-200 characters")
        flags = 0 if case_sensitive else re.IGNORECASE
        try:
            pattern = re.compile(query if regex else re.escape(query), flags)
        except re.error as error:
            raise ProjectError(f"Invalid regular expression: {error}") from error
        base = Path(root).resolve()
        results: list[dict[str, Any]] = []
        started = time.monotonic()
        truncated = False
        files = 0
        for path, folder in walk_project(base, SKIP_SEARCH):
            if folder or not path.is_file() or path.stat().st_size > MAX_FILE_BYTES:
                continue
            if time.monotonic() - started > SEARCH_BUDGET_SECONDS:
                truncated = True
                break
            try:
                data = path.read_bytes()
            except OSError:
                continue
            if b"\x00" in data[:4096]:
                continue
            files += 1
            for number, line in enumerate(data.decode("utf-8", errors="replace").splitlines(), 1):
                match = pattern.search(line)
                if match:
                    results.append({"path": path.relative_to(base).as_posix(), "line": number,
                                    "column": match.start() + 1, "text": line.strip()[:240]})
                    if len(results) >= MAX_RESULTS:
                        truncated = True
                        break
            if truncated:
                break
        return {"results": results, "truncated": truncated, "filesSearched": files}
