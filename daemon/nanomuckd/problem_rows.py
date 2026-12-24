"""One entry for one problem, and which kind of problem it is.

A mistake in a line is met again by every tool that reads the file: the simulation, the lint and
a proof. Problems lists it once, in the words of the newest of these runs; ``seen`` names the runs.

The kind says what the entry means, whatever its colour is. The window has one word for each
(app/src/ide/resultWords.ts).
"""

from __future__ import annotations

import re
from collections.abc import Callable, Iterable, Mapping
from typing import Any

from nanomuckd import proof_words
from nanomuckd.failures import Reason, diagnostics, missing_module
from nanomuckd.freshness import FILES_CHANGED
from nanomuckd.run_verdict import Finding, started

MEANING = {
    "broken": "Something is wrong, or a run stopped at it.",
    "undecided": "A check ended without an answer: nothing is wrong, and nothing is sure.",
    "tool": "A tool could not check this, so nothing is said about it.",
    "warning": "A tool found something that is often a mistake.",
    "judge": "A person has to look at it and decide.",
    "note": "Only to know, or about an older state of the project.",
}
# A proof that did not end with a broken rule (proof_words.ending).
ENDINGS = {"not_decided": "undecided", "not_checked": "tool"}
# Findings of the clock and reset review and of a proof (run_verdict.py): what the review could not
# read, and what can be right on purpose.
NOT_READ, JUDGED = {"cell"}, {"crossing", "reset", "memory", "review", "rule", "cover"}
CHANGED = ("The file has changed since this run, so this line may be right by now. Run it again to "
           "know.")
OLD_SETTINGS = "The settings have changed since this run. Run it again."
SYNTAX = re.compile(r"\bsyntax error\b", re.IGNORECASE)
NO_MODULE = re.compile(r"Module ([A-Za-z_][\w$]*) is not defined in any source")
QUOTED = re.compile(r"'(?:[^'\s.]+\.)+([^'\s.]+)'")
# Only what a tool says about a line of the text is the same thing again. A finding of a build has a
# button and an acceptance of its own.
SOURCES = {"simulation", "design"}


def kind_of(problem: Mapping[str, Any], run: Mapping[str, Any] | None = None) -> str:
    """``run``: the record of the run that this problem is about."""
    run, code = run or {}, problem.get("code")
    if problem["severity"] == "info":
        return "note"
    if problem.get("check"):
        checks = (run.get("buildEvidence") or {}).get("checks") or []
        if any(item.get("id") == problem["check"] and item.get("status") == "missing"
               for item in checks):
            return "tool"
    if problem["severity"] == "warning":
        return "judge" if problem.get("waivable") or code in JUDGED else (
            "tool" if code in NOT_READ else "warning")
    return ENDINGS.get(proof_words.ending(dict(run)) or "", "broken")


def _subject(problem: Mapping[str, Any]) -> tuple[Any, ...] | None:
    """What a problem is about; None: it is never the same as another."""
    if problem.get("source") not in SOURCES or problem.get("check"):
        return None
    said, code = problem["message"], problem.get("code")
    file, line = problem.get("file"), problem.get("line")
    found = NO_MODULE.search(said)
    if module := found[1] if found else missing_module(said):
        return "module", module
    if not file or not line:
        return None
    if SYNTAX.search(said) and problem["severity"] == "error":
        return "syntax", file, line
    # The top module of a run stands in front of every name: 'cpu_tb.dut.carry' and 'cpu.carry'.
    return code, file, line, QUOTED.sub(r"'\1'", said) if code else said


