"""wafer.space GF180MCU runs: a whole chip of your own, from the official project template.

wafer.space fabricates complete GF180MCU dies (pad ring, seal ring, ID cells) in fixed
slot sizes. Its project template wraps the user's ``chip_core`` in ``chip_top`` (the
``gf180mcu_fd_io`` pad ring, the wafer.space logo, QR-code, shuttle/project ID and marker
cells) and builds it with a pinned LibreLane development revision. Its precheck then checks
the GDS on another open_pdks revision: one top cell, origin, Metal5 limit, slot size,
density, zero-area polygons, antenna, Magic DRC and KLayout DRC.

NanoMuck pins the template and precheck by commit and SHA-256 (``targets/wafer-space``),
builds with the template's own configuration (merged into one LibreLane config, paths
rewritten, nothing else changed except the documented no-SRAM power grid), runs the
official precheck locally, and records both in the build evidence. It does not upload or
submit designs; wafer.space's own review is authoritative.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import shutil
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from nanomuckd.chip import magic_review
from nanomuckd.hdl import posix_path
from nanomuckd.models import BuildCheck
from nanomuckd.targets.tinytapeout import round_closed


@dataclass(frozen=True)
class Run:
    profile: str
    run: str
    title: str
    librelane: str  # LibreLane commit the template's flake.lock pins (checked when pinning)
    librelane_version: str
    build_pdk: str  # gf180mcu open_pdks commit the template builds with
    precheck_pdk: str  # commit the precheck checks with
    deadline: str
    fab: str


@dataclass(frozen=True)
class Domain:
    """One of the template's library sets (its Makefile's SCL/PAD/SRAM choices)."""
    scl: str
    pad: str
    sram: str
    macros: str  # nanomuck/<macros>.json, from template/librelane/macros/
    # Delay cells: OpenROAD's design repair takes them for ordinary buffers (Z = I).
    delay_cells: str
    supply: str
    volts: float  # of the cells


RUNS: dict[str, Run] = {
    run.profile: run for run in (
        Run(profile="wafer-space-gf180-run3", run="run3", title="wafer.space GF180MCU Run 3",
            librelane="f18a07aabb2dd3d6a7e3acc8c3b3621baa784a08",
            librelane_version="3.1.0.dev2",
            build_pdk="f6eeac7dad085ffcc829ccfd721f7b4ce39edcf7",
            precheck_pdk="d658698bd8bcf4e05fc7b5991a701247ba0d744c",
            deadline="2026-12-16", fab="GlobalFoundries 180 nm MCU (gf180mcuD), 1,000 dies"),
    )
}
SLOTS = ("1x1", "0p5x1", "1x0p5", "0p5x0p5")
TOP = "chip_top"
CORE = "chip_core"
SCRIPT = "ws-run.sh"
WS_DIR = "ws"  # where the template's files live inside a build's design directory
FLAKE_DIR = "ws-flake"  # the template's pinned flake.nix/flake.lock (build environment)
TOP_INSTANCE = "i_chip_core"  # chip_top's instance of the project's chip_core
DOMAINS = {
    "5v": Domain(scl="gf180mcu_fd_sc_mcu7t5v0", pad="gf180mcu_fd_io", sram="gf180mcu_fd_ip_sram",
                 macros="macros_5v.json", delay_cells="gf180mcu_fd_sc_mcu7t5v0__dly*",
                 supply="5 V core and I/O", volts=5.0),
    "3v3": Domain(scl="gf180mcu_as_sc_mcu7t3v3", pad="gf180mcu_ocd_io",
                  sram="gf180mcu_ocd_ip_sram", macros="macros_3v3.json",
                  delay_cells="gf180mcu_as_sc_mcu7t3v3__dlybuff_*",
                  supply="3.3 V core and I/O (community libraries; experimental upstream)",
                  volts=3.3),
}
KLAYOUT_WORKERS = 2
STA_WORKERS = 3
# Pads per slot (template src/slot_defines.svh): inputs, bidirectional, analog.
PADS = {"1x1": (12, 40, 2), "0p5x1": (4, 44, 6), "1x0p5": (4, 46, 4), "0p5x0p5": (4, 38, 4)}


class TargetError(ValueError):
    pass


def target_of(descriptor: dict) -> dict | None:
    target = descriptor.get("target")
    return target if target and target.get("profile") in RUNS else None


def run_of(descriptor: dict) -> Run:
    target = target_of(descriptor)
    if target is None:
        raise TargetError("The project has no wafer.space target")
    return RUNS[target["profile"]]


def slot_of(descriptor: dict) -> str:
    slot = (target_of(descriptor) or {}).get("slot", "0p5x0p5")
    if slot not in SLOTS:
        raise TargetError(f"slot must be one of {', '.join(SLOTS)}")
    return slot


def assets(run: Run) -> Path:
    package = Path(__file__).resolve().parents[1]
    packaged = package / "resources" / "targets" / "wafer-space" / run.run
    if packaged.is_dir():
        return packaged
    return Path(__file__).resolve().parents[3] / "targets" / "wafer-space" / run.run


def manifest(run: Run, verify: bool = True) -> dict[str, Any]:
    base = assets(run)
    path = base / "MANIFEST.json"
    if not path.is_file():
        raise TargetError("Pinned wafer.space assets are missing from this build")
    data = json.loads(path.read_text(encoding="utf-8"))
    if verify:
        for relative, digest in data["files"].items():
            file = base / relative
            if not file.is_file() or hashlib.sha256(file.read_bytes()).hexdigest() != digest:
                raise TargetError(f"Pinned wafer.space asset changed or missing: {relative}")
    return data


def _json(run: Run, name: str) -> Any:
    return json.loads((assets(run) / "siliconbench" / name).read_text(encoding="utf-8"))


def _rewrite(value: Any) -> Any:
    """Template paths (relative to its librelane/ folder) -> paths in the design directory."""
    if isinstance(value, str) and value.startswith("dir::"):
        path = value[len("dir::"):]
        return "dir::" + WS_DIR + "/" + (path[3:] if path.startswith("../") else path)
    if isinstance(value, list):
        return [_rewrite(item) for item in value]
    if isinstance(value, dict):
        return {key: _rewrite(item) for key, item in value.items()}
    return value


def uses_sram(descriptor: dict) -> bool:
    return bool((target_of(descriptor) or {}).get("sram", False))


SRAM_MACRO = "sram512x8m8wm1"
# Power-grid geometry per orientation, from the template's pdn_5v_sram.tcl: Metal4 strips
# on the macro's two edges, plus extra Metal4 straps across it (they replace the top-level
# straps the macro blocks).
SRAM_GRIDS = {
    "N": {"edge_pitch": 426.86, "offset": 65.93, "pitch": 50, "straps": 7},
    "S": {"edge_pitch": 426.86, "offset": 65.93, "pitch": 50, "straps": 7},
    "E": {"edge_pitch": 479.88, "offset": 46.48, "pitch": 48.48, "straps": 9},
    "W": {"edge_pitch": 479.88, "offset": 46.48, "pitch": 48.48, "straps": 9},
}


def srams_of(descriptor: dict) -> list[dict]:
    """The project's own SRAM macros (target.srams): instance paths inside chip_core."""
    srams = list((target_of(descriptor) or {}).get("srams") or [])
    if srams and uses_sram(descriptor):
        raise TargetError("use either target.sram (the template's two example SRAMs) or "
                          "target.srams (your own), not both")
    for sram in srams:
        if sram.get("orientation", "N") not in SRAM_GRIDS:
            raise TargetError(f"SRAM {sram['instance']}: orientation must be one of "
                              f"{', '.join(SRAM_GRIDS)}")
    return srams


