"""Whether the logic fits into one clock period, before the layout is made and after a build.

Before: a build up to the step ``STEP`` makes the gates and times them, and then stops. This needs
seconds for a small design and minutes for a large one. Its answer is an estimate and never a chip,
so it has a line of its own and counts nowhere as a build (``part_run``).

After: a build is accepted when the cases that its settings name are met, mostly the typical one.
``slow_corner`` tells of a case that misses the clock all the same, with the numbers for the choice.
"""

from __future__ import annotations

import json
import math
import re
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from nanomuckd import slow_path, timing_file
from nanomuckd.build_evidence import constraint_gaps, judge_corners, timed_slack
from nanomuckd.constraints import GET_PORTS, port_names
from nanomuckd.freshness import settings_digest
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.run_names import TIMING_NAME, TIMING_STEP
from nanomuckd.targets import wafer_space

STEP, KIND, LABEL = TIMING_STEP, "timing_check", TIMING_NAME
MAX_BYTES = 8_000_000
SETTINGS_CHANGED = "settings changed since"   # as freshness.staleness says it
_NAME = re.compile(r"(?:min|nom|max)_(ss|tt|ff|slow|typ|fast)_", re.I)
_SPEED = {"ss": "slow", "tt": "typical", "typ": "typical", "ff": "fast"}
_PIN_TIME = re.compile(r"(?:^|(?<=[;{\[]))[ \t]*(set_(?:in|out)put_delay)\b", re.M)
_FROM_CLOCK = re.compile(r"""-clock\s+(?:\[\s*get_clocks\s+)?[{"]?\s*([^\s{}"\];]+)""")


def part_run(job: dict[str, Any]) -> bool:
    """Whether this is a build up to one step. It gets the stage "partial" only at its good end, so
    one that runs, failed or was stopped is known by what was asked for."""
    return job.get("stage") == "partial" or bool((job.get("runOptions") or {}).get("toStep"))


def _read(path: Path) -> dict[str, Any]:
    try:
        found = (json.loads(path.read_text(encoding="utf-8"))
                 if path.stat().st_size <= MAX_BYTES else None)
    except (OSError, ValueError, RecursionError):
        found = None
    return found if isinstance(found, dict) else {}


def steps_of(root: str | Path, job: dict[str, Any]) -> Path:
    """Where LibreLane's steps of a saved build lie."""
    name = str(job["id"])
    return Path(root) / ".wafersmith" / "runs" / name / "design" / "runs" / name


def corner_slacks(metrics: dict[str, Any]) -> dict[str, dict[str, float]]:
    """The worst setup and hold slack of every corner."""
    slacks: dict[str, dict[str, float]] = {"setup": {}, "hold": {}}
    for kind, found in slacks.items():
        prefix = f"timing__{kind}__ws__corner:"
        for key, value in metrics.items():
            if key.startswith(prefix) and (slack := timed_slack(value)) is not None:
                found[key[len(prefix):]] = slack
    return slacks


def final_metrics(root: str | Path, job: dict[str, Any]) -> dict[str, Any]:
    return _read(steps_of(root, job) / "final" / "metrics.json")


def corner_words(name: str) -> str:
    """"max_ss_100C_1v60" is "hot and slow, 100 °C, 1.6 V" (runName.ts has the same words)."""
    speed = _NAME.match(name)
    heat = re.search(r"_([nm]?)(\d+)C(?=_|$)", name, re.I)
    volts = re.search(r"_(\d+)[vp](\d+)V?(?=_|$)", name, re.I)
    if not (speed and heat and volts):
        return name
    degrees = int(heat[2]) * (-1 if heat[1] else 1)
    warmth = "hot and " if degrees >= 85 else "cold and " if degrees <= 0 else ""
    said = speed[1].lower()
    return (f"{warmth}{_SPEED.get(said, said)}, {degrees} °C, "
            f"{float(f'{volts[1]}.{volts[2]}'):g} V")


