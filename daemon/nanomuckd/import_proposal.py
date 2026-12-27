"""What an RTL folder holds, for the form "Import an existing RTL folder": the person confirms it
in place of typing it.

``POST /api/v1/projects/import-proposal {root}`` answers ``{tops, notes}``. Every entry of ``tops``
is a complete proposal for one module that no other one uses, the largest design first: its files
in compile order, the testbench that uses it, include folders, data files and the clock of the
board's timing file. It reads names and texts within the limits below and never writes or starts
anything. All of it is a guess from the text, so it goes into fields that can be changed.
"""

from __future__ import annotations

import os
import posixpath
import re
import time
from collections import deque
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field
from itertools import islice
from pathlib import Path, PurePosixPath
from types import SimpleNamespace
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from nanomuckd.declared_files import inside, places
from nanomuckd.design_hierarchy import TEST_NAME, Module, parse, strip_comments
from nanomuckd.hdl import HDL_FILES, INCLUDE
from nanomuckd.interop import from_project_folder, place_of_include
from nanomuckd.projects import ProjectError
from nanomuckd.start_checks import above, near

MOST_NAMES, MOST_HDL, MOST_BYTES, SECONDS, MOST_TOPS = 2000, 300, 1_000_000, 5.0, 8
TEST_FOLDER = re.compile(r"(?:^|/)(?:tbs?|tests?|testbench(?:es)?|bench(?:es)?|sim)/", re.I)
# What FPGA programs write themselves: copies of the design and netlists.
WRITTEN = re.compile(r"(?:.+\.(?:runs|sim|cache|gen|hw|ip_user_files)|db|incremental_db|"
                     r"output_files|obj_dir|node_modules|target|__pycache__)", re.I)
WORD = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
SHARED = re.compile(r"\b(?:package|interface)\s+(?:automatic\s+|static\s+)?([A-Za-z_]\w*)")
READMEM = re.compile(r'\$readmem[hb]\s*\(\s*"([^"\n]+)"')
CLOCK = re.compile(r"^[ \t]*create_clock\b(?=.*?\s-period\s+([0-9.]+))"
                   r"(?=.*\[\s*get_ports\s+\{?\s*([A-Za-z_]\w*)\s*\}?\s*\])", re.M)


@dataclass
class Source:
    text: str
    modules: list[Module] = field(default_factory=list)
    shared: set[str] = field(default_factory=set)      # its packages and interfaces
    words: set[str] = field(default_factory=set)
    test: bool = False


def names_in(root: Path, until: float) -> tuple[list[str], bool]:
    """The files below the folder, those near the top first, and whether these are all."""
    found: list[str] = []
    waiting, seen = deque([root]), 0
    while waiting:
        folder = waiting.popleft()
        try:
            with os.scandir(folder) as entries:
                here = sorted(islice(entries, MOST_NAMES + 1), key=lambda entry: entry.name)
        except OSError:
            continue
        for entry in here:
            seen += 1
            if seen > MOST_NAMES or time.monotonic() > until:
                return found, False
            # A link can lead out of the folder, or back into it.
            if entry.name.startswith(".") or entry.is_symlink() or entry.is_junction():
                continue
            if entry.is_dir(follow_symlinks=False):
                if not WRITTEN.fullmatch(entry.name):
                    waiting.append(Path(entry.path))
            else:
                found.append(Path(entry.path).relative_to(root).as_posix())
    return found, True


