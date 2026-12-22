"""IHP SG13CMOS5L: a process node with its own LibreLane, and its Tiny Tapeout target.

No EDA tools: the fake runtimes answer. docs/TINYTAPEOUT.md records the real build."""

from __future__ import annotations

import asyncio
import json
import shlex
from pathlib import Path

import pytest
from nanomuckd import pdks, readiness
from nanomuckd.adapters.librelane import STAGES, LibreLaneAdapter
from nanomuckd.events import EventHub
from nanomuckd.jobs import FlowJobManager
from nanomuckd.librelane_vars import LibreLaneCatalogue
from nanomuckd.models import ToolLaunchRequest
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime import ProcessResult
from nanomuckd.targets import tinytapeout as tt
from nanomuckd.terminals import TerminalManager
from nanomuckd.toolchains.resolve import own_toolchain, scope_of
from nanomuckd.tools import EmbeddedToolManager
from test_embedded_tools import EmbeddedRuntime
from test_librelane_vars import CatalogueRuntime, _finish
from test_project_code_isolation import TerminalRuntime

IHP = pdks.NODES["ihp-sg13cmos5l"]
OWN = IHP.toolchain
PROFILE = "tinytapeout-ihp-ttihp27a"
ROOT = f"/opt/siliconbench/pdks-ll/{IHP.librelane_pin[:12]}"
TOP = "tt_um_wafersmith_counter"


def ihp_project(tmp_path: Path):
    projects = ProjectService()
    project = projects.create(str(tmp_path), "IHP", "ttihp-counter")
    assert project.descriptor["asic"]["pdk"] == IHP.id
    assert project.descriptor["asic"]["scl"] == IHP.default_scl
    assert project.descriptor["target"]["profile"] == PROFILE
    return projects, project


def test_the_own_toolchain_is_pinned_and_kept_apart() -> None:
    assert OWN is not None and len(OWN.commit) == 40 and OWN.nar_hash.startswith("sha256-")
    command = pdks.own_toolchain_command(IHP, "exec", "true")
    assert command == ["bash", "ll-run.sh", OWN.commit, OWN.nar_hash, "ihp-sg13",
                       IHP.librelane_pin, IHP.id, "exec", "true"]
    runtime = TerminalRuntime()
    assert pdks.pdk_root(IHP.id, runtime) == ROOT
    for pdk in ("sky130A", "gf180mcuD", "ihp-sg13g2", "unknown", None):
        assert pdks.pdk_root(pdk, runtime) == runtime.default_pdk_root()
    with pytest.raises(ValueError, match="no toolchain of its own"):
        pdks.own_toolchain_command(pdks.NODES["sky130A"], "exec", "true")
    script = pdks.own_toolchain_script().read_bytes()
    assert b"\r\n" not in script and b"/opt/siliconbench/pdks-ll/${pdk_rev:0:12}" in script


def test_the_shuttle_is_tiny_tapeouts_own_configuration(tmp_path: Path) -> None:
    shuttle = tt.SHUTTLES[PROFILE]
    manifest = tt.manifest(verify=True, shuttle=shuttle)
    assert manifest["shuttle"] == "ttihp27a" and manifest["pdk"] == IHP.id
    assert manifest["librelane"] == shuttle.librelane == OWN.librelane
    assert shuttle.build_pdk == shuttle.precheck_pdk == IHP.librelane_pin
    _, project = ihp_project(tmp_path)
    config = tt.flow_config(project.descriptor)
    assert config["DIE_AREA"] == [0.0, 0.0, 202.08, 154.98]
    assert config["FP_DEF_TEMPLATE"] == "dir::target/tinytapeout/tt_block_1x1_pgvdd.def"
    assert config["RT_MAX_LAYER"] == "Metal4" and config["VDD_PIN"] == "VPWR"
    for size in shuttle.tiles:
        assert tt.def_template(size, shuttle).is_file(), size


