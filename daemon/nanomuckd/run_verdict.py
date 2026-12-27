"""What the report of a finished run says, in one place.

A tool that ended well may still have found something: three warnings, a limit that belongs to
another analysis, a crossing of two clocks. ``verdict`` reads the report beside ``job.json`` once
and answers for the overview, the run list and every window. It imports only ``bench_words``,
``clock_net`` and ``proof_words``, which import nothing of the service: guide, overview and
pipeline all use it. ``failures`` imports the projects, so it is imported where it is needed.

``checked`` is False when the run ended well and nothing was compared with anything: such a run is
finished, not passed. A simulator ends well, too, when the test itself prints that it failed: such
a run has the status "succeeded" and the state "failed". And when it left out rules of the test, no
PASS of the test counts: the state is "review".
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable, Collection, Iterable
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from functools import lru_cache, wraps
from pathlib import Path
from typing import Any

from nanomuckd import bench_words, proof_words, tool_words
from nanomuckd.clock_net import WHY, and_so_on, bridged, memories_said, shown_said

MAX_REPORT_BYTES = 2 * 1024 * 1024
MAX_FINDINGS = 50


def is_open(check: dict[str, Any]) -> bool:
    """A check of an accepted build that a person has to look at: a review finding, or the seal
    ring or metal fill that a whole chip was built without (other builds have no such checks)."""
    return check.get("status") == "review" or (
        check.get("status") == "not_performed" and not check.get("required")
        and check.get("id") in {"seal_ring", "metal_fill"})


@dataclass(frozen=True)
class Finding:
    severity: str
    message: str
    file: str | None = None
    line: int | None = None
    code: str | None = None
    hint: str | None = None


@dataclass(frozen=True)
class Verdict:
    """``state`` is "passed", "review" or, for a simulation whose test says so, "failed";
    ``short`` are a few words for a row of a list."""

    state: str
    detail: str
    checked: bool = True
    counts: dict[str, int] | None = None
    findings: tuple[Finding, ...] = ()
    short: str = ""


NO_REPORT = Verdict("passed", "The report of this run is missing, so its result is not known.",
                    checked=False, short="No report")
REPORTS = {"rtl_lint": "rtl-lint.json", "monte_carlo": "monte-carlo.json",
           "conditions": "cases.json",
           "simulation": "simulation-report.json",
           **dict.fromkeys(("analog_simulation", "post_layout_simulation", "rc_transient"),
                           "checks.json")}
MODES = ("formal", "equivalence", "cdc", "constraints")


def check_mode(job: dict[str, Any]) -> str | None:
    """Which digital check a run is: its id begins with the name."""
    mode = str(job.get("id") or "").partition("-")[0]
    return mode if job.get("kind") == "digital_verification" and mode in MODES else None


def _time(value: Any) -> float:
    try:
        moment = datetime.fromisoformat(value)
        return (moment if moment.tzinfo else moment.replace(tzinfo=UTC)).timestamp()
    except (TypeError, ValueError, OSError, OverflowError):
        return 0.0


def started(job: dict[str, Any]) -> float:
    return _time(job.get("createdAt"))


def ended(job: dict[str, Any]) -> float:
    return _time(job.get("completedAt")) or started(job)


def current_run(jobs: Iterable[dict[str, Any]], *,
                prefix: str | None = None) -> dict[str, Any] | None:
    """The run that speaks for the project now, out of the full runs of one kind: the one that is
    going on, else the one that ended last with a result, else the newest one that was cancelled.
    A cancelled run proves nothing, so it never hides the result before it.

    A record that a stopped service left behind may still read "running". It counts only until a
    run that began later has ended."""
    jobs = [job for job in jobs if prefix is None or str(job.get("id")).startswith(prefix)]
    going = max((job for job in jobs if job.get("status") in {"queued", "running"}),
                key=started, default=None)
    done = max((job for job in jobs if job.get("status") in {"succeeded", "failed"}),
               key=lambda job: (ended(job), started(job)), default=None)
    if going and not (done and started(done) > started(going)):
        return going
    return done or going or max(
        (job for job in jobs if job.get("status") == "cancelled"), key=started, default=None)


def _with_remarks(judge: Callable[..., Verdict | None]) -> Callable[..., Verdict | None]:
    """What was open when the run began (start_checks.remarks) belongs to its result. A module that
    stands in two files: the run took one of them, so it is not plainly passed. Neither is a test
    that did not try the values of the settings (module_parameters.remarks)."""
    @wraps(judge)
    def judged(job: dict[str, Any], root: Path, tests: Collection[str] = ()) -> Verdict | None:
        said, open_ = judge(job, root, tests), job.get("remarks") or []
        if said is None or not open_:
            return said
        doubt = [one.get("text", "") for one in open_ if said.state == "passed"
                 and one.get("id") in {"double", "parameters"}]
        rest = [text for one in open_ if (text := one.get("text", "")) not in doubt]
        # The reason stands first: a line in a list shows the first sentence.
        return replace(said, state="review" if doubt else said.state,
                       detail=" ".join([*doubt, said.detail, *rest]))
    return judged


@_with_remarks
def verdict(job: dict[str, Any], root: Path, tests: Collection[str] = ()) -> Verdict | None:
    """The result of a run that succeeded, from its report. None: no report is made for this kind,
    so its status says all there is. ``tests`` are the project's test files (``bench_files``): a
    check of a simulation can stand in a model beside its test bench."""
    kind, mode = str(job.get("kind")), check_mode(job)
    if kind == "microfabrication":
        return _mask_file(job.get("ruleResults"))
    name = f"{mode}-report.json" if mode else REPORTS.get(kind)
    if name is None:
        return None
    path = Path(root) / ".wafersmith" / "runs" / str(job.get("id")) / name
    try:
        found = path.stat()
    except OSError:
        found = None
    words = _test_words(job, Path(root), tests) if kind == "simulation" else ()
    if found is None:
        # A simulation without limits writes none, and one from before this report had none.
        return _without_limits() if name == "checks.json" else (
            NO_REPORT if kind != "simulation" else _simulation({}, *words) if words else None)
    if found.st_size > MAX_REPORT_BYTES:
        return replace(NO_REPORT, detail="The report of this run is too long to read, so its "
                                         "result is not known.")
    return _judged(mode or kind, str(path), found.st_mtime_ns, found.st_size, words)


@lru_cache(maxsize=512)
def _judged(kind: str, path: str, _changed: int, _size: int, words: tuple = ()) -> Verdict:
    try:
        report = json.loads(Path(path).read_text(encoding="utf-8"))
        return JUDGES[kind](report, *words)
    except (OSError, ValueError, TypeError, KeyError, AttributeError, RecursionError):
        return replace(NO_REPORT, detail="The report of this run cannot be read, so its result is "
                                         "not known.", short="Report not readable")


def _count(number: int, one: str, many: str = "") -> str:
    return f"{number} {one if number == 1 else many or one + 's'}"


def _lint(report: dict) -> Verdict:
    found = report["diagnostics"]
    frames = report.get("blockFrames") or {}
    beside = (f" {_count(frames['count'], 'remark')} about the empty frame of "
              f"{', '.join(frames.get('blocks') or [])} {'is' if frames['count'] == 1 else 'are'} "
              "not counted." if frames.get("count") else "")
    if not found:
        return Verdict("passed", f"RTL lint passed: no warnings.{beside}", counts={"warnings": 0},
                       short="No warnings")
    found = tool_words.once(found)   # a line in ten copies of a module is one mistake
    findings = [Finding("warning" if item.get("severity") == "warning" else "error",
                        str(item.get("message") or "").strip(), item.get("path"),
                        item.get("line") if type(item.get("line")) is int else None,
                        item.get("code")) for item in found[:MAX_FINDINGS]]
    if (more := len(found) - MAX_FINDINGS) > 0:
        findings.append(Finding("info", f"RTL lint: and {more} more. Open its report."))
    said = _count(len(found), "warning")
    return Verdict("review", f"RTL lint found {said}. "
                   f"{'It stands' if len(found) == 1 else 'They stand'} in Problems.{beside}",
                   counts={"warnings": len(found)}, findings=tuple(findings), short=said)


RULE_STATES = ("passed", "review", "failed", "notRun")


def rule_results(checks: Iterable[dict[str, Any]]) -> dict[str, int]:
    """The rules of a mask set in numbers, for the record of its export. "review": no finding, but
    the lab has not confirmed the value."""
    checks = list(checks)
    states = ["notRun" if item["status"] == "not_run" else item["status"] for item in checks]
    return {**{state: states.count(state) for state in RULE_STATES},
            "findings": sum(item["count"] for item in checks if item["status"] == "failed")}


def rules_said(results: dict[str, int]) -> str:
    passed, review, failed, not_run = (results[state] for state in RULE_STATES)
    if not (total := passed + review + failed + not_run):
        return "No rules were checked: this mask set has none."
    if passed == total:
        return f"All {total} rules passed." if total > 1 else "The rule passed."
    said = []
    if failed:
        said.append(f"{_count(failed, 'rule')} failed with "
                    f"{_count(results['findings'], 'finding')}.")
    if not_run:
        said.append(f"{_count(not_run, 'rule was', 'rules were')} not checked.")
    if review:
        said.append(f"{_count(review, 'rule has', 'rules have')} no finding, but the lab has not "
                    f"confirmed {'its value' if review == 1 else 'their values'}.")
    if passed:
        said.append(f"{_count(passed, 'rule')} passed.")
    return " ".join(said)


def _mask_file(results: Any) -> Verdict | None:
    """The export of a mask set. Its record holds the numbers; the other exports have none."""
    counts = results if isinstance(results, dict) else {}
    if any(type(counts.get(key)) is not int or counts[key] < 0
           for key in (*RULE_STATES, "findings")):
        return None
    checked = counts["passed"] + counts["review"] + counts["failed"] > 0
    short = (f"{_count(counts['failed'], 'rule')} failed" if counts["failed"] else
             "Nothing checked" if not checked else
             "No rule failed" if counts["review"] or counts["notRun"] else "Rules passed")
    return Verdict("review", f"The mask file is written and read back. {rules_said(counts)} "
                             "Not approved for fabrication.", checked=checked, short=short)


def _without_limits() -> Verdict:
    return Verdict("passed", "The simulation finished. The project has no limits, so nothing was "
                             "checked.", checked=False, short="Nothing checked")


def _limits(report: dict) -> Verdict:
    checks, skipped = report["checks"], report.get("skipped") or []
    counts = {"limits": len(checks), "passed": sum(bool(item["passed"]) for item in checks),
              "notChecked": len(skipped)}
    if not checks:
        if not skipped:
            return _without_limits()
        return Verdict("passed", "The simulation finished. "
                       + ("Its limit belongs" if len(skipped) == 1 else
                          f"Its {len(skipped)} limits belong")
                       + " to another kind of analysis, so nothing was checked.",
                       checked=False, counts=counts, short="Nothing checked")
    good = f"{counts['passed']} of {_count(len(checks), 'limit')} passed"
    return Verdict("passed" if counts["passed"] == len(checks) else "review",
                   f"{good}.{_of_another_kind(len(skipped))}", counts=counts, short=good)


def _of_another_kind(limits: int) -> str:
    return "" if not limits else (
        f" {_count(limits, 'limit')} {'belongs' if limits == 1 else 'belong'} to another kind of "
        f"analysis and {'was' if limits == 1 else 'were'} not checked.")


def _cases(report: dict) -> Verdict:
    """Every combination of corner, temperature and supply (adapters/conditions.py)."""
    counts = {name: int(report["counts"][name]) for name in (
        "cases", "outside", "notSolved", "notChecked")}
    inside = counts["cases"] - counts["outside"] - counts["notSolved"]
    said = f"{inside} of {_count(counts['cases'], 'case')} inside the limits"
    return Verdict("passed" if inside == counts["cases"] else "review",
                   f"{said}.{_of_another_kind(counts['notChecked'])}", counts=counts, short=said)


def _samples(report: dict) -> Verdict:
    inside, samples = int(report["passed"]), int(report["samples"])
    if (same := report.get("noSpread")) and inside == samples:
        return Verdict("passed", str(same), checked=False,
                       counts={"samples": samples, "passed": inside}, short="No spread")
    limits = [one.get("limits") for one in (report.get("summary") or {}).values()]
    # A report of an earlier version does not say which limits there were.
    if limits and all(one is not None and not any(value is not None for value in one.values())
                      for one in limits):
        return Verdict("passed", f"{_count(samples, 'sample')} measured. No limits are set, so "
                       "nothing was checked.", checked=False, counts={"samples": samples},
                       short="Nothing checked")
    said = f"{inside} of {_count(samples, 'sample')} inside the limits"
    return Verdict("passed" if inside == samples else "review", f"{said}.",
                   counts={"samples": samples, "passed": inside}, short=said)


HOW_TO_SAY = ('Let it call $fatal(1, "what is wrong") when a value is wrong, and print PASS at the '
              "end.")


def bench_files(descriptor: dict[str, Any]) -> tuple[str, ...]:
    """The test files on the project's list, for ``verdict``."""
    return tuple(str(name).replace("\\", "/").removeprefix("./")
                 for name in (descriptor.get("design") or {}).get("testbenches") or [])


