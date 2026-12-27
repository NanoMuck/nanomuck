"""The files another person needs to work with a project: the list behind the share screen.

``GET /api/v1/projects/declared-files`` answers it. The route reads the project and starts nothing.
The list holds what the descriptor names (``FIELDS``), what the checks of "is this result current?"
read (``ProjectService.input_fingerprint``), and what those files name inside themselves. It cannot
be complete: a script can open a file whose name is put together while it runs. So nobody may read
it as a promise that the project builds elsewhere.
"""

from __future__ import annotations

import copy
import json
import os
import posixpath
import re
from collections.abc import Callable, Iterator
from itertools import islice
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from nanomuckd import earlier_name, magic_parts
from nanomuckd.design_suite import BUNDLE, MANIFEST, safe_bundle_path, selected_file
from nanomuckd.hdl import HDL_FILES, dependencies
from nanomuckd.inference_lab import LAB_PATH, read_source_text
from nanomuckd.mnt import masks, process
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.toolchains.lock import LOCK_NAME

# Every place of the descriptor that names a project file, and what the file is for. ``*`` is any
# key and ``[]`` a list. tests/daemon/test_declared_files.py walks schemas/project.schema.json and
# fails when a new place is not here.
FIELDS = {
    "design.sources[]": "design source",
    "design.testbenches[]": "testbench",
    "design.dependencies[]": "file the design depends on",
    "simulation.files[]": "file of the first test",
    "simulation.moreTests[].files[]": "file of a further test",
    "blocks.*.sources[]": "source of a hardened block",
    "asic.sdc": "timing constraints",
    "digitalVerification.formal.sources[]": "formal check",
    "digitalVerification.equivalence.referenceSources[]": "equivalence check",
    "digitalVerification.equivalence.candidateSources[]": "equivalence check",
    "digitalVerification.equivalence.cellModels[]": "cell models of the equivalence check",
    "analog.schematic": "schematic",
    "analog.netlist": "SPICE netlist",
    "layout.source": "layout",
    "layout.reference.spice": "reference circuit of the layout check",
    "layout.postLayout.bench": "post-layout bench",
    "characterization.datasheet": "characterization datasheet",
    "microfabrication.profile": "process profile",
    "microfabrication.device": "device",
    "microfabrication.coupon": "test coupon",
    "signoff.inputs[]": "signoff input",
    "target.test": "test of the chip target",
    "target.blocks[].gds": "layout (GDS) of an own block of the chip",
    "target.blocks[].lef": "outline and pins (LEF) of an own block of the chip",
    "target.blocks[].verilog": "black box (Verilog) of an own block of the chip",
    "target.blocks[].spice": "netlist of an own block of the chip",
}
LAB_FIELDS = {"stages[].files[]": "inference lab", "scripts[].path": "script of the inference lab"}
LAB_OUTPUTS = ("scripts[].outputs[]", "reference.report")  # written by a script: needed if there
# The checks of a finished chip and the files they were made with (submission.py). One file less
# and the record counts as out of date, so it goes along whole.
CHIP_RECORD = "layout/combined/verification.json"
# The files of the MNT workbench have fixed places, so the descriptor does not name them.
# No result reads the lab profile or a run card, so filling one in makes nothing old.
MNT_INPUTS = (process.PATH, masks.PATH)
MNT_FOLDER = "mnt"  # with photos and measured data beside them
# The places of the descriptor that name a SPICE file, which can include others.
SPICE_FILES = ("analog.netlist", "layout.reference.spice", "layout.postLayout.bench")

# The cells of these libraries can stand in a drawing by their name alone: Magic finds them.
KIT_LIBRARIES = ("sky130_fd_sc_", "sky130_fd_io__", "sky130_ef_io__", "gf180mcu_", "sg13g2_",
                 "sg13cmos5l_")

# What a file names inside itself: memory images, program files, included netlists, symbols and
# their circuits.
IN_HDL = re.compile(r'"([^"\n]+)"')
IN_SPICE = re.compile(
    r"^[ \t]*\.(?:include|incl|inc|lib)[ \t]+(?:\"([^\"\n]+)\"|'([^'\n]+)'|(\S+))", re.I | re.M)