def one_per_problem(problems: list[dict[str, Any]],
                    runs: Mapping[str, tuple[float, str]]) -> list[dict[str, Any]]:
    """``runs``: when each run started, and the name of its kind."""
    def about_the_run(problem: dict[str, Any]) -> bool:
        """True for "Formal check: ...": it says how a run ended, and little about the line."""
        label = runs.get(problem.get("job") or "", (0.0, ""))[1]
        return bool(label) and problem["message"].startswith(f"{label}: ")

    def counts(problem: dict[str, Any]) -> tuple[bool, bool, bool, float]:
        """The newest run decides, but never a warning over the error that stopped another run, and
        never the end of a run over what a tool said about the line itself."""
        return (problem["scope"] == "current", problem["severity"] == "error",
                not about_the_run(problem), runs.get(problem.get("job") or "", (0.0, ""))[0])

    groups: dict[Any, list[dict[str, Any]]] = {}
    for at, problem in enumerate(problems):
        groups.setdefault(_subject(problem) or at, []).append(problem)
    kept = []
    for same in groups.values():
        same = sorted(same, key=counts, reverse=True)
        first = same[0]
        # An entry of now does not name a run on an older file: that one said it about other lines.
        same = [item for item in same if item["scope"] == first["scope"]]
        for item in same[1:]:
            for key in ("hint", "loop", "useFile", "useFor", "useTop", "job", "code"):
                if item.get(key) and not first.get(key) and not (
                        key == "hint" and about_the_run(item)):
                    first = {**first, key: item[key]}
        jobs = list(dict.fromkeys(item["job"] for item in same if item.get("job")))
        if len(jobs) > 1:
            first = {**first, "seen": [{"job": job, "label": runs.get(job, (0.0, "Run"))[1]}
                                       for job in jobs]}
        kept.append(first)
    return kept


def finished(problems: list[dict[str, Any]], jobs: Iterable[dict[str, Any]],
             label: Callable[[dict[str, Any]], str]) -> list[dict[str, Any]]:
    """The entries as the window shows them: each with its kind, and each problem once."""
    by_id = {job["id"]: job for job in jobs}
    for problem in problems:
        problem.setdefault("kind", kind_of(problem, by_id.get(problem.get("job") or "")))
    return one_per_problem(problems, {name: (started(job), label(job))
                                      for name, job in by_id.items()})


def of_lint(findings: Iterable[Finding], run: Mapping[str, Any],
            files_now: Mapping[str, str]) -> list[Reason]:
    """The findings of a lint as the simulator's. Its report has no way of a loop; the log has."""
    ways = {(item.file, item.line, item.message): item
            for item in diagnostics(run.get("logs") or [], files_now) if item.loop}
    rows = []
    for item in findings:
        there = ways.get((item.file, item.line, item.message))
        file = item.file if item.file in files_now else None
        rows.append(Reason(item.message, file, item.line if file else None,
                           item.hint or (there and there.hint), severity=item.severity,
                           code=item.code, loop=there.loop if there else ()))
    return rows


def read_now(job: Mapping[str, Any] | None, files_now: Mapping[str, str]) -> set[str]:
    """The files that this run read to its end as they are now: what it does not say about them is
    not there any more."""
    if not job or job.get("status") != "succeeded":
        return set()
    read = job.get("inputFingerprint")
    named = {word for command in job.get("commands") or [] if isinstance(command, list)
             for word in command}
    return {name for name, seen in read.items() if name in named and seen == files_now.get(name)
            } if isinstance(read, dict) else set()


def changed(job: Mapping[str, Any], files_now: Mapping[str, str]) -> set[str]:
    """The files that are not as this run read them. Only in these can another tool find a problem
    repaired: in a file that is the same, it does not see what this run saw."""
    read = job.get("inputFingerprint")
    return {name for name, seen in read.items() if seen != files_now.get(name)
            } if isinstance(read, dict) else set()


def of_the_text(item: Reason) -> bool:
    """True for what a compiler says about the text itself, so that another one can settle it. What
    a test found while it ran is not of this kind."""
    return bool(item.code or SYNTAX.search(item.message))


def aged(job: Mapping[str, Any], file: str | None, files_now: Mapping[str, str],
         stale: str | None) -> str | None:
    """Why a finding about ``file`` may be over by now. None: this file is as the run read it.
    ``stale``: why the whole run is out of date."""
    if not stale:
        return None
    if stale != FILES_CHANGED:
        return OLD_SETTINGS
    read = job.get("inputFingerprint")
    same = file and isinstance(read, dict) and read.get(file) and read[file] == files_now.get(file)
    return None if same else CHANGED
