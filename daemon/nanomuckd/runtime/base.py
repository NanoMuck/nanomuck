from __future__ import annotations

import asyncio
import os
import shlex
import subprocess
from abc import ABC, abstractmethod
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from nanomuckd.models import RuntimeStatus


def background_process_kwargs() -> dict[str, int]:
    """Keep background tools attached to the IDE instead of flashing consoles."""
    if os.name != "nt":
        return {}
    return {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)}


# The read-only checks (a version probe when a panel opens, the LibreLane catalogue, the chip
# planner's reading of the core's ports) can be told not to start a download or a build and to give
# up after a time limit. Opt-in: NANOMUCK_NIX_OFFLINE_READS=1. These settings have not been
# checked on a real managed runtime, where they could report the tools of a healthy installation as
# missing, so without the opt-in the checks run Nix and are timed as in 0.5.0-beta.1. What keeps a
# project's own code from running in them does not depend on this setting.
NIX_OFFLINE_READS_VARIABLE = "NANOMUCK_NIX_OFFLINE_READS"
# The managed runtime's tools are wrappers around `nix develop`; these settings make Nix fail
# instead. Explicit runtime setup (runtime/windows/provision-eda.sh) runs Nix without them.
READ_ONLY_NIX_SETTINGS = ("substitute = false", "max-jobs = 0", "tarball-ttl = 4294967295",
                          "connect-timeout = 1", "download-attempts = 1")
PROBE_TIME_LIMIT = 120.0
# The version question of the tools that do not take a plain "--version".
VERSION_ARGS = {
    "iverilog": ["-V"],
    "vvp": ["-V"],
    "yosys": ["-V"],
    "sta": ["-version"],
    "openroad": ["-version"],
    "netgen": ["-batch", "quit"],
    "klayout": ["-v"],
}


def version_command(executable: str) -> list[str]:
    return [executable, *VERSION_ARGS.get(executable, ["--version"])]


def wrapper_version_command(executable: str) -> list[str]:
    """The version question 0.5.0-beta.1 asked. The managed runtime's wrappers turn "--version"
    into what the tool behind them wants."""
    if executable == "netgen":
        return [executable, "-batch", "quit"]
    if executable in {"iverilog", "vvp"}:
        return [executable, "-V"]
    if executable == "sta":
        return [executable, "-version"]
    return [executable, "--version"]


def nix_offline_reads() -> bool:
    """Whether the opt-in for the read-only checks is on (exactly "1"), read at each check."""
    return os.environ.get(NIX_OFFLINE_READS_VARIABLE) == "1"


def read_only_probe(command: list[str], limit: float = PROBE_TIME_LIMIT) -> list[str]:
    """``command`` as a read-only check runs it in the runtime.

    Unchanged unless the offline reads are on: then Nix may not download or build, and a time limit
    also stops the process on the Linux side."""
    if not nix_offline_reads():
        return command
    settings = " ".join(shlex.quote(line) for line in READ_ONLY_NIX_SETTINGS)
    script = (f'export NIX_CONFIG="$(printf \'%s\\n\' "${{NIX_CONFIG:-}}" {settings})"; '
              f'exec timeout -k 5 {int(limit)} "$@"')
    return ["bash", "-c", script, "nanomuck-probe", *command]


def version_line(output: str) -> str | None:
    """The first line of a version answer that is not a banner rule or a Nix notice."""
    for raw_line in output.splitlines():
        line = raw_line.strip()
        if not line or not line.strip("*"):
            continue
        if line.startswith(("warning:", "waiting for ")):
            continue
        return line.strip("* ")
    return None


@dataclass(frozen=True)
class ToolAnswer:
    """What is known about one tool. "missing" only when the Linux side itself says that the
    program is not there; every other failure is "no_answer": a busy PC looks the same."""

    state: Literal["ready", "off", "missing", "other_version", "no_answer"]
    version: str | None = None
    asked: str | None = None  # the version the project asks for, when another one is there


