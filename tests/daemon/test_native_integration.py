"""Real-tool integration tests through NanoMuck's own code paths.

Opt-in: NANOMUCK_SKY130_TESTS=1 needs LibreLane, Yosys and SKY130A in the
detected runtime (managed WSL on Windows, native tools on Linux). Full physical
builds additionally need NANOMUCK_SLOW_TESTS=1 (minutes each). These are the
tests that count as EDA evidence; everything else in tests/daemon uses doubles.
"""

from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path

import pytest
from nanomuckd.adapters.librelane import STAGES, LibreLaneAdapter
from nanomuckd.chip.service import ChipService
from nanomuckd.events import EventHub
from nanomuckd.flow_steps import list_steps
from nanomuckd.jobs import FlowJobManager
from nanomuckd.librelane_vars import LibreLaneCatalogue
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import detect_runtime
from nanomuckd.terminals import TerminalManager

NATIVE = os.environ.get("NANOMUCK_SKY130_TESTS") == "1"
SLOW = os.environ.get("NANOMUCK_SLOW_TESTS") == "1"
native = pytest.mark.skipif(not NATIVE, reason="Set NANOMUCK_SKY130_TESTS=1 (real tools)")
slow = pytest.mark.skipif(not (NATIVE and SLOW),
                          reason="Set NANOMUCK_SKY130_TESTS=1 and NANOMUCK_SLOW_TESTS=1")


def _project(tmp_path: Path, template: str):
    # Short paths: Windows without long-path support limits LibreLane run trees.
    return ProjectService().create(str(tmp_path), "it", template)


async def _finish(manager: FlowJobManager, job_id: str, timeout: float):
    for _ in range(int(timeout)):
        job = manager.get(job_id)
        if job.status not in {"queued", "running"}:
            return job
        await asyncio.sleep(1)
    raise AssertionError(f"{job_id} did not finish in {timeout} s")


async def _linux():
    """The place of the tools, once Windows has said that it is there. A busy PC takes longer for it
    than a check waits, and then the first run is refused. The window asks when it starts."""
    runtime = detect_runtime()
    for _ in range(60):
        if runtime.status().status != "unknown":
            break
        await asyncio.sleep(1)
    return runtime


@native
async def test_real_librelane_catalogue(tmp_path: Path) -> None:
    project = _project(tmp_path, "counter")
    catalogue = await LibreLaneCatalogue(detect_runtime(), ProjectService()).get(project.root)
    assert catalogue is not None
    classic = {v["name"]: v for v in catalogue["flows"]["Classic"]["variables"]}
    assert len(classic) > 300 and classic["FP_CORE_UTIL"]["units"] == "%"
    chip_steps = [step["id"] for step in catalogue["flows"]["Chip"]["steps"]]
    assert "OpenROAD.PadRing" in chip_steps and "KLayout.SealRing" in chip_steps


@native
async def test_real_terminal_runs_a_shell_in_the_project(tmp_path: Path) -> None:
    project = _project(tmp_path, "counter")
    manager = TerminalManager(detect_runtime(), ProjectService())
    session = await manager.create(project, "src")

    class Socket:
        sent: list[str] = []
        inputs = [{"type": "resize", "cols": 120, "rows": 30},
                  {"type": "input", "data": "echo SB_$((40+2)) $PDK; stty size; exit\r"}]

        async def send_text(self, text: str) -> None:
            self.sent.append(text)

        async def receive_text(self) -> str:
            await asyncio.sleep(1.5)
            if self.inputs:
                return json.dumps(self.inputs.pop(0))
            await asyncio.sleep(3600)
            return ""

        async def close(self, code: int = 1000) -> None:
            return None

    socket = Socket()
    await asyncio.wait_for(manager.attach(socket, session), timeout=60)
    output = "".join(json.loads(m).get("data", "") for m in socket.sent)
    assert "SB_42 sky130A" in output and "30 120" in output
    assert json.loads(socket.sent[-1])["type"] == "exit"


@native
async def test_real_core_ports_from_yosys(tmp_path: Path) -> None:
    project = _project(tmp_path, "chip-padframe")
    ports = await ChipService(detect_runtime(), ProjectService()).core_ports(project)
    assert ports == {"clk": {"direction": "input", "width": 1},
                     "rst_n": {"direction": "input", "width": 1},
                     "enable": {"direction": "input", "width": 1},
                     "count": {"direction": "output", "width": 8}}
    plan, _ = await ChipService(detect_runtime(), ProjectService()).plan(project)
    assert plan.clock_port == "clk_pad" and len(plan.pads) == 13


