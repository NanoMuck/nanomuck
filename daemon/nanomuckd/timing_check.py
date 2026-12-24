"""Whether the logic fits into one clock period, before the layout is made and after a build.

Before: a build up to the step ``STEP`` ends after a few seconds. It makes the gates and times them,
and then stops. Its answer is an estimate and never a chip, so it has a line of its own and counts
nowhere as a build (``part_run``).

After: a build is accepted when the cases that its settings name are met, mostly the typical one.
``slow_corner`` tells of a case that misses the clock all the same, with the numbers for the choice.
"""

from __future__ import annotations

import json
import math
import re
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from nanomuckd import timing_file
from nanomuckd.build_evidence import constraint_gaps, judge_corners, timed_slack
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.run_names import TIMING_NAME, TIMING_STEP
from nanomuckd.targets import wafer_space

STEP, KIND, LABEL = TIMING_STEP, "timing_check", TIMING_NAME
MAX_BYTES = 8_000_000
_NAME = re.compile(r"(?:min|nom|max)_(ss|tt|ff|slow|typ|fast)_", re.I)
_SPEED = {"ss": "slow", "tt": "typical", "typ": "typical", "ff": "fast"}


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


def _built_with(root: str | Path, job: dict[str, Any]) -> float | None:
    """The clock period that a recorded run was made with, from its own copy of the inputs."""
    from nanomuckd.run_evidence import _clock  # it imports the guide

    found = _clock(SimpleNamespace(id=str(job["id"]), projectRoot=str(root)), Path(root)) or {}
    if found.get("source") == "sdc":
        text = timing_file.read_inside(str(root), found["file"])
        if (text is None or timing_file.unsure(text) or len(timing_file.clock_lines(text)) > 1
                or timing_file.GENERATED.search(timing_file.code_of(text))):
            return None   # the slowest path can belong to any of the clocks
    if found.get("periodNs") or "CLOCK_PERIOD" not in (found.get("text") or ""):
        return found.get("periodNs")
    period = _read(steps_of(root, job).parents[1] / "config.json").get("CLOCK_PERIOD")
    return float(period) if isinstance(period, int | float) and period > 0 else None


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
            "periodNs": period, "needsNs": needs, "needsMHz": needs and math.floor(1000 / needs),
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


def slow_choices(slow: dict[str, Any]) -> str:
    """The ways out, with the numbers and places of this project."""
    clock = slow["clock"] or {}
    where = ("Project settings, Digital ASIC build" if clock.get("source") != "sdc" else
             f"{clock['file']}, line {clock['line']}" if clock["line"] else clock["file"])
    longer = (f"a longer clock period, at least about {slow['needsNs']:g} ns "
              f"({slow['needsMHz']} MHz), in {where}. The new build can need more, because with "
              "more time the tools work less hard" if slow["needsNs"] else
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


def result(project: ProjectInfo, job: dict[str, Any] | None, stale: str | None) -> dict[str, Any]:
    """The line "Timing before layout" of the Journey. Never "passed" but "finished": it timed gates
    without wires, and only a build says how fast the chip is. ``routed``: the run went on until the
    wires were there, and these are the times with them."""
    base: dict[str, Any] = {"kind": KIND, "label": LABEL}
    if job is None:
        return {**base, "state": "not_run",
                "detail": "Not run yet. It takes seconds, a chip build takes minutes."}
    base |= {"job": job["id"], "status": job.get("status"), "createdAt": job.get("createdAt"),
             "completedAt": job.get("completedAt")}
    if job.get("status") in {"queued", "running"}:
        return {**base, "state": "running", "detail": f"{LABEL} is being checked."}
    if job.get("status") != "succeeded":
        state, detail = "failed", job.get("error") or f"{LABEL} failed."
    else:
        state, detail, more = _estimate(project, job)
        base |= more
    if stale:
        said = detail if detail.endswith((".", "!", "?")) else f"{detail}."
        return {**base, "state": "stale", "underlying": state, "staleReason": stale,
                "detail": f"{said} Out of date: {stale}."}
    return {**base, "state": state, "detail": detail}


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


def _gaps(project: ProjectInfo, step: Path) -> tuple[str, str, tuple[str, str] | None]:
    """What the timing step left without a time: OpenSTA reports no slack for it, so a good worst
    case says nothing about it. The short sentence is empty when there is nothing. The last one is
    the same for Problems, with what to do apart; None when nothing was found."""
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
        return f"W{unknown}.", (f"The tools left no report about it, so w{unknown}. Check the "
                                "timing again."), None
    if not found:
        return "", "The build looks at the two-way pads." if "later" in left else "", None
    said, shown = [], []
    for what, (count, items) in found.items():
        words = next((many if count > 1 else one for key, one, many in _GAPS if key in what), what)
        said.append(f"{count} {words}")
        shown.append(said[-1] + (f" ({', '.join(items[:3])})" if items else ""))
    sdc = (project.descriptor.get("asic") or {}).get("sdc")
    if shuttle:
        advice = "The frame of the chip brings the timing file, and it has one clock."
    elif other := _misfit(project):
        advice = f"{other['message']} {other['hint']}"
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
    return f"{said[0]}. A build will not pass.", f"{told} {advice}", (told, advice)


def _estimate(project: ProjectInfo, job: dict[str, Any]) -> tuple[str, str, dict[str, Any]]:
    path = _state(project.root, job)
    metrics = _read(path).get("metrics") if path else None
    metrics = metrics if isinstance(metrics, dict) else {}
    slacks = corner_slacks(metrics)["setup"]
    untimed, gaps, found = _gaps(project, path.parent) if path else ("", "", None)
    point = {"gaps": found} if found else {}
    if not slacks:
        return "review", " ".join(filter(None, (
            "No path was timed. Look whether the clock port and its period are right.",
            untimed and gaps))), ({"untimed": untimed} if untimed else {}) | point
    judged = judge_corners(metrics, _read(steps_of(project.root, job) / "resolved.json"), "setup")
    corner, worst = min(slacks.items(), key=lambda item: item[1])
    period, routed = _built_with(project.root, job), path.parent.name.endswith("postpnr")
    at = f" at {period:g} ns ({1000 / period:.4g} MHz)" if period else ""
    at = f"After routing{',' * bool(at)}{at}" if routed else f"Estimate{at}"
    ends = "A whole build decides." if routed else "A build decides."
    more = {"checked": False, "corner": corner, "worstNs": round(worst, 3), "periodNs": period,
            "judgedNs": round(judged.worst[1], 3) if judged.worst else None,
            **({"routed": True} if routed else {}), **point}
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
    if judged.worst and judged.worst[1] >= 0:
        typical = corner_words(judged.worst[0]).startswith("typical")
        said += (f", {late(judged.worst[1])} to spare in the "
                 f"{'typical case' if typical else 'cases that a build judges'}")
    return "review", f"{said}. {ends}", more
