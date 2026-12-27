"""One view of a project: what it targets, the state of every result, every problem with
where it lives, and the next step.

Result states are distinct on purpose: ``running``, ``passed``, ``review`` (passed with
findings someone must look at), ``failed``, ``stale`` (recorded on other files or settings)
and ``not_run``. A finding of a passing build is a *review* item until someone waives it
for that build (``waivers`` in the project file, with reason and author); a blocking
finding cannot be waived, it must be fixed.
"""

from __future__ import annotations

import json
from collections.abc import Callable, Collection
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from nanomuckd import (
    bench_words,
    chip_size,
    corner_table,
    drc_findings,
    earlier_runs,
    failures,
    module_parameters,
    problem_rows,
    project_tests,
    proof_files,
    proof_words,
    repair_advice,
    tests_row,
    timing_check,
)
from nanomuckd.build_evidence import stopped_early
from nanomuckd.constraints import NOT_PINS
from nanomuckd.design_hierarchy import (
    design_needs,
    hierarchy,
    index_project,
    unlisted_modules,
    where_unlisted,
)
from nanomuckd.file_times import last_touched
from nanomuckd.flow_steps import live_run_directory
from nanomuckd.freshness import FILES_CHANGED, RULES, changed_files, staleness
from nanomuckd.freshness import said as changed
from nanomuckd.guide import _jobs, chip_build, chip_guide, support_run
from nanomuckd.jobs.manager import UNOWNED_ERROR, UNOWNED_STAGE
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.reached import measured
from nanomuckd.run_names import run_name
from nanomuckd.run_verdict import (
    MODES,
    bench_files,
    check_mode,
    current_run,
    ended,
    is_open,
    started,
    verdict,
)
from nanomuckd.start_checks import open_points
from nanomuckd.targets import tinytapeout, wafer_space

KIND_LABELS = {
    "simulation": "RTL simulation", "rtl_lint": "RTL lint",
    "digital_verification": "Digital verification", "asic_flow": "ASIC build",
    "analog_simulation": "SPICE simulation",
    "layout_verification": "Layout check (DRC, LVS)",
    "post_layout_simulation": "Simulation with wire capacitance",
    "rc_transient": "Simulation with wire resistance and capacitance",
    "characterization": "CACE characterization", "monte_carlo": "Monte Carlo",
    "conditions": "Test hot, cold, slow, fast",
    "tapeout_signoff": "Target checks",
    "microfabrication": "Exploratory mask review export",
}
# What to try next for each build check (what happened is the check's detail; where is its
# step). Suggestions, not prescriptions: the detail and the reports decide.
DIGITAL_LABELS = {"formal": "Formal check", "equivalence": "Equivalence check",
                  "cdc": "Clock and reset review", "constraints": "Draft of the constraints"}
# The state that speaks for several checks in one row: the first of these that one of them has.
WORST = ("failed", "running", "review", "stale", "passed", "not_run")
OLD_FAILURE = "This belongs to an older state of the project. Run it again."
NOT_ASKED = "The project no longer asks for this check."
MORE_AREA = "Give the chip more area. "
OLDER = ("it is from an earlier version, which did not record every file, and something in the "
         "{} changed since. Run it again")

CHECK_HINTS = {
    # A build whose repairs are known gets the words of repair_advice.py for these three.
    "setup": "Lengthen the clock period, or shorten the critical path shown in the step's "
             "max.rpt. The timing repair after routing (RUN_POST_GRT_RESIZER_TIMING under Key "
             "parameters) can help too when it was off.",
    "hold": "Check the min.rpt path: an input without a synchroniser (declare it asynchronous "
            "only if the RTL synchronises it), or raise the hold-repair margin.",
    "constraints": "Constrain the listed ports in the project SDC, or declare false paths "
                   "for inputs that are truly asynchronous.",
    "magic_drc": "Show locations: each finding says its layer, its cells and why it counts. In "
                 "your own layout or at a macro, correct the shape or the placement. At a pad "
                 "cell there is nothing for you to draw: check the pad ring again.",
    "klayout_drc": "Show locations, open each finding in KLayout; check macro placement and "
                   "density.",
    "route_drc": "Lower the placement density or add routing layers (Key parameters), then "
                 "rebuild.",
    "lvs": "Open the LVS report in the step: usually an unconnected or shorted net, or a macro "
           "without its netlist view.",
    "antenna": "Enable antenna repair or diode insertion; long nets on high layers cause it.",
    "max_slew": "Switch on the repair after routing (RUN_POST_GRT_DESIGN_REPAIR) if it was off, "
                "and build again. If a wire stays in the list, give it fewer inputs to drive. A "
                "looser limit repairs nothing, and good timing alone is no reason to accept it.",
    "max_cap": "Wires with many inputs or a long way. Switch on the repair after routing "
               "(RUN_POST_GRT_DESIGN_REPAIR) if it was off, or give the wire fewer inputs to "
               "drive. Bond pads driving the off-chip load are expected.",
    "cdc": "The text names each register or memory and what to do there. Correct it in the RTL "
           "and build again.",
    "start_values": "A chip loads no start values when the power comes. Give these registers a "
                    "reset in the RTL and build again. If any start value is good for your design, "
                    "press Accept with reason.",
    "ir_drop": "Widen or add power straps (PDN settings) near the reported region.",
    "power_grid": "An instance or macro is not connected to the power grid: check its "
                  "power pins (PDN_MACRO_CONNECTIONS) and the PDN step's report.",
    "xor": "Magic and KLayout wrote different GDS: open the XOR step's report.",
    "illegal_overlap": "Show locations: each finding says the layer and the two cells. Between "
                       "macros, check their placement. At pad cells there is nothing for you to "
                       "move: check the pad ring again.",
    "pad_rails": "Two supply rails of the pad ring touch, or one is broken. NanoMuck places "
                 "the ring: build again without changes to the generated chip files. If it "
                 "stays, report it with wafersmith-ring.json from the run folder.",
    "pad_orientation": "A pad cell faces the wrong way. NanoMuck places the ring: open Chip & "
                       "pads, check the side of the pad that is named, and build again.",
    "seal_ring": "NanoMuck makes the seal ring in the build. Look at the step's report, check the "
                 "seal ring in the chip finishing settings, and build again.",
    "metal_fill": "The step that fills the metal layers has no result. Look at its report, check "
                  "the metal fill in the chip finishing settings, and build again. The factory "
                  "needs every metal layer evenly filled.",
    "fill_drc": "The metal fill breaks a rule at the places in the list. Show the locations, "
                "then build again. Without the fill the finding goes away, but a factory needs "
                "the fill: leave it out only for a test.",
    "density": "A layer is too empty or too full for the factory. Look whether metal fill is on in "
               "the chip finishing settings, or change the placement density, and build again.",
    "startup": "Not a fault of the layout: the circuit board has to do this. Plan the order of "
               "the supplies and hold the reset until all are up. Then press Accept with "
               "reason and write down how your board does it.",
    "tt_precheck": "Open the precheck log in the build outputs: it stops at the first failing "
                   "check.",
    "ws_precheck": "Open the precheck log in the build outputs: it stops at the first failing "
                   "check.",
}


