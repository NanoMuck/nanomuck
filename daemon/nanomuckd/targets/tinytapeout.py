"""Tiny Tapeout digital tiles: maintained, pinned submission targets, one profile per shuttle.

Tiny Tapeout supplies the pad ring, power-on behaviour and seal ring; a project is one or
more digital tiles with a fixed interface. The official GDS build and precheck run in the
project's GitHub Actions (``TinyTapeout/tt-gds-action@<shuttle>``).

Each profile pins the shuttle's template repository and the tt-support-tools files
(tile sizes, tile DEF pin templates) by commit and SHA-256. NanoMuck builds the tile
locally with Tiny Tapeout's own merged configuration (the template's ``src/config.json``
plus what ``tt_tool.py --create-user-config`` adds for that process: tile die area, DEF pin
template, ``VPWR``/``VGND``, the top routing layer and the process's library overrides),
checks the profile requirements against the real outputs, runs the official precheck on
the precheck's own PDK revision, and exports a repository in the official template
layout. It does not submit designs, reserve slots or replace the GitHub runs.
"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from typing import Any

from nanomuckd.models import BuildCheck


@dataclass(frozen=True)
class Shuttle:
    profile: str
    shuttle: str
    title: str  # e.g. "SKY130"
    pdk: str
    scl: str
    tech: str  # tt-support-tools tech directory
    def_suffix: str  # tt_block_<tiles>_<suffix>.def
    tiles: tuple[str, ...]
    top_metal: str  # RT_MAX_LAYER and the layer the tile's power stripes use
    reserved_metal: str  # used by the shuttle's top-level grid; never in a tile
    librelane: str
    build_pdk: str  # PDK revision the official GDS action builds with
    precheck_pdk: str  # PDK revision the official precheck action installs
    tt_args: str = ""  # tt_tool.py process flag
    extra_config: dict[str, Any] = field(default_factory=dict)
    deadline: str | None = None
    fab: str = ""
    netlist: str = "pnl"  # the gate-level netlist the GDS action submits: final/<netlist>


GF180_LIB = "pdk_dir::libs.ref/gf180mcu_fd_sc_mcu7t5v0/lib/gf180mcu_fd_sc_mcu7t5v0__"
SHUTTLES: dict[str, Shuttle] = {
    shuttle.profile: shuttle for shuttle in (
        Shuttle(
            profile="tinytapeout-sky130-ttsky26d", shuttle="ttsky26d", title="SKY130",
            pdk="sky130A", scl="sky130_fd_sc_hd", tech="sky130A", def_suffix="pg",
            tiles=("1x1", "1x2", "2x2", "3x2", "4x2", "6x2", "8x2"), top_metal="met4",
            reserved_metal="met5", librelane="3.0.14",
            build_pdk="8afc8346a57fe1ab7934ba5a6056ea8b43078e71",
            precheck_pdk="0536d02d875c8f67dd7cca3902ac457e62f20005",
            deadline="2026-11-30", fab="ChipFoundry SkyWater 130 nm"),
        Shuttle(
            profile="tinytapeout-gf180-ttgf26c", shuttle="ttgf26c", title="GF180MCU",
            pdk="gf180mcuD", scl="gf180mcu_fd_sc_mcu7t5v0", tech="gf180mcuD",
            def_suffix="pgvdd", tiles=("1x1", "1x2", "2x2", "3x2", "3x4", "4x2", "4x4"),
            top_metal="Metal4", reserved_metal="Metal5", librelane="3.0.14",
            build_pdk="54435919abffb937387ec956209f9cf5fd2dfbee",
            precheck_pdk="e8daeda73ca8f5814dbc0b11d1d05802251a3750", tt_args="--gf",
            # tt-support-tools GF180MCUDTech.librelane_config: 3.3 V libraries and corners.
            extra_config={
                "VDD_PIN_VOLTAGE": 3.3,
                "LIB_SYNTH": f"{GF180_LIB}tt_025C_3v30.lib",
                "LIB_FASTEST": f"{GF180_LIB}ff_n40C_3v60.lib",
                "LIB_SLOWEST": f"{GF180_LIB}ss_125C_3v00.lib",
                "DEFAULT_CORNER": "nom_tt_025C_3v30",
                "STA_CORNERS": [f"{kind}_{corner}" for kind in ("nom", "min", "max")
                                for corner in ("tt_025C_3v30", "ss_125C_3v00",
                                               "ff_n40C_3v60")],
                "LIB": {f"*_{corner}": [f"{GF180_LIB}{corner}.lib"]
                        for corner in ("tt_025C_3v30", "ss_125C_3v00", "ff_n40C_3v60")},
            },
            deadline="2026-12-07", fab="wafer.space GlobalFoundries 180 nm (Run 3)"),
        Shuttle(
            # The shuttle's own repository (TinyTapeout/tinytapeout-ihp-27a) takes
            # ihp-sg13cmos5l tiles only, although the template also names ihp-sg13g2.
            profile="tinytapeout-ihp-ttihp27a", shuttle="ttihp27a", title="IHP SG13CMOS5L",
            pdk="ihp-sg13cmos5l", scl="sg13cmos5l_stdcell", tech="ihp-sg13cmos5l",
            def_suffix="pgvdd", tiles=("1x1", "1x2", "2x2", "3x2", "3x4", "4x2", "4x4", "5x4",
                                       "6x2", "6x4", "8x2", "8x4"),
            top_metal="Metal4", reserved_metal="TopMetal1", librelane="3.1.0rc1",
            build_pdk="e73adb4045731ddec21634146d536380057f6a26",
            precheck_pdk="e73adb4045731ddec21634146d536380057f6a26",
            tt_args="--pdk ihp-sg13cmos5l", deadline="2027-03-08",
            fab="IHP SG13CMOS5L 130 nm", netlist="nl"),
    )
}
DEFAULT = SHUTTLES["tinytapeout-sky130-ttsky26d"]
# Back-compatible names for the default (SKY130) profile.
PROFILE = DEFAULT.profile
SHUTTLE = DEFAULT.shuttle
TILES = DEFAULT.tiles
INTERFACE: dict[str, tuple[str, int]] = {
    "ui_in": ("input", 8), "uo_out": ("output", 8), "uio_in": ("input", 8),
    "uio_out": ("output", 8), "uio_oe": ("output", 8), "ena": ("input", 1),
    "clk": ("input", 1), "rst_n": ("input", 1),
}
USER_TUNABLE = ("CLOCK_PERIOD", "PL_TARGET_DENSITY_PCT", "PL_RESIZER_HOLD_SLACK_MARGIN",
                "GRT_RESIZER_HOLD_SLACK_MARGIN")
DEF_DIR = "target/tinytapeout"


# The texts of a project by the labels they have in the Tiny Tapeout window.
INFO_LABELS = {"title": "Title", "author": "Author", "description": "One-line description"}
NO_AUTHOR = f"{INFO_LABELS['author']} is empty"
NO_ASIC = ("The settings of the chip build are missing. Add them in Project settings under "
           "Digital ASIC build")
NO_DESIGN = "The project has no Verilog design. Add it in Project settings under RTL inputs"


class TargetError(ValueError):
    pass


def round_closed(deadline: str | None, today: date | None = None) -> bool:
    """Whether the last day to hand in has passed. On that day itself the round is still open."""
    return bool(deadline) and (today or date.today()).isoformat() > deadline


def rounds() -> list[dict[str, Any]]:
    """Every shuttle, with what a project needs to become one of its tiles."""
    return [{"profile": item.profile, "shuttle": item.shuttle, "process": item.title,
             "deadline": item.deadline, "pdk": item.pdk, "scl": item.scl,
             "tiles": list(item.tiles)} for item in SHUTTLES.values()]


def _part(descriptor: dict, name: str) -> dict:
    """A part of the project file that the tile cannot do without."""
    if part := descriptor.get(name):
        return part
    raise TargetError({"asic": NO_ASIC, "design": NO_DESIGN}[name])


def shuttle_of(descriptor: dict) -> Shuttle:
    target = target_of(descriptor)
    if target is None:
        raise TargetError("The project has no Tiny Tapeout target")
    return SHUTTLES[target["profile"]]


def assets(shuttle: Shuttle = DEFAULT) -> Path:
    """Pinned assets, bundled under resources/ in the packaged app."""
    package = Path(__file__).resolve().parents[1]
    packaged = package / "resources" / "targets" / "tinytapeout" / shuttle.shuttle
    if packaged.is_dir():
        return packaged
    return Path(__file__).resolve().parents[3] / "targets" / "tinytapeout" / shuttle.shuttle


def manifest(verify: bool = True, shuttle: Shuttle = DEFAULT) -> dict[str, Any]:
    """MANIFEST.json; with ``verify`` every pinned file must match its recorded SHA-256."""
    base = assets(shuttle)
    path = base / "MANIFEST.json"
    if not path.is_file():
        raise TargetError("Pinned Tiny Tapeout assets are missing from this build")
    data = json.loads(path.read_text(encoding="utf-8"))
    if verify:
        for relative, digest in data["files"].items():
            file = base / relative
            if not file.is_file() or hashlib.sha256(file.read_bytes()).hexdigest() != digest:
                raise TargetError(f"Pinned Tiny Tapeout asset changed or missing: {relative}")
    return data


def target_of(descriptor: dict) -> dict | None:
    target = descriptor.get("target")
    return target if target and target.get("profile") in SHUTTLES else None


def tile_area(tiles: str, shuttle: Shuttle = DEFAULT) -> list[float]:
    text = (assets(shuttle) / "support" / "tech" / shuttle.tech / "tile_sizes.yaml").read_text(
        encoding="utf-8")
    for line in text.splitlines():
        match = re.match(r'\s*"?([0-9]+x[0-9]+)"?\s*:\s*"([^"]+)"', line)
        if match and match[1] == tiles:
            return [float(value) for value in match[2].split()]
    raise TargetError(f"Unknown Tiny Tapeout tile size {tiles}")


def def_name(tiles: str, shuttle: Shuttle = DEFAULT) -> str:
    return f"tt_block_{tiles}_{shuttle.def_suffix}.def"


def def_template(tiles: str, shuttle: Shuttle = DEFAULT) -> Path:
    return assets(shuttle) / "support" / "tech" / shuttle.tech / "def" / def_name(tiles, shuttle)


def template_config(shuttle: Shuttle = DEFAULT) -> dict[str, Any]:
    """The template's src/config.json without its comment entries."""
    text = (assets(shuttle) / "template" / "src" / "config.json").read_text(encoding="utf-8")
    pairs = json.loads(text, object_pairs_hook=list)
    return {key: value for key, value in pairs if key != "//"}


