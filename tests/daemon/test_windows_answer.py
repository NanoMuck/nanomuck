"""Right after the start of the service Windows may not have said yet which Linux it has. A run that
a person started waits for that answer; a view does not. No wsl.exe is started."""

from __future__ import annotations

import asyncio
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from nanomuckd.adapters.icarus import IcarusAdapter
from nanomuckd.adapters.monte_carlo import MonteCarloAdapter
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import wsl
from nanomuckd.runtime.base import (
    ProcessResult,
    RuntimeUnavailable,
    ToolAnswer,
    a_person_started,
    waits_for_the_system,
)
from nanomuckd.runtime.suite import SuiteRuntime, project_suite
from nanomuckd.runtime.wsl import WslRuntime


class Windows:
    """The list of the Linux environments, known only when the test says so."""

    def __init__(self) -> None:
        self.list: list[str] | None = None
        self.asked = 0

    def names(self) -> list[str] | None:
        self.asked += 1
        return self.list

    last = known = names

    def lists(self, name: str) -> bool:
        return name in (self.list or ())


@pytest.fixture
def windows(monkeypatch) -> Windows:
    found = Windows()
    monkeypatch.setattr(wsl, "_distributions", found)
    monkeypatch.setattr(wsl, "WINDOWS_PAUSE", 0.01)

    async def start(*command: str, **_: object) -> SimpleNamespace:
        words = command[command.index("--exec") + 1:]
        parts = [b"ngspice-46\n", b""]

        async def read(_: int = 0) -> bytes:
            return parts.pop(0)

        async def communicate() -> tuple[bytes, None]:
            return (b"/mnt/c/project" if words[0] == "wslpath" else b"ngspice-46"), None

        async def wait() -> int:
            return 0

        return SimpleNamespace(pid=0, returncode=0, communicate=communicate, wait=wait,
                               kill=lambda: None, stdout=SimpleNamespace(read=read))

    monkeypatch.setattr(wsl.asyncio, "create_subprocess_exec", start)
    return found


async def waits(windows: Windows, question) -> asyncio.Task:  # noqa: ANN001
    with a_person_started():
        task = asyncio.create_task(question)
    await asyncio.sleep(0.3)
    assert not task.done(), "Windows has not said anything yet"
    assert windows.asked > 1
    return task


async def test_a_monte_carlo_run_right_after_the_start_waits_for_windows(windows) -> None:
    adapter = MonteCarloAdapter(SuiteRuntime(WslRuntime("NanoMuck")), ProjectService())
    asked = await waits(windows, adapter.probe())
    windows.list = ["NanoMuck"]
    tool = await asyncio.wait_for(asked, 5)
    assert tool.available and tool.version == "ngspice-46"


async def test_a_program_waits_too_and_a_stop_ends_the_waiting(windows, tmp_path: Path) -> None:
    runtime, lines = WslRuntime("NanoMuck"), []

    async def said(line: str) -> None:
        lines.append(line)

    cancel = asyncio.Event()
    run = await waits(windows, runtime.run(["ngspice"], tmp_path, said, cancel))
    cancel.set()
    assert await asyncio.wait_for(run, 5) == ProcessResult(-1, cancelled=True)

    run = await waits(windows, runtime.run(["ngspice"], tmp_path, said, asyncio.Event()))
    terminal = await waits(windows, runtime.spawn(["bash"], tmp_path))
    windows.list = ["NanoMuck"]
    assert await asyncio.wait_for(run, 5) == ProcessResult(0)
    assert (await asyncio.wait_for(terminal, 5)).returncode == 0
    assert lines == ["ngspice-46"], "whoever reads the output gets the program's own lines only"


async def test_an_answer_of_no_is_said_at_once(windows, tmp_path: Path) -> None:
    windows.list = ["Ubuntu"]
    runtime, began = WslRuntime("NanoMuck"), time.monotonic()
    assert await runtime.tool_version("ngspice") is None
    with pytest.raises(RuntimeUnavailable, match="is not installed"):
        await runtime.run(["ngspice"], tmp_path, None, asyncio.Event())
    assert time.monotonic() - began < 1 and windows.asked <= 3


async def test_the_waiting_has_an_end_and_says_what_is_missing(windows, monkeypatch,
                                                               tmp_path: Path) -> None:
    monkeypatch.setattr(wsl, "WINDOWS_PATIENCE", 0.1)
    runtime = WslRuntime("NanoMuck")
    with a_person_started():
        assert await runtime.tool_version("ngspice") is None
        with pytest.raises(RuntimeUnavailable, match="Windows has not said yet whether 'NanoMuck'"):
            await runtime.run(["ngspice"], tmp_path, None, asyncio.Event())
    assert windows.asked > 2


