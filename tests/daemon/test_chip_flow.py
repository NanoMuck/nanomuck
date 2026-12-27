"""Chip builds through the LibreLane adapter (test-double runtime; not EDA evidence)."""

from __future__ import annotations

import ast
import asyncio
import inspect
import json
import os
import re
from datetime import UTC, datetime
from pathlib import Path

import klayout.db as db
import pytest
from librelane_evidence import write_build_evidence
from nanomuckd.adapters import librelane
from nanomuckd.adapters.librelane import STAGES, LibreLaneAdapter
from nanomuckd.build_evidence import recheck_constraints
from nanomuckd.chip.finishing import fill_findings_text, filler_at
from nanomuckd.chip.magic_log import scan_magic_logs
from nanomuckd.chip.service import ChipService
from nanomuckd.drc_findings import drawing_findings, klayout_focus_macro, run_findings
from nanomuckd.events import EventHub
from nanomuckd.flows.base import NOW, doing_now
from nanomuckd.jobs import FlowJobManager
from nanomuckd.models import Job, ProjectInfo, RuntimeStatus
from nanomuckd.overview import check_hint
from nanomuckd.pipeline import build_pipeline
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import ProcessResult, Runtime

FIXTURE = (Path(__file__).parent / "fixtures" / "sky130_ef_io_interface.lef").read_text("utf-8")
SUPPLIES = [{"name": k, "kind": k, "side": side} for k, side in (
    ("vccd", "east"), ("vssd", "east"), ("vddio", "south"), ("vssio", "south"),
    ("vdda", "west"), ("vssa", "west"))]
CHIP = {
    "dieArea": [0, 0, 1100, 1100], "clockPin": "clk", "supplies": SUPPLIES,
    "coreParameters": {"WIDTH": 8},
    "pins": [{"name": "clk", "kind": "input", "signal": "clk", "side": "south"},
             {"name": "rst_n", "kind": "input", "signal": "rst_n", "side": "south"},
             {"name": "enable", "kind": "input", "signal": "enable", "side": "south"},
             {"name": "count0", "kind": "output", "signal": "count[0]", "side": "north"}],
}


class ChipRuntime(Runtime):
    """Test double: Yosys port elaboration, pad LEF reads and LibreLane chip output."""

    def __init__(self, magic_error: str | None = None) -> None:
        self.commands: list[list[str]] = []
        self.magic_error = magic_error
        # Rules Magic reports on full foundry geometry in every re-check window;
        # None makes the re-check fail to run.
        self.full_geometry: dict[str, int] | None = {}
        self.not_read: set[str] = set()  # cells that Magic could not read: it makes empty ones
        self.pad_alone: set[str] = set()  # rules that the pad cell by itself has there too
        # Metal of the pad ring: pieces with their rails; None makes KLayout give no result.
        self.nets: list[list[str]] | None = [["VCCD"], ["VSSD"], ["VDDIO"], ["VSSIO"]]
        self.pieces = [{"cell": "sky130_ef_io__gpiov2_pad_wrapped", "inner": "overlay",
                        "rails": ["VSSD"]}]
        self.startup_ok = True

    def status(self) -> RuntimeStatus:
        return RuntimeStatus(type="linux", status="available", detail="test double")

    async def tool_version(self, executable: str) -> str | None:
        return "LibreLane 3.test" if executable == "librelane" else None

    async def read_text(self, path: str, limit: int = 65536) -> str | None:
        return FIXTURE if path.endswith("sky130_ef_io.lef") else None

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        self.commands.append(command)
        if command[0] == "yosys" and command[-1].endswith("cdc.ys"):
            return ProcessResult(returncode=1)  # structural CDC check: not modelled here
        if command[0] == "yosys":
            script = (cwd / command[-1]).read_text(encoding="utf-8")
            assert "-chparam WIDTH 8" in script
            output = cwd / script.split("write_json ")[1].strip()
            output.write_text(json.dumps({"modules": {"$paramod\\counter\\WIDTH=8": {"ports": {
                "clk": {"direction": "input", "bits": [2]},
                "rst_n": {"direction": "input", "bits": [3]},
                "enable": {"direction": "input", "bits": [4]},
                "count": {"direction": "output", "bits": list(range(5, 13))},
            }}}}), encoding="utf-8")
            return ProcessResult(returncode=0)
        if command[0] == "env" and "magic" in command:
            if self.full_geometry is None:
                return ProcessResult(returncode=1)
            script = (cwd / command[-1]).read_text(encoding="utf-8")
            assert "drc style drc(full)" in script  # nwell.4 is not in Magic's default rules
            await on_output("SBSTYLE drc(full)")
            await on_output("SBSCALE 0.005")
            for cell in re.findall(r"^sbload (\S+)$", script, re.M):
                size = 1 if cell in self.not_read else 10_000_000
                await on_output(f"SBCELL {cell} 0 0 {size} {size}")
            for tag, *area in re.findall(
                    r"^sbwindow \{(SB\w+ \d+)\} (\S+) (\S+) (\S+) (\S+)$", script, re.M):
                await on_output(f"{tag} BEGIN")
                x0, y0, x1, y1 = (round(float(value) / 0.005) for value in area)
                for rule, count in self.full_geometry.items():
                    if tag.startswith("SBPAD") and rule not in self.pad_alone:
                        continue
                    await on_output(f"{tag} RULE {rule}")
                    for _ in range(count):
                        await on_output(f"{tag} BOX {x0} {y0} {x1} {y1}")
                await on_output(f"{tag} END")
            return ProcessResult(returncode=0)
        if command[0] == "klayout" and command[-1] == "wafersmith-ring.py":
            if self.nets is not None:
                plan = json.loads((cwd / "wafersmith-ring-plan.json").read_text("utf-8"))
                (cwd / "wafersmith-ring.json").write_text(json.dumps({
                    "nets": self.nets, "pins": len(plan["pins"]), "offMetal": 0,
                    "joinedInPad": {}, "pieces": [self.pieces for _ in plan["boxes"]]}))
            return ProcessResult(returncode=0)
        if command[0] == "klayout":
            return ProcessResult(returncode=0)
        if command[0] == "python3" and command[1].endswith("sky130_gen_sealring.py"):
            target = (cwd / command[4]).resolve()
            target.mkdir(parents=True, exist_ok=True)
            for name in ("advSeal_6um_gen.gds", "advSeal_6um_gen.mag",
                         "seal_ring_corner_abstract.mag"):
                (target / name).write_text("generated", encoding="utf-8")
            self.sealring = command[2:4]
            return ProcessResult(returncode=0)
        if command[0] == "iverilog":
            return ProcessResult(returncode=0 if self.startup_ok else 1)
        if command[0] == "vvp":
            # Mirrors the foundry models: outputs undefined while VCCD is off, then
            # defined once reset has been applied.
            source = (cwd / "wafersmith-startup_tb.v").read_text(encoding="utf-8")
            outputs = source.split("always @(", 1)[1].split(")", 1)[0].count(" or ") - 1
            x, zero = " x" * outputs, " 0" * outputs
            first = ("1 0" if "+vddio_first" in command else "0 1")
            for line in (f"SBSTATE 0 0 0{x}", f"SBSTATE 100000 {first}{x}",
                         f"SBSTATE 200000 1 1{x}", f"SBSTATE 200000 1 1{zero}", "SBEND 400000"):
                await on_output(line)
            return ProcessResult(returncode=0)
        assert command[0] == "librelane"
        tag = command[command.index("--run-tag") + 1]
        run = cwd / "runs" / tag
        (run / "final" / "gds").mkdir(parents=True)
        (run / "final" / "gds" / "chip_top.gds").write_bytes(b"GDS")
        (run / "56-magic-streamout").mkdir()
        lines = ['Error while reading cell "sky130_fd_io__overlay_vddio_lvc" (byte position 1): '
                 "Boundary is not closed.",
                 'Error while reading cell "x" (byte position 2): '
                 "Warning: placed on top of itself."]
        if self.magic_error:
            lines.append(self.magic_error)
        (run / "56-magic-streamout" / "magic-streamout.log").write_text("\n".join(lines))
        write_build_evidence(run)
        # Clean DRC reports and the final DEF that the chip DRC policy locates against.
        (run / "final" / "def").mkdir(parents=True)
        (run / "final" / "def" / "chip_top.def").write_text(DEF, encoding="utf-8")
        for name, text in (("68-klayout-drc/reports/drc.klayout.lyrdb",
                            "<report-database><items/></report-database>"),
                           ("67-magic-drc/reports/drc.magic.rpt", "chip_top\n----\n"),
                           ("71-magic-spiceextraction/feedback.txt", "")):
            (run / name).parent.mkdir(parents=True, exist_ok=True)
            (run / name).write_text(text, encoding="utf-8")
        return ProcessResult(returncode=0)


