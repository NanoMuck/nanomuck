"""The browser tests' second service (app/e2e/standin_service.py) must be unable to run anything:
it stands where a ready runtime would, on a PC that may have a real one."""

from __future__ import annotations

import asyncio
import importlib.util
import os
import subprocess
from pathlib import Path
from types import ModuleType

import nanomuckd.readiness as readiness
import nanomuckd.runtime as package
import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "app" / "e2e" / "standin_service.py"


def load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("standin_service", SCRIPT)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def started(monkeypatch: pytest.MonkeyPatch) -> list[object]:
    """Whatever the guard lets through lands here: nothing real can start in these tests."""
    seen: list[object] = []

    def record(self, args, *_rest, **_options):  # type: ignore[no-untyped-def]
        self._child_created = False
        seen.append(args)

    monkeypatch.setattr(subprocess.Popen, "__init__", record)
    load().forbid_wsl()
    return seen


@pytest.mark.parametrize("command", [
    ["wsl.exe", "--list", "--quiet"], ["wsl", "-d", "NanoMuck"], "wsl.exe --status",
    ["C:\\Windows\\System32\\WSL.EXE", "--version"], [Path("/mnt/c/Windows/System32/wsl.exe")],
])
def test_every_way_of_starting_wsl_is_refused(started: list[object], command: object) -> None:
    with pytest.raises(FileNotFoundError):
        subprocess.Popen(command)  # type: ignore[call-overload]
    with pytest.raises(FileNotFoundError):
        subprocess.Popen(["harmless"], executable="wsl.exe")
    assert started == []


def test_other_programs_are_left_alone(started: list[object]) -> None:
    subprocess.Popen(["git", "wsl.exe"])
    assert started == [["git", "wsl.exe"]]


def test_the_stand_in_runtime_runs_nothing(monkeypatch: pytest.MonkeyPatch,
                                           tmp_path: Path) -> None:
    for owner, name in ((package, "detect_runtime"), (package, "WslSetupManager"),
                        (readiness.SystemHost, "wsl"), (readiness.SystemHost, "virtualization")):
        monkeypatch.setattr(owner, name, getattr(owner, name))  # put back after the test
    load().replace_the_runtime()
    runtime = package.detect_runtime()
    assert runtime.status().status == "available"
    for call in (runtime.run(["true"], Path("."), None, None), runtime.spawn(["true"], Path("."))):
        with pytest.raises(package.RuntimeUnavailable):
            asyncio.run(call)
    # A recorded answer is told, and still no process starts.
    def no_process(self, *_args, **_options):  # type: ignore[no-untyped-def]
        self._child_created = False
        raise AssertionError("a process was started")

    monkeypatch.setattr(subprocess.Popen, "__init__", no_process)
    (tmp_path / ".wafersmith").mkdir()
    (tmp_path / ".wafersmith" / "stand-in.json").write_text(
        '{"seconds": 0, "lines": ["%Error: a.sv:1: no"], "exit": 1}', encoding="utf-8")
    said: list[str] = []

    async def keep(line: str) -> None:
        said.append(line)

    assert asyncio.run(runtime.run(["true"], tmp_path, keep, None)).returncode == 1
    assert said == ["%Error: a.sv:1: no"]
    setup = package.WslSetupManager()
    with pytest.raises(package.RuntimeSetupError):
        asyncio.run(setup.start(None))
    assert "stand-in" in setup.status().distributionName


def test_the_stand_in_never_uses_the_persons_profile(monkeypatch: pytest.MonkeyPatch,
                                                      tmp_path: Path) -> None:
    for name in ("LOCALAPPDATA", "NANOMUCK_SETTINGS_DIR", "NANOMUCK_WSL_DISTRO",
                 "NANOMUCK_PDK_ROOT", "PDK_ROOT"):
        monkeypatch.setenv(name, "the person's own")
    monkeypatch.setenv("NANOMUCK_SETTINGS_DIR", str(tmp_path))
    load().use_a_private_profile()
    for name in ("LOCALAPPDATA", "NANOMUCK_SETTINGS_DIR"):
        assert Path(os.environ[name]).is_relative_to(tmp_path.resolve() / "stand-in")
    assert os.environ["NANOMUCK_WSL_DISTRO"] == "NanoMuck-e2e-not-installed"
    assert "PDK_ROOT" not in os.environ


def test_the_first_browser_test_service_has_a_private_profile() -> None:
    """The service Playwright starts inherits the caller's environment, so the config must give it
    its own LOCALAPPDATA and settings folder (npm run e2e on a PC with NanoMuck installed)."""
    config = (SCRIPT.parent.parent / "playwright.config.ts").read_text(encoding="utf-8")
    first = config.split("webServer: [", 1)[1].split("url:", 1)[0]
    assert "-m nanomuckd --port" in first
    assert "LOCALAPPDATA: profile" in first
    assert 'NANOMUCK_SETTINGS_DIR: join(profile, "settings")' in first
    assert 'mkdtempSync(join(tmpdir(), "nanomuck-e2e-profile-"))' in config

