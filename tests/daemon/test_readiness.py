"""Truthful readiness (checklist INS-1): app, service, runtime, tools and PDK, separately.

Everything runs against fakes of the runtime, the setup record, the toolchain and this PC, so no
tool, no WSL command and no installer is started. The one thing these tests protect above all: the
overall state is ``ready`` only when every part is ready, and no part is ``ready`` without the
doctor's checks passing now.
"""

from __future__ import annotations

import asyncio
import itertools
import os
import re
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path, PureWindowsPath
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from nanomuckd import pdks
from nanomuckd.models import (
    RuntimeCheck,
    RuntimeSetupState,
    RuntimeStatus,
    ToolchainStatus,
    ToolProbe,
)
from nanomuckd.projects import ProjectError
from nanomuckd.readiness import (
    CHECKED_VERILATOR,
    DIGITAL_FLOW_TOOLS,
    GIB,
    MAX_LOCATION_CHARS,
    MINIMUM_DERIVATION,
    MINIMUM_FREE_BYTES,
    RECOMMENDED_FREE_BYTES,
    CachedProbe,
    Component,
    ReadinessService,
    SystemHost,
    Volume,
    WindowsInfo,
    aggregate,
    build_router,
    human_bytes,
    parse_memory,
    redact_proxy,
)
from nanomuckd.runtime.base import NoAnswer
from nanomuckd.runtime.drives import MIB
from nanomuckd.runtime.stops import AGAIN, Reason
from nanomuckd.toolchain import TOOLS

NOW = datetime(2026, 11, 23, 12, 0, tzinfo=UTC)
PIN = pdks.NODES["sky130A"].librelane_pin
GF180_PIN = pdks.NODES["gf180mcuD"].librelane_pin
STATES = ("ready", "attention", "blocked", "working", "unknown")


# ---------------------------------------------------------------------------------------- fakes


class FakeClock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


class FakeRuntime:
    """Only ``status`` and ``default_pdk_root`` exist: nothing here can run a command."""

    def __init__(self, kind: str = "wsl", status: str = "available",
                 error: Exception | None = None) -> None:
        self.kind, self.state, self.error, self.calls = kind, status, error, 0

    def status(self) -> RuntimeStatus:
        self.calls += 1
        if self.error:
            raise self.error
        return RuntimeStatus(type=self.kind, status=self.state, detail=f"{self.kind} {self.state}")  # type: ignore[arg-type]

    def default_pdk_root(self) -> str:
        return "/opt/siliconbench/pdks"


def setup_state(**changes: Any) -> RuntimeSetupState:
    values: dict[str, Any] = dict(
        platform="windows", supported=True, wslInstalled=True, distributionInstalled=True,
        distributionName="NanoMuck", installLocation="D:\\NanoMuck", status="ready",
        progress=1, detail="WSL2 and the open-source EDA toolchain are ready.",
        updatedAt=NOW)
    values.update(changes)
    return RuntimeSetupState(**values)


class FakeSetup:
    """The setup record. ``start`` and ``plan`` fail the test: a readiness check must never
    install anything."""

    def __init__(self, state: RuntimeSetupState | None = None,
                 error: Exception | None = None) -> None:
        self.state = state or setup_state()
        self.error = error
        self.calls = 0
        self.recorded: list[str] = []

    def status(self) -> RuntimeSetupState:
        self.calls += 1
        if self.error:
            raise self.error
        return self.state

    def stopped(self, _: RuntimeSetupState) -> tuple[Reason | None, bool]:
        return None, False

    def answered(self, _: RuntimeSetupState) -> bool:
        return True

    def record_verified(self, detail: str) -> RuntimeSetupState:
        self.recorded.append(detail)
        self.state = self.state.model_copy(update={"status": "ready", "detail": detail})
        return self.state

    async def start(self, *_: Any, **__: Any) -> None:
        raise AssertionError("a readiness check must never start an installation")

    def plan(self, *_: Any, **__: Any) -> None:
        raise AssertionError("a readiness check must never plan an installation")


class Probe(ToolProbe):
    state: str | None = None


def tool_status(missing: tuple[str, ...] = (), *, checks_ok: bool = True, kind: str = "wsl",
                runtime_status: str = "available", gone: tuple[str, ...] = (),
                silent: tuple[str, ...] = ()) -> ToolchainStatus:
    """``missing``: no reason is known. ``gone``: Linux says it is not there. ``silent``: it gave
    no answer."""
    missing = (*missing, *gone, *silent)
    tools = [Probe(id=tool_id, name=name, domain=domain,  # type: ignore[arg-type]
                   available=tool_id not in missing,
                   version=None if tool_id in missing else f"{name} 1.0 (test)",
                   state="missing" if tool_id in gone else "no_answer" if tool_id in silent
                   else None if tool_id in missing else "ready",
                   detail="test") for tool_id, name, domain in TOOLS]
    checks = ([RuntimeCheck(id="oom_policy", label="Out-of-memory protection", ok=checks_ok,
                            detail="systemd lets one out-of-memory process fail alone."
                            if checks_ok else "One killed tool would stop every session."),
               RuntimeCheck(id="swap", label="Extra swap for large builds", ok=checks_ok,
                            detail="swap is active." if checks_ok else "swap is not active.")]
              if kind == "wsl" else [])
    return ToolchainStatus(
        ready=not missing, runtime=RuntimeStatus(type=kind, status=runtime_status,  # type: ignore[arg-type]
                                                 detail="test"),
        tools=tools, checks=checks)


class FakeToolchain:
    def __init__(self, result: ToolchainStatus | None = None, *, error: Exception | None = None,
                 delay: float = 0.0, gate: asyncio.Event | None = None) -> None:
        self.result = result or tool_status()
        self.error, self.delay, self.gate, self.calls = error, delay, gate, 0

    async def status(self) -> ToolchainStatus:
        self.calls += 1
        if self.gate is not None:
            await self.gate.wait()
        if self.delay:
            await asyncio.sleep(self.delay)
        if self.error:
            raise self.error
        return self.result


def installation(**changes: Any) -> dict[str, Any]:
    values: dict[str, Any] = dict(
        installed=True, pdkRoot="/opt/siliconbench/pdks", sourceCommits=[PIN], pinMatches=True,
        scls={"sky130_fd_sc_hd": True, "sky130_fd_sc_hvl": True}, analogReady=True, missing=[],
        klayoutDrcDeck=None, detail="Installed and complete.")
    values.update(changes)
    return values


class FakePdk:
    def __init__(self, result: dict[str, Any] | None = None, *, error: Exception | None = None,
                 delay: float = 0.0) -> None:
        self.result, self.error, self.delay, self.calls = result or installation(), error, delay, 0
        self.nodes: list[str] = []

    async def __call__(self, node: Any, runtime: Any) -> dict[str, Any]:
        self.calls += 1
        self.nodes.append(node.id)
        if self.delay:
            await asyncio.sleep(self.delay)
        if self.error:
            raise self.error
        return self.result


class FakeProjects:
    def __init__(self, descriptor: dict[str, Any] | None = None, error: Exception | None = None):
        self.descriptor, self.error = descriptor or {}, error

    def open(self, path: str) -> Any:
        if self.error:
            raise self.error
        return SimpleNamespace(descriptor=self.descriptor)


WINDOWS_11_PRO = WindowsInfo("11", "10.0.22631", 22631, "Professional")
NTFS_FIXED = Volume("NTFS", "fixed")


class FakeHost(SystemHost):
    """A PC the preflight reads: every fact is settable, nothing touches the real one."""

    def __init__(self, *, system: str = "windows",
                 windows: WindowsInfo | None = WINDOWS_11_PRO,
                 machine: str = "AMD64", wsl: tuple[bool | None, str | None] = (True, "2.3.26.0"),
                 virtualization: tuple[bool | None, str] = (True, "a hypervisor is running"),
                 memory: int | None = 32 * GIB, wslconfig: int | None = None,
                 free: dict[str, int | None] | None = None,
                 volume: Volume | None = NTFS_FIXED,
                 drives: tuple[str, ...] = ("C:\\",),
                 local_app_data: str | None = "C:\\Users\\Ada\\AppData\\Local",
                 env: dict[str, str] | None = None,
                 folders: dict[str, tuple[bool, bool, bool]] | None = None,
                 temporary: str | None = "C:\\Users\\Ada\\AppData\\Local\\Temp\\",
                 disks: dict[str, int] | None = None,
                 packed: dict[str, str] | None = None) -> None:
        self._system, self._windows, self._machine = system, windows, machine
        self._wsl, self._virtualization, self._memory = wsl, virtualization, memory
        self._wslconfig, self._free, self._volume = wslconfig, free or {"C": 200 * GIB}, volume
        self._drives, self._local, self._env = drives, local_app_data, env or {}
        self._folders, self._disks, self._packed = folders or {}, disks or {}, packed or {}
        self._temporary = temporary

    def system(self) -> str:
        return self._system

    def machine(self) -> str:
        return self._machine

    def windows_info(self) -> WindowsInfo | None:
        return self._windows

    def wsl(self) -> tuple[bool | None, str | None]:
        return self._wsl

    def virtualization(self) -> tuple[bool | None, str]:
        return self._virtualization

    def memory_total(self) -> int | None:
        return self._memory

    def wslconfig_memory(self) -> int | None:
        return self._wslconfig

    def disk_free(self, path: str) -> int | None:
        return self._free.get(PureWindowsPath(path).drive[:1].upper())

    def volume(self, path: str) -> Volume | None:
        return self._volume

    def fixed_drives(self) -> list[str]:
        return list(self._drives)

    def local_app_data(self) -> str | None:
        return self._local

    def environ(self) -> dict[str, str]:
        return self._env

    def folder_state(self, path: str) -> tuple[bool, bool, bool]:
        return self._folders.get(path, (False, False, False))

    def windows_folder(self) -> str | None:
        return "C:\\Windows"

    def temporary_folder(self) -> str | None:
        return self._temporary

    def linux_disk(self, folder: str) -> int | None:
        return self._disks.get(folder)

    def folder_packed(self, path: str) -> str | None:
        """As Windows does it: a new folder takes that from the one it is made in."""
        folder = PureWindowsPath(path)
        return next((how for packed, how in self._packed.items()
                     if PureWindowsPath(packed) in (folder, *folder.parents)), None)


def make_service(
    *, runtime: Any = None, setup: Any = None, toolchain: Any = None, pdk: Any = None,
    projects: Any = None, host: SystemHost | None = None, clock: FakeClock | None = None,
    **options: Any,
) -> ReadinessService:
    options.setdefault("timeouts", {"runtime": 2.0, "setup": 2.0, "tools": 2.0, "pdk": 2.0})
    return ReadinessService(
        runtime or FakeRuntime(), setup or FakeSetup(), toolchain or FakeToolchain(),
        projects or FakeProjects(), version="0.4.0-test", revision=lambda: "abc1234",
        started_at=900.0, host=host or FakeHost(), pdk_installation=pdk or FakePdk(),
        clock=clock or FakeClock(), now=lambda: NOW, **options)


