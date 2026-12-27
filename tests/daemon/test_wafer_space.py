"""wafer.space GF180MCU run target (pinned template and precheck; no EDA tools needed)."""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
from nanomuckd.models import BuildCheck
from nanomuckd.projects import ProjectService
from nanomuckd.targets import wafer_space as ws


def _project(tmp_path: Path):
    return ProjectService().create(str(tmp_path), "Chip", "ws-chip")


def _strings(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, list):
        for item in value:
            yield from _strings(item)
    elif isinstance(value, dict):
        for item in value.values():
            yield from _strings(item)


def test_pinned_assets_verify_and_name_their_sources() -> None:
    run = ws.RUNS["wafer-space-gf180-run3"]
    manifest = ws.manifest(run, verify=True)
    assert manifest["sources"]["template"]["tag"] == "1.5.8"
    assert manifest["sources"]["precheck"]["tag"] == "1.7.3"
    assert manifest["librelane"] == run.librelane and manifest["buildPdk"] == run.build_pdk
    assert "siliconbench/pdn_cfg_nosram.tcl" in manifest["derived"]


def test_flow_config_is_the_templates_merged_configuration(tmp_path: Path) -> None:
    project = _project(tmp_path)
    config = ws.flow_config(project.descriptor)
    # The template's own meta: the Chip flow with its seal-ring step.
    assert config["meta"]["flow"] == "Chip"
    assert config["meta"]["substituting_steps"]["+KLayout.SealRing"] == "KLayout.Render"
    assert config["DESIGN_NAME"] == "chip_top"
    assert config["DIE_AREA"] == [0, 0, 1936, 2531] and config["CORE_AREA"] == [
        442.4, 442.96, 1494, 2089]  # the corner on the grid of the cells
    assert config["VERILOG_FILES"] == ["dir::ws/src/chip_top.sv", "dir::src/chip_core.sv"]
    assert config["CLOCK_PERIOD"] == 40 and config["CLOCK_PORT"] == "clk_PAD"
    # Every template path now points into the staged ws/ folder; none escapes upwards.
    paths = [value for value in _strings(config) if value.startswith("dir::")]
    assert paths and all(not value.startswith("dir::..") for value in paths)
    assert config["PDN_CFG"] == "dir::ws/pdn/pdn_cfg_nosram.tcl"
    assert set(config["MACROS"]) == {"gf180mcu_ws_ip__qrcode_id", "gf180mcu_ws_ip__shuttle_id",
                                     "gf180mcu_ws_ip__project_id", "gf180mcu_ws_ip__marker",
                                     "gf180mcu_ws_ip__logo"}
    assert "PDN_MACRO_CONNECTIONS" not in config
    drc = config["KLAYOUT_DRC_OPTIONS"]
    assert drc["decks"] == "all,-antenna,-density,-cup" and drc["workers"] == ws.KLAYOUT_WORKERS
    assert config["STA_THREADS"] == ws.STA_WORKERS   # timing corners in parallel

    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["target"]["sram"] = True
    with_sram = ws.flow_config(descriptor)
    assert "gf180mcu_fd_ip_sram__sram512x8m8wm1" in with_sram["MACROS"]
    assert with_sram["PDN_CFG"] == "dir::ws/pdn/pdn_cfg.tcl"
    descriptor["target"]["slot"] = "2x2"
    with pytest.raises(ws.TargetError, match="slot must be one of"):
        ws.flow_config(descriptor)


def test_staged_design_resolves_every_template_path(tmp_path: Path) -> None:
    project = _project(tmp_path)
    design = tmp_path / "design"
    ws.stage_design(project.descriptor, design)
    config = ws.flow_config(project.descriptor)
    for value in _strings(config):
        if value.startswith("dir::ws/"):
            assert (design / value[len("dir::"):]).exists(), value  # files and include dir
    assert not (design / "ws" / "src" / "chip_core.sv").exists()  # the project's core is used
    defines = (design / "ws" / "src" / "generated_defines.svh").read_text(encoding="utf-8")
    assert "`ifndef SLOT_0P5X0P5\n`define SLOT_0P5X0P5\n`endif\n" in defines  # never twice
    nosram = (design / "ws" / "pdn" / "pdn_cfg_nosram.tcl").read_text(encoding="utf-8")
    assert "sram" not in nosram.split("# SiliconBench:")[0].lower()


