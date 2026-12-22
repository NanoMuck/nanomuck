from copy import deepcopy
from pathlib import Path

from fastapi.testclient import TestClient
from nanomuckd.app import app
from nanomuckd.projects import ProjectService

client = TestClient(app)


def test_settings_schema_and_validated_atomic_update(tmp_path: Path):
    service = ProjectService()
    project = service.create(str(tmp_path), "Tuning", "counter")
    original = project.descriptor
    draft = deepcopy(original)
    draft["asic"]["clock"]["periodNs"] = 25
    draft["asic"]["tuning"] = {"FP_CORE_UTIL": 40, "PL_TARGET_DENSITY_PCT": 55,
                               "SYNTH_STRATEGY": "DELAY 2"}
    schema = client.get("/api/v1/projects/settings-schema").json()
    assert "tuning" in schema["properties"]["asic"]["properties"]
    payload = {"descriptorPath": project.descriptorPath, "expectedDescriptor": original,
               "descriptor": draft}
    response = client.put("/api/v1/projects/settings", json=payload)
    assert response.status_code == 200, response.text
    assert service.open(project.descriptorPath).descriptor == draft
    assert client.put("/api/v1/projects/settings", json=payload).status_code == 400
    assert service.open(project.descriptorPath).descriptor == draft


def test_invalid_parameters_leave_project_unchanged(tmp_path: Path):
    service = ProjectService()
    project = service.create(str(tmp_path), "Invalid", "counter")
    before = Path(project.descriptorPath).read_bytes()
    for overrides in [{"FP_CORE_UTIL": 101}, {"PL_TARGET_DENSITY_PCT": 0},
                      {"SYNTH_STRATEGY": "shell-command"}, {"UNKNOWN": True}]:
        draft = deepcopy(project.descriptor)
        draft["asic"]["tuning"] = overrides
        response = client.put("/api/v1/projects/settings", json={
            "descriptorPath": project.descriptorPath, "expectedDescriptor": project.descriptor,
            "descriptor": draft,
        })
        assert response.status_code == 400
        assert Path(project.descriptorPath).read_bytes() == before
    draft = deepcopy(project.descriptor)
    draft["asic"]["dieArea"] = [0, 0, 0, 100]
    response = client.put("/api/v1/projects/settings", json={
        "descriptorPath": project.descriptorPath, "expectedDescriptor": project.descriptor,
        "descriptor": draft,
    })
    assert response.status_code == 400


def test_analog_and_mixed_settings_round_trip(tmp_path: Path):
    service = ProjectService()
    for template in ("rc-transient", "sky130-ota", "pwm-analog-chip"):
        project = service.create(str(tmp_path), template, template)
        draft = deepcopy(project.descriptor)
        if "analog" in draft:
            draft["analog"]["analysis"]["stop"] = "20m"
        if "layout" in draft and "postLayout" in draft["layout"]:
            draft["layout"]["postLayout"]["rcThresholdMilliohms"] = 10
        updated = service.save_settings(project.descriptorPath, project.descriptor, draft)
        assert updated.descriptor == draft


def test_running_project_cannot_change_settings(tmp_path: Path, monkeypatch):
    from types import SimpleNamespace

    from nanomuckd.app import flow_jobs

    project = ProjectService().create(str(tmp_path), "Running", "counter")
    monkeypatch.setattr(flow_jobs, "list", lambda: [SimpleNamespace(
        projectRoot=project.root, status="running"
    )])
    response = client.put("/api/v1/projects/settings", json={
        "descriptorPath": project.descriptorPath, "expectedDescriptor": project.descriptor,
        "descriptor": project.descriptor,
    })
    assert response.status_code == 409
