"""Resistor test coupons in a project: API, profile mask mapping, recorded runs, results."""

from __future__ import annotations

import copy
import csv
import hashlib
import json
from pathlib import Path

import klayout.db as db
from fastapi.testclient import TestClient
from nanomuckd.app import app
from nanomuckd.microfabrication_device import RECORDS


def _lab(client: TestClient, tmp_path: Path) -> tuple[dict, dict]:
    project = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Coupon", "template": "empty"}).json()
    process = client.post("/api/v1/microfabrication/profile", json={
        "descriptorPath": project["descriptorPath"]}).json()
    return project, process


def test_coupon_preview_save_export_and_history(tmp_path: Path) -> None:
    client = TestClient(app)
    project, process = _lab(client, tmp_path)
    path, root = project["descriptorPath"], Path(project["root"])
    state = client.get("/api/v1/microfabrication/coupon", params={"descriptorPath": path}).json()
    assert state["configured"] is False and state["fabricationApproved"] is False
    spec = state["coupon"]
    assert len(spec["devices"]) == 9
    mask = process["profile"]["masks"][0]
    # A layer typed into the spec is ignored: the profile's mask mapping decides.
    data = {"descriptorPath": path, "coupon": {**spec, "layer": 63, "datatype": 7}}
    preview = client.post("/api/v1/microfabrication/coupon/preview", json=data)
    assert preview.status_code == 200, preview.text
    shown = preview.json()
    assert (shown["layer"], shown["datatype"]) == (mask["layer"]["value"],
                                                   mask["datatype"]["value"])
    assert len(shown["devices"]) == 9 and len(shown["polygons"]) == 9
    assert all(check["status"] == "not_run" for check in shown["checks"])  # unknown rules
    assert shown["devices"][0]["pads"][0]["id"] == "A"

    saved = client.put("/api/v1/microfabrication/coupon", json=data)
    assert saved.status_code == 200, saved.text
    state = saved.json()
    assert state["configured"] and state["path"] == "process/coupon.json"
    assert state["coupon"]["layer"] == mask["layer"]["value"]
    descriptor = client.post("/api/v1/projects/open", json={"descriptorPath": path}).json()
    assert descriptor["descriptor"]["microfabrication"]["coupon"] == "process/coupon.json"
    same_revision = copy.deepcopy(state["coupon"])
    same_revision["separationUm"] = 150
    refused = client.put("/api/v1/microfabrication/coupon", json={
        "descriptorPath": path, "coupon": same_revision, "expectedSha256": state["sha256"]})
    assert refused.status_code == 400 and "revision" in refused.json()["detail"]
    stale = client.put("/api/v1/microfabrication/coupon", json={
        "descriptorPath": path, "coupon": state["coupon"], "expectedSha256": "old"})
    assert stale.status_code == 400

    export = {"descriptorPath": path, "profileSha256": process["sha256"],
              "couponSha256": state["sha256"]}
    exported = client.post("/api/v1/microfabrication/coupon/export", json=export)
    assert exported.status_code == 200, exported.text
    result = exported.json()
    assert result["id"].startswith("microcoupon-") and result["fabricationApproved"] is False
    run = root / ".wafersmith" / "runs" / result["id"]
    assert {item["name"] for item in result["artifacts"]} == {
        "coupon.gds", "measurements.csv", "review.json", "geometry-checks.json", "sha256.json"}
    layout = db.Layout()
    layout.read(str(run / "coupon.gds"))
    assert layout.top_cell().name == "RESISTOR_COUPON"
    polygons = db.Region(layout.top_cell().begin_shapes_rec(
        layout.layer(mask["layer"]["value"], mask["datatype"]["value"])))
    assert polygons.merged().count() == 9
    rows = list(csv.DictReader((run / "measurements.csv").open(encoding="utf-8")))
    assert [row["device_id"] for row in rows] == [f"R{n:02d}" for n in range(1, 10)]
    hashes = json.loads((run / "sha256.json").read_text(encoding="utf-8"))
    assert hashes["coupon.gds"] == hashlib.sha256((run / "coupon.gds").read_bytes()).hexdigest()
    assert json.loads((run / "review.json").read_text())["fabricationApproved"] is False

    # Recorded like every run: survives a restart, opens through the artifact route.
    RECORDS.pop(result["id"])
    client.post("/api/v1/projects/open", json={"descriptorPath": path})
    jobs = {job["id"]: job for job in client.get("/api/v1/jobs").json()}
    assert jobs[result["id"]]["stage"] == "coupon_export"
    url = f"/api/v1/jobs/{result['id']}/artifacts/{result['artifacts'][1]['path']}"
    assert client.get(url).status_code == 200
    overview = client.get("/api/v1/projects/overview", params={"descriptorPath": path}).json()
    evidence = next(item for item in overview["results"] if item["kind"] == "microfabrication")
    assert evidence["state"] == "review"
    # A second export never reuses a directory.
    again = client.post("/api/v1/microfabrication/coupon/export", json=export).json()
    assert again["id"] != result["id"]


