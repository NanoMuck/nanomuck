"""A Windows PC that is slow to list its Linux environments must never read as one without them.

No wsl.exe is started: its answers are given by the tests."""

from __future__ import annotations

import asyncio
import subprocess
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from nanomuckd import app as service
from nanomuckd.models import RuntimeSetupRequest
from nanomuckd.runtime import WslSetupManager, wsl
from nanomuckd.runtime.suite import SuiteRuntime
from nanomuckd.runtime.wsl import DistributionList, WslRuntime
from nanomuckd.toolchain import ToolchainService


def answers(monkeypatch: pytest.MonkeyPatch, run) -> list[float]:  # noqa: ANN001
    asked: list[float] = []

    def fake(*_: object, **options: object) -> SimpleNamespace:
        asked.append(float(options["timeout"]))  # type: ignore[arg-type]
        return run()

    monkeypatch.setattr(wsl, "run_with_service", fake)
    return asked


def listed(*names: str, code: int = 0) -> SimpleNamespace:
    return SimpleNamespace(returncode=code, stdout="\r\n".join(names).encode("utf-16-le"))


def test_a_slow_answer_is_unknown_and_serves_the_next_caller(
        monkeypatch: pytest.MonkeyPatch) -> None:
    release = threading.Event()

    def slow() -> SimpleNamespace:
        release.wait(10)
        return listed("NanoMuck", "Ubuntu")

    asked = answers(monkeypatch, slow)
    names = DistributionList(patience=0.05)
    monkeypatch.setattr(wsl, "_distributions", names)
    runtime = WslRuntime("NanoMuck")
    first = runtime.status()
    assert first.status == "unknown"
    assert "not installed" not in first.detail
    # Nobody waits a second time for the same question, and it is not asked again.
    names._patience = 10
    started = time.monotonic()
    assert runtime.status().status == "unknown"
    assert time.monotonic() - started < 1
    pending = names._pending
    release.set()
    assert pending is not None and pending.wait(5)
    assert runtime.status().status == "available"
    assert len(asked) == 1


def test_a_known_answer_stays_while_windows_is_slow(monkeypatch: pytest.MonkeyPatch) -> None:
    release = threading.Event()
    replies = [lambda: listed("NanoMuck"), lambda: release.wait(10) and listed("NanoMuck")]
    answers(monkeypatch, lambda: replies.pop(0)())
    names = DistributionList(patience=0.05, fresh=0)
    names._patience = 5
    assert names.names() == ["NanoMuck"]
    names._patience = 0.05
    assert names.names() == ["NanoMuck"]
    release.set()


def test_a_wsl_that_never_answers_stays_unknown_and_is_asked_again(
        monkeypatch: pytest.MonkeyPatch) -> None:
    def never() -> SimpleNamespace:
        raise subprocess.TimeoutExpired("wsl.exe", 60)

    asked = answers(monkeypatch, never)
    names = DistributionList(patience=5)
    assert names.names() is None
    assert names.names() is None
    assert len(asked) == 2


@pytest.mark.parametrize("missing", [lambda: listed(code=1), lambda: listed("Ubuntu")])
def test_an_answer_without_it_is_not_installed(monkeypatch: pytest.MonkeyPatch, missing) -> None:  # noqa: ANN001
    answers(monkeypatch, missing)
    monkeypatch.setattr(wsl, "_distributions", DistributionList(patience=5))
    status = WslRuntime("NanoMuck").status()
    assert status.status == "not_configured"
    assert "not installed" in status.detail


def test_a_pc_without_wsl_is_not_installed(monkeypatch: pytest.MonkeyPatch) -> None:
    def no_wsl() -> SimpleNamespace:
        raise FileNotFoundError("wsl.exe")

    answers(monkeypatch, no_wsl)
    monkeypatch.setattr(wsl, "_distributions", DistributionList(patience=5))
    assert WslRuntime("NanoMuck").status().status == "not_configured"


