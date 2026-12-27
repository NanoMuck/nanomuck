"""Process nodes (PDKs) NanoMuck knows, with what each one supports across domains.

One profile per node is the single source of truth for: which digital flow and standard
cells it uses, which signoff checks its open release supports, how analog simulation loads
its models and corners, which layout and verification decks exist, which pads exist, how it
can be fabricated, and how far NanoMuck has verified it with real tools.

Status values:
* ``verified``: built and simulated through NanoMuck with real tools (see docs/PDKS.md).
* ``experimental``: wired up; parts are not yet verified end to end.
* ``learning``: predictive or academic; no fabrication route exists.

A node the runtime's own LibreLane cannot build names a ``toolchain``: a newer LibreLane with
its own tools and PDK folder, which runs beside the runtime's (``runtime/linux/ll-run.sh``).
A node that only the runtime's Magic spoils names a ``newer_magic``.

Every path, section and switch of a kit below was read in the kit at the revision that
``librelane_pin`` names, in a recorded run, or in both; the comment beside it says where:

* IHP: ``IHP-GmbH/IHP-Open-PDK`` at the pin, below ``libs.tech``. SG13CMOS5L keeps many files as
  links to ``ihp-sg13g2`` of the same revision. The two IHP pins are two revisions, and their
  model files differ: never copy a section name from one to the other.
* GF180MCU: ``RTimothyEdwards/open_pdks`` at the pin. Its ``gf180mcu.json`` takes the device models
  from ``fossi-foundation/globalfoundries-pdk-libs-gf180mcu_fd_pr`` at ``41918f5``.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

from fastapi import HTTPException

from nanomuckd.resource_files import shipped_file
from nanomuckd.runtime.base import NoAnswer, ToolAnswer

PDK_ASSETS = Path("targets") / "pdks"
OWN_TOOLCHAIN_SCRIPT = "ll-run.sh"
# Exit code of ll-run.sh and tt-repo-checks.sh when what they need could not be downloaded.
UNPREPARED = 75
OWN_PDK_ROOT = "/opt/siliconbench/pdks-ll"  # <root>/<first 12 of the PDK commit>/<PDK>
CORNERS = ("tt", "ss", "ff", "sf", "fs")


@dataclass(frozen=True)
class Domain:
    status: str  # verified | experimental | unsupported
    detail: str


@dataclass(frozen=True)
class ModelFile:
    """One file of device models, and the section of it to load."""

    path: str  # below <kit root>/<pdk>/, as every path of a node
    corners: dict[str, str]  # tt/ss/ff/sf/fs -> section
    mismatch: dict[str, str] | None = None  # corner -> section to load instead, for mismatch
    process: str | None = None  # section to load instead, for process spread


def _transistors(tt: str, *, prefix: str = "", suffix: str = "") -> dict[str, str]:
    """A section for each corner: ``tt`` as given, the others by their short name."""
    return {corner: prefix + (tt if corner == "tt" else corner) + suffix for corner in CORNERS}


def _typical(path: str, section: str, *, mismatch: str | None = None,
             process: str | None = None) -> ModelFile:
    """Resistors, capacitors, diodes, bipolars: they stay typical in every corner."""
    return ModelFile(path, dict.fromkeys(CORNERS, section),
                     dict.fromkeys(CORNERS, mismatch) if mismatch else None, process)


@dataclass(frozen=True)
class Analog:
    model_files: tuple[ModelFile, ...]  # first entry: the main transistors
    include: str | None = None  # extra .include before the model files
    spinit: str | None = None  # startup file copied into each run as .spiceinit
    xschemrc: str | None = None
    # What Xschem is told for a drawing that a layout is compared with. The symbols of SKY130 have
    # a form of their own for Netgen. Those of GF180MCU have one too, but it writes transistors as
    # M..., and Netgen then finds no part of the layout (X...) in it.
    block_form: str = "set top_is_subckt 1"
    needs_osdi: tuple[str, ...] = ()  # compiled Verilog-A models the spinit loads
    # Statistics of the kit that work here: kind -> lines to write after the model files.
    variation: dict[str, tuple[str, ...]] = field(default_factory=dict)
    # Transistors and resistors take part in mismatch only when their own line says this.
    # None: every device does.
    mismatch_mark: str | None = None
    # The transistor that is fast in the corner sf; in fs it is the other one. "p" is measured for
    # GF180MCU, and read for IHP in cornerMOSlv.lib: a thinner oxide of the p transistor.
    fast_in_sf: str = "p"
    # What a person can take when the section for process spread knows only some sizes.
    process_sizes: str = ""

    @property
    def corners(self) -> tuple[str, ...]:
        return tuple(self.model_files[0].corners)

    @property
    def fast_transistor(self) -> dict[str, str]:
        """Which transistor, n or p, is the fast one in each mixed corner."""
        return {"sf": self.fast_in_sf, "fs": "p" if self.fast_in_sf == "n" else "n"}


@dataclass(frozen=True)
class Physical:
    """Files for drawing and checking a layout. ``physical_files`` gives the full paths."""

    magicrc: str
    netgen_setup: str
    klayout_tech: str | None  # .lyt
    klayout_layers: str | None  # .lyp
    drc_deck: str | None  # foundry rules for KLayout. None: use Node.klayout_drc_asset
    # ``-rd name=value`` for that deck, as LibreLane passes them. For Node.klayout_drc_asset they
    # are the "defines" of its MANIFEST.json.
    drc_switches: dict[str, str]
    lvs_deck: str | None  # KLayout LVS, only IHP
    magic_tech: str  # the technology line of a new .mag file: "tech <magic_tech>"
    typical_liberty: dict[str, str]  # cell library -> timing file of the typical corner


@dataclass(frozen=True)
class Toolchain:
    """A LibreLane of its own, pinned by commit and by Nix's hash of that commit's source. Its
    flake.lock pins every tool. The first build downloads it together with the PDK."""

    librelane: str  # version
    commit: str
    nar_hash: str
    family: str  # the PDK family's name in that LibreLane's ciel
    download: str  # what the first build fetches, for people

    @property
    def label(self) -> str:
        return f"{self.librelane} ({self.commit[:7]})"


@dataclass(frozen=True)
class NewerMagic:
    """A Magic that draws and checks this process in place of the runtime's own, with the kit it
    was tried with. It belongs to a LibreLane that another step downloads. Nothing is downloaded
    for a drawing: without it the runtime's Magic goes on, and ``warning`` says what it spoils."""

    version: str
    program: str  # full path in the runtime
    kit: str  # folder that holds the kit
    faulty: str  # the version of the runtime's Magic that ``warning`` is about
    warning: str


