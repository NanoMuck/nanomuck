"""Which lines of the design a simulation reached.

Verilator counts how often each block of a design ran (``--coverage-line``). ``begin`` writes a
small module into the run folder that saves these counts, ``finish`` reads them and writes what they
say into ``reached.json`` beside them, and ``together`` adds the counts of several tests.

A count belongs to a block or to one way of an "if", and it goes up when that comes to its end. So
a line has no count of its own, and four things are not the same: a line that never ran, a
condition that only ever went one way, a block that was still waiting when the test ended, and one
that the code left before its end, with a "return" or a "break". Nobody can tell the last one from
a line that never ran, so it is not called that. A function, a task and a process have their count
in any case: a "return" goes to the end of a function, and the count stands behind it.

This says nothing about whether a result is right, and it changes no result of a run.
"""

from __future__ import annotations

import json
import re
from bisect import bisect_left, bisect_right
from collections import defaultdict
from collections.abc import Callable, Collection, Iterable
from contextlib import suppress
from dataclasses import dataclass, field
from functools import cache, cached_property, lru_cache
from pathlib import Path
from posixpath import normpath
from typing import Any, NamedTuple

from fastapi import APIRouter, HTTPException, Query

from nanomuckd.blocks import check_sources
from nanomuckd.design_hierarchy import index_project, strip_comments
from nanomuckd.hdl import included_files
from nanomuckd.job_records import read_record
from nanomuckd.models import Job, ProjectInfo
from nanomuckd.project_tests import tests_of
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.projects.plain_errors import plain

HELPER, COUNTS, REPORT = "nanomuck_reached.sv", "nanomuck_reached.dat", "reached.json"
SCHEMA_VERSION = 1
MAX_COUNTS = 64_000_000   # bytes
MAX_LINE = 10_000_000   # of a source; a greater number is a damaged record
RECORD = re.compile(r"C '(.*)' (\d+)\s*")
SPAN = re.compile(r"(\d+)(?:-(\d+))?")
WORD = re.compile(r"`?[A-Za-z_$][\w$]*|[();:]")   # a macro with its sign: "`else" is no "else"
TEXT = re.compile(r'"(?:\\.|[^"\\\n])*"')
DEFINE = re.compile(r"`define\s+(\w+)((?:.*\\\n)*.*)")
# What stands in a record for the ways of an "if", and which way each is. An "elsif" is the first
# way of one that goes on with "else if".
WAYS = {"if": "if", "elsif": "if", "else": "else"}
# What leaves a block before its end. "break" and "continue" leave the loop around them and no more.
JUMPS = {"break", "continue", "return", "disable"}
LOOPS = {"for", "foreach", "while", "repeat", "forever", "do"}
PROCESSES = {"always", "always_comb", "always_ff", "always_latch", "initial", "final"}
OPENS = {"begin": "end", "fork": "join", "(": ")", "case": "endcase", "casez": "endcase",
         "casex": "endcase", "randcase": "endcase"}
CLOSES = {**{word: word for word in OPENS.values()}, "join_any": "join", "join_none": "join"}
AGAIN = ("Simulate again with the tick. If it happens again, look at the messages of the run under "
         "Technical command and log.")
NO_COUNTS = ("Verilator wrote no counts for this run, so nobody can say which lines it reached. "
             f"{AGAIN}")
UNREADABLE = ("The counts of this run could not be read, so nobody can say which lines it reached. "
              f"{AGAIN}")
# The time scale stands in front, so that the module has the one of the other files. The first line
# in it is for a test that ends with an error: the simulator stops at once then.
MODULE = """\
// NanoMuck: saves how often each line of the design ran. It is no part of the design.
// verilator tracing_off
// verilator coverage_off
module nanomuck_reached;
  initial $c("Verilated::addExitCb([](void*) {{ Verilated::threadContextp()->coveragep()->write(\\"{counts}\\"); }}, nullptr);");
  final $c("Verilated::threadContextp()->coveragep()->write(\\"{counts}\\");");
endmodule
bind {top} nanomuck_reached nanomuck_reached_i ();
"""  # noqa: E501


class Unreadable(ValueError):
    """The counts of a run say nothing; the message says why."""


class Place(NamedTuple):
    """Where a count belongs. All instances and all variants of a module share it."""

    file: str
    line: int
    column: int
    page: str   # v_line or v_branch
    what: str   # block, if, elsif, else, case, ...


@dataclass
class Count:
    times: int = 0
    lines: set[int] = field(default_factory=set)