@pytest.mark.parametrize(("installed", "used"), [
    (["Ubuntu", "NanoMuck"], "NanoMuck"),
    (["Ubuntu"], "NanoMuck"),  # nothing is set up: the new name is the one to install
    (["SiliconBench", "Ubuntu"], "SiliconBench"),  # set up before the program was renamed
    (["Wafersmith", "SiliconBench"], "Wafersmith"),  # the newer of the two earlier names
    (["siliconbench", "wafersmith", "nanomuck"], "NanoMuck"),
])
def test_the_environment_of_the_earlier_name_is_used_when_it_is_the_only_one(
        monkeypatch: pytest.MonkeyPatch, installed: list[str], used: str) -> None:
    monkeypatch.delenv("NANOMUCK_WSL_DISTRO", raising=False)
    answers(monkeypatch, lambda: listed(*installed))
    monkeypatch.setattr(wsl, "_distributions", DistributionList(patience=5))
    runtime = WslRuntime()
    assert runtime.distribution == used
    assert (runtime.status().status == "available") == (installed != ["Ubuntu"])


def test_a_name_that_was_asked_for_is_never_replaced(monkeypatch: pytest.MonkeyPatch) -> None:
    answers(monkeypatch, lambda: listed("SiliconBench"))
    monkeypatch.setattr(wsl, "_distributions", DistributionList(patience=5))
    monkeypatch.setenv("NANOMUCK_WSL_DISTRO", "not-installed-here")
    for runtime in (WslRuntime(), WslRuntime("NanoMuck")):
        assert runtime.distribution in ("not-installed-here", "NanoMuck")
        assert runtime.status().status == "not_configured"