def clock_of(project: ProjectInfo) -> dict[str, Any] | None:
    """The clock period that the next build takes, and where it is written (timing_file.py). A
    project with a timing file has its clock there: the settings alone would not change it."""
    return timing_file.clock_source(project)


def _built_with(root: str | Path, job: dict[str, Any], name: str | None = None) -> float | None:
    """The clock period that a recorded run was made with, from its own copy of the inputs.
    ``name``: of the clock that the tools call like this. Without it a file with several clocks
    has no answer, because the slowest path can belong to any of them."""
    from nanomuckd.run_evidence import _clock  # it imports the guide

    found = _clock(SimpleNamespace(id=str(job["id"]), projectRoot=str(root)), Path(root)) or {}
    config = _read(steps_of(root, job).parents[1] / "config.json")
    written, line = found.get("periodNs"), found.get("text") or ""
    if found.get("source") == "sdc":
        text = timing_file.read_inside(str(root), found["file"])
        if (text is None or timing_file.unsure(text)
                or timing_file.GENERATED.search(timing_file.code_of(text))):
            return None
        clocks = [one for one in timing_file.clock_lines(text)
                  if name is None or timing_file.name_of(one, config.get("CLOCK_PORT")) == name]
        if len(clocks) != 1:
            return None
        if name is not None:
            written, line = clocks[0].period, clocks[0].text
    if written or "CLOCK_PERIOD" not in line:
        return written
    period = config.get("CLOCK_PERIOD")
    return float(period) if isinstance(period, int | float) and period > 0 else None


def speed(period: float, down: bool = False) -> str:
    """The clock period as a frequency that a person reads: "77.5 MHz", "1.25 GHz". No chip here
    comes near 0.1 ns, so such a wish gets no number. ``down``: three digits, and not too fast."""
    if period < 0.1:
        return "far too fast for any chip here"
    rate = 1000 / period
    if down:
        unit = 10.0 ** (math.floor(math.log10(rate)) - 2)
        rate = math.floor(round(rate / unit, 6)) * unit
    rate = float(f"{rate:.4g}")   # before the unit is chosen: 999.96 MHz is 1 GHz
    if rate < 0.01:
        return f"{rate * 1000:.4g} kHz"
    return f"{rate / 1000:.4g} GHz" if rate >= 1000 else f"{rate:.4g} MHz"


def _step_up(period: float, slack: float) -> float:
    """The period that the slowest path of this layout needs, rounded up to a number that a person
    writes. The next build can need more: a real chip at 10 ns that needed 12.9 was still 2 ns late
    when it was built with 13, because the tools work less hard with a slower clock."""
    digits = 1 if period >= 2 else 2
    return math.ceil(round((period - slack) * 10**digits, 6)) / 10**digits


def slow_corner(project: ProjectInfo, build: dict[str, Any]) -> dict[str, Any] | None:
    """What a finished build says about a case in which the chip is slower than its clock, and the
    numbers for the choice. None when every timed case keeps the clock."""
    slacks = corner_slacks(final_metrics(project.root, build))["setup"]
    if not slacks:
        return None
    corner, slack = min(slacks.items(), key=lambda item: item[1])
    if slack >= 0:
        return None
    period = _built_with(project.root, build)
    needs = _step_up(period, slack) if period else None
    strategy = _read(steps_of(project.root, build) / "resolved.json").get("SYNTH_STRATEGY")
    return {"corner": corner, "words": corner_words(corner), "slackNs": round(slack, 3),
            "late": sum(one < 0 for one in slacks.values()), "cases": len(slacks),
            "periodNs": period, "needsNs": needs,
            "needsMHz": needs and (math.floor(1000 / needs) or math.floor(1e6 / needs) / 1000),
            "strategy": strategy if isinstance(strategy, str) else None,
            # The build for wafer.space takes no such setting (wafer_space.flow_config).
            **({"fasterGates": False} if wafer_space.target_of(project.descriptor) else {}),
            "clock": clock_of(project)}


