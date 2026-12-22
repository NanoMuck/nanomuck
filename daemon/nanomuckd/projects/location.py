"""Where a file of a project lies on this PC: the desktop part asks before it marks one in the
Explorer, so it never uses a path that the page wrote.

``GET /api/v1/projects/location?root=&path=`` answers ``{path, found}``. The folder must hold a
NanoMuck project and the path must stay in it, links followed. Nothing is started or written.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Query

from nanomuckd.project_trust import project_folder
from nanomuckd.projects.service import ProjectError, ProjectService


def build_location_router(projects: ProjectService) -> APIRouter:
    router = APIRouter()

    @router.get("/api/v1/projects/location")
    def project_location(root: str = Query(min_length=1, max_length=1024),
                         path: str = Query("", max_length=1024)) -> dict[str, Any]:
        try:
            folder = project_folder(root)
            place = projects._inside_root(str(folder), path) if path else folder
        except FileNotFoundError:
            return {"path": None, "found": False}
        except (ProjectError, OSError) as error:
            raise HTTPException(status_code=400, detail=str(error)) from error
        return {"path": str(place), "found": place.exists()}

    return router
