"""What the tests of a project say together.

Each test keeps an answer of its own, from the run that counts for it. The simulation of a project
with several tests is one row in the overview, and the guide, the question before a build and the
page of the build read this row: it is passed only when every test has passed and really checked
something. This module gets finished rows (``overview.simulation_rows`` makes them) and reads no
file, except for ``number_again``.
"""

from __future__ import annotations

from collections.abc import Iterable
from pathlib import Path
from typing import Any

from nanomuckd.models import Job
from nanomuckd.project_tests import (
    ProjectTest,
    descriptor_of,
    has_settings_of,
    number_of,
    owner_of,
    tests_of,
)
from nanomuckd.run_names import KIND_LABELS
from nanomuckd.run_verdict import _time, bench_files, ended, verdict

NAMED = 3   # so many names stand in a sentence
# The state that speaks for all: the first of these that one of the tests has.
WORST = ("failed", "review", "stale", "not_run", "passed")
KEPT = ("job", "status", "createdAt", "completedAt", "waveform", "checked", "underlying",
        "staleReason", "measured")
OF_A_RUN = KEPT[:5]


def runs_of(jobs: Iterable[dict[str, Any]],
            descriptor: dict[str, Any]) -> list[tuple[ProjectTest, list[dict[str, Any]]]]:
    """Each test with its simulations. One of an experiment, one of a test that is not in the
    project any more, and one that somebody started with another random number than the settings of
    now give, speak for none."""
    found = [(test, []) for test in tests_of(descriptor)]
    # To ask it takes time, and most runs are alike.
    owners: dict[str, ProjectTest | None] = {}
    of_now: dict[str, bool] = {}
    for job in jobs:
        if job.get("kind") != "simulation" or job.get("experiment"):
            continue
        kept = job.get("test")
        key = repr([kept.get("name") if isinstance(kept, dict) else kept,
                    job.get("settingsDigest"), job.get("benchId")])
        if key not in owners:
            owners[key] = owner_of(job, descriptor)
        if not (test := owners[key]):
            continue
        if test.settings.get("seed") not in {"new", number_of(job)} and job.get("status") not in {
                "queued", "running"}:
            # One with other settings stays: it is a result that is out of date.
            if key not in of_now:
                of_now[key] = has_settings_of(job, descriptor, test)
            if of_now[key]:
                continue
        found[test.number][1].append(job)
    return found


def number_again(jobs: Iterable[Job], descriptor: dict[str, Any], test: ProjectTest,
                 root: Path) -> int | None:
    """The random number of the last run of this test when that run failed: what went wrong is
    tried again until it passes, also after a correction. ``jobs``: those that have a result,
    newest first."""
    for job in jobs:
        run = job.model_dump(mode="json")
        if runs_of([run], descriptor)[test.number][1]:
            said = None if run["status"] == "failed" else verdict(
                run, root, bench_files(descriptor_of(descriptor, test)))
            failed = run["status"] == "failed" or (said is not None and said.state == "failed")
            return number_of(run) if failed else None
    return None


def part(test: ProjectTest, row: dict[str, Any],
         run: dict[str, Any] | None = None) -> dict[str, Any]:
    """The entry of one test, from the row of its ``run``. A run that was stopped, or that nobody
    has seen the end of, is no result. ``failed`` alone says that a test has failed: it stays so
    after a correction, until the test has run again."""
    said = {"mode": test.name, "label": test.name, "state": row["state"], "failed": False,
            "detail": row["detail"], **{key: row[key] for key in KEPT if key in row}}
    begun, done = (_time((run or {}).get(key)) for key in ("startedAt", "completedAt"))
    if begun and done >= begun:
        said["seconds"] = round(done - begun, 1)
    if number := number_of(run or {}):   # and the simulator, to start it once more as it was
        said |= {"seed": number, "engine": next(iter(run.get("toolVersions") or {}), None)}
    if row.get("status") == "cancelled" or row.get("stage"):   # only a lost run has one here
        how = "stopped" if row.get("status") == "cancelled" else "interrupted"
        for key in ("checked", "underlying", "staleReason"):
            said.pop(key, None)
        return {**said, "state": "not_run", "detail": f"It was {how}. Run it again."}
    said["failed"] = "failed" in {row["state"], row.get("underlying")}
    return said


