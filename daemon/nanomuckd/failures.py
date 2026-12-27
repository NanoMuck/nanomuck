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
from dataclasses import dataclass, field, replace
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import Any

from nanomuckd import bench_words, sim_events, tool_words
from nanomuckd.operator_hint import missing_operator

DIAGNOSTIC = re.compile(
    r"^%(Error|Warning|Fatal)(?:-([A-Z0-9_]+))?: "
    r"(?:(.+?):(\d{1,9}):(?:(\d{1,9}):)?\s*)?(.*)$"
)
# Verilator puts the time in front of what a test reports: "[55000] %Fatal: ...".
TIME = re.compile(r"^\[[^\]]*\]\s*(?=%)")
# How Verilator begins the words of a $fatal or $error; the rest is what the testbench says,
# if it says anything.
ASSERTION_HEAD = re.compile(r"^Assertion failed in (?:[^:\s]|::)+(?::\s+(?=\S)|:?\s*$)")
SOURCE_FILES = {".v", ".sv", ".vh", ".svh"}
# Icarus while it compiles ("src/a.sv:3: error: ...", for a syntax error and an include file without
# that word, and some without a place), and a $warning of the test ("WARNING: tb/a.sv:3: ...").
ICARUS = re.compile(
    r"^(?P<warning>WARNING: )?(?:(?P<path>[^:]+\.\w+):(?P<line>\d{1,9}): )?"
    r"(?:(?P<kind>error|sorry|internal error|warning): )?(?P<said>.+)$")
WITHOUT_KIND = ("syntax error", "Include file ", "Syntax in ")
# "src/a.sv:1:      : It was declared here as a module." goes on with the message before it.
ICARUS_MORE = re.compile(r"^[^\s:]+\.\w+:\d{1,9}:\s+: ")
STOPS = {"Verilog $stop", "$stop called"}
STOP_SAID = "The test bench ended this run itself, with $stop"
# Whether its checks passed is not known: a test can print "FAILED" and go on.
STOP_HINT = ("Is this the end of the test? Write $finish instead, because $stop always counts as a "
             "failure. Does it stand behind a check? Then that check failed. No $error or $fatal "
             "stands before it in the log, but a check that only prints is not counted.")
REPORT_HINT = ("The test bench reports this itself, with {}. Compare the values at this moment "
               "with what you expect.")
# Under a warning about a loop Verilator lists the way around: a signal, the logic that reads it,
# the signal that this logic sets, and so on ("  src/a.v:438:1:      Example path: ALWAYS").
LOOP_STEP = re.compile(r"^\s+(?:(\S.*?):(\d{1,9}):(?:\d{1,9}:)?\s+)?Example path: (\S+)\s*$")
LOOP_LOGIC = re.compile(r"(?:ALWAYS|ASSIGN|INITIAL|COVER|ACTIVE)[A-Z]*$")
MAX_LOOP = 60
LOOP_HINT = ("Each signal on this way is made from the one before, so in the end it is made from "
             "itself, and no clock is between. Break the way at one step: take the old value from "
             "a register (always @(posedge clk) with <=). When only different bits of one signal "
             "are meant, split it into two signals.")
# Rules of a test that Verilator leaves out with a warning: the run goes on without them, and the
# test can print PASS for values that it did not allow. By the code of the warning: one, several.
IGNORED = {"CONSTRAINTIGN": ("rule for random numbers", "rules for random numbers")}
# It warns with the same code about calls that it leaves out, and names the call first. What that
# means for one call and for several, and what to write instead.
CALLS = {
    "constraint_mode": ("this version of Verilator leaves out the rule itself, too",
                        "this version of Verilator leaves out the rules themselves, too",
                        "Use an if in the test to choose which limits count."),
    "rand_mode": ("the variable stays random or fixed as it was",
                  "the variables stay random or fixed as they were",
                  "To keep a value, write it again after randomize()."),
}
WRITE_LIMITS = ("Write the limits yourself, for example value = 10 + $urandom_range(20) for 10 to "
                "30.")
IGNORED_HINT = ("This version of Verilator leaves this rule out, so the random values can break "
                f"it. {WRITE_LIMITS}")
