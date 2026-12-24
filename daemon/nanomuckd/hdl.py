"""Project-local HDL dependency discovery and shared compiler configuration."""

from __future__ import annotations

import os
import posixpath
import re
import shutil
from pathlib import Path, PurePosixPath

from nanomuckd.projects import ProjectError

INCLUDE = re.compile(r'`include\s+"([^"\n]+)"')
# A data file that the code reads by a fixed name: the contents of a memory, and a file that it
# opens only to read.
NAMED_DATA = re.compile(r'\$readmem[hb]\s*\(\s*"(?P<memory>[^"\n]+)"'
                        r'|\$fopen\s*\(\s*"(?P<opened>[^"\n]+)"\s*,\s*"rb?"\s*\)')
MEMORY_BY_PARAMETER = re.compile(r"\$readmem[hb]\s*\(\s*([A-Za-z_]\w*)\s*,")
COMMENT = re.compile(r"/\*.*?\*/|//[^\n]*", re.S)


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
        for include in INCLUDE.findall(COMMENT.sub("", text)):
            try:
                target = include_target(project, projects, name, include)
            except (OSError, ProjectError):
                continue
            if target and target not in found:
                found.add(target)
                pending.append(target)
    return found


def data_names(text):
    """The data files that a source without its comments reads: by a fixed name, or by a parameter
    of this source with its own value. Who uses the module can give the parameter another one."""
    names = [data["memory"] or data["opened"] for data in NAMED_DATA.finditer(text)]
    for parameter in dict.fromkeys(MEMORY_BY_PARAMETER.findall(text)):
        if own := re.search(rf'\b(?:parameter|localparam)\b[^;]*?\b{parameter}\s*=\s*"([^"\n]+)"',
                            text):
            names.append(own[1])
    return names


def plain_name(name):
    """The name of a data file without a "./" in front, which says nothing."""
    return re.sub(r"^(?:\./)+", "", name)


def is_written(file, name):
    """Whether a source can mean this file with ``name``: its path in the project, or only its bare
    name, under which a simulation finds a listed file too."""
    return file == name or "/" not in name and PurePosixPath(file).name == name


def called_data(project, projects, source, name):
    """The project file that this source reads by the fixed name ``name``, without being on the
    project's list: one that the simulators, a proof and the chip build all find in the same place.

    Yosys looks from the project folder and then beside the source, so that order counts. None for
    a file on the list, and for a name that not every tool reads in the same way: one that leads
    out of these folders, or one with other capitals than the file, which only Windows finds."""
    name = plain_name(name)
    if "\\" in name or ":" in name or ".." in name.split("/") or any(
            is_written(file, name) for file in data_files(project)):
        return None
    for file in dict.fromkeys((name, posixpath.join(posixpath.dirname(posix_path(source)), name))):
        try:
            target = projects._inside_root(project.root, file)
            if target.is_file():
                same = target.relative_to(Path(project.root).resolve()).as_posix() == file
                return file if same else None
        except (OSError, ValueError):
            return None
    return None


def dependencies(project, projects, seeds):
    """Every project file that these files need, and what of it is not there: they themselves, the
    list of dependencies, the header folders, what they include, and the data files that they read
    by a fixed name. So a run's copy, its fingerprint and an export all hold the same files."""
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
        text = COMMENT.sub("", text)
        for data in data_names(text):
            if called := called_data(project, projects, name, data):
                paths.add(called)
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


def beside_folders(project, projects, names) -> list[str]:
    """The folders on no list in which one of these files includes a file that lies beside it.
    Yosys looks beside a file by itself, Verilator and Icarus only in the folders they are told. A
    folder stays out when a file of the same name would then come from the wrong one."""
    root = Path(project.root)
    folders = [posix_path(folder) for folder in
               project.descriptor.get("design", {}).get("includeDirs", [])]
    asked = {}
    for name in sorted(set(names) | included_files(project, projects, names)):
        try:
            text = projects._inside_root(project.root, name).read_text(encoding="utf-8",
                                                                       errors="replace")
            for include in INCLUDE.findall(COMMENT.sub("", text)):
                if target := include_target(project, projects, name, include):
                    asked[posixpath.dirname(name) or ".", include] = (root / target).resolve()
        except (OSError, ProjectError):
            continue

    def first(include, among):
        return next((file.resolve() for folder in among
                     if (file := root / folder / include).is_file()), None)

    found = []
    for folder, include in asked:
        among = [*folders, *found]
        if first(include, among) is None and folder not in among and all(
                first(other, [*among, folder]) in {None, meant}
                for (_, other), meant in asked.items()):
            found.append(folder)
    return found


