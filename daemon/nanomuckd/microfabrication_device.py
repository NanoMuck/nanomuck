"""Exploratory geometry using KLayout, not a laboratory signoff deck."""
from __future__ import annotations

import hashlib
import json
import math
import uuid
from datetime import UTC, datetime
from pathlib import Path

import klayout.db as db
from jsonschema import Draft202012Validator

from nanomuckd.freshness import settings_digest
from nanomuckd.job_records import VIEW_PREFIX
from nanomuckd.microfabrication import LOCK, inspect
from nanomuckd.models import Job, ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.projects.refusal import words
from nanomuckd.resource_files import shipped_file
from nanomuckd.run_names import KIND_LABELS, run_name

DBU = 0.001  # µm, 1 nm integer geometry grid, not a lab-qualified manufacturing grid.
RECORDS: dict[str, Job] = {}
GDS_LIBNAME = "NANOMUCK"  # fixed, so the library record never varies between exports
# What a microfabrication run is, by its stage: both kinds share the job kind "microfabrication".
EXPORT_LABELS = {"review_export": "Exploratory single-device mask review export",
                 "coupon_export": "Exploratory coupon mask review export",
                 "mnt_mask_export": "MNT mask set export"}
DEFAULT = {"schemaVersion": 1, "kind": "serpentine-resistor", "revision": "0.1.0",
           "maskId": "sensor-pattern", "widthUm": 10, "gapUm": 10, "lengthUm": 300,
           "legs": 6, "padUm": 100, "leadUm": 80,
           "sheetResistanceOhm": None, "sheetSource": ""}


# The names that the fields have on the screen.
LABELS = {"revision": "Device revision", "maskId": "Mask layer", "widthUm": "Track width",
          "gapUm": "Track gap", "lengthUm": "Leg length", "legs": "Number of legs",
          "padUm": "Contact pad size", "leadUm": "Contact lead length",
          "sheetResistanceOhm": "Sheet resistance", "sheetSource": "Property source / assumption"}


def write_gds(layout: db.Layout, path: Path | str) -> None:
    """Write GDSII so identical geometry gives byte-identical files.

    KLayout stamps every library and cell record with the current time unless told not to, and
    names the library "LIB" unless told otherwise: with the stamps omitted (written as zero)
    and a fixed library name two exports of the same inputs have the same SHA-256, whenever
    and wherever they run (same KLayout version)."""
    options = db.SaveLayoutOptions()
    options.format = "GDS2"
    options.gds2_write_timestamps = False
    options.gds2_libname = GDS_LIBNAME
    options.gds2_write_cell_properties = False
    options.gds2_write_file_properties = False
    options.write_context_info = False
    layout.write(str(path), options)


def gds_recipe(top_cell: str, layer: int, datatype: int, **extra: object) -> dict:
    """How the GDS was written, recorded in the review package so it describes itself."""
    return {"format": "GDS2", "libraryName": GDS_LIBNAME, "topCell": top_cell,
            "databaseUnitUm": DBU, "layer": layer, "datatype": datatype,
            "timestamps": "not written (zero), so identical inputs give byte-identical files",
            "polarity": "as drawn, not inverted", "exposureScale": "none applied",
            "tool": f"KLayout {db.__version__}", **extra}


def export_run_name(record: dict) -> str:
    """The readable run name, saying which kind of export the run is. Single-device and coupon
    exports share the job kind (and its generic label in run_names.py); the stage tells them
    apart, and the name is stored in job.json so every view shows the same words."""
    plain = run_name({key: value for key, value in record.items() if key != "runName"})
    label = EXPORT_LABELS.get(str(record.get("stage")))
    generic = f" · {KIND_LABELS['microfabrication']} · "
    at = plain.rfind(generic)
    if label is None or at < 0:
        return plain
    return f"{plain[:at]} · {label} · {plain[at + len(generic):]}"


