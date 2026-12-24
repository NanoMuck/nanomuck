"""What an exported repository must carry so that GitHub builds the tile that was built here.

The official flow reads ``src/config.json``, adds what ``tt_tool.py --create-user-config``
sets for the process, and finds every design file in ``src/``. The local build can use more
than that: settings of the project, defines, a constraints file, headers and memory images.
Each of them is carried over from the accepted build's own configuration, or the export is
refused with the reason. Nothing is dropped silently.
"""

from __future__ import annotations

import json
import posixpath
import re
import shlex
from collections.abc import Collection
from pathlib import Path
from typing import Any

from nanomuckd.hdl import dependencies, posix_path
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectService
from nanomuckd.targets import tinytapeout as tt

# The build command and NanoMuck's own additions: no setting of the project.
LOCAL_ONLY = {"PDK", "STD_CELL_LIBRARY", "VERILOG_INCLUDE_DIRS", "STA_THREADS",
              # Extra checks here; the official precheck runs DRC on GitHub.
              "RUN_KLAYOUT_XOR", "RUN_KLAYOUT_DRC", "KLAYOUT_DRC_RUNSET", "KLAYOUT_DRC_DEFINES",
              "KLAYOUT_DRC_OPTIONS", "KLAYOUT_ANTENNA_OPTIONS", "KLAYOUT_DENSITY_OPTIONS"}
RESERVED = {"config.json", "user_config.json", "config_merged.json"}
HDL_SUFFIXES = {".v", ".sv", ".vh", ".svh"}
INCLUDE_LINE = re.compile(r"^COMPILE_ARGS\s*\+=\s*-I\$\(SRC_DIR\)$", re.M)


class CarryError(ValueError):
    pass


class SourceFolder:
    """``src/`` of the export: name there -> project file. ``reserved``: names that the flow
    writes there itself."""

    def __init__(self, sources: list[str], reserved: Collection[str] = RESERVED) -> None:
        self.reserved = reserved
        self.files: dict[str, str] = {Path(path).name: path for path in sources}

    def place(self, name: str, path: str) -> str:
        name = posixpath.normpath(name)
        if name.startswith(("../", "/")) or name == ".." or ":" in name:
            raise CarryError(f"{path} is read from outside the source folder; Tiny Tapeout's "
                             "src/ cannot hold it there. Move it beside the sources")
        if name in self.reserved:
            raise CarryError(f"{path} would overwrite Tiny Tapeout's src/{name}; rename it")
        if self.files.setdefault(name, path) != path:
            raise CarryError(f"{path} and {self.files[name]} would both be src/{name}; "
                             "rename one of them")
        return name


def place_dependencies(project: ProjectInfo, projects: ProjectService,
                       folder: SourceFolder, left_out: list[str] | None = None) -> bool:
    """Put every file the sources read at the place where they look for it. Returns whether
    there is any.

    ``left_out`` gets the listed files that no source names and that are not there or have no place.
    Without it such a file stops the caller: an export drops nothing."""
    design = project.descriptor["design"]
    sources, listed, folders = (  # each name in the one spelling in which they are compared
        [*map(posix_path, design.get(key, []))] for key in ("sources", "dependencies",
                                                            "includeDirs"))
    extra = {*map(posix_path, dependencies(project, projects, design["sources"])[0])} - {*sources}
    reached: set[str] = set()
    seen: set[str] = set()
    pending = [(path, "") for path in sources]
    while pending:
        path, place = pending.pop()
        if path in seen or Path(path).suffix.lower() not in HDL_SUFFIXES:
            continue
        seen.add(path)
        text = projects._inside_root(project.root, path).read_text(  # noqa: SLF001
            encoding="utf-8", errors="replace")
        text = re.sub(r"/\*.*?\*/|//[^\n]*", "", text, flags=re.S)
        for name in re.findall(r'"([^"\n]+)"', text):
            for base in (posixpath.dirname(path), *folders, ""):
                found = posixpath.normpath(posixpath.join(base, name))
                if found in extra:
                    # LibreLane and the test look from src/, tt_tool.py's port check from the
                    # folder of the file that includes it.
                    for start in {"", place}:
                        folder.place(posixpath.join(start, name), found)
                    reached.add(found)
                    pending.append((found, posixpath.dirname(posixpath.join(place, name))))
                    break
    # Declared, but not named by any source: beside the sources, as the last resort.
    for path in sorted({*listed} & extra - reached):
        try:
            if left_out is not None and not (Path(project.root) / path).is_file():
                raise CarryError(f"{path} is not there")
            folder.place(Path(path).name, path)
            reached.add(path)
        except CarryError:
            if left_out is None:
                raise
            left_out.append(path)
    return bool(reached)