@dataclass
class Counts:
    """What a run counted, or several together. ``modules``: file and module of each count, the
    module as Verilator names it: ``counter__W8`` is a variant of ``counter``."""

    places: dict[Place, Count] = field(default_factory=lambda: defaultdict(Count))
    modules: set[tuple[str, str]] = field(default_factory=set)

    def add(self, other: Counts) -> None:
        for place, count in other.places.items():
            self.places[place].times += count.times
            self.places[place].lines |= count.lines
        self.modules |= other.modules


def measured(job: Any) -> bool:
    """Whether this run counts lines; ``job`` is a run or its record."""
    options = job.get("runOptions") if isinstance(job, dict) else job.runOptions
    return bool(isinstance(options, dict) and options.get("measure"))


def begin(run_dir: Path, top: str, timescale: str | None) -> Path:
    """Writes the module that saves the counts. ``timescale``: the first one that a file of the
    simulation has. With one in only some of the files Verilator would stop."""
    helper = run_dir / HELPER
    helper.write_text((f"`timescale {timescale}\n" if timescale else "")
                      + MODULE.format(counts=COUNTS, top=top), encoding="utf-8", newline="\n")
    return helper


# ------------------------------------------------------------------------------- the counts


def read(path: Path) -> Counts:
    """The counts that Verilator wrote. A record that does not fit is left out."""
    try:
        size = path.stat().st_size
    except OSError as error:
        raise Unreadable(NO_COUNTS) from error
    if size > MAX_COUNTS:
        raise Unreadable(f"The list of counts is too large to read ({size / 1e6:.0f} MB), so "
                         "nobody can say which lines the test reached.")
    found = Counts()
    with path.open(encoding="utf-8", errors="replace", newline="\n") as lines:
        if not next(lines, "").startswith("# SystemC::Coverage-"):
            raise Unreadable(UNREADABLE)
        for text in lines:
            if (record := RECORD.fullmatch(text)) and (one := _place(record[1])):
                place, covered, module = one
                count = found.places[place]
                count.times += int(record[2])
                count.lines |= covered
                found.modules.add((place.file, module))
    return found


def _place(text: str) -> tuple[Place, set[int], str] | None:
    """What one record names: ``\\x01`` begins a field, ``\\x02`` stands behind its name."""
    fields = dict(part.split("\x02", 1) for part in text.split("\x01") if "\x02" in part)
    page, _, module = fields.get("page", "").partition("/")
    try:
        line, column = int(fields["l"]), int(fields.get("n", 0))
    except (KeyError, ValueError):
        return None
    if page not in {"v_line", "v_branch"} or not fields.get("f") or not 0 < line <= MAX_LINE:
        return None
    covered = {line}
    for span in fields.get("S", "").split(","):
        if one := SPAN.fullmatch(span):
            first, last = int(one[1]), int(one[2] or one[1])
            if last > MAX_LINE:
                return None
            covered.update(range(first, last + 1))
    file = normpath(fields["f"].replace("\\", "/"))
    return Place(file, line, column, page, fields.get("o", "")), covered, module


# ------------------------------------------------------------------- what they say about a file


def _blank(found: re.Match[str]) -> str:
    return re.sub(r"[^\n]", " ", found[0])


def _ways_out(texts: Iterable[str]) -> set[str]:
    """The macros of these texts that hold a way out of a block, also through another macro."""
    held: dict[str, set[str]] = defaultdict(set)
    for text in texts:
        for name, body in DEFINE.findall(strip_comments(text)) if "`define" in text else ():
            held[f"`{name}"].update(WORD.findall(TEXT.sub(" ", body)))
    found = {*JUMPS}
    while more := {name for name, words in held.items() if name not in found and words & found}:
        found |= more
    return found - JUMPS


