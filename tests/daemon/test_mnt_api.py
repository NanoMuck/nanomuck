"""MNT routes end to end on a real project folder: process from a showcase template, cross-section,
save protection, materials adoption into the process profile, mask set save/preview/export, lab
profile and run cards (out of date after a process change)."""

from __future__ import annotations

import copy
import hashlib
import json
import re
import time
from datetime import datetime
from pathlib import Path

import klayout.db as db
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from nanomuckd.app import app
from nanomuckd.mnt import masks, showcase
from nanomuckd.mnt.api import build_router
from nanomuckd.models import Job
from nanomuckd.projects import ProjectService
from nanomuckd.run_findings import review_run


def make(tmp_path: Path):
    main = TestClient(app)
    api = FastAPI()
    api.include_router(build_router(ProjectService()))
    project = main.post(
        "/api/v1/projects", json={"parentPath": str(tmp_path), "name": "Mnt", "template": "empty"}
    ).json()
    return main, TestClient(api), project["descriptorPath"], Path(project["root"])


def test_calculator_routes(tmp_path: Path) -> None:
    _, api, _, _ = make(tmp_path)
    catalogue = api.get("/api/v1/mnt/calculators").json()
    assert any(c["id"] == "oxidation-deal-grove" for c in catalogue["calculators"])
    answer = api.post(
        "/api/v1/mnt/calculators/vacuum-pump-down",
        json={"values": {"volume_l": 100, "speed_l_s": 10, "start_mbar": 1000, "end_mbar": 0.1}},
    )
    assert answer.status_code == 200 and abs(answer.json()["outputs"][0]["value"] - 92.1034) < 1e-3
    missing = api.post(
        "/api/v1/mnt/calculators/vacuum-pump-down", json={"values": {"volume_l": 100}}
    )
    assert missing.status_code == 400 and set(missing.json()["missing"]) == {
        "speed_l_s",
        "start_mbar",
        "end_mbar",
    }
    assert api.post("/api/v1/mnt/calculators/nope", json={"values": {}}).status_code == 400


def test_process_from_template_simulate_and_save_protection(tmp_path: Path) -> None:
    _, api, path, root = make(tmp_path)
    assert (
        api.get("/api/v1/mnt/process", params={"descriptorPath": path}).json()["configured"]
        is False
    )
    state = api.post(
        "/api/v1/mnt/process", json={"descriptorPath": path, "template": "thin-film-resistor"}
    ).json()
    assert state["configured"] and (root / "mnt" / "process.json").is_file()
    again = api.post("/api/v1/mnt/process", json={"descriptorPath": path})
    assert again.status_code == 400  # never overwritten
    sim = api.post("/api/v1/mnt/process/simulate", json={"descriptorPath": path}).json()
    assert len(sim["steps"]) == 11 and sim["digest"] == state["digest"]
    changed = copy.deepcopy(state["process"])
    changed["steps"][6]["thicknessNm"] = 150
    same_revision = api.put(
        "/api/v1/mnt/process",
        json={"descriptorPath": path, "process": changed, "expectedSha256": state["sha256"]},
    )
    assert same_revision.status_code == 400 and "revision" in same_revision.json()["detail"]
    changed["revision"] = "0.2.0"
    stale = api.put(
        "/api/v1/mnt/process",
        json={"descriptorPath": path, "process": changed, "expectedSha256": "0" * 64},
    )
    assert stale.status_code == 400 and "changed on disk" in stale.json()["detail"]
    saved = api.put(
        "/api/v1/mnt/process",
        json={"descriptorPath": path, "process": changed, "expectedSha256": state["sha256"]},
    )
    assert saved.status_code == 200 and saved.json()["digest"] != state["digest"]


def test_simulate_a_template_without_a_project(tmp_path: Path) -> None:
    _, api, _, _ = make(tmp_path)
    sim = api.post("/api/v1/mnt/process/simulate", json={"template": "pressure-sensor"})
    assert sim.status_code == 200 and sim.json()["label"] == "formula"


def test_material_adoption_records_an_assumed_fact_with_its_source(tmp_path: Path) -> None:
    main, api, path, _ = make(tmp_path)
    profile = main.post("/api/v1/microfabrication/profile", json={"descriptorPath": path}).json()
    layer = profile["profile"]["materials"][0]["id"]
    adopted = api.post(
        "/api/v1/mnt/materials/adopt",
        json={
            "descriptorPath": path,
            "profileMaterial": layer,
            "libraryMaterial": "pt",
            "property": "tcr_per_k",
            "expectedSha256": profile["sha256"],
        },
    )
    assert adopted.status_code == 200, adopted.text
    fact = adopted.json()["adopted"]
    assert (
        fact["status"] == "assumed" and "IEC 60751" in fact["source"] and fact["value"] == 3.85e-3
    )
    stale = api.post(
        "/api/v1/mnt/materials/adopt",
        json={
            "descriptorPath": path,
            "profileMaterial": layer,
            "libraryMaterial": "pt",
            "property": "tcr_per_k",
            "expectedSha256": profile["sha256"],
        },
    )
    assert stale.status_code == 400