# On a sheet it can also stand behind value=" on the same line, with a quote behind the name.
IN_DRAWING = re.compile(r"(?:^|=\")[ \t]*\.(?:include|incl|inc|lib)[ \t]+"
                        r"(?:\\*\"([^\"\\\n]+)|'([^'\n]+)'|([^\s\"}]+))", re.I | re.M)
IN_XSCHEM = re.compile(r"^C \{([^{}\n]+)\}|\bschematic=([^\s{}\"']+)", re.M)
NAMES_INSIDE = {
    **dict.fromkeys((".v", ".sv", ".vh", ".svh"), IN_HDL),
    **dict.fromkeys((".cir", ".ckt", ".sp", ".spi", ".spice", ".inc", ".lib", ".mod"), IN_SPICE),
    **dict.fromkeys((".sch", ".sym"), IN_XSCHEM),
}
# Written into every ZIP by the export itself, so never a choice of the person.
MADE_BY_THE_EXPORT = {MANIFEST, BUNDLE, *earlier_name.SUITE, *earlier_name.BUNDLE,
                      "bundle-readme.md"}
MOST_FILES = 2000  # a ZIP takes no more, so what one file names beyond that is not looked up
NOT_SOURCES = {".git", ".wafersmith", earlier_name.RUN_FOLDER, "node_modules", "target",
               "__pycache__"}


# The folders with header files are no files to share, but a rename breaks them all the same.
USED_AT = FIELDS | {"design.includeDirs[]": "folder with header files"}


class FileUse(BaseModel):
    place: str
    why: str
    path: str
    #: The settings are not valid without it: it can be changed, not taken out.
    required: bool


class SharedFile(BaseModel):
    path: str
    #: What the project needs it for; empty for a file the project does not name.
    why: str = ""
    state: Literal["present", "missing", "not-shareable"]
    #: Why a ZIP may not hold it.
    reason: str | None = None


class ShareList(BaseModel):
    files: list[SharedFile]
    others: list[SharedFile]


def slots(node: Any, place: str) -> Iterator[tuple[Any, Any]]:
    """Where the texts at one place of a JSON document stand: the list or the object that holds
    each, and its number or name in there. A document of another shape has none."""
    key, _, rest = place.partition(".")
    listed, key = key.endswith("[]"), key.removesuffix("[]")
    if not isinstance(node, dict):
        return
    for name in list(node) if key == "*" else [key]:
        child = node.get(name)
        many = listed and isinstance(child, list)
        for holder, at in [(child, i) for i in range(len(child))] if many else [(node, name)]:
            item = holder[at] if many else child
            if rest:
                yield from slots(item, rest)
            elif isinstance(item, str) and item:
                yield holder, at


def named(node: Any, place: str) -> Iterator[str]:
    """Every text at one place of a JSON document."""
    return (holder[at] for holder, at in slots(node, place))


def rest_behind(text: str, path: str) -> list[str] | None:
    """What of ``text`` stands behind ``path``: nothing for the file itself, the lower names for a
    file in that folder, None for any other. Windows tells no capitals apart."""
    ours, its = ([part for part in name.replace("\\", "/").split("/") if part not in ("", ".")]
                 for name in (path, text))
    same = [part.casefold() for part in its[:len(ours)]] == [part.casefold() for part in ours]
    return its[len(ours):] if ours and same else None


def uses(descriptor: dict, path: str, validate: Callable[[dict], None]) -> list[FileUse]:
    """Every place of the project settings that names this file, or a file in this folder."""
    needed = {(use.place, use.path) for use in without_path(descriptor, path, validate)[1]}
    return [FileUse(place=place, why=why, path=text, required=(place, text) in needed)
            for place, why in USED_AT.items() for text in dict.fromkeys(named(descriptor, place))
            if rest_behind(text, path) is not None]