def late(slack: float) -> str:
    """How much too long the slowest path is, or how much time it has to spare; never "0.0 ns"."""
    much = abs(slack)
    return f"{much:.1f} ns" if much >= 0.1 else f"{much:.2g} ns"


def slow_said(slow: dict[str, Any]) -> str:
    at = f" at {slow['periodNs']:g} ns" if slow["periodNs"] else ""
    where = (f"in {slow['late']} of {slow['cases']} cases. The worst" if slow["late"] > 1 else
             f"in one of {slow['cases']} cases" if slow["cases"] > 1 else "in the only case")
    return (f"The chip is too slow{at} {where}: {slow['words']}. Its slowest path takes "
            f"{late(slow['slackNs'])} too long.")


def _clock_place(clock: dict[str, Any]) -> str:
    return ("Project settings, Digital ASIC build" if clock.get("source") != "sdc" else
            f"{clock['file']}, line {clock['line']}" if clock["line"] else clock["file"])


def slow_choices(slow: dict[str, Any]) -> str:
    """The ways out, with the numbers and places of this project."""
    clock = slow["clock"] or {}
    where = _clock_place(clock)
    longer = (f"a longer clock period, at least about {slow['needsNs']:g} ns "
              f"({speed(slow['needsNs'], down=True)}), in {where}. The new build can need more, "
              "because with more time the tools work less hard" if slow["needsNs"] else
              f"a longer period for the clock of the slowest path ({clock['file']} has "
              f"{clock['clocks']} clocks)" if clock.get("clocks") else
              f"a longer clock period, in {where}")
    had = f"; this build had SYNTH_STRATEGY {slow['strategy']}" if slow["strategy"] else ""
    ways = [longer, *(["another way to make the gates (SYNTH_STRATEGY in the build settings"
                       f"{had})"] if slow.get("fasterGates", True) else []),
            "shorten the slowest path: Timing paths shows it"]
    listed = " ".join(f"{number}: {way}." for number, way in enumerate(ways, 1))
    return f"Choose one of {('two', 'three')[len(ways) - 2]}, then build again. {listed}"


def is_check(root: str | Path, job: dict[str, Any]) -> bool:
    """A build up to a step that was asked for the times before the layout, or that has them."""
    options = job.get("runOptions") or {}
    if (job.get("kind") != "asic_flow" or not part_run(job) or job.get("experiment")
            or options.get("block")):
        return False
    return options.get("toStep") == STEP or _state(root, job) is not None


def _state(root: str | Path, job: dict[str, Any]) -> Path | None:
    """The result of the timing step after routing when the run got that far, else of the one before
    the layout. A step writes this file when it ended."""
    folder = steps_of(root, job)
    try:
        return next((found for kind in ("post", "pre")
                     for found in folder.glob(f"*-openroad-sta{kind}pnr/state_out.json")), None)
    except OSError:
        return None


def _took(job: dict[str, Any]) -> str | None:
    """How long a timing check worked, without its time in line: about what the next one needs. A
    run that went on after it says nothing about that."""
    from nanomuckd.readiness import human_duration

    if (job.get("runOptions") or {}).get("toStep") != STEP:
        return None
    try:
        began, ended = (datetime.fromisoformat(str(job[key]).replace("Z", "+00:00"))
                        for key in ("startedAt", "completedAt"))
        seconds = (ended - began).total_seconds()
    except (KeyError, ValueError, TypeError):
        return None
    return human_duration(seconds) if seconds >= 1 else None


def same_but_size(project: ProjectInfo, job: dict[str, Any]) -> bool:
    """No setting of this run is another one by now, except for the size of the chip."""
    die = _read(steps_of(project.root, job).parents[1] / "config.json").get("DIE_AREA")
    asic = {key: value for key, value in (project.descriptor.get("asic") or {}).items()
            if key != "dieArea"} | ({"dieArea": die} if die else {})
    return job.get("settingsDigest") == settings_digest(
        {**project.descriptor, "asic": asic}, "asic_flow")