# The macro's size in µm (gf180mcu_fd_ip_sram__sram512x8m8wm1 LEF), unrotated (N or S).
SRAM_SIZE = (431.86, 484.88)


def sram_outline(sram: dict) -> tuple[float, float, float, float]:
    """Lower-left and upper-right corner of a placed macro (E and W are rotated)."""
    width, height = SRAM_SIZE
    if sram.get("orientation", "N") in {"E", "W"}:
        width, height = height, width
    x, y = (float(value) for value in sram["location"])
    return x, y, x + width, y + height


def sram_placement_errors(descriptor: dict) -> list[str]:
    """Macros outside the slot's core area or overlapping each other. Checked before a
    build starts: the floorplan would fail (or worse, route around) much later."""
    srams = srams_of(descriptor)
    if not srams:
        return []
    core = [float(value) for value in _json(run_of(descriptor), "slots.json")[
        slot_of(descriptor)]["CORE_AREA"]]
    errors = []
    outlines = [(sram["instance"], sram_outline(sram)) for sram in srams]
    for name, (x0, y0, x1, y1) in outlines:
        if x0 < core[0] or y0 < core[1] or x1 > core[2] or y1 > core[3]:
            errors.append(f"SRAM {name} ({x0:g}, {y0:g})–({x1:g}, {y1:g}) is outside the "
                          f"core area ({core[0]:g}, {core[1]:g})–({core[2]:g}, {core[3]:g})")
    for index, (name, a) in enumerate(outlines):
        for other, b in outlines[index + 1:]:
            if a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]:
                errors.append(f"SRAM {name} overlaps {other}")
    names = [name for name, _ in outlines]
    errors += [f"SRAM instance {name} is listed twice" for name in sorted(set(names))
               if names.count(name) > 1]
    return errors


# The project's own hard blocks (target.blocks): a layout made in the project itself, an
# analog block for example, placed inside chip_core like the SRAMs. LibreLane takes each as a
# macro: the GDS goes into the chip, the LEF (outline, pins, obstructions) guides placement and
# routing, and the Verilog black box stands in for it in synthesis. Its power pins are
# vertical Metal4 straps: the default macro grid of the power grid (pdn_cfg_nosram.tcl)
# connects them to the Metal5 straps that cross the block.
BLOCK_ORIENTATIONS = ("N", "S", "E", "W", "FN", "FS", "FE", "FW")
BLOCK_FILES = {"gds": (".gds", ".gds2", ".gdsii"), "lef": (".lef",), "verilog": (".v", ".sv"),
               "spice": (".spice", ".spi", ".cir")}
_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
_INSTANCE = re.compile(r"[A-Za-z_][A-Za-z0-9_.\[\]]*")  # as target.srams


def _project_path(value: Any, what: str) -> str:
    """A file path inside the project: relative, forward slashes, no '..'."""
    if not isinstance(value, str) or not value:
        raise TargetError(f"{what}: give a file of the project")
    parts = value.split("/")
    if (value.startswith(("/", "\\")) or "\\" in value or ":" in value
            or any(part in {"", ".", ".."} for part in parts)):
        raise TargetError(f"{what}: {value} must be a path inside the project, like "
                          "layout/block.gds")
    return value


def blocks_of(descriptor: dict) -> list[dict]:
    """The project's own hard blocks (target.blocks), checked."""
    blocks = list((target_of(descriptor) or {}).get("blocks") or [])
    if blocks and uses_sram(descriptor):
        raise TargetError("use target.blocks with target.srams (your own SRAMs) or none, not "
                          "with target.sram (the template's two example SRAMs)")
    instances: list[str] = []
    files_of: dict[str, tuple] = {}
    for block in blocks:
        instance = block.get("instance")
        if not isinstance(instance, str) or not _INSTANCE.fullmatch(instance):
            raise TargetError(f"block instance {instance!r}: give its instance path inside "
                              "chip_core, like u_vref")
        cell = block.get("cell")
        if not isinstance(cell, str) or not _NAME.fullmatch(cell):
            raise TargetError(f"block {instance}: give the cell (module) name of the layout")
        for key, suffixes in BLOCK_FILES.items():
            if key == "spice" and not block.get(key):
                continue
            path = _project_path(block.get(key), f"block {instance}, {key}")
            if not path.lower().endswith(suffixes):
                raise TargetError(f"block {instance}, {key}: {path} must end in "
                                  f"{' or '.join(suffixes)}")
        location = block.get("location")
        if (not isinstance(location, list) or len(location) != 2
                or not all(isinstance(value, (int, float)) and not isinstance(value, bool)
                           and math.isfinite(value) and value >= 0 for value in location)):
            raise TargetError(f"block {instance}: location must be [x, y] in µm")
        if block.get("orientation", "N") not in BLOCK_ORIENTATIONS:
            raise TargetError(f"block {instance}: orientation must be one of "
                              f"{', '.join(BLOCK_ORIENTATIONS)}")
        power = block.get("power", ["VDD", "VSS"])
        if (not isinstance(power, list) or len(power) != 2
                or not all(isinstance(pin, str) and _NAME.fullmatch(pin) for pin in power)):
            raise TargetError(f"block {instance}: power must name its two pins, "
                              "[power, ground]")
        files = tuple(block.get(key) for key in BLOCK_FILES)
        if files_of.setdefault(cell, files) != files:
            raise TargetError(f"block cell {cell} is listed with two different sets of files")
        instances.append(instance)
    srams = {sram.get("instance") for sram in srams_of(descriptor)}
    for instance in sorted(set(instances)):
        if instances.count(instance) > 1 or instance in srams:
            raise TargetError(f"block instance {instance} is listed twice")
    return blocks


def block_files(descriptor: dict) -> set[str]:
    """Project files of the own blocks, copied into each build."""
    return {block[key] for block in blocks_of(descriptor) for key in BLOCK_FILES
            if block.get(key)}


def lef_macro(text: str, cell: str) -> str | None:
    """The MACRO section of ``cell`` in a LEF file. A pin can have the name of the cell: the END of
    a pin is not the end of the block."""
    start = re.search(rf"^\s*MACRO\s+{re.escape(cell)}\s*$", text, re.M)
    if start is None:
        return None
    pin, place = None, start.end()
    for line in text[start.end():].splitlines(keepends=True):
        words = line.split()
        if pin is None and words == ["END", cell]:
            return text[start.end():place]
        if pin is None and len(words) == 2 and words[0] == "PIN":
            pin = words[1]
        elif pin is not None and words == ["END", pin]:
            pin = None
        place += len(line)
    return None


def lef_pin_layers(macro: str, pin: str) -> set[str] | None:
    """Layers of a PIN's shapes, or None when the MACRO has no such pin."""
    match = re.search(rf"^\s*PIN\s+{re.escape(pin)}\s*$(.*?)^\s*END\s+{re.escape(pin)}\s*$",
                      macro, re.M | re.S)
    return set(re.findall(r"\bLAYER\s+(\S+)\s*;", match.group(1))) if match else None