def test_slot_and_precheck_checks(tmp_path: Path) -> None:
    project = _project(tmp_path)
    run = tmp_path / "run"
    run.mkdir()
    assert ws.target_checks(run, project.descriptor)["ws_slot"].status == "missing"
    (run / "resolved.json").write_text(json.dumps({"DIE_AREA": [0, 0, 1936, 2531]}))
    assert ws.target_checks(run, project.descriptor)["ws_slot"].status == "passed"
    (run / "resolved.json").write_text(json.dumps({"DIE_AREA": [0, 0, 1936, 2530]}))
    assert ws.target_checks(run, project.descriptor)["ws_slot"].status == "failed"

    # The precheck's own run directory decides: every step ran, every checker is clear.
    steps = tmp_path / "steps"
    names = ("klayout-readlayout", "klayout-checksize", "magic-drc", "checker-magicdrc",
             "klayout-drc", "checker-klayoutdrc", "klayout-writelayout")
    for index, name in enumerate(names):
        (steps / f"{index + 1:02d}-{name}").mkdir(parents=True)
    (steps / "flow.log").write_text("Check for Magic DRC errors clear.\n"
                                    "Check for KLayout DRC errors clear.\n", encoding="utf-8")
    passed = ws.precheck_check("", 0, steps)  # the console tail is not needed to pass
    assert isinstance(passed, BuildCheck) and passed.status == "passed"
    assert "All 7 precheck steps ran and all 2 checks are clear" in passed.detail
    # Every check is clear, so it was the last step itself that failed.
    killed = ws.precheck_check("[ERROR] KLayout.WriteLayout: subprocess failed with code 137", 1,
                               steps)
    assert killed.status == "failed" and killed.detail == (
        "The precheck stopped (exit 1) at its last step, klayout-writelayout: 2 of 2 checks are "
        "clear. [ERROR] KLayout.WriteLayout: subprocess failed with code 137")
    (steps / "flow.log").write_text("Check for Magic DRC errors clear.\n", encoding="utf-8")
    found = ws.precheck_check("", 0, steps)
    assert found.status == "failed"  # one checker not clear
    assert found.detail == ("The precheck ran to its end and found a problem: "
                            "1 of 2 checks are clear.")
    (steps / "07-klayout-writelayout").rmdir()  # stopped before the end
    (steps / "flow.log").write_text("Check for Magic DRC errors clear.\n"
                                    "Check for KLayout DRC errors clear.\n", encoding="utf-8")
    failed = ws.precheck_check("[10:00:00] ERROR    The precheck failed with the following", 1,
                               steps)
    assert failed.status == "failed" and failed.detail == (
        "The precheck stopped (exit 1) after checker-klayoutdrc: 2 of 2 checks are clear. "
        "[10:00:00] ERROR    The precheck failed with the following")
    assert ws.precheck_check("", 1, None).detail == (
        "The precheck stopped (exit 1) before its first step.")


def test_wafer_space_projects_build_with_the_chip_flow(tmp_path: Path) -> None:
    from nanomuckd.adapters.librelane import LibreLaneAdapter

    project = _project(tmp_path)
    adapter = LibreLaneAdapter.__new__(LibreLaneAdapter)
    assert adapter.flow_name(project) == "Chip"
    assert ws.target_of(project.descriptor)["slot"] == "0p5x0p5"


def test_an_sdc_of_the_core_is_refused_because_the_frame_brings_its_own(tmp_path: Path) -> None:
    descriptor = _project(tmp_path).descriptor
    descriptor["asic"].pop("sdc", None)
    assert ws.flow_config(descriptor)["CLOCK_PERIOD"]
    descriptor["asic"]["sdc"] = "constraints/chip_core.sdc"
    with pytest.raises(ws.TargetError, match="leave the field asic.sdc empty"):
        ws.flow_config(descriptor)
    assert any("asic.sdc" in error for error in ws.status(descriptor)["errors"])


def test_only_the_templates_untimed_pads_are_exempt_from_the_constraint_check(
        tmp_path: Path) -> None:
    from nanomuckd.build_evidence import _constraints

    step = tmp_path / "54-openroad-stapostpnr"
    (step / "nom_tt_025C_5v00").mkdir(parents=True)
    (step / "COMMANDS").write_text("openroad sta.tcl", encoding="utf-8")
    header = "check_setup -verbose -unconstrained_endpoints\n"
    template = ("Warning: There are 2 input ports missing set_input_delay.\n"
                "  analog_PAD[0]\n  clk_PAD\n"
                "Warning: There are 3 unconstrained endpoints.\n"
                "  analog_PAD[0]\n  input_PAD[0]\n  rst_n_PAD\n")
    report = step / "nom_tt_025C_5v00" / "checks.rpt"
    resolved = {"SIGNOFF_SDC_FILE": "dir::ws/chip_top.sdc"}
    report.write_text(header + template, encoding="utf-8")
    assert _constraints(tmp_path, resolved, step).status == "failed"
    check = _constraints(tmp_path, resolved, step, ws.constraint_exemption)
    assert check.status == "passed" and "analog pads carry no digital timing" in check.detail
    # A bidirectional pad or a core pin left unconstrained still fails.
    report.write_text(header + template.replace("3 unconstrained", "4 unconstrained")
                      + "  bidir_PAD[5]\n", encoding="utf-8")
    check = _constraints(tmp_path, resolved, step, ws.constraint_exemption)
    assert check.status == "failed" and "1 unconstrained endpoints (e.g. bidir_PAD[5])" in \
        check.detail


def test_delay_cells_are_kept_out_of_design_repair(tmp_path: Path) -> None:
    project = _project(tmp_path)
    assert ws.flow_config(project.descriptor)["EXTRA_EXCLUDED_CELLS"] == [
        "gf180mcu_fd_sc_mcu7t5v0__dly*"]


