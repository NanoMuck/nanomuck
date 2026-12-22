"""Chip pad planning against the real sky130_ef_io interface (geometry-stripped LEF fixture)."""

from __future__ import annotations

from pathlib import Path

import pytest
from nanomuckd.chip.lef import parse_lef
from nanomuckd.chip.planner import (
    DRIVE_MODES,
    GPIO,
    PAD_CFG_TCL,
    ChipPlanError,
    chip_top_verilog,
    interface_library,
    librelane_config,
    plan_chip,
)

LEF = parse_lef((Path(__file__).parent / "fixtures" / "sky130_ef_io_interface.lef")
                .read_text(encoding="utf-8"))
PORTS = {
    "clk": {"direction": "input", "width": 1},
    "rst_n": {"direction": "input", "width": 1},
    "enable": {"direction": "input", "width": 1},
    "count": {"direction": "output", "width": 8},
}
SUPPLIES = [
    {"name": "vccd", "kind": "vccd", "side": "east"},
    {"name": "vssd", "kind": "vssd", "side": "east"},
    {"name": "vddio", "kind": "vddio", "side": "south"},
    {"name": "vssio", "kind": "vssio", "side": "south"},
    {"name": "vdda", "kind": "vdda", "side": "west"},
    {"name": "vssa", "kind": "vssa", "side": "west"},
]


def chip(**overrides) -> dict:
    base = {
        "dieArea": [0, 0, 1100, 1100],
        "clockPin": "clk",
        "pins": [
            {"name": "clk", "kind": "input", "signal": "clk", "side": "south"},
            {"name": "rst_n", "kind": "input", "signal": "rst_n", "side": "south"},
            {"name": "enable", "kind": "input", "signal": "enable", "side": "south"},
            *[{"name": f"count{i}", "kind": "output", "signal": f"count[{i}]", "side": "north",
               "driveMode": "push_pull"} for i in range(4)],
        ],
        "supplies": SUPPLIES,
    }
    base.update(overrides)
    return base


def test_lef_fixture_matches_pdk_dimensions() -> None:
    assert LEF[GPIO].width == 80.0 and LEF[GPIO].height == 210.965
    assert LEF["sky130_ef_io__corner_pad"].width == 200.0
    assert LEF["sky130_ef_io__vccd_lvc_clamped_pad"].pin("VCCD_PAD").use == "POWER"
    assert LEF[GPIO].pin("DM[2]").direction == "INPUT"


def test_the_pad_with_the_clock_of_the_design_is_the_clock_pin() -> None:
    ports = {"CLK100MHZ": PORTS["clk"], **{k: v for k, v in PORTS.items() if k != "clk"}}
    pins = [{**chip()["pins"][0], "name": "osc", "signal": "CLK100MHZ[0]"}, *chip()["pins"][1:]]
    plan = plan_chip(chip(clockPin=None, pins=pins), "counter", ports, LEF, "CLK100MHZ")
    assert plan.clock_port == "osc_pad"
    chosen = plan_chip(chip(clockPin="enable", pins=pins), "counter", ports, LEF, "CLK100MHZ")
    assert chosen.clock_port == "enable_pad"  # what the person chose counts
    for other in ("clk", None):
        assert plan_chip(chip(clockPin=None, pins=pins), "counter", ports, LEF,
                         other).clock_port is None


def test_plan_maps_pins_drive_modes_supplies_and_geometry() -> None:
    plan = plan_chip(chip(), "counter", PORTS, LEF)
    gpio = {pad.instance: pad for pad in plan.pads if pad.master == GPIO}
    assert gpio["pad_clk"].dm == "001"
    assert gpio["pad_count0"].dm == DRIVE_MODES["push_pull"][0] == "110"
    assert "totem-pole" in gpio["pad_count0"].detail
    assert plan.clock_port == "clk_pad"
    assert plan.ring_depth == 210.965
    # 1100 die - 2 x 6 seal-ring band - 2 x 200 corners
    assert plan.side_usage["south"] == {"available": 688.0, "used": 390.0}
    assert plan.core_area[0] > plan.ring_depth
    assert any("count[7] is not brought to a pad" in w for w in plan.warnings)
    assert {pad.esd for pad in plan.pads if pad.kind == "vccd"} == {"supply pad with ESD clamp"}

    verilog = chip_top_verilog(plan, "counter", {"WIDTH": 8}, PORTS)
    assert "module chip_top (" in verilog and "input clk_pad" in verilog
    assert "output count0_pad" in verilog and "lint_off ASSIGNIN" in verilog
    assert "counter #(.WIDTH(8)) core (" in verilog
    assert ".DM(3'b110)" in verilog and ".DM(3'b001)" in verilog
    assert "wire [7:0] sbport_count;" in verilog and ".count(sbport_count)" in verilog
    assert ".OUT(sbport_count[3])" in verilog and ".IN(sbport_clk)" in verilog
    assert verilog.count("(* keep *)") == 13
    assert ".TIE_HI_ESD(pad_clk_tie_hi)" in verilog and ".ENABLE_H(pad_clk_tie_hi)" in verilog
    assert "VCCD_PAD" not in verilog

    library = interface_library(plan, LEF)
    # Corners are placed by the pad-ring step, not instantiated, so they need no Liberty.
    assert "cell (sky130_ef_io__vccd_lvc_clamped_pad)" in library and GPIO not in library
    assert "sky130_ef_io__corner_pad" not in library
    assert "input_threshold_pct_rise : 50.0" in library and "VCCD_PAD" not in library

    config = librelane_config(plan, chip(), "chip/generated")
    assert config["PAD_SOUTH"] == ["pad_clk", "pad_rst_n", "pad_enable", "pad_vddio", "pad_vssio"]
    assert config["PAD_FAKE_SITES"]["sb_corner_site"] == [200.0, 204.0]
    assert set(config["PAD_LIBS"]) == {"*_tt_025C_1v80", "*_ss_100C_1v60", "*_ff_n40C_1v95"}
    assert config["CLOCK_PORT"] == "clk_pad"
    assert config["PAD_PLACE_IO_TERMINALS"] == [f"{GPIO}/PAD"]
    assert config["PAD_EDGE_SPACING"] == 6.0 and "-rotation_horizontal R180" in PAD_CFG_TCL
    assert config["KLAYOUT_SEALRING_SCRIPT"] == "dir::chip/generated/sb_sealring.py"
    # Fill is on by default and verified; Magic skips the fill cell via an empty abstract.
    assert config["KLAYOUT_FILLER_SCRIPT"] == "dir::chip/generated/sb_fill.py"
    assert config["KLAYOUT_DENSITY_RUNSET"].endswith("met_min_ca_density.lydrc")
    assert config["MAGIC_DRC_MAGLEFS"][:3] == [
        "dir::chip/generated/fill/chip_top_fill_pattern.mag",
        "dir::chip/generated/sealring/seal_ring_corner_abstract.mag",
        "dir::chip/generated/sealring/advSeal_6um_gen.mag"]
    plain = librelane_config(plan, {**chip(), "metalFill": False, "sealRing": False},
                             "chip/generated")
    assert "KLAYOUT_FILLER_SCRIPT" not in plain and "KLAYOUT_SEALRING_SCRIPT" not in plain
    assert "KLAYOUT_DENSITY_RUNSET" in plain
    assert config["PAD_CFG"] == "dir::chip/generated/sb_pad_cfg.tcl"
    assert f"pdk_dir::libs.ref/sky130_fd_io/maglef/{GPIO}.mag" in config["MAGIC_DRC_MAGLEFS"]
    assert config["ERROR_ON_KLAYOUT_DRC"] is False and config["ERROR_ON_MAGIC_DRC"] is False
    assert config["OUTPUT_CAP_LOAD"] == 5000.0 and config["IO_DELAY_CONSTRAINT"] == 20.0
    assert "3v00" in config["PAD_LIBS"]["*_ss_100C_1v60"][0]


