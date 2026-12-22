"""Why a run failed, in one form from the tool's words to the window.

A tool says in one line of a long log what stopped it. That line is read here, once: a sentence, the
file and line it names, what to do about it, and where the button of the window leads.
``SimulationFailed`` and ``FlowFailed`` carry this ``Reason``, ``Job.errorDetails`` keeps it, and
Problems and Run output show it.

The adapters import this file, so it imports none of them. ``sim_events.Failure`` is another thing:
the moment of the first failure, for the waveform viewer.
"""

from __future__ import annotations

import re
from collections.abc import Collection, Iterable, Iterator
from dataclasses import dataclass, replace
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import Any

from nanomuckd import sim_events

DIAGNOSTIC = re.compile(
    r"^%(Error|Warning|Fatal)(?:-([A-Z0-9_]+))?: "
    r"(?:(.+?):(\d{1,9}):(?:(\d{1,9}):)?\s*)?(.*)$"
)
# Verilator puts the time in front of what a test reports: "[55000] %Fatal: ...".
TIME = re.compile(r"^\[[^\]]*\]\s*(?=%)")
# How Verilator begins the words of a $fatal or $error; the rest is what the testbench says.
ASSERTION_HEAD = re.compile(r"^Assertion failed in (?:[^:\s]|::)+:\s+(?=\S)")
SOURCE_FILES = {".v", ".sv", ".vh", ".svh"}
# Icarus while it compiles ("src/a.sv:3: error: ...", for a syntax error and an include file without
# that word, and some without a place), and a $warning of the test ("WARNING: tb/a.sv:3: ...").
ICARUS = re.compile(
    r"^(?P<warning>WARNING: )?(?:(?P<path>[^:]+\.\w+):(?P<line>\d{1,9}): )?"
    r"(?:(?P<kind>error|sorry|internal error|warning): )?(?P<said>.+)$")
WITHOUT_KIND = ("syntax error", "Include file ")
STOPS = {"Verilog $stop", "$stop called"}
# How a tool says that it ends; the reason stands before.
ENDINGS = re.compile(r"Exiting due to |Cannot continue|Command Failed |make .* exited with \d+$")
# A memory that stayed empty is more than a warning; the simulators judge it by themselves.
NO_DATA_FILE = re.compile(r"\$readmem.*(?:not found|Unable to open)")
# Verilator, and Icarus.
MISSING_MODULE = re.compile(
    r"(?:Cannot find file containing module|Unknown module type): '?([A-Za-z_][\w$]*)")
MESSAGE_CHARS = 400
# Said about the message before it, and only of use to a person who types the command.
FOLLOWS = ("This may be because there's no search path specified",)


@dataclass(frozen=True)
class Reason:
    """``file`` is a path of the project. ``action`` is a command of the window or
    ``settings.<section>``; it goes before ``file``, because a missing file cannot be opened."""

    message: str
    file: str | None = None
    line: int | None = None
    hint: str | None = None
    action: str | None = None
    severity: str = "error"  # or "warning"


def sentence(reason: Reason | None, ended: str = "") -> str:
    """``src/top.sv, line 32: syntax error. (Verilator compilation failed with exit code 1)``.

    ``ended`` is how the tool ended, in words that stay as they are: people and texts look for
    them. Without a reason they are all there is to say."""
    if reason is None:
        return ended
    said = reason.message.strip()
    if not said.endswith((".", "!", "?")):
        said += "."
    if reason.file and reason.line:
        said = f"{reason.file}, line {reason.line}: {said}"
    elif reason.file and reason.file not in said:
        said = f"{reason.file}: {said}"
    return f"{said} ({ended.rstrip('.')})" if ended else said


def details(error: Exception | str, *, stage: str, tool: str, category: str = "runtime",
            log: str | None = None) -> dict[str, Any]:
    """The fields of ``Job.errorDetails`` for this failure."""
    reason = getattr(error, "reason", None) or Reason("")
    return {"stage": stage, "tool": tool, "category": category, "message": str(error),
            "rawLogReference": log, "file": reason.file, "line": reason.line,
            "hint": reason.hint, "action": reason.action}


