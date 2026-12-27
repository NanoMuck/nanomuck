"""The folder a person names for a new project, and the plain sentence when it cannot be used.

The sentences are for somebody who typed or chose a path: they name the folder and what to do next,
never an error number of Windows.
"""

from __future__ import annotations

import errno
import json
from pathlib import Path

from nanomuckd import earlier_name
from nanomuckd.models import ProjectInfo
from nanomuckd.projects.project_file import project_files

WINDOWS_DISK_FULL = {39, 112}


class ProjectError(ValueError):
    pass


class MissingFolderError(ProjectError):
    """The folder is not there. ``can_create`` says that making this one folder would be enough."""

    def __init__(self, folder: Path) -> None:
        super().__init__(f"The folder {folder} does not exist.")
        self.folder = folder
        try:
            self.can_create = folder.parent.is_dir()
        except OSError:
            self.can_create = False


def not_usable(folder: Path, error: OSError) -> ProjectError:
    """Why Windows refused this folder, without its error number."""
    if isinstance(error, PermissionError):
        return ProjectError(f"Windows does not allow NanoMuck to write in {folder}. "
                            "Choose another folder.")
    if error.errno == errno.ENOSPC or getattr(error, "winerror", None) in WINDOWS_DISK_FULL:
        return ProjectError(f"There is not enough free space on the disk of {folder}. "
                            "Free some space, or choose a folder on another disk.")
    return ProjectError(f"The folder {folder} cannot be used. Check the path, "
                        "or choose another folder.")


def has_its_files(file: Path) -> bool:
    """Whether something that this project file names lies beside it, or below."""
    from nanomuckd.declared_files import FIELDS, existing, mnt_inputs, named  # imports this module
    try:
        settings = json.loads(file.read_text(encoding="utf-8-sig"))
        project = ProjectInfo(root=str(file.parent), descriptorPath=str(file), descriptor=settings)
    except (OSError, ValueError, RecursionError):
        return False
    return bool(mnt_inputs(project)) or any(
        existing(project, name) for place in FIELDS for name in named(settings, place))


def is_recorded(file: Path, own: Path) -> bool:
    """Whether NanoMuck wrote down that this file is a project: in the list that every shared ZIP
    holds, or in the copy of its settings that a run and a saved change leave. In the folder
    ``own`` such a copy says nothing: a loose file that was once run there has one too."""
    from nanomuckd.design_suite import BUNDLE  # both import this module
    from nanomuckd.projects.service import LAST_GOOD
    for name in (BUNDLE, *earlier_name.BUNDLE):
        try:
            listed = json.loads((file.parent / name).read_text(encoding="utf-8-sig"))
        except (OSError, ValueError, RecursionError):
            continue
        if isinstance(listed, dict) and listed.get("descriptor") == file.name:
            return True
    return file.parent != own and (file.parent / LAST_GOOD / f"{file.name}.json").is_file()


def project_of(folder: Path, own: Path) -> Path | None:
    """The file that makes this folder a project. A project file alone does not: it can be a copy,
    or have come from a friend. NanoMuck gives a project and its folder one name; in a folder that
    was renamed, its own records or something of what the file names are still there."""
    files = project_files(folder)
    alike = (file for file in files if file.stem.casefold() == folder.name.casefold())
    recorded = (file for file in files if is_recorded(file, own))
    return next(alike, None) or next(recorded, None) or next(filter(has_its_files, files), None)


def refuse_inside_project(parent: Path, own: Path, code: Path | None = None) -> None:
    """A project inside another one: its files would belong to both. ``own`` is the folder that
    NanoMuck suggests. The folders above it, and a drive, hold everything a person has: what lies
    there makes no project of what is below. ``code``: the folder in ``parent`` that is to become
    the project as it is. A project file in the folder above would not help it."""
    outer, own = None, own.resolve(strict=False)
    for folder in (parent, *parent.parents):
        if folder in own.parents or folder == folder.parent:
            break
        try:
            outer = project_of(folder, own) or outer
        except OSError:  # a folder above may not be readable
            continue
    if outer:
        free = outer.parent.parent
        raise ProjectError(
            f"{code or parent} belongs to the project {outer.stem}. Its project file is {outer}. "
            "A project cannot stand inside another one. " + (
                f"Copy this folder to a place outside the project, for example to {free}, and "
                "import the copy." if code else
                f"Choose {free}, or another folder outside this project.")
            + " If the file lies there by mistake, move it to another folder and try again.")


def parent_folder(typed: str) -> Path:
    """``typed`` as an existing folder, with its links followed."""
    if not typed.strip():
        raise ProjectError("Choose a parent folder.")
    try:
        folder = Path(typed.strip()).expanduser()
    except RuntimeError:  # "~name" of somebody this PC does not know
        folder = Path(typed.strip())
    if not folder.is_absolute():  # else it would be looked for beside the program
        raise ProjectError("Enter the full path of the parent folder, for example C:\\chips.")
    try:
        found = folder.resolve(strict=True)
        usable = found.is_dir()
    except (FileNotFoundError, NotADirectoryError):
        anchor = Path(folder.anchor)
        if not anchor.exists():
            raise ProjectError(f"{anchor} is not available. Connect that drive, "
                               "or choose another folder.") from None
        raise MissingFolderError(folder) from None
    except OSError as error:
        raise not_usable(folder, error) from error
    except (RuntimeError, ValueError):  # links that lead in a circle, or not a path at all
        raise ProjectError(f"The folder {folder} cannot be used. Check the path, "
                           "or choose another folder.") from None
    if not usable:
        raise ProjectError(f"{folder} is a file, not a folder. Choose a folder.")
    return found