def check_grid(label: str, value: float) -> None:
    """Refuses a size that the mask file would round."""
    if not math.isfinite(value):
        raise ProjectError(f"{label}: It must be a number.")
    if abs(value / DBU - round(value / DBU)) > 1e-6:
        raise ProjectError(f"{label}: Sizes go in steps of {DBU:g} µm. The nearest to {value} is "
                           f"{round(value / DBU) * DBU:.3f}.")


def validate_device(device: dict) -> None:
    name = "microfabrication-device.schema.json"
    spec = json.loads(shipped_file(name, f"schemas/{name}").read_text("utf-8"))
    errors = list(Draft202012Validator(spec).iter_errors(device))
    if errors:
        key = errors[0].absolute_path[0] if errors[0].absolute_path else None
        raise ProjectError(f"{LABELS.get(key, key or 'Device')}: {words(errors[0])}")
    for key in ("widthUm", "gapUm", "lengthUm", "padUm", "leadUm"):
        check_grid(LABELS[key], device[key])
    if device["lengthUm"] < device["widthUm"] or device["padUm"] < device["widthUm"]:
        raise ProjectError("Leg length and contact pad must be at least the track width")
    sheet = device["sheetResistanceOhm"]
    if sheet is not None and (not math.isfinite(sheet) or not device["sheetSource"].strip()):
        raise ProjectError("Sheet resistance needs a finite value and "
                           "an explicit source/assumption")


def device_state(project: ProjectInfo, projects: ProjectService) -> dict:
    path = (project.descriptor.get("microfabrication") or {}).get("device")
    if not path:
        return {"configured": False, "device": DEFAULT}
    raw = projects.read_file(project.root, path)
    if len(raw) > 32_000:
        raise ProjectError("Device file exceeds 32 KB")
    try:
        device = json.loads(raw)
    except ValueError as error:
        raise ProjectError("Device file is not valid JSON") from error
    validate_device(device)
    return {"configured": True, "device": device, "path": path,
            "sha256": projects.file_sha256(project.root, path)}


def save_device(project: ProjectInfo, projects: ProjectService, device: dict,
                expected: str) -> dict:
    with LOCK:
        process = inspect(project, projects)
        if not process["configured"]:
            raise ProjectError("Create a process profile first")
        validate_device(device)
        if device["maskId"] not in {mask["id"] for mask in process["profile"]["masks"]}:
            raise ProjectError("Select a mask from the current process profile")
        current = device_state(project, projects)
        if current.get("sha256", "") != expected:
            raise ProjectError("Device changed on disk. Reload before saving.")
        if current["configured"] and device != current["device"] and (
            device["revision"] == current["device"]["revision"]
        ):
            raise ProjectError("Change the device revision before saving changed parameters")
        path = current.get("path", "process/device.json")
        if not current["configured"] and (Path(project.root) / path).exists():
            raise ProjectError("process/device.json exists; attach it in project settings")
        projects.write_file(project.root, path, json.dumps(device, indent=2) + "\n")
        if not current["configured"]:
            descriptor = {**project.descriptor, "microfabrication": {
                **project.descriptor["microfabrication"], "device": path}}
            project = projects.save_settings(project.descriptorPath, project.descriptor, descriptor)
        return device_state(project, projects)


def geometry(device: dict) -> db.Region:
    validate_device(device)
    width, gap, length, pad, lead = (device[key] for key in (
        "widthUm", "gapUm", "lengthUm", "padUm", "leadUm"))
    region = db.Region()

    def rectangle(x1: float, y1: float, x2: float, y2: float) -> None:
        region.insert(db.Box(*(round(value / DBU) for value in (x1, y1, x2, y2))))

    # Joined rectangular tracks, alternating U turns, and outward-facing contact leads.
    for leg in range(device["legs"]):
        y = leg * (width + gap)
        rectangle(-width / 2, y - width / 2, length + width / 2, y + width / 2)
        if leg < device["legs"] - 1:
            x = length if leg % 2 == 0 else 0
            rectangle(x - width / 2, y, x + width / 2, y + width + gap)
    y_end = (device["legs"] - 1) * (width + gap)
    x_end = 0 if device["legs"] % 2 == 0 else length
    rectangle(-width / 2, -lead, width / 2, 0)
    rectangle(-pad / 2, -lead - pad, pad / 2, -lead)
    rectangle(x_end - width / 2, y_end, x_end + width / 2, y_end + lead)
    rectangle(x_end - pad / 2, y_end + lead, x_end + pad / 2, y_end + lead + pad)
    return region.merged()


