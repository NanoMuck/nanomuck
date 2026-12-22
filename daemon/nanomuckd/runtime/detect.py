from __future__ import annotations

import asyncio
import platform
from collections.abc import Awaitable, Callable
from pathlib import Path

from nanomuckd.models import RuntimeStatus
from nanomuckd.runtime.base import ProcessResult, Runtime, RuntimeUnavailable
from nanomuckd.runtime.linux import LinuxRuntime
from nanomuckd.runtime.wsl import WslRuntime


class UnsupportedRuntime(Runtime):
    def status(self) -> RuntimeStatus:
        return RuntimeStatus(
            type="unsupported",
            status="unsupported",
            detail="This host has no Phase 0 runtime implementation.",
        )

    async def tool_version(self, executable: str) -> str | None:
        return None

    async def run(
        self,
        command: list[str],
        cwd: Path,
        on_output: Callable[[str], Awaitable[None]],
        cancel: asyncio.Event,
    ) -> ProcessResult:
        raise RuntimeUnavailable("No execution runtime is available on this host")


def detect_runtime() -> Runtime:
    system = platform.system().lower()
    if system == "linux":
        return LinuxRuntime()
    if system == "windows":
        return WslRuntime()
    return UnsupportedRuntime()
