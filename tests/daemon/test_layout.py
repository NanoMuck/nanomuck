from __future__ import annotations

import asyncio
import json
import re
import shutil
import subprocess
import sys
from collections.abc import Awaitable, Callable
from pathlib import Path

import klayout.db as db
import pytest
from nanomuckd import pdks
from nanomuckd.adapters import LayoutVerificationAdapter, PostLayoutAdapter, RcTransientAdapter
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.events import EventHub
from nanomuckd.jobs import JobManager
from nanomuckd.models import Job, ProjectInfo, RuntimeStatus
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import ProcessResult, Runtime
from nanomuckd.runtime.base import background_process_kwargs

REPORT = json.loads((Path(__file__).parent / "fixtures" / "lvs" / "sky130-inverter.json")
                    .read_text(encoding="utf-8"))
MARKERS = """<?xml version="1.0" encoding="utf-8"?>
<report-database><top-cell>{cell}</top-cell>
<categories><category><name>m1.1</name><description>m1.1 : min. width</description></category>
<category><name>m1.2</name><description>m1.2 : min. spacing</description></category></categories>
<items>{items}</items></report-database>
"""


class FakeLayoutRuntime(Runtime):
    """Answers as the real tools do when all is well; a test changes one answer."""

    magic_says = ('DRC style is now "drc(full)"', "SB_DRC_COUNT=0")
    foundry_items = ""
    netgen_says = ("Final result:", "Circuits match uniquely.", ".", "LVS Done.")
    netgen_change: Callable[[dict], object] = staticmethod(lambda top: None)
    klayout_lvs_says = "INFO : Congratulations! Netlists match."
    waveform = "0 0 1.8\n1.2e-8 1.8 0\n"
    drawn_pins = "A Y VDD VSS"  # of the node samples, in the order that Magic writes
    absent: tuple[str, ...] = ()  # ends of paths that are not installed
    outline = "MACRO {cell}\n  SIZE 10.000 BY 20.000 ;\nEND {cell}\n"  # "": Magic writes none
    newer_magic = False  # tests/daemon/test_newer_magic.py is about a runtime that has it

    def status(self) -> RuntimeStatus:
        return RuntimeStatus(type="linux", status="available", detail="Test runtime")

    def default_pdk_root(self) -> str:
        return "/pdk"

    async def path_is_file(self, path: str) -> bool:
        if path.startswith("/nix/store/"):
            return self.newer_magic
        return not path.endswith(self.absent)

    async def tool_version(self, executable: str) -> str | None:
        versions = {"magic": "8.3.623", "netgen": "1.5", "klayout": "0.30", "ngspice": "42"}
        return versions.get(executable)

    async def run(
        self,
        command: list[str],
        cwd: Path,
        on_output: Callable[[str], Awaitable[None]],
        cancel: asyncio.Event,
    ) -> ProcessResult:
        if any(word.rpartition("/")[2] == "magic" for word in command):
            run_dir = (cwd / command[-1]).parent
            script = (cwd / command[-1]).read_text()
            if "extract do local" in script and "ext2spice -p" in script:
                # It cancels "extract path": the real Magic ends well here, without a netlist.
                return ProcessResult(returncode=0, cancelled=False)
            if command[-1].endswith("rc_extract.tcl"):
                resistor = "" if getattr(self, "omit_rc_resistors", False) else "R0 A A.t0 125\n"
                (run_dir / "rc.spice").write_text(
                    f".subckt sky130_inv A Y\n{resistor}C0 Y 0 0.2f\n.ends\n"
                    f".subckt inverter {self.drawn_pins}\n.ends\n"
                )
            else:
                (run_dir / "layout.gds").write_bytes(b"gds")
                if self.outline and (lef := re.search(r"lef write (\S+)", script)):
                    cell = re.match(r"load \S+/(\S+)\.mag\n", script)[1]
                    (cwd / lef[1]).write_text(self.outline.replace("{cell}", cell),
                                              encoding="utf-8")
                (run_dir / "extracted.spice").write_text(".subckt sky130_inv\n.ends\n")
                (run_dir / "parasitic.spice").write_text(
                    f".subckt sky130_inv\n.ends\n.subckt inverter {self.drawn_pins}\n.ends\n")
                for line in self.magic_says:
                    await on_output(line)
        elif "klayout" in command:
            words = dict(word.split("=", 1) for word in command if "=" in word)
            if "output" in words:
                (cwd / words["output"]).write_bytes(b"png")
            elif "schematic" in words:
                assert (cwd / words["schematic"]).is_file()
                (cwd / words["report"]).write_text("#%lvsdb-klayout\n")
                await on_output(self.klayout_lvs_says)
            else:
                assert (cwd / words["input"]).is_file()
                (cwd / words["report"]).write_text(
                    MARKERS.format(cell=words["topcell"], items=self.foundry_items))
        elif "netgen" in command:
            lvs = command[command.index("netgen"):]
            top = json.loads(json.dumps(REPORT[-1]))
            top["name"] = [lvs[3].split()[-1], lvs[4].split()[-1]]
            self.netgen_change(top)
            (cwd / lvs[-2]).write_text(json.dumps([*REPORT[:-1], top]), encoding="utf-8")
            for line in self.netgen_says:
                await on_output(line)
        elif command[0] == "cp":
            (cwd / command[-1]).write_text("set ngbehavior=hsa\n")
        elif "ngspice" in command:
            run_dir = (cwd / command[-1]).parent
            (run_dir / "waveforms.dat").write_text(self.waveform)
        return ProcessResult(returncode=0, cancelled=cancel.is_set())


