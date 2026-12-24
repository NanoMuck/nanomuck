"""What the report and the record of a proof say, in words for the lists of the window.

``formal-report.json`` (adapters/formal.py) names every rule, every assumption and every cover line.
This file imports nothing of the service, so that ``run_verdict`` can use it.
"""

from __future__ import annotations

import re
from typing import Any

# ``Job.errorDetails.category`` of a check that ended without its result (proof_reason.py). The one
# that a person has to look at first stands first.
ENDINGS = ("rule_broken", "not_checked", "not_decided")
OLD_END = re.compile(r"\s*\(Native \w+ failed or was unproven; see tool log\)\s*$")
OLD_LIMIT = re.compile(r"Failed to import cell \S+ \(type \$(?:mem|cover|print)")
RUN_AGAIN = ("This run is from an earlier version. Run it again: a memory, a cover line or a "
             "$display does not stop a proof any more.")


def ending(job: dict[str, Any]) -> str | None:
    """How a digital check ended without its result; None for every other run. A run of an earlier
    version says it only in its words."""
    details = job.get("errorDetails")
    category = details.get("category") if isinstance(details, dict) else None
    if job.get("status") != "failed" or job.get("kind") != "digital_verification":
        return None
    said = str(job.get("error") or "")
    if category in ENDINGS or not OLD_END.search(said):
        return category if category in ENDINGS else None
    if re.search(r"\b(?:is|rules) broken\b", said):
        return "rule_broken"
    return "not_decided" if re.match(r"Not (?:decided|proven:)", said) else (
        None if said.startswith("Not proven equal") else "not_checked")


def error_of(job: dict[str, Any]) -> str:
    """The words of a failed run, without what an earlier version put behind all of them."""
    return OLD_END.sub("", str(job.get("error") or ""))


def again(job: dict[str, Any]) -> str | None:
    """What to do with a run that stopped at a limit which is gone."""
    return RUN_AGAIN if OLD_LIMIT.search(str(job.get("error") or "")) else None


def _count(number: int, one: str) -> str:
    return f"{number} {one}{'' if number == 1 else 's'}"


def _lines(rows: list[dict[str, Any]]) -> str:
    """"line 12" or "lines 12, 15 and 20", with the file when there are several."""
    several = len({row.get("file") for row in rows}) > 1
    named = list(dict.fromkeys(
        f"{row['file']} {row['line']}" if several else str(row["line"]) for row in rows
        if row.get("line")))
    if len(named) > 8:
        named = [*named[:7], f"{len(named) - 7} more"]
    said = " and ".join([", ".join(named[:-1]), named[-1]] if len(named) > 1 else named)
    return f"line{'s' if len(named) > 1 else ''} {said}" if named else "a line without a place"


def _point(rows: list[dict[str, Any]], code: str, message: str, hint: str) -> dict[str, Any]:
    return {"severity": "warning", "message": message, "file": rows[0].get("file"),
            "line": rows[0].get("line"), "code": code, "hint": hint}


def judged(report: dict[str, Any]) -> dict[str, Any]:
    """The fields of ``run_verdict.Verdict`` for a proof that came to its end. All rules hold; what
    was never tried in it, a person has to look at."""
    rules, covers = report["rules"], report.get("covers") or []
    within = _count(int(report["depth"]), "step")
    forever = report.get("mode") == "induction"
    short = "Proven for all time" if forever else f"Proven for {within}"
    untried = [rule for rule in rules if rule["tried"] is False]
    unknown = [rule for rule in rules if rule["tried"] is None]
    missed = [cover for cover in covers if cover["result"] == "not_reached"]
    open_covers = [cover for cover in covers if cover["result"] in ("not_decided", "not_checked")]
    points = []
    if untried:
        one = len(untried) == 1
        points.append(_point(
            untried, "rule", f"{_count(len(untried), 'rule')} {'holds' if one else 'hold'}, but "
            f"{'its' if one else 'their'} case never came up within {within}, so "
            f"{'it was' if one else 'they were'} not tested: {_lines(untried)}.",
            "Allow more clock steps, or check that the if around the rule can become true."))
    if unknown:
        points.append(_point(
            unknown, "rule", f"It is not known if the case of {_count(len(unknown), 'rule')} came "
            f"up within {within}: {_lines(unknown)}.",
            "The rules hold. To know if they were tested, take fewer clock steps."))
    if slow := report.get("slowClocks"):
        it, ticks = ("them", "they tick") if len(slow) > 1 else ("it", "it ticks")
        points.append(_point(
            report["assumed"], "assume", f"The assume lines stop {', '.join(slow)} or make "
            f"{it} slower: in this proof {ticks} less than {_count(int(report['depth']), 'time')}.",
            "Look at the assume lines. If they stop a clock, the proof says nothing about what "
            "comes after that."))
    if missed:
        points.append(_point(
            missed, "cover", f"{_count(len(missed), 'cover line')} "
            f"{'was' if len(missed) == 1 else 'were'} not reached within {within}: "
            f"{_lines(missed)}.",
            "Allow more clock steps. If the design has to get there, look for what holds it back."))
    if open_covers:
        points.append(_point(
            open_covers, "cover", f"{_count(len(open_covers), 'cover line')} "
            f"{'is' if len(open_covers) == 1 else 'are'} not decided: {_lines(open_covers)}.",
            "The time was over before it was known. Take fewer clock steps."))
    said = [f"{'The rule is' if len(rules) == 1 else f'All {len(rules)} rules are'} proven "
            f"{'for all time' if forever else f'for {within}'}."]
    if untried:
        said.append(f"{len(untried)} of them {'was' if len(untried) == 1 else 'were'} not tested."
                    if len(rules) > 1 else "It was not tested.")
    if covers:
        reached = sum(cover["result"] == "reached" for cover in covers)
        said.append(f"{reached} of {_count(len(covers), 'cover line')} reached.")
    if assumed := report.get("assumed"):
        said.append(f"{_count(len(assumed), 'assumption')} {'was' if len(assumed) == 1 else 'were'}"
                    " made.")
    return {"state": "review" if points else "passed", "detail": " ".join(said), "short": short,
            "counts": {"rules": len(rules), "untested": len(untried) + len(unknown),
                       "covers": len(covers), "notReached": len(missed) + len(open_covers),
                       "assumptions": len(report.get("assumed") or [])},
            "findings": points}