def tool_config(descriptor: dict) -> dict[str, Any]:
    """What ``tt_tool.py --create-user-config`` sets. It replaces the same keys of the
    project's src/config.json."""
    shuttle = shuttle_of(descriptor)
    tiles = (target_of(descriptor) or {}).get("tiles", "1x1")
    if tiles not in shuttle.tiles:
        raise TargetError(f"Tiles must be one of {', '.join(shuttle.tiles)}")
    design = _part(descriptor, "design")
    return {
        "DESIGN_NAME": design["top"],
        "VERILOG_FILES": [f"dir::{path}" for path in design["sources"]],
        "DIE_AREA": tile_area(tiles, shuttle),
        "FP_DEF_TEMPLATE": f"dir::{DEF_DIR}/{def_name(tiles, shuttle)}",
        "VDD_PIN": "VPWR",
        "GND_PIN": "VGND",
        "RT_MAX_LAYER": shuttle.top_metal,
        **shuttle.extra_config,
    }


def flow_config(descriptor: dict) -> dict[str, Any]:
    """Tiny Tapeout's merged LibreLane configuration for this project."""
    config = template_config(shuttle_of(descriptor))
    asic = _part(descriptor, "asic")
    config["CLOCK_PERIOD"] = asic["clock"]["periodNs"]
    for key in USER_TUNABLE:
        if key in (asic.get("tuning") or {}):
            config[key] = asic["tuning"][key]
    config.update(tool_config(descriptor))
    return config