def recorded(job: dict[str, Any]) -> Reason:
    """What a saved record says about its failure; an empty message when it says nothing. A field of
    a wrong type counts as absent: a record somebody edited must not stop a project from opening."""
    saved = job.get("errorDetails")
    if not isinstance(saved, dict):
        return Reason("")
    text = {name: value if isinstance(value := saved.get(name), str) and value else None
            for name in ("message", "file", "hint", "action")}
    line = saved.get("line")
    return Reason(text["message"] or "", text["file"], line if type(line) is int else None,
                  text["hint"], text["action"])


def parse_diagnostics(lines: Iterable[str]) -> list[dict[str, Any]]:
    """What Verilator reports in these lines, with its place where it names one."""
    diagnostics = []
    for line in lines:
        match = DIAGNOSTIC.match(line)
        if match:
            severity, code, path, number, column, message = match.groups()
            diagnostics.append({
                "severity": "warning" if severity == "Warning" else "error", "code": code,
                "path": path, "line": int(number) if number else None,
                "column": int(column) if column else None, "message": message,
            })
    return diagnostics


def missing_module(message: str) -> str | None:
    """The module that a simulator did not find in the files it was given."""
    found = MISSING_MODULE.search(message)
    return found[1] if found else None


def _icarus(row: str) -> dict[str, Any] | None:
    match = ICARUS.match(row)
    if not match or not (match["path"] and match["said"].startswith(WITHOUT_KIND)
                         or (match["path"] if match["warning"] else match["kind"])):
        return None
    warns = match["warning"] or match["kind"] == "warning"
    return {"severity": "warning" if warns else "error", "code": None, "path": match["path"],
            "line": int(match["line"]) if match["line"] else None, "column": None,
            "message": match["said"].strip()}


def _reported(lines: Iterable[str]) -> Iterator[dict[str, Any]]:
    """Each line in which a simulator reports something, in the form of ``parse_diagnostics``."""
    for row in (row for entry in lines for row in entry.splitlines() if ":" in row):
        if found := parse_diagnostics([TIME.sub("", row)]):
            yield {**found[0], "message": found[0]["message"].strip() or row.strip()}
        elif item := _icarus(row):
            yield item
        elif report := sim_events._report(row):  # noqa: SLF001 - Icarus in a run
            said = report.message
            if said.endswith(f": {report.file}:{report.line}"):  # a $fatal or $error without words
                said = f"${said.partition(':')[0].lower()} called"
            yield {"severity": "error", "code": None, "path": report.file, "line": report.line,
                   "column": None, "message": said}


def _short(said: str) -> str:
    return said if len(said) <= MESSAGE_CHARS else said[:MESSAGE_CHARS - 1] + "\u2026"


def _with_folder(printed: str, names: Iterable[str]) -> str:
    """Verilator names the file of a $fatal without its folder: the one of ``names`` that it can
    be. With none or two of them the printed name stays."""
    if "/" in printed:
        return printed
    found = {name for name in names if "/" in name and name.rpartition("/")[2] == printed}
    return found.pop() if len(found) == 1 else printed


def _project_file(printed: str | None, names: Collection[str]) -> str | None:
    """The source file of the project that a tool names; a file of the tool or a data file: None."""
    path = (printed or "").replace("\\", "/")
    if path in names:
        return path
    if re.search(r"\s", path) or PureWindowsPath(path).anchor:
        return None  # words of a sentence, or a place outside the project
    return path if PurePosixPath(path).suffix in SOURCE_FILES else None


def diagnostics(lines: Iterable[str], names: Collection[str]) -> list[Reason]:
    """The errors and warnings that name a place in the project, in their order and each once.
    ``names`` are the files of the run."""
    placed = [(item, file) for item in _reported(lines)
              if item["line"] and (file := _project_file(item["path"], names))
              and not (item["severity"] == "warning" and NO_DATA_FILE.search(item["message"]))]
    beside: dict[int, set[str]] = {}
    for item, file in placed:
        beside.setdefault(item["line"], set()).add(file)
    places: dict[tuple[str, int], str] = {}
    found: dict[Reason, None] = {}
    for item, file in placed:
        said, line = ASSERTION_HEAD.sub("", item["message"]), item["line"]
        if said.startswith(FOLLOWS) or (said in STOPS and any(
                other.severity == "error" for other in found)):
            continue  # only the end of the run, after the line that says the reason
        if (file, line) not in places:
            # The line "Verilog $stop" of the same place has the folder; else a file of the run.
            places[file, line] = _with_folder(_with_folder(file, beside[line]), names)
        found[Reason(_short(said), places[file, line], line, severity=item["severity"])] = None
    return list(found)


