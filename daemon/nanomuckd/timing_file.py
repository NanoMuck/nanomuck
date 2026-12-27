"""What stands in the timing file (SDC) of a project: the clock, and which usual limits it sets.

A project's timing file takes the place of the chip tools' own one. Its ``create_clock`` line then
counts for the layout and for every timing check. The period of the settings counts only where the
gates are made (LibreLane gives CLOCK_PERIOD to Yosys/ABC and to its own timing file, to nothing
else). So the period stands in two places, and ``inspect`` tells how to change both at once: the old
line, the new line and the whole new text. It changes one plain number and nothing else. A line that
is worked out, or a file with several clocks, is left to the person: ``why`` says so.

``limits`` lists what the tools' own file would have set. It is for information: a missing limit is
no mistake by itself, and adding one makes no chip faster.
"""

from __future__ import annotations

import math
import re
from pathlib import Path
from typing import Any, NamedTuple

from nanomuckd.constraints import CHIP_PIN_ENDING, MORE_TCL, port_names, usual_limits
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService

MAX_BYTES = 200_000
# A comment ends with its line, unless the line ends with a backslash.
COMMENT = re.compile(r"(^|;)([ \t]*#(?:\\\r?\n|\\[^\r\n]|[^\\\r\n])*)", re.MULTILINE)
CLOCK = re.compile(r"(?:^|(?<=[;{\[]))[ \t]*(create_clock)\b", re.MULTILINE)
GENERATED = re.compile(r"(?:^|(?<=[;{\[]))[ \t]*create_generated_clock\b", re.MULTILINE)
UNITS = re.compile(r"(?:^|(?<=[;{\[]))[ \t]*set_(?:cmd_)?units\b", re.MULTILINE)
ELSEWHERE = re.compile(r"(?:^|(?<=[;{\[]))[ \t]*source\b", re.MULTILINE)   # another file
PERIOD = re.compile(r"""-period\s+[{"]?((?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?)[}"]?"""
                    r"""(?=[\s;\]}]|$)""")
NAMED = re.compile(r"""-name\s+[{"]?([^\s{}"\];]+)""")
PORTS = re.compile(r"""\bget_ports\s+(?:-\w+\s+)*[{"]?\s*([^\s{}"\];]+)""")
LAST = re.compile(r"""\s[{"]?([^\s{}"\];]+)[}"]?\s*$""")   # create_clock -period 10 clk
RATE = re.compile(r"(?<![\w.])(\d+(?:\.\d+)?)[ \t]*(GHz|MHz|kHz|ns|ps)(?!\w)", re.I)
IN_NS = {"ghz": lambda rate: 1 / rate, "mhz": lambda rate: 1000 / rate,
         "khz": lambda rate: 1e6 / rate, "ns": float, "ps": lambda time: time / 1000}
OUTSIDE = re.compile(r"^[ \t]*set_(?:in|out)put_delay\b(?![^\n]*CLOCK_PERIOD)", re.MULTILINE)
# The comments that NanoMuck itself writes above the line: another period would make them wrong.
OWN_COMMENT = re.compile(
    r"# (?:Clock: (?P<speed>[^#\r\n]{1,40}?) on "
    r"|The clock: one edge every (?P<ns>[\d.eE+-]+) ns(?:, which is (?P<same>[^#\r\n]{1,40}?))?"
    r"\.(?!\d))")
LIMITS = {
    "transition": ("how slow an edge may be", r"set_max_transition"),
    "capacitance": ("how much one output may charge", r"set_max_capacitance"),
    "fanout": ("how many inputs one output may drive", r"set_max_fanout"),
    "derate": ("the safety margin on every delay", r"set_timing_derate"),
    "driver": ("what drives the inputs", r"(?:set_driving_cell|set_input_transition|set_drive)"),
    "load": ("what the outputs drive", r"set_load"),
}


