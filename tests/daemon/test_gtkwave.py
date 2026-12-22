import asyncio
import os

import pytest
from nanomuckd.models import ToolLaunchRequest
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.tools import EmbeddedToolManager, InteractiveToolManager
from test_embedded_tools import EmbeddedRuntime


@pytest.mark.parametrize("suffix", ["vcd", "fst"])
async def test_gtkwave_embedded_input_without_pdk_and_stop(tmp_path, suffix):
    (tmp_path / f"trace.{suffix}").write_text("test trace")
    runtime = EmbeddedRuntime(missing={"/opt/siliconbench/pdks/sky130A/libs.tech/xschem/xschemrc"})
    manager = EmbeddedToolManager(runtime, ProjectService())
    launch = await manager.launch(
        ToolLaunchRequest(tool="gtkwave", projectRoot=str(tmp_path), path=f"trace.{suffix}")
    )
    await asyncio.wait_for(runtime.started.wait(), 1)
    assert manager.get(launch.id).status == "running"
    assert manager.get(launch.id).viewerUrl
    assert runtime.commands[0][2:4] == ["gtkwave", f"trace.{suffix}"]
    assert launch.pdk is None
    await manager.stop(launch.id)
    assert manager.get(launch.id).status == "cancelled"


@pytest.mark.parametrize(
    "path,message",
    [
        (None, "Select an existing"),
        ("missing.vcd", "does not exist|cannot open"),
        ("trace.txt", "cannot open"),
        ("../outside.vcd", "project"),
    ],
)
async def test_gtkwave_rejects_invalid_files(tmp_path, path, message):
    (tmp_path / "trace.txt").write_text("not a waveform")
    for manager in [
        InteractiveToolManager(EmbeddedRuntime(), ProjectService()),
        EmbeddedToolManager(EmbeddedRuntime(), ProjectService()),
    ]:
        with pytest.raises(ProjectError, match=message):
            await manager.launch(
                ToolLaunchRequest(tool="gtkwave", projectRoot=str(tmp_path), path=path)
            )


async def test_gtkwave_rejects_unsupported_focus_and_missing_tool(tmp_path):
    (tmp_path / "trace.vcd").write_text("trace")
    manager = EmbeddedToolManager(EmbeddedRuntime(), ProjectService())
    with pytest.raises(ProjectError, match="cross-probing"):
        await manager.launch(
            ToolLaunchRequest(
                tool="gtkwave", projectRoot=str(tmp_path), path="trace.vcd", focus="clk"
            )
        )

    class MissingGtk(EmbeddedRuntime):
        async def tool_version(self, executable):
            return None

    manager = EmbeddedToolManager(MissingGtk(), ProjectService())
    with pytest.raises(ProjectError, match="not installed"):
        await manager.launch(
            ToolLaunchRequest(tool="gtkwave", projectRoot=str(tmp_path), path="trace.vcd")
        )


def test_gtkwave_interactive_command_preserves_filename_as_one_argument():
    assert InteractiveToolManager._command("gtkwave", "--script=x.vcd") == [
        "gtkwave",
        "./--script=x.vcd",
    ]
    assert InteractiveToolManager._command("gtkwave", "folder/trace with spaces.vcd") == [
        "gtkwave",
        "folder/trace with spaces.vcd",
    ]
    with pytest.raises(ProjectError):
        InteractiveToolManager._command("unrecognized", "file")


@pytest.mark.skipif(
    os.name != "nt" or os.environ.get("SB_TEST_GTKWAVE_WSL") != "1",
    reason="Opt-in native managed-WSL viewer smoke",
)
@pytest.mark.parametrize("filename", ["trace.vcd", "--script=x.vcd"])
async def test_real_gtkwave_viewer_launch_and_cleanup(tmp_path, filename):
    from nanomuckd.runtime.wsl import WslRuntime

    (tmp_path / filename).write_text(
        "$timescale 1ns $end\n$scope module top $end\n$var wire 1 ! clk $end\n"
        "$upscope $end\n$enddefinitions $end\n#0\n0!\n#10\n1!\n#20\n0!\n"
    )
    manager = EmbeddedToolManager(WslRuntime(), ProjectService())
    launch = None
    try:
        launch = await manager.launch(
            ToolLaunchRequest(tool="gtkwave", projectRoot=str(tmp_path), path=filename)
        )
        for _ in range(120):
            state = manager.get(launch.id)
            if state.status != "starting":
                break
            await asyncio.sleep(0.25)
        assert state.status == "running", state.model_dump(exclude={"viewerUrl"})
        assert state.viewerUrl and "/vnc.html?" in state.viewerUrl
    finally:
        if launch:
            await manager.stop(launch.id)
            assert manager.get(launch.id).status == "cancelled"
