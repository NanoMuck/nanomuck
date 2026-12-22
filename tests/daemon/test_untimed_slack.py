"""OpenSTA writes 1e39 as the slack when it timed no path. Every place that shows or compares a
slack leaves such a number out and says that nothing was timed. No EDA tool runs here."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from nanomuckd import inference_lab
from nanomuckd.adapters.librelane import LibreLaneAdapter
from nanomuckd.adapters.orfs import OrfsAdapter
from nanomuckd.build_evidence import timed_slack
from nanomuckd.experiments import metrics
from nanomuckd.models import Job, JobArtifact
from nanomuckd.overview import check_hint
from nanomuckd.pipeline import _stage_metrics, build_pipeline
from nanomuckd.projects import ProjectService
from pipeline_fixtures import PASSING, evidence, new_project, stage_map, write_job, write_run

NOTHING = 1e39


@pytest.mark.parametrize(("written", "slack"), [
    (0, 0.0), (-4.79, -4.79), (13.7, 13.7), (9.9e29, 9.9e29),
    (NOTHING, None), (-NOTHING, None), (int(NOTHING), None), (10**400, None),
    (float("inf"), None), (float("nan"), None), (True, None), ("1.5", None), (None, None)])
def test_a_slack_counts_only_when_a_path_was_timed(written: object, slack: float | None) -> None:
    assert timed_slack(written) == slack


def final_metrics(tmp_path: Path, **values: float) -> Path:
    path = tmp_path / "final" / "metrics.json"
    path.parent.mkdir()
    path.write_text(json.dumps(values), encoding="utf-8")
    return path


def test_the_numbers_of_a_build_leave_it_out(tmp_path: Path) -> None:
    path = final_metrics(tmp_path, timing__setup__ws=NOTHING, timing__setup__wns=0,
                         design__instance__count=12)
    found = LibreLaneAdapter._parse_metrics(path)
    assert found.wns is None and found.cellCount == 12


def test_a_candidate_without_a_timed_path_has_no_slack_to_compare(tmp_path: Path) -> None:
    """It stood in the table with the best number of all candidates, and its timing as met."""
    final_metrics(tmp_path, timing__setup__ws=NOTHING, timing__hold__ws=NOTHING,
                  timing__setup__tns=0, route__wirelength=310)
    job = Job(id="asic-1", projectRoot=str(tmp_path), projectName="p", artifacts=[
        JobArtifact(name="metrics.json", path="final/metrics.json", mediaType="application/json")])
    found = {item.id: item for item in metrics.asic_measurements(tmp_path, job)}
    assert found["setup_wns"].value is None and found["hold_wns"].value is None
    assert found["setup_tns"].value is None  # a sum of nothing is not 0 ns of late paths
    assert found["setup_wns"].note == "No path was timed in this build."
    assert found["wirelength"].value == 310
    judged = metrics.asic_evidence("succeeded", job, list(found.values()))
    assert judged.timing == "unavailable"
    assert judged.timingDetail.startswith("No path was timed for setup and hold")


def test_a_flow_that_counts_in_picoseconds_leaves_it_out() -> None:
    timed = {"detailedroute__route__drc_errors": 0, "finish__timing__hold__ws": 30.0}
    for registers in ({}, {"finish__design__instance__count__class:sequential_cell": 4}):
        built = OrfsAdapter.evidence({**timed, "finish__timing__setup__ws": NOTHING, **registers})
        setup = next(check for check in built.checks if check.id == "setup")
        assert not built.accepted and setup.status == "missing" and setup.value is None
        assert setup.detail.startswith("No path was timed")
    gates = OrfsAdapter.evidence({**timed, "finish__timing__setup__ws": NOTHING,
                                  "finish__design__instance__count__class:inverter": 4})
    setup = next(check for check in gates.checks if check.id == "setup")
    assert gates.accepted and setup.status == "review" and "no registers" in setup.detail
    assert OrfsAdapter.slack_ns({"finish__timing__setup__ws": NOTHING}) is None
    assert OrfsAdapter.slack_ns({"finish__timing__setup__ws": 12.5}) == 0.0125
    assert OrfsAdapter.slack_ns({}) is None


def test_the_timing_stage_leaves_it_out(tmp_path: Path) -> None:
    found = _stage_metrics(tmp_path, None, "asic-1", [], "timing", {
        "timing__setup__ws": NOTHING, "timing__hold__ws": 0.4, "power__total": 0.01})
    assert [item["key"] for item in found] == ["timing__hold__ws", "power__total"]


def test_the_lab_does_not_call_it_the_worst_or_the_judged_slack(tmp_path: Path) -> None:
    record = {"id": "asic-1", "artifacts": [], "metrics": {"wns": NOTHING}, "buildEvidence": {
        "checks": [{"id": "setup", "status": "passed", "value": NOTHING}]}}
    corner = inference_lab.SETUP_CORNER
    for final in ({}, {f"{corner}nom_tt": NOTHING}):
        setup = inference_lab.setup_summary(ProjectService(), tmp_path, record, final)
        assert setup["judgedSlackNs"] is None and setup["worstSlackNs"] is None
        assert inference_lab.describe_setup(setup) == ""
    setup = inference_lab.setup_summary(
        ProjectService(), tmp_path, record, {f"{corner}nom_tt": NOTHING, f"{corner}nom_ss": 3.0})
    assert setup["worstSlackNs"] == 3.0 and setup["corners"] == 1


def test_a_timing_check_without_a_number_does_not_advise_a_slower_clock(tmp_path: Path) -> None:
    late = check_hint({"id": "setup", "status": "failed", "value": -0.2})
    assert late is not None and late.startswith("Lengthen the clock period")
    missing = {"id": "setup", "label": "Setup timing", "status": "missing", "required": True,
               "value": None, "detail": "No path was timed.", "step": "OpenROAD.STAPostPNR"}
    advice = check_hint(missing)
    assert advice is not None and "Lengthen" not in advice and "build again" in advice
    gates = check_hint({**missing, "status": "review"})
    assert gates is not None and "Lengthen" not in gates and "accept it" in gates
    # One checked corner has no path and the others are fine: the slack is no trouble.
    corner = {**missing, "status": "review", "value": 0.4,
              "detail": "Worst setup slack 0.400 ns at nom_tt. Not timed: max_ss."}
    for kind in ("setup", "hold"):
        assert "why the others have no path" in (check_hint({**corner, "id": kind}) or "")
    late_too = {**corner, "detail": "Met at the checked corners, *tt* (worst 0.400 ns); 1 unchecked"
                                    " corner(s) violate, worst -0.100 ns at nom_ss. Not timed: a."}
    assert check_hint(late_too) == late
    # A record of an older version has no value field at all.
    assert check_hint({"id": "setup", "status": "failed"}) == late
    assert check_hint({"id": "lvs", "status": "missing", "value": None}) == check_hint(
        {"id": "lvs", "status": "failed", "value": 3.0})

    projects, project = new_project(tmp_path)
    others = [item for item in PASSING if item["id"] != "setup"]
    write_job(projects, project, "asic-aaaaaaaaaaaa", status="failed",
              evidence=evidence([*others, missing], accepted=False))
    write_run(project, "asic-aaaaaaaaaaaa")
    assert stage_map(build_pipeline(project, projects))["timing"]["hint"] == advice
