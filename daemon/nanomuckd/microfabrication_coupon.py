"""Standalone resistor arrays for review; no fabrication approval or IDE API yet."""
from __future__ import annotations

import argparse
import copy
import csv
import hashlib
import io
import json
from pathlib import Path

import klayout.db as db
from jsonschema import Draft202012Validator, ValidationError

from nanomuckd.microfabrication_device import (
    DBU,
    DEFAULT,
    check_grid,
    gds_recipe,
    geometry,
    validate_device,
    write_gds,
)
from nanomuckd.projects import ProjectError
from nanomuckd.projects.refusal import words

COUPON_SCHEMA = {
    "type": "object", "additionalProperties": False,
    "required": ["schemaVersion", "revision", "columns", "separationUm", "layer",
                 "datatype", "labelLayer", "labelDatatype", "devices"],
    "properties": {
        "schemaVersion": {"const": 1},
        "revision": {"type": "string", "minLength": 1, "maxLength": 64},
        "columns": {"type": "integer", "minimum": 1, "maximum": 16},
        "separationUm": {"type": "number", "minimum": 1, "maximum": 10000},
        **{key: {"type": "integer", "minimum": 0, "maximum": 65535}
           for key in ("layer", "datatype", "labelLayer", "labelDatatype")},
        "devices": {"type": "array", "minItems": 1, "maxItems": 64, "items": {
            "type": "object", "additionalProperties": False, "required": ["id", "device"],
            "properties": {"id": {"type": "string", "pattern": "^[A-Z][A-Z0-9_]{0,23}$"},
                           "device": {"type": "object"}}}},
    },
}


# The names that the fields have on the screen.
LABELS = {"revision": "Coupon revision", "columns": "Columns", "layer": "GDS layer",
          "separationUm": "Separation between devices", "datatype": "GDS datatype",
          "labelLayer": "Label layer", "labelDatatype": "Label datatype", "devices": "Devices"}


def _refusal(error: ValidationError) -> str:
    match list(error.absolute_path):
        case []:
            return f"Test coupon: {words(error)}"
        case ["devices", int(), "id"] if error.validator == "pattern":
            return (f"Name {error.instance[:80] or '(empty)'}: Start with a capital letter. Use "
                    "only capital letters, digits and _, at most 24.")
        case ["devices", int(number), *_]:
            return f"Device {number + 1}: {words(error)}"
        case [key, *_]:
            return f"{LABELS.get(key, key)}: {words(error)}"


def teaching_coupon() -> dict:
    """Nine illustrative widths/leg counts, not a lab-qualified recipe."""
    devices = []
    for width in (5, 10, 20):
        for legs in (2, 4, 6):
            devices.append({"id": f"R{len(devices) + 1:02d}", "device": {
                **copy.deepcopy(DEFAULT), "widthUm": width, "gapUm": 20, "legs": legs}})
    return {"schemaVersion": 1, "revision": "0.1.0", "columns": 3, "separationUm": 100,
            "layer": 1, "datatype": 0, "labelLayer": 1, "labelDatatype": 1,
            "devices": devices}


def validate_coupon(spec: dict) -> None:
    errors = list(Draft202012Validator(COUPON_SCHEMA).iter_errors(spec))
    if errors:
        raise ProjectError(_refusal(errors[0]))
    check_grid(LABELS["separationUm"], spec["separationUm"])
    if (spec["layer"], spec["datatype"]) == (spec["labelLayer"], spec["labelDatatype"]):
        raise ProjectError("Annotation labels must use a different layer/datatype from masks")
    ids = [item["id"] for item in spec["devices"]]
    if len(set(ids)) != len(ids):
        raise ProjectError("Coupon device IDs must be unique")
    masks = set()
    for item in spec["devices"]:
        try:
            validate_device(item["device"])
        except ProjectError as error:
            raise ProjectError(f"{item['id']}, {error}") from error
        masks.add(item["device"]["maskId"])
    if len(masks) != 1:
        raise ProjectError("A single-layer coupon requires the same maskId for every device")