@pytest.fixture
def pdk(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "pdks"
    (root / "sky130A" / "libs.tech" / "openlane").mkdir(parents=True)
    (root / "sky130A" / "libs.tech" / "openlane" / "config.tcl").touch()
    (root / "sky130A" / "libs.ref" / "sky130_fd_sc_hd").mkdir(parents=True)
    monkeypatch.setenv("NANOMUCK_PDK_ROOT", str(root))


async def _run(tmp_path: Path, runtime: ChipRuntime, keep: bool = False,
               files: dict[str, str] | None = None):
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Chip", "counter")
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["asic"].pop("dieArea")
    descriptor["chip"] = CHIP
    project = projects.save_settings(project.descriptorPath, project.descriptor, descriptor)
    for name, text in (files or {}).items():
        (Path(project.root) / name).write_text(text, encoding="utf-8")
    adapter = LibreLaneAdapter(runtime, projects, chip=ChipService(runtime, projects))
    manager = FlowJobManager(adapter, EventHub(), projects, STAGES)
    job = await manager.create(project)
    try:
        async with asyncio.timeout(15):
            while True:
                current = manager.get(job.id)
                if current.status not in {"queued", "running"}:
                    return (project, current, manager) if keep else (project, current)
                await asyncio.sleep(0.02)
    except TimeoutError as error:
        raise AssertionError(
            f"Fake chip flow did not finish: {manager.get(job.id).stage}"
        ) from error


async def test_chip_build_generates_padframe_and_uses_chip_flow(tmp_path: Path, pdk: None) -> None:
    runtime = ChipRuntime()
    project, job = await _run(tmp_path, runtime)
    assert job.status == "succeeded", job.error
    command = next(c for c in runtime.commands if c[0] == "librelane")
    assert command[command.index("--flow") + 1] == "Chip"
    root = Path(project.root)
    config = json.loads((root / job.generatedConfig).read_text(encoding="utf-8"))
    assert config["meta"]["flow"] == "Chip" and config["DESIGN_NAME"] == "chip_top"
    assert config["VERILOG_FILES"][-1] == "dir::chip/generated/chip_top.v"
    assert config["PAD_NORTH"] == ["pad_count0"] and config["CLOCK_PORT"] == "clk_pad"
    assert config["MAGIC_CAPTURE_ERRORS"] is False and "DIE_AREA" in config
    design = root / ".wafersmith" / "runs" / job.id / "design"
    assert (design / "chip" / "generated" / "chip_top.v").is_file()
    assert (design / "chip" / "generated" / "sb_pad_interface.lib").is_file()
    plan = json.loads((root / "chip" / "generated" / "chip-plan.json").read_text(encoding="utf-8"))
    assert plan["kind"] == "wafersmith.chip-plan" and plan["corePorts"]["count"]["width"] == 8
    assert any("Accepted known PDK issue" in line for line in job.logs)
    assert any("count[7] is not brought to a pad" in line for line in job.logs)
    # The pad ring is made before the first step, and no step counts as done because of it.
    assert any("Making the pad ring" in line for line in job.logs)
    marks = [line.partition("]")[0] for line in job.logs if line.startswith("[stage:")]
    assert marks[0] == "[stage:lint"


async def test_a_timing_file_of_the_inner_design_is_not_used_for_the_chip(
        tmp_path: Path, pdk: None) -> None:
    """The sample's file names clk, rst_n and enable. The pins of the chip are clk_pad and so on:
    with that file the finished chip had no clock at all."""
    runtime = ChipRuntime()
    project, job = await _run(tmp_path, runtime)
    assert project.descriptor["asic"]["sdc"] == "constraints/counter.sdc"
    config = json.loads((Path(project.root) / job.generatedConfig).read_text(encoding="utf-8"))
    assert "PNR_SDC_FILE" not in config and "SIGNOFF_SDC_FILE" not in config
    assert config["CLOCK_PORT"] == "clk_pad" and config["OUTPUT_CAP_LOAD"]
    assert job.toolVersions["constraints"] == (
        "generic (constraints/counter.sdc does not name the pins of the chip)")
    assert any("constraints/counter.sdc names clk, enable, rst_n." in line
               and "clk_pad" in line for line in job.logs)
    check = next(c for c in job.buildEvidence.checks if c.id == "constraints")
    said = ("constraints/counter.sdc does not name the pins of the chip, so this build did not use "
            "it. Write every line with the names of the pins and remove the old names.")
    assert check.status == "review" and said in check.detail
    assert "no project SDC" not in check.detail and "Add asic.sdc" not in check.detail
    assert "_pad at the end" in check_hint(check.model_dump())  # Chip & pads shows clk
    # The unclocked pins of a second clock end in the same advice, now and when checked again.
    run = (Path(project.root) / ".wafersmith" / "runs" / job.id / "design" / "runs" / job.id)
    for report in run.glob("*-openroad-stapostpnr/*/checks.rpt"):
        report.write_text("check_setup -verbose\nWarning: There are 2 unclocked register/latch "
                          "pins.\n  a/CK\n  b/CK\nreport_x\n", encoding="utf-8")
    again = recheck_constraints(run, job.buildEvidence, unused_sdc="constraints/counter.sdc")
    check = next(c for c in again.checks if c.id == "constraints")
    assert check.status == "failed" and said in check.detail
    assert "Constrain them in the project SDC" not in check.detail


@pytest.mark.parametrize("change, port, says", [
    ({}, "clk_pad", None),  # the pad that carries asic.clock.port
    ({"tieInputs": {"clk": 0}, "pins": CHIP["pins"][1:]}, None, "Choose the clock pin"),
])
async def test_a_plan_without_a_clock_pin_is_not_built_as_if_it_had_one(
        tmp_path: Path, pdk: None, monkeypatch, change, port, says) -> None:
    monkeypatch.delitem(CHIP, "clockPin")
    for key, value in change.items():
        monkeypatch.setitem(CHIP, key, value)
    project, job = await _run(tmp_path, ChipRuntime())
    config = json.loads((Path(project.root) / job.generatedConfig).read_text(encoding="utf-8"))
    assert "PNR_SDC_FILE" not in config and config["CLOCK_PORT"] == port
    log = "\n".join(job.logs)
    assert ("Choose the clock pin in Chip & pads" in log) is bool(says)
    assert ("It uses the clock" in log) is not bool(says)


@pytest.mark.parametrize("sdc, says", [
    ("create_clock -name clk -period 10 [get_ports clk_pad]\n"
     "set_input_delay 2 -clock clk [get_ports {rst_n_pad enable_pad}]\n", None),
    ("create_clock -name clk -period 10 [get_ports $pin]\n", "could not be compared"),
])
async def test_a_timing_file_for_the_pins_of_the_chip_is_used(tmp_path: Path, pdk: None, sdc,
                                                              says) -> None:
    project, job = await _run(tmp_path, ChipRuntime(), files={"constraints/counter.sdc": sdc})
    config = json.loads((Path(project.root) / job.generatedConfig).read_text(encoding="utf-8"))
    assert config["PNR_SDC_FILE"] == config["SIGNOFF_SDC_FILE"] == "dir::constraints/counter.sdc"
    assert job.toolVersions["constraints"] == "constraints/counter.sdc"
    assert any("could not be compared" in line for line in job.logs) is bool(says)


async def test_unexpected_magic_errors_fail_the_chip_build(tmp_path: Path, pdk: None) -> None:
    runtime = ChipRuntime(
        magic_error='Error:  Cell "pad_x" is an abstract view;  cannot write GDS.'
    )
    _, job = await _run(tmp_path, runtime)
    assert job.status == "failed"
    assert "unexpected error" in job.error and job.errorDetails.category == "drc"


@pytest.mark.parametrize(("wrong", "said"), [
    ({"supplies": SUPPLIES[:2]}, "Chip plan: "),
    ({"dieArea": [0, 0, 500, 500]}, "large enough for these pads: type it in Chip & pads, or "),
])
async def test_invalid_chip_plan_fails_before_librelane(
        tmp_path: Path, pdk: None, wrong: dict, said: str) -> None:
    runtime = ChipRuntime()
    CHIP_BAD = {**CHIP, **wrong}
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Bad", "counter")
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["chip"] = CHIP_BAD
    project = projects.save_settings(project.descriptorPath, project.descriptor, descriptor)
    adapter = LibreLaneAdapter(runtime, projects, chip=ChipService(runtime, projects))
    manager = FlowJobManager(adapter, EventHub(), projects, STAGES)
    job = await manager.create(project)
    for _ in range(300):
        current = manager.get(job.id)
        if current.status not in {"queued", "running"}:
            break
        await asyncio.sleep(0.01)
    assert current.status == "failed" and current.error.startswith("Chip plan: ")
    assert said in current.error
    # The window opens where the plan is made: from the build, and from its row in Problems.
    assert current.errorDetails.message == current.error
    assert current.errorDetails.action == "tools.chip"
    assert not any(c[0] == "librelane" for c in runtime.commands)
    # It is a failure of the pad ring, and the row says so. No step ran, so the check of the code
    # did not fail or pass.
    await asyncio.gather(*manager._tasks.values())  # noqa: SLF001 - its record is saved then
    assert {stage.id: stage.status for stage in current.stages if stage.status != "idle"} == {
        "floorplan": "failed"}
    assert next(stage.label for stage in current.stages if stage.id == "floorplan") == (
        "Pad ring & floorplan")
    shown = {stage["id"]: stage for stage in build_pipeline(
        project, projects, live_job_ids=set())["stages"]}
    assert shown["rtl_checks"]["state"] == "not_reached"
    assert shown["floorplan"]["state"] == "failed"


def test_magic_scan_mirrors_librelane_patterns(tmp_path: Path) -> None:
    step = tmp_path / "64-magic-drc"
    step.mkdir()
    (step / "magic-drc.log").write_text(
        "LEF read, Line 5: (Error) bad layer\n"
        'Error while reading cell "sky130_fd_io__overlay_vddio_lvc" (byte position 9): '
        "Boundary is not closed.\nnormal line\n", encoding="utf-8")
    unexpected, accepted = scan_magic_logs(tmp_path)
    assert unexpected == ["64-magic-drc: LEF read, Line 5: (Error) bad layer"]
    assert len(accepted) == 1 and "sky130_fd_io__overlay_vddio_lvc" in accepted[0]


LYRDB = """<?xml version="1.0" encoding="utf-8"?>
<report-database><items>
<item><category>'m5.1'</category><values>
<value>edge-pair: (260,50;261,50)/(260,52;261,52)</value></values></item>
<item><category>'m4.1'</category><values>
<value>polygon: (100,1000;101,1000;101,1001;100,1001)</value></values></item>
{extra}
</items></report-database>
"""
DEF = """UNITS DISTANCE MICRONS 1000 ;
DIEAREA ( 0 0 ) ( 1100000 1100000 ) ;
COMPONENTS 3 ;
    - pad_clk sky130_ef_io__gpiov2_pad_wrapped + FIXED ( 253000 0 ) S ;
    - IO_CORNER_NORTH_WEST_INST sky130_ef_io__corner_pad + FIXED ( 0 896000 ) FS ;
    - pad_vccd sky130_ef_io__vccd_lvc_clamped_pad + FIXED ( 902035 300000 ) E ;
END COMPONENTS
"""


def test_drc_scope_uses_placed_pad_footprints(tmp_path: Path) -> None:
    from nanomuckd.chip.drc_scope import classify, klayout_findings, pad_footprints
    from nanomuckd.chip.lef import parse_lef

    footprints = pad_footprints(DEF, parse_lef(FIXTURE))
    assert [(f.instance, round(f.x1 - f.x0, 3), round(f.y1 - f.y0, 3)) for f in footprints] == [
        ("pad_clk", 80.0, 210.965), ("IO_CORNER_NORTH_WEST_INST", 200.0, 204.0),
        ("pad_vccd", 197.965, 75.0)]  # west-facing pad is rotated
    report = tmp_path / "drc.lyrdb"
    report.write_text(LYRDB.format(extra=""), encoding="utf-8")
    scope = classify(klayout_findings(report), footprints)
    assert scope == {"pad_interior": {"m5.1": 1, "m4.1": 1}, "ring_seam": {},
                     "elsewhere": {}}
    seam = tmp_path / "seam.lyrdb"
    seam.write_text(LYRDB.format(extra="<item><category>'m4.5b'</category><values><value>"
                                       "polygon: (253.2,40;253.4,40;253.4,41)</value></values>"
                                       "</item>"), encoding="utf-8")
    assert classify(klayout_findings(seam), footprints)["ring_seam"] == {"m4.5b": 1}
    report.write_text(LYRDB.format(extra="<item><category>'m5.2'</category><values><value>"
                                         "polygon: (500,500;501,500;501,501)</value></values>"
                                         "</item>"), encoding="utf-8")
    assert classify(klayout_findings(report), footprints)["elsewhere"] == {"m5.2": 1}


class ScopedChipRuntime(ChipRuntime):
    def __init__(self, outside: bool) -> None:
        super().__init__()
        self.outside = outside

    async def run(self, command, cwd, on_output, cancel):
        result = await super().run(command, cwd, on_output, cancel)
        if command[0] == "librelane":
            run = cwd / "runs" / command[command.index("--run-tag") + 1]
            (run / "68-klayout-drc" / "reports").mkdir(parents=True, exist_ok=True)
            extra = ("<item><category>'m5.2'</category><values><value>polygon: "
                     "(500,500;501,500;501,501)</value></values></item>") if self.outside else ""
            (run / "68-klayout-drc" / "reports" / "drc.klayout.lyrdb").write_text(
                LYRDB.format(extra=extra), encoding="utf-8")
        return result


async def test_chip_build_reports_pad_cell_drc_and_fails_on_findings_elsewhere(
    tmp_path: Path, pdk: None
) -> None:
    (tmp_path / "a").mkdir()
    (tmp_path / "b").mkdir()
    project, job = await _run(tmp_path / "a", ScopedChipRuntime(outside=False))
    assert job.status == "succeeded", job.error
    assert any("KLayout DRC: 2 inside foundry pad cells" in line for line in job.logs)
    scope = json.loads(next((Path(project.root) / ".wafersmith" / "runs").glob(
        "*/design/runs/*/wafersmith-drc-scope.json")).read_text(encoding="utf-8"))
    findings = scope["findings"]["KLayout DRC"]
    assert {(f["bucket"], f["verdict"]) for f in findings} == {("pad_interior", "review")}
    assert scope["padCellFootprints"] == 3 and scope["misorientedPads"] == []
    _, failed = await _run(tmp_path / "b", ScopedChipRuntime(outside=True))
    assert failed.status == "failed" and "outside pad cells (m5.2 x1)" in failed.error


class MagicInteriorRuntime(ScopedChipRuntime):
    async def run(self, command, cwd, on_output, cancel):
        result = await super().run(command, cwd, on_output, cancel)
        if command[0] == "librelane":
            run = cwd / "runs" / command[command.index("--run-tag") + 1]
            (run / "67-magic-drc" / "reports").mkdir(parents=True, exist_ok=True)
            (run / "67-magic-drc" / "reports" / "drc.magic.rpt").write_text(
                "chip_top\n----\nMetal4 spacing < 60 (met4.2)\n----\n"
                " 280.000um 100.000um 281.000um 101.000um\n", encoding="utf-8")
        return result


async def test_magic_finding_reproduced_on_full_geometry_fails(tmp_path: Path, pdk: None) -> None:
    runtime = MagicInteriorRuntime(outside=False)
    runtime.full_geometry = {"Metal4 spacing < 60 (met4.2)": 1}
    _, job = await _run(tmp_path, runtime)
    assert job.status == "failed"
    assert "Magic DRC: 1 inside foundry pad cells (Metal4 spacing < 60 (met4.2) x1)" in job.error
    window = next(c for c in runtime.commands if c[0] == "env")
    assert "magic" in window and window[-1] == "wafersmith-window-drc.tcl"


async def test_an_error_that_only_the_real_chip_has_fails(  # not the pad cell alone
    tmp_path: Path, pdk: None
) -> None:
    runtime = MagicInteriorRuntime(outside=False)
    runtime.full_geometry = {"Can't overlap those layers": 4}
    project, job = await _run(tmp_path, runtime)
    assert job.status == "failed"
    magic = next(c for c in job.buildEvidence.checks if c.id == "magic_drc")
    assert magic.status == "failed" and "ot reproduced" in magic.detail
    assert "Can't overlap those layers x4" in magic.detail
    scope = json.loads(next((Path(project.root) / ".wafersmith" / "runs").glob(
        "*/design/runs/*/wafersmith-drc-scope.json")).read_text(encoding="utf-8"))
    record = scope["findings"]["Magic DRC"][0]
    assert record["verdict"] == "failed" and record["layer"] == "met4"
    assert record["box"] == [280.0, 100.0, 281.0, 101.0]
    assert record["pads"] == ["pad_clk (sky130_ef_io__gpiov2_pad_wrapped)"]
    assert record["shapes"] == ["sky130_ef_io__gpiov2_pad_wrapped (overlay), rail VSSD"]
    assert len(record["realLayout"]["onlyInChip"]["Can't overlap those layers"]) == 4


async def _scope_of(tmp_path: Path, runtime: ChipRuntime) -> tuple[ProjectInfo, Job, dict]:
    project, job = await _run(tmp_path, runtime)
    scope = json.loads(next((Path(project.root) / ".wafersmith" / "runs").glob(
        "*/design/runs/*/wafersmith-drc-scope.json")).read_text(encoding="utf-8"))
    return project, job, scope


async def test_finding_of_the_simplified_pad_view_passes_with_its_proof(
    tmp_path: Path, pdk: None
) -> None:
    runtime = MagicInteriorRuntime(outside=False)
    runtime.full_geometry = {"Can't overlap those layers": 4}
    runtime.pad_alone = {"Can't overlap those layers"}  # the foundry's own cell has it
    project, job, scope = await _scope_of(tmp_path, runtime)
    checks = {check.id: check for check in job.buildEvidence.checks}
    assert checks["magic_drc"].status == "passed" and checks["magic_drc"].value == 0
    assert "Metal4 spacing < 60 (met4.2) x1" in checks["magic_drc"].detail  # still named
    assert "Magic does not report it" in checks["magic_drc"].detail
    assert checks["pad_rails"].status == "passed" and "VSSD" in checks["pad_rails"].detail
    assert scope["findings"]["Magic DRC"][0]["verdict"] == "explained"
    # The findings window names each one with its reason.
    run = next((Path(project.root) / ".wafersmith" / "runs").glob("*/design/runs/*"))
    assert run_findings(Path(project.root), run)["findings"] is not None


class OverlapRuntime(ScopedChipRuntime):
    """Magic's extraction reports metal 4 of a pad meeting the obstruction of the next cell."""

    unit = "0.005"

    async def run(self, command, cwd, on_output, cancel):
        result = await super().run(command, cwd, on_output, cancel)
        if command[0] == "librelane":
            step = (cwd / "runs" / command[command.index("--run-tag") + 1]
                    / "71-magic-spiceextraction")
            step.mkdir(parents=True, exist_ok=True)
            if self.unit:
                (step / "cif_scale.txt").write_text(self.unit)
            (step / "feedback.txt").write_text(
                "box 56000 20000 56200 20200\n"
                'feedback add "Illegal overlap between obsm4 and metal4" pale\n')
        return result


async def test_overlap_of_two_ring_cells_on_one_rail_passes_and_is_listed(
    tmp_path: Path, pdk: None
) -> None:
    project, job, scope = await _scope_of(tmp_path, OverlapRuntime(outside=False))
    check = next(c for c in job.buildEvidence.checks if c.id == "illegal_overlap")
    assert check.status == "passed" and "same rail (VSSD)" in check.detail
    assert scope["findings"]["Magic illegal overlap"][0]["box"] == [280.0, 100.0, 281.0, 101.0]
    run = next((Path(project.root) / ".wafersmith" / "runs").glob("*/design/runs/*"))
    listed = [f for f in run_findings(Path(project.root), run)["findings"]
              if f["rule"].startswith("Illegal overlap")]
    assert listed[0]["verdict"] == "explained" and listed[0]["layer"] == "met4"
    assert listed[0]["markers"] is None and "same rail" in listed[0]["reason"]


@pytest.mark.parametrize(("change", "status", "said"), [
    ({"nets": [["VCCD", "VSSD"], ["VDDIO"]]}, "failed", "joins two supply rails: VCCD and VSSD"),
    ({"pieces": [{"cell": "", "inner": "", "rails": []}]}, "failed", "generated metal"),
    ({"pieces": [{"cell": "a_pad", "inner": "", "rails": [""]}]}, "review", "no supply rail"),
    ({"nets": None}, "failed", "could not be followed"),
    ({"full_geometry": {"Metal4 width": 1}}, "failed", "window not clean: Metal4 width x1"),
    ({"full_geometry": None}, "failed", "re-check unavailable"),
])
async def test_overlap_without_a_proof_never_passes(
    tmp_path: Path, pdk: None, change: dict, status: str, said: str
) -> None:
    runtime = OverlapRuntime(outside=False)
    for name, value in change.items():
        setattr(runtime, name, value)
    _, job, scope = await _scope_of(tmp_path, runtime)
    record = scope["findings"]["Magic illegal overlap"][0]
    assert record["verdict"] == status and said in record["reason"]
    if status == "failed":
        assert job.status == "failed"


async def test_two_supply_rails_on_one_piece_of_metal_fail_the_chip(
    tmp_path: Path, pdk: None
) -> None:
    runtime = ScopedChipRuntime(outside=False)
    runtime.nets = [["VCCD", "VSSD"], ["VDDIO"], ["VDDIO"]]
    _, job = await _run(tmp_path, runtime)
    assert job.status == "failed"
    assert "VCCD and VSSD are one piece of metal (a short)" in job.error
    assert "VDDIO is not one piece of metal around the ring" in job.error


async def test_finished_build_is_checked_again_without_a_build(tmp_path: Path, pdk: None) -> None:
    runtime = OverlapRuntime(outside=False)
    runtime.pieces = [{"cell": "a_pad", "inner": "", "rails": [""]}]
    (tmp_path / "p").mkdir()
    project, job, manager = await _run(tmp_path / "p", runtime, keep=True)
    before = {check.id: check.status for check in job.buildEvidence.checks}
    assert before["illegal_overlap"] == "review"
    runtime.pieces = [{"cell": "a_pad", "inner": "", "rails": ["VSSD"]}]
    builds = sum(command[0] == "librelane" for command in runtime.commands)
    again = await manager.recheck(job.id, project)
    check = next(c for c in again.buildEvidence.checks if c.id == "illegal_overlap")
    assert check.status == "passed" and "Checked again on this build's own layout" in check.detail
    assert sum(command[0] == "librelane" for command in runtime.commands) == builds
    assert again.status == "succeeded" and again.buildEvidence.accepted
    assert {c.id for c in again.buildEvidence.checks} == set(before)


async def test_a_check_that_cannot_run_or_has_another_layout_changes_nothing(
    tmp_path: Path, pdk: None
) -> None:
    runtime = OverlapRuntime(outside=False)
    project, job, manager = await _run(tmp_path, runtime, keep=True)
    assert job.status == "succeeded", job.error
    run = Path(project.root) / ".wafersmith/runs" / job.id / "design/runs" / job.id
    scope = (run / "wafersmith-drc-scope.json").read_text(encoding="utf-8")

    async def refused(words: str) -> None:
        with pytest.raises(ValueError, match=words):
            await manager.recheck(job.id, project)
        now = manager.get(job.id)
        assert now.status == "succeeded" and now.buildEvidence == job.buildEvidence
        assert (run / "wafersmith-drc-scope.json").read_text(encoding="utf-8") == scope

    runtime.full_geometry = None  # Magic does not start
    await refused("could not be checked")
    runtime.full_geometry, runtime.not_read = {}, {"chip_top"}  # Magic cannot read the layout
    await refused("could not be checked")
    runtime.not_read, nets, runtime.nets = set(), runtime.nets, None  # KLayout gives no result
    await refused("could not be checked")
    runtime.nets = nets
    layout = run / "final/gds/chip_top.gds"
    made = layout.read_bytes()
    layout.write_bytes(made + b"edited")  # LVS and KLayout DRC never saw this one
    await refused("chip_top.gds is not the file that this build made")
    layout.write_bytes(made)
    assert (await manager.recheck(job.id, project)).status == "succeeded"


async def test_a_build_without_digests_is_judged_by_the_time_of_its_files(tmp_path: Path) -> None:
    from nanomuckd.adapters.librelane import _changed_layout

    for name in ("gds/chip_top.gds", "def/chip_top.def", "metrics.json"):
        (tmp_path / "final" / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / "final" / name).write_text("x", encoding="utf-8")
    assert _changed_layout(tmp_path, None) is None
    later = (tmp_path / "final/metrics.json").stat().st_mtime + 3600
    os.utime(tmp_path / "final/gds/chip_top.gds", (later, later))
    assert _changed_layout(tmp_path, None) == "final/gds/chip_top.gds"


async def test_a_report_with_fewer_places_than_the_build_counted_is_not_clean(
    tmp_path: Path, pdk: None
) -> None:
    project, job, manager = await _run(tmp_path, OverlapRuntime(outside=False), keep=True)
    run = Path(project.root) / ".wafersmith/runs" / job.id / "design/runs" / job.id
    metrics = run / "final/metrics.json"
    made = metrics.read_text(encoding="utf-8")
    metrics.write_text(json.dumps(
        json.loads(made) | {"magic__illegal_overlap__count": 4}), encoding="utf-8")
    again = await manager.recheck(job.id, project)
    check = next(c for c in again.buildEvidence.checks if c.id == "illegal_overlap")
    assert check.status == "missing" and "places for 1 of the 4 findings" in check.detail
    assert again.status == "failed" and again.errorDetails.category == "evidence"
    # The next check with everything in order accepts the build again.
    metrics.write_text(made, encoding="utf-8")
    again = await manager.recheck(job.id, project)
    assert (again.status, again.error, again.errorDetails) == ("succeeded", None, None)


async def test_overlaps_without_the_unit_of_magic_are_not_clean(tmp_path: Path, pdk: None) -> None:
    runtime = OverlapRuntime(outside=False)
    runtime.unit = ""
    _, job = await _run(tmp_path, runtime)
    check = next(c for c in job.buildEvidence.checks if c.id == "illegal_overlap")
    assert job.status == "failed" and check.status == "missing"
    assert "cif_scale.txt is missing" in check.detail


async def test_unavailable_full_geometry_recheck_fails_closed(tmp_path: Path, pdk: None) -> None:
    runtime = MagicInteriorRuntime(outside=False)
    runtime.full_geometry = None
    _, job = await _run(tmp_path, runtime)
    assert job.status == "failed" and "Magic DRC: 1 inside foundry pad cells" in job.error


def test_inside_out_pads_are_detected() -> None:
    from nanomuckd.chip.drc_scope import misoriented_pads
    from nanomuckd.chip.lef import parse_lef

    macros = parse_lef(FIXTURE)
    assert misoriented_pads(DEF, macros) == (2, [])
    flipped = DEF.replace("( 253000 0 ) S", "( 253000 0 ) N").replace(
        "( 902035 300000 ) E", "( 902035 300000 ) W")
    assert misoriented_pads(flipped, macros) == (2, ["pad_clk", "pad_vccd"])


def test_generated_metal_is_found_in_def_routing() -> None:
    from nanomuckd.chip.drc_scope import generated_metal_near

    routed = ("UNITS DISTANCE MICRONS 1000 ;\nNETS 1 ;\n- n1 ( a Y ) ( b A )\n"
              "  + ROUTED met4 ( 100000 50000 ) ( * 90000 )\n"
              "  NEW met2 ( 5000 5000 ) ( 9000 * ) ;\n"
              "END NETS\n")
    assert generated_metal_near(routed, "met4", (100.2, 70.0, 100.2, 70.0))
    assert not generated_metal_near(routed, "met4", (120.0, 70.0, 120.0, 70.0))
    assert not generated_metal_near(routed, "met3", (100.0, 70.0, 100.0, 70.0))


class MissingMagicReportRuntime(ChipRuntime):
    async def run(self, command, cwd, on_output, cancel):
        result = await super().run(command, cwd, on_output, cancel)
        if command[0] == "librelane":
            run = cwd / "runs" / command[command.index("--run-tag") + 1]
            (run / "67-magic-drc" / "reports" / "drc.magic.rpt").unlink()
        return result


async def test_missing_chip_drc_report_fails_closed(tmp_path: Path, pdk: None) -> None:
    _, job = await _run(tmp_path, MissingMagicReportRuntime())
    assert job.status == "failed" and job.errorDetails.category == "evidence"
    assert "Magic DRC: no report was produced" in job.error


async def _run_with(tmp_path: Path, runtime: ChipRuntime, **chip_settings):
    original = dict(CHIP)
    CHIP.update(chip_settings)
    try:
        return await _run(tmp_path, runtime)
    finally:
        CHIP.clear()
        CHIP.update(original)


async def test_power_up_check_reports_the_supply_order_requirement(
    tmp_path: Path, pdk: None
) -> None:
    project, job = await _run_with(tmp_path, ChipRuntime(), resetPin="rst_n")
    assert job.status == "succeeded", job.error
    startup = next(c for c in job.buildEvidence.checks if c.id == "startup")
    assert startup.status == "review" and startup.required
    assert "ramp VCCD no later than VDDIO" in startup.detail and "count0" in startup.detail
    record = json.loads(next((Path(project.root) / ".wafersmith" / "runs").glob(
        "*/design/runs/*/wafersmith-startup.json")).read_text(encoding="utf-8"))
    assert record["resetPin"] == "rst_n" and len(record["scenarios"]) == 2
    tb = next((Path(project.root) / ".wafersmith" / "runs").glob(
        "*/design/runs/*/wafersmith-startup_tb.v")).read_text(encoding="utf-8")
    assert "sky130_ef_io__gpiov2_pad_wrapped" in tb and ".DM({c1, c1, c0})" in tb


async def test_power_up_check_that_cannot_run_fails_closed(tmp_path: Path, pdk: None) -> None:
    runtime = ChipRuntime()
    runtime.startup_ok = False
    _, job = await _run_with(tmp_path, runtime, resetPin="rst_n")
    assert job.status == "failed" and "Power-up" in job.error
    startup = next(c for c in job.buildEvidence.checks if c.id == "startup")
    assert startup.status == "missing" and "iverilog" in startup.detail


async def test_unknown_reset_pin_fails(tmp_path: Path, pdk: None) -> None:
    _, job = await _run_with(tmp_path, ChipRuntime(), resetPin="count0")
    assert job.status == "failed" and "is not an input pin" in job.error


def test_startup_parser_flags_undefined_outputs_while_only_vddio_is_up() -> None:
    from nanomuckd.chip.startup import parse_startup

    names = ["vddio", "vccd", "pad_a"]
    out = "SBSTATE 0 0 0 x\nSBSTATE 100 1 0 x\nSBSTATE 200 1 1 0\nSBEND 400\n"
    result = parse_startup("vddio_first", out, names)
    assert result.completed and result.defined_at_end == {"pad_a": True}
    assert result.undefined_vddio_only == ["pad_a"]
    assert not parse_startup("x", "SBSTATE 0 0 0 x\n", names).completed


class ExplodingRuntime(ChipRuntime):
    async def run(self, command, cwd, on_output, cancel):
        if command[0] == "librelane":
            raise KeyError("unexpected")
        return await super().run(command, cwd, on_output, cancel)


async def test_internal_errors_fail_the_job_instead_of_hanging(tmp_path: Path, pdk: None) -> None:
    _, job = await _run(tmp_path, ExplodingRuntime())
    assert job.status == "failed" and "Internal error" in job.error


def test_drv_violators_are_split_into_pad_ring_and_core(tmp_path: Path) -> None:
    from nanomuckd.chip.electrical import split_pins, violators

    corner = tmp_path / "54-openroad-stapostpnr" / "nom_tt_025C_1v80"
    corner.mkdir(parents=True)
    (corner / "checks.rpt").write_text(
        "max slew\n\nPin   Limit   Slew   Slack\n-----\n"
        "count0_pad   0.750000   1.475611   -0.725611 (VIOLATED)\n"
        "pad_count0/PAD   0.750000   1.475611   -0.725611 (VIOLATED)\n"
        "core/_12_/X   0.750000   0.900000   -0.150000 (VIOLATED)\n\n"
        "max capacitance\n\nPin   Limit   Cap   Slack\n-----\n"
        "pad_clk/AMUXBUS_A   0.200000   1.039773   -0.839773 (VIOLATED)\n\n"
        "max slew violation count 3\n", encoding="utf-8")
    found = violators(tmp_path)
    ring, core = split_pins(found["max_slew"], {"pad_count0", "pad_clk"}, {"count0_pad"})
    assert set(ring) == {"count0_pad", "pad_count0/PAD"} and core == {"core/_12_/X": 0.9}
    assert set(found["max_cap"]) == {"pad_clk/AMUXBUS_A"}


class FilledChipRuntime(ChipRuntime):
    """A run whose filler step executed; the foundry deck answers with ``findings`` items."""

    def __init__(self, findings: int | None) -> None:
        super().__init__()
        self.findings = findings

    async def run(self, command, cwd, on_output, cancel):
        if command[0] == "klayout" and "wafersmith-fill-merge.py" in command:
            return ProcessResult(returncode=0)
        if command[0] == "klayout" and any(arg.endswith("sky130A_mr.drc") for arg in command):
            if self.findings is None:
                return ProcessResult(returncode=1)
            await on_output("FEOL section")
            await on_output("BEOL section")
            items = "".join("<item><category>'m1.2'</category><values><value>"
                            "polygon: (500,500;501,500;501,501)</value></values></item>"
                            for _ in range(self.findings))
            (cwd / "wafersmith-fill-drc.lyrdb").write_text(
                f"<report-database><items>{items}</items></report-database>", encoding="utf-8")
            return ProcessResult(returncode=0)
        result = await super().run(command, cwd, on_output, cancel)
        if command[0] == "librelane":
            run = cwd / "runs" / command[command.index("--run-tag") + 1]
            (run / "64-klayout-filler").mkdir(exist_ok=True)
            (run / "64-klayout-filler" / "COMMANDS").write_text("klayout\n", encoding="utf-8")
        return result


@pytest.mark.parametrize("findings, status", [(0, "passed"), (2, "failed"), (None, "missing")])
async def test_fill_is_verified_with_the_foundry_deck(tmp_path: Path, pdk: None, findings,
                                                      status) -> None:
    _, job = await _run(tmp_path, FilledChipRuntime(findings))
    fill = next(c for c in job.buildEvidence.checks if c.id == "fill_drc")
    assert fill.status == status, fill.detail
    assert (job.status == "succeeded") == (status == "passed"), job.error


async def test_a_build_says_what_it_does_after_the_last_step(tmp_path: Path, pdk: None) -> None:
    saved: list[str] = []

    class Runtime(FilledChipRuntime):
        async def run(self, command, cwd, on_output, cancel):
            if command[0] == "klayout":   # the record on the disk is what the pipeline page reads
                folder = next(one for one in (cwd, *cwd.parents) if (one / "job.json").is_file())
                now = doing_now(json.loads((folder / "job.json").read_text(encoding="utf-8")))
                saved.append(now["text"] if now else "")
            return await super().run(command, cwd, on_output, cancel)

    _, job = await _run(tmp_path, Runtime(0))
    assert job.status == "succeeded", job.error
    said = [line for line in job.logs if line.startswith(NOW)]
    assert [line.removeprefix(NOW).split(".")[0] for line in said] == [
        "following every supply rail through the metal of the pad ring",
        "drawing the picture of the finished layout",
        "checking the metal fill with the foundry KLayout deck",
        "simulating the power-up of the pads with the foundry's models",
        "looking at the clocks, the resets and the start values of the design"]
    assert [text.split(".")[0] for text in saved] == [
        "following every supply rail through the metal of the pad ring",
        "drawing the picture of the finished layout",
        *["checking the metal fill with the foundry KLayout deck"] * 2]
    assert abs((datetime.now(UTC) - datetime.fromisoformat(
        doing_now({"status": "running", "logs": said})["since"])).total_seconds()) < 60
    assert doing_now({"status": "succeeded", "logs": said}) is None
    assert doing_now({"status": "running", "logs": ["[nanomuck] Now what?", NOW]}) is None


PAD = "polygon: (280,50;281,50;281,51)"
OUTSIDE = "polygon: (500,500;501,500;501,501)"
SEAM = "polygon: (253.2,40;253.4,40;253.4,41)"
MAGIC_IN_A_PAD = " 280.000um 100.000um 281.000um 101.000um\n"
MAGIC_OUTSIDE = " 500.000um 500.000um 501.000um 501.000um\n"


class StoppedCheckRuntime(FilledChipRuntime):
    """Somebody presses Stop while the tool of one of the last checks runs. Like the real runtime,
    it ends a tool only when that tool was started with the signal of the build. Magic has a finding
    in a pad, which the real layout does not have. With ``ends`` LibreLane ended with an error, for
    LVS; ``klayout`` and ``magic`` are the places of the findings then."""

    def __init__(self, tool: str, ends: int = 0, klayout: tuple[str, ...] = (),
                 magic: str = MAGIC_IN_A_PAD) -> None:
        super().__init__(0)
        self.tool, self.ends, self.klayout, self.magic = tool, ends, klayout, magic
        self.reached: list[str] | None = None
        self.after: list[list[str]] = []  # started when Stop was pressed already
        self.deaf: list[list[str]] = []  # started without the signal of the build
        self.build: asyncio.Event | None = None

    async def run(self, command, cwd, on_output, cancel):
        hit = self.tool in {Path(word).name for word in command}
        if command[0] == "librelane":
            result = await super().run(command, cwd, on_output, cancel)
            self._findings(cwd / "runs" / command[command.index("--run-tag") + 1])
            self.build = cancel
            if hit:
                self.reached = command
                cancel.set()
            return ProcessResult(returncode=self.ends) if self.ends else result
        if self.build is not None:
            if cancel is not self.build:
                self.deaf.append(command)
            if self.reached:
                self.after.append(command)
            elif hit:
                self.reached = command
                self.build.set()
                if half := {"sky130A_mr.drc": "wafersmith-fill-drc.lyrdb", "render-layout.rb":
                            command[-1].removeprefix("output=")}.get(self.tool):
                    (cwd / half).write_text("half", encoding="utf-8")  # KLayout was writing it
        if cancel.is_set():
            return ProcessResult(returncode=-1, cancelled=True)
        return await super().run(command, cwd, on_output, cancel)

    def _findings(self, run: Path) -> None:
        (run / "67-magic-drc" / "reports" / "drc.magic.rpt").write_text(
            f"chip_top\n----\nMetal4 spacing < 60 (met4.2)\n----\n{self.magic}", encoding="utf-8")
        if self.ends:
            items = "".join(f"<item><category>'m5.2'</category><values><value>{place}</value>"
                            "</values></item>" for place in self.klayout)
            (run / "68-klayout-drc" / "reports" / "drc.klayout.lyrdb").write_text(
                f"<report-database><items>{items}</items></report-database>", encoding="utf-8")
            write_build_evidence(
                run, design__lvs_error__count=3, klayout__drc_error__count=len(self.klayout),
                magic__drc_error__count=self.magic.count("\n"))


@pytest.mark.parametrize("tool", [
    "wafersmith-ring.py", "magic", "render-layout.rb", "wafersmith-fill-merge.py",
    "sky130A_mr.drc", "iverilog", "vvp", "cdc.ys"])
async def test_stop_works_during_the_last_checks(tmp_path: Path, pdk: None, tool: str) -> None:
    runtime = StoppedCheckRuntime(tool)
    project, job = await _run(tmp_path, runtime)
    assert runtime.reached and runtime.deaf == []
    assert (job.status, job.error) == ("cancelled", "Cancelled by user"), job.logs[-5:]
    assert job.buildEvidence is None
    # Nothing is started, judged or said after the check that was cut off.
    assert runtime.after == []
    assert job.logs[-2].startswith(NOW) and job.logs[-1] == librelane.CUT_OFF
    run = Path(project.root) / ".wafersmith" / "runs" / job.id / "design" / "runs" / job.id
    # The files of the layout are in the list of the run, each one once, and no half picture.
    names = [artifact.name for artifact in job.artifacts]
    assert names.count("chip_top.gds") == 1 and "layout-preview.png" not in names
    # Half a report is no report. The one of a check that had ended stays.
    ends = ["wafersmith-drc-scope.json", "wafersmith-fill-drc.lyrdb", "wafersmith-startup.json"]
    done = {"wafersmith-ring.py": 0, "magic": 0, "iverilog": 2, "vvp": 2, "cdc.ys": 3}.get(tool, 1)
    assert [name for name in ends if (run / name).exists()] == ends[:done]


def _rows(job: Job) -> dict[str, dict]:
    return {check.id: check.model_dump() for check in job.buildEvidence.checks}


@pytest.mark.parametrize("tool, klayout, magic", [
    ("librelane", (OUTSIDE,), MAGIC_IN_A_PAD),  # LibreLane had ended, no check had begun
    ("wafersmith-ring.py", (OUTSIDE, SEAM, PAD, PAD), MAGIC_IN_A_PAD),
    ("wafersmith-ring.py", (PAD,), MAGIC_IN_A_PAD),
    ("wafersmith-ring.py", (), MAGIC_OUTSIDE),
    ("wafersmith-ring.py", (), ""),
    ("magic", (OUTSIDE,), MAGIC_IN_A_PAD),
], ids=["before the checks", "every place", "in the pads", "Magic outside", "no finding", "Magic"])
async def test_a_failed_build_that_is_stopped_keeps_its_reasons(
        tmp_path: Path, pdk: None, tool: str, klayout: tuple[str, ...], magic: str) -> None:
    """What needs no tool says the same as without the Stop, word for word. What waited for the pad
    ring or for Magic was not performed: it is no fault and no pass."""
    (tmp_path / "whole").mkdir()
    (tmp_path / "stopped").mkdir()
    _, whole = await _run(tmp_path / "whole", StoppedCheckRuntime(
        "nobody presses Stop", 2, klayout, magic))
    runtime = StoppedCheckRuntime(tool, 2, klayout, magic)
    project, job, manager = await _run(tmp_path / "stopped", runtime, keep=True)
    assert runtime.reached and runtime.after == [] and runtime.deaf == []
    assert (job.status, job.error) == (whole.status, whole.error) and job.status == "failed"
    assert not job.buildEvidence.accepted and librelane.CUT_OFF not in job.logs
    assert not any("DRC failure: Magic" in line for line in job.logs) or magic == MAGIC_OUTSIDE
    waited = {name for name, row in _rows(job).items() if row != _rows(whole)[name]}
    assert waited == ({"pad_rails"} if tool != "magic" else set()) | (
        {"magic_drc"} if magic == MAGIC_IN_A_PAD else set())
    for name in waited:
        assert _rows(whole)[name]["status"] == "passed"
        assert _rows(job)[name]["status"] == "not_performed"
        assert _rows(job)[name]["detail"] == librelane.NOT_ENDED
    # The pad ring can be checked later. Then every row is that of a build that nobody stopped.
    runtime.tool = "nobody presses Stop"
    again = await manager.recheck(job.id, project)
    assert {name: row["status"] for name, row in _rows(again).items()} == {
        name: row["status"] for name, row in _rows(whole).items()}
    assert again.status == "failed" and not again.buildEvidence.accepted


async def test_a_check_of_the_pad_ring_that_had_ended_keeps_its_answer(
        tmp_path: Path, pdk: None) -> None:
    """KLayout gave no result, and Stop came later, while Magic ran."""
    rows = []
    for tool in ("nobody presses Stop", "magic"):
        (tmp_path / tool).mkdir()
        runtime = StoppedCheckRuntime(tool, 2)
        runtime.nets = None
        _, job = await _run(tmp_path / tool, runtime)
        assert bool(runtime.reached) is (tool == "magic") and job.status == "failed"
        rows.append(_rows(job)["pad_rails"])
    assert rows[0] == rows[1] and rows[1]["status"] == "missing"
    assert "wafersmith-ring.log" in rows[1]["detail"]


async def test_a_fault_of_magic_outside_the_pads_counts_without_the_pad_ring(
        tmp_path: Path, pdk: None) -> None:
    """The error of the build stays as it is when the pad ring is checked later."""
    runtime = StoppedCheckRuntime("wafersmith-ring.py", 2, magic=MAGIC_IN_A_PAD + MAGIC_OUTSIDE)
    project, job, manager = await _run(tmp_path, runtime, keep=True)
    row, said = _rows(job)["magic_drc"], (
        "Magic DRC: 1 outside pad cells (Metal4 spacing < 60 (met4.2) x1). When the build was "
        "stopped, 1 more at the pad cells had not been checked yet.")
    assert row["status"] == "failed" and row["detail"] == said and said in job.error
    assert _rows(job)["pad_rails"]["detail"] == (
        "The build was stopped before this check had ended. The next build does it again.")
    runtime.tool = "nobody presses Stop"
    again = await manager.recheck(job.id, project)
    assert said in again.error and "had not been checked" not in _rows(again)["magic_drc"]["detail"]


async def test_a_measurement_that_was_stopped_is_not_tried_again(tmp_path: Path,
                                                                monkeypatch) -> None:
    async def review(work, report, gds, top, expected, clean, run):
        return await run(["klayout"], work)

    async def on_log(line: str) -> None:
        said.append(line)

    class Runtime:
        async def run(self, command, cwd, on_output, cancel):
            started.append(command)
            cancel.set()
            return ProcessResult(returncode=-1, cancelled=True)

    async def build() -> int:
        librelane._stop.set(stop)  # noqa: SLF001
        return await adapter._review_magic(  # noqa: SLF001
            tmp_path, tmp_path, "chip.gds", 1, True, on_log, wait=0)

    said, started, stop = [], [], asyncio.Event()
    monkeypatch.setattr(librelane.magic_review, "review", review)
    adapter = LibreLaneAdapter.__new__(LibreLaneAdapter)
    adapter.runtime = Runtime()
    assert await asyncio.create_task(build()) == 1
    assert stop.is_set() and len(started) == 1 and said == []


def test_only_the_cleaning_up_has_a_signal_of_its_own() -> None:
    """Everything else that a build starts ends with its Stop, also a check that comes later."""
    own = {method.name for method in ast.walk(ast.parse(inspect.getsource(LibreLaneAdapter)))
           if isinstance(method, ast.AsyncFunctionDef)
           and "asyncio.Event()" in ast.unparse(method)}
    assert own == {"run", "_copy_run_back", "ensure_debug_alias"}


async def test_a_later_check_of_a_build_has_no_stop(tmp_path: Path, pdk: None) -> None:
    assert not librelane._stop_signal().is_set()  # noqa: SLF001
    runtime = StoppedCheckRuntime("vvp")
    await _run(tmp_path, runtime)
    assert runtime.build.is_set() and not librelane._stop_signal().is_set()  # noqa: SLF001


def _chip_gds(path: Path, filler: bool, drawing: bool) -> None:
    """Metal 1 at the two places of the marker file, on the filler's or the drawing's datatype."""
    layout = db.Layout()
    top = layout.create_cell("chip_top")
    fill = layout.create_cell("chip_top_fill_pattern_0_0")
    top.insert(db.CellInstArray(fill.cell_index(), db.Trans(500_000, 500_000)))
    if filler:
        fill.shapes(layout.layer(68, 99)).insert(db.Box(0, 0, 1000, 1000))
    if drawing:
        top.shapes(layout.layer(68, 20)).insert(db.Box(700_000, 0, 701_000, 1000))
    layout.write(str(path))


@pytest.mark.parametrize("places, says", [
    ([500, 500], "2 places break m1.2 in the filler that the program added."),
    ([700], "1 place breaks m1.2 in the drawing."),
    ([500, 700], "1 place breaks m1.2 in the filler that the program added; "
                 "1 place breaks m1.2 in the drawing."),
])
async def test_the_fill_check_says_whose_metal_breaks_the_rule(tmp_path: Path, pdk: None, places,
                                                               says) -> None:
    class Runtime(FilledChipRuntime):
        async def run(self, command, cwd, on_output, cancel):
            result = await super().run(command, cwd, on_output, cancel)
            if command[0] == "librelane":
                run = cwd / "runs" / command[command.index("--run-tag") + 1]
                _chip_gds(run / "final" / "gds" / "chip_top.gds", 500 in places, 700 in places)
            if (report := cwd / "wafersmith-fill-drc.lyrdb").is_file():
                items = "".join("<item><category>'m1.2'</category><values><value>edge-pair: "
                                f"({x},{x % 700};{x},{x % 700 + 1})|({x + 1},{x % 700};"
                                f"{x + 1},{x % 700 + 1})</value></values></item>" for x in places)
                report.write_text(f"<report-database><items>{items}</items></report-database>",
                                  encoding="utf-8")
            return result

    _, job = await _run(tmp_path, Runtime(len(places)))
    fill = next(c for c in job.buildEvidence.checks if c.id == "fill_drc")
    assert fill.status == "failed" and fill.value == len(places)
    assert fill.detail == says
    assert job.status == "failed"


def test_only_filler_on_the_layer_of_the_rule_can_break_it(tmp_path: Path) -> None:
    """Two drawn metal 2 shapes that are too close, with metal 5 filler over them."""
    layout, gds = db.Layout(), tmp_path / "chip.gds"
    top = layout.create_cell("chip_top")
    for x in (0, 600):
        top.shapes(layout.layer(69, 20)).insert(db.Box(x, 0, x + 500, 500))
    top.shapes(layout.layer(72, 99)).insert(db.Box(0, 0, 3000, 3000))
    layout.write(str(gds))
    rules = ["m2.2", "m5.1", "via4.1", "m5_OFFGRID"]
    placed = filler_at(gds, "chip_top", [(0.5, 0, 0.6, 0.5)] * 4, rules)
    assert placed == [False, True, None, True]
    assert fill_findings_text(rules, placed) == (
        "2 places break m5.1 x1, m5_OFFGRID x1 in the filler that the program added; "
        "1 place breaks m2.2 in the drawing; 1 place breaks via4.1.")


def test_a_magic_marker_gets_the_explanation_of_its_report(tmp_path: Path) -> None:
    """The marker file of Magic names a rule in short, the report in a sentence. Both forms are
    from a real build. Another rule at the same place gets no explanation of this one."""
    run = tmp_path / "run"
    reports = run / "67-magic-drc" / "reports"
    reports.mkdir(parents=True)
    corners = "203.795,469.035;205.315,469.035;205.315,471.840;203.795,471.840"
    item = ("<item><category>'{}'</category><cell>'chip_top'</cell>"
            f"<values><value>polygon: ({corners})</value></values></item>")
    (reports / "drc.magic.lyrdb").write_text(
        "<report-database><items>" + item.format("nwell.4") + item.format("met4.2")
        + "</items></report-database>", encoding="utf-8")
    (run / "wafersmith-drc-scope.json").write_text(json.dumps({"findings": {"Magic DRC": [{
        "rule": "All nwells must contain metal-connected N+ taps (nwell.4)", "layer": "nwell",
        "box": [203.795, 469.035, 205.315, 471.84], "pads": ["pad_vdda (a_pad_cell)"],
        "shapes": [], "verdict": "explained", "reason": "not in the real layout"}]}}),
        encoding="utf-8")
    well, other = run_findings(tmp_path, run)["findings"]
    assert (well["layer"], well["pads"], well["verdict"]) == (
        "nwell", ["pad_vdda (a_pad_cell)"], "explained")
    assert other["rule"] == "met4.2" and "verdict" not in other
    # The places of the metal fill check are in the list too: its problem has "Show locations".
    (run / "wafersmith-fill-drc.lyrdb").write_text(
        "<report-database><items>" + item.format("met1.4") + "</items></report-database>",
        encoding="utf-8")
    assert "met1.4" in [f["rule"] for f in run_findings(tmp_path, run)["findings"]]


def _checked_drawing(root: Path, job: str = "layout-0123456789ab") -> Path:
    run = root / ".wafersmith" / "runs" / job
    run.mkdir(parents=True)
    item = "<item><category>'m1.1'</category><cell>'top'</cell><values>{}</values></item>"
    (run / "drc.lyrdb").write_text(
        "<report-database><items>"
        + item.format("<value>edge-pair: (1,2;1,3)|(1.05,3;1.05,2)</value>")
        + item.format("<value>text: 'no place'</value>") + "</items></report-database>",
        encoding="utf-8")
    (run / "layout.gds").write_bytes(b"gds")
    return run


def _deep_markers(path: Path, extra: str = "") -> tuple[float, ...]:
    """The marker file KLayout writes for a cell that stands turned in the chip, and the same place
    in the coordinates of the chip."""
    import klayout.rdb as rdb

    layout = db.Layout()
    top, pad, part = (layout.create_cell(name) for name in ("chip_top", "pad_cell", "part"))
    metal = layout.layer(69, 20)
    part.shapes(metal).insert(db.DBox(1, 2, 1.05, 4))
    pad.insert(db.DCellInstArray(part.cell_index(), db.DTrans(1, False, 10, 0)))
    top.insert(db.DCellInstArray(pad.cell_index(), db.DTrans(2, False, 540, 203.965)))
    top.shapes(metal).insert(db.DBox(300, 300, 300.05, 301))
    report, deep = rdb.ReportDatabase("drc"), db.DeepShapeStore()
    report.create_category("m2.1").scan_collection(
        report.create_cell("chip_top"), db.CplxTrans(layout.dbu),
        db.Region(top.begin_shapes_rec(metal), deep).width_check(140))
    report.save(str(path))
    placed = db.Region(top.begin_shapes_rec_touching(metal, db.DBox(500, 100, 560, 210)))
    box = placed.bbox().to_dtype(layout.dbu)
    return box.left, box.bottom, box.right, box.top


def test_a_finding_in_a_cell_has_its_place_on_the_chip(tmp_path: Path) -> None:
    from nanomuckd.chip.drc_scope import klayout_markers

    run = tmp_path / "run"
    (run / "68-klayout-drc" / "reports").mkdir(parents=True)
    markers = run / "68-klayout-drc" / "reports" / "drc.klayout.lyrdb"
    placed = _deep_markers(markers)
    own, inner = run_findings(tmp_path, run)["findings"]
    assert own["cell"] == "chip_top" and "chipBox" not in own
    assert inner["cell"] == "part" and inner["box"] == [1, 2, 1.05, 4]
    assert inner["chipBox"] == pytest.approx(placed)
    # The check of the pad ring sorts the findings by the same places.
    assert [box for _, _, box in klayout_markers(markers)] == [
        pytest.approx((300, 300, 300.05, 301)), pytest.approx(placed)]
    # Its record explains the finding, with the box of the chip or, from before, of the cell.
    for box in (inner["chipBox"], inner["box"]):
        (run / "wafersmith-drc-scope.json").write_text(json.dumps({"findings": {"KLayout DRC": [{
            "rule": "m2.1", "box": box, "verdict": "review", "reason": "inside"}]}}),
            encoding="utf-8")
        assert run_findings(tmp_path, run)["findings"][1]["verdict"] == "review"


def test_a_cell_without_a_known_place_is_not_given_one(tmp_path: Path) -> None:
    from nanomuckd.chip.drc_scope import classify, klayout_findings, pad_footprints
    from nanomuckd.chip.lef import parse_lef

    run = tmp_path / "run"
    (run / "68-klayout-drc" / "reports").mkdir(parents=True)
    markers = run / "68-klayout-drc" / "reports" / "drc.klayout.lyrdb"
    markers.write_text(
        "<report-database><top-cell>chip_top</top-cell><cells><cell><name>chip_top</name></cell>"
        "<cell><name>adder</name><references></references></cell></cells><items><item>"
        "<category>'m1.1'</category><cell>adder</cell><values><value>polygon: "
        "(300,50;301,50;301,51)</value></values></item></items></report-database>",
        encoding="utf-8")
    (finding,) = run_findings(tmp_path, run)["findings"]
    assert finding["box"] == [300, 50, 301, 51] and finding["chipBox"] is None
    # (300, 50) of the cell is no place in the pad that stands at (300, 50) of the chip.
    footprints = pad_footprints(DEF, parse_lef(FIXTURE))
    assert classify(klayout_findings(markers), footprints)["elsewhere"] == {"m1.1": 1}


def test_klayout_goes_to_the_place_again_once_its_window_stands() -> None:
    macro = klayout_focus_macro("final/chip.gds", "drc.lyrdb", [540, 203, 540.05, 205])
    lines = macro.splitlines()
    assert "place = RBA::DBox.new(538, 201, 542.05, 207)" in lines
    order = [next(i for i, line in enumerate(lines) if text in line) for text in (
        "mw.load_layout('final/chip.gds', 0)", "view.max_hier", ".load('drc.lyrdb')",
        "view.show_rdb", "view.zoom_box(place)", "RBA::Marker.new(view)", "RBA::QTimer.new")]
    assert order == sorted(order)
    assert macro.count("view.zoom_box(place)") == 2
    assert "create_rdb" not in klayout_focus_macro("chip.gds", None, [0, 0, 1, 1])
    # All levels are asked for before the file is read: KLayout has no question then.
    assert "\n".join(lines).index("full-hierarchy-new-cell") < macro.index("load_layout")


def test_a_file_name_is_only_a_name_to_klayout() -> None:
    macro = klayout_focus_macro("it's #{exit}\\.gds", "a'b.lyrdb", [0, 0, 1, 1])
    assert r"mw.load_layout('it\'s #{exit}\\.gds', 0)" in macro
    assert r".load('a\'b.lyrdb')" in macro


def test_rule_findings_of_a_layout_check(tmp_path: Path) -> None:
    found = drawing_findings(tmp_path, _checked_drawing(tmp_path))
    assert found["gds"] == ".wafersmith/runs/layout-0123456789ab/layout.gds"
    (finding,) = found["findings"]
    assert (finding["rule"], finding["cell"], finding["box"]) == ("m1.1", "top", [1, 2, 1.05, 3])
    assert found["leftOut"] == 1 and found["truncated"] is False


def test_the_findings_route_takes_layout_runs_and_nothing_else(tmp_path: Path) -> None:
    from fastapi.testclient import TestClient
    from nanomuckd import app as service
    from pipeline_fixtures import new_project

    _, project = new_project(tmp_path)
    _checked_drawing(Path(project.root))
    client = TestClient(service.app)

    def ask(job: str) -> tuple[int, dict]:
        answer = client.get("/api/v1/projects/drc-findings", params={
            "descriptorPath": project.descriptorPath, "jobId": job})
        return answer.status_code, answer.json()

    status, found = ask("layout-0123456789ab")
    assert status == 200 and [item["rule"] for item in found["findings"]] == ["m1.1"]
    assert ask("layout-ba9876543210")[0] == 404
    for wrong in ("layout-..%2f", "layout-0123456789a", "layout-0123456789AB", "rtl-0123456789ab"):
        assert ask(wrong)[0] == 422, wrong
