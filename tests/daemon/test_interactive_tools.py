from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from pathlib import Path

import pytest
from nanomuckd.models import RuntimeStatus, ToolLaunchRequest
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime import ProcessResult, Runtime
from nanomuckd.tools import InteractiveToolManager


class GuiRuntime(Runtime):
    def __init__(self) -> None:
        self.commands: list[list[str]] = []

    def status(self) -> RuntimeStatus:
        return RuntimeStatus(type="linux", status="available", detail="GUI ready")

    async def tool_version(self, executable: str) -> str | None:
        return f"{executable} test"

    async def run(
        self,
        command: list[str],
        cwd: Path,
        on_output: Callable[[str], Awaitable[None]],
        cancel: asyncio.Event,
    ) -> ProcessResult:
        self.commands.append(command)
        await on_output("GUI started")
        return ProcessResult(returncode=0)


async def test_xschem_and_openroad_launch_use_safe_relative_inputs(tmp_path: Path) -> None:
    (tmp_path / "analog").mkdir()
    (tmp_path / "analog" / "amp.sch").write_text("v {}\n", encoding="utf-8")
    runtime = GuiRuntime()
    manager = InteractiveToolManager(runtime, ProjectService())

    launch = await manager.launch(
        ToolLaunchRequest(tool="xschem", projectRoot=str(tmp_path), path="analog/amp.sch")
    )
    await asyncio.sleep(0)
    finished = manager.get(launch.id)
    assert finished is not None
    assert finished.status == "exited"
    assert runtime.commands == [["xschem", "analog/amp.sch"]]

    assert manager._command("openroad", "runs/final.odb") == [  # noqa: SLF001
        "openroad",
        "-gui",
        "-db",
        "runs/final.odb",
    ]

    with pytest.raises(ProjectError, match="project-relative"):
        await manager.launch(
            ToolLaunchRequest(tool="xschem", projectRoot=str(tmp_path), path="../outside.sch")
        )

    with pytest.raises(ProjectError, match="cannot open"):
        await manager.launch(
            ToolLaunchRequest(tool="openroad", projectRoot=str(tmp_path), path="analog/amp.sch")
        )
