import json
from types import SimpleNamespace

import pytest
from nanomuckd.signoff import assess_signoff


def test_stale_success_is_not_signoff(tmp_path):
    project = SimpleNamespace(root=str(tmp_path), descriptor={"asic": {}})
    projects = SimpleNamespace(input_fingerprint=lambda _: {"src/top.v": "new"})
    run = tmp_path / ".wafersmith" / "runs" / "old"
    run.mkdir(parents=True)
    (run / "job.json").write_text(
        json.dumps(
            {
                "id": "old",
                "projectRoot": str(tmp_path),
                "kind": "asic_flow",
                "status": "succeeded",
                "inputFingerprint": {"src/top.v": "old"},
                "artifacts": [],
            }
        )
    )
    result = assess_signoff(project, projects)
    assert not result["readyForTapeout"]
    assert not next(c for c in result["checks"] if c["name"] == "Digital physical flow")["passed"]


@pytest.mark.parametrize("last,passed", [("failed", False), ("cancelled", True)])
def test_latest_failure_overrides_current_success(tmp_path, last, passed):
    project = SimpleNamespace(root=str(tmp_path), descriptor={"asic": {}})
    projects = SimpleNamespace(input_fingerprint=lambda _: {"src/top.v": "same"})
    for index, status in enumerate(["succeeded", last]):
        run = tmp_path / ".wafersmith" / "runs" / str(index)
        run.mkdir(parents=True)
        (run / "job.json").write_text(
            json.dumps(
                {
                    "id": str(index),
                    "createdAt": str(index),
                    "projectRoot": str(tmp_path),
                    "kind": "asic_flow",
                    "status": status,
                    "inputFingerprint": {"src/top.v": "same"},
                    "artifacts": [],
                }
            )
        )
    result = assess_signoff(project, projects)
    flow = next(c for c in result["checks"] if c["name"] == "Digital physical flow")
    assert flow["passed"] is passed


@pytest.mark.parametrize("extra", [
    {"stage": "partial"}, {"experiment": {"id": "e"}}, {"runOptions": {"block": "vref"}}])
def test_a_build_that_was_stopped_early_or_is_not_of_this_chip_is_no_evidence(tmp_path, extra):
    project = SimpleNamespace(root=str(tmp_path), descriptor={"asic": {}})
    projects = SimpleNamespace(input_fingerprint=lambda _: {"src/top.v": "same"})
    for index, more in enumerate([{"status": "failed"}, {"status": "succeeded", **extra}]):
        run = tmp_path / ".wafersmith" / "runs" / str(index)
        run.mkdir(parents=True)
        (run / "job.json").write_text(json.dumps({
            "id": str(index), "createdAt": str(index), "projectRoot": str(tmp_path),
            "kind": "asic_flow", "inputFingerprint": {"src/top.v": "same"}, "artifacts": [],
            **more}))
    result = assess_signoff(project, projects)
    flow = next(c for c in result["checks"] if c["name"] == "Digital physical flow")
    assert flow["passed"] is False


@pytest.mark.parametrize("status", ["succeeded", "failed", "running", "cancelled"])
def test_a_timing_check_leaves_the_build_before_it_as_it_is(tmp_path, status):
    """"Check the timing" is a build up to one step, with the stage "partial" only at a good end."""
    project = SimpleNamespace(root=str(tmp_path), descriptor={"asic": {}})
    projects = SimpleNamespace(input_fingerprint=lambda _: {"src/top.v": "same"})
    check = {"status": status, "stage": "partial" if status == "succeeded" else "synthesis",
             "runOptions": {"toStep": "OpenROAD.STAPrePNR"}}
    for index, more in enumerate([{"status": "succeeded", "stage": "gds"}, check]):
        run = tmp_path / ".wafersmith" / "runs" / str(index)
        run.mkdir(parents=True)
        (run / "job.json").write_text(json.dumps({
            "id": str(index), "createdAt": str(index), "projectRoot": str(tmp_path),
            "kind": "asic_flow", "inputFingerprint": {"src/top.v": "same"}, "artifacts": [],
            **more}))
    result = assess_signoff(project, projects)
    flow = next(c for c in result["checks"] if c["name"] == "Digital physical flow")
    assert flow["passed"] is True