def test_the_3v3_domain_uses_the_templates_3v3_libraries(tmp_path: Path) -> None:
    project = _project(tmp_path)
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["target"]["domain"] = "3v3"
    with pytest.raises(ws.TargetError, match="set asic.scl to it"):
        ws.flow_config(descriptor)
    descriptor["asic"]["scl"] = "gf180mcu_as_sc_mcu7t3v3"
    domain = ws.domain_of(descriptor)
    assert (domain.pad, domain.sram) == ("gf180mcu_ocd_io", "gf180mcu_ocd_ip_sram")
    config = ws.flow_config(descriptor)
    # Latches (dlx*) stay usable; only the delay buffers are excluded.
    assert config["EXTRA_EXCLUDED_CELLS"] == ["gf180mcu_as_sc_mcu7t3v3__dlybuff_*"]
    assert not any(name.startswith("gf180mcu_ocd_ip_sram") for name in config["MACROS"])
    descriptor["target"]["sram"] = True
    assert "gf180mcu_ocd_ip_sram__sram512x8m8wm1" in ws.flow_config(descriptor)["MACROS"]
    assert ws.build_env(descriptor) == ["SRAM_DEFINE=SRAM_gf180mcu_ocd_ip_sram"]
    design = tmp_path / "design"
    ws.stage_design(descriptor, design)
    defines = (design / "ws" / "src" / "generated_defines.svh").read_text(encoding="utf-8")
    assert "`define SRAM_gf180mcu_ocd_ip_sram" in defines
    descriptor["target"]["domain"] = "1v8"
    with pytest.raises(ws.TargetError, match="domain must be one of 5v, 3v3"):
        ws.domain_of(descriptor)


def test_chip_on_board_is_opt_in(tmp_path: Path) -> None:
    project = _project(tmp_path)
    assert not ws.uses_cob(project.descriptor)
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["target"]["cob"] = True
    assert ws.uses_cob(descriptor)
    # The schema accepts both options.
    descriptor["target"]["domain"] = "3v3"
    ProjectService()._validate(descriptor)  # noqa: SLF001


def test_riscv_ooo_tutorial_project_is_complete(tmp_path: Path) -> None:
    project = ProjectService().create(str(tmp_path), "RV", "riscv-ooo")
    root = Path(project.root)
    descriptor = project.descriptor
    for relative in descriptor["design"]["sources"] + descriptor["design"]["testbenches"]:
        assert (root / relative).is_file(), relative
    # Prebuilt programs so simulation works without the RISC-V compiler; the boot ROM is
    # generated from the bootloader.
    for name in ("00_selftest", "01_hello", "02_blink", "03_benchmark"):
        assert (root / "sw" / "images" / f"{name}.hex").is_file(), name
    assert "Generated by scripts/gen_boot_rom.py" in (root / "rtl/asic/boot_rom.sv").read_text()
    config = ws.flow_config(descriptor)
    assert ws.slot_of(descriptor) == "1x1" and config["DIE_AREA"] == [0, 0, 3932, 5122]
    # 4 KB RAM as two copies (instruction, data) of eight SRAM macros each.
    instances = config["MACROS"]["gf180mcu_fd_ip_sram__sram512x8m8wm1"]["instances"]
    assert len(instances) == 16
    assert "i_chip_core.u_soc.u_ram.u_icopy.b0_0" in instances
    assert config["PDN_CFG"] == "dir::ws/pdn/pdn_cfg_srams.tcl"
    # Reset, UART RX and the GPIO inputs are synchronised in the core (asynchronous inputs).
    assert ws.async_inputs_of(descriptor) == ["rst_n_PAD", "input_PAD[0]"] + [
        f"bidir_PAD[{n}]" for n in range(1, 9)]
    assert config["VERILOG_INCLUDE_DIRS"] == ["dir::ws/src"]  # rtl/ooo is added by the adapter
    assert (root / "UPSTREAM.md").is_file() and (root / "verify" / "cosim.sh").is_file()


def test_project_srams_are_placed_and_powered(tmp_path: Path) -> None:
    project = _project(tmp_path)
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["target"]["srams"] = [
        {"instance": "u_mem.lo", "location": [500, 600]},
        {"instance": "u_mem.hi", "location": [1000, 600], "orientation": "E"}]
    config = ws.flow_config(descriptor)
    entry = config["MACROS"]["gf180mcu_fd_ip_sram__sram512x8m8wm1"]
    assert entry["instances"] == {
        "i_chip_core.u_mem.lo": {"location": [500, 600], "orientation": "N"},
        "i_chip_core.u_mem.hi": {"location": [1000, 600], "orientation": "E"}}
    assert entry["lef"] and entry["gds"]           # the template's macro views
    assert config["PDN_MACRO_CONNECTIONS"] == ["i_chip_core.u_mem.lo VDD VSS VDD VSS",
                                               "i_chip_core.u_mem.hi VDD VSS VDD VSS"]
    design = tmp_path / "design"
    ws.stage_design(descriptor, design)
    pdn = (design / "ws" / "pdn" / "pdn_cfg_srams.tcl").read_text(encoding="utf-8")
    assert '-instances "i_chip_core.u_mem.lo"' in pdn and "-pitch 426.86" in pdn
    assert '-instances "i_chip_core.u_mem.hi"' in pdn and "-pitch 479.88" in pdn
    ProjectService()._validate(descriptor)  # noqa: SLF001
    descriptor["target"]["sram"] = True
    with pytest.raises(ws.TargetError, match="not both"):
        ws.flow_config(descriptor)


