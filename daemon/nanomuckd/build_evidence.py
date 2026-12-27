"""Fail-closed acceptance of a finished LibreLane build.

A LibreLane exit code of 0 only says the configured steps ran without raising. A user can
disable a checker step, skip it, or turn off its ``ERROR_ON_*`` switch, and the flow still
exits 0. A build is accepted only when every required check has a result in
``final/metrics.json`` *with provenance* (the last step that wrote that value actually
executed a tool and recorded the same value) and that result meets LibreLane's *default*
policy. A missing or unproven result is never treated as a pass.

This is build acceptance, not a foundry or shuttle signoff.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from dataclasses import dataclass
from fnmatch import fnmatch
from pathlib import Path
from typing import Any, NamedTuple

from nanomuckd.constraints import NOT_PINS
from nanomuckd.models import BuildCheck, BuildEvidence, Job

POLICY = (
    "Accepted only when every required check recorded a result that meets LibreLane's default "
    "policy. Disabled, skipped or unrecorded checks block acceptance; user ERROR_ON_* overrides "
    "do not."
)


@dataclass(frozen=True)
class Spec:
    id: str
    label: str
    metric: str
    step: str  # step-directory suffix that produces the result, for "where to look"
    required: bool = True


SPECS = (
    Spec("route_drc", "Routing DRC", "route__drc_errors", "openroad-detailedrouting"),
    Spec("power_grid", "Power-grid connectivity", "design__power_grid_violation__count",
         "openroad-generatepdn"),
    Spec("xor", "GDS XOR (Magic vs KLayout stream-out)", "design__xor_difference__count",
         "klayout-xor"),
    Spec("magic_drc", "Magic DRC", "magic__drc_error__count", "magic-drc"),
    # LibreLane does not fail on KLayout DRC by default (ERROR_ON_KLAYOUT_DRC=False).
    Spec("klayout_drc", "KLayout DRC", "klayout__drc_error__count", "klayout-drc"),
    Spec("illegal_overlap", "Illegal overlaps", "magic__illegal_overlap__count",
         "magic-spiceextraction"),
    Spec("lvs", "LVS", "design__lvs_error__count", "netgen-lvs"),
    Spec("antenna", "Antenna", "route__antenna_violation__count", "openroad-checkantennas",
         required=False),
    Spec("max_slew", "Max slew", "design__max_slew_violation__count",
         "openroad-stapostpnr", required=False),
    Spec("max_cap", "Max capacitance", "design__max_cap_violation__count",
         "openroad-stapostpnr", required=False),
)
NONBLOCKING_NONZERO = {"klayout_drc"}
CHIP_STEPS = (
    ("seal_ring", "Seal ring", "klayout-sealring", "KLAYOUT_SEALRING_SCRIPT"),
    ("metal_fill", "Metal fill", "klayout-filler", "KLAYOUT_FILLER_SCRIPT"),
)


def _latest_step(run: Path, suffix: str) -> Path | None:
    """Last run of a step: ``NN-<suffix>`` or a later repeat ``NN-<suffix>-K``."""
    pattern = re.compile(rf"^(\d+)-{re.escape(suffix)}(-\d+)?$")
    found = [(int(match.group(1)), path) for path in (run.iterdir() if run.is_dir() else [])
             if (match := pattern.match(path.name)) and path.is_dir()]
    return max(found)[1] if found else None


def step_performed(step: Path | None) -> bool:
    """A step LibreLane skipped leaves only config/state files: no COMMANDS, no log.
    A composite step (for example OpenROAD.RepairAntennas) runs its tools in numbered
    sub-step directories; it counts as performed when one of those did."""
    if not (step and step.is_dir()):
        return False
    if (step / "COMMANDS").is_file() or any(step.glob("*.log")):
        return True
    return any(step_performed(child) for child in step.iterdir()
               if child.is_dir() and re.match(r"^\d+-", child.name))


def _read_json(path: Path) -> dict:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


class Provenance:
    """Which step produced each final metric value, from the steps' state files."""

    def __init__(self, run: Path) -> None:
        pattern = re.compile(r"^(\d+)-")
        self.steps = sorted(
            (path for path in (run.iterdir() if run.is_dir() else [])
             if path.is_dir() and pattern.match(path.name)),
            key=lambda path: int(pattern.match(path.name).group(1)))  # type: ignore[union-attr]
        self._cache: dict[Path, tuple[dict, dict]] = {}

    def _metrics(self, step: Path) -> tuple[dict, dict]:
        if step not in self._cache:
            self._cache[step] = (
                _read_json(step / "state_in.json").get("metrics") or {},
                _read_json(step / "state_out.json").get("metrics") or {})
        return self._cache[step]

    def producer(self, key: str) -> tuple[Path | None, object]:
        for step in reversed(self.steps):
            before, after = self._metrics(step)
            if key in after and (key not in before or before[key] != after[key]):
                return step, after[key]
        return None, None

    def check(self, key: str, final: object) -> tuple[str | None, str | None]:
        """(producing step name, reason it is unproven or None)."""
        step, value = self.producer(key)
        if step is None:
            return None, f"no executed step recorded '{key}'"
        if not step_performed(step):
            return step.name, f"{step.name} recorded '{key}' but shows no executed command"
        if value != final:
            return step.name, f"final '{key}' ({final}) differs from {step.name} ({value})"
        return step.name, None