def build_digest(descriptor: dict) -> str:
    """Digest of the descriptor parts that affect the tile build (not datasheet text)."""
    target = {key: value for key, value in (descriptor.get("target") or {}).items()
              if key not in {"info", "test"}}
    relevant = {"design": descriptor.get("design"), "asic": descriptor.get("asic"),
                "target": target}
    return hashlib.sha256(json.dumps(relevant, sort_keys=True).encode()).hexdigest()


def interface_errors(top: str, ports: dict[str, dict[str, Any]]) -> list[str]:
    errors = []
    if not top.startswith("tt_um_"):
        errors.append(f"top module '{top}' must start with tt_um_")
    for name, (direction, width) in INTERFACE.items():
        port = ports.get(name)
        if port is None:
            errors.append(f"missing port {name}")
        elif port["direction"] != direction or port["width"] != width:
            errors.append(f"port {name} must be {direction} [{width}], "
                          f"found {port['direction']} [{port['width']}]")
    extra = sorted(set(ports) - set(INTERFACE) - {"VPWR", "VGND", "VDPWR"})
    if extra:
        errors.append(f"unexpected ports: {', '.join(extra)}")
    return errors


def def_pins(def_text: str) -> dict[str, tuple[str, tuple[int, ...]]]:
    """PIN name -> (layer, placed origin + rectangle), from a DEF PINS section."""
    body = def_text.split("\nPINS", 1)[1].split("END PINS", 1)[0] if "\nPINS" in def_text else ""
    pins = {}
    for block in body.split("\n    - ")[1:]:
        name = block.split()[0]
        layer = re.search(r"\+ LAYER (\S+) \( (-?\d+) (-?\d+) \) \( (-?\d+) (-?\d+) \)", block)
        placed = re.search(r"\+ (?:PLACED|FIXED) \( (-?\d+) (-?\d+) \) (\w+)", block)
        if layer and placed:
            pins[name] = (layer[1], tuple(int(value) for value in (*placed.groups()[:2],
                                                                    *layer.groups()[1:])))
    return pins