def check_hint(check: dict[str, Any]) -> str | None:
    """What to try next for a build check. Without a slack there is nothing to make faster."""
    if check.get("status") == "not_performed" and is_open(check):
        name = "metal fill" if check["id"] == "metal_fill" else "seal ring"
        return (f"Turn the {name} on in the chip finishing settings and build again. Leave it out "
                "only for a test: a factory round refuses the file.")
    if check.get("id") == "cdc" and check.get("status") == "review":  # a failed one has no Accept
        return (f"{CHECK_HINTS['cdc']} When your design makes sure of it in another way, press "
                "Accept with reason.")
    if check.get("id") in {"setup", "hold"} and check.get("value") is None:
        if check.get("status") == "missing":
            return ("A slower clock does not help here: nothing was measured. Correct the clock, "
                    "or run the steps that were left out, and build again.")
        if check.get("status") == "review":
            return ("Right for a design of gates only: accept it and write that down. If your "
                    "design should have registers, look in the synthesis report why they are gone.")
    if (check.get("id") in {"setup", "hold"} and check.get("status") == "review"
            and "Not timed: " in (said := check.get("detail") or "") and "violate" not in said):
        return ("The corners that were timed are fine. Look in the log of the timing step why the "
                "others have no path: the timing file of a block can be missing, for example.")
    if check.get("id") == "constraints" and "The frame brings" in (check.get("detail") or ""):
        return ("In chip_core, set bidir_oe to 0 for each pad without a job, and give every "
                "register a clock. Then build again.")
    if check.get("id") == "constraints" and NOT_PINS in (check.get("detail") or ""):
        return ("Write every line of the timing file with the pins of Chip & pads and _pad at the "
                "end of each name, such as clk_pad, and remove the old names. Then build again.")
    return CHECK_HINTS.get(check.get("id", ""))


MAX_LOCATED = 20  # lines of one simulation that Problems lists
OFFERS = ("useFile", "useFor", "useTop", "choose", "hint")   # what one press can do, and in words


def simulator_findings(job: dict[str, Any], files_now: dict[str, str],
                       failed: bool = False) -> list[failures.Reason]:
    """What the simulator reports about lines of the project, the errors first. They stand at the
    start of the log, so all of it is read. An error that the test only printed, before it went on
    and passed, blocks nothing: it is listed as a warning, and a person has to judge it.
    ``failed``: the test itself says that it did not pass."""
    errors, warnings = _reported(job, files_now)
    if job.get("status") == "succeeded" and not failed:
        errors = [replace(item, severity="warning", category="judge") for item in errors]
    return [*errors, *warnings]


def _reported(job: dict[str, Any],
              files_now: dict[str, str]) -> tuple[list[failures.Reason], list[failures.Reason]]:
    found = failures.diagnostics(job.get("logs") or [], job.get("inputFingerprint") or files_now)
    return ([item for item in found if item.severity != "warning"],
            [item for item in found if item.severity == "warning"])


CAUSE = "cause"
FIRST = "Repair this one first: the others can follow from it."


def _with_cause(job: dict[str, Any], found: list[failures.Reason]) -> list[failures.Reason]:
    """The findings with the reason of the run before them, when the simulator tells only what
    followed from it: a data file was missing, the memory stayed empty, and the test ended with
    $fatal. To compare the values there is then no help."""
    why, errors = failures.recorded(job), [item for item in found if item.severity == "error"]
    if not (why.message and why.file and why.line and errors) or any(
            (item.file, item.line) == (why.file, why.line) for item in errors):
        return found
    return [replace(why, message=failures.said_alone(why), category=CAUSE),
            *(replace(item, hint=None) if item in errors else item for item in found)]


def _with_wires(found: list[failures.Reason], tests: Collection[str]) -> list[failures.Reason]:
    """The first thing that the test itself reports, with the warnings that are often its cause."""
    first = next((item for item in found if item.severity == "error"), None)
    note = problem_rows.look_first(found, tests) if first and first.by_test and first.hint else None
    return [replace(item, hint=f"{item.hint} {note}") if note and item is first else item
            for item in found]


def _simulator(job: dict[str, Any]) -> str | None:
    """The simulator that made this run, as the window calls it."""
    first = (job.get("commands") or [[]])[0]
    names = " ".join([*(job.get("toolVersions") or {}), *map(str, first)])
    return ("Icarus Verilog" if "iverilog" in names or "icarus" in names else
            "Verilator" if "verilator" in names else None)


def _answer(job: dict[str, Any], row: dict[str, Any], files_now: dict[str, str]) -> str | None:
    """"fails" or "passes": what the test of this run said. None: it did not come to that, or it
    was on other files. A run can also end because its owner is gone, the disk is full or the
    system stopped it, and then the test has said nothing."""
    if (row["state"] == "stale" or job.get("status") not in {"succeeded", "failed"}
            or job.get("stage") == UNOWNED_STAGE or (said := bench_words.printed(job)) is None):
        return None
    if row["state"] == "failed":
        return "fails" if (job["status"] == "succeeded"
                           or any(bench_words.judged(line) == "fail" for line in said)
                           or any(item.by_test for item in _reported(job, files_now)[0])) else None
    return ("passes" if row["state"] in {"passed", "review"} and row.get("checked", True)
            else None)


def _simulation_row(jobs: list[dict[str, Any]], newest: dict[str, Any] | None,
                    result: Callable[[dict[str, Any] | None], dict[str, Any]],
                    files_now: dict[str, str]) -> dict[str, Any]:
    """The row of the simulation: the newest run, and whether the other simulator said something
    else about the same files. ``result`` makes the row of one run."""
    row = result(newest)
    if newest is not None and measured(newest):
        row = {**row, "measured": True}   # it can say which lines it reached (reached.py)
    if newest is None or not (said := _answer(newest, row, files_now)) or not (
            one := _simulator(newest)):
        return row
    # With another random number a test does something else, whatever simulator runs it.
    other = current_run(job for job in jobs if _simulator(job) not in {one, None}
                        and project_tests.number_of(job) == project_tests.number_of(newest))
    against = _answer(other, result(other), files_now) if other else None
    if against is None or against == said:
        return row
    text = (f"The two simulators do not agree on the same files: the test {said} with {one} and "
            f"{against} with {_simulator(other)}.")
    # A line in a list shows the beginning: what failed, or else why it needs a look.
    failed = said == "fails"
    return {**row, "state": "failed" if failed else "review", "detail":
            f"{_ended(row['detail'])} {text}" if failed else f"{text} {row['detail']}",
            "differs": {"job": other["id"], "text": text}}


def _tested(project: ProjectInfo, known: list[dict[str, Any]], files_now: dict[str, str]
            ) -> list[tuple[project_tests.ProjectTest, dict[str, Any] | None, dict[str, Any]]]:
    """Each test of the project, its run that counts and the row of this run."""
    def result(run: dict[str, Any] | None) -> dict[str, Any]:
        return _result(run, "simulation", project.descriptor, files_now, Path(project.root))

    return [(test, run := current_run(runs), _simulation_row(runs, run, result, files_now))
            for test, runs in tests_row.runs_of(known, project.descriptor)]


def simulation_rows(project: ProjectInfo, known: list[dict[str, Any]],
                    files_now: dict[str, str]) -> list[dict[str, Any]]:
    """What each test of the project says, for ``tests_row.one_row``. ``known``: the records, each
    with the status that it really has."""
    return [tests_row.part(test, row, run) for test, run, row in _tested(project, known, files_now)]


_CLOCKS: dict[tuple[Any, ...], list[str]] = {}