class _Source:
    """The words of a source, to find the ``else if`` that an ``if`` goes on with, and the ways out
    of a block. ``macros``: those that hold such a way out."""

    def __init__(self, text: str, macros: Collection[str]) -> None:
        self.words: list[str] = []
        self.places: list[tuple[int, int]] = []
        # What a macro holds counts where it is used.
        plain_text = DEFINE.sub(_blank, TEXT.sub(_blank, strip_comments(text)))
        for number, line in enumerate(plain_text.split("\n"), 1):
            for word in WORD.finditer(line):
                self.words.append(word[0])
                self.places.append((number, word.start() + 1))
        self.index = {place: number for number, place in enumerate(self.places)}
        self.words += [""] * 3   # so that nobody looks behind the end
        self.jumps = [number for number, word in enumerate(self.words) if word in macros
                      or word in JUMPS and self.words[number + 1] not in {"fork", "iff"}]
        self.loops = [number for number, word in enumerate(self.words) if word in LOOPS]
        self.ends: dict[int, int] = {}

    def _behind(self, at: int, opens: str, closes: str) -> int | None:
        """The word behind the pair that opens at ``at``."""
        depth = 0
        for number in range(at, len(self.words)):
            depth += (self.words[number] == opens) - (self.words[number] == closes)
            if not depth:
                return number + 1
        return None

    def _first_way(self, place: tuple[int, int]) -> tuple[int | None, int | None]:
        """Where the first way of the ``if`` at ``place`` begins, and the word behind it. None when
        that is not sure, for example when a macro hides a ``begin``."""
        at, words = self.index.get(place), self.words
        if at is None or words[at:at + 2] != ["if", "("]:
            return None, None
        begins = at = self._behind(at + 1, "(", ")")
        if at is not None and words[at] == "begin":
            at = self._behind(at, "begin", "end")
            if at is not None and words[at] == ":":   # end : name
                at += 2
        elif at is not None:
            while words[at] not in {";", ""}:
                if words[at] in {"if", "case", "casez", "casex", "for", "foreach", "while",
                                 "repeat", "forever", "do", "fork", "begin"}:
                    return begins, None
                at += 1
            at += 1
        return begins, at

    def goes_on(self, place: tuple[int, int]) -> tuple[int, int] | None:
        """The place of the ``if`` in the "else if" of the one at ``place``. None when that is not
        sure."""
        at = self._first_way(place)[1]
        return self.places[at + 1] if at and self.words[at:at + 2] == ["else", "if"] else None

    def _past(self, at: int) -> int:
        """The word behind the statement that begins at ``at``, with every ``else`` of it. The end
        of the file when that is not sure."""
        if at in self.ends:
            return self.ends[at]
        opened, words, self.ends[at] = [], self.words, len(self.words)
        for number in range(at, len(words)):
            word = words[number]
            if word in OPENS and not (word == "fork" and words[number - 1] in {"wait", "disable"}):
                opened.append(OPENS[word])
            elif word in CLOSES and (not opened or opened.pop() != CLOSES[word]):
                break
            if opened or word != ";" and (word not in CLOSES or word == ")"):
                continue
            behind = number + 1
            if word != ";" and words[behind] == ":":   # end : name
                behind += 2
            if words[behind] != "else":
                self.ends[at] = behind
                break
        return self.ends[at]

    def whole(self, place: tuple[int, int]) -> tuple[str, tuple[int, int] | None] | None:
        """The word in front of the function, the task or the process that has its count at this
        place, and where it ends when that is sure. None for a loop and for what is not known."""
        if (at := self.index.get(place)) is None:
            return None
        if (word := self.words[at]) in PROCESSES:
            ends = self._past(at)
        else:   # the place of a function is that of its name
            word = next((self.words[number] for number in range(at - 1, -1, -1)
                         if self.words[number] in {"function", "task", ";"}), ";")
            if word == ";":
                return None
            ends = next((number + 1 for number in range(at, len(self.words))
                         if self.words[number] == f"end{word}"), len(self.words))
        return word, self.places[ends - 1] if ends < len(self.words) else None

    def _stays(self, at: int, jump: int) -> bool:
        """Whether the "disable" at ``jump`` ends a named block of the statement at ``at``."""
        name, behind = self.words[jump + 1:jump + 3]
        return behind == ";" and any(
            self.words[number:number + 3] == ["begin", ":", name]
            and jump < (self._behind(number, "begin", "end") or 0) for number in range(at, jump))

    def leaves(self, what: str, place: tuple[int, int]) -> bool:
        """Whether the code can leave this block, or this way of an ``if``, so that Verilator does
        not count it. In doubt it can. ``what``: as in Place, and the place of an "else" is that of
        its ``if``."""
        if not self.jumps:
            return False
        exact, way = self.index.get(place), what in WAYS or what == "case"
        if exact is None:
            # Behind a macro the columns are those of its text: all that begins in this line counts.
            at, behind = (bisect_left(self.places, (place[0] + more, 0)) for more in (0, 1))
            ends = max((self._past(one) for one in range(at, behind)
                        if self.words[one] not in CLOSES), default=len(self.words))
        elif what in WAYS:
            first, second = self._first_way(place)
            at = exact if first is None else first
            if second is None:
                ends = self._past(at)
            elif WAYS[what] == "if":
                ends = second
            elif self.words[second] == "else":
                at, ends = second + 1, self._past(second + 1)
            else:
                return False
        elif not way and self.whole(place):
            return False
        else:
            at, ends = exact, self._past(exact)
        # The count of a loop stands behind all of its body, so a "continue" comes to it. Whether it
        # does in a "do" is not known: Verilator writes that body twice.
        loop = not way and exact is not None and self.words[at] in LOOPS - {"do"}
        for jump in self.jumps[bisect_left(self.jumps, at):bisect_left(self.jumps, ends)]:
            word = self.words[jump]
            if loop and (word == "continue" or word == "disable" and self._stays(at, jump)):
                continue
            # A "break" in a way can be for a loop in it, and in a loop for this one.
            inside = self.loops[bisect_left(self.loops, at + (not way)):
                                bisect_left(self.loops, jump)]
            if word not in {"break", "continue"} or not any(
                    jump < self._past(one) for one in inside):
                return True
        return False


