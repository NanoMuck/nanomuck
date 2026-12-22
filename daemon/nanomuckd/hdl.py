"""Project-local HDL dependency discovery and shared compiler configuration."""

from __future__ import annotations

import os
import re
import shutil
from pathlib import Path, PurePosixPath

from nanomuckd.projects import ProjectError

INCLUDE = re.compile(r'`include\s+"([^"\n]+)"')


def include_target(project, projects, name, include):
    """The project file that the file ``name`` brings in with this `include, or None when there is
    none. A path that leaves the project is refused; ``..`` inside it is not."""
    root = Path(project.root)
    refusal = ProjectError(f"{name} includes {include}, which lies outside the project folder. "
                           f"Copy the file into the project, and write its new place in {name}.")
    wanted = PurePosixPath(include.replace("\\", "/"))
    if wanted.is_absolute():
        raise refusal
    folders = [projects._inside_root(project.root, name).parent]
    folders.extend(projects._inside_root(project.root, directory)
                   for directory in project.descriptor.get("design", {}).get("includeDirs", []))
    for folder in folders:
        target = folder / include
        # Decided from the text, before the file system is asked about a place outside.
        if ".." in wanted.parts and root not in Path(os.path.normpath(folder / wanted)).parents:
            raise refusal
        if target.is_file():
            try:
                relative = target.resolve().relative_to(root).as_posix()
            except ValueError as error:
                raise refusal from error
            projects._inside_root(project.root, relative)
            return relative
    return None


def included_files(project, projects, names):
    """What these files bring in with `include, in whatever `ifdef part of them it stands. A file
    or a path that cannot be read brings in nothing."""
    found, pending = set(), list(names)
    while pending:
        name = pending.pop()
        try:
            text = projects._inside_root(project.root, name).read_text(encoding="utf-8",
                                                                       errors="replace")
        except (OSError, ProjectError):
            continue
        for include in INCLUDE.findall(re.sub(r"/\*.*?\*/|//[^\n]*", "", text, flags=re.S)):
            try:
                target = include_target(project, projects, name, include)
            except (OSError, ProjectError):
                continue
            if target and target not in found:
                found.add(target)
                pending.append(target)
    return found


def dependencies(project, projects, seeds):
    design = project.descriptor.get("design", {})
    directories = design.get("includeDirs", [])
    paths = set(seeds) | set(design.get("dependencies", []))
    missing = set()
    for name in directories:
        directory = projects._inside_root(project.root, name)
        if not directory.is_dir():
            missing.add(f"include-directory:{name}")
            continue
        # Conservatively bind every header, including macro-selected includes.
        for path in directory.rglob("*"):
            if path.is_file() and path.suffix.lower() in {".vh", ".svh", ".v", ".sv"}:
                relative = path.relative_to(project.root).as_posix()
                projects._inside_root(project.root, relative)
                paths.add(relative)
    pending = list(paths)
    seen = set()
    while pending:
        name = pending.pop()
        if name in seen:
            continue
        seen.add(name)
        source = projects._inside_root(project.root, name)
        if not source.is_file() or source.suffix.lower() not in {".v", ".sv", ".vh", ".svh"}:
            continue
        text = source.read_text(encoding="utf-8", errors="replace")
        text = re.sub(r"/\*.*?\*/|//[^\n]*", "", text, flags=re.S)
        for include in INCLUDE.findall(text):
            relative = include_target(project, projects, name, include)
            if relative is None:
                missing.add(f"include:{name}:{include}")
                continue
            if relative not in paths:
                paths.add(relative)
                pending.append(relative)
        if re.search(r'`include\s+(?!")', text):
            missing.add(f"dynamic-include:{name}:declare-design.dependencies")
    return paths, missing


def posix_path(path):
    """A project path of the descriptor, spelled in one way."""
    return PurePosixPath(path.replace("\\", "/")).as_posix()


def yosys_path(path):
    """A path as Yosys reads it from a script, whose lexer is not a shell: in quotes, and never with
    a character that ends them."""
    if any(c in str(path) for c in ('"', "\n", "\r", "\x00")):
        raise ProjectError(f"Unsupported character in the path of a source: {str(path)!r}")
    return f'"{path}"'


def compiler_options(design):
    return [*(f"-I{directory}" for directory in design.get("includeDirs", [])),
            *(f"-D{name}={value}" for name, value in sorted(design.get("defines", {}).items()))]


HDL_FILES = {".v", ".sv", ".vh", ".svh"}
STAGED_FILES, STAGED_BYTES = 64, 64 * 1024 * 1024
# What a run writes itself: these names are never taken by a file of the project.
RUN_FILES = re.compile(r"obj_dir(/|$)|[^/]*\.(json|vvp|vcd|fst)$", re.IGNORECASE)


def data_files(project) -> list[str]:
    """The files of the design's list that are no Verilog, for example the contents of a memory."""
    listed = project.descriptor.get("design", {}).get("dependencies", [])
    return [name for name in dict.fromkeys(map(posix_path, listed))
            if PurePosixPath(name).suffix.lower() not in HDL_FILES]


def stage_data_files(project, projects, run_dir: Path) -> list[str]:
    """Copy the data files of the design to where a simulation starts, once under their path in the
    project and once under their bare name: ``$readmemh("tb/golden.hex")`` and
    ``$readmemh("golden.hex")`` both find them. Returns what a person should know about it."""
    files = {name: path for name in data_files(project)
             if (path := projects._inside_root(project.root, name)).is_file()}
    size = sum(path.stat().st_size for path in files.values())
    if len(files) > STAGED_FILES or size > STAGED_BYTES:
        return [f"The project lists {len(files)} files as dependencies, {size // 2**20} MB "
                f"together. More than {STAGED_FILES} files or {STAGED_BYTES // 2**20} MB are not "
                "copied to the test: it has to name them with a path from the folder of the run."]
    bare: dict[str, list[str]] = {}
    for name in files:
        if not RUN_FILES.match(name):
            bare.setdefault(PurePosixPath(name).name, []).append(name)
    # Which one of two files with the same name a test means, nobody can tell.
    once = {name: files[paths[0]] for name, paths in bare.items() if len(paths) == 1}
    for places in (files, once):
        for place, source in places.items():
            target = run_dir / place
            if RUN_FILES.match(place) or target.exists():
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, target)
    return [f"The name {name} belongs to more than one file: {', '.join(paths)}. A test finds each "
            "of them under this path, and none under the bare name."
            for name, paths in sorted(bare.items()) if len(paths) > 1]
