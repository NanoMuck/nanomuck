"""Linux is kept awake while somebody works (runtime/awake.py). Nothing real is started: the
program that holds Linux is a stand-in, and the time is set by hand."""

from __future__ import annotations

import subprocess
import threading
import time
from collections.abc import Callable
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from nanomuckd.readiness import build_router
from nanomuckd.runtime import awake as module
from nanomuckd.runtime import wsl
from nanomuckd.runtime.awake import GONE_SECONDS, IDLE_SECONDS, RETRY_SECONDS, Awake
from nanomuckd.runtime.wsl import DistributionList, WslRuntime
from test_readiness import FakePdk, FakeProjects, FakeRuntime, FakeSetup, FakeToolchain, tool_status


class Holder:
    """Stands for ``cat``: it ends when its input closes."""

    def __init__(self) -> None:
        self.ended: int | None = None
        self.stdin = SimpleNamespace(close=lambda: setattr(self, "ended", 0))

    def poll(self) -> int | None:
        return self.ended

    def wait(self, limit: float) -> int:
        assert self.ended is not None, "it was not told to end"
        return self.ended


class Pc:
    """One window, a clock, and the programs that were started. A look is taken by hand."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, fault: Exception | None = None) -> None:
        self.now, self.windows, self.fault = 1000.0, 1, fault
        self.started: list[tuple[str, Holder]] = []
        self.awake = Awake(self.start, lambda: self.now)
        self.awake.windows = lambda: self.windows
        monkeypatch.setattr(self.awake, "_watch", lambda: None)

    def start(self, distribution: str) -> Any:
        holder = Holder()
        self.started.append((distribution, holder))
        if self.fault:
            raise self.fault
        return holder

    def after(self, seconds: float, *, use: bool = False) -> int:
        """Lets the time pass, uses Linux once if asked to, and says how many programs hold it."""
        self.now += seconds
        if use:
            self.awake.used("NanoMuck")
        self.awake.look()
        return sum(holder.ended is None for _, holder in self.started) if not self.fault else 0


@pytest.fixture
def pc(monkeypatch: pytest.MonkeyPatch) -> Pc:
    return Pc(monkeypatch)


def test_it_starts_after_the_first_good_call_and_only_once(pc: Pc) -> None:
    assert pc.after(0) == 0                          # a window alone does not start Linux
    assert pc.after(1, use=True) == 1
    for _ in range(5):
        assert pc.after(30, use=True) == 1
    assert [name for name, _ in pc.started] == ["NanoMuck"]


def test_not_without_a_window(pc: Pc) -> None:
    pc.windows = 0
    assert pc.after(0, use=True) == 0
    pc.windows = 1
    assert pc.after(1) == 0                          # the next use counts, not the old one
    assert pc.after(1, use=True) == 1


def test_it_ends_ten_minutes_after_the_last_use(pc: Pc) -> None:
    pc.after(0, use=True)
    assert pc.after(400, use=True) == 1
    assert pc.after(IDLE_SECONDS - 1) == 1
    assert pc.after(1) == 0
    assert pc.after(5) == 0 and len(pc.started) == 1  # and does not come back by itself
    assert pc.after(1, use=True) == 1                # an end on purpose is no failed start


def test_it_ends_half_a_minute_after_the_last_window(pc: Pc) -> None:
    pc.after(0, use=True)
    pc.windows = 0
    assert pc.after(GONE_SECONDS - 1) == 1
    pc.windows = 1                                   # the window was only loaded again
    assert pc.after(5) == 1
    pc.windows = 0
    assert pc.after(GONE_SECONDS) == 0


def test_it_ends_when_the_service_ends_and_before_linux_is_restarted(pc: Pc) -> None:
    pc.after(0, use=True)
    pc.awake.stop()
    assert pc.started[0][1].ended == 0
    assert pc.after(5) == 0
    assert pc.after(1, use=True) == 1                # after a restart the next use wakes it again
    pc.awake.stop()
    pc.awake.stop()


def test_a_shutdown_by_the_user_is_respected(pc: Pc) -> None:
    """``wsl --shutdown`` ends the program too. Only a later call that worked starts it again."""
    pc.after(0, use=True)
    pc.started[0][1].ended = 1
    assert pc.after(5) == 0
    assert pc.after(RETRY_SECONDS) == 0 and len(pc.started) == 1
    assert pc.after(1, use=True) == 1


@pytest.mark.parametrize("fault", [None, OSError("no memory for a program")])
def test_a_failed_start_is_not_repeated_within_a_minute(monkeypatch, fault) -> None:
    pc = Pc(monkeypatch, fault)

    def use(seconds: float) -> int:
        pc.after(seconds, use=True)
        if not fault:
            pc.started[-1][1].ended = 1              # started, and ended at once
        return len(pc.started)

    assert use(0) == 1
    assert use(20) == 1 and use(39) == 1             # 59 s after the try
    assert use(1) == 2


def test_the_look_runs_by_itself_and_ends(monkeypatch: pytest.MonkeyPatch) -> None:
    """The real thread: it starts the program, sees that no window is there and goes."""
    monkeypatch.setattr(module, "LOOK_SECONDS", 0.01)
    started: list[Holder] = []
    now, windows = [0.0], [1]

    def start(_: str) -> Any:
        started.append(Holder())
        return started[-1]

    def until(done: Callable[[], bool]) -> bool:
        limit = time.monotonic() + 5
        while not done() and time.monotonic() < limit:
            time.sleep(0.005)
        return done()

    awake = Awake(start, lambda: now[0])
    awake.windows = lambda: windows[0]
    awake.used("NanoMuck")
    assert until(lambda: len(started) == 1)
    awake.used("NanoMuck")
    windows[0], now[0] = 0, 100.0
    assert until(lambda: started[0].ended == 0)
    assert until(lambda: "linux-awake" not in {thread.name for thread in threading.enumerate()})
    assert len(started) == 1


def test_a_pc_without_memory_for_a_thread_does_not_break_the_call(monkeypatch) -> None:
    def refuse(_: threading.Thread) -> None:
        raise RuntimeError("can't start new thread")

    awake = Awake(lambda _: pytest.fail("started"), lambda: 0.0)
    awake.windows = lambda: 1
    with monkeypatch.context() as patch:
        patch.setattr(threading.Thread, "start", refuse)
        awake.used("NanoMuck")
    assert awake._thread is None


def test_the_program_only_reads_its_own_open_input(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: dict[str, Any] = {}
    monkeypatch.setattr(module.subprocess, "Popen",
                        lambda command, **options: (seen.update(command=command, **options),
                                                    SimpleNamespace(pid=4711))[1])
    monkeypatch.setattr(module, "ends_with_service", lambda pid: seen.update(tied=pid))
    module.hold_linux("NanoMuck")
    assert seen["tied"] == 4711, "it ends with the service, also when that one is ended by force"
    assert seen["command"] == ["wsl.exe", "--distribution", "NanoMuck", "--user", "siliconbench",
                               "--exec", "cat"]
    assert seen["stdin"] == subprocess.PIPE
    assert seen["stdout"] == seen["stderr"] == subprocess.DEVNULL


# ------------------------------------------------------------------------- what counts as a use


class Answer:
    pid = 0                     # no program at all

    def __init__(self, code: int) -> None:
        self.returncode = code
        self.stdout = SimpleNamespace(read=self._nothing)

    async def _nothing(self, _: int = 0) -> bytes:
        return b""

    async def communicate(self) -> tuple[bytes, None]:
        return b"/mnt/c/project", None

    async def wait(self) -> int:
        return self.returncode


@pytest.fixture
def uses(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """The uses that WslRuntime reports, on a PC whose Windows lists one environment."""
    seen: list[str] = []
    monkeypatch.setattr(wsl.awake, "used", seen.append)
    names = DistributionList(fresh=60)
    names._names, names._read_at = ["NanoMuck"], time.monotonic()
    monkeypatch.setattr(wsl, "_distributions", names)
    return seen


def linux(monkeypatch: pytest.MonkeyPatch, code: int, name: str = "NanoMuck") -> WslRuntime:
    async def start(*_: str, **__: Any) -> Answer:
        return Answer(code)

    monkeypatch.setattr(wsl.asyncio, "create_subprocess_exec", start)
    return WslRuntime(name)


async def test_only_a_call_that_worked_counts(monkeypatch, uses) -> None:
    assert await linux(monkeypatch, 1).path_is_file("/etc/os-release") is False
    assert uses == []
    assert await linux(monkeypatch, 0).path_is_file("/etc/os-release") is True
    assert uses == ["NanoMuck"]


async def test_the_end_of_a_run_counts(monkeypatch, uses, tmp_path) -> None:
    async def quiet(_: str) -> None:
        return None

    cancel = SimpleNamespace(is_set=lambda: False)

    async def no_output(*_: Any) -> Any:
        for nothing in ():
            yield nothing

    monkeypatch.setattr(wsl, "output_chunks", no_output)
    await linux(monkeypatch, 0).run(["yosys"], tmp_path, quiet, cancel)
    assert uses == ["NanoMuck"] * 2                  # the question for the folder, and the end


async def test_an_environment_that_windows_does_not_list_is_left_alone(monkeypatch, uses) -> None:
    await linux(monkeypatch, 0, "NanoMuck-e2e-not-installed").path_is_file("/etc/os-release")
    monkeypatch.setattr(wsl, "_distributions", DistributionList())  # Windows was never asked
    monkeypatch.setattr(wsl, "run_with_service", lambda *_, **__: pytest.fail("asked Windows"))
    await linux(monkeypatch, 0).path_is_file("/etc/os-release")
    assert uses == []


def test_the_service_counts_its_windows_and_ends_it(monkeypatch: pytest.MonkeyPatch) -> None:
    from fastapi.testclient import TestClient
    from nanomuckd import app as service

    if not hasattr(service, "awake"):
        pytest.skip("the service does not use it yet")
    stopped: list[int] = []
    monkeypatch.setattr(module.awake, "stop", lambda: stopped.append(1))

    def windows_become(count: int) -> bool:
        limit = time.monotonic() + 5
        while module.awake.windows() != count and time.monotonic() < limit:
            time.sleep(0.005)
        return module.awake.windows() == count

    with TestClient(service.app) as client:
        assert module.awake.windows() == 0
        with client.websocket_connect("/ws/v1/events") as window:
            assert window.receive_json()["type"] == "connection.ready"
            assert windows_become(1)
        assert windows_become(0)
        assert stopped == []
    assert stopped == [1]


def test_activity_does_not_name_it(monkeypatch: pytest.MonkeyPatch) -> None:
    """It is no work: neither the question at closing nor an update waits for it."""
    from fastapi.testclient import TestClient
    from nanomuckd import app as service

    client = TestClient(service.app)
    before = client.get("/api/v1/activity").json()["reasons"]
    monkeypatch.setattr(module.awake, "_process", Holder())
    assert client.get("/api/v1/activity").json()["reasons"] == before


def test_the_questions_the_window_repeats_by_itself_do_not_keep_linux_awake(pc: Pc) -> None:
    """Magic is broken for good and the window stays open: it asks again every 15 seconds, and each
    time the other nine tools answer."""
    class Tools(FakeToolchain):
        async def status(self) -> Any:
            pc.awake.used("NanoMuck")
            return await super().status()

    tools = Tools(tool_status(silent=("magic",)))
    app = FastAPI()
    app.include_router(build_router(
        FakeRuntime(), FakeSetup(), tools, FakeProjects(), pdk_installation=FakePdk()))
    client = TestClient(app)

    def ask(**query: Any) -> int:
        assert client.get("/api/v1/readiness", params={"refresh": True, **query}).status_code == 200
        return pc.after(0)

    assert ask(byItself=True) == 0                   # it does not start the program either
    assert ask() == 1                                # a person looks
    held = [(pc.after(15), ask(byItself=True))[1] for _ in range(44)]      # 11 minutes
    assert held[:39] == [1] * 39 and held[39:] == [0] * 5
    assert tools.calls == 46 and len(pc.started) == 1
    assert ask() == 1                                # Check again counts