def test_mask_set_save_preview_and_export_reads_back_identically(tmp_path: Path) -> None:
    _, api, path, root = make(tmp_path)
    state = api.get("/api/v1/mnt/masks", params={"descriptorPath": path}).json()
    doc = state["maskset"]
    doc["devices"] = [
        {
            "id": "r1",
            "type": "resistor",
            "x": 0,
            "y": 0,
            "params": {"widthUm": 10, "lengthUm": 500, "padUm": 100},
            "layers": {"film": "m1"},
        }
    ]
    doc["rules"] = [
        {
            "id": "w",
            "kind": "width",
            "layer": "m1",
            "value": {"value": 5, "status": "assumed", "source": "teaching"},
        }
    ]
    preview = api.post("/api/v1/mnt/masks/preview", json={"maskset": doc}).json()
    assert preview["checks"][0]["status"] == "review" and preview["layers"][0]["polygonCount"] == 1
    saved = api.put("/api/v1/mnt/masks", json={"descriptorPath": path, "maskset": doc}).json()
    exported = api.post(
        "/api/v1/mnt/masks/export", json={"descriptorPath": path, "expectedSha256": saved["sha256"]}
    )
    assert exported.status_code == 200, exported.text
    body = exported.json()
    assert body["readbackIdentical"] is True and body["fabricationApproved"] is False
    gds = next(a["path"] for a in body["artifacts"] if a["name"] == "maskset.gds")
    assert (root / gds).is_file()


def test_the_record_of_a_mask_file_keeps_the_result_of_its_rules(tmp_path: Path) -> None:
    main, api, path, root = make(tmp_path)
    query = {"descriptorPath": path}
    doc = api.get("/api/v1/mnt/masks", params=query).json()["maskset"]
    doc["drawn"] = [{"layer": "m1", "polygons": [[[0, 0], [4, 0], [4, 100], [0, 100]]]}]
    fact = {"value": 5, "status": "assumed", "source": "teaching"}
    unknown = {"value": None, "status": "unknown", "source": None}
    doc["rules"] = [
        {"id": "w", "kind": "width", "layer": "m1", "value": fact},
        {"id": "s", "kind": "space", "layer": "m1", "value": fact},
        {"id": "x", "kind": "width", "layer": "m1", "value": unknown},
    ]
    saved = api.put("/api/v1/mnt/masks", json={**query, "maskset": doc}).json()
    done = api.post("/api/v1/mnt/masks/export", json={**query, "expectedSha256": saved["sha256"]})
    body = done.json()
    said = (
        "1 rule failed with 1 finding. 1 rule was not checked. 1 rule has no finding, but the "
        "lab has not confirmed its value."
    )
    assert body["rulesSaid"] == said
    job = json.loads((root / f".wafersmith/runs/{body['id']}/job.json").read_text("utf-8"))
    assert job["ruleResults"] == {
        "passed": 0, "review": 1, "failed": 1, "notRun": 1, "findings": 1,
    }  # fmt: skip
    # The list of runs, and the review with every rule.
    overview = main.get("/api/v1/projects/overview", params=query).json()
    run = next(item for item in overview["runs"] if item["id"] == body["id"])
    assert (run["state"], run["short"]) == ("review", "1 rule failed")
    rules = review_run(Job.model_validate(job))["checks"]
    assert [(rule["id"], rule["status"]) for rule in rules] == [
        ("w", "failed"), ("s", "review"), ("x", "not_performed"),
    ]  # fmt: skip
    assert rules[0]["label"] == "w: width at least 5 µm on m1"
    assert rules[0]["detail"].startswith("1 finding. Checked by KLayout")


def test_a_mask_file_never_leaves_a_shape_out(tmp_path: Path) -> None:
    _, api, path, root = make(tmp_path)
    query = {"descriptorPath": path}
    doc = api.get("/api/v1/mnt/masks", params=query).json()["maskset"]
    wire = [[120, 40], [120.0004, 40], [120.0004, 60], [120, 60]]
    square = [[0, 0], [5, 0], [5, 5], [0, 5]]
    doc["drawn"] = [{"layer": doc["layers"][0]["id"], "polygons": [square, wire]}]
    # What was typed can be saved; only the file for the mask shop is refused.
    saved = api.put("/api/v1/mnt/masks", json={**query, "maskset": doc})
    assert saved.status_code == 200, saved.text
    refused = api.post(
        "/api/v1/mnt/masks/export", json={**query, "expectedSha256": saved.json()["sha256"]}
    )
    assert refused.status_code == 400
    assert refused.json()["detail"].startswith("1 shape would be missing in the file. ")
    assert "120, 50 µm" in refused.json()["detail"]
    assert not (root / ".wafersmith" / "runs").exists()


