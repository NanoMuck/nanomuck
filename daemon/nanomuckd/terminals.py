"""Integrated IDE terminals: a real PTY shell in the project, inside the EDA runtime.

Security model: the shell runs with the user's own runtime account and is reachable
only through a WebSocket that (1) presents a random per-session token obtained from
a CORS-protected JSON request and (2) comes from an allowed IDE origin. Browsers do
not apply CORS to WebSockets, so the Origin and token checks are what prevent a web
page from opening a shell on this machine.
"""

from __future__ import annotations

import asyncio
import codecs
import hmac
import json
import os
import secrets
import shlex
import struct
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

from nanomuckd import pdks
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime import Runtime

MAX_SESSIONS = 8
TOOLS_DIR = Path(".wafersmith") / "tools"
LIBRELANE_PYTHON = """#!/usr/bin/env bash
# Python inside the installed LibreLane environment (for librelane.steps eject/run).
N=/nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh
SRC="${NANOMUCK_LIBRELANE_SOURCE:-/opt/siliconbench/sources/librelane}"
if [ -f "$N" ] && [ -d "$SRC" ]; then
  . "$N"
  exec nix develop --accept-flake-config --quiet "$SRC" --command python3 "$@"
fi
exec python3 "$@"
"""
LIBRELANE_SHELL = """#!/usr/bin/env bash
# Interactive shell with LibreLane's exact tool versions (openroad, yosys, magic, ...).
N=/nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh
SRC="${NANOMUCK_LIBRELANE_SOURCE:-/opt/siliconbench/sources/librelane}"
if [ -f "$N" ] && [ -d "$SRC" ]; then
  . "$N"
  exec nix develop --accept-flake-config --quiet "$SRC" --command bash -il
fi
echo "LibreLane source environment not found; using the current PATH." >&2
exec bash -il
"""

# The same two commands for a process node with its own LibreLane (pdks.Toolchain).
OWN_TOOLCHAIN_COMMAND = """#!/usr/bin/env bash
# {title}'s own LibreLane environment, not the runtime's.
exec bash "$(dirname "$0")/../{script}" {arguments} exec {command}
"""

# sb-help, sb-ps, sb-where: where things are and what is running (runtime/linux/sb-tools.py).
SB_COMMAND = """#!/usr/bin/env bash
exec python3 -I -B "$(dirname "$0")/../sb-tools.py" {verb} "$@"
"""


HELP_COMMANDS = ("sb-help", "sb-ps")  # both help buttons of the window share the terminal "Help"


def _script(name: str) -> Path:
    packaged = Path(__file__).resolve().parent / "resources" / "runtime" / name
    if packaged.is_file():
        return packaged
    return Path(__file__).resolve().parents[2] / "runtime" / "linux" / name


def frame(kind: bytes, payload: bytes) -> bytes:
    return kind + struct.pack(">I", len(payload)) + payload


@dataclass
class TerminalSession:
    id: str
    token: str
    project_root: str
    cwd: str
    title: str
    process: asyncio.subprocess.Process
    created: datetime = field(default_factory=lambda: datetime.now(UTC))
    attached: bool = False

    def view(self) -> dict[str, Any]:
        return {"id": self.id, "cwd": self.cwd, "title": self.title,
                "createdAt": self.created.isoformat(), "running": self.process.returncode is None}