NO_PATH = 1e30  # OpenSTA writes 1e39 as the slack when it timed no path
CELL_KINDS = "design__instance__count__class:"


def timed_slack(value: object) -> float | None:
    """A recorded slack, or None when no path was timed: a slack without end is no result, and
    never a good one."""
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return float(value) if abs(value) < NO_PATH else None


def no_registers(metrics: dict, prefix: str = "", known_macros: int = 0) -> bool:
    """Whether the tools counted the cells and found no register. They write only the kinds of
    cells that a design has. A macro can hold registers that are not counted, except the
    ``known_macros`` that a target speaks for."""
    kinds = {key.removeprefix(prefix + CELL_KINDS): value for key, value in metrics.items()
             if key.startswith(prefix + CELL_KINDS)}
    return (bool(kinds) and kinds.get("sequential_cell", 0) == 0
            and kinds.get("macro", 0) <= known_macros)


def untimed(kind: str, gates_only: bool, where: str = "",
            blocks: tuple[str, ...] = ()) -> tuple[str, str]:
    """(status, detail) of a timing check without one timed path. Only a design without registers
    has none by right, and a person accepts that. ``blocks``: own blocks without a timing file."""
    if gates_only and blocks:
        names, one = " and ".join(blocks), len(blocks) == 1
        return "review", (f"This design has no registers outside its own block{'' if one else 's'} "
                          f"{names}, so there is no path to time. {names} "
                          f"{'has' if one else 'have'} no timing file, so nothing is known about "
                          f"the timing inside {'it' if one else 'them'}.")
    if gates_only:
        return "review", "This design has no registers, so there is no path to time."
    return "missing", (f"No path was timed{where}, so nothing is known about {kind}"
                       f"{' there' if where else ''}. Most often the clock reaches no register: "
                       "check the clock port in Project settings and in the timing file (.sdc) of "
                       "the project.")


def _corners(resolved: dict, key: str, default: list[str]) -> list[str]:
    value = resolved.get(key)
    if value is None and key != "TIMING_VIOLATION_CORNERS":
        value = resolved.get("TIMING_VIOLATION_CORNERS")
    if not isinstance(value, list):
        value = default
    return [str(item) for item in value if str(item)]


class Corners(NamedTuple):
    """The slack of setup or hold at each corner, and which corners count."""

    asked: str  # the corners that count, as the settings name them
    recorded: dict[str, Any]
    checked: dict[str, Any]  # those of them that count
    timed: dict[str, float]  # those where a path was timed
    judged: dict[str, float]  # timed, and they count

    @property
    def worst(self) -> tuple[str, float] | None:
        return min(self.judged.items(), key=lambda item: item[1], default=None)


