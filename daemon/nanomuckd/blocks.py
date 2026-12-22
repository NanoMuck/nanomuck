"""Multi-block assembly: harden digital blocks on their own, then place them as macros.

A project declares ``blocks`` (module name -> sources, clock, die area) and places
instances with ``asic.macros`` (instance name -> block, location, orientation). Each block
is built as its own LibreLane run with a macro-friendly power grid (one metal stack below
the top's straps). The top build then takes every block's views (GDS, LEF, netlists,
timing libraries, parasitics) from that block's latest *accepted and current* build made in
this project folder, so a changed block can never be assembled from a stale macro.

Rules that make the assembled chip clean, found with the real tools:

* instance origins are snapped to the routing-track grid, or the top router has to jog
  into the macro's pins and leaves metal notches (met2.2);
* row segments narrower than ``FP_PRUNE_THRESHOLD`` beside a macro are removed, or they
  get no well taps (nwell.4, LU.2/3) and float in LVS;
* the top power straps are dense enough to cross every macro, which connects the
  macro's power pins through ``PDN_MACRO_CONNECTIONS``.
"""

from __future__ import annotations

import json
import math
import shutil
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from nanomuckd.design_hierarchy import module_names, parse
from nanomuckd.failures import Reason
from nanomuckd.freshness import staleness
from nanomuckd.hdl import posix_path
from nanomuckd.job_records import readable, run_folder, same_folder
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.run_verdict import current_run

# Per PDK: what a block build sets, the track grid macro origins snap to (x, y in um),
# and the block's power pins.
MACRO_FLOWS: dict[str, dict[str, Any]] = {
    "sky130A": {
        "block_config": {"PDN_MULTILAYER": False, "RT_MAX_LAYER": "met4"},
        # met4 vertical pitch 0.92 (covers met2 0.46); met3 horizontal 0.68 (covers met1).
        "grid": (0.92, 0.68),
        "power": ("VPWR", "VGND"),
        "default_pitch": 153.6,
    },
    "gf180mcuD": {
        # Top straps are Metal4 (vertical) + Metal5; the block stays at or below Metal4.
        "block_config": {"PDN_MULTILAYER": False, "RT_MAX_LAYER": "Metal4"},
        "grid": (0.56, 0.56),
        "power": ("VDD", "VSS"),
        "default_pitch": 153.6,
    },
    "ihp-sg13g2": {
        # Top straps are TopMetal1 (vertical) + TopMetal2; block signals stay at or below
        # Metal5 and its own grid uses TopMetal1 only.
        "block_config": {"PDN_MULTILAYER": False, "RT_MAX_LAYER": "Metal5"},
        "grid": (0.48, 0.42),
        "power": ("VPWR", "VGND"),
        "default_pitch": 75.6,
    },
}
PRUNE_THRESHOLD_UM = 25


class BlockError(ValueError):
    pass


def blocks_of(descriptor: dict) -> dict[str, dict]:
    return descriptor.get("blocks") or {}


def _hardened_sources(descriptor: dict) -> list[str]:
    return [path for block in blocks_of(descriptor).values() for path in block["sources"]]


def _each_once(paths: Iterable[str]) -> list[str]:
    return list(dict.fromkeys(map(posix_path, paths)))


def frame_files(descriptor: dict) -> dict[str, tuple[str, ...]]:
    """The Verilog files of a chip's own hard blocks (``target.blocks``) with their modules. Each is
    a frame: the pins of a drawing, and nothing inside. Damaged entries are left out here; the
    target's own check names them."""
    frames: dict[str, tuple[str, ...]] = {}
    for block in (descriptor.get("target") or {}).get("blocks") or []:
        if not isinstance(block, dict):
            continue
        path, cell = block.get("verilog"), block.get("cell")
        if isinstance(path, str) and path and isinstance(cell, str) and cell:
            path = posix_path(path)
            frames[path] = tuple(dict.fromkeys((*frames.get(path, ()), cell)))
    return frames