class ClockLine(NamedTuple):
    """One ``create_clock`` command."""

    line: int
    text: str                        # in one line
    start: int
    end: int
    period: float | None             # None: worked out in the file
    number: tuple[int, int] | None   # where the period stands, when it is one plain number


def code_of(text: str) -> str:
    """The text without its comments, every other character in its place."""
    return COMMENT.sub(lambda found: found[1] + re.sub(r"[^\r\n]", " ", found[2]), text)


def command_end(code: str, at: int) -> int:
    depth = 0
    while at < len(code):
        letter = code[at]
        if letter == "\\":
            at += 3 if code[at + 1:at + 3] == "\r\n" else 2
            continue
        if letter in "[{":
            depth += 1
        elif letter in "]}":
            depth -= 1
        if depth < 0 or not depth and letter in ";\n":
            break
        at += 1
    return min(at, len(code))


def one_line(text: str) -> str:
    return re.sub(r"\s*\\\r?\n\s*", " ", text).strip()


def _lines(text: str, pattern: re.Pattern[str]) -> list[int]:
    return [text.count("\n", 0, found.end()) + 1 for found in pattern.finditer(text)]


def clock_lines(text: str) -> list[ClockLine]:
    code, found = code_of(text), []
    for match in CLOCK.finditer(code):
        start = match.start(1)
        end = command_end(code, start)
        periods = list(PERIOD.finditer(code, start, end))
        plain = periods[0] if len(periods) == code.count("-period", start, end) == 1 else None
        found.append(ClockLine(text.count("\n", 0, start) + 1, one_line(text[start:end]), start,
                               end, float(plain[1]) if plain else None,
                               plain.span(1) if plain else None))
    return found


def _names(clock: ClockLine, port: str) -> bool:
    return bool(re.search(rf"(?<![\w.]){re.escape(port)}(?![\w.])", clock.text))


def name_of(clock: ClockLine, port: str | None) -> str | None:
    """What the timing tools call this clock: its name, else its first port. ``port``: what stands
    for CLOCK_PORT. None: the file works it out."""
    found = NAMED.search(clock.text) or PORTS.search(clock.text) or LAST.search(clock.text)
    name = port if found and "CLOCK_PORT" in found[1] else found[1] if found else None
    return name if name and "$" not in name and "[" not in name else None


def the_clock(text: str, port: str | None) -> ClockLine | None:
    """The clock of the chip: the line that names its port, else the first one."""
    clocks = clock_lines(text)
    return next(iter([*(one for one in clocks if port and _names(one, port)), *clocks]), None)


def follows_settings(clock: ClockLine) -> bool:
    """LibreLane puts the number of the settings into CLOCK_PERIOD."""
    return clock.period is None and "CLOCK_PERIOD" in clock.text


def _and(numbers: list[int]) -> str:
    said = [str(number) for number in dict.fromkeys(numbers)]
    return said[0] if len(said) == 1 else f"{', '.join(said[:-1])} and {said[-1]}"


def why_not(text: str) -> str | None:
    """Why the period in this file is no plain number that one press may change."""
    code, clocks = code_of(text), clock_lines(text)
    if not clocks:
        return "No clock was found in it."
    if len(clocks) > 1:
        lines = [one.line for one in clocks]
        return (f"It has {len(clocks)} clocks, in line{'s' if len(set(lines)) > 1 else ''} "
                f"{_and(lines)}.")
    if lines := _lines(code, GENERATED):
        return f"It makes another clock from this one, in line {_and(lines)}."
    if lines := _lines(code, UNITS):
        return f"It sets its own units, in line {_and(lines)}."
    if MORE_TCL.search(code):
        return "It has a condition, a loop or another file in it."
    if clocks[0].number is None:
        return "The period there is not a plain number."
    if "-waveform" in code[clocks[0].start:clocks[0].end]:
        return "The line also says when the clock falls (-waveform), and that has to fit."
    return None


def _written(number: float) -> str:
    return f"{number:.10g}"