@slow
async def test_real_partial_build_exposes_steps(tmp_path: Path) -> None:
    projects = ProjectService()
    project = _project(tmp_path, "build-experiment")
    runtime = detect_runtime()
    catalogue = LibreLaneCatalogue(runtime, projects)
    await catalogue.get(project.root)
    manager = FlowJobManager(LibreLaneAdapter(runtime, projects, catalogue), EventHub(),
                             projects, STAGES)
    job = await _finish(manager, (await manager.create(
        project, options={"toStep": "OpenROAD.Floorplan"})).id, 1800)
    assert job.status == "succeeded" and job.stage == "partial", job.error
    steps = list_steps(job, catalogue.cached()["flows"]["Classic"]["steps"])["steps"]
    assert steps[-1]["id"] == "OpenROAD.Floorplan" and steps[-1]["status"] == "completed"
    assert steps[-1]["commands"].startswith("openroad")


@slow
async def test_real_chip_build_signoff_evidence(tmp_path: Path) -> None:
    """Full LibreLane Chip flow of the Counter Chip Lab through the NanoMuck adapter."""
    projects = ProjectService()
    project = _project(tmp_path, "chip-padframe")
    runtime = detect_runtime()
    catalogue = LibreLaneCatalogue(runtime, projects)
    await catalogue.get(project.root)
    manager = FlowJobManager(LibreLaneAdapter(runtime, projects, catalogue), EventHub(),
                             projects, STAGES)
    job = await _finish(manager, (await manager.create(project)).id, 5400)
    run = next((Path(project.root) / ".wafersmith" / "runs").glob(f"{job.id}/design/runs/*"))
    metrics = json.loads((run / "final" / "metrics.json").read_text(encoding="utf-8"))
    assert metrics["design__lvs_error__count"] == 0
    assert metrics["route__drc_errors"] == 0
    assert metrics["route__antenna_violation__count"] == 0
    assert metrics["timing__setup__ws"] >= 0 and metrics["timing__hold__ws"] >= 0
    scope = json.loads((run / "wafersmith-drc-scope.json").read_text(encoding="utf-8"))
    # Nothing outside the pad ring: core, routing and core ring are DRC clean.
    for tool in ("Magic DRC", "KLayout DRC"):
        assert not [f for f in scope["findings"][tool] if f["bucket"] == "elsewhere"], scope
    # Correctly oriented ring (bond pads at the die edge); abstract-view Magic findings
    # must not reproduce on full foundry geometry.
    assert job.status == "succeeded", job.error
    assert scope["misorientedPads"] == [] and scope["padsChecked"] == 13
    # Fail-closed build acceptance recorded every check from the real run.
    evidence = json.loads((run / "wafersmith-build-evidence.json").read_text(encoding="utf-8"))
    status = {check["id"]: check["status"] for check in evidence["checks"]}
    assert status["lvs"] == status["route_drc"] == status["xor"] == "passed", status
    assert status["setup"] in {"passed", "review"} and status["hold"] == "passed", status
    assert "missing" not in status.values(), status
    # What Magic says about the simplified pad views is proven away on the real layout.
    assert {status[name] for name in ("magic_drc", "illegal_overlap", "pad_rails")} == {"passed"}
    assert job.buildEvidence is not None
    assert job.buildEvidence.accepted and status["pad_orientation"] == "passed"
    # Chip finishing and power-up: the PDK seal ring is placed and checked; fill is opt-in;
    # the pad models give the documented supply-order requirement.
    assert status["seal_ring"] == "passed" and status["metal_fill"] == "passed"
    # Fill verified with the foundry deck (fill merged into drawing) and the PDK density deck.
    assert status["fill_drc"] == "passed" and status["density"] == "passed", status
    assert status["startup"] == "review", status
    startup = next(c for c in job.buildEvidence.checks if c.id == "startup")
    assert "ramp VCCD no later than VDDIO" in startup.detail


@slow
async def test_real_classic_build_is_accepted_with_complete_evidence(tmp_path: Path) -> None:
    """A clean digital block passes fail-closed build acceptance with every check recorded."""
    projects = ProjectService()
    project = _project(tmp_path, "build-experiment")
    runtime = detect_runtime()
    manager = FlowJobManager(LibreLaneAdapter(runtime, projects), EventHub(), projects, STAGES)
    job = await _finish(manager, (await manager.create(project)).id, 3600)
    assert job.status == "succeeded", job.error
    assert job.buildEvidence is not None and job.buildEvidence.accepted
    status = {check.id: check.status for check in job.buildEvidence.checks}
    assert {"route_drc", "magic_drc", "lvs", "xor", "power_grid", "hold"} <= {
        key for key, value in status.items() if value == "passed"}, status


