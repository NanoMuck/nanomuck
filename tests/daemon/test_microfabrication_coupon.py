from __future__ import annotations

import csv
import hashlib
import io
import json
import time
from pathlib import Path

import klayout.db as db
import pytest
from fastapi.testclient import TestClient
from nanomuckd.app import app
from nanomuckd.microfabrication import RESOURCES
from nanomuckd.microfabrication_coupon import (
    TEMPLATE_FIELDS,
    build_coupon,
    export_coupon,
    teaching_coupon,
    validate_coupon,
)
from nanomuckd.microfabrication_device import DBU, GDS_LIBNAME, RECORDS, geometry
from nanomuckd.microfabrication_measurements import parse_csv
from nanomuckd.projects import ProjectError


def test_real_geometry_separation_and_pad_map():
    spec = teaching_coupon()
    layout, review = build_coupon(spec)
    assert len(review["devices"]) == 9
    assert review["fabricationApproved"] is False
    layer = layout.layer(1, 0)
    union = db.Region(layout.top_cell().begin_shapes_rec(layer)).merged()
    assert union.size() == 9  # Each resistor connected, no inter-device shorts.
    polygons = list(union.each())
    for index, polygon in enumerate(polygons):
        for other in polygons[index + 1:]:
            assert db.Region(polygon).separation_check(db.Region(other), 100000).size() == 0
    for item in review["devices"]:
        left, bottom, right, top = item["boundsUm"]
        for pad in item["pads"]:
            x, y = pad["centreUm"]
            assert left < x < right and bottom < y < top
            point = db.Point(round(x / DBU), round(y / DBU))
            assert any(polygon.inside(point) for polygon in union.each())
        assert item["estimatedResistanceOhm"] is None


def test_export_readback_hashes_hierarchy_and_measurements(tmp_path):
    spec = teaching_coupon()
    for item in spec["devices"]:
        item["device"].update(sheetResistanceOhm=2, sheetSource="Teaching assumption")
    destination = tmp_path / "review"
    review = export_coupon(spec, destination)
    actual = db.Layout()
    actual.read(str(destination / "coupon.gds"))
    expected, _ = build_coupon(spec)
    region = db.Region(actual.top_cell().begin_shapes_rec(actual.layer(1, 0)))
    reference = db.Region(expected.top_cell().begin_shapes_rec(expected.layer(1, 0)))
    assert (region ^ reference).is_empty()
    assert actual.cells() == 10
    assert actual.dbu == DBU
    label_shapes = actual.top_cell().shapes(actual.layer(1, 1))
    assert sorted(shape.text.string for shape in label_shapes.each()) == [
        item["id"] for item in review["devices"]]
    for item in review["devices"]:
        assert (db.Region(actual.cell(item["id"]).shapes(actual.layer(1, 0))) ^
                geometry(item["device"])).is_empty()
        assert item["estimatedResistanceOhm"] == pytest.approx(2 * item["squares"])
    checksums = json.loads((destination / "sha256.json").read_text())
    for name, digest in checksums.items():
        assert hashlib.sha256((destination / name).read_bytes()).hexdigest() == digest
    with (destination / "measurements.csv").open(newline="") as stream:
        rows = list(csv.DictReader(stream))
    assert len(rows) == 9
    # The template now carries the measurement importer's columns (value, unit, quantity, ...)
    # instead of the older free-form measured_resistance_ohm / temperature_C pair, so a filled-in
    # copy can be imported as it is. The measurement map columns are unchanged.
    assert rows[0]["value"] == "" and "measured_resistance_ohm" not in rows[0]
    assert float(rows[0]["pad_a_x_um"]) == review["devices"][0]["pads"][0]["centreUm"][0]
    before = (destination / "coupon.gds").read_bytes()
    with pytest.raises(FileExistsError):
        export_coupon(spec, destination)
    assert (destination / "coupon.gds").read_bytes() == before