async def test_layout_job_runs_drc_extract_render_and_lvs(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Layout Lab", "sky130-inverter")
    manager = JobManager(
        LayoutVerificationAdapter(FakeLayoutRuntime(), projects),
        EventHub(),
        projects,
        job_prefix="layout",
        job_kind="layout_verification",
    )
    created = await manager.create_simulation(project)
    for _ in range(100):
        current = manager.get(created.id)
        assert current is not None
        if current.status not in {"queued", "running"}:
            break
        await asyncio.sleep(0.01)
    assert current.status == "succeeded"
    assert current.kind == "layout_verification"
    assert [command[0] for command in current.commands] == [
        "env", "klayout", "klayout", "netgen"]
    assert {artifact.name for artifact in current.artifacts} >= {
        "layout.png", "layout.gds", "drc.json", "lvs.json", "extracted.spice", "parasitic.spice",
        "block.lef",
    }


async def test_ota_template_uses_project_local_lvs_reference(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "OTA Lab", "sky130-ota")
    assert (Path(project.root) / "layout" / "sky130_ota.mag").is_file()
    assert (Path(project.root) / "reference" / "sky130_ota.spice").is_file()
    manager = JobManager(
        LayoutVerificationAdapter(FakeLayoutRuntime(), projects),
        EventHub(),
        projects,
        job_prefix="layout",
        job_kind="layout_verification",
    )
    created = await manager.create_simulation(project)
    for _ in range(100):
        current = manager.get(created.id)
        if current.status not in {"queued", "running"}:
            break
        await asyncio.sleep(0.01)
    assert current.status == "succeeded"
    netgen = next(command for command in current.commands if command[0] == "netgen")
    assert netgen[4] == "reference/sky130_ota.spice sky130_ota"


async def test_post_layout_transient_requires_verified_source_and_exports_waveform(
    tmp_path: Path,
) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Layout Lab", "sky130-inverter")
    runtime = FakeLayoutRuntime()
    events = EventHub()
    layout_manager = JobManager(
        LayoutVerificationAdapter(runtime, projects), events, projects,
        job_prefix="layout", job_kind="layout_verification",
    )
    post_manager = JobManager(
        PostLayoutAdapter(runtime, projects, layout_manager), events, projects,
        job_prefix="postlayout", job_kind="post_layout_simulation",
    )
    unverified = await post_manager.create_simulation(project)
    for _ in range(100):
        if post_manager.get(unverified.id).status not in {"queued", "running"}:
            break
        await asyncio.sleep(0.01)
    assert post_manager.get(unverified.id).status == "failed"
    assert "Verify the current saved layout" in post_manager.get(unverified.id).error

    verified = await layout_manager.create_simulation(project)
    for _ in range(100):
        if layout_manager.get(verified.id).status not in {"queued", "running"}:
            break
        await asyncio.sleep(0.01)
    assert layout_manager.get(verified.id).status == "succeeded"

    created = await post_manager.create_simulation(project)
    for _ in range(100):
        current = post_manager.get(created.id)
        if current.status not in {"queued", "running"}:
            break
        await asyncio.sleep(0.01)
    assert current.status == "succeeded"
    assert current.kind == "post_layout_simulation"
    # For the name of this run beside others: the drawn cell and the corner of its models.
    assert current.runOptions == {"circuit": "sky130_inv", "corner": "tt"}
    assert [command[0] for command in current.commands] == ["cp", "env"]
    assert {artifact.name for artifact in current.artifacts} == {
        "waveforms.csv", "postlayout.cir", "parasitic.spice", ".spiceinit",
    }
    assert "time,v(A),v(Y)" in (Path(project.root) / current.artifacts[0].path).read_text()

    source = Path(project.root) / "layout" / "sky130_inv.mag"
    source.write_text(source.read_text() + "\n", encoding="utf-8")
    stale = await post_manager.create_simulation(project)
    for _ in range(100):
        if post_manager.get(stale.id).status not in {"queued", "running"}:
            break
        await asyncio.sleep(0.01)
    assert post_manager.get(stale.id).status == "failed"
    assert "Verify the current saved layout" in post_manager.get(stale.id).error


async def test_rc_transient_uses_verified_layout_and_reports_real_components(
    tmp_path: Path,
) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "RC Lab", "sky130-inverter")
    runtime = FakeLayoutRuntime()
    events = EventHub()
    layout_manager = JobManager(
        LayoutVerificationAdapter(runtime, projects), events, projects,
        job_prefix="layout", job_kind="layout_verification",
    )
    rc_manager = JobManager(
        RcTransientAdapter(runtime, projects, layout_manager), events, projects,
        job_prefix="rc", job_kind="rc_transient",
    )
    verified = await layout_manager.create_simulation(project)
    for _ in range(100):
        if layout_manager.get(verified.id).status not in {"queued", "running"}:
            break
        await asyncio.sleep(0.01)
    assert layout_manager.get(verified.id).status == "succeeded"
    created = await rc_manager.create_simulation(project)
    for _ in range(100):
        current = rc_manager.get(created.id)
        if current.status not in {"queued", "running"}:
            break
        await asyncio.sleep(0.01)
    assert current.status == "succeeded"
    assert current.kind == "rc_transient"
    assert current.runOptions == {"circuit": "sky130_inv", "corner": "tt"}
    assert [command[0] for command in current.commands] == ["env", "cp", "env"]
    assert {artifact.name for artifact in current.artifacts} >= {
        "rc.spice", "rc-summary.json", "waveforms.csv",
    }
    summary_path = Path(project.root) / next(
        artifact.path for artifact in current.artifacts if artifact.name == "rc-summary.json"
    )
    summary = json.loads(summary_path.read_text())
    assert summary["resistorCount"] == 1
    assert summary["capacitorCount"] == 1
    assert summary["verifiedBy"] == verified.id


async def test_rc_transient_does_not_claim_rc_when_magic_emits_no_resistors(
    tmp_path: Path,
) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "RC Empty", "sky130-inverter")
    runtime = FakeLayoutRuntime()
    runtime.omit_rc_resistors = True
    events = EventHub()
    layout_manager = JobManager(
        LayoutVerificationAdapter(runtime, projects), events, projects,
        job_prefix="layout", job_kind="layout_verification",
    )
    rc_manager = JobManager(
        RcTransientAdapter(runtime, projects, layout_manager), events, projects,
        job_prefix="rc", job_kind="rc_transient",
    )
    verified = await layout_manager.create_simulation(project)
    for _ in range(100):
        if layout_manager.get(verified.id).status not in {"queued", "running"}:
            break
        await asyncio.sleep(0.01)
    created = await rc_manager.create_simulation(project)
    for _ in range(100):
        current = rc_manager.get(created.id)
        if current.status not in {"queued", "running"}:
            break
        await asyncio.sleep(0.01)
    assert current.status == "failed"
    assert "no distributed resistors" in current.error
    assert "rc-summary.json" in {artifact.name for artifact in current.artifacts}
    assert "waveforms.csv" not in {artifact.name for artifact in current.artifacts}


# ------------------------------------------------------------- what makes a layout fail or pass

SKY130, GF180 = "sky130A", "gf180mcuD"
SG13G2, SG13CMOS5L = "ihp-sg13g2", "ihp-sg13cmos5l"
TEMPLATES = {SKY130: "sky130-inverter", GF180: "gf180-node", SG13G2: "ihp-node",
             SG13CMOS5L: "ihp-node"}
KINDS = {LayoutVerificationAdapter: ("layout", "layout_verification"),
         PostLayoutAdapter: ("postlayout", "post_layout_simulation"),
         RcTransientAdapter: ("rc", "rc_transient")}


def node_project(tmp_path: Path, pdk: str) -> tuple[ProjectService, ProjectInfo]:
    """The sample of a node. SG13CMOS5L has none: it takes SG13G2's, with two names changed."""
    tmp_path.mkdir(exist_ok=True)
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Node", TEMPLATES[pdk])
    if pdk == SG13CMOS5L:
        project.descriptor["layout"]["pdk"] = pdk
        drawing = Path(project.root) / project.descriptor["layout"]["source"]
        drawing.write_text(drawing.read_text(encoding="utf-8").replace(
            f"tech {SG13G2}\n", f"tech {pdk}\n"), encoding="utf-8")
    return projects, project


async def run(adapter_class, runtime: Runtime, projects: ProjectService, project: ProjectInfo,
              *layouts: JobManager) -> tuple[JobManager, Job]:
    prefix, kind = KINDS[adapter_class]
    manager = JobManager(adapter_class(runtime, projects, *layouts), EventHub(), projects,
                         job_prefix=prefix, job_kind=kind)
    job = await manager.wait((await manager.create_simulation(project)).id)
    assert job is not None
    return manager, job


async def verify(tmp_path: Path, runtime: FakeLayoutRuntime, pdk: str = SKY130) -> Job:
    projects, project = node_project(tmp_path, pdk)
    return (await run(LayoutVerificationAdapter, runtime, projects, project))[1]


async def test_sky130_gives_the_tools_exactly_these_commands(tmp_path: Path) -> None:
    job = await verify(tmp_path, FakeLayoutRuntime())
    assert job.status == "succeeded", job.error
    run_dir = f".wafersmith/runs/{job.id}"
    magic, render, rules, netgen = job.commands
    assert magic == [
        "env", "PDK_ROOT=/pdk", "prlimit", "--nofile=1024:1024", "magic", "-dnull", "-noconsole",
        "-rcfile", "/pdk/sky130A/libs.tech/magic/sky130A.magicrc", f"{run_dir}/verify.tcl"]
    assert render[:4] == ["klayout", "-b", "-r", f"{run_dir}/render.py"]
    assert " ".join(rules) == (
        "klayout -b -zz -r /pdk/sky130A/libs.tech/klayout/drc/sky130A_mr.drc -rd input=layout.gds "
        "-rd topcell=sky130_inv -rd report=drc.lyrdb -rd feol=1 -rd beol=1 -rd offgrid=1 "
        "-rd seal=1 -rd floating_metal=0")
    assert netgen == [
        "netgen", "-batch", "lvs", f"{run_dir}/extracted.spice sky130_inv",
        "/pdk/sky130A/libs.ref/sky130_fd_sc_hd/spice/sky130_fd_sc_hd.spice sky130_fd_sc_hd__inv_1",
        "/pdk/sky130A/libs.tech/netgen/sky130A_setup.tcl", f"{run_dir}/lvs.json", "-json"]
    script = (Path(job.projectRoot) / run_dir / "verify.tcl").read_text(encoding="utf-8")
    assert script.index("drc style drc(full)") < script.index("drc check")
    assert (script.index("parasitic.spice") < script.index("gds write")
            < script.index("lef write") < script.index("drc euclid"))
    # A fault of this command must not end the script: the rules are counted after it.
    assert f"if {{[catch {{lef write {run_dir}/block.lef -pinonly}} fault]}} " in script
    counts = json.loads((Path(job.projectRoot) / run_dir / "drc.json").read_text(encoding="utf-8"))
    assert counts["violations"] == 0 and counts["klayout"]["rules"] == 2
    assert "[nanomuck] Magic design rules: 0 finding(s)" in job.logs
    assert "[nanomuck] Foundry design rules (KLayout, 2 rules): 0 finding(s)" in job.logs
    assert ("[nanomuck] Netgen: layout and reference match (2 devices, 6 nets and 6 pins)"
            in job.logs)
    assert job.toolVersions["layout-verification"] == "8.3.623, 1.5, 0.30"