def test_own_blocks_join_the_templates_macros(tmp_path: Path) -> None:
    project = _project(tmp_path)
    descriptor = json.loads(json.dumps(project.descriptor))
    block = {"instance": "u_vref", "cell": "vref_block", "gds": "layout/vref_block.gds",
             "lef": "layout/vref_block.lef", "verilog": "layout/vref_block.v",
             "location": [600, 700], "orientation": "FN", "power": ["vdd", "vss"]}
    descriptor["target"]["blocks"] = [block]
    ProjectService()._validate(descriptor)  # noqa: SLF001
    config = ws.flow_config(descriptor)
    assert config["MACROS"]["vref_block"] == {
        "gds": ["dir::layout/vref_block.gds"], "lef": ["dir::layout/vref_block.lef"],
        "vh": ["dir::layout/vref_block.v"],
        "instances": {"i_chip_core.u_vref": {"location": [600.0, 700.0], "orientation": "FN"}}}
    assert "gf180mcu_ws_ip__logo" in config["MACROS"]       # the template's macros stay
    assert config["PDN_MACRO_CONNECTIONS"] == ["i_chip_core.u_vref VDD VSS vdd vss"]
    # The template's grid plus the section that makes the block's nets routable signal nets.
    assert config["PDN_CFG"] == "dir::ws/pdn/pdn_cfg_blocks.tcl"
    # The analog pad's derived abstract, and its chip pins left to that section.
    assert "dir::ws/pads/gf180mcu_fd_io__asig_5p0.lef" in config["PAD_LEFS"]
    assert len(config["PAD_LEFS"]) == 15 and not any(
        lef.endswith("lef/gf180mcu_fd_io__asig_5p0.lef") for lef in config["PAD_LEFS"])
    assert "gf180mcu_fd_io__bi_t/PAD" in config["PAD_PLACE_IO_TERMINALS"]
    assert not any(t.startswith("gf180mcu_fd_io__asig_5p0/")
                   for t in config["PAD_PLACE_IO_TERMINALS"])
    assert ws.block_files(descriptor) == {"layout/vref_block.gds", "layout/vref_block.lef",
                                          "layout/vref_block.v"}
    # The frame comes in as the macro's own file, so a build never reads it a second time.
    without = ws.flow_config(project.descriptor)["VERILOG_FILES"]
    descriptor["design"]["sources"] = ["layout/vref_block.v", *descriptor["design"]["sources"]]
    assert ws.flow_config(descriptor)["VERILOG_FILES"] == config["VERILOG_FILES"] == without
    assert without == ["dir::ws/src/chip_top.sv", "dir::src/chip_core.sv"]
    descriptor["design"]["sources"].pop(0)
    # Two instances of one cell share one entry; a netlist is optional.
    descriptor["target"]["blocks"] = [block, {**block, "instance": "u_vref2",
                                              "location": [900, 700]}]
    descriptor["target"]["blocks"][0]["spice"] = "layout/vref_block.spice"
    descriptor["target"]["blocks"][1]["spice"] = "layout/vref_block.spice"
    config = ws.flow_config(descriptor)
    assert set(config["MACROS"]["vref_block"]["instances"]) == {"i_chip_core.u_vref",
                                                                "i_chip_core.u_vref2"}
    assert config["MACROS"]["vref_block"]["spice"] == ["dir::layout/vref_block.spice"]
    for change, message in (
            ({"gds": "../vref_block.gds"}, "inside the project"),
            ({"gds": "C:/layout/vref_block.gds"}, "inside the project"),
            ({"lef": "layout/vref_block.txt"}, "must end in"),
            ({"cell": "gf180mcu_ws_ip__logo"}, "macro of the template"),
            ({"location": [600]}, "location"),
            ({"orientation": "R90"}, "orientation"),
            ({"power": ["vdd"]}, "power")):
        broken = json.loads(json.dumps(descriptor))
        broken["target"]["blocks"] = [{**block, **change}]
        with pytest.raises(ws.TargetError, match=message):
            ws.flow_config(broken)
    twice = json.loads(json.dumps(descriptor))
    twice["target"]["blocks"] = [block, dict(block)]
    with pytest.raises(ws.TargetError, match="listed twice"):
        ws.flow_config(twice)
    other_files = json.loads(json.dumps(descriptor))
    other_files["target"]["blocks"] = [block, {**block, "instance": "u_b", "gds": "b.gds"}]
    with pytest.raises(ws.TargetError, match="two different sets of files"):
        ws.flow_config(other_files)
    descriptor["target"]["sram"] = True
    with pytest.raises(ws.TargetError, match="not\\s+with target.sram"):
        ws.flow_config(descriptor)


BLOCK_LEF = """VERSION 5.7 ;
MACRO vref_block
  CLASS BLOCK ;
  SIZE 100.000 BY 160.000 ;
  PIN vdd
    USE POWER ;
    PORT
      LAYER Metal4 ;
        RECT 3.000 2.000 8.000 158.000 ;
    END
  END vdd
  PIN vss
    USE GROUND ;
    PORT
      LAYER Metal3 ;
        RECT 92.000 2.000 97.000 158.000 ;
    END
  END vss
END vref_block
END LIBRARY
"""