CALL_HINT = {
    "constraint_mode": "This version of Verilator leaves this call out, and the rule itself, too.",
    "rand_mode": "This version of Verilator leaves this call out, so the variable stays random or "
                 "fixed as it was.",
}
# What it stops at, as it says it (UNSUPPORTED), and what to write instead.
UNSUPPORTED = (
    (("Unsupported: covergroup", "Unsupported: coverage clocking event",
      "Unsupported: cover point"),
     "This version of Verilator does not know covergroup. Count the cases yourself with a "
     "variable."),
    ("Unsupported: ##",
     "This version of Verilator does not know ## in a check such as assert, not even ##1. For "
     "exactly one clock later, write a |=> b in place of a |-> ##1 b. For more clocks or a range, "
     "write the check in an always block, and count the clocks there with a variable."),
)
# How a tool says that it ends; the reason stands before.
ENDINGS = re.compile(r"Exiting due to |Cannot continue|Command Failed |make .* exited with \d+$")
# A memory that stayed empty is more than a warning; the simulators judge it by themselves.
NO_DATA_FILE = re.compile(r"\$readmem.*(?:not found|Unable to open)")
# Verilator, and Icarus.
MISSING_MODULE = re.compile(
    r"(?:(?:Cannot find file containing module|Unknown module type): '?|"
    r"No file on the list has the module )([A-Za-z_][\w$]*)")   # as tool_words.MISSING says it
# Icarus goes on after these, and its next messages can be about nothing else (tool_words.follows).
LEADS = re.compile(r"^syntax error|has already been declared")
MESSAGE_CHARS = 400
SYNTAX_HINT = "Often a ;, a bracket or an end is missing here or in the line before."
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
    category: str | None = None  # of ``Job.errorDetails``; None: the caller names it
    # More about the same finding, which does not make it another one: the rule of the tool, the
    # column, the steps of a loop, the tool's own words when ``message`` has others, how many places
    # of the file it stands for, and whether the test itself reports it.
    code: str | None = field(default=None, compare=False)
    column: int | None = field(default=None, compare=False)
    loop: tuple[dict[str, Any], ...] = field(default=(), compare=False)
    said: tuple[str, ...] = field(default=(), compare=False)
    places: int = field(default=1, compare=False)
    by_test: bool = field(default=False, compare=False)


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
    return {"stage": stage, "tool": tool, "category": reason.category or category,
            "message": str(error), "rawLogReference": log, "file": reason.file,
            "line": reason.line, "hint": reason.hint, "action": reason.action}


def said_alone(reason: Reason) -> str:
    """The words of ``sentence`` without the place and without how the tool ended."""
    said = reason.message.removeprefix(f"{reason.file}, line {reason.line}: ")
    return re.sub(r" \([^()]* code -?\d+\)$", "", said)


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


def ignored(lines: Iterable[str], names: Collection[str]) -> list[dict[str, Any]]:
    """The rules of a test that the simulator left out, each place once. One line can hold two of
    them, so the column counts, and one outside the project counts with the name that is printed.
    ``call``: what is left out there is no rule but this call (CALLS)."""
    found: dict[tuple, dict[str, str]] = {}
    for entry in lines:
        if any(code in entry for code in IGNORED):  # a log is long, and hardly one has them
            for item in parse_diagnostics(entry.splitlines()):
                if item["code"] in IGNORED:
                    file = _project_file(item["path"], names) or item["path"]
                    call = _ignored_call(item["message"])
                    found[item["code"], file, item["line"], item["column"]] = (
                        {"call": call} if call else {})
    return [dict(zip(("code", "file", "line", "column"), place, strict=True)) | call
            for place, call in found.items()]