def compiler_options(design, more_folders=()):
    return [*(f"-I{directory}" for directory in [*design.get("includeDirs", []), *more_folders]),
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


def unlisted_data(project, projects, sources) -> dict[str, set[str]]:
    """The data files that these sources, and what they include, read by a fixed name and that no
    list names: each such name with the files it means. A name in two folders can mean two."""
    found: dict[str, set[str]] = {}
    for source in dependencies(project, projects, sources)[0]:
        path = projects._inside_root(project.root, source)
        if path.suffix.lower() not in HDL_FILES or not path.is_file():
            continue
        text = COMMENT.sub("", path.read_text(encoding="utf-8", errors="replace"))
        for name in map(plain_name, data_names(text)):
            if file := called_data(project, projects, source, name):
                found.setdefault(name, set()).add(file)
    return found


def unlisted_note(names) -> str:
    """What the log of a run says about the data files that it uses and that no list names."""
    several = len(names) > 1
    return (f"{', '.join(names)} {'are' if several else 'is'} not on the project's list of files. "
            f"The code reads {'them' if several else 'it'} by name, so this run uses "
            f"{'them' if several else 'it'}.")


def used_unlisted(project, projects, sources) -> list[str]:
    """``unlisted_note`` for a run that reads the project itself or a copy of its files."""
    called = unlisted_data(project, projects, sources)
    return [unlisted_note(sorted(set().union(*called.values())))] if called else []


def run_places(project, projects) -> tuple[dict[str, Path] | None, list[str]]:
    """Where a simulation finds the data files of the design, from the folder that it starts in:
    each under its path in the project and under its bare name, so ``$readmemh("tb/golden.hex")``
    and ``$readmemh("golden.hex")`` both find it, and a file that no list names also as the code
    writes it. None when they are too many to copy. Beside it what a person should know."""
    design = project.descriptor.get("design", {})
    called = unlisted_data(project, projects, [*design.get("sources", []),
                                               *design.get("testbenches", [])])
    unlisted = sorted({file for files in called.values() for file in files})
    files = {name: path for name in [*data_files(project), *unlisted]
             if (path := projects._inside_root(project.root, name)).is_file()}
    size = sum(path.stat().st_size for path in files.values())
    if len(files) > STAGED_FILES or size > STAGED_BYTES:
        return None, [f"The project has {len(files)} files with data, {size // 2**20} MB together. "
                      f"More than {STAGED_FILES} files or {STAGED_BYTES // 2**20} MB are not "
                      "copied to the test: it has to name them with a path from the folder of the "
                      "run."]
    # Which one of two files with the same name a test means, nobody can tell.
    asked: dict[str, set[str]] = {}
    for name in files:
        if not RUN_FILES.match(name):
            asked.setdefault(PurePosixPath(name).name, set()).add(name)
    for name, meant in called.items():
        asked.setdefault(name, set()).update(meant)
    once = {name: files[file] for name, (file, *more) in asked.items() if not more}
    places = {place: source for place, source in (once | files).items()
              if not RUN_FILES.match(place)}
    used = [name for name in unlisted if name in places]
    return places, [
        *([unlisted_note(used)] if used else []),
        *(f"The name {name} belongs to more than one file: {', '.join(sorted(paths))}. A test "
          "finds each of them under this path, and none under the bare name."
          for name, paths in sorted(asked.items()) if len(paths) > 1)]


def stage_data_files(project, projects, run_dir: Path) -> list[str]:
    """Copies the data files of the design to where a simulation starts (``run_places``). Returns
    what a person should know about it."""
    places, notes = run_places(project, projects)
    for place, source in (places or {}).items():
        target = run_dir / place
        if not target.exists():
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, target)
    return notes
