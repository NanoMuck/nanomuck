"""The folder NanoMuck suggests for a person's projects.

``GET /api/v1/projects/default-folder`` answers the path and whether the folder exists. Reading it
creates nothing: creating or importing a project may make exactly this one folder when it is
missing (the create card and the import dialog both start from it).

``POST /api/v1/projects/folder`` makes one folder a person was asked about: the parent folder they
typed for a new project when only that folder itself is missing. It makes nothing above it.
"""

from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

FOLDER_NAME = "NanoMuck"


class DefaultFolder(BaseModel):
    path: str
    exists: bool


class FolderRequest(BaseModel):
    path: str


def default_projects_folder() -> Path:
    """``NanoMuck`` in the person's home folder, absolute, whether or not it exists."""
    return Path.home().absolute() / FOLDER_NAME


router = APIRouter()


@router.get("/api/v1/projects/default-folder", response_model=DefaultFolder)
def default_folder() -> DefaultFolder:
    folder = default_projects_folder()
    return DefaultFolder(path=str(folder), exists=folder.is_dir())


@router.post("/api/v1/projects/folder", response_model=DefaultFolder, status_code=201)
def make_folder(request: FolderRequest) -> DefaultFolder:
    from nanomuckd.projects import (  # imports this module
        MissingFolderError,
        ProjectError,
        not_usable,
        parent_folder,
    )
    try:
        folder = parent_folder(request.path)
    except MissingFolderError as missing:
        folder = missing.folder
        if not missing.can_create:
            raise HTTPException(400, f"The folder {folder.parent} does not exist either. "
                                "Choose a folder that is there.") from missing
        try:
            folder.mkdir(exist_ok=True)
        except OSError as error:
            raise HTTPException(400, str(not_usable(folder.parent, error))) from error
    except ProjectError as error:
        raise HTTPException(400, str(error)) from error
    return DefaultFolder(path=str(folder), exists=True)