def _own_comment(text: str, clock: ClockLine, period: float) -> list[tuple[int, int, str]]:
    """The numbers in NanoMuck's own comment directly above the line, and the new ones."""
    from nanomuckd.timing_check import speed  # it needs this module itself

    above_end = text.rfind("\n", 0, clock.start)
    above = text.rfind("\n", 0, max(above_end, 0)) + 1
    found = OWN_COMMENT.match(text, above) if above_end > 0 else None
    edits = []
    for kind, number in (found.groupdict() if found else {}).items():
        if number is None:
            continue
        if kind != "ns":
            rate = RATE.fullmatch(number)
            if number != speed(clock.period) and not (rate and float(rate[1]) and math.isclose(
                    IN_NS[rate[2].lower()](float(rate[1])), clock.period, rel_tol=1e-3)):
                return []
            edits.append((*found.span(kind), speed(period)))
            continue
        try:
            if not math.isclose(float(number), clock.period, rel_tol=1e-3):
                return []   # it says something else already: the person's comment, not ours
        except ValueError:
            return []
        edits.append((*found.span(kind), _written(period)))
    return edits


def _old_words(text: str, clock: ClockLine, was: float) -> list[dict[str, Any]]:
    """Comments directly above the line of the clock, or behind it, that still name the period
    ``was``. They are a person's words and stay as they are: the window only says it."""
    lines, last = text.split("\n"), text.count("\n", 0, clock.end)
    first = clock.line - 1
    while first and lines[first - 1].lstrip().startswith("#"):
        first -= 1
    found = []
    for number in range(first, last + 1) if clock.period != was else ():
        said = lines[number].partition("#")[2]
        for rate in RATE.finditer(said):
            value = float(rate[1])
            if value and math.isclose(IN_NS[rate[2].lower()](value), was, rel_tol=1e-3):
                found.append({"line": number + 1, "said": rate[0]})
                break
    return found


def change(text: str, period: float) -> dict[str, Any] | None:
    """The text with another period, and each changed line as it is and as it will be. ``comments``:
    where the person's own words still name the old one. None: this file is left to the person
    (``why_not``)."""
    if why_not(text) or not (math.isfinite(period) and period > 0):
        return None
    clock = clock_lines(text)[0]
    comment = _own_comment(text, clock, period)
    after, moved, rows = text, 0, []
    for start, end, new in [*comment, (*clock.number, _written(period))]:
        after = after[:start + moved] + new + after[end + moved:]
        moved += len(new) - (end - start)
    if comment:
        line = text.count("\n", 0, comment[0][0])
        rows.append({"now": text.split("\n")[line].strip(), "new": after.split("\n")[line].strip()})
    made = clock_lines(after)
    if len(made) != 1 or made[0].period != float(_written(period)):
        return None   # never write a text that does not say what was asked for
    return {"line": clock.line, "text": after,
            "rows": [{"now": clock.text, "new": made[0].text}, *rows],
            "comments": _old_words(after, made[0], clock.period),
            "outside": bool(OUTSIDE.search(code_of(text)))}


# ------------------------------------------------------------------------------- the project


def counts(descriptor: dict[str, Any], text: str) -> bool:
    """Whether a chip build reads the project's timing file (adapters/librelane.py, orfs.py)."""
    from nanomuckd.targets import wafer_space

    asic, chip = descriptor.get("asic") or {}, descriptor.get("chip")
    if asic.get("flow") == "orfs" or wafer_space.target_of(descriptor):
        return False   # these bring a timing file of their own
    if not chip:
        return True
    names = port_names(text)   # a file for the ports of the inner design is left out
    pins = {f"{pin.get('name')}{CHIP_PIN_ENDING}" for pin in chip.get("pins") or []}
    return names is None or names <= pins


def read(project: ProjectInfo) -> str | None:
    """The text of the timing file. None: the project names none, or it cannot be read."""
    return read_inside(project.root, (project.descriptor.get("asic") or {}).get("sdc"))