def block_outline(block: dict, size: tuple[float, float]) -> tuple[float, float, float, float]:
    """Lower-left and upper-right corner of a placed block (E, W, FE and FW are rotated)."""
    width, height = size
    if block.get("orientation", "N") in {"E", "W", "FE", "FW"}:
        width, height = height, width
    x, y = (float(value) for value in block["location"])
    return x, y, x + width, y + height


def block_sizes(descriptor: dict, folder: Path) -> dict[str, list[float] | None]:
    """Width and height (µm) of each own block from its LEF in ``folder``; None when the
    LEF cannot be read or has no SIZE. For the floorplan of the target panel."""
    sizes: dict[str, list[float] | None] = {}
    for block in descriptor.get("target", {}).get("blocks") or []:
        if not isinstance(block, dict) or not isinstance(block.get("instance"), str):
            continue
        size = None
        try:
            text = (folder / _project_path(block.get("lef"), "lef")).read_text(
                encoding="utf-8", errors="replace")
            macro = lef_macro(text, str(block.get("cell")))
            found = re.search(r"^\s*SIZE\s+([0-9.]+)\s+BY\s+([0-9.]+)\s*;", macro or "", re.M)
            size = [float(found[1]), float(found[2])] if found else None
        except (OSError, TargetError, ValueError):
            pass
        sizes[block["instance"]] = size
    return sizes


def elsewhere(folder: Path, path: str) -> str | None:
    """Where the project has a file with the name of a missing one. Hidden folders hold the
    files of builds, not of the project."""
    name = path.rsplit("/", 1)[-1].lower()
    for here, folders, files in os.walk(folder):
        folders[:] = sorted(item for item in folders
                            if not item.startswith(".") and item != "node_modules")
        if found := next((item for item in sorted(files) if item.lower() == name), None):
            return (Path(here) / found).relative_to(folder).as_posix()
    return None


def block_placement_errors(descriptor: dict, folder: Path) -> list[str]:
    """Own blocks whose LEF (in ``folder``, the build's copy of the project files) gives no
    outline or power pins, or that lie outside the core area or over an SRAM or another
    block. Checked before a build starts."""
    blocks = blocks_of(descriptor)
    if not blocks:
        return []
    core = [float(value) for value in _json(run_of(descriptor), "slots.json")[
        slot_of(descriptor)]["CORE_AREA"]]
    srams = [(f"SRAM {sram['instance']}", sram_outline(sram)) for sram in srams_of(descriptor)]
    errors: list[str] = []
    placed: list[tuple[str, tuple[float, float, float, float]]] = []
    for block in blocks:
        name = f"block {block['instance']}"
        try:
            text = (folder / block["lef"]).read_text(encoding="utf-8", errors="replace")
        except OSError:
            there = (None if (folder / block["lef"]).exists()
                     else elsewhere(folder, block["lef"]))
            errors.append(f"{name}: {block['lef']} is not there. A file with this name is at "
                          f"{there}" if there else f"{name}: {block['lef']} cannot be read")
            continue
        macro = lef_macro(text, block["cell"])
        size = re.search(r"^\s*SIZE\s+([0-9.]+)\s+BY\s+([0-9.]+)\s*;", macro or "", re.M)
        if macro is None or size is None:
            errors.append(f"{name}: {block['lef']} has no MACRO {block['cell']} with a SIZE")
            continue
        for pin in block.get("power", ["VDD", "VSS"]):
            layers = lef_pin_layers(macro, pin)
            if layers is None:
                errors.append(f"{name}: {block['lef']} has no pin {pin}")
            elif "Metal4" not in layers:
                errors.append(f"{name}: its power pin {pin} must be a Metal4 strap (it is on "
                              f"{', '.join(sorted(layers)) or 'no layer'}); the power grid "
                              "connects Metal5 straps to the blocks' Metal4 pins")
        x0, y0, x1, y1 = outline = block_outline(block, (float(size[1]), float(size[2])))
        if x0 < core[0] or y0 < core[1] or x1 > core[2] or y1 > core[3]:
            errors.append(f"{name} ({x0:g}, {y0:g})–({x1:g}, {y1:g}) is outside the core area "
                          f"({core[0]:g}, {core[1]:g})–({core[2]:g}, {core[3]:g})")
        for other, (a0, b0, a1, b1) in srams + placed:
            if x0 < a1 and a0 < x1 and y0 < b1 and b0 < y1:
                errors.append(f"{name} overlaps {other}")
        placed.append((name, outline))
    return errors


def block_macros(descriptor: dict) -> tuple[dict[str, dict], list[str]]:
    """LibreLane MACROS entries and power connections of the own blocks."""
    macros: dict[str, dict] = {}
    connections = []
    for block in blocks_of(descriptor):
        entry = macros.setdefault(block["cell"], {
            "gds": [f"dir::{block['gds']}"], "lef": [f"dir::{block['lef']}"],
            "vh": [f"dir::{block['verilog']}"], "instances": {}})
        if block.get("spice"):
            entry["spice"] = [f"dir::{block['spice']}"]
        name = f"{TOP_INSTANCE}.{block['instance']}"
        entry["instances"][name] = {"location": [float(value) for value in block["location"]],
                                    "orientation": block.get("orientation", "N")}
        power, ground = block.get("power", ["VDD", "VSS"])
        connections.append(f"{name} VDD VSS {power} {ground}")
    return macros, connections


def pads_of(descriptor: dict) -> list[str]:
    """chip_top input ports of the slot that can carry an asynchronous input."""
    inputs, bidir, _analog = PADS[slot_of(descriptor)]
    return (["rst_n_PAD"] + [f"input_PAD[{n}]" for n in range(inputs)]
            + [f"bidir_PAD[{n}]" for n in range(bidir)])


PAD_PORTS = (  # template pad cell instance -> (chip_top port, role)
    (re.compile(r"clk_pad"), lambda m: ("clk_PAD", "clock")),
    (re.compile(r"rst_n_pad"), lambda m: ("rst_n_PAD", "reset")),
    (re.compile(r"bidir\[(\d+)\]\.pad"), lambda m: (f"bidir_PAD[{m[1]}]", "bidir")),
    (re.compile(r"inputs\[(\d+)\]\.pad"), lambda m: (f"input_PAD[{m[1]}]", "input")),
    (re.compile(r"analog\[(\d+)\]\.pad"), lambda m: (f"analog_PAD[{m[1]}]", "analog")),
    (re.compile(r"(dvdd|dvss)_pads\[(\d+)\]\.pad"),
     lambda m: (f"{m[1].upper()} {m[2]}", "io-supply")),
    (re.compile(r"(vdd|vss)_pads\[(\d+)\]\.pad"),
     lambda m: (f"{m[1].upper()} {m[2]}", "core-supply")),
)


