from __future__ import annotations

import copy
import hashlib
import json
import time
from pathlib import Path

import klayout.db as db
import pytest
from fastapi.testclient import TestClient
from nanomuckd.app import app
from nanomuckd.microfabrication_device import (
    DEFAULT,
    EXPORT_LABELS,
    GDS_LIBNAME,
    RECORDS,
    export_run_name,
    geometry,
    validate_device,
    write_gds,
)
from nanomuckd.projects import ProjectError


@pytest.mark.parametrize("key,value", [("widthUm", 0), ("gapUm", -1), ("legs", 2.5),
                                      ("legs", 65), ("widthUm", 10.0001),
                                      ("padUm", 1), ("sheetResistanceOhm", 5)])
def test_device_validation(key: str, value: float) -> None:
    device = {**DEFAULT, key: value}
    with pytest.raises(ProjectError):
        validate_device(device)


@pytest.mark.parametrize("key,value,said", [
    ("legs", 500, "Number of legs: It must be at most 64."),
    ("legs", 3.5, "Number of legs: It must be a whole number."),
    ("widthUm", 0, "Track width: It must be at least 0.01."),
    ("sheetResistanceOhm", 0, "Sheet resistance: It must be more than 0."),
    ("sheetResistanceOhm", "2", "Sheet resistance: It must be a number or null."),
    ("maskId", "", "Mask layer: It is empty."),
    ("widthUm", 5.0004,
     "Track width: Sizes go in steps of 0.001 µm. The nearest to 5.0004 is 5.000."),
    ("leadUm", 80.0016,
     "Contact lead length: Sizes go in steps of 0.001 µm. The nearest to 80.0016 is 80.002."),
    ("gapUm", float("nan"), "Track gap: It must be a number."),
])
def test_a_refused_size_is_named_as_in_the_window(key: str, value: object, said: str) -> None:
    with pytest.raises(ProjectError) as refused:
        validate_device({**DEFAULT, key: value})
    assert str(refused.value) == said


def test_geometry_is_connected_and_parametric() -> None:
    region = geometry(DEFAULT)
    assert region.size() == 1
    assert region.area() > 0
    assert geometry({**DEFAULT, "legs": 8}).bbox().height() > region.bbox().height()
    assert region.width_check(5000).size() == 0
    assert region.space_check(5000).size() == 0


def setup_lab(client: TestClient, tmp_path: Path) -> tuple[dict, dict]:
    project = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Resistor", "template": "empty"}).json()
    state = client.post("/api/v1/microfabrication/profile", json={
        "descriptorPath": project["descriptorPath"]}).json()
    return project, state


def test_real_checks_export_history_and_staleness(tmp_path: Path) -> None:
    client = TestClient(app)
    project, process = setup_lab(client, tmp_path)
    path = project["descriptorPath"]
    device = copy.deepcopy(DEFAULT)
    device.update(sheetResistanceOhm=2, sheetSource="Explicit teaching assumption, not measured")
    data = {"descriptorPath": path, "device": device}
    exploratory = client.post("/api/v1/microfabrication/preview", json=data).json()
    assert exploratory["fabricationApproved"] is False
    assert all(check["status"] == "not_run" for check in exploratory["checks"])
    assert exploratory["metrics"]["resistanceOhm"] == pytest.approx(412)
    profile = process["profile"]
    profile["revision"] = "0.2.0"
    for rule in profile["rules"][:2]:
        rule["valueUm"].update(value=11, status="confirmed", source="Test fixture only")
    process = client.put("/api/v1/microfabrication/profile", json={
        "descriptorPath": path, "profile": profile,
        "expectedSha256": process["sha256"]}).json()
    failing = client.post("/api/v1/microfabrication/preview", json=data).json()
    assert all(check["status"] == "failed" for check in failing["checks"][:2])
    assert failing["checks"][0]["markers"]
    saved = client.put("/api/v1/microfabrication/device", json=data)
    assert saved.status_code == 200, saved.text
    state = saved.json()
    conflict = client.put("/api/v1/microfabrication/device", json={**data, "expectedSha256": "old"})
    assert conflict.status_code == 400
    export_data = {"descriptorPath": path, "profileSha256": process["sha256"],
                   "deviceSha256": state["sha256"]}
    exported = client.post("/api/v1/microfabrication/export", json=export_data)
    assert exported.status_code == 200, exported.text
    result = exported.json()
    assert result["fabricationApproved"] is False
    gds = Path(project["root"]) / result["artifacts"][0]["path"]
    layout = db.Layout()
    layout.read(str(gds))
    assert layout.dbu == 0.001
    actual = db.Region(layout.top_cell().begin_shapes_rec(layout.layer(1, 0)))
    assert (actual ^ geometry(device)).is_empty()
    fingerprints = json.loads((gds.parent / "sha256.json").read_text())
    assert fingerprints["device.gds"] == hashlib.sha256(gds.read_bytes()).hexdigest()
    RECORDS.pop(result["id"])
    client.post("/api/v1/projects/open", json={"descriptorPath": path})
    assert result["id"] in {job["id"] for job in client.get("/api/v1/jobs").json()}
    url = f"/api/v1/jobs/{result['id']}/artifacts/{result['artifacts'][1]['path']}"
    assert client.get(url).status_code == 200
    overview = client.get("/api/v1/projects/overview", params={"descriptorPath": path}).json()
    evidence = next(item for item in overview["results"] if item["kind"] == "microfabrication")
    assert evidence["state"] == "review"
    assert any("Mask geometry" in item["message"] for item in overview["problems"])
    device.update(revision="0.2.0", gapUm=20)
    changed = client.put("/api/v1/microfabrication/device", json={**data,
        "device": device, "expectedSha256": state["sha256"]})
    assert changed.status_code == 200
    assert client.post("/api/v1/microfabrication/export", json=export_data).status_code == 400
    overview = client.get("/api/v1/projects/overview", params={"descriptorPath": path}).json()
    evidence = next(item for item in overview["results"] if item["kind"] == "microfabrication")
    assert evidence["state"] == "stale"
    assert hashlib.sha256(gds.read_bytes()).hexdigest() == fingerprints["device.gds"]


