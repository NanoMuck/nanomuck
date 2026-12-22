"""HTTP routes of the measurement import, comparison and material property catalogue.

An APIRouter the daemon app includes; this module does not edit ``app.py``::

    from nanomuckd.microfab_data_api import build_router as build_microfab_data_router
    app.include_router(build_microfab_data_router(projects))

Register it near the other routers at the top of app.py (next to the inference router), NOT
after the catch-all ``app.mount("/", StaticFiles(...))`` at the end: a route added after that
mount is shadowed by it and answers 404. Packaging: ``schemas/measurement-dataset.schema.json``
must be bundled like ``process-profile.schema.json`` (pyproject.toml force-include and the
``--add-data`` lines of scripts/build-windows.ps1), or an import in an installed build says the
schema is missing from the installation.

All ``descriptorPath`` values are the project file. Errors are HTTP 400 with a plain
``detail`` string (what happened, why, what to try); a rejected CSV also carries ``problems``,
one entry per problem with its line, column and a code. Routes (see docs/MICROFABRICATION.md):

* ``GET  /api/v1/microfabrication/properties/catalogue``: the material property vocabulary.
* ``POST /api/v1/microfabrication/measurements/validate``: dry run of an import, nothing written.
* ``POST /api/v1/microfabrication/measurements/import``: create an immutable dataset.
* ``GET  /api/v1/microfabrication/measurements``: the project's datasets.
* ``GET  /api/v1/microfabrication/measurements/{id}``: one dataset (rows paged), integrity, fits.
* ``GET  /api/v1/microfabrication/measurements/{id}/raw``: the raw CSV, byte for byte.
* ``POST /api/v1/microfabrication/measurements/compare``: residuals, fit record, outlier flags.
* ``POST /api/v1/microfabrication/measurements/adopt-fit``: record the fit as an assumed fact.
"""
from __future__ import annotations

import hashlib

from fastapi import APIRouter, HTTPException, Query, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from nanomuckd import microfabrication_measurements as measurements
from nanomuckd.microfabrication import PROPERTY_NAMES, STATUSES, property_catalogue
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService

PREFIX = "/api/v1/microfabrication"


class MeasurementImportRequest(BaseModel):
    """Exactly one of ``csvPath`` (a file inside the project) and ``csvText`` (the CSV text)."""

    descriptorPath: str
    csvPath: str | None = None
    csvText: str | None = Field(default=None, max_length=measurements.MAX_BYTES)
    # Display name only (kept in the dataset); never used as a path.
    filename: str | None = Field(default=None, max_length=256)


class MeasurementCompareRequest(BaseModel):
    descriptorPath: str
    datasetId: str
    # The material whose recorded sheet resistance is the estimate when the coupon's devices
    # record none; needed only when several materials record one.
    materialId: str | None = None
    # At most this many entries of ``rows`` (and ``fit.points``) in the answer; the per-device
    # summary and the fit are always computed from every row.
    rowLimit: int = Field(default=5000, ge=1, le=100000)


class AdoptFitRequest(BaseModel):
    descriptorPath: str
    datasetId: str
    fitId: str
    # The process profile's SHA-256 as last read (the same protection as saving the profile).
    expectedSha256: str
    materialId: str | None = None
    revision: str | None = Field(default=None, max_length=64)


def bad_request(error: Exception) -> HTTPException:
    return HTTPException(status_code=400, detail=str(error))