def pad_ring(descriptor: dict) -> dict[str, list[dict[str, str]]]:
    """The slot's pad ring, side by side, from the template's PAD_<SIDE> lists. Each side is
    in increasing coordinate order (south and north left to right, east and west bottom to
    top), as the routed layout places them."""
    slot = _json(run_of(descriptor), "slots.json")[slot_of(descriptor)]
    ring: dict[str, list[dict[str, str]]] = {}
    for side in ("south", "east", "north", "west"):
        pads = []
        for cell in slot[f"PAD_{side.upper()}"]:
            cell = cell.replace("\\", "")
            for pattern, describe in PAD_PORTS:
                if match := pattern.fullmatch(cell):
                    port, role = describe(match)
                    pads.append({"cell": cell, "port": port, "role": role})
                    break
            else:
                pads.append({"cell": cell, "port": cell, "role": "other"})
        ring[side] = pads
    return ring


SLOW_WIRES = "RUN_POST_GRT_DESIGN_REPAIR"


def repair_offer(descriptor: dict) -> dict[str, str] | None:
    """The repair for slow wires, which LibreLane and the template leave off, with what it did here.
    Only an offer: a build takes it when the person has switched it on. None: the project has
    decided already, for it or against it."""
    if SLOW_WIRES in ((descriptor.get("asic") or {}).get("overrides") or {}):
        return None
    return {"setting": SLOW_WIRES, "said": (
        "The repair for slow wires after routing is off in this project. One small chip was built "
        "in this frame both ways: without it 7 pins had too slow an edge, and none with it. The "
        "build took as long as before (53 and 52 minutes). Your chip can come out differently. "
        "LibreLane calls this step experimental.")}


def status(descriptor: dict) -> dict[str, Any]:
    """Everything the IDE's wafer.space panel shows about the target itself (no jobs)."""
    target = target_of(descriptor)
    run = RUNS[target["profile"]] if target else next(iter(RUNS.values()))
    slots = _json(run, "slots.json")
    result: dict[str, Any] = {
        "profile": run.profile, "title": run.title, "deadline": run.deadline, "fab": run.fab,
        "closed": round_closed(run.deadline),
        "librelaneVersion": run.librelane_version, "buildPdk": run.build_pdk,
        "precheckPdk": run.precheck_pdk, "target": target,
        "slots": [{"name": name, "dieArea": slots[name]["DIE_AREA"],
                   "coreArea": slots[name]["CORE_AREA"],
                   "pads": dict(zip(("input", "bidir", "analog"), PADS[name], strict=True))}
                  for name in SLOTS],
        "domains": [{"name": name, "scl": domain.scl, "pad": domain.pad, "sram": domain.sram,
                     "supply": domain.supply} for name, domain in DOMAINS.items()],
        "sram": {"macro": SRAM_MACRO, "size": list(SRAM_SIZE),
                 "orientations": list(SRAM_GRIDS)},
        "errors": [],
    }
    try:
        result["assets"] = manifest(run)["sources"]
    except TargetError as error:
        result["assetsError"] = str(error)
    if target is None:
        return result
    result["repairOffer"] = repair_offer(descriptor)
    try:
        result["pads"] = pads_of(descriptor)
        result["padRing"] = pad_ring(descriptor)
        config = flow_config(descriptor)
        result["config"] = {key: config.get(key) for key in (
            "DIE_AREA", "CORE_AREA", "CLOCK_PERIOD", "STA_THREADS", "EXTRA_EXCLUDED_CELLS")}
        result["errors"] += sram_placement_errors(descriptor)
    except (TargetError, KeyError) as error:
        result["errors"].append(str(error))
    return result


def sram_pdn_tcl(srams: list[dict]) -> str:
    """Power grid for the project's SRAM macros, in the template's form (one grid per
    orientation, listing every instance with that orientation)."""
    out = ["", "# NanoMuck: power grids for the project's SRAM macros (target.srams),",
           "# with the geometry of the template's pdn_5v_sram.tcl."]
    for orientation, grid in SRAM_GRIDS.items():
        names = [f"{TOP_INSTANCE}.{sram['instance']}" for sram in srams
                 if sram.get("orientation", "N") == orientation]
        if not names:
            continue
        name = f"sram_macros_{orientation}"
        out += [
            "define_pdn_grid \\",
            "    -macro \\",
            f"    -instances \"{' '.join(names)}\" \\",
            f"    -name {name} \\",
            "    -starts_with POWER \\",
            "    -halo \"$::env(PDN_HORIZONTAL_HALO) $::env(PDN_VERTICAL_HALO)\"",
            f"add_pdn_connect -grid {name} "
            "-layers \"$::env(PDN_VERTICAL_LAYER) $::env(PDN_HORIZONTAL_LAYER)\"",
            f"add_pdn_connect -grid {name} -layers \"$::env(PDN_VERTICAL_LAYER) Metal3\"",
            f"add_pdn_stripe -grid {name} -layer Metal4 -width 2.36 -offset 1.18 "
            f"-spacing 0.28 -pitch {grid['edge_pitch']} -starts_with GROUND "
            "-number_of_straps 2",
            f"add_pdn_stripe -grid {name} -layer Metal4 -width 4.00 -offset {grid['offset']} "
            f"-spacing 0.28 -pitch {grid['pitch']} -starts_with GROUND "
            f"-number_of_straps {grid['straps']}",
        ]
    return "\n".join(out) + "\n"


def async_inputs_of(descriptor: dict) -> list[str]:
    """Input pads the project declares asynchronous to the clock (target.asyncInputs)."""
    ports = list((target_of(descriptor) or {}).get("asyncInputs") or [])
    for port in ports:
        if not re.fullmatch(r"rst_n_PAD|input_PAD\[\d+\]|bidir_PAD\[\d+\]", port):
            raise TargetError(f"asyncInputs: {port} is not an input pad of chip_top "
                              "(rst_n_PAD, input_PAD[n] or bidir_PAD[n])")
    return ports


def async_inputs_sdc(ports: list[str]) -> str:
    """Constraints appended to the template's chip_top.sdc for asynchronous inputs.

    The template times every input pad against the clock with a minimum input delay of 0.
    For a signal that can change at any time and is synchronised in the core, the hold
    (removal) check against the clock describes nothing real, and with a deep clock tree
    it cannot be met (the pad arrives before the clock does). Only that check is dropped."""
    return "\n".join([
        "",
        "# NanoMuck: inputs the project declares asynchronous to the clock",
        "# (target.asyncInputs). Each passes through a synchroniser in chip_core, so a hold",
        "# or removal check against the clock has no meaning for it. Setup stays timed.",
        f"set_false_path -hold -from [get_ports {{{' '.join(ports)}}}]",
        ""])


def domain_of(descriptor: dict) -> Domain:
    name = (target_of(descriptor) or {}).get("domain", "5v")
    if name not in DOMAINS:
        raise TargetError(f"domain must be one of {', '.join(DOMAINS)}")
    domain = DOMAINS[name]
    scl = (descriptor.get("asic") or {}).get("scl")
    if scl != domain.scl:
        raise TargetError(f"the {name} domain uses {domain.scl}; set asic.scl to it "
                          f"(found {scl})")
    return domain


def uses_cob(descriptor: dict) -> bool:
    """Chip-on-board packaging: the precheck also checks the ID cells and pad mask."""
    return bool((target_of(descriptor) or {}).get("cob", False))


def build_env(descriptor: dict) -> list[str]:
    """Environment the template's power-grid script reads (its Makefile sets it)."""
    return [f"SRAM_DEFINE=SRAM_{domain_of(descriptor).sram}"]