RUNTIME_MAGIC = (8, 3, 623)


@dataclass(frozen=True)
class Magic:
    """The Magic for one process, from ``magic_for``."""

    configuration: str  # the start-up file of the kit
    root: str  # the folder with the kit (PDK_ROOT)
    program: str = "magic"
    version: str | None = None  # None: the runtime's own, which says it itself
    warning: str | None = None  # for the person who draws
    # What it said when it was asked for its version. The one who starts it need not ask again.
    answer: ToolAnswer | None = field(default=None, compare=False)

    @property
    def newer(self) -> bool:
        """Newer than the runtime's own."""
        number = re.search(r"\b(\d+)\.(\d+)\.(\d+)\b", self.version or "")
        return bool(number) and tuple(map(int, number.groups())) > RUNTIME_MAGIC


@dataclass(frozen=True)
class Node:
    id: str
    family: str
    title: str
    process: str
    status: str
    fabricable: bool
    routes: tuple[str, ...]
    license: str
    librelane_pin: str | None
    default_scl: str | None
    scls: tuple[str, ...]
    supplies: str
    analog: Analog | None
    physical: Physical | None
    domains: dict[str, Domain]
    klayout_drc_asset: str | None = None  # pinned runset under targets/pdks/<family>
    notes: tuple[str, ...] = ()
    core_volts: float | None = None  # when every cell library of it runs at this voltage
    toolchain: Toolchain | None = None  # None: the runtime's own LibreLane builds it
    newer_magic: NewerMagic | None = None  # None: the Magic of that LibreLane draws it

    def summary(self) -> dict[str, Any]:
        return {
            "id": self.id, "family": self.family, "title": self.title,
            "process": self.process, "status": self.status, "fabricable": self.fabricable,
            "routes": list(self.routes), "license": self.license,
            "librelanePin": self.librelane_pin, "defaultScl": self.default_scl,
            "scls": list(self.scls), "supplies": self.supplies,
            "analogCorners": sorted(self.analog.corners) if self.analog else [],
            "fastTransistor": self.analog.fast_transistor if self.analog else {},
            "domains": {name: {"status": d.status, "detail": d.detail}
                        for name, d in self.domains.items()},
            "notes": list(self.notes),
            "ownLibrelane": self.toolchain.librelane if self.toolchain else None,
        }