def judge_corners(metrics: dict, resolved: dict, kind: str) -> Corners:
    """The one place that says which corners a timing check reads, so that the word during a build
    and the word at its end are the same."""
    prefix = f"timing__{kind}__ws__corner:"
    recorded = {key[len(prefix):]: value for key, value in metrics.items()
                if key.startswith(prefix) and isinstance(value, int | float)}
    patterns = _corners(resolved, f"{kind.upper()}_VIOLATION_CORNERS",
                        ["*tt*"] if kind == "setup" else ["*"])
    worst = metrics.get(f"timing__{kind}__ws")
    if recorded:
        checked = {c: v for c, v in recorded.items() if any(fnmatch(c, p) for p in patterns)}
    elif isinstance(worst, int | float):
        # Only the aggregate worst slack was recorded: judge it, conservatively.
        recorded = checked = {"all corners": worst}
    else:
        checked = {}
    timed = {c: value for c, v in recorded.items() if (value := timed_slack(v)) is not None}
    return Corners(" ".join(patterns), recorded, checked, timed,
                   {c: v for c, v in timed.items() if c in checked})


def _corner_fault(sta: Path, corners: Corners, metrics: dict, kind: str) -> str | None:
    """What a failed timing check says, or None when the timing is met where it counts."""
    if corners.worst is None or corners.worst[1] >= 0:
        return None
    corner, slack = corners.worst
    fault = _timing_fault(sta / corner / "violator_list.rpt", kind,
                          metrics.get(f"timing__{kind}_vio__count__corner:{corner}"))
    said = f"Worst {kind} slack {slack:.3f} ns at {corner}"
    rest = [c for c in corners.recorded if c not in corners.timed]
    return (f"{fault} ({said}, checked corners: {corners.asked})." if fault else
            f"{said} (checked corners: {corners.asked}).") + _not_timed(rest)


def _not_timed(rest: list[str]) -> str:
    more = f" (+{len(rest) - 4} more)" if len(rest) > 4 else ""
    return f" Not timed: {', '.join(rest[:4])}{more}." if rest else ""


def early_timing(run: Path) -> list[BuildCheck] | None:
    """The timing checks that a build which still runs has failed already: after the timing step
    no later step changes the timing. Good news waits for the end, where every number is proven.
    None: the step has left no result that can be read (yet)."""
    step = _latest_step(run, "openroad-stapostpnr")
    if step is None or not step_performed(step):
        return None
    metrics = _read_json(step / "state_out.json").get("metrics")
    if not isinstance(metrics, dict):
        return None
    resolved = _read_json(run / "resolved.json")
    found = []
    for kind in ("setup", "hold"):
        corners = judge_corners(metrics, resolved, kind)
        if detail := _corner_fault(step, corners, metrics, kind):
            found.append(BuildCheck(id=kind, label=f"{kind.capitalize()} timing", status="failed",
                                    required=True, value=corners.worst[1], step=step.name,
                                    detail=detail))
    return found