def out_of_date(project: ProjectInfo, job: dict[str, Any], stale: str | None) -> str | None:
    """Why a timing check says nothing about the project of now, for every place that shows one.
    ``stale``: what freshness.staleness said. The gates and their times before the layout do not
    depend on the size of the chip. All that a run into the layout makes there does: the places of
    the gates, the wires and the times with them. So can the end of a failed run."""
    before = (job.get("runOptions") or {}).get("toStep") == STEP
    if (before and stale == SETTINGS_CHANGED and job.get("status") == "succeeded"
            and same_but_size(project, job)):
        return None
    return stale


def _size(project: ProjectInfo) -> dict[str, Any] | None:
    """Whether the gates of the design fit the size of the settings, before a build finds it out."""
    from nanomuckd import gate_room  # it needs this module itself

    said = gate_room.advice(project, lambda: ProjectService().input_fingerprint(project))
    return said and {"text": f"{said['message']} {said['hint']}", "small": said["small"]}


def result(project: ProjectInfo, job: dict[str, Any] | None, stale: str | None) -> dict[str, Any]:
    """The line "Timing before layout" of the Journey. Never "passed" but "finished": it timed gates
    without wires, and only a build says how fast the chip is. ``routed``: the run went on until the
    wires were there, and these are the times with them. ``path``, ``size`` and ``took`` are for
    the card of the check: the slowest path in words, the room on the chip, and the time it took."""
    base: dict[str, Any] = {"kind": KIND, "label": LABEL}
    if job is None:
        return {**base, "state": "not_run",
                "detail": "Not run yet. It needs much less time than a chip build."}
    base |= {"job": job["id"], "status": job.get("status"), "createdAt": job.get("createdAt"),
             "completedAt": job.get("completedAt")}
    if job.get("status") in {"queued", "running"}:
        return {**base, "state": "running", "detail": f"{LABEL} is being checked."}
    if job.get("status") != "succeeded":
        state, detail = "failed", job.get("error") or f"{LABEL} failed."
    else:
        state, detail, more = _estimate(project, job)
        # The values of its parameters, with which this run made the gates.
        detail = " ".join([detail, *(one["text"] for one in job.get("remarks") or []
                                     if one.get("id") == "with")])
        base |= more | ({"took": took} if (took := _took(job)) else {})
        stale = out_of_date(project, job, stale)
        if stale:
            base.pop("path", None)
        elif size := _size(project):
            base["size"] = size
            if size["small"] and (path := base.get("path")):   # one next step, not two
                path["next"] = path["next"].replace(
                    "build the chip.", "correct the size of the chip, then build it.")
    # A line to copy ends the text, so that nobody has to look for its end.
    line = f" {copy}" if (copy := base.pop("copy", "")) else ""
    if stale:
        said = detail if detail.endswith((".", "!", "?")) else f"{detail}."
        return {**base, "state": "stale", "underlying": state, "staleReason": stale,
                "detail": f"{said} Out of date: {stale}.{line}"}
    return {**base, "state": state, "detail": detail + line}


# OpenSTA's words (check_setup) and what they are for a beginner, for one and for more.
_GAPS = (("unclocked", "register has no clock", "registers have no clock"),
         ("multiple clocks", "register has more than one clock",
          "registers have more than one clock"),
         ("unconstrained", "path end has no time limit", "path ends have no time limit"),
         ("set_input_delay", "input has no arrival time", "inputs have no arrival time"),
         ("generated clock", "derived clock has no source", "derived clocks have no source"))


def _misfit(project: ProjectInfo) -> dict[str, Any] | None:
    """A timing file that was made for another design is not worth a line more."""
    from nanomuckd.port_timing import misfit  # it needs the adapters, too

    try:
        return misfit(project, ProjectService())
    except (ProjectError, OSError, ValueError):
        return None