async def report_for(service: ReadinessService, **options: Any):
    options.setdefault("app_version", "0.4.0-test")
    options.setdefault("app_revision", "abc1234")
    return await service.report(**options)


def part(report: Any, component_id: str) -> Any:
    return next(item for item in report.components if item.id == component_id)


def states(report: Any) -> dict[str, str]:
    return {item.id: item.state for item in report.components}


# ------------------------------------------------------------------------- everything is ready


async def test_a_machine_whose_doctor_passes_is_ready_in_all_five_parts() -> None:
    report = await report_for(make_service())
    assert [item.id for item in report.components] == ["app", "daemon", "runtime", "tools", "pdk"]
    assert states(report) == dict.fromkeys(["app", "daemon", "runtime", "tools", "pdk"], "ready")
    assert report.overall == "ready" and report.ready is True
    assert report.checkedAt == NOW and report.preflight is None
    tools = part(report, "tools")
    assert len(tools.evidence) == len(TOOLS)
    assert ("Verilator", "Verilator 1.0 (test)") in {(row.label, row.value)
                                                    for row in tools.evidence}
    assert "All 10 tools" in tools.summary
    # Every part states what it found, in one sentence, and names what to do when it is not ready.
    for item in report.components:
        assert item.summary.endswith(".") and "\n" not in item.summary
    assert part(report, "pdk").evidence[0].value.startswith("SkyWater SKY130")


async def test_the_setup_record_is_evidence_not_the_verdict() -> None:
    """A distribution that exists with no setup record (the ONBOARD-001 case) is ready only
    because the doctor's checks pass now, and says so."""
    setup = FakeSetup(setup_state(status="not_started", progress=0, installLocation=None,
                                  detail="not verified"))
    report = await report_for(make_service(setup=setup))
    runtime = part(report, "runtime")
    assert runtime.state == "ready" and report.overall == "ready"
    record = {row.label: row.value for row in runtime.evidence}["Setup record"]
    assert record.startswith("not started") and "no completed setup run" in record
    assert "not from the setup record" in runtime.detail


# ---------------------------------------------------------------------------------- the app part


@pytest.mark.parametrize(("version", "revision", "state", "phrase"), [
    ("0.4.0-test", "abc1234", "ready", "same build"),
    ("0.4.0-test", "abc1234-dirty", "ready", "uncommitted changes"),
    ("0.4.0-test", "abc1234def5678", "ready", "same build"),         # short against full hash
    ("0.3.9", "abc1234", "attention", "version 0.3.9 but the background service is version"),
    ("0.4.0-test", "fffffff", "attention", "built from fffffff"),
    ("0.4.0-test", None, "unknown", "could not be read"),
    ("0.4.0-test", "unknown", "unknown", "could not be read"),
    (None, "abc1234", "unknown", "could not be read"),
    (None, None, "unknown", "did not say which build"),
])
async def test_the_app_is_matched_with_the_service(version, revision, state, phrase) -> None:
    report = await report_for(make_service(), app_version=version, app_revision=revision)
    app = part(report, "app")
    assert app.state == state and phrase in app.summary
    assert (report.overall == "ready") is (state == "ready")
    if state == "attention":
        assert any(action.kind == "open_guide" for action in app.actions)
    assert {"Service version", "Service build"} <= {row.label for row in app.evidence}


async def test_the_service_part_reports_version_uptime_and_build() -> None:
    clock = FakeClock()
    service = make_service(clock=clock)
    clock.now = 900.0 + 3 * 3600 + 125          # the service started at 900.0
    daemon = part(await report_for(service), "daemon")
    rows = {row.label: row.value for row in daemon.evidence}
    assert daemon.state == "ready" and rows["Version"] == "0.4.0-test"
    assert rows["Build"] == "abc1234" and rows["API version"] == "1"
    assert rows["Running for"] == "3 h 2 min" and "up 3 h 2 min" in daemon.summary


# --------------------------------------------------------------------------------- the runtime


def runtime_case(**changes: Any) -> dict[str, Any]:
    return dict(setup=setup_state(**changes.pop("setup", {})),
                runtime=changes.pop("runtime", "available"), tools=tool_status(**changes))


@pytest.mark.parametrize(("name", "setup", "runtime_status", "state", "phrase"), [
    ("no WSL", dict(wslInstalled=False, distributionInstalled=False, status="not_started",
                    progress=0), "not_configured", "blocked", "WSL) is not installed"),
    ("no distribution", dict(distributionInstalled=False, status="not_started", progress=0),
     "not_configured", "blocked", "is not installed yet"),
    ("restart needed", dict(distributionInstalled=False, status="reboot_required", progress=0.2),
     "not_configured", "blocked", "has to restart"),
    ("restarted", dict(distributionInstalled=False, status="reboot_required", progress=0.2,
                       windowsRestarted=True), "not_configured", "blocked", "has restarted"),
    ("last run failed", dict(distributionInstalled=False, status="failed", error="no disk"),
     "not_configured", "blocked", "failed: no disk"),
    ("setup running", dict(status="installing_toolchain", progress=0.5, detail="Installing x"),
     "available", "working", "Setup is running: installing the chip tools."),
])
async def test_the_runtime_before_it_is_verified(name, setup, runtime_status, state,
                                                 phrase) -> None:
    toolchain = FakeToolchain(tool_status(runtime_status=runtime_status))
    service = make_service(runtime=FakeRuntime(status=runtime_status),
                           setup=FakeSetup(setup_state(**setup)), toolchain=toolchain,
                           pdk=FakePdk())
    report = await report_for(service)
    runtime = part(report, "runtime")
    assert runtime.state == state, name
    assert phrase in runtime.summary
    assert "%" not in runtime.detail                          # setup cannot know one
    assert report.ready is False
    assert report.overall == ("working" if state == "working" else "blocked")
    assert runtime.actions and runtime.actions[0].kind == "open_runtime_setup"
    if setup["status"] == "reboot_required":   # the window opens Runtime Setup once by this name
        assert runtime.actions[0].id == "runtime.resume"
    rows = {row.label: row.value for row in runtime.evidence}
    assert "Setup record" in rows and "WSL" in rows        # the setup state is surfaced
    # Nothing was probed that could not answer: no tool check while there is no distribution
    # or while setup is writing it.
    assert toolchain.calls == 0


@pytest.mark.parametrize(("name", "record", "missing", "checks_ok", "state", "phrase"), [
    ("never verified, tools missing", "not_started", ("openroad", "klayout", "magic"), True,
     "attention", "not verified: 3 tools did not answer"),
    ("recorded ready but one tool is gone", "ready", ("netgen",), True, "attention",
     "not verified: 1 tool did not answer"),
    ("every tool answers but protections are missing", "ready", (), False, "attention",
     "protections that keep large builds alive"),
    ("a failed record, tools fine now", "failed", (), True, "ready", "every tool answered"),
    ("recorded ready, tools fine", "ready", (), True, "ready", "every tool answered"),
])
async def test_an_installed_distribution_is_ready_only_while_the_doctor_passes(
        name, record, missing, checks_ok, state, phrase) -> None:
    setup = FakeSetup(setup_state(status=record, error="old" if record == "failed" else None))
    service = make_service(setup=setup, toolchain=FakeToolchain(
        tool_status(missing, checks_ok=checks_ok)))
    runtime = part(await report_for(service), "runtime")
    assert runtime.state == state, name
    assert phrase in runtime.summary or phrase in runtime.detail
    if state == "attention":
        assert [action.kind for action in runtime.actions][:2] == ["repair", "verify"] \
            or runtime.actions[0].kind == "repair"
        rows = {row.label: row.value for row in runtime.evidence}
        assert rows["Tools answering"] == f"{len(TOOLS) - len(missing)} of {len(TOOLS)}"


@pytest.mark.parametrize("tool_id", [tool_id for tool_id, _, _ in TOOLS])
async def test_no_missing_tool_ever_yields_ready(tool_id: str) -> None:
    """The acceptance test of INS-1: distribution present, one tool missing, a setup record that
    claims ready: never Ready without a passing doctor."""
    service = make_service(toolchain=FakeToolchain(tool_status((tool_id,))))
    report = await report_for(service)
    name = next(name for identifier, name, _ in TOOLS if identifier == tool_id)
    assert report.ready is False and report.overall != "ready"
    assert part(report, "runtime").state == "attention"
    tools = part(report, "tools")
    assert tools.state == ("blocked" if tool_id in DIGITAL_FLOW_TOOLS else "attention")
    assert name in tools.summary
    assert {row.label: row.value for row in tools.evidence}[name] == "not found"


async def test_the_runtime_that_cannot_be_probed_is_unknown_not_ready() -> None:
    for service in (
        make_service(runtime=FakeRuntime(error=OSError("wsl.exe not found"))),
        make_service(setup=FakeSetup(error=RuntimeError("record exploded"))),
        make_service(toolchain=FakeToolchain(error=OSError("distribution refused to start"))),
    ):
        report = await report_for(service)
        assert part(report, "runtime").state == "unknown"
        assert report.ready is False and report.overall == "attention"
        assert any(action.kind == "verify" for action in part(report, "runtime").actions)


# ----------------------------------------------------------------------------------- the tools


async def test_the_sentences_beside_the_repair_button_say_what_it_opens() -> None:
    """Repair the runtime opens the repair plan; setup is run again in Runtime Setup."""
    for missing in (("openroad",), ("cace",)):
        report = await report_for(make_service(
            setup=FakeSetup(setup_state()), toolchain=FakeToolchain(tool_status(missing))))
        for name in ("runtime", "tools"):
            shown = part(report, name)
            assert "Repair the runtime" in [action.label for action in shown.actions]
            assert "running setup again" in shown.detail.lower()
            assert "Repair re-runs" not in shown.detail


async def test_tools_name_what_is_missing_and_what_it_means() -> None:
    digital = part(await report_for(make_service(
        toolchain=FakeToolchain(tool_status(("openroad", "magic"))))), "tools")
    assert digital.state == "blocked"
    assert digital.summary == "2 tools did not answer: OpenROAD and Magic."
    assert "needs OpenROAD and Magic" in digital.detail
    assert [action.kind for action in digital.actions][:2] == ["repair", "verify"]

    analog = part(await report_for(make_service(
        toolchain=FakeToolchain(tool_status(("xschem", "ngspice", "cace"))))), "tools")
    assert analog.state == "attention"
    assert "digital build tools are there" in analog.summary
    assert "Xschem, ngspice and CACE" in analog.summary


