from __future__ import annotations

import asyncio
import base64
import itertools
import json
import os
import re
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

import pytest
from nanomuckd.models import RuntimeSetupRequest, RuntimeStatus
from nanomuckd.readiness import ReadinessService, SystemHost, WindowsInfo
from nanomuckd.runtime import ProcessResult, Runtime, WslSetupManager
from nanomuckd.runtime.drives import GIB, MIB, setup_drives
from nanomuckd.runtime.setup import (
    VIRTUALIZATION_OFF,
    RuntimeSetupError,
    windows_started_at,
)
from nanomuckd.runtime.stops import (
    NO_LOG,
    UNKNOWN_CAUSE,
    WINDOWS_STEPS,
    why_it_stopped,
)
from nanomuckd.runtime.wsl import _decode_windows_output, _version_line
from nanomuckd.toolchain import SAME_MOMENT, TOOLS, ToolchainService


class CompleteRuntime(Runtime):
    def status(self) -> RuntimeStatus:
        return RuntimeStatus(type="linux", status="available", detail="ready")

    async def tool_version(self, executable: str) -> str | None:
        return f"{executable} test-version"

    async def run(
        self,
        command: list[str],
        cwd: Path,
        on_output: Callable[[str], Awaitable[None]],
        cancel: asyncio.Event,
    ) -> ProcessResult:
        return ProcessResult(returncode=0)