@lru_cache(maxsize=8)
def _record(path: str, _changed: int, _size: int) -> dict[str, Any]:
    try:
        saved = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError, RecursionError):
        saved = None
    return saved if isinstance(saved, dict) else {}


_SPOKEN: dict[tuple, tuple] = {}   # a finished run says the same at every look, and logs are long


def _test_words(job: dict[str, Any], root: Path, tests: Collection[str]) -> tuple:
    """What the test said of itself, for ``_simulation``. Empty: its lines are not known."""
    if not job.get("logs"):  # the pipeline keeps the records without them
        path = root / ".wafersmith" / "runs" / str(job.get("id")) / "job.json"
        try:
            found = path.stat()
        except OSError:
            return ()
        job = _record(str(path), found.st_mtime_ns, found.st_size)
    if not (logs := job.get("logs")):
        return ()
    key = (str(root), job.get("id"), job.get("completedAt"), len(logs), logs[-1])
    if (known := _SPOKEN.get(key)) is None:
        if len(_SPOKEN) >= 512:
            _SPOKEN.clear()
        from nanomuckd.failures import ignored

        lines, names = bench_words.printed(job), job.get("inputFingerprint") or ()
        known = _SPOKEN[key] = () if lines is None else (
            bench_words.said(lines), _rules_ignored(ignored(logs, names)))
    if not known:
        return ()
    said, left_out = known
    return (said, said is not None or bench_words.can_stop(root, job, tests),
            len(logs) >= bench_words.LINES_KEPT, left_out)