def _unnamed_clocks(project: ProjectInfo) -> list[str]:
    """The inputs that clock registers and that no line of the timing file makes a clock. Empty
    when they are not known: a file that works its names out, or a chip whose pads have others."""
    from nanomuckd.design_hierarchy import index_project
    from nanomuckd.port_timing import clock_inputs

    descriptor, text = project.descriptor, timing_file.read(project)
    port = ((descriptor.get("asic") or {}).get("clock") or {}).get("port")
    if "chip" in descriptor or (descriptor.get("asic") or {}).get("sdc") and text is None:
        return []
    lines = [one.text.replace("$::env(CLOCK_PORT)", str(port))
             for one in timing_file.clock_lines(text or "")]
    if text and (timing_file.unsure(text) or any("$" in line for line in lines)):
        return []
    try:
        clocks = clock_inputs(project, index_project(project, ProjectService(), "synthesis")[0])
    except (ProjectError, OSError, ValueError):
        return []
    # Without a file of the project LibreLane writes the line for the clock of the settings.
    return [name for name in clocks if (text is not None or name != port) and not any(
        re.search(rf"(?<![\w.]){re.escape(name)}(?![\w.])", line) for line in lines)]


def _clock_lines_to_add(project: ProjectInfo, names: list[str], sdc: str | None) -> str:
    """A new timing file has a line for each of them behind a #, because nobody else knows the
    period (constraints._clock_lines). In another one the line is still to be written."""
    many = len(names) > 1
    if not sdc:
        return ("Search for Create timing constraints (SDC) from ports. The file that it writes "
                f"has a line for {' and '.join(names[:3])}: write the period there and take the # "
                "away.")
    text = timing_file.read(project) or ""
    if all(re.search(rf"^[ \t]*#.*create_clock[^\n]*\b{re.escape(name)}\b", text, re.M)
           for name in names):
        return (f"{sdc} has the line{'s' * many} for it already, behind a #. Write the period "
                "there and take the # away.")
    clock = (project.descriptor.get("asic") or {}).get("clock") or {}
    period = (clock_of(project) or {}).get("periodNs") or clock.get("periodNs") or 10
    # Several are one line, too: a part of it would be copied without the rest.
    line = "; ".join(f"create_clock -name {name} -period {period:g} [get_ports {{{name}}}]"
                     for name in names[:3])
    others = ", and the same for the other clocks" if len(names) > 3 else ""
    return f"Add this line to {sdc}, with the right period{'s' * many}{others}: {line}"


def _gaps(project: ProjectInfo, step: Path) -> tuple[str, str, str, bool]:
    """What the timing step left without a time: OpenSTA reports no slack for it, so a good worst
    case says nothing about it. In short (empty when there is nothing), in full, and what to do,
    which can end with a line to copy. The last one: whether something was found."""
    shuttle = wafer_space.target_of(project.descriptor) is not None

    def exempt(what: str, item: str) -> str | None:
        if what == "unconstrained endpoints" and item.startswith("bidir_PAD["):
            return "later"  # the finished netlist says whether such a pad ever drives
        return wafer_space.constraint_exemption(what, item)

    try:
        reports = sorted(step.glob("*/checks.rpt"))
        found, left, silent = constraint_gaps(reports, exempt if shuttle else None)
    except OSError:
        reports, found, left, silent = [], {}, {}, None
    if not reports or silent:
        unknown = "hether every register has a clock is not known"
        return (f"W{unknown}.", f"The tools left no report about it, so w{unknown}.",
                "Check the timing again.", False)
    if not found:
        return "", "The build looks at the two-way pads." if "later" in left else "", "", False
    said, shown = [], []
    for what, (count, items) in found.items():
        words = next((many if count > 1 else one for key, one, many in _GAPS if key in what), what)
        said.append(f"{count} {words}")
        shown.append(said[-1] + (f" ({', '.join(items[:3])})" if items else ""))
    sdc = (project.descriptor.get("asic") or {}).get("sdc")
    clocks = [] if shuttle or not any("unclocked" in what for what in found) else (
        _unnamed_clocks(project))
    if shuttle:
        advice = "The frame of the chip brings the timing file, and it has one clock."
    elif other := _misfit(project):
        advice, clocks = f"{other['message']} {other['hint']}", []
    elif clocks:
        advice = _clock_lines_to_add(project, clocks, sdc)
    elif any("unclocked" in what for what in found):
        advice = (f"Give every clock of the design its own create_clock line in {sdc}." if sdc else
                  "Search for Create timing constraints (SDC) from ports, and give every clock of "
                  "the design its own create_clock line in that file.")
    else:
        advice = f"The timing file is {sdc}." if sdc else (
            "The project has no timing file. Search for Create timing constraints (SDC) from "
            "ports: it writes one.")
    them = "it" if sum(count for count, _ in found.values()) == 1 else "them"
    told = f"{' and '.join(shown)}. Nothing checked {them}, and a build is not accepted like this."
    short = f"{said[0]}. A build will not pass."
    if clocks:
        who = f"{len(clocks)} clocks" if len(clocks) > 2 else " and ".join(clocks)
        lacks = f"{who} {'have' if len(clocks) > 1 else 'has'} no clock line"
        many = next(count for what, (count, _) in found.items() if "unclocked" in what)
        short = f"{lacks}: {many} register{'s are' if many > 1 else ' is'} not checked."
        told = f"{lacks}. {told}"
    return short, told, advice, True