@pytest.mark.parametrize("field,value", [
    ("columns", 0), ("columns", True), ("separationUm", float("nan")),
    ("separationUm", 10.0001), ("layer", -1), ("datatype", 65536),
    ("devices", []), ("revision", ""), ("unknown", 1),
])
def test_invalid_coupon_rejected_before_directory_creation(tmp_path, field, value):
    spec = teaching_coupon()
    spec[field] = value
    with pytest.raises(ProjectError):
        export_coupon(spec, tmp_path / "invalid")
    assert not (tmp_path / "invalid").exists()


def test_a_refused_value_is_named_as_in_the_window():
    def said(change) -> str:
        spec = teaching_coupon()
        change(spec)
        with pytest.raises(ProjectError) as refused:
            validate_coupon(spec)
        return str(refused.value)

    assert said(lambda spec: spec.update(columns=17)) == "Columns: It must be at most 16."
    assert said(lambda spec: spec.update(separationUm=10.0004)) == (
        "Separation between devices: Sizes go in steps of 0.001 µm. The nearest to 10.0004 is "
        "10.000.")
    assert said(lambda spec: spec["devices"][1].update(id="R02 breit")) == (
        "Name R02 breit: Start with a capital letter. Use only capital letters, digits and _, at "
        "most 24.")
    assert said(lambda spec: spec["devices"][1]["device"].update(legs=65)) == (
        "R02, Number of legs: It must be at most 64.")
    assert said(lambda spec: spec.update(devices=[])) == "Devices: It needs at least 1 entry."


def test_ids_mask_mapping_and_device_validation():
    spec = teaching_coupon()
    spec["devices"][1]["id"] = spec["devices"][0]["id"]
    with pytest.raises(ProjectError, match="unique"):
        validate_coupon(spec)
    spec = teaching_coupon()
    spec["devices"][0]["id"] = "../../escape"
    with pytest.raises(ProjectError):
        validate_coupon(spec)
    spec = teaching_coupon()
    spec["labelDatatype"] = 0
    with pytest.raises(ProjectError, match="Annotation"):
        validate_coupon(spec)
    spec = teaching_coupon()
    spec["devices"][0]["device"]["maskId"] = "different"
    with pytest.raises(ProjectError, match="same maskId"):
        validate_coupon(spec)
    spec = teaching_coupon()
    spec["devices"][0]["device"]["sheetResistanceOhm"] = 2
    with pytest.raises(ProjectError, match="source"):
        validate_coupon(spec)


def test_specs_not_mutated_and_digests_change():
    spec = teaching_coupon()
    before = json.dumps(spec, sort_keys=True)
    _, first = build_coupon(spec)
    assert json.dumps(spec, sort_keys=True) == before
    spec["devices"][0]["device"]["widthUm"] = 7
    _, second = build_coupon(spec)
    assert first["inputSha256"] != second["inputSha256"]
    assert first["spec"]["devices"][0]["device"]["widthUm"] == 5


# ------------------------------------------------------- deterministic and complete packages


def starter_profile() -> dict:
    return json.loads((RESOURCES / "microfabrication-starter.json").read_text("utf-8"))


GEOMETRY_CHECKS = {"schemaVersion": 1, "fabricationApproved": False,
                   "profileSha256": "a" * 64, "couponSha256": "b" * 64,
                   "checks": [{"id": "minimum-width", "status": "not_run"}], "scope": "test"}


def package(destination: Path, **extra) -> dict[str, bytes]:
    export_coupon(teaching_coupon(), destination, **extra)
    return {path.name: path.read_bytes() for path in sorted(destination.iterdir())}


def test_coupon_packages_of_the_same_inputs_are_byte_identical(tmp_path: Path) -> None:
    profile = starter_profile()
    options = {"profile": profile, "profile_sha256": "a" * 64, "coupon_sha256": "b" * 64,
               "checks": GEOMETRY_CHECKS}
    first = package(tmp_path / "first", **options)
    time.sleep(1.1)  # a timestamp anywhere in the package would show now
    second = package(tmp_path / "second", **options)
    assert sorted(first) == ["coupon.gds", "geometry-checks.json", "measurements.csv",
                             "review.json", "sha256.json"]
    assert first == second  # every file, byte for byte
    assert hashlib.sha256(first["coupon.gds"]).hexdigest() == json.loads(
        first["sha256.json"])["coupon.gds"]