def test_own_block_nets_become_routable_signal_nets(tmp_path: Path) -> None:
    project = _project(tmp_path)
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["target"]["blocks"] = [{"instance": "u_vref", "cell": "vref_block",
                                       "gds": "layout/v.gds", "lef": "layout/v.lef",
                                       "verilog": "layout/v.v", "location": [600, 700]}]
    ws.stage_design(descriptor, tmp_path / "design")
    pdn = tmp_path / "design" / "ws" / "pdn"
    text = (pdn / "pdn_cfg_blocks.tcl").read_bytes().decode("utf-8")
    nosram = (pdn / "pdn_cfg_nosram.tcl").read_text(encoding="utf-8")
    assert text.startswith(nosram)                      # the template's grid, unchanged
    assert "foreach nanomuck_inst {{i_chip_core.u_vref}}" in text
    # The analog pads' chip pins on their core-side Metal2, then only formerly special nets
    # (analog pad nets) become signal nets and "do not touch"; digital inputs stay ordinary.
    assert 'place_io_terminals -allow_non_top_layer "[$inst getName]/ASIG5V"' in text
    assert text.index("place_io_terminals") < text.index("$net clearSpecial")
    # ... cut to a 2 um stub outside the pad (a chip pin inside the pad's pin stops extraction).
    assert "set stub [expr {2 * [[ord::get_db_block] getDbUnitsPerMicron]}]" in text
    assert text.index("odb::dbBPin_create $bterm") < text.index("$net clearSpecial")
    assert "$net clearSpecial" in text and "$net setDoNotTouch 1" in text
    assert '[$net getSigType] != "SIGNAL" || ![$net isSpecial]' in text
    assert "\r" not in text
    pad = (tmp_path / "design" / "ws" / "pads" / "gf180mcu_fd_io__asig_5p0.lef").read_bytes()
    assert pad == (ws.assets(ws.run_of(descriptor)) / "siliconbench"
                   / "gf180mcu_fd_io__asig_5p0.lef").read_bytes()
    # With own SRAMs, their grids stay in the file too.
    descriptor["target"]["srams"] = [{"instance": "u_ram", "location": [1000, 1500]}]
    ws.stage_design(descriptor, tmp_path / "design")
    text = (pdn / "pdn_cfg_blocks.tcl").read_text(encoding="utf-8")
    assert ws.sram_pdn_tcl(descriptor["target"]["srams"]) in text


def test_the_derived_analog_pad_abstract_only_drops_the_bond_pad_port(tmp_path: Path) -> None:
    run = ws.run_of(_project(tmp_path).descriptor)
    data = ws.manifest(run)  # verifies every pinned asset, this one included
    name = "siliconbench/gf180mcu_fd_io__asig_5p0.lef"
    assert name in data["files"] and "bond pad" in data["derived"][name]
    text = (ws.assets(run) / name).read_text(encoding="utf-8")
    pin = text[text.index("  PIN ASIG5V"):text.index("  END ASIG5V")]
    assert "LAYER Metal5" not in pin and pin.count("LAYER Metal2") == 8
    obs = text[text.index("  OBS"):]
    assert "LAYER Metal5 ;\n        RECT 7.500 2.000 67.500 62.000 ;" in obs


def test_own_blocks_are_checked_against_their_lef(tmp_path: Path) -> None:
    project = _project(tmp_path)
    descriptor = json.loads(json.dumps(project.descriptor))
    block = {"instance": "u_vref", "cell": "vref_block", "gds": "layout/vref_block.gds",
             "lef": "layout/vref_block.lef", "verilog": "layout/vref_block.v",
             "location": [600, 700], "power": ["vdd", "vss"]}
    descriptor["target"]["blocks"] = [block]
    folder = tmp_path / "design"
    assert ws.block_placement_errors(descriptor, folder) == [
        "block u_vref: layout/vref_block.lef cannot be read"]
    # A file of the same name in another folder is named; one in a hidden folder is a build's own.
    hidden = folder / ".wafersmith" / "runs" / "asic-1"
    hidden.mkdir(parents=True)
    (hidden / "vref_block.lef").write_text(BLOCK_LEF, encoding="utf-8")
    assert ws.block_placement_errors(descriptor, folder) == [
        "block u_vref: layout/vref_block.lef cannot be read"]
    (folder / "vref_block.lef").write_text(BLOCK_LEF, encoding="utf-8")
    assert ws.block_placement_errors(descriptor, folder) == [
        "block u_vref: layout/vref_block.lef is not there. A file with this name is at "
        "vref_block.lef"]
    (folder / "layout").mkdir(parents=True)
    (folder / "layout" / "vref_block.lef").write_text(BLOCK_LEF, encoding="utf-8")
    errors = ws.block_placement_errors(descriptor, folder)
    assert errors == ["block u_vref: its power pin vss must be a Metal4 strap (it is on Metal3); "
                      "the power grid connects Metal5 straps to the blocks' Metal4 pins"]
    (folder / "layout" / "vref_block.lef").write_text(
        BLOCK_LEF.replace("LAYER Metal3", "LAYER Metal4"), encoding="utf-8")
    assert ws.block_placement_errors(descriptor, folder) == []
    # Rotated by E: 160 wide, 100 high. The 0p5x0p5 core ends at x 1494.
    descriptor["target"]["blocks"] = [{**block, "location": [1400, 700], "orientation": "E"},
                                      {**block, "instance": "u_b", "location": [650, 750]}]
    descriptor["target"]["srams"] = [{"instance": "u_mem", "location": [500, 500]}]
    errors = ws.block_placement_errors(descriptor, folder)
    assert errors[0].startswith("block u_vref (1400, 700)–(1560, 800) is outside the core area")
    assert "block u_b overlaps SRAM u_mem" in errors and len(errors) == 2
    descriptor["target"]["blocks"][1]["cell"] = "other"
    descriptor["target"]["blocks"][1]["lef"] = "layout/vref_block.lef"
    assert ("block u_b: layout/vref_block.lef has no MACRO other with a SIZE"
            in ws.block_placement_errors(descriptor, folder))


