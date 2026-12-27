"""Which files one kind of run reads, where several kinds share a part of the project.

``ProjectService.input_fingerprint`` sorts the files of a project by the setting that names them.
That is enough for a simulation or a layout check. A proof, a clock review and a comparison all have
their files under "digitalVerification", Run SPICE, Monte Carlo and the test in every condition
under "analog", and CACE finds its circuit through the datasheet. Who reads what is taken from the
adapters here.
"""

from __future__ import annotations

import os
import re
from collections.abc import Iterable
from pathlib import Path, PurePosixPath
from typing import Any

import yaml

from nanomuckd.declared_files import (
    drawing_parts,
    existing,
    inside,
    schematic_parts,
    spice_includes,
)
from nanomuckd.freshness import HANDOFFS
from nanomuckd.hdl import dependencies
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectService

CIRCUITS = {".sch", ".sym", ".spice", ".v"}  # what CACE looks for under the name of the circuit
POLYGONS = {".mag", ".gds"}  # and with the wires of the layout


def frames(descriptor: dict[str, Any]) -> list[tuple[str, str]]:
    """The empty frames of the chip's own hard blocks: the Verilog file and the module of each."""
    return [(block["verilog"], block["cell"])
            for block in (descriptor.get("target") or {}).get("blocks") or []
            if isinstance(block, dict) and all(
                isinstance(block.get(key), str) and block[key] for key in ("verilog", "cell"))]


def files_of_runs(descriptor: dict[str, Any], root: str, groups: dict[str, set[str]],
                  files: Iterable[str]) -> dict[str, set[str]]:
    """The files of today that these runs read, by the names that ``freshness.READS`` has for them.
    ``groups`` and ``files``: of the fingerprint of the project."""
    project = ProjectInfo(root=root, descriptorPath="", descriptor=descriptor)

    def with_includes(names: Iterable[str]) -> set[str]:
        found = set(names)
        return dependencies(project, ProjectService, found)[0] if found else set()

    checks, design = descriptor.get("digitalVerification") or {}, descriptor.get("design") or {}
    empty = [path for path, _ in frames(descriptor)]
    compared = checks.get("equivalence") or {}
    whole = [*design.get("sources", []), *empty, *(
        path for block in (descriptor.get("blocks") or {}).values() for path in block["sources"])]
    analog = descriptor.get("analog") or {}
    drawing, netlist = ({analog[key]} if analog.get(key) else set()
                        for key in ("schematic", "netlist"))
    names = {name for name in files  # and none that a run wrote
             if not name.startswith(".wafersmith/") or name.startswith(HANDOFFS)}
    # A sheet can name a file in more ways than schematic_parts knows: one that the project watches
    # anyway counts then, too.
    drawn = with_named(root, drawing | schematic_parts(project), names)
    written = netlist | spice_includes(project, ("analog.netlist",))
    return {
        "frames": with_includes(empty),
        "proof": with_includes((checks.get("formal") or {}).get("sources", [])),
        "comparison": with_includes([
            *compared.get("referenceSources", []), *compared.get("cellModels", []),
            *compared.get("candidateSources", whole)]) if compared else set(),
        # Run SPICE takes the drawing when there is one, Monte Carlo the netlist.
        "spice": drawn if drawing else written,
        "samples": written if netlist else drawn,
        "characterized": characterized(descriptor, root, groups, names),
    }


def with_named(root: str, start: Iterable[str], files: Iterable[str]) -> set[str]:
    """``start``, and each of these files whose name stands in the text of one that is found. A
    project on Windows is read from its Windows folder, where capitals make no difference."""
    found, pending = set(), list(start)
    left = {name: PurePosixPath(name).name.casefold() for name in files if name not in pending}
    while pending:
        found.add(name := pending.pop())
        path = Path(root, name)
        if path.suffix.lower() == ".gds":
            continue
        try:
            text = path.read_text(encoding="utf-8", errors="replace").casefold()
        except OSError:
            continue
        if path.suffix.lower() == ".sym":
            text += f" {path.stem.casefold()}.sch"  # what the symbol stands for
        parts = {line.split()[1] + ".mag" for line in text.splitlines()
                 if path.suffix == ".mag" and line.startswith("use ") and len(line.split()) > 1}
        for other in [other for other, called in left.items()
                      if called in parts or called in text and _stands_in(called, text)]:
            pending.append(other)
            del left[other]
    return found