def block_sources(descriptor: dict) -> list[str]:
    """The Verilog that blocks add to a design: the sources of the hardened blocks and the frames of
    the own ones. Each file once, and none that ``design.sources`` names already."""
    listed = _each_once((descriptor.get("design") or {}).get("sources") or [])
    return [path for path in _each_once([*_hardened_sources(descriptor), *frame_files(descriptor)])
            if path not in listed]


# What a tool defines by itself, as far as a source may ask for it.
TOOL_DEFINES = {"yosys": {"YOSYS", "SYNTHESIS"}, "verilator": {"VERILATOR"},
                "icarus": {"__ICARUS__"}}


@dataclass(frozen=True)
class SourceList:
    """The Verilog files of one check, and what it sees of the chip's own blocks."""
    files: list[str]
    frames: dict[str, tuple[str, ...]]  # empty frames among the files: path -> modules
    replaced: dict[str, str]  # own blocks that a listed file describes: module -> that file

    @property
    def own_blocks(self) -> list[str]:
        """The modules of which the check sees only the empty frame."""
        return sorted({cell for cells in self.frames.values() for cell in cells})


def check_sources(root: str, descriptor: dict, tool: str, *, testbenches: bool = False,
                  models: Iterable[str] = ()) -> SourceList:
    """Every Verilog file that a check of the whole design gives to ``tool``, each once: ``models``
    first, then the design, its blocks and, when asked for, the test benches.

    A listed file can describe an own block too, for example the model of an analog block that a
    test bench uses. It wins over the block's frame: both together would define the module twice.
    A file with the frames of several blocks can only be left out as a whole."""
    design = descriptor["design"]
    folder = Path(root).expanduser().resolve(strict=True)

    def inside(path: str) -> str:
        """The place in the project that was checked is what a tool gets, never the text itself:
        Windows reads "C:/a.v" as a place in the project here and as another one in a tool."""
        return ProjectService._inside_root(root, path).relative_to(folder).as_posix()  # noqa: SLF001

    files = _each_once(map(inside, [
        *models, *design["sources"], *block_sources(descriptor),
        *(design.get("testbenches") or [] if testbenches else [])]))
    frames: dict[str, tuple[str, ...]] = {}
    for path, cells in frame_files(descriptor).items():
        frames[inside(path)] = (*frames.get(inside(path), ()), *cells)
    if not frames:
        return SourceList(files, {}, {})
    defines = {*(design.get("defines") or {}), *TOOL_DEFINES[tool]}
    described: dict[str, str] = {}
    framed: dict[str, dict[str, bool]] = {}
    empty: dict[str, tuple[str, ...]] = {}
    for path in files:
        source = folder / path
        # The caller says which file is missing.
        text = source.read_text(encoding="utf-8", errors="replace") if source.is_file() else ""
        modules = module_names(text, defines)
        if path in frames:
            framed[path] = modules
            if not any(modules.values()):
                empty[path] = frames[path]
            continue
        for name in modules:
            described.setdefault(name, path)
    left_out = [path for path, cells in frames.items() if all(cell in described for cell in cells)]
    for path, cells in frames.items():
        twice = [cell for cell in cells if cell in described and cell in framed.get(path, {})]
        if twice and path not in left_out:
            raise ProjectError(f"{path} holds the frames of {' and '.join(cells)}, and "
                               f"{described[twice[0]]} describes {twice[0]} too. Give each block a "
                               "file of its own.")
    return SourceList(
        [path for path in files if path not in left_out],
        {path: cells for path, cells in empty.items() if path not in left_out},
        {cell: described[cell] for path in left_out for cell in frames[path]})


