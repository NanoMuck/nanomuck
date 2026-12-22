"""IDE file operations, search and terminal security (test-double runtime for terminals)."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd import app as app_module
from nanomuckd.models import RuntimeStatus
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime import ProcessResult, Runtime
from nanomuckd.runtime.base import RuntimeUnavailable
from nanomuckd.terminals import MAX_SESSIONS, TerminalManager, frame
from nanomuckd.workspace_ops import WorkspaceOps


def test_file_operations_are_contained_and_reversible(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Ops", "counter")
    ops = WorkspaceOps(projects)
    root, descriptor = project.root, project.descriptorPath
    assert ops.create_file(root, "rtl/new.sv") == "rtl/new.sv"
    assert ops.create_folder(root, "docs/notes") == "docs/notes"
    assert ops.rename(root, "rtl/new.sv", "rtl/renamed.sv", descriptor) == "rtl/renamed.sv"
    trashed = ops.trash(root, "rtl/renamed.sv", descriptor)
    assert not (Path(root) / "rtl" / "renamed.sv").exists()
    assert (Path(root) / trashed["trashed"]).is_file()
    assert ops.restore(root, trashed["trashed"]) == "rtl/renamed.sv"
    for action, message in (
        (lambda: ops.create_file(root, "src/counter.sv"), "already exists"),
        (lambda: ops.create_file(root, ".wafersmith/x"), "internal"),
        (lambda: ops.create_file(root, "../outside.txt"), "project-relative"),
        (lambda: ops.trash(root, "Ops.nanomuck", descriptor), "descriptor"),
        (lambda: ops.rename(root, "Ops.nanomuck", "x.nanomuck", descriptor), "descriptor"),
        (lambda: ops.rename(root, "docs", "docs/notes/docs", descriptor), "inside itself"),
        (lambda: ops.restore(root, "src/counter.sv"), "trash"),
    ):
        with pytest.raises(ProjectError, match=message):
            action()


def test_search_finds_text_and_skips_internal_and_binary(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Find", "counter")
    root = Path(project.root)
    (root / ".wafersmith" / "runs").mkdir(parents=True, exist_ok=True)
    (root / ".wafersmith" / "runs" / "log.txt").write_text("always_ff hidden\n")
    (root / "blob.bin").write_bytes(b"\x00always_ff")
    result = WorkspaceOps(projects).search(project.root, "ALWAYS_FF")
    assert [r["path"] for r in result["results"]] == ["src/counter.sv"]
    assert result["results"][0]["line"] > 0
    assert WorkspaceOps(projects).search(project.root, "ALWAYS_FF",
                                         case_sensitive=True)["results"] == []
    regex = WorkspaceOps(projects).search(project.root, r"count\s*<=", regex=True)
    assert regex["results"]
    with pytest.raises(ProjectError, match="regular expression"):
        WorkspaceOps(projects).search(project.root, "(", regex=True)


class EchoProcess:
    """Test double for the PTY bridge: echoes data frames back as output."""

    def __init__(self) -> None:
        self.returncode = None
        self.queue: asyncio.Queue[bytes] = asyncio.Queue()
        self.stdin = self
        self.stdout = self
        self.frames: list[tuple[bytes, bytes]] = []

    def write(self, data: bytes) -> None:
        kind, payload = data[:1], data[5:]
        self.frames.append((kind, payload))
        if kind == b"d":
            self.queue.put_nowait(b"echo:" + payload)

    async def drain(self) -> None:
        return None

    def close(self) -> None:
        self.returncode = 0
        self.queue.put_nowait(b"")

    async def read(self, _: int) -> bytes:
        return await self.queue.get()

    async def wait(self) -> int:
        while self.returncode is None:
            await asyncio.sleep(0.01)
        return self.returncode

    def kill(self) -> None:
        self.returncode = -9


class TerminalRuntime(Runtime):
    def __init__(self) -> None:
        self.spawned: list[tuple[list[str], Path]] = []

    def status(self) -> RuntimeStatus:
        return RuntimeStatus(type="linux", status="available", detail="test double")

    async def tool_version(self, executable: str) -> str | None:
        return None

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        return ProcessResult(returncode=0)

    async def spawn(self, command, cwd):
        self.spawned.append((command, cwd))
        return EchoProcess()


async def test_terminal_sessions_are_contained_and_capped(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Term", "counter")
    runtime = TerminalRuntime()
    manager = TerminalManager(runtime, projects)
    session = await manager.create(project, "src", "ls")
    command, cwd = runtime.spawned[0]
    assert cwd == Path(project.root)
    assert command[0] == "env" and "PDK=sky130A" in command
    assert command[-3:] == [".wafersmith/tools/pty-bridge.py", "src", "ls"]
    tools = Path(project.root) / ".wafersmith" / "tools"
    assert (tools / "pty-bridge.py").is_file()
    assert (tools / "bin" / "librelane-python").read_bytes().startswith(b"#!/usr/bin/env bash\n")
    assert (tools / "sb-tools.py").is_file()
    assert b'sb-tools.py" ps "$@"' in (tools / "bin" / "sb-ps").read_bytes()
    assert manager.authorize(session.id, "wrong") is None
    assert manager.authorize(session.id, None) is None
    assert manager.authorize(session.id, session.token) is session
    with pytest.raises(ProjectError, match="project-relative"):
        await manager.create(project, "../..")
    with pytest.raises(ProjectError, match="does not exist"):
        await manager.create(project, "src/counter.sv")
    for _ in range(MAX_SESSIONS - 1):
        await manager.create(project)
    with pytest.raises(ProjectError, match="At most"):
        await manager.create(project)
    await manager.shutdown()
    assert manager.list() == []


async def test_terminals_of_one_project_have_names_of_their_own(tmp_path: Path) -> None:
    projects = ProjectService()
    light = projects.create(str(tmp_path), "Traffic Light", "counter")
    other = projects.create(str(tmp_path), "Other", "counter")
    manager = TerminalManager(TerminalRuntime(), projects)
    sessions = [await manager.create(light) for _ in range(3)]
    assert [s.title for s in sessions] == ["Traffic Light", "Traffic Light 2", "Traffic Light 3"]
    assert [(await manager.create(light, "src")).title for _ in range(2)] == ["src", "src 2"]
    assert (await manager.create(other)).title == "Other"  # another project counts for itself
    await manager.close(sessions[1].id)
    assert (await manager.create(light)).title == "Traffic Light 2"  # the first free name
    await manager.shutdown()
    # The two help buttons share one terminal, which is no shell of the project's own count.
    assert [(await manager.create(light, "", verb)).title for verb in ("sb-help", "")] == [
        "Help", "Traffic Light"]
    await manager.shutdown()


async def test_terminal_attach_relays_input_resize_and_exit(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Relay", "counter")
    manager = TerminalManager(TerminalRuntime(), projects)
    session = await manager.create(project)

    class Socket:
        def __init__(self) -> None:
            self.sent: list[dict] = []
            self.incoming = [{"type": "resize", "cols": 100, "rows": 30},
                             {"type": "input", "data": "pwd\r"}]

        async def send_text(self, text: str) -> None:
            self.sent.append(json.loads(text))
            if self.sent[-1].get("type") == "output":
                session.process.close()

        async def receive_text(self) -> str:
            if self.incoming:
                return json.dumps(self.incoming.pop(0))
            await asyncio.sleep(3600)
            return ""

        async def close(self, code: int = 1000) -> None:
            return None

    socket = Socket()
    await asyncio.wait_for(manager.attach(socket, session), timeout=5)
    assert session.process.frames[0] == (b"r", b"100 30")
    assert ("output", "echo:pwd\r") in [(m["type"], m.get("data")) for m in socket.sent]
    assert socket.sent[-1] == {"type": "exit", "code": 0}
    assert manager.list() == []
    assert frame(b"d", b"ab") == b"d\x00\x00\x00\x02ab"


def test_a_terminal_without_a_runtime_says_why_instead_of_failing(tmp_path: Path) -> None:
    class NoRuntime(TerminalRuntime):
        async def spawn(self, command, cwd):
            raise RuntimeUnavailable("The managed distribution is not installed.")

    projects = ProjectService()
    project = projects.create(str(tmp_path), "NoRuntime", "counter")
    original = app_module.terminals
    app_module.terminals = TerminalManager(NoRuntime(), projects)
    try:
        client = TestClient(app_module.app, raise_server_exceptions=False)
        answer = client.post("/api/v1/terminals", json={"descriptorPath": project.descriptorPath})
        assert answer.status_code == 409
        assert answer.json()["detail"] == "The managed distribution is not installed."
    finally:
        app_module.terminals = original


def test_terminal_websocket_rejects_foreign_origins_and_bad_tokens(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Ws", "counter")
    original = app_module.terminals
    app_module.terminals = TerminalManager(TerminalRuntime(), projects)
    try:
        client = TestClient(app_module.app)
        evil = client.post("/api/v1/terminals", json={"descriptorPath": project.descriptorPath},
                           headers={"Origin": "https://evil.example"})
        assert evil.status_code == 403
        plain = client.post("/api/v1/terminals", content=json.dumps(
            {"descriptorPath": project.descriptorPath}), headers={"Content-Type": "text/plain"})
        assert plain.status_code in {415, 422}
        created = client.post("/api/v1/terminals", json={"descriptorPath": project.descriptorPath},
                              headers={"Origin": "http://tauri.localhost"})
        assert created.status_code == 201
        body = created.json()
        url = f"/ws/v1/terminals/{body['id']}?token={body['token']}"
        for headers, code in (({"origin": "https://evil.example"}, 4403), ({}, 4403)):
            with pytest.raises(Exception) as rejected:
                with client.websocket_connect(url, headers=headers) as ws:
                    ws.receive_text()
            assert getattr(rejected.value, "code", None) == code
        with pytest.raises(Exception) as bad_token:
            with client.websocket_connect(f"/ws/v1/terminals/{body['id']}?token=nope",
                                          headers={"origin": "http://tauri.localhost"}) as ws:
                ws.receive_text()
        assert getattr(bad_token.value, "code", None) == 4401
        with client.websocket_connect(url, headers={"origin": "http://tauri.localhost"}) as ws:
            ws.send_text(json.dumps({"type": "input", "data": "hi"}))
            assert json.loads(ws.receive_text()) == {"type": "output", "data": "echo:hi"}
    finally:
        asyncio.run(app_module.terminals.shutdown())
        app_module.terminals = original
