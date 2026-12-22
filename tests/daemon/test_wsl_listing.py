"""A Windows PC that is slow to list its Linux environments must never read as one without them.

No wsl.exe is started: its answers are given by the tests."""

from __future__ import annotations

import subprocess
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from nanomuckd.models import RuntimeSetupRequest
from nanomuckd.runtime import WslSetupManager, wsl
from nanomuckd.runtime.wsl import DistributionList, WslRuntime


def answers(monkeypatch: pytest.MonkeyPatch, run) -> list[float]:  # noqa: ANN001
    asked: list[float] = []

    def fake(*_: object, **options: object) -> SimpleNamespace:
        asked.append(float(options["timeout"]))  # type: ignore[arg-type]
        return run()

    monkeypatch.setattr(wsl.subprocess, "run", fake)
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