def no_test(root: str, descriptor: dict, tool: str) -> Reason | None:
    """A simulation whose top is the design itself never ends: nobody drives its inputs.

    A test drives itself and has no inputs. Only without a list of test benches: a listed bench is
    the person's own word, and a self-driving test can stand among the sources."""
    design, top = descriptor["design"], descriptor["simulation"]["top"]
    if design.get("testbenches"):
        return None
    folder = Path(root).expanduser().resolve(strict=True)
    defines = {*(design.get("defines") or {}), *TOOL_DEFINES[tool]}
    for name in design["sources"]:
        source = folder / name
        text = source.read_text(encoding="utf-8", errors="replace") if source.is_file() else ""
        for module in parse(text, name, defines) if top in text else ():
            driven = [port.name for port in module.ports if port.direction in {"input", "inout"}]
            if module.name == top and driven:
                return Reason(
                    f"{top} is the design, not a test: nothing drives its inputs "
                    f"({', '.join(driven[:4])}{' and more' if len(driven) > 4 else ''}), so the "
                    "simulation would run without end.", name, module.line,
                    hint="Write a test file, add it to the test benches and choose its module as "
                    "the top of the simulation.", action="settings.simulation")
    return None


def missing_files(descriptor: dict, names: Iterable[str], section: str = "design") -> Reason:
    """That files of a check are not in the folder, and where the list is that names them:
    ``section`` of the settings for a file that the design does not name."""
    design = descriptor.get("design") or {}
    listed = _each_once([*(design.get("sources") or []), *(design.get("testbenches") or [])])
    frames = frame_files(descriptor)

    def of(name: str) -> tuple[str, str]:
        """What names this file, and the block it belongs to."""
        if name in listed:
            return "list", ""
        if name in frames:
            return "frame", " and ".join(frames[name])
        block = next((block for block, saved in blocks_of(descriptor).items()
                      if name in _each_once(saved.get("sources") or [])), "")
        return ("block" if block else "list"), block

    first, *others = _each_once(names)
    kind, block = of(first)
    if kind == "frame":
        return Reason(f"The file {first} describes the own block {block}, but it is not in the "
                      "folder.", first, action="tools.waferspace",
                      hint="Put the file back, or choose it again for this block.")
    if kind == "block":  # no window lists these, and a missing file cannot be opened
        return Reason(f"The file {first} belongs to the block {block}, but it is not in the "
                      "folder.", hint="Put the file back.")
    same = [first, *(name for name in others if of(name)[0] == "list")]
    said = (f"The file {first} is on the project's list of files, but it is" if len(same) == 1 else
            f"The files {', '.join(same[:-1])} and {same[-1]} are on the project's list of files, "
            "but they are")
    return Reason(f"{said} not in the folder.", first,
                  hint="Put the file back, or take it off the list.",
                  action=f"settings.{'design' if first in listed else section}")


def frame_notes(sources: SourceList, *, simulation: bool = False) -> list[str]:
    """What a run must say about the own blocks: nothing in it speaks for their inside."""
    empty = ("simulation: its outputs do nothing" if simulation
             else "check: nobody looks inside it")
    return [*(f"{cell} is an empty frame in this {empty}." for cell in sources.own_blocks),
            *(f"The frame of {cell} is left out, because {path} describes {cell}."
              for cell, path in sources.replaced.items())]


def check_assembly(descriptor: dict) -> None:
    """Fail early with a readable reason instead of a LibreLane error deep in a run."""
    macros = (descriptor.get("asic") or {}).get("macros") or {}
    blocks = blocks_of(descriptor)
    if not macros and not blocks:
        return
    pdk = descriptor["asic"]["pdk"]
    if pdk not in MACRO_FLOWS:
        raise BlockError(f"Multi-block assembly is supported on {', '.join(MACRO_FLOWS)} only")
    if descriptor.get("target"):
        raise BlockError("Hardened blocks cannot be combined with a shuttle target (a Tiny "
                         "Tapeout tile is a single block)")
    if descriptor.get("chip") and pdk != "sky130A":
        raise BlockError("Blocks inside a pad-ring chip are supported on sky130A only (the "
                         "chip planner's pad ring)")
    for instance, macro in macros.items():
        if macro["block"] not in blocks:
            raise BlockError(f"asic.macros.{instance} uses block {macro['block']}, which is "
                             "not declared in blocks")
    overlap = set(_hardened_sources(descriptor)) & set(descriptor["design"]["sources"])
    if overlap:
        raise BlockError("Block sources must not also be top-level design sources "
                         f"(they would be synthesised flat): {sorted(overlap)}")