def test_coupon_checks_flag_devices_too_close_and_missing_layers(tmp_path: Path) -> None:
    client = TestClient(app)
    project, process = _lab(client, tmp_path)
    path = project["descriptorPath"]
    spec = client.get("/api/v1/microfabrication/coupon",
                      params={"descriptorPath": path}).json()["coupon"]
    profile = process["profile"]
    profile["revision"] = "0.2.0"
    gap = next(rule for rule in profile["rules"] if rule["id"] == "minimum-gap")
    gap["valueUm"].update(value=60, status="confirmed", source="Test fixture only")
    process = client.put("/api/v1/microfabrication/profile", json={
        "descriptorPath": path, "profile": profile, "expectedSha256": process["sha256"]}).json()
    for item in spec["devices"]:   # 20 µm track gaps, devices 50 µm apart: both under 60 µm
        item["device"]["gapUm"] = 20
    spec["separationUm"] = 50
    shown = client.post("/api/v1/microfabrication/coupon/preview",
                        json={"descriptorPath": path, "coupon": spec}).json()
    check = next(item for item in shown["checks"] if item["id"] == "minimum-gap")
    assert check["status"] == "failed" and check["markers"]
    saved = client.put("/api/v1/microfabrication/coupon",
                       json={"descriptorPath": path, "coupon": spec}).json()
    overview = client.get("/api/v1/projects/overview", params={"descriptorPath": path}).json()
    assert any(item["message"].startswith("Test coupon geometry") and
               item.get("file") == saved["path"] for item in overview["problems"])

    profile["revision"] = "0.3.0"
    profile["masks"][0]["layer"].update(value=None, status="unknown")
    client.put("/api/v1/microfabrication/profile", json={
        "descriptorPath": path, "profile": profile, "expectedSha256": process["sha256"]})
    missing = client.post("/api/v1/microfabrication/coupon/preview",
                          json={"descriptorPath": path, "coupon": spec})
    assert missing.status_code == 400 and "GDS layer" in missing.json()["detail"]


def test_coupon_needs_a_profile_and_rejects_bad_input(tmp_path: Path) -> None:
    client = TestClient(app)
    bare = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Bare", "template": "empty"}).json()
    refused = client.post("/api/v1/microfabrication/coupon/preview", json={
        "descriptorPath": bare["descriptorPath"], "coupon": {}})
    assert refused.status_code == 400 and "process profile" in refused.json()["detail"]
    lab_root = tmp_path / "lab"
    lab_root.mkdir()
    project, _ = _lab(client, lab_root)
    for coupon in ({"devices": [{}]}, {"devices": []}, {"devices": "R1"}):
        bad = client.post("/api/v1/microfabrication/coupon/preview", json={
            "descriptorPath": project["descriptorPath"], "coupon": coupon})
        assert bad.status_code == 400, coupon


def test_exports_accept_files_with_windows_line_endings(tmp_path: Path) -> None:
    """A Windows checkout, the installed template or a Windows editor stores CRLF; the
    "unchanged since loaded" hash must match the fingerprint recorded for the run."""
    client = TestClient(app)
    project = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Crlf", "template": "microfabrication-process"}
    ).json()
    path, root = project["descriptorPath"], Path(project["root"])
    device = client.get("/api/v1/microfabrication/device", params={"descriptorPath": path}).json()
    if not device["configured"]:
        device = client.put("/api/v1/microfabrication/device", json={
            "descriptorPath": path, "device": device["device"]}).json()
    coupon = client.get("/api/v1/microfabrication/coupon", params={"descriptorPath": path}).json()
    client.put("/api/v1/microfabrication/coupon", json={
        "descriptorPath": path, "coupon": coupon["coupon"]})
    for relative in ("process/process-profile.json", device["path"], "process/coupon.json"):
        file = root / relative
        file.write_bytes(file.read_bytes().replace(b"\r\n", b"\n").replace(b"\n", b"\r\n"))
    profile = client.get("/api/v1/microfabrication/profile", params={"descriptorPath": path}).json()
    device = client.get("/api/v1/microfabrication/device", params={"descriptorPath": path}).json()
    coupon = client.get("/api/v1/microfabrication/coupon", params={"descriptorPath": path}).json()
    exported = client.post("/api/v1/microfabrication/export", json={
        "descriptorPath": path, "profileSha256": profile["sha256"],
        "deviceSha256": device["sha256"]})
    assert exported.status_code == 200, exported.text
    exported = client.post("/api/v1/microfabrication/coupon/export", json={
        "descriptorPath": path, "profileSha256": profile["sha256"],
        "couponSha256": coupon["sha256"]})
    assert exported.status_code == 200, exported.text