def build_router(projects: ProjectService) -> APIRouter:
    router = APIRouter()

    def open_project(descriptor_path: str) -> ProjectInfo:
        try:
            return projects.open(descriptor_path)
        except (ProjectError, OSError) as error:
            raise bad_request(error) from error

    def raw_bytes(project: ProjectInfo, request: MeasurementImportRequest) -> tuple[bytes, str]:
        if (request.csvPath is None) == (request.csvText is None):
            raise bad_request(ProjectError(
                "Give exactly one of csvPath (a CSV file inside the project) or csvText (the "
                "CSV pasted as text)."))
        if request.csvText is not None:
            return request.csvText.encode("utf-8"), request.filename or "pasted.csv"
        path = request.csvPath or ""
        return (measurements.read_project_file(project, projects, path),
                request.filename or path)

    @router.get(f"{PREFIX}/properties/catalogue")
    def properties_catalogue() -> dict:
        """The material property names, plain-language descriptions and allowed units."""
        return {"properties": property_catalogue(), "names": list(PROPERTY_NAMES),
                "statuses": list(STATUSES), "fabricationApproved": False}

    @router.post(f"{PREFIX}/measurements/validate")
    def validate_measurements(request: MeasurementImportRequest) -> dict:
        """Dry run: every problem of the CSV with its line, or its summary. Writes nothing."""
        project = open_project(request.descriptorPath)
        try:
            raw, _ = raw_bytes(project, request)
            return measurements.validate_import(project, projects, raw)
        except (ProjectError, OSError) as error:
            raise bad_request(error) from error

    @router.post(f"{PREFIX}/measurements/import", response_model=None)
    def import_measurements(request: MeasurementImportRequest) -> Response | dict:
        """Create an immutable dataset from the CSV; refused, with every problem listed, when
        any part of the file is not acceptable. The same raw file again is a new dataset that
        reports ``duplicateOf``."""
        project = open_project(request.descriptorPath)
        try:
            raw, name = raw_bytes(project, request)
            return measurements.import_dataset(project, projects, raw, name)
        except measurements.ImportRejected as error:
            return JSONResponse(status_code=400, content={
                "detail": str(error), "problems": error.problems,
                "problemCount": error.total, "rowsChecked": error.checked_rows})
        except (ProjectError, OSError) as error:
            raise bad_request(error) from error

    @router.get(f"{PREFIX}/measurements")
    def list_measurements(descriptorPath: str = Query()) -> dict:
        project = open_project(descriptorPath)
        try:
            return measurements.list_datasets(project, projects)
        except (ProjectError, OSError) as error:
            raise bad_request(error) from error

    @router.get(f"{PREFIX}/measurements/{{dataset_id}}")
    def get_measurement(dataset_id: str, descriptorPath: str = Query(),
                        offset: int = Query(default=0, ge=0),
                        limit: int = Query(default=5000, ge=1, le=20000)) -> dict:
        project = open_project(descriptorPath)
        try:
            return measurements.get_dataset(project, projects, dataset_id, offset=offset,
                                            limit=limit)
        except (ProjectError, OSError) as error:
            raise bad_request(error) from error

    @router.get(f"{PREFIX}/measurements/{{dataset_id}}/raw")
    def get_measurement_raw(dataset_id: str, descriptorPath: str = Query()) -> Response:
        """The raw file exactly as imported. ``X-Content-SHA256`` is the SHA-256 of the bytes
        sent; ``X-Dataset-Integrity`` says whether the dataset still matches its record."""
        project = open_project(descriptorPath)
        try:
            data, integrity = measurements.get_raw(project, projects, dataset_id)
        except (ProjectError, OSError) as error:
            raise bad_request(error) from error
        return Response(content=data, media_type="text/csv; charset=utf-8", headers={
            "X-Content-SHA256": hashlib.sha256(data).hexdigest(),
            "X-Dataset-Integrity": "ok" if integrity["ok"] else "failed"})

    @router.post(f"{PREFIX}/measurements/compare")
    def compare_measurements(request: MeasurementCompareRequest) -> dict:
        """Residuals against the coupon's estimates, the sheet-resistance fit (saved as a fit
        record beside the dataset) and outlier flags. Reads the dataset, never changes it."""
        project = open_project(request.descriptorPath)
        try:
            return measurements.compare(project, projects, request.datasetId,
                                        material_id=request.materialId,
                                        row_limit=request.rowLimit)
        except (ProjectError, OSError) as error:
            raise bad_request(error) from error

    @router.post(f"{PREFIX}/measurements/adopt-fit")
    def adopt_fit(request: AdoptFitRequest) -> dict:
        """Record a fit as an ASSUMED sheet-resistance fact (source ``fit from dataset <id>``)
        of one material in the process profile. Returns the saved profile state plus
        ``adopted``; a stale ``expectedSha256`` or a confirmed existing value is refused."""
        project = open_project(request.descriptorPath)
        try:
            return measurements.adopt_fit(
                project, projects, request.datasetId, request.fitId, request.expectedSha256,
                material_id=request.materialId, revision=request.revision)
        except (ProjectError, OSError) as error:
            raise bad_request(error) from error

    return router