async def test_a_tool_without_an_answer_is_not_blocked() -> None:
    """Linux is busy with a chip build and Magic is late: nothing is known to be wrong."""
    report = await report_for(make_service(
        toolchain=FakeToolchain(tool_status(silent=("yosys", "magic"), checks_ok=False))))
    assert states(report) == {"app": "ready", "daemon": "ready", "runtime": "unknown",
                              "tools": "unknown", "pdk": "ready"}
    tools, runtime = part(report, "tools"), part(report, "runtime")
    assert tools.summary == "2 tools gave no answer: Yosys and Magic. Linux may be busy."
    assert "2 tools gave no answer" in runtime.summary and "Linux may be busy" in runtime.summary
    for shown in (tools, runtime):
        assert [action.kind for action in shown.actions][:2] == ["verify", "repair"]
        assert "If this stays when nothing runs, repair the runtime." in shown.detail
    assert {row.label: row.value for row in tools.evidence}["Magic"] == "no answer"
    assert {row.label: row.value for row in runtime.evidence}["Tools answering"] == "8 of 10"


async def test_a_missing_flow_tool_is_still_blocked() -> None:
    report = await report_for(make_service(
        toolchain=FakeToolchain(tool_status(gone=("openroad",)))))
    tools = part(report, "tools")
    assert tools.state == "blocked" and part(report, "runtime").state == "attention"
    assert tools.summary == "1 tool was not found: OpenROAD."
    assert tools.actions[0].kind == "repair"


async def test_missing_and_silent_tools_are_named_apart() -> None:
    report = await report_for(make_service(
        toolchain=FakeToolchain(tool_status(gone=("openroad",), silent=("magic", "cace")))))
    tools = part(report, "tools")
    assert tools.state == "blocked"
    assert tools.summary == ("1 tool was not found: OpenROAD. "
                             "2 tools gave no answer: Magic and CACE.")
    assert "needs OpenROAD." in tools.detail  # what is only silent is not called missing
    rows = {row.label: row.value for row in tools.evidence}
    assert (rows["OpenROAD"], rows["Magic"]) == ("not found", "no answer")
    analog = part(await report_for(make_service(
        toolchain=FakeToolchain(tool_status(gone=("cace",), silent=("magic",))))), "tools")
    assert analog.state == "attention"
    assert analog.summary == "1 tool was not found: CACE. 1 tool gave no answer: Magic."


@pytest.mark.parametrize("silent", [("magic",), ("cace",), tuple(tool[0] for tool in TOOLS)])
async def test_a_silent_tool_is_never_ready(silent) -> None:
    setup = FakeSetup()
    service = make_service(setup=setup, toolchain=FakeToolchain(tool_status(silent=silent)))
    report = await report_for(service)
    assert report.ready is False and report.overall == "attention"
    result = await service.verify_runtime()
    assert not result.passed and setup.recorded == []
    assert "gave no answer" in result.message and "Linux may be busy" in result.message
    assert "Repair" not in result.message
    assert len(result.missing) == len(silent)


async def test_a_silent_tool_keeps_its_last_version() -> None:
    toolchain, moment = FakeToolchain(), [NOW]
    service = make_service(toolchain=toolchain, cache_seconds=0)
    service._now = lambda: moment[0]
    await report_for(service)
    toolchain.result = tool_status(silent=("magic",), gone=("cace",))
    seen = NOW.astimezone()
    for later, when in ((timedelta(minutes=5), f"{seen:%H:%M}"),
                        (timedelta(days=2), f"{seen:%d %b %H:%M}")):
        moment[0] = NOW + later
        rows = {row.label: row.value for row in part(await report_for(service), "tools").evidence}
        assert rows["Magic"] == f"Magic 1.0 (test), last answer at {when}"
        assert rows["CACE"] == "not found" and rows["Yosys"] == "Yosys 1.0 (test)"


async def test_a_process_kit_that_a_silent_linux_does_not_show_is_not_called_missing() -> None:
    absent = installation(installed=False, sourceCommits=[], pinMatches=False)
    for toolchain, state in ((tool_status(silent=("magic",)), "unknown"),
                             (tool_status(), "blocked"), (tool_status(gone=("cace",)), "blocked")):
        kit = part(await report_for(make_service(
            pdk=FakePdk(absent), toolchain=FakeToolchain(toolchain))), "pdk")
        assert kit.state == state
        assert "pdk.setup" in [action.id for action in kit.actions]


@pytest.mark.parametrize("pdk", [FakePdk(error=NoAnswer()), FakePdk(delay=5)],
                         ids=["no answer", "it hangs"])
@pytest.mark.parametrize("name, title", [
    ("sky130A", "SkyWater SKY130"), ("ihp-sg13g2", "IHP SG13G2")])
async def test_a_silent_linux_says_nothing_about_the_process_kit(pdk, name, title) -> None:
    kit = part(await report_for(
        make_service(pdk=pdk, projects=FakeProjects({"asic": {"pdk": name}}),
                     timeouts={"runtime": 2.0, "setup": 2.0, "tools": 2.0, "pdk": 0.05}),
        descriptor_path="x.sbproj"), "pdk")
    assert (kit.state, kit.detail) == ("unknown", "Check again when nothing else runs.")
    assert kit.summary == ("Linux did not answer every question, so it is not known yet whether "
                           f"{title} is installed.")
    # Nothing is known to be missing, so nothing is offered for installing.
    assert [action.id for action in kit.actions] == ["pdk.verify", "pdk.guide"]


FLOW_TOOLS = ("librelane", "yosys", "openroad", "klayout", "magic", "netgen")


@pytest.mark.parametrize("record", ["failed", "not_started", "reboot_required"])
@pytest.mark.parametrize(("silent", "gone"), [
    (FLOW_TOOLS, ()), ((*FLOW_TOOLS, "cace"), ()), (FLOW_TOOLS, ("cace",))])
async def test_after_a_setup_that_did_not_finish_silent_tools_are_missing(record, silent,
                                                                          gone) -> None:
    """Setup writes the commands of the tools before it downloads the tools. When the download
    fails the commands are there and answer nothing, and no waiting changes that."""
    absent = installation(installed=False, sourceCommits=[], pinMatches=False)
    setup = FakeSetup(setup_state(status=record, error="the network was lost"))
    service = make_service(setup=setup, pdk=FakePdk(absent), toolchain=FakeToolchain(
        tool_status(silent=silent, gone=gone, checks_ok=False)))
    report = await report_for(service)
    assert report.overall == "blocked"
    assert states(report) == {"app": "ready", "daemon": "ready", "runtime": "attention",
                              "tools": "blocked", "pdk": "blocked"}
    runtime, tools, kit = (part(report, name) for name in ("runtime", "tools", "pdk"))
    for shown in (runtime, tools):
        assert f"{len(silent) + len(gone)} tools did not answer" in shown.summary
        assert "busy" not in shown.summary and shown.actions[0].kind == "repair"
    assert "A digital build" in tools.detail
    assert kit.actions[0].kind == "open_runtime_setup"
    rows = {row.label: row.value for row in tools.evidence}
    assert rows["Magic"] == "no answer"
    assert rows["CACE"] == ("not found" if gone else "no answer" if "cace" in silent
                            else "CACE 1.0 (test)")
    result = await service.verify_runtime()
    assert "choose Repair to re-run setup" in result.message and "busy" not in result.message


async def test_a_tool_that_answered_before_is_only_late_whatever_the_record_says() -> None:
    toolchain = FakeToolchain()
    service = make_service(setup=FakeSetup(setup_state(status="failed", error="old")),
                           toolchain=toolchain, cache_seconds=0)
    assert (await report_for(service)).ready
    toolchain.result = tool_status(silent=("yosys", "magic"))
    late = await report_for(service)
    assert (part(late, "runtime").state, part(late, "tools").state) == ("unknown", "unknown")
    assert "Linux may be busy" in (await service.verify_runtime()).message


async def test_a_linux_computer_has_no_setup_record_and_a_silent_tool_is_late() -> None:
    service = make_service(
        runtime=FakeRuntime(kind="linux"), toolchain=FakeToolchain(
            tool_status(kind="linux", silent=("magic",))),
        setup=FakeSetup(setup_state(platform="linux", supported=False, wslInstalled=False,
                                    distributionInstalled=False, status="not_started")))
    assert part(await report_for(service), "tools").state == "unknown"


async def test_tools_without_a_runtime_are_blocked_without_probing() -> None:
    toolchain = FakeToolchain()
    service = make_service(runtime=FakeRuntime(status="not_configured"),
                           setup=FakeSetup(setup_state(distributionInstalled=False,
                                                       status="not_started")),
                           toolchain=toolchain)
    report = await report_for(service)
    assert part(report, "tools").state == "blocked"
    assert part(report, "pdk").state == "blocked"
    assert toolchain.calls == 0
    assert part(report, "tools").actions[0].kind == "open_runtime_setup"


async def test_a_tool_probe_that_fails_is_unknown_with_the_reason() -> None:
    report = await report_for(make_service(
        toolchain=FakeToolchain(error=OSError("The system cannot find the file specified"))))
    tools = part(report, "tools")
    assert tools.state == "unknown"
    assert "The system cannot find the file specified" in tools.summary
    assert report.overall == "attention"


# ------------------------------------------------------------------------------------- the PDK


async def test_a_pinned_pdk_that_is_installed_is_ready() -> None:
    pdk = part(await report_for(make_service()), "pdk")
    assert pdk.state == "ready"
    assert PIN[:12] in pdk.summary
    rows = {row.label: row.value for row in pdk.evidence}
    assert rows["Pinned revision"] == PIN and rows["Installed revision"] == PIN
    assert rows["Cell library sky130_fd_sc_hd"] == "present"


async def test_a_pdk_at_another_revision_is_attention_with_the_exact_versions() -> None:
    other = "0123456789abcdef0123456789abcdef01234567"
    service = make_service(pdk=FakePdk(installation(sourceCommits=[other], pinMatches=False)))
    report = await report_for(service)
    pdk = part(report, "pdk")
    assert pdk.state == "attention" and report.overall == "attention"
    assert other[:12] in pdk.summary and PIN[:12] in pdk.summary
    rows = {row.label: row.value for row in pdk.evidence}
    assert rows["Installed revision"] == other and rows["Pinned revision"] == PIN


async def test_a_pdk_with_missing_parts_is_attention() -> None:
    found = installation(missing=["model library", "ngspice startup"], analogReady=False,
                         detail="Installed; missing parts.")
    service = make_service(pdk=FakePdk(found))
    pdk = part(await report_for(service), "pdk")
    assert pdk.state == "attention"
    assert "model library and ngspice startup are missing" in pdk.summary


async def test_a_pdk_that_is_not_installed_is_blocked() -> None:
    service = make_service(pdk=FakePdk(installation(installed=False, sourceCommits=[],
                                                    pinMatches=False, scls={},
                                                    detail="Not installed at /opt/x.")))
    pdk = part(await report_for(service), "pdk")
    assert pdk.state == "blocked" and "not installed" in pdk.summary
    assert pdk.actions[0].kind == "open_runtime_setup"