def test_the_package_describes_itself_and_checksums_every_other_file(tmp_path: Path) -> None:
    profile = starter_profile()
    files = package(tmp_path / "run", profile=profile, profile_sha256="a" * 64,
                    coupon_sha256="b" * 64, checks=GEOMETRY_CHECKS)
    review = json.loads(files["review.json"])
    assert review["profile"] == profile  # the process snapshot, material facts included
    assert (review["profileSha256"], review["couponSha256"]) == ("a" * 64, "b" * 64)
    assert len(review["profile"]["materials"][0]["properties"]) == 7
    assert review["recipe"]["libraryName"] == GDS_LIBNAME and review["recipe"]["layer"] == 1
    assert review["recipe"]["topCell"] == "RESISTOR_COUPON" and review["recipe"]["labelLayer"] == 1
    assert review["fabricationApproved"] is False
    # sha256.json covers the checks as well as the three library files; it never lists itself.
    listed = json.loads(files["sha256.json"])
    assert sorted(listed) == ["coupon.gds", "geometry-checks.json", "measurements.csv",
                              "review.json"]
    for name, digest in listed.items():
        assert hashlib.sha256(files[name]).hexdigest() == digest, name
    assert json.loads(files["geometry-checks.json"]) == GEOMETRY_CHECKS
    # JSON is written with LF on every platform; the CSV keeps its RFC 4180 CRLF rows.
    for name in ("review.json", "geometry-checks.json", "sha256.json"):
        assert b"\r" not in files[name], name
    assert files["measurements.csv"].count(b"\r\n") == 10  # header and nine devices


def test_a_standalone_export_has_no_profile_snapshot_and_still_checksums(tmp_path: Path) -> None:
    files = package(tmp_path / "standalone")
    review = json.loads(files["review.json"])
    assert "profile" not in review and "couponSha256" not in review
    assert review["recipe"]["format"] == "GDS2"
    assert sorted(json.loads(files["sha256.json"])) == [
        "coupon.gds", "measurements.csv", "review.json"]
    assert "geometry-checks.json" not in files


def test_the_coupon_gds_has_no_timestamps_and_the_fixed_library_name(tmp_path: Path) -> None:
    data = package(tmp_path / "gds")["coupon.gds"]
    records, position = [], 0
    while position + 4 <= len(data):
        length = int.from_bytes(data[position:position + 2], "big")
        records.append((data[position + 2], data[position + 4:position + length]))
        position += length
    assert [body for kind, body in records if kind in (0x01, 0x05)] == [bytes(24)] * 11
    assert [body.rstrip(b"\0") for kind, body in records if kind == 0x02] == [
        GDS_LIBNAME.encode("ascii")]


def test_the_measurement_template_is_importable_once_filled_in(tmp_path: Path) -> None:
    review = export_coupon(teaching_coupon(), tmp_path / "template")
    raw = (tmp_path / "template" / "measurements.csv").read_bytes()
    reader = csv.DictReader(io.StringIO(raw.decode("utf-8"), newline=""))
    assert reader.fieldnames == TEMPLATE_FIELDS
    assert TEMPLATE_FIELDS[:6] == ["device_id", "pad_a_x_um", "pad_a_y_um", "pad_b_x_um",
                                   "pad_b_y_um", "estimated_resistance_ohm"]
    rows = list(reader)
    assert [row["device_id"] for row in rows] == [item["id"] for item in review["devices"]]
    assert {(row["quantity"], row["unit"]) for row in rows} == {("resistance", "ohm")}
    assert all(row["value"] == row["uncertainty"] == row["sample_id"] == "" for row in rows)
    # Nothing filled in: nothing to import, and the error says the rows were left blank.
    ids = [item["id"] for item in review["devices"]]
    with pytest.raises(ProjectError, match="left blank"):
        parse_csv(raw, ids)
    # Fill in two devices on a copy (the original keeps its checksum) and import that.
    for row in rows[:2]:
        row.update(value="1.5", unit="kohm", uncertainty="0.005", instrument="DMM-1",
                   sample_id="S1", temperature_c="23.0", calibration_ref="CAL-9")
    stream = io.StringIO(newline="")
    writer = csv.DictWriter(stream, fieldnames=TEMPLATE_FIELDS, lineterminator="\r\n")
    writer.writeheader()
    writer.writerows(rows)
    parsed = parse_csv(stream.getvalue().encode("utf-8"), ids)
    assert [row["deviceId"] for row in parsed.rows] == ids[:2]
    assert parsed.rows[0]["normalised"] == {"value": 1500.0, "uncertainty": 5.0, "unit": "ohm"}
    assert [item["deviceId"] for item in parsed.skipped] == ids[2:]  # reported, not invented
    assert parsed.ignored_columns == [] and parsed.warnings == []  # the map columns are known