NODES: dict[str, Node] = {
    "sky130A": Node(
        id="sky130A", family="sky130", title="SkyWater SKY130", process="130 nm CMOS",
        status="verified", fabricable=True,
        routes=("Tiny Tapeout SKY130 shuttles (ChipFoundry)",
                "ChipFoundry Caravel-based SKY130 shuttles"),
        license="Apache-2.0", librelane_pin="8afc8346a57fe1ab7934ba5a6056ea8b43078e71",
        default_scl="sky130_fd_sc_hd", scls=("sky130_fd_sc_hd", "sky130_fd_sc_hvl"),
        supplies="1.8 V core, 3.3 V I/O", core_volts=1.8,
        analog=Analog(  # recorded runs; one file holds every device
            # The switch for process spread works in the section mc only: in tt every sample is the
            # same. mc has every transistor, but one model for each size that was measured, where
            # tt has ranges.
            model_files=(ModelFile("libs.tech/ngspice/sky130.lib.spice", _transistors("tt"),
                                   process="mc"),),
            # Against tt, sf gives n transistors 14 % more current and p transistors 32 % less.
            fast_in_sf="n",
            process_sizes="Take w 1, 3, 5 or 7 (the width of one finger) and l 0.5 or 1; the usual "
                          "1.8 V transistors have it with l 0.15, too.",
            spinit="libs.tech/ngspice/spinit", xschemrc="libs.tech/xschem/xschemrc",
            block_form="set lvs_netlist 1",
            variation={
                "mismatch": (".param mc_mm_switch=1", ".param mc_pr_switch=0"),
                "process": (".param mc_mm_switch=0", ".param mc_pr_switch=1"),
                "combined": (".param mc_mm_switch=1", ".param mc_pr_switch=1"),
            }),
        physical=Physical(  # resolved.json of the recorded SKY130 builds
            magicrc="libs.tech/magic/sky130A.magicrc",
            netgen_setup="libs.tech/netgen/sky130A_setup.tcl",
            klayout_tech="libs.tech/klayout/tech/sky130A.lyt",
            klayout_layers="libs.tech/klayout/tech/sky130A.lyp",
            drc_deck="libs.tech/klayout/drc/sky130A_mr.drc",
            drc_switches={"feol": "1", "beol": "1", "offgrid": "1", "seal": "1",
                          "floating_metal": "0"},
            lvs_deck=None, magic_tech="sky130A",
            typical_liberty={
                "sky130_fd_sc_hd": "libs.ref/sky130_fd_sc_hd/lib/"
                                   "sky130_fd_sc_hd__tt_025C_1v80.lib",
                # open_pdks at the pin, sky130/openlane/sky130_fd_sc_hvl/config.tcl
                "sky130_fd_sc_hvl": "libs.ref/sky130_fd_sc_hvl/lib/"
                                    "sky130_fd_sc_hvl__tt_025C_3v30.lib"}),
        domains={
            "digital": Domain("verified", "LibreLane Classic, fail-closed build acceptance"),
            "analog": Domain("verified", "Xschem + ngspice, corners, Monte Carlo"),
            "layout": Domain("verified", "Magic layout, DRC, extraction, Netgen LVS, KLayout"),
            "mixedSignal": Domain("verified", "PWM lab: digital block + analog OTA, PVT"),
            "chip": Domain("verified", "sky130_ef_io pad ring, seal ring, verified fill, "
                                       "power-up check; Tiny Tapeout target"),
        }),
    "gf180mcuD": Node(
        id="gf180mcuD", family="gf180mcu", title="GlobalFoundries GF180MCU (variant D)",
        process="180 nm CMOS, 5 metals, 11 kA top metal, MIM option B",
        status="verified", fabricable=True,
        routes=("wafer.space GF180 runs", "Tiny Tapeout GF180 shuttles"),
        license="Apache-2.0", librelane_pin="54435919abffb937387ec956209f9cf5fd2dfbee",
        default_scl="gf180mcu_fd_sc_mcu7t5v0",
        scls=("gf180mcu_fd_sc_mcu7t5v0", "gf180mcu_fd_sc_mcu9t5v0"),
        supplies="3.3 V or 5 V core/I/O",
        analog=Analog(
            # Sections: the ".LIB" lines of models/ngspice/sm141064.ngspice and smbb000149.ngspice.
            # The kit's own benches (cells/xschem/tests) load several of them in one deck.
            model_files=(
                # 3.3 V, 5 V and 6 V transistors
                ModelFile("libs.tech/ngspice/sm141064.ngspice", _transistors("typical"),
                          process="statistical"),
                # 10 V transistors
                ModelFile("libs.tech/ngspice/smbb000149.ngspice", _transistors("typical"),
                          process="statistical"),
                _typical("libs.tech/ngspice/sm141064.ngspice", "res_typical",
                         process="res_statistical"),
                # cap_mim_2f0fF and its sisters: the names that the kit's Xschem symbols write.
                _typical("libs.tech/ngspice/sm141064.ngspice", "cap_mim"),
                # cap_mim_2f0_m4m5_noshield and its sisters, and the values for both groups.
                _typical("libs.tech/ngspice/sm141064.ngspice", "mimcap_typical",
                         process="mimcap_statistical"),
                _typical("libs.tech/ngspice/sm141064.ngspice", "moscap_typical"),
                _typical("libs.tech/ngspice/sm141064.ngspice", "bjt_typical",
                         process="bjt_statistical"),
                _typical("libs.tech/ngspice/sm141064.ngspice", "diode_typical"),
            ),
            include="libs.tech/ngspice/design.ngspice",
            xschemrc="libs.tech/xschem/xschemrc",
            variation={  # design.ngspice sets both switches to 0
                "mismatch": (".param sw_stat_mismatch=1",),
                "process": (".param sw_stat_global=1",),
                "combined": (".param sw_stat_mismatch=1", ".param sw_stat_global=1"),
            }),
        physical=Physical(  # open_pdks at the pin: gf180mcu/Makefile.in and openlane/config.tcl
            magicrc="libs.tech/magic/gf180mcuD.magicrc",
            netgen_setup="libs.tech/netgen/gf180mcuD_setup.tcl",
            klayout_tech="libs.tech/klayout/tech/gf180mcu.lyt",
            klayout_layers="libs.tech/klayout/tech/gf180mcu.lyp",
            drc_deck=None, drc_switches={}, lvs_deck=None, magic_tech="gf180mcuD",
            typical_liberty={
                "gf180mcu_fd_sc_mcu7t5v0": "libs.ref/gf180mcu_fd_sc_mcu7t5v0/lib/"
                                           "gf180mcu_fd_sc_mcu7t5v0__tt_025C_5v00.lib",
                "gf180mcu_fd_sc_mcu9t5v0": "libs.ref/gf180mcu_fd_sc_mcu9t5v0/lib/"
                                           "gf180mcu_fd_sc_mcu9t5v0__tt_025C_5v00.lib"}),
        klayout_drc_asset="gf180mcu/klayout-drc",
        # Magic and kit of wafer.space's project template (targets/wafer_space.py, RUNS): a block
        # is then drawn with what later builds the chip. The path follows from the template's
        # flake.lock; tests/daemon/test_newer_magic.py says when it has to be looked up again.
        newer_magic=NewerMagic(
            version="8.3.660",
            program="/nix/store/h9v6fkcfxn33h9k016srwszwnkrqkv8d-magic-vlsi-8.3.660/bin/magic",
            kit="/opt/siliconbench/pdks-ws/f6eeac7dad08",
            faulty="8.3.623",
            warning="Magic 8.3.623 has two faults with GF180MCU. It leaves the mark of 1k poly "
                    "resistors out of the GDS file, so the foundry sees another kind of "
                    "resistor. It also forgets mask hints that you type, which MIM capacitors "
                    "need. Do not use its GDS file for a chip with such parts. Magic 8.3.660 "
                    "does not have these faults. To get it, open the sample wafer.space Chip "
                    "Lab and press Build ASIC once; it loads several GB. After that NanoMuck "
                    "uses it by itself."),
        domains={
            "digital": Domain("verified", "LibreLane Classic; KLayout DRC with the pinned "
                                          "wafer.space foundry deck (the ciel release ships "
                                          "no runset)"),
            "analog": Domain("verified", "ngspice with the PDK models, five corners. One device "
                                         "of each kind and Monte Carlo with the PDK's "
                                         "statistics were checked with real runs"),
            "layout": Domain("experimental", "Magic, the foundry's rules in KLayout and Netgen; "
                                             "checked with one inverter"),
            "mixedSignal": Domain("experimental", "Digital and analog both run; no combined "
                                                  "lab yet"),
            "chip": Domain("experimental", "Whole chip through wafer.space's pinned project "
                                           "template (gf180mcu_fd_io ring, seal ring, ID "
                                           "cells) and official precheck; the chip planner "
                                           "supports sky130_ef_io only"),
        }),
    "ihp-sg13g2": Node(
        id="ihp-sg13g2", family="ihp-sg13g2", title="IHP SG13G2",
        process="130 nm SiGe BiCMOS (fT 350 GHz HBTs)", status="verified", fabricable=True,
        routes=("IHP open MPW runs",),
        license="Apache-2.0", librelane_pin="c4b8b4e5e7a05f375cca3815d51b3a37721fbf5c",
        default_scl="sg13g2_stdcell", scls=("sg13g2_stdcell",),
        supplies="1.2 V core, 3.3 V I/O", core_volts=1.2,
        analog=Analog(
            # Sections: the ".LIB" lines of ngspice/models/corner*.lib at this revision.
            model_files=(
                ModelFile("libs.tech/ngspice/models/cornerMOSlv.lib",
                          _transistors("tt", prefix="mos_"),
                          _transistors("tt", prefix="mos_", suffix="_mismatch"), "mos_tt_stat"),
                ModelFile("libs.tech/ngspice/models/cornerMOShv.lib",
                          _transistors("tt", prefix="mos_"),
                          _transistors("tt", prefix="mos_", suffix="_mismatch"), "mos_tt_stat"),
                _typical("libs.tech/ngspice/models/cornerRES.lib", "res_typ",
                         mismatch="res_typ_mismatch", process="res_typ_stat"),
                _typical("libs.tech/ngspice/models/cornerCAP.lib", "cap_typ",
                         mismatch="cap_typ_mismatch", process="cap_typ_stat"),
                _typical("libs.tech/ngspice/models/cornerHBT.lib", "hbt_typ",
                         mismatch="hbt_typ_mismatch", process="hbt_typ_stat"),
                _typical("libs.tech/ngspice/models/cornerDIO.lib", "dio_tt",
                         process="dio_tt_stat"),
            ),
            spinit="libs.tech/ngspice/.spiceinit",
            xschemrc="libs.tech/xschem/xschemrc",
            needs_osdi=("psp103.osdi", "psp103_nqs.osdi", "r3_cmc.osdi", "mosvar.osdi"),
            # No process spread: sg13g2_moslv_stat.lib has a missing comma at this revision
            # (the line of mc_sg13g2_lv_pmos_muew), and nobody has loaded it. To offer process
            # spread after a real run has loaded it, add "process": ().
            variation={"mismatch": (
                # resistors_mod_mismatch.lib: nsmm_rsh='gauss(1, 1, ...)', where 0 is meant
                "* This revision of the PDK draws the mismatch of a resistor around +1 sigma, so",
                "* its mean moves as well. Transistors and capacitors are drawn around nominal.")}),
        physical=Physical(  # libs.tech/librelane/config.tcl at the pin
            magicrc="libs.tech/magic/ihp-sg13g2.magicrc",
            netgen_setup="libs.tech/netgen/ihp-sg13g2_setup.tcl",
            klayout_tech="libs.tech/klayout/tech/sg13g2.lyt",
            klayout_layers="libs.tech/klayout/tech/sg13g2.lyp",
            drc_deck="libs.tech/klayout/tech/drc/ihp-sg13g2.drc",
            drc_switches={"no_recommended": "true", "run_mode": "deep"},
            lvs_deck="libs.tech/klayout/tech/lvs/sg13g2.lvs", magic_tech="ihp-sg13g2",
            typical_liberty={"sg13g2_stdcell": "libs.ref/sg13g2_stdcell/lib/"
                                               "sg13g2_stdcell_typ_1p20V_25C.lib"}),
        domains={
            "digital": Domain("verified", "LibreLane Classic with the PDK's KLayout DRC deck"),
            "analog": Domain("verified", "ngspice-44 with PSP103 via OSDI compiled by "
                                         "OpenVAF-reloaded, five corners. One device of each kind "
                                         "and mismatch were checked with real runs; the resistor "
                                         "rhigh reads 11 % too high in this PDK"),
            "layout": Domain("experimental", "Magic, the PDK's KLayout rules, Netgen and "
                                             "KLayout's comparison; checked with one inverter"),
            "mixedSignal": Domain("experimental", "Digital and analog both run; HBT and RF "
                                                  "flows (openEMS, Palace) not integrated"),
            "chip": Domain("unsupported", "sg13g2_io pads exist; the chip planner supports "
                                          "sky130_ef_io only"),
        }),
    "ihp-sg13cmos5l": Node(
        id="ihp-sg13cmos5l", family="ihp-sg13", title="IHP SG13CMOS5L",
        process="130 nm CMOS, 5 metals (the SG13 process without HBTs)",
        status="experimental", fabricable=True,
        routes=("Tiny Tapeout IHP shuttle TTIHP27a",),
        license="Apache-2.0", librelane_pin="e73adb4045731ddec21634146d536380057f6a26",
        default_scl="sg13cmos5l_stdcell", scls=("sg13cmos5l_stdcell",),
        supplies="1.2 V core, 3.3 V I/O", core_volts=1.2,
        analog=Analog(
            # Sections: the ".LIB" lines of ngspice/models/corner*.lib at this revision.
            model_files=(
                ModelFile("libs.tech/ngspice/models/cornerMOSlv.lib",
                          _transistors("tt", prefix="mos_"),
                          _transistors("tt", prefix="mos_", suffix="_mismatch"), "mos_tt_stat"),
                ModelFile("libs.tech/ngspice/models/cornerMOShv.lib",
                          _transistors("tt", prefix="mos_"),
                          _transistors("tt", prefix="mos_", suffix="_mismatch"), "mos_tt_stat"),
                _typical("libs.tech/ngspice/models/cornerRES.lib", "res_typ",
                         mismatch="res_typ_mismatch", process="res_stat"),
                # Metal capacitors. Every section of this file gives the same nominal value.
                _typical("libs.tech/ngspice/models/cornerCAP.lib", "cap_typ",
                         mismatch="cap_typ_mismatch", process="cap_typ_stat"),
                _typical("libs.tech/ngspice/models/cornerMOSCAP.lib", "moscap_tt",
                         mismatch="moscap_tt_mismatch", process="moscap_tt_stat"),
                _typical("libs.tech/ngspice/models/cornerPNP.lib", "typ", process="stat"),
                _typical("libs.tech/ngspice/models/cornerDIO.lib", "dio_tt"),
            ),
            spinit="libs.tech/ngspice/.spiceinit",
            xschemrc="libs.tech/xschem/xschemrc",
            needs_osdi=("psp103.osdi", "psp103_nqs.osdi", "r3_cmc.osdi", "mosvar.osdi",
                        "cap_cmomi.osdi", "cap_cmomf.osdi"),
            # To offer process spread after a real run has loaded it, add "process": ().
            variation={"mismatch": ()},
            # sg13g2_moslv_mod_mismatch.lib and resistors_mod.lib: mm_ok=0 unless the line sets it
            # (at the SG13G2 pin the default is 1). The kit's Xschem symbols write mm_ok=1.
            mismatch_mark="mm_ok=1"),
        physical=Physical(  # resolved.json of the recorded TTIHP27a builds
            magicrc="libs.tech/magic/ihp-sg13cmos5l.magicrc",
            netgen_setup="libs.tech/netgen/ihp-sg13cmos5l_setup.tcl",
            klayout_tech="libs.tech/klayout/tech/sg13cmos5l.lyt",
            klayout_layers="libs.tech/klayout/tech/sg13cmos5l.lyp",
            drc_deck="libs.tech/klayout/tech/drc/ihp-sg13cmos5l.drc",
            drc_switches={"no_recommended": "true", "run_mode": "deep"},
            # LVS deck and timing file: libs.tech/librelane/ at the pin
            lvs_deck="libs.tech/klayout/tech/lvs/sg13cmos5l.lvs", magic_tech="ihp-sg13cmos5l",
            typical_liberty={"sg13cmos5l_stdcell": "libs.ref/sg13cmos5l_stdcell/lib/"
                                                   "sg13cmos5l_stdcell_typ_1p20V_25C.lib"}),
        domains={
            "digital": Domain("verified", "LibreLane Classic (its own LibreLane 3.1.0rc1) with "
                                          "the PDK's KLayout DRC deck; Tiny Tapeout target"),
            "analog": Domain("experimental", "ngspice with the PDK's models. One device of each "
                                             "kind and mismatch were checked with real runs at "
                                             "the typical corner. Compiling the PDK's models is "
                                             "an extra step"),
            "layout": Domain("experimental", "Magic, the PDK's KLayout rules, Netgen and "
                                             "KLayout's comparison; checked with one inverter"),
            "mixedSignal": Domain("unsupported", "No combined lab on this node"),
            "chip": Domain("unsupported", "sg13cmos5l_io pads exist; the chip planner supports "
                                          "sky130_ef_io only"),
        },
        notes=("IHP publishes this open PDK as a preview and does not recommend it for "
               "production. Tiny Tapeout uses it for TTIHP27a, and Tiny Tapeout's own checks "
               "decide what is accepted.",),
        toolchain=Toolchain(
            librelane="3.1.0rc1", commit="ad205bb27222391ad14740d71046f26e6fab5535",
            nar_hash="sha256-/kUbTxU4p3cLfMnHr0e+ULQZTy1stAXG3vzRGC9dpgM=",
            family="ihp-sg13", download="about 1.7 GB, 6.5 GB on disk")),
    "asap7": Node(
        id="asap7", family="asap7", title="ASAP7 (predictive)",
        process="7 nm predictive FinFET (academic)", status="learning", fabricable=False,
        routes=(), license="BSD-3-Clause", librelane_pin=None,
        default_scl="asap7sc7p5t", scls=("asap7sc7p5t",), supplies="0.7 V",
        core_volts=0.7,
        analog=None, physical=None,
        domains={
            "digital": Domain("experimental", "Learning flow: OpenROAD-flow-scripts (one "
                                              "pinned revision) through the ORFS adapter; routing "
                                              "DRC and timing only, never accepted for fab"),
            "analog": Domain("unsupported", "BSIM-CMG models would need OSDI; not integrated"),
            "layout": Domain("unsupported", "No open Magic/Netgen signoff decks"),
            "mixedSignal": Domain("unsupported", "-"),
            "chip": Domain("unsupported", "No pads, no fab: predictive only"),
        },
        notes=("Predictive PDK from ASU/ARM for teaching and research. No foundry "
               "manufactures it; results are estimates, not silicon.",)),
}