def test_a_mask_file_never_leaves_a_finger_out(tmp_path: Path) -> None:
    _, api, path, root = make(tmp_path)
    query = {"descriptorPath": path}
    doc = api.get("/api/v1/mnt/masks", params=query).json()["maskset"]
    bar = [[0, 0], [50, 0], [50, 20], [12, 20], [12, 60], [10, 60], [10, 20], [0, 20]]
    doc["drawn"] = [{"layer": doc["layers"][0]["id"], "polygons": [bar]}]
    doc["layers"][0]["biasUm"] = -1.0  # half the width of the finger that stands on the bar
    saved = api.put("/api/v1/mnt/masks", json={**query, "maskset": doc}).json()
    refused = api.post(
        "/api/v1/mnt/masks/export", json={**query, "expectedSha256": saved["sha256"]}
    )
    assert refused.status_code == 400
    assert refused.json()["detail"].startswith(
        "1 narrow part of a shape would be missing in the file. "
    )
    assert "11, 40 µm" in refused.json()["detail"]
    assert not (root / ".wafersmith" / "runs").exists()


def test_run_card_from_the_process_goes_out_of_date_after_a_change(tmp_path: Path) -> None:
    _, api, path, _ = make(tmp_path)
    state = api.post(
        "/api/v1/mnt/process", json={"descriptorPath": path, "template": "thin-film-resistor"}
    ).json()
    card = api.post(
        "/api/v1/mnt/runs", json={"descriptorPath": path, "title": "Run 1", "samples": ["W1", "W2"]}
    ).json()
    assert card["outOfDate"] is False and len(card["card"]["rows"]) == 10
    run_id = card["card"]["id"]
    row = api.put(
        f"/api/v1/mnt/runs/{run_id}/row",
        json={
            "descriptorPath": path,
            "number": 2,
            "expectedSha256": card["sha256"],
            "changes": {
                "actual": {"temperatureC": 1049, "timeMin": 62},
                "operator": "A. Student",
                "status": "done",
            },
        },
    )
    assert row.status_code == 200, row.text
    assert row.json()["card"]["rows"][1]["planned"]["temperatureC"] == 1050  # planned stays
    refused = api.put(
        f"/api/v1/mnt/runs/{run_id}/row",
        json={
            "descriptorPath": path,
            "number": 2,
            "expectedSha256": row.json()["sha256"],
            "changes": {"planned": {"temperatureC": 900}},
        },
    )
    assert refused.status_code == 400
    deviated = api.put(
        f"/api/v1/mnt/runs/{run_id}/row",
        json={
            "descriptorPath": path,
            "number": 3,
            "expectedSha256": row.json()["sha256"],
            "changes": {"status": "deviated"},
        },
    )
    assert deviated.status_code == 400
    assert 'Fill in "What was different" first' in deviated.json()["detail"]
    changed = copy.deepcopy(state["process"])
    changed["revision"] = "0.2.0"
    changed["steps"][1]["timeMin"] = 90
    api.put(
        "/api/v1/mnt/process",
        json={"descriptorPath": path, "process": changed, "expectedSha256": state["sha256"]},
    )
    again = api.get(f"/api/v1/mnt/runs/{run_id}", params={"descriptorPath": path}).json()
    assert again["outOfDate"] is True
    page = api.get(f"/api/v1/mnt/runs/{run_id}/print", params={"descriptorPath": path})
    assert page.status_code == 200 and "older revision" in page.text and "A. Student" in page.text
    listing = api.get("/api/v1/mnt/runs", params={"descriptorPath": path}).json()
    assert listing["cards"][0]["outOfDate"] is True


def test_lab_profile_limits_warn_on_the_run_card(tmp_path: Path) -> None:
    _, api, path, _ = make(tmp_path)
    process = api.post(
        "/api/v1/mnt/process", json={"descriptorPath": path, "template": "thin-film-resistor"}
    ).json()
    lab = {
        "schemaVersion": 1,
        "name": "Teaching lab",
        "document": {"title": "Lab rules", "source": "rules.pdf", "date": None},
        "machines": [
            {
                "id": "furnace-1",
                "kind": "furnace",
                "name": "Furnace 1",
                "limits": {
                    "maxTemperatureC": {
                        "value": 1000,
                        "status": "confirmed",
                        "source": "rules.pdf p. 3",
                    }
                },
            }
        ],
    }
    assert api.put("/api/v1/mnt/lab", json={"descriptorPath": path, "lab": lab}).status_code == 200
    changed = copy.deepcopy(process["process"])
    changed["revision"] = "0.1.1"
    changed["steps"][1]["equipment"] = "furnace-1"
    api.put(
        "/api/v1/mnt/process",
        json={"descriptorPath": path, "process": changed, "expectedSha256": process["sha256"]},
    )
    card = api.post("/api/v1/mnt/runs", json={"descriptorPath": path}).json()
    assert any("maxTemperatureC" in warning for warning in card["card"]["rows"][1]["labWarnings"])


