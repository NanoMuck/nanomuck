from datetime import UTC, datetime

from nanomuckd.models import Job
from nanomuckd.run_names import run_name


def test_new_and_legacy_job_names_persist_without_changing_identity():
    record = {
        "id": "asic-dgee46cb", "kind": "asic_flow", "projectRoot": "/project",
        "projectName": "Tiny8", "createdAt": "2026-10-12T07:30:00Z",
        "artifacts": [{"name": "cpu.gds", "path": "runs/asic-dgee46cb/cpu.gds",
                       "mediaType": "application/octet-stream"}],
    }
    job = Job.model_validate(record)
    assert job.runName == "Tiny8 · ASIC build · 12 Oct 2026, 07:30:00 UTC"
    saved = job.model_dump(mode="json")
    assert Job.model_validate(saved).runName == job.runName
    assert saved["id"] == record["id"]
    assert saved["artifacts"] == record["artifacts"]
    assert "runName" not in record  # Viewing an old record does not mutate it.


def test_custom_name_and_missing_legacy_dates():
    assert run_name({"runName": "CPU routing experiment"}) == "CPU routing experiment"
    assert "Undated run" in run_name({"kind": "simulation"})
    assert "Undated run" in run_name({"createdAt": "invalid"})
    assert "SPICE simulation" in run_name({"kind": "analog_simulation"})


def test_the_four_digital_checks_have_four_names():
    names = [run_name({"id": f"{mode}-1a2b", "kind": "digital_verification"}).split(" · ")[1]
             for mode in ("formal", "equivalence", "cdc", "constraints", "script")]
    assert names == ["Formal checks", "Reference equivalence", "Clock / reset review",
                     "Draft constraints", "Digital verification"]


def test_block_identity_and_time_zone():
    name = run_name({"projectName": "CPU", "kind": "asic_flow", "runOptions": {"block": "alu"},
                     "createdAt": datetime(2026, 10, 12, 7, 30, tzinfo=UTC)})
    assert "ASIC build / alu" in name
    assert "07:30:00 UTC" in name


def test_a_run_of_one_of_several_tests_has_its_name():
    record = {"projectName": "CPU", "kind": "simulation", "test": {"name": "Reset"}}
    assert run_name(record).split(" · ")[1] == "RTL simulation / Reset"
    assert run_name(record | {"test": {"name": "x" * 60}}).split(" · ")[1] == (
        f"RTL simulation / {'x' * 40}")
    for none in (None, {}, {"name": ""}, "damaged"):
        assert run_name(record | {"test": none}).split(" · ")[1] == "RTL simulation"
