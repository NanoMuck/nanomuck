import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

import pytest
from nanomuckd.projects import ProjectService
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


def test_a_result_of_an_earlier_version_stays_evidence_of_an_unchanged_project(tmp_path):
    """The page of the run called it current, and this list had lost it: the record does not name
    the circuit, which no version looked for before."""
    projects = ProjectService()
    made = projects.create(str(tmp_path), "Amp", "empty")
    for name, text in {"analog/amp.sch": "v {}\n", "cace/amp.yaml":
                       "name: amp\npaths:\n  root: ..\n  schematic: analog\n"}.items():
        Path(made.root, name).parent.mkdir(exist_ok=True)
        Path(made.root, name).write_text(text, encoding="utf-8")
    project = made.model_copy(update={"descriptor": made.descriptor | {
        "characterization": {"datasheet": "cace/amp.yaml"}}})
    files = dict(projects.input_fingerprint(project))
    files["descriptor"] = files["descriptor"][-64:]
    del files["analog/amp.sch"]
    run = Path(project.root, ".wafersmith", "runs", "cace-1")
    run.mkdir(parents=True)

    def passed(**more) -> bool:
        (run / "job.json").write_text(json.dumps({
            "id": "cace-1", "projectRoot": project.root, "kind": "characterization",
            "status": "succeeded", "inputFingerprint": files, "artifacts": [],
            "createdAt": (datetime.now(UTC) + timedelta(hours=1)).isoformat(), **more}))
        return next(check["passed"] for check in assess_signoff(project, projects)["checks"]
                    if check["name"] == "CACE characterization")

    assert passed()
    assert not passed(createdAt=(datetime.now(UTC) - timedelta(hours=1)).isoformat())
    assert not passed(inputFingerprint=files | {"descriptor": "0" * 64})  # other settings
    assert not passed(inputFingerprint=files | {"cace/amp.yaml": "0" * 64})