OPEN_END = re.compile(r"[\w\]}\"']$")  # not after ; , ( ) or an operator
NO_SEMICOLON = {"begin", "end", "else", "fork", "generate", "initial", "always_comb", "final",
                "always_latch", "always", "forever", "or", "and", "not", "default", "clocking"}


def _code(text: str) -> list[str]:
    """The lines of a file without their comments."""
    blank = re.sub(r"/\*.*?\*/", lambda found: "\n" * found[0].count("\n"), text, flags=re.DOTALL)
    return [line.split("//")[0].rstrip() for line in blank.splitlines()]


# The words of Verilog and SystemVerilog, as the window keeps them (app/src/ide/fileNames.ts).
LANGUAGE_WORDS = frozenset("""
always and assign automatic begin buf bufif0 bufif1 case casex casez cell cmos config deassign
default defparam design disable edge else end endcase endconfig endfunction endgenerate endmodule
endprimitive endspecify endtable endtask event for force forever fork function generate genvar
highz0 highz1 if ifnone incdir include initial inout input instance integer join large liblist
library localparam macromodule medium module nand negedge nmos nor noshowcancelled not notif0
notif1 or output parameter pmos posedge primitive pull0 pull1 pulldown pullup pulsestyle_ondetect
pulsestyle_onevent rcmos real realtime reg release repeat rnmos rpmos rtran rtranif0 rtranif1
scalared showcancelled signed small specify specparam strong0 strong1 supply0 supply1 table task
time tran tranif0 tranif1 tri tri0 tri1 triand trior trireg unsigned use uwire vectored wait wand
weak0 weak1 while wire wor xnor xor accept_on alias always_comb always_ff always_latch assert
assume before bind bins binsof bit break byte chandle checker class clocking const constraint
context continue cover covergroup coverpoint cross dist do endchecker endclass endclocking endgroup
endinterface endpackage endprogram endproperty endsequence enum eventually expect export extends
extern final first_match foreach forkjoin global iff ignore_bins illegal_bins implements implies
import inside int interconnect interface intersect join_any join_none let local logic longint
matches modport nettype new nexttime null package packed priority program property protected pure
rand randc randcase randsequence ref reject_on restrict return s_always s_eventually s_nexttime
s_until s_until_with sequence shortint shortreal soft solve static string strong struct super
sync_accept_on sync_reject_on tagged this throughout timeprecision timeunit type typedef union
unique unique0 until until_with untyped var virtual void wait_order weak wildcard with within
""".split())
# In front of a name that a line declares: a type, a range, or the names before it.
DECLARES = re.compile(
    r"(?:\b(?:wire|wand|wor|tri|reg|logic|bit|byte|int|integer|shortint|longint|real|realtime|"
    r"shortreal|time|string|event|var|signed|unsigned|input|output|inout|genvar|parameter|"
    r"localparam|module|function|task|automatic|void)\s+|[\],{]\s*)$")


def reserved_hint(reason: Reason, text: str) -> str | None:
    """A name that the language keeps for itself: the tool says only that it did not expect the
    word. Words that close or join a part are no name: there something in front is missing."""
    said = re.search(r"syntax error, unexpected (\w+)", reason.message)
    lines = _code(text)
    if not said or not reason.line or reason.line > len(lines):
        return None
    word, line = said[1], lines[reason.line - 1]
    if word not in LANGUAGE_WORDS or re.fullmatch(r"end\w*|join\w*|begin|else", word):
        return None
    for at in re.finditer(rf"\b{word}\b", line):
        before, behind = line[:at.start()], line[at.end():]
        while (short := re.sub(r"\[[^\[\]]*\]", "", behind)) != behind:
            behind = short   # a range stands behind a name, and behind a type with its name
        behind = behind.lstrip()
        named = re.search(r"\b(?:module|function|task)\b", before)   # may have ports behind it
        if DECLARES.search(before) and (not behind or behind[0] in ";,=[)}" + "(#" * bool(named)):
            return f"'{word}' is a word of the language. Choose another name."
    return None