def _rules_ignored(found: list[dict[str, Any]]) -> Verdict | None:
    """What it means that the simulator left out these rules of the test; None without any. It can
    also leave out a call that switches a rule or a variable. That is no rule, and no pass either.
    """
    if not found:
        return None
    from nanomuckd.failures import CALLS, IGNORED, WRITE_LIMITS

    calls = [item for item in found if item.get("call") in CALLS]
    rules = [item for item in found if item not in calls]
    codes, names = [item["code"] for item in rules], [item["call"] for item in calls]
    kinds, one = list(dict.fromkeys(names)), len(rules) + len(calls) == 1
    said = and_so_on([_count(codes.count(code), *IGNORED.get(code, ("rule",)))
                      for code in dict.fromkeys(codes)] + [
        _count(names.count(call), f"call of {call}", f"calls of {call}") for call in kinds])
    place = next((f"{item['file']}, line {item['line']}" for item in [*rules, *calls]
                  if item.get("file") and item.get("line")), None)
    where = "" if place is None else f": {place}" if one else f", the first in {place}"
    means = []
    if rules:
        broken = f"the rule{'s' * (len(rules) > 1)}" if calls else "it" if one else "them"
        means.append(f"The random values can break {broken}")
    if calls:
        left, kept = ([] if call not in kinds else [CALLS[call][names.count(call) > 1]]
                      for call in ("constraint_mode", "rand_mode"))
        means.append(f"The call{'s do' if len(calls) > 1 else ' does'} nothing"
                     f"{':' if left else ', so'} {', and '.join([*left, *kept])}")
    todo = WRITE_LIMITS if rules else " ".join(CALLS[call][2] for call in kinds)
    return Verdict("review", f"The simulator ignored {said}{where}. {'. '.join(means)}"
                   f"{'. This' if calls else ', so this'} run does not count as passed. {todo}",
                   checked=False, short="Rules ignored" if rules else "Calls ignored")