class TerminalManager:
    def __init__(self, runtime: Runtime, projects: ProjectService) -> None:
        self.runtime = runtime
        self.projects = projects
        self.sessions: dict[str, TerminalSession] = {}

    def _prepare_tools(self, root: Path, pdk: str | None = None) -> None:
        tools = root / TOOLS_DIR
        (tools / "bin").mkdir(parents=True, exist_ok=True)
        source = _script("pty-bridge.py")
        if not source.is_file():
            raise ProjectError("The terminal bridge is missing from this installation")
        self.projects._atomic_write(tools / "pty-bridge.py", source.read_text(encoding="utf-8"))  # noqa: SLF001
        helpers = _script("sb-tools.py")
        if helpers.is_file():
            self.projects._atomic_write(tools / "sb-tools.py",  # noqa: SLF001
                                        helpers.read_text(encoding="utf-8"))
        commands = [(f"sb-{verb}", SB_COMMAND.format(verb=verb))
                    for verb in ("help", "ps", "where")]
        python, shell = LIBRELANE_PYTHON, LIBRELANE_SHELL
        profile = pdks.node(pdk) if pdk else None
        if profile is not None and profile.toolchain is not None:
            script = pdks.OWN_TOOLCHAIN_SCRIPT
            self.projects._atomic_write(tools / script,  # noqa: SLF001
                                        pdks.own_toolchain_script().read_text(encoding="utf-8"))
            arguments = shlex.join(pdks.own_toolchain_command(profile)[2:])
            python, shell = (OWN_TOOLCHAIN_COMMAND.format(
                title=profile.title, script=script, arguments=arguments, command=command)
                for command in ('python3 "$@"', "bash -il"))
        for name, content in (("librelane-python", python), ("librelane-shell", shell),
                              *commands):
            target = tools / "bin" / name
            self.projects._atomic_write(target, content)  # noqa: SLF001
            try:
                os.chmod(target, 0o755)
            except OSError:
                pass

    def _environment(self, project: ProjectInfo) -> list[str]:
        descriptor = project.descriptor
        pdk = (descriptor.get("asic", {}).get("pdk") or descriptor.get("analog", {}).get("pdk")
               or descriptor.get("layout", {}).get("pdk"))
        values = {
            "PDK_ROOT": pdks.pdk_root(pdk, self.runtime),
            "NANOMUCK_TOOLS_BIN": (TOOLS_DIR / "bin").as_posix(),
            "NANOMUCK_PROJECT": descriptor.get("name", ""),
        }
        if pdk:
            values["PDK"] = pdk
        if descriptor.get("asic", {}).get("scl"):
            values["STD_CELL_LIBRARY"] = descriptor["asic"]["scl"]
        return [f"{key}={value}" for key, value in values.items()]

    async def create(
        self, project: ProjectInfo, cwd: str = "", command: str = ""
    ) -> TerminalSession:
        live = [s for s in self.sessions.values() if s.process.returncode is None]
        if len(live) >= MAX_SESSIONS:
            raise ProjectError(f"At most {MAX_SESSIONS} terminals can be open; close one first.")
        root = Path(project.root)
        relative = "."
        if cwd and cwd != ".":
            target = self.projects._inside_root(project.root, cwd)  # noqa: SLF001
            if not target.is_dir():
                raise ProjectError("Terminal directory does not exist in the project")
            relative = target.relative_to(root.resolve()).as_posix()
        if len(command) > 4000 or "\x00" in command:
            raise ProjectError("Initial terminal command is too long or invalid")
        await asyncio.to_thread(self._prepare_tools, root,
                                (project.descriptor.get("asic") or {}).get("pdk"))
        # -I: the bridge imports the runtime's own modules only. Without it Python would also
        # import from the script's folder, which is inside the (possibly downloaded) project.
        process = await self.runtime.spawn(
            ["env", *self._environment(project), "python3", "-I", "-B",
             (TOOLS_DIR / "pty-bridge.py").as_posix(), relative, command],
            root,
        )
        name = ("Help" if command in HELP_COMMANDS else relative if relative != "."
                else project.descriptor.get("name", "project"))
        taken = {s.title for s in self.sessions.values()
                 if s.project_root == project.root and s.process.returncode is None}
        title, number = name, 1
        while title in taken:  # "Traffic Light", "Traffic Light 2": to be told apart in the list
            number += 1
            title = f"{name} {number}"
        session = TerminalSession(
            id=f"term-{uuid4().hex[:10]}", token=secrets.token_urlsafe(32),
            project_root=project.root, cwd=relative, title=title, process=process,
        )
        self.sessions[session.id] = session
        return session

    def authorize(self, session_id: str, token: str | None) -> TerminalSession | None:
        session = self.sessions.get(session_id)
        if session is None or not token or not hmac.compare_digest(session.token, token):
            return None
        return session

    async def attach(self, websocket, session: TerminalSession) -> None:
        """Pump bytes between the WebSocket and the bridge until either side ends."""
        if session.attached:
            await websocket.close(code=4409)
            return
        session.attached = True
        process = session.process
        assert process.stdin is not None and process.stdout is not None
        decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")

        async def pump_output() -> None:
            while True:
                data = await process.stdout.read(65536)
                if not data:
                    break
                text = decoder.decode(data)
                if text:
                    await websocket.send_text(json.dumps({"type": "output", "data": text}))
            code = await process.wait()
            await websocket.send_text(json.dumps({"type": "exit", "code": code}))

        sender = asyncio.create_task(pump_output())
        try:
            while not sender.done():
                receive = asyncio.create_task(websocket.receive_text())
                done, _ = await asyncio.wait({receive, sender}, return_when=asyncio.FIRST_COMPLETED)
                if receive not in done:
                    receive.cancel()
                    break
                message = json.loads(receive.result())
                if message.get("type") == "input" and isinstance(message.get("data"), str):
                    process.stdin.write(frame(b"d", message["data"].encode("utf-8")))
                elif message.get("type") == "resize":
                    cols, rows = int(message.get("cols", 80)), int(message.get("rows", 24))
                    process.stdin.write(frame(b"r", f"{cols} {rows}".encode()))
                await process.stdin.drain()
        except Exception:  # noqa: BLE001 - socket closed or bad frame ends the session
            pass
        finally:
            sender.cancel()
            await self.close(session.id)

    async def close(self, session_id: str) -> bool:
        session = self.sessions.pop(session_id, None)
        if session is None:
            return False
        process = session.process
        if process.returncode is None:
            try:
                if process.stdin:
                    process.stdin.close()  # the bridge hangs up the shell on EOF
                await asyncio.wait_for(process.wait(), timeout=3)
            except (TimeoutError, OSError):
                process.kill()
                await process.wait()
        return True

    def list(self, project_root: str | None = None) -> list[dict[str, Any]]:
        return [s.view() for s in self.sessions.values()
                if project_root is None or s.project_root == project_root]

    async def shutdown(self) -> None:
        for session_id in list(self.sessions):
            await self.close(session_id)