async def test_a_windows_that_has_not_answered_yet_is_never_a_missing_runtime() -> None:
    service = make_service(runtime=FakeRuntime(status="unknown"),
                           setup=FakeSetup(setup_state(distributionInstalled=False,
                                                       status="not_started")))
    report = await report_for(service)
    for name in ("runtime", "tools", "pdk"):
        assert part(report, name).state == "unknown", name
        assert [action.kind for action in part(report, name).actions][0] == "verify"
    assert "not installed" not in part(report, "runtime").summary


async def test_a_pdk_the_first_build_downloads_does_not_block() -> None:
    service = make_service(
        projects=FakeProjects({"asic": {"flow": "librelane", "pdk": "ihp-sg13cmos5l"}}),
        pdk=FakePdk(installation(installed=False, sourceCommits=[], pinMatches=False, scls={})))
    pdk = part(await report_for(service, descriptor_path="x.sbproj"), "pdk")
    assert pdk.state == "attention" and "not downloaded yet" in pdk.summary
    assert "The first build downloads it" in pdk.detail
    assert pdk.actions[0].kind == "open_guide"


async def test_the_pdk_check_follows_the_projects_pdk() -> None:
    pdk = FakePdk(installation(sourceCommits=[GF180_PIN], pdkRoot="/p"))
    service = make_service(projects=FakeProjects({"asic": {"flow": "x", "pdk": "gf180mcuD"}}),
                           pdk=pdk)
    report = await report_for(service, descriptor_path="C:/p/chip.sbproj")
    assert pdk.nodes == ["gf180mcuD"]
    component = part(report, "pdk")
    assert component.state == "ready" and "gf180mcuD" in component.summary
    # Another node installs through its own script, which the guide describes.
    broken = make_service(projects=FakeProjects({"layout": {"pdk": "gf180mcuD"}}),
                          pdk=FakePdk(installation(installed=False, sourceCommits=[])))
    missing = part(await report_for(broken, descriptor_path="x.sbproj"), "pdk")
    assert missing.actions[0].kind == "open_guide"
    assert "PDKS.md" in (missing.actions[0].target or "")


async def test_an_unreadable_project_falls_back_to_the_default_pdk_and_says_so() -> None:
    pdk = FakePdk()
    service = make_service(projects=FakeProjects(error=ProjectError("Choose a NanoMuck project")),
                           pdk=pdk)
    component = part(await report_for(service, descriptor_path="C:/nowhere.sbproj"), "pdk")
    assert pdk.nodes == ["sky130A"]
    assert component.state == "ready"
    assert any("could not be read" in row.value for row in component.evidence)


async def test_a_pdk_nobody_pins_or_knows_stays_unknown() -> None:
    asap = make_service(projects=FakeProjects({"asic": {"pdk": "asap7"}}),
                        pdk=FakePdk(installation(sourceCommits=[], pinMatches=None)))
    component = part(await report_for(asap, descriptor_path="a.sbproj"), "pdk")
    assert component.state == "unknown" and "no pinned release" in component.summary
    strange = make_service(projects=FakeProjects({"asic": {"pdk": "mystery65"}}))
    component = part(await report_for(strange, descriptor_path="a.sbproj"), "pdk")
    assert component.state == "unknown" and "does not know" in component.summary


async def test_a_pdk_probe_that_fails_is_unknown_with_the_reason() -> None:
    service = make_service(pdk=FakePdk(error=OSError("wsl.exe exploded")))
    component = part(await report_for(service), "pdk")
    assert component.state == "unknown" and "wsl.exe exploded" in component.summary


# -------------------------------------------------------------------- native Linux, and working


async def test_a_native_linux_runtime_is_checked_through_its_tools() -> None:
    linux_setup = FakeSetup(setup_state(platform="linux", supported=False, wslInstalled=False,
                                        distributionInstalled=False, status="not_started"))
    service = make_service(runtime=FakeRuntime(kind="linux"), setup=linux_setup,
                           toolchain=FakeToolchain(tool_status(kind="linux")))
    report = await report_for(service)
    assert part(report, "runtime").state == "ready"
    assert "directly on this Linux computer" in part(report, "runtime").summary
    assert report.overall == "ready"
    bare = make_service(runtime=FakeRuntime(kind="linux", status="not_configured"),
                        setup=linux_setup)
    assert part(await report_for(bare), "runtime").state == "blocked"
    odd = make_service(runtime=FakeRuntime(kind="unsupported", status="unsupported"),
                       setup=linux_setup)
    assert part(await report_for(odd), "runtime").state == "blocked"


async def test_while_setup_runs_the_tools_and_pdk_are_working_and_unprobed() -> None:
    toolchain, pdk = FakeToolchain(), FakePdk()
    service = make_service(
        setup=FakeSetup(setup_state(status="installing_toolchain", progress=0.4,
                                    detail="Installing LibreLane")),
        toolchain=toolchain, pdk=pdk)
    report = await report_for(service)
    for name in ("runtime", "tools", "pdk"):
        assert states(report)[name] == "working"
    # The step in the words of the window, not the last line of the script.
    assert part(report, "runtime").summary == "Setup is running: installing the chip tools."
    assert report.overall == "working" and report.ready is False
    assert toolchain.calls == 0 and pdk.calls == 0


# ----------------------------------------------------------------------------- aggregation rules


def fake_components(values: tuple[str, ...]) -> list[Component]:
    return [Component(id=name, label=name, state=state, summary="x.")  # type: ignore[arg-type]
            for name, state in zip(["app", "daemon", "runtime", "tools", "pdk"], values,
                                   strict=True)]


def test_overall_is_ready_exactly_when_all_five_parts_are_ready() -> None:
    """Every one of the 3125 combinations of five states."""
    for combination in itertools.product(STATES, repeat=5):
        overall = aggregate(fake_components(combination))
        if all(state == "ready" for state in combination):
            expected = "ready"
        elif "working" in combination:
            expected = "working"
        elif "blocked" in combination:
            expected = "blocked"
        else:
            expected = "attention"
        assert overall == expected, combination
    assert aggregate([]) == "attention"            # nothing checked is not ready


def test_unknown_never_counts_as_ready() -> None:
    for position in range(5):
        values = ["ready"] * 5
        values[position] = "unknown"
        assert aggregate(fake_components(tuple(values))) == "attention"


# --------------------------------------------------------------- bounded, cached, never installing


async def test_a_probe_that_takes_too_long_is_unknown_and_the_next_call_joins_it() -> None:
    gate = asyncio.Event()
    toolchain = FakeToolchain(gate=gate)
    service = make_service(toolchain=toolchain,
                           timeouts={"runtime": 2, "setup": 2, "tools": 0.05, "pdk": 2})
    first = await report_for(service)
    tools = part(first, "tools")
    assert tools.state == "unknown" and "did not answer within 0.05 seconds" in tools.summary
    assert part(first, "runtime").state == "unknown" and first.ready is False
    # Asking again while the probe still runs does not start another one.
    second = await report_for(service)
    assert part(second, "tools").state == "unknown" and toolchain.calls == 1
    gate.set()
    await asyncio.sleep(0.05)                       # let the probe that was left running finish
    third = await report_for(service)
    assert part(third, "tools").state == "ready" and toolchain.calls == 1
    assert third.overall == "ready"


async def test_results_are_cached_for_a_few_seconds_and_refresh_skips_the_cache() -> None:
    clock = FakeClock()
    toolchain, pdk, setup = FakeToolchain(), FakePdk(), FakeSetup()
    service = make_service(toolchain=toolchain, pdk=pdk, setup=setup, clock=clock)
    await report_for(service)
    await report_for(service)
    assert (toolchain.calls, pdk.calls, setup.calls) == (1, 1, 1)
    clock.now += 4.9
    await report_for(service)
    assert toolchain.calls == 1
    await report_for(service, refresh=True)
    assert (toolchain.calls, pdk.calls, setup.calls) == (2, 2, 2)
    clock.now += 5.1
    await report_for(service)
    assert toolchain.calls == 3


async def test_concurrent_callers_share_one_flight() -> None:
    toolchain = FakeToolchain(delay=0.05)
    service = make_service(toolchain=toolchain)
    reports = await asyncio.gather(*(report_for(service) for _ in range(6)))
    assert toolchain.calls == 1
    assert all(report.overall == "ready" for report in reports)


async def test_a_stuck_probe_is_abandoned_and_restarted() -> None:
    clock = FakeClock()
    calls = []

    async def stuck() -> str:
        calls.append(clock.now)
        if len(calls) == 1:
            await asyncio.Event().wait()            # never returns
        return "fine"

    probe: CachedProbe[str] = CachedProbe("x", stuck, timeout=0.02, ttl=5, clock=clock)
    assert (await probe.get()).timed_out
    clock.now += 1                                   # more than three timeouts later
    answer = await probe.get()
    assert answer.value == "fine" and len(calls) == 2


async def test_no_report_ever_starts_installs_or_writes_a_record() -> None:
    """FakeSetup.start and plan raise, FakeRuntime has no way to run a command, and the record
    is written only by record_verified: the readiness GET never calls it."""
    setups = [
        setup_state(),
        setup_state(status="not_started", progress=0),
        setup_state(status="failed", error="x", distributionInstalled=False),
        setup_state(status="reboot_required", distributionInstalled=False, wslInstalled=False),
        setup_state(status="installing_wsl", progress=0.1),
    ]
    for state in setups:
        setup = FakeSetup(state)
        service = make_service(setup=setup)
        await report_for(service, include_preflight=True)
        assert setup.recorded == []


# ------------------------------------------------------------------------ explicit verification


async def test_verification_that_passes_records_ready_and_nothing_else() -> None:
    setup = FakeSetup(setup_state(status="not_started", progress=0))
    service = make_service(setup=setup)
    result = await service.verify_runtime()
    assert result.passed and result.state.status == "ready"
    assert "All 10 tools answered" in result.message
    assert len(setup.recorded) == 1 and "all 10 tools answered" in setup.recorded[0]
    assert len(result.evidence) == 10 and result.missing == []


async def test_verification_that_fails_records_nothing() -> None:
    setup = FakeSetup(setup_state(status="not_started", progress=0))
    service = make_service(setup=setup, toolchain=FakeToolchain(tool_status(("cace", "xschem"))))
    result = await service.verify_runtime()
    assert not result.passed and result.missing == ["Xschem", "CACE"]
    assert "2 tools did not answer: Xschem and CACE" in result.message
    assert setup.recorded == [] and result.state.status == "not_started"


