#!/usr/bin/env python3
"""Stop personal data of the people who build NanoMuck from leaving with it.

Two ways to run it (standard library only, reads files and changes nothing):

* ``personal_data_gate.py source`` looks at every file that Git tracks. The tests run it.
* ``personal_data_gate.py package <file or folder>...`` looks at what is handed out: every file, and
  what is packed inside it. It opens the Windows installer, the one-file service program in it (its
  Python modules too), and ZIP, TAR, GZ, BZ2 and XZ files, also inside each other.
  ``scripts/release_assets.py`` runs it over every release folder that it makes. The installer test
  workflow (``.github/workflows/windows-installer.yml``) makes its own folder, which is not a
  release, and does not use it. A source archive that other projects published is recognised by its
  SHA-256 in ``THIRD_PARTY/licenses/SOURCES.json``. It is passed on unchanged, so the names of its
  authors in it are not looked for; the last line says how many there were. A file with the same
  name and another content is read like every other file.

What counts as a finding, in UTF-8 and UTF-16, upper and lower case:

* ``home-folder``: a home folder with a real name in it, such as ``C:\\Users\\<name>``,
  ``/mnt/c/Users/<name>``, ``/c/Users/<name>`` or ``/home/<name>``. Made-up names used in tests and
  guides are allowed.
* ``personal-mail``: an address at a provider of personal mail.
* ``private-term``: a word from a list that is kept outside the repository, one per line. Name the
  file in the environment variable NANOMUCK_PRIVATE_TERMS. Web addresses are no exception: an
  account name in one is a finding. Without a list the check says ``private terms: not checked``.

``scripts/personal-data-allow.json`` lists what may stay, each with a reason (for example the
authors named in a licence). ``names`` limits an entry to these made-up home folders; any other
name in the file is a finding. In source mode an entry that matches nothing is an error. In package
mode it is not, because a folder may hold fewer files.

The output names the file, the rule and the number of matches, never the text that matched.

Exit codes: 0 nothing found; 1 a finding, or (source mode) an entry of the allow list that is not
used; 2 something could not be read or opened, so the answer is not complete.

Not covered: the copy of the web interface inside nanomuck.exe is compressed in a format that
the standard library cannot read. So ``scripts/release_assets.py`` also has the folder ``app/dist``
of the build read, from where they are packed. Run it right after the build: it cannot notice that
this folder was built again since. A home folder in another spelling is not recognised: as one
folder name (``C--Users-<name>``), as a network path (``\\\\wsl.localhost\\...\\home\\<name>``,
``\\\\pc\\c$\\Users\\<name>``) or with ``%5C`` as the backslash. The list of private words
finds the name in these too.
"""

from __future__ import annotations

import argparse
import bz2
import fnmatch
import gzip
import hashlib
import io
import json
import lzma
import marshal
import os
import re
import struct
import subprocess
import sys
import tarfile
import zipfile
import zlib
from collections import Counter
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
ALLOW_FILE = "scripts/personal-data-allow.json"
PINS_FILE = "THIRD_PARTY/licenses/SOURCES.json"
TERMS_VARIABLE = "NANOMUCK_PRIVATE_TERMS"
EXIT_OK, EXIT_FOUND, EXIT_UNREADABLE = 0, 1, 2

MAX_DEPTH = 8
MAX_PART = 1 << 29  # 512 MiB for one file, packed or not
MAX_TOTAL = 1 << 32  # 4 GiB in one run



def home_folder(before_drive: str = "", before_home: str = "") -> re.Pattern[str]:
    return re.compile(
        r"(?:[a-z]:\\{1,4}|" + before_drive + r"[a-z]:/{1,2}|/[a-z]/)users(?:\\{1,4}|/{1,2})|"
        + before_home + "/home/", re.IGNORECASE)


# In a text the characters around a match count: https://users/x, example.com/home/x and @me.company
# are no findings. In a program they do not: texts follow each other without a gap there, and a
# compiled Python module keeps the length of a text in the byte before it, which often is the same
# byte as a letter or a digit.
HOME = home_folder(r"(?<![a-z0-9])", r"(?<![\w.-])")
HOME_IN_PROGRAM = home_folder()
# The folder name after it. A placeholder (<user>, %USERPROFILE%, $USER, {name}) matches nothing.
HOME_NAME = re.compile(r"(?:[^\W]|[.\-\ufffd]|'(?=\w))+")
HOME_NAMES_ALLOWED = frozenset({
    "ada", "grace", "o'brien", "jürgen", "me", "you", "user", "name", "public", "default", "runner",
    "runneradmin", "nanomuck",
    "siliconbench"})