# The analog pad and the pad library as the build PDK (open_pdks f6eeac7) has them: its pad LEFs
# (PAD_LEFS globs libs.ref/gf180mcu_fd_io/lef) and its terminal list (gf180mcu_fd_io/config.tcl).
ANALOG_PAD = "gf180mcu_fd_io__asig_5p0"
PAD_LEF_NAMES = ("fillnc", "fill1", "fill5", "fill10", "brk2", "brk5", "cor", "dvdd", "dvss",
                 "in_c", "in_s", "bi_t", "bi_24t", "asig_5p0")
PAD_TERMINALS = (f"{ANALOG_PAD}/ASIG5V", "gf180mcu_fd_io__bi_24t/PAD", "gf180mcu_fd_io__bi_t/PAD",
                 "gf180mcu_fd_io__in_c/PAD", "gf180mcu_fd_io__in_s/PAD",
                 "gf180mcu_fd_io__dvss/DVSS", "gf180mcu_fd_io__dvdd/DVDD")


def block_pad_config() -> dict:
    """Config for chips with own blocks: the analog pad's abstract without its bond pad as a
    pin port, and the analog pads' chip pins left to the power-grid step (block_nets_tcl).

    The router needs a way in to every port of a pin it connects. The analog pad's ASIG5V pin
    has its Metal5 bond pad as one port, under the pad's own obstructions, and the router
    stopped on it (OpenROAD's detailed router failed an internal check at start-up). The
    derived abstract (siliconbench/gf180mcu_fd_io__asig_5p0.lef) makes the bond pad an
    obstruction, so a block's analog wire ends on the pad's core-side Metal2 fingers. The pad
    ring step would refuse that abstract (it places terminals on Metal5 only), so the analog
    pads leave its terminal list; the pads' GDS is unchanged."""
    lefs = [f"dir::{WS_DIR}/pads/{ANALOG_PAD}.lef" if name == "asig_5p0"
            else f"pdk_dir::libs.ref/gf180mcu_fd_io/lef/gf180mcu_fd_io__{name}.lef"
            for name in PAD_LEF_NAMES]
    # The template uses the ef library's bidirectional pad too (PAD_LEFS globs both).
    lefs.insert(lefs.index("pdk_dir::libs.ref/gf180mcu_fd_io/lef/gf180mcu_fd_io__bi_t.lef"),
                "pdk_dir::libs.ref/gf180mcu_fd_io/lef/gf180mcu_ef_io__bi_t.lef")
    return {"PAD_LEFS": lefs,
            "PAD_PLACE_IO_TERMINALS": [t for t in PAD_TERMINALS
                                       if not t.startswith(ANALOG_PAD + "/")]}


def block_nets_tcl(blocks: list[dict]) -> str:
    """OpenROAD Tcl, run in the power-grid step: the analog pads' chip pins, and the own
    blocks' analog nets as routable signal nets.

    1. Each analog pad gets its chip pin on its core-side Metal2 (place_io_terminals
       -allow_non_top_layer; see block_pad_config), and the pad's net becomes special, as
       the template's pad ring would make it. The pin is then cut to a 2 um stub just outside
       the pad, at the finger's core-facing end: a chip pin inside the pad's own pin stops
       parasitic extraction on a routed net (OpenROAD ODB-0420, "tilepin inside iterm").
       Both stream-outs draw chip pins as metal, so the stub is part of the wire.
    2. A special net is left alone by the router, so a block pin on an analog pad would stay
       unconnected: the special nets of the own blocks become plain signal nets, and "do not
       touch" keeps buffers and resizing off these analog wires. The blocks' other signal
       nets (digital inputs) stay ordinary nets; power and ground stay as they are."""
    names = " ".join(f"{{{TOP_INSTANCE}.{block['instance']}}}" for block in blocks)
    return f"""
# NanoMuck: own blocks.
# 1. The analog pads' chip pins, on the pads' core-side Metal2.
foreach inst [[ord::get_db_block] getInsts] {{
    if {{[[$inst getMaster] getName] ne "{ANALOG_PAD}"}} {{ continue }}
    set iterm [$inst findITerm ASIG5V]
    if {{$iterm == "NULL" || [$iterm getNet] == "NULL"}} {{ continue }}
    place_io_terminals -allow_non_top_layer "[$inst getName]/ASIG5V"
    set die [[ord::get_db_block] getDieArea]
    set cx [expr {{([$die xMin] + [$die xMax]) / 2}}]
    set cy [expr {{([$die yMin] + [$die yMax]) / 2}}]
    set stub [expr {{2 * [[ord::get_db_block] getDbUnitsPerMicron]}}]
    foreach bterm [[$iterm getNet] getBTerms] {{
        foreach bpin [$bterm getBPins] {{
            set box [lindex [$bpin getBoxes] 0]
            set layer [$box getTechLayer]
            lassign [list [$box xMin] [$box yMin] [$box xMax] [$box yMax]] x1 y1 x2 y2
            if {{$y2 - $y1 >= $x2 - $x1}} {{
                if {{abs($y1 - $cy) < abs($y2 - $cy)}} {{
                    set stub_box [list $x1 [expr {{$y1 - $stub}}] $x2 $y1]
                }} else {{
                    set stub_box [list $x1 $y2 $x2 [expr {{$y2 + $stub}}]]
                }}
            }} else {{
                if {{abs($x1 - $cx) < abs($x2 - $cx)}} {{
                    set stub_box [list [expr {{$x1 - $stub}}] $y1 $x1 $y2]
                }} else {{
                    set stub_box [list $x2 $y1 [expr {{$x2 + $stub}}] $y2]
                }}
            }}
            odb::dbBPin_destroy $bpin
            set bpin [odb::dbBPin_create $bterm]
            odb::dbBox_create $bpin $layer {{*}}$stub_box
            $bpin setPlacementStatus FIRM
            puts "\\[nanomuck\\] [$bterm getName]: chip pin [$layer getName] $stub_box"
        }}
    }}
}}
# 2. The own blocks' analog nets become plain signal nets, not to be touched.
foreach nanomuck_inst {{{names}}} {{
    set inst [[ord::get_db_block] findInst $nanomuck_inst]
    if {{$inst == "NULL"}} {{
        error "\\[nanomuck\\] own block $nanomuck_inst is not in the design"
    }}
    foreach iterm [$inst getITerms] {{
        set net [$iterm getNet]
        if {{$net == "NULL" || [$net getSigType] != "SIGNAL" || ![$net isSpecial]}} {{
            continue
        }}
        puts "\\[nanomuck\\] [$net getName]: now a signal net ($nanomuck_inst)"
        $net clearSpecial
        $net clearWildConnected
        foreach other [$net getITerms] {{ $other clearSpecial }}
        $net setDoNotTouch 1
    }}
}}
"""


