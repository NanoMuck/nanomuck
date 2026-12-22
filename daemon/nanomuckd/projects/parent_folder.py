"""The folder a person names for a new project, and the plain sentence when it cannot be used.

The sentences are for somebody who typed or chose a path: they name the folder and what to do next,
never an error number of Windows.
"""

from __future__ import annotations

import errno
from pathlib import Path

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
