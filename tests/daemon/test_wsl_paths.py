"""One failed question to WSL must not end a chip build: the path of a folder is asked for again."""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest
from nanomuckd.runtime import wsl
from nanomuckd.runtime.base import RuntimeUnavailable
from nanomuckd.runtime.wsl import WslRuntime


def runtime_that_answers(monkeypatch: pytest.MonkeyPatch, answers: list[tuple[int, str]]
                         ) -> tuple[WslRuntime, list[list[str]]]:
    asked: list[list[str]] = []

    async def capture(self: WslRuntime, command: list[str],
                      limit: float | None = None) -> tuple[int, str]:
        asked.append(command)
        return answers[len(asked) - 1]

    monkeypatch.setattr(WslRuntime, "_capture", capture)
    monkeypatch.setattr(wsl, "PATH_RETRY_PAUSES", (0, 0, 0))
    return WslRuntime("NanoMuck-e2e-not-installed"), asked


def test_a_refused_path_is_asked_for_again(
        monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    runtime, asked = runtime_that_answers(
        monkeypatch, [(1, "Wsl/Service/E_UNEXPECTED"), (0, ""), (0, "/mnt/c/design")])
    assert asyncio.run(runtime._linux_path(tmp_path)) == "/mnt/c/design"
    assert len(asked) == 3


def test_an_answer_is_not_asked_for_twice(
        monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    runtime, asked = runtime_that_answers(monkeypatch, [(0, "/mnt/c/design")])
    assert asyncio.run(runtime._linux_path(tmp_path)) == "/mnt/c/design"
    assert len(asked) == 1


def test_the_message_says_what_wsl_answered(
        monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    runtime, asked = runtime_that_answers(
        monkeypatch, [(1, "Wsl/Service/E_UNEXPECTED")] * 4)
    with pytest.raises(RuntimeUnavailable, match=r"into WSL: .*\(Wsl/Service/E_UNEXPECTED\)"):
        asyncio.run(runtime._linux_path(tmp_path))
    assert len(asked) == 4
