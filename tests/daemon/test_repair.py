"""Recovery (checklist INS-8): the repair plan and the few safe fixes it can run.

Everything runs against fakes of the runtime, the setup record's host, the process list and
``wsl.exe``, so no tool, no WSL command and no installer is started. The setup record is the real
``WslSetupManager`` on a temporary folder: a repair that rewrites it is read back the way the app
reads it. What these tests protect, in order of importance:

* repair never deletes anything, never touches a project, a run or any WSL distribution but the
  managed one, and never runs a command outside a short list (asserted by scanning the code and by
  recording every call);
* it runs only ids the plan lists now, only executable ones, only after an acknowledgement, and
  never while something is running;
* every fix is idempotent, and every executed fix is logged with what, when and how it ended;
* the plan says, for each item, what is wrong, the evidence, the exact command or steps, whether it
  needs elevation or a restart, and why a guided item is not run from here.
"""

from __future__ import annotations

import ast
import asyncio
import json
import os
import re
import shutil
import subprocess
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from nanomuckd import repair
from nanomuckd.models import RuntimeStatus, ToolchainStatus
from nanomuckd.repair import (
    EXECUTABLE,
    LOW_DISK_BYTES,
    NEVER,
    ORDER,
    STALE_QUIET,
    Busy,
    RepairRefused,
    RepairService,
    SubprocessWslControl,
    WindowsSetupProcesses,
    build_router,
    busy_from_activity,
    derive_items,
    terminate_command,
)
from nanomuckd.runtime import ProcessResult, WslSetupManager
from nanomuckd.runtime import wsl as linux
from nanomuckd.toolchain import TOOLS
from nanomuckd.toolchains.installed import RUNTIME_DOCTOR
from test_readiness import (
    GIB,
    FakeHost,
    FakePdk,
    FakeProjects,
    FakeToolchain,
    make_service,
    tool_status,
)

IDE = {"Origin": "http://localhost:1420"}
APP = {"app_version": "0.4.0-test", "app_revision": "abc1234"}
ALL_TOOLS = tuple(tool_id for tool_id, _, _ in TOOLS)
OS_RELEASE = 'NAME="Ubuntu"\nVERSION_ID="24.04"\n'


def clock() -> datetime:
    return datetime.now(UTC)


# ---------------------------------------------------------------------------------------- fakes


class RepairRuntime:
    """The managed runtime as repair sees it. Every call is recorded; nothing can run a command
    other than the one read-only ``systemctl show`` the plan asks."""

    def __init__(self, *, kind: str = "wsl", state: str = "available", answers: bool = True,
                 doctor: bool = True, policy: str | None = "continue", swap_unit: bool = False,
                 stuck_for: int = 0) -> None:
        self.kind, self.state, self.answers, self.doctor = kind, state, answers, doctor
        self.policy, self.swap_unit, self.stuck_for = policy, swap_unit, stuck_for
        self.calls: list[tuple[str, Any]] = []

    def status(self) -> RuntimeStatus:
        return RuntimeStatus(type=self.kind, status=self.state,  # type: ignore[arg-type]
                             detail=f"{self.kind} {self.state}")

    def default_pdk_root(self) -> str:
        return "/opt/siliconbench/pdks"

    async def read_text(self, path: str, limit: int = 65536) -> str | None:
        self.calls.append(("read_text", path))
        if self.stuck_for > 0:
            self.stuck_for -= 1
            return None
        return OS_RELEASE if self.answers and path == "/etc/os-release" else None

    async def path_is_file(self, path: str) -> bool:
        self.calls.append(("path_is_file", path))
        return (path == RUNTIME_DOCTOR and self.doctor) or (
            path == repair.SWAP_UNIT and self.swap_unit)

    async def run(self, command: list[str], cwd: Path, on_output: Any,
                  cancel: asyncio.Event) -> ProcessResult:
        self.calls.append(("run", tuple(command)))
        if command[:2] == ["systemctl", "show"] and self.policy is not None:
            await on_output(self.policy)
            return ProcessResult(returncode=0)
        return ProcessResult(returncode=1)


class FakeWsl:
    def __init__(self, ok: bool = True,
                 said: str = "The operation completed successfully.") -> None:
        self.ok, self.said, self.calls = ok, said, []

    def terminate(self, distribution: str) -> tuple[bool, str]:
        self.calls.append(distribution)
        return self.ok, self.said


class FakeProcesses:
    def __init__(self, found: list[str] | None = None) -> None:
        self.found, self.asked = found, 0

    def find(self) -> list[str] | None:
        self.asked += 1
        return self.found


class Harness:
    """A repair service over a real setup record and fakes for everything else."""

    def __init__(self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, *,
                 distribution: bool = True, wsl: bool = True,
                 tools: ToolchainStatus | None = None, runtime: RepairRuntime | None = None,
                 processes: Sequence[str] | None = (), wsl_control: FakeWsl | None = None,
                 free: dict[str, int | None] | None = None, restart_wait: float = 0.0,
                 pdk: dict[str, Any] | None = None, projects: Any = None) -> None:
        # ``processes``: the setup processes that are alive; ``()`` none; ``None`` the process list
        # could not be read at all.
        class FakeDistro:
            def __init__(self, distribution_name: str | None = None) -> None:
                self.distribution = "NanoMuck"

            def status(self) -> RuntimeStatus:
                return RuntimeStatus(type="wsl", status="available" if distribution
                                     else "not_configured", detail="fake")

        monkeypatch.setattr("nanomuckd.runtime.setup.platform.system", lambda: "Windows")
        monkeypatch.setattr("nanomuckd.runtime.setup.WslRuntime", FakeDistro)
        monkeypatch.setattr(WslSetupManager, "_wsl_installed", staticmethod(lambda: wsl))
        monkeypatch.setattr("nanomuckd.runtime.setup.windows_started_at", lambda: None)
        monkeypatch.setattr("nanomuckd.runtime.setup.time.sleep", lambda _: None)
        monkeypatch.setattr("nanomuckd.runtime.setup.this_pc", lambda: FakeHost(
            free=free or {"C": 200 * GIB, "D": 200 * GIB}))
        self.manager = WslSetupManager(tmp_path / "NanoMuck")
        self.manager.state_root.mkdir(parents=True, exist_ok=True)
        self.runtime = runtime or RepairRuntime(kind="wsl" if distribution else "wsl",
                                                state="available" if distribution
                                                else "not_configured")
        self.toolchain = FakeToolchain(tools or tool_status())
        self.readiness = make_service(
            runtime=self.runtime, setup=self.manager, toolchain=self.toolchain,
            **({"projects": projects} if projects else {}),
            pdk=FakePdk(pdk) if pdk else FakePdk(), host=FakeHost(free=free or {"C": 200 * GIB,
                                                                              "D": 200 * GIB}))
        self.busy: list[Busy] = []
        self.running_here = False
        self.processes = FakeProcesses(list(processes) if processes is not None else None)
        self.wsl = wsl_control or FakeWsl()
        self.sleeps: list[float] = []

        async def sleep(seconds: float) -> None:
            self.sleeps.append(seconds)

        self.service = RepairService(
            self.runtime, self.manager, self.toolchain, self.readiness,
            activity=lambda: list(self.busy), setup_running=lambda: self.running_here,
            host=FakeHost(free=free or {"C": 200 * GIB, "D": 200 * GIB}),
            processes=self.processes, wsl=self.wsl, state_root=self.manager.state_root,
            now=clock, sleep=sleep, restart_wait=restart_wait)

    # the setup record
    def record(self, status: str = "ready", *, age: timedelta = timedelta(0),
               **changes: Any) -> None:
        fields = dict(
            platform="windows", supported=True, wslInstalled=True, distributionInstalled=True,
            distributionName="NanoMuck", installLocation="D:\\NanoMuck", status=status,
            progress=1 if status == "ready" else 0.5, detail="recorded",
            commands=[["wsl.exe", "-l"]], logs=["[nanomuck] one", "[nanomuck] two"],
            error=None, updatedAt=(clock() - age).isoformat())
        fields.update(changes)
        self.manager.state_path.write_text(json.dumps(fields), encoding="utf-8")

    async def plan(self, **options: Any) -> Any:
        return await self.service.plan(**{**APP, **options})

    async def run(self, ids: list[str], **options: Any) -> Any:
        return await self.service.run(ids, acknowledged=True, **{**APP, **options})