def some_names(parts: list[dict[str, Any]]) -> str:
    names = [part["label"] for part in parts]
    if len(names) > NAMED:
        return f"{', '.join(names[:NAMED])} and {len(names) - NAMED} more"
    return f"{', '.join(names[:-1])} and {names[-1]}" if len(names) > 1 else "".join(names)


def sentence(parts: list[dict[str, Any]], state: str) -> str:
    """What the row says in this state, for example "2 of 6 tests failed: Reset and Overflow."."""
    mine = [part for part in parts if part["state"] == state]
    count, one = f"{len(mine)} of {len(parts)} tests", len(mine) == 1
    whole = len(mine) == len(parts)
    every = "Both tests" if len(parts) == 2 else f"All {len(parts)} tests"
    if state == "running":
        return f"Test {parts.index(mine[0]) + 1} of {len(parts)} is running: {mine[0]['label']}."
    if state == "failed":
        return f"{count} failed: {some_names(mine)}."
    if state == "review":
        return f"{count} need{'s' * one} a look: {some_names(mine)}."
    if state == "stale":
        said = f"{every if whole else count} {'is' if one else 'are'} out of date."
        if not (had := [part for part in mine if part["failed"]]):
            return said
        return (f"{said} {'It' if one else f'{len(had)} of them'} had failed: "
                f"{some_names(had)}.")
    if state == "not_run":
        stopped = any(part.get("job") for part in mine)   # it ran, and has no result
        if whole:
            return f"None of the {len(parts)} tests has {'a result' if stopped else 'run yet'}."
        return (f"{count} {'has' if one else 'have'} {'no result' if stopped else 'not run yet'}: "
                f"{some_names(mine)}.")
    if not (silent := [part for part in mine if not part.get("checked", True)]):
        return f"{every} passed."
    if len(silent) == len(parts):
        return f"{every} ended, but none of them said whether it passed."
    return (f"{len(parts) - len(silent)} of {len(parts)} tests passed. {some_names(silent)} did "
            f"not say whether {'it' if len(silent) == 1 else 'they'} passed.")


def as_they_ended(parts: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The same for the runs of a build: a file that was changed later makes none of them worse."""
    return [{**part, "state": part["underlying"]} if part["state"] == "stale" else part
            for part in parts]


def _at_work(tests: list[dict[str, Any]]) -> str:
    """The same for a list of tests that runs now, also between two of them."""
    place = next((number for state in ("running", "waiting") for number, test in enumerate(tests)
                  if test["state"] == state), len(tests) - 1)
    return f"Test {place + 1} of {len(tests)} is running: {tests[place]['name']}."


def one_row(parts: list[dict[str, Any]], at_work: dict[str, Any] | None = None) -> dict[str, Any]:
    """The row of the simulation. ``at_work``: the list of tests that this project runs now."""
    listed = at_work["tests"] if at_work and at_work["status"] == "running" else []
    state = "running" if listed or any(part["state"] == "running" for part in parts) else next(
        state for state in WORST if any(part["state"] == state for part in parts))
    mine = [part for part in parts if part["state"] == state]
    # The newest run speaks for a good result, and else the first test that is in this state.
    first = {} if state == "not_run" or not mine else max(
        mine, key=ended) if state == "passed" else mine[0]
    row = {"kind": "simulation", "label": KIND_LABELS["simulation"],
           **{key: first[key] for key in OF_A_RUN if key in first}, "state": state,
           "detail": _at_work(listed) if listed else sentence(parts, state),
           "checked": all(part.get("checked", True) for part in parts), "parts": parts}
    if state == "stale":
        before = {part.get("underlying") for part in mine}
        row |= {"staleReason": first["staleReason"],
                "underlying": next((state for state in WORST if state in before), "passed")}
    return row