def with_path_changed(descriptor: dict, old: str, new: str) -> dict:
    """The settings after this file or folder got another path."""
    changed = copy.deepcopy(descriptor)
    for place in USED_AT:
        for holder, at in list(slots(changed, place)):
            rest = rest_behind(holder[at], old)
            if rest is not None:
                holder[at] = "/".join([new, *rest])
    return changed


def without_path(descriptor: dict, path: str, validate: Callable[[dict], None],
                 ) -> tuple[dict, list[FileUse]]:
    """The settings without this file or folder, and the uses that had to stay in them because a
    project without them is not valid: a layout check needs a layout, a design a source."""
    changed, stay = copy.deepcopy(descriptor), []
    for place, why in USED_AT.items():
        holders: dict[int, tuple[Any, list[Any]]] = {}
        for holder, at in slots(changed, place):
            if rest_behind(holder[at], path) is not None:
                holders.setdefault(id(holder), (holder, []))[1].append(at)
        for holder, found in holders.values():
            before = copy.copy(holder)
            for at in reversed(found):  # from the end: the numbers before it stay right
                del holder[at]
            try:
                validate(changed)
            except ProjectError:
                if isinstance(holder, list):
                    holder[:] = before
                else:
                    holder.clear()
                    holder.update(before)
                stay += [FileUse(place=place, why=why, path=before[at], required=True)
                         for at in found]
    return changed, stay


def words(node: Any) -> Iterator[str]:
    """Every text inside a value of any shape."""
    if isinstance(node, str):
        yield node
    elif isinstance(node, dict | list):
        for item in node.values() if isinstance(node, dict) else node:
            yield from words(item)


def places(project: ProjectInfo, name: str, folder: Path | None = None) -> Iterator[str]:
    """The project files that ``name`` can be, read from the file's own folder, from the project
    folder or from a run's folder (where simulations start)."""
    root = Path(project.root)
    for base in (*((folder,) if folder else ()), root, root / ".wafersmith" / "runs" / "run"):
        target = Path(os.path.normpath(base / name))
        # Inside the project before anything is asked of Windows: a name may point at a server.
        try:
            if root in target.parents and target.is_file():
                yield target.relative_to(root).as_posix()
        except (OSError, ValueError):
            continue


def existing(project: ProjectInfo, name: str, folder: Path | None = None) -> str | None:
    """The first of these files, or None."""
    return next(places(project, name, folder), None)


def inside(project: ProjectInfo, name: str) -> str | None:
    """An existing project file with the capitals the folder has. None when a link leads out."""
    root = Path(project.root)
    target = (root / name).resolve()
    return target.relative_to(root).as_posix() if root in target.parents else None


def spice_includes(project: ProjectInfo, places_of: tuple[str, ...] = SPICE_FILES) -> set[str]:
    """The project files that its SPICE files include, also through each other. Which folder a
    simulator reads a name from depends on the run, so a file in any of them counts. ``places_of``:
    only what the SPICE files at these places of the descriptor include."""
    found: set[str] = set()
    pending = [file for place in places_of for name in named(project.descriptor, place)
               if (file := existing(project, name)) and inside(project, file)]
    while pending:
        path = Path(project.root) / pending.pop()
        names = (next(filter(None, match.groups()))
                 for match in IN_SPICE.finditer(read_source_text(path)))
        for name in dict.fromkeys(names):
            for place in places(project, name, path.parent):
                file = inside(project, place)
                if file and file not in found:
                    found.add(file)
                    pending.append(file)
    return found