def node(pdk: str) -> Node | None:
    return NODES.get(pdk)


def library_volts(pdk: str, scl: str | None = None) -> float | None:
    """The voltage a cell library of ``pdk`` is timed at, from the name of its typical timing file
    (tt_025C_5v00, typ_1p20V_25C). Without ``scl`` it is the library that a build takes. None for a
    library that this program does not know."""
    profile = node(pdk)
    if profile is None:
        return None
    timing = profile.physical.typical_liberty if profile.physical else {}
    name = timing.get(scl or profile.default_scl or "", "")
    if volts := re.search(r"_(\d)[vp](\d\d)V?(?:_|\.lib)", name):
        return float(f"{volts[1]}.{volts[2]}")
    return profile.core_volts if scl in (None, *profile.scls) else None


def pdk_root(pdk: str | None, runtime: Any) -> str:
    """The runtime folder that holds ``pdk``: a node with its own toolchain has its own."""
    profile = node(pdk) if pdk else None
    if profile is None or profile.toolchain is None or profile.librelane_pin is None:
        return runtime.default_pdk_root()
    return f"{OWN_PDK_ROOT}/{profile.librelane_pin[:12]}"


async def magic_for(pdk: str, runtime: Any) -> Magic:
    """The Magic that draws and checks ``pdk``: the program that the project names, else the newer
    one of the node if it is there, else the runtime's own. A project that asks for another version
    or for no Magic at all is not given the newer one; the warning about the old one stays."""
    configuration = physical_files(pdk, runtime)["Magic configuration"]
    own = Magic(configuration, pdk_root(pdk, runtime))
    profile = NODES[pdk]
    newer = profile.newer_magic
    status = runtime.status()
    # A node with a toolchain of its own is drawn with the Magic in there (``tool_command``).
    named = profile.toolchain is None and runtime.project_wish("magic") == "own program"
    if named:
        own = replace(own, program=runtime.project_program("magic"))
    if newer is None and not named:
        return own
    if status.type == "wsl" and status.status != "available":
        # No question to a Linux that is not there, or of which Windows has not said yet whether it
        # is. Should it answer before the run starts, the run must not hide which Magic it takes.
        return replace(own, warning=newer.warning if newer else None)
    if named:
        answer = await runtime.tool_answer("magic")
        version = answer.version if answer.state == "ready" else None
        old = newer is not None and newer.faulty in (version or "")
        return replace(own, version=version, warning=newer.warning if old else None,
                       answer=answer)
    if runtime.project_wish("magic") in (None, newer.version):
        kit_file = f"{newer.kit}/{pdk}/{profile.physical.magicrc}"
        there, _ = await runtime.look([newer.program, kit_file], [], [])
        if {newer.program, kit_file} <= there:
            return Magic(kit_file, newer.kit, newer.program, newer.version)
    answer = await runtime.own_answer("magic")
    return replace(own, warning=newer.warning if newer.faulty in (answer.version or "") else None,
                   answer=answer if runtime.project_wish("magic") is None else None)


