from __future__ import annotations

import asyncio
import json
import os
import subprocess
from collections.abc import Awaitable, Callable
from pathlib import Path

import pytest
from nanomuckd import magic_parts, pdks
from nanomuckd.models import RuntimeStatus, ToolLaunch, ToolLaunchRequest
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime import ProcessResult, Runtime
from nanomuckd.tools import EmbeddedToolManager, InteractiveToolManager

SESSION = Path(__file__).resolve().parents[2] / "runtime" / "linux" / "embedded-tool-session.sh"


def git_bash() -> str:
    """Git's bash on Windows: the one in System32 would start the Linux distribution."""
    for folder in (r"C:\Program Files\Git\bin", r"C:\Program Files\Git\usr\bin"):
        if (Path(folder) / "bash.exe").is_file():
            return str(Path(folder) / "bash.exe")
    if os.name == "nt":
        pytest.skip("Git for Windows is not installed")
    return "bash"


class EmbeddedRuntime(Runtime):
    newer_magic = False  # tests/daemon/test_newer_magic.py is about a runtime that has it

    def __init__(self, missing: set[str] | None = None) -> None:
        self.commands: list[list[str]] = []
        self.started = asyncio.Event()
        self.missing = missing or set()
        self.locked_displays: set[str] = set()

    def status(self) -> RuntimeStatus:
        return RuntimeStatus(type="wsl", status="available", detail="test")

    async def tool_version(self, executable: str) -> str | None:
        return f"{executable} test"

    async def path_is_file(self, path: str) -> bool:
        if path.startswith("/tmp/.X") and path.endswith("-lock"):
            return path in self.locked_displays
        if path.startswith("/nix/store/"):
            return self.newer_magic
        return path not in self.missing

    async def path_is_dir(self, path: str) -> bool:
        return path not in self.missing

    async def run(
        self,
        command: list[str],
        cwd: Path,
        on_output: Callable[[str], Awaitable[None]],
        cancel: asyncio.Event,
    ) -> ProcessResult:
        self.commands.append(command)
        if "nanomuck" in command:
            return ProcessResult(returncode=0)
        await on_output("SB_EMBED_PASSWORD=secret")
        await on_output("SB_EMBED_READY")
        self.started.set()
        await cancel.wait()
        return ProcessResult(returncode=0, cancelled=True)


async def test_native_selection_returns_validated_nets(tmp_path: Path) -> None:
    runtime = EmbeddedRuntime()
    manager = EmbeddedToolManager(runtime, ProjectService())
    launch = await manager.launch(ToolLaunchRequest(tool="magic", projectRoot=str(tmp_path)))
    await asyncio.wait_for(runtime.started.wait(), timeout=1)
    selection = tmp_path / ".wafersmith" / "embedded" / f"{launch.id}.selected"
    selection.write_text("VOUT\nVOUT\nVINP\n", encoding="utf-8")
    assert manager.get(launch.id).selectedNets == ["VOUT", "VINP"]
    selection.write_text("[exec malicious]\n", encoding="utf-8")
    assert manager.get(launch.id).selectedNets == []
    await manager.stop(launch.id)


async def test_embedded_tool_opens_project_file_and_stops(tmp_path: Path) -> None:
    (tmp_path / "layout.gds").write_bytes(b"gds")
    runtime = EmbeddedRuntime()
    manager = EmbeddedToolManager(runtime, ProjectService())
    launch = await manager.launch(
        ToolLaunchRequest(tool="klayout", projectRoot=str(tmp_path), path="layout.gds")
    )
    await asyncio.wait_for(runtime.started.wait(), timeout=1)
    active = manager.get(launch.id)
    assert active is not None
    assert active.status == "running"
    assert active.viewerUrl is not None
    assert active.viewerUrl.startswith(f"http://127.0.0.1:{runtime.commands[0][6]}/vnc.html?")
    assert runtime.commands[0][4] != "96" or runtime.commands[0][6] != "6090"
    assert runtime.commands[0][5] != runtime.commands[0][6]
    assert runtime.commands[0][0:3] == ["bash", f".wafersmith/embedded/{launch.id}.sh", "klayout"]
    assert runtime.commands[0][3] == "layout.gds"
    assert (tmp_path / runtime.commands[0][1]).is_file()
    with pytest.raises(ProjectError, match="Close the current"):
        await manager.launch(ToolLaunchRequest(tool="magic", projectRoot=str(tmp_path)))

    stopped = await manager.stop(launch.id)
    assert stopped is not None
    assert stopped.status == "cancelled"
    assert stopped.viewerUrl is None


async def test_of_two_starts_at_the_same_moment_one_opens_and_one_is_refused(
        tmp_path: Path) -> None:
    runtime = EmbeddedRuntime()
    manager = EmbeddedToolManager(runtime, ProjectService())
    request = ToolLaunchRequest(tool="klayout", projectRoot=str(tmp_path))
    first, second = await asyncio.gather(manager.launch(request), manager.launch(request),
                                         return_exceptions=True)
    assert not isinstance(first, BaseException)
    assert isinstance(second, ProjectError)
    assert manager.get(first.id) is not None
    await manager.stop(first.id)


async def test_generic_klayout_needs_no_cmos_pdk(tmp_path: Path) -> None:
    pdk_root = EmbeddedRuntime().default_pdk_root()
    runtime = EmbeddedRuntime(missing={
        f"{pdk_root}/sky130A/libs.tech/klayout/tech/sky130A.lyt",
        f"{pdk_root}/sky130A/libs.tech/klayout/tech/sky130A.lyp"})
    manager = EmbeddedToolManager(runtime, ProjectService())
    launch = await manager.launch(ToolLaunchRequest(tool="klayout", projectRoot=str(tmp_path)))
    await asyncio.wait_for(runtime.started.wait(), timeout=1)
    assert launch.pdk is None and runtime.commands[0][12:17] == ["", pdk_root, "", "", ""]
    script = (tmp_path / runtime.commands[0][1]).read_text()
    assert 'selected_pdk="${11:-}"' in script
    assert '"$tool_program" "${klayout_args[@]}"' in script
    await manager.stop(launch.id)
    with pytest.raises(ProjectError, match="PDK is missing"):
        await manager.launch(ToolLaunchRequest(tool="klayout", projectRoot=str(tmp_path),
                                              pdk="sky130A"))


