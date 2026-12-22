"""Resistor test coupons inside a project: saved spec, live preview, recorded review runs.

Builds on the standalone library (microfabrication_coupon.py). The mask's GDS layer and
datatype always come from the project's process profile, never from free input; exports
go to a new run directory under .wafersmith/runs (never a caller-chosen path) and are
recorded like every other run, so Runs, Results and Problems show them. Exploratory review
only: fabricationApproved stays false.
"""
from __future__ import annotations

import copy
import json
import uuid
from datetime import UTC, datetime

import klayout.db as db

from nanomuckd.freshness import settings_digest
from nanomuckd.microfabrication import LOCK, inspect
from nanomuckd.microfabrication_coupon import (
    build_coupon,
    export_coupon,
    teaching_coupon,
    validate_coupon,
)
from nanomuckd.microfabrication_device import DBU, RECORDS, export_run_name, rule_checks
from nanomuckd.models import Job, ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService

COUPON_PATH = "process/coupon.json"
MAX_BYTES = 256_000


def _process(project: ProjectInfo, projects: ProjectService) -> dict:
    process = inspect(project, projects)
    if not process["configured"]:
        raise ProjectError("Create a process profile first")
    return process


def mapped(spec: dict, profile: dict) -> dict:
    """The spec with the mask layer/datatype the process profile records for its mask."""
    try:
        mask_id = spec["devices"][0]["device"]["maskId"]
    except (KeyError, IndexError, TypeError) as error:
        raise ProjectError("Invalid coupon: every device needs a mask") from error
    mask = next((item for item in profile["masks"] if item["id"] == mask_id), None)
    if mask is None:
        raise ProjectError(f"Coupon mask {mask_id} is missing from the process profile")
    layer, datatype = mask["layer"]["value"], mask["datatype"]["value"]
    if layer is None or datatype is None:
        raise ProjectError(f"Record the GDS layer and datatype of mask {mask_id} in the process "
                           "profile before designing a coupon")
    result = {**copy.deepcopy(spec), "layer": int(layer), "datatype": int(datatype)}
    validate_coupon(result)
    return result


def default_coupon(profile: dict | None) -> dict:
    """The teaching array (nine width/leg variants) on the profile's first mask."""
    spec = teaching_coupon()
    if profile and profile.get("masks"):
        for item in spec["devices"]:
            item["device"]["maskId"] = profile["masks"][0]["id"]
    return spec


def coupon_state(project: ProjectInfo, projects: ProjectService) -> dict:
    path = (project.descriptor.get("microfabrication") or {}).get("coupon")
    if not path:
        process = inspect(project, projects)
        return {"configured": False, "fabricationApproved": False,
                "coupon": default_coupon(process.get("profile"))}
    raw = projects.read_file(project.root, path)
    if len(raw.encode("utf-8")) > MAX_BYTES:
        raise ProjectError("Coupon file exceeds 256 KB")
    try:
        spec = json.loads(raw)
    except ValueError as error:
        raise ProjectError("Coupon file is not valid JSON") from error
    validate_coupon(spec)
    return {"configured": True, "fabricationApproved": False, "coupon": spec, "path": path,
            "sha256": projects.file_sha256(project.root, path)}


def save_coupon(project: ProjectInfo, projects: ProjectService, spec: dict,
                expected: str) -> dict:
    with LOCK:
        spec = mapped(spec, _process(project, projects)["profile"])
        current = coupon_state(project, projects)
        raw = json.dumps(spec, indent=2, ensure_ascii=False, allow_nan=False) + "\n"
        if len(raw.encode("utf-8")) > MAX_BYTES:
            raise ProjectError("Coupon file exceeds 256 KB")
        if current["configured"]:
            if current["sha256"] != expected:
                raise ProjectError("Coupon changed on disk. Reload before saving.")
            if spec != current["coupon"] and spec["revision"] == current["coupon"]["revision"]:
                raise ProjectError("Change the coupon revision when changing a saved coupon")
            projects.write_file(project.root, current["path"], raw)
            return coupon_state(project, projects)
        # Never overwrite a user's file, including one left by an interrupted save.
        if projects._inside_root(project.root, COUPON_PATH).exists():  # noqa: SLF001
            raise ProjectError(f"{COUPON_PATH} already exists; reference it as "
                               "microfabrication.coupon in the project file")
        projects.write_file(project.root, COUPON_PATH, raw)
        micro = {**project.descriptor["microfabrication"], "coupon": COUPON_PATH}
        next_project = projects.save_settings(project.descriptorPath, project.descriptor,
                                              {**project.descriptor, "microfabrication": micro})
        return coupon_state(next_project, projects)


