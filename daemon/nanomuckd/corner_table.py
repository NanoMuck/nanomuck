"""Every case that the timing step looked at, in one table, and what an accepted build missed.

LibreLane times a chip in several cases ("corners"): each has its own voltage, temperature, gates
and wires. All of them are analysed, but a miss makes the build fail only in the cases that the
settings name for that check. The table says for each number which of the two it is.

A number that no tool wrote is None and never 0. The report lists a pin with too slow an edge or too
much load only when it breaks its limit, so a case without one has no measured value.
"""

from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Collection
from fnmatch import fnmatch
from pathlib import Path
from typing import Any

from nanomuckd.build_evidence import Corners, constraint_findings, judge_corners
from nanomuckd.chip.electrical import SECTIONS
from nanomuckd.timing_check import _read, late

STEP = re.compile(r"\d+-openroad-sta(pre|post)pnr(-\d+)?")
MAX_REPORT_BYTES = 64_000_000
LIMITS = {"slew": "max_slew", "cap": "max_cap", "fanout": "max_fanout"}
# The setting that names the cases of a limit, and the step that ends the build for them. No step of
# LibreLane 3.0.14 or 3.1.0rc1 ends a build for a fanout.
CHECKERS = {"slew": ("MAX_SLEW_VIOLATION_CORNERS", "checker-maxslewviolations"),
            "cap": ("MAX_CAP_VIOLATION_CORNERS", "checker-maxcapviolations")}
SETTINGS = {"setup": ("SETUP_VIOLATION_CORNERS", "checker-setupviolations"),
            "hold": ("HOLD_VIOLATION_CORNERS", "checker-holdviolations"), **CHECKERS}
GENERAL = "TIMING_VIOLATION_CORNERS"       # for each of them that is not set
PAD_SIDES = ("PAD_SOUTH", "PAD_EAST", "PAD_NORTH", "PAD_WEST")
# The slack is left empty for a fanout that is exactly one above its limit.
_ROW = re.compile(r"(\S+)\s+(-?[\d.]+)\s+(-?[\d.]+)(?:\s+(-?[\d.]+))?\s+\(VIOLATED\)")
_PADS_ONLY = "core nets: 0 violations"
_PAD_PINS = re.compile(r"(\d+) pad-ring pin\(s\)")
_MISS = re.compile(r"violate, worst (-[\d.]+) ns at ")


def of_reports(files: Collection[Path], job: dict[str, Any]) -> dict[str, Any] | None:
    """The table of the timing step that these reports are from. None for the steps in the middle of
    the layout, which look at one case only."""
    step = next((folder for path in files for folder in path.parents
                 if STEP.fullmatch(folder.name)), None)
    return _table(step, job) if step else None


def _table(step: Path, job: dict[str, Any]) -> dict[str, Any] | None:
    metrics = _read(step / "state_out.json").get("metrics")
    metrics = metrics if isinstance(metrics, dict) else {}
    resolved = _read(step.parent / "resolved.json")
    judged = {kind: judge_corners(metrics, resolved, kind) for kind in ("setup", "hold")}
    pads = _pads(resolved)
    rows = []
    # The metrics keep the numbers of earlier steps. Only a case with a folder is one of this step.
    for folder in sorted(step.iterdir()):
        if not folder.is_dir() or not any(folder.glob("*.rpt")):
            continue
        corner, text = folder.name, _text(folder / "checks.rpt", step.parent)
        worst = _worst(text or "", pads)
        rows.append({
            "corner": corner,
            **{kind: _slack(found, corner, bool(resolved)) for kind, found in judged.items()},
            **{check: _limit(metrics, check, corner, worst.get(name),
                             _enforced(step.parent, resolved, check, corner))
               for check, name in LIMITS.items()},
            "unconstrained": _open_ends(text)})
    if not rows:
        return None
    rows.sort(key=lambda row: (row["setup"]["slackNs"] is None, row["setup"]["slackNs"] or 0,
                               row["corner"]))
    ends = [row["unconstrained"] for row in rows]
    # Before the layout only some cases are timed: a setting may name one that comes later.
    cases = [row["corner"] for row in rows] if "stapost" in step.name else resolved.get(
        "STA_CORNERS")
    checks = {check.get("id"): check
              for check in (job.get("buildEvidence") or {}).get("checks") or []}
    return {"rows": rows, "fanoutLimit": _fanout_limit(step.parent, resolved),
            "unconstrained": None if None in ends else max(ends),
            # The build has looked at these ends and knows why they have no time to keep.
            "endsKnown": checks.get("constraints", {}).get("status") == "passed",
            "pads": [check for check, name in LIMITS.items() if name in checks
                     and _pads_only(checks[name])],
            "noCase": _no_case(step.parent, resolved, cases) if resolved and cases else []}