def read_inside(folder: str, name: str | None) -> str | None:
    """A file of the project, never one outside its folder."""
    if not name:
        return None
    try:
        root = Path(folder).resolve()
        path = (root / name).resolve()
        if root not in path.parents or path.stat().st_size > MAX_BYTES:
            return None
        return path.read_text(encoding="utf-8", errors="replace")
    except (OSError, ValueError):
        return None


def follows(project: ProjectInfo) -> bool | None:
    """Whether another period in the settings gives the layout another clock. None: not known."""
    asic = project.descriptor.get("asic") or {}
    text = read(project)
    if text is None:
        return None if asic.get("sdc") else True
    if not counts(project.descriptor, text):
        return True
    code, clock = code_of(text), the_clock(text, (asic.get("clock") or {}).get("port"))
    if clock and follows_settings(clock):
        return True
    return None if "CLOCK_PERIOD" in code or ELSEWHERE.search(code) else False


HOW_TO_FOLLOW = "write -period $::env(CLOCK_PERIOD) there: then the file takes the settings"


def fixed_words(project: ProjectInfo) -> str:
    """Why builds that differ only in the period of the settings would be the same chip."""
    source = clock_source(project) or {}
    file = (project.descriptor.get("asic") or {}).get("sdc")
    if source.get("line") is None:
        return (f"The timing file {file} sets no clock, so every build would get the same layout. "
                f"Add a line with create_clock and {HOW_TO_FOLLOW}.")
    number = f" ({source['periodNs']:g} ns)" if source.get("periodNs") else ""
    return (f"The timing file {file} sets the clock itself, in line {source['line']}{number}. "
            f"Every build would get the same clock. To compare several, {HOW_TO_FOLLOW}.")


def unsure(text: str) -> bool:
    """Whether the numbers behind ``-period`` may mean something else than they seem to: the file
    has conditions, loops or another file in it, or it counts in a unit of its own."""
    code = code_of(text)
    return bool(MORE_TCL.search(code) or UNITS.search(code))


def clock_source(project: ProjectInfo, text: str | None = None) -> dict[str, Any] | None:
    """The clock period that the next build takes for the layout and its timing, and where it is
    written. The period is None when the file works it out or is ``unsure``, and the line too when
    the file has no clock. ``clocks``: how many it has, when there are several; the one here is
    that of the port in the settings. ``text``: the timing file as it stands in the editor."""
    asic = project.descriptor.get("asic") or {}
    if not asic:
        return None
    clock, file = asic.get("clock") or {}, asic.get("sdc")
    settings = {"periodNs": clock.get("periodNs"), "source": "settings", "file": None,
                "line": None}
    text = read(project) if text is None else text
    if not file or not counts(project.descriptor, text or ""):
        return settings
    found = the_clock(text or "", clock.get("port"))   # a file that cannot be read shows no clock
    if found is None:
        return {"periodNs": None, "source": "sdc", "file": file, "line": None}
    if follows_settings(found):
        return settings
    several = len(clock_lines(text or ""))
    return {"periodNs": None if unsure(text or "") else found.period, "source": "sdc",
            "file": file, "line": found.line} | ({"clocks": several} if several > 1 else {})


def how_many(project: ProjectInfo) -> int:
    """How many clocks the timing file makes that a build of the project takes."""
    text = read(project)
    return len(clock_lines(text)) if text and counts(project.descriptor, text) else 0


def clocks_of(project: ProjectInfo, text: str | None = None) -> list[dict[str, Any]]:
    """Every clock of the timing file that a build of the project takes, as ``clock_source`` says
    the one of the settings, each with its ``name``. A name that no single line stands for is left
    out. Empty when only the settings have a clock. ``text``: the file as a run took it."""
    asic = project.descriptor.get("asic") or {}
    text = read(project) if text is None else text
    if not asic.get("sdc") or text is None or not counts(project.descriptor, text):
        return []
    clock, found = asic.get("clock") or {}, []
    for one in clock_lines(text):
        mine = follows_settings(one)
        found.append({"name": name_of(one, clock.get("port")), "line": None if mine else one.line,
                      "periodNs": clock.get("periodNs") if mine else
                      None if unsure(text) else one.period,
                      "source": "settings" if mine else "sdc",
                      "file": None if mine else asic["sdc"]})
    names = [one["name"] for one in found]
    return [one for one in found if one["name"] and names.count(one["name"]) == 1]