def test_wsl_setup_plan_uses_custom_location_and_transparent_commands(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("nanomuckd.runtime.setup.platform.system", lambda: "Windows")
    monkeypatch.setattr(WslSetupManager, "_wsl_installed", staticmethod(lambda: False))
    manager = WslSetupManager(tmp_path / "state")
    location = tmp_path / "managed-wsl"
    plan = manager.plan(RuntimeSetupRequest(installLocation=str(location)))

    assert plan.installLocation == str(location.resolve())
    assert plan.distributionName == "NanoMuck"
    distro_command = next(command for command in plan.commands if "--location" in command)
    assert distro_command[distro_command.index("--location") + 1] == str(location.resolve())
    assert distro_command[distro_command.index("--name") + 1] == "NanoMuck"
    assert ["wsl.exe", "--install", "--no-distribution", "--web-download"] in plan.commands
    # The default WSL version belongs to the person's other distributions.
    assert not any("--set-default-version" in command for command in plan.commands)


def test_wsl_setup_rejects_drive_root(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("nanomuckd.runtime.setup.platform.system", lambda: "Windows")
    manager = WslSetupManager()
    root = Path.cwd().anchor
    with pytest.raises(RuntimeSetupError, match="root of a drive"):
        manager.plan(RuntimeSetupRequest(installLocation=root))


async def test_toolchain_reports_all_real_tool_boundaries() -> None:
    status = await ToolchainService(CompleteRuntime()).status()
    assert status.ready
    assert {tool.id for tool in status.tools} == {spec[0] for spec in TOOLS}
    assert {tool.domain for tool in status.tools} == {
        "digital",
        "mixed_signal",
        "analog",
        "verification",
    }


def test_windows_utf16_wsl_output_is_decoded() -> None:
    assert _decode_windows_output("NanoMuck\r\n".encode("utf-16-le")).strip() == "NanoMuck"


def test_version_line_ignores_nix_progress_and_banner_decoration() -> None:
    output = (
        "warning: cache is busy\n"
        "waiting for another Nix process\n"
        "******\n"
        "** ngspice-44 : Circuit level simulation program\n"
    )
    assert _version_line(output) == "ngspice-44 : Circuit level simulation program"
    # Debian leaves the last pair of brackets empty.
    assert _version_line("Icarus Verilog version 12.0 (stable) ()\n\nCopyright") == (
        "Icarus Verilog version 12.0 (stable)")


class WslRuntime(CompleteRuntime):
    def __init__(self, files: dict[str, str]) -> None:
        self.files = files

    def status(self) -> RuntimeStatus:
        return RuntimeStatus(type="wsl", status="available", detail="ready")

    async def read_text(self, path: str, limit: int = 65536) -> str | None:
        return self.files.get(path)


async def test_toolchain_reports_runtime_settings_an_old_install_lacks() -> None:
    old = await ToolchainService(WslRuntime({"/proc/swaps": "/dev/sdc partition 2097152"})).status()
    assert [(check.id, check.ok) for check in old.checks] == [("oom_policy", False),
                                                             ("swap", False)]
    # The button reads "Repair / verify" or "Repair (re-run setup)": the sentence fits both.
    assert all("Open Runtime Setup and choose Repair to " in check.detail for check in old.checks)
    repaired = await ToolchainService(WslRuntime({
        "/etc/systemd/system.conf.d/siliconbench.conf": "[Manager]\nDefaultOOMPolicy=continue\n",
        "/proc/swaps": "/var/lib/siliconbench/swapfile file 8388604 0 -3\n"})).status()
    assert all(check.ok for check in repaired.checks)
    assert (await ToolchainService(CompleteRuntime()).status()).checks == []   # native Linux


class SlowRuntime(CompleteRuntime):
    def __init__(self) -> None:
        self.asked: list[str] = []
        self.answer = asyncio.Event()

    async def tool_version(self, executable: str) -> str | None:
        self.asked.append(executable)
        await self.answer.wait()
        return "1.0"


async def _until_asked(runtime: SlowRuntime, count: int) -> None:
    async with asyncio.timeout(5):
        while len(runtime.asked) < count:
            await asyncio.sleep(0.01)


async def test_the_tools_are_asked_once_when_two_views_open_together() -> None:
    # The list of tools and the readiness check: 30 programs started for one opened project.
    runtime = SlowRuntime()
    service = ToolchainService(runtime)
    first, second = (asyncio.create_task(service.status()) for _ in range(2))
    await _until_asked(runtime, len(TOOLS))
    first.cancel()          # the window went on; the other view still gets its answer
    await asyncio.sleep(0.05)
    runtime.answer.set()
    assert (await second).ready
    assert sorted(runtime.asked) == sorted(spec[0] for spec in TOOLS)
    with pytest.raises(asyncio.CancelledError):
        await first
    # An answer that was given is not kept: a tool may have been installed since.
    assert (await service.status()).ready
    assert len(runtime.asked) == 2 * len(TOOLS)


async def test_who_asks_about_the_tools_later_gets_a_newer_answer(
        monkeypatch: pytest.MonkeyPatch) -> None:
    runtime, now = SlowRuntime(), [100.0]
    monkeypatch.setattr("nanomuckd.toolchain.monotonic", lambda: now[0])
    service = ToolchainService(runtime)
    early = asyncio.create_task(service.status())
    await _until_asked(runtime, len(TOOLS))
    now[0] += SAME_MOMENT + 0.1
    late = asyncio.create_task(service.status())
    await _until_asked(runtime, 2 * len(TOOLS))
    runtime.answer.set()
    assert (await early).ready and (await late).ready


# --- INS-1 / ONBOARD-001 ----------------------------------------------------------------------
# The setup record is "ready" only after a completed setup run or an explicit verification that
# passed. A distribution that merely exists used to be reported ready.

RECORD_FIELDS = dict(
    platform="windows", supported=True, wslInstalled=True, distributionInstalled=True,
    distributionName="NanoMuck", installLocation="D:\\NanoMuck", progress=1,
    detail="WSL2 and the open-source EDA toolchain are ready.", commands=[], logs=["line"],
    error=None, updatedAt=datetime.now(UTC).isoformat())


class Pc(SystemHost):
    """The drives of a PC; the folders are the real ones of the test. ``wsl_there``: what WSL says
    of itself, None while it gives no answer."""

    def __init__(self, temporary: str = "C:\\Temp", wsl_there: bool | None = True,
                 **free: int) -> None:
        self.free, self.temporary, self.wsl_there = {"C": 200 * GIB, **free}, temporary, wsl_there

    def wsl(self) -> tuple[bool | None, str | None]:
        return self.wsl_there, None

    def windows_info(self) -> WindowsInfo:
        return WindowsInfo("11", "10.0.22631", 22631, "Professional")

    def virtualization(self) -> tuple[bool | None, str]:
        return True, "a hypervisor is running"

    def fixed_drives(self) -> list[str]:
        return [f"{letter}:\\" for letter in sorted(self.free)]

    def windows_folder(self) -> str:
        return "C:\\Windows"

    def temporary_folder(self) -> str:
        return self.temporary

    def disk_free(self, path: str) -> int | None:
        return self.free.get(path[:1].upper(), 200 * GIB)


def manager_for(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, *, distribution: bool | None,
                wsl: bool = True, pc: Pc | None = None) -> WslSetupManager:
    """A setup manager on Windows whose WSL answers as given; no wsl.exe is started."""
    class FakeWsl:
        def __init__(self, distribution_name: str | None = None) -> None:
            self.distribution = "NanoMuck"

        def status(self) -> RuntimeStatus:
            return RuntimeStatus(type="wsl", status="unknown" if distribution is None else
                                 "available" if distribution else "not_configured", detail="fake")

    monkeypatch.setattr("nanomuckd.runtime.setup.platform.system", lambda: "Windows")
    monkeypatch.setattr("nanomuckd.runtime.setup.WslRuntime", FakeWsl)
    monkeypatch.setattr(WslSetupManager, "_wsl_installed", staticmethod(lambda: wsl))
    monkeypatch.setattr("nanomuckd.runtime.setup.time.sleep", lambda _: None)
    monkeypatch.setattr("nanomuckd.runtime.setup.this_pc", lambda: pc or Pc())
    windows_started(monkeypatch, datetime.now(UTC) - timedelta(days=1))
    return WslSetupManager(tmp_path)


def check_beside(manager: WslSetupManager, pc: Pc) -> ReadinessService:
    """The real check of the PC beside the real setup. Its clock stands still."""
    return ReadinessService(None, manager, None, None, host=pc, clock=lambda: 1000.0)


def windows_started(monkeypatch: pytest.MonkeyPatch, moment: datetime,
                    virtualization_off: bool = False) -> None:
    monkeypatch.setattr("nanomuckd.runtime.setup.windows_started_at", lambda: moment)
    monkeypatch.setattr("nanomuckd.runtime.setup.virtualization_is_off",
                        lambda: virtualization_off)


def write_record(manager: WslSetupManager, content: str | dict | None) -> None:
    manager.state_root.mkdir(parents=True, exist_ok=True)
    if content is None:
        return
    text = content if isinstance(content, str) else json.dumps(content)
    manager.state_path.write_text(text, encoding="utf-8")


def record(**changes: object) -> dict:
    return {**RECORD_FIELDS, **changes}


UNREADABLE_RECORDS = [
    None, "", "   \n", "{", '{"status": "ins', "not json at all", "[]", '"ready"', "null", "42",
    '{"status": 7}', '{"status": ["ready"]}', '{"status": "bogus"}', '{"progress": "lots"}',
    '{"status": "ready", "progress": 7}', '{"status": "ready", "progress": "x"}',
    '{"commands": "oops"}', '{"updatedAt": "yesterday-ish"}', '{"detail": 5}',
    '{"status": "ready", "logs": "not a list"}',
]


@pytest.mark.parametrize("content", UNREADABLE_RECORDS)
def test_a_distribution_without_a_usable_record_is_not_reported_ready(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch, content: str | None) -> None:
    manager = manager_for(monkeypatch, tmp_path, distribution=True)
    write_record(manager, content)
    state = manager.status()                           # must not raise on any content
    assert state.status == "not_started" and state.progress == 0
    assert state.distributionInstalled is True and state.wslInstalled is True
    assert "exists, but its tools have not been verified" in state.detail
    assert "Verify" in state.detail
    assert state.error is None


def test_a_damaged_record_is_named_in_the_detail_but_a_missing_one_is_not(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    manager = manager_for(monkeypatch, tmp_path, distribution=True)
    assert "saved setup record" not in manager.status().detail             # nothing recorded yet
    write_record(manager, "[]")
    assert "saved setup record does not have the expected shape" in manager.status().detail
    write_record(manager, '{"status": 7}')
    assert "wrong type" in manager.status().detail
    write_record(manager, '{"status": "ready", "progress": "x"}')
    assert "wrong type" in manager.status().detail                  # a ready claim is ignored too


def test_reading_the_status_never_writes_the_record(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    manager = manager_for(monkeypatch, tmp_path / "fresh", distribution=True)
    for _ in range(3):
        manager.status()
    assert not manager.state_path.exists()


def test_a_not_started_record_stays_not_started_with_the_distribution_present(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    manager = manager_for(monkeypatch, tmp_path, distribution=True)
    write_record(manager, record(status="not_started", progress=0, detail="Choose a folder."))
    state = manager.status()
    assert state.status == "not_started" and state.distributionInstalled
    assert "have not been verified" in state.detail          # the record's own text is replaced


def test_a_failed_record_stays_failed_even_with_the_distribution_present(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    manager = manager_for(monkeypatch, tmp_path, distribution=True)
    write_record(manager, record(status="failed", progress=0, error="provisioning failed",
                                 detail="Runtime setup failed."))
    state = manager.status()
    assert state.status == "failed" and state.error == "provisioning failed"
    assert state.distributionInstalled


def test_a_record_of_a_completed_run_is_ready_while_the_distribution_exists(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    manager = manager_for(monkeypatch, tmp_path, distribution=True)
    write_record(manager, record(status="ready"))
    state = manager.status()
    assert state.status == "ready" and state.progress == 1
    assert state.installLocation == "D:\\NanoMuck" and state.logs == ["line"]


def test_a_ready_record_is_not_believed_once_the_distribution_is_gone(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    manager = manager_for(monkeypatch, tmp_path, distribution=False)
    write_record(manager, record(status="ready", distributionInstalled=True))
    state = manager.status()
    assert state.status == "not_started" and state.progress == 0
    assert state.distributionInstalled is False
    assert "no longer installed" in state.detail and "Install runtime" in state.detail
    assert state.installLocation == "D:\\NanoMuck"      # where it used to be stays visible


def test_while_windows_is_slow_to_answer_the_record_stands(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Otherwise a busy PC would be offered an installation over the environment it has."""
    manager = manager_for(monkeypatch, tmp_path, distribution=None, wsl=False)
    write_record(manager, record(status="ready", distributionInstalled=True))
    state = manager.status()
    assert state.status == "ready" and state.distributionInstalled and state.wslInstalled
    manager.state_path.unlink()
    assert manager.status().distributionInstalled is False


def test_without_a_distribution_the_other_records_are_kept(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    manager = manager_for(monkeypatch, tmp_path, distribution=False, wsl=False)
    assert manager.status().status == "not_started"
    assert manager.status().detail.startswith("Choose where")
    write_record(manager, record(status="reboot_required", distributionInstalled=False,
                                 wslInstalled=False, progress=0.2, detail="Restart Windows."))
    state = manager.status()
    assert state.status == "reboot_required"
    assert state.detail == "Restart Windows. Choose Restart, not Shut down."
    assert state.wslInstalled is False and state.distributionInstalled is False


def test_wsl_is_installed_when_it_lists_the_distribution_even_if_status_says_otherwise(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    manager = manager_for(monkeypatch, tmp_path, distribution=True, wsl=False)
    assert manager.status().wslInstalled is True


def test_an_active_record_nobody_is_running_becomes_an_interrupted_run(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    manager = manager_for(monkeypatch, tmp_path, distribution=True)
    fresh = datetime.now(UTC) - timedelta(minutes=5)
    stale = datetime.now(UTC) - timedelta(hours=3)
    write_record(manager, record(status="installing_toolchain", progress=0.6,
                                 updatedAt=fresh.isoformat()))
    assert manager.status().status == "installing_toolchain"       # still moving
    write_record(manager, record(status="installing_toolchain", progress=0.6,
                                 updatedAt=stale.isoformat()))
    state = manager.status()
    assert state.status == "failed" and "interrupted" in state.detail
    assert "Resume setup" in state.detail and state.error
    # A run of this daemon that is still alive is never called interrupted.
    manager._task = SimpleNamespace(done=lambda: False)  # type: ignore[assignment]
    assert manager.status().status == "installing_toolchain"
    manager._task = None
    # The same for a record that has no time zone, written by an older script.
    write_record(manager, record(status="verifying", updatedAt=stale.replace(tzinfo=None)
                                 .isoformat()))
    assert manager.status().status == "failed"


# The racing read of the audit: setup-wsl.ps1 replaces the record by deleting and moving a file,
# so a read can meet a missing or half-written file. Each case below completes the file during
# the short pause the reader takes before it looks again.

def finish_on_first_pause(monkeypatch: pytest.MonkeyPatch, manager: WslSetupManager,
                          final: dict) -> list[int]:
    pauses: list[int] = []

    def pause(_: float) -> None:
        pauses.append(1)
        manager.state_path.write_text(json.dumps(final), encoding="utf-8")

    monkeypatch.setattr("nanomuckd.runtime.setup.time.sleep", pause)
    return pauses


def test_a_read_that_meets_a_half_written_record_looks_again_and_reports_the_real_state(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    manager = manager_for(monkeypatch, tmp_path, distribution=True)
    complete = record(status="installing_toolchain", progress=0.6,
                      detail="Installing LibreLane.")
    write_record(manager, json.dumps(complete)[:45])                # a partial file
    pauses = finish_on_first_pause(monkeypatch, manager, complete)
    state = manager.status()
    assert pauses == [1]
    assert state.status == "installing_toolchain" and state.detail == "Installing LibreLane."


def test_a_read_that_meets_a_missing_record_while_a_replace_is_under_way_looks_again(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    manager = manager_for(monkeypatch, tmp_path, distribution=True)
    (tmp_path / "runtime-setup.json.tmp").write_text("{}", encoding="utf-8")   # the writer's file
    pauses = finish_on_first_pause(monkeypatch, manager, record(status="ready"))
    state = manager.status()
    assert pauses == [1] and state.status == "ready"
    # Without a replace under way, a missing record is simply nothing recorded: no waiting.
    quiet = manager_for(monkeypatch, tmp_path / "quiet", distribution=True)
    monkeypatch.setattr("nanomuckd.runtime.setup.time.sleep",
                        lambda _: pytest.fail("waited for a record nobody is writing"))
    assert quiet.status().status == "not_started"


def test_a_record_that_stays_half_written_is_never_taken_for_ready(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    manager = manager_for(monkeypatch, tmp_path, distribution=True)
    pauses: list[int] = []
    monkeypatch.setattr("nanomuckd.runtime.setup.time.sleep", lambda _: pauses.append(1))
    write_record(manager, '{"status": "ready", "progress": 1, "detail": "WSL2 and the open-so')
    state = manager.status()
    assert len(pauses) == 2                              # three looks, then it gives up
    assert state.status == "not_started" and "have not been verified" in state.detail
    assert "complete JSON" in state.detail


# An explicit verification that passed is the other way the record becomes ready.

def test_a_verification_that_passed_is_recorded_and_survives_a_restart(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    manager = manager_for(monkeypatch, tmp_path, distribution=True)
    write_record(manager, record(status="not_started", progress=0, commands=[["wsl.exe"]],
                                 logs=["earlier log"]))
    verified = manager.record_verified("Verified 2026-11-23 12:00 UTC: all 10 tools answered.")
    assert verified.status == "ready" and verified.progress == 1 and verified.error is None
    assert verified.detail.startswith("Verified 2026-11-23")
    assert verified.installLocation == "D:\\NanoMuck"
    assert verified.commands == [["wsl.exe"]] and verified.logs == ["earlier log"]
    # A fresh manager (a restarted daemon) reads the same answer from the record.
    again = manager_for(monkeypatch, tmp_path, distribution=True).status()
    assert again.status == "ready" and again.detail == verified.detail
    assert not list(tmp_path.glob("*.tmp"))                        # replaced atomically


def test_a_verification_cannot_be_recorded_without_a_distribution_or_during_setup(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    gone = manager_for(monkeypatch, tmp_path / "gone", distribution=False)
    with pytest.raises(RuntimeSetupError, match="nothing to verify"):
        gone.record_verified("x")
    assert not gone.state_path.exists()
    busy = manager_for(monkeypatch, tmp_path / "busy", distribution=True)
    write_record(busy, record(status="installing_distribution", progress=0.3))
    with pytest.raises(RuntimeSetupError, match="running"):
        busy.record_verified("x")
    assert json.loads(busy.state_path.read_text())["status"] == "installing_distribution"


# --- Restart, power cut, and what is asked while setup works (first-run setup) -------------------


def test_a_restart_that_is_still_to_come_and_one_that_happened(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    manager = manager_for(monkeypatch, tmp_path, distribution=False, wsl=False)
    asked = datetime.now(UTC) - timedelta(minutes=10)
    write_record(manager, record(status="reboot_required", distributionInstalled=False,
                                 detail="Windows enabled WSL components.",
                                 updatedAt=asked.isoformat()))
    waiting = manager.status()
    assert waiting.windowsRestarted is False
    assert waiting.detail.endswith("Choose Restart, not Shut down.")

    windows_started(monkeypatch, asked + timedelta(minutes=5))
    after = manager.status()
    assert after.status == "reboot_required" and after.windowsRestarted is True
    assert after.detail == "Windows has restarted. Choose Resume setup to continue."

    windows_started(monkeypatch, asked + timedelta(minutes=5), virtualization_off=True)
    off = WslSetupManager(tmp_path).status()                # asked once per start of the service
    assert off.windowsRestarted is True and off.detail == VIRTUALIZATION_OFF
    assert manager.status().detail == after.detail


async def test_setup_learns_that_windows_restarted_since_it_asked(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Without it, a PC with virtualization off is asked for one restart after the other."""
    manager = manager_for(monkeypatch, tmp_path / "state", distribution=False, wsl=False)
    plans: list[dict] = []

    async def run(script: Path, encoded: str) -> None:
        plans.append(json.loads(base64.b64decode(encoded)))

    monkeypatch.setattr(manager, "_run_setup", run)
    request = RuntimeSetupRequest(installLocation=str(tmp_path / "linux"))
    for started in (datetime.now(UTC) - timedelta(days=1), datetime.now(UTC)):
        write_record(manager, record(
            status="reboot_required", distributionInstalled=False, installLocation=None,
            updatedAt=(datetime.now(UTC) - timedelta(minutes=10)).isoformat()))
        windows_started(monkeypatch, started)
        assert (await manager.start(request)).status == "starting"
        await manager._task                                             # type: ignore[misc]
    # Also when that setup ended without a word, or the script kept it in a record that failed.
    await manager.start(request)
    await manager._task                                                 # type: ignore[misc]
    write_record(manager, record(status="failed", distributionInstalled=False,
                                 installLocation=None, windowsRestarted=True))
    assert manager.status().windowsRestarted is True
    await manager.start(request)
    await manager._task                                                 # type: ignore[misc]
    assert [plan["restartedSinceRequest"] for plan in plans] == [False, True, True, True]
    # Tools that answer show that WSL works: the next restart is a new one.
    works = manager_for(monkeypatch, tmp_path / "state", distribution=True)
    write_record(works, record(status="failed", windowsRestarted=True))
    assert works.record_verified("Verified.").windowsRestarted is False


@pytest.mark.parametrize(("status", "words"), [
    ("starting", "checking Windows"), ("installing_wsl", "turning on or updating WSL"),
    ("installing_distribution", "downloading Ubuntu"),
    ("installing_toolchain", "installing the chip tools"), ("verifying", "checking everything")])
def test_an_interrupted_setup_names_its_step_in_the_words_of_the_window(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, status: str, words: str,
) -> None:
    manager = manager_for(monkeypatch, tmp_path, distribution=True)
    write_record(manager, record(
        status=status, updatedAt=(datetime.now(UTC) - timedelta(minutes=31)).isoformat()))
    state = manager.status()
    assert state.status == "failed"
    assert f"interrupted while it was {words} (last update" in state.detail


def test_setup_that_a_power_cut_ended_is_interrupted_at_once(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Not only after half an hour: nothing that ran before Windows started can still run."""
    manager = manager_for(monkeypatch, tmp_path, distribution=True)
    updated = datetime.now(UTC) - timedelta(minutes=5)
    write_record(manager, record(status="installing_toolchain", progress=0.6,
                                 updatedAt=updated.isoformat()))
    assert manager.status().status == "installing_toolchain" and manager.is_active()
    windows_started(monkeypatch, updated + timedelta(minutes=1))
    state = manager.status()
    assert state.status == "failed" and "interrupted" in state.detail and not manager.is_active()
    assert state.cause is None                          # the cause is known: it was interrupted


def test_while_setup_works_its_record_is_the_only_thing_that_is_read(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    manager = manager_for(monkeypatch, tmp_path, distribution=True)

    def asked(*_: object) -> None:
        raise AssertionError("WSL was asked while setup works on it")

    monkeypatch.setattr("nanomuckd.runtime.setup.WslRuntime.status", asked)
    monkeypatch.setattr(WslSetupManager, "_wsl_installed", staticmethod(asked))
    write_record(manager, record(status="installing_toolchain", progress=0.6))
    state = manager.status()
    assert state.status == "installing_toolchain" and state.distributionInstalled is True


def test_a_repair_that_outlived_its_service_does_not_hide_the_environment(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The app was closed and opened during an early step, whose record names no environment."""
    manager = manager_for(monkeypatch, tmp_path, distribution=True)
    write_record(manager, record(status="installing_wsl", distributionInstalled=False,
                                 wslInstalled=False))
    state = manager.status()
    assert state.status == "installing_wsl"
    assert state.distributionInstalled is True and state.wslInstalled is True


@pytest.mark.parametrize(("status", "active"), [
    ("ready", False), ("failed", False), ("reboot_required", False), ("verifying", True),
    ("not_started", True)])
def test_setup_is_over_once_the_script_has_said_its_last_word(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch, status: str, active: bool) -> None:
    """powershell.exe needs a moment more to end. The tools were "not checked" in that moment."""
    manager = manager_for(monkeypatch, tmp_path, distribution=True)
    manager._task = SimpleNamespace(done=lambda: False)  # type: ignore[assignment]
    write_record(manager, record(status=status))
    assert manager.is_active() is active
    write_record(manager, "{")                               # caught while it is being replaced
    assert manager.is_active() is True


@pytest.mark.parametrize(("last", "code", "status", "error", "cause"), [
    (None, 1, "failed", "Setup process exited with code 1", NO_LOG),      # blocked by a policy
    (dict(status="failed", error="This WSL is too old."), 1, "failed", "This WSL is too old.",
     None),
    (dict(status="reboot_required", error=None), 0, "reboot_required", None, None),
    (dict(status="ready", error=None), 0, "ready", None, None)])
async def test_the_last_word_of_the_script_stands(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch, last: dict | None, code: int,
        status: str, error: str | None, cause: str | None) -> None:
    manager = manager_for(monkeypatch, tmp_path / "state", distribution=False)
    ready = last is not None and last["status"] == "ready"

    async def wait() -> int:
        if last:
            write_record(manager, record(distributionInstalled=ready, **last))
        return code

    async def start_process(*_: object, **__: object) -> SimpleNamespace:
        return SimpleNamespace(wait=wait)

    monkeypatch.setattr("nanomuckd.runtime.setup.asyncio.create_subprocess_exec",
                        start_process)
    await manager.start(RuntimeSetupRequest(installLocation=str(tmp_path / "linux")))
    await manager._task                                                 # type: ignore[misc]
    state = manager_for(monkeypatch, tmp_path / "state", distribution=ready).status()
    assert (state.status, state.error, state.cause) == (status, error, cause)


@pytest.mark.parametrize("content", UNREADABLE_RECORDS)
def test_a_record_that_cannot_be_used_is_not_setup_at_work(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch, content: str | None) -> None:
    manager = manager_for(monkeypatch, tmp_path, distribution=False)
    write_record(manager, content)
    assert manager.is_active() is False


def test_the_tools_are_not_started_while_setup_works(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from fastapi.testclient import TestClient
    from nanomuckd import app as daemon

    manager = manager_for(monkeypatch, tmp_path, distribution=True)
    asked: list[int] = []

    async def status() -> object:
        asked.append(1)
        return ToolchainService.not_checked("probed")

    monkeypatch.setattr(daemon, "runtime_setup", manager)
    monkeypatch.setattr(daemon.toolchain, "status", status)
    client = TestClient(daemon.app)
    write_record(manager, record(status="installing_toolchain", progress=0.6))
    answer = client.get("/api/v1/tools").json()
    assert asked == [] and answer["ready"] is False and len(answer["tools"]) == len(TOOLS)
    assert {tool["detail"] for tool in answer["tools"]} == {"Not checked while setup runs."}
    manager._task = SimpleNamespace(done=lambda: False)  # type: ignore[assignment]
    write_record(manager, record(status="ready"))     # its program is still ending
    client.get("/api/v1/tools")
    assert asked == [1]


def test_an_installed_environment_keeps_its_folder(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    manager = manager_for(monkeypatch, tmp_path / "state", distribution=True)
    write_record(manager, record(status="ready"))
    for asked in (str(tmp_path / "elsewhere"), ""):
        plan = manager.plan(RuntimeSetupRequest(installLocation=asked))
        assert plan.installLocation == "D:\\NanoMuck"
        assert not any("--location" in command for command in plan.commands)
    write_record(manager, record(status="ready", installLocation=""))    # nobody recorded it
    assert manager.plan(RuntimeSetupRequest(installLocation="")).installLocation is None
    # With nothing installed, the folder that was just chosen wins over the recorded one.
    gone = manager_for(monkeypatch, tmp_path / "gone", distribution=False)
    write_record(gone, record(status="failed"))
    chosen = str((tmp_path / "chosen").resolve())
    assert gone.plan(RuntimeSetupRequest(installLocation=chosen)).installLocation == chosen


@pytest.mark.parametrize("name", ["runtime-setup.json", "ext4.vhdx"])
def test_a_folder_with_content_is_never_taken_twice(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch, name: str) -> None:
    """Setup had recorded a folder that is not empty, took it again at every "Resume setup", and
    stopped there again."""
    used = (tmp_path / "nanomuck").resolve()
    used.mkdir()
    (used / name).write_text("x", encoding="utf-8")
    manager = manager_for(monkeypatch, tmp_path / "state", distribution=False)
    write_record(manager, record(status="failed", distributionInstalled=False,
                                 installLocation=str(used)))
    with pytest.raises(RuntimeSetupError) as refused:
        manager.plan(RuntimeSetupRequest(installLocation=str(used)))
    said = str(refused.value)
    assert ("already a Linux disk" if name == "ext4.vhdx" else "is not empty") in said
    assert f"for example {used}-linux." in said and (used / name).read_text() == "x"
    new = manager.plan(RuntimeSetupRequest(installLocation=f"{used}-linux"))
    assert new.installLocation == f"{used}-linux"
    # Without WSL nobody can say whether the disk is the one of NanoMuck; the script looks later.
    silent = manager_for(monkeypatch, tmp_path / "state", distribution=False, wsl=False)
    if name == "ext4.vhdx":
        assert silent.plan(RuntimeSetupRequest(installLocation=str(used))).installLocation
    else:
        with pytest.raises(RuntimeSetupError, match="is not empty"):
            silent.plan(RuntimeSetupRequest(installLocation=str(used)))


async def test_the_check_and_the_start_judge_a_linux_disk_by_one_rule(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Setup had stopped inside Linux, and WSL had not listed its environments yet: the check told
    people to leave their own Linux disk and to choose a new folder, while the start took it."""
    used = (tmp_path / "nanomuck-linux").resolve()
    used.mkdir()
    (used / "ext4.vhdx").write_text("x", encoding="utf-8")
    pc, request = Pc(), RuntimeSetupRequest(installLocation=str(used))
    failed = record(status="failed", distributionInstalled=False, installLocation=str(used),
                    error="Downloading the LibreLane-pinned SKY130 PDK failed with exit code 1")

    async def look(**facts: bool | None):
        manager = manager_for(monkeypatch, tmp_path / "state", pc=pc, **facts)
        write_record(manager, failed)
        answer = await check_beside(manager, pc).preflight(str(used))
        try:
            taken = manager.plan(request).installLocation == str(used)
        except RuntimeSetupError:
            taken = False
        return next(check for check in answer.checks if check.id == "location"), taken

    # `wsl --version` answers, the list does not: nobody knows yet whose disk it is.
    check, taken = await look(distribution=None)
    assert taken and check.state == "unknown"
    said = f"{check.message} {check.nextStep}"
    assert "ext4.vhdx" in said and "WSL has not said yet whether" in said
    assert "Go on with setup" in said and "choose a new folder" not in said
    # No WSL that works: the same.
    check, taken = await look(distribution=False, wsl=False)
    assert taken and check.state == "unknown"
    # WSL has listed what it has, and NanoMuck is not in it: another disk, both refuse.
    check, taken = await look(distribution=False)
    assert not taken and check.state == "blocked" and "choose a new folder" in check.nextStep
    check, taken = await look(distribution=True)
    assert taken and check.message == "The Linux disk is in this folder."


async def test_a_list_that_comes_between_two_questions_makes_nobody_leave_the_own_disk(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The state was read before WSL listed its environments, and WSL was asked again after it: that
    NanoMuck's was in the list by then was taken for "it is not there"."""
    used = (tmp_path / "nanomuck-linux").resolve()
    used.mkdir()
    (used / "ext4.vhdx").write_text("x", encoding="utf-8")
    pc = Pc()
    manager = manager_for(monkeypatch, tmp_path / "state", distribution=None, pc=pc)
    write_record(manager, record(status="failed", distributionInstalled=False,
                                 installLocation=str(used), error="x"))
    answers = itertools.cycle(["unknown", "available"])
    monkeypatch.setattr("nanomuckd.runtime.setup.WslRuntime.status", lambda _: RuntimeStatus(
        type="wsl", status=next(answers), detail="fake"))
    answer = await check_beside(manager, pc).preflight(str(used))
    folder = next(check for check in answer.checks if check.id == "location")
    assert "choose a new folder" not in folder.nextStep and folder.state == "unknown"
    assert manager.plan(RuntimeSetupRequest(installLocation=str(used))).installLocation == str(used)


NO_ROOM = "There is not enough space on the disk."


def why(line: str, step: str, pc: Pc, location: str = "D:\\linux", wsl: bool = False) -> str:
    return why_it_stopped([line], step, lambda: setup_drives(
        pc, location, wsl=wsl, linux_bytes=20 * GIB)).full


def test_the_full_drive_is_named_with_its_free_space() -> None:
    """D: had 201 GB and the drive of Windows 465 MB, and all that was said was "the drive is
    full"."""
    pc, step = Pc(C=465 * MIB, D=201 * GIB), "Installing Windows Subsystem for Linux failed with"
    said = why(NO_ROOM, step, pc)
    assert said.startswith("Probably: drive C: has too little free space (465 MB). Free up space "
                           "on drive C:, so that at least 5 GB are free there.")
    assert said.endswith(f'Then choose Resume setup. The log says: "{NO_ROOM}"')
    assert "D:" not in said
    linux = why("tar: write: No space left on device", "Installing base packages failed with",
                Pc(D=3 * GIB))
    assert "drive D: has too little free space (3.0 GB)" in linux and "C:" not in linux
    # The download goes to the temporary files, wherever they are.
    temporary = why(NO_ROOM, f"{WINDOWS_STEPS[-1]} into the selected location failed with",
                    Pc(D=201 * GIB, T=200 * MIB, temporary="T:\\temp"))
    assert "drive T: has too little free space (200 MB)" in temporary
    # One drive for everything.
    assert "drive C: has too little free space (3.0 GB)" in why(
        NO_ROOM, step, Pc(C=3 * GIB), "C:\\linux")


def test_the_room_that_a_stop_asks_for_is_more_than_there_is(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    class Partly(Pc):
        def linux_disk(self, folder: str) -> int | None:
            return 2662 * MIB                                                       # 2.6 GB

    manager = manager_for(monkeypatch, tmp_path, distribution=False,
                          pc=Partly(D=17 * GIB + 200 * MIB))
    write_record(manager, record(
        status="failed", distributionInstalled=False, installLocation="D:\\linux",
        error="Installing base packages failed with exit code 1",
        logs=["tar: write: No space left on device"]))
    assert ("drive D: has too little free space (17 GB). Free up space on drive D:, so that at "
            "least 18 GB are free there.") in (manager.status().cause or "")


@pytest.mark.parametrize(("step", "who", "drives"), [
    ("Updating WSL failed with", "Windows", "drive C: has 60 GB free."),
    ("Installing Ubuntu's base packages failed with", "Linux",
     "drive C: has 60 GB free, drive D: has 201 GB free."),
])
def test_no_drive_is_called_full_when_all_have_room(step: str, who: str, drives: str) -> None:
    said = why(NO_ROOM, step, Pc(C=60 * GIB, D=201 * GIB), wsl=True)
    assert said == (f"{who} reported that there is no space, although there is room now: {drives} "
                    f'Choose Resume setup. The log says: "{NO_ROOM}"')
    assert "full" not in said


@pytest.mark.parametrize("step", ["Setup process exited with code 1", ""])
def test_nobody_is_named_when_the_step_is_not_known(step: str) -> None:
    """Linux may not even exist yet."""
    said = why(NO_ROOM, step, Pc(C=60 * GIB, D=201 * GIB))
    assert said.startswith("The log says that there was no space, although there is room now: "
                           "drive C: has 60 GB free, drive D: has 201 GB free.")
    assert "Linux" not in said and "Windows" not in said


def test_the_steps_that_work_in_windows_have_the_words_of_the_script() -> None:
    script = (Path(__file__).resolve().parents[2] / "runtime" / "windows" / "setup-wsl.ps1"
              ).read_text(encoding="utf-8")
    for words in WINDOWS_STEPS:
        assert f'"{words}' in script, words


def test_a_download_that_nix_tries_again_is_not_the_cause() -> None:
    tried = ("warning: unable to download 'https://cache.example/x.narinfo': Timeout was reached "
             "(28) Operation timed out after 15001 milliseconds with 0 bytes received; retrying "
             "in 330 ms")
    assert why_it_stopped([tried]).full == UNKNOWN_CAUSE
    assert "No space left" in why_it_stopped(["tar: x: No space left on device", tried]).full
    last = "error: unable to download 'https://cache.example/x.narinfo': Timeout was reached (28)"
    assert "could not be reached" in why_it_stopped([tried, last]).full


async def stopped_run(manager: WslSetupManager, request: RuntimeSetupRequest, **changes: object):
    """One start whose script ends with this record."""
    async def run(script: Path, encoded: str) -> None:
        write_record(manager, record(**{
            "status": "failed", "distributionInstalled": False,
            "installLocation": request.installLocation, **changes}))

    manager._run_setup = run                                            # type: ignore[assignment]
    await manager.start(request)
    if manager._task:
        await manager._task
    return manager.stopped(manager.status())


async def test_a_second_stop_at_the_same_place_is_known(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    manager = manager_for(monkeypatch, tmp_path / "state", distribution=False)
    request = RuntimeSetupRequest(installLocation=str((tmp_path / "linux").resolve()))
    step = "Installing Windows Subsystem for Linux failed with exit code -1"

    async def stop(error: str = step, line: str = NO_ROOM, **changes: object) -> bool:
        reason, again = await stopped_run(manager, request, error=error, logs=[line], **changes)
        return again

    assert await stop() is False
    assert await stop() is True and await stop() is True
    assert await stop(line="something else") is False                # another reason
    assert await stop(line="something else") is True
    assert await stop("Updating WSL failed with exit code 1", "something else") is False
    # A setup that was cut off, or one that ended well in between, is no stop at the same place.
    await stop(status="reboot_required", error=None)
    assert await stop("Updating WSL failed with exit code 1", "something else") is False
    # Another service of the same PC sees it too.
    again = manager_for(monkeypatch, tmp_path / "state", distribution=False)
    assert (await stopped_run(again, request, error="Updating WSL failed with exit code 1",
                              logs=["something else"]))[1] is True


async def test_the_new_folder_that_is_named_is_the_one_that_setup_uses(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    used = (tmp_path / "nanomuck").resolve()
    used.mkdir()
    (used / "nanomuck.exe").write_text("x", encoding="utf-8")
    manager = manager_for(monkeypatch, tmp_path / "state", distribution=False, wsl=False)
    write_record(manager, record(status="failed", distributionInstalled=False,
                                 installLocation=str(used), error="x"))
    with pytest.raises(RuntimeSetupError) as refused:
        await manager.start(RuntimeSetupRequest(installLocation=str(used)))
    new = re.search(r"for example (.+)\.$", str(refused.value)).group(1)  # type: ignore[union-attr]
    given: list[str] = []

    async def run(script: Path, encoded: str) -> None:
        given.append(json.loads(base64.b64decode(encoded))["installLocation"])

    monkeypatch.setattr(manager, "_run_setup", run)
    await manager.start(RuntimeSetupRequest(installLocation=new))
    await manager._task                                                 # type: ignore[misc]
    assert given == [new] and manager.status().installLocation == new


async def test_setup_does_not_start_without_room_for_wsl(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    pc = Pc(C=465 * MIB, wsl_there=False)
    manager = manager_for(monkeypatch, tmp_path / "state", distribution=False, wsl=False, pc=pc)
    ran: list[str] = []

    async def run(script: Path, encoded: str) -> None:
        ran.append(encoded)

    monkeypatch.setattr(manager, "_run_setup", run)
    request = RuntimeSetupRequest(installLocation="D:\\nanomuck-linux-of-a-test")
    state = await manager.start(request)
    assert state.status == "failed" and ran == [] and manager._task is None
    assert state.error == ("Drive C: had 465 MB free, and WSL, the part of Windows that runs "
                           "Linux, alone needs more than that.")
    assert state.detail == ("Setup did not start, and nothing was changed on this PC. When drive "
                            "C: has enough room, choose Resume setup.")
    assert manager.status().error == state.error
    # How much room is said once, by the check: a second figure sent people there twice.
    answer = await check_beside(manager, pc).preflight(request.installLocation)
    blocked = [check for check in answer.checks if check.state == "blocked"]
    assert [check.id for check in blocked] == ["windows-drive"]
    assert "so that at least 5 GB are free there" in blocked[0].nextStep
    assert not re.search(r"\d GB", f"{state.error} {state.detail}")
    # The same figure with WSL there, and for a repair, starts.
    for facts in (dict(distribution=False, wsl=True), dict(distribution=True, wsl=True)):
        there = manager_for(monkeypatch, tmp_path / f"state-{len(ran)}", pc=pc, **facts)
        monkeypatch.setattr(there, "_run_setup", run)
        assert (await there.start(request)).status == "starting"
        await there._task                                               # type: ignore[misc]
    assert len(ran) == 2


async def test_a_wsl_that_is_slow_to_answer_is_not_taken_for_a_missing_one(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """"Install anyway" cannot pass that stop, so it is only for a PC that has no WSL."""
    async def run(script: Path, encoded: str) -> None:
        return None

    request = RuntimeSetupRequest(installLocation="D:\\nanomuck-linux-of-a-test")
    for name, there, status in (("slow", None, "starting"), ("there", True, "starting"),
                                ("missing", False, "failed")):
        pc = Pc(C=1100 * MIB, wsl_there=there)
        manager = manager_for(monkeypatch, tmp_path / name, distribution=False, wsl=False, pc=pc)
        monkeypatch.setattr(manager, "_run_setup", run)
        assert (await manager.start(request)).status == status, name


async def test_the_second_of_two_stops_in_a_row_is_the_one_that_is_told(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A stop before the start never shows a setup that works, so the answer of the check was that
    of five seconds ago, about the stop before, and the window left it out."""
    pc = Pc(C=465 * MIB, wsl_there=False)
    manager = manager_for(monkeypatch, tmp_path / "state", distribution=False, wsl=False, pc=pc)
    check = check_beside(manager, pc)
    request = RuntimeSetupRequest(installLocation="D:\\nanomuck-linux-of-a-test")
    for again in (False, True):
        state = await manager.start(request)
        stop = (await check.preflight(request.installLocation)).stop
        assert (stop.at, stop.again) == (state.updatedAt, again)


@pytest.mark.parametrize(("line", "phrase"), [
    ("curl: (6) Could not resolve host: artifacts.nixos.org", "internet connection"),
    ("The server name or address could not be resolved", "internet connection"),
    ("Error code: Wsl/InstallDistro/0x80072ee7", "internet connection"),
    ("curl: (60) SSL certificate problem: unable to get local issuer certificate", "proxy"),
    ("Error code: Wsl/Service/CreateVm/HCS/0x80370102", "virtualization"),
])
def test_the_log_names_a_probable_cause(line: str, phrase: str) -> None:
    cause = why_it_stopped(["[nanomuck] Installing base packages", line, "", "More text",
                            "Installing base packages failed with exit code 6"]).full
    assert cause.startswith("Probably: ") and phrase in cause and f'"{line}"' in cause


@pytest.mark.parametrize("line", [
    "E: Unable to locate package verilator", "Setting up ca-certificates (20240203) ...",
    "Updating certificates in /etc/ssl/certs...", "Failed to connect to bus: No such file",
    "error: cannot connect to socket at '/nix/var/nix/daemon-socket/socket': Connection refused",
    ""])
def test_a_cause_the_log_does_not_name_stays_unknown(line: str) -> None:
    assert why_it_stopped([line]).full == (UNKNOWN_CAUSE if line else NO_LOG)
    old = ["curl: (6) Could not resolve host: x", *["retried"] * 30]   # long before the failure
    assert why_it_stopped(old).full == UNKNOWN_CAUSE


def test_only_a_bare_exit_code_gets_a_cause(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    manager = manager_for(monkeypatch, tmp_path, distribution=False)
    write_record(manager, record(status="failed", logs=["x"],
                                 error="Updating WSL failed with exit code 1"))
    assert manager.status().cause == UNKNOWN_CAUSE
    write_record(manager, record(status="failed", logs=["x"], cause="from the file",
                                 error="This WSL is too old."))
    assert manager.status().cause is None


@pytest.mark.skipif(os.name != "nt", reason="asks Windows")
def test_windows_says_when_it_started() -> None:
    started = windows_started_at()
    assert started is not None and started < datetime.now(UTC)
    assert abs(windows_started_at() - started) < timedelta(seconds=1)