def _text(path: Path, run: Path) -> str | None:
    try:
        if (not path.resolve().is_relative_to(run.resolve())
                or path.stat().st_size > MAX_REPORT_BYTES):
            return None
        return path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None


def _pads(resolved: dict[str, Any]) -> frozenset[str]:
    """The cells of the pad ring by their names, as the build was given them."""
    return frozenset(str(name).replace("\\", "") for side in PAD_SIDES
                     if isinstance(names := resolved.get(side), list) for name in names)


def _on_pad(pin: str, pads: frozenset[str]) -> bool:
    """As split_pins in chip/electrical.py: a pin of a pad, or a port, which has a pad behind it."""
    owner, inside, _ = pin.replace("\\", "").partition("/")
    return owner in pads if inside else bool(pads)


def _worst(text: str, pads: frozenset[str]
           ) -> dict[str, tuple[tuple[str, float, float, float], int]]:
    """For each limit in one report the pin that breaks it most, with its limit, value and slack,
    and how many of the listed pins belong to pads. The limits are made for the cells of the core:
    a pin of a pad is the worst one only where no other is listed."""
    listed: dict[str, list[tuple[str, float, float, float]]] = defaultdict(list)
    section = None
    for line in text.splitlines():
        said = line.strip()
        if said in SECTIONS:
            section = SECTIONS[said]
        elif said.startswith("====") or "violation count" in said:
            section = None
        elif section and (match := _ROW.match(said)):
            limit, value = float(match[2]), float(match[3])
            listed[section].append(
                (match[1], limit, value, float(match[4]) if match[4] else limit - value))
    found = {}
    for name, pins in listed.items():
        core = [row for row in pins if not _on_pad(row[0], pads)]
        found[name] = (min(core or pins, key=lambda row: row[3]), len(pins) - len(core))
    return found


def _open_ends(text: str | None) -> int | None:
    """How many ends of paths have no time to keep: nothing is checked there."""
    findings = constraint_findings(text) if text is not None else None
    return None if findings is None else sum(
        count for count, what, _items in findings if what.startswith("unconstrained endpoint"))


def _slack(found: Corners, corner: str, known: bool) -> dict[str, Any]:
    slack = found.timed.get(corner)
    return {"slackNs": slack, "noPath": corner in found.recorded and slack is None,
            # Without any slack nothing was judged, so nothing is said about what counts.
            "enforced": corner in found.checked if known and found.recorded else None}


def _limit(metrics: dict[str, Any], check: str, corner: str,
           worst: tuple[tuple[str, float, float, float], int] | None, enforced: bool | None
           ) -> dict[str, Any]:
    count = metrics.get(f"design__{LIMITS[check]}_violation__count__corner:{corner}")
    counted = isinstance(count, int | float) and not isinstance(count, bool)
    (pin, limit, value, slack), pads = worst or ((None, None, None, None), 0)
    return {"count": int(count) if counted else None, "value": value, "limit": limit,
            "slack": slack, "pin": pin, "enforced": enforced, **({"pads": pads} if pads else {})}


def _enforced(run: Path, resolved: dict[str, Any], check: str, corner: str) -> bool | None:
    """Whether LibreLane ends a build for this limit in this case. None: its settings do not say.

    As its checker reads them (TimingViolations.get_corner_wildcards, common.Filter): only a setting
    that is not set or an empty list takes the cases of TIMING_VIOLATION_CORNERS. A list with an
    empty text matches no case. "!" in front takes a case out."""
    if not resolved:
        return None
    if check not in CHECKERS:
        return False
    setting, checker = CHECKERS[check]
    names = resolved.get(setting) or resolved.get(GENERAL)
    if setting not in resolved or not isinstance(names, list):
        return None
    if _left_out(run, checker):
        return False
    names = [str(name) for name in names if name]
    return (any(fnmatch(corner, name) for name in names if not name.startswith("!"))
            and not any(fnmatch(corner, name[1:]) for name in names if name.startswith("!")))


def _left_out(run: Path, checker: str) -> bool:
    """Whether a build that came to its end went past this step."""
    return (run / "final").is_dir() and not any(run.glob(f"*-{checker}*"))