def test_a_coupon_run_is_complete_deterministic_and_named_for_what_it_is(tmp_path: Path) -> None:
    client = TestClient(app)
    project = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Package", "template": "empty"}).json()
    path, root = project["descriptorPath"], Path(project["root"])
    process = client.post("/api/v1/microfabrication/profile", json={"descriptorPath": path}).json()
    spec = client.get("/api/v1/microfabrication/coupon", params={"descriptorPath": path}
                      ).json()["coupon"]
    coupon = client.put("/api/v1/microfabrication/coupon", json={
        "descriptorPath": path, "coupon": spec}).json()
    export = {"descriptorPath": path, "profileSha256": process["sha256"],
              "couponSha256": coupon["sha256"]}
    first = client.post("/api/v1/microfabrication/coupon/export", json=export).json()
    time.sleep(1.1)
    second = client.post("/api/v1/microfabrication/coupon/export", json=export).json()
    names = [item["name"] for item in first["artifacts"]]
    assert names == ["coupon.gds", "measurements.csv", "review.json", "geometry-checks.json",
                     "sha256.json"]
    folders = [root / ".wafersmith" / "runs" / run["id"] for run in (first, second)]
    # The whole package is the same for the same inputs (the run identifier is not in it).
    for name in names:
        assert (folders[0] / name).read_bytes() == (folders[1] / name).read_bytes(), name
    review = json.loads((folders[0] / "review.json").read_text("utf-8"))
    assert review["profile"] == process["profile"]  # the process snapshot, like a device run
    assert review["profileSha256"] == process["sha256"]
    assert review["couponSha256"] == coupon["sha256"]
    listed = json.loads((folders[0] / "sha256.json").read_text("utf-8"))
    assert sorted(listed) == ["coupon.gds", "geometry-checks.json", "measurements.csv",
                              "review.json"]
    for name, digest in listed.items():
        assert hashlib.sha256((folders[0] / name).read_bytes()).hexdigest() == digest, name
    checks = json.loads((folders[0] / "geometry-checks.json").read_text("utf-8"))
    assert checks["profileSha256"] == process["sha256"] and checks["couponSha256"] == coupon[
        "sha256"]
    # The run is named as a coupon export, in the Runs list, the overview and after a reopen.
    label = " · Exploratory coupon mask review export · "
    jobs = {job["id"]: job for job in client.get("/api/v1/jobs").json()}
    assert label in jobs[first["id"]]["runName"] and "single-device" not in jobs[first["id"]][
        "runName"]
    record_path = folders[0] / "job.json"
    record = json.loads(record_path.read_text("utf-8"))
    assert record["runName"] == jobs[first["id"]]["runName"]
    overview = client.get("/api/v1/projects/overview", params={"descriptorPath": path}).json()
    assert next(item for item in overview["runs"] if item["id"] == first["id"])[
        "runName"] == record["runName"]
    RECORDS.pop(first["id"])
    client.post("/api/v1/projects/open", json={"descriptorPath": path})
    assert label in {job["id"]: job for job in client.get("/api/v1/jobs").json()}[first["id"]][
        "runName"]
    # A coupon run recorded before the names differed is named from its stage when loaded.
    del record["runName"]
    record_path.write_text(json.dumps(record), encoding="utf-8")
    RECORDS.pop(first["id"])
    client.post("/api/v1/projects/open", json={"descriptorPath": path})
    assert label in {job["id"]: job for job in client.get("/api/v1/jobs").json()}[first["id"]][
        "runName"]