MAIL_ADDRESS = (
    r"(?<=[a-z0-9._%+-])@(?:gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|proton|protonmail|pm|"
    r"icloud|me|mac|gmx|web|aol|t-online|freenet|posteo|mailbox|fastmail|yandex|qq|163|126)"
    r"\.(?:com|net|org|de|at|ch|me|ru|fr|it|es|nl|in|co\.[a-z]{2})")
MAIL = re.compile(MAIL_ADDRESS + r"(?![\w-])", re.IGNORECASE)
MAIL_IN_PROGRAM = re.compile(MAIL_ADDRESS, re.IGNORECASE)
RULES = ("home-folder", "personal-mail", "private-term")
HIDDEN = "[hidden]"

ZIP_STARTS = (b"PK\x03\x04", b"PK\x05\x06")
NSIS_MARK = b"\xef\xbe\xad\xdeNullsoftInst"
PROGRAM_MARK = b"MEI\x0c\x0b\x0a\x0b\x0e"  # the end record of a PyInstaller one-file program
PROGRAM_RECORD = struct.Struct("!8sIIII64s")
PROGRAM_ENTRY = struct.Struct("!IIIIBc")
NOT_SUPPORTED = (  # 7z, RAR, Zstandard, CAB
    b"7z\xbc\xaf\x27\x1c", b"Rar!\x1a\x07", b"\x28\xb5\x2f\xfd", b"MSCF\x00\x00\x00\x00")


class Unreadable(Exception):
    """Something could not be opened, so a 'nothing found' would not be true."""


# ---------------------------------------------------------------------------------- packed files


def is_program(data: bytes) -> bool:
    """Whether this is anything but text: a zero byte is in no text, except in UTF-16, which starts
    with its mark."""
    return b"\0" in data and not data.startswith((b"\xff\xfe", b"\xfe\xff"))


def limited(stream: io.BufferedIOBase) -> bytes:
    data = stream.read(MAX_PART + 1)
    if len(data) > MAX_PART:
        raise Unreadable("a packed file is larger than the limit")
    return data


def zip_parts(data: bytes) -> Iterator[tuple[str, bytes]]:
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        yield "(comment)", archive.comment
        for info in archive.infolist():
            if info.is_dir():
                yield info.filename, b""
                continue
            with archive.open(info) as stream:
                yield info.filename, limited(stream)


def tar_parts(data: bytes) -> Iterator[tuple[str, bytes]]:
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:") as archive:
        for entry in archive:
            # who packed it and where a link points are part of what is handed out
            facts = "\n".join((entry.uname, entry.gname, entry.linkname)).encode("utf-8", "replace")
            stream = archive.extractfile(entry) if entry.isfile() else None
            yield entry.name, facts + b"\n" if stream is None else limited(stream)
            if stream is not None and facts.strip():
                yield entry.name + " (owner)", facts