def semicolon_hint(reason: Reason, text: str) -> str | None:
    """A tool names the line where it noticed a syntax error. When the line of code before it has
    an open end, the ``;`` is most often missing there. ``text`` is the file as the run read it."""
    if not reason.line or not re.search(r"syntax error|expecting", reason.message, re.IGNORECASE):
        return None
    lines = _code(text)[:reason.line - 1]
    number = next((at for at in range(len(lines), 0, -1) if lines[at - 1].strip()), None)
    if number is None or not OPEN_END.search(before := lines[number - 1].strip()):
        return None
    words = re.findall(r"\w+", before)
    if before.startswith("`") or words[-1] in NO_SEMICOLON or words[-1].startswith("end"):
        return None
    if re.search(r"\b(begin|fork|join|end\w*)\s*:\s*\w+$", before):
        return None  # the name of a block
    return f"Often a ; is missing at the end of the line before (line {number})."


def with_syntax_hint(root: Path, reason: Reason | None) -> Reason | None:
    """A syntax error with the hint on a taken word or a missing ``;``, from its file as it is now.
    So only for a run that has just read it."""
    if reason is None or reason.hint or not reason.file:
        return reason
    try:
        text = (root / reason.file).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return reason
    return replace(reason, hint=reserved_hint(reason, text) or semicolon_hint(reason, text))


def first_error(lines: Iterable[str], names: Collection[str], *,
                running: bool = False) -> Reason | None:
    """What stopped the tool: the first error in its lines, in the same words as ``diagnostics``.
    While a test is ``running``, only a line with a place counts: the test prints what it likes."""
    lines = list(lines)
    first = next((item for item in _reported(lines) if item["severity"] == "error"
                  and (item["line"] or not running) and not ENDINGS.match(item["message"])), None)
    if first is None:
        return None
    if first["line"] and (file := _project_file(first["path"], names)):
        located = (item for item in diagnostics(lines, names) if item.severity == "error")
        return next(located, Reason(_short(first["message"]), file, first["line"]))
    place = f"{first['path']}, line {first['line']}: " if first["line"] else (
        f"{first['path']}: " if first["path"] else "")
    return Reason(_short(place + first["message"]))


# ---- a chip build: LibreLane says only "exit code 2", the report of its last step says why ----

# Yosys, with the place or not ("rtl/a.v:4: ERROR: ..."), KLayout, OpenROAD, and Magic, Netgen and
# OpenSTA.
BUILD_ERROR = re.compile(
    r"^(?:(?P<path>(?:[A-Za-z]:)?[^:]+):(?P<line>\d{1,9}): )?ERROR: (?P<said>.+)$"
    r"|^\[ERROR(?: [A-Z]+-\d+)?\] (?P<coded>.+)$|^Error: (?P<plain>.+)$")
# Says only which script stopped; the reason stands in a line before.
BUILD_ENDINGS = re.compile(r"Error: \S+\.tcl, \d+ [A-Z]+-\d+\s*$"
                           r"|ERROR: TCL (?:interpreter|command) returned an error")