def own_toolchain_command(profile: Node, *arguments: str,
                          script: str = OWN_TOOLCHAIN_SCRIPT) -> list[str]:
    """``arguments`` (``librelane ...`` or ``exec <command> ...``) in the node's own toolchain."""
    own = profile.toolchain
    if own is None or profile.librelane_pin is None:
        raise ValueError(f"{profile.id} has no toolchain of its own")
    return ["bash", script, own.commit, own.nar_hash, own.family, profile.librelane_pin,
            profile.id, *arguments]


def tool_command(pdk: str | None, *words: str,
                 script: str = OWN_TOOLCHAIN_SCRIPT) -> list[str]:
    """``words`` (``magic ...``, ``netgen ...``, ``klayout ...``) with the tools ``pdk`` needs.

    Plain for most nodes. SG13CMOS5L asks for a newer Magic than the runtime has, so its command
    runs in the node's own toolchain. Then the caller must (1) copy ``own_toolchain_script()`` to
    ``script``, a path seen from the folder the command runs in, and (2) ask
    ``own_toolchain_ready`` first, because the script would start a large download.
    Do not use it for ngspice: the runtime's ngspice reads every node's models.
    """
    profile = node(pdk) if pdk else None
    if profile is None or profile.toolchain is None:
        return list(words)
    return own_toolchain_command(profile, "exec", *words, script=script)