def test_inout_and_analog_and_ties() -> None:
    ports = {**PORTS, "bus_in": {"direction": "input", "width": 1},
             "bus_out": {"direction": "output", "width": 1},
             "bus_oe": {"direction": "output", "width": 1},
             "vref": {"direction": "input", "width": 1}}
    plan = plan_chip(chip(pins=[*chip()["pins"],
                                {"name": "sda", "kind": "inout", "in": "bus_in", "out": "bus_out",
                                 "oe": "bus_oe", "side": "west", "driveMode": "open_drain"},
                                {"name": "vref", "kind": "analog", "signal": "vref",
                                 "side": "east"}]), "dut", ports, LEF)
    sda = next(p for p in plan.pads if p.instance == "pad_sda")
    assert sda.dm == "100" and "open drain" in sda.detail
    vref = next(p for p in plan.pads if p.instance == "pad_vref")
    assert vref.master == "sky130_ef_io__analog_esd_pad"
    verilog = chip_top_verilog(plan, "dut", {}, ports)
    assert ".OE_N(~sbport_bus_oe)" in verilog and ".P_CORE(sbport_vref)" in verilog

    with pytest.raises(ChipPlanError, match="acknowledgeNoEsd"):
        plan_chip(chip(pins=[*chip()["pins"], {"name": "vref", "kind": "analog", "signal": "vref",
                                              "side": "east", "esd": "noesd"}]), "dut", ports, LEF)
    tied = plan_chip(chip(pins=chip()["pins"][:1] + chip()["pins"][3:],
                          tieInputs={"rst_n": 1, "enable": 1}), "counter", PORTS, LEF)
    assert tied.ties == {"rst_n": 1, "enable": 1}
    assert "assign sbport_enable = 1'b1;" in chip_top_verilog(tied, "counter", {}, PORTS)


@pytest.mark.parametrize(("change", "message"), [
    ({"supplies": SUPPLIES[:4]}, "add supply pads for: vdda, vssa"),
    ({"dieArea": [0, 0, 700, 700]}, "between the corners"),
    ({"coreArea": [100, 100, 900, 900]}, "overlaps the pad ring"),
    ({"clockPin": "count0"}, "must name an input pin"),
    ({"pins": chip()["pins"][1:]}, "Core input clk is unconnected"),
    ({"pins": [*chip()["pins"], {"name": "clk", "kind": "input", "signal": "clk",
                                 "side": "west"}]}, "used twice"),
    ({"pins": [*chip()["pins"], {"name": "x", "kind": "output", "signal": "count[0]",
                                 "side": "west"}]}, "used by both"),
    ({"pins": [*chip()["pins"], {"name": "y", "kind": "output", "signal": "count[9]",
                                 "side": "west"}]}, "outside count"),
    ({"pins": [*chip()["pins"], {"name": "z", "kind": "output", "signal": "count",
                                 "side": "west"}]}, "8 bits wide"),
    ({"pins": [*chip()["pins"][:3], {"name": "w", "kind": "input", "signal": "count[0]",
                                     "side": "west"}]}, "is output"),
    ({"pins": [*chip()["pins"], {"name": "q", "kind": "output", "signal": "count[5]",
                                 "side": "west", "driveMode": "turbo"}]}, "unknown drive mode"),
])
def test_plan_rejects_unsafe_or_incomplete_chips(change: dict, message: str) -> None:
    with pytest.raises(ChipPlanError, match=message):
        plan_chip(chip(**change), "counter", PORTS, LEF)