def _ignored_call(message: str) -> str | None:
    """constraint_mode of "constraint_mode ignored (unsupported)". None: it is about a rule."""
    return next((call for call in CALLS if message.startswith(call)), None)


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
    """Each line in which a simulator reports something, in the form of ``parse_diagnostics``.
    ``task``: what the test bench called for it, and ``printed`` the line in which it said before
    that something is wrong. Two follow a message: ``way``, the steps of a loop, and ``more``, the
    other rows that Verilator prints below."""
    last: dict[str, Any] = {}
    before: list[str] = []   # what the program that runs now has printed

    def reported(item: dict[str, Any]) -> dict[str, Any]:
        if item.get("task"):
            if _without_words(item["message"]):
                item["printed"] = next((row.strip() for row in before if bench_words.judged(row)
                                        in {"fail", "error"}), None)
            before.clear()   # they belong to this report, and not to the next one
        return item

    for row in (row for entry in lines for row in entry.splitlines()):
        if row.startswith("$ "):
            before = []
        goes_on = ICARUS_MORE.match(row)
        if (goes_on or row[:1] == " ") and last and len(
                last.setdefault("more", [])) < tool_words.MAX_MORE:
            last["more"].append(row)
        if goes_on:
            continue
        if ":" not in row:
            before.append(row)
            continue
        if step := LOOP_STEP.match(row):
            last.setdefault("way", []).append(step.groups())
        elif found := parse_diagnostics([TIME.sub("", row)]):
            last = {**found[0], "message": found[0]["message"].strip() or row.strip()}
            if last["severity"] == "error" and ASSERTION_HEAD.match(last["message"]):
                fatal = TIME.sub("", row).startswith("%Fatal")
                last["task"] = "$fatal" if fatal else "$error or an assert"
            yield reported(last)
        elif item := _icarus(row):
            last = item
            yield item
        elif report := sim_events._report(row):  # noqa: SLF001 - Icarus in a run
            said = report.message
            if said.endswith(f": {report.file}:{report.line}"):  # a $fatal or $error without words
                said = f"${said.partition(':')[0].lower()} called"
            yield reported({
                "severity": "error", "code": None, "path": report.file, "line": report.line,
                "column": None, "message": said, "task": None if said in STOPS else
                "$fatal" if report.aborts else "$error or an assert"})
        else:
            before.append(row)


def _without_words(message: str) -> bool:
    """Whether a $fatal or $error came without a text of the test."""
    return message in {"$fatal called", "$error called"} or not ASSERTION_HEAD.sub("", message)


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


def _loop(way: list[tuple[str | None, str | None, str]],
          names: Collection[str]) -> tuple[dict[str, Any], ...]:
    """The way of a loop in steps for the window: each with the file and line it leads to."""
    if len(way) > 1 and way[0][2] == way[-1][2]:
        way = way[:-1]  # the first signal once more
    signals = [None if LOOP_LOGIC.match(name) else name.rpartition(".")[2] for _, _, name in way]
    steps: list[dict[str, Any]] = []
    for at, ((path, line, _), signal) in enumerate(zip(way, signals, strict=True)):
        before, behind = (next((name for name in row if name), None)
                          for row in (signals[:at][::-1], signals[at + 1:] + signals))
        made = "itself" if before == behind else before
        file = _project_file(path, names)
        steps.append({"file": file, "line": int(line) if file and line else None,
                      "text": signal or (f"Here {behind} is made from {made}." if made and behind
                                         else "Here is logic of the loop.")})
    if (more := len(steps) - MAX_LOOP) > 0:
        said = f"{more} more step{'s stand' if more > 1 else ' stands'} in the log of the run."
        steps[MAX_LOOP:] = [{"file": None, "line": None, "text": said}]
    return tuple(steps)


def diagnostics(lines: Iterable[str], names: Collection[str]) -> list[Reason]:
    """The errors and warnings that name a place in the project, in their order and each once.
    ``names`` are the files of the run."""
    return worded(_reported(lines), names)


def worded(items: Iterable[dict[str, Any]], names: Collection[str]) -> list[Reason]:
    """The same for messages that are read already: in plain words where tool_words.py knows them,
    and one entry for one cause."""
    placed = [(item, file) for item in items
              if item["line"] and (file := _project_file(item["path"], names))
              and not (item["severity"] == "warning" and NO_DATA_FILE.search(item["message"]))]
    beside: dict[int, set[str]] = {}
    for item, file in placed:
        beside.setdefault(item["line"], set()).add(file)
    places: dict[tuple[str, int], str] = {}
    found: dict[Reason, _Same] = {}
    copies: dict[Any, _Same] = {}
    lead: _Same | None = None   # the last one that others can follow from
    for item, file in placed:
        said, line = ASSERTION_HEAD.sub("", item["message"]), item["line"]
        if lead and tool_words.follows(lead.items[0]["message"], said):
            lead.followed.append(item)
            continue
        copy = None if item.get("task") or said in STOPS else tool_words.copy_of(item)
        if copy in copies:
            copies[copy].add(item)
            lead = copies[copy] if LEADS.search(said) else lead
            continue
        if said.startswith(FOLLOWS) or (said in STOPS and any(
                other.severity == "error" for other in found)):
            continue  # only the end of the run, after the line that says the reason
        if (file, line) not in places:
            # The line "Verilog $stop" of the same place has the folder; else a file of the run.
            places[file, line] = _with_folder(_with_folder(file, beside[line]), names)
        task, loop = item.get("task"), _loop(item.get("way") or [], names)
        call = _ignored_call(said) if item["code"] in IGNORED else None
        hint = (STOP_HINT if said in STOPS else REPORT_HINT.format(task) if task else
                LOOP_HINT if loop else f"{CALL_HINT[call]} {CALLS[call][2]}" if call else
                IGNORED_HINT if item["code"] in IGNORED else next(
                    (instead for words, instead in UNSUPPORTED if said.startswith(words)), None))
        words = None if hint or task else tool_words.plain(item)
        if words:
            said, hint = words.message, words.hint
            if words.place and (there := _project_file(words.place[0], names)):
                file, line = there, words.place[1]
                places.setdefault((file, line), file)
        by_test = bool(task) or said in STOPS
        said = STOP_SAID if said in STOPS else item.get("printed") or said or (
            f"{(task or '').partition(' ')[0]} called")
        reason = Reason(_short(said), places[file, line], line, hint, severity=item["severity"],
                        code=item["code"], column=item["column"], loop=loop, by_test=by_test)
        same = found.setdefault(reason, _Same(words))
        same.add(item)
        lead = same if LEADS.search(item["message"]) else lead
        copies[copy or id(item)] = same
    return _one_for_each_cause(found)