def stage_design(descriptor: dict, design_dir: Path) -> None:
    """Copy the pinned template files a build needs into ``design_dir/ws``."""
    run = run_of(descriptor)
    base = assets(run)
    destination = design_dir / WS_DIR
    shutil.rmtree(destination, ignore_errors=True)
    template = base / "template"
    for folder, target in (("librelane", ""), ("ip", "ip"), ("src", "src")):
        shutil.copytree(template / folder, destination / target, dirs_exist_ok=True)
    (destination / "src" / "chip_core.sv").unlink()  # the project supplies chip_core
    flake = design_dir / FLAKE_DIR
    flake.mkdir(parents=True, exist_ok=True)
    for name in ("flake.nix", "flake.lock"):
        shutil.copy2(template / name, flake / name)
    shutil.copy2(base / "siliconbench" / "pdn_cfg_nosram.tcl",
                 destination / "pdn" / "pdn_cfg_nosram.tcl")
    srams = srams_of(descriptor)
    nosram = (base / "siliconbench" / "pdn_cfg_nosram.tcl").read_text(encoding="utf-8")
    if srams:
        (destination / "pdn" / "pdn_cfg_srams.tcl").write_text(
            nosram + sram_pdn_tcl(srams), encoding="utf-8")
    if blocks := blocks_of(descriptor):
        grid = nosram + (sram_pdn_tcl(srams) if srams else "")
        (destination / "pdn" / "pdn_cfg_blocks.tcl").write_text(
            grid + block_nets_tcl(blocks), encoding="utf-8", newline="\n")
        (destination / "pads").mkdir(parents=True, exist_ok=True)
        shutil.copy2(base / "siliconbench" / f"{ANALOG_PAD}.lef",
                     destination / "pads" / f"{ANALOG_PAD}.lef")
    ports = async_inputs_of(descriptor)
    if ports:
        sdc = destination / "chip_top.sdc"
        with sdc.open("a", encoding="utf-8", newline="\n") as handle:
            handle.write(async_inputs_sdc(ports))
    # Most slot files give the slot to the tools as well (VERILOG_DEFINES), so it is defined here
    # only when it is not there yet: twice is a warning of Verilator.
    define = f"SLOT_{slot_of(descriptor).upper()}"
    (destination / "src" / "generated_defines.svh").write_text(
        "// Written by NanoMuck (the template's Makefile writes the same defines)\n"
        f"`ifndef {define}\n`define {define}\n`endif\n"
        f"`define SRAM_{domain_of(descriptor).sram}\n",
        encoding="utf-8")


def flow_config(descriptor: dict) -> dict[str, Any]:
    """The template's slot, macro and main configuration, merged in the order its Makefile
    passes them, with the project's core and documented user-tunable values."""
    run = run_of(descriptor)
    slot = slot_of(descriptor)
    domain = domain_of(descriptor)
    srams_of(descriptor)  # validates target.srams (and that it is not combined with sram)
    async_inputs_of(descriptor)  # validates target.asyncInputs
    if problems := sram_placement_errors(descriptor):
        raise TargetError("; ".join(problems))
    # An SDC of the module chip_core would take the place of the frame's chip_top.sdc. Its clock
    # is a port of the core and not the clock pad, so the chip would be built without a clock.
    if sdc := descriptor["asic"].get("sdc"):
        raise TargetError(f"leave the field asic.sdc empty (now {sdc}): the frame of wafer.space "
                          "brings the timing rules of the whole chip, chip_top.sdc")
    config: dict[str, Any] = {}
    for part in (_json(run, "slots.json")[slot], _json(run, domain.macros),
                 _json(run, "config.json")):
        config.update(part)
    config = _rewrite(config)
    # The slots start the core at 442, 442, between two places for a cell. OpenROAD moves the
    # corner to the next one and warns. This is that place: 790 cells of 0.56 and 113 rows of 3.92.
    if config["CORE_AREA"][:2] == [442, 442]:
        config["CORE_AREA"] = [442.4, 442.96, *config["CORE_AREA"][2:]]
    # The frame of an own block comes in with its macro (block_macros), never a second time here.
    frames = {block["verilog"] for block in blocks_of(descriptor)}
    config["VERILOG_FILES"] = [f"dir::{WS_DIR}/src/{TOP}.sv"] + [
        f"dir::{path}" for path in descriptor["design"]["sources"]
        if posix_path(path) not in frames]
    config["VERILOG_INCLUDE_DIRS"] = [f"dir::{WS_DIR}/src"]
    if not uses_sram(descriptor):
        template_macros = config["MACROS"]
        config["MACROS"] = {name: macro for name, macro in template_macros.items()
                            if not name.startswith(domain.sram)}
        config.pop("PDN_MACRO_CONNECTIONS", None)
        config["PDN_CFG"] = f"dir::{WS_DIR}/pdn/pdn_cfg_nosram.tcl"
        srams = srams_of(descriptor)
        if srams:
            # The project's own SRAM macros: the template's macro views (GDS, LEF, Liberty,
            # blackbox), the project's instances and placement, power connections and a
            # power grid generated in the template's form.
            cell = f"{domain.sram}__{SRAM_MACRO}"
            entry = dict(template_macros[cell])
            entry["instances"] = {
                f"{TOP_INSTANCE}.{sram['instance']}": {
                    "location": sram["location"],
                    "orientation": sram.get("orientation", "N")}
                for sram in srams}
            config["MACROS"][cell] = entry
            config["PDN_MACRO_CONNECTIONS"] = [
                f"{TOP_INSTANCE}.{sram['instance']} VDD VSS VDD VSS" for sram in srams]
            config["PDN_CFG"] = f"dir::{WS_DIR}/pdn/pdn_cfg_srams.tcl"
    if blocks_of(descriptor):
        # The project's own hard blocks, added to the template's macros (ID cells, logo).
        macros, connections = block_macros(descriptor)
        for cell in macros:
            if cell in config["MACROS"]:
                raise TargetError(f"block cell {cell} has the name of a macro of the template")
        config["MACROS"].update(macros)
        config["PDN_MACRO_CONNECTIONS"] = (list(config.get("PDN_MACRO_CONNECTIONS") or [])
                                           + connections)
        # The template's grid (with the SRAM grids, if any) plus the block nets' section.
        config["PDN_CFG"] = f"dir::{WS_DIR}/pdn/pdn_cfg_blocks.tcl"
        config.update(block_pad_config())
    # The template runs one KLayout worker per hardware thread ("max"). That is a resource
    # setting, not a rule: 24 workers exceeded the managed runtime's memory and the kernel
    # stopped KLayout DRC; on the 1x1 RISC-V tutorial each worker took about 1.8 GB and four
    # left the runtime swapping for hours. Same decks and variant, at most KLAYOUT_WORKERS
    # in parallel.
    for key in ("KLAYOUT_DRC_OPTIONS", "KLAYOUT_ANTENNA_OPTIONS", "KLAYOUT_DENSITY_OPTIONS"):
        if isinstance(config.get(key), dict) and config[key].get("workers") == "max":
            config[key] = {**config[key], "workers": KLAYOUT_WORKERS}
    # Post-route STA runs one OpenSTA process per timing corner, as many at once as there
    # are hardware threads (STA_THREADS unset). On the RISC-V tutorial (~50k cells, 16 SRAM
    # macros) each took about 0.8 GB and nine at once exceeded the managed runtime's memory.
    # Same corners and reports, at most STA_WORKERS in parallel.
    config["STA_THREADS"] = STA_WORKERS
    # OpenROAD's design repair (fanout, wire length) inserted 2,900 delay cells as ordinary
    # buffers on the Chip Lab, which broke setup at the slow corner (-1.04 ns). Excluded,
    # repair uses buffers: setup +3.99 ns at ss/125 C, hold met everywhere (one hold buffer).
    config["EXTRA_EXCLUDED_CELLS"] = [domain.delay_cells]
    asic = descriptor["asic"]
    config["CLOCK_PERIOD"] = asic["clock"]["periodNs"]
    for key in ("PL_TARGET_DENSITY_PCT", "PL_RESIZER_HOLD_SLACK_MARGIN",
                "GRT_RESIZER_HOLD_SLACK_MARGIN"):
        if key in (asic.get("tuning") or {}):
            config[key] = asic["tuning"][key]
    return config


