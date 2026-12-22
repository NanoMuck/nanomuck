"""A file of this PC comes into the project as it is: "Add files" for what is no text.

``PUT /api/v1/projects/upload?descriptorPath=&path=&replace=`` with the bytes as the body answers
201 and ``{path}``. The path is checked like every other change in the Explorer, only the endings
below come in (no programs, no archives), and a file that exists stays unless ``replace`` says so.
The bytes go into a hidden file first, which gets its name when all of them are there.

The body must be ``application/octet-stream``: a page of another origin cannot send that without
asking first, and trust.py refuses it then. Nothing of the file is read or started here.
"""

from __future__ import annotations

import asyncio
import os
import tempfile
from collections.abc import AsyncIterator
from pathlib import Path, PurePosixPath

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import JSONResponse, Response
from starlette.requests import ClientDisconnect

from nanomuckd.design_suite import safe_bundle_path
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.projects.parent_folder import not_usable
from nanomuckd.workspace_ops import WorkspaceOps

# app/src/ide/addFiles.ts has the same list.
ENDINGS = frozenset({
    ".gds", ".gds2", ".oas", ".lef", ".lib", ".def", ".png", ".jpg", ".jpeg", ".gif", ".webp",
    ".bmp", ".pdf", ".csv", ".vcd", ".hex", ".mem", ".bin"})
MOST_BYTES = 256 * 2**20
AT_ONCE = 2**20
TOO_LARGE = (f"This file is larger than {MOST_BYTES // 2**20} MB. Copy it into the project folder "
             "with Windows Explorer.")


def place(projects: ProjectService, descriptor_path: str, path: str) -> Path:
    """Where the file goes, or the reason why it cannot go there."""
    project, name = projects.open(descriptor_path), path.replace("\\", "/")
    try:
        safe_bundle_path(name)
    except ProjectError as error:
        raise ProjectError(f"The project cannot have a file {name}. "
                           "Choose another name.") from error
    if PurePosixPath(name).suffix.lower() not in ENDINGS:
        raise HTTPException(415, f"{name} cannot be added here. Copy it into the project folder "
                                 "with Windows Explorer.")
    return WorkspaceOps(projects)._target(  # noqa: SLF001
        project.root, name, project.descriptorPath)


def refuse_taken(target: Path, replace: bool) -> None:
    if target.is_dir():
        raise HTTPException(409, f"There is a folder with the name {target.name}.")
    if target.exists() and not replace:
        raise HTTPException(409, f"The project has a file {target.name} already.")


def begin(target: Path) -> Path:
    """An empty hidden file on the disk of the target. The folder of the target need not exist."""
    folder = next(folder for folder in target.parents if folder.is_dir())
    handle, name = tempfile.mkstemp(prefix=".adding.", dir=folder)
    os.close(handle)
    return Path(name)


async def receive(chunks: AsyncIterator[bytes], part: Path) -> None:
    size, waiting = 0, bytearray()
    with part.open("wb") as file:
        async for chunk in chunks:
            size += len(chunk)  # counted: the header can say anything
            if size > MOST_BYTES:
                raise HTTPException(413, TOO_LARGE)
            waiting += chunk
            if len(waiting) >= AT_ONCE:
                await asyncio.to_thread(file.write, bytes(waiting))
                waiting.clear()
        file.write(waiting)
        file.flush()
        await asyncio.to_thread(os.fsync, file.fileno())


def finish(projects: ProjectService, part: Path, target: Path, replace: bool) -> None:
    with projects._settings_lock:  # noqa: SLF001
        refuse_taken(target, replace)  # somebody can have made it since the first look
        target.parent.mkdir(parents=True, exist_ok=True)
        projects._into_place(part, target)  # noqa: SLF001


def build_router(projects: ProjectService) -> APIRouter:
    router = APIRouter()

    @router.put("/api/v1/projects/upload", status_code=201)
    async def upload(request: Request, descriptorPath: str = Query(),
                     path: str = Query(min_length=1, max_length=1024),
                     replace: bool = False) -> Response:
        chunks, part, target = request.stream(), None, None
        try:
            if request.headers.get("content-type", "").lower() != "application/octet-stream":
                raise HTTPException(415, "Send the file as application/octet-stream.")
            target = await asyncio.to_thread(place, projects, descriptorPath, path)
            await asyncio.to_thread(refuse_taken, target, replace)
            part = await asyncio.to_thread(begin, target)
            await receive(chunks, part)
            await asyncio.to_thread(finish, projects, part, target, replace)
        except ClientDisconnect:
            return Response(status_code=400)  # nobody is there to read it
        except (HTTPException, ProjectError, OSError) as error:
            async for _ in chunks:  # a window that is still sending would not see the answer
                pass
            if isinstance(error, HTTPException):
                raise
            if target and isinstance(error, OSError):
                error = not_usable(target.parent, error)
            raise HTTPException(400, str(error)) from error
        finally:
            if part:
                part.unlink(missing_ok=True)
        return JSONResponse({"path": path.replace("\\", "/")}, status_code=201)

    return router