async def test_a_layout_without_an_outline_still_passes(tmp_path: Path) -> None:
    runtime = FakeLayoutRuntime()
    runtime.outline = ""
    job = await verify(tmp_path, runtime)
    assert job.status == "succeeded", job.error
    assert "block.lef" not in {artifact.name for artifact in job.artifacts}
    assert any("Magic wrote no outline (LEF)." in line for line in job.logs)


async def test_the_foundry_rules_can_fail_a_layout_that_magic_accepts(tmp_path: Path) -> None:
    runtime = FakeLayoutRuntime()
    runtime.foundry_items = 3 * "<item><category>'m1.2'</category></item>"
    job = await verify(tmp_path, runtime)
    assert job.status == "failed"
    assert job.error == "The foundry's KLayout rules found 3 DRC violation(s) (m1.2 x3)"
    saved = next(item for item in job.artifacts if item.name == "drc.json")
    counts = json.loads((Path(job.projectRoot) / saved.path).read_text(encoding="utf-8"))
    assert counts["violations"] == 3 and counts["magic"]["violations"] == 0
    assert counts["klayout"]["findings"] == [
        {"rule": "m1.2", "description": "m1.2 : min. spacing", "count": 3}]


async def test_magic_names_the_rule_it_found_and_all_faults_come_together(tmp_path: Path) -> None:
    runtime = FakeLayoutRuntime()
    runtime.magic_says = (*FakeLayoutRuntime.magic_says[:1], "SB_DRC_COUNT=2",
                          "SB_DRC_RULE=2 Metal1 spacing < 0.14um (met1.2)")
    runtime.netgen_change = lambda top: top["pins"][0].reverse()
    job = await verify(tmp_path, runtime)
    assert job.status == "failed"
    assert "Magic found 2 DRC violation(s) (Metal1 spacing < 0.14um (met1.2) x2)" in job.error
    assert "layout-versus-reference mismatch: pins do not match" in job.error
    assert {"lvs.json", "extracted.spice", "klayout-drc.log"} <= {a.name for a in job.artifacts}


@pytest.mark.parametrize(("change", "words"), [
    ({"magic_says": ("SB_DRC_COUNT=0",)}, "did not load all design rules"),
    ({"magic_says": FakeLayoutRuntime.magic_says[:1]}, "Magic DRC and extraction did not"),
    ({"magic_says": ('\tUnrecognized layer (type) name "polycontact"',
                     *FakeLayoutRuntime.magic_says)},
     "Magic does not know the layer polycontact of layout/"),
    ({"netgen_says": ("LVS Done.",)}, "did not say at its end"),
    ({"netgen_says": ("Final result:", "Netlists do not match.")}, "Netlists do not match."),
    ({"netgen_change": lambda top: top.pop("devices")}, "unreadable or incomplete"),
    ({"absent": ("sky130A_mr.drc",)}, "KLayout DRC rules is missing: /pdk/sky130A/"),
    ({"absent": ("sky130A_setup.tcl",)}, "Netgen setup is missing"),
])
async def test_a_missing_answer_is_never_a_pass(tmp_path: Path, change: dict, words: str) -> None:
    runtime = FakeLayoutRuntime()
    for name, value in change.items():
        setattr(runtime, name, value)
    projects, project = node_project(tmp_path, SKY130)

    async def ignore(*_args) -> None:
        pass

    with pytest.raises(SimulationFailed, match=re.escape(words)):
        await LayoutVerificationAdapter(runtime, projects).run(
            Job(id="layout-1", projectRoot=project.root, projectName="L"), project,
            asyncio.Event(), ignore, ignore)


async def test_a_drawing_of_another_process_is_refused(tmp_path: Path) -> None:
    projects, project = node_project(tmp_path, GF180)
    project.descriptor["layout"]["pdk"] = SG13G2
    _, job = await run(LayoutVerificationAdapter, FakeLayoutRuntime(), projects, project)
    assert job.status == "failed" and not job.commands
    assert "is drawn for gf180mcuD, but the project settings name ihp-sg13g2" in job.error


# --------------------------------------------------------------------------- the other nodes


@pytest.mark.parametrize("pdk", [GF180, SG13G2, SG13CMOS5L])
async def test_every_node_is_checked_with_its_own_files(tmp_path: Path, pdk: str) -> None:
    runtime = FakeLayoutRuntime()
    job = await verify(tmp_path, runtime, pdk)
    assert job.status == "succeeded", job.error
    text = [" ".join(command) for command in job.commands]
    assert not any("sky130" in command for command in text)
    kit = f"{pdks.pdk_root(pdk, runtime)}/{pdk}/libs.tech/"
    assert f"{kit}magic/{pdk}.magicrc" in text[0]
    assert f"{kit}netgen/{pdk}_setup.tcl" in text[3]
    run_dir = Path(job.projectRoot) / ".wafersmith" / "runs" / job.id
    if pdk == GF180:
        # The kit has no rules for KLayout, so the pinned deck is copied into the run.
        assert "-r klayout-drc/gf180mcu.drc" in text[2] and "-rd metal_top=11K" in text[2]
        assert (run_dir / "klayout-drc" / "rule_decks" / "metal1.drc").is_file()
        assert job.toolVersions["klayoutDrcDeck"].endswith("wafer-space/gf180mcu@ac7d869")
        assert len(text) == 4
    else:
        assert f"-r {kit}klayout/tech/drc/{pdk}.drc" in text[2]
        assert "-rd no_recommended=true" in text[2]
        assert f"-r {kit}klayout/tech/lvs/{pdk.removeprefix('ihp-')}.lvs" in text[4]
        assert "-rd schematic=klayout-reference.cir -rd report=klayout-lvs.lvsdb" in text[4]
        reference = (run_dir / "klayout-reference.cir").read_text(encoding="utf-8")
        assert "\nMP Y A VDD VDD sg13_lv_pmos w=1u" in reference
        assert "[nanomuck] KLayout: layout and reference match" in job.logs
    if pdk == SG13CMOS5L:
        own = pdks.NODES[pdk].toolchain
        in_project = f"bash .wafersmith/runs/{job.id}/ll-run.sh {own.commit} "
        in_run = f"bash ll-run.sh {own.commit} "
        assert [command.startswith(in_run) for command in text] == [False, False, True, False, True]
        assert all(command.startswith((in_project, in_run)) for command in text)
        assert (run_dir / "ll-run.sh").read_bytes() == pdks.own_toolchain_script().read_bytes()
        assert job.toolVersions["layout-verification"] == f"LibreLane {own.label}"
    else:
        assert text[0].startswith("env PDK_ROOT=/pdk prlimit --nofile=1024:1024 magic ")


async def test_ihps_second_comparison_must_match_too(tmp_path: Path) -> None:
    runtime = FakeLayoutRuntime()
    runtime.klayout_lvs_says = "ERROR : Netlists don't match"
    job = await verify(tmp_path, runtime, SG13G2)
    assert job.status == "failed"
    assert job.error == ("KLayout LVS is no match: the circuits do not match; "
                         "see klayout-lvs.log")


async def test_a_node_that_is_not_there_starts_no_tool_and_no_download(tmp_path: Path) -> None:
    runtime = FakeLayoutRuntime()
    runtime.absent = ("gf180mcuD.magicrc", f"ready-{pdks.NODES[SG13CMOS5L].toolchain.commit[:12]}")
    for pdk, words, way in (
            (GF180, "Magic configuration is missing: /pdk/gf180mcuD/", "How to install"),
            (SG13CMOS5L, "needs its own tools (about 1.7 GB, 6.5 GB on disk)", "first ASIC build")):
        with pytest.raises(SimulationFailed) as refused:   # as when no kit is there: at the start
            await verify(tmp_path / pdk, runtime, pdk)
        assert words in str(refused.value) and way in str(refused.value)
        assert not list(tmp_path.rglob("job.json"))