class Folder:
    def __init__(self, root: Path) -> None:
        until = time.monotonic() + SECONDS
        self.root, self.notes = root, []
        self.files, complete = names_in(root, until)
        self.sources: dict[str, Source] = {}
        hdl = [name for name in self.files if PurePosixPath(name).suffix.lower() in HDL_FILES]
        for name in hdl[:MOST_HDL]:
            if time.monotonic() > until:
                complete = False
                break
            try:
                if (root / name).stat().st_size > MOST_BYTES:
                    self.notes.append(f"{name} is larger than 1 MB and was not read.")
                    continue
                text = (root / name).read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
            plain = strip_comments(text)
            self.sources[name] = Source(plain, parse(text, name, set()),
                                        set(SHARED.findall(plain)), set(WORD.findall(plain)))
        if not complete or len(hdl) > MOST_HDL:
            self.notes.append("The folder is very large, and only a part of it was looked through. "
                              "Choose the folder of the design itself.")
        if vhdl := [name for name in self.files if name.lower().endswith((".vhd", ".vhdl"))]:
            self.notes.append(f"VHDL files are left out, for example {vhdl[0]}: this import takes "
                              "Verilog and SystemVerilog.")
        self.brought: dict[str, set[str]] = {}
        self.used: dict[str, list[str]] = {}
        self.twice: dict[str, list[str]] = {}
        self.where = self.definitions()
        self.mark_tests()
        self.name_doubles()

    def includes(self, name: str) -> Iterator[tuple[str, str]]:
        """What a file includes, each with the folder that the name is read from."""
        beside = posixpath.dirname(name)
        for text in INCLUDE.findall(self.sources[name].text):
            wanted = text.replace("\\", "/")
            near = posixpath.normpath(posixpath.join(beside, wanted))
            if near in self.files:
                yield near, beside
            elif file := next((one for one in self.files
                               if one == wanted or one.endswith(f"/{wanted}")), None):
                yield file, file[:-len(wanted)].rstrip("/")

    def brings(self, names: Iterable[str]) -> set[str]:
        """What these files include, also through each other."""
        found: set[str] = set()
        for name in names:
            if name not in self.brought:
                here, waiting = set(), [name]
                while waiting:
                    for file, _ in self.includes(waiting.pop()):
                        if file in self.sources and file not in here:
                            here.add(file)
                            waiting.append(file)
                self.brought[name] = here - {name}
            found |= self.brought[name]
        return found

    def without_included(self, names: list[str], first: Iterable[str] = ()) -> list[str]:
        """These files without those that another one of them, or of the first ones, includes: a
        file that comes in with another one is not listed as well. The last one always stays."""
        kept = list(names)
        for name in names[:-1]:
            if name in self.brings([*first, *(one for one in kept if one != name)]):
                kept.remove(name)
        return kept

    def definitions(self) -> dict[str, str]:
        """The file of every module, package and interface."""
        found: dict[str, str] = {}
        for name, source in self.sources.items():
            if not name.lower().endswith((".v", ".sv")):
                continue
            for one in {*(module.name for module in source.modules), *source.shared}:
                if one in found:
                    self.twice.setdefault(one, [found[one]]).append(name)
                else:
                    found[one] = name
        return found

    def name_doubles(self) -> None:
        """Say which file was taken for a module of several files. Tests often have one name, for
        example testbench, and there none is left out: each design gets the one that uses it."""
        tests = {(module.name, module.file) for module in self.roots(test=True)}
        doubles = [(one, files) for one, files in sorted(self.twice.items())
                   if not all((one, file) in tests for file in files)]
        for one, files in doubles[:3]:
            taken = "" if (one, files[0]) in tests else f" {files[0]} is filled in."
            self.notes.append(f"More than one file has the module {one}: "
                              f"{', '.join(files[:4])}.{taken}")

    def home(self, module: str, name: str) -> str | None:
        """The file that gives a module to the file ``name``: one that it includes comes first."""
        return next((file for file in sorted(self.brings([name]))
                     if any(one.name == module for one in self.sources[file].modules)),
                    self.where.get(module))

    def uses(self, name: str) -> list[str]:
        """The files that a file needs: those of its instances, packages and interfaces."""
        if name not in self.used:
            source = self.sources[name]
            names = [one for one in self.where if one in source.words
                     and one in self.sources[self.where[one]].shared]
            names += [one.module for module in source.modules for one in module.instances]
            self.used[name] = [file for file in dict.fromkeys(self.home(one, name) for one in names)
                               if file and file != name]
        return self.used[name]

    def tests_another(self, module: Module, name: str) -> bool:
        return not module.ports and any(self.home(one.module, name) for one in module.instances)

    def mark_tests(self) -> None:
        for name, source in self.sources.items():
            source.test = bool(
                TEST_NAME.search(PurePosixPath(name).name) or TEST_FOLDER.search(name) or any(
                    self.tests_another(module, name) for module in source.modules))
        waiting = [name for name, source in self.sources.items() if not source.test]
        while waiting:  # what the design itself uses is no test, wherever it lies
            for name in self.uses(waiting.pop()):
                if self.sources[name].test:
                    self.sources[name].test = False
                    waiting.append(name)

    def closure(self, name: str) -> list[str]:
        """A file and all that it needs, each after the files that it uses."""
        order: list[str] = []
        seen, stack = {name}, [(name, iter(self.uses(name)))]
        while stack:
            file, rest = stack[-1]
            following = next((one for one in rest if one not in seen), None)
            if following:
                seen.add(following)
                stack.append((following, iter(self.uses(following))))
            else:
                order.append(file)
                stack.pop()
        return order

    def roots(self, test: bool) -> list[Module]:
        """The modules of the design, or of the tests, that no other one of them uses. Several tests
        may have one name: all of them count, not only the one that was read first."""
        files = [name for name, source in self.sources.items() if source.test == test]
        used = {one.module for name in files for module in self.sources[name].modules
                for one in module.instances if one.module != module.name}
        return [module for name in files for module in self.sources[name].modules
                if module.name not in used and (test or self.where.get(module.name) == name)
                and WORD.fullmatch(module.name)]

    def tops(self) -> list[Module]:
        """The modules that can be the chip. When the whole design stands in files that look like
        tests, those of its modules that no other one with ports uses."""
        found = self.roots(test=False)
        if not found:
            ported = [module for source in self.sources.values() for module in source.modules
                      if module.ports]
            used = {one.module for module in ported for one in module.instances
                    if one.module != module.name}
            found = [module for module in ported if module.name not in used
                     and self.where.get(module.name) == module.file
                     and WORD.fullmatch(module.name)]
        # What only lies in a file that the design of another one includes is a part of that one.
        inner = {file for top in found
                 for file in self.brings(self.closure(top.file)) if file != top.file}
        return [top for top in found if top.file not in inner] or found

    def outside(self, name: str) -> list[str]:
        """The includes of a file that lead out of the folder."""
        beside = posixpath.dirname(name)
        return [wanted for text in INCLUDE.findall(self.sources[name].text)
                if (wanted := text.replace("\\", "/")).startswith("/")
                or posixpath.normpath(posixpath.join(beside, wanted)).startswith("../")]


