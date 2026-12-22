"""Project-local HDL dependency discovery and shared compiler configuration."""

from __future__ import annotations

import re
import shutil
from pathlib import Path, PurePosixPath

from nanomuckd.projects import ProjectError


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
        for include in re.findall(r'`include\s+"([^"\n]+)"', text):
            projects._safe_relative(include)
            candidates = [source.parent / include]
            candidates.extend(projects._inside_root(project.root, directory) / include
                              for directory in directories)
            target = next((p for p in candidates if p.is_file()), None)
            if target is None:
                missing.add(f"include:{name}:{include}")
                continue
            try:
                relative = target.resolve().relative_to(project.root).as_posix()
            except ValueError as error:
                raise ProjectError("HDL include escapes project root") from error
            projects._inside_root(project.root, relative)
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