@pytest.mark.parametrize("adapter_class", KINDS)
async def test_the_status_is_ready_when_one_node_is_there(adapter_class) -> None:
    runtime = FakeLayoutRuntime()
    adapter = adapter_class(runtime, ProjectService(), *(
        [] if adapter_class is LayoutVerificationAdapter else [None]))
    assert "SKY130A" in (await adapter.probe()).detail
    runtime.absent = ("sky130A.magicrc", "sky130.lib.spice")
    assert "GF180MCU" in (await adapter.probe()).detail
    status = await adapter.probe(SKY130)
    assert not status.available and "is missing: /pdk/sky130A/" in status.detail
    status = await adapter.probe("asap7")
    assert not status.available and "asap7 has no" in status.detail


@pytest.mark.parametrize("pdk", TEMPLATES)
async def test_the_drawn_circuit_is_simulated_with_the_models_of_its_node(
    tmp_path: Path, pdk: str
) -> None:
    runtime = FakeLayoutRuntime()
    projects, project = node_project(tmp_path, pdk)
    vdd = {SKY130: 1.8, GF180: 3.3}.get(pdk, 1.2)  # the samples have limits at 4 and 9 ns
    runtime.waveform = "".join(
        f"{time}e-9 {vdd - out} {out}\n"
        for time, out in ((0, vdd), (2, 0), (4.5, 0), (6, vdd), (12, vdd), (20, vdd)))
    project.descriptor["layout"]["postLayout"]["corner"] = "sf"
    layouts, checked = await run(LayoutVerificationAdapter, runtime, projects, project)
    root = pdks.pdk_root(pdk, runtime)
    for adapter_class, deck in ((PostLayoutAdapter, "postlayout.cir"),
                                (RcTransientAdapter, "rc-transient.cir")):
        _, job = await run(adapter_class, runtime, projects, project, layouts)
        assert job.status == "succeeded", job.error
        run_dir = Path(project.root) / ".wafersmith" / "runs" / job.id
        text = (run_dir / deck).read_text(encoding="utf-8")
        title, rest = text.split("\n", 1)
        assert title.endswith(checked.id)
        assert rest.startswith(pdks.spice_model_header(pdk, root, "sf") + '.include "')
        simulate = job.commands[-1]
        assert simulate[:3] == ["env", f"PDK_ROOT={root}", f"PDK={pdk}"]
        # GF180MCU has no start-up file for ngspice, the other kits do.
        assert (run_dir / ".spiceinit").is_file() == (pdk != GF180)
        if adapter_class is RcTransientAdapter:
            assert f"SPICE_USERINIT_DIR=.wafersmith/runs/{job.id}" in simulate
            assert "prlimit --nofile=1024:1024 magic" in " ".join(job.commands[0])
            assert (job.commands[0][0] == "bash") == (pdk == SG13CMOS5L)
        if adapter_class is RcTransientAdapter:  # its newer Magic leaves out quick wires by itself
            script = (Path(job.projectRoot) / ".wafersmith/runs" / job.id / "rc_extract.tcl"
                      ).read_text(encoding="utf-8")
            assert ("extresist mindelay 0\n" in script) == (pdk == SG13CMOS5L)


AFTER_THE_LAYOUT = pytest.mark.parametrize(("adapter_class", "deck"), [
    (PostLayoutAdapter, "postlayout.cir"), (RcTransientAdapter, "rc-transient.cir")])


async def after_layout(tmp_path: Path, runtime: FakeLayoutRuntime, adapter_class,
                       bench: str | None = None, pdk: str = GF180,
                       files: dict[str, str] | None = None) -> tuple[Path, Job]:
    """The folder and the job of one run after a good layout check."""
    projects, project = node_project(tmp_path, pdk)
    root = Path(project.root)
    project.descriptor["layout"].setdefault("postLayout", {}).pop("checks", None)
    if bench is not None:
        (root / project.descriptor["layout"]["postLayout"]["bench"]).write_text(
            bench, encoding="utf-8")
    for name, text in (files or {}).items():
        (root / name).parent.mkdir(exist_ok=True)
        (root / name).write_text(text, encoding="utf-8")
    runtime.waveform = "0 0 3.3\n2e-8 3.3 0\n"
    layouts, checked = await run(LayoutVerificationAdapter, runtime, projects, project)
    assert checked.status == "succeeded", checked.error
    _, job = await run(adapter_class, runtime, projects, project, layouts)
    return root / ".wafersmith" / "runs" / job.id, job


def included(run_dir: Path, deck: str) -> list[str]:
    """The text of every file of the project that the deck includes, as ngspice reads it."""
    text = (run_dir / deck).read_text(encoding="utf-8")
    start = run_dir if deck == "postlayout.cir" else run_dir.parents[2]
    return [(start / name).read_text(encoding="utf-8")
            for name in re.findall(r'(?m)^\.include "([^/][^"]*)"', text)]


@AFTER_THE_LAYOUT
async def test_the_drawn_circuit_has_the_pins_in_the_order_of_the_reference(
    tmp_path: Path, adapter_class, deck: str,
) -> None:
    runtime = FakeLayoutRuntime()
    runtime.drawn_pins = "VSS a\n+ VDD y"
    run_dir, job = await after_layout(tmp_path, runtime, adapter_class)
    assert job.status == "succeeded", job.error
    drawn, = included(run_dir, deck)
    # The bench connects by position, and it is written for the reference: A Y VDD VSS.
    assert ".subckt inverter a y VDD VSS\n.ends" in drawn
    assert any("order of reference/inverter.spice" in line for line in job.logs)
    assert "circuit-from-layout.spice" in {item.name for item in job.artifacts}


@AFTER_THE_LAYOUT
async def test_a_bench_in_the_order_of_the_drawing_is_stopped_with_the_right_line(
    tmp_path: Path, adapter_class, deck: str,
) -> None:
    runtime = FakeLayoutRuntime()
    runtime.drawn_pins = "VSS A VDD Y"
    old = "* bench\nVDD vdd 0 3.3\nVIN a 0 0\nX1 0 a vdd y inverter\n.end\n"
    run_dir, job = await after_layout(tmp_path, runtime, adapter_class, bench=old)
    assert job.status == "failed"
    assert "the pins stand in the order of the drawing (VSS A VDD Y)" in job.error
    assert "Write this line instead: X1 a y vdd 0 inverter" in str(job.errorDetails)
    assert not (run_dir / deck).exists()


async def test_a_reference_of_the_kit_keeps_the_order_of_the_drawing(tmp_path: Path) -> None:
    run_dir, job = await after_layout(tmp_path, FakeLayoutRuntime(), PostLayoutAdapter, pdk=SKY130)
    assert job.status == "succeeded", job.error
    assert ".subckt sky130_inv\n" in included(run_dir, "postlayout.cir")[0]
    assert not (run_dir / "circuit-from-layout.spice").exists()


@AFTER_THE_LAYOUT
async def test_other_pins_than_the_reference_stop_the_run(
    tmp_path: Path, adapter_class, deck: str,
) -> None:
    runtime = FakeLayoutRuntime()
    runtime.drawn_pins = "A Y VDD VSS VBIAS"
    run_dir, job = await after_layout(tmp_path, runtime, adapter_class)
    assert job.status == "failed"
    assert "only in the drawing: VBIAS; only in the circuit: none" in job.error
    assert not (run_dir / deck).exists()


@AFTER_THE_LAYOUT
async def test_the_reference_is_not_included_beside_the_drawn_circuit(
    tmp_path: Path, adapter_class, deck: str,
) -> None:
    bench = "* bench\n.include ../reference/inverter.spice\nXINV A Y VDD 0 inverter\n"
    run_dir, job = await after_layout(tmp_path, FakeLayoutRuntime(), adapter_class, bench)
    assert job.status == "succeeded", job.error
    text = (run_dir / deck).read_text(encoding="utf-8")
    assert "reference/inverter.spice" not in text
    assert "* bench\n* (the circuit from the drawing is used here)\nXINV A Y" in text