class _File:
    """The counts of one file, and what they say about each of its lines."""

    def __init__(self, places: dict[Place, Count], text: Callable[[], str],
                 macros: Callable[[], Collection[str]]) -> None:
        self.places, self.text, self.macros = places, text, macros
        used = [place for place, count in places.items() if count.times]
        self.used = sorted((place.line, place.column) for place in used)
        self.blocks = sorted((place.line, place.column) for place in used if place.what == "block")
        # Each "if" by its place: how often each way was taken, and whether an "else if" follows.
        self.ifs: dict[tuple[int, int], dict[str, Any]] = {}
        for place, count in places.items():
            if way := WAYS.get(place.what):
                # The record of the second way stands one column behind the "if".
                one = self.ifs.setdefault((place.line, place.column - (way == "else")), {})
                one[way] = one.get(way, 0) + count.times
                if place.what == "elsif":
                    one["more"] = True

    @cached_property
    def source(self) -> _Source:
        return _Source(self.text(), self.macros())

    def _ran(self, first: tuple[int, int], last: tuple[int, int]) -> bool:
        """Whether something between these two places has a count."""
        at = bisect_right(self.used, first)
        return at < len(self.used) and self.used[at] < last

    @cached_property
    def uncalled(self) -> list[tuple[tuple[int, int], tuple[int, int]]]:
        """From where to where the functions stand that nobody called. A function cannot wait, so
        nothing in it ran, whatever can leave a block there."""
        found = []
        for place, count in self.places.items():
            at = place.line, place.column
            if not count.times and place.what == "block" and (whole := self.source.whole(at)):
                kind, last = whole
                if kind == "function" and last and not self._ran(at, last):
                    found.append((at, last))
        return found

    def _left(self, what: str, at: tuple[int, int]) -> bool:
        """Whether this block without a count can have run."""
        return self.source.leaves(what, at) and not any(
            first < at < last for first, last in self.uncalled)

    def _asked(self, at: tuple[int, int] | None) -> bool | None:
        """Whether the condition of the ``if`` at this place was ever looked at; None: not known."""
        left = False
        while at is not None and (one := self.ifs.get(at)):
            if one.get("if") or one.get("else"):
                return True
            left = left or any(self._left(way, at) for way in ("if", "else"))
            if "if" in one and "else" in one:
                return None if left else False
            if not one.get("more"):
                return None
            at = self.source.goes_on(at)
        return None

    def _entered(self, place: Place, lines: set[int]) -> bool:
        """Whether something in this block ran although the block has no count: then it began, and
        the test ended before the block did."""
        if not lines:
            return False
        if place.what == "block" and (whole := self.source.whole((place.line, place.column))) \
                and whole[1]:
            return self._ran((place.line, place.column), whole[1])
        # Behind one way of an "if" or a "case" its next way can stand on the same line.
        inner = self.used if place.what == "block" else self.blocks
        after = max((place.line, place.column), (min(lines), -1))
        at = bisect_right(inner, after)
        return at < len(inner) and inner[at][0] <= max(lines)

    def states(self) -> dict[int, tuple[str, str | None, bool]]:
        """For each line with a count: "reached", "partly" or "never", what is missing of a line
        that is "partly" there, and whether the number of the file may speak for it."""
        reached, unsure, never = set(), set(), set()
        missing: dict[int, set[str]] = defaultdict(set)
        for place, count in self.places.items():
            way = WAYS.get(place.what)
            inside = count.lines - {place.line} if way else count.lines
            if count.times:
                reached |= count.lines
                continue
            if self._entered(place, inside):
                for line in inside:
                    missing[line].add("end")
                unsure |= inside
                if way:
                    reached.add(place.line)
                continue
            at = place.line, place.column - (way == "else")
            left = self._left(place.what, at)
            for line in inside:
                missing[line].add("left" if left else "case" if place.what == "case" else "part")
            (unsure if left else never).update(inside)
            if way:
                missing[place.line].add("left" if left else way)
                asked = self._asked(at)
                {True: reached, False: never, None: unsure}[asked].add(place.line)
        said = {}
        for line in sorted(reached | never | unsure):
            if line not in reached and line in never:
                said[line] = "never", None, True
            elif missing[line]:
                more = missing[line] - {"left"} or missing[line]   # what is sure goes first
                said[line] = "partly", more.pop() if len(more) == 1 else "part", line in reached
            else:
                said[line] = "reached", None, True
        return said