def _clocks(project: ProjectInfo, projects: ProjectService, files_now: dict[str, str]) -> list[str]:
    """The clocks of the design, as far as its text shows them. Reading a large design takes long,
    so the answer is kept until a file changes."""
    from nanomuckd.port_timing import clock_inputs  # it needs the adapters, too

    key = (project.root, *sorted(map(str, files_now.items())))
    if key not in _CLOCKS:
        if len(_CLOCKS) >= 32:
            _CLOCKS.clear()
        try:
            _CLOCKS[key] = clock_inputs(project, index_project(project, projects, "synthesis")[0])
        except (OSError, ValueError):
            return []   # the index says that the files cannot be read
    return _CLOCKS[key]


def _in_problems(job: dict[str, Any], files_now: dict[str, str]) -> str:
    """What a passed simulation has in Problems, for the line of its result."""
    errors, warnings = (sum(item.places for item in items) for items in _reported(job, files_now))
    said = []
    if errors:
        said.append(f"The test printed {errors} error line{'s' * (errors != 1)} and went on")
    if warnings:
        said.append(f"{warnings} warning{'s' * (warnings != 1)}")
    return f" {'. '.join(said)}: see Problems." if said else ""


def _syntax_hint(root: Path, reason: failures.Reason, job: dict[str, Any],
                 files_now: dict[str, str]) -> str | None:
    """The hint on a taken word or a missing ``;``: only while the file is the one that the run
    has read."""
    if not reason.file or reason.severity != "error":
        return None
    read = (job.get("inputFingerprint") or {}).get(reason.file)
    if not read or read != files_now.get(reason.file):
        return None
    hinted = failures.with_syntax_hint(root, reason)
    return hinted and hinted.hint


def _leads_to(reason: failures.Reason, otherwise: str) -> dict[str, Any]:
    """The place of a failure for Problems: the settings or the command that it names, else its
    file, else ``otherwise``."""
    if reason.action:
        return {"action": reason.action}
    if reason.file:
        return {"file": reason.file, "line": reason.line, "action": "open.file"}
    return {"action": otherwise}


def _places(project: Any, recorded: dict[str, Any]) -> str | None:
    """The list of the places, when a layout check failed on rules that name them. A check that
    failed only against the circuit has none: its log says more."""
    if recorded["kind"] != "layout_verification":
        return None
    run = Path(project.root) / ".wafersmith" / "runs" / str(recorded["id"])
    found = drc_findings.drawing_findings(Path(project.root), run)["findings"]
    return "drc.locations" if found else None


def _empty_drawing(project: Any) -> bool:
    """A Magic file without a shape, a part or a name: there is something to draw first."""
    path = Path(project.root) / project.descriptor["layout"]["source"]
    try:
        with path.open(encoding="utf-8", errors="replace") as lines:
            return not any(line.split(" ", 1)[0] in {"rect", "tri", "use", "rlabel", "flabel"}
                           for line in lines)
    except OSError:
        return False


def waiver_for(descriptor: dict[str, Any], job_id: str, check_id: str) -> dict | None:
    return next((waiver for waiver in descriptor.get("waivers") or []
                 if waiver.get("job") == job_id and waiver.get("check") == check_id), None)


def build_failure(root: Path, build: dict[str, Any]) -> tuple[str | None, str | None]:
    """What stopped a failed build, in a few words ("Setup timing"), and the sentence that says
    it with the build's own error. The Journey, the chip guide and Problems use the same one."""
    evidence = build.get("buildEvidence") or {}
    error = build.get("error")
    if evidence and not stopped_early(evidence):
        name = next((check.get("label") for check in evidence.get("checks", [])
                     if check.get("status") == "failed"), None)
    else:
        from nanomuckd.run_evidence import failed_check_name  # imports this module
        name = failed_check_name(root, build)
    if not name:
        return None, error
    if not error:
        return name, f"{name} failed."
    return name, error if name.lower() in error.lower() else f"{name} failed: {error}"


def _ended(said: str) -> str:
    return said if said.endswith((".", "!", "?")) else f"{said}."


def _accepted(checks: list[dict[str, Any]], word: str = "Accepted") -> str:
    """An accepted build in numbers; what nobody looked at is never counted as good."""
    good = sum(check.get("status") == "passed" for check in checks)
    waived = sum(is_open(check) for check in checks)
    left_out = sum(check.get("status") == "not_performed" and not is_open(check)
                   for check in checks)
    if good and good == len(checks):
        return f"Accepted. All {good} checks passed." if good > 1 else "Accepted. 1 check passed."
    said = [f"{good} check{'s' * (good != 1)} passed"]
    if waived:
        said.append(f"{waived} accepted by you")
    if left_out:
        said.append(f"{left_out} {'was' if left_out == 1 else 'were'} not performed")
    return f"{word}. {', '.join(said)}."


def _said(job: dict[str, Any], root: Path, tests: Collection[str]) -> dict[str, Any]:
    """What the report of a finished run says, for its row in the list of runs."""
    if ending := proof_words.ending(job):
        return {"ending": ending}
    if corner_table.missed(job):
        return {"missed": True}
    if job.get("status") != "succeeded" or not (said := verdict(job, root, tests)):
        return {}
    return {"state": said.state, "checked": said.checked, "short": said.short}


def _only_beside(job: dict[str, Any], names: list[str], files_now: dict[str, str],
                 root: Path) -> str | None:
    """The folder that something was done in, when that alone makes a record of an earlier version
    old: it is silent about these files, and none of them has to be another one than then."""
    recorded = job.get("inputFingerprint") or {}
    if not names or str(recorded.get("descriptor")).startswith(RULES) or any(
            name in recorded or name not in getattr(files_now, "later", ()) for name in names):
        return None
    folders = []
    for name in names:
        places = [Path(name), *Path(name).parents][:-1]
        try:
            newest = max(places, key=lambda place: last_touched(root / place))
        except OSError:
            return None
        if newest == places[0]:
            return None
        folders.append(f"folder {newest.as_posix()}")
    return folders[0]