class Runtime(ABC):
    """Architecture boundary for a future managed EDA runtime."""

    @abstractmethod
    def status(self) -> RuntimeStatus:
        """Return availability without invoking any EDA tool."""

    def known_status(self) -> RuntimeStatus:
        """The last known ``status``, at once: only to show it. What starts a run asks ``status``,
        which waits for an answer."""
        return self.status()

    def on_change(self, changed: Callable[[], None]) -> None:
        """``changed`` is called, in any thread, when ``known_status`` has become another one."""
        del changed   # a runtime that is asked anew each time has nothing to tell

    @abstractmethod
    async def tool_version(self, executable: str) -> str | None:
        """Return a version string when an executable is available."""

    async def tool_is_there(self, executable: str) -> bool | None:
        """Whether the program can be found, without starting it. None: could not be asked."""
        return False

    async def tool_answer(self, executable: str) -> ToolAnswer:
        """``tool_version`` with the reason when there is none."""
        try:
            version = await self.tool_version(executable)
            if version is not None:
                return ToolAnswer("ready", version)
            there = await self.tool_is_there(executable)
        except (OSError, RuntimeUnavailable):  # also a time limit that passed
            return ToolAnswer("no_answer")
        return ToolAnswer("missing" if there is False else "no_answer")

    @abstractmethod
    async def run(
        self,
        command: list[str],
        cwd: Path,
        on_output: Callable[[str], Awaitable[None]],
        cancel: asyncio.Event,
    ) -> ProcessResult:
        """Execute one transparent command and stream combined output."""

    async def run_read_only(
        self,
        command: list[str],
        cwd: Path,
        on_output: Callable[[str], Awaitable[None]],
        cancel: asyncio.Event,
        limit: float = PROBE_TIME_LIMIT,
    ) -> ProcessResult:
        """``run`` for a view that only reads. With the offline reads on, Nix may not download or
        build and the command stops after ``limit`` seconds (exit code 124); without them it runs
        unchanged, with no time limit."""
        return await self.run(read_only_probe(command, limit), cwd, on_output, cancel)

    def default_pdk_root(self) -> str:
        configured = os.environ.get("NANOMUCK_PDK_ROOT") or os.environ.get("PDK_ROOT")
        return configured or str(Path.home() / ".ciel")

    async def own_version(self, executable: str) -> str | None:
        """The version of the tool that is installed here, whatever a project asks for."""
        return await self.tool_version(executable)

    def project_wish(self, executable: str) -> str | None:
        """What the project asks for: a version of the tool, "own program" or "off".
        None: the choice is left to NanoMuck."""
        return None

    def project_program(self, executable: str) -> str:
        """What is started for the tool: its name, or the program that the project names."""
        return executable

    async def path_is_file(self, path: str) -> bool:
        return Path(path).expanduser().is_file()

    async def path_is_dir(self, path: str) -> bool:
        return Path(path).expanduser().is_dir()

    async def look(self, files: list[str], folders: list[str],
                   texts: list[str]) -> tuple[set[str], dict[str, str]]:
        """Many small questions at once: which files and folders there are, and what short texts
        say. A text that cannot be read is left out."""
        there = {path for path in files if await self.path_is_file(path)}
        there |= {path for path in folders if await self.path_is_dir(path)}
        read = {path: await self.read_text(path) for path in texts}
        return there, {path: text for path, text in read.items() if text is not None}

    async def spawn(self, command: list[str], cwd: Path) -> asyncio.subprocess.Process:
        """Start a long-lived interactive process with stdin/stdout pipes (terminals)."""
        return await asyncio.create_subprocess_exec(
            *command,
            cwd=cwd,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
            **background_process_kwargs(),
        )

    async def read_text(self, path: str, limit: int = 65536) -> str | None:
        """Read a small runtime-side text file (e.g. PDK metadata); None if unreadable."""
        try:
            with Path(path).expanduser().open(encoding="utf-8", errors="replace") as handle:
                return handle.read(limit)
        except OSError:
            return None


@dataclass(frozen=True)
class ProcessResult:
    returncode: int
    cancelled: bool = False


class RuntimeUnavailable(RuntimeError):
    pass