# ------------------------------------------------------------------------------- the report


def _report(project: ProjectInfo, projects: ProjectService, counts: Counts,
            tests: list[str]) -> dict[str, Any]:
    """What the counts say about the files of the design and what these include. Tests and the empty
    frames of finished blocks do not count."""
    given = check_sources(project.root, project.descriptor, "verilator")
    sources = [name for name in given.files if name not in given.frames]
    wanted = {normpath(name): name
              for name in (*included_files(project, projects, sources), *sources)}
    of_file: dict[str, dict[Place, Count]] = defaultdict(dict)
    for place, count in counts.places.items():
        if place.file in wanted:
            of_file[wanted[place.file]][place] = count
    modules: dict[str, list[tuple[int, str]]] = defaultdict(list)
    for module in index_project(project, projects, "simulation")[0].values():
        modules[module.file].append((module.line, module.name))

    def text(name: str) -> str:
        return projects._inside_root(project.root, name).read_text(  # noqa: SLF001
            encoding="utf-8", errors="replace")

    @cache
    def macros() -> set[str]:
        texts = []
        for name in wanted.values():
            with suppress(OSError, ProjectError):
                texts.append(text(name))
        return _ways_out(texts)

    files, silent = [], []
    for name in dict.fromkeys((*sources, *sorted(of_file))):
        mine = sorted(modules[name])
        if name in of_file:
            files.append({"file": name, **_entries(_File(
                of_file[name], lambda name=name: text(name), macros).states(), mine)})
            pages = {page for file, page in counts.modules if wanted.get(file) == name}
            if left := [one for _, one in mine if not _has(pages, one, [n for _, n in mine])]:
                silent.append({"file": name, "modules": left})
        else:
            silent.append({"file": name, "modules": []})
    return {"schemaVersion": SCHEMA_VERSION, "tests": tests, "why": None, "files": files,
            "nothingToCount": silent}


def _has(pages: Iterable[str], module: str, names: list[str]) -> bool:
    """Whether one of the counts is of this module, also of a variant such as ``counter__W8``. The
    longest name wins: ``fifo__sync`` can be a module of its own."""
    return any(max((name for name in names if page == name or page.startswith(f"{name}__")),
                   key=len, default=None) == module for page in pages)


def _entries(states: dict[int, tuple[str, str | None, bool]],
             modules: list[tuple[int, str]]) -> dict[str, Any]:
    known = [state for state, _, sure in states.values() if sure]
    said: dict[str, Any] = {"lines": len(known),
                            "reached": sum(state != "never" for state in known),
                            "never": [], "partly": []}
    for line, (state, missing, _) in states.items():
        if state == "reached":
            continue
        at = bisect_right([begins for begins, _ in modules], line)
        entry = {"module": modules[at - 1][1] if at else None, "line": line, "last": line,
                 **({"missing": missing} if missing else {})}
        before = said[state][-1] if said[state] else None
        if before and before["last"] == line - 1 and before | {"line": line, "last": line} == entry:
            before["last"] = line
        else:
            said[state].append(entry)
    return said


def _nothing(tests: list[str], why: str) -> dict[str, Any]:
    return {"schemaVersion": SCHEMA_VERSION, "tests": tests, "why": why, "files": [],
            "nothingToCount": []}