# --- All ten showcase projects from the first click to the run card -------------------------------
def mask_set_with(api: TestClient, blank: dict, kinds: list[str]) -> dict:
    """The devices of a showcase project side by side, every role on a layer of its own."""
    library = {
        item["type"]: item for item in api.get("/api/v1/mnt/masks/library").json()["devices"]
    }
    doc = {**blank, "layers": [], "devices": [], "rules": [], "wafer": None}
    right = 50.0
    for kind in kinds:
        spec = library[kind]
        left, bottom, far, _ = spec["boundsUm"]
        roles = {}
        for role in spec["roles"]:
            if role not in [layer["id"] for layer in doc["layers"]]:
                doc["layers"].append(
                    {"id": role, "name": role, "gdsLayer": len(doc["layers"]) + 1, "datatype": 0}
                )
                doc["rules"].append(
                    {
                        "id": f"width-{role}",
                        "kind": "width",
                        "layer": role,
                        "value": {"value": 0.05, "status": "assumed", "source": "teaching value"},
                    }
                )
            roles[role] = role
        doc["devices"].append(
            {
                "id": f"{kind}-1",
                "type": kind,
                "x": round(right - left, 3),
                "y": round(50.0 - bottom, 3),
                "params": {item["name"]: item["default"] for item in spec["params"]},
                "layers": roles,
            }
        )
        right += far - left + 50.0
    return doc


def check_masks(api: TestClient, path: str, root: Path, kinds: list[str]) -> None:
    query = {"descriptorPath": path}
    state = api.get("/api/v1/mnt/masks", params=query).json()
    if not kinds:  # the optical filter covers the whole glass: there is nothing to draw
        saved = api.put("/api/v1/mnt/masks", json={**query, "maskset": state["maskset"]}).json()
        empty = api.post(
            "/api/v1/mnt/masks/export", json={**query, "expectedSha256": saved["sha256"]}
        )
        assert empty.status_code == 400 and "empty" in empty.json()["detail"]
        assert not (root / ".wafersmith" / "runs").exists()
        return
    doc = mask_set_with(api, state["maskset"], kinds)
    preview = api.post("/api/v1/mnt/masks/preview", json={"maskset": doc}).json()
    assert preview["warnings"] == []
    assert [check["status"] for check in preview["checks"]] == ["review"] * len(doc["rules"])
    assert all(layer["polygonCount"] for layer in preview["layers"])
    assert [item["unmappedRoles"] for item in preview["devices"]] == [[] for _ in kinds]
    saved = api.put("/api/v1/mnt/masks", json={**query, "maskset": doc})
    assert saved.status_code == 200, saved.text
    exported = api.post(
        "/api/v1/mnt/masks/export", json={**query, "expectedSha256": saved.json()["sha256"]}
    )
    assert exported.status_code == 200, exported.text
    answer = exported.json()
    assert answer["readbackIdentical"] and answer["fabricationApproved"] is False
    files = {item["name"]: root / item["path"] for item in answer["artifacts"]}
    written = files["maskset.gds"].read_bytes()
    assert hashlib.sha256(written).hexdigest() == answer["gdsSha256"]
    assert json.loads(files["sha256.json"].read_text())["maskset.gds"] == answer["gdsSha256"]
    # An own read of the file: the area of every layer is the sum of its devices (the cut line of a
    # ring ends on the 1 nm grid, which may change the area by some millionths of a µm²).
    layout = db.Layout()
    layout.read(str(files["maskset.gds"]))
    for layer in doc["layers"]:
        index = layout.find_layer(layer["gdsLayer"], 0)
        area = db.Region(layout.top_cell().begin_shapes_rec(index)).merged().area()
        expected = sum(
            masks.device_regions(dev)[layer["id"]].area()
            for dev in doc["devices"]
            if layer["id"] in dev["layers"]
        )
        assert expected > 0 and abs(area - expected) < 1000, layer["id"]


def check_run_card(api: TestClient, path: str, steps: list[dict]) -> None:
    query = {"descriptorPath": path}
    card = api.post("/api/v1/mnt/runs", json={**query, "title": "First run", "samples": ["W1"]})
    assert card.status_code == 200, card.text
    state = card.json()
    assert [row["title"] for row in state["card"]["rows"]] == [step["title"] for step in steps]
    assert state["outOfDate"] is False
    assert [row["labWarnings"] for row in state["card"]["rows"]] == [[] for _ in steps]
    url = f"/api/v1/mnt/runs/{state['card']['id']}"
    for number in (1, len(steps)):
        answer = api.put(
            f"{url}/row",
            json={
                **query,
                "number": number,
                "expectedSha256": state["sha256"],
                "changes": {"status": "done", "operator": "A. Student", "date": "2026-12-19"},
            },
        )
        assert answer.status_code == 200, answer.text
        state = answer.json()
    assert state["plannedLabels"]["thicknessNm"] == {"label": "Thickness", "unit": "nm"}
    assert state["progress"] == {
        "pending": len(steps) - 2,
        "done": 2,
        "skipped": 0,
        "deviated": 0,
    }
    page = api.get(f"{url}/print", params=query)
    assert page.status_code == 200 and "Not an approval" in page.text
    assert page.text.count("<tr>") == len(steps) + 1