def _no_case(run: Path, resolved: dict[str, Any], cases: list[str]) -> list[dict[str, Any]]:
    """The settings with a name that ends the build. LibreLane does so for each name that fits no
    case ("did not match any corners"), also beside one that fits, and for each with "!" in front:
    its filter loses the "!" and never finds the name again (3.0.14 and 3.1.0rc1). ``unchecked``:
    setup or hold has no case at all, so there is no evidence for it and the build is not accepted.
    An empty text names nothing on purpose; for slew and capacitance that is no fault."""
    def fits(name: str) -> bool:
        return not name.startswith("!") and any(fnmatch(case, name) for case in cases)

    found = []
    for check, (own, checker) in SETTINGS.items():
        # For setup and hold build_evidence.py takes an empty list as it is, LibreLane does not.
        general = resolved.get(own) is None or (check in CHECKERS and not resolved[own])
        setting = GENERAL if general and resolved.get(GENERAL) else own
        names = resolved.get(setting)
        lost = [name for name in map(str, names) if name and not fits(name)] if isinstance(
            names, list) and own in resolved and not _left_out(run, checker) else []
        unchecked = check not in CHECKERS and not judge_corners(
            {f"timing__{check}__ws__corner:{case}": 0.0 for case in cases}, resolved, check).checked
        if unchecked or lost:
            found.append({"check": check, "setting": setting, "names": lost,
                          "unchecked": unchecked})
    return found


def _fanout_limit(run: Path, resolved: dict[str, Any]) -> bool | None:
    """Whether a limit for the fanout was set in this build. The timing file of a project replaces
    that of the tools and its limits with it; then a count of 0 says nothing."""
    design = run.parents[1]
    config = _read(design / "config.json")
    if not config:
        return None
    name = config.get("SIGNOFF_SDC_FILE") or config.get("PNR_SDC_FILE")
    if not name:
        return resolved.get("MAX_FANOUT_CONSTRAINT") is not None if resolved else None
    text = _text(design / str(name).removeprefix("dir::"), design)
    return None if text is None else bool(re.search(r"^\s*set_max_fanout\b", text, re.M))


def _pads_only(check: dict[str, Any]) -> bool:
    """The general limit is made for the cells inside. Only pins of the pads are above it."""
    return _PADS_ONLY in str(check.get("detail") or "")


def missed(job: dict[str, Any]) -> dict[str, Any] | None:
    """What an accepted build missed in the cases that it only analyses, from its own checks:
    the worst slack of setup and hold, and the pins of the core above the limits for slew and
    capacitance. None when it missed nothing or was not accepted. buildWord.ts has the same rule.
    """
    evidence = job.get("buildEvidence") or {}
    if job.get("status") != "succeeded" or not evidence.get("accepted"):
        return None
    found: dict[str, Any] = dict.fromkeys(("setupNs", "holdNs", "slewPins", "capPins"))
    for check in evidence.get("checks") or []:
        name, value = check.get("id"), check.get("value")
        if check.get("status") != "review":
            continue
        if name in ("setup", "hold"):
            if miss := _MISS.search(str(check.get("detail") or "")):
                found[f"{name}Ns"] = float(miss[1])
        elif name in ("max_slew", "max_cap") and value and value > (pads := _pad_pins(check)):
            found["slewPins" if name == "max_slew" else "capPins"] = int(value) - pads
    return found if any(value is not None for value in found.values()) else None


def _pad_pins(check: dict[str, Any]) -> int:
    """How many pins of a finding belong to pads. Its value counts them; its words name them, also
    in the record of an older build."""
    said = _PAD_PINS.search(str(check.get("detail") or ""))
    return int(said[1]) if said else 0


def _pins(count: int) -> str:
    return f"{count} pin{'s' * (count != 1)}"


def named(labels: list[str]) -> str:
    """Up to five items by name. Of more, how many are left: a number and its list never differ."""
    left = len(labels) - 4 if len(labels) > 5 else 0
    return ", ".join(labels[:4] if left else labels) + (f" and {left} more" if left else "")


def beside(found: dict[str, Any], check_id: str) -> str:
    """The number of one finding, to stand behind its name in a list."""
    if check_id in ("setup", "hold"):
        slack = found[f"{check_id}Ns"]
        how = "late" if check_id == "setup" else "early"
        said = slack is not None and f"{late(slack)} too {how}"
    else:
        count = found.get({"max_slew": "slewPins", "max_cap": "capPins"}.get(check_id, ""))
        said = count and _pins(count)
    return f" ({said})" if said else ""


def missed_said(found: dict[str, Any]) -> str:
    """The same numbers as a part of a sentence."""
    said = [f"{kind} {late(found[f'{kind}Ns'])} too {how}"
            for kind, how in (("setup", "late"), ("hold", "early"))
            if found[f"{kind}Ns"] is not None]
    said += [f"{what} over the limit at {_pins(found[key])}"
             for key, what in (("slewPins", "slew"), ("capPins", "capacitance")) if found[key]]
    return ", ".join(said)