def rule_checks(profile: dict, region: db.Region) -> list[dict]:
    """The profile's width and gap rules as KLayout checks on merged mask geometry.
    Assumed rules give "review", never "passed"; unknown rules are not run."""
    checks = []
    for rule in profile["rules"]:
        fact = rule["valueUm"]
        method = {"minimum-width": region.width_check,
                  "minimum-gap": region.space_check}.get(rule["id"])
        check = {"id": rule["id"], "label": rule["description"], "status": "not_run",
                 "sourceStatus": fact["status"], "source": fact["source"], "markers": []}
        if method and fact["value"] is not None:
            if fact["value"] / DBU > 2**31 - 1:
                raise ProjectError("Width/gap rule exceeds KLayout's supported geometry range")
            # Round required limits UP: never weaken a rule by snapping it downward.
            findings = method(math.ceil(fact["value"] / DBU))
            check.update(status="failed" if findings.size() else (
                "passed" if fact["status"] == "confirmed" else "review"),
                count=findings.size(), limitUm=fact["value"],
                markers=[[box.left * DBU, box.bottom * DBU, box.right * DBU, box.top * DBU]
                         for box in (pair.bbox() for pair in list(findings.each())[:200])],
                detail="KLayout geometry check; assumed rules still require lab review.")
        else:
            check["detail"] = "Rule unknown or not implemented; not checked."
        checks.append(check)
    return checks


def preview(project: ProjectInfo, projects: ProjectService, device: dict) -> dict:
    process = inspect(project, projects)
    if not process["configured"]:
        raise ProjectError("Create a process profile first")
    region = geometry(device)
    mask = next((mask for mask in process["profile"]["masks"]
                 if mask["id"] == device["maskId"]), None)
    if mask is None:
        raise ProjectError("Selected mask is missing from the process profile")
    checks = rule_checks(process["profile"], region)
    box = region.bbox()
    centre_length = device["legs"] * device["lengthUm"] + (
        device["legs"] - 1) * (device["widthUm"] + device["gapUm"]) + 2 * device["leadUm"]
    squares = centre_length / device["widthUm"]
    return {"polygons": [[[point.x * DBU, point.y * DBU]
                           for point in polygon.each_point_hull()] for polygon in region.each()],
            "bounds": [box.left * DBU, box.bottom * DBU, box.right * DBU, box.top * DBU],
            "checks": checks, "mask": mask, "profileSha256": process["sha256"],
            "metrics": {"trackLengthUm": centre_length, "squares": squares,
                        "areaUm2": region.area() * DBU * DBU,
                        "resistanceOhm": None if device["sheetResistanceOhm"] is None else
                        squares * device["sheetResistanceOhm"]},
            "estimateScope": "First-order R = sheet resistance × centreline length / width. "
            "Excludes contact/pad spreading, corner corrections, heating, tolerances and TCR. "
            "Not FEM, SPICE or a validated sensor model.",
            "fabricationApproved": False, "tool": f"KLayout {db.__version__}", "dbuUm": DBU}