@pytest.mark.parametrize("project_id", [item["id"] for item in showcase.projects()])
def test_showcase_project_from_start_to_run_card(project_id: str, tmp_path: Path) -> None:
    _, api, path, root = make(tmp_path)
    query = {"descriptorPath": path}
    listed = api.get("/api/v1/mnt/showcase").json()
    entry = next(item for item in listed["projects"] if item["id"] == project_id)
    assert listed["fabricationApproved"] is False and entry["hasProcess"]

    # 1. Start: the process file is made from the template.
    started = api.post("/api/v1/mnt/process", json={**query, "template": project_id})
    assert started.status_code == 200, started.text
    process = started.json()["process"]
    assert json.loads((root / "mnt" / "process.json").read_text("utf-8")) == process

    # 2. The cross-section after each step: no warning, and the same picture when the process is cut
    #    off after that step (a later step must not change an earlier picture).
    drawn = api.post("/api/v1/mnt/process/simulate", json=query).json()
    assert [snap["id"] for snap in drawn["steps"]] == [
        "start",
        *(s["id"] for s in process["steps"]),
    ]
    assert [snap["warnings"] for snap in drawn["steps"] if snap["warnings"]] == []
    for number, snap in enumerate(drawn["steps"]):
        assert snap["shapes"] and all(
            shape["x0"] < shape["x1"] and shape["z0"] < shape["z1"] for shape in snap["shapes"]
        )
        if number % 5 == 0:
            short = {**process, "steps": process["steps"][:number]}
            again = api.post("/api/v1/mnt/process/simulate", json={"process": short}).json()
            assert again["steps"][-1]["shapes"] == snap["shapes"]
    assert not any(s["material"] == "resist" for s in drawn["steps"][-1]["shapes"])

    # 3. Every calculator and evaluation with every one of its known answers.
    catalogue = {c["id"]: c for c in api.get("/api/v1/mnt/calculators").json()["calculators"]}
    titles = [item["id"] for item in entry["calculatorTitles"] + entry["evaluationTitles"]]
    assert titles == entry["calculators"] + entry["evaluations"] and titles
    for calculator in titles:
        examples = catalogue[calculator]["examples"]
        assert examples, calculator
        for example in examples:
            answer = api.post(
                f"/api/v1/mnt/calculators/{calculator}", json={"values": example["inputs"]}
            )
            assert answer.status_code == 200, answer.text
            values = {item["key"]: item["value"] for item in answer.json()["outputs"]}
            for key, expected in example["expected"].items():
                close = example["tolerance"] * (abs(expected) or 1.0)
                assert values[key] == pytest.approx(expected, abs=close), (calculator, key)

    # 4. Masks: draw, check, save, export, read back. 5. The run card.
    check_masks(api, path, root, entry["maskDevices"])
    check_run_card(api, path, process["steps"])
    # starting a second time must not overwrite the work
    before = (root / "mnt" / "process.json").read_bytes()
    assert (
        api.post("/api/v1/mnt/process", json={**query, "template": project_id}).status_code == 400
    )
    assert (root / "mnt" / "process.json").read_bytes() == before


# --- From the review of December 2026: these failed on the first version --------------------------
def test_wrong_bodies_get_a_message_and_not_a_server_error(tmp_path: Path) -> None:
    _, api, path, root = make(tmp_path)
    quiet = TestClient(api.app, raise_server_exceptions=False)
    doc = quiet.get("/api/v1/mnt/masks", params={"descriptorPath": path}).json()["maskset"]
    resistor = {
        "id": "r",
        "type": "resistor",
        "x": 0,
        "y": 0,
        "params": {"widthUm": 10, "lengthUm": 500, "padUm": 100},
        "layers": {"film": "m1"},
    }
    bad_sets = [
        {**doc, "devices": [5]},
        {**doc, "devices": [{**resistor, "params": {**resistor["params"], "widthUm": [10]}}]},
        {**doc, "devices": [{**resistor, "params": [1]}]},
        {**doc, "rules": [{"id": "w", "kind": "width", "layer": "m1", "value": "5"}]},
        {**doc, "wafer": 5},
        {**doc, "field": 5},
        {},
    ]
    for bad in bad_sets:
        answer = quiet.post("/api/v1/mnt/masks/preview", json={"maskset": bad})
        assert answer.status_code == 400, (bad, answer.status_code)
        detail = answer.json()["detail"]
        assert len(detail) > 12 and "NoneType" not in detail and "object is not" not in detail
    for template in ("nope", ""):
        body = {"descriptorPath": path, "template": template}
        answer = quiet.post("/api/v1/mnt/process/simulate", json=body)
        assert answer.status_code == 400
    assert quiet.get("/api/v1/mnt/runs/run-000000000000", params={"descriptorPath": path}).is_error
    for route in ("process", "masks", "lab", "runs"):
        missing = quiet.get(
            f"/api/v1/mnt/{route}", params={"descriptorPath": str(root / "no.json")}
        )
        assert missing.status_code == 400
    (root / "mnt").mkdir()
    for name, route in (("process", "process"), ("masks", "masks"), ("lab", "lab")):
        (root / "mnt" / f"{name}.json").write_text("{ broken", "utf-8")
        answer = quiet.get(f"/api/v1/mnt/{route}", params={"descriptorPath": path})
        assert answer.status_code == 400 and f"mnt/{name}.json" in answer.json()["detail"]