def test_async_inputs_drop_only_their_hold_check(tmp_path: Path) -> None:
    project = _project(tmp_path)
    descriptor = json.loads(json.dumps(project.descriptor))
    design = tmp_path / "design"
    ws.stage_design(descriptor, design)
    template_sdc = (design / "ws" / "chip_top.sdc").read_text(encoding="utf-8")
    assert "set_false_path" not in template_sdc     # nothing added unless declared
    descriptor["target"]["asyncInputs"] = ["rst_n_PAD", "input_PAD[0]", "bidir_PAD[3]"]
    ProjectService()._validate(descriptor)  # noqa: SLF001
    ws.stage_design(descriptor, design)
    sdc = (design / "ws" / "chip_top.sdc").read_bytes().decode("utf-8")
    assert sdc.startswith(template_sdc)               # the template's constraints, unchanged
    added = sdc[len(template_sdc):]
    assert "set_false_path -hold -from [get_ports {rst_n_PAD input_PAD[0] bidir_PAD[3]}]" in added
    assert "-setup" not in added and "\r" not in added
    descriptor["target"]["asyncInputs"] = ["i_chip_core.u_soc.rx"]
    with pytest.raises(ws.TargetError, match="not an input pad"):
        ws.flow_config(descriptor)


def test_sram_placement_is_checked_before_a_build(tmp_path: Path) -> None:
    project = _project(tmp_path)
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["target"]["slot"] = "1x1"   # core area (442, 442)-(3490, 4680)
    descriptor["target"]["srams"] = [
        {"instance": "u_mem.a", "location": [500, 600]},
        {"instance": "u_mem.b", "location": [500 + 431.86, 600]},           # touches a: fine
        {"instance": "u_mem.c", "location": [1500, 600], "orientation": "E"}]
    assert ws.sram_placement_errors(descriptor) == []
    assert ws.sram_outline(descriptor["target"]["srams"][2]) == (1500, 600, 1500 + 484.88,
                                                                 600 + 431.86)
    descriptor["target"]["srams"][1]["location"] = [800, 700]               # overlaps a
    descriptor["target"]["srams"][2]["location"] = [3200, 600]              # E: past 3490
    errors = ws.sram_placement_errors(descriptor)
    assert "SRAM u_mem.a overlaps u_mem.b" in errors
    assert any("u_mem.c" in error and "outside the core area" in error for error in errors)
    with pytest.raises(ws.TargetError, match="overlaps"):
        ws.flow_config(descriptor)
    status = ws.status(descriptor)
    assert status["errors"] and "overlaps" in status["errors"][0]


def test_pad_ring_names_every_pad_with_its_port_and_role(tmp_path: Path) -> None:
    project = _project(tmp_path)
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["target"]["slot"] = "1x1"
    ring = ws.pad_ring(descriptor)
    assert [len(ring[side]) for side in ("south", "east", "north", "west")] == [17, 20, 17, 20]
    assert ring["south"][0] == {"cell": "clk_pad", "port": "clk_PAD", "role": "clock"}
    assert ring["south"][2] == {"cell": "bidir[0].pad", "port": "bidir_PAD[0]", "role": "bidir"}
    assert ring["west"][-1] == {"cell": "inputs[0].pad", "port": "input_PAD[0]", "role": "input"}
    assert ring["north"][0]["port"] == "analog_PAD[1]"
    roles = [pad["role"] for side in ring.values() for pad in side]
    assert roles.count("bidir") == 40 and roles.count("input") == 12 and "other" not in roles
    assert {"io-supply", "core-supply"} <= set(roles)
    assert ws.status(descriptor)["padRing"] == ring


NETLIST = r"""
 gf180mcu_fd_io__bi_24t \bidir[3].pad  (.A(net10),
    .OE(net11),
    .PAD(bidir_PAD[3]));
 gf180mcu_fd_io__bi_24t \bidir[12].pad  (.A(net20),
    .OE(net21),
    .PAD(bidir_PAD[12]));
 gf180mcu_fd_io__bi_24t \bidir[13].pad  (.A(net30), .OE(1'b0), .PAD(bidir_PAD[13]));
 gf180mcu_fd_sc_mcu7t5v0__tiel \bidir[12].pad_1  (.ZN(net20));
 gf180mcu_fd_sc_mcu7t5v0__tiel \bidir[12].pad_2  (.ZN(net21));
 gf180mcu_fd_sc_mcu7t5v0__tieh \bidir[3].pad_9  (.Z(net11));
 gf180mcu_fd_sc_mcu7t5v0__dffq_1 _42_ (.D(x), .CLK(clk), .Q(net10));
"""


def test_unused_pads_are_proven_tied_off_from_the_netlist(tmp_path: Path) -> None:
    # bidir[12]: OE from a tie-low cell; bidir[13]: OE a literal 0; bidir[3] drives (OE high).
    assert ws.tied_off_outputs(NETLIST) == {"bidir_PAD[12]", "bidir_PAD[13]"}
    tied = frozenset(ws.tied_off_outputs(NETLIST))
    assert "never drive" in ws.constraint_exemption("unconstrained endpoints", "bidir_PAD[12]",
                                                    tied)
    assert ws.constraint_exemption("unconstrained endpoints", "bidir_PAD[3]", tied) is None
    assert ws.constraint_exemption("unconstrained endpoints", "bidir_PAD[12]") is None
    run = tmp_path / "run"
    (run / "final" / "nl").mkdir(parents=True)
    (run / "final" / "nl" / "chip_top.nl.v").write_text(NETLIST, encoding="utf-8")
    assert ws.tied_off_outputs_of(run) == {"bidir_PAD[12]", "bidir_PAD[13]"}
    assert ws.tied_off_outputs_of(tmp_path / "missing") == set()