def build_coupon(spec: dict) -> tuple[db.Layout, dict]:
    """Generate actual hierarchical GDS geometry and probe coordinates in µm."""
    validate_coupon(spec)
    regions = [geometry(item["device"]) for item in spec["devices"]]
    separation = round(spec["separationUm"] / DBU)
    pitch_x = max(region.bbox().width() for region in regions) + separation
    pitch_y = max(region.bbox().height() for region in regions) + separation
    layout = db.Layout()
    layout.dbu = DBU
    top = layout.create_cell("RESISTOR_COUPON")
    mask_layer = layout.layer(spec["layer"], spec["datatype"])
    label_layer = layout.layer(spec["labelLayer"], spec["labelDatatype"])
    rows = []
    for index, (item, region) in enumerate(zip(spec["devices"], regions, strict=True)):
        box = region.bbox()
        column, row = index % spec["columns"], index // spec["columns"]
        x = column * pitch_x - box.left
        y = row * pitch_y - box.bottom
        cell = layout.create_cell(item["id"])
        cell.shapes(mask_layer).insert(region)
        top.insert(db.CellInstArray(cell.cell_index(), db.Trans(x, y)))
        # GDS text is an annotation, not manufactured polygon lettering.
        top.shapes(label_layer).insert(db.Text(item["id"], db.Trans(
            column * pitch_x, row * pitch_y - separation // 2)))
        device = item["device"]
        end_y = (device["legs"] - 1) * (device["widthUm"] + device["gapUm"])
        end_x = 0 if device["legs"] % 2 == 0 else device["lengthUm"]
        offset_x, offset_y = x * DBU, y * DBU
        centre_length = device["legs"] * device["lengthUm"] + (
            device["legs"] - 1) * (device["widthUm"] + device["gapUm"]) + 2 * device["leadUm"]
        squares = centre_length / device["widthUm"]
        rows.append({"id": item["id"], "row": row, "column": column,
                     "boundsUm": [(box.left + x) * DBU, (box.bottom + y) * DBU,
                                  (box.right + x) * DBU, (box.top + y) * DBU],
                     "pads": [
                         {"id": "A", "centreUm": [offset_x,
                          offset_y - device["leadUm"] - device["padUm"] / 2]},
                         {"id": "B", "centreUm": [offset_x + end_x,
                          offset_y + end_y + device["leadUm"] + device["padUm"] / 2]}],
                     "squares": squares, "estimatedResistanceOhm": None if
                     device["sheetResistanceOhm"] is None else
                     squares * device["sheetResistanceOhm"],
                     "device": copy.deepcopy(device)})
    digest = hashlib.sha256(json.dumps(spec, sort_keys=True, allow_nan=False).encode()).hexdigest()
    review = {"schemaVersion": 1, "kind": "thin-film-coupon-review",
              "fabricationApproved": False, "inputSha256": digest, "spec": copy.deepcopy(spec),
              "tool": f"KLayout {db.__version__}", "dbuUm": DBU,
              "pitchUm": [pitch_x * DBU, pitch_y * DBU], "devices": rows,
              "limitations": [
                  "Layer mappings are user inputs, not validated lab assignments.",
                  "Labels are GDS text on an annotation layer, not exposure geometry.",
                  "No process DRC, mask polarity, writer scale or alignment qualification.",
                  "Resistance is a centreline estimate excluding contacts, pad spreading, "
                  "corners, heating, tolerances and TCR; not FEM or SPICE.",
                  "Two-terminal structures only; Kelvin and sheet-resistance extraction "
                  "structures remain separate future work."]}
    return layout, review


# The measurement template: the first six columns are the measurement map (where to probe and
# the first-order estimate; read-only reference), the rest are the columns the measurement
# importer reads (see microfabrication_measurements.py). A copy of this file filled in is
# importable as it is; rows left without a value are reported as skipped, never invented.
TEMPLATE_FIELDS = ["device_id", "pad_a_x_um", "pad_a_y_um", "pad_b_x_um", "pad_b_y_um",
                   "estimated_resistance_ohm", "quantity", "value", "unit", "uncertainty",
                   "instrument", "temperature_c", "calibration_ref", "sample_id", "operator",
                   "notes"]


def measurement_template(review: dict) -> bytes:
    """measurements.csv as bytes: CRLF rows (RFC 4180), UTF-8, the same on every platform."""
    stream = io.StringIO(newline="")
    writer = csv.DictWriter(stream, fieldnames=TEMPLATE_FIELDS, lineterminator="\r\n")
    writer.writeheader()
    for item in review["devices"]:
        a, b = (pad["centreUm"] for pad in item["pads"])
        writer.writerow({"device_id": item["id"], "pad_a_x_um": a[0], "pad_a_y_um": a[1],
                         "pad_b_x_um": b[0], "pad_b_y_um": b[1],
                         "estimated_resistance_ohm": item["estimatedResistanceOhm"],
                         "quantity": "resistance", "unit": "ohm"})
    return stream.getvalue().encode("utf-8")


def _json_bytes(value: object) -> bytes:
    """JSON with LF line ends on every platform (Path.write_text would write CRLF on Windows)."""
    return (json.dumps(value, indent=2, allow_nan=False) + "\n").encode("utf-8")


def export_coupon(spec: dict, directory: Path, *, profile: dict | None = None,
                  profile_sha256: str | None = None, coupon_sha256: str | None = None,
                  checks: dict | None = None) -> dict:
    """Create a NEW review directory; never replace an existing run or project.

    The package describes itself: review.json holds the spec, the GDS recipe and, when the
    caller has a project, the process profile snapshot with the hashes of the profile and
    coupon files it was made from; geometry checks (``checks``) are written with the package.
    sha256.json covers every other file. The standalone command line has no project, so the
    profile snapshot and checks are optional there. Identical inputs give byte-identical
    files (no timestamps, no run identifiers)."""
    layout, review = build_coupon(spec)
    review["recipe"] = gds_recipe("RESISTOR_COUPON", spec["layer"], spec["datatype"],
                                  labelLayer=spec["labelLayer"],
                                  labelDatatype=spec["labelDatatype"])
    if profile is not None:
        review.update(profile=copy.deepcopy(profile), profileSha256=profile_sha256,
                      couponSha256=coupon_sha256)
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=False)
    write_gds(layout, directory / "coupon.gds")
    files = {"review.json": _json_bytes(review), "measurements.csv": measurement_template(review)}
    if checks is not None:
        files["geometry-checks.json"] = _json_bytes(checks)
    for name, content in files.items():
        (directory / name).write_bytes(content)
    checksums = {name: hashlib.sha256((directory / name).read_bytes()).hexdigest()
                 for name in ["coupon.gds", *files]}
    (directory / "sha256.json").write_bytes(_json_bytes(checksums))
    return review


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path, help="New review directory")
    parser.add_argument("--input", type=Path, help="Coupon JSON; otherwise teaching assumptions")
    args = parser.parse_args()
    if args.input and args.input.stat().st_size > 2_000_000:
        parser.error("Coupon input exceeds 2 MB")
    spec = json.loads(args.input.read_text("utf-8")) if args.input else teaching_coupon()
    try:
        review = export_coupon(spec, args.output)
    except (ProjectError, FileExistsError) as error:
        parser.error(str(error))
    print(f"Created {len(review['devices'])} devices in {args.output}. "
          "Review only; not lab approved.")


if __name__ == "__main__":
    main()