@AFTER_THE_LAYOUT
@pytest.mark.parametrize(("bench", "said"), [
    ("* bench\n.SUBCKT Inverter A Y VDD VSS\n.ends\nXINV A Y VDD 0 inverter\n",
     "line 2: A circuit inverter stands here."),
    (".include parts.cir\nXINV A Y VDD 0 inverter\n",
     "line 1: tb/more.cir brings a circuit inverter."),
])
async def test_a_second_circuit_of_the_same_name_stops_the_run(
    tmp_path: Path, adapter_class, deck: str, bench: str, said: str,
) -> None:
    files = {"tb/parts.cir": ".include more.cir\n",
             "tb/more.cir": ".subckt inverter A Y VDD VSS\n.ends\n"}
    _, job = await after_layout(tmp_path, FakeLayoutRuntime(), adapter_class, bench, files=files)
    assert job.status == "failed"
    assert job.error == (f"tb/inverter.cir, {said} Take it out: this run uses the one from the "
                         "drawing.")


@AFTER_THE_LAYOUT
async def test_a_bench_after_the_layout_finds_the_files_beside_it(
    tmp_path: Path, adapter_class, deck: str,
) -> None:
    run_dir, job = await after_layout(
        tmp_path, FakeLayoutRuntime(), adapter_class,
        "* bench\n.include load.cir\nXINV A Y VDD 0 inverter\n",
        files={"tb/load.cir": "CL Y 0 10f\n"})
    assert job.status == "succeeded", job.error
    assert included(run_dir, deck)[1] == "CL Y 0 10f\n"


@AFTER_THE_LAYOUT
async def test_a_part_left_out_after_the_layout_fails_the_run(
    tmp_path: Path, adapter_class, deck: str,
) -> None:
    class LeavesOut(FakeLayoutRuntime):
        async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
            if "ngspice" in command:
                await on_output(
                    "Warning: 'rl y 0' is not a valid resistor instance line, ignored!")
            return await super().run(command, cwd, on_output, cancel)

    _, job = await after_layout(tmp_path, LeavesOut(), adapter_class,
                                "* bench\nXINV A Y VDD 0 inverter\nRL Y 0\n")
    assert job.status == "failed"
    assert job.error.startswith("tb/inverter.cir, line 3: RL was left out by the simulator")
    assert deck in {item.name for item in job.artifacts}


@AFTER_THE_LAYOUT
async def test_a_failed_run_after_the_layout_names_the_line_of_the_bench(
    tmp_path: Path, adapter_class, deck: str,
) -> None:
    class Stops(FakeLayoutRuntime):
        async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
            if "ngspice" not in command:
                return await super().run(command, cwd, on_output, cancel)
            lines = (cwd / command[-1]).read_text(encoding="utf-8").splitlines()
            await on_output("Undefined parameter [cload]")
            await on_output(f"Netlist line no. {lines.index('CL Y 0 {cload}') + 1}")
            await on_output("ERROR: fatal error in ngspice, exit(1)")
            return ProcessResult(returncode=1, cancelled=False)

    _, job = await after_layout(tmp_path, Stops(), adapter_class,
                                "* {cload}\nXINV A Y VDD 0 inverter\nCL Y 0 {cload}\n")
    assert job.status == "failed"
    ended = "post-layout" if deck == "postlayout.cir" else "RC"
    assert job.error == ("tb/inverter.cir, line 3: The parameter cload is not defined: CL Y 0 "
                         f"{{cload}}. (ngspice {ended} transient failed (exit 1))")
    assert (job.errorDetails.file, job.errorDetails.line) == ("tb/inverter.cir", 3)


@AFTER_THE_LAYOUT
async def test_an_unknown_signal_after_the_layout_leads_to_its_settings(
    tmp_path: Path, adapter_class, deck: str,
) -> None:
    class NoCurve(FakeLayoutRuntime):
        async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
            if "ngspice" not in command:
                return await super().run(command, cwd, on_output, cancel)
            await on_output("Error: no such vector yy")
            return ProcessResult(returncode=0, cancelled=False)

    _, job = await after_layout(tmp_path, NoCurve(), adapter_class,
                                "* bench\nXINV A Y VDD 0 inverter\nCL Y 0 10f\n")
    assert job.error.startswith("There is no signal v(yy). (ngspice completed without")
    assert job.errorDetails.hint == "Signals of this circuit: v(A), v(Y), v(VDD)."
    assert job.errorDetails.action == "settings.layout"


@AFTER_THE_LAYOUT
async def test_a_bench_with_commands_that_end_the_run_is_refused(
    tmp_path: Path, adapter_class, deck: str,
) -> None:
    run_dir, job = await after_layout(
        tmp_path, FakeLayoutRuntime(), adapter_class,
        "* bench\nXINV A Y VDD 0 inverter\n.control\ntran 1p 1n\nquit\n.endc\n")
    assert job.error.startswith("tb/inverter.cir, line 5: The circuit file has its own .control")
    assert not (run_dir / deck).exists()



@AFTER_THE_LAYOUT
async def test_a_comma_in_the_bench_stops_the_run_before_it_begins(
    tmp_path: Path, adapter_class, deck: str,
) -> None:
    _, job = await after_layout(tmp_path, FakeLayoutRuntime(), adapter_class,
                                "* bench\nVDD VDD 0 3,3\nXINV A Y VDD 0 inverter\n")
    assert job.error == 'tb/inverter.cir, line 2: "3,3" has a comma. Write 3.3.'
    assert job.commands == []


# --------------------------------------------------------------------- the two node samples

# Smallest distances in micrometres. GF180MCU: the foundry's rule files in targets/pdks (DF.*,
# PL.*, CO.*, M1.*, NW.*). SG13G2: IHP's table sg13g2_tech_mod.json at commit c4b8b4e (NW_*,
# Act_*, Gat_*, Cnt_*, M1_*, pSD_*). This is no design-rule check: only a real run of both rule
# files is one. It finds a slip in a script before anybody has a kit.
DISTANCES = {
    "gf180-node": {"well": 0.86, "silicon": 0.22, "silicon_gap": 0.28, "beside_gate": 0.24,
                   "well_around_p": 0.43, "well_to_n": 0.43, "well_around_tap": 0.12,
                   "gate": 0.28, "gate_gap": 0.24, "gate_end": 0.22,
                   "gate_contact_to_silicon": 0.17, "contact_to_gate": 0.15,
                   "around_contact": 0.065, "metal": 0.23, "metal_gap": 0.23, "metal_area": 0.1444},
    "ihp-node": {"well": 0.62, "silicon": 0.15, "silicon_gap": 0.30, "beside_gate": 0.23,
                 "well_around_p": 0.31, "well_to_n": 0.31, "well_around_tap": 0.24,
                 "gate": 0.13, "gate_gap": 0.18, "gate_end": 0.18, "gate_contact_to_silicon": 0.14,
                 "contact_to_gate": 0.11, "around_contact": 0.07, "metal": 0.16,
                 "metal_gap": 0.22, "metal_area": 0.09},
}
EXAMPLES = Path(__file__).resolve().parents[2] / "examples"
UM = 200  # units of 0.005 um in both drawings


def shapes(drawing: str) -> dict[str, db.Region]:
    layers: dict[str, db.Region] = {}
    layer = ""
    for line in drawing.splitlines():
        if match := re.fullmatch(r"<< (\w+) >>", line):
            layer = match[1]
        elif line.startswith("rect "):
            layers.setdefault(layer, db.Region()).insert(db.Box(*map(int, line.split()[1:])))
    return {name: region.merged() for name, region in layers.items()}


