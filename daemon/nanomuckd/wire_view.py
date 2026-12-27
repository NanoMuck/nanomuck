"""The overloaded wires of the build that the timing page shows, ready for the window.

Which wires, what drives them, which repairs ran, what changed since the build before, and where the
registers behind a wire stand in the source of today.
"""

from __future__ import annotations

from collections.abc import Iterable
from pathlib import Path
from typing import Any

from nanomuckd import repair_advice, repairs_ran, signal_place, wire_compare, wire_load, wire_report
from nanomuckd.build_evidence import _read_json
from nanomuckd.models import ProjectInfo
from nanomuckd.timing_check import corner_words, steps_of

MAX_ROWS = 60
CHECKS = ("max_slew", "max_cap")


def describe(project: ProjectInfo, builds: Iterable[dict[str, Any]],
             shown: str | None) -> dict[str, Any] | None:
    """``builds``: the builds of the whole chip, the newest first; ``shown``: the one on the page.
    None when there is nothing to say: no such build, or one that was never timed with its wires."""
    builds = list(builds)
    at = next((place for place, job in enumerate(builds) if job["id"] == shown), None)
    if at is None:
        return None
    build, root = builds[at], project.root
    run = steps_of(root, build)
    found = wire_report.of_run(run)
    if found["state"] == "no_times":
        return None
    wires = found.get("wires", [])
    answer: dict[str, Any] = {
        "build": build["id"], "state": found["state"], "total": len(wires),
        "unknown": sum(found.get("unknown", {}).values()), "before": None, "advice": _advice(
            root, build, wires),
        "repairs": [repair.as_dict() for repair in repairs_ran.of_run(run)],
        "wires": [_row(project, run, wire) for wire in wires[:MAX_ROWS]]}
    if found["state"] != "read":
        return answer
    before = wire_compare.previous(run, ((job, steps_of(root, job)) for job in builds[at + 1:]))
    if before:
        job, folder, earlier = before
        beside = wire_compare.beside(run, folder, wires, earlier["wires"], unknown=found["unknown"],
                                     unknown_before=earlier["unknown"], lost=_lost(build, job))
        for row, change in zip(answer["wires"], beside.pop("rows"), strict=False):
            row |= {"state": change["state"], "sure": change["sure"],
                    "before": change["before"] and _numbers(change["before"])}
        gone = beside.pop("goneWires")
        answer["before"] = {**beside, "build": job["id"], "createdAt": job.get("createdAt"),
                            "worst": {check: {when: worst and _with_words(worst)
                                              for when, worst in both.items()}
                                      for check, both in beside["worst"].items()},
                            "slack": {when: worst and _with_words(worst)
                                      for when, worst in beside["slack"].items()},
                            "goneWires": [{"net": wire["net"], "said": said(wire)}
                                          for wire in gone[:MAX_ROWS]]}
    return answer


def said(wire: dict[str, Any]) -> str:
    """The sentence of wire_load.py for a wire of a saved list."""
    return wire_load.sentence(wire_load.Wire(
        wire["net"], wire["driver"], wire["cell"], wire["loads"], wire.get("input", False),
        made_from=wire["madeFrom"]))


def _lost(build: dict[str, Any], before: dict[str, Any]) -> dict[str, str]:
    """The checks of the whole build that passed before and do not now. The edges and the loads
    are left out: the wires say more about them."""
    def checks(job: dict[str, Any]) -> dict[str, dict[str, Any]]:
        return {check["id"]: check for check in (job.get("buildEvidence") or {}).get("checks") or []
                if check.get("id") not in (None, *CHECKS)}

    then = checks(before)
    return {name: str(check.get("label") or name) for name, check in checks(build).items()
            if check.get("status") in ("failed", "missing", "review")
            and then.get(name, {}).get("status") == "passed"}


def _with_words(worst: dict[str, Any]) -> dict[str, Any]:
    return {**worst, "words": corner_words(worst["corner"])}


def _numbers(wire: dict[str, Any]) -> dict[str, Any]:
    return {"net": wire["net"], "cell": wire_load.cell_words(wire["cell"]), "loads": wire["loads"],
            **{check: _with_words(wire["worst"][check]) if check in wire["worst"] else None
               for check in CHECKS}}


def _row(project: ProjectInfo, run: Path, wire: dict[str, Any]) -> dict[str, Any]:
    return {**_numbers(wire), "said": said(wire), "madeFrom": wire["madeFrom"],
            "input": bool(wire.get("input")), "root": wire.get("root"),
            "driver": wire["driver"] or None, "place": _place(project, run, wire["madeFrom"])}


def _place(project: ProjectInfo, run: Path, names: list[str]) -> dict[str, Any] | None:
    """The first register or input of a wire that the source of today declares at one place."""
    top = _read_json(run / "resolved.json").get("DESIGN_NAME") or ""
    for name in names:
        if place := signal_place.find(Path(project.root), project.descriptor.get(
                "design", {}).get("sources", []), top, name):
            return place._asdict()
    return None


def _advice(root: str, build: dict[str, Any], wires: list[dict[str, Any]]) -> str | None:
    """What to do next, when it is more than the general hint: the finding has the same words."""
    from nanomuckd.overview import CHECK_HINTS  # the overview reads the timing, too

    for check in CHECKS:
        if any(check in wire["worst"] for wire in wires):
            told = repair_advice.told(root, build, {"id": check}, CHECK_HINTS[check])
            return told["hint"] if told.get("tried") or told.get("inputs") else None
    return None