def test_a_file_that_could_not_be_opened_again_is_not_written(tmp_path: Path) -> None:
    _, api, path, root = make(tmp_path)
    state = api.post("/api/v1/mnt/process", json={"descriptorPath": path}).json()
    before = (root / "mnt" / "process.json").read_bytes()
    big = {**state["process"], "revision": "0.2.0"}
    big["steps"] = [
        {"id": f"n{k}", "kind": "note", "title": "x" * 200, "note": "ä" * 3900} for k in range(120)
    ]
    body = {"descriptorPath": path, "process": big, "expectedSha256": state["sha256"]}
    answer = api.put("/api/v1/mnt/process", json=body)
    assert answer.status_code == 400 and "512 KB" in answer.json()["detail"]
    assert (root / "mnt" / "process.json").read_bytes() == before

    doc = api.get("/api/v1/mnt/masks", params={"descriptorPath": path}).json()["maskset"]
    square = [[0.123456, 0.0], [1.123456, 0.0], [1.123456, 1.0], [0.123456, 1.0]]
    doc["drawn"] = [{"layer": "m1", "polygons": [square] * 16000}]
    answer = api.put("/api/v1/mnt/masks", json={"descriptorPath": path, "maskset": doc})
    assert answer.status_code == 400 and "1 MB" in answer.json()["detail"]
    assert "one repeated device" in answer.json()["detail"]  # and a way out
    assert not (root / "mnt" / "masks.json").exists()


def test_4001_drawn_wires_can_be_saved(tmp_path: Path) -> None:
    _, api, path, root = make(tmp_path)
    query = {"descriptorPath": path}
    doc = api.get("/api/v1/mnt/masks", params=query).json()["maskset"]
    wires = [
        [[0.0, y], [50.0, y], [50.0, y + 0.1], [0.0, y + 0.1]]
        for y in (round(k * 0.2, 1) for k in range(4001))
    ]
    doc["name"] = 'Wires "4001" \\1 – größer'
    doc["drawn"] = [{"layer": "m1", "polygons": wires}, {"layer": "m1", "polygons": []}]
    answer = api.put("/api/v1/mnt/masks", json={**query, "maskset": doc})
    assert answer.status_code == 200, answer.json()["detail"]
    assert answer.json()["maskset"] == doc
    text = (root / "mnt" / "masks.json").read_text("utf-8")
    assert json.loads(text) == doc
    assert len([line for line in text.splitlines() if line.strip().startswith("[[")]) == 4001
    assert text.startswith('{\n  "schemaVersion": 1,\n')  # all else as before, line by line


def test_a_failed_export_leaves_nothing_behind(tmp_path: Path, monkeypatch) -> None:
    _, api, path, root = make(tmp_path)
    query = {"descriptorPath": path}
    doc = mask_set_with(
        api, api.get("/api/v1/mnt/masks", params=query).json()["maskset"], ["resistor"]
    )
    saved = api.put("/api/v1/mnt/masks", json={**query, "maskset": doc}).json()
    difference = [{"layer": 1, "datatype": 0, "polygons": 1}]
    monkeypatch.setattr(masks, "compare_layouts", lambda a, b: difference)
    answer = api.post("/api/v1/mnt/masks/export", json={**query, "expectedSha256": saved["sha256"]})
    assert answer.status_code == 400 and "does not read back" in answer.json()["detail"]
    runs = root / ".wafersmith" / "runs"
    assert not runs.exists() or list(runs.glob("microfab-masks-*")) == []


def new_card(api: TestClient, path: str) -> tuple[str, dict]:
    body = {"descriptorPath": path, "template": "thin-film-resistor"}
    assert api.post("/api/v1/mnt/process", json=body).status_code == 200
    state = api.post("/api/v1/mnt/runs", json={"descriptorPath": path, "title": "Run"}).json()
    return state["card"]["id"], state


def test_a_deviation_text_cannot_be_taken_away_again(tmp_path: Path) -> None:
    _, api, path, _ = make(tmp_path)
    run_id, state = new_card(api, path)

    def change(sha: str, **changes):
        body = {"descriptorPath": path, "number": 1, "expectedSha256": sha, "changes": changes}
        return api.put(f"/api/v1/mnt/runs/{run_id}/row", json=body)

    marked = change(state["sha256"], status="deviated", deviation="Bath was 5 °C too cold")
    assert marked.status_code == 200
    sha = marked.json()["sha256"]
    for empty in (None, "", "  "):
        refused = change(sha, deviation=empty)
        assert refused.status_code == 400
        assert 'The status "done differently" needs this text' in refused.json()["detail"]
    assert change(sha, status="done", deviation=None).status_code == 200