def too_close(drawing: str, limits: dict[str, float]) -> list[str]:
    """The names of the distances that are smaller than ``limits``."""
    at, unit = shapes(drawing), {name: round(value * UM) for name, value in limits.items()}
    n, p = at["nmos"] + at["ndiff"], at["pmos"] + at["pdiff"]
    gates, taps = at["nmos"] + at["pmos"], at["psubdiff"] + at["nsubdiff"]
    silicon, poly = (n + p + taps).merged(), (gates + at["polysilicon"]).merged()
    holes = at["ndiffc"] + at["pdiffc"] + at["psubdiffcont"] + at["nsubdiffcont"]
    contact = "polycontact" if "polycontact" in at else "polycont"  # GF180's and IHP's name
    gate_hole, metal, well = at[contact], at["metal1"], at["nwell"]

    def longer(sideways: int, upwards: int) -> db.Region:
        return db.Region([gate.bbox().enlarged(sideways, upwards) for gate in gates.each()])

    wrong = {
        "well": well.width_check(unit["well"]),
        "silicon": silicon.width_check(unit["silicon"]),
        "silicon_gap": silicon.space_check(unit["silicon_gap"]),
        "beside_gate": longer(unit["beside_gate"], 0) - silicon,
        "well_around_p": p.sized(unit["well_around_p"]) - well,
        "well_to_n": n.sized(unit["well_to_n"]) & well,
        "well_around_tap": at["nsubdiff"].sized(unit["well_around_tap"]) - well,
        "gate": poly.width_check(unit["gate"]),
        "gate_gap": poly.space_check(unit["gate_gap"]),
        "gate_end": longer(0, unit["gate_end"]) - poly,
        "gate_contact_to_silicon": gate_hole.sized(unit["gate_contact_to_silicon"]) & silicon,
        "contact_to_gate": holes.sized(unit["contact_to_gate"]) & poly,
        "around_contact": (holes.sized(unit["around_contact"]) - silicon)
        + (gate_hole.sized(unit["around_contact"]) - poly),
        "metal": metal.width_check(unit["metal"]),
        "metal_gap": metal.space_check(unit["metal_gap"]),
        "metal_area": metal.with_area(0, round(limits["metal_area"] * UM * UM), False),
        "metal_around_contact": (holes + gate_hole).sized(round(0.05 * UM), 0, 2) - metal,
    }
    return [name for name, found in wrong.items() if found.count()]


@pytest.mark.parametrize("sample", DISTANCES)
def test_the_script_writes_the_drawing_and_keeps_its_distances(tmp_path: Path, sample: str) -> None:
    shutil.copy2(EXAMPLES / sample / "layout" / "generate.py", tmp_path)
    subprocess.run([sys.executable, "-I", "generate.py"], cwd=tmp_path, check=True,
                   capture_output=True, **background_process_kwargs())
    drawing = (tmp_path / "inverter.mag").read_text(encoding="utf-8")
    assert drawing == (EXAMPLES / sample / "layout" / "inverter.mag").read_text(encoding="utf-8")
    assert too_close(drawing, DISTANCES[sample]) == []
    assert shapes(drawing)["metal1"].count() == 4  # A, Y, VDD, VSS: nothing touches
    assert re.findall(r"rlabel metal1 .* 0 (\w+)\nport (\d)", drawing) == [
        ("A", "1"), ("Y", "2"), ("VDD", "3"), ("VSS", "4")]


@pytest.mark.parametrize(("old", "new", "broken"), [
    ("rect 31 0 87 460", "rect 31 0 60 460", "metal"),
    ("rect -100 148 -20 212", "rect -100 148 0 212", "metal_gap"),
    ("rect -199 180 199 700", "rect -199 220 199 700", "well_around_p"),
    ("rect -13 -44 13 0", "rect -13 -20 13 0", "gate_end"),
])
def test_the_small_check_notices_a_slip(old: str, new: str, broken: str) -> None:
    drawing = (EXAMPLES / "ihp-node" / "layout" / "inverter.mag").read_text(encoding="utf-8")
    assert drawing.count(old) == 1
    assert broken in too_close(drawing.replace(old, new), DISTANCES["ihp-node"])


@pytest.mark.parametrize("sample", DISTANCES)
def test_circuit_reference_and_drawing_hold_the_same_transistors(sample: str) -> None:
    def sizes(text: str) -> dict[str, tuple[str, float, float]]:
        found = {}
        for line in text.splitlines():
            if line.startswith("XM"):
                values = dict(re.findall(r"\b([wl])=([\d.]+)u", line.lower()))
                found[line[2]] = (line.split()[5], float(values["w"]), float(values["l"]))
        return found

    circuit = sizes((EXAMPLES / sample / "analog" / "inverter.cir").read_text(encoding="utf-8"))
    assert sorted(circuit) == ["N", "P"]
    assert circuit == sizes(
        (EXAMPLES / sample / "reference" / "inverter.spice").read_text(encoding="utf-8"))
    at = shapes((EXAMPLES / sample / "layout" / "inverter.mag").read_text(encoding="utf-8"))
    for kind, (_, width, length) in circuit.items():
        gate = at[f"{kind.lower()}mos"].bbox()
        assert (gate.height() / UM, gate.width() / UM) == pytest.approx((width, length))


class DrawnCircuit(FakeLayoutRuntime):
    """Xschem writes the inverter as a circuit with pins, and a test sheet that uses it."""

    block = ".subckt inverter A Y VDD VSS\n*.PININFO A:I Y:O\nXM1 Y A VSS VSS nfet\n.ends\n"
    sheet = ("** sch_path: a drawing\n**.subckt test\nx1 y a VDD 0 inverter\nVDD VDD 0 3.3\n"
             "**.ends\n\n* expanding   symbol:  schematic/inverter.sym # of pins=4\n"
             ".subckt inverter Y A VDD VSS\nXM1 Y A VSS VSS nfet\n.ends\n.end\n")

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        if "xschem" in command:
            folder = cwd / command[command.index("--netlist_path") + 1]
            block = "--preinit" in command
            (folder / f"{Path(command[-1]).stem}.spice").write_text(
                self.block if block else self.sheet, encoding="utf-8")
        return await super().run(command, cwd, on_output, cancel)


def from_drawings(tmp_path: Path, **layout) -> tuple[ProjectService, ProjectInfo]:
    projects, project = node_project(tmp_path, GF180)
    for name in ("inverter", "test"):
        (Path(project.root) / f"{name}.sch").write_text("v {xschem version=3.4.6}\n")
    project.descriptor["layout"]["reference"]["spice"] = "inverter.sch"
    project.descriptor["layout"]["postLayout"].pop("checks", None)
    project.descriptor["layout"]["postLayout"].update(layout)
    return projects, project


async def test_a_layout_is_compared_with_the_drawing(tmp_path: Path) -> None:
    projects, project = from_drawings(tmp_path)
    _, job = await run(LayoutVerificationAdapter, DrawnCircuit(), projects, project)
    assert job.status == "succeeded", job.error
    folder = f".wafersmith/runs/{job.id}"
    xschem = next(command for command in job.commands if "xschem" in command)
    # Not "lvs_netlist": GF180MCU's symbols then write MN1, and Netgen looks for XMN1.
    assert xschem[-5:] == ["--preinit", "set top_is_subckt 1", "--netlist_path",
                           f"{folder}/drawing", "inverter.sch"]
    netgen = next(command for command in job.commands if "netgen" in command)
    assert f"{folder}/reference.spice inverter" in netgen
    assert "reference.spice" in {item.name for item in job.artifacts}
    assert any("compared with the drawing inverter.sch" in line for line in job.logs)


async def test_sky130_drawings_are_written_in_the_form_of_their_symbols(tmp_path: Path) -> None:
    projects, project = node_project(tmp_path, SKY130)
    (Path(project.root) / "inverter.sch").write_text("v {xschem version=3.4.6}\n")
    project.descriptor["layout"]["reference"] = {"spice": "inverter.sch", "cell": "inverter"}
    _, job = await run(LayoutVerificationAdapter, DrawnCircuit(), projects, project)
    xschem = next(command for command in job.commands if "xschem" in command)
    assert "set lvs_netlist 1" in xschem


@pytest.mark.parametrize(("block", "said"), [
    (".subckt other A Y\n.ends\n", "inverter.sch has no circuit inverter."),
    (".subckt inverter\n.ends\n", "inverter.sch has no pins."),
])
async def test_a_drawing_that_is_no_circuit_with_pins_stops_the_check(
    tmp_path: Path, block: str, said: str,
) -> None:
    projects, project = from_drawings(tmp_path)
    runtime = DrawnCircuit()
    runtime.block = block
    _, job = await run(LayoutVerificationAdapter, runtime, projects, project)
    assert job.status == "failed"
    assert said in job.error