def _timing(metrics: dict, resolved: dict, kind: str, step_name: str | None,
            provenance: Provenance, macros: tuple[int, tuple[str, ...]] = (0, ())) -> BuildCheck:
    label = f"{kind.capitalize()} timing"
    corners = judge_corners(metrics, resolved, kind)
    asked, per_corner, checked, timed, judged = corners
    if not per_corner:
        return BuildCheck(id=kind, label=label, status="missing", required=True, step=step_name,
                          detail=f"No {kind} slack was recorded; post-route STA did not run.")
    slacks = [f"timing__{kind}__ws", *(f"timing__{kind}__ws__corner:{c}" for c in per_corner)]
    unproven = [reason for key in slacks if isinstance(metrics.get(key), int | float)
                and (reason := provenance.check(key, metrics[key])[1])]
    if unproven:
        return BuildCheck(id=kind, label=label, status="missing", required=True, step=step_name,
                          detail=f"Slack is not proven: {unproven[0]}.")
    sta = next((step for step in provenance.steps if step.name == step_name), None)
    if not step_performed(sta):
        return BuildCheck(id=kind, label=label, status="missing", required=True, step=step_name,
                          detail="Post-route STA did not execute; recorded slack is not "
                                 "signoff timing.")
    if not checked:
        return BuildCheck(id=kind, label=label, status="missing", required=True, step=step_name,
                          detail=f"No STA corner matches {asked}; nothing was checked.")
    if not judged:
        counted = not any(provenance.check(key, value)[1] for key, value in metrics.items()
                          if key.startswith(CELL_KINDS))
        gates_only = not timed and counted and no_registers(metrics, known_macros=macros[0])
        status, detail = untimed(
            kind, gates_only, f" at the checked corners, {asked}" if timed else "", macros[1])
        return BuildCheck(id=kind, label=label, status=status, required=True, step=step_name,
                          detail=detail)
    rest = [c for c in per_corner if c not in timed]
    not_timed = _not_timed(rest)
    corner, slack = corners.worst
    others = {c: v for c, v in timed.items() if c not in checked and v < 0}
    if fault := _corner_fault(sta, corners, metrics, kind):
        return BuildCheck(id=kind, label=label, status="failed", required=True, value=slack,
                          step=step_name, detail=fault)
    if others:
        corner2, slack2 = min(others.items(), key=lambda item: item[1])
        return BuildCheck(id=kind, label=label, status="review", required=True, value=slack,
                          step=step_name,
                          detail=f"Met at the checked corners, {asked} (worst {slack:.3f} ns); "
                                 f"{len(others)} unchecked corner(s) violate, worst "
                                 f"{slack2:.3f} ns at {corner2}.{not_timed}")
    # Met everywhere: report the worst corner of all, not only of the checked ones.
    worst_corner, worst_slack = min(timed.items(), key=lambda item: item[1])
    if worst_corner == corner:
        detail = f"Worst {kind} slack {slack:.3f} ns at {corner}."
    else:
        every = f"{len(timed)} timed corners" if rest else f"{len(timed)} corners"
        detail = (f"Met at all {every}; worst {worst_slack:.3f} ns at "
                  f"{worst_corner}. The checked corners, {asked}: worst {slack:.3f} ns at "
                  f"{corner}.")
    return BuildCheck(id=kind, label=label, required=True, value=slack, step=step_name,
                      status="passed" if len(judged) == len(checked) else "review",
                      detail=detail + not_timed)


VIOLATOR = re.compile(r"^\[(setup|hold) (in|reg)-\w+\] (\S+) -> (\S+) : (-[\d.]+)")
FAULTS = {"setup": ("arrive", "too late"), "hold": ("change", "too early")}


def _timing_fault(report: Path, kind: str, counted: object) -> str | None:
    """How many paths break the timing of one corner and which is the worst, in a few words: from
    the list that the STA step wrote for it, else only the ``counted`` paths."""
    verb, how = FAULTS[kind]
    try:
        lines = report.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        lines = []
    found = [match for line in lines if (match := VIOLATOR.match(line)) and match[1] == kind]
    if found:
        worst = min(found, key=lambda match: float(match[5]))
        pins = all(match[2] == "in" for match in found)
        count = len({match[3] for match in found}) if pins else len(found)
        place = f"{worst[3]}" if pins else f"{worst[3]} to {worst[4]}"
        on = f" on {len(found)} paths" if pins and len(found) > count else ""
        more = f"{on}, worst {place} by {-float(worst[5]):.3f} ns"
    elif isinstance(counted, int) and counted > 0:
        pins, count, more = False, counted, ""
    else:
        return None
    return (f"{count} {'pin' if pins else 'path'}{'s' * (count != 1)} "
            f"{verb}{'s' * (count == 1)} {how} for the clock{more}")


STA_WARNING = re.compile(r"^Warning: There (?:are|is) (\d+) (.+?)\.?$")


def constraint_findings(report: str) -> list[tuple[int, str, list[str]]] | None:
    """OpenSTA ``check_setup -verbose`` findings from a LibreLane STA checks.rpt.

    Returns None when the report has no check_setup section. Each finding is
    (count, what, first items), e.g. (16, "unconstrained endpoints", ["uo_out[0]", ...])."""
    lines = report.splitlines()
    start = next((index for index, line in enumerate(lines)
                  if line.startswith("check_setup")), None)
    if start is None:
        return None
    findings: list[tuple[int, str, list[str]]] = []
    for line in lines[start + 1:]:
        if line.startswith(("┏", "report_")):
            break
        match = STA_WARNING.match(line.strip())
        if match:
            findings.append((int(match.group(1)), match.group(2), []))
        elif findings and line.startswith("  ") and line.strip():
            findings[-1][2].append(line.strip())
    return findings


