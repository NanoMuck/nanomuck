"""The picture that Xschem makes of a sheet of the project.

Xschem runs Tcl code that the project controls. The route in app.py asks for the person's go-ahead
and for a trusted project first; nothing here is called before that."""

from __future__ import annotations

import asyncio
from pathlib import Path

from nanomuckd.models import ToolLaunchRequest
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime import Runtime
from nanomuckd.tool_ready import why_not
from nanomuckd.tools import node_files


class SheetNotDrawn(Exception):
    """Xschem cannot be used now, or it made no picture."""


def picture_path(sheet: str) -> str:
    """Where the picture of a sheet lies: the folders are those of the sheet, so that two sheets
    of one name do not share a picture."""
    return f".wafersmith/previews/{sheet.removesuffix(Path(sheet).suffix)}.svg"


async def render(runtime: Runtime, projects: ProjectService, root: str, path: str) -> Path:
    """Draw a sheet with the symbols of the project's process, as native Xschem opens it."""
    source = projects._inside_root(root, path)  # noqa: SLF001
    if source.suffix.lower() != ".sch" or not source.is_file():
        raise ProjectError("Select a project-contained Xschem .sch file")
    if (answer := await runtime.tool_answer("xschem")).state != "ready":
        raise SheetNotDrawn(why_not(runtime, "xschem", answer))
    folder = Path(root).expanduser().resolve(strict=True)
    sheet = source.relative_to(folder).as_posix()
    start = await node_files(ToolLaunchRequest(tool="xschem", projectRoot=root, path=sheet),
                             folder, sheet, projects, runtime)
    picture = projects._inside_root(root, picture_path(sheet))  # noqa: SLF001
    picture.parent.mkdir(parents=True, exist_ok=True)
    picture.unlink(missing_ok=True)  # never answer with a picture this run did not write
    kit = ["env", f"PDK_ROOT={start.root}", f"PDK={start.pdk}"] if start.files else []
    command = [*kit, "xschem", *(["--rcfile", start.files[0]] if start.files else []),
               "-x", "-q", "--svg", "--plotfile", picture_path(sheet), sheet]

    async def discard_output(_: str) -> None:
        return None

    result = await runtime.run(command, folder, discard_output, asyncio.Event())
    if result.returncode != 0 or not picture.is_file():
        raise SheetNotDrawn("Xschem could not render this schematic")
    return picture