async def test_verification_that_cannot_finish_records_nothing() -> None:
    setup = FakeSetup()
    service = make_service(setup=setup, toolchain=FakeToolchain(error=OSError("no distro")))
    result = await service.verify_runtime()
    assert not result.passed and "no distro" in result.message and setup.recorded == []


async def test_verification_is_refused_while_setup_runs_or_without_a_distribution() -> None:
    from nanomuckd.readiness import VerifyRefused

    for state in (setup_state(status="verifying", progress=0.9),
                  setup_state(distributionInstalled=False, status="not_started")):
        with pytest.raises(VerifyRefused):
            await make_service(setup=FakeSetup(state)).verify_runtime()


# ------------------------------------------------------------------------------------ the routes


@pytest.fixture
def api():
    def build(**options: Any):
        service_options = dict(started_at=900.0, host=FakeHost(), pdk_installation=FakePdk(),
                               clock=FakeClock(), now=lambda: NOW, version="0.4.0-test",
                               revision=lambda: "abc1234",
                               timeouts={"runtime": 2, "setup": 2, "tools": 2, "pdk": 2})
        setup = options.pop("setup", None) or FakeSetup()
        toolchain = options.pop("toolchain", None) or FakeToolchain()
        projects = options.pop("projects", None) or FakeProjects()
        runtime = options.pop("runtime", None) or FakeRuntime()
        service_options.update(options)
        router = build_router(runtime, setup, toolchain, projects, **service_options)
        app = FastAPI()
        app.include_router(router)
        return TestClient(app), setup

    return build


def test_the_route_returns_the_documented_shape(api) -> None:
    client, _ = api()
    with client:
        response = client.get("/api/v1/readiness", params={
            "appVersion": "0.4.0-test", "appRevision": "abc1234"})
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"overall", "ready", "components", "checkedAt", "preflight"}
    assert body["overall"] == "ready" and body["ready"] is True and body["preflight"] is None
    assert [item["id"] for item in body["components"]] == [
        "app", "daemon", "runtime", "tools", "pdk"]
    for item in body["components"]:
        assert set(item) == {"id", "label", "state", "summary", "detail", "evidence", "actions"}
        assert item["state"] in STATES
        for row in item["evidence"]:
            assert set(row) == {"label", "value"}
        for action in item["actions"]:
            assert set(action) <= {"id", "label", "kind", "target"}
            assert action["kind"] in {"open_runtime_setup", "verify", "repair", "open_guide"}


def test_the_route_says_attention_when_the_window_does_not_identify_itself(api) -> None:
    client, _ = api()
    with client:
        body = client.get("/api/v1/readiness").json()
    assert body["overall"] == "attention" and body["ready"] is False
    assert {item["id"]: item["state"] for item in body["components"]}["app"] == "unknown"


def test_the_route_reports_a_machine_without_a_runtime_as_blocked(api) -> None:
    client, setup = api(
        runtime=FakeRuntime(status="not_configured"),
        setup=FakeSetup(setup_state(wslInstalled=False, distributionInstalled=False,
                                    status="not_started", progress=0)))
    with client:
        body = client.get("/api/v1/readiness", params={
            "appVersion": "0.4.0-test", "appRevision": "abc1234"}).json()
    assert body["overall"] == "blocked" and body["ready"] is False
    by_id = {item["id"]: item for item in body["components"]}
    assert by_id["runtime"]["state"] == "blocked"
    assert by_id["runtime"]["actions"][0]["kind"] == "open_runtime_setup"
    assert by_id["tools"]["state"] == "blocked" and by_id["pdk"]["state"] == "blocked"
    assert setup.recorded == []


def test_the_route_takes_the_project_and_embeds_the_preflight_on_request(api) -> None:
    pdk = FakePdk(installation(sourceCommits=[GF180_PIN]))
    client, _ = api(projects=FakeProjects({"asic": {"pdk": "gf180mcuD"}}), pdk_installation=pdk)
    with client:
        body = client.get("/api/v1/readiness", params={
            "descriptorPath": "C:/p/x.sbproj", "preflight": "true", "refresh": "true",
            "location": "D:\\NanoMuck\\wsl", "appVersion": "0.4.0-test",
            "appRevision": "abc1234"}).json()
    assert pdk.nodes == ["gf180mcuD"]
    assert body["preflight"]["location"] == "D:\\NanoMuck\\wsl"
    assert {check["id"] for check in body["preflight"]["checks"]} >= {"windows", "disk"}


def test_the_preflight_route_is_computed_on_request(api) -> None:
    client, setup = api()
    with client:
        body = client.get("/api/v1/readiness/preflight", params={
            "location": "D:\\NanoMuck\\wsl"}).json()
    assert set(body) == {
        "checkedAt", "location", "suggestedLocation", "alternativeLocation", "minimumFreeBytes",
        "recommendedFreeBytes", "minimumDerivation", "canStart", "summary", "checks", "stop"}
    assert body["minimumFreeBytes"] == MINIMUM_FREE_BYTES
    assert body["recommendedFreeBytes"] == RECOMMENDED_FREE_BYTES
    assert body["minimumDerivation"] == MINIMUM_DERIVATION
    for check in body["checks"]:
        assert set(check) == {"id", "label", "state", "value", "message", "nextStep"}
        assert check["message"] and check["nextStep"] and check["state"] in {
            "ok", "attention", "blocked", "unknown"}
    assert setup.recorded == []


def test_the_verify_route_records_a_pass_and_refuses_when_it_cannot_run(api) -> None:
    client, setup = api(setup=FakeSetup(setup_state(status="not_started", progress=0)))
    with client:
        passed = client.post("/api/v1/runtime/wsl/verify")
    assert passed.status_code == 200
    body = passed.json()
    assert body["passed"] is True and body["state"]["status"] == "ready"
    assert len(setup.recorded) == 1

    busy, busy_setup = api(setup=FakeSetup(setup_state(status="installing_wsl", progress=0.1)))
    with busy:
        refused = busy.post("/api/v1/runtime/wsl/verify")
    assert refused.status_code == 409 and "running" in refused.json()["detail"]
    assert busy_setup.recorded == []

    nothing, nothing_setup = api(setup=FakeSetup(setup_state(distributionInstalled=False,
                                                              status="not_started")))
    with nothing:
        refused = nothing.post("/api/v1/runtime/wsl/verify")
    assert refused.status_code == 409 and "nothing" in refused.json()["detail"]


def test_the_verify_route_reports_a_failure_without_recording(api) -> None:
    client, setup = api(setup=FakeSetup(setup_state(status="not_started", progress=0)),
                        toolchain=FakeToolchain(tool_status(("openroad",))))
    with client:
        response = client.post("/api/v1/runtime/wsl/verify")
    body = response.json()
    assert response.status_code == 200 and body["passed"] is False
    assert body["missing"] == ["OpenROAD"] and setup.recorded == []
    assert body["state"]["status"] == "not_started"


def test_the_verify_route_is_a_post_only(api) -> None:
    client, _ = api()
    with client:
        assert client.get("/api/v1/runtime/wsl/verify").status_code == 405


# ----------------------------------------------------------------------------------- preflight


async def test_another_verilator_than_the_checked_one_is_named() -> None:
    import json

    manifest = json.loads((Path(__file__).resolve().parents[2] / "runtime" / "toolchains"
                           / "lts-candidate.json").read_text(encoding="utf-8"))
    assert CHECKED_VERILATOR == next(
        tool["version"] for tool in manifest["tools"] if tool["id"] == "verilator")
    for printed, named in (("Verilator 5.032 2025-01-01 rev (Debian 5.032-1)", True),
                           ("Verilator 5.020 2024-01-01 rev (Debian 5.020-1)", False)):
        status = tool_status()
        status.tools[0].version = printed
        tools = part(await report_for(make_service(toolchain=FakeToolchain(status),
                                                   pdk=FakePdk())), "tools")
        assert tools.state == "ready"
        assert ("Verilator 5.032 is installed; this release was checked with 5.020. If a project's "
                "lock file records another Verilator than yours, an RTL to GDS run that also "
                "simulates is refused; nothing else compares it." in tools.detail) is named


def run_preflight(host: FakeHost, location: str | None = None,
                  setup: RuntimeSetupState | None = None):
    return make_service(host=host)._preflight.run(location, setup)


def checks(preflight: Any) -> dict[str, Any]:
    return {check.id: check for check in preflight.checks}


def test_a_healthy_windows_11_pc_can_start_setup() -> None:
    preflight = run_preflight(FakeHost())
    assert preflight.canStart and preflight.summary == "This PC is ready for setup."
    assert {check.state for check in preflight.checks} == {"ok"}
    assert [check.id for check in preflight.checks] == [
        "windows", "wsl", "virtualization", "location", "disk", "memory", "proxy"]
    assert "Windows 11 Pro" in checks(preflight)["windows"].value
    assert "build 22631" in checks(preflight)["windows"].value
    # Next to NanoMuck's own folder, not inside it: that one goes when the app is removed.
    assert preflight.suggestedLocation == "C:\\Users\\Ada\\AppData\\Local\\NanoMuck-Linux"
    assert preflight.location == preflight.suggestedLocation
    assert preflight.alternativeLocation is None
    assert "2.3.26.0" in checks(preflight)["wsl"].value


@pytest.mark.parametrize(("build", "edition", "machine", "state"), [
    (26300, "CoreSingleLanguage", "AMD64", "ok"),
    (22000, "Core", "AMD64", "ok"),
    (19045, "Professional", "AMD64", "attention"),       # Windows 10 22H2: not a tested system
    (19041, "Professional", "AMD64", "attention"),
    (18363, "Professional", "AMD64", "blocked"),         # before `wsl --install`
    (22631, "Professional", "ARM64", "attention"),       # x64 only
    (20348, "ServerStandard", "AMD64", "attention"),
])
def test_windows_edition_build_and_architecture(build, edition, machine, state) -> None:
    host = FakeHost(windows=WindowsInfo("x", f"10.0.{build}", build, edition), machine=machine)
    check = checks(run_preflight(host))["windows"]
    assert check.state == state, (build, edition, machine)
    assert check.message and check.nextStep
    if state == "blocked":
        assert "19041" in check.message and "Update Windows" in check.nextStep


def test_windows_that_will_not_say_its_version_is_unknown() -> None:
    assert checks(run_preflight(FakeHost(windows=None)))["windows"].state == "unknown"


def test_wsl_missing_is_a_next_step_not_a_blocker() -> None:
    preflight = run_preflight(FakeHost(wsl=(False, None)))
    wsl = checks(preflight)["wsl"]
    assert wsl.state == "attention" and "not installed" in wsl.value
    assert "administrator" in wsl.nextStep and preflight.canStart
    assert checks(run_preflight(FakeHost(wsl=(None, None))))["wsl"].state == "unknown"
    assert checks(run_preflight(FakeHost(wsl=(True, None))))["wsl"].value.startswith("installed")