def own_toolchain_script() -> Path:
    return shipped_file(f"runtime/{OWN_TOOLCHAIN_SCRIPT}",
                        f"runtime/linux/{OWN_TOOLCHAIN_SCRIPT}")


async def own_toolchain_ready(profile: Node, runtime: Any) -> bool:
    """Whether the node's toolchain and PDK were downloaded (the script's own marker)."""
    if profile.toolchain is None:
        return False
    return await runtime.path_is_file(f"{pdk_root(profile.id, runtime)}/.siliconbench-ready-"
                                      f"{profile.toolchain.commit[:12]}")


def node_of_output(path: Path, root: Path) -> Node | None:
    """The node a file of a LibreLane run was built for, from that run's resolved.json."""
    for folder in path.parents:
        resolved = folder / "resolved.json"
        if resolved.is_file():
            try:
                pdk = json.loads(resolved.read_text(encoding="utf-8")).get("PDK")
            except (OSError, ValueError, AttributeError):
                return None
            return node(pdk) if isinstance(pdk, str) else None
        if folder == root:
            break
    return None


def asset_dir(relative: str) -> Path:
    packaged = Path(__file__).resolve().parent / "resources" / "targets" / "pdks" / relative
    if packaged.is_dir():
        return packaged
    return Path(__file__).resolve().parents[2] / PDK_ASSETS / relative


def verified_asset(relative: str) -> tuple[Path, dict]:
    """A pinned PDK asset directory with every file checked against its MANIFEST.json."""
    base = asset_dir(relative)
    manifest = json.loads((base / "MANIFEST.json").read_text(encoding="utf-8"))
    for name, digest in manifest["files"].items():
        path = base / name
        if not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            raise ValueError(f"Pinned PDK asset changed or missing: {relative}/{name}")
    return base, manifest


def _analog(pdk: str | None) -> tuple[Node, Analog]:
    profile = node(pdk) if pdk else None
    if profile is None or profile.analog is None:
        raise ValueError(f"{pdk} has no analog model support in NanoMuck")
    return profile, profile.analog


def variations(pdk: str | None) -> tuple[str, ...]:
    """The kinds of the kit's own statistics this node supports (mismatch, process, combined)."""
    profile = node(pdk) if pdk else None
    return tuple(profile.analog.variation) if profile and profile.analog else ()