def test_the_submitted_netlist_is_the_one_each_gds_action_uses(tmp_path: Path) -> None:
    _, project = ihp_project(tmp_path)
    assert tt.gate_level_netlist(tmp_path, project.descriptor) == (
        tmp_path / "final" / "nl" / f"{TOP}.nl.v")
    sky = ProjectService().create(str(tmp_path), "Sky", "tt-counter")
    assert tt.gate_level_netlist(tmp_path, sky.descriptor) == (
        tmp_path / "final" / "pnl" / f"{TOP}.pnl.v")


async def test_a_download_that_fails_is_not_called_a_librelane_error(tmp_path: Path) -> None:
    projects, project = ihp_project(tmp_path)
    runtime = IhpRuntime(exit_code=pdks.UNPREPARED)
    adapter = LibreLaneAdapter(runtime, projects, LibreLaneCatalogue(runtime, projects))
    manager = FlowJobManager(adapter, EventHub(), projects, STAGES)
    job = await _finish(manager, (await manager.create(project)).id)
    assert job.status == "failed"
    assert "could not be downloaded, so nothing was built" in job.error
    assert "exited with code" not in job.error
    assert f"exit {pdks.UNPREPARED}" in pdks.own_toolchain_script().read_text(encoding="utf-8")


async def test_the_pdk_alone_does_not_make_the_toolchain_ready(tmp_path: Path) -> None:
    """Another LibreLane pin with the same PDK: the marker names both."""
    class PdkOnly(IhpRuntime):
        async def path_is_file(self, path: str) -> bool:
            return ".siliconbench-ready" not in path or path.endswith(self.commit)

        commit = "0" * 12

    projects, _ = ihp_project(tmp_path)
    runtime = PdkOnly(ready=True)
    adapter = LibreLaneAdapter(runtime, projects, LibreLaneCatalogue(runtime, projects))
    assert "The first build downloads it" in (await adapter.probe(IHP.id, IHP.default_scl)).detail
    runtime.commit = OWN.commit[:12]
    assert "which is ready" in (await adapter.probe(IHP.id, IHP.default_scl)).detail


class IhpRuntime(CatalogueRuntime):
    """LibreLane behind ll-run.sh; ``ready``: the PDK was downloaded before."""

    def __init__(self, ready: bool = False, exit_code: int | None = None) -> None:
        super().__init__()
        self.ready = ready
        self.exit_code = exit_code  # ll-run.sh ends with it before LibreLane starts

    async def path_is_file(self, path: str) -> bool:
        return self.ready

    async def path_is_dir(self, path: str) -> bool:
        return self.ready

    async def run(self, command, cwd, on_output, cancel):
        if command[0] == "yosys" and command[-1].endswith("core-ports.ys"):
            # The interface check before the build, with the runtime's own Yosys.
            ports = {name: {"direction": direction, "bits": [0] * width}
                     for name, (direction, width) in tt.INTERFACE.items()}
            (cwd / command[-1]).with_suffix(".json").write_text(
                json.dumps({"modules": {TOP: {"ports": ports}}}), encoding="utf-8")
            return ProcessResult(returncode=0)
        if command[:2] == ["bash", "ll-run.sh"]:
            assert (cwd / "ll-run.sh").is_file()
            self.commands.append(command)
            for line in ("[nanomuck] tool yosys: Yosys 0.71",
                         "[nanomuck] tool openroad: ",  # no answer: not recorded
                         f"[nanomuck] tool pdk: {IHP.id} {IHP.librelane_pin}"):
                await on_output(line)
            if self.exit_code is not None:
                return ProcessResult(returncode=self.exit_code)
            command = ["librelane", *command[8:]]
        return await super().run(command, cwd, on_output, cancel)