def _simulation(report: dict, said: bench_words.Said | None = None, stops: bool | None = True,
                cut: bool = False, left_out: Verdict | None = None) -> Verdict:
    """``stops``: a silent test could have stopped the simulator, which ended without an error.
    ``left_out``: the ignored rules by the log, for a report that does not name them."""
    notes = [str(note) for note in report.get("frames") or []]
    line = said.line[:200] if said else ""
    if said and said.state == "failed":
        end = "" if line.endswith((".", "!", "?")) else "."
        text = f"The test says that it failed: {line}{end}"
        return Verdict("failed", " ".join([text, *notes]), findings=(Finding(
            "error", text, hint="Open Run output and read what the test printed before this line."),
            ), short="The test says that it failed")
    if left_out := _rules_ignored(report["ignored"]) if "ignored" in report else left_out:
        return replace(left_out, detail=" ".join([left_out.detail, *notes]))
    if cut:
        notes.append(f"The log is long: only its last {bench_words.LINES_KEPT} lines were read.")
    if said and said.state == "unsure":
        then = f' and then "{said.later[:200]}"' if said.later else ""
        return Verdict("passed", " ".join([
            f'Finished. The test printed "{line}"{then}. NanoMuck cannot tell from this whether it '
            f"passed. {HOW_TO_SAY}", *notes]), checked=False, short="Result not clear")
    if not said and not stops:
        return Verdict("passed", " ".join([
            "Finished. The test did not say whether it passed.",
            *([] if stops is None else [HOW_TO_SAY]), *notes]),
            checked=False, short="The test did not say")
    good = ["RTL simulation passed."]
    if last := str(report.get("lastLine") or "").strip():
        good.append(f"Last line of the test: {last}{'' if last.endswith(('.', '!', '?')) else '.'}")
    return Verdict("passed", " ".join([*good, *notes]))