def check_variation(pdk: str | None, variation: str, corner: str) -> None:
    """Raise ValueError when the node cannot draw this kind of statistics at this corner."""
    if not pdk:
        raise ValueError(f"The variation '{variation}' uses the statistics of a process node: set "
                         "analog.pdk, or choose the variation 'tolerance' with your own values.")
    profile, analog = _analog(pdk)
    if variation not in analog.variation:
        raise ValueError(f"{profile.title} does not support the variation '{variation}'. "
                         f"It supports: {', '.join(('tolerance', *analog.variation))}.")
    if (variation != "mismatch" and corner != "tt"
            and any(models.process for models in analog.model_files)):
        raise ValueError(f"{profile.title} draws process spread around the typical corner only: "
                         "choose Typical (tt) as PDK corner in Analysis settings "
                         f"(it is {corner}).")


def unmarked_mismatch(pdk: str, netlist: str) -> str | None:
    """Why a mismatch run of ``netlist`` would show no spread at all, or None."""
    profile, analog = _analog(pdk)
    if analog.mismatch_mark is None:
        return None
    mark = re.compile(rf"(?<!\S){re.escape(analog.mismatch_mark)}(?!\S)", re.I)
    for line in netlist.splitlines():
        # The kit's devices are subcircuits: X lines, and + lines that go on with one.
        if line.lstrip()[:1] in {"X", "x", "+"} and mark.search(re.sub(r"\s*=\s*", "=", line)):
            return None
    return (f"On {profile.title} transistors and resistors vary only when their own line says "
            f"{analog.mismatch_mark}, and no device line of the netlist does. Add it to each "
            "device that should vary.")


def spice_model_header(pdk: str, pdk_root: str, corner: str, variation: str | None = None) -> str:
    """The ngspice lines that load all device models of a node.

    ``corner`` (tt/ss/ff/sf/fs) sets the transistors; every other device stays typical.
    ``variation``: one of ``variations(pdk)``, or None for a run without random values.
    """
    profile, analog = _analog(pdk)
    if corner not in analog.corners:
        raise ValueError(f"{pdk} has no {corner} corner; use one of {sorted(analog.corners)}")
    if variation:
        check_variation(pdk, variation, corner)
    base = f"{pdk_root}/{pdk}"
    lines = [f"* NanoMuck {profile.title} transistor-level simulation ({corner})"]
    if analog.include:
        lines.append(f'.include "{base}/{analog.include}"')
    for models in analog.model_files:
        section = models.corners[corner]
        if variation in {"mismatch", "combined"} and models.mismatch:
            section = models.mismatch[corner]
        if variation in {"process", "combined"} and models.process:
            section = models.process
        lines.append(f'.lib "{base}/{models.path}" {section}')
    if len(analog.model_files) > 1:
        lines.append("* The corner sets the transistors. Resistors, capacitors, bipolars and "
                     "diodes stay typical.")
    if variation:
        lines.extend(analog.variation[variation])
    return "\n".join(lines) + "\n"


def analog_requirements(pdk: str, pdk_root: str, *, schematic: bool = False) -> dict[str, str]:
    """Runtime files a node's analog simulation needs, by label (model library, OSDI, ...)."""
    _, spec = _analog(pdk)
    base = f"{pdk_root}/{pdk}"
    main, *others = dict.fromkeys(models.path for models in spec.model_files)
    required = {"model library": f"{base}/{main}"}
    for path in others:
        required[f"model library {path.rsplit('/', 1)[-1]}"] = f"{base}/{path}"
    if spec.include:
        required["model setup"] = f"{base}/{spec.include}"
    if spec.spinit:
        required["ngspice startup settings"] = f"{base}/{spec.spinit}"
    for osdi in spec.needs_osdi:
        required[f"compiled model {osdi}"] = f"{base}/libs.tech/ngspice/osdi/{osdi}"
    if spec.xschemrc and schematic:
        required["Xschem configuration"] = f"{base}/{spec.xschemrc}"
    return required


async def missing_analog_files(pdk: str, runtime: Any, *,
                               schematic: bool = False) -> dict[str, str]:
    """The entries of ``analog_requirements`` that are not in the runtime."""
    required = analog_requirements(pdk, pdk_root(pdk, runtime), schematic=schematic)
    there, _ = await runtime.look([*required.values()], [], [])
    return {label: path for label, path in required.items() if path not in there}


def install_hint(profile: Node, label: str = "") -> str:
    """How to get a missing file of an installable node; ``label`` as in ``analog_requirements``.

    For a person who has only the installed program: no button installs these two kits or compiles
    the models, but the page with the commands (docs/PDKS.md) opens in the window."""
    if label.startswith("compiled model"):
        return ("NanoMuck has no button that compiles the models. The command stands in the "
                "guide: search (Ctrl+Shift+P) for First run guide, press All pages, and open "
                "Process nodes (PDKs).")
    if profile.toolchain:
        return "The first ASIC build on this node downloads the PDK."
    if profile.family == "sky130":
        return "Install the PDK in Runtime setup."
    return ("NanoMuck has no button that installs this kit. The commands stand in the guide: "
            "search (Ctrl+Shift+P) for Process nodes, open All details, and press How to install.")


def physical_files(pdk: str, runtime: Any) -> dict[str, str]:
    """Full path of each layout file of a node, by label. A file the kit does not have is left
    out: GF180MCU has no "KLayout DRC rules" here, because its deck is ``klayout_drc_asset``."""
    profile = node(pdk)
    if profile is None or profile.physical is None:
        raise ValueError(f"{pdk} has no layout support in NanoMuck")
    spec = profile.physical
    base = f"{pdk_root(pdk, runtime)}/{pdk}"
    files = {
        "Magic configuration": spec.magicrc,
        "Netgen setup": spec.netgen_setup,
        "KLayout technology": spec.klayout_tech,
        "KLayout layer names": spec.klayout_layers,
        "KLayout DRC rules": spec.drc_deck,
        "KLayout LVS rules": spec.lvs_deck,
    }
    return {label: f"{base}/{path}" for label, path in files.items() if path}