def test_repair_works_on_the_environment_of_the_earlier_name(
        monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.delenv("NANOMUCK_WSL_DISTRO", raising=False)
    monkeypatch.setattr("nanomuckd.runtime.setup.platform.system", lambda: "Windows")
    answers(monkeypatch, lambda: listed("SiliconBench"))
    monkeypatch.setattr(wsl, "_distributions", DistributionList(patience=5))
    plan = WslSetupManager(tmp_path / "state").plan(
        RuntimeSetupRequest(installLocation=str(tmp_path / "wsl")))
    assert plan.distributionName == "SiliconBench"
    assert not any("--install" in command and "--name" in command for command in plan.commands)
    assert plan.commands[-1][:3] == ["wsl.exe", "--distribution", "SiliconBench"]


# ------------------------------------------------------------------ the first answer to a window


class SlowWindows:
    """A Windows that lists its Linux environments only when the test lets it."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, *names: str) -> None:
        self.names, self.release = names, threading.Event()
        self.list = DistributionList(patience=20, fresh=0)
        answers(monkeypatch, self._answer)
        monkeypatch.setattr(wsl, "_distributions", self.list)

    def _answer(self) -> SimpleNamespace:
        self.release.wait(30)
        return listed(*self.names)

    def answer(self) -> None:
        pending = self.list._pending
        self.release.set()
        assert pending is None or pending.wait(5)


@pytest.fixture
def linux(monkeypatch: pytest.MonkeyPatch) -> WslRuntime:
    service.build_revision()            # asks git once, which is not what these tests slow down
    runtime = WslRuntime("NanoMuck")
    monkeypatch.setattr(service.runtime, "delegate", runtime)
    return runtime


def health(client: TestClient) -> tuple[str, str]:
    started = time.monotonic()
    answer = client.get("/api/v1/health")
    assert time.monotonic() - started < 2, "the window waits for this answer"
    assert answer.status_code == 200
    runtime = answer.json()["runtime"]
    return runtime["status"], runtime["detail"]


def test_health_answers_at_once_and_says_what_is_not_known_yet(
        monkeypatch: pytest.MonkeyPatch, linux: WslRuntime) -> None:
    windows = SlowWindows(monkeypatch, "NanoMuck")
    client = TestClient(service.app)
    status, detail = health(client)
    assert status == "unknown"          # not "available" and not "not_configured"
    assert "has not said yet" in detail and "not installed" not in detail
    windows.answer()
    assert health(client)[0] == "available"


def test_health_keeps_the_last_answer_while_windows_is_asked_again(
        monkeypatch: pytest.MonkeyPatch, linux: WslRuntime) -> None:
    windows = SlowWindows(monkeypatch, "NanoMuck")
    client = TestClient(service.app)
    health(client)
    windows.answer()
    windows.release.clear()
    windows.names = ()                  # somebody takes the environment away
    assert health(client)[0] == "available"
    windows.answer()
    assert health(client)[0] == "not_configured"


def test_a_run_still_waits_for_the_answer(monkeypatch: pytest.MonkeyPatch) -> None:
    """Only the window gets the last known state: a run that starts in the first second must not be
    refused because Windows has not answered yet."""
    windows = SlowWindows(monkeypatch, "NanoMuck")
    runtime = SuiteRuntime(WslRuntime("NanoMuck"))
    assert runtime.known_status().status == "unknown"
    threading.Timer(0.3, windows.release.set).start()
    assert runtime.status().status == "available"


def test_a_window_is_told_when_the_answer_comes(
        monkeypatch: pytest.MonkeyPatch, linux: WslRuntime) -> None:
    """It asks for the health of the service at this message, so it does not go on showing that
    nothing is known."""
    windows = SlowWindows(monkeypatch, "NanoMuck")
    with (TestClient(service.app) as client,
          client.websocket_connect("/ws/v1/events") as window):
        assert window.receive_json()["type"] == "connection.ready"
        assert health(client)[0] == "unknown"
        windows.answer()
        again = window.receive_json()
        assert (again["type"], again["payload"]["daemon"]) == ("connection.ready", "nanomuckd")
        assert health(client)[0] == "available"
    windows.answer()


def test_a_window_asks_again_when_the_first_question_had_no_answer(
        monkeypatch: pytest.MonkeyPatch, linux: WslRuntime) -> None:
    """Otherwise it would go on saying "Checking runtime" until somebody asks for the tools."""
    windows = SlowWindows(monkeypatch, "NanoMuck")
    tries = []

    def late() -> SimpleNamespace:
        tries.append(1)
        if len(tries) == 1:
            windows.release.wait(30)
            raise subprocess.TimeoutExpired("wsl.exe", 30)
        return listed("NanoMuck")

    answers(monkeypatch, late)
    with (TestClient(service.app) as client,
          client.websocket_connect("/ws/v1/events") as window):
        assert window.receive_json()["type"] == "connection.ready"
        assert health(client)[0] == "unknown"
        windows.release.set()
        assert window.receive_json()["type"] == "connection.ready"
        assert health(client)[0] in {"unknown", "available"}     # this asks Windows once more
        assert window.receive_json()["type"] == "connection.ready"
        assert health(client)[0] == "available" and len(tries) >= 2


async def test_the_service_answers_others_while_linux_is_asked(
        monkeypatch: pytest.MonkeyPatch) -> None:
    """Measured on a PC with little free memory: Windows needed up to a second to start one
    wsl.exe, on the event loop, and the ten questions about the tools held every other request for
    ten seconds."""
    answers(monkeypatch, lambda: time.sleep(0.5) or listed("NanoMuck"))
    monkeypatch.setattr(wsl, "_distributions", DistributionList(patience=5))

    class Answered:
        pid, returncode = 0, 0

        async def communicate(self) -> tuple[bytes, None]:
            return b"Tool 1.0", None

    async def start(*_: str, **__: object) -> Answered:
        time.sleep(0.2)                 # CreateProcess: nothing else runs on this loop
        return Answered()

    monkeypatch.setattr(wsl.asyncio, "create_subprocess_exec", start)
    longest, last, done = 0.0, time.monotonic(), False

    async def others() -> None:
        nonlocal longest, last
        while not done:
            await asyncio.sleep(0.01)
            now = time.monotonic()
            longest, last = max(longest, now - last), now

    waiting = asyncio.create_task(others())
    status = await ToolchainService(WslRuntime("NanoMuck")).status()
    done = True
    await waiting
    assert status.runtime.status == "available" and all(tool.available for tool in status.tools)
    assert longest < 0.15