def _slower(project: ProjectInfo, clocks: list[str]) -> str:
    """What to do with the clock of the slowest path, and where. ``clocks``: what the tools call
    it. Without several clocks in the timing file it is the one of the settings."""
    many = timing_file.how_many(project)
    if many < 2:
        return f"write a slower clock in {_clock_place(clock_of(project) or {})}, then check again."
    file = (project.descriptor.get("asic") or {}).get("sdc")
    if not clocks:
        return (f"make the clock of this path slower in {file}, then check again. The file has "
                f"{many} clocks.")
    mine = next((one for one in timing_file.clocks_of(project) if one["name"] == clocks[0]), None)
    return (f"make the clock {clocks[0]} slower in {_clock_place(mine) if mine else file}, then "
            "check again.")


def _is_or_has(word: str, pin: str) -> bool:
    """Whether a name in get_ports is this pin ("q", "sum[3]"), or a bus or a range with it."""
    (name, *bits), (bus, *numbers) = ([part.rstrip("]") for part in one.split("[")]
                                      for one in (word, pin))
    return name == bus and all(
        bit in ("*", number) or ":" in bit and number.isdigit()
        and int(number) in range(min(ends := [int(end) for end in bit.split(":")]), max(ends) + 1)
        for bit, number in zip(bits, numbers, strict=False))


def _pin_lines(project: ProjectInfo, kind: str, pin: str, clock: str) -> tuple[list[int], bool]:
    """The lines of the timing file that time this "input" or "output" from this clock, and whether
    they time nothing else. No lines: the file does not say it in plain words."""
    text, lines, alone = timing_file.read(project) or "", [], True
    code = timing_file.code_of(text)
    for found in _PIN_TIME.finditer("" if timing_file.unsure(text) else code):
        start = found.start(1)
        command = code[start:timing_file.command_end(code, start)]
        given, names = _FROM_CLOCK.search(command), {
            word for _, group in GET_PORTS.findall(command) if port_names(command)
            for word in group.strip('{}"').replace("\\", "").split()}
        if (found[1] == f"set_{kind}_delay"
                and (any(_is_or_has(name, pin) for name in names) or f"all_{kind}s" in command)
                and (given is None or "$" in given[1] or given[1] == clock)):
            lines.append(code.count("\n", 0, start) + 1)
            alone = alone and names == {pin}
    return lines, alone