FIXED = r"""
 gf180mcu_fd_io__bi_24t \bidir[20].pad  (.A(low20),
    .CS(low20),
    .OE(high20),
    .PAD(bidir_PAD[20]),
    .Y(\i_chip_core.bidir_in[20] ));
 gf180mcu_fd_io__bi_24t \bidir[21].pad  (.A(1'b1), .OE(1'b1), .PAD(bidir_PAD[21]));
 gf180mcu_fd_sc_mcu7t5v0__tiel \bidir[20].pad_1  (.ZN(low20));
 gf180mcu_fd_sc_mcu7t5v0__tieh \bidir[20].pad_2  (.Z(high20));
"""
LIVE = r"""
 gf180mcu_fd_io__bi_24t \bidir[22].pad  (.A(low20), .OE(net9), .PAD(bidir_PAD[22]));
 gf180mcu_fd_io__bi_24t \bidir[23].pad  (.OE(high20), .PAD(bidir_PAD[23]));
 gf180mcu_fd_io__bi_24t \bidir[24].pad  (.A(net8), .OE(high20), .PAD(bidir_PAD[24]));
 gf180mcu_fd_sc_mcu7t5v0__dffq_1 _43_ (.D(x), .CLK(clk), .Q(net9));
 gf180mcu_fd_sc_mcu7t5v0__buf_1 _44_ (.I(low20), .Z(net8));
"""


def test_a_pad_with_a_fixed_level_has_nothing_to_time(tmp_path: Path) -> None:
    """Pads without a job that chip_core switches on and holds at 0 or 1: a chip with 23 of them
    was refused although every other check was clear."""
    assert ws.constant_outputs(FIXED) == {"bidir_PAD[20]", "bidir_PAD[21]"}
    assert ws.tied_off_outputs(FIXED) == set()       # they drive: that proof stays what it was
    (tmp_path / "final" / "nl").mkdir(parents=True)
    (tmp_path / "final" / "nl" / "chip_top.nl.v").write_text(NETLIST + FIXED, encoding="utf-8")
    exempt = ws.exemption_of(tmp_path)
    assert "fixed level" in exempt("unconstrained endpoints", "bidir_PAD[20]")
    assert "never drive" in exempt("unconstrained endpoints", "bidir_PAD[12]")
    assert exempt("input ports missing set_input_delay", "bidir_PAD[20]") is None
    assert ws.exemption_of(tmp_path / "missing")("unconstrained endpoints", "bidir_PAD[20]") is None


def test_an_enabled_pad_with_live_data_is_not_exempt(tmp_path: Path) -> None:
    """Enabled for good, but its data comes from a register (3) or a gate (24). Data at a fixed
    level, but its enable moves (22). A pin that the netlist does not show (23)."""
    (tmp_path / "final" / "nl").mkdir(parents=True)
    (tmp_path / "final" / "nl" / "chip_top.nl.v").write_text(NETLIST + FIXED + LIVE,
                                                             encoding="utf-8")
    exempt = ws.exemption_of(tmp_path)
    assert ws.constant_outputs(NETLIST + FIXED + LIVE) >= {"bidir_PAD[20]", "bidir_PAD[21]"}
    for pad in (3, 22, 23, 24):
        assert exempt("unconstrained endpoints", f"bidir_PAD[{pad}]") is None


def test_the_pins_of_the_proof_are_those_of_the_frame(tmp_path: Path) -> None:
    """A new template with other pin names must not make the proof wrong without a word."""
    ws.stage_design(_project(tmp_path).descriptor, tmp_path / "design")
    frame = (tmp_path / "design" / "ws" / "src" / "chip_top.sv").read_text(encoding="utf-8")
    pad = frame.split("io__bi_24t pad (", 1)[1].split(");", 1)[0]
    assert re.search(r"\.A\s+\(bidir_CORE2PAD\[i\]\)", pad)
    assert re.search(r"\.OE\s+\(bidir_CORE2PAD_OE\[i\]\)", pad)


LOADS = """max capacitance

Pin                                        Limit         Cap       Slack
------------------------------------------------------------------------
bidir_PAD[0]                            0.200000    3.530755   -3.330755 (VIOLATED)
bidir[0].pad/PAD                        0.200000    3.530755   -3.330755 (VIOLATED)
input_PAD[2]                            0.200000    3.192950   -2.992950 (VIOLATED)
rst_n_PAD                               0.200000    3.192950   -2.992950 (VIOLATED)
clk_PAD                                 0.200000    3.189740   -2.989740 (VIOLATED)
"""
CLOCK_ROOT = "clkbuf_0_clk_PAD2CORE/Z                 0.200000    0.263166   -0.063165 (VIOLATED)\n"