@slow
async def test_real_first_chip_path_tiny_tapeout_tile(tmp_path: Path) -> None:
    """The beginner path end to end, with real tools: simulate, build with Tiny Tapeout's
    own configuration and official precheck, export, run the exported repository's own
    test/gl_test/docs workflows, and reach "ready to submit" in the guide."""
    from nanomuckd.adapters import VerilatorAdapter
    from nanomuckd.guide import chip_guide
    from nanomuckd.jobs import JobManager
    from nanomuckd.targets import tinytapeout
    from nanomuckd.targets.tt_export import export_repository
    from nanomuckd.targets.tt_repo_checks import run_repo_checks

    projects = ProjectService()
    project = _project(tmp_path, "tt-counter")
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["target"]["info"]["author"] = "NanoMuck CI"
    project = projects.save_settings(project.descriptorPath, project.descriptor, descriptor)
    runtime = detect_runtime()

    simulator = JobManager(VerilatorAdapter(runtime, projects), EventHub(), projects)
    sim = await _finish(simulator, (await simulator.create_simulation(project)).id, 600)
    assert sim.status == "succeeded", sim.error

    manager = FlowJobManager(LibreLaneAdapter(runtime, projects), EventHub(), projects, STAGES)
    job = await _finish(manager, (await manager.create(project)).id, 3600)
    assert job.status == "succeeded", job.error
    status = {check.id: check.status for check in job.buildEvidence.checks}
    for check_id in ("tt_tile", "tt_pins", "tt_met5", "tt_power", "tt_precheck", "lvs",
                     "magic_drc", "klayout_drc", "xor"):
        assert status[check_id] == "passed", (check_id, status)

    result = export_repository(project, projects)
    exported = Path(project.root) / result["path"]
    assert (exported / "info.yaml").is_file() and (exported / "docs" / "bringup.md").is_file()
    assert chip_guide(project, projects)["stages"][5]["status"] == "todo"  # not yet checked

    checks = await run_repo_checks(project, projects, runtime, runtime.default_pdk_root())
    assert {name: value["status"] for name, value in checks["checks"].items()} == {
        "test": "passed", "gl_test": "passed", "docs": "passed"}, checks["log"]

    guide = chip_guide(project, projects)
    assert [stage["status"] for stage in guide["stages"]] == [
        "done", "done", "done", "not_applicable", "done", "done", "ready"], guide
    closed = tinytapeout.round_closed(tinytapeout.shuttle_of(project.descriptor).deadline)
    assert guide["readyToSubmit"] is not closed


async def _node_installed(pdk: str) -> bool:
    from nanomuckd import pdks

    state = await pdks.installation(pdks.NODES[pdk], detect_runtime())
    return state["installed"] and state["pinMatches"] and not state["missing"]


@native
@pytest.mark.parametrize(("template", "pdk", "vdd"),
                         [("gf180-node", "gf180mcuD", 3.3), ("ihp-node", "ihp-sg13g2", 1.2)])
async def test_real_node_inverter_swings_rail_to_rail_at_every_corner(
    tmp_path: Path, template: str, pdk: str, vdd: float
) -> None:
    """Each open node's own transistor models load through the product ngspice path."""
    import csv

    from nanomuckd.adapters.ngspice import NgSpiceAdapter
    from nanomuckd.jobs import JobManager

    if not await _node_installed(pdk):
        pytest.skip(f"{pdk} not installed (runtime/linux/install-pdk-nodes.sh)")
    projects = ProjectService()
    project = _project(tmp_path, template)
    manager = JobManager(NgSpiceAdapter(detect_runtime(), projects), EventHub(), projects,
                         job_prefix="spice", job_kind="analog_simulation")
    for corner in ("tt", "ss", "ff", "sf", "fs"):
        descriptor = json.loads(json.dumps(project.descriptor))
        descriptor["analog"]["corner"] = corner
        project = projects.save_settings(project.descriptorPath, project.descriptor, descriptor)
        job = await _finish(manager, (await manager.create_simulation(project)).id, 300)
        assert job.status == "succeeded", (corner, job.error, job.logs[-20:])
        waveform = next(a for a in job.artifacts if a.name == "waveforms.csv")
        rows = list(csv.DictReader((Path(project.root) / waveform.path).open()))
        out = [float(row["v(out)"]) for row in rows]
        assert max(out) > 0.95 * vdd and min(out) < 0.05 * vdd, (corner, min(out), max(out))