def schematic_parts(project: ProjectInfo, place: str = "analog.schematic",
                    later: set[str] | None = None) -> set[str]:
    """The symbols, lower schematics and SPICE files that the project's schematic uses, also
    through each other. ``place``: where the descriptor names the schematic; a netlist there has
    no such parts. ``later`` gets those that only IN_DRAWING finds, and the answer is without them:
    a record of an earlier version does not name them (freshness.Fingerprint)."""
    found: set[str] = set()
    pending = [file for name in named(project.descriptor, place) if name.lower().endswith(".sch")
               and (file := existing(project, name)) and inside(project, file)]
    behind: list[tuple[Path, str]] = []
    known: set[str] | None = None

    def names_in(text: str, *patterns: re.Pattern[str]) -> list[str]:
        return [next(filter(None, match.groups()))
                for pattern in patterns for match in pattern.finditer(text)]

    while pending or behind:
        if pending:
            path = Path(project.root) / pending.pop()
            text, folder = read_source_text(path), path.parent
            names = names_in(text, IN_XSCHEM, IN_SPICE)
            if path.suffix == ".sym":
                names.append(f"{path.stem}.sch")
            behind += [(folder, name) for name in names_in(text, IN_DRAWING) if name not in names]
        else:
            known = set(found) if known is None else known
            folder, name = behind.pop()
            names = [name]
        for name in dict.fromkeys(names):
            for place in places(project, name, folder):
                file = inside(project, place)
                if file and file not in found:
                    found.add(file)
                    pending.append(file)
    if later is None or known is None:
        return found
    later |= found - known
    return known


def mnt_inputs(project: ProjectInfo) -> set[str]:
    """The process and the mask set of the MNT workbench."""
    root = Path(project.root)
    files = (path.relative_to(root).as_posix() for place in MNT_INPUTS
             for path in root.glob(place) if path.is_file())
    return {file for name in files if (file := inside(project, name))}


def drawing(project: ProjectInfo) -> tuple[str, magic_parts.Parts]:
    """The drawing of the project and its parts, as the layout check finds them."""
    for name in named(project.descriptor, "layout.source"):
        file = existing(project, name)
        if file and file.lower().endswith(".mag") and (file := inside(project, file)):
            return file, magic_parts.parts(Path(project.root), Path(project.root, file))
    return "", magic_parts.Parts()


def drawing_parts(project: ProjectInfo, unsure: set[str] | None = None) -> set[str]:
    """The other drawings that the project's drawing is put together from, also through each
    other. ``unsure`` gets those that make every check of the layout old: as "drawing: part" those
    of ``magic_parts.unsure``, and as "drawing: part outside" those that lie outside the project
    now, while a check can have had a file of the project for them (``magic_parts.was_inside``)."""
    root, parts = Path(project.root).resolve(), drawing(project)[1]
    if unsure is not None:
        run = root / ".wafersmith" / "runs" / "run"
        unsure |= {f"{part.user}: {part.name}" for part in magic_parts.unsure(root, run, parts)}
        unsure |= {f"{part.user}: {part.name} outside" for part in parts.outside
                   if magic_parts.was_inside(root, part)}
    return {part.relative_to(root).as_posix() for part in parts.found.values()}


def drawing_files(project: ProjectInfo) -> Iterator[tuple[str, str]]:
    """The parts of the drawing, and those that are not there: where the layout check looks for
    them first. What a library of the process kit has is no gap."""
    source, parts = drawing(project)
    root, why = Path(project.root).resolve(), f"part of {source}"
    for part in parts.found.values():
        yield part.relative_to(root).as_posix(), why
    gone = [f"{name}.mag" for name in parts.missing if not name.startswith(KIT_LIBRARIES)]
    for name in islice((*gone, *parts.elsewhere), MOST_FILES):
        yield posixpath.normpath(posixpath.join(posixpath.dirname(source), name)), why


def entry(project: ProjectInfo, projects: ProjectService, name: str, why: str = "") -> SharedFile:
    """One file with its state. What a ZIP may hold is decided by the rules of the export."""
    try:
        name = projects._safe_relative(name).as_posix()  # noqa: SLF001
        safe_bundle_path(name)
        target = projects._inside_root(project.root, name)  # noqa: SLF001
        if not target.is_file():
            return SharedFile(path=name, why=why, state="missing")
        selected_file(project, projects, name)
        real = target.relative_to(project.root).as_posix()  # with the capitals the folder has
        return SharedFile(path=real if real.casefold() == name.casefold() else name, why=why,
                          state="present")
    except (ProjectError, OSError) as error:
        return SharedFile(path=name, why=why, state="not-shareable", reason=str(error))