def nsis_parts(data: bytes) -> Iterator[tuple[str, bytes]]:
    """The files of an NSIS installer packed as one LZMA stream, which is how Tauri builds it."""
    start = data.index(NSIS_MARK) - 4
    _flags, _mark, _name, _header, following = struct.unpack_from("<I4s12sII", data, start)
    body = data[start + 28:start + following]
    properties, dictionary = struct.unpack_from("<BI", body)
    if properties >= 9 * 5 * 5:
        raise Unreadable("this kind of installer is not known")
    decoder = lzma.LZMADecompressor(lzma.FORMAT_RAW, filters=[{
        "id": lzma.FILTER_LZMA1, "dict_size": dictionary, "lc": properties % 9,
        "lp": properties // 9 % 5, "pb": properties // 45}])
    content = decoder.decompress(body[5:], MAX_PART + 1)
    if not decoder.eof:
        raise Unreadable("the installer could not be unpacked completely")
    position = 0
    while position < len(content):
        (size,) = struct.unpack_from("<I", content, position)
        if position + 4 + size > len(content):
            raise Unreadable("the installer could not be unpacked completely")
        yield f"part {position}", content[position + 4:position + 4 + size]
        position += 4 + size


def program_parts(data: bytes) -> Iterator[tuple[str, bytes]]:
    """The files in a one-file program made by PyInstaller."""
    mark = data.rindex(PROGRAM_MARK)
    _mark, length, toc_start, toc_length, _python, _library = PROGRAM_RECORD.unpack_from(data, mark)
    start = mark + PROGRAM_RECORD.size - length
    position, end = start + toc_start, start + toc_start + toc_length
    if start < 0 or end > mark or position >= end:
        raise Unreadable("the list of files in the program is damaged")
    while position < end:
        entry, offset, size, _full, packed, _kind = PROGRAM_ENTRY.unpack_from(data, position)
        if entry <= PROGRAM_ENTRY.size:
            raise Unreadable("the list of files in the program is damaged")
        name = data[position + PROGRAM_ENTRY.size:position + entry].rstrip(b"\0").decode("utf-8")
        content = data[start + offset:start + offset + size]
        if len(content) != size:
            raise Unreadable("a file in the program is cut off")
        yield name.replace("\\", "/"), zlib.decompress(content) if packed else content
        position += entry


def module_parts(data: bytes) -> Iterator[tuple[str, bytes]]:
    """The compiled Python modules that PyInstaller keeps in one entry of the program."""
    (toc_start,) = struct.unpack_from("!i", data, 8)
    for name, (_kind, offset, size) in marshal.loads(data[toc_start:]):
        yield name, zlib.decompress(data[offset:offset + size]) if size else b""


def parts_of(label: str, data: bytes) -> tuple[str, Iterator[tuple[str, bytes]]] | None:
    """What kind of packed file this is and what is in it; None for an ordinary file."""
    name = label.lower()
    if data.startswith(ZIP_STARTS):
        return "archive", zip_parts(data)
    if data.startswith(b"\x1f\x8b\x08"):
        return "archive", iter([("(unpacked)", limited(gzip.GzipFile(fileobj=io.BytesIO(data))))])
    if re.match(rb"BZh[1-9]1AY&SY", data):
        return "archive", iter([("(unpacked)", limited(bz2.BZ2File(io.BytesIO(data))))])
    if data.startswith(b"\xfd7zXZ\x00"):
        return "archive", iter([("(unpacked)", limited(lzma.LZMAFile(io.BytesIO(data))))])
    if data[257:262] == b"ustar" or name.endswith(".tar"):
        return "archive", tar_parts(data)
    if data.startswith(NOT_SUPPORTED):
        raise Unreadable("a packed format that this check cannot open")
    if data[4:].startswith(NSIS_MARK) or (data.startswith(b"MZ") and NSIS_MARK in data):
        return "installer", nsis_parts(data)
    if data.startswith((b"MZ", b"\x7fELF")) and PROGRAM_MARK in data:
        return "program", program_parts(data)
    if data.startswith(b"PYZ\x00"):
        return "archive", module_parts(data)
    if name.endswith("-setup.exe"):
        raise Unreadable("the installer could not be opened")
    if name.endswith("nanomuckd.exe"):
        raise Unreadable("the service program could not be opened")
    if name.endswith((".zip", ".gz", ".tgz", ".bz2", ".xz", ".whl")):
        raise Unreadable("the archive could not be opened")
    return None


# ---------------------------------------------------------------------------------- the allow list


@dataclass
class Allowed:
    path: str
    rule: str
    reason: str
    package_only: bool = False
    names: tuple[str, ...] = ()
    used: int = 0

    def covers(self, label: str, rule: str) -> bool:
        """``path`` is a pattern for the whole name or for its end after a ``/`` or a ``!``."""
        return rule == self.rule and any(
            fnmatch.fnmatchcase(label, before + self.path) for before in ("", "*/", "*!"))


def load_allow(path: Path) -> list[Allowed]:
    """The allow list; a file that does not exist allows nothing."""
    if not path.is_file():
        return []
    try:
        entries = json.loads(path.read_text(encoding="utf-8"))["allowed"]
        found = [Allowed(e["path"], e["rule"], e["reason"], bool(e.get("packageOnly", False)),
                         tuple(name.lower() for name in e.get("names", []))) for e in entries]
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        raise Unreadable(f"the allow list could not be read ({type(error).__name__})") from None
    for number, entry in enumerate(found, 1):
        if entry.rule not in RULES or len(str(entry.reason).split()) < 4:
            raise Unreadable(f"entry {number} of the allow list needs a known rule and a reason")
        if "names" in entries[number - 1] and (entry.rule != "home-folder" or not entry.names):
            raise Unreadable(f"entry {number} of the allow list: names are for home folders only")
    return found


def load_terms(path: str | None) -> list[str] | None:
    """The private words, or None when no list was given. Never print what this returns."""
    if not path:
        return None
    try:
        lines = Path(path).read_text(encoding="utf-8-sig").splitlines()
    except (OSError, UnicodeError) as error:
        raise Unreadable(
            f"the list of private terms could not be read ({type(error).__name__})") from None
    terms = [line.strip() for line in lines if line.strip()]
    if not terms or min(len(term) for term in terms) < 3:
        raise Unreadable("the list of private terms is empty or has a word of fewer than 3 letters")
    return terms


# ---------------------------------------------------------------------------------- the check


def load_published(path: Path) -> frozenset[str]:
    """The SHA-256 of every source archive that goes into a release as its authors published it."""
    try:
        listed = json.loads(path.read_text(encoding="utf-8"))["sourceArchives"]
        return frozenset(str(pin["sha256"]) for pin in listed if pin["release"] and pin["sha256"])
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise Unreadable(f"the list of published source files ({PINS_FILE}) could not be read "
                         f"({type(error).__name__})") from error


@dataclass
class Gate:
    allow: list[Allowed] = field(default_factory=list)
    terms: list[str] | None = None
    published: frozenset[str] = frozenset()
    unchanged: int = 0
    files: int = 0
    total: int = 0
    opened: Counter[str] = field(default_factory=Counter)
    findings: Counter[tuple[str, str]] = field(default_factory=Counter)
    unreadable: list[tuple[str, str]] = field(default_factory=list)

    def __post_init__(self) -> None:
        self.private = re.compile(
            "|".join(re.escape(term) for term in self.terms), re.IGNORECASE) if self.terms else None

    def count(
        self, text: str, program: bool = False, made_up: frozenset[str] = frozenset()
    ) -> Counter[str]:
        found: Counter[str] = Counter()
        allowed = HOME_NAMES_ALLOWED | made_up | {""}
        for match in (HOME_IN_PROGRAM if program else HOME).finditer(text):
            name = HOME_NAME.match(text, match.end())
            if name and name[0].strip(".-").lower() not in allowed:
                found["home-folder"] += 1
        mail = MAIL_IN_PROGRAM if program else MAIL
        found["personal-mail"] += sum(1 for _ in mail.finditer(text))
        if self.private:
            found["private-term"] += len(self.private.findall(text))
        return +found

    def safe(self, label: str) -> str:
        """The name of a file as it may be printed: a name can hold personal data too."""
        if not self.count(label):
            return label
        hide = [re.compile(f"(?:{HOME.pattern})" + r"[^/\\!]*", re.IGNORECASE),
                re.compile(r"[a-z0-9._%+-]+" + MAIL.pattern, re.IGNORECASE)]
        for pattern in hide + ([self.private] if self.private else []):
            label = pattern.sub(HIDDEN, label)
        return label

    def look(self, label: str, data: bytes) -> None:
        # UTF-16 text can start at an even or an odd byte inside a program
        texts = (data.decode("utf-8", "replace"), data.decode("utf-16-le", "replace"),
                 data[1:].decode("utf-16-le", "replace"))

        def count_all(made_up: frozenset[str] = frozenset()) -> Counter[str]:
            return sum((self.count(text, is_program(data), made_up) for text in texts),
                       self.count(label, made_up=made_up))

        for rule, number in count_all().items():
            allowed = [entry for entry in self.allow if entry.covers(label, rule)]
            for entry in allowed:
                entry.used += number
            if allowed and all(entry.names for entry in allowed):
                number = count_all(frozenset(n for entry in allowed for n in entry.names))[rule]
            elif allowed:
                continue
            if number:
                self.findings[(self.safe(label), rule)] += number

    def scan(self, label: str, data: bytes, depth: int = 0) -> None:
        self.files += 1
        self.total += len(data)
        try:
            if len(data) > MAX_PART or self.total > MAX_TOTAL:
                raise Unreadable("more data than the limit of one run")
            packed = parts_of(label, data)
            if packed is None or packed[0] != "archive":  # an archive is looked at part by part
                self.look(label, data)
            if packed is None:
                return
            if depth >= MAX_DEPTH:
                raise Unreadable("packed files inside each other too many times")
            kind, parts = packed
            programs = self.opened["program"]
            for name, content in parts:
                self.scan(f"{label}!{name}", content, depth + 1)
            if label.lower().endswith("-setup.exe") and self.opened["program"] == programs:
                raise Unreadable("the installer holds no service program that could be opened")
            self.opened[kind] += 1
        except Unreadable as problem:
            self.unreadable.append((self.safe(label), str(problem)))
        except Exception as error:  # any damage of a packed file: the answer is not complete
            self.unreadable.append(
                (self.safe(label), f"could not be opened ({type(error).__name__})"))

    def scan_path(self, label: str, path: Path) -> None:
        try:
            data = os.readlink(path).encode("utf-8") if path.is_symlink() else path.read_bytes()
        except OSError as error:
            self.unreadable.append(
                (self.safe(label), f"could not be read ({type(error).__name__})"))
            return
        if self.published and hashlib.sha256(data).hexdigest() in self.published:
            self.unchanged += 1
            self.look(label, b"")  # the name is ours, whatever the content is
            return
        self.scan(label, data)

    def scan_source(self, root: Path) -> None:
        listed = subprocess.run(
            ["git", "-C", str(root), "ls-files", "-z"], capture_output=True, check=False,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        names = [name for name in listed.stdout.decode("utf-8", "replace").split("\0") if name]
        if listed.returncode != 0 or not names:
            raise Unreadable("Git could not list the files of the source folder")
        for name in sorted(names):
            self.scan_path(name, root / name)

    def scan_package(self, paths: list[Path]) -> None:
        for path in paths:
            if path.is_file():
                self.scan_path(path.name, path)
                continue
            inside = sorted(p for p in path.rglob("*") if p.is_file() or p.is_symlink())
            if not inside:
                raise Unreadable("a file or folder to check does not exist or is empty")
            for item in inside:
                self.scan_path(item.relative_to(path).as_posix(), item)

    def terms_line(self) -> str:
        if self.terms is None:
            return "private terms: not checked"
        return f"private terms: {len(self.terms)} checked"

    def lines(self, *, source: bool) -> list[str]:
        out = [f"FOUND {rule}: {number} in {label}"
               for (label, rule), number in sorted(self.findings.items())]
        out += [f"NOT READ {label}: {why}" for label, why in self.unreadable]
        if source:
            out += [f"NOT USED: the allow list has {entry.path} ({entry.rule}), which matches "
                    "nothing" for entry in self.unused()]
        def several(number: int, word: str) -> str:
            return f"{number} {word}" + ("" if number == 1 else "s")

        opened = ", ".join(
            several(self.opened[kind], kind) for kind in ("installer", "program", "archive"))
        return out + [f"personal data: {several(self.files, 'file')} read (opened: {opened}), "
                      f"{several(len(self.findings), 'finding')}, {len(self.unreadable)} not read; "
                      + (f"{several(self.unchanged, 'published source archive')} recognised by "
                         "SHA-256; " if self.unchanged else "")
                      + self.terms_line()]

    def unused(self) -> list[Allowed]:
        """Entries that source mode can judge: not those for packages, nor those for private terms
        (whether they match depends on the list that was given)."""
        return [entry for entry in self.allow
                if not entry.used and not entry.package_only and entry.rule != "private-term"]

    def exit_code(self, *, source: bool) -> int:
        if self.unreadable:
            return EXIT_UNREADABLE
        return EXIT_FOUND if self.findings or (source and self.unused()) else EXIT_OK


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("mode", choices=("source", "package"))
    parser.add_argument("paths", nargs="*", type=Path,
                        help="package mode: the files and folders to check")
    parser.add_argument("--root", type=Path, default=REPO, help="source mode: the repository")
    parser.add_argument("--allow", type=Path, help=f"default: {ALLOW_FILE} of the repository")
    args = parser.parse_args(argv)
    if (args.mode == "package") != bool(args.paths):
        parser.error("package mode needs files or folders; source mode takes none")
    source = args.mode == "source"
    try:
        gate = Gate(load_allow(args.allow or args.root / ALLOW_FILE),
                    load_terms(os.environ.get(TERMS_VARIABLE)),
                    frozenset() if source else load_published(args.root / PINS_FILE))
        if source:
            gate.scan_source(args.root)
        else:
            gate.scan_package(args.paths)
    except Unreadable as problem:
        print(f"NOT READ: {problem}")
        return EXIT_UNREADABLE
    for line in gate.lines(source=source):
        print(line.encode("ascii", "backslashreplace").decode("ascii"))
    return gate.exit_code(source=source)


if __name__ == "__main__":
    sys.exit(main())