def preview_coupon(project: ProjectInfo, projects: ProjectService, spec: dict) -> dict:
    """Generated geometry (flattened polygons in µm), labels, the measurement map and the
    profile's width/gap rules checked on the whole array, including between devices."""
    process = _process(project, projects)
    spec = mapped(spec, process["profile"])
    layout, review = build_coupon(spec)
    top = layout.top_cell()
    region = db.Region(top.begin_shapes_rec(layout.layer(spec["layer"], spec["datatype"])))
    region.merge()
    box = region.bbox()
    mask = next(item for item in process["profile"]["masks"]
                if item["id"] == spec["devices"][0]["device"]["maskId"])
    return {"polygons": [[[point.x * DBU, point.y * DBU] for point in polygon.each_point_hull()]
                         for polygon in region.each()],
            "bounds": [box.left * DBU, box.bottom * DBU, box.right * DBU, box.top * DBU],
            "devices": review["devices"], "pitchUm": review["pitchUm"],
            "checks": rule_checks(process["profile"], region), "mask": mask,
            "layer": spec["layer"], "datatype": spec["datatype"],
            "profileSha256": process["sha256"], "limitations": review["limitations"],
            "fabricationApproved": False, "tool": review["tool"], "dbuUm": DBU}


def export_coupon_run(project: ProjectInfo, projects: ProjectService, expected_profile: str,
                      expected_coupon: str) -> dict:
    """A new recorded run with the coupon GDS, review JSON, measurement CSV and hashes."""
    with LOCK:
        process = _process(project, projects)
        state = coupon_state(project, projects)
        if not state["configured"] or process["sha256"] != expected_profile or (
                state["sha256"] != expected_coupon):
            raise ProjectError("Save and reload the current profile and coupon before exporting")
        spec = mapped(state["coupon"], process["profile"])
        if spec != state["coupon"]:
            raise ProjectError("The process profile's mask layer changed since the coupon was "
                               "saved; save the coupon again")
        result = preview_coupon(project, projects, spec)
        fingerprints_now = projects.input_fingerprint(project)
        if fingerprints_now.get(process["path"]) != process["sha256"] or (
                fingerprints_now.get(state["path"]) != state["sha256"]):
            raise ProjectError("Input files changed while preparing export. Reload and try again.")
        run_id = f"microcoupon-{uuid.uuid4().hex[:12]}"
        relative = f".wafersmith/runs/{run_id}"
        directory = projects._inside_root(project.root, relative)  # noqa: SLF001
        checks = {"schemaVersion": 1, "fabricationApproved": False,
                  "profileSha256": process["sha256"], "couponSha256": state["sha256"],
                  "checks": result["checks"], "scope": "Width/gap rules of the process profile "
                  "on the merged array; assumed rules need lab review, unknown rules are not run."}
        # One complete package: the profile snapshot is embedded in review.json and the geometry
        # checks are written with the other files, so sha256.json covers them too.
        export_coupon(spec, directory, profile=process["profile"],  # refuses an existing directory
                      profile_sha256=process["sha256"], coupon_sha256=state["sha256"],
                      checks=checks)
        media = {".gds": "application/octet-stream", ".csv": "text/csv"}
        names = ["coupon.gds", "measurements.csv", "review.json", "geometry-checks.json",
                 "sha256.json"]
        artifacts = [{"name": name, "path": f"{relative}/{name}",
                      "mediaType": media.get(name[name.rfind("."):], "application/json")}
                     for name in names]
        now = datetime.now(UTC).isoformat()
        failed = [check["label"] for check in result["checks"] if check["status"] == "failed"]
        job = {"id": run_id, "kind": "microfabrication", "status": "succeeded",
               "projectRoot": project.root, "projectName": project.descriptor["name"],
               "createdAt": now, "completedAt": now, "artifacts": artifacts,
               "toolVersions": {"klayout": db.__version__}, "inputFingerprint": fingerprints_now,
               "logs": [f"Coupon review package: {len(result['devices'])} devices, mask layer "
                        f"{spec['layer']}/{spec['datatype']}, labels on "
                        f"{spec['labelLayer']}/{spec['labelDatatype']} (annotation text)."]
               + [f"Geometry check failed: {label}" for label in failed],
               "settingsDigest": settings_digest(project.descriptor, "microfabrication"),
               "stage": "coupon_export", "progress": 1, "fabricationApproved": False}
        job["runName"] = export_run_name(job)
        projects.write_file(project.root, f"{relative}/job.json", json.dumps(job, indent=2) + "\n")
        RECORDS[run_id] = Job.model_validate(job)
        return {"id": run_id, "artifacts": artifacts, "fabricationApproved": False,
                "geometry": result}
