"""The two routes behind "Run code from this project?" (project_trust.py has the rule).

* ``GET  /api/v1/projects/trust?descriptorPath=`` (or ``root=``): ``{trusted, how, at}``; ``how`` is
  ``created`` (made here from a template) or ``asked`` (the person said yes).
* ``POST /api/v1/projects/trust {descriptorPath}`` (or ``{root}``): records the person's yes. Only
  the IDE may send it, and only as application/json.

No route lists or removes records: docs/user-guide/WORKSPACE.md names the folder to delete.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict

from nanomuckd import project_trust
from nanomuckd.projects import ProjectError, ProjectService


class TrustRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    descriptorPath: str | None = None
    root: str | None = None


def build_router(projects: ProjectService, *,
                 origin_allowed: Callable[[str | None, str | None], bool]) -> APIRouter:
    router = APIRouter()

    def folder_of(descriptor_path: str | None, root: str | None) -> str:
        try:
            if descriptor_path:
                return projects.open(descriptor_path).root
            if root:
                return str(project_trust.project_folder(root))
        except (ProjectError, OSError) as error:
            raise HTTPException(status_code=400, detail=str(error)) from error
        raise HTTPException(status_code=400, detail="Name the project: descriptorPath or root")

    def answer(root: str) -> dict[str, Any]:
        record = project_trust.trust_of(root) or {}
        return {"trusted": bool(record), "how": record.get("how"), "at": record.get("at")}

    @router.get("/api/v1/projects/trust")
    def project_trust_state(descriptorPath: str | None = Query(None),
                            root: str | None = Query(None)) -> dict[str, Any]:
        return answer(folder_of(descriptorPath, root))

    @router.post("/api/v1/projects/trust")
    def trust_project(request: TrustRequest, http: Request) -> dict[str, Any]:
        if not origin_allowed(http.headers.get("origin"), http.headers.get("host")):
            raise HTTPException(status_code=403, detail="Use this action from the NanoMuck IDE")
        if not http.headers.get("content-type", "").startswith("application/json"):
            raise HTTPException(status_code=415, detail="Expected application/json")
        root = folder_of(request.descriptorPath, request.root)
        try:
            project_trust.record_trust(root, "asked")
        except OSError as error:
            raise HTTPException(status_code=500, detail=(
                f"Nothing was started: your answer could not be saved ({error}).")) from error
        return answer(root)

    return router