class _Same:
    """The messages of a tool that are one entry."""

    def __init__(self, words: tool_words.Words | None) -> None:
        self.words, self.items = words, []
        self.followed: list[dict[str, Any]] = []   # what the tool tripped over because of it

    def add(self, item: dict[str, Any]) -> None:
        self.items.append(item)

    @property
    def places(self) -> int:
        return len({tool_words.copy_of(item) for item in self.items})

    def modules(self) -> frozenset[str]:
        """The copies of modules that it was said about, as Verilator names them."""
        return frozenset(found[1] for item in self.items for row in item.get("more") or []
                         if (found := tool_words.INSTANCE.search(row)))

    def often(self) -> str:
        """How often it was said about one place: in several copies of a module, or in one of them
        with other numbers."""
        if (many := len(self.modules())) > 1:
            return tool_words.COPIES.format(many)
        times = len({item["message"] for item in self.items
                     if item["column"] == self.items[0]["column"]})
        return tool_words.TIMES.format(times) if times > 1 else ""

    def said(self) -> list[str]:
        """The tool's own words, each once; nothing when the entry has them already."""
        first = self.items[0]["path"]
        rows = [(f"{item['path']}, " * (item["path"] != first) + f"line {item['line']}: "
                 + f"{item['code']}: " * bool(item["code"]) + _short(item["message"]))
                for item in (*self.items, *self.followed)]
        rows = list(dict.fromkeys(rows))
        return rows if self.words or len(rows) > 1 else []


def _one_for_each_cause(found: dict[Reason, _Same]) -> list[Reason]:
    """The findings, those of one cause in one of them, at the place of the first one."""
    rows = list(found.items())
    causes = tool_words.causes([(reason.file, same.words.about if same.words else (),
                                 same.modules()) for reason, same in rows])
    ended = []
    for at, (reason, same) in enumerate(rows):
        cause = causes[at]
        if cause and cause in causes[:at]:
            continue
        group = [one for one, its in zip(rows, causes, strict=True) if its == cause] if cause else [
            (reason, same)]
        message, hint, places = reason.message, reason.hint, sum(one.places for _, one in group)
        if cause:
            message, other = tool_words.together(
                cause[1], [one.words.about for _, one in group if one.words],
                [one.message for one, _ in group],
                [item["line"] for _, one in group for item in one.items], places)
            hint = other or hint
        elif reason.code and (often := same.often()):
            message = f"{message.removesuffix('.')} ({often})."
        said = list(dict.fromkeys(text for _, one in group for text in one.said()))
        ended.append(replace(
            reason, message=_short(message), hint=hint, places=places,
            said=tuple(said[:tool_words.MAX_SAID])))
    # That a file has another name than its module is no fault, so it comes last.
    return sorted(ended, key=lambda one: one.code == "DECLFILENAME")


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


def package_hint(reason: Reason, text: str) -> str | None:
    """Icarus has no other words for a package that a file before this one has, too, and the line
    that it names is right."""
    lines = _code(text)[:reason.line or 0]
    named = re.match(r"\s*package\s+(?:(?:automatic|static)\s+)?(\w+)\s*;", lines[-1] if lines
                     else "")
    return (f"Does another file of the list have a package {named[1]}, too? Then nothing is wrong "
            "in this line. Take one of the two files out of the list in Project settings, RTL "
            "inputs, or give one of the two packages another name."
            ) if named and re.search(r"syntax error\.?$", reason.message) else None