def test_virtualization_off_blocks_and_unknown_stays_unknown() -> None:
    off = run_preflight(FakeHost(virtualization=(False, "the firmware reports it disabled")))
    assert checks(off)["virtualization"].state == "blocked" and not off.canStart
    assert "firmware" in checks(off)["virtualization"].nextStep
    assert "Fix before installing: Virtualization." == off.summary  # the name as the line has it
    unknown = run_preflight(FakeHost(virtualization=(None, "Windows did not report it")))
    assert checks(unknown)["virtualization"].state == "unknown" and unknown.canStart


@pytest.mark.parametrize(("free", "state"), [
    (10 * GIB, "blocked"), (MINIMUM_FREE_BYTES - 1, "blocked"), (MINIMUM_FREE_BYTES, "attention"),
    (30 * GIB, "attention"), (RECOMMENDED_FREE_BYTES, "ok"), (400 * GIB, "ok"), (None, "unknown"),
])
def test_free_disk_space_against_the_documented_minimum(free, state) -> None:
    preflight = run_preflight(FakeHost(free={"C": 200 * GIB, "D": free}), "D:\\chips")
    check = checks(preflight)["disk"]
    assert check.state == state and check.label == "Drive D: (the Linux disk)"
    assert preflight.canStart is (state != "blocked")
    if state == "blocked":
        assert "Setup needs at least 20 GB free and drive D: has" in check.message


@pytest.mark.parametrize(("wsl", "needs"), [(False, 25), (True, 22), (None, 22)])
def test_one_drive_for_everything_needs_room_for_windows_too(wsl, needs) -> None:
    for free, state in ((needs * GIB - 1, "blocked"), (needs * GIB, "attention"),
                        (RECOMMENDED_FREE_BYTES, "ok")):
        found = checks(run_preflight(FakeHost(free={"C": free}, wsl=(wsl, None)), "C:\\chips"))
        assert found["disk"].state == state and found["disk"].label == "Free disk space"
        assert not {"windows-drive", "temporary-drive"} & set(found)
        if state == "blocked":
            assert f"at least {needs} GB free and drive C: has" in found["disk"].message


# A PC of 26 December 2026: the program was in D:\nanomuck, and that folder was chosen for the
# Linux disk too. The drive of Windows was full.
FULL_C = dict(free={"C": 465 * MIB, "D": 201 * GIB}, drives=("C:\\", "D:\\"), wsl=(False, None),
              folders={"D:\\nanomuck": (True, True, True)})


def test_a_full_windows_drive_is_named_although_the_linux_disk_goes_to_another_one() -> None:
    preflight = run_preflight(FakeHost(**FULL_C), "D:\\nanomuck")
    found = checks(preflight)
    windows, linux, folder = found["windows-drive"], found["disk"], found["location"]
    assert f"{windows.label}: {windows.value}" == "Drive C: (Windows and WSL): 465 MB free"
    assert f"{linux.label}: {linux.value}" == "Drive D: (the Linux disk): 201 GB free"
    assert (windows.state, linux.state, folder.state) == ("blocked", "ok", "blocked")
    assert preflight.canStart is False
    assert preflight.summary == ("Fix before installing: Where the Linux disk goes and "
                                 "Drive C: (Windows and WSL).")
    assert "at least 5 GB there" in windows.message and "Free up space on drive C:" in \
        windows.nextStep
    # With no folder chosen, the one that is filled in is not inside that of the program either.
    host = FakeHost(**{**FULL_C, "folders": {"D:\\NanoMuck": (True, True, True)}})
    assert run_preflight(host).location == "D:\\NanoMuck-linux"
    # The program itself is in that folder.
    said = f"{folder.message} {folder.nextStep}"
    assert "is not empty" in said and "for example D:\\nanomuck-linux." in said
    assert not re.search(r"\bempty (it|the folder)|\bdelete\b|\bremove\b", said, re.I)


def test_what_helps_against_a_full_drive_is_named() -> None:
    """With C: nearly full, "choose a folder on a roomier drive" led to the next stop: Windows and
    WSL need C: in any case. And on a PC with one drive there is no roomier one."""
    def step(wsl: bool = False, location: str = "C:\\chips", **free: int) -> str:
        host = FakeHost(free=free, wsl=(wsl, None), drives=tuple(f"{name}:\\" for name in free))
        check = checks(run_preflight(host, location))["disk"]
        assert check.state == "blocked"
        return check.nextStep

    storage = " Windows shows what takes the space: Settings, System, Storage."
    # One drive.
    assert step(C=23 * GIB) == (
        "Free up space on drive C:, so that at least 25 GB are free there." + storage)
    # Another drive has the room: it is named, but only what stays on C: has to be freed there.
    other = "for example D:\\NanoMuck\\wsl"
    assert step(C=3 * GIB, D=201 * GIB) == (
        f"Free up space on drive C:, so that at least 5 GB are free there.{storage} Then choose a "
        f"folder on another drive for the Linux disk, {other}.")
    assert "at least 2 GB are free there" in step(True, C=1 * GIB, D=201 * GIB)
    assert step(C=6 * GIB, D=201 * GIB) == (
        f"Choose a folder on another drive, {other}. Or free up space on drive C:, so that at "
        "least 25 GB are free there.")
    # The other drive is too full as well, or it is the one of Windows, which needs more.
    assert "another drive" not in step(C=6 * GIB, D=19 * GIB)
    assert "another drive" not in step(location="D:\\chips", C=24 * GIB, D=3 * GIB)
    assert "for example C:\\NanoMuck\\wsl" in step(location="D:\\chips", C=25 * GIB, D=3 * GIB)
    # The disk of an environment that is there cannot go to another drive.
    host = FakeHost(free={"C": 201 * GIB, "D": 1 * GIB}, drives=("C:\\", "D:\\"))
    assert "folder" not in checks(run_preflight(host, None, setup_state()))["disk"].nextStep


def test_free_space_is_never_rounded_up_to_what_is_needed() -> None:
    """24.6 GB were called 25 GB, of the 25 GB that setup needs."""
    found = checks(run_preflight(FakeHost(free={"C": 25 * GIB - 400 * MIB}, wsl=(False, None))))
    assert found["disk"].value == "24 GB free" and "drive C: has 24 GB" in found["disk"].message
    host = FakeHost(free={"C": 5 * GIB - 30 * MIB, "D": 201 * GIB}, wsl=(False, None))
    assert checks(run_preflight(host, "D:\\chips"))["windows-drive"].value == "4.9 GB free"


