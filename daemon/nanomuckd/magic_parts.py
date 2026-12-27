"""The parts of a Magic drawing: the other drawings that its ``use`` lines name.

A ``use`` line without a folder means the folder of the drawing that holds the line. Where the part
is not there, Magic looks in the folder it was started in, which is the project folder. A folder
that begins with ``/``, ``~`` or ``$`` is a full address, as Magic writes it for the cells of the
process kit, and Magic reads those there. One that begins with ``/`` can also lie in the project.
Any other folder can count from the drawing or from the place where Magic ran when it wrote the
line, so both are tried, and only Magic can say that such a part is missing. Magic itself looks
from the drawing alone (8.3.623 and 8.3.660), so in a run the file lies where the line leads there.
When nothing is there, Magic takes a file by its name alone, from the project folder or from the
kit. So a file that is there, but outside the project, never gets another one in its place here:
only a file of the project that holds the same cell. The run has a copy of that one, as of every
other part. What Magic would read from anywhere else in the project stops the run (``unsure``).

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
from typing import NamedTuple

USE = re.compile(r"^use[ \t]+(\S+)(?:[ \t]+\S+(?:[ \t]+(\S[^\r\n]*?))?)?[ \t]*\r?$", re.M)
HEAD = re.compile(r"tech \S+|magscale \d+ \d+|timestamp \d+|<< (?:checkpaint|properties|end) >>")
DRIVE = re.compile(r"/mnt/([a-z])(?=/|$)")  # in WSL the drive C: is /mnt/c
MOST_PARTS = 500
# In a run, for the parts whose line leads out of its folder: here they lie as in the project.
FROM_PROJECT = "from-project"


class Outside(NamedTuple):
    """A part whose line leads to a file outside the project, or to none (``Parts.nowhere``). The
    files as the project sees them."""
    user: str
    file: str
    name: str
    line: str  # the folder in the line, and the name
    copy: str  # the folder of the copy of ``user`` in a run
    others: tuple[str, ...] = ()  # two files that can be meant when ``file`` is not there
    #: When only a part of those two differs: its name and its file for each. "": it finds none.
    apart: tuple[str, ...] = ()


@dataclass
class Parts:
    #: Where the part must lie in a run, seen from the drawing in it, and the file of the project.
    found: dict[str, Path] = field(default_factory=dict)
    missing: list[str] = field(default_factory=list)
    #: Not found in the folder that the line gives: where they would lie, seen from the drawing.
    elsewhere: list[str] = field(default_factory=list)
    #: Those of them that are there, but outside the project, which does not have the same cell
    #: where Magic looks. No run has a copy of them.
    outside: list[Outside] = field(default_factory=list)
    #: Those that are nowhere, and those that are not there while two others differ.
    nowhere: list[Outside] = field(default_factory=list)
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
    """A full address of the runtime as the service sees it."""
    drive = DRIVE.match(folder) if os.name == "nt" else None
    return Path(f"{drive[1]}:/{folder[drive.end():].strip('/')}") if drive else root / folder


def is_empty(layout: Path) -> bool:
    """A file that Magic saved with nothing drawn in it, or no file. A line that is not known here
    counts as content, so nothing is ever lost (the same rule as app/src/ide/emptyDrawing.ts)."""
    if not layout.is_file():
        return True
    lines = [line.strip() for line in _read(layout).splitlines() if line.strip()]
    return not lines or lines[0] == "magic" and all(map(HEAD.fullmatch, lines[1:]))


def _places(root: Path, drawing: Path, own: str, name: str) -> list[Path]:
    """Where a part of ``drawing`` is looked for, ``own``: the folder of its line. The first file
    counts."""
    return [folder / f"{name}.mag" for folder in (drawing.parent / own, root / own, root)]


def same_text(one: Path, other: Path) -> bool:
    """Whether two files hold the same drawing. Magic writes the time of the save into each. A file
    that cannot be read counts as another drawing."""
    try:
        first, second = (re.sub(rb"(?m)^timestamp \d+$", b"", file.read_bytes().replace(
            b"\r\n", b"\n")) for file in (one, other))
    except OSError:
        return False
    return first == second


def unlike(root: Path, one: Path, other: Path) -> tuple[Path | None, Path | None] | None:
    """The first two files that make these two different cells: the two, or those that ``parts``
    finds for a part of them, where one can have none. None: both are the same cell."""
    waiting, seen = [(one, other)], set()
    while waiting:
        pair = waiting.pop()
        if pair in seen or pair[0] == pair[1]:
            continue
        seen.add(pair)
        if len(seen) > MOST_PARTS or None in pair or not same_text(*pair):
            return pair
        for name, own in used(_read(pair[0])):
            if own.startswith(("/", "~", "$")):
                continue
            first, second = (next((file for place in _places(root, user, own, name) if (
                file := Path(os.path.normpath(place))).is_file()), None) for user in pair)
            waiting.append((first, second))
    return None


def taken(root: Path, run_dir: Path, parts: Parts, part: Outside) -> Path | None:
    """The file that Magic takes in a run for a part that the run has no copy of: where the line
    leads from the copy, or else by the name in the project folder, where it runs."""
    copied = parts.found.get(posixpath.normpath(posixpath.join(part.copy, part.line)))
    return copied or next((place for file in (run_dir / part.copy / part.line,
                                              root / f"{part.name}.mag")
                           if (place := Path(os.path.normpath(file))).is_file()), None)


def unsure(root: Path, run_dir: Path, parts: Parts) -> list[Outside]:
    """The parts for which Magic would take a file that the line does not name. It can be another
    cell, and no copy, fingerprint or ZIP holds it. So no run starts, and a check that passed
    before does not count any more."""
    return [part for part in (*parts.outside, *parts.nowhere)
            if taken(root, run_dir, parts, part)]


def was_inside(root: Path, part: Outside) -> bool:
    """Whether a part of ``Parts.outside`` can have been a file of the project, or can have had one
    in its place: a file lies there by its name, also when a link leads to it."""
    places = _places(root, root / part.user, posixpath.dirname(part.line), part.name)
    return any((file := Path(os.path.normpath(place))).is_relative_to(root) and file.is_file()
               for place in places)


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


def _seen(folder: Path, file: Path) -> str:
    return Path(os.path.relpath(file, folder)).as_posix()


def _seen_outside(root: Path, file: Path) -> str:
    file = Path(os.path.normpath(file))
    if file.is_relative_to(root):  # through a link in the project: its real place
        return file.resolve().as_posix()
    return _seen(root, file)


def parts(root: Path, source: Path) -> Parts:
    """The parts of ``source`` and the parts of those. Only files of the project ``root`` count."""
    root, source = root.resolve(), source.resolve()
    result = Parts()
    place_of: dict[Path, str] = {}
    waiting = deque([(source, "")])
    while waiting:
        drawing, copy = waiting.popleft()
        folder, user = posixpath.dirname(copy), _seen(root, drawing)
        folders: dict[tuple[str, str], str] = {}
        for name, own in used(_read(drawing)):
            if own.startswith(("~", "$")):
                continue
            line = Outside(user, "", name, posixpath.join(own, f"{name}.mag"), folder)
            if own.startswith("/"):
                target, places = "", [_address(root, own) / f"{name}.mag"]
                if not places[0].resolve().is_relative_to(root):
                    # Magic reads it. When it is gone, Magic can take the one of the main folder. On
                    # Windows nobody can see here what lies in the Linux part.
                    if (root / f"{name}.mag").is_file() and not places[0].is_file() and (
                            os.name != "nt" or DRIVE.match(own)):
                        result.nowhere.append(line._replace(file=line.line))
                    continue
            else:
                target = posixpath.normpath(posixpath.join(folder, own, f"{name}.mag"))
                places = _places(root, drawing, own, name)
                if target.startswith("../"):
                    target = ""  # the line leads out of the run
            files = [place for place in places if place.is_file()]
            there = [place for file in files if (place := file.resolve()).is_relative_to(root)]
            if files[:1] == places[:1] and not files[0].resolve().is_relative_to(root):
                # The line means this one, so no other cell of the name can stand for it.
                there = [place for place in there if not unlike(root, files[0], place)]
            if own and places[0] not in files and len(files) > 1 and (
                    pair := unlike(root, *files)):
                result.nowhere.append(line._replace(
                    file=_seen(root, places[0]), others=tuple(_seen(root, file) for file in files),
                    apart=() if pair == tuple(files) else (
                        next(filter(None, pair)).stem,
                        *(file and _seen(root, file) or "" for file in pair))))
            if not there:
                if own or files:
                    gone = _seen(source.parent, places[0])
                    result.elsewhere += [gone] if gone not in result.elsewhere else []
                    if files:
                        result.outside.append(line._replace(file=_seen_outside(root, files[0])))
                    else:
                        result.nowhere.append(line._replace(file=_seen(root, places[0])))
                elif name not in result.missing:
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
                if there[-1] == root / f"{name}.mag" and (
                        there[0].read_bytes() != there[-1].read_bytes()):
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
    if unsure(root, run_dir, now):
        return False
    files = {"": source, **now.found}
    copies = {copy.relative_to(run_dir).as_posix() for copy in run_dir.rglob("*.mag")}
    return not now.too_many and copies == {copied.name, *now.found} and all(
        (run_dir / (copy or copied.name)).read_bytes()
        == (now.rewritten[copy] if copy in now.rewritten else file.read_bytes())
        for copy, file in files.items())