def test_unknown_mask_mapping_blocks_export_not_preview(tmp_path: Path) -> None:
    client = TestClient(app)
    project, process = setup_lab(client, tmp_path)
    path = project["descriptorPath"]
    process["profile"]["revision"] = "0.2.0"
    process["profile"]["masks"][0]["layer"].update(value=None, status="unknown")
    updated = client.put("/api/v1/microfabrication/profile", json={"descriptorPath": path,
        "profile": process["profile"], "expectedSha256": process["sha256"]}).json()
    device = client.put("/api/v1/microfabrication/device", json={
        "descriptorPath": path, "device": DEFAULT}).json()
    assert client.post("/api/v1/microfabrication/preview", json={
        "descriptorPath": path, "device": DEFAULT}).status_code == 200
    result = client.post("/api/v1/microfabrication/export", json={"descriptorPath": path,
        "profileSha256": updated["sha256"], "deviceSha256": device["sha256"]})
    assert result.status_code == 400 and "GDS layer" in result.text


# ------------------------------------------------------- deterministic exports and run names

BGNLIB, LIBNAME, BGNSTR = 0x01, 0x02, 0x05  # GDSII record types


def gds_records(data: bytes):
    """(record type, body) of every GDSII record: a 2-byte length, a type, a data type, a body."""
    position = 0
    while position + 4 <= len(data):
        length = int.from_bytes(data[position:position + 2], "big")
        if length < 4:
            break
        yield data[position + 2], data[position + 4:position + length]
        position += length


def small_layout() -> db.Layout:
    layout = db.Layout()
    layout.dbu = 0.001
    top = layout.create_cell("TOP")
    top.shapes(layout.layer(1, 0)).insert(db.Box(0, 0, 1000, 500))
    return layout


def test_gds_is_written_without_timestamps_and_with_a_fixed_library_name(tmp_path: Path) -> None:
    path = tmp_path / "a.gds"
    write_gds(small_layout(), path)
    records = list(gds_records(path.read_bytes()))
    stamps = [body for kind, body in records if kind in (BGNLIB, BGNSTR)]
    assert len(stamps) == 2 and all(body == bytes(24) for body in stamps)  # all zero
    assert [body.rstrip(b"\0") for kind, body in records if kind == LIBNAME] == [
        GDS_LIBNAME.encode("ascii")] and GDS_LIBNAME != "LIB"
    # The geometry reads back as written.
    layout = db.Layout()
    layout.read(str(path))
    assert layout.dbu == 0.001 and layout.top_cell().name == "TOP"
    assert db.Region(layout.top_cell().begin_shapes_rec(layout.layer(1, 0))).bbox() == db.Box(
        0, 0, 1000, 500)


def test_the_same_geometry_written_a_second_apart_is_byte_identical(tmp_path: Path) -> None:
    first, second = tmp_path / "first.gds", tmp_path / "second.gds"
    write_gds(small_layout(), first)
    time.sleep(1.1)  # GDSII timestamps have one-second resolution: KLayout would stamp the time
    write_gds(small_layout(), second)
    assert first.read_bytes() == second.read_bytes()
    assert hashlib.sha256(first.read_bytes()).hexdigest() == hashlib.sha256(
        second.read_bytes()).hexdigest()