LINT_PLACE = re.compile(r"^(%Error(?:-[A-Z0-9_]+)?: )(.+?)(:\d{1,9}:)")
PLACE_INSIDE = re.compile(r"(?P<path>[^\s:$`'\"]+\.s?vh?):(?P<line>\d{1,9})\b")
DEPENDENCIES = "Add it in Project settings, RTL inputs, dependencies."
MORE_ROOM = "Give the chip more area."
# What the tools say most often, in plain words. Every other sentence stays as the tool wrote it.
KNOWN_BUILD_ERRORS = tuple((re.compile(pattern), said, hint) for pattern, said, hint in (
    (r"Can ?(?:'t|not) open (?:input )?file [`'\"]?(?P<name>[^`'\"]+?)[`'\"]? for \\?\$readmem",
     "The data file {name} was not found.", DEPENDENCIES),
    (r"Module [`'](?P<name>[^`']+)[`'] referenced in module [`'](?P<user>[^`']+)[`'] in cell "
     r"[`'](?P<cell>[^`']+)[`'] is not part of the design",
     "The module {name} is used in {user}, but no file that the project uses holds it.",
     "Correct the name, or add its file in Project settings, RTL inputs, sources."),
    (r"Module [`'](?P<name>[^`']+)[`'] referenced in module [`'](?P<user>[^`']+)[`'] in cell "
     r"[`'](?P<cell>[^`']+)[`'] does not have a port named [`'](?P<port>[^`']+)[`']",
     "The module {name} has no port {port}, but {user} connects one in {cell}.",
     "Compare the names of the ports with the module."),
    (r"[Mm]ultiple conflicting drivers for (?P<name>\S+)",
     "The signal {name} gets its value in two places.", "Set it in one block only."),
    (r"Latch inferred for signal [`'](?P<name>[^`']+)[`'] from always_comb",
     "The signal {name} has no value in some case of its always_comb block.",
     "Give it a value in every branch, for example at the start of the block."),
    (r"(?P<name>syntax error.*)", "The Verilog text has a mistake here or just before: {name}",
     "Often a ; is missing at the end of the line before."),
    (r"Number of IO pins \((?P<name>\d+)\) exceeds maximum number of available positions "
     r"\((?P<room>\d+)\)", "The pins do not fit: the design has {name}, and the edges of the chip "
     "have room for {room}.", MORE_ROOM),
    (r"Global routing finished with congestion|Routing congestion too high",
     "There is not enough room for all the wires.",
     "Lower the placement density, or give the chip more area."),
    (r"Insufficient (?:width|height) \([^)]*\) to add straps",
     "The chip area is too small for the power lines.", MORE_ROOM),
    (r"std::bad_alloc|Cannot allocate memory|[Oo]ut of memory",
     "The PC did not have enough memory for this step.",
     "Close other programs and build again. If it happens again, set a lower Build thread limit "
     "under Build performance."),
))


def _staged(printed: str | None, names: Collection[str]) -> str | None:
    """The file of the project that a build tool names: it reads a copy, in a folder of the run."""
    path = (printed or "").replace("\\", "/")
    return path if path in names else max(
        (name for name in names if path.endswith(f"/{name}")), key=len, default=None)


def flow_reason(lines: Iterable[str], names: Collection[str]) -> tuple[Reason, int] | None:
    """What stopped a build tool, out of one of its reports, and the number of that line: the last
    error, because a tool stops at it. The linter goes on, so its first error counts."""
    lines = list(lines)
    for number in range(len(lines), 0, -1):
        text = lines[number - 1].rstrip()
        match = None if BUILD_ENDINGS.match(text) else BUILD_ERROR.match(text)
        if match is None:
            continue
        said = (match["said"] or match["coded"] or match["plain"]).strip()
        file, line = _staged(match["path"], names), match["line"]
        if not file and (place := PLACE_INSIDE.search(said)):
            file, line = _staged(place["path"], names), place["line"]
        known = next(((found, words, hint) for pattern, words, hint in KNOWN_BUILD_ERRORS
                      if (found := pattern.search(said))), None)
        if known:
            found, words, hint = known
            named = {key: value.rpartition("\\")[2] for key, value in found.groupdict().items()}
            said = words.format(**named)
        elif match["path"] and not file:
            said = f"{match['path']}, line {line}: {said}"
        return Reason(_short(said), file, int(line) if file and line else None,
                      hint=known[2] if known else None), number
    lint = [(number, LINT_PLACE.sub(
        lambda place: place[1] + (_staged(place[2], names) or place[2]) + place[3], text))
        for number, text in enumerate(lines, 1) if text.startswith("%Error")]
    reason = first_error([text for _, text in lint], names)
    if reason is None:
        return None
    return reason, next(number for number, text in lint
                        if not ENDINGS.search(text.partition(": ")[2]))