async def test_all_questions_of_one_start_wait_together(windows, monkeypatch) -> None:
    """Icarus asks for two tools: each had a full wait of its own, and the button did nothing."""
    monkeypatch.setattr(wsl, "WINDOWS_PATIENCE", 0.3)
    runtime = SuiteRuntime(WslRuntime("NanoMuck"))
    with a_person_started():
        tool = await IcarusAdapter(runtime, ProjectService()).probe()
        assert tool.detail == "Icarus gave no answer. Linux may be busy. Try again."
        assert windows.asked > 3
        for again in range(3):
            asked = windows.asked
            if again < 2:
                assert (await runtime.answered_status()).status == "unknown"
            else:
                with a_person_started():  # a job of the same run
                    assert (await runtime.answered_status()).status == "unknown"
            assert windows.asked == asked + 1, "the time is used up: one look and no waiting"
        asked = windows.asked
        assert (await runtime.answered_status(0.2)).status == "unknown"
        assert windows.asked > asked + 1, "a limit that is asked for counts from now"
    asked = windows.asked
    with a_person_started():  # the next press of the button
        assert (await runtime.answered_status()).status == "unknown"
    assert windows.asked > asked + 1


async def test_questions_at_the_same_time_wait_together_too(windows, monkeypatch) -> None:
    monkeypatch.setattr(wsl, "WINDOWS_PATIENCE", 0.3)
    runtime = WslRuntime("NanoMuck")
    with a_person_started():
        first = asyncio.create_task(runtime.answered_status())
        await asyncio.sleep(0.2)
        second = asyncio.create_task(runtime.answered_status())
    assert (await first).status == "unknown"
    asked = windows.asked
    assert (await second).status == "unknown"
    assert windows.asked <= asked + 1


async def test_icarus_asks_for_its_second_program_only_when_the_first_is_there() -> None:
    asked = []

    async def tool_answer(name: str) -> ToolAnswer:
        asked.append(name)
        return ToolAnswer("no_answer")

    tool = await IcarusAdapter(SimpleNamespace(tool_answer=tool_answer), None).probe()
    assert (asked, tool.state) == (["iverilog"], "no_answer")


async def test_a_run_of_a_project_is_one_that_a_person_started(tmp_path: Path) -> None:
    """Also in its own task, which goes on when the request that made it has its answer."""
    class Jobs:
        @project_suite
        async def create(self, project) -> asyncio.Task:  # noqa: ANN001
            async def later() -> bool:
                await asyncio.sleep(0.01)
                return waits_for_the_system()

            assert waits_for_the_system()
            return asyncio.create_task(later())

    assert await (await Jobs().create(SimpleNamespace(root=str(tmp_path))))
    assert not waits_for_the_system()


async def test_the_end_of_the_service_ends_the_waiting(windows) -> None:
    asked = await waits(windows, WslRuntime("NanoMuck").tool_version("ngspice"))
    wsl.end_questions()
    assert await asyncio.wait_for(asked, 5) is None


async def test_a_view_does_not_wait_for_windows(windows, monkeypatch, tmp_path: Path) -> None:
    """Nobody sees a log there or can stop it, and the window has few lines to the service."""
    monkeypatch.setattr(wsl, "WINDOWS_PAUSE", 30)
    runtime = SuiteRuntime(WslRuntime("NanoMuck"))

    async def look() -> None:
        assert (await runtime.tool_answer("ngspice")).state == "no_answer"
        assert not (await MonteCarloAdapter(runtime, ProjectService()).probe()).available
        for question in (runtime.run_read_only(["awk"], tmp_path, None, asyncio.Event()),
                         runtime.run(["awk"], tmp_path, None, asyncio.Event()),
                         runtime.spawn(["bash"], tmp_path)):
            with pytest.raises(RuntimeUnavailable, match="Windows has not said yet"):
                await question

    await asyncio.wait_for(look(), 5)


async def test_a_tool_that_the_project_names_waits_too(windows, monkeypatch) -> None:
    from nanomuckd.runtime import suite

    monkeypatch.setattr(suite, "_selection", SimpleNamespace(
        get=lambda: (None, {"tools": {"ngspice": {"version": "auto"}}}, {})))
    asked = await waits(windows, SuiteRuntime(WslRuntime("NanoMuck")).tool_answer("ngspice"))
    windows.list = ["NanoMuck"]
    assert await asyncio.wait_for(asked, 5) == ToolAnswer("ready", "ngspice-46")