def block_view(project: ProjectInfo, name: str) -> ProjectInfo:
    """The project as LibreLane sees it when hardening block ``name`` on its own."""
    descriptor = project.descriptor
    block = blocks_of(descriptor).get(name)
    if block is None:
        raise BlockError(f"No block named {name}")
    check_assembly(descriptor)
    asic = descriptor["asic"]
    view = {
        "schemaVersion": descriptor["schemaVersion"], "name": f"{descriptor['name']} / {name}",
        "design": {"top": name, "sources": list(block["sources"]), "testbenches": [],
                   **{key: descriptor["design"][key] for key in ("includeDirs", "defines")
                      if key in descriptor["design"]}},
        "asic": {"flow": asic["flow"], "pdk": asic["pdk"], "scl": asic["scl"],
                 "clock": dict(block["clock"]), "dieArea": list(block["dieArea"]),
                 **({"resources": dict(asic["resources"])} if "resources" in asic else {})},
        "block": name,
    }
    return ProjectInfo(root=project.root, descriptorPath=project.descriptorPath,
                       descriptor=view, inputRoot=project.inputRoot)


def _jobs(project: ProjectInfo) -> list[dict]:
    """The saved builds a block's views may come from. A record must name this folder, in
    whatever spelling (same_folder), so a build that came with a copied or moved project does
    not count here, while one made here still does after a case-only rename. It must also name
    its own run folder as its id, since the id becomes the path the views are copied from;
    neither that folder nor the record may be a link, and the runs folder must be inside the
    project (run_folder)."""
    runs = Path(project.root) / ".wafersmith" / "runs"
    found = []
    for path in runs.glob("asic-*/job.json") if runs.is_dir() else []:
        folder = run_folder(project.root, path.parent.name)
        if folder is None:
            continue
        try:
            saved = folder / "job.json"
            if saved.resolve(strict=True) != saved:
                continue
            job = json.loads(saved.read_text(encoding="utf-8"))
        except (OSError, ValueError, RuntimeError):
            continue
        if (readable(job) and job.get("id") == folder.name
                and same_folder(job.get("projectRoot"), project.root)):
            found.append(job)
    return sorted(found, key=lambda job: str(job.get("createdAt") or ""), reverse=True)


def latest_block_build(project: ProjectInfo, projects: ProjectService,
                       name: str) -> tuple[dict | None, str | None]:
    """(job, None) for this folder's newest build of ``name`` if it is accepted and current."""
    view = block_view(project, name)
    builds = [job for job in _jobs(project)
              if (job.get("runOptions") or {}).get("block") == name
              and job.get("stage") != "partial"]
    if not builds:
        return None, f"block {name} has not been built yet"
    job = current_run(builds) or builds[0]
    if job.get("status") != "succeeded" or not (job.get("buildEvidence") or {}).get("accepted"):
        return job, f"the latest build of block {name} ({job['id']}) was not accepted"
    why = staleness(job, view.descriptor, projects.input_fingerprint(view))
    if why:
        return job, f"the latest build of block {name} ({job['id']}) is out of date: {why}"
    return job, None


def snap(value: float, pitch: float) -> float:
    return round(round(value / pitch) * pitch, 4)


def _inside(run: Path, path: Path, job_id: str) -> Path:
    """``path`` with its links followed, which must stay inside the block build's run folder."""
    resolved = path.resolve()
    if run not in resolved.parents:
        raise BlockError(f"Block build {job_id} has a file outside its run folder: {path.name}")
    return resolved


def _final_dir(project: ProjectInfo, job_id: str) -> tuple[Path, Path]:
    """(run folder, final views) of a block build."""
    run = run_folder(project.root, job_id)
    runs = sorted((run / "design" / "runs").glob("*")) if run else []
    if not runs:
        raise BlockError(f"Block build {job_id} has no run directory")
    final = runs[-1] / "final"
    _inside(run, final, job_id)
    return run, final


def _take(run: Path, final: Path, target: Path, name: str, job_id: str, relative: str) -> str:
    """Copy one view of a block build into the top design; return its config path."""
    source = final / relative
    if not source.is_file():
        raise BlockError(f"Block build {job_id} has no {relative}")
    shutil.copy2(_inside(run, source, job_id), target / source.name)
    return f"dir::macros/{name}/{source.name}"