def test_device_exports_of_the_same_inputs_have_the_same_gds_sha256(tmp_path: Path) -> None:
    client = TestClient(app)
    project, process = setup_lab(client, tmp_path)
    path, root = project["descriptorPath"], Path(project["root"])
    saved = client.put("/api/v1/microfabrication/device", json={
        "descriptorPath": path, "device": DEFAULT}).json()
    export = {"descriptorPath": path, "profileSha256": process["sha256"],
              "deviceSha256": saved["sha256"]}
    first = client.post("/api/v1/microfabrication/export", json=export).json()
    time.sleep(1.1)
    second = client.post("/api/v1/microfabrication/export", json=export).json()
    assert first["id"] != second["id"]
    folders = [(root / run["artifacts"][0]["path"]).parent for run in (first, second)]
    gds = [folder / "device.gds" for folder in folders]
    assert gds[0].read_bytes() == gds[1].read_bytes()
    recorded = [json.loads((folder / "sha256.json").read_text("utf-8")) for folder in folders]
    assert recorded[0]["device.gds"] == recorded[1]["device.gds"] == hashlib.sha256(
        gds[0].read_bytes()).hexdigest()
    assert (folders[0] / "device.json").read_bytes() == (folders[1] / "device.json").read_bytes()
    review = json.loads((folders[0] / "review.json").read_text("utf-8"))
    assert review["recipe"] == {
        "format": "GDS2", "libraryName": GDS_LIBNAME, "topCell": "EXPLORATORY_RESISTOR",
        "databaseUnitUm": 0.001, "layer": 1, "datatype": 0,
        "timestamps": "not written (zero), so identical inputs give byte-identical files",
        "polarity": "as drawn, not inverted", "exposureScale": "none applied",
        "tool": f"KLayout {db.__version__}"}
    assert review["fabricationApproved"] is False


def test_export_run_names_say_which_kind_of_export_they_are() -> None:
    record = {"projectName": "Lab", "kind": "microfabrication",
              "createdAt": "2026-11-23T12:00:00+00:00"}
    stamp = "23 Nov 2026, 12:00:00 UTC"
    assert EXPORT_LABELS == {"review_export": "Exploratory single-device mask review export",
                             "coupon_export": "Exploratory coupon mask review export",
                             "mnt_mask_export": "MNT mask set export"}
    assert export_run_name({**record, "stage": "review_export"}) == (
        f"Lab · Exploratory single-device mask review export · {stamp}")
    assert export_run_name({**record, "stage": "coupon_export"}) == (
        f"Lab · Exploratory coupon mask review export · {stamp}")
    # Any other stage keeps the generic label of the run kind.
    assert export_run_name({**record, "stage": "heater"}) == (
        f"Lab · Exploratory mask review export · {stamp}")
    # A project whose own name contains the generic label is not mistaken for it.
    tricky = {**record, "projectName": "A · Exploratory mask review export · B",
              "stage": "coupon_export"}
    assert export_run_name(tricky) == ("A · Exploratory mask review export · B · "
                                       f"Exploratory coupon mask review export · {stamp}")


def test_a_device_run_is_named_single_device_and_keeps_its_name(tmp_path: Path) -> None:
    client = TestClient(app)
    project, process = setup_lab(client, tmp_path)
    path, root = project["descriptorPath"], Path(project["root"])
    saved = client.put("/api/v1/microfabrication/device", json={
        "descriptorPath": path, "device": DEFAULT}).json()
    run = client.post("/api/v1/microfabrication/export", json={
        "descriptorPath": path, "profileSha256": process["sha256"],
        "deviceSha256": saved["sha256"]}).json()
    label = " · Exploratory single-device mask review export · "
    jobs = {job["id"]: job for job in client.get("/api/v1/jobs").json()}
    assert label in jobs[run["id"]]["runName"] and jobs[run["id"]]["runName"].startswith(
        "Resistor ·")
    record_path = root / ".wafersmith" / "runs" / run["id"] / "job.json"
    record = json.loads(record_path.read_text("utf-8"))
    assert record["runName"] == jobs[run["id"]]["runName"]  # stored: every view shows the same
    overview = client.get("/api/v1/projects/overview", params={"descriptorPath": path}).json()
    assert next(item for item in overview["runs"] if item["id"] == run["id"])[
        "runName"] == record["runName"]
    RECORDS.pop(run["id"])
    client.post("/api/v1/projects/open", json={"descriptorPath": path})
    assert {job["id"]: job for job in client.get("/api/v1/jobs").json()}[run["id"]][
        "runName"] == record["runName"]
    # A run recorded before the names told the exports apart is named from its stage on load.
    del record["runName"]
    record_path.write_text(json.dumps(record), encoding="utf-8")
    RECORDS.pop(run["id"])
    client.post("/api/v1/projects/open", json={"descriptorPath": path})
    assert label in {job["id"]: job for job in client.get("/api/v1/jobs").json()}[run["id"]][
        "runName"]