def lab_files(project: ProjectInfo) -> Iterator[tuple[str, str]]:
    """The inference lab's own file, what it names, and the modules beside its scripts."""
    path = Path(project.root) / LAB_PATH
    if not path.is_file():
        return
    yield LAB_PATH, "inference lab"
    try:
        lab = json.loads(read_source_text(path))
    except ValueError:
        return  # the lab panel says what is wrong with it; the file itself is still sent
    for place, why in LAB_FIELDS.items():
        yield from ((name, why) for name in named(lab, place))
    for place in LAB_OUTPUTS:
        yield from ((name, "inference lab") for name in named(lab, place)
                    if existing(project, name))
    for name in named(lab, "scripts[].path"):
        script = existing(project, name)
        if script:
            for module in sorted((Path(project.root) / script).parent.glob("*.py")):
                yield module.relative_to(project.root).as_posix(), LAB_FIELDS["scripts[].path"]


def chip_record(project: ProjectInfo) -> Iterator[tuple[str, str]]:
    """The record of a finished chip and every file it was made with."""
    path, why = Path(project.root) / CHIP_RECORD, "record of the finished chip"
    if not path.is_file():
        return
    yield CHIP_RECORD, why
    try:
        record = json.loads(read_source_text(path))
    except ValueError:
        return
    files = record.get("files") if isinstance(record, dict) else None
    for name in islice(files if isinstance(files, dict) else (), MOST_FILES):
        yield name, why


def needed(project: ProjectInfo, projects: ProjectService) -> Iterator[tuple[str, str]]:
    """Every file the project names with what it is for, some more than once."""
    descriptor, root = project.descriptor, Path(project.root)
    yield Path(project.descriptorPath).name, "project file"
    for place, why in FIELDS.items():
        yield from ((name, why) for name in named(descriptor, place))
    yield from drawing_files(project)
    # Free text, where a word may be a file of the project: only one that exists counts.
    overrides = words((descriptor.get("asic") or {}).get("overrides"))
    commands = named(descriptor, "signoff.checks[].command[]")
    for texts, why in ((overrides, "build setting"), (commands, "signoff check")):
        for text in texts:
            found = existing(project, text.removeprefix("dir::"))
            if found:
                yield found, why
    sheet = (descriptor.get("characterization") or {}).get("datasheet")
    sheet = existing(project, sheet) if sheet else None
    if sheet:  # the same files that decide whether a characterization result is current
        for path in sorted((root / sheet).parent.rglob("*")):
            name = path.relative_to(root)
            if path.is_file() and not NOT_SOURCES.intersection(name.parts) and (
                    path.name == "xschemrc" or path.suffix in {
                        ".sch", ".sym", ".tcl", ".yaml", ".yml", ".py", ".spice"}):
                yield name.as_posix(), "characterization"
        from nanomuckd.run_reads import circuit_of_datasheet  # it imports this module

        yield from ((name, "characterization") for name in sorted(circuit_of_datasheet(project)))
    yield from lab_files(project)
    yield from chip_record(project)
    for path in sorted((root / MNT_FOLDER).rglob("*")):
        if path.is_file() and not path.name.startswith("."):
            yield path.relative_to(root).as_posix(), "MNT workbench"


