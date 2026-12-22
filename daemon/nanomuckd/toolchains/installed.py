"""What the managed runtime has installed, read through the daemon's ``Runtime`` abstraction.

Read-only probes: ``tool_version`` for each tool, ``/etc/os-release`` for the base, ``git
rev-parse`` of the LibreLane checkout the Nix wrappers run, and the ``SOURCES`` file of each PDK.
Whatever cannot be read stays ``None``: nothing is inferred or guessed, and a value that is not
known never counts as a match (see ``resolve.py``).

The paths below are the runtime layout written by ``runtime/windows/provision-eda.sh``
(layout generation 1, see ``docs/TOOLCHAIN_PINNING.md``).
"""

from __future__ import annotations

import asyncio
import re
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from nanomuckd.pdks import pdk_root
from nanomuckd.toolchains.versions import normalize_version

PROBE_TIMEOUT = 90.0
COMMAND_TIMEOUT = 30.0
LIBRELANE_CHECKOUT = "/opt/siliconbench/sources/librelane"
RUNTIME_DOCTOR = "/usr/local/bin/siliconbench-toolchain-doctor"
LAYOUT_GENERATION = 1
PLATFORMS = {"wsl": "wsl2", "linux": "linux"}
_COMMIT = re.compile(r"^[0-9a-f]{40}$")


@dataclass
class InstalledTool:
    """One tool as the runtime reports it; ``version`` is None when it did not answer."""

    version: str | None
    reported_revision: str | None = None
    raw: str = ""
    via: str = "version-output"  # or "checkout": the revision came from the provisioning checkout
    dirty: bool | None = False  # the checkout has local modifications (None: git could not say)
    external: bool = False  # the project binds its own executable (unverified)

    def as_dict(self) -> dict[str, Any]:
        return {"version": self.version, "reportedRevision": self.reported_revision,
                "raw": self.raw, "via": self.via, "dirty": self.dirty, "external": self.external}


@dataclass
class InstalledToolchain:
    available: bool
    reason: str | None = None
    platform: str | None = None
    base: str | None = None
    generation: int | None = None
    tools: dict[str, InstalledTool] = field(default_factory=dict)
    pdks: dict[str, list[str]] = field(default_factory=dict)
    detected_at: str = ""

    def as_dict(self) -> dict[str, Any]:
        return {"available": self.available, "reason": self.reason, "platform": self.platform,
                "base": self.base, "generation": self.generation,
                "tools": {key: tool.as_dict() for key, tool in sorted(self.tools.items())},
                "pdks": {key: list(value) for key, value in sorted(self.pdks.items())},
                "detectedAt": self.detected_at}


def parse_os_release(text: str | None) -> str | None:
    """``Ubuntu-24.04`` from /etc/os-release (the form WSL names the distribution)."""
    if not text:
        return None
    values: dict[str, str] = {}
    for line in text.splitlines():
        key, separator, value = line.partition("=")
        if separator:
            values[key.strip()] = value.strip().strip('"')
    name, version = values.get("NAME"), values.get("VERSION_ID")
    if not name or not version:
        return None
    return re.sub(r"\s+", "-", f"{name}-{version}")


def parse_pdk_sources(text: str | None) -> list[str]:
    """The open_pdks commits in a PDK's SOURCES file (``open_pdks <sha>``)."""
    commits = []
    for line in (text or "").splitlines():
        parts = line.split()
        if len(parts) >= 2 and _COMMIT.match(parts[1]) and parts[1] not in commits:
            commits.append(parts[1])
    return commits


async def capture(runtime: Any, command: list[str], cwd: Path,
                  timeout: float = COMMAND_TIMEOUT) -> tuple[int, list[str]] | None:
    """Run one read-only command in the runtime; None when it could not run at all."""
    lines: list[str] = []

    async def on_output(line: str) -> None:
        lines.append(line)

    try:
        result = await asyncio.wait_for(
            runtime.run(command, cwd, on_output, asyncio.Event()), timeout)
    except Exception:  # noqa: BLE001 - an unreadable value stays unknown, whatever the cause
        return None
    return result.returncode, lines