@slow
@pytest.mark.parametrize(("template", "pdk"),
                         [("gf180-node", "gf180mcuD"), ("ihp-node", "ihp-sg13g2")])
async def test_real_node_build_is_accepted(tmp_path: Path, template: str, pdk: str) -> None:
    """RTL → GDS on GF180MCU and IHP passes the same fail-closed acceptance as SKY130."""
    if not await _node_installed(pdk):
        pytest.skip(f"{pdk} not installed (runtime/linux/install-pdk-nodes.sh)")
    projects = ProjectService()
    project = _project(tmp_path, template)
    manager = FlowJobManager(LibreLaneAdapter(detect_runtime(), projects), EventHub(),
                             projects, STAGES)
    job = await _finish(manager, (await manager.create(project)).id, 3600)
    assert job.status == "succeeded", job.error
    assert job.buildEvidence is not None and job.buildEvidence.accepted
    passed = {c.id for c in job.buildEvidence.checks if c.status == "passed"}
    assert {"route_drc", "magic_drc", "klayout_drc", "lvs", "xor", "setup", "hold"} <= passed


@slow
async def test_real_multi_block_chip_is_assembled_from_current_blocks(tmp_path: Path) -> None:
    """Harden a block, place two copies as macros, route the top: every check clean; a
    changed block is never assembled from its stale build."""
    from nanomuckd.blocks import block_view

    projects = ProjectService()
    project = _project(tmp_path, "multi-block")
    manager = FlowJobManager(LibreLaneAdapter(detect_runtime(), projects), EventHub(),
                             projects, STAGES)
    early = await _finish(manager, (await manager.create(project)).id, 600)
    assert early.status == "failed" and "has not been built yet" in early.error

    block = await _finish(manager, (await manager.create(
        block_view(project, "count4"), options={"block": "count4"})).id, 3600)
    assert block.status == "succeeded" and block.buildEvidence.accepted, block.error

    top = await _finish(manager, (await manager.create(project)).id, 3600)
    assert top.status == "succeeded", top.error
    status = {check.id: check.status for check in top.buildEvidence.checks}
    for check_id in ("route_drc", "magic_drc", "klayout_drc", "lvs", "xor", "power_grid",
                     "illegal_overlap", "setup", "hold", "blocks"):
        assert status[check_id] == "passed", (check_id, status)
    assert top.toolVersions["blocks"] == f"count4={block.id}"

    source = Path(project.root) / "blocks" / "count4.v"
    source.write_text(source.read_text() + "\n// edited\n")
    stale = await _finish(manager, (await manager.create(project)).id, 600)
    assert stale.status == "failed" and "out of date" in stale.error


@native
async def test_real_structural_cdc_check(tmp_path: Path) -> None:
    """Yosys in the runtime elaborates a two-clock design; the crossing is found and named."""
    import shutil

    from nanomuckd import cdc

    fixtures = Path(__file__).parent / "fixtures" / "cdc"
    for name in ("unsynced", "synced"):
        root = tmp_path / name
        (root / "src").mkdir(parents=True)
        shutil.copy2(fixtures / f"{name}.v", root / "src" / f"{name}.v")
        descriptor = {"design": {"top": name, "sources": [f"src/{name}.v"], "testbenches": []}}
        report = await cdc.analyze(root, descriptor, detect_runtime(),
                                   lambda path, text: path.write_text(text, encoding="utf-8"))
        status, _ = cdc.verdict(report)
        assert status == ("failed" if name == "unsynced" else "passed"), report


@slow
async def test_real_blocks_inside_a_pad_ring_chip(tmp_path: Path) -> None:
    """Chip Blocks Lab: a hardened block placed twice inside the padframed chip's core."""
    from nanomuckd.blocks import block_view

    projects = ProjectService()
    project = _project(tmp_path, "chip-blocks")
    manager = FlowJobManager(LibreLaneAdapter(detect_runtime(), projects), EventHub(),
                             projects, STAGES)
    block = await _finish(manager, (await manager.create(
        block_view(project, "count4"), options={"block": "count4"})).id, 3600)
    assert block.status == "succeeded" and block.buildEvidence.accepted, block.error
    chip = await _finish(manager, (await manager.create(project)).id, 5400)
    assert chip.status == "succeeded" and chip.buildEvidence.accepted, chip.error
    status = {check.id: check.status for check in chip.buildEvidence.checks}
    for check_id in ("route_drc", "lvs", "xor", "pad_orientation", "seal_ring", "blocks",
                     "hold"):
        assert status[check_id] == "passed", (check_id, status)
    assert chip.toolVersions["blocks"] == f"count4={block.id}"