@AFTER_THE_LAYOUT
async def test_the_test_after_the_layout_can_be_a_drawing(
    tmp_path: Path, adapter_class, deck: str,
) -> None:
    projects, project = from_drawings(tmp_path, bench="test.sch")
    runtime = DrawnCircuit()
    runtime.waveform = "0 0 3.3\n2e-8 3.3 0\n"
    layouts, checked = await run(LayoutVerificationAdapter, runtime, projects, project)
    assert checked.status == "succeeded", checked.error
    _, job = await run(adapter_class, runtime, projects, project, layouts)
    assert job.status == "succeeded", job.error
    run_dir = Path(project.root) / ".wafersmith" / "runs" / job.id
    # The sheet connects the pins in the order of its symbol (Y A VDD VSS), so that one counts.
    circuit, = included(run_dir, deck)
    assert ".subckt inverter Y A VDD VSS" in circuit
    text = (run_dir / deck).read_text(encoding="utf-8")
    assert "x1 y a VDD 0 inverter" in text
    assert "XM1" not in text  # the drawn transistors: the run uses those of the layout
    assert any("The test is the drawing test.sch" in line for line in job.logs)


@AFTER_THE_LAYOUT
async def test_an_unknown_model_in_a_test_drawing_is_changed_in_the_drawing(
    tmp_path: Path, adapter_class, deck: str,
) -> None:
    """The run writes its own copy of the circuit every time: nobody shall write a line into it."""
    class Stops(DrawnCircuit):
        async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
            if "ngspice" not in command:
                return await super().run(command, cwd, on_output, cancel)
            lines = (cwd / command[-1]).read_text(encoding="utf-8").splitlines()
            await on_output(f"Error on line {lines.index(self.unknown) + 1} or its substitute:")
            await on_output(f"  {self.unknown.lower()}")
            await on_output("could not find a valid modelname")
            await on_output("ERROR: fatal error in ngspice, exit(1)")
            return ProcessResult(returncode=1, cancelled=False)

    projects, project = from_drawings(tmp_path, bench="test.sch")
    runtime = Stops()
    runtime.unknown = "M9 load y VDD VDD pmos w=1u l=0.28u"
    runtime.sheet = runtime.sheet.replace("VDD VDD 0 3.3\n", f"VDD VDD 0 3.3\n{runtime.unknown}\n")
    layouts, checked = await run(LayoutVerificationAdapter, runtime, projects, project)
    assert checked.status == "succeeded", checked.error
    _, job = await run(adapter_class, runtime, projects, project, layouts)
    assert (job.status, job.errorDetails.file) == (
        "failed", f".wafersmith/runs/{job.id}/{deck}")
    assert f"{deck}, line " in job.errorDetails.message
    assert "There is no transistor model pmos: M9 load y" in job.errorDetails.message
    assert job.errorDetails.hint == ("Take a transistor of GF180MCU in the drawing, for example "
                                     "pfet_03v3, in place of M9.")


@AFTER_THE_LAYOUT
async def test_a_test_drawing_without_the_circuit_stops_the_run(
    tmp_path: Path, adapter_class, deck: str,
) -> None:
    projects, project = from_drawings(tmp_path, bench="test.sch")
    runtime = DrawnCircuit()
    runtime.sheet = "** sch_path: a drawing\nVDD VDD 0 3.3\n.end\n"
    layouts, _ = await run(LayoutVerificationAdapter, runtime, projects, project)
    _, job = await run(adapter_class, runtime, projects, project, layouts)
    assert job.status == "failed"
    assert "test.sch does not use the circuit inverter. Place the symbol inverter.sym" in job.error


# ------------------------------------------------------------ Netgen gave no report

class NoReport(DrawnCircuit):
    """Netgen 1.5.316 ends well and writes no report when a file lacks the circuit, as that of
    Magic 8.3.623 and 8.3.660 for a drawing that has only metal. ``part``: a line in it."""

    part = ""
    last: tuple[str, ...] = ("Cannot find cell {cell} in file {file}",)
    code = 0

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        self.netgen_says = ()
        done = await super().run(command, cwd, on_output, cancel)
        if command[-1].endswith("verify.tcl"):
            for name, inside in (("extracted", self.part),
                                 ("parasitic", f"{self.part}C0 m1_0_0# VSUBS -22.4983f\n")):
                (cwd / command[-1]).with_name(f"{name}.spice").write_text(
                    "* NGSPICE file created from inverter.ext - technology: sky130A\n\n\n"
                    f"* Top level circuit {self.cell}\n\n{inside}.end\n\n", encoding="utf-8")
        elif "netgen" in command:
            lvs = command[command.index("netgen"):]
            (cwd / lvs[-2]).unlink()
            file, cell = lvs[3].split()
            for line in ("Netgen 1.5.316 compiled on Tue Feb 10 11:09:08 UTC 2026",
                         "Warning: netgen command 'format' use fully-qualified name "
                         "'::netgen::format'", "Generating JSON file result",
                         f"Reading netlist file {file} for {lvs[3]}",
                         f"Reading netlist file {lvs[4].split()[0]} for {lvs[4]}",
                         *(line.format(cell=cell, file=file) for line in self.last), ""):
                await on_output(line)
            return ProcessResult(returncode=self.code, cancelled=False)
        return done


NO_PART = ("{0} has no transistor, resistor or other part yet, so there is nothing to compare with "
           "the circuit {1}. Place the parts of the circuit in Magic first, then check again.")
BY_BUTTON = (' While the layout is still empty, "Start the layout from the drawing" does this for '
             "you.")


@pytest.mark.parametrize("found", [0, 1])
@pytest.mark.parametrize("pdk", TEMPLATES)
async def test_a_layout_without_a_part_says_what_comes_first(
        tmp_path: Path, pdk: str, found: int) -> None:
    """A person who had drawn the first metal read "Netgen LVS did not complete successfully: it
    wrote no report", and nothing about the metal that is too wide."""
    runtime = NoReport()
    runtime.foundry_items = found * "<item><category>'m1.2'</category></item>"
    projects, project = node_project(tmp_path, pdk)
    layout = project.descriptor["layout"]
    runtime.cell = layout["cell"]
    layouts, job = await run(LayoutVerificationAdapter, runtime, projects, project)
    rules = "The foundry's KLayout rules found 1 DRC violation(s) (m1.2 x1). " * found
    assert (job.status, job.error) == ("failed", rules + NO_PART.format(
        layout["source"], layout["reference"]["cell"]))
    assert (job.errorDetails.stage, job.errorDetails.file) == ("lvs", None)
    assert {"drc.json", "drc.lyrdb", "layout.gds", "layout.png", "klayout-drc.log"} <= {
        item.name for item in job.artifacts}
    # There is nothing for the second comparison of IHP either.
    assert sum("netgen" in command for command in job.commands) == 1 and len(job.commands) == 4
    for adapter in (PostLayoutAdapter, RcTransientAdapter):
        _, later = await run(adapter, runtime, projects, project, layouts)
        assert later.error == "Verify the current saved layout with DRC + LVS first."


async def test_a_layout_without_a_part_names_the_button_that_places_them(tmp_path: Path) -> None:
    runtime = NoReport()
    projects, project = from_drawings(tmp_path)
    runtime.cell = "inverter"
    _, job = await run(LayoutVerificationAdapter, runtime, projects, project)
    assert job.error == NO_PART.format("layout/inverter.mag", "inverter") + BY_BUTTON


@pytest.mark.parametrize(("last", "code", "said"), [
    (("Cannot find cell inverter in file reference/inverter.spice",), 0,
     ". Its last words: Cannot find cell inverter in file reference/inverter.spice"),
    (("Cannot find cell {cell} in file {file}",), 0,
     ". Its last words: Cannot find cell inverter in file extracted.spice"),
    (("child process exited abnormally",), 1,
     ". Its last words: child process exited abnormally"),
    (("x" * 999,), 0, ". Its last words: " + "x" * 300),
    ((), 0, ": it wrote no report"),
    ((), 1, ": it wrote no report")],
    ids=["the reference", "the layout", "stopped", "long", "no word", "stopped without a word"])