def _proof(report: dict, good: str) -> Verdict:
    if report["passed"] is not True:
        return Verdict("review", "The report does not say that the check passed.")
    return Verdict("passed", good + _not_inside(report))


def _rules(report: dict) -> Verdict:
    if report["passed"] is not True or not isinstance(report.get("rules"), list):
        return _proof(report, "The formal check passed.")  # an earlier version names no rules
    said = proof_words.judged(report)
    return Verdict(**{**said, "findings": tuple(Finding(**item) for item in said["findings"])})


def _not_inside(report: dict) -> str:
    own = report.get("ownBlocks") or []
    return f" {', '.join(own)}: not looked inside." if own else ""


INPUT_CLOCKS = "Project settings, Digital verification, Clock of each input"


def _open_resets(report: dict) -> list[dict]:
    """The asynchronous resets that do not end in step with the clock of their register, each once.
    A report of an earlier version says only which pairs of registers bring a reset to a clock."""
    released = [item["releaseBits"] for item in report.get("resetSynchronizerCandidates") or []]
    stages = {item[stage] for item in report.get("resetSynchronizerCandidates") or []
              for stage in ("firstStage", "secondStage")}
    found: dict[tuple, dict] = {}
    for item in report.get("resets") or []:
        if item["kind"] != "SRST" and not item.get(
                "inStep", item["cell"] in stages or item["bits"] in released):
            # A net without a name is said by its register, which can have two of them.
            net = [item["register"]] if item.get("register") and not item.get("reset") else (
                item["bits"])
            own_words = item["ends"] if item.get("ends") in {"clock", "logic"} else None
            found.setdefault((*net, own_words), item)
    return list(found.values())