async def test_embedded_tool_skips_display_used_by_old_session(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    runtime = EmbeddedRuntime()
    runtime.locked_displays.add("/tmp/.X96-lock")
    choices = iter((0, 1))
    monkeypatch.setattr("nanomuckd.tools.secrets.randbelow", lambda _: next(choices))
    manager = EmbeddedToolManager(runtime, ProjectService())
    launch = await manager.launch(ToolLaunchRequest(tool="openroad", projectRoot=str(tmp_path)))
    await asyncio.wait_for(runtime.started.wait(), timeout=1)
    assert runtime.commands[0][4] == "97"
    await manager.stop(launch.id)


async def test_timing_cone_uses_data_and_real_library(tmp_path):
    (tmp_path / "cpu.odb").write_bytes(b"test")
    runtime = EmbeddedRuntime()
    manager = EmbeddedToolManager(runtime, ProjectService())
    launch = await manager.launch(
        ToolLaunchRequest(
            tool="openroad",
            projectRoot=str(tmp_path),
            path="cpu.odb",
            pdk="sky130A",
            scl="sky130_fd_sc_hd",
            focus="_123_/D",
        )
    )
    await asyncio.wait_for(runtime.started.wait(), timeout=1)
    script = (tmp_path / f".wafersmith/embedded/{launch.id}.tcl").read_text()
    assert "read_liberty" in script
    assert "set sb_pin {_123_/D}" in script
    assert "display_timing_cone $sb_pin -fanin" in script
    assert "eval" not in script
    await manager.stop(launch.id)
    with pytest.raises(ProjectError, match="Unsupported native timing"):
        await manager.launch(
            ToolLaunchRequest(
                tool="openroad",
                projectRoot=str(tmp_path),
                path="cpu.odb",
                focus="x};exec malicious;{",
            )
        )


async def test_embedded_tool_rejects_outside_project(tmp_path: Path) -> None:
    manager = EmbeddedToolManager(EmbeddedRuntime(), ProjectService())
    with pytest.raises(ProjectError, match="project-relative"):
        await manager.launch(
            ToolLaunchRequest(tool="klayout", projectRoot=str(tmp_path), path="../outside.gds")
        )


async def test_pdk_schematic_requires_real_xschem_configuration(tmp_path: Path) -> None:
    runtime = EmbeddedRuntime()
    missing = f"{runtime.default_pdk_root()}/sky130A/libs.tech/xschem/xschemrc"
    runtime.missing.add(missing)
    manager = EmbeddedToolManager(runtime, ProjectService())
    with pytest.raises(ProjectError, match="PDK is missing"):
        await manager.launch(
            ToolLaunchRequest(tool="xschem", projectRoot=str(tmp_path), pdk="sky130A")
        )

    generic = await manager.launch(ToolLaunchRequest(tool="xschem", projectRoot=str(tmp_path)))
    await asyncio.wait_for(runtime.started.wait(), timeout=1)
    assert manager.get(generic.id) is not None
    await manager.stop(generic.id)


async def test_native_yosys_opens_mapped_netlist_with_focused_cell(tmp_path: Path) -> None:
    netlist = tmp_path / "run" / "tiny8_cpu.nl.v"
    netlist.parent.mkdir()
    netlist.write_text("module tiny8_cpu; endmodule\n", encoding="utf-8")
    runtime = EmbeddedRuntime()
    manager = EmbeddedToolManager(runtime, ProjectService())
    launch = await manager.launch(
        ToolLaunchRequest(
            tool="yosys",
            projectRoot=str(tmp_path),
            path="run/tiny8_cpu.nl.v",
            pdk="sky130A",
            scl="sky130_fd_sc_hd",
            top="tiny8_cpu",
            focus="_064_",
        )
    )
    await asyncio.wait_for(runtime.started.wait(), timeout=1)
    assert runtime.commands[0][2:4] == ["yosys", "run/tiny8_cpu.nl.v"]
    assert runtime.commands[0][8:17] == [
        "sky130_fd_sc_hd", "tiny8_cpu", "_064_", "", "sky130A", runtime.default_pdk_root(),
        f"{runtime.default_pdk_root()}/sky130A/libs.ref/sky130_fd_sc_hd/lib/"
        "sky130_fd_sc_hd__tt_025C_1v80.lib", "", ""]
    script = (tmp_path / runtime.commands[0][1]).read_text(encoding="utf-8")
    assert "read_liberty -lib" in script
    assert 'xdot "$schematic_prefix.dot"' in script
    await manager.stop(launch.id)


async def test_native_yosys_rejects_non_netlist_and_command_text(tmp_path: Path) -> None:
    (tmp_path / "rtl.v").write_text("module top; endmodule\n", encoding="utf-8")
    manager = EmbeddedToolManager(EmbeddedRuntime(), ProjectService())
    with pytest.raises(ProjectError, match="synthesized .nl.v"):
        await manager.launch(
            ToolLaunchRequest(
                tool="yosys",
                projectRoot=str(tmp_path),
                path="rtl.v",
                pdk="sky130A",
                scl="sky130_fd_sc_hd",
                top="top",
            )
        )
    with pytest.raises(ProjectError, match="name of an instance"):
        await manager.launch(
            ToolLaunchRequest(
                tool="yosys",
                projectRoot=str(tmp_path),
                path="rtl.v",
                pdk="sky130A",
                scl="sky130_fd_sc_hd",
                top="top",
                focus="bad; quit",
            )
        )


# The process node of a project decides which files a tool starts with (docs/PDKS.md).
KITS = EmbeddedRuntime().default_pdk_root()
OWN_KITS = pdks.pdk_root("ihp-sg13cmos5l", None)
OWN_READY = (f"{OWN_KITS}/.siliconbench-ready-"
             f"{pdks.NODES['ihp-sg13cmos5l'].toolchain.commit[:12]}")
FILES = {  # node: kit folder, Magic, Xschem, KLayout technology, KLayout layer names
    "sky130A": (KITS, "magic/sky130A.magicrc", "xschem/xschemrc",
                "klayout/tech/sky130A.lyt", "klayout/tech/sky130A.lyp"),
    "gf180mcuD": (KITS, "magic/gf180mcuD.magicrc", "xschem/xschemrc",
                  "klayout/tech/gf180mcu.lyt", "klayout/tech/gf180mcu.lyp"),
    "ihp-sg13g2": (KITS, "magic/ihp-sg13g2.magicrc", "xschem/xschemrc",
                   "klayout/tech/sg13g2.lyt", "klayout/tech/sg13g2.lyp"),
    "ihp-sg13cmos5l": (OWN_KITS, "magic/ihp-sg13cmos5l.magicrc", "xschem/xschemrc",
                       "klayout/tech/sg13cmos5l.lyt", "klayout/tech/sg13cmos5l.lyp"),
}


def kit_file(node: str, index: int) -> str:
    return f"{FILES[node][0]}/{node}/libs.tech/{FILES[node][index]}"


def write_project(root: Path, **sections: dict) -> None:
    (root / "lab.sbproj").write_text(json.dumps({
        "schemaVersion": 1, "name": "Lab",
        "design": {"top": "top", "sources": ["top.v"], "testbenches": []},
        "simulation": {"engine": "verilator", "top": "top_tb", "trace": True},
        **sections}), encoding="utf-8")


def asic(node: str, scl: str = "cells") -> dict:
    return {"flow": "librelane", "pdk": node, "scl": scl,
            "clock": {"port": "clk", "periodNs": 20}}


async def opened(root: Path, runtime: EmbeddedRuntime | None = None,
                 **request: str) -> tuple[ToolLaunch, list[str]]:
    """The launch, and the arguments of the session script (from the tool on), without the sizes
    of the screen and the window at their end, and without a program that is not named."""
    runtime = runtime or EmbeddedRuntime()
    manager = EmbeddedToolManager(runtime, ProjectService())
    launch = await manager.launch(ToolLaunchRequest(projectRoot=str(root), **request))
    await asyncio.wait_for(runtime.started.wait(), timeout=1)
    launch = manager.get(launch.id)
    await manager.stop(launch.id)
    command = runtime.commands[0]
    arguments = command[command.index(f".wafersmith/embedded/{launch.id}.sh") + 1:]
    assert len(arguments) in (19, 21) and all(size.isdigit() for size in arguments[15:19])
    return launch, arguments[:15] if arguments[14] else arguments[:14]


def everything_generated(root: Path, launch: ToolLaunch) -> str:
    probe = root / ".wafersmith" / "embedded" / f"{launch.id}.tcl"
    return " ".join(launch.command) + (probe.read_text("utf-8") if probe.is_file() else "")


@pytest.mark.parametrize("node", FILES)
@pytest.mark.parametrize("tool,suffix,files", [
    ("magic", "gds", (1,)), ("xschem", "sch", (2,)), ("klayout", "gds", (3, 4))])
async def test_each_tool_gets_the_files_of_the_projects_node(
        tmp_path: Path, node: str, tool: str, suffix: str, files: tuple[int, ...]) -> None:
    (tmp_path / f"cell.{suffix}").write_bytes(b"x")
    launch, arguments = await opened(tmp_path, tool=tool, path=f"cell.{suffix}", pdk=node)
    expected = [kit_file(node, index) for index in files]
    assert arguments[10:] == [node, FILES[node][0], *expected, *[""] * (2 - len(expected))]
    assert launch.pdk == node and launch.error is None
    if node != "sky130A":
        assert "sky130" not in everything_generated(tmp_path, launch).lower()
    # Only Magic of SG13CMOS5L needs the newer tools of the node's own LibreLane.
    own = node == "ihp-sg13cmos5l" and tool == "magic"
    assert ("ll-run.sh" in launch.command[1]) == own
    if own:
        assert launch.command[7:9] == ["exec", "bash"]
        assert (tmp_path / launch.command[1]).is_file()


@pytest.mark.parametrize("node,install", [
    ("sky130A", "Install the PDK in Runtime setup"),
    ("gf180mcuD", "install-pdk-nodes.sh gf180mcu"),
    ("ihp-sg13g2", "install-pdk-nodes.sh ihp-sg13g2"),
    ("ihp-sg13cmos5l", "The first ASIC build on this node downloads the PDK")])
async def test_a_kit_that_is_not_installed_is_named_with_how_to_install_it(
        tmp_path: Path, node: str, install: str) -> None:
    for tool, index in (("magic", 1), ("xschem", 2), ("klayout", 3), ("klayout", 4)):
        path = kit_file(node, index)
        manager = EmbeddedToolManager(EmbeddedRuntime(missing={path}), ProjectService())
        with pytest.raises(ProjectError) as refused:
            await manager.launch(
                ToolLaunchRequest(tool=tool, projectRoot=str(tmp_path), pdk=node))
        assert pdks.NODES[node].title in str(refused.value)
        assert path in str(refused.value) and install in str(refused.value)
        assert not (tmp_path / ".wafersmith").exists()


async def test_klayout_still_shows_a_finished_layout_without_the_kit(tmp_path: Path) -> None:
    (tmp_path / "chip.gds").write_bytes(b"gds")
    runtime = EmbeddedRuntime(missing={kit_file("gf180mcuD", 4)})
    launch, arguments = await opened(tmp_path, runtime, tool="klayout", path="chip.gds",
                                     pdk="gf180mcuD")
    assert arguments[1] == "chip.gds" and arguments[10:] == ["", KITS, "", ""]
    assert launch.pdk is None and launch.status == "running"
    assert "Opened without the layer names" in launch.error
    assert "GF180MCU" in launch.error and "install-pdk-nodes.sh gf180mcu" in launch.error


async def test_magic_of_a_node_with_its_own_tools_never_starts_a_download(tmp_path: Path) -> None:
    manager = EmbeddedToolManager(EmbeddedRuntime(missing={OWN_READY}), ProjectService())
    with pytest.raises(ProjectError, match="SG13CMOS5L needs the Magic of its own LibreLane.*not "
                                           "downloaded on this computer yet"):
        await manager.launch(ToolLaunchRequest(
            tool="magic", projectRoot=str(tmp_path), pdk="ihp-sg13cmos5l"))


@pytest.mark.parametrize("sections,node", [
    ({}, "sky130A"),  # the project names no node
    ({"asic": asic("gf180mcuD")}, "gf180mcuD"),
    ({"asic": asic("ihp-sg13g2")}, "ihp-sg13g2"),
    ({"asic": asic("sky130A"), "layout": {
        "engine": "magic", "source": "a.mag", "cell": "a", "pdk": "gf180mcuD",
        "reference": {"spice": "a.spice", "cell": "a"}}}, "gf180mcuD")])
async def test_magic_reads_the_node_from_the_project_when_the_request_names_none(
        tmp_path: Path, sections: dict, node: str) -> None:
    write_project(tmp_path, **sections)
    launch, arguments = await opened(tmp_path, tool="magic")
    assert launch.pdk == node and arguments[12] == kit_file(node, 1)


@pytest.mark.parametrize("node,title", [("asap7", "ASAP7"), ("my-own-process", "my-own-process")])
async def test_magic_does_not_open_an_unsupported_node_as_sky130(
        tmp_path: Path, node: str, title: str) -> None:
    write_project(tmp_path, asic=asic(node))
    runtime = EmbeddedRuntime()
    with pytest.raises(ProjectError, match=f"Magic cannot open a layout of {title}"):
        await EmbeddedToolManager(runtime, ProjectService()).launch(
            ToolLaunchRequest(tool="magic", projectRoot=str(tmp_path)))
    assert runtime.commands == []
    # KLayout needs no process kit.
    launch, arguments = await opened(tmp_path, tool="klayout")
    assert launch.pdk is None and arguments[10] == ""


@pytest.mark.parametrize("node", FILES)
async def test_a_blank_layout_of_a_project_without_settings_opens_in_its_own_technology(
        tmp_path: Path, node: str) -> None:
    write_project(tmp_path)
    (tmp_path / "cell.mag").write_text(
        f"magic\ntech {pdks.NODES[node].physical.magic_tech}\ntimestamp 0\n<< end >>\n",
        encoding="utf-8", newline="\r\n")
    launch, arguments = await opened(tmp_path, tool="magic", path="cell.mag")
    assert launch.pdk == node and arguments[12] == kit_file(node, 1)


async def test_a_layout_of_another_process_is_refused_and_both_are_named(tmp_path: Path) -> None:
    (tmp_path / "cell.mag").write_text("magic\ntech sky130A\n<< end >>\n", encoding="utf-8")
    (tmp_path / "old.mag").write_text("magic\ntech scmos\n<< end >>\n", encoding="utf-8")
    manager = EmbeddedToolManager(EmbeddedRuntime(), ProjectService())
    with pytest.raises(ProjectError, match="drawn for SkyWater SKY130.*project uses Global"):
        await manager.launch(ToolLaunchRequest(
            tool="magic", projectRoot=str(tmp_path), path="cell.mag", pdk="gf180mcuD"))
    with pytest.raises(ProjectError, match="Magic technology scmos"):
        await manager.launch(ToolLaunchRequest(
            tool="magic", projectRoot=str(tmp_path), path="old.mag"))


async def test_a_result_opens_with_the_node_it_was_built_for(tmp_path: Path) -> None:
    """The project was moved to GF180MCU after this SKY130 build."""
    write_project(tmp_path, asic=asic("gf180mcuD"))
    run = tmp_path / "run"
    run.mkdir()
    (run / "resolved.json").write_text('{"PDK": "sky130A"}', encoding="utf-8")
    (run / "chip.mag").write_text("magic\ntech sky130A\n<< end >>\n", encoding="utf-8")
    (run / "chip.gds").write_bytes(b"gds")
    for tool, path, index in (("magic", "run/chip.mag", 1), ("klayout", "run/chip.gds", 3)):
        launch, arguments = await opened(tmp_path, tool=tool, path=path, pdk="gf180mcuD")
        assert launch.pdk == "sky130A" and arguments[12] == kit_file("sky130A", index)


@pytest.mark.parametrize("tool,path,node", [
    ("klayout", "run/chip.gds", "asap7"), ("gtkwave", "run/wave.vcd", "sky130A")])
async def test_a_window_without_kit_files_names_no_kit(
        tmp_path: Path, tool: str, path: str, node: str) -> None:
    (tmp_path / "run").mkdir()
    (tmp_path / "run" / "resolved.json").write_text(json.dumps({"PDK": node}), encoding="utf-8")
    (tmp_path / path).write_bytes(b"x")
    launch, arguments = await opened(tmp_path, tool=tool, path=path)
    assert launch.pdk is None and arguments[10:] == ["", KITS, "", ""]


LIBRARIES = {  # node: cell library, timing file of the typical corner
    "sky130A": ("sky130_fd_sc_hd", "sky130_fd_sc_hd__tt_025C_1v80.lib"),
    "gf180mcuD": ("gf180mcu_fd_sc_mcu7t5v0", "gf180mcu_fd_sc_mcu7t5v0__tt_025C_5v00.lib"),
    "ihp-sg13g2": ("sg13g2_stdcell", "sg13g2_stdcell_typ_1p20V_25C.lib"),
    "ihp-sg13cmos5l": ("sg13cmos5l_stdcell", "sg13cmos5l_stdcell_typ_1p20V_25C.lib"),
}


@pytest.mark.parametrize("node", LIBRARIES)
async def test_gate_view_and_timing_path_read_the_cells_of_the_node(
        tmp_path: Path, node: str) -> None:
    scl, name = LIBRARIES[node]
    liberty = f"{FILES[node][0]}/{node}/libs.ref/{scl}/lib/{name}"
    (tmp_path / "top.nl.v").write_text("module top; endmodule\n", encoding="utf-8")
    (tmp_path / "top.odb").write_bytes(b"odb")
    gates = {"tool": "yosys", "path": "top.nl.v", "pdk": node, "scl": scl, "top": "top"}
    launch, arguments = await opened(tmp_path, **gates)
    assert arguments[6:8] == [scl, "top"]
    assert arguments[10:] == [node, FILES[node][0], liberty, ""]
    for focus in ({"focus": "_12_/D"}, {"focusNets": ["_3_"]}):
        launch, _ = await opened(tmp_path, tool="openroad", path="top.odb", pdk=node, scl=scl,
                                 **focus)
        generated = everything_generated(tmp_path, launch)
        assert f"read_liberty {{{liberty}}}" in generated
        assert node == "sky130A" or "sky130" not in generated.lower()
    manager = EmbeddedToolManager(EmbeddedRuntime(missing={liberty}), ProjectService())
    with pytest.raises(ProjectError, match="PDK is missing"):
        await manager.launch(ToolLaunchRequest(projectRoot=str(tmp_path), **gates))
    with pytest.raises(ProjectError, match=f"other_cells is not a cell library of .*{scl}"):
        await manager.launch(ToolLaunchRequest(
            projectRoot=str(tmp_path), **{**gates, "scl": "other_cells"}))


async def test_a_view_of_cells_without_a_node_says_what_to_set(tmp_path: Path) -> None:
    (tmp_path / "top.nl.v").write_text("module top; endmodule\n", encoding="utf-8")
    with pytest.raises(ProjectError, match="needs a process node and its cell library"):
        await EmbeddedToolManager(EmbeddedRuntime(), ProjectService()).launch(ToolLaunchRequest(
            tool="yosys", projectRoot=str(tmp_path), path="top.nl.v", scl="cells", top="top"))


async def test_a_technology_that_magic_could_not_load_is_reported(tmp_path: Path) -> None:
    runtime = EmbeddedRuntime()
    manager = EmbeddedToolManager(runtime, ProjectService())
    launch = await manager.launch(
        ToolLaunchRequest(tool="magic", projectRoot=str(tmp_path), pdk="gf180mcuD"))
    await asyncio.wait_for(runtime.started.wait(), timeout=1)
    probe = tmp_path / ".wafersmith" / "embedded" / f"{launch.id}.tcl"
    assert "puts $sb_handle [tech name]" in probe.read_text(encoding="utf-8")
    assert manager.get(launch.id).error is None  # Magic is still starting
    report = probe.with_suffix(".technology")
    report.write_text("gf180mcuD\n", encoding="utf-8")
    assert manager.get(launch.id).error is None
    report.write_text("minimum\n", encoding="utf-8")
    assert "loaded the technology minimum and not gf180mcuD" in manager.get(launch.id).error
    await manager.stop(launch.id)


async def test_magic_gives_the_keys_to_the_window_in_use(tmp_path: Path) -> None:
    tkinter = pytest.importorskip("tkinter")
    runtime = EmbeddedRuntime()
    manager = EmbeddedToolManager(runtime, ProjectService())
    launch = await manager.launch(
        ToolLaunchRequest(tool="magic", projectRoot=str(tmp_path), pdk="gf180mcuD"))
    await asyncio.wait_for(runtime.started.wait(), timeout=1)
    script = tmp_path / ".wafersmith" / "embedded" / f"{launch.id}.tcl"
    tcl = tkinter.Tcl()  # no window: what Magic's window system would do is only written down
    tcl.eval("""
        proc after args {}
        proc focus {force window} {lappend ::focused $window}
        proc bind {tag event script} {set ::bound($tag,$event) $script}
        # Magic's console is another interpreter; it joins what it is given into one command
        proc console_bind {tag event script} {set ::bound(console,$tag,$event) $script}
        proc console_wm {what window place} {lappend ::placed "$what $window $place"}
        interp create -safe console
        console alias bind console_bind
        console alias wm console_wm
        proc tkcon {main args} {if {$main eq "main"} {console eval [concat {*}$args]}}
        proc happens {what window} {set ::focused {}
            eval [string map [list %W $window] [string trimleft $::bound($what) +]]
            return $::focused}""")
    tcl.eval(script.read_text(encoding="utf-8"))
    drawing, field = ".layout1.pane.top.magic", ".params.edits.w_ent"
    for event in ("all,<Enter>", "all,<Button>"):
        assert tcl.eval(f"happens {event} {drawing}") == drawing
        assert tcl.eval(f"happens {event} {field}") == ""  # typing goes on where it was
    assert tcl.eval(f"happens Entry,<Button-1> {field}") == field
    assert tcl.eval("happens console,TkConsole,<Button-1> .text") == ".text"
    assert tcl.eval("lsort [array names ::bound]").count("<") == 4
    # The console stands under the drawing, over the whole width of the screen.
    assert runtime.commands[0][17:] == ["1600", "1000", "1600", "790"]
    assert tcl.eval("set ::placed") == "{geometry . =1600x210+0+790}"
    await manager.stop(launch.id)
    script.unlink()
    xschem = EmbeddedToolManager(EmbeddedRuntime(), ProjectService())
    launch = await xschem.launch(
        ToolLaunchRequest(tool="xschem", projectRoot=str(tmp_path), pdk="gf180mcuD"))
    assert "focus -force" not in script.with_name(f"{launch.id}.tcl").read_text(encoding="utf-8")
    await xschem.stop(launch.id)


@pytest.mark.parametrize("size", [{"width": 1000}, {"width": 4000}, {"height": 600},
                                  {"height": 2200}, {"width": "1200;rm"}])
def test_a_size_outside_the_limits_is_refused(size: dict) -> None:
    with pytest.raises(ValueError, match="width|height"):
        ToolLaunchRequest(tool="magic", projectRoot="/lab", **size)


@pytest.mark.parametrize(("tool", "size", "window"), [
    ("klayout", (1200, 700), ("1170", "640")), ("magic", (1200, 700), ("1200", "540")),
    ("magic", (3840, 2160), ("3840", "1900")), ("xschem", (1024, None), ("1570", "940"))])
async def test_a_tool_gets_a_screen_as_large_as_its_place(
        tmp_path: Path, tool: str, size: tuple[int, int | None], window: tuple[str, str]) -> None:
    runtime = EmbeddedRuntime()
    manager = EmbeddedToolManager(runtime, ProjectService())
    launch = await manager.launch(ToolLaunchRequest(
        tool=tool, projectRoot=str(tmp_path), pdk="gf180mcuD", width=size[0], height=size[1]))
    await asyncio.wait_for(runtime.started.wait(), timeout=1)
    await manager.stop(launch.id)
    screen = [str(value) for value in size] if size[1] else ["1600", "1000"]
    assert runtime.commands[0][17:] == [*screen, *window]
    if tool == "magic":
        start = tmp_path / ".wafersmith" / "embedded" / f"{launch.id}.tcl"
        assert f"x{size[1] - int(window[1])}+0+{window[1]}\n" in start.read_text(encoding="utf-8")


def test_the_session_script_takes_only_numbers_as_a_size() -> None:
    text = SESSION.read_text(encoding="utf-8")
    for fixed in ("1600x1000", "1570 940", "1570'", "940'"):
        assert fixed not in text
    lines = text.splitlines()
    first = next(index for index, line in enumerate(lines) if line.startswith("width="))
    last = next(index for index, line in enumerate(lines) if index > first and line == "done")
    script = "\n".join(lines[first:last + 1]) + (
        '\necho "$width $height $window_width $window_height"')
    for sizes, answer in ((["1200", "700", "1170", "640"], "1200 700 1170 640"),
                          ([], "1600 1000 1570 940"), (["1200;rm", "700"], ""),
                          (["12000", "700"], ""), (["-screen", "700"], "")):
        done = subprocess.run([git_bash(), "-c", script, "session", *[""] * 15, *sizes],
                              capture_output=True, text=True, timeout=60, check=False)
        assert (done.stdout.strip(), done.returncode) == (answer, 0 if answer else 2), sizes


async def test_klayout_opens_with_all_levels_and_without_its_question(tmp_path: Path) -> None:
    (tmp_path / "layout.gds").write_bytes(b"gds")
    for path in ("layout.gds", None):
        launch, arguments = await opened(tmp_path, tool="klayout", path=path)
        macro = (tmp_path / arguments[9]).read_text(encoding="utf-8")
        assert arguments[1] == (path or "") and arguments[9].endswith(f"{launch.id}.rb")
        assert 'set_config("full-hierarchy-new-cell", "true")' in macro and "max_hier" in macro
        # The file comes on the command line as before, with the layer names of the kit.
        assert "load_layout" not in macro and launch.logs == []


async def test_a_very_large_layout_opens_with_its_top_level(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    (tmp_path / "layout.gds").write_bytes(b"gds")
    monkeypatch.setattr("nanomuckd.tools.ALL_LEVELS_LIMIT", 2)
    launch, arguments = await opened(tmp_path, tool="klayout", path="layout.gds")
    assert arguments[1] == "layout.gds" and arguments[9] == ""
    assert "top level" in launch.logs[0]


@pytest.mark.parametrize(("focus", "probe", "words"), [
    ("1,2,3,4", "go.rb", "-e -rm go.rb"), ("", "start.rb", "-e -rm start.rb chip.gds"),
    ("", "", "-e chip.gds")])
def test_the_session_script_gives_klayout_the_file_unless_the_macro_opens_it(
        focus: str, probe: str, words: str) -> None:
    text = SESSION.read_text(encoding="utf-8")
    branch = text.partition("\n  klayout)\n")[2].partition("    ;;")[0]
    script = ('function klayout { echo "$*"; }\ntool_program=klayout; kit_file=; kit_layers=\n'
              f'input=chip.gds; focus="$1"; probe_script="$2"\n{branch}wait')
    done = subprocess.run([git_bash(), "-euc", script, "session", focus, probe],
                          capture_output=True, text=True, timeout=60, check=False)
    assert done.stdout.strip() == words, done.stderr


async def test_magic_writes_only_the_changed_parts(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A bare ``writeall force`` of Magic writes every part it has seen: those that were never read
    in full rounded, and those of the process kit too. The pretended Magic answers as 8.3.623 and
    8.3.660 do: ``cellname filepath`` only prints, ``cellname list filepath`` gives the place."""
    tkinter = pytest.importorskip("tkinter")
    runtime = EmbeddedRuntime()
    manager = EmbeddedToolManager(runtime, ProjectService())
    launch = await manager.launch(
        ToolLaunchRequest(tool="magic", projectRoot=str(tmp_path), pdk="gf180mcuD"))
    await asyncio.wait_for(runtime.started.wait(), timeout=1)
    script = tmp_path / ".wafersmith" / "embedded" / f"{launch.id}.tcl"
    await manager.stop(launch.id)
    kit = tmp_path / "kit"
    monkeypatch.setenv("PDK_ROOT", str(kit))
    pretended = """
        proc after args {}
        rename puts tcl_puts
        proc puts args {lappend ::said [lindex $args end]}
        proc does command {
            set ::written {}; set ::said {}
            uplevel #0 $command
            return [list $::written $::said]}
        namespace eval magic {
            namespace export *
            proc writeall args {
                # Magic looks a command up under the word that it was called by
                set word [string map {magic:: {}} [string trimleft [lindex [info level 0] 0] :]]
                if {$word ne "writeall"} {error "Unknown command: $word"}
                lappend ::written $args}
            proc save args {
                if {[lindex [info level 0] 0] ni {save magic::save}} {error "Unknown command"}
                lappend ::written "save $args"}
            proc cellname args {
                lassign $args what about name
                if {$what ne "list"} {tcl_puts $args; return}
                if {$about eq "modified"} {return $::modified}
                if {$about eq "window"} {return $::window}
                if {[info exists ::place($name)]} {return $::place($name)}
                return default}
        }
        namespace import magic::*"""
    tcl = tkinter.Tcl()
    tcl.eval(pretended)
    tcl.eval(script.read_text(encoding="utf-8"))
    place = kit / "gf180mcuD" / "libs.ref" / "gf180mcu_fd_pr" / "mag" / "pnp_10p00x10p00"
    tcl.setvar("place(pnp_10p00x10p00)", place.as_posix())
    tcl.setvar("place(other)", "/another/kit/sky130A/libs.ref/sky130_fd_pr/mag/other")
    tcl.setvar("place(vref)", "vref")
    tcl.setvar("place(bias)", "layout/../cells/bias.mag")
    tcl.setvar("place(lost)", "")
    left_out = "pnp_10p00x10p00 belongs to the process kit, so it is not written."

    tcl.setvar("modified", "vref pnp_10p00x10p00 nfet_03v3_HUPY7N bias")
    for typed, how in (("writeall force", "force"), ("magic::writeall force", "force"),
                       ("writeall f", "f"), ("writeall modified", "modified"),
                       ("writeall force {*}[cellname list modified]", "force")):
        written, said = tcl.splitlist(tcl.eval(f"does {{{typed}}}"))
        assert tcl.splitlist(written) == (
            f"{how} vref", f"{how} nfet_03v3_HUPY7N", f"{how} bias"), typed
        assert tcl.splitlist(said) == (left_out,)
    # The kit of another node, and a part of which Magic does not say where it belongs.
    tcl.setvar("modified", "other lost")
    written, said = tcl.splitlist(tcl.eval("does {writeall force}"))
    assert written == "" and tcl.splitlist(said) == (
        left_out.replace("pnp_10p00x10p00", "other"),
        "NanoMuck could not find out where lost belongs, so it is not written. Choose "
        "File > Save to decide about it.")
    # With no name behind it this is the bare command once more, so it must not reach Magic.
    tcl.setvar("modified", "")
    for typed in ("writeall force", "writeall force {*}[cellname list modified]"):
        assert tcl.splitlist(tcl.eval(f"does {{{typed}}}")) == (
            "", "{Nothing was changed, so nothing was written.}")
    tcl.setvar("modified", "pnp_10p00x10p00")
    assert tcl.splitlist(tcl.eval("does {writeall force}")) == ("", f"{{{left_out}}}")
    assert tcl.splitlist(tcl.eval("does {writeall force vref}")) == ("{force vref}", "")
    # Without a word (File > Save) Magic asks about every part, and "save" writes the one that is
    # open. Both wait while a part of the kit is changed or open.
    waits = (left_out, 'Type "writeall force" to write your own changed parts.')
    for modified, window, typed, passed in (
            ("vref pnp_10p00x10p00", "vref", "writeall", ""),
            ("vref lost", "pnp_10p00x10p00", "writeall", "{}"),
            ("vref pnp_10p00x10p00", "vref", "save", ""),
            ("", "pnp_10p00x10p00", "magic::save", ""),
            ("vref", "vref", "save", "{save }"),
            # Under a name it is a copy in the folder of the project.
            ("pnp_10p00x10p00", "pnp_10p00x10p00", "save my_pnp", "{save my_pnp}")):
        tcl.setvar("modified", modified)
        tcl.setvar("window", window)
        written, said = tcl.splitlist(tcl.eval(f"does {{{typed}}}"))
        assert (written, tcl.splitlist(said)) == (passed, () if passed else waits), typed
    written, said = tcl.splitlist(tcl.eval(f"does {{save {place.as_posix()}}}"))
    assert written == "" and "lies in the process kit" in said
    # With a window there is a box, too: its button writes the own parts, and it holds up nobody.
    tcl.eval("proc winfo args {}; foreach w {wm label pack raise toplevel} {proc $w args {}}\n"
             "proc destroy name {lappend ::closed $name}\n"
             "proc button {name args} {set ::press($name) [dict get $args -command]}")
    tcl.setvar("modified", "vref pnp_10p00x10p00")
    written, said = tcl.splitlist(tcl.eval("does writeall"))
    assert written == "" and tcl.splitlist(said) == waits
    tcl.setvar("closed", "")
    written, said = tcl.splitlist(tcl.eval("does {eval $::press(.sb_kit.own)}"))
    assert tcl.splitlist(written) == ("force vref",) and tcl.getvar("closed") == (".sb_kit",)
    tcl.setvar("modified", "vref")
    tcl.eval("unset ::env(PDK_ROOT)")
    written, said = tcl.splitlist(tcl.eval("does {writeall force}"))
    assert written == "" and "File > Save" in said

    # Magic opens all the same when the command cannot be replaced, and says how to save.
    other = tkinter.Tcl()
    other.eval(pretended + "\nrename writeall {}\nrename magic::writeall {}\nset ::said {}")
    other.eval(script.read_text(encoding="utf-8"))
    assert "Save with File > Save" in other.eval("set ::said")

    xschem = EmbeddedToolManager(EmbeddedRuntime(), ProjectService())
    launch = await xschem.launch(
        ToolLaunchRequest(tool="xschem", projectRoot=str(tmp_path), pdk="gf180mcuD"))
    assert "writeall" not in script.with_name(f"{launch.id}.tcl").read_text(encoding="utf-8")
    await xschem.stop(launch.id)


@pytest.mark.parametrize("node", FILES)
async def test_the_launch_route_uses_the_same_files(tmp_path: Path, node: str) -> None:
    write_project(tmp_path, asic=asic(node))
    runtime = EmbeddedRuntime()
    runtime.started.set()
    manager = InteractiveToolManager(runtime, ProjectService())
    launch = await manager.launch(ToolLaunchRequest(tool="magic", projectRoot=str(tmp_path)))
    await manager.cancel(launch.id)
    assert launch.command[-6:] == ["env", f"PDK_ROOT={FILES[node][0]}", f"PDK={node}", "magic",
                                   "-rcfile", kit_file(node, 1)]
    assert (launch.command[0] == "env") == (node != "ihp-sg13cmos5l")
    launch = await manager.launch(
        ToolLaunchRequest(tool="klayout", projectRoot=str(tmp_path), pdk=node))
    await manager.cancel(launch.id)
    assert launch.command[-5:] == ["klayout", "-nn", kit_file(node, 3), "-l", kit_file(node, 4)]
    write_project(tmp_path, asic=asic("asap7"))
    with pytest.raises(ProjectError, match="Magic cannot open a layout of ASAP7"):
        await manager.launch(ToolLaunchRequest(tool="magic", projectRoot=str(tmp_path)))


def test_the_session_script_chooses_no_process_kit() -> None:
    script = SESSION.read_text(encoding="utf-8")
    for path in ("libs.tech/magic", "libs.tech/xschem", "klayout/tech", "libs.ref", "magicrc",
                 "/opt/siliconbench"):
        assert path not in script
    # KLayout's extra start-up macros, only for a project that names SKY130 itself
    assert script.count("sky130A") == 1 and 'if [[ "$selected_pdk" == "sky130A" ]]' in script


MAG = "magic\ntech gf180mcuD\ntimestamp 0\n"


@pytest.mark.parametrize(("drawing", "lines", "folder"), [
    ("layout/top.mag", "use near near_0\n", "layout"),
    ("layout/top.mag", "use old old_0\n", "layout"),
    ("layout/top.mag", "use old old_0 ..\n", "layout"),
    ("layout/top.mag", "use cell cell_0 $PDKPATH/libs.ref/x/mag\n", "layout"),
    # These lines were written from the main folder. Magic finds the parts only from there.
    ("layout/top.mag", "use near near_0 layout\n", ""),
    ("top.mag", "use old old_0\n", "")])
def test_magic_runs_beside_the_drawing_when_it_finds_every_part_from_there(
        tmp_path: Path, drawing: str, lines: str, folder: str) -> None:
    (tmp_path / "layout").mkdir()
    for part in ("old.mag", "layout/near.mag"):
        (tmp_path / part).write_text(MAG + "<< end >>\n", encoding="utf-8")
    (tmp_path / drawing).write_text(MAG + lines + "<< end >>\n", encoding="utf-8")
    assert magic_parts.start_folder(tmp_path, drawing) == folder


async def test_both_windows_start_magic_beside_the_drawing(tmp_path: Path) -> None:
    write_project(tmp_path, asic=asic("gf180mcuD"))
    drawing = tmp_path / "layout" / "a" / "top.mag"
    drawing.parent.mkdir(parents=True)
    drawing.write_text(MAG + "<< end >>\n", encoding="utf-8")
    kit = kit_file("gf180mcuD", 1)
    runtime = EmbeddedRuntime()
    manager = EmbeddedToolManager(runtime, ProjectService())
    launch = await manager.launch(ToolLaunchRequest(
        tool="magic", projectRoot=str(tmp_path), path="layout/a/top.mag"))
    await asyncio.wait_for(runtime.started.wait(), timeout=1)
    await manager.stop(launch.id)
    folder, begin = runtime.commands[0][-2:]
    assert folder == "layout/a" and launch.path == "layout/a/top.mag"
    assert (tmp_path / begin).read_text(encoding="utf-8") == (
        f"source {{{kit}}}\naddpath {{../..}}\n")

    ran: list[tuple[list[str], Path]] = []

    class Runtime(EmbeddedRuntime):
        async def run(self, command: list[str], cwd: Path, *rest: object) -> ProcessResult:
            ran.append((command, cwd))
            return ProcessResult(returncode=0)

    outside = InteractiveToolManager(Runtime(), ProjectService())
    launch = await outside.launch(ToolLaunchRequest(
        tool="magic", projectRoot=str(tmp_path), path="layout/a/top.mag"))
    await outside._tasks[launch.id]
    command, cwd = ran[-1]
    assert cwd == tmp_path / "layout" / "a" and command[-1] == "top.mag"
    assert (cwd / command[-2]).read_text(encoding="utf-8").startswith(f"source {{{kit}}}\n")