async def test_a_build_uses_and_records_the_nodes_own_toolchain(tmp_path: Path) -> None:
    projects, project = ihp_project(tmp_path)
    runtime = IhpRuntime()
    adapter = LibreLaneAdapter(runtime, projects, LibreLaneCatalogue(runtime, projects))
    status = await adapter.probe(IHP.id, IHP.default_scl)
    # Nothing is downloaded yet, and the build that downloads it may start.
    assert status.available and not status.pdkAvailable and status.version == OWN.librelane
    assert status.pdkRoot == ROOT and "The first build downloads it" in status.detail
    wrong = await adapter.probe(IHP.id, "sky130_fd_sc_hd")
    assert not wrong.available and "no cell library sky130_fd_sc_hd" in wrong.detail

    manager = FlowJobManager(adapter, EventHub(), projects, STAGES)
    job = await _finish(manager, (await manager.create(
        project, options={"toStep": "Yosys.Synthesis"})).id)
    assert job.status == "succeeded", job.error
    command = next(c for c in runtime.commands if c[:2] == ["bash", "ll-run.sh"])
    assert command[2:8] == [OWN.commit, OWN.nar_hash, OWN.family, IHP.librelane_pin, IHP.id,
                            "librelane"]
    assert command[command.index("--scl") + 1] == IHP.default_scl and command[-1] == "config.json"
    assert "--pdk-root" not in command and "--manual-pdk" not in command  # ll-run.sh adds them
    # The versions are the ones the build itself named, never the runtime's.
    assert job.toolVersions["librelane"] == OWN.label
    assert job.toolVersions["yosys"] == "Yosys 0.71"
    assert "openroad" not in job.toolVersions
    assert job.toolVersions["pdk"] == f"{IHP.id} {IHP.librelane_pin}"


async def test_a_ready_toolchain_says_so() -> None:
    runtime = IhpRuntime(ready=True)
    status = await LibreLaneAdapter(runtime, ProjectService()).probe(IHP.id, IHP.default_scl)
    assert status.available and status.pdkAvailable and "which is ready" in status.detail


async def test_the_precheck_runs_in_the_same_environment(tmp_path: Path) -> None:
    projects, project = ihp_project(tmp_path)
    commands: list[tuple[list[str], Path]] = []

    class PrecheckRuntime(IhpRuntime):
        async def run(self, command, cwd, on_output, cancel):
            commands.append((command, cwd))
            return ProcessResult(returncode=1)

    run = tmp_path / "run"
    files = {"gds": f"{TOP}.gds", "lef": f"{TOP}.lef", "nl": f"{TOP}.nl.v", "pnl": f"{TOP}.pnl.v"}
    for folder, name in files.items():
        (run / "final" / folder).mkdir(parents=True)
        (run / "final" / folder / name).write_text(folder, encoding="utf-8")
    adapter = LibreLaneAdapter(PrecheckRuntime(), projects)

    async def log(_: str) -> None:
        return None

    await adapter._tt_precheck(  # noqa: SLF001
        run, project.descriptor, ROOT, log)
    command, cwd = commands[0]
    assert command[:8] == ["bash", "ll-run.sh", OWN.commit, OWN.nar_hash, OWN.family,
                           IHP.librelane_pin, IHP.id, "exec"]
    assert command[8:10] == ["bash", "tt-precheck.sh"]
    assert command[11:13] == [IHP.id, IHP.librelane_pin]
    assert (cwd / "ll-run.sh").is_file() and (cwd / "tt-precheck.sh").is_file()
    # The netlist the IHP GDS action submits is the one without power pins.
    assert (cwd / "submission" / f"{TOP}.v").read_text(encoding="utf-8") == "nl"


def test_a_run_is_not_attributed_to_the_installed_bundle(tmp_path: Path) -> None:
    descriptor = {"asic": {"flow": "librelane", "pdk": IHP.id}}
    assert scope_of(descriptor).tools == () and scope_of(descriptor).pdk == IHP.id
    assert "verilator" in scope_of(descriptor, "pipeline", simulate=True).tools
    assert own_toolchain(IHP.id, "librelane") == {
        "librelane": OWN.librelane, "commit": OWN.commit, "pdk": IHP.id,
        "pdkRevision": IHP.librelane_pin}
    assert own_toolchain("sky130A", "librelane") is None and own_toolchain(None, "x") is None
    assert "librelane" in scope_of({"asic": {"pdk": "sky130A"}}).tools