@pytest.fixture
def make(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    def build(**options: Any) -> Harness:
        return Harness(tmp_path, monkeypatch, **options)
    return build


def ids(plan: Any) -> list[str]:
    return [item.id for item in plan.items]


def item(plan: Any, item_id: str) -> Any:
    return next(entry for entry in plan.items if entry.id == item_id)


def with_checks(status: ToolchainStatus, *, oom: bool, swap: bool) -> ToolchainStatus:
    checks = [check.model_copy(update={"ok": oom if check.id == "oom_policy" else swap})
              for check in status.checks]
    return status.model_copy(update={"checks": checks})


# ------------------------------------------------------------------------------------ a healthy PC


async def test_a_machine_that_passes_every_check_needs_no_repair(make) -> None:
    harness = make()
    harness.record("ready")
    plan = await harness.plan()
    assert plan.items == [] and plan.overall == "ready"
    assert plan.summary == "Nothing needs repairing: every check passed just now."
    assert plan.busy == [] and plan.unchecked == [] and plan.log == []
    assert plan.never == list(NEVER)
    assert any("projects" in line and "recorded runs" in line for line in plan.never)
    assert harness.wsl.calls == [] and harness.processes.asked == 0


PDK_MISSING = {"installed": False, "pdkRoot": "/opt/siliconbench/pdks", "sourceCommits": [],
               "pinMatches": None, "scls": {}, "analogReady": False, "missing": [],
               "klayoutDrcDeck": None, "detail": "Not installed."}


async def scenario(make, item_id: str) -> Any:
    """A plan on a machine that has exactly the fault ``item_id`` fixes."""
    if item_id == "state-folder":
        harness = make()
        shutil.rmtree(harness.manager.state_root)
    elif item_id == "state-folder-blocked":
        harness = make()
        shutil.rmtree(harness.manager.state_root)
        harness.manager.state_root.write_text("not a folder", encoding="utf-8")
    elif item_id == "stale-setup-record":
        harness = make()
        harness.record("installing_toolchain", age=timedelta(minutes=10))
    elif item_id == "free-disk-space":
        harness = make(free={"C": 200 * GIB, "D": 2 * GIB})
        harness.record("failed", error="tar: write error",
                       logs=["tar: /nix/store/x: No space left on device"])
    elif item_id == "restart-wsl":
        harness = make(tools=tool_status(ALL_TOOLS))
        harness.record("ready")
    elif item_id == "reverify":
        harness = make()                                         # installed, never verified
    elif item_id == "resume-setup":
        harness = make(distribution=False, wsl=False)
        harness.record("reboot_required", distributionInstalled=False, wslInstalled=False)
    elif item_id == "reprovision-runtime":
        harness = make(tools=tool_status(("cace", "xschem")))
        harness.record("not_started")
    elif item_id == "wait-for-tools":
        harness = make(tools=tool_status(silent=("magic",)))
        harness.record("ready")
    elif item_id == "install-pdk":
        harness = make(pdk=PDK_MISSING)
        harness.record("ready")
    elif item_id == "restart-app":
        harness = make()
        harness.record("ready")
        return harness, await harness.plan(app_version="0.3.9", app_revision="old1234")
    else:
        raise AssertionError(f"no scenario for {item_id}")
    return harness, await harness.plan()


@pytest.mark.parametrize("item_id", sorted(ORDER, key=ORDER.__getitem__))
async def test_every_item_says_what_is_wrong_why_and_what_it_cannot_touch(
        make, item_id: str) -> None:
    """One scenario per plan item, so none can be added without a test: each item names the fault,
    the evidence, the exact command or steps, what it needs and that it loses nothing."""
    _, plan = await scenario(make, item_id)
    assert item_id in ids(plan), f"{item_id} was not proposed: {ids(plan)}"
    previous = 0
    for entry in plan.items:
        assert entry.id in ORDER and entry.order == ORDER[entry.id] and entry.order > previous
        previous = entry.order
        assert entry.title and entry.problem and entry.steps and entry.dataSafety
        assert entry.evidence and all(row.label and row.value for row in entry.evidence)
        assert entry.command or entry.steps                      # the exact command or the steps
        assert entry.action.label and entry.action.kind in {
            "run", "open_runtime_setup", "open_guide", "manual"}
        assert (entry.action.kind == "run") is entry.executable
        assert entry.canLoseData is False                        # repair never loses saved data
        assert entry.executable is (entry.id in EXECUTABLE)
        assert (entry.whyNotExecutable is None) is entry.executable   # a guided item says why
        assert isinstance(entry.needsElevation, bool) and entry.needsRestart in {
            "none", "app", "wsl", "windows"}
        if entry.needsRestart != "none":
            assert entry.restartNote
        if entry.needsElevation:
            assert entry.elevationNote
        if entry.command:                                        # the one command is never hidden
            assert entry.command[0] == "wsl.exe" and " ".join(entry.command) in " ".join(
                entry.steps)


def test_the_scenarios_cover_every_item_the_plan_can_propose() -> None:
    derived = set(re.findall(r'_item\(\s*"([a-z-]+)"', Path(repair.__file__).read_text("utf-8")))
    assert derived == set(ORDER), derived ^ set(ORDER)           # no item is missing from ORDER


# -------------------------------------------------------------------------- the state folder


async def test_a_missing_settings_folder_is_recreated_and_the_fix_is_logged(make) -> None:
    harness = make()
    shutil.rmtree(harness.manager.state_root)       # the test, not repair, removes it
    plan = await harness.plan()
    entry = item(plan, "state-folder")
    assert entry.executable and entry.order == ORDER["state-folder"] == min(
        other.order for other in plan.items)
    assert str(harness.manager.state_root) in entry.problem + " ".join(
        row.value for row in entry.evidence)
    assert entry.needsElevation is False and entry.needsRestart == "none"
    assert entry.command is None and "Create the empty folder" in entry.steps[0]

    result = await harness.run(["state-folder"])
    assert result.ok and [r.outcome for r in result.results] == ["done"]
    assert harness.manager.state_root.is_dir() and (harness.manager.state_root / "logs").is_dir()
    logged = json.loads((harness.manager.state_root / "repair-log.json").read_text("utf-8"))
    assert len(logged["entries"]) == 1
    assert {key for key in logged["entries"][0]} >= {
        "actionId", "title", "startedAt", "finishedAt", "outcome", "message", "details"}
    assert logged["entries"][0]["actionId"] == "state-folder"
    assert logged["entries"][0]["outcome"] == "done"
    after = await harness.plan()
    assert "state-folder" not in ids(after)
    assert [entry.actionId for entry in after.log] == ["state-folder"]      # shown in the plan


async def test_running_the_same_fix_twice_changes_nothing_the_second_time(make) -> None:
    harness = make()
    shutil.rmtree(harness.manager.state_root)
    await harness.run(["state-folder"])
    with pytest.raises(RepairRefused, match="not in the repair plan now") as refused:
        await harness.run(["state-folder"])
    assert refused.value.status == 409
    # and the executor itself, called directly, reports that there was nothing to do
    details: list[str] = []
    assert await harness.service._fix_state_folder(details) == (
        "unchanged", f"The folder {harness.manager.state_root} already exists.")
    assert details == []


async def test_a_file_in_the_place_of_the_folder_is_a_guided_item_not_a_deletion(make) -> None:
    harness = make()
    root = harness.manager.state_root
    shutil.rmtree(root)
    root.write_text("not a folder", encoding="utf-8")
    plan = await harness.plan()
    entry = item(plan, "state-folder-blocked")
    assert entry.executable is False and "will not move or delete" in " ".join(entry.steps)
    with pytest.raises(RepairRefused, match="not a repair this service runs"):
        await harness.run(["state-folder-blocked"])
    assert root.read_text(encoding="utf-8") == "not a folder"


# ------------------------------------------------------------------------ a setup nobody runs


async def test_a_setup_record_nobody_owns_is_marked_stopped_and_the_old_one_is_kept(make) -> None:
    harness = make()
    harness.record("installing_toolchain", age=timedelta(minutes=10))
    before = harness.manager.state_path.read_text(encoding="utf-8")
    plan = await harness.plan()
    entry = item(plan, "stale-setup-record")
    assert entry.executable and "no process is running it" in entry.problem
    # The step has the words of the window.
    assert "says setup is installing the chip tools, but" in entry.problem
    assert {row.label: row.value for row in entry.evidence}["Setup processes found"] == "none"
    assert harness.manager.status().status == "installing_toolchain"       # the app still says so
    assert plan.busy == []

    result = await harness.run(["stale-setup-record"])
    assert result.ok and result.results[0].outcome == "done"
    state = harness.manager.status()
    assert state.status == "failed" and "no process was running it" in (state.error or "")
    assert "while it was installing the chip tools." in state.detail
    assert "installing toolchain" not in f"{state.detail} {state.error}".replace("_", " ")
    assert state.commands == [["wsl.exe", "-l"]] and state.installLocation == "D:\\NanoMuck"
    assert state.logs[:2] == ["[nanomuck] one", "[nanomuck] two"]
    assert state.logs[-1].startswith("[repair] Setup stopped before it finished")
    copies = list(harness.manager.state_root.glob("runtime-setup.before-repair-*.json"))
    assert len(copies) == 1 and copies[0].read_text(encoding="utf-8") == before
    after = await harness.plan()
    # the tools answer, so the next step is to record that; had setup been cut short, they would not
    assert "stale-setup-record" not in ids(after) and ids(after) == ["reverify"]
    assert "last setup run failed" in item(after, "reverify").problem


async def test_after_a_setup_nobody_owns_is_stopped_the_person_is_sent_to_resume_it(make) -> None:
    harness = make(tools=tool_status(("cace", "xschem")))          # provisioning never got that far
    harness.record("installing_toolchain", age=timedelta(minutes=10))
    assert (await harness.run(["stale-setup-record"])).ok
    after = await harness.plan()
    assert ids(after) == ["resume-setup"]
    resume = item(after, "resume-setup")
    assert resume.executable is False and resume.action.kind == "open_runtime_setup"
    assert "Setup stopped before it finished" in resume.problem


@pytest.mark.parametrize(("status", "said", "kept"), [
    ("failed", "says the last setup run failed (tar: write error)", "failed"),
    ("reboot_required", "says Windows has to restart to finish enabling WSL", "restart required"),
    ("not_started", "says the environment was never verified", "not verified"),
])
async def test_what_the_tools_answer_now_outranks_what_the_setup_record_still_says(
        make, status: str, said: str, kept: str) -> None:
    harness = make()                                              # every tool answers
    harness.record(status, error="tar: write error" if status == "failed" else None)
    plan = await harness.plan()
    assert ids(plan) == ["reverify"]                              # not "resume": nothing is missing
    entry = item(plan, "reverify")
    assert said in entry.problem and {row.label: row.value for row in entry.evidence} == {
        "Tools answering": "10 of 10", "Setup record": kept}
    result = await harness.run(["reverify"])
    assert result.ok and result.results[0].outcome == "done"
    state = harness.manager.status()
    assert state.status == "ready" and state.error is None
    copies = list(harness.manager.state_root.glob("runtime-setup.before-repair-*.json"))
    assert len(copies) == 1                                       # the record it replaced is kept
    assert json.loads(copies[0].read_text(encoding="utf-8"))["status"] == status
    assert ids(await harness.plan()) == []


@pytest.mark.parametrize("status", ["failed", "reboot_required"])
async def test_a_failed_or_restart_record_with_tools_missing_is_resumed_not_recorded(
        make, status: str) -> None:
    harness = make(tools=tool_status(("cace", "xschem")))
    harness.record(status, error="boom" if status == "failed" else None)
    assert ids(await harness.plan()) == ["resume-setup"]


async def test_protections_missing_beside_a_failed_record_are_still_reported(make) -> None:
    harness = make(tools=tool_status(checks_ok=False))      # every tool answers, no protection
    harness.record("failed", error="boom")
    plan = await harness.plan()
    assert ids(plan) == ["reverify", "reprovision-runtime"]  # record it first, then the rest
    problem = item(plan, "reprovision-runtime").problem
    assert "Protections for large builds are missing" in problem


@pytest.mark.parametrize(("processes", "age", "why"), [
    ([], timedelta(seconds=20), "too recent"),
    (["4242 powershell.exe"], timedelta(minutes=10), "a process is alive"),
    (None, timedelta(minutes=10), "the processes could not be looked for"),
])
async def test_a_setup_record_is_not_called_stale_without_proof(
        make, processes: list[str] | None, age: timedelta, why: str) -> None:
    harness = make(processes=processes)
    harness.record("installing_toolchain", age=age)
    plan = await harness.plan()
    assert "stale-setup-record" not in ids(plan), why
    assert plan.busy, why                                 # and repairs wait, saying so
    with pytest.raises(RepairRefused):
        await harness.run(["stale-setup-record"])
    assert json.loads(harness.manager.state_path.read_text("utf-8"))["status"] == \
        "installing_toolchain"


async def test_a_setup_this_service_is_running_is_never_called_stale(make) -> None:
    harness = make()
    harness.record("installing_toolchain", age=timedelta(minutes=10))
    harness.running_here = True
    plan = await harness.plan()
    assert "stale-setup-record" not in ids(plan) and harness.processes.asked == 0
    assert any("setup is running" in text for text in plan.busy)


async def test_the_fix_proves_staleness_again_when_it_runs(make) -> None:
    harness = make()
    harness.record("installing_toolchain", age=timedelta(minutes=10))
    plan = await harness.plan()
    assert "stale-setup-record" in ids(plan)
    harness.processes.found = ["99 powershell.exe"]         # the process appeared after the plan
    outcome = await harness.service._execute(item(plan, "stale-setup-record"))
    assert outcome.outcome == "failed" and "still running" in outcome.message
    assert json.loads(harness.manager.state_path.read_text("utf-8"))["status"] == \
        "installing_toolchain"
    assert not list(harness.manager.state_root.glob("runtime-setup.before-repair-*"))
    # and through the public entry point the plan is read again, so the fix is not even offered
    with pytest.raises(RepairRefused):
        await harness.run(["stale-setup-record"])


# ------------------------------------------------------------------ a stuck or stale environment


async def test_an_environment_where_no_tool_answers_may_be_restarted_with_one_exact_command(
        make) -> None:
    harness = make(tools=tool_status(ALL_TOOLS))
    harness.record("ready")
    plan = await harness.plan()
    entry = item(plan, "restart-wsl")
    assert entry.executable and entry.command == ["wsl.exe", "--terminate", "NanoMuck"]
    assert entry.needsRestart == "wsl" and entry.needsElevation is False
    assert "None of the tools answered" in entry.problem and "killed for lack of memory" in \
        entry.problem
    assert entry.interrupts and "unsaved work" in entry.interrupts
    assert "other WSL distributions" in " ".join(entry.steps)
    assert "reprovision-runtime" not in ids(plan)           # nothing is judged before a restart

    result = await harness.run(["restart-wsl"])
    assert result.ok and result.results[0].outcome == "done"
    assert harness.wsl.calls == ["NanoMuck"]
    assert "answers" in result.results[0].message
    assert ("read_text", "/etc/os-release") in harness.runtime.calls
    assert result.log[0].actionId == "restart-wsl" and result.log[0].command == entry.command


async def test_what_keeps_linux_awake_ends_before_the_restart(make, monkeypatch) -> None:
    order: list[str] = []

    class Wsl(FakeWsl):
        def terminate(self, distribution: str) -> tuple[bool, str]:
            order.append("terminate")
            return super().terminate(distribution)

    monkeypatch.setattr("nanomuckd.repair.awake.stop", lambda: order.append("awake"))
    harness = make(tools=tool_status(ALL_TOOLS), wsl_control=Wsl())
    harness.record("ready")
    assert (await harness.run(["restart-wsl"])).ok
    assert order == ["awake", "terminate"]


@pytest.mark.parametrize("stopped", [True, False])
async def test_after_a_restart_no_old_answer_of_linux_counts(make, monkeypatch, stopped) -> None:
    """The questions that were open get no answer any more, and the next one has to wake it."""
    done: list[str] = []
    monkeypatch.setattr(linux, "end_questions", lambda: done.append("questions"))
    monkeypatch.setattr(linux.first_question, "forget", lambda: done.append("answers"))
    harness = make(tools=tool_status(ALL_TOOLS), wsl_control=FakeWsl(ok=stopped))
    harness.record("ready")
    assert (await harness.run(["restart-wsl"])).ok is stopped
    assert done == (["questions", "answers"] if stopped else [])


async def test_a_restart_that_leaves_the_environment_silent_says_so(make) -> None:
    harness = make(tools=tool_status(ALL_TOOLS), runtime=RepairRuntime(stuck_for=10_000),
                   restart_wait=6.0)
    harness.record("ready")
    # the environment is silent now, so the plan sees an environment that does not answer at all
    plan = await harness.plan()
    assert "restart-wsl" in ids(plan)
    result = await harness.run(["restart-wsl"])
    assert not result.ok and result.results[0].outcome == "failed"
    assert "did not answer within 6 seconds" in result.results[0].message
    assert harness.wsl.calls == ["NanoMuck"] and harness.sleeps == [3.0, 3.0]
    assert result.log[0].outcome == "failed"


async def test_a_refused_terminate_is_a_failed_fix_not_a_crash(make) -> None:
    harness = make(tools=tool_status(ALL_TOOLS),
                   wsl_control=FakeWsl(ok=False, said="access denied"))
    harness.record("ready")
    result = await harness.run(["restart-wsl"])
    assert result.results[0].outcome == "failed" and "access denied" in result.results[0].message
    assert harness.runtime.calls.count(("read_text", "/etc/os-release")) >= 1   # only the plan's


async def test_an_environment_that_never_got_its_tools_is_not_told_to_restart(make) -> None:
    harness = make(tools=tool_status(ALL_TOOLS), runtime=RepairRuntime(doctor=False))
    harness.record("not_started")
    plan = await harness.plan()
    assert "restart-wsl" not in ids(plan)
    entry = item(plan, "reprovision-runtime")
    assert entry.executable is False and entry.action.kind == "open_runtime_setup"
    # the words of the button as Runtime Setup shows it in this state
    assert entry.action.label == "Open Runtime Setup and choose Repair (re-run setup)"
    assert entry.steps[0].endswith("then choose Repair (re-run setup).")
    assert entry.needsElevation is False and "WSL is already installed" in entry.elevationNote
    assert {row.label for row in entry.evidence} >= {"Verilator", "OpenROAD"}


async def test_setup_that_lost_a_tool_names_the_button_of_a_verified_runtime(make) -> None:
    harness = make(tools=tool_status(("cace",)))
    harness.record("ready")
    entry = item(await harness.plan(), "reprovision-runtime")
    assert entry.action.label == "Open Runtime Setup and choose Repair / verify"
    assert entry.steps[0].endswith("then choose Repair / verify.")


async def test_a_tool_that_is_only_late_is_not_installed_again(make) -> None:
    """Magic is late beside a chip build, and the two protections could not be read either."""
    status = with_checks(tool_status(silent=("magic",)), oom=False, swap=False)
    harness = make(tools=status, runtime=RepairRuntime(swap_unit=True))
    harness.record("ready")
    plan = await harness.plan()
    assert ids(plan) == ["wait-for-tools"]                # no installation and no restart
    entry = plan.items[0]
    assert entry.problem.startswith("1 tool gave no answer: Magic. Linux may be busy")
    assert [(row.label, row.value) for row in entry.evidence] == [("Magic", "no answer")]
    assert entry.steps[0] == "Wait until nothing runs, then choose Check again."
    assert entry.steps[1].startswith("If it still gives no answer") \
        and "Repair / verify" in entry.steps[1]
    assert entry.action.kind == "open_runtime_setup"      # a tool that is really broken
    said = plan.model_dump_json()
    for wrong in ("not found", "install what is missing", "Setup installs", "are missing"):
        assert wrong not in said


async def test_silent_tools_after_a_setup_that_did_not_finish_lead_to_setup(make) -> None:
    status = tool_status(silent=("yosys", "openroad", "magic"))
    failed = make(tools=status)
    failed.record("failed", error="the network was lost")
    assert "resume-setup" in ids(await failed.plan())
    never = make(tools=status)
    never.record("not_started")
    plan = await never.plan()
    entry = item(plan, "reprovision-runtime")
    assert "3 tools did not answer: Yosys, OpenROAD and Magic" in entry.problem
    assert {row.value for row in entry.evidence} == {"no answer"}
    assert "wait-for-tools" not in ids(plan)


async def test_a_missing_tool_beside_a_silent_one_is_still_installed(make) -> None:
    harness = make(tools=tool_status(gone=("cace",), silent=("magic",), checks_ok=False))
    harness.record("ready")
    plan = await harness.plan()
    entry = item(plan, "reprovision-runtime")
    assert [(row.label, row.value) for row in entry.evidence] == [("CACE", "not found")]
    assert "Magic" not in entry.problem and "protections for large" not in entry.problem
    assert "wait-for-tools" not in ids(plan)


async def test_an_out_of_memory_protection_that_is_written_but_not_running_needs_a_restart(
        make) -> None:
    harness = make(runtime=RepairRuntime(policy="stop"))
    harness.record("ready")
    entry = item(await harness.plan(), "restart-wsl")
    assert "DefaultOOMPolicy=continue" in {row.value for row in entry.evidence}
    assert "still running with its default policy (stop)" in entry.problem
    running = make(runtime=RepairRuntime(policy="continue"))
    running.record("ready")
    assert "restart-wsl" not in ids(await running.plan())
    unknown = make(runtime=RepairRuntime(policy=None))       # systemd would not say: no guess
    unknown.record("ready")
    assert "restart-wsl" not in ids(await unknown.plan())


async def test_swap_that_is_set_up_but_not_active_needs_a_restart_and_a_missing_unit_needs_setup(
        make) -> None:
    status = with_checks(tool_status(), oom=True, swap=False)
    present = make(tools=status, runtime=RepairRuntime(swap_unit=True))
    present.record("ready")
    plan = await present.plan()
    assert "extra swap" in item(plan, "restart-wsl").problem
    assert "reprovision-runtime" not in ids(plan)
    absent = make(tools=status, runtime=RepairRuntime(swap_unit=False))
    absent.record("ready")
    plan = await absent.plan()
    assert "restart-wsl" not in ids(plan)
    assert "extra swap" in " ".join(row.label.lower() for row in item(
        plan, "reprovision-runtime").evidence)


async def test_a_restart_waits_for_terminals_and_tool_windows_but_other_fixes_do_not(make) -> None:
    harness = make(tools=tool_status(ALL_TOOLS))
    harness.record("ready")
    harness.busy = [Busy("session", "Terminal 'sb' is open in a project")]
    plan = await harness.plan()
    assert item(plan, "restart-wsl").blockedBy == ["Terminal 'sb' is open in a project"]
    with pytest.raises(RepairRefused, match="Repair is paused while something is running"):
        await harness.run(["restart-wsl"])
    assert harness.wsl.calls == []
    shutil.rmtree(harness.manager.state_root)
    assert (await harness.run(["state-folder"])).ok            # a folder does not need them gone


# --------------------------------------------------------------------- a passing check unrecorded


async def test_a_passing_check_that_was_never_recorded_is_recorded_through_verify(make) -> None:
    harness = make()                                    # distribution installed, no record yet
    plan = await harness.plan()
    entry = item(plan, "reverify")
    assert entry.executable and "never verified" in entry.problem
    assert "same check as the Verify button" in " ".join(entry.steps)
    result = await harness.run(["reverify"])
    assert result.ok and result.results[0].outcome == "done"
    assert "All 10 tools answered" in result.results[0].message
    assert harness.manager.status().status == "ready"
    assert "reverify" not in ids(await harness.plan())
    with pytest.raises(RepairRefused, match="not in the repair plan now"):
        await harness.run(["reverify"])


async def test_a_damaged_record_is_copied_aside_before_it_is_replaced(make) -> None:
    harness = make()
    harness.manager.state_path.write_text("{ this is not json", encoding="utf-8")
    plan = await harness.plan()
    assert "damaged" in item(plan, "reverify").problem
    result = await harness.run(["reverify"])
    assert result.ok
    copies = list(harness.manager.state_root.glob("runtime-setup.before-repair-*.json"))
    assert len(copies) == 1 and copies[0].read_text(encoding="utf-8") == "{ this is not json"
    assert harness.manager.status().status == "ready"


async def test_the_verify_that_fails_changes_nothing_and_says_which_tool(make) -> None:
    harness = make(tools=tool_status(("cace", "xschem")))
    harness.record("not_started", distributionInstalled=True)
    plan = await harness.plan()
    assert "reverify" not in ids(plan)                      # not offered: not every tool answers
    entry = item(plan, "reprovision-runtime")
    assert "2 tools did not answer: Xschem and CACE" in entry.problem
    assert entry.executable is False


# -------------------------------------------------------------------------------- guided items


async def test_a_setup_that_needs_a_windows_restart_is_never_run_from_here(make) -> None:
    harness = make(distribution=False, wsl=False)
    harness.record("reboot_required", distributionInstalled=False, wslInstalled=False,
                   progress=0.2, detail="Restart Windows.")
    plan = await harness.plan()
    entry = item(plan, "resume-setup")
    assert entry.executable is False and entry.needsRestart == "windows"
    assert entry.needsElevation is True and "administrator approval" in entry.elevationNote
    assert entry.title == "Restart Windows, then resume setup"
    assert entry.action.kind == "open_runtime_setup" and "Resume setup" in entry.action.label
    assert entry.whyNotExecutable and "Runtime Setup" in entry.whyNotExecutable
    with pytest.raises(RepairRefused, match="step you take yourself in Runtime Setup") as refused:
        await harness.run(["resume-setup"])
    assert refused.value.status == 409


async def test_after_the_windows_restart_setup_is_resumed_and_no_restart_is_asked(
        make, monkeypatch: pytest.MonkeyPatch) -> None:
    harness = make(distribution=False, wsl=False)
    harness.record("reboot_required", distributionInstalled=False, wslInstalled=False)
    monkeypatch.setattr("nanomuckd.runtime.setup.windows_started_at",
                        lambda: datetime.now(UTC) + timedelta(minutes=1))
    monkeypatch.setattr("nanomuckd.runtime.setup.virtualization_is_off", lambda: False)
    entry = item(await harness.plan(), "resume-setup")
    assert entry.title == "Resume setup" and entry.needsRestart == "none"
    assert entry.problem == "Windows has restarted. Choose Resume setup to continue."
    # A setup that failed after that restart says why it failed.
    harness.record("failed", distributionInstalled=False, wslInstalled=False,
                   windowsRestarted=True, error="WSL still does not work.")
    entry = item(await harness.plan(), "resume-setup")
    assert entry.title == "Resume the setup that failed"
    assert "WSL still does not work." in entry.problem


async def test_a_failed_setup_names_what_it_said_and_a_full_disk_is_a_separate_step(make) -> None:
    harness = make(free={"C": 200 * GIB, "D": 2 * GIB}, tools=tool_status(("cace", "xschem")))
    harness.record("failed", distributionInstalled=True, error="tar: write error",
                   logs=["downloading", "tar: /nix/store/x: No space left on device"])
    plan = await harness.plan()
    assert ids(plan) == ["free-disk-space", "resume-setup"]
    disk = item(plan, "free-disk-space")
    assert disk.executable is False and "NanoMuck deletes nothing" in disk.dataSafety
    assert "full" in disk.problem and "2.0 GB" in {row.value for row in disk.evidence}
    assert "No space left on device" in " ".join(row.value for row in item(
        plan, "resume-setup").evidence)
    assert "tar: write error" in item(plan, "resume-setup").problem
    assert disk.problem.startswith("Drive D: is full, or nearly:")


async def test_the_full_drive_can_be_the_one_of_windows_and_with_room_none_is_full(make) -> None:
    said = dict(distributionInstalled=False, wslInstalled=False,
                logs=["There is not enough space on the disk."],
                error="Installing Windows Subsystem for Linux failed with exit code -1")
    harness = make(distribution=False, wsl=False, free={"C": 465 * 1024**2, "D": 201 * GIB})
    harness.record("failed", **said)
    disk = item(await harness.plan(), "free-disk-space")
    assert disk.problem.startswith("Drive C: is full, or nearly:")
    assert {row.label: row.value for row in disk.evidence}["Drive C: (Windows and WSL)"] == \
        "465 MB free"
    room = make(distribution=False, wsl=False)
    room.record("failed", **said)
    assert ids(await room.plan()) == ["resume-setup"]


async def test_the_plan_rounds_free_space_down_as_the_check_of_the_pc_does(make) -> None:
    """The plan said 5.0 GB free and the check 4.9 GB, of the 5 GB that are needed."""
    almost = 5 * GIB - 30 * 1024**2
    low = make(free={"C": 200 * GIB, "D": almost})
    low.record("ready")
    disk = item(await low.plan(), "free-disk-space")
    assert {row.label: row.value for row in disk.evidence}["Free space"] == "4.9 GB"
    assert "is nearly full (4.9 GB free)" in disk.problem
    full = make(distribution=False, wsl=False, free={"C": almost, "D": 201 * GIB})
    full.record("failed", distributionInstalled=False, wslInstalled=False,
                logs=["There is not enough space on the disk."],
                error="Installing Windows Subsystem for Linux failed with exit code -1")
    disk = item(await full.plan(), "free-disk-space")
    check = next(check for check in (await full.readiness.preflight("D:\\NanoMuck")).checks
                 if check.id == "windows-drive")
    assert {row.label: row.value for row in disk.evidence}[check.label] == check.value
    assert check.value == "4.9 GB free"


async def test_a_nearly_full_drive_is_worth_a_step_only_once_the_environment_is_installed(
        make) -> None:
    low = make(free={"C": 200 * GIB, "D": LOW_DISK_BYTES - 1})
    low.record("ready")
    assert "free-disk-space" in ids(await low.plan())
    enough = make(free={"C": 200 * GIB, "D": LOW_DISK_BYTES})
    enough.record("ready")
    assert "free-disk-space" not in ids(await enough.plan())
    fresh = make(distribution=False, free={"C": 200 * GIB, "D": 1 * GIB})
    assert "free-disk-space" not in ids(await fresh.plan())      # Runtime Setup's PC check owns it


async def test_a_pc_without_wsl_is_guided_to_set_up_and_told_about_elevation(make) -> None:
    harness = make(distribution=False, wsl=False,
                   runtime=RepairRuntime(state="not_configured"))
    plan = await harness.plan()
    entry = item(plan, "resume-setup")
    assert entry.title == "Set up the Linux environment" and entry.needsElevation is True
    assert "Windows Subsystem for Linux is not installed" in entry.problem


async def test_a_pdk_that_is_missing_is_a_guided_step_with_runtime_setup(make) -> None:
    harness = make(pdk={"installed": False, "pdkRoot": "/opt/siliconbench/pdks",
                        "sourceCommits": [], "pinMatches": None, "scls": {}, "analogReady": False,
                        "missing": [], "klayoutDrcDeck": None, "detail": "Not installed."})
    harness.record("ready")
    entry = item(await harness.plan(), "install-pdk")
    assert entry.executable is False and entry.action.kind == "open_runtime_setup"
    assert "not installed" in entry.problem


async def test_a_pdk_that_the_first_build_downloads_is_no_repair(make) -> None:
    harness = make(pdk=PDK_MISSING, projects=FakeProjects({
        "asic": {"flow": "librelane", "pdk": "ihp-sg13cmos5l"}}))
    harness.record("ready")
    plan = await harness.plan(descriptor_path="x.sbproj")
    assert "install-pdk" not in ids(plan)


async def test_a_window_and_service_from_different_builds_are_told_to_restart(make) -> None:
    harness = make()
    harness.record("ready")
    plan = await harness.plan(app_version="0.3.9", app_revision="old1234")
    entry = item(plan, "restart-app")
    assert entry.executable is False and entry.needsRestart == "app"
    assert "0.3.9" in entry.problem and "0.4.0-test" in entry.problem


async def test_parts_that_could_not_be_checked_are_listed_and_nothing_is_assumed(make) -> None:
    harness = make()
    harness.record("ready")
    plan = await harness.service.plan()                          # no app build reported
    assert plan.overall == "attention" and plan.items == []
    assert any(text.startswith("NanoMuck app:") for text in plan.unchecked)
    assert "could not be checked, so nothing is assumed" in plan.summary


# ---------------------------------------------------------------------------------- refusals


async def test_an_action_needs_an_acknowledgement_and_a_known_id(make) -> None:
    harness = make()
    harness.record("ready")
    with pytest.raises(RepairRefused, match="read what the repair does") as refused:
        await harness.service.run(["state-folder"], acknowledged=False)
    assert refused.value.status == 400
    for unknown in ("delete-everything", "unregister-wsl", "rm -rf /", "", "STATE-FOLDER"):
        with pytest.raises(RepairRefused, match="is not a repair this service runs") as refused:
            await harness.run([unknown])
        assert refused.value.status == 400
    assert harness.wsl.calls == [] and not (harness.manager.state_root / "repair-log.json").exists()


async def test_an_id_the_plan_does_not_list_now_is_refused_even_though_it_is_a_known_fix(
        make) -> None:
    harness = make()
    harness.record("ready")
    for known in sorted(EXECUTABLE):
        with pytest.raises(RepairRefused, match="not in the repair plan now"):
            await harness.run([known])
    assert harness.wsl.calls == []


@pytest.mark.parametrize("busy", [
    Busy("work", "Counter Lab: chip build (ASIC flow) is running"),
    Busy("work", "RTL-to-GDS run for counter"),
    Busy("work", "A tool installation is running in the Linux runtime"),
    Busy("work", "Could not tell whether jobs is busy (OSError: x)"),
    Busy("setup", "The Linux runtime setup is installing the chip tools"),
])
async def test_nothing_runs_while_a_build_or_a_setup_is_running(make, busy: Busy) -> None:
    harness = make()
    shutil.rmtree(harness.manager.state_root)
    harness.busy = [busy]
    plan = await harness.plan()
    assert item(plan, "state-folder").blockedBy == [busy.text] and plan.busy == [busy.text]
    with pytest.raises(RepairRefused, match="Repair is paused while something is running") as r:
        await harness.run(["state-folder"])
    assert r.value.status == 409 and busy.text in str(r.value)
    assert not harness.manager.state_root.exists()


async def test_a_busy_service_that_appears_after_the_plan_stops_the_fix_before_it_changes_anything(
        make) -> None:
    harness = make()
    shutil.rmtree(harness.manager.state_root)
    plan = await harness.plan()
    harness.busy = [Busy("work", "A build is running")]
    outcome = await harness.service._execute(item(plan, "state-folder"))
    assert outcome.outcome == "failed" and outcome.message.startswith("Not run:")
    assert not harness.manager.state_root.exists() or not (
        harness.manager.state_root / "logs").exists()


async def test_a_second_repair_cannot_start_while_one_is_running(make) -> None:
    harness = make(tools=tool_status(ALL_TOOLS))
    harness.record("ready")
    gate = asyncio.Event()
    original = harness.service._fix_restart_wsl

    async def slow(details: list[str]) -> Any:
        await gate.wait()
        return await original(details)

    harness.service._fix_restart_wsl = slow                      # type: ignore[method-assign]
    first = asyncio.ensure_future(harness.run(["restart-wsl"]))
    await asyncio.sleep(0.05)
    with pytest.raises(RepairRefused, match="already running"):
        await harness.run(["restart-wsl"])
    gate.set()
    assert (await first).ok and harness.wsl.calls == ["NanoMuck"]


async def test_requested_fixes_run_in_plan_order_whatever_order_they_were_asked_in(make) -> None:
    harness = make()                                  # installed and never verified
    shutil.rmtree(harness.manager.state_root)         # and its settings folder is gone
    plan = await harness.plan()
    assert [entry.id for entry in plan.items if entry.executable] == ["state-folder", "reverify"]
    result = await harness.run(["reverify", "state-folder", "reverify"])   # wrong order, one twice
    assert [(r.actionId, r.outcome) for r in result.results] == [
        ("state-folder", "done"), ("reverify", "done")]
    assert result.ok and [entry.actionId for entry in result.log] == ["reverify", "state-folder"]
    assert harness.manager.status().status == "ready"


async def test_a_fix_that_fails_stops_the_rest_and_only_what_ran_is_logged(make) -> None:
    harness = make()
    shutil.rmtree(harness.manager.state_root)

    async def failing(details: list[str]) -> Any:
        details.append("the disk said no")
        return "failed", "The folder could not be created."

    harness.service._fix_state_folder = failing         # type: ignore[method-assign]
    result = await harness.run(["state-folder", "reverify"])
    assert [(r.actionId, r.outcome) for r in result.results] == [
        ("state-folder", "failed"), ("reverify", "skipped")]
    assert result.ok is False
    skipped = result.results[1]
    assert skipped.message.startswith("Not run") and skipped.logged is False
    entries, problem = harness.service.read_log()
    assert problem is None and [(e.actionId, e.outcome) for e in entries] == [
        ("state-folder", "failed")]
    assert entries[0].details == ["the disk said no"]
    assert not harness.manager.state_path.exists()      # the skipped fix wrote nothing


async def test_a_restart_can_be_asked_for_again_and_does_the_same_harmless_thing(make) -> None:
    harness = make(tools=tool_status(ALL_TOOLS))
    harness.record("ready")
    first, second = await harness.run(["restart-wsl"]), await harness.run(["restart-wsl"])
    assert first.ok and second.ok
    assert harness.wsl.calls == ["NanoMuck", "NanoMuck"]    # only the one distribution
    assert [entry.actionId for entry in second.log] == ["restart-wsl", "restart-wsl"]


# ------------------------------------------------------------------------------ the repair log


async def test_the_repair_log_records_every_executed_fix_newest_first_in_the_plan(make) -> None:
    harness = make()
    for number in range(3):                           # a setup record nobody owns, three times
        harness.record("installing_toolchain", age=timedelta(minutes=10 + number))
        assert (await harness.run(["stale-setup-record"])).ok
    plan = await harness.plan()
    assert [entry.actionId for entry in plan.log] == ["stale-setup-record"] * 3
    assert plan.log[0].finishedAt >= plan.log[1].finishedAt >= plan.log[2].finishedAt
    assert plan.logProblem is None
    document = json.loads((harness.manager.state_root / "repair-log.json").read_text("utf-8"))
    assert document["schemaVersion"] == 1 and len(document["entries"]) == 3
    for logged in document["entries"]:
        assert logged["outcome"] == "done" and logged["startedAt"] <= logged["finishedAt"]
        assert logged["message"] and logged["title"] and len(logged["id"]) == 12


async def test_the_log_keeps_only_the_newest_entries(
        make, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(repair, "MAX_LOG_ENTRIES", 3)
    harness = make()
    for number in range(5):
        harness.service.record(repair.RepairLogEntry(
            id=f"id{number}", actionId="state-folder", title="t", startedAt=clock(),
            finishedAt=clock(), outcome="done", message=f"entry {number}"))
    entries, problem = harness.service.read_log()
    assert problem is None and [entry.message for entry in entries] == [
        "entry 2", "entry 3", "entry 4"]


async def test_a_damaged_repair_log_is_copied_aside_and_reported_not_overwritten_blindly(
        make) -> None:
    harness = make()
    (harness.manager.state_root / "repair-log.json").write_text("{ nope", encoding="utf-8")
    plan = await harness.plan()
    assert "damaged" in (plan.logProblem or "") and plan.log == []
    shutil.rmtree(harness.manager.state_root / "logs", ignore_errors=True)
    harness.service.record(repair.RepairLogEntry(
        id="x", actionId="state-folder", title="t", startedAt=clock(), finishedAt=clock(),
        outcome="done", message="m"))
    copies = list(harness.manager.state_root.glob("repair-log.damaged-*.json"))
    assert len(copies) == 1 and copies[0].read_text(encoding="utf-8") == "{ nope"
    assert harness.service.read_log()[1] is None


async def test_a_log_that_cannot_be_written_is_reported_on_the_result_not_hidden(make) -> None:
    harness = make()
    shutil.rmtree(harness.manager.state_root)
    harness.manager.state_root.mkdir()
    (harness.manager.state_root / "repair-log.json").mkdir()      # a folder: the log cannot be made
    harness.record("ready")
    shutil.rmtree(harness.manager.state_root / "logs", ignore_errors=True)
    outcome = await harness.service._execute(SimpleNamespace(
        id="state-folder", title="t", command=None))
    assert outcome.logged is False and outcome.outcome == "unchanged"   # only the log failed
    assert (harness.manager.state_root / "repair-log.json").is_dir()    # nothing overwritten


# ---------------------------------------------------------------------- repair never deletes


FORBIDDEN_CALLS = {"unlink", "remove", "rmdir", "rmtree", "removedirs", "truncate", "rename",
                   "move", "send2trash", "chmod", "chown", "symlink_to", "system", "popen",
                   "startfile"}
FORBIDDEN_TEXT = ("--unregister", "--shutdown", "--import", "--export", "--install", "Remove-Item",
                  "rm -", "rmdir", "del /", "format ", "reg ", "icacls", "takeown", "net user",
                  "netsh", "Set-ExecutionPolicy", "Start-Process")


def repair_source() -> str:
    return Path(repair.__file__).read_text(encoding="utf-8")


def test_the_code_calls_nothing_that_deletes_moves_or_changes_permissions() -> None:
    tree = ast.parse(repair_source())
    called: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            function = node.func
            called.add(function.attr if isinstance(function, ast.Attribute)
                       else getattr(function, "id", ""))
    assert called & FORBIDDEN_CALLS == set(), called & FORBIDDEN_CALLS


def test_the_code_names_no_command_that_could_delete_or_reconfigure() -> None:
    source = repair_source()
    for text in FORBIDDEN_TEXT:
        assert text not in source, text
    # the one WSL command it can run, and where it is built
    assert source.count('"wsl.exe"') == 1 and source.count("--terminate") >= 1
    assert terminate_command("NanoMuck") == ["wsl.exe", "--terminate", "NanoMuck"]


@pytest.mark.parametrize("name", ["--unregister", "-x", "Ubuntu; rm", "a b", "", "x" * 65,
                                  "..\\evil", "Silicon Bench", "$(id)"])
def test_the_one_wsl_command_will_not_take_anything_but_a_distribution_name(name: str) -> None:
    with pytest.raises(ValueError, match="not a distribution name"):
        terminate_command(name)


async def test_a_full_repair_calls_nothing_outside_its_short_list(
        make, monkeypatch: pytest.MonkeyPatch) -> None:
    """Every fix, run for real against the fakes, with deletion patched to fail the test and every
    subprocess recorded."""
    refused: list[str] = []

    def forbid(name: str) -> Any:
        def inner(*args: Any, **kwargs: Any) -> Any:
            refused.append(name)
            raise AssertionError(f"repair tried to {name}")
        return inner

    started: list[list[str]] = []

    def fake_run(command: list[str], **kwargs: Any) -> subprocess.CompletedProcess[bytes]:
        started.append(list(command))
        return subprocess.CompletedProcess(command, 0, stdout=b"4242 powershell.exe\r\n"
                                           if command[0] == "powershell.exe" else b"ok", stderr=b"")

    harness = make(tools=tool_status(ALL_TOOLS))
    harness.service.wsl = SubprocessWslControl()
    harness.service.processes = WindowsSetupProcesses()
    monkeypatch.setattr(subprocess, "run", fake_run)
    monkeypatch.setattr("nanomuckd.repair.sys.platform", "win32")
    for owner, name in ((os, "remove"), (os, "unlink"), (os, "rmdir"), (os, "removedirs"),
                        (shutil, "rmtree"), (shutil, "move"), (Path, "unlink"), (Path, "rmdir")):
        monkeypatch.setattr(owner, name, forbid(f"{owner.__name__}.{name}"))

    # 1. stale record: a setup process is found alive, so it is refused, nothing is touched
    harness.record("installing_toolchain", age=timedelta(minutes=10))
    plan = await harness.plan()
    assert "stale-setup-record" not in ids(plan)
    # 2. the process is gone: the record is marked stopped and a copy kept
    fake_found = FakeProcesses([])
    harness.service.processes = fake_found
    plan = await harness.plan()
    await harness.run(["stale-setup-record"])
    # 3. a restart with the real control: exactly one wsl.exe call, the terminate
    harness.record("ready")
    await harness.run(["restart-wsl"])
    # 4. the folder, and a verification
    harness.manager.state_path.write_text("{ broken", encoding="utf-8")
    harness.service.runtime = RepairRuntime()
    harness.toolchain.result = tool_status()
    harness.readiness._tools_probe.invalidate()
    await harness.run(["reverify"])

    assert refused == []
    commands = [command for command in started if command[0] == "wsl.exe"]
    assert commands == [["wsl.exe", "--terminate", "NanoMuck"]]
    assert all(command[0] in {"wsl.exe", "powershell.exe"} for command in started)
    probes = [command for command in started if command[0] == "powershell.exe"]
    assert probes and all(command[-1] == WindowsSetupProcesses.SCRIPT for command in probes)
    assert not [call for call in harness.runtime.calls if call[0] == "run"
                and call[1][0] not in {"systemctl"}]


def test_the_process_probe_does_not_find_itself() -> None:
    script = WindowsSetupProcesses.SCRIPT
    patterns = re.findall(r"-match '([^']+)'", script)
    assert patterns == ["setup-wsl\\.ps1", "provision-eda\\.sh"]
    for pattern in patterns:
        assert re.search(pattern, script) is None     # its own command line is not a match
    assert "$_.ProcessId -ne $own" in script


def test_the_process_probe_reads_what_windows_says_and_never_guesses(
        monkeypatch: pytest.MonkeyPatch) -> None:
    probe = WindowsSetupProcesses()
    monkeypatch.setattr("nanomuckd.repair.sys.platform", "win32")

    def answer(code: int, text: str, error: bool = False):
        def run(command: list[str], **kwargs: Any) -> subprocess.CompletedProcess[bytes]:
            if error:
                raise subprocess.TimeoutExpired(command, 20)
            return subprocess.CompletedProcess(command, code, stdout=text.encode(), stderr=b"")
        return run

    monkeypatch.setattr(subprocess, "run", answer(0, "4242 powershell.exe\r\n77 wsl.exe\r\n"))
    assert probe.find() == ["4242 powershell.exe", "77 wsl.exe"]
    monkeypatch.setattr(subprocess, "run", answer(0, ""))
    assert probe.find() == []                         # nothing found is an answer
    monkeypatch.setattr(subprocess, "run", answer(1, ""))
    assert probe.find() is None                       # a failed query is not "nothing"
    monkeypatch.setattr(subprocess, "run", answer(0, "", error=True))
    assert probe.find() is None
    monkeypatch.setattr("nanomuckd.repair.sys.platform", "linux")
    assert probe.find() is None


# -------------------------------------------------------------------------------- the activity


def test_the_activity_monitors_answer_is_read_as_work_sessions_and_setup() -> None:
    reasons = [SimpleNamespace(kind=kind, summary=f"{kind} summary") for kind in (
        "job", "pipeline", "toolchain_install", "unknown", "terminal", "native_tool",
        "runtime_setup")]
    busy = busy_from_activity(SimpleNamespace(reasons=reasons))
    assert [(entry.kind, entry.text) for entry in busy] == [
        ("work", "job summary"), ("work", "pipeline summary"),
        ("work", "toolchain_install summary"), ("work", "unknown summary"),
        ("session", "terminal summary"), ("session", "native_tool summary"),
        ("setup", "runtime_setup summary")]
    assert busy_from_activity(SimpleNamespace(reasons=[])) == []


# ---------------------------------------------------------------------------------- the routes


def client_for(harness: Harness) -> TestClient:
    router = build_router(None, None, None, None, service=harness.service,
                          origin_allowed=lambda origin, host: origin == "http://localhost:1420")
    app = FastAPI()
    app.include_router(router)
    return TestClient(app)


def test_the_plan_route_returns_the_documented_shape(make) -> None:
    harness = make(tools=tool_status(ALL_TOOLS))
    harness.record("ready")
    with client_for(harness) as client:
        response = client.get("/api/v1/repair/plan", params={
            "appVersion": "0.4.0-test", "appRevision": "abc1234"})
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"generatedAt", "overall", "summary", "items", "busy", "unchecked", "log",
                         "logProblem", "never"}
    first = body["items"][0]
    assert set(first) == {"id", "order", "title", "problem", "evidence", "command", "steps",
                          "action", "executable", "whyNotExecutable", "needsElevation",
                          "elevationNote", "needsRestart", "restartNote", "canLoseData",
                          "dataSafety", "interrupts", "blockedBy"}
    assert first["command"] == ["wsl.exe", "--terminate", "NanoMuck"]
    assert set(first["action"]) == {"kind", "label", "target"}


def test_the_run_route_needs_an_ide_origin_and_maps_refusals_to_status_codes(make) -> None:
    harness = make(tools=tool_status(ALL_TOOLS))
    harness.record("ready")
    body = {"actionIds": ["restart-wsl"], "acknowledged": True,
            "appVersion": "0.4.0-test", "appRevision": "abc1234"}
    with client_for(harness) as client:
        assert client.post("/api/v1/repair/run", json=body).status_code == 403
        assert client.post("/api/v1/repair/run", json=body,
                           headers={"Origin": "https://evil.example"}).status_code == 403
        assert harness.wsl.calls == []
        unknown = client.post("/api/v1/repair/run", headers=IDE, json={**body,
                                                                       "actionIds": ["wipe"]})
        assert unknown.status_code == 400 and "not a repair this service runs" in \
            unknown.json()["detail"]
        guided = client.post("/api/v1/repair/run", headers=IDE,
                             json={**body, "actionIds": ["resume-setup"]})
        assert guided.status_code == 409
        unconfirmed = client.post("/api/v1/repair/run", headers=IDE,
                                  json={**body, "acknowledged": False})
        assert unconfirmed.status_code == 400
        assert client.post("/api/v1/repair/run", headers=IDE,
                           json={**body, "actionIds": []}).status_code == 422
        assert client.post("/api/v1/repair/run", headers=IDE,
                           json={**body, "surprise": 1}).status_code == 422
        ran = client.post("/api/v1/repair/run", headers=IDE, json=body)
    assert ran.status_code == 200
    answer = ran.json()
    assert answer["ok"] is True and set(answer) == {"ok", "results", "log"}
    assert set(answer["results"][0]) == {"actionId", "title", "outcome", "message", "details",
                                         "startedAt", "finishedAt", "logged"}
    assert harness.wsl.calls == ["NanoMuck"]


def test_the_real_app_mounts_the_repair_routes_behind_the_ide_origin(
        monkeypatch: pytest.MonkeyPatch) -> None:
    from nanomuckd import app as daemon

    paths = daemon.app.openapi()["paths"]
    assert "/api/v1/repair/plan" in paths and "/api/v1/repair/run" in paths
    with TestClient(daemon.app) as client:
        refused = client.post("/api/v1/repair/run", json={
            "actionIds": ["state-folder"], "acknowledged": True})
        assert refused.status_code == 403
        assert refused.json()["detail"] == "Use this action from the NanoMuck IDE"


def test_stale_means_a_minute_of_quiet() -> None:
    assert STALE_QUIET == timedelta(seconds=60)


def test_a_plan_is_pure_in_its_facts() -> None:
    now = datetime(2026, 11, 24, 10, 0, tzinfo=UTC)
    folder = repair.FolderFacts("C:\\x", exists=True, is_dir=True, writable=True)
    facts = repair.Facts(now=now, state_folder=folder, setup=None)
    assert derive_items(facts) == [] == derive_items(facts)
    gone = repair.Facts(now=now, state_folder=repair.FolderFacts("C:\\x", False, False, None),
                        setup=None)
    assert [entry.id for entry in derive_items(gone)] == ["state-folder"]


def test_the_plan_summary_counts_in_plain_words() -> None:
    def proposed(item_id: str, runs: bool) -> repair.RepairItem:
        return repair.RepairItem(
            id=item_id, order=ORDER[item_id], title="t", problem="p", executable=runs,
            action=repair.RepairAction(kind="run" if runs else "manual", label="l"),
            dataSafety="d")

    assert repair.plan_summary([proposed("state-folder", True)], None, []) == (
        "1 fix proposed, 1 can be run from here.")
    assert repair.plan_summary(
        [proposed("state-folder", True), proposed("reverify", True)], None, []) == (
        "2 fixes proposed, 2 can be run from here.")
    assert repair.plan_summary([proposed("resume-setup", False)], None, []) == (
        "1 fix proposed, 1 needs you to act.")
    assert repair.plan_summary(
        [proposed("resume-setup", False), proposed("install-pdk", False)], None, []) == (
        "2 fixes proposed, 2 need you to act.")
    assert repair.plan_summary([], None, ["Tools: not checked"]) == (
        "No repair is proposed for what was found. 1 part could not be checked, so nothing "
        "is assumed about it.")