def macro_config(project: ProjectInfo, projects: ProjectService,
                 design_dir: Path) -> tuple[dict[str, Any], dict[str, str], list[str]]:
    """LibreLane MACROS and power settings for the top build.

    Returns (config, {block: job id}, notes). Copies each block's views from its accepted,
    current build into ``design_dir/macros/<block>/``."""
    descriptor = project.descriptor
    check_assembly(descriptor)
    macros = descriptor["asic"].get("macros") or {}
    flow = MACRO_FLOWS[descriptor["asic"]["pdk"]]
    grid_x, grid_y = flow["grid"]
    vdd, gnd = flow["power"]
    # In a chip build the core is instantiated as "core" under the generated chip top, so
    # its macro instances are core.<instance> after synthesis flattens the hierarchy.
    prefix = "core." if descriptor.get("chip") else ""
    entries: dict[str, dict[str, Any]] = {}
    used: dict[str, str] = {}
    notes: list[str] = []
    smallest = math.inf
    for name in sorted({macro["block"] for macro in macros.values()}):
        job, why = latest_block_build(project, projects, name)
        if why:
            raise BlockError(f"Cannot assemble: {why}. Build the block first: search "
                             f"(Ctrl+Shift+P) for Build block {name}.")
        run, final = _final_dir(project, job["id"])
        target = design_dir / "macros" / name
        shutil.rmtree(target, ignore_errors=True)
        target.mkdir(parents=True)

        entry: dict[str, Any] = {
            key: [_take(run, final, target, name, job["id"], f"{key}/{name}.{suffix}")]
            for key, suffix in (("gds", "gds"), ("lef", "lef"), ("nl", "nl.v"),
                                ("pnl", "pnl.v"), ("vh", "vh"), ("spice", "spice"))}
        # Parasitic corners differ per PDK (sky130: nom/min/max; IHP: nom only).
        entry["spef"] = {
            f"{spef.parent.name}_*": [_take(run, final, target, name, job["id"],
                                            f"spef/{spef.parent.name}/{spef.name}")]
            for spef in sorted((final / "spef").glob("*/*.spef"))}
        if not entry["spef"]:
            raise BlockError(f"Block build {job['id']} has no parasitics (final/spef)")
        entry["lib"] = {
            lib.parent.name: [_take(run, final, target, name, job["id"],
                                    f"lib/{lib.parent.name}/{lib.name}")]
            for lib in sorted((final / "lib").glob("*/*.lib"))}
        entry["instances"] = {}
        entries[name] = entry
        used[name] = job["id"]
        x0, y0, x1, y1 = blocks_of(descriptor)[name]["dieArea"]
        smallest = min(smallest, x1 - x0, y1 - y0)
    connections = []
    for instance, macro in sorted(macros.items()):
        x, y = macro["location"]
        snapped = [snap(x, grid_x), snap(y, grid_y)]
        if snapped != [x, y]:
            notes.append(f"{instance}: origin ({x:g}, {y:g}) snapped to ({snapped[0]:g}, "
                         f"{snapped[1]:g}) on the {grid_x:g} x {grid_y:g} um track grid")
        entries[macro["block"]]["instances"][prefix + instance] = {
            "location": snapped, "orientation": macro.get("orientation", "N")}
        connections.append(f"{prefix}{instance} {vdd} {gnd} {vdd} {gnd}")
    config: dict[str, Any] = {
        "MACROS": entries,
        "PDN_MACRO_CONNECTIONS": connections,
        "FP_PRUNE_THRESHOLD": PRUNE_THRESHOLD_UM,
    }
    if smallest < math.inf:
        # Straps no further apart than two thirds of the smallest macro, so each macro is
        # crossed by top-level straps in both directions.
        pitch = min(flow["default_pitch"], math.floor(smallest * 2 / 3))
        config["PDN_VPITCH"] = pitch
        config["PDN_HPITCH"] = pitch
    return config, used, notes