def _reset_point(item: dict) -> Finding:
    file, line = _source(item.get("source"))
    name = (f"The reset {item['reset']}" if item.get("reset") else
            f"The reset of the register {item.get('register', item['cell'])}")
    clock = f"the clock {item['clock']}" if item.get("clock") else "its clock"
    said, todo = {
        "clock": (f"{name} comes from another clock and works on a register of {clock}.",
                  f"Bring its end to {clock} with two registers in a row that work with {clock}."),
        "logic": (f"{name} is made by logic, and logic can switch for a moment while its inputs "
                  "change. That resets, too.", "Let a register give the reset."),
    }.get(item.get("ends"), (
        f"{name} ends at any time, not in step with the clock.",
        "Bring its end to the clock with two registers in a row, or make sure that the clock "
        "stands still while it ends."))
    return Finding("warning", said, file, line, "reset", todo)


def _unknown_cells(report: dict) -> list[dict]:
    """What the review cannot read, each once: the words of a memory can be latches of one name."""
    own = report.get("ownBlockInstances") or []
    named = {item["cell"]: item for item in report.get("notRead") or []}
    cells = sorted(set(report.get("unsupportedCells") or []) - set(own))
    found = [{**named.get(cell, {}), "name": named.get(cell, {}).get("name", cell)}
             for cell in cells]
    return list({(item["name"], item.get("file"), item.get("line")): item
                 for item in found}.values())


def _cell_point(item: dict) -> Finding:
    """One thing that the review cannot read. Reports of earlier versions have only its name."""
    name = item["name"]
    said = {
        "latch": (f"{name} is a latch. It has no clock, so the review cannot say when it changes.",
                  "Often it is an accident: an if without else. Give it a value in every case, or "
                  "write it in a block with a clock."),
        "memory": (f"The memory {name} is written without a clock, so the review cannot say when "
                   "its contents change.", "Write it in a block with a clock."),
    }.get(item.get("kind"), (
        f"The review cannot read {name}, so nothing is known about the clocks in it.",
        "Check by hand which clock its signals belong to." if item.get("kind") else
        "This run is from an earlier version. Run it again: the review reads memories now."))
    return Finding("warning", said[0], item.get("file"), item.get("line"), "cell", said[1])


def _memory_point(item: dict) -> Finding:
    """A memory that is written with one clock and read with another: right only in a FIFO or when
    it stands still, and the structure does not tell."""
    links = item.get("synchronised") or []
    both = len({link["to"] for link in links}) > 1
    plain = [link["signal"] for link in links if link["bits"] > 1 and not link["gray"]]
    writers = item["writeClocks"]
    said = (f"The memory {item['memory']} is written with the clock{'s' * (len(writers) > 1)} "
            + and_so_on(writers)
            + (f" and read with the clock {item['readClock']}." if item["readClock"] else "."))
    if plain:
        todo = (f"Send {and_so_on(plain)} over in Gray code. Then check that a word is read only "
                "after it was written.")
    elif both:
        todo = ("You have to judge this one. It is right when a word is read only after it was "
                "written: check the signals for full and empty.")
    else:
        todo = ("This is right only when the memory stands still while it is read. Else use a FIFO "
                "that sends both pointers over in Gray code, each through two registers in a row.")
    bridge = bridged(item)
    return Finding("warning", f"{said} {bridge[0].upper()}{bridge[1:]}.", item.get("file"),
                   item.get("line"), "memory", todo)


def _crossing_hint(item: dict) -> str:
    bits = item.get("bits") or 1
    if item.get("shownBy"):
        return f"{shown_said(item['signal'], item['second'], item['shownBy'])}."
    if not item.get("synchronizerCandidate"):
        why = WHY[item["why"]][1].format(item.get("signal") or "it") if item.get("why") else ""
        return (f"{why} Take one bit over with two registers in a row, several bits with a "
                "handshake or a FIFO.").lstrip()
    if bits == 1:
        return ("Two registers in a row take it over. Check that it is one single bit, not a part "
                "of a number.")
    if item.get("gray"):
        return (f"Two registers in a row take its {bits} bits over, and they are in Gray code. "
                "Check that the number behind it moves by one step at a time.")
    return (f"Two registers in a row take its {bits} bits over, and no Gray code was found. The "
            "bits can arrive one clock apart: when they are one number, a wrong one can be read. "
            "Then use Gray code or a handshake.")


def _source(place: Any) -> tuple[str | None, int | None]:
    """File and line of a place as Yosys writes it: src/a.sv:12.3-14.6"""
    found = re.match(r"([^|]+?):(\d+)", place) if isinstance(place, str) else None
    return (found[1], int(found[2])) if found else (None, None)