def data_files(folder: Folder, names: Iterable[str]) -> tuple[list[str], list[str]]:
    """The files that ``$readmemh`` names there, and the names of those that are not found."""
    found, gone = [], []
    project = SimpleNamespace(root=str(folder.root))
    for name in names:
        for wanted in READMEM.findall(folder.sources[name].text):
            beside = (folder.root / name).parent
            file = next(filter(None, (inside(project, one)
                                      for one in places(project, wanted, beside))), None)
            same = [one for one in folder.files if PurePosixPath(one).name == wanted]
            file = file or (same[0] if len(same) == 1 else None)
            (found if file else gone).append(file or wanted)
    return list(dict.fromkeys(found)), list(dict.fromkeys(gone))


def clocks(folder: Folder) -> list[tuple[str, float]]:
    """The clocks of the board's timing files, each once."""
    found: dict[str, float] = {}
    for name in [one for one in folder.files if one.lower().endswith((".xdc", ".sdc"))][:20]:
        try:
            if (folder.root / name).stat().st_size > MOST_BYTES:
                continue
            text = (folder.root / name).read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        for period, port in CLOCK.findall(re.sub(r"\\\r?\n", " ", text)):
            try:
                value = float(period)
            except ValueError:
                continue
            if value > 0:
                found.setdefault(port, value)
    return list(found.items())