def export_review(project: ProjectInfo, projects: ProjectService,
                  expected_profile: str, expected_device: str) -> dict:
    with LOCK:
        process = inspect(project, projects)
        state = device_state(project, projects)
        if not state["configured"] or process.get("sha256") != expected_profile or (
            state["sha256"] != expected_device
        ):
            raise ProjectError("Save and reload current profile/device before exporting")
        result = preview(project, projects, state["device"])
        if result["profileSha256"] != process["sha256"]:
            raise ProjectError("Process changed while preparing export. Reload and try again.")
        fingerprints_now = projects.input_fingerprint(project)
        if fingerprints_now.get(process["path"]) != process["sha256"] or (
            fingerprints_now.get(state["path"]) != state["sha256"]
        ):
            raise ProjectError("Input files changed while preparing export. Reload and try again.")
        layer, datatype = (result["mask"][key]["value"] for key in ("layer", "datatype"))
        if layer is None or datatype is None:
            raise ProjectError("A GDS layer and datatype must be recorded before review export")
        run_id = f"microfab-{uuid.uuid4().hex[:12]}"
        relative = f".wafersmith/runs/{run_id}"
        directory = projects._inside_root(project.root, relative)
        directory.mkdir(parents=True, exist_ok=False)
        layout = db.Layout()
        layout.dbu = DBU
        cell = layout.create_cell("EXPLORATORY_RESISTOR")
        cell.shapes(layout.layer(layer, datatype)).insert(geometry(state["device"]))
        # No inversion, OPC, alignment marks, or mask-writer transformation is implied.
        write_gds(layout, directory / "device.gds")
        manifest = {"schemaVersion": 1, "kind": "microfabrication-review", "id": run_id,
                    "fabricationApproved": False, "scope": "Exploratory lab-review export, "
                    "not a production mask or manufacturing signoff.",
                    "profile": process["profile"], "device": state["device"],
                    "profileSha256": process["sha256"], "deviceSha256": state["sha256"],
                    "recipe": gds_recipe("EXPLORATORY_RESISTOR", layer, datatype),
                    "geometry": result, "limitations": [
                        "Only single-layer width/spacing checks, not a qualified lab DRC deck.",
                        "No polarity inversion, alignment, overlay, release or packaging checks.",
                        "Materials, flow, exposure scale and mask writer need lab approval."]}
        projects.write_file(project.root, f"{relative}/review.json",
                            json.dumps(manifest, indent=2) + "\n")
        projects.write_file(project.root, f"{relative}/device.json",
                            json.dumps(state["device"], indent=2) + "\n")
        files = ["device.gds", "review.json", "device.json"]
        fingerprints = {name: hashlib.sha256((directory / name).read_bytes()).hexdigest()
                        for name in files}
        projects.write_file(project.root, f"{relative}/sha256.json",
                            json.dumps(fingerprints, indent=2) + "\n")
        artifacts = [{"name": name, "path": f"{relative}/{name}", "mediaType":
                      "application/octet-stream" if name.endswith(".gds") else "application/json"}
                     for name in files + ["sha256.json"]]
        now = datetime.now(UTC).isoformat()
        job = {"id": run_id, "kind": "microfabrication", "status": "succeeded",
               "projectRoot": project.root, "projectName": project.descriptor["name"],
               "createdAt": now, "completedAt": now, "artifacts": artifacts,
               "toolVersions": {"klayout": db.__version__}, "logs": [],
               "inputFingerprint": fingerprints_now,
               "settingsDigest": settings_digest(project.descriptor, "microfabrication"),
               "stage": "review_export", "progress": 1,
               "fabricationApproved": False}
        job["runName"] = export_run_name(job)
        projects.write_file(project.root, f"{relative}/job.json", json.dumps(job, indent=2) + "\n")
        RECORDS[run_id] = Job.model_validate(job)
        return {"id": run_id, "artifacts": artifacts, "fabricationApproved": False,
                "geometry": result}


def load_history(project: ProjectInfo) -> None:
    from nanomuckd.guide import _jobs
    for record in _jobs(project):
        # An id of the earlier-run views is reserved: a record claiming one is not a job.
        if (record.get("kind") == "microfabrication"
                and not str(record.get("id", "")).startswith(VIEW_PREFIX)):
            if not record.get("runName"):  # exported before the names told the kinds apart
                record = {**record, "runName": export_run_name(record)}
            try:
                RECORDS[record["id"]] = Job.model_validate(record)
            except ValueError:
                continue