def share_list(project: ProjectInfo, projects: ProjectService) -> ShareList:
    root = Path(project.root)
    found: dict[str, SharedFile] = {}

    def add(name: str, why: str) -> SharedFile | None:
        item = entry(project, projects, name, why)
        if item.path.casefold() in found:
            return None
        found[item.path.casefold()] = item
        return item

    for name, why in needed(project, projects):
        add(name, why)
    design = project.descriptor.get("design")
    if design:
        seeds = {item.path for item in found.values() if item.state == "present"}
        design = design | {"dependencies": []}  # already listed, and one bad path stops the rest
        listed = project.model_copy(update={"descriptor": {"design": design}})
        try:
            reached, missing = dependencies(listed, projects, seeds)
        except (ProjectError, OSError):
            reached, missing = set(), set()  # an include outside the project: no run starts either
        for name in sorted(reached):
            if not NOT_SOURCES.intersection(Path(name).parts):
                add(name, "included by the design" if Path(name).suffix.lower() in HDL_FILES
                    else "read by the design")
        for gap in sorted(missing):
            kind, _, name = gap.partition(":")
            if kind == "include-directory":
                add(name, "include folder")
            elif kind == "include":
                source, _, name = name.partition(":")
                add(name, f"included by {source}")
    listed = [item for item in projects.list_files(project.root) if item.kind == "file"]
    last_parts = {item.path.rpartition("/")[2].casefold() for item in listed}
    pending = [item for item in found.values() if item.state == "present"]
    while pending:
        source = pending.pop()
        pattern = NAMES_INSIDE.get(Path(source.path).suffix.lower())
        path = root / source.path
        names = [path.with_suffix(".sch").name] if path.suffix.lower() == ".sym" else []
        names += [next(filter(None, match.groups()))
                  for match in (pattern.finditer(read_source_text(path)) if pattern else ())]
        # A source can hold any number of quoted texts: the disk is asked once for each, and only
        # for one that ends like a file of the project or leads through a folder not listed.
        folders = Path(source.path).parent.parts
        likely = (name for name in dict.fromkeys(names)
                  if (parts := re.split(r"[\\/]", name))[-1].casefold() in last_parts
                  or NOT_SOURCES.intersection((*folders, *parts)))
        for text in islice(likely, MOST_FILES):
            name = existing(project, text, path.parent)
            if name is None or name.lower().endswith((".vcd", ".fst")):  # a run writes these
                continue
            item = add(name, f"used by {source.path}")
            if item and item.state == "present":
                pending.append(item)
    for name in sorted(spice_includes(project)):
        add(name, "included by a SPICE file")
    for place in ("analog.schematic", *SPICE_FILES):
        for name in sorted(schematic_parts(project, place)):
            add(name, "used by a schematic")
    lock = earlier_name.kept_name(root, LOCK_NAME, earlier_name.LOCK)
    for name, why in ((lock, "tool versions"), ("README.md", "guide"), ("GUIDE.md", "guide")):
        if (root / name).is_file():
            add(name, why)
    others = [entry(project, projects, item.path) for item in listed
              if item.path.casefold() not in found
              and item.path.casefold() not in MADE_BY_THE_EXPORT]
    return ShareList(files=list(found.values()), others=others)


def build_router(projects: ProjectService) -> APIRouter:
    router = APIRouter()

    @router.get("/api/v1/projects/declared-files", response_model=ShareList)
    def declared_files(descriptorPath: str = Query()) -> ShareList:
        """What the project needs, and its other files. Reads only."""
        try:
            return share_list(projects.open(descriptorPath), projects)
        except (ProjectError, ValueError, OSError) as error:
            raise HTTPException(status_code=400, detail=str(error)) from error

    @router.get("/api/v1/projects/file-uses")
    def file_uses(descriptorPath: str = Query(), path: str = Query()) -> dict[str, list[FileUse]]:
        """What a rename or the trash would break. Reads only."""
        try:
            descriptor = projects.open(descriptorPath).descriptor
            return {"uses": uses(descriptor, path, projects._validate)}  # noqa: SLF001
        except (ProjectError, ValueError, OSError) as error:
            raise HTTPException(status_code=400, detail=str(error)) from error

    @router.get("/api/v1/projects/modules")
    def modules(descriptorPath: str = Query()) -> dict:
        """The modules of the project's Verilog files, for the settings that name one."""
        from nanomuckd.start_checks import project_modules

        try:
            return project_modules(projects.open(descriptorPath), projects)
        except (ProjectError, ValueError, OSError) as error:
            raise HTTPException(status_code=400, detail=str(error)) from error

    return router