def finish(project: ProjectInfo, projects: ProjectService, run_dir: Path, test: str) -> None:
    """Writes what the run reached beside its counts. Whatever goes wrong here, the simulation has
    its result."""
    try:
        said = _report(project, projects, read(run_dir / COUNTS), [test])
    except Unreadable as error:
        said = _nothing([test], str(error))
    except Exception:  # noqa: BLE001 - see above
        said = _nothing([test], UNREADABLE)
    try:
        projects._atomic_write(run_dir / REPORT, json.dumps(said, indent=1) + "\n")  # noqa: SLF001
    except OSError:
        return   # the disk is full, for example; ``answer`` says that there is nothing to read


def _run_dir(projects: ProjectService, root: str, job_id: str) -> Path:
    return projects._inside_root(root, f".wafersmith/runs/{job_id}")  # noqa: SLF001


def _changed(projects: ProjectService, root: str, read_then: dict[str, Any],
             files: Iterable[str]) -> list[str]:
    """The files that are not any more what the run has read."""
    then = {normpath(name.replace("\\", "/")): digest for name, digest in read_then.items()}

    def now(name: str) -> str | None:
        try:
            return projects.file_sha256(root, name)
        except (OSError, ProjectError):
            return None

    return [name for name in files
            if now(name) != then.get(normpath(name.replace("\\", "/")), "")]


def answer(job: Job, projects: ProjectService) -> dict[str, Any]:
    """The report of one run, and which of its files have changed since. A run that goes on, was
    stopped or did not come to its test has no report."""
    said = None
    if measured(job) and job.status in {"succeeded", "failed"}:
        said = read_record(_run_dir(projects, job.projectRoot, job.id) / REPORT, drop=())
    if not said or not isinstance(said.get("files"), list):
        return {"measured": measured(job), "report": None, "changed": []}
    return {"measured": True, "report": said, "changed": _changed(
        projects, job.projectRoot, job.inputFingerprint, [one["file"] for one in said["files"]])}


# ------------------------------------------------------------------------- several tests together


@lru_cache(maxsize=64)
def _read_once(path: Path, _changed: int, _size: int) -> Counts:
    return read(path)


def _of_run(projects: ProjectService, root: str, job_id: str) -> Counts:
    path = _run_dir(projects, root, job_id) / COUNTS
    try:
        stat = path.stat()
        return _read_once(path, stat.st_mtime_ns, stat.st_size)
    except OSError as error:
        raise Unreadable(NO_COUNTS) from error


def together(project: ProjectInfo, projects: ProjectService) -> dict[str, Any]:
    """What the tests of a project reached together: for each test the run that counts for it now.
    ``without`` names each test that is not in it, and why. A run from before a change of the
    project is not: with another file somewhere, the test could reach other lines everywhere."""
    from nanomuckd.guide import _jobs
    from nanomuckd.overview import simulation_rows  # both reach the adapters

    known = _jobs(project)
    by_id = {job["id"]: job for job in known}
    rows = simulation_rows(project, known, projects.input_fingerprint(project))
    runs = [by_id.get(row.get("job")) or {} for row in rows]
    if not any(map(measured, runs)):
        return {"measured": False, "report": None, "changed": [], "without": []}
    counts, tests, without = Counts(), [], []
    for test, row, run in zip(tests_of(project.descriptor), rows, runs, strict=True):
        why = None
        if row["state"] in {"running", "not_run"}:
            why = "it has no result yet."
        elif not measured(run):
            why = ("it runs in Icarus, which cannot measure lines."
                   if test.settings["engine"] == "icarus" else
                   "its last run did not measure lines.")
        elif row["state"] == "stale":
            why = "its result is out of date. Run it again."
        else:
            try:
                counts.add(_of_run(projects, project.root, run["id"]))
            except Unreadable:
                why = "its last run has no counts that can be read."
        if why:
            without.append({"test": test.name, "why": why})
        else:
            tests.append(test.name)
    said = _report(project, projects, counts, tests) if tests else None
    return {"measured": True, "report": said, "changed": [], "without": without}


def build_router(job_lookup: Callable[[str], Job], projects: ProjectService) -> APIRouter:
    """``job_lookup`` raises 404 for an unknown id."""
    router = APIRouter()

    @router.get("/api/v1/jobs/{job_id}/reached")
    def of_a_run(job_id: str) -> dict[str, Any]:
        """Which lines of the design this run reached, when it measured that."""
        return answer(job_lookup(job_id), projects)

    @router.get("/api/v1/projects/reached")
    def of_all_tests(descriptorPath: str = Query()) -> dict[str, Any]:
        """The same for the tests of the project together."""
        try:
            return together(projects.open(descriptorPath), projects)
        except (ProjectError, OSError) as error:
            raise HTTPException(status_code=400, detail=plain(str(error))) from error

    return router