@pytest.mark.parametrize(("extra", "domain", "status"), [
    ("", "5v", "passed"),
    (CLOCK_ROOT, "5v", "review"),                                       # a core pin stays a finding
    ("bidir_PAD[1]   0.200000   50.100000   -49.900000 (VIOLATED)\n", "5v", "review"),
    ("clk_pad/Y   0.200000   0.510000   -0.310000 (VIOLATED)\n", "5v", "review"),
    ("bidir[1].pad/ASIG   0.200000   0.300000   -0.100000 (VIOLATED)\n", "5v", "review"),
    ("", "3v3", "review"),                                              # limits not known there
])
def test_pad_loads_are_judged_by_the_limit_of_the_pad_library(
        tmp_path: Path, extra: str, domain: str, status: str) -> None:
    from nanomuckd.adapters.librelane import LibreLaneAdapter
    corner = tmp_path / "54-openroad-stapostpnr" / "max_ss_125C_4v50"
    corner.mkdir(parents=True)
    (corner / "checks.rpt").write_text(LOADS + extra, encoding="utf-8")
    descriptor = {"asic": {"scl": ws.DOMAINS[domain].scl},
                  "target": {"profile": "wafer-space-gf180-run3", "domain": domain}}
    check = LibreLaneAdapter._electrical_checks(
        tmp_path, None, ws.is_pad_pin, ws.pad_load_limit(descriptor))["max_cap"]
    assert check.status == status and check.required is False
    if status == "passed":
        assert check.value == 0 and "3.53 pF of 50 pF" in check.detail
        assert "The load of your board is not in these numbers." in check.detail


def test_the_pad_limits_were_read_from_the_process_files_that_the_run_builds_with() -> None:
    """Another PDK commit: read max_capacitance in its gf180mcu_fd_io Liberty files again."""
    assert {run.build_pdk for run in ws.RUNS.values()} == {ws.PAD_LIBRARY_PDK}


def test_stage_follows_the_librelane_step_not_keywords() -> None:
    from nanomuckd.adapters.librelane import LibreLaneAdapter as A
    run = "Logging subprocess to 'runs/asic-1/{step}/x.log'"
    assert A._stage_from_line(run.format(step="06-yosys-synthesis")) == "synthesis"
    assert A._stage_from_line(run.format(step="43-openroad-detailedrouting")) == "routing"
    assert A._stage_from_line(run.format(step="35-openroad-stamidpnr-1")) is None
    assert A._stage_from_line(run.format(step="54-openroad-stapostpnr")) == "sta"
    assert A._stage_from_line(run.format(step="68-klayout-drc")) == "drc_lvs"
    assert A._stage_from_line(run.format(step="73-netgen-lvs")) == "drc_lvs"
    assert A._stage_from_line(run.format(step="34-openroad-cts")) == "cts"
    # The router's own lines mention DRC: they must not end the routing stage.
    assert A._stage_from_line("+ detailed_route -output_drc /tmp/x/43-x/chip_top.drc") is None
    assert A._stage_from_line("[INFO DRT-0199]   Number of violations = 12.") is None
    assert A._stage_from_line("[11:00:01] Running 'Magic.DRC' at step.py:1138") == "drc_lvs"
    assert A._stage_from_line("Running 'OpenROAD.DetailedRouting' ...") == "routing"
    # Free text never switches the stage (a PDN warning that mentions LVS, a DRC count).
    assert A._stage_from_line("   by OpenROAD PSM- you may ignore these if LVS") is None
    assert A._stage_from_line("Magic DRC errors: 0") is None


def test_the_advice_fits_the_frame(tmp_path: Path) -> None:
    """With the frame the field asic.sdc must stay empty: "constrain them in the project SDC" sent
    people to a place that is refused."""
    from nanomuckd.build_evidence import _constraints
    from nanomuckd.overview import check_hint

    step = tmp_path / "54-openroad-stapostpnr"
    (step / "nom_tt").mkdir(parents=True)
    (step / "COMMANDS").write_text("sta", encoding="utf-8")
    (step / "nom_tt" / "checks.rpt").write_text(
        "check_setup -verbose\nWarning: There are 1 unconstrained endpoints.\n  bidir_PAD[3]\n",
        encoding="utf-8")
    framed = _constraints(tmp_path, {}, step, ws.exemption_of(tmp_path))
    assert framed.status == "failed" and "bidir_PAD[3]" in framed.detail
    assert "Set bidir_oe to 0 for pads without a job." in framed.detail
    assert "project SDC" not in framed.detail
    assert "bidir_oe to 0" in check_hint(framed.model_dump())
    own = _constraints(tmp_path, {}, step)
    assert "in the project SDC" in own.detail and "project SDC" in check_hint(own.model_dump())


def test_the_repair_for_slow_wires_is_offered_and_never_switched_on(tmp_path: Path) -> None:
    """Two chips of one circuit in this frame: 7 slow pins without it, none with it."""
    project = _project(tmp_path)
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["asic"].pop("overrides", None)
    offer = ws.status(descriptor)["repairOffer"]
    assert offer["setting"] == "RUN_POST_GRT_DESIGN_REPAIR"
    assert "repair for slow wires after routing is off" in offer["said"]
    for measured in ("One small chip", "7 pins", "none with it", "53 and 52 minutes"):
        assert measured in offer["said"]
    assert "Your chip can come out differently." in offer["said"]
    # Only said: the build and its errors are as they were.
    assert "RUN_POST_GRT_DESIGN_REPAIR" not in ws.flow_config(descriptor)
    assert ws.status(descriptor)["errors"] == []
    # Whoever has set it, on or off, has decided.
    for chosen in (True, False):
        descriptor["asic"]["overrides"] = {"RUN_POST_GRT_DESIGN_REPAIR": chosen}
        assert ws.status(descriptor)["repairOffer"] is None
    del descriptor["target"]
    assert "repairOffer" not in ws.status(descriptor)
