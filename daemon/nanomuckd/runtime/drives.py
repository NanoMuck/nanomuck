"""The drives and the folder that setup uses: how much room each drive needs, what it has now, and
which folder can take the Linux disk.

WSL itself, its swap file and the download of Ubuntu go to the drive of Windows (the last two into
the folder for temporary files, which can be on another drive), wherever the Linux disk goes. Asked
before a start and after a stop by runtime/setup.py, and for "Check this PC" by readiness.py.
Nothing here writes or deletes a file.
"""

from __future__ import annotations

import ctypes
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path, PureWindowsPath
from typing import Any, Literal

MIB, GIB = 1024**2, 1024**3
# Measured on one PC on 26 December 2026: the folder of WSL itself, its swap file while nothing
# runs (it can grow to a quarter of the memory), and the file of Ubuntu, which lies in the folder
# for temporary files until it is unpacked. How much an installation of WSL needs for a moment was
# not measured.
WSL_FOLDER_BYTES = 1168 * MIB
SWAP_AT_REST_BYTES = 36 * MIB
UBUNTU_FILE_BYTES = 370 * MIB
# WSL twice (its package, and what is unpacked from it), Ubuntu's file and the swap file are 2.7 GB.
# The rest is for Windows itself, which needs room to restart and to update.
WINDOWS_FREE_BYTES = 5 * GIB
# With WSL there: an update keeps the old one for a moment, with the two files that is 1.5 GB.
WINDOWS_FREE_BYTES_WITH_WSL = 2 * GIB
TEMPORARY_FREE_BYTES = 1 * GIB  # the two files alone, on a drive of their own
# A Linux disk that is there grows while the tools are installed: never less than this.
LINUX_DISK_LEAST_BYTES = 2 * GIB
LONGEST_FOLDER = 200  # readiness.MAX_LOCATION_CHARS
DISK_FILE = "ext4.vhdx"  # the name WSL gives the file of a Linux disk
FILE_ATTRIBUTE_COMPRESSED, FILE_ATTRIBUTE_ENCRYPTED = 0x800, 0x4000

FolderUse = Literal["free", "disk", "used"]


def human_bytes(value: int | float) -> str:
    gib = value / GIB
    if gib >= 10:
        return f"{gib:.0f} GB"
    if gib >= 1:
        return f"{gib:.1f} GB"
    return f"{value / MIB:.0f} MB"


def free_words(value: int) -> str:
    """Free space, rounded down: 24.6 GB must not read like the 25 GB that are needed."""
    tenths = value * 10 // GIB
    return (f"{value // GIB} GB" if tenths >= 100 else f"{tenths / 10:.1f} GB" if tenths >= 10 else
            f"{value // MIB} MB")


def _asked(call: Callable[[Any, Any], int]) -> str | None:
    """A folder that Windows itself names."""
    buffer = ctypes.create_unicode_buffer(1024)
    try:
        length = call(ctypes.windll.kernel32, buffer)  # type: ignore[attr-defined]
    except (AttributeError, OSError):
        return None
    return buffer.value if 0 < length < 1024 else None


class SetupHost:
    """What setup asks Windows about folders, for readiness.SystemHost. ``None``: no answer."""

    def windows_folder(self) -> str | None:
        return _asked(lambda kernel, buffer: kernel.GetSystemWindowsDirectoryW(buffer, 1024))

    def temporary_folder(self) -> str | None:
        """Where WSL downloads to and keeps its swap file. Asked, because it can be on any drive;
        ``tempfile`` would try to write there, and gives another folder when the drive is full."""
        return _asked(lambda kernel, buffer: kernel.GetTempPathW(1024, buffer))

    def linux_disk(self, folder: str) -> int | None:
        """The size of the Linux disk in that folder, when there is one."""
        try:
            return (Path(folder) / DISK_FILE).stat().st_size
        except OSError:
            return None

    def folder_packed(self, path: str) -> Literal["compressed", "encrypted"] | None:
        """Whether Windows compresses or encrypts what is made there: a new folder takes that from
        the one it is made in. (BitLocker is something else, and no obstacle.)"""
        for folder in (Path(path), *Path(path).parents):
            try:
                flags = getattr(folder.stat(), "st_file_attributes", 0)
            except FileNotFoundError:
                continue
            except OSError:
                return None
            return ("encrypted" if flags & FILE_ATTRIBUTE_ENCRYPTED else
                    "compressed" if flags & FILE_ATTRIBUTE_COMPRESSED else None)
        return None


def letter_of(path: str | None) -> str | None:
    drive = PureWindowsPath(path or "").drive
    return drive.upper() if len(drive) == 2 else None


def size_words(size: int) -> str:
    """Room that is needed, rounded up: who frees that much has enough."""
    return f"{-(-size // GIB)} GB"