def _result(job: dict[str, Any] | None, kind: str, descriptor: dict[str, Any],
            files_now: dict[str, str], root: Path) -> dict[str, Any]:
    label = KIND_LABELS.get(kind, kind)
    if job is None:
        return {"kind": kind, "label": label, "state": "not_run", "detail": "Not run yet."}
    base = {"kind": kind, "label": label, "job": job["id"], "status": job.get("status"),
            "createdAt": job.get("createdAt"), "completedAt": job.get("completedAt")}
    if kind == "asic_flow":
        base["layout"] = next((str(item["path"]) for item in job.get("artifacts") or []
                               if str(item.get("path", "")).lower().endswith(".gds")), None)
    if kind == "simulation":  # none when it did not compile
        base["waveform"] = next((str(item["path"]) for item in job.get("artifacts") or []
                                 if str(item.get("path", "")).lower().endswith((".vcd", ".fst"))),
                                None)
        descriptor, files_now = project_tests.as_run(job, descriptor, files_now)
    unowned = job.get("stage") == UNOWNED_STAGE
    if unowned:
        base["stage"] = UNOWNED_STAGE
    if job.get("status") in {"queued", "running"}:
        waits = kind == "asic_flow" and job["status"] == "queued"
        return {**base, "state": "running",
                "detail": f"{label} {'waits in line' if waits else 'is running'}."}
    stale = staleness(job, descriptor, files_now) or _file_is_back(job, root)
    evidence = job.get("buildEvidence") or {}
    if job.get("status") != "succeeded":
        state, detail = "failed", proof_words.error_of(job) or f"{label} failed."
        if ending := proof_words.ending(job):
            base["ending"] = ending
            if ending == "not_decided":   # no fault: a person decides if it is enough
                state = "review"
    elif kind == "asic_flow" and evidence:
        review = [check for check in evidence.get("checks", []) if is_open(check)
                  and not waiver_for(descriptor, job["id"], check["id"])]
        missed = corner_table.missed(job)
        if not evidence.get("accepted"):
            state, detail = "failed", job.get("error") or "Build not accepted."
        elif review and missed:
            state = "review"
            detail = (f"Build completed. Enforced checks passed. {len(review)} "
                      f"item{'s' * (len(review) != 1)} to review: " + corner_table.named([
                          check["label"] + (corner_table.beside(missed, check["id"])
                                            if check["status"] == "review" else " (left out)")
                          for check in review]))
        elif review:
            state = "review"
            detail = f"Accepted; {len(review)} item(s) to review: " + corner_table.named([
                check["label"] + " (left out)" * (check["status"] != "review")
                for check in review])
        else:
            state, detail = "passed", _accepted(evidence.get("checks", []),
                                                "Build completed" if missed else "Accepted")
    elif kind == "microfabrication":
        said = verdict(job, root)
        state, detail = "review", said.detail if said else (
            "Review package generated; not approved for fabrication.")
    else:
        state, detail = "passed", f"{label} passed."
        if said := verdict(job, root, bench_files(descriptor)):
            state, detail = said.state, said.detail
            base["checked"] = said.checked
            if said.counts:
                base["counts"] = said.counts
        # A run from before its report named the limits it left out says so in its log only.
        if (said is None or said.counts is None) and any(
                "] Not checked: " in line for line in job.get("logs") or []):
            detail = (f"{label} finished. Its limits belong to another kind of analysis and were "
                      "not checked.")
        if kind == "simulation" and state != "failed" and base.get("checked", True):
            detail += _in_problems(job, files_now)
    if kind == "simulation" and state == "failed" and not unowned:
        found = simulator_findings(job, files_now, True)
        first = next((item for item in found if item.severity == "error"), None)
        note = problem_rows.look_first(found, bench_files(descriptor))
        if note and (first.by_test if first else job.get("status") == "succeeded"):
            detail = f"{_ended(detail)} {note}"
    if (kind == "asic_flow" and state == "failed" and job.get("status") != "cancelled"
            and not unowned):      # how it ended is unknown: no check is named for it
        name, said = build_failure(root, job)
        if name:
            base["failedCheck"], detail = name, said
    if kind == "asic_flow" and state in {"passed", "review"}:   # what the chip does not have
        detail = " ".join([_ended(detail), *(one["text"] for one in job.get("remarks") or [])])
    if stale:
        said = detail if detail.endswith((".", "!", "?")) else f"{detail}."
        names = changed_files(job, files_now, descriptor) if stale == FILES_CHANGED else []
        folder = _only_beside(job, names, files_now, root)
        if folder:
            stale = OLDER.format(folder)
        return {**base, "state": "stale", "staleReason": stale, "underlying": state, "detail":
                f"{said} Out of date: {changed(names) if names and not folder else stale}."}
    return {**base, "state": state, "detail": detail}


def _one_row(parts: list[tuple[str, dict[str, Any]]]) -> dict[str, Any]:
    """The digital checks in one row. Each kind of check keeps its own answer, so that a passed one
    never hides a failed one; the row shows the worst."""
    if not parts:
        return _result(None, "digital_verification", {}, {}, Path())
    several, rows = len(parts) > 1, []
    for mode, result in parts:
        label, detail = DIGITAL_LABELS.get(mode, result["label"]), result["detail"]
        if several and result.get("status") == "cancelled":
            detail = f"{label}: cancelled."
        elif result["state"] == "not_run":
            detail = f"{label}: not run yet." + (f" {result['why']}" if result.get("why") else "")
        elif several and ("ending" in result
                          or result.get("underlying", result["state"]) == "failed"):
            detail = f"{label}: {detail}"
        if several and not detail.endswith((".", "!", "?")):
            detail += "."
        rows.append({"mode": mode, "label": label, "state": result["state"], "detail": detail,
                     **{key: result[key] for key in ("checked", "job", "status", "underlying",
                                                     "ending") if key in result}})
    # A cancelled check says nothing, so it never stands before one that has an answer. Of several
    # without a result the one with a fault comes first, not the one that found out nothing.
    worst = min((result for _mode, result in parts), key=lambda row: (WORST.index(
        "not_run" if row.get("status") == "cancelled" else row["state"]),
        proof_words.ENDINGS.index(row["ending"]) if "ending" in row else 0))
    row = {**worst, "detail": " ".join(part["detail"] for part in rows), "parts": rows}
    if worst["state"] == "passed":
        row["checked"] = any(part.get("checked", True) for part in rows
                             if part["state"] == "passed")
    return row


def _file_is_back(job: dict[str, Any], root: Path) -> str | None:
    """A run that stopped because a listed file was missing says nothing any more once it exists.
    A reason with a line names the source that asks for a file, and that one was never missing."""
    why = failures.recorded(job) if job.get("status") == "failed" else None
    if not why or why.action != "settings.design" or not why.file or why.line:
        return None
    return "the missing file is there again" if (root / why.file).is_file() else None


WORKBENCH_FILES = (("process", "mnt/process.json", "steps", "process"),
                   ("masks", "mnt/masks.json", "devices", "mask set"))
MAX_WORKBENCH_BYTES = 1_000_000  # the workbench writes no larger file


def _workbench(project: ProjectInfo, projects: ProjectService
               ) -> tuple[dict[str, dict[str, Any]], list[tuple[str, str]]]:
    """What the MNT workbench has saved: name, revision and size of the process and of the mask
    set. And the files that cannot be read, as (path, words)."""
    found: dict[str, dict[str, Any]] = {}
    damaged = []
    for key, path, parts, words in WORKBENCH_FILES:
        try:
            if not (size := (Path(project.root) / path).stat().st_size):
                raise ValueError("empty")
            if size > MAX_WORKBENCH_BYTES:
                raise ValueError("too long")
            doc = json.loads(projects.read_file(project.root, path))
            if not isinstance(doc[parts], list):
                raise TypeError(parts)
            found[key] = {"name": str(doc["name"]), "revision": str(doc["revision"]),
                          parts: len(doc[parts])}
        except FileNotFoundError:
            continue
        except (ProjectError, OSError, ValueError, TypeError, KeyError, RecursionError):
            damaged.append((path, words))
    return found, damaged


def _as_known(jobs: list[dict[str, Any]], owned: set[str]) -> list[dict[str, Any]]:
    """The records as the results and the run list tell them. One that reads queued or running
    and that nobody is executing is reported as the job manager reports it: never as running."""
    return [{**job, "status": "failed", "stage": UNOWNED_STAGE, "error": UNOWNED_ERROR}
            if job.get("status") in {"queued", "running"} and job.get("id") not in owned else job
            for job in jobs]