def project_settings(project: ProjectInfo, job_id: str, folder: SourceFolder) -> dict[str, Any]:
    """The accepted build's settings that Tiny Tapeout's own configuration does not have."""
    path = Path(project.root) / ".wafersmith" / "runs" / job_id / "design" / "config.json"
    try:
        local = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise CarryError(f"the configuration of build {job_id} cannot be read; build again"
                         ) from error
    shuttle = tt.shuttle_of(project.descriptor)
    template, tool = tt.template_config(shuttle), tt.tool_config(project.descriptor)
    settings: dict[str, Any] = {}

    def carry(key: str, value: Any) -> Any:
        if isinstance(value, str) and value.startswith("dir::"):
            relative = value.removeprefix("dir::")
            if not (Path(project.root) / relative).is_file():
                raise CarryError(f"{key} names {relative}, which is not one file of the project")
            return "dir::" + folder.place(Path(relative).name, relative)
        if isinstance(value, list):
            return [carry(key, item) for item in value]
        if isinstance(value, dict):
            return {name: carry(key, item) for name, item in value.items()}
        return value

    for key, value in local.items():
        if key in LOCAL_ONLY:
            continue
        if key in tool:
            if value != tool[key]:
                raise CarryError(f"{key} is set by Tiny Tapeout's own tools, so GitHub would "
                                 "ignore the value of this project. Remove that setting and "
                                 "build again")
        elif key not in template or value != template[key]:
            settings[key] = carry(key, value)
    return settings


def config_text(descriptor: dict, settings: dict[str, Any]) -> str:
    """The template's config.json, comments included, with ``settings`` in it."""
    text = (tt.assets(tt.shuttle_of(descriptor)) / "template" / "src" / "config.json").read_text(
        encoding="utf-8")
    added = {}
    for key, value in settings.items():
        # A simple value of the template is changed in place, below its explanation.
        simple = not isinstance(value, (dict, list))
        changed, count = re.subn(rf'("{re.escape(key)}":\s*)[^,\n\[{{]+',
                                 lambda m, v=value: m[1] + json.dumps(v), text, count=1)
        if simple and count == 1:
            text = changed
        else:
            added[key] = value
    if added:
        lines = ['  "//": "Settings of the NanoMuck project, as its accepted build used them:"',
                 *(f"  {json.dumps(key)}: {json.dumps(value)}" for key, value in added.items())]
        text = text.rstrip().removesuffix("}").rstrip() + ",\n\n" + ",\n".join(lines) + "\n}\n"
    written = json.loads(text)
    wrong = [key for key, value in settings.items() if written.get(key) != value]
    if wrong:
        raise CarryError(f"src/config.json could not take {', '.join(wrong)}")
    return text


def makefile_text(text: str, names: str, defines: dict[str, str]) -> str:
    """The template's test/Makefile for these sources and the project's defines."""
    text = text.replace("PROJECT_SOURCES = project.v", f"PROJECT_SOURCES = {names}", 1)
    if defines:
        extra = "".join(f"\nCOMPILE_ARGS += {shlex.quote(f'-D{name}={value}')}"
                        for name, value in sorted(defines.items()))
        text, count = INCLUDE_LINE.subn(
            lambda m: f"{m[0]}\n# Defines of the NanoMuck project:{extra}", text, count=1)
        if count != 1:
            raise CarryError("the template's test/Makefile has no place for the project's defines")
    return text


def source_bytes(path: Path) -> bytes:
    """A text file with LF line ends: Git may commit it that way, and the check of the GitHub
    runs compares what is there with what was exported."""
    data = path.read_bytes()
    return data if b"\0" in data else data.replace(b"\r\n", b"\n")