def _some(names: list[str]) -> str:
    return ", ".join(names[:5]) + (f" and {len(names) - 5} more" if len(names) > 5 else "")


def _review_points(report: dict) -> list[Finding]:
    """What the clock and reset review found, one sentence and one thing to do for each point.
    "info" is a remark that does not count: a review of nearly every design has it."""
    points = []
    for item in report["crossings"]:
        file, line = _source(item.get("source"))
        come = " and ".join(item.get("from") or [])
        said = (f"{item['signal']} works with the clock {item['clock']} and takes a value "
                f"{come}." if item.get("signal") and item.get("clock") and come else
                "A signal goes from one clock to another"
                + (f", at the register {item['cell']}." if item.get("cell") else "."))
        points.append(Finding(
            "warning", said, file, line, "crossing", _crossing_hint(item)))
    points += [_memory_point(item) for item in report.get("memoryCrossings") or []]
    points += [_reset_point(item) for item in _open_resets(report)]
    for text in report.get("configurationFindings") or []:
        unknown = re.fullmatch(r"Unknown clock domain (\S+) for (\S+)", text)
        wrong = re.fullmatch(r"Domain declaration is not an input: (\S+)", text)
        points.append(Finding(
            "warning", f"The settings give {unknown[2]} the clock {unknown[1]}, which is no input "
            "of the design." if unknown else f"The settings give {wrong[1]} a clock, and it is no "
            "input of the design." if wrong else text, code="setting",
            hint=f"Correct it in {INPUT_CLOCKS}."))
    points += [_cell_point(item) for item in _unknown_cells(report)]
    points += [Finding("warning", f"{item['register']} has a start value and no "
                       f"{'sure reset' if item.get('maybe') else 'reset'}. A chip does not load "
                       "start values.", item.get("file"), item.get("line"),
                       "start-value", "Set the value in the reset.")
               for item in report.get("startValues") or []]
    if bare := report.get("withoutReset"):
        one = len(bare) == 1
        points.append(Finding(
            "warning", f"{and_so_on([item['register'] for item in bare])} "
            f"{'has' if one else 'have'} no reset, and other registers have one. After power-up "
            f"{'it' if one else 'they'} can have any value, and nothing sets "
            f"{'it' if one else 'them'}.", bare[0].get("file"), bare[0].get("line"), "no-reset",
            f"Give {'it' if one else 'them'} a value in the reset. It may stay so when every value "
            "is right to begin with, as in a counter that only makes a light blink."))
    resets = {item.get("reset") for item in report.get("resets") or []}
    if inputs := [name for name in report.get("unclassifiedInputs") or [] if name not in resets]:
        clock = next(iter((report.get("proposedInputDomains") or {}).values()), None)
        points.append(Finding(
            "info", f"No clock is named for {_count(len(inputs), 'input')}: {_some(inputs)}. The "
            f"review cannot say if {'it changes' if len(inputs) == 1 else 'they change'} in step "
            "with the clock.", code="input",
            hint=f"This design has one clock. Choose {clock} for each input that changes in step "
                 f"with it, and async for a button or a switch: {INPUT_CLOCKS}." if clock else
                 f"Name it in {INPUT_CLOCKS}: the clock port, or async for a button or a "
                 "switch."))
    if said := memories_said(report):
        points.append(Finding("info", f"{said}.", code="memory"))
    if own := report.get("ownBlocks"):
        points.append(Finding("info", f"The review did not look inside {and_so_on(own)}: only the "
                              "pins are known.", code="block"))
    return points


