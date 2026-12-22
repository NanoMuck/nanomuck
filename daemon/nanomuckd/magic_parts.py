"""The parts of a Magic drawing: the other drawings that its ``use`` lines name.

A ``use`` line without a folder means the folder of the drawing that holds the line. Where the part
is not there, Magic looks in the folder it was started in, which is the project folder. A folder
that begins with ``/``, ``~`` or ``$`` is a full address, as Magic writes it for the cells of the
process kit, and Magic reads those there. One that begins with ``/`` can also lie in the project.
Any other folder can count from the drawing or from the place where Magic ran when it wrote the
line, so both are tried, and only Magic can say that such a part is missing.

A run works on copies in its own folder. With a full address, or with ``../`` more often than the
copy is deep, the line leads out of that folder: Magic would read the part itself, or nothing, and
it does not look beside the copy then. So such a part gets a place in the run, and the copy of the
drawing names this place. Each file has one place: Magic takes two copies for two different parts
and gives one of them another name.
"""

from __future__ import annotations

import os
import posixpath
import re
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path

USE = re.compile(r"^use[ \t]+(\S+)(?:[ \t]+\S+(?:[ \t]+(\S[^\r\n]*?))?)?[ \t]*\r?$", re.M)
MOST_PARTS = 500
# In a run, for the parts whose line leads out of its folder: here they lie as in the project.
FROM_PROJECT = "from-project"


@dataclass
class Parts:
    #: Where the part must lie in a run, seen from the drawing in it, and the file of the project.
    found: dict[str, Path] = field(default_factory=dict)
    missing: list[str] = field(default_factory=list)
    #: Not found in the folder that the line gives: where they would lie, seen from the drawing.
    elsewhere: list[str] = field(default_factory=list)
    #: The copies in a run that name another folder than the file does. "": the drawing itself.
    rewritten: dict[str, bytes] = field(default_factory=dict)
    #: Beside the drawing and in the project folder, with different content. The first one counts.
    seen_twice: list[str] = field(default_factory=list)
    too_many: bool = False


def used(text: str) -> list[tuple[str, str]]:
    """The parts that a drawing names, each once, with the folder that its line gives."""
    return list(dict.fromkeys((name, folder) for name, folder in USE.findall(text)))


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="replace")


def _address(root: Path, folder: str) -> Path:
    """A full address of the runtime as the service sees it: in WSL the drive C: is /mnt/c."""
    drive = re.match(r"/mnt/([a-z])(?=/|$)", folder) if os.name == "nt" else None
    return Path(f"{drive[1]}:/{folder[drive.end():].strip('/')}") if drive else root / folder


def _with_folders(drawing: Path, folders: dict[tuple[str, str], str]) -> bytes:
    """The file with other folders in the ``use`` lines (name, folder)."""
    def line(found: re.Match) -> str:
        folder = folders.get((found[1], found[2] or ""))
        if folder is None:
            return found[0]
        text = found[0].rstrip()
        rest = found[0][len(text):]
        return f"{text.removesuffix(found[2] or '').rstrip()} {folder}".rstrip() + rest

    text = drawing.read_bytes().decode("utf-8", "surrogateescape")
    return USE.sub(line, text).encode("utf-8", "surrogateescape")


def parts(root: Path, source: Path) -> Parts:
    """The parts of ``source`` and the parts of those. Only files of the project ``root`` count."""
    root, source = root.resolve(), source.resolve()
    result = Parts()
    place_of: dict[Path, str] = {}
    waiting = deque([(source, "")])
    while waiting:
        drawing, copy = waiting.popleft()
        folder = posixpath.dirname(copy)
        folders: dict[tuple[str, str], str] = {}
        for name, own in used(_read(drawing)):
            if own.startswith(("~", "$")):
                continue
            if own.startswith("/"):
                target, places = "", [_address(root, own) / f"{name}.mag"]
                if not places[0].resolve().is_relative_to(root):
                    continue
            else:
                target = posixpath.normpath(posixpath.join(folder, own, f"{name}.mag"))
                places = [drawing.parent / own / f"{name}.mag", root / own / f"{name}.mag",
                          root / f"{name}.mag"]
                if target.startswith("../"):
                    target = ""  # the line leads out of the run
            if name in result.missing:
                continue
            there = [place.resolve() for place in places if place.is_file()]
            there = [place for place in there if place.is_relative_to(root)]
            if not there:
                if own:
                    gone = Path(os.path.relpath(places[0], source.parent)).as_posix()
                    result.elsewhere += [gone] if gone not in result.elsewhere else []
                else:
                    result.missing.append(name)
            elif there[0] != source:
                own_place = f"{FROM_PROJECT}/{there[0].relative_to(root).as_posix()}"
                place = place_of.get(there[0]) or (
                    own_place if not target or target in result.found else target)
                if place != target:
                    beside = posixpath.relpath(posixpath.dirname(place) or ".", folder or ".")
                    folders[name, own] = "" if beside == "." else beside
                if there[0] in place_of:
                    continue
                if len(result.found) >= MOST_PARTS:
                    result.too_many = True
                    return result
                result.found[place] = there[0]
                place_of[there[0]] = place
                waiting.append((there[0], place))
                if there[0].read_bytes() != there[-1].read_bytes():
                    result.seen_twice.append(name)
        if folders:
            result.rewritten[copy] = _with_folders(drawing, folders)
    return result


def start_folder(root: Path, drawing: str) -> str:
    """The folder of ``drawing``, where Magic is to run, or "" for the main folder of the project.

    Magic saves every new part where it runs. It gets the main folder as a search path then, for
    the parts that older drawings have there. It stays in the main folder when a line names a
    folder that counts only from there: Magic would not find that part from anywhere else.
    """
    folder = posixpath.dirname(drawing)
    if not folder or not (root / drawing).is_file():
        return ""
    for name, own in used(_read(root / drawing)):
        part = posixpath.join(own, f"{name}.mag")
        if own and not own.startswith(("/", "~", "$")) and (root / part).is_file() \
                and not (root / folder / part).is_file():
            return ""
    return folder


def start_file(kit_file: str, folder: str) -> str:
    """Magic's start-up file for a run in ``folder``: that of the kit, and the main folder."""
    return f"source {{{kit_file}}}\naddpath {{{posixpath.relpath('.', folder)}}}\n"


def leads_out(source: Path) -> bool:
    """Whether the copy of the drawing in a run can name another folder than the drawing."""
    return any(own and not own.startswith(("~", "$")) for _, own in used(_read(source)))


def same_drawing(root: Path, source: Path, run_dir: Path, cell: str) -> bool:
    """Whether the run ``run_dir`` checked ``source`` as it is now, with every part of it."""
    copied = run_dir / f"{cell}.mag"
    if not copied.is_file() or (
            copied.read_bytes() != source.read_bytes() and not leads_out(source)):
        return False
    now = parts(root, source)
    files = {"": source, **now.found}
    copies = {copy.relative_to(run_dir).as_posix() for copy in run_dir.rglob("*.mag")}
    return not now.too_many and copies == {copied.name, *now.found} and all(
        (run_dir / (copy or copied.name)).read_bytes()
        == (now.rewritten[copy] if copy in now.rewritten else file.read_bytes())
        for copy, file in files.items())