async def test_a_terminal_gets_the_nodes_own_tools(tmp_path: Path) -> None:
    projects, project = ihp_project(tmp_path)
    runtime = TerminalRuntime()
    await TerminalManager(runtime, projects).create(project)
    tools = Path(project.root) / ".wafersmith" / "tools"
    assert (tools / "ll-run.sh").is_file()
    line = (tools / "bin" / "librelane-python").read_text(encoding="utf-8").splitlines()[-1]
    assert line.startswith('exec bash "$(dirname "$0")/../ll-run.sh" ')
    assert shlex.split(line)[3:] == [OWN.commit, OWN.nar_hash, OWN.family, IHP.librelane_pin,
                                     IHP.id, "exec", "python3", "$@"]
    assert f"PDK_ROOT={ROOT}" in " ".join(runtime.command)
    # The same project on another process gets the runtime's commands back.
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["asic"].update(pdk="sky130A", scl="sky130_fd_sc_hd")
    descriptor["target"]["profile"] = tt.PROFILE
    project = projects.save_settings(project.descriptorPath, project.descriptor, descriptor)
    await TerminalManager(runtime, projects).create(project)
    for name in ("librelane-python", "librelane-shell"):
        assert "ll-run.sh" not in (tools / "bin" / name).read_text(encoding="utf-8"), name


async def test_openroad_opens_an_ihp_database_with_the_version_that_wrote_it(
        tmp_path: Path) -> None:
    run = tmp_path / "runs" / "asic-1"
    (run / "final" / "odb").mkdir(parents=True)
    (run / "final" / "odb" / "x.odb").write_bytes(b"odb")
    (run / "resolved.json").write_text(json.dumps({"PDK": IHP.id}), encoding="utf-8")
    request = ToolLaunchRequest(tool="openroad", projectRoot=str(tmp_path),
                                path="runs/asic-1/final/odb/x.odb")
    absent = EmbeddedRuntime(missing={f"{ROOT}/.siliconbench-ready-{OWN.commit[:12]}"})
    with pytest.raises(ProjectError, match="not downloaded on this computer yet"):
        await EmbeddedToolManager(absent, ProjectService()).launch(request)

    runtime = EmbeddedRuntime()
    manager = EmbeddedToolManager(runtime, ProjectService())
    launch = await manager.launch(request)
    await asyncio.wait_for(runtime.started.wait(), timeout=1)
    command = runtime.commands[0]
    assert command[:2] == ["bash", ".wafersmith/tools/ll-run.sh"] and command[7] == "exec"
    assert command[8:11] == ["bash", f".wafersmith/embedded/{launch.id}.sh", "openroad"]
    assert (tmp_path / command[1]).is_file()
    await manager.stop(launch.id)


async def test_openroad_stays_the_runtimes_own_for_other_processes(tmp_path: Path) -> None:
    (tmp_path / "x.odb").write_bytes(b"odb")
    (tmp_path / "resolved.json").write_text(json.dumps({"PDK": "sky130A"}), encoding="utf-8")
    runtime = EmbeddedRuntime()
    manager = EmbeddedToolManager(runtime, ProjectService())
    launch = await manager.launch(ToolLaunchRequest(
        tool="openroad", projectRoot=str(tmp_path), path="x.odb"))
    await asyncio.wait_for(runtime.started.wait(), timeout=1)
    assert runtime.commands[0][1] == f".wafersmith/embedded/{launch.id}.sh"
    await manager.stop(launch.id)


@pytest.mark.parametrize("content", ["", "[]", '{"PDK": 5}', '{"PDK": "other"}'])
def test_a_broken_run_record_names_no_node(tmp_path: Path, content: str) -> None:
    (tmp_path / "resolved.json").write_text(content, encoding="utf-8")
    assert pdks.node_of_output(tmp_path / "x.odb", tmp_path) is None


async def test_installation_says_the_first_build_downloads_it() -> None:
    class Empty:
        def default_pdk_root(self) -> str:
            return "/opt/siliconbench/pdks"

        async def read_text(self, path: str, limit: int = 65536) -> str | None:
            assert path.startswith(ROOT)
            return None

        async def path_is_dir(self, path: str) -> bool:
            assert path.startswith(ROOT)
            return False

        path_is_file = path_is_dir

    state = await pdks.installation(IHP, Empty())
    assert not state["installed"] and state["pdkRoot"] == ROOT
    assert "The first build downloads it" in state["detail"]
    assert "ciel" not in state["detail"]
    assert readiness.pdks is pdks