def proposal(folder: Folder, top: Module, benches: list[Module],
             timing: list[tuple[str, float]]) -> dict[str, Any]:
    sources, notes = folder.without_included(folder.closure(top.file)), []
    design = {*sources, *folder.brings(sources)}
    testers = [bench for bench in benches if top.file in folder.closure(bench.file)
               and (bench.file != top.file or folder.tests_another(bench, bench.file))]
    likely = {f"{top.name}_tb".lower(), f"tb_{top.name}".lower(), f"{top.name}_test".lower()}
    testers.sort(key=lambda bench: (
        bench.name.lower() not in likely, bool(bench.ports),
        # Of tests that this does not tell apart: the one that uses the design itself, then the
        # one beside it.
        top.name not in {one.module for one in bench.instances},
        posixpath.dirname(bench.file) != posixpath.dirname(top.file)))
    names = [bench.name for bench in testers]
    called = [bench.name if names.count(bench.name) == 1 else f"{bench.name} ({bench.file})"
              for bench in testers]
    tests = folder.without_included([name for name in folder.closure(testers[0].file)
                                     if name not in design], sources) if testers else []
    if any(folder.tests_another(module, top.file) for module in folder.sources[top.file].modules):
        notes.append(f"{top.file} holds the circuit and its test. Put the test into a file of its "
                     "own.")
    elif not testers:
        notes.append("No testbench was found: the simulation has nothing that checks the design.")
    elif len(testers) > 1:
        notes.append(f"More than one testbench uses {top.name}: {', '.join(called[:5])}. "
                     f"{called[0]} is filled in.")
    pending, texts, folders = [*sources, *tests], [], []
    while pending:  # what a header includes, too
        name = pending.pop(0)
        if name in texts or name not in folder.sources:
            continue
        texts.append(name)
        for file, place in folder.includes(name):
            pending.append(file)
            if not place and posixpath.dirname(name):   # named by its path from the project folder
                place = place_of_include(name, file)[1]
                notes.append(from_project_folder(name, file, file, {place}))
            if place and place not in folders:
                folders.append(place)
    for name in tests:
        # A header that both read is no fault.
        if again := [file for file in sorted(folder.brings([name]) & design)
                     if file in sources or folder.sources[file].modules]:
            notes.append(f"{name} includes {', '.join(again[:3])}, so a simulation gets "
                         f"{'that file' if len(again) == 1 else 'those files'} twice. Take the "
                         f"`include line{'s' * (len(again) > 1)} out of {name}.")
    for file, wanted in islice(((name, one) for name in texts for one in folder.outside(name)), 3):
        notes.append(f"{file} includes {wanted}, which lies outside this folder. Choose the folder "
                     "that holds both, or copy the file into this one.")
    data, gone = data_files(folder, texts)
    if gone:
        notes.append("Not in the folder, but read by the design or its test: "
                     f"{', '.join(gone[:4])}.")
    read = [module for name in texts for module in folder.sources[name].modules]
    known = {*folder.where, *(module.name for module in read)}
    missing = list(dict.fromkeys(one.module for module in read for one in module.instances
                                 if one.module not in known))
    if missing:
        # The first one with a similar name in the folder says how it is written there. A test, or a
        # module that needs the missing one, cannot stand in its place.
        modules = {module.name: module for source in folder.sources.values()
                   for module in source.modules}
        meant = next(((name, found) for name in missing if (found := near(name, {
            one for one, module in modules.items() if module.ports} - above(modules, {
                module.name for module in read
                if any(one.module == name for one in module.instances)})))), None)
        notes.append(f"No file that was read has the module {', '.join(missing[:4])}." + (
            f" Did you mean {meant[1]}{f' for {meant[0]}' * (len(missing) > 1)}?"
            if meant else ""))
    inputs = {port.name for port in top.ports if port.direction == "input"}
    fits = [clock for clock in timing if clock[0] in inputs]
    if len(fits) > 1:
        names = [name for name, _ in fits]
        notes.append(f"The design has more than one clock: {', '.join(names)}. {names[0]} is "
                     "filled in.")
    port, period = fits[0] if fits else (None, None)
    return {"top": top.name, "sources": sources, "testbenches": tests,
            "testbenchTop": testers[0].name if testers else None, "includeDirs": folders,
            "dependencies": data, "clockPort": port, "clockPeriodNs": period, "notes": notes}


def propose(root: str) -> dict[str, Any]:
    folder = Path(root).expanduser().resolve(strict=True)
    if not folder.is_dir():
        raise ProjectError("Choose an existing RTL project folder")
    found = Folder(folder)
    tops = sorted(found.tops(),
                  key=lambda top: (-len(found.closure(top.file)), top.name))[:MOST_TOPS]
    if not tops:
        found.notes.append("No Verilog or SystemVerilog design was found in this folder.")
    benches, timing = found.roots(test=True), clocks(found)
    return {"tops": [proposal(found, top, benches, timing) for top in tops], "notes": found.notes}


class ProposalRequest(BaseModel):
    root: str = Field(min_length=1, max_length=1024)


def build_router() -> APIRouter:
    router = APIRouter()

    @router.post("/api/v1/projects/import-proposal")
    def import_proposal(request: ProposalRequest) -> dict[str, Any]:
        try:
            return propose(request.root)
        except (ProjectError, OSError) as error:
            raise HTTPException(400, str(error)) from error

    return router