def uses_layer(def_text: str, layer: str) -> bool:
    for section in ("SPECIALNETS", "NETS"):
        if f"\n{section}" in def_text:
            body = def_text.split(f"\n{section}", 1)[1].split(f"END {section}", 1)[0]
            if re.search(rf"\b{layer}\b", body):
                return True
    return False


def target_checks(run: Path, descriptor: dict) -> dict[str, BuildCheck]:
    """Profile requirements checked against the real build outputs."""
    shuttle = shuttle_of(descriptor)
    target = target_of(descriptor) or {}
    tiles = target.get("tiles", "1x1")
    top = descriptor["design"]["top"]
    checks: dict[str, BuildCheck] = {}
    final_def = run / "final" / "def" / f"{top}.def"
    resolved = {}
    try:
        resolved = json.loads((run / "resolved.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        pass

    def add(check_id: str, label: str, ok: bool | None, detail: str) -> None:
        status = "missing" if ok is None else ("passed" if ok else "failed")
        checks[check_id] = BuildCheck(id=check_id, label=label, status=status, detail=detail)

    expected = tile_area(tiles, shuttle)
    die = resolved.get("DIE_AREA")
    add("tt_tile", f"Tiny Tapeout {tiles} tile area",
        None if die is None else [float(v) for v in die] == expected,
        f"DIE_AREA {die} (required {expected}).")
    if not final_def.is_file():
        add("tt_pins", "Tile pins match the official DEF template", None,
            "The final DEF is missing.")
        return checks
    text = final_def.read_text(encoding="utf-8", errors="replace")
    template = def_pins(def_template(tiles, shuttle).read_text(encoding="utf-8"))
    actual = def_pins(text)
    wrong = sorted(name for name, pin in template.items() if actual.get(name) != pin)
    extra = sorted(set(actual) - set(template) - {"VPWR", "VGND"})
    add("tt_pins", "Tile pins match the official DEF template", not wrong and not extra,
        f"{len(template)} template pins; mismatched: {', '.join(wrong[:6]) or 'none'}; "
        f"extra: {', '.join(extra[:6]) or 'none'}.")
    add("tt_met5", f"No {shuttle.reserved_metal} in the tile (top metal is {shuttle.top_metal})",
        not uses_layer(text, shuttle.reserved_metal),
        f"{shuttle.reserved_metal} is reserved for Tiny Tapeout's top-level power grid.")
    marker = "\nSPECIALNETS"
    special = (text.split(marker, 1)[1].split("END SPECIALNETS", 1)[0]
               if marker in text else "")
    nets = dict(re.findall(r"\n\s*- (\S+)(.*?);", special, re.S))
    layer = shuttle.top_metal
    missing = [net for net in ("VPWR", "VGND") if layer not in nets.get(net, "")]
    add("tt_power", f"VPWR/VGND power stripes on {layer}", not missing,
        f"VPWR and VGND special nets have {layer} stripes." if not missing else
        f"No {layer} stripes for {', '.join(missing)}; the shuttle's power grid connects on "
        f"{layer}.")
    return checks


def gate_level_netlist(run: Path, descriptor: dict) -> Path:
    """The netlist of a finished build that the shuttle's GDS action submits."""
    kind = shuttle_of(descriptor).netlist
    return run / "final" / kind / f"{descriptor['design']['top']}.{kind}.v"


def info_yaml(descriptor: dict) -> str:
    """The template info.yaml with this project's fields filled in."""
    target = target_of(descriptor) or {}
    info = target.get("info") or {}
    text = (assets(shuttle_of(descriptor)) / "template" / "info.yaml").read_text(encoding="utf-8")

    def quote(value: Any) -> str:
        return json.dumps(str(value))

    design = _part(descriptor, "design")
    clock_hz = info.get("clockHz")
    if clock_hz is None:
        clock_hz = round(1e9 / _part(descriptor, "asic")["clock"]["periodNs"])

    replacements = {
        r'(title:\s*)""': quote(info.get("title", "")),
        r'(author:\s*)""': quote(info.get("author", "")),
        r'(discord:\s*)""': quote(info.get("discord", "")),
        r'(description:\s*)""': quote(info.get("description", "")),
        r'(language:\s*)"Verilog"': quote(info.get("language", "Verilog")),
        r"(clock_hz:\s*)0": str(int(clock_hz)),
        r'(tiles:\s*)"1x1"': quote(target.get("tiles", "1x1")),
        r'(top_module:\s*)"tt_um_example"': quote(design["top"]),
    }
    for pattern, value in replacements.items():
        text, count = re.subn(pattern, lambda match, value=value: match[1] + value, text,
                              count=1)
        if count != 1:
            raise TargetError(f"Unexpected template info.yaml (field {pattern})")
    sources = [Path(path).name for path in design["sources"]]
    text = text.replace('  source_files:\n    - "project.v"\n',
                        "  source_files:\n" + "".join(f'    - "{name}"\n' for name in sources))
    for pin, label in (info.get("pinout") or {}).items():
        text = text.replace(f'  {pin}: ""', f"  {pin}: {quote(label)}")
    return text


PRECHECK_SCRIPT = "tt-precheck.sh"


def runtime_script(name: str) -> Path:
    """A runtime/linux script: bundled with the daemon, or from the repository."""
    packaged = Path(__file__).resolve().parents[1] / "resources" / "runtime" / name
    if packaged.is_file():
        return packaged
    return Path(__file__).resolve().parents[3] / "runtime" / "linux" / name


def precheck_script() -> Path:
    return runtime_script(PRECHECK_SCRIPT)


def parse_precheck(results_xml: Path) -> list[tuple[str, str | None]]:
    """(check name, failure message or None) from the precheck's xunit results."""
    import xml.etree.ElementTree as ET

    root = ET.parse(results_xml).getroot()
    outcome = []
    for case in root.iter("testcase"):
        error = case.find("error")
        outcome.append((case.get("name", "?"), None if error is None else
                        (error.get("message") or "failed")))
    return outcome


def process_errors(descriptor: dict) -> list[str]:
    """A tile for this shuttle is built on the shuttle's own process and cell library."""
    shuttle = shuttle_of(descriptor)
    asic = descriptor.get("asic")
    if not asic:
        return [NO_ASIC]
    return [f"The {label} ({key}) is {asic.get(key)}, but {shuttle.shuttle} takes {wanted} only. "
            "Change it in Project settings under Digital ASIC build"
            for label, key, wanted in (("process kit", "pdk", shuttle.pdk),
                                       ("cell library", "scl", shuttle.scl))
            if asic.get(key) != wanted]


def info_errors(descriptor: dict) -> list[str]:
    target = target_of(descriptor) or {}
    info = target.get("info") or {}
    errors = [f"{label} is empty" for field, label in INFO_LABELS.items()
              if not str(info.get(field, "")).strip()]
    shuttle = SHUTTLES.get(target.get("profile", ""), DEFAULT)
    tiles = target.get("tiles", "1x1")
    if tiles not in shuttle.tiles:
        errors.append(f"The tile size {tiles} does not exist on {shuttle.shuttle}. Choose one of "
                      f"these in Project settings under Fabrication target: "
                      f"{', '.join(shuttle.tiles)}")
    if target.get("profile") in SHUTTLES:
        errors.extend(process_errors(descriptor))
    if not (design := descriptor.get("design")):
        return [*errors, NO_DESIGN]
    names = [Path(path).name for path in design["sources"]]
    if len(names) != len(set(names)):
        errors.append("Two source files have the same name. Tiny Tapeout puts all source files "
                      "into one folder, so give each file its own name")
    return errors