def _early(jobs: list[dict[str, Any]], root: Path,
           scratch_root: Callable[[], Path | None] | None
           ) -> list[tuple[dict[str, Any], dict[str, Any]]]:
    """(build, check) for each check that a running build has failed already, or that the newest
    build had failed when it was stopped. Only for a running build the runtime is asked for its
    folder: the steps of a stopped one are in the project."""
    from nanomuckd.pipeline import early_findings, is_whole_build, run_dir

    # A build that was taken out of the line has nothing to say about the one before it.
    began = [job for job in jobs if job.get("startedAt") or job.get("status") != "cancelled"]
    newest = max(filter(is_whole_build, began), key=started, default=None)
    found = [(newest, check) for check in early_findings(newest, run_dir(root, newest))
             ] if newest and newest.get("status") == "cancelled" else []
    going = [job for job in jobs if job.get("kind") == "asic_flow"
             and job.get("status") == "running"]
    if not going or scratch_root is None:
        return found
    try:
        where = scratch_root()
    except OSError:
        return found
    return found + [(build, check) for build in going for check in early_findings(
        build, live_run_directory(SimpleNamespace(id=build["id"]), where))]


def overview(project: ProjectInfo, projects: ProjectService,
             owned: Callable[[], set[str]] | None = None,
             scratch_root: Callable[[], Path | None] | None = None,
             stopping: Callable[[], set[str]] | None = None,
             at_work: Callable[[], dict[str, Any] | None] | None = None) -> dict[str, Any]:
    """``owned`` returns the ids of the records this daemon speaks for (``owned_job_ids``); without
    it the saved records are taken as they are. ``scratch_root`` returns the folder where the
    runtime keeps the builds that are going; ``stopping`` the ids of those that were told to
    stop; ``at_work`` the list of tests that this project runs now, when there is one."""
    descriptor = project.descriptor
    damaged: list[str] = []
    jobs = _jobs(project, damaged)
    # Asked after the records are read: a job is registered before it is first saved.
    known = jobs if owned is None else _as_known(jobs, owned())
    files_now = projects.input_fingerprint(project)
    asic = descriptor.get("asic") or {}

    def latest(kind: str, mode: str | None = None) -> dict[str, Any] | None:
        """The run of this kind that counts; ``mode``: of one digital check, "" for a run whose
        name says none."""
        return current_run(
            job for job in known if job.get("kind") == kind and not job.get("experiment")
            and (chip_build(job) if kind == "asic_flow" else job.get("stage") != "partial")
            and not support_run(job) and (mode is None or (check_mode(job) or "") == mode))

    def old(job: dict[str, Any]) -> str | None:
        stale = staleness(job, descriptor, files_now) or _file_is_back(job, Path(project.root))
        return (timing_check.out_of_date(project, job, stale) if timing_check.part_run(job)
                else stale)

    # A proof and a comparison have settings of their own; the reviews need only the design.
    asked = descriptor.get("digitalVerification") or {}
    digital = [(mode, run) for mode in (*MODES, "")
               if (run := latest("digital_verification", mode)) or mode in asked
               and mode in ("formal", "equivalence")]
    counted = [(mode, run) for mode, run in digital
               if mode not in ("formal", "equivalence") or mode in asked]

    # Signals that go from one clock to another are seen in no simulation, so this review is asked
    # for as soon as there are two.
    clocks = _clocks(project, projects, files_now) if descriptor.get("design") and not any(
        mode == "cdc" for mode, _run in counted) else []
    if len(clocks) > 1:
        counted.append(("cdc", None))

    kinds = [kind for kind, present in (
        ("simulation", descriptor.get("simulation")), ("rtl_lint", descriptor.get("design")),
        ("digital_verification", asked or counted),
        ("asic_flow", asic), ("analog_simulation", descriptor.get("analog")),
        ("layout_verification", descriptor.get("layout")),
        ("post_layout_simulation", (descriptor.get("layout") or {}).get("postLayout")),
        ("rc_transient", (descriptor.get("layout") or {}).get("postLayout")),
        ("characterization", descriptor.get("characterization")),
        ("monte_carlo", descriptor.get("monteCarlo")),
        ("conditions", descriptor.get("analog") and latest("conditions")),  # nobody has to run it
        ("tapeout_signoff", descriptor.get("signoff")),
        ("microfabrication",
         descriptor.get("microfabrication") or latest("microfabrication"))) if present]
    root, tests = Path(project.root), bench_files(descriptor)

    def result_of(run: dict[str, Any] | None, kind: str) -> dict[str, Any]:
        return _result(run, kind, descriptor, files_now, root)

    tested, several = _tested(project, known, files_now), project_tests.several(descriptor)
    simulated = tests_row.one_row([tests_row.part(test, row, run) for test, run, row in tested],
                                  at_work() if at_work else None) if several else (
        tested[0][2] if tested else None)
    results = [simulated if kind == "simulation"
               else _one_row([(mode, result_of(run, kind) if run or mode != "cdc" else
                               {**result_of(None, kind), "why": f"The design has {len(clocks)} "
                                f"clocks: {', '.join(clocks[:-1])} and {clocks[-1]}."})
                              for mode, run in counted]) if kind == "digital_verification"
               else result_of(latest(kind), kind) for kind in kinds]
    for row in results:
        if row["kind"] == "layout_verification" and _empty_drawing(project):
            row["empty"] = descriptor["layout"]["source"]

    # The times before the layout have a line of their own: such a run is no chip build.
    timed = current_run(job for job in known if timing_check.is_check(root, job))
    timing = (timing_check.result(project, timed, old(timed) if timed else None)
              if asic.get("flow") == "librelane" and descriptor.get("design") else None)
    whole = latest("asic_flow")
    slow = (timing_check.slow_corner(project, whole)
            if whole and whole.get("status") == "succeeded" else None)
    for row in results if slow else []:
        if row["kind"] == "asic_flow":
            row["slow"] = slow
            if row.get("underlying", row["state"]) == "review" and not waiver_for(
                    descriptor, whole["id"], "setup"):
                row["detail"] = _ended(row["detail"]) + " " + timing_check.slow_said(slow)

    target: dict[str, Any] = {"kind": "none", "title": "No fabrication target"}
    if tinytapeout.target_of(descriptor):
        shuttle = tinytapeout.shuttle_of(descriptor)
        target = {"kind": "tinytapeout", "title": f"Tiny Tapeout {shuttle.shuttle}",
                  "detail": shuttle.title, "deadline": shuttle.deadline,
                  "action": "tools.tinytapeout"}
    elif wafer_space.target_of(descriptor):
        run = wafer_space.run_of(descriptor)
        ws = wafer_space.target_of(descriptor) or {}
        target = {"kind": "waferspace", "title": run.title,
                  "detail": f"{ws.get('slot', '0p5x0p5')} slot",
                  "deadline": run.deadline, "action": "tools.waferspace"}
    elif descriptor.get("chip"):
        target = {"kind": "chip", "title": "Custom SKY130 pad ring", "action": "tools.chip"}

    problems: list[dict[str, Any]] = []
    speaker = ""   # the test whose run is read now, when there are several

    def add(**problem: Any) -> None:
        if speaker and not problem.get("file"):
            problem["message"] = f"{speaker}: {problem['message']}"
        problem.setdefault("id", f"{problem['source']}-{len(problems)}")
        problem.setdefault("scope", "current")
        problems.append(problem)

    homes: dict[str, tuple[list[str], str]] = {}
    # What a run would ask for in vain, told from the files before one starts.
    points: dict[str, dict[str, Any]] = {}
    told: set[str] = set()   # by a run that was refused for it
    if descriptor.get("design") or asked.get("formal"):
        try:
            points = {point["message"]: point for point in open_points(project, projects)}
        except (OSError, ValueError):
            pass   # the index below says that the files cannot be read

    def home(message: str) -> dict[str, Any]:
        """What one press can do about the message of a run: what its start check offered, or, when
        a simulator did not find a module that lies in a file no list names, this file, for the
        design or only for its test."""
        if point := points.get(message):
            told.add(message)
            return {key: point[key] for key in OFFERS if point.get(key)}
        if use := proof_files.offer(message):
            return use
        name = failures.missing_module(message)
        if not name:
            return {}
        if name not in homes:
            files = unlisted_modules(project, projects, {name}, "simulation").get(name, [])
            homes[name] = files, ("design" if files and design_needs(project, projects, name)
                                  else "test")
        files, needed_by = homes[name]
        if not files:
            return {}
        one = len(files) == 1
        what = "it" if one else "one of them in Project settings, RTL inputs, Circuit files"
        return {"hint": f"The module {name} is {where_unlisted(files)}. Add {what} and run again.",
                **({"useFile": files[0], "useFor": needed_by} if one else {})}

    lint_run = latest("rtl_lint")

    def located(run: dict[str, Any], items: list[failures.Reason], past: str | None = None,
                limit: int | None = MAX_LOCATED) -> None:
        """An entry for each line that a tool names. About a file that has changed since it is only
        a note, and none at all once the lint has read the new file and says nothing of it.
        ``past``: nothing that this run says counts any more."""
        stale = None if past else old(run)
        settled = (problem_rows.read_now(lint_run, files_now) & problem_rows.changed(run, files_now)
                   if (past or stale) and lint_run and started(lint_run) > started(run) else set())
        rows = [(item, why) for item in items
                if not (why := past or problem_rows.aged(run, item.file, files_now, stale))
                or not (item.file in settled and problem_rows.of_the_text(item))]
        errors = [item for item, why in rows if item.severity == "error" and not why]
        for item, why in rows[:limit]:
            first, declared = bool(errors) and item is errors[0], problem_rows.declared(root, item)
            if not item.hint:
                item = replace(item, hint=_syntax_hint(root, item, run, files_now))
            if not why:
                item = problem_rows.at_declaration(root, item)
            if (first and len(errors) > 1 and run.get("status") == "failed" and not item.by_test
                    and item.category != CAUSE):
                item = replace(item, hint=f"{item.hint} {FIRST}" if item.hint else FIRST)
            note = {"scope": "historical", "severity": "info", "hint": why}
            add(**{"source": "simulation", "severity": item.severity, "message": item.message,
                   "job": run["id"], "hint": item.hint, "code": item.code,
                   **({"loop": list(item.loop)} if item.loop and not why else {}),
                   **({"said": list(item.said)} if item.said else {}),
                   **({"declared": declared} if declared else {}),
                   **({"kind": "judge"} if item.category == "judge" and not why else {}),
                   **_leads_to(item, "open.file" if limit else "run.open"),
                   **({"cause": True, "file": item.file, "line": item.line}
                      if item.category == CAUSE and not why else {}),
                   **(note if why else home(item.message))})
        if limit and (more := len(rows) - limit) > 0:
            add(source="simulation", severity="info", job=run["id"], action="run.open",
                message=f"{more} more message{'s are' if more > 1 else ' is'} in the log of this "
                f"{'simulation' if run.get('kind') == 'simulation' else 'lint'}.")

    # Design: the RTL index (synthesis view, as the build sees it).
    if descriptor.get("design"):
        try:
            index = hierarchy(project, projects, "synthesis")
            for item in index.get("problems", []):
                add(source="design", severity=item["severity"], message=item["message"],
                    file=item.get("file"), line=item.get("line"), instance=item.get("instance"),
                    **{key: item[key] for key in OFFERS if key in item},
                    action="open.file" if item.get("file") else
                    "tools.waferspace" if item.get("target") else "tools.hierarchy")
        except (OSError, ValueError) as error:
            add(source="design", severity="warning", kind="tool",
                message=f"The RTL could not be indexed: {error}")

    # Target settings.
    if wafer_space.target_of(descriptor):
        status = wafer_space.status(descriptor)
        for error in status.get("errors", []):
            add(source="target", severity="error", message=error, action="tools.waferspace")
    if tinytapeout.target_of(descriptor):
        # A new project cannot know its author. Without a build there is nothing to export yet, so
        # the missing name is a reminder; the tile window, the guide and the export refuse as ever.
        built = any(job.get("kind") == "asic_flow" for job in jobs)
        for error in tinytapeout.info_errors(descriptor):
            reminder = error == tinytapeout.NO_AUTHOR and not built
            add(source="target", severity="info" if reminder else "error",
                message="Enter your name before the export." if reminder else error,
                action="tools.tinytapeout")

    # Simulation: what the simulator reports, located in the sources; warnings of a passed run too.
    def simulator_says(simulation: dict[str, Any], tests: Collection[str]) -> None:
        said = verdict(simulation, root, tests) if simulation["status"] == "succeeded" else None
        by_itself = said.findings if said and said.state == "failed" else ()
        found = simulator_findings(simulation, files_now, bool(by_itself))
        # What stopped it on other files or settings is a note, and blocks nothing any more.
        past = {"scope": "historical", "severity": "info", "hint": OLD_FAILURE} if (
            (simulation["status"] == "failed" or by_itself) and old(simulation)) else {}
        if simulation["status"] == "failed":
            found = _with_cause(simulation, found)
        located(simulation, _with_wires(found, tests), past.get("hint"))
        for item in by_itself if not any(item.severity == "error" for item in found) else ():
            add(**{"source": "simulation", "severity": item.severity, "job": simulation["id"],
                   "message": item.message, "action": "run.log", "hint": " ".join(filter(None, [
                       item.hint, problem_rows.look_first(found, tests)])), **past})
        if simulation["status"] == "failed" and not any(
                item.severity == "error" for item in found):
            why = failures.recorded(simulation)
            add(**{"source": "simulation", "severity": "error", "job": simulation["id"],
                   "hint": why.hint, "message": why.message or simulation.get("error")
                   or "The simulation failed.", **_leads_to(why, "run.simulate"),
                   **(past or home(why.message))})

    for test, run, row in tested or [(None, latest("simulation"), {})]:
        speaker = test.name if several else ""
        if (run and run.get("status") in {"failed", "succeeded"}
                and run.get("stage") != UNOWNED_STAGE):
            simulator_says(run, bench_files(project_tests.descriptor_of(descriptor, test))
                           if several else tests)
        # Only a comparison shows a test that depends on the order in which things happen.
        if differs := row.pop("differs", None):
            add(id=f"simulation-{differs['job']}-differs", source="simulation", severity="warning",
                message=differs["text"], job=differs["job"], action="run.open", hint=(
                    "Often a signal has no value at the start: Icarus Verilog shows it as x, and "
                    "Verilator takes 0 or 1. Or the test changes a signal at the same moment as "
                    "the clock. Compare the first place where the two runs differ."))
        if run and run.get("status") == "succeeded" and not old(run) and (
                other := module_parameters.told(run, descriptor)):
            add(id=f"simulation-{run['id']}-parameters", source="simulation", severity="warning",
                job=run["id"], **other)
    speaker = ""

    # ASIC builds: every check that did not pass, each with its step; review items of the
    # current build are waivable. Findings of earlier builds stay listed for history, as
    # info, so they never count as blockers of a newer build.
    current_build = whole

    def earlier(build: dict) -> bool:
        if timing_check.part_run(build) and timed and build["id"] != timed["id"] and (
                build.get("status") == "cancelled" or ended(build) < ended(timed)):
            return True
        if timing_check.part_run(build) and old(build):
            return True
        return bool(current_build and build["id"] != current_build["id"]
                    and not build.get("experiment")
                    and not (build.get("runOptions") or {}).get("block")
                    and (build.get("status") == "cancelled"
                         or ended(build) < ended(current_build)))

    for build, check in _early(known, root, scratch_root):
        stopped = build["status"] == "cancelled"
        past = stopped and old(build)  # what stopped on other files is a note
        add(id=f"early-{build['id']}-{check['id']}", source="build",
            severity="info" if past else "error", scope="historical" if past else "current",
            message=f"{check['label']} had failed when this build was stopped: {check['detail']}"
            if stopped else f"{check['label']} has failed already: {check['detail']} The build "
            "goes on with the other checks.",
            job=build["id"], check=check["id"], step=check.get("step"), action="run.steps",
            hint=OLD_FAILURE if past else check_hint(check))
    for build in (job for job in jobs if job.get("kind") == "asic_flow"):
        past_build = earlier(build)
        prefix = f"Earlier build {build['id']}: " if past_build else ""
        if build and build.get("status") not in {"queued", "running"}:
            evidence = build.get("buildEvidence") or {}
            for check in evidence.get("checks", []):
                review = is_open(check)
                if not review and check.get("status") in {"passed", "not_performed"}:
                    continue
                waiver = waiver_for(descriptor, build["id"], check["id"]) if review else None
                choices = (timing_check.slow_said(slow) + " " + timing_check.slow_choices(slow)
                           if slow and check["id"] == "setup" and build["id"] == whole["id"]
                           else None)
                add(id=f"build-{build['id']}-{check['id']}", source="build",
                    severity="info" if waiver or past_build else "warning" if review
                    else "error",
                    message=f"{prefix}{check['label']}: {check.get('detail', '')}",
                    job=build["id"], check=check["id"], step=check.get("step"),
                    action="drc.locations" if check["id"] in {"magic_drc", "klayout_drc"} else
                    "tools.timing" if choices else "run.steps",
                    waivable=review and not past_build, waiver=waiver,
                    **({"hint": check_hint(check)} if past_build else
                       repair_advice.told(root, build, check, check_hint(check), choices)),
                    scope="historical" if past_build else "current")
            if build.get("status") == "failed" and (not evidence or stopped_early(evidence)):
                error = build.get("error") or "The build failed."
                # A target setting that stopped the build before any tool ran belongs to the
                # target's panel, not to a LibreLane step.
                target_action = ("tools.waferspace" if error.startswith("wafer.space target:")
                                 else "tools.tinytapeout" if error.startswith("Tiny Tapeout")
                                 else None)
                if target_action:
                    add(source="target", severity="info" if past_build else "error",
                        job=build["id"], action=target_action,
                        message=f"Build {build['id']} stopped before it started. {error}",
                        scope="historical" if past_build else "current")
                else:
                    # Name what failed, not only the exit code ("Setup timing failed: ...").
                    said = build_failure(Path(project.root), build)[1] or error
                    why = failures.recorded(build)
                    # It had no room. A line of the design below that knows a size counts instead.
                    small = (why.action == "settings.asic" and not past_build
                             and not (build.get("runOptions") or {}).get("block"))
                    other = next((point["hint"] for point in points.values() if small
                                  and point.get("useSize") and not point.get("known")), None)
                    hint = MORE_AREA + other.partition(f"{chip_size.WHERE}. ")[2] if (
                        other) else why.hint
                    size = chip_size.offered(
                        descriptor, timing_check.steps_of(project.root, build)) if (
                        small and not other and not build.get("experiment")) else None
                    add(source="build", severity="info" if past_build else "error",
                        message=f"{prefix}{said}", job=build["id"],
                        **({"action": "run.steps"} if past_build
                           else _leads_to(why, "run.steps")),
                        **({"hint": hint} if hint and not past_build else {}),
                        **({"useSize": size} if size else {}),
                        scope="historical" if past_build else "current")

    # What the check before the layout left without a time. A build that ended later says it itself.
    gaps = timing.pop("gaps", None) if timing else None
    if gaps and timing["state"] != "stale" and not (
            whole and whole.get("buildEvidence") and ended(whole) > ended(timed)):
        add(id=f"build-{timed['id']}-constraints", source="build", severity="warning",
            message=f"{timing_check.LABEL}: {gaps[0]}", job=timed["id"], check="constraints",
            action="tools.timing", hint=gaps[1])

    # What the lint found, and the clock and reset review in the files as they are now.
    lint = next((row for row in results if row["kind"] == "rtl_lint"), None)
    if (lint and lint_run and lint.get("underlying", lint["state"]) == "review"
            and (said := verdict(lint_run, root))):
        located(lint_run, problem_rows.of_lint(said.findings, lint_run, files_now), limit=None)
    checks = {part["mode"]: part for row in results if row["kind"] == "digital_verification"
              for part in row.get("parts") or []}
    for row, run, there in ((checks.get(mode), dict(counted).get(mode), "tools.characterization")
                            for mode in ("cdc", "formal")):
        if not row or row["state"] != "review" or not run or not (said := verdict(run, root)):
            continue
        for item in said.findings:
            here = item.file in files_now
            add(source="simulation", severity=item.severity, message=item.message, job=run["id"],
                code=item.code, **({"hint": item.hint} if item.hint else {}),
                **({"file": item.file, "line": item.line, "action": "open.file"} if here
                   else {"action": there}))

    # Non-ASIC workflows share the same failure feed. Do not infer a passing engineering
    # check by parsing arbitrary log text: link the recorded run and its reports instead.
    for kind in KIND_LABELS:
        if kind in {"simulation", "asic_flow"}:
            continue
        runs = ([(DIGITAL_LABELS.get(mode, KIND_LABELS[kind]), run, (mode, run) in counted)
                 for mode, run in digital] if kind == "digital_verification"
                else [(KIND_LABELS[kind], latest(kind), kind in kinds)])
        for label, recorded, wanted in runs:
            if (not recorded or recorded.get("status") not in {"failed", "cancelled"}
                    or recorded.get("stage") == UNOWNED_STAGE):
                continue
            why = failures.recorded(recorded)
            past = None if wanted and not old(recorded) else OLD_FAILURE if wanted else NOT_ASKED
            if kind == "rtl_lint" and recorded["status"] == "failed" and (
                    errors := _reported(recorded, files_now)[0]):
                located(recorded, errors, past)
                continue
            undecided = not past and proof_words.ending(recorded) == "not_decided"
            add(**{"source": "simulation",
                   "severity": "warning" if undecided else
                   "error" if recorded["status"] == "failed" and not past else "info",
                   "message": f"{label}: {proof_words.error_of(recorded) or recorded['status']}",
                   "job": recorded["id"], "scope": "historical" if past else "current",
                   **_leads_to(why, _places(project, recorded) or "run.open"),
                   "hint": past or why.hint or proof_words.again(recorded) or
                   "Open the recorded outputs and technical log; "
                   "correct the reported cause before rerunning.",
                   # What stands wrong in a line is a fault, also for a proof that never began.
                   **({"kind": "undecided"} if undecided else
                      {"kind": "broken"} if not past and problem_rows.SYNTAX.search(why.message)
                      else {}),
                   **({} if past else home(why.message))})

    for message, point in points.items():
        if message not in told and not point.get("known"):
            add(source="design", **{key: value for key, value in point.items()
                                    if value is not None})

    if damaged:
        count = "1 saved run" if len(damaged) == 1 else f"{len(damaged)} saved runs"
        add(source="results", severity="info", message=f"{count} could not be read and "
            f"{'is' if len(damaged) == 1 else 'are'} left out: "
            + ", ".join(sorted(damaged)[:5]) + (", …" if len(damaged) > 5 else "")
            + ". Nothing was deleted; the files are in .wafersmith/runs.")

    # Results recorded on other files or settings.
    for result in results:
        if result["state"] == "stale":
            add(source="results", severity="info", message=f"{result['label']}: {result['detail']}"
                if result is simulated and several else f"{result['label']} is out of date: "
                f"{result['staleReason']}.", job=result.get("job"),
                action="run.simulate" if result["kind"] == "simulation" else
                "run.build" if result["kind"] == "asic_flow" else "run.open")

    guide = chip_guide(project, projects, simulated if several else None)
    workbench, damaged_files = _workbench(project, projects)
    for path, words in damaged_files:
        add(source="target", severity="info", action="tools.microfabrication", file=path,
            message=f"The {words} of the MNT workbench cannot be read.")
    if descriptor.get("microfabrication"):
        from nanomuckd.microfabrication import inspect
        try:
            process = inspect(project, projects)
            unresolved = process["counts"]["unknown"] + process["counts"]["assumed"]
            # True of every such project and no finding, so it is information.
            add(source="target", severity="info", action="tools.microfabrication",
                message=f"Microfabrication process has {unresolved} unconfirmed values. "
                "No fabrication authorization has been established.")
            if target["kind"] == "none":
                target = {"kind": "microfabrication", "title": process["profile"]["name"],
                          "detail": "Exploratory—not approved for fabrication",
                          "action": "tools.microfabrication"}
            if not descriptor.get("design") and not descriptor.get("analog"):
                from nanomuckd.microfabrication_device import device_state, preview
                device = device_state(project, projects)
                if device["configured"]:
                    geometry = preview(project, projects, device["device"])
                    for check in geometry["checks"]:
                        if check["status"] == "failed":
                            add(source="design", severity="error", action="tools.microfabrication",
                                message=f"Mask geometry: {check['label']} — "
                                f"{check['count']} finding(s)", file=device["path"])
                from nanomuckd.microfabrication_coupon_project import (
                    coupon_state,
                    preview_coupon,
                )
                coupon = coupon_state(project, projects)
                if coupon["configured"]:
                    for check in preview_coupon(project, projects, coupon["coupon"])["checks"]:
                        if check["status"] == "failed":
                            add(source="design", severity="error", action="tools.microfabrication",
                                message=f"Test coupon geometry: {check['label']} — "
                                f"{check['count']} finding(s)", file=coupon["path"])
                guide = {"stages": [
                    {"number": 1, "title": "Establish the lab process", "status": "blocked",
                     "detail": f"{unresolved} unknown or assumed values; "
                     "obtain lab rules and review.",
                     "action": "tools.microfabrication", "evidence": None},
                    {"number": 2, "title": "Design exploratory device",
                     "status": "done" if device["configured"] else "todo",
                     "detail": "Saved parameters; check geometry and lab assumptions." if
                     device["configured"] else "Design a thin-film serpentine resistor.",
                     "action": "tools.microfabrication", "evidence": device.get("path")},
                    {"number": 3, "title": "Generate mask review package",
                     "status": "ready" if device["configured"] else "blocked",
                     "detail": "Export exploratory GDS with rule findings and provenance.",
                     "action": "tools.microfabrication", "evidence": None},
                    {"number": 4, "title": "Lab approval and fabrication handoff",
                     "status": "blocked", "detail": "Requires lab-qualified process, complete "
                     "mask checks, approved exposure format, training and authorization.",
                     "action": None, "evidence": None}]}
        except (ProjectError, OSError) as error:
            add(source="target", severity="error", action="tools.microfabrication",
                message=f"Microfabrication process profile: {error}")
            if not descriptor.get("design") and not descriptor.get("analog"):
                guide = {"stages": [
                    {"number": 1, "title": "Repair the process profile", "status": "blocked",
                     "detail": str(error), "action": "tools.microfabrication",
                     "evidence": None}]}
    if (workbench and target["kind"] == "none"
            and not any(descriptor.get(key) for key in ("design", "analog", "layout"))):
        target = {"kind": "microfabrication", "title": next(iter(workbench.values()))["name"],
                  "detail": "Exploratory—not approved for fabrication",
                  "action": "tools.microfabrication"}
    next_stage = next((stage for stage in guide["stages"] if stage["number"] == guide.get("next")
                       or not guide.get("next") and stage["status"] in {"todo", "blocked"}), None)
    order = {"error": 0, "warning": 1, "info": 2}
    test_of = {run["id"]: test.name for test, run, _row in tested if run and several}
    problems[:] = problem_rows.finished(problems, jobs, lambda job: test_of.get(
        job["id"]) or DIGITAL_LABELS.get(
            check_mode(job) or "", KIND_LABELS.get(job.get("kind", ""), "Run")))
    problems.sort(key=lambda item: order.get(item["severity"], 3))
    names = {job["id"]: run_name(job) for job in jobs}
    ending = stopping() if stopping else set()
    for problem in problems:
        if problem.get("job") in names:
            problem["runName"] = names[problem["job"]]
    return {
        "name": descriptor.get("name"), "root": project.root,
        "target": target,
        "technology": {"pdk": asic.get("pdk"), "scl": asic.get("scl"),
                       "clockNs": (asic.get("clock") or {}).get("periodNs"),
                       "clock": timing_check.clock_of(project),
                       "top": (descriptor.get("design") or {}).get("top")},
        "results": results,
        "timingCheck": timing,
        "problems": problems,
        "counts": {severity: sum(item["severity"] == severity for item in problems)
                   for severity in ("error", "warning", "info")},
        "guide": guide["stages"],
        "next": next_stage,
        # The project's runs, newest first (also those from earlier sessions).
        "runs": [{"stopping": job["id"] in ending} | {key: job.get(key) for key in (
            "id", "kind", "status", "stage", "progress", "error", "createdAt", "startedAt",
            "completedAt", "experiment")} | {"runName": run_name(job),
                               "label": KIND_LABELS.get(job.get("kind", ""), job.get("kind")),
                               "partial": timing_check.part_run(job),
                               "toStep": (job.get("runOptions") or {}).get("toStep"),
                               "block": (job.get("runOptions") or {}).get("block"),
                               "support": support_run(job),
                               "accepted": (job.get("buildEvidence") or {}).get("accepted")}
                 | _said(job, root, tests)
                 for job in known[:40]],
        # Runs that came with a copied or moved folder: shown in Results, counted nowhere above.
        "earlierRuns": earlier_runs.count(project),
        "waivers": descriptor.get("waivers") or [],
        "mnt": workbench or None,
    }