def with_syntax_hint(root: Path, reason: Reason | None) -> Reason | None:
    """A syntax error with the hint on a taken word, or on an operator or a ``;`` that is missing,
    from its file as it is now. So only for a run that has just read it."""
    if reason is None or reason.hint or not reason.file:
        return reason
    try:
        text = (root / reason.file).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return reason
    return replace(reason, hint=reserved_hint(reason, text)
                   or missing_operator(reason.message, text, reason.line, reason.column,
                                       LANGUAGE_WORDS) or semicolon_hint(reason, text)
                   or package_hint(reason, text)
                   or (SYNTAX_HINT if "syntax error" in reason.message else None))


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
    words = tool_words.plain(first)
    return Reason(_short(place + (words.message if words else first["message"])),
                  hint=words.hint if words else None)


# ---- a chip build: LibreLane says only "exit code 2", the report of its last step says why ----

# Yosys, with the place or not ("rtl/a.v:4: ERROR: ..."), KLayout, OpenROAD, and Magic, Netgen and
# OpenSTA.
BUILD_ERROR = re.compile(
    r"^(?:(?P<path>(?:[A-Za-z]:)?[^:]+):(?P<line>\d{1,9}): )?ERROR: (?P<said>.+)$"
    r"|^\[ERROR(?: [A-Z]+-\d+)?\] (?P<coded>.+)$|^Error(?: \d+)?: (?P<plain>.+)$")
# Says only which script stopped; the reason stands in a line before.
BUILD_ENDINGS = re.compile(r"Error: \S+\.tcl, \d+ [A-Z]+-\d+\s*$"
                           r"|ERROR: TCL (?:interpreter|command) returned an error")
LINT_PLACE = re.compile(r"^(%Error(?:-[A-Z0-9_]+)?: )(.+?)(:\d{1,9}:)")
PLACE_INSIDE = re.compile(r"(?P<path>[^\s:$`'\"]+\.s?vh?):(?P<line>\d{1,9})\b")
SDC_PLACE = re.compile(r"(?P<path>[^\s/]+\.sdc) line (?P<line>\d+), ")   # OpenSTA
DEPENDENCIES = "Add it in Project settings, RTL inputs, dependencies."
MORE_ROOM = "Give the chip more area."
# What the tools say most often, in plain words. Every other sentence stays as the tool wrote it.
KNOWN_BUILD_ERRORS = tuple((re.compile(pattern), said, hint) for pattern, said, hint in (
    (r"Can ?(?:'t|not) open (?:input )?file [`'\"]?(?P<name>[^`'\"]+?)[`'\"]? for \\?\$readmem",
     "The data file {name} was not found.", DEPENDENCIES),
    (r"Module [`'](?P<name>[^`']+)[`'] referenced in module [`'](?P<user>[^`']+)[`'] in cell "
     r"[`'](?P<cell>[^`']+)[`'] is not part of the design",
     "The module {name} is used in {user}, but no file that the project uses holds it.",
     "Correct the name, or add its file in Project settings, RTL inputs, Circuit files."),
    (r"Module [`'](?P<name>[^`']+)[`'] referenced in module [`'](?P<user>[^`']+)[`'] in cell "
     r"[`'](?P<cell>[^`']+)[`'] does not have a port named [`'](?P<port>[^`']+)[`']",
     "The module {name} has no port {port}, but {user} connects one in {cell}.",
     "Compare the names of the ports with the module."),
    (r"Re-definition of module [`'](?:\$abstract)?\\*(?P<name>[^`'\s]+)[`']",
     "The module {name} stands in two files. The chip build stops at this.",
     "Take one of the two files out of the list in Project settings, RTL inputs, Circuit files. "
     "The file itself stays in the project."),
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
    (r"-core_area '[^']*' is not a positive float",
     "The chip is too small: its edge leaves no room for gates.", MORE_ROOM),
    # set_driving_cell, for example after the process was changed
    (r"\.sdc line \d+, '(?P<name>[A-Za-z]\w*)' not found",
     "The timing file names the gate {name}, and the process of this chip has no such gate.",
     "Search for Create timing constraints (SDC) from ports: it writes a new file for this "
     "process."),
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
        if not file and (place := SDC_PLACE.match(said)):   # it leaves the folder out
            same = [name for name in names if name.rpartition("/")[2] == place["path"]]
            file, line = same[0] if len(same) == 1 else None, place["line"]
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