@dataclass(frozen=True)
class DriveNeed:
    letter: str                         # "C:"
    uses: tuple[tuple[str, int], ...]   # what goes there, and how much room it needs
    free: int | None                    # now; None: Windows did not say

    @property
    def needs(self) -> int:
        return sum(size for _, size in self.uses)

    @property
    def stays(self) -> int:
        """What it needs also when the Linux disk goes to another drive."""
        return sum(size for use, size in self.uses if use != LINUX)

    @property
    def needs_words(self) -> str:
        return size_words(self.needs)

    @property
    def short(self) -> bool:
        return self.free is not None and self.free < self.needs

    @property
    def windows(self) -> bool:
        return self.uses[0][0] == WINDOWS

    @property
    def linux(self) -> bool:
        return self.uses[-1][0] == LINUX

    @property
    def label(self) -> str:
        *first, last = [word for use, _ in self.uses for word in use.split(" and ")]
        return f"Drive {self.letter} ({', '.join(first) + ' and ' if first else ''}{last})"


WINDOWS, TEMPORARY, LINUX = "Windows and WSL", "temporary files", "the Linux disk"


def setup_drives(host: Any, location: str | None, *, wsl: bool,
                 linux_bytes: int) -> list[DriveNeed]:
    """One entry for each drive that setup writes to, first the one of Windows, last the one of the
    Linux disk. ``wsl``: WSL is there already."""
    places = [(host.windows_folder(), WINDOWS,
               WINDOWS_FREE_BYTES_WITH_WSL if wsl else WINDOWS_FREE_BYTES),
              (host.temporary_folder(), TEMPORARY, TEMPORARY_FREE_BYTES),
              (location, LINUX, linux_bytes)]
    uses: dict[str, list[tuple[str, int]]] = {}
    paths: dict[str, str] = {}
    for path, use, size in places:
        letter = letter_of(path)
        if path is None or letter is None:
            continue
        if use == TEMPORARY and uses.get(letter):
            continue  # they are in the figure of the Windows drive
        uses.setdefault(letter, []).append((use, size))
        paths.setdefault(letter, path)
    return [DriveNeed(letter, tuple(found), host.disk_free(paths[letter]))
            for letter, found in uses.items()]


def linux_disk_needs(host: Any, location: str | None, minimum: int) -> int:
    """The room that the Linux disk still needs: what is in its file already is not needed again.
    Whole gigabytes, so that what is compared with the free space is the figure that is shown."""
    there = (host.linux_disk(location) if location else None) or 0
    return max(minimum - there // GIB * GIB, LINUX_DISK_LEAST_BYTES)


def make_room(drive: DriveNeed, other: str | None = None) -> str:
    """What helps when a drive is too full. ``other``: a folder on another drive that has the room
    for the Linux disk. What Windows needs on its own drive has to be free there all the same."""
    move = other is not None and drive.free is not None and drive.free >= drive.stays
    size = drive.stays if other and not move else drive.needs
    room = f"space on drive {drive.letter}, so that at least {size_words(size)} are free there."
    if move:
        return f"Choose a folder on another drive, for example {other}. Or free up {room}"
    return (f"Free up {room} Windows shows what takes the space: Settings, System, Storage."
            + (f" Then choose a folder on another drive for the Linux disk, for example {other}."
               if other else ""))


def folder_use(host: Any, folder: str, *, may_be_ours: bool) -> FolderUse:
    """Whether the Linux disk can go into that folder. ``may_be_ours``: the record names it, and WSL
    has not answered, so nobody can say whether the disk in it is the one of NanoMuck."""
    if not host.folder_state(folder)[2]:
        return "free"
    if host.linux_disk(folder) is None:
        return "used"
    return "free" if may_be_ours else "disk"


def new_folder(host: Any, used: str) -> str | None:
    """The name of a folder beside a used one that does not exist yet."""
    path = PureWindowsPath(used)
    name = path.name if path.name.lower().endswith(("linux", "wsl")) else f"{path.name}-linux"
    for number in range(1, 21):
        found = str(path.with_name(name if number == 1 else f"{name}-{number}"))
        if len(found) <= LONGEST_FOLDER and not host.folder_state(found)[0]:
            return found
    return None


def folder_on(host: Any, root: str) -> str:
    """The folder that is suggested on a drive (``D:\\``). Something in its folder NanoMuck, perhaps
    the program itself: then a new one beside that."""
    parent = f"{root}NanoMuck"
    beside = new_folder(host, parent) if host.folder_state(parent)[2] else None
    return beside or f"{parent}\\wsl"


def used_folder(folder: str, use: FolderUse, new: str | None) -> tuple[str, str]:
    """What is wrong with that folder, and what to do. The program itself, or something else that
    matters, can be in it: so never "empty it" or "delete it"."""
    said = (f"There is already a Linux disk in the folder {folder} (the file {DISK_FILE}). A setup "
            "that was cut off can leave one, and it can also belong to another Linux system, so "
            "setup does not touch it." if use == "disk" else f"The folder {folder} is not empty.")
    return said, ("Leave it as it is, and choose a new folder"
                  + (f", for example {new}." if new else "."))