def test_paper_and_screen_use_the_same_words_and_the_local_time(tmp_path: Path) -> None:
    _, api, path, root = make(tmp_path)
    run_id, state = new_card(api, path)
    words = {"pending": "to do", "done": "done", "skipped": "skipped"}
    words["deviated"] = "done differently"
    assert state["statusWords"] == words
    changes = {"status": "deviated", "deviation": "Bath was too cold"}
    body = {"descriptorPath": path, "number": 1, "expectedSha256": state["sha256"]}
    answer = api.put(f"/api/v1/mnt/runs/{run_id}/row", json={**body, "changes": changes})
    assert answer.status_code == 200, answer.text
    opened = api.get(f"/api/v1/mnt/runs/{run_id}", params={"descriptorPath": path}).json()
    assert answer.json()["statusWords"] == opened["statusWords"] == words

    def printed() -> str:
        return api.get(f"/api/v1/mnt/runs/{run_id}/print", params={"descriptorPath": path}).text

    page = printed()
    assert page.count("<td>to do</td>") == len(state["card"]["rows"]) - 1
    assert "<td>done differently</td><td>Bath was too cold</td>" in page
    assert "<th>What was different</th>" in page
    assert not re.search("pending|deviat", page, re.IGNORECASE)
    stamp = datetime.fromisoformat(state["card"]["createdAt"])
    here = time.localtime(stamp.timestamp())
    assert f"{here.tm_mday} " in page and f" {here.tm_year} " in page
    assert f" {here.tm_hour:02}:{here.tm_min:02}</p>" in page and "+00:00" not in page
    # a card whose time somebody changed by hand still prints
    card_file = root / "mnt" / "runs" / f"{run_id}.json"
    card = json.loads(card_file.read_text("utf-8")) | {"createdAt": "last <b>week</b>"}
    card_file.write_text(json.dumps(card), "utf-8")
    assert "made last &lt;b&gt;week&lt;/b&gt;</p>" in printed()


def test_project_ten_promises_no_circuit_simulation_with_the_sensor(tmp_path: Path) -> None:
    _, api, _, _ = make(tmp_path)
    entry = api.get("/api/v1/mnt/showcase").json()["projects"][9]
    assert entry["number"] == 10 and entry["title"] == "Pressure sensor with its read-out"
    assert "not simulated together with the sensor" in entry["summary"]
    assert "joins" not in entry["summary"]
    assert [item["id"] for item in entry["calculatorTitles"]][-1] == "sensor-bridge-amplifier"


def test_only_storable_actual_values_and_photos_inside_the_project(tmp_path: Path) -> None:
    _, api, path, root = make(tmp_path)
    run_id, state = new_card(api, path)
    outside = tmp_path / "secret.png"
    outside.write_bytes(b"x")
    bad = [
        {"actual": {"a": {"nested": 1}}},
        {"actual": {"a": None}},
        {"actual": "hot"},
        {"photos": ["../secret.png"]},
        {"photos": [str(outside)]},
        {"photos": ["missing.png"]},
        {"photos": "a.png"},
        {"operator": 5},
        {"title": "another step"},
    ]
    card_file = root / "mnt" / "runs" / f"{run_id}.json"
    before = card_file.read_bytes()
    for changes in bad:
        body = {
            "descriptorPath": path,
            "number": 1,
            "expectedSha256": state["sha256"],
            "changes": changes,
        }
        answer = api.put(f"/api/v1/mnt/runs/{run_id}/row", json=body)
        assert answer.status_code == 400, changes
    assert card_file.read_bytes() == before


def test_a_run_card_gets_another_title_and_keeps_what_was_filled_in(tmp_path: Path) -> None:
    _, api, path, root = make(tmp_path)
    run_id, state = new_card(api, path)
    query, url = {"descriptorPath": path}, f"/api/v1/mnt/runs/{run_id}"
    card_file = root / "mnt" / "runs" / f"{run_id}.json"

    def rename(title: object, sha: str):
        return api.put(f"{url}/title", json={**query, "title": title, "expectedSha256": sha})

    before = card_file.read_bytes()
    for title in ("", "   ", "x" * 201):
        refused = rename(title, state["sha256"])
        assert refused.status_code == 400 and "1 to 200 letters" in refused.json()["detail"]
    assert "changed on disk" in rename("Other", "0" * 64).json()["detail"]
    assert card_file.read_bytes() == before
    renamed = rename("  Wafer 2 <b>  ", state["sha256"])
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["card"] == {**state["card"], "title": "Wafer 2 <b>"}
    listed = api.get("/api/v1/mnt/runs", params=query).json()["cards"]
    assert [card["title"] for card in listed] == ["Wafer 2 <b>"]
    # the new version of the file is the one that the next row is written to
    row = api.put(f"{url}/row", json={**query, "number": 1, "changes": {"operator": "A"},
                                      "expectedSha256": renamed.json()["sha256"]})
    assert row.status_code == 200, row.text