async def test_netgens_last_words_say_why_there_is_no_report(
        tmp_path: Path, last: tuple, code: int, said: str) -> None:
    runtime = NoReport()
    runtime.cell, runtime.part = "inverter", "X0 Y A VSS VSS nfet_03v3 w=1u l=0.28u\n"
    runtime.last, runtime.code = last, code
    runtime.foundry_items = "<item><category>'m1.2'</category></item>"
    job = await verify(tmp_path, runtime, GF180)
    assert job.status == "failed"
    assert job.error == ("The foundry's KLayout rules found 1 DRC violation(s) (m1.2 x1). Netgen "
                         "LVS did not complete successfully" + said)


class MetalAndPins(DrawnCircuit):
    """Metal with two pins and no part, as Magic 8.3.623 and 8.3.660 and Netgen 1.5.316 answered.
    Both pins lay on one metal, so Magic named one of them. ``report``: another one of Netgen."""

    circuit = ".subckt {cell} b\n.ends\n"
    report = ('[\n  {\n   "pins": [\n      [\n        "b",\n        "(no matching pin)"\n      ], '
              '[\n        "b",\n        "a"\n      ]\n   ]\n  }\n]\n')
    netgen_says = (
        "Contents of circuit 1:  Circuit: 'odd'", "Circuit odd contains 0 device instances.",
        "Circuit contains 0 nets, and 1 disconnected pin.",
        "Contents of circuit 2:  Circuit: 'odd'", "Circuit odd contains 1 device instances.",
        "  Class: r                     instances:   1", "Circuit contains 2 nets.",
        "Circuit odd contains no devices.", "Final result:",
        "Top level cell failed pin matching.", "LVS Done.")

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        done = await super().run(command, cwd, on_output, cancel)
        if command[-1].endswith("verify.tcl"):
            (cwd / command[-1]).with_name("extracted.spice").write_text(
                "* NGSPICE file created from odd.ext - technology: sky130A\n\n"
                f"{self.circuit.format(cell=self.cell)}\n", encoding="utf-8")
        elif "netgen" in command:
            (cwd / command[-2]).write_text(self.report, encoding="utf-8")
        return done


@pytest.mark.parametrize("pins", ["b", "a b"])
@pytest.mark.parametrize("found", [0, 1])
@pytest.mark.parametrize("pdk", TEMPLATES)
async def test_a_layout_with_pins_and_no_part_says_what_comes_first(
        tmp_path: Path, pdk: str, found: int, pins: str) -> None:
    """The person read "Netgen's report lvs.json is unreadable or incomplete"."""
    runtime = MetalAndPins()
    runtime.circuit = f".subckt {{cell}} {pins}\n.ends\n"
    runtime.foundry_items = found * "<item><category>'m1.2'</category></item>"
    projects, project = node_project(tmp_path, pdk)
    layout = project.descriptor["layout"]
    runtime.cell = layout["cell"]
    _, job = await run(LayoutVerificationAdapter, runtime, projects, project)
    rules = "The foundry's KLayout rules found 1 DRC violation(s) (m1.2 x1). " * found
    assert (job.status, job.error) == ("failed", rules + NO_PART.format(
        layout["source"], layout["reference"]["cell"]))


@pytest.mark.parametrize("report", ["", MetalAndPins.report], ids=["not readable", "only pins"])
async def test_a_report_that_nobody_can_read_hides_no_design_rule(
        tmp_path: Path, report: str) -> None:
    runtime = MetalAndPins()
    runtime.cell, runtime.report = "inverter", report
    runtime.circuit = ".subckt {cell} A Y\nX0 Y A VSS VSS nfet_03v3 w=1u l=0.28u\n.ends\n"
    runtime.foundry_items = "<item><category>'m1.2'</category></item>"
    job = await verify(tmp_path, runtime, GF180)
    assert (job.status, job.error) == (
        "failed", "The foundry's KLayout rules found 1 DRC violation(s) (m1.2 x1). Netgen's report "
        "lvs.json is unreadable or incomplete")


async def test_a_circuit_file_without_the_circuit_is_named_before_the_empty_layout(
        tmp_path: Path) -> None:
    """With "place the parts of the circuit" alone the person looks for them in vain."""
    class Another(NoReport):
        last = ("Cannot find cell inverter in file reference/inverter.spice",)

        async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
            done = await super().run(command, cwd, on_output, cancel)
            if command[-1].endswith("verify.tcl"):
                (cwd / command[-1]).with_name("extracted.spice").write_text(
                    "* NGSPICE file created from odd.ext - technology: gf180mcuD\n\n"
                    ".subckt inverter b\n.ends\n\n", encoding="utf-8")
            return done

    runtime = Another()
    runtime.cell = "inverter"
    job = await verify(tmp_path, runtime, GF180)
    assert job.error == ("Netgen LVS did not complete successfully. Its last words: Cannot find "
                         "cell inverter in file reference/inverter.spice")


# ------------------------------------------------------------ nothing is drawn yet

class NothingDrawn(DrawnCircuit):
    """What Magic 8.3.623 and 8.3.660 say and write for a drawing that Magic saved empty."""

    magic_says = ("Warning:  There is nothing here to extract.",
                  "   Generating output for cell odd", *FakeLayoutRuntime.magic_says,
                  "No errors found.")

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        done = await super().run(command, cwd, on_output, cancel)
        if command[-1].endswith("verify.tcl"):
            for name in ("extracted", "parasitic"):
                (cwd / command[-1]).with_name(f"{name}.spice").unlink()
        return done


EMPTY = ("{0} is still empty. Place the parts of the circuit {1} in Magic first, then check the "
         "layout with DRC + Extract + LVS.")


@pytest.mark.parametrize("pdk", [*TEMPLATES, "drawn"])
async def test_a_layout_with_nothing_drawn_says_what_comes_first(tmp_path: Path, pdk: str) -> None:
    """The person read "Magic did not produce the capacitance-aware SPICE netlist"."""
    projects, project = from_drawings(tmp_path) if pdk == "drawn" else node_project(tmp_path, pdk)
    layout, runtime = project.descriptor["layout"], NothingDrawn()
    source = Path(project.root) / layout["source"]
    source.write_text(f"magic\ntech {layout['pdk']}\nmagscale 1 2\ntimestamp 1700000000\n"
                      "<< end >>\n", encoding="utf-8")
    said = EMPTY.format(layout["source"], layout["reference"]["cell"]) + (
        pdk == "drawn") * ' "Start the layout from the drawing" places them for you.'
    layouts, job = await run(LayoutVerificationAdapter, runtime, projects, project)
    assert (job.status, job.error, job.errorDetails.stage) == ("failed", said, "drc_extract")
    # They sent the person to the check, which said this only then.
    for adapter in (PostLayoutAdapter, RcTransientAdapter):
        _, later = await run(adapter, runtime, projects, project, layouts)
        assert (later.status, later.error, later.commands) == ("failed", said, [])


async def test_a_layout_with_only_a_name_in_it_is_not_called_empty(tmp_path: Path) -> None:
    """The button that begins a layout refuses such a file, so nobody is sent there."""
    projects, project = node_project(tmp_path, GF180)
    layout = project.descriptor["layout"]
    (Path(project.root) / layout["source"]).write_text(
        "magic\ntech gf180mcuD\nmagscale 1 2\ntimestamp 1700000000\n<< labels >>\n"
        "rlabel space 0 0 0 0 0 A\n<< end >>\n", encoding="utf-8")
    _, job = await run(LayoutVerificationAdapter, NothingDrawn(), projects, project)
    assert (job.status, job.error) == ("failed", NO_PART.format(
        layout["source"], layout["reference"]["cell"]))


async def test_a_netlist_that_is_missing_for_another_reason_is_no_empty_layout(
        tmp_path: Path) -> None:
    runtime = NothingDrawn()
    runtime.magic_says = FakeLayoutRuntime.magic_says
    job = await verify(tmp_path, runtime)
    assert (job.status, job.error) == (
        "failed", "Magic did not produce the capacitance-aware SPICE netlist")