def is_pad_pin(pin: str) -> bool:
    """A pin of the template's pad ring: a chip_top port (``bidir_PAD[3]``) or a pin of a
    pad cell instance (``bidir[3].pad/PAD``, ``clk_pad/Y``)."""
    owner = pin.split("/", 1)[0].replace("\\", "")
    return bool(re.fullmatch(r"\w+_PAD(\[\d+\])?", pin)
                or re.fullmatch(r"(\w+\[\d+\]\.pad|clk_pad|rst_n_pad)", owner))


# max_capacitance (pF) of the pad cells' own pins in the Liberty files of gf180mcu_fd_io at
# RUNS' build_pdk, the same in all 12 corners: the bond pad of bi_24t, and the core side Y.
PAD_LIBRARY = "gf180mcu_fd_io"
PAD_LIBRARY_PDK = "f6eeac7dad085ffcc829ccfd721f7b4ce39edcf7"
PAD_MAX_CAPACITANCE = {"PAD": 50.0, "Y": 0.5}


def pad_load_limit(descriptor: dict) -> Callable[[str], float | None]:
    """The load in pF that the pad library allows at a pin of the pad ring.

    LibreLane puts one general limit for core cells on the whole chip (0.2 pF), and the bond
    pads are always above it: the pad cell alone has 3.5 pF. Infinite at input pads, where
    something outside the chip drives; None where this library's limit is not known."""
    known = (domain_of(descriptor).pad == PAD_LIBRARY
             and run_of(descriptor).build_pdk == PAD_LIBRARY_PDK)

    def limit(pin: str) -> float | None:
        if not known or not is_pad_pin(pin):
            return None
        owner, _, name = pin.partition("/")
        if name == "Y":
            return PAD_MAX_CAPACITANCE["Y"]
        if name not in {"", "PAD"}:
            return None
        if re.match(r"(input_PAD|rst_n_PAD|clk_PAD|input\\?\[|rst_n_pad$|clk_pad$)", owner):
            return math.inf
        if re.match(r"(bidir_PAD\[|bidir\\?\[)", owner):
            return PAD_MAX_CAPACITANCE["PAD"]
        return None
    return limit


def tied_off_outputs(netlist: str) -> set[str]:
    """Bidirectional pads of chip_top whose output enable the final netlist ties low.

    A pad the design does not use gets constant controls from chip_core; synthesis turns
    them into tie cells. With OE tied low the pad never drives, so OpenSTA reports its port
    as an unconstrained endpoint although there is nothing to time. This reads that from
    the routed netlist itself: the OE net must be driven by a tie-low cell (or 1'b0)."""
    low = set(re.findall(r"__tiel\s+\S+\s*\(\s*\.ZN\(\s*([^\s)]+)\s*\)\s*\)", netlist))
    tied = set()
    for index, oe in re.findall(r"gf180mcu_\w+__bi_\w+\s+\\bidir\[(\d+)\]\.pad\s*\("
                                r"[^;]*?\.OE\(\s*([^\s)]+)\s*\)", netlist):
        if oe in low or oe == "1'b0":
            tied.add(f"bidir_PAD[{index}]")
    return tied


def constant_outputs(netlist: str) -> set[str]:
    """Bidirectional pads of chip_top that hold one level for good.

    Their output enable and their data are both constant in the final netlist: driven by a
    tie-low or a tie-high cell, or written as 1'b0 or 1'b1. Nothing changes at such a pad, so
    there is nothing to time. One of the two alone is no proof."""
    constant = {"1'b0", "1'b1",
                *re.findall(r"__tiel\s+\S+\s*\(\s*\.ZN\(\s*([^\s)]+)\s*\)\s*\)", netlist),
                *re.findall(r"__tieh\s+\S+\s*\(\s*\.Z\(\s*([^\s)]+)\s*\)\s*\)", netlist)}
    fixed = set()
    for index, pins in re.findall(r"gf180mcu_\w+__bi_\w+\s+\\bidir\[(\d+)\]\.pad\s*\(([^;]*);",
                                  netlist):
        nets = dict(re.findall(r"\.(A|OE)\(\s*([^\s)]+)\s*\)", pins))
        if nets.get("A") in constant and nets.get("OE") in constant:
            fixed.add(f"bidir_PAD[{index}]")
    return fixed


def _final_netlist(run_dir: Path) -> str:
    try:
        return (run_dir / "final" / "nl" / f"{TOP}.nl.v").read_text(encoding="utf-8",
                                                                    errors="replace")
    except OSError:
        return ""


def tied_off_outputs_of(run_dir: Path) -> set[str]:
    """``tied_off_outputs`` of a finished build (its final netlist); empty if missing."""
    return tied_off_outputs(_final_netlist(run_dir))


FRAME_CELLS = "gf180mcu_ws_ip__"  # the template's logo, marker and codes: pictures, no circuit


def macros_without_registers(run_dir: Path) -> tuple[int, tuple[str, ...]]:
    """How many macros of a build bring no register that OpenSTA could time, and the own blocks
    among them, which have no timing file. (0, ()) as soon as there is any other macro."""
    count, blocks = 0, []
    try:
        placed = json.loads((run_dir / "resolved.json").read_text(encoding="utf-8"))["MACROS"]
        for cell, entry in placed.items():
            if not cell.startswith(FRAME_CELLS):
                if entry.get("lib"):
                    return 0, ()
                blocks.append(cell)
            count += len(entry["instances"])
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return 0, ()
    return count, tuple(blocks)


@dataclass(frozen=True)
class PadExemption:
    """``constraint_exemption`` with the pads that one build's final netlist proves."""

    tied: frozenset[str]
    constant: frozenset[str]
    macros: tuple[int, tuple[str, ...]] = (0, ())  # see macros_without_registers
    # What to do about the rest: the project has no timing file of its own to put them in.
    advice: str = ("Set bidir_oe to 0 for pads without a job. The frame brings the other timing "
                   "rules.")

    def __call__(self, what: str, item: str) -> str | None:
        return constraint_exemption(what, item, self.tied, self.constant)


def exemption_of(run_dir: Path) -> PadExemption:
    netlist = _final_netlist(run_dir)
    return PadExemption(frozenset(tied_off_outputs(netlist)),
                        frozenset(constant_outputs(netlist)), macros_without_registers(run_dir))