async def _probe_tool(runtime: Any, tool_id: str) -> str | None:
    try:
        return await asyncio.wait_for(runtime.tool_version(tool_id), PROBE_TIMEOUT)
    except Exception:  # noqa: BLE001 - a tool that does not answer is simply not installed
        return None


async def read_checkout(runtime: Any, cwd: Path) -> tuple[str | None, bool | None]:
    """(commit, has local modifications) of the LibreLane checkout the wrappers run. The second
    value is None when git could not say."""
    safe = ["git", "-c", f"safe.directory={LIBRELANE_CHECKOUT}", "-C", LIBRELANE_CHECKOUT]
    head = await capture(runtime, [*safe, "rev-parse", "HEAD"], cwd)
    commit = head[1][0].strip() if head and head[0] == 0 and head[1] else None
    if not commit or not _COMMIT.match(commit):
        return None, None
    status = await capture(runtime, [*safe, "status", "--porcelain", "--untracked-files=no"], cwd)
    if status is None or status[0] != 0:
        return commit, None
    return commit, any(line.strip() for line in status[1])


async def detect_installed(runtime: Any, tool_ids: set[str] | list[str],
                           pdk_names: set[str] | list[str], *, cwd: Path,
                           external: set[str] | None = None) -> InstalledToolchain:
    """Probe the runtime. Never raises; an unavailable runtime is reported, not guessed about."""
    moment = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    status = runtime.status()
    platform = PLATFORMS.get(status.type)
    if status.status != "available" or platform is None:
        return InstalledToolchain(False, status.detail, platform, detected_at=moment)
    wanted = sorted(set(tool_ids))
    answers = await asyncio.gather(*(_probe_tool(runtime, tool) for tool in wanted))
    tools: dict[str, InstalledTool] = {}
    for tool_id, raw in zip(wanted, answers, strict=True):
        observed = normalize_version(tool_id, raw)
        tools[tool_id] = InstalledTool(
            observed.version if observed else None,
            observed.reported_revision if observed else None,
            observed.raw if observed else "", external=tool_id in (external or set()))
    base = parse_os_release(await read_runtime_text(runtime, "/etc/os-release", 4096))
    generation = None
    if (await runtime_is_file(runtime, RUNTIME_DOCTOR)
            and await runtime_is_file(runtime, f"{LIBRELANE_CHECKOUT}/flake.lock")):
        generation = LAYOUT_GENERATION
    if "librelane" in tools and tools["librelane"].version and generation is not None:
        commit, dirty = await read_checkout(runtime, cwd)
        if commit:
            tools["librelane"].reported_revision = commit
            tools["librelane"].via = "checkout"
            tools["librelane"].dirty = dirty
    pdks: dict[str, list[str]] = {}
    for name in sorted(set(pdk_names)):
        root = pdk_root(name, runtime).rstrip("/\\")
        text = await read_runtime_text(runtime, f"{root}/{name}/SOURCES", 4096)
        if text is not None:
            pdks[name] = parse_pdk_sources(text)
    return InstalledToolchain(True, None, platform, base, generation, tools, pdks, moment)


async def read_runtime_text(runtime: Any, path: str, limit: int) -> str | None:
    """A small runtime-side text file; None when it cannot be read."""
    try:
        return await asyncio.wait_for(runtime.read_text(path, limit), COMMAND_TIMEOUT)
    except Exception:  # noqa: BLE001 - unreadable stays unknown
        return None


async def runtime_is_file(runtime: Any, path: str) -> bool:
    try:
        return bool(await asyncio.wait_for(runtime.path_is_file(path), COMMAND_TIMEOUT))
    except Exception:  # noqa: BLE001 - unreadable stays unknown
        return False