def _period(project: ProjectInfo) -> float | None:
    period = ((project.descriptor.get("asic") or {}).get("clock") or {}).get("periodNs")
    return float(period) if isinstance(period, int | float) and period > 0 else None


def two_clocks(project: ProjectInfo, text: str | None = None) -> dict[str, Any] | None:
    """The two periods when the settings and the timing file name different ones. None as well when
    it is not sure what the file means: nothing is said about a period that nobody knows."""
    text = read(project) if text is None else text
    source, settings = clock_source(project, text), _period(project)
    if (not source or source["source"] != "sdc" or not source["periodNs"] or not settings
            or math.isclose(source["periodNs"], settings, rel_tol=1e-9)):
        return None
    clocks = clock_lines(text or "")
    port = str(((project.descriptor.get("asic") or {}).get("clock") or {}).get("port") or "")
    named = [one for one in clocks if port and _names(one, port)]
    if len(clocks) > 1 and len(named) != 1:
        return None
    return {"settingsNs": settings, "fileNs": source["periodNs"], "file": source["file"],
            "line": source["line"]}


WHICH = "The layout and the timing checks take the file. Only making the gates takes the settings."


def said(two: dict[str, Any]) -> str:
    return (f"The clock stands in two places: the settings say {two['settingsNs']:g} ns, "
            f"{two['file']}, line {two['line']}, says {two['fileNs']:g} ns.")


def open_point(project: ProjectInfo) -> dict[str, Any] | None:
    """The same for Problems. It stops no build: a person can want a faster clock for the gates."""
    two = two_clocks(project)
    return two and {"severity": "warning", "message": said(two), "file": two["file"],
                    "line": two["line"], "action": "open.file", "hint": WHICH, "clocks": True}


def limits(project: ProjectInfo, text: str) -> list[dict[str, Any]]:
    """What the tools' own timing file sets for this process, and whether this file sets it too.
    ``has`` is None when the file has more commands than its plain lines."""
    asic, code = project.descriptor.get("asic") or {}, code_of(text)
    usual, more = usual_limits(asic.get("pdk"), asic.get("scl")), bool(MORE_TCL.search(code))
    return [{"id": name, "words": words, "usual": usual[name],
             "has": bool(re.search(rf"(?:^|[;{{\[])\s*{command}\b", code, re.MULTILINE))
             or (None if more else False)}
            for name, (words, command) in LIMITS.items() if name in usual]


def inspect(project: ProjectInfo, projects: ProjectService, text: str | None = None,
            period: float | None = None) -> dict[str, Any]:
    """For the window: which clock counts, what changes when the period becomes ``period``, and the
    usual limits. ``text``: the timing file as it stands in the editor. Reads only."""
    asic = project.descriptor.get("asic") or {}
    file = asic.get("sdc")
    if text is None and file:
        try:
            text = projects.read_file(project.root, file)   # as the editor gets it
        except (ProjectError, OSError):
            text = None
    used = bool(file) and text is not None and counts(project.descriptor, text)
    clock = clock_source(project, text) if used else clock_source(project)
    two = two_clocks(project, text) if used else None
    answer: dict[str, Any] = {
        "file": file, "used": used, "clock": clock, "settingsNs": _period(project), "two": two,
        "which": WHICH, "change": None, "why": None, "lineText": None,
        "limits": limits(project, text) if used and text is not None else []}
    if not used or text is None or not clock or clock["source"] != "sdc":
        return answer
    found = the_clock(text, (asic.get("clock") or {}).get("port"))
    answer |= {"why": why_not(text), "lineText": found and found.text}
    if period is not None:
        answer["change"] = change(text, period)
    return answer