@slow
async def test_real_gf180_tiny_tapeout_tile(tmp_path: Path) -> None:
    """ttgf26c: Tiny Tapeout's GF180 configuration builds, and the official precheck passes
    on the precheck's own PDK revision."""
    if not await _node_installed("gf180mcuD"):
        pytest.skip("gf180mcuD not installed (runtime/linux/install-pdk-nodes.sh)")
    projects = ProjectService()
    project = _project(tmp_path, "ttgf-counter")
    manager = FlowJobManager(LibreLaneAdapter(detect_runtime(), projects), EventHub(),
                             projects, STAGES)
    job = await _finish(manager, (await manager.create(project)).id, 3600)
    status = {check.id: check.status for check in job.buildEvidence.checks}
    for check_id in ("tt_tile", "tt_pins", "tt_power", "tt_precheck", "lvs", "magic_drc",
                     "klayout_drc", "xor", "hold"):
        assert status[check_id] == "passed", (check_id, status)
    # Setup at the slow 125 °C corner is reported for review rather than hidden.
    assert status["setup"] in {"passed", "review"}, status


@slow
async def test_real_ihp_tiny_tapeout_tile(tmp_path: Path) -> None:
    """ttihp27a: the tile builds in the process's own LibreLane 3.1.0rc1 and passes the official
    precheck. The first run downloads about 1.7 GB into the runtime."""
    projects = ProjectService()
    project = _project(tmp_path, "ttihp-counter")
    manager = FlowJobManager(LibreLaneAdapter(detect_runtime(), projects), EventHub(),
                             projects, STAGES)
    job = await _finish(manager, (await manager.create(project)).id, 3600)
    assert job.status == "succeeded" and job.buildEvidence.accepted, job.error
    status = {check.id: check.status for check in job.buildEvidence.checks}
    for check_id in ("tt_tile", "tt_pins", "tt_met5", "tt_power", "tt_precheck", "lvs",
                     "magic_drc", "klayout_drc", "xor", "setup", "hold"):
        assert status[check_id] == "passed", (check_id, status)
    assert job.toolVersions["librelane"].startswith("3.1.0rc1")
    assert "e73adb4045731ddec21634146d536380057f6a26" in job.toolVersions["pdk"]


@slow
async def test_real_asap7_learning_build(tmp_path: Path) -> None:
    """ASAP7 through OpenROAD-flow-scripts: routed and timed, never accepted for fab."""
    from nanomuckd.adapters.orfs import STAGES as ORFS_STAGES
    from nanomuckd.adapters.orfs import OrfsAdapter

    projects = ProjectService()
    project = _project(tmp_path, "asap7-counter")
    manager = FlowJobManager(OrfsAdapter(detect_runtime(), projects), EventHub(), projects,
                             [(stage, label) for stage, _, label in ORFS_STAGES])
    job = await _finish(manager, (await manager.create(project)).id, 3600)
    assert job.status == "succeeded", (job.error, job.logs[-20:])
    status = {check.id: check.status for check in job.buildEvidence.checks}
    assert status == {"route_drc": "passed", "setup": "passed", "hold": "passed",
                      "signoff": "not_performed", "fabrication": "review"}, status
    assert any(artifact.name == "6_final.gds" for artifact in job.artifacts)


@slow
async def test_real_wafer_space_chip_passes_the_official_precheck(tmp_path: Path) -> None:
    """wafer.space Run 3: the template's own LibreLane builds the whole chip, and
    wafer.space's official precheck passes on its own PDK revision."""
    from nanomuckd.guide import chip_guide

    projects = ProjectService()
    project = _project(tmp_path, "ws-chip")
    manager = FlowJobManager(LibreLaneAdapter(detect_runtime(), projects), EventHub(),
                             projects, STAGES)
    job = await _finish(manager, (await manager.create(project)).id, 7200)
    assert job.status == "succeeded" and job.buildEvidence.accepted, job.error
    status = {check.id: check.status for check in job.buildEvidence.checks}
    for check_id in ("ws_slot", "ws_precheck", "route_drc", "magic_drc", "klayout_drc", "lvs",
                     "xor", "hold"):
        assert status[check_id] == "passed", (check_id, status)
    assert job.toolVersions["librelane"].startswith("3.1.0.dev2")
    assert chip_guide(project, projects)["stages"][5]["status"] == "done"