# (kind of finding, port or pin) -> why it needs no timing constraint, or None.
Exemption = Callable[[str, str], str | None]


def constraint_gaps(reports: list[Path], exempt: Exemption | None = None) -> tuple[
        dict[str, tuple[int, list[str]]], dict[str, set[str]], Path | None]:
    """What the checks.rpt of all corners leave without a time: per kind the largest count with its
    items, the exempted ones per reason, and the first report without a check_setup section."""
    merged: dict[str, tuple[int, list[str]]] = {}
    exempted: dict[str, set[str]] = {}
    for report in reports:
        findings = constraint_findings(report.read_text(encoding="utf-8", errors="replace"))
        if findings is None:
            return merged, exempted, report
        for count, what, items in findings:
            if exempt is not None and len(items) == count:
                reasons = {item: exempt(what, item) for item in items}
                for item, reason in reasons.items():
                    if reason:
                        exempted.setdefault(reason, set()).add(item)
                items = [item for item, reason in reasons.items() if not reason]
                count = len(items)
                if not count:
                    continue
            if count > merged.get(what, (0, []))[0]:
                merged[what] = (count, items)
    return merged, exempted, None


def _constraints(run: Path, resolved: dict, step: Path | None,
                 exempt: Exemption | None = None, unused_sdc: str | None = None) -> BuildCheck:
    """Are the timing results backed by complete constraints?

    Fails when OpenSTA's check_setup finds unclocked registers, unconstrained endpoints,
    missing input delays or combinational loops: timing is not checked on those paths, so
    the setup/hold results above do not cover them. Without a project SDC the build uses
    LibreLane's generic default constraints; that is flagged for review. A target may
    ``exempt`` named ports that carry no digital timing (each with its reason); everything
    else still counts. ``unused_sdc``: the timing file that a chip with pads left out."""
    label = "Timing constraints (OpenSTA check_setup)"
    unused = unused_sdc and (f"{unused_sdc} {NOT_PINS}, so this build did not use it. Write every "
                             "line with the names of the pins and remove the old names.")
    if step is not None and not step_performed(step):
        return BuildCheck(id="constraints", label=label, status="missing", step=step.name,
                          detail="The post-route STA step did not execute.")
    reports = sorted(step.glob("*/checks.rpt")) if step else []
    if not reports:
        return BuildCheck(id="constraints", label=label, status="missing",
                          step=step.name if step else None,
                          detail="No post-route STA checks report was found.")
    merged, exempted, silent = constraint_gaps(reports, exempt)
    if silent:
        return BuildCheck(id="constraints", label=label, status="missing", step=step.name,
                          detail=f"{silent.parent.name}/checks.rpt has no check_setup section.")
    if merged:
        advice = unused or getattr(exempt, "advice", None) or (
            "Constrain them in the project SDC (or declare false paths).")
        detail = "; ".join(f"{count} {what}" + (f" (e.g. {', '.join(items[:4])})" if items
                                                 else "")
                           for what, (count, items) in merged.items())
        return BuildCheck(id="constraints", label=label, status="failed", step=step.name,
                          value=float(sum(count for count, _ in merged.values())),
                          detail=f"{detail}. Timing is not checked on these. {advice}")
    sdc = resolved.get("SIGNOFF_SDC_FILE") or resolved.get("PNR_SDC_FILE")
    if exempted:
        notes = "; ".join(f"{', '.join(sorted(items)[:4])}"
                          f"{f' (+{len(items) - 4})' if len(items) > 4 else ''}: {reason}"
                          for reason, items in sorted(exempted.items()))
        return BuildCheck(id="constraints", label=label, status="passed", step=step.name,
                          detail=f"SDC {Path(str(sdc)).name if sdc else '(default)'}: complete "
                                 "for every digital path at every corner. Not timed, by "
                                 f"design: {notes}.")
    if not sdc:
        period = resolved.get("CLOCK_PERIOD")
        return BuildCheck(
            id="constraints", label=label, status="review", step=step.name,
            detail=f"Complete, but generic: {'' if unused else 'no project SDC, so '}LibreLane's "
                   f"defaults apply (clock {resolved.get('CLOCK_PORT') or 'without a pin'} at "
                   f"{period} ns; every input and "
                   f"output delayed by {resolved.get('IO_DELAY_CONSTRAINT')} % of the period; "
                   f"{resolved.get('CLOCK_UNCERTAINTY_CONSTRAINT')} ns uncertainty; "
                   f"{resolved.get('OUTPUT_CAP_LOAD')} fF output load). "
                   + (unused or "Add asic.sdc with the real interface timing if the chip talks "
                                "to other devices."))
    return BuildCheck(id="constraints", label=label, status="passed", step=step.name,
                      detail=f"Project SDC {Path(str(sdc)).name}: no unclocked registers, "
                             "unconstrained endpoints, missing input delays or loops at any "
                             "corner.")