def _pin_of_another_clock(project: ProjectInfo, pins: dict[str, str], clocks: list[str]) -> str:
    """The next step for a path from one clock to another that begins or ends at a pin of the chip.
    The pin has its clock from the timing file, and there it can be the wrong one. An input can
    also go to registers of both clocks, above all a reset, and registers of both can drive an
    output: then no clock is right, and another one in the file would only turn the message round.
    The false path is for this pin alone. Clocks set apart would hide the paths of every other."""
    file = (project.descriptor.get("asic") or {}).get("sdc")
    mine = dict(zip(("input", "output"), clocks, strict=True))
    found = {kind: _pin_lines(project, kind, pin, mine[kind]) for kind, pin in pins.items()}
    said = {kind: f"line{'s' * (len(set(lines)) > 1)} {timing_file._and(lines)}"
            for kind, (lines, _) in found.items() if lines}
    if len(pins) == 2:
        places = " or ".join(f"{said[kind]} (set_{kind}_delay)" if kind in said else
                             f"set_{kind}_delay for {pin}" for kind, pin in pins.items())
        return (f"The input {pins['input']} is timed from the clock {clocks[0]} and the output "
                f"{pins['output']} from the clock {clocks[1]}, with no register between them, so a "
                f"slower clock may not help. Next step: if both belong to one clock, correct "
                f"-clock and the time in {file}, {places}, then check again. If not, "
                f"{pins['input']} needs a synchronizer for {clocks[1]} in the design.")
    [(kind, pin)] = pins.items()
    other, does = (clocks[1], "takes") if kind == "input" else (clocks[0], "drives")
    right = f"-clock {other} and the right time for this clock"   # it stands in the same line
    if kind not in said:
        step = f"give it a set_{kind}_delay line of its own with {right} in {file}"
    elif found[kind][1]:
        step = f"write {right} in {file}, {said[kind]} (set_{kind}_delay)"
    else:   # the other pins of this line keep their clock
        them = "them" if said[kind].startswith("lines") else "it"
        step = (f"write {said[kind]} of {file} (set_{kind}_delay) once more below {them}, for "
                f"{pin} and every other {kind} of {other}, with {right}")
    if kind == "input":
        both = (f"If not, {pin} needs a synchronizer for {other} in the design. When that is "
                f"there, add the line set_false_path -from [get_ports {{{pin}}}] -to [get_clocks "
                f"{{{other}}}] to {file}, and check again.")
    else:   # no name for the other one: the clock in the file can be one without any register
        both = (f"If registers of another clock drive {pin}, too, no clock is right for it. In the "
                f"design, let one register drive {pin}, and bring the signal of the other clock to "
                "it with a synchronizer.")
    return (f"The {kind} {pin} is timed from the clock {mine[kind]}, but what {does} it works with "
            f"the clock {other}, so a slower clock may not help. Next step: if {pin} belongs to "
            f"{other} alone, {step}, then check again. {both}")


def _way_out(project: ProjectInfo, job: dict[str, Any], step: Path, path: dict[str, Any] | None,
             more: dict[str, Any], worst: float) -> str:
    """The clock that this path would keep, and one next step for a design that is too slow."""
    clocks, judged = path["clocks"] if path else [], more["judgedNs"]
    several = timing_file.how_many(project) > 1
    period = more["periodNs"] or (
        _built_with(project.root, job, clocks[0]) if len(clocks) == 1 else None)
    needs = _step_up(period, worst) if period else None
    fits = (f"It would fit a clock of about {needs:g} ns ({speed(needs, down=True)}). "
            if needs else "")
    if judged is None:
        return (f"{fits}Next step: build the chip. The cases that a build is judged by are timed "
                "only after the layout.")
    if judged >= 0:
        return (f"{fits}Next step: build the chip. The build is judged by the cases that have "
                "time to spare here.")
    keep = "To keep your clock, put a register into the middle of this path."
    if path and not more.get("routed") and path["wideNs"] >= -worst:
        if slow_path.amplifiers_are_enough(step, more["corner"]):
            return (f"{fits}Next step: build the chip. With amplifiers behind the signals that "
                    "drive many inputs it can be fast enough.")
        keep = ("With amplifiers this path can be fast enough, but not every other late path. "
                "Timing paths shows them.")
    if several and len(clocks) > 1 and path["pins"]:
        return _pin_of_another_clock(project, path["pins"], clocks)
    if several and len(clocks) > 1:
        return (f"This path goes from the clock {clocks[0]} to the clock {clocks[1]}, so a slower "
                "clock may not help. Next step: look at this crossing. A signal between two clocks "
                "that do not belong together needs a synchronizer, and the timing file has to say "
                "that they are apart (set_clock_groups -asynchronous).")
    return f"{fits}Next step: {_slower(project, clocks)} {keep}"