def constraint_exemption(what: str, item: str,
                         tied: frozenset[str] | set[str] = frozenset(),
                         constant: frozenset[str] | set[str] = frozenset()) -> str | None:
    """Template ports that carry no digital timing, so OpenSTA's check_setup lists them.

    The template's chip_top.sdc times every digital pad path; these remain by design:
    the analog pads; clk_PAD, whose clock is created on the pad cell's output
    (CLOCK_NET clk_pad/Y); the output side of input-only pads, which chip_top declares
    inout; and bidirectional pads in ``tied``, whose output enable the final netlist ties
    low (``tied_off_outputs``), or in ``constant``, which it holds at one level
    (``constant_outputs``). Anything else (a core register, a bidirectional pad the
    design drives) is not exempt."""
    if re.fullmatch(r"analog_PAD\[\d+\]", item):
        return "analog pads carry no digital timing"
    if item == "clk_PAD":
        return "the clock source (the clock is defined on the pad cell output clk_pad/Y)"
    if what == "unconstrained endpoints" and re.fullmatch(r"input_PAD\[\d+\]|rst_n_PAD", item):
        return "input-only pads: chip_top declares them inout, but nothing drives them out"
    if what == "unconstrained endpoints" and item in tied:
        return ("unused bidirectional pads: the final netlist ties their output enable low "
                "(tie cell), so they never drive")
    if what == "unconstrained endpoints" and item in constant:
        return ("pads that hold a fixed level: the final netlist ties their output enable and "
                "their data (tie cells), so there is nothing to time")
    return None


def build_digest(descriptor: dict) -> str:
    target = {key: value for key, value in (target_of(descriptor) or {}).items()
              if key not in {"info"}}
    relevant = {"design": descriptor.get("design"), "asic": descriptor.get("asic"),
                "target": target}
    return hashlib.sha256(json.dumps(relevant, sort_keys=True).encode()).hexdigest()


def target_checks(run_dir: Path, descriptor: dict) -> dict[str, BuildCheck]:
    """Slot requirements checked against the real build outputs."""
    run = run_of(descriptor)
    slot = slot_of(descriptor)
    expected = [float(value) for value in _json(run, "slots.json")[slot]["DIE_AREA"]]
    resolved: dict[str, Any] = {}
    try:
        resolved = json.loads((run_dir / "resolved.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        pass
    die = resolved.get("DIE_AREA")
    status = "missing" if die is None else (
        "passed" if [float(value) for value in die] == expected else "failed")
    return {"ws_slot": BuildCheck(
        id="ws_slot", label=f"wafer.space {slot} slot size", status=status,
        detail=f"DIE_AREA {die} (required {expected}, seal ring included).")}


def magic_check(review: magic_review.Review | None, count: int) -> BuildCheck:
    """Magic's findings on the finished chip, judged one by one (chip/magic_review.py)."""
    if review is not None and not review.blocking:
        return BuildCheck(id="magic_drc", label="Magic DRC", status="passed", value=0,
                          detail=f"0 real findings; {len(review.false_alarms)} false alarm(s). "
                                 f"{magic_review.false_alarm_text(len(review.false_alarms))}. "
                                 "There is nothing to fix.")
    return BuildCheck(id="magic_drc", label="Magic DRC", status="failed",
                      value=count if review is None else review.blocking,
                      detail=magic_review.blocking_text(review))


def _precheck_steps(run_dir: Path | None) -> tuple[list[str], str]:
    """The precheck's steps in order, and its flow.log."""
    if run_dir is None or not run_dir.is_dir():
        return [], ""
    steps = [path.name.split("-", 1)[1] for path in sorted(
        (path for path in run_dir.iterdir() if path.is_dir() and path.name[:1].isdigit()),
        key=lambda path: int(path.name.split("-", 1)[0]))]
    try:
        return steps, (run_dir / "flow.log").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return steps, ""


def precheck_magic_warnings(run_dir: Path | None, returncode: int) -> int:
    """How many Magic findings the precheck warns about although it ran to its end and every
    other check is clear. wafer.space accepts such a chip: Magic findings are only a warning
    there. 0 in every other case."""
    steps, flow_log = _precheck_steps(run_dir)
    checkers = [step for step in steps if step.startswith("checker-")]
    cleared = sum(1 for line in flow_log.splitlines() if " clear." in line)
    warned = re.findall(r"^\s*(\d+) Magic DRC errors? found", flow_log, re.MULTILINE)
    if (returncode == 0 and steps and steps[-1] == "klayout-writelayout"
            and {"checker-magicdrc", "checker-klayoutdrc"} <= set(checkers)
            and "Check for Magic DRC errors clear." not in flow_log
            and "Check for KLayout DRC errors clear." in flow_log
            and cleared == len(checkers) - 1 and len(warned) == 1):
        return int(warned[0])
    return 0


def precheck_check(log_tail: str, returncode: int, run_dir: Path | None,
                   review: magic_review.Review | None = None) -> BuildCheck:
    """The official precheck's verdict, from its own run directory.

    It runs its checks in order and stops at the first failure. It passed only if the
    process exited 0, the final step (writing the checked layout) ran, and every checker
    step reported its check clear in the precheck's flow.log. Magic findings are only a
    warning for wafer.space; here they must all be proven false alarms (``review``)."""
    label = "wafer.space official precheck"
    steps, flow_log = _precheck_steps(run_dir)
    checkers = [step for step in steps if step.startswith("checker-")]
    cleared = sum(1 for line in flow_log.splitlines() if " clear." in line)
    if (returncode == 0 and steps and steps[-1] == "klayout-writelayout"
            and checkers and cleared >= len(checkers)):
        return BuildCheck(id="ws_precheck", label=label, status="passed", value=0,
                          detail=f"All {len(steps)} precheck steps ran and all {len(checkers)} "
                                 f"checks are clear: {', '.join(steps)}.")
    if warned := precheck_magic_warnings(run_dir, returncode):
        others = (f"wafer.space's precheck ran to its end ({len(steps)} steps) and its other "
                  f"{len(checkers) - 1} checks are clear.")
        if (review is not None and not review.blocking
                and len(review.false_alarms) == warned):
            return BuildCheck(id="ws_precheck", label=label, status="passed", value=0,
                              detail=f"{others} It also warns about {warned} finding(s) of "
                                     "Magic, all false alarms: "
                                     f"{magic_review.false_alarm_text(warned)}.")
        real = review.blocking if review is not None else warned
        return BuildCheck(id="ws_precheck", label=label, status="failed", value=real,
                          detail=f"{others} It warns about {warned} finding(s) of Magic but "
                                 "would still take the chip. NanoMuck is stricter. "
                                 + magic_review.blocking_text(review))
    failure = next((line.strip() for line in reversed(log_tail.splitlines())
                    if "precheck failed" in line.lower() or "ERROR" in line), "")
    if not steps:
        said = f"The precheck stopped (exit {returncode}) before its first step."
    else:
        last = steps[-1] == "klayout-writelayout"
        # With every check clear, or only the warning of Magic, the last step itself failed.
        found = last and (not returncode or cleared < len(checkers)
                          and not precheck_magic_warnings(run_dir, 0))
        said = ("The precheck ran to its end and found a problem"
                + (f" (exit {returncode})" if returncode else "") if found else
                f"The precheck stopped (exit {returncode}) "
                f"{'at its last step,' if last else 'after'} {steps[-1]}")
        said += f": {cleared} of {len(checkers)} checks are clear."
    return BuildCheck(id="ws_precheck", label=label, status="failed",
                      detail=f"{said} {failure[:300]}".rstrip())