def test_a_run_card_goes_to_the_trash_and_comes_back_also_a_damaged_one(tmp_path: Path) -> None:
    main, api, path, root = make(tmp_path)
    run_id, _ = new_card(api, path)
    query = {"descriptorPath": path}
    card_file = root / "mnt" / "runs" / f"{run_id}.json"

    def trash(name: str):
        return api.post(f"/api/v1/mnt/runs/{name}/trash", json=query)

    written = card_file.read_bytes()
    gone = trash(run_id)
    assert gone.status_code == 200, gone.text
    assert gone.json()["cards"] == [] and not card_file.exists()
    [item] = main.get("/api/v1/projects/trash", params=query).json()["items"]
    assert item["original"] == f"mnt/runs/{run_id}.json"
    assert (root / item["trashed"]).read_bytes() == written
    again = trash(run_id)
    assert again.status_code == 400 and "does not exist" in again.json()["detail"]
    card_file.write_text("{", "utf-8")
    assert api.get("/api/v1/mnt/runs", params=query).json()["cards"] == [
        {"id": run_id, "unreadable": True}]
    assert trash(run_id).json()["cards"] == []
    assert not card_file.exists()
    for other in ("process", "run-1", "..%2Fprocess", "run-%2F..%2F..%2Fprocess"):  # no run card
        assert trash(other).is_error
    assert (root / "mnt" / "process.json").is_file()


def test_every_file_in_the_list_of_run_cards_can_go_to_the_trash(tmp_path: Path) -> None:
    _, api, path, root = make(tmp_path)
    run_id, _ = new_card(api, path)
    folder = root / "mnt" / "runs"
    names = [f"{run_id} - Copy", "run-wafer5"]  # copied and renamed outside of the program
    for name in names:
        (folder / f"{name}.json").write_bytes((folder / f"{run_id}.json").read_bytes())
    listed = api.get("/api/v1/mnt/runs", params={"descriptorPath": path}).json()["cards"]
    assert sorted(card["id"] for card in listed if card.get("unreadable")) == names
    for name in names:
        gone = api.post(f"/api/v1/mnt/runs/{name}/trash", json={"descriptorPath": path})
        assert gone.status_code == 200, gone.text
        assert not (folder / f"{name}.json").exists()
    assert [card["id"] for card in gone.json()["cards"]] == [run_id]


def test_the_page_of_the_desktop_window_may_use_every_route_of_the_workbench() -> None:
    """The page and the service have different origins: the browser asks for each method first."""
    client = TestClient(app, base_url="http://127.0.0.1:8765")
    used = {(method, route.path) for route in build_router(ProjectService()).routes
            for method in route.methods}
    assert len(used) > 20
    refused = [(method, path) for method, path in sorted(used)
               if client.options(path.replace("{run_id}", "run-0123456789ab"), headers={
                   "Origin": "http://tauri.localhost", "Access-Control-Request-Method": method,
                   "Access-Control-Request-Headers": "content-type"}).status_code != 200]
    assert refused == []


def test_a_card_stays_readable_and_safe_when_files_around_it_are_damaged(tmp_path: Path) -> None:
    _, api, path, root = make(tmp_path)
    run_id, _ = new_card(api, path)
    query = {"descriptorPath": path}
    card_file = root / "mnt" / "runs" / f"{run_id}.json"
    card = json.loads(card_file.read_text("utf-8"))
    # a card from somebody else's project: every text of it is shown as text, never as a page
    for row in card["rows"]:
        row["title"] = "<script>alert(1)</script>"
        row["planned"] = {"<img src=x>": "<b>1</b>"}
        row["operator"] = "<script>alert(2)</script>"
    card["samples"] = ["<script>alert(3)</script>"]
    card_file.write_text(json.dumps(card), "utf-8")
    (root / "mnt" / "process.json").write_text("{ broken", "utf-8")
    page = api.get(f"/api/v1/mnt/runs/{run_id}/print", params=query)
    assert page.status_code == 200
    assert "<script" not in page.text and "<img" not in page.text and "<b>1" not in page.text
    assert "changed after this card" in page.text  # the process cannot be read: out of date
    card["rows"][0].pop("planned")
    card_file.write_text(json.dumps(card), "utf-8")
    assert api.get(f"/api/v1/mnt/runs/{run_id}", params=query).status_code == 400
    listed = api.get("/api/v1/mnt/runs", params=query).json()["cards"]
    assert listed == [{"id": run_id, "unreadable": True}]


def test_a_lab_limit_with_a_unit_in_it_is_refused(tmp_path: Path) -> None:
    # "1000 °C" as text could not be compared, so the check of the run card was skipped silently
    _, api, path, _ = make(tmp_path)
    fact = {"value": "1000 °C", "status": "confirmed", "source": "rules.pdf p. 3"}
    machine = {"id": "f1", "kind": "furnace", "name": "F1", "limits": {"maxTemperatureC": fact}}
    lab = {"schemaVersion": 1, "name": "Lab", "machines": [machine]}
    answer = api.put("/api/v1/mnt/lab", json={"descriptorPath": path, "lab": lab})
    assert answer.status_code == 400 and "without a unit" in answer.json()["detail"]
    fact["value"] = 1000
    answer = api.put("/api/v1/mnt/lab", json={"descriptorPath": path, "lab": lab})
    assert answer.status_code == 200