def _draft_points(report: dict) -> list[Finding]:
    """What the draft of the timing constraints leaves out."""
    asic = "Project settings, Digital ASIC build"
    known = {"No clock configured in asic.clock":
             ("No clock is set, so the draft has none.", f"Set it in {asic}."),
             "Configured clock is not a top-level input":
             ("The clock in the settings is no input of the top module, so the draft has none.",
              f"Correct its name in {asic}."),
             "Clock port needs manual Tcl quoting; no SDC generated":
             ("The name of the clock has special characters, so the draft has no clock.",
              "Write its create_clock line by hand.")}
    points, open_ports = [], []
    for text in report.get("findings") or []:
        if text in known:
            points.append(Finding("warning", known[text][0], code="clock", hint=known[text][1]))
        elif text.startswith("Cannot constrain unknown, bidirectional or clock port: "):
            points.append(Finding(
                "warning", f"The delay for {text.rpartition(': ')[2]} is left out: it is no plain "
                "input or output of the design.", code="delay",
                hint="Remove it in Project settings, Digital verification, Times outside the "
                     "chip."))
        elif text.startswith("No delay budget declared for "):
            open_ports.append(text.removeprefix("No delay budget declared for "))
    if open_ports:
        points.append(Finding(
            "info", f"No delay is set for {_count(len(open_ports), 'pin')}: {_some(open_ports)}.",
            code="delay", hint="Say in Project settings, Digital verification, Times outside the "
            "chip, how much time the parts around the chip need."))
    return points


def _cut(points: list[Finding], name: str) -> list[Finding]:
    if (more := len(points) - MAX_FINDINGS) <= 0:
        return points
    return [*points[:MAX_FINDINGS], Finding("info", f"{name}: and {more} more. Open its report.")]


def report_items(mode: str, report: dict) -> list[dict[str, Any]]:
    """The points of a review or a draft as its window lists them, for the report of the run."""
    points, name = ((_review_points(report), "Clock and reset review") if mode == "cdc"
                    else (_draft_points(report), "Draft constraints"))
    return [{"severity": item.severity, "text": item.message, "file": item.file,
             "line": item.line, "todo": item.hint, "code": item.code}
            for item in _cut(points, name)]


def _crossings(report: dict) -> Verdict:
    """The review reads the structure only: what it found, a person has to look at."""
    parts = [(len(report["crossings"]), "crossing", ""), (len(_open_resets(report)), "reset", ""),
             (len(report.get("configurationFindings") or []), "setting", ""),
             (len(_unknown_cells(report)), "cell the review cannot read",
              "cells the review cannot read"),
             (len(report.get("startValues") or []), "start value without a reset",
              "start values without a reset"),
             (len(report.get("withoutReset") or []), "register without a reset",
              "registers without a reset"),
             (len(report.get("memoryCrossings") or []), "memory between two clocks",
              "memories between two clocks")]
    beside = _not_inside(report)
    counts = {"crossings": parts[0][0], "resets": parts[1][0], "settings": parts[2][0],
              "unknownCells": parts[3][0], "startValues": parts[4][0],
              "withoutReset": parts[5][0], "memories": parts[6][0]}
    named = [_count(*part) for part in parts if part[0]]
    if not named:
        looked = f" {said}." if (said := memories_said(report)) else ""
        return Verdict("passed", f"Clock and reset review: nothing found.{looked} It reads the "
                       f"structure and is no proof.{beside}", counts=counts, short="Nothing found")
    said = " and ".join([", ".join(named[:-1]), named[-1]] if len(named) > 1 else named)
    points = [item for item in _review_points(report) if item.severity == "warning"]
    if not isinstance(report.get("items"), list):  # it names cells of the netlist, not signals
        points = [Finding("warning", f"Clock and reset review: {said} to look at. This run is "
                          "from an earlier version.", code="review",
                          hint="Run it again to see where.")]
    return Verdict("review", f"Clock and reset review: {said} to look at.{beside}", counts=counts,
                   findings=tuple(_cut(points, "Clock and reset review")),
                   short=f"{said} to look at")


def _draft(report: dict) -> Verdict:
    report.get("scope")  # an answer that is no object is a damaged report
    return Verdict("passed", "A draft of the timing constraints is written. Read it before you use "
                             "it.", checked=False, short="Draft written")


JUDGES = {
    "rtl_lint": _lint, "monte_carlo": _samples, "conditions": _cases, "simulation": _simulation,
    **dict.fromkeys(("analog_simulation", "post_layout_simulation", "rc_transient"), _limits),
    "formal": _rules,
    "equivalence": lambda report: _proof(report, "Both circuits do the same."),
    "cdc": _crossings, "constraints": _draft,
}