IR_DROP_REVIEW_PCT = 5.0
IR_DROP_FAIL_PCT = 10.0


def _ir_drop(run: Path, metrics: dict, provenance: Provenance) -> BuildCheck:
    """Static IR drop on the power grid (OpenROAD PSM, LibreLane's IRDropReport step).

    NanoMuck budget, not a foundry rule: <= 5 % of the supply passes, 5-10 % is for
    review, > 10 % fails. The analysis is static and vectorless (average power at the
    nominal corner), so it cannot see switching peaks; electromigration is not checked."""
    label = "Static IR drop (power integrity)"
    step = _latest_step(run, "openroad-irdropreport")
    drop = metrics.get("ir__drop__worst")
    worst = metrics.get("ir__voltage__worst")
    if not isinstance(drop, int | float) or not isinstance(worst, int | float):
        return BuildCheck(id="ir_drop", label=label, status="review", required=False,
                          step=step.name if step else None,
                          detail="No IR drop result was recorded; power integrity was not "
                                 "analysed for this build.")
    producer, unproven = provenance.check("ir__drop__worst", drop)
    step_name = producer or (step.name if step else None)
    if unproven:
        return BuildCheck(id="ir_drop", label=label, status="review", required=False,
                          step=step_name, detail=f"Result is not proven: {unproven}.")
    supply = worst + drop
    percent = 100 * drop / supply if supply > 0 else 0.0
    status = ("passed" if percent <= IR_DROP_REVIEW_PCT else
              "review" if percent <= IR_DROP_FAIL_PCT else "failed")
    return BuildCheck(
        id="ir_drop", label=label, status=status, required=True, value=float(drop),
        step=step_name,
        detail=f"Worst static drop {drop * 1000:.3g} mV of {supply:g} V ({percent:.2f} %); "
               f"budget {IR_DROP_REVIEW_PCT:g} % (review) / {IR_DROP_FAIL_PCT:g} % (fail). "
               "Static, vectorless, nominal corner; dynamic drop and electromigration are "
               "not analysed.")


STOPPED = "The build stopped before this check."
EXIT_CODE = "librelane-exit-"


def ended_by_tool(job: Job) -> bool:
    """Whether LibreLane itself ended this build with an error. No check can accept it later."""
    return bool(job.errorDetails and (job.errorDetails.errorCode or "").startswith(EXIT_CODE))


def stopped_early(evidence: dict) -> bool:
    """Whether a build that failed ended for a reason that is none of its checks: LibreLane stopped
    in the middle, or every check that it has is in order. Its own error has to be said then."""
    checks = evidence.get("checks") or []
    return not evidence.get("accepted") and (
        any(check.get("detail") == STOPPED for check in checks)
        or not any(check.get("status") in {"failed", "missing"} for check in checks))