def _deck_label(profile: Node) -> str | None:
    """repository@commit of the node's pinned KLayout DRC deck, if it verifies."""
    if not profile.klayout_drc_asset:
        return None
    try:
        _, manifest = verified_asset(profile.klayout_drc_asset)
        return f"{manifest['source']['repository']}@{manifest['source']['commit'][:7]}"
    except (OSError, ValueError, KeyError):
        return None


class _Looked:
    """A runtime whose answers about the files of some process kits are there already."""

    def __init__(self, runtime: Any, asked: set[str],
                 found: tuple[set[str], dict[str, str]]) -> None:
        self._runtime, self._asked = runtime, asked
        self._there, self._texts = found

    def __getattr__(self, name: str) -> Any:
        return getattr(self._runtime, name)

    async def path_is_file(self, path: str) -> bool:
        if path in self._asked:
            return path in self._there
        return await self._runtime.path_is_file(path)

    async def path_is_dir(self, path: str) -> bool:
        if path in self._asked:
            return path in self._there
        return await self._runtime.path_is_dir(path)

    async def look(self, files: list[str], folders: list[str],
                   texts: list[str]) -> tuple[set[str], dict[str, str]]:
        if self._asked.issuperset([*files, *folders, *texts]):
            return self._there, self._texts
        return await self._runtime.look(files, folders, texts)

    async def read_text(self, path: str, limit: int = 65536) -> str | None:
        if path in self._asked:
            return self._texts.get(path)
        return await self._runtime.read_text(path, limit)


async def _look_up(profiles: list[Node], runtime: Any) -> Any:
    """Asks for all files that ``installation`` wants to know of these nodes at once."""
    if not hasattr(runtime, "look") or (
            await asyncio.to_thread(runtime.status)).status != "available":
        return runtime
    files: list[str] = []
    folders: list[str] = []
    texts: list[str] = []
    for profile in profiles:
        if profile.librelane_pin is None:
            continue
        root = pdk_root(profile.id, runtime)
        texts.append(f"{root}/{profile.id}/SOURCES")
        folders += [f"{root}/{profile.id}/libs.ref/{scl}" for scl in profile.scls]
        if profile.analog:
            files += analog_requirements(profile.id, root).values()
    if not texts:
        return runtime
    return _Looked(runtime, {*files, *folders, *texts}, await runtime.look(files, folders, texts))


async def installations(runtime: Any) -> list[dict[str, Any]]:
    """``installation`` of every node, in the order of NODES, for the window: without an answer it
    shows the reason with "Try again", and no list in which every kit is missing."""
    try:
        runtime = await _look_up(list(NODES.values()), runtime)
        return [await installation(profile, runtime) for profile in NODES.values()]
    except NoAnswer as error:
        raise HTTPException(status_code=503, detail=str(error)) from error


async def installation(profile: Node, runtime: Any) -> dict[str, Any]:
    """What of a node is installed in the runtime, and whether it matches the LibreLane pin.
    ``NoAnswer`` when nobody can say it now."""
    if not isinstance(runtime, _Looked):
        runtime = await _look_up([profile], runtime)
    root = pdk_root(profile.id, runtime)
    base = f"{root}/{profile.id}"
    status = getattr(runtime, "status", None)
    now = status and await asyncio.to_thread(status)
    if now and now.status == "unknown" and profile.librelane_pin is not None:
        raise NoAnswer(now.detail)
    available = now is None or now.status == "available"
    if profile.librelane_pin is None or not available:
        return {"installed": False, "pdkRoot": root, "sourceCommits": [],
                "pinMatches": None, "scls": {}, "analogReady": False, "missing": [],
                "klayoutDrcDeck": _deck_label(profile),
                "detail": ("Not installable through LibreLane/ciel." if available else
                           "The EDA runtime is not available; set it up first.")}
    sources = await runtime.read_text(f"{base}/SOURCES")
    commits = {line.split()[1] for line in (sources or "").splitlines()
               if len(line.split()) >= 2}
    installed = sources is not None
    missing: list[str] = []
    scls = {}
    for scl in profile.scls:
        scls[scl] = installed and await runtime.path_is_dir(f"{base}/libs.ref/{scl}")
    analog_ready = uncompiled = False
    if installed and profile.analog:
        absent = list(await missing_analog_files(profile.id, runtime))
        analog_ready = not absent
        if profile.toolchain:
            # The first build downloads this kit, and no digital build needs the compiled models:
            # they are a step of their own, not a fault of the kit.
            kept = [label for label in absent if not label.startswith("compiled model")]
            uncompiled = kept != absent
            absent = kept
        missing.extend(absent)
    deck = _deck_label(profile)
    if profile.klayout_drc_asset and deck is None:
        missing.append("pinned KLayout DRC deck")
    if not installed and profile.toolchain:
        detail = (f"Not downloaded yet. The first build downloads it with its own LibreLane "
                  f"{profile.toolchain.librelane} ({profile.toolchain.download}).")
    elif not installed:
        detail = f"Not installed at {base}. " + (
            install_hint(profile) if profile.family == "sky130" else
            "No button installs it: How to install opens the page with the commands.")
    elif missing:
        detail = "Installed; missing " + ", ".join(missing) + "."
    elif uncompiled:
        detail = ("Installed and complete for digital builds. For circuit simulation: "
                  + install_hint(profile, "compiled model"))
    else:
        detail = "Installed and complete."
    return {"installed": installed, "pdkRoot": root, "sourceCommits": sorted(commits),
            "pinMatches": installed and profile.librelane_pin in commits, "scls": scls,
            "analogReady": analog_ready, "missing": missing, "klayoutDrcDeck": deck,
            "detail": detail}