def _estimate(project: ProjectInfo, job: dict[str, Any]) -> tuple[str, str, dict[str, Any]]:
    path = _state(project.root, job)
    metrics = _read(path).get("metrics") if path else None
    metrics = metrics if isinstance(metrics, dict) else {}
    slacks = corner_slacks(metrics)["setup"]
    untimed, gaps, advice, known = _gaps(project, path.parent) if path else ("", "", "", False)
    point: dict[str, Any] = {"gaps": (gaps, advice)} if known else {}
    if advice.endswith("."):
        gaps = f"{gaps} {advice}"
    elif advice:
        point["copy"] = advice   # it ends with a line to copy, and so does the whole text
    if not slacks:
        return "review", " ".join(filter(None, (
            "No path was timed. Look whether the clock port and its period are right.",
            untimed and gaps))), ({"untimed": untimed} if untimed else {}) | point
    judged = judge_corners(metrics, _read(steps_of(project.root, job) / "resolved.json"), "setup")
    corner, worst = min(slacks.items(), key=lambda item: item[1])
    period, routed = _built_with(project.root, job), path.parent.name.endswith("postpnr")
    at = f" at {period:g} ns ({speed(period)})" if period else ""
    at = f"After routing{',' * bool(at)}{at}" if routed else f"Estimate{at}"
    ends = "A whole build decides." if routed else "A build decides."
    more = {"checked": False, "corner": corner, "worstNs": round(worst, 3), "periodNs": period,
            "judgedNs": round(judged.worst[1], 3) if judged.worst else None,
            **({"routed": True} if routed else {}), **point}
    typical = bool(judged.worst) and corner_words(judged.worst[0]).startswith("typical")
    if typical:
        more["judgedCase"] = "typical case"
    slowest = slow_path.describe(path.parent, corner)
    if slowest or worst < 0:
        # A design with registers that nothing timed has another next step: ``gaps`` names it.
        way = "" if worst >= 0 or untimed else _way_out(
            project, job, path.parent, slowest, more, worst)
        more["path"] = {"text": slow_path.words(slowest, worst < 0, routed) if slowest else "",
                        "next": way, "build": "Next step: build" in way}
    if untimed:
        more["untimed"] = untimed
        if worst >= 0:
            return "review", (f"{gaps} {at} for the other paths: {late(worst)} to spare"
                              f"{'' if routed else ', without the wires'}."), more
    elif worst >= 0:
        # Never "fast enough": of seven real chips with time to spare here, five were too slow.
        few = len(slacks) == 1
        where = ("in the only case" if few else f"in all {len(slacks)} cases" if routed else
                 f"in the {len(slacks)} cases")
        before = "" if routed else (f" that {'is' if few else 'are'} timed before the layout. The "
                                    "wires can take more than that")
        later = f" {gaps}" if gaps else ""
        return "passed", f"{at}: {late(worst)} to spare {where}{before}.{later} {ends}", more
    said = (f"{gaps} " if gaps else "") + (
        f"{at}: {late(worst)} too slow in the worst case ({corner_words(corner)})")
    if judged.worst and (judged.worst[1] >= 0 or judged.worst[0] != corner):
        said += (f", {late(judged.worst[1])} {'to spare' if judged.worst[1] >= 0 else 'too slow'} "
                 f"in the {'typical case' if typical else 'cases that a build judges'}")
    return "review", f"{said}. {ends}", more
