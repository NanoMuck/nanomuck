"""HTTP routes of the MNT workbench (micro- and nanotechnology, docs/mnt/README.md).

Included by app.py next to the microfabrication data router, before the static mount::

    from nanomuckd.mnt.api import build_router as build_mnt_router
    app.include_router(build_mnt_router(projects))

Errors are HTTP 400 with a plain ``detail``; a calculation with missing inputs also lists them in
``missing`` (keys) and ``missingLabels``. Every answer says ``fabricationApproved: false``.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import HTMLResponse, JSONResponse
from pydantic import BaseModel, Field

from nanomuckd.mnt import masks, materials, process, registry, runcards, showcase, step_kinds
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService

PREFIX = "/api/v1/mnt"


class CalculateRequest(BaseModel):
    values: dict[str, Any] = Field(default_factory=dict)


class AdoptRequest(BaseModel):
    descriptorPath: str
    profileMaterial: str
    libraryMaterial: str
    property: str
    expectedSha256: str
    revision: str | None = Field(default=None, max_length=64)


class ProcessInitRequest(BaseModel):
    descriptorPath: str
    template: str | None = None


class ProcessSaveRequest(BaseModel):
    descriptorPath: str
    process: dict
    expectedSha256: str


class SimulateRequest(BaseModel):
    descriptorPath: str | None = None
    process: dict | None = None
    template: str | None = None


class MasksSaveRequest(BaseModel):
    descriptorPath: str
    maskset: dict
    expectedSha256: str | None = None


class MasksPreviewRequest(BaseModel):
    maskset: dict


class MasksExportRequest(BaseModel):
    descriptorPath: str
    expectedSha256: str


class MasksImportRequest(BaseModel):
    descriptorPath: str
    path: str
    layerMap: dict[str, str]


class LabSaveRequest(BaseModel):
    descriptorPath: str
    lab: dict
    expectedSha256: str | None = None


class RunCreateRequest(BaseModel):
    descriptorPath: str
    title: str = ""
    samples: list[str] = Field(default_factory=list)


class RunRowRequest(BaseModel):
    descriptorPath: str
    number: int
    changes: dict[str, Any]
    expectedSha256: str


class RunTitleRequest(BaseModel):
    descriptorPath: str
    title: str
    expectedSha256: str


class RunTrashRequest(BaseModel):
    descriptorPath: str


def bad_request(error: Exception) -> HTTPException:
    return HTTPException(status_code=400, detail=str(error))


def build_router(
    projects: ProjectService, guard: Callable[[Request], None] | None = None
) -> APIRouter:
    """``guard`` (for example the app's ``trusted_suite_request``) is called for every request that
    can write: POST, PUT and DELETE. Reads and the pure calculator/preview computations go through
    it too when they use POST, which keeps the rule simple: only the IDE may send a body."""

    def check_origin(request: Request) -> None:
        if guard is not None and request.method not in ("GET", "HEAD", "OPTIONS"):
            guard(request)

    router = APIRouter(dependencies=[Depends(check_origin)])

    def open_project(descriptor_path: str) -> ProjectInfo:
        try:
            return projects.open(descriptor_path)
        except (ProjectError, OSError) as error:
            raise bad_request(error) from error

    def guarded(action):
        try:
            return action()
        except registry.MissingInputs as error:
            return JSONResponse(
                status_code=400,
                content={
                    "detail": str(error),
                    "missing": error.missing,
                    "missingLabels": error.labels,
                },
            )
        except (ProjectError, registry.CalculatorError, OSError, ValueError) as error:
            raise bad_request(error) from error
        # RuntimeError: KLayout refused the geometry. The others: a body of a shape that no check
        # foresaw (for example a text where an object belongs). Both are the request's fault, not a
        # crash of the service; the type is named because the text alone can be as short as a key.
        except (KeyError, TypeError, AttributeError, ArithmeticError, RuntimeError) as error:
            raise HTTPException(
                status_code=400,
                detail=f"This input cannot be used ({type(error).__name__}: {error}). Check that "
                "every field has the kind of value the documentation shows.",
            ) from error

    # Calculators -----------------------------------------------------------------------------
    @router.get(f"{PREFIX}/calculators")
    def calculators() -> dict:
        return registry.catalogue()

    @router.post(f"{PREFIX}/calculators/{{calculator_id}}", response_model=None)
    def calculate(calculator_id: str, request: CalculateRequest):
        return guarded(lambda: registry.run(calculator_id, request.values))

    @router.get(f"{PREFIX}/calculators/{{calculator_id}}/examples")
    def calculator_examples(calculator_id: str) -> Any:
        return guarded(lambda: {"results": registry.check_examples(calculator_id)})

    # Materials --------------------------------------------------------------------------------
    @router.get(f"{PREFIX}/materials")
    def material_library() -> dict:
        return materials.listing()

    @router.post(f"{PREFIX}/materials/adopt")
    def adopt_material(request: AdoptRequest) -> Any:
        project = open_project(request.descriptorPath)
        return guarded(
            lambda: materials.adopt(
                project,
                projects,
                profile_material=request.profileMaterial,
                library_material=request.libraryMaterial,
                property_name=request.property,
                expected_sha256=request.expectedSha256,
                revision=request.revision,
            )
        )

    # Showcase ---------------------------------------------------------------------------------
    @router.get(f"{PREFIX}/showcase")
    def showcase_list() -> dict:
        return guarded(
            lambda: {"projects": showcase.projects_with_titles(), "fabricationApproved": False}
        )

    # Process ----------------------------------------------------------------------------------
    @router.get(f"{PREFIX}/process")
    def process_state(descriptorPath: str = Query()) -> Any:
        project = open_project(descriptorPath)
        return guarded(lambda: process.inspect(project, projects))

    @router.post(f"{PREFIX}/process")
    def process_init(request: ProcessInitRequest) -> Any:
        project = open_project(request.descriptorPath)
        return guarded(lambda: process.initialize(project, projects, request.template))

    @router.put(f"{PREFIX}/process")
    def process_save(request: ProcessSaveRequest) -> Any:
        project = open_project(request.descriptorPath)
        return guarded(
            lambda: process.save(project, projects, request.process, request.expectedSha256)
        )

    @router.get(f"{PREFIX}/process/kinds")
    def process_step_kinds() -> dict:
        return step_kinds.describe()

    @router.post(f"{PREFIX}/process/simulate")
    def process_simulate(request: SimulateRequest) -> Any:
        def run() -> dict:
            if request.process is not None:
                return process.simulate(request.process)
            if request.template is not None:
                return process.simulate(showcase.process_template(request.template))
            if request.descriptorPath is None:
                raise ProjectError("Give a process, a template or a project")
            state = process.inspect(open_project(request.descriptorPath), projects)
            if not state["configured"]:
                raise ProjectError("The project has no process yet")
            return process.simulate(state["process"])

        return guarded(run)

    # Masks ------------------------------------------------------------------------------------
    @router.get(f"{PREFIX}/masks/library")
    def mask_library() -> dict:
        return masks.library()

    @router.get(f"{PREFIX}/masks")
    def masks_state(descriptorPath: str = Query()) -> Any:
        project = open_project(descriptorPath)
        return guarded(lambda: masks.inspect(project, projects))

    @router.put(f"{PREFIX}/masks")
    def masks_save(request: MasksSaveRequest) -> Any:
        project = open_project(request.descriptorPath)
        return guarded(
            lambda: masks.save(project, projects, request.maskset, request.expectedSha256)
        )

    @router.post(f"{PREFIX}/masks/preview")
    def masks_preview(request: MasksPreviewRequest) -> Any:
        return guarded(lambda: masks.preview(request.maskset))

    @router.post(f"{PREFIX}/masks/export")
    def masks_export(request: MasksExportRequest) -> Any:
        project = open_project(request.descriptorPath)

        def run() -> dict:
            current = process.inspect(project, projects)
            return masks.export(
                project,
                projects,
                request.expectedSha256,
                current.get("digest") if current["configured"] else None,
            )

        return guarded(run)

    @router.post(f"{PREFIX}/masks/import")
    def masks_import(request: MasksImportRequest) -> Any:
        project = open_project(request.descriptorPath)

        def run() -> dict:
            state = masks.inspect(project, projects)
            return masks.import_layout(
                project, projects, request.path, request.layerMap, state["maskset"]
            )

        return guarded(run)

    # Lab profile and run cards ------------------------------------------------------------------
    @router.get(f"{PREFIX}/lab")
    def lab_state(descriptorPath: str = Query()) -> Any:
        project = open_project(descriptorPath)
        return guarded(lambda: runcards.lab_state(project, projects))

    @router.put(f"{PREFIX}/lab")
    def lab_save(request: LabSaveRequest) -> Any:
        project = open_project(request.descriptorPath)
        return guarded(
            lambda: runcards.save_lab(project, projects, request.lab, request.expectedSha256)
        )

    @router.get(f"{PREFIX}/runs")
    def runs_list(descriptorPath: str = Query()) -> Any:
        project = open_project(descriptorPath)
        return guarded(lambda: runcards.listing(project, projects))

    @router.post(f"{PREFIX}/runs")
    def runs_create(request: RunCreateRequest) -> Any:
        project = open_project(request.descriptorPath)
        return guarded(lambda: runcards.create(project, projects, request.title, request.samples))

    @router.get(f"{PREFIX}/runs/{{run_id}}")
    def runs_get(run_id: str, descriptorPath: str = Query()) -> Any:
        project = open_project(descriptorPath)
        return guarded(lambda: runcards.get(project, projects, run_id))

    @router.put(f"{PREFIX}/runs/{{run_id}}/row")
    def runs_row(run_id: str, request: RunRowRequest) -> Any:
        project = open_project(request.descriptorPath)
        return guarded(
            lambda: runcards.update_row(
                project, projects, run_id, request.number, request.changes, request.expectedSha256
            )
        )

    @router.put(f"{PREFIX}/runs/{{run_id}}/title")
    def runs_title(run_id: str, request: RunTitleRequest) -> Any:
        project = open_project(request.descriptorPath)
        return guarded(
            lambda: runcards.rename(
                project, projects, run_id, request.title, request.expectedSha256
            )
        )

    # POST, not DELETE: the page of the desktop window may only send GET, POST and PUT (app.py)
    @router.post(f"{PREFIX}/runs/{{run_id}}/trash")
    def runs_trash(run_id: str, request: RunTrashRequest) -> Any:
        project = open_project(request.descriptorPath)
        return guarded(lambda: runcards.remove(project, projects, run_id))

    @router.get(f"{PREFIX}/runs/{{run_id}}/print", response_class=HTMLResponse)
    def runs_print(run_id: str, descriptorPath: str = Query()) -> HTMLResponse:
        project = open_project(descriptorPath)

        def page() -> HTMLResponse:
            state = runcards.get(project, projects, run_id)
            return HTMLResponse(runcards.render_html(state["card"], state["outOfDate"]))

        return guarded(page)

    return router