def _stands_in(name: str, text: str) -> bool:
    """Whether this file is named there, and not only another one whose name ends with it. In doubt
    it is. A new line within a text of a schematic is written as a backslash and an n."""
    return bool(re.search(rf"(?:(?<![\w.-])|(?<=\\[a-z])){re.escape(name)}(?![\w-])", text))


def datasheet(config: dict[str, Any], root: str) -> tuple[str, list[Path]]:
    """The circuit that the datasheet of CACE is about, and the folders of the project that it
    names. No folders when it does not say which circuit it means, or where that is."""
    try:
        place = PurePosixPath(config["datasheet"].replace("\\", "/"))
        sheet = yaml.safe_load(Path(root, place).read_text(encoding="utf-8"))
        circuit, folders = str(sheet["name"]), sheet.get("paths") or {}
        if re.search(r"[\\/:]", circuit):
            raise ValueError("no name of a circuit, but a place")
        top = Path(root, place).parent / str(folders.get("root", "."))
        named = [Path(os.path.normpath(top / str(folder))) for key, folder in folders.items()
                 if folder and key != "root"]
        # Inside the project before anything is asked of Windows: a name may point at a server.
        return circuit, [path.resolve() for path in named if Path(root) in (path, *path.parents)]
    except (AttributeError, KeyError, OSError, TypeError, ValueError, yaml.YAMLError):
        return "", []


def looked_for(config: dict[str, Any]) -> set[str]:
    """The endings of the files that CACE takes for the circuit."""
    return CIRCUITS if config.get("source", "schematic") == "schematic" else CIRCUITS | POLYGONS


def circuit_of_datasheet(project: ProjectInfo) -> set[str]:
    """The circuit of the datasheet, in the folders that it names, with the parts of it, and what
    the test benches in the folder of the datasheet use. No other setting has to name them."""
    config, root = project.descriptor.get("characterization") or {}, Path(project.root)
    circuit, folders = datasheet(config, project.root)
    found: set[str] = set()
    for name in [(folder / f"{circuit}{suffix}").relative_to(root).as_posix() for folder in folders
                 if root in (folder, *folder.parents)  # a link can lead out of the project
                 for suffix in sorted(looked_for(config))]:
        file = existing(project, name)
        file = file and inside(project, file)
        if not file or file.startswith(".wafersmith/"):  # there CACE writes its own netlists
            continue
        alone = project.model_copy(update={
            "descriptor": {"circuit": file, "layout": {"source": file}}})
        found |= {file} | schematic_parts(alone, "circuit") | drawing_parts(alone)
        if file.lower().endswith(".spice"):
            found |= spice_includes(alone, ("circuit",))
    sheet = existing(project, config.get("datasheet") or "")
    benches = [] if not sheet else [
        path.relative_to(root).as_posix() for path in (root / sheet).parent.rglob("*")
        if path.suffix.lower() in {".sch", ".spice"} and path.is_file()]
    beside = project.model_copy(update={"descriptor": {"benches": [
        name for name in benches if not name.startswith(".wafersmith/")]}})
    return found | schematic_parts(beside, "benches[]") | spice_includes(beside, ("benches[]",))


def characterized(descriptor: dict[str, Any], root: str, groups: dict[str, set[str]],
                  files: set[str]) -> set[str]:
    """What CACE reads of these files: all in the folder of the datasheet, its circuit with the
    parts of it, and every file whose name stands in one of these. Every file when the datasheet
    does not say which circuit it means, or where that is."""
    config = descriptor.get("characterization") or {}
    if not config:
        return set()
    circuit, named = datasheet(config, root)
    if not named:
        return files

    def begins(path: Path) -> bool:
        return (path.stem == circuit and path.suffix.lower() in looked_for(config)
                and any(folder in path.resolve().parents for folder in named))

    return with_named(root, [name for name in files if name in groups.get("characterization", ())
                             or begins(Path(root, name))], files)