def _finished(run: Path, spec: Spec) -> bool:
    """Whether the step of a check left its result in a build that stopped. The antenna step runs
    before the routing too, and that is not the result of the routed chip."""
    step = _latest_step(run, spec.step)
    if step is None or not (step / "state_out.json").is_file():
        return False
    routed = _latest_step(run, "openroad-detailedrouting")
    return spec.id != "antenna" or (
        routed is not None and int(step.name.split("-")[0]) > int(routed.name.split("-")[0]))


def evaluate(run: Path, chip_drc: dict[str, BuildCheck] | None = None,
             extra: dict[str, BuildCheck] | None = None,
             exempt: Exemption | None = None, unused_sdc: str | None = None,
             ended: int = 0) -> BuildEvidence:
    """Assess ``run`` (a LibreLane run directory). ``chip_drc`` replaces the DRC checks that
    the chip DRC policy owns (located findings instead of raw counts). ``ended``: the code that
    LibreLane ended with. Such a build is never accepted; when it has no final numbers it
    stopped in the middle, and only the steps that left a result are judged."""
    final = run / "final" / "metrics.json"
    metrics = _read_json(final)
    resolved = _read_json(run / "resolved.json")
    provenance = Provenance(run)
    stopped = bool(ended) and not final.is_file()
    if stopped:
        metrics = {key: value for step in provenance.steps
                   for key, value in provenance._metrics(step)[1].items()}  # noqa: SLF001
    checks: list[BuildCheck] = []
    for spec in SPECS:
        step = _latest_step(run, spec.step)
        step_name = step.name if step else None
        replacement = (chip_drc or {}).get(spec.id) or (extra or {}).get(spec.id)
        if stopped and not _finished(run, spec):
            checks.append(BuildCheck(id=spec.id, label=spec.label, status="not_performed",
                                     required=spec.required, step=step_name, detail=STOPPED))
            continue
        if replacement is not None:
            checks.append(replacement.model_copy(update={"step": replacement.step or step_name}))
            continue
        value = metrics.get(spec.metric)
        if not isinstance(value, int | float):
            ran = step_performed(step)
            detail = (f"'{spec.metric}' was not recorded although {step_name} ran."
                      if ran else
                      f"'{spec.metric}' was not recorded: the check was skipped or disabled.")
            checks.append(BuildCheck(id=spec.id, label=spec.label, status="missing",
                                     required=spec.required, step=step_name, detail=detail))
            continue
        producer, unproven = provenance.check(spec.metric, value)
        step_name = producer or step_name
        if unproven:
            checks.append(BuildCheck(id=spec.id, label=spec.label, status="missing",
                                     required=spec.required, value=float(value), step=step_name,
                                     detail=f"Result is not proven: {unproven}."))
            continue
        if value == 0:
            status, detail = "passed", "0 findings."
        elif spec.required and spec.id not in NONBLOCKING_NONZERO:
            status, detail = "failed", f"{value:g} finding(s)."
        else:
            status = "review"
            detail = f"{value:g} finding(s); not blocking under LibreLane's default policy."
        checks.append(BuildCheck(id=spec.id, label=spec.label, status=status,
                                 required=spec.required, value=float(value), step=step_name,
                                 detail=detail))
    sta = _latest_step(run, "openroad-stapostpnr")
    if stopped and sta and not (sta / "state_out.json").is_file():
        sta = None
    macros = getattr(exempt, "macros", (0, ()))
    for kind in ("setup", "hold"):
        checks.append(_timing(metrics, resolved, kind, sta.name if sta else None, provenance,
                              macros))
    checks.append(_constraints(run, resolved, sta, exempt, unused_sdc))
    checks.append(_ir_drop(run, metrics, provenance))
    if chip_drc is not None:
        known = {spec.id for spec in SPECS}
        checks.extend(check for check_id, check in chip_drc.items() if check_id not in known)
        if resolved.get("KLAYOUT_DENSITY_RUNSET"):
            step = _latest_step(run, "klayout-density")
            value = metrics.get("klayout__density_error__count")
            label = "Pattern density (PDK density deck)"
            if not isinstance(value, int | float):
                checks.append(BuildCheck(id="density", label=label, status="missing",
                                         step=step.name if step else None,
                                         detail="No density result was recorded."))
            else:
                producer, unproven = provenance.check("klayout__density_error__count", value)
                status = "missing" if unproven else ("passed" if value == 0 else "failed")
                checks.append(BuildCheck(
                    id="density", label=label, status=status, value=float(value),
                    step=producer or (step.name if step else None),
                    detail=f"Result is not proven: {unproven}." if unproven else
                    f"{value:g} density violation(s) (clear area >= 40 % per layer)."))
        for check_id, label, suffix, variable in CHIP_STEPS:
            step = _latest_step(run, suffix)
            performed = step_performed(step)
            configured = bool(resolved.get(variable))
            if performed:
                status = "passed"
                detail = "Ran the PDK generator; checked by the DRC steps after it."
            elif configured:
                status, detail = "missing", f"{variable} is set but the step did not execute."
            else:
                status, detail = ("not_performed", "Left out: it is off in the chip settings. "
                                  "A factory round asks for it.")
            checks.append(BuildCheck(
                id=check_id, label=label, status=status, required=configured,
                step=step.name if step else None, detail=detail))
    known = {spec.id for spec in SPECS}
    # Target-profile requirements, plus any extra check that did not replace a spec above.
    checks.extend(check for check_id, check in (extra or {}).items() if check_id not in known)
    if stopped:
        drop = _latest_step(run, "openroad-irdropreport")
        early = {} if drop and (drop / "state_out.json").is_file() else {"ir_drop"}
        checks = [check if check.status != "missing" and check.id not in early
                  else check.model_copy(update={"status": "not_performed", "value": None,
                                                "detail": STOPPED}) for check in checks]
    accepted = not ended and not any(check.blocking for check in checks)
    return BuildEvidence(accepted=accepted, policy=POLICY, checks=checks)


