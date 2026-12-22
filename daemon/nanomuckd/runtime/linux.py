from __future__ import annotations

import asyncio
import shutil
from collections.abc import Awaitable, Callable
from pathlib import Path

from nanomuckd.models import RuntimeStatus
from nanomuckd.runtime.base import (
    PROBE_TIME_LIMIT,
    ProcessResult,
    Runtime,
    nix_offline_reads,
    read_only_probe,
    version_command,
    version_line,
    wrapper_version_command,
)
from nanomuckd.runtime.output import OutputLines, output_chunks


class LinuxRuntime(Runtime):
    def status(self) -> RuntimeStatus:
        tools = [tool for tool in ("verilator", "librelane") if shutil.which(tool)]
        return RuntimeStatus(
            type="linux",
            status="available" if tools else "not_configured",
            detail=(
                f"Linux runtime is ready; detected: {', '.join(tools)}."
                if tools
                else "Linux runtime found, but no supported EDA tools were detected."
            ),
        )

    async def tool_is_there(self, executable: str) -> bool | None:
        return shutil.which(executable) is not None

    async def tool_version(self, executable: str) -> str | None:
        if shutil.which(executable) is None:
            return None
        offline = nix_offline_reads()
        # With the offline reads a tool that rejects its question reads as missing, and no managed
        # wrapper is here to translate "--version": ask each tool its own.
        command = (read_only_probe(version_command(executable)) if offline
                   else wrapper_version_command(executable))
        process = await asyncio.create_subprocess_exec(
            *command,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
        if not offline:  # as in 0.5.0-beta.1: the first line of whatever the tool answers
            output, _ = await process.communicate()
            lines = output.decode(errors="replace").strip().splitlines()
            return lines[0] if lines else None
        try:
            output, _ = await asyncio.wait_for(process.communicate(), PROBE_TIME_LIMIT + 15)
        except TimeoutError:
            process.kill()
            return None
        if process.returncode != 0:
            return None
        return version_line(output.decode(errors="replace"))

    async def run(
        self,
        command: list[str],
        cwd: Path,
        on_output: Callable[[str], Awaitable[None]],
        cancel: asyncio.Event,
    ) -> ProcessResult:
        process = await asyncio.create_subprocess_exec(
            *command,
            cwd=cwd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
        output = OutputLines()
        async for data in output_chunks(process, cancel):
            for message in output.feed(data):
                await on_output(message.decode(errors="replace").rstrip())
        if cancel.is_set():
            if process.returncode is None:
                process.terminate()
            await process.wait()
            return ProcessResult(returncode=process.returncode or -1, cancelled=True)
        for message in output.finish():
            await on_output(message.decode(errors="replace").rstrip())
        return ProcessResult(returncode=await process.wait())