@pytest.mark.parametrize("there", [2.6, 3, 5.7])
def test_the_room_that_is_named_is_enough(there: float) -> None:
    """With 2.6 GB in the disk it said "needs at least 17 GB free and drive D: has 17 GB"."""
    where = "D:\\NanoMuck-linux"
    stopped = setup_state(status="failed", distributionInstalled=False, installLocation=where)
    wrong, needed = [], set()
    for tenths in range(135, 186):
        host = FakeHost(free={"C": 200 * GIB, "D": tenths * GIB // 10},
                        folders={where: (True, True, True)}, disks={where: int(there * GIB)})
        preflight = make_service(host=host)._preflight.run(where, stopped, answered=False)
        disk = checks(preflight)["disk"]
        free, needs = (int(re.search(pattern, text)[1]) for pattern, text in (  # type: ignore[index]
            (r"^(\d+) GB free$", disk.value), (r"(\d+) GB (?:free and|needed)", disk.message)))
        if (disk.state == "blocked") is not (needs > free) or (
                disk.state == "blocked" and f"{needs} GB are free there" not in disk.nextStep):
            wrong.append(f"{tenths / 10} GB: {disk.value}. {disk.message} {disk.nextStep}")
        needed |= {needs * GIB, preflight.minimumFreeBytes}
    assert wrong == [] and len(needed) == 1                    # one figure, also under the folder


def test_the_folder_for_temporary_files_can_be_on_a_third_drive() -> None:
    host = FakeHost(free={"C": 6 * GIB, "D": 201 * GIB, "T": 300 * MIB}, wsl=(False, None),
                    temporary="T:\\temp\\")
    found = checks(run_preflight(host, "D:\\chips"))
    assert [check.label for check in (found["windows-drive"], found["temporary-drive"],
                                      found["disk"])] == [
        "Drive C: (Windows and WSL)", "Drive T: (temporary files)", "Drive D: (the Linux disk)"]
    assert found["temporary-drive"].state == "blocked"
    assert "swap file" in found["temporary-drive"].message
    assert "swap file and the download" not in found["windows-drive"].message
    # On the drive of the Linux disk both needs count.
    both = checks(run_preflight(FakeHost(free={"C": 99 * GIB, "D": 20 * GIB},
                                         temporary="D:\\temp"), "D:\\chips"))
    assert both["disk"].label == "Drive D: (temporary files and the Linux disk)"
    assert both["disk"].state == "blocked" and "21 GB" in both["disk"].message
    assert "temporary-drive" not in both
    # Windows did not say where it is: no guess.
    assert "temporary-drive" not in checks(run_preflight(FakeHost(temporary=None), "D:\\chips"))


def test_a_folder_that_is_named_or_filled_in_passes_the_next_check() -> None:
    """The temporary files on D: need room there too, and Windows needs its own on C:."""
    def pc(d: float, **changes: Any) -> FakeHost:
        return FakeHost(**{**dict(free={"C": 6 * GIB, "D": int(d * GIB)}, wsl=(False, None),
                                  drives=("C:\\", "D:\\"), temporary="D:\\temp\\"), **changes})
    named = "for example D:\\NanoMuck\\wsl"
    assert named not in checks(run_preflight(pc(20.5), "C:\\chips"))["disk"].nextStep
    assert named in checks(run_preflight(pc(21), "C:\\chips"))["disk"].nextStep
    assert run_preflight(pc(21), "D:\\NanoMuck\\wsl").canStart
    # The same for the folder that is filled in when Windows compresses the drive.
    packed = {"C:\\": "compressed"}
    for d, taken in ((20.5, False), (21, True)):
        filled = run_preflight(pc(d, packed=packed, free={"C": 200 * GIB, "D": int(d * GIB)}))
        assert (filled.location == "D:\\NanoMuck\\wsl") is filled.canStart is taken
    for c, taken in ((24, False), (25, True)):
        filled = run_preflight(pc(200, packed={"D:\\": "compressed"}, local_app_data="D:\\Ada",
                                  free={"C": c * GIB, "D": 200 * GIB}, temporary=None))
        assert (filled.location == "C:\\NanoMuck\\wsl") is filled.canStart is taken


@pytest.mark.parametrize(("wsl", "free", "state"), [
    (False, 5 * GIB - 1, "blocked"), (False, 5 * GIB, "attention"), (False, 10 * GIB, "ok"),
    (True, 2 * GIB - 1, "blocked"), (True, 2 * GIB, "attention"), (True, 4 * GIB, "ok"),
    (None, 2 * GIB, "attention"), (False, None, "unknown"),
])
def test_the_windows_drive_needs_less_when_wsl_is_there(wsl, free, state) -> None:
    host = FakeHost(free={"C": free, "D": 201 * GIB}, wsl=(wsl, None))
    assert checks(run_preflight(host, "D:\\chips"))["windows-drive"].state == state


def test_a_repair_is_never_told_to_wait_for_room() -> None:
    host = FakeHost(free={"C": 465 * MIB, "D": 1 * GIB}, disks={"D:\\NanoMuck": 17 * GIB},
                    folders={"D:\\NanoMuck": (True, True, True)})
    preflight = run_preflight(host, "D:\\NanoMuck", setup_state(status="failed"))
    found = checks(preflight)
    assert preflight.canStart and found["location"].state == "ok"
    assert found["windows-drive"].state == found["disk"].state == "attention"
    assert "3.0 GB" in found["disk"].message or "3 GB" in found["disk"].message  # 17 are there
    # A folder in the question is not needed: the environment has one.
    assert run_preflight(host, None, setup_state()).location == "D:\\NanoMuck"


def test_the_minimum_is_derived_from_recorded_figures() -> None:
    assert MINIMUM_FREE_BYTES == 20 * GIB and RECOMMENDED_FREE_BYTES == 40 * GIB
    # Only figures that were measured or read are quoted, and what was not measured is said.
    for phrase in ("16.2 GB", "17.6 GB", "18,950,914,048 bytes", "rounded up to 20 GB", "40 GB",
                   "one machine, not on a clean one", "was never measured", "1,073,741,824 bytes"):
        assert phrase in MINIMUM_DERIVATION
    assert "about 4 GB" not in MINIMUM_DERIVATION            # a figure nobody measured
    assert human_bytes(20 * GIB) == "20 GB" and human_bytes(1.5 * GIB) == "1.5 GB"
    assert human_bytes(18_950_914_048) == "18 GB" and f"{18_950_914_048 / GIB:.1f}" == "17.6"


def test_the_disk_is_read_where_the_user_chose_to_put_it() -> None:
    host = FakeHost(free={"C": 5 * GIB, "D": 300 * GIB}, drives=("C:\\", "D:\\"))
    on_c = run_preflight(host, "C:\\chips\\wsl")
    assert checks(on_c)["disk"].state == "blocked"
    on_d = run_preflight(host, "D:\\chips\\wsl")
    assert checks(on_d)["disk"].state == "ok" and on_d.canStart
    # The suggestion moves to the roomy drive when the default one is too full.
    assert on_c.alternativeLocation == "D:\\NanoMuck\\wsl"
    assert on_c.suggestedLocation.startswith("C:\\Users\\Ada\\AppData\\Local")
    # With no folder chosen, the checks are about the folder that Runtime Setup fills in.
    nothing_chosen = run_preflight(host)
    assert nothing_chosen.location == "D:\\NanoMuck\\wsl" and nothing_chosen.canStart
    assert checks(nothing_chosen)["location"].value == "D:\\NanoMuck\\wsl"


def test_the_suggested_folder_is_short_and_under_local_app_data() -> None:
    assert len(run_preflight(FakeHost()).suggestedLocation) < 80
    long_profile = "C:\\Users\\" + "x" * 230 + "\\AppData\\Local"
    suggestion = run_preflight(FakeHost(local_app_data=long_profile)).suggestedLocation
    assert suggestion == "C:\\NanoMuck\\wsl" and len(suggestion) <= MAX_LOCATION_CHARS
    assert run_preflight(FakeHost(local_app_data=None)).suggestedLocation == "C:\\NanoMuck\\wsl"


@pytest.mark.parametrize(("location", "folders", "volume", "state", "phrase"), [
    ("D:\\NanoMuck\\wsl", {}, Volume("NTFS", "fixed"), "ok", "can hold"),
    ("wsl", {}, Volume("NTFS", "fixed"), "blocked", "not a full path"),
    ("D:\\", {}, Volume("NTFS", "fixed"), "blocked", "whole drive"),
    ("\\\\nas\\share\\wsl", {}, None, "blocked", "network share"),
    ("D:\\" + "a" * 220, {}, Volume("NTFS", "fixed"), "blocked", "too long"),
    ("D:\\data", {"D:\\data": (True, True, True)}, Volume("NTFS", "fixed"), "blocked", "not empty"),
    ("D:\\data", {"D:\\data": (True, False, False)}, Volume("NTFS", "fixed"), "blocked", "a file"),
    ("D:\\data", {"D:\\data": (True, True, False)}, Volume("NTFS", "fixed"), "ok", "can hold"),
    ("E:\\wsl", {}, Volume("exFAT", "fixed"), "blocked", "NTFS"),
    ("E:\\wsl", {}, Volume("NTFS", "removable"), "attention", "removable"),
    ("Z:\\wsl", {}, Volume("NTFS", "network"), "blocked", "network drive"),
    ("Q:\\wsl", {}, Volume(None, "missing"), "blocked", "no drive Q: on this PC"),
])
def test_the_chosen_location(location, folders, volume, state, phrase) -> None:
    host = FakeHost(volume=volume, folders=folders, free={"C": 400 * GIB, "D": 400 * GIB,
                                                          "E": 400 * GIB, "Z": 400 * GIB})
    check = checks(run_preflight(host, location))["location"]
    assert check.state == state, location
    assert phrase in check.message
    assert check.nextStep


def test_only_the_folder_of_an_environment_that_is_there_may_have_content() -> None:
    """A setup that stopped has recorded its folder too. That folder cannot take the disk, and
    "Resume setup" stopped there again and again."""
    host = FakeHost(folders={"D:\\NanoMuck": (True, True, True)})
    assert checks(run_preflight(host, "D:\\NanoMuck"))["location"].state == "blocked"
    assert checks(run_preflight(host, "d:\\nanomuck", setup_state()))["location"].state == "ok"
    stopped = setup_state(status="failed", distributionInstalled=False)
    assert checks(run_preflight(host, "D:\\NanoMuck", stopped))["location"].state == "blocked"


def test_a_linux_disk_that_is_in_the_folder_already_is_named_and_left_alone() -> None:
    where = "D:\\chips\\wsl"
    facts = dict(folders={where: (True, True, True), "D:\\chips\\wsl-2": (True, True, False)},
                 disks={where: 3 * GIB})
    stopped = setup_state(status="failed", distributionInstalled=False, installLocation=where)
    check = checks(run_preflight(FakeHost(**facts), where, stopped))["location"]
    assert check.state == "blocked" and "ext4.vhdx" in check.message
    assert "does not touch it" in check.message and "D:\\chips\\wsl-3." in check.nextStep
    # WSL has not answered: nobody can say whether that disk is the one of NanoMuck.
    silent = make_service(host=FakeHost(**facts, free={"D": 18 * GIB}))._preflight
    found = checks(silent.run(where, stopped, answered=False))
    assert found["location"].state == "unknown" and "ext4.vhdx" in found["location"].message
    assert found["disk"].state == "attention"               # 3 of the 20 GB are in the disk already
    assert checks(silent.run(where, answered=False))["location"].state == "blocked"


def test_an_environment_whose_folder_nobody_recorded_is_left_alone() -> None:
    """Its disk can be in the folder that would be suggested. It is not somebody else's."""
    own = "C:\\Users\\Ada\\AppData\\Local\\NanoMuck-Linux"
    host = FakeHost(folders={own: (True, True, True)}, disks={own: 17 * GIB})
    preflight = run_preflight(host, None, setup_state(installLocation=None))
    found = checks(preflight)
    assert preflight.canStart and found["location"].state == "ok"
    assert "was not recorded" in found["location"].message
    assert "disk" not in found and "windows-drive" in found       # nobody knows its drive


@pytest.mark.parametrize(("how", "word"), [("compressed", "compressing"),
                                           ("encrypted", "encrypting")])
def test_a_folder_that_windows_compresses_or_encrypts_cannot_take_the_disk(
        how: str, word: str) -> None:
    own = "C:\\Users\\Ada\\AppData\\Local\\NanoMuck-Linux"
    check = checks(run_preflight(FakeHost(packed={"D:\\chips": how}), "D:\\chips"))["location"]
    assert check.state == "blocked"
    assert check.nextStep == f"Choose a folder that is not {how}, for example {own}."
    # The folder that is filled in is looked at too, although nobody asked for it by name.
    only = FakeHost(packed={"C:\\": how}, drives=("C:\\",))
    preflight = run_preflight(only)
    check = checks(preflight)["location"]
    assert preflight.location == own and not preflight.canStart and check.state == "blocked"
    assert f"Windows keeps what is in this folder {how}" in check.message
    assert check.nextStep == (
        "Make a new folder, right-click it, choose Properties, then Advanced, and clear the tick "
        f"for {word}. Then choose that folder.")


def test_a_folder_that_can_take_the_disk_is_filled_in() -> None:
    """Often only the folder of the account is compressed."""
    profile = {"C:\\Users\\Ada": "compressed"}
    preflight = run_preflight(FakeHost(packed=profile))
    assert preflight.location == "C:\\NanoMuck\\wsl" and preflight.canStart
    assert checks(preflight)["location"].message.startswith("No folder chosen yet.")
    # All of C: is: then another drive, and not because C: is too full.
    two = run_preflight(FakeHost(packed={"C:\\": "compressed"}, drives=("C:\\", "D:\\"),
                                 free={"C": 200 * GIB, "D": 60 * GIB}))
    assert two.location == "D:\\NanoMuck\\wsl" and two.canStart
    assert two.alternativeLocation is None
    # The roomiest drive is no help when its folder cannot take the disk.
    three = run_preflight(FakeHost(packed={"E:\\": "compressed"}, drives=("C:\\", "D:\\", "E:\\"),
                                   free={"C": 9 * GIB, "D": 60 * GIB, "E": 900 * GIB}))
    assert three.location == three.alternativeLocation == "D:\\NanoMuck\\wsl"


def test_a_linux_disk_in_the_suggested_folder_is_named_before_the_start() -> None:
    own = "C:\\Users\\Ada\\AppData\\Local\\NanoMuck-Linux"
    preflight = run_preflight(FakeHost(folders={own: (True, True, True)}, disks={own: 3 * GIB}))
    check = checks(preflight)["location"]
    assert check.state == "blocked" and f"for example {own}-2." in check.nextStep


class StoppedSetup(FakeSetup):
    def __init__(self, reason: Reason | None, again: bool, **changes: Any) -> None:
        super().__init__(setup_state(**{"status": "failed", "error": "x",
                                        "distributionInstalled": False, **changes}))
        self.answer = reason, again

    def stopped(self, _: RuntimeSetupState) -> tuple[Reason | None, bool]:
        return self.answer


async def test_the_check_says_what_a_stopped_setup_needs_and_nothing_twice() -> None:
    space = Reason("space", "Probably: drive C: is too full.", "Free up space.", "no space")
    full = make_service(setup=StoppedSetup(space, True), host=FakeHost(**FULL_C))
    answer = await full.preflight("D:\\nanomuck")               # no WSL, and the record names it
    assert [check.id for check in answer.checks if check.state == "blocked"] == [
        "location", "windows-drive"]
    stop = answer.stop
    assert stop is not None and stop.at == NOW and stop.again
    assert stop.why == 'Probably: drive C: is too full. The log says: "no space"'
    assert stop.wayOut is None                                 # the line of drive C: says it
    # No line covers it: the way out is named here.
    room = make_service(setup=StoppedSetup(space, False))
    assert (await room.preflight("D:\\x")).stop.wayOut == "Free up space."
    # The cause is not known. The second time there is one thing left to try.
    for again in (False, True):
        unknown = make_service(setup=StoppedSetup(Reason("unknown", "Not known."), again))
        stop = (await unknown.preflight("D:\\x")).stop
        assert stop.again is again and stop.wayOut == (AGAIN if again else None)
    # Nothing to do can be named: then nothing is promised.
    bare = (await make_service(setup=StoppedSetup(None, True)).preflight("D:\\x")).stop
    assert (bare.why, bare.wayOut, bare.again) == (None, None, False)
    assert (await make_service().preflight("D:\\x")).stop is None


async def test_the_check_after_a_stop_does_not_use_an_older_answer() -> None:
    setup = StoppedSetup(None, False)
    failed, setup.state = setup.state, setup_state(status="installing_wsl")
    service = make_service(setup=setup)
    await report_for(service)
    setup.state = failed
    assert (await service.preflight("D:\\x")).stop is not None


@pytest.mark.parametrize(("total", "wslconfig", "state", "phrase"), [
    (32 * GIB, None, "ok", "Enough"),
    (16 * GIB, None, "ok", "Enough"),                      # half of 16 GB is exactly 8 GB
    (15 * GIB, None, "attention", "Less than the 8 GB"),    # this developer machine: 7.7 GB
    (16 * GIB, 12 * GIB, "ok", "Enough"),
    (32 * GIB, 4 * GIB, "attention", "Less than the 8 GB"),
    (None, None, "unknown", "could not be read"),
])
def test_memory_and_the_wsl_limit(total, wslconfig, state, phrase) -> None:
    check = checks(run_preflight(FakeHost(memory=total, wslconfig=wslconfig)))["memory"]
    assert check.state == state and phrase in check.message
    if total and wslconfig:
        assert "set in .wslconfig" in check.value
    if total and not wslconfig:
        assert "default of half" in check.value


def test_proxy_variables_are_named_but_never_their_credentials() -> None:
    env = {"https_proxy": "http://ada:s3cret@proxy.corp.example:3128", "NO_PROXY": "localhost",
           "PATH": "x", "http_proxy": ""}
    check = checks(run_preflight(FakeHost(env=env)))["proxy"]
    assert check.state == "attention"
    assert "HTTPS_PROXY=http://proxy.corp.example:3128" in check.value
    assert "NO_PROXY" in check.value
    for secret in ("ada", "s3cret"):
        assert secret not in check.value + check.message + check.nextStep
    assert "HTTP_PROXY=" not in check.value             # an empty variable is not a proxy
    assert checks(run_preflight(FakeHost()))["proxy"].state == "ok"
    assert redact_proxy("proxy:8080") == "proxy:8080"
    assert redact_proxy("socks5://u:p@10.0.0.1:1080") == "socks5://10.0.0.1:1080"


def test_memory_strings_as_wslconfig_writes_them() -> None:
    assert parse_memory("8GB") == 8 * GIB
    assert parse_memory("8192MB") == 8 * GIB
    assert parse_memory(" 4 g ") == 4 * GIB
    assert parse_memory("1.5GB") == int(1.5 * GIB)
    assert parse_memory(str(2 * GIB)) == 2 * GIB
    assert parse_memory("lots") is None and parse_memory("") is None


def test_a_linux_host_gets_only_the_checks_that_apply() -> None:
    host = FakeHost(system="linux", windows=None, machine="x86_64", free={"C": 99 * GIB})
    preflight = run_preflight(host)
    assert [check.id for check in preflight.checks] == ["disk", "memory", "proxy"]
    assert checks(preflight)["memory"].state == "ok"


def test_every_check_has_a_plain_message_and_a_next_step() -> None:
    hosts = [
        FakeHost(), FakeHost(wsl=(False, None), virtualization=(False, "off")),
        FakeHost(free={"C": 1 * GIB}, memory=4 * GIB, env={"HTTP_PROXY": "p:1"}),
        FakeHost(windows=None, wsl=(None, None), virtualization=(None, "?"), memory=None,
                 free={}),
    ]
    for host in hosts:
        for location in (None, "D:\\x", "nope"):
            for check in run_preflight(host, location).checks:
                assert check.label and check.value and check.message and check.nextStep
                assert check.message[0].isupper() and check.message.endswith((".", "?"))


# --------------------------------------------------------------------------------- the real host


def test_the_real_host_answers_without_guessing() -> None:
    """SystemHost reads this machine, whatever it is: every method answers or says None."""
    host = SystemHost()
    assert host.system() in {"windows", "linux", "darwin"}
    assert host.memory_total() is None or host.memory_total() > 0
    assert host.disk_free(str(__import__("pathlib").Path.home())) is None or \
        host.disk_free(str(__import__("pathlib").Path.home())) > 0
    assert host.folder_state(str(__import__("pathlib").Path.home().parent))[1] is True
    assert host.folder_state("Z:\\definitely\\not\\here\\" + "q" * 20) == (False, False, False)
    assert host.wslconfig_memory() is None or host.wslconfig_memory() > 0
    assert isinstance(host.fixed_drives(), list)
    for folder in (host.windows_folder(), host.temporary_folder()):
        assert Path(folder).is_dir() if host.system() == "windows" else folder is None
    assert host.linux_disk(str(Path.home() / "not-there")) is None


@pytest.mark.skipif(sys.platform != "win32", reason="folder attributes exist on Windows only")
def test_the_real_host_sees_a_compressed_folder(tmp_path: Path) -> None:
    host = SystemHost()
    before = host.folder_packed(str(tmp_path / "new" / "wsl"))
    folder = tmp_path / "packed"
    folder.mkdir()
    done = subprocess.run(["compact.exe", "/C", str(folder)], capture_output=True, check=False)
    if done.returncode:
        pytest.skip("this drive cannot compress")
    assert before is None
    assert host.folder_packed(str(folder / "new" / "wsl")) == "compressed"


@pytest.mark.skipif(sys.platform != "win32", reason="drive letters exist on Windows only")
def test_the_real_host_knows_a_drive_letter_nobody_has() -> None:
    import ctypes

    from nanomuckd.readiness import preflight_location

    mask = ctypes.windll.kernel32.GetLogicalDrives()
    free = next(chr(65 + index) for index in range(25, -1, -1) if not mask & (1 << index))
    host = SystemHost()
    assert host.volume(f"{free}:\\wsl") == Volume(None, "missing")
    check = preflight_location(host, f"{free}:\\wsl", "C:\\NanoMuck\\wsl", None)
    assert check.state == "blocked" and f"no drive {free}: on this PC" in check.message
    system = host.volume(os.environ.get("SystemDrive", "C:") + "\\wsl")
    assert system is not None and system.kind == "fixed" and system.filesystem


# ------------------------------------------------------------------------------------ the guide

ROOT = Path(__file__).resolve().parents[2]
FIRST_RUN = ROOT / "docs" / "user-guide" / "FIRST_RUN.md"


def heading_anchors(path: Path) -> set[str]:
    """The anchors GitHub gives a Markdown file's headings: lower case, punctuation dropped, spaces
    turned into hyphens."""
    anchors = set()
    for line in path.read_text(encoding="utf-8").splitlines():
        if re.match(r"#{1,6} ", line):
            text = re.sub(r"[^\w\s-]", "", line.lstrip("#").strip().lower())
            anchors.add(re.sub(r"\s", "-", text))
    return anchors


def test_every_guide_link_the_service_sends_points_at_a_real_heading() -> None:
    import nanomuckd.readiness as module

    source = Path(module.__file__).read_text(encoding="utf-8")
    first_run = heading_anchors(FIRST_RUN)
    sent = set(re.findall(r'_guide\(\s*"[a-z]+",\s*"([a-z-]+)"', source))
    assert sent == {"the-app", "the-linux-runtime", "the-tools", "the-pdk"}
    assert sent <= first_run, sorted(sent - first_run)
    document, anchor = module.PDK_GUIDE.split("#")
    assert anchor in heading_anchors(ROOT / document), module.PDK_GUIDE
    assert module.GUIDE == "docs/user-guide/FIRST_RUN.md" and FIRST_RUN.is_file()


def test_every_section_the_panel_shows_is_in_the_guide_it_names() -> None:
    """The window carries a short copy of each guide section (ide/readiness.ts, GUIDE); the file it
    says the same text is in must have a heading for each."""
    text = (ROOT / "app" / "src" / "ide" / "readiness.ts").read_text(encoding="utf-8")
    block = text.split("export const GUIDE:", 1)[1].split("\n};", 1)[0]
    shown = set(re.findall(r'^  "([a-z-]+)": \{', block, re.MULTILINE))
    assert shown == {"the-app", "the-service", "the-linux-runtime", "the-tools", "the-pdk"}
    assert shown <= heading_anchors(FIRST_RUN), sorted(shown - heading_anchors(FIRST_RUN))
    mapped = re.search(r"guideKey\(.*?\{ (app: .*?) \}\[", text, re.DOTALL)
    assert mapped is not None
    assert set(re.findall(r'"([a-z-]+)"', mapped.group(1))) == shown


def test_every_relative_link_in_the_guide_resolves() -> None:
    text = FIRST_RUN.read_text(encoding="utf-8")
    links = re.findall(r"\]\(([^)\s]+)\)", text)
    assert len(links) >= 8
    for link in links:
        if link.startswith(("http://", "https://")):
            continue
        target, _, anchor = link.partition("#")
        path = (FIRST_RUN.parent / target) if target else FIRST_RUN
        assert path.is_file(), link
        if anchor:
            assert anchor in heading_anchors(path), link


def test_the_guide_quotes_the_disk_derivation_the_panel_shows() -> None:
    quoted = " ".join(re.sub(r"(?m)^>\s?", "", FIRST_RUN.read_text(encoding="utf-8")).split())
    assert " ".join(MINIMUM_DERIVATION.split()) in quoted
    assert "**20 GB free**" in quoted and "recommended **40 GB**" in quoted