def recheck_constraints(run: Path, previous: BuildEvidence,
                        exempt: Exemption | None = None, unused_sdc: str | None = None,
                        ended: bool = False) -> BuildEvidence:
    """A finished build's evidence with its timing-constraint check recomputed from the
    run's own STA reports under the current rules (for example a target exemption that a
    later release proves from the netlist). Every other check is kept exactly as recorded;
    acceptance follows from the result, and the check says it was re-checked. A build that
    LibreLane ``ended`` with an error stays not accepted."""
    if ended and any(check.id == "constraints" and check.detail == STOPPED
                     for check in previous.checks):
        return previous.model_copy(update={"accepted": False})
    resolved = _read_json(run / "resolved.json")
    fresh = _constraints(run, resolved, _latest_step(run, "openroad-stapostpnr"), exempt,
                         unused_sdc)
    fresh = fresh.model_copy(update={"detail": fresh.detail + " (Re-checked from this build's "
                                     "own reports with the current rules; nothing was rerun.)"})
    checks = [fresh if check.id == "constraints" else check for check in previous.checks]
    if not any(check.id == "constraints" for check in previous.checks):
        checks.append(fresh)
    return BuildEvidence(accepted=not ended and not any(check.blocking for check in checks),
                         policy=previous.policy, checks=checks)


def replace_checks(previous: BuildEvidence, fresh: dict[str, BuildCheck], *,
                   ended: bool = False) -> BuildEvidence:
    """``previous`` with the checks of ``fresh`` in place of the recorded ones; a check that the
    build did not know yet is added. Acceptance follows from the result, except for a build that
    LibreLane ``ended`` with an error."""
    known = {check.id: check for check in previous.checks}
    checks = [check if check.id not in fresh else fresh[check.id].model_copy(update={
        "step": fresh[check.id].step or check.step,
        "detail": f"{fresh[check.id].detail} (Checked again on this build's own layout.)"})
        for check in previous.checks]
    checks += [check for check_id, check in fresh.items() if check_id not in known]
    return BuildEvidence(accepted=not ended and not any(check.blocking for check in checks),
                         policy=previous.policy, checks=checks, scope=previous.scope)


def summary(evidence: BuildEvidence) -> str:
    blocking = [check for check in evidence.checks if check.blocking]
    return "; ".join(
        f"{check.label} {'missing' if check.status == 'missing' else 'failed'}: {check.detail}"
        for check in blocking)
