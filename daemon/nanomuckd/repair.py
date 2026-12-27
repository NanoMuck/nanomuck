"""Recovery: a plan of proposed fixes, and the few safe ones this module runs (checklist INS-8).

The readiness check (``nanomuckd.readiness``) says what is wrong. This module turns that and the
doctor's checks into an ordered list of fixes the person can read, and runs only the ones that are
safe to run from here. It never decides anything by itself: nothing is run without a request that
names the action and acknowledges what it does.

What it can run (``EXECUTABLE``), each one idempotent and each one recorded in ``repair-log.json``
beside the runtime-setup record:

* ``state-folder``        recreate the folder that holds the setup record and the logs;
* ``stale-setup-record``  record that a setup run which no process owns was interrupted, so Resume
                          and Verify work again (the old record is copied aside first);
* ``restart-wsl``         ``wsl.exe --terminate <managed distribution>``, then let it start by
                          itself, when the doctor's checks point at a stuck or stale systemd
                          (out-of-memory policy not active, swap not active, nothing answering);
* ``reverify``            record a passing verification through the existing verify path.

What it never does, by construction and by test (``tests/daemon/test_repair.py`` scans this file and
every call it makes): delete, move or unregister anything, touch a project, a recorded run or any
WSL distribution other than the managed one, shut WSL down as a whole, ask for administrator
approval, or change a Windows setting. What it writes is only this: the setup record (after a copy
of the old one is kept beside it), its own repair log, and the empty state folders. Anything that
needs elevation or a re-provisioning is a plan item whose action is the existing Runtime Setup
"Resume": it is listed, explained and left to the person to start.

It refuses to run while a build, a pipeline run, an experiment, a tool installation or a setup run
is active, and ``restart-wsl`` also while a terminal or a tool window is open (a restart stops
them).

Routes (``build_router``):

* ``GET  /api/v1/repair/plan``  the plan: items, why each is proposed with its evidence, the exact
  command or steps, whether it needs elevation or a restart, what it cannot touch, and the repair
  log;
* ``POST /api/v1/repair/run``   ``{actionIds, acknowledged}``: runs only ids the plan lists now and
  only executable ones; needs an IDE origin.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import subprocess
import sys
import uuid
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Literal, Protocol

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from nanomuckd.models import RuntimeSetupState, RuntimeStatus, ToolchainStatus
from nanomuckd.readiness import (
    FIRST_BUILD_LABEL,
    GIB,
    Evidence,
    Outcome,
    ReadinessReport,
    SystemHost,
    describe_error,
    gaps_sentence,
    human_duration,
    join_names,
    plural,
    tool_evidence,
    tool_gaps,
)
from nanomuckd.runtime.awake import awake
from nanomuckd.runtime.base import background_process_kwargs
from nanomuckd.runtime.drives import DriveNeed, free_words, setup_drives
from nanomuckd.runtime.setup import ACTIVE_STATUSES, STEP_WORDS
from nanomuckd.runtime.wsl import _decode_windows_output, linux_restarted
from nanomuckd.toolchains.installed import RUNTIME_DOCTOR, capture

REPAIR_LOG_FILE = "repair-log.json"
MAX_LOG_ENTRIES = 500
SHOWN_LOG_ENTRIES = 20
# A setup record nobody has touched for this long, with no process behind it, is an interrupted run.
# (The record's own reader gives up on an active record after 30 minutes; this brings that forward
# only when the owner is provably gone.)
STALE_QUIET = timedelta(seconds=60)
# Not a requirement and not measured: below this much free space on the drive that holds the Linux
# disk, builds start failing with "No space left on device". Runtime Setup's own minimum for a fresh
# install is 20 GB (readiness.MINIMUM_FREE_BYTES).
LOW_DISK_BYTES = 5 * GIB
RESTART_WAIT_SECONDS = 90.0
RESTART_POLL_SECONDS = 3.0
PROBE_SECONDS = 20.0
SWAP_UNIT = "/etc/systemd/system/siliconbench-swap.service"
DISTRIBUTION_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
NO_SPACE = re.compile(
    r"(?i)no space left on device|disk (?:is )?full|not enough (?:disk )?space|ENOSPC")

ItemId = Literal[
    "state-folder", "state-folder-blocked", "stale-setup-record", "free-disk-space", "restart-wsl",
    "reverify", "resume-setup", "wait-for-tools", "reprovision-runtime", "install-pdk",
    "restart-app",
]
Restart = Literal["none", "app", "wsl", "windows"]
ActionKind = Literal["run", "open_runtime_setup", "open_guide", "manual"]
ResultState = Literal["done", "unchanged", "failed", "skipped"]
BusyKind = Literal["work", "session", "setup"]

# Plan order: what has to be true first comes first.
ORDER: dict[str, int] = {
    "state-folder": 10, "state-folder-blocked": 11, "stale-setup-record": 20, "free-disk-space": 30,
    "restart-wsl": 40, "reverify": 50, "resume-setup": 60, "wait-for-tools": 65,
    "reprovision-runtime": 70, "install-pdk": 80, "restart-app": 90,
}
# The only ids POST /api/v1/repair/run will ever run.
EXECUTABLE = frozenset({"state-folder", "stale-setup-record", "restart-wsl", "reverify"})

NEVER: tuple[str, ...] = (
    "delete or move your projects, your recorded runs or any of your files",
    "delete, unregister, export or replace the NanoMuck Linux environment or any other WSL "
    "distribution",
    "shut down WSL as a whole, which would stop your other distributions",
    "change Windows settings, security settings or the registry",
    "ask Windows for administrator approval: a fix that needs it is listed for you to start "
    "yourself in Runtime Setup",
    "send your files or your data anywhere",
)


# ------------------------------------------------------------------------------------------ models


class RepairAction(BaseModel):
    """What the person does about an item: run it from here, or open Runtime Setup (Resume)."""

    kind: ActionKind
    label: str
    target: str | None = None


class RepairItem(BaseModel):
    id: str
    order: int
    title: str
    problem: str
    evidence: list[Evidence] = Field(default_factory=list)
    # The exact command when the fix is one command; ``steps`` says everything the fix does.
    command: list[str] | None = None
    steps: list[str] = Field(default_factory=list)
    action: RepairAction
    # True when POST /api/v1/repair/run may run it; False when the person has to (Runtime Setup).
    executable: bool
    # Why a guided item is not run from here.
    whyNotExecutable: str | None = None
    needsElevation: bool = False
    elevationNote: str = ""
    needsRestart: Restart = "none"
    restartNote: str = ""
    # Whether the fix can lose saved data. Always False: repair never deletes projects, runs or the
    # distribution (tests assert it for every item).
    canLoseData: bool = False
    dataSafety: str
    # A fix that stops running programs says so here (nothing saved is lost, unsaved work may be).
    interrupts: str | None = None
    # Why an executable item cannot be run right now (a build or setup is running).
    blockedBy: list[str] = Field(default_factory=list)


class RepairLogEntry(BaseModel):
    id: str
    actionId: str
    title: str
    startedAt: datetime
    finishedAt: datetime
    outcome: ResultState
    message: str
    command: list[str] | None = None
    details: list[str] = Field(default_factory=list)


class RepairPlan(BaseModel):
    generatedAt: datetime
    overall: str
    summary: str
    items: list[RepairItem]
    # What is running now and so keeps repairs from running (empty: nothing).
    busy: list[str] = Field(default_factory=list)
    # Parts the readiness check could not check: nothing was assumed about them.
    unchecked: list[str] = Field(default_factory=list)
    log: list[RepairLogEntry] = Field(default_factory=list)
    logProblem: str | None = None
    never: list[str] = Field(default_factory=lambda: list(NEVER))


class RepairRunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    actionIds: list[str] = Field(min_length=1, max_length=8)
    # The person has read what the action does and chose to run it.
    acknowledged: bool = False
    # The same context the plan was read with, so the plan checked here is the plan that was shown.
    descriptorPath: str | None = Field(default=None, max_length=4096)
    appVersion: str | None = Field(default=None, max_length=64)
    appRevision: str | None = Field(default=None, max_length=64)


class RepairActionResult(BaseModel):
    actionId: str
    title: str
    outcome: ResultState
    message: str
    details: list[str] = Field(default_factory=list)
    startedAt: datetime
    finishedAt: datetime
    # False when the repair log could not be written (the result is still reported here).
    logged: bool = True


class RepairRunResult(BaseModel):
    ok: bool
    results: list[RepairActionResult]
    log: list[RepairLogEntry] = Field(default_factory=list)


class RepairRefused(Exception):
    """A request the plan does not allow (HTTP ``status``)."""

    def __init__(self, message: str, status: int = 409) -> None:
        super().__init__(message)
        self.status = status


@dataclass(frozen=True)
class Busy:
    """Something that is running. ``work`` and ``setup`` stop every repair; ``session`` (a terminal
    or a tool window inside the Linux environment) stops only a restart of it."""

    kind: BusyKind
    text: str


# --------------------------------------------------------------------------------------- the host


class SetupProcesses(Protocol):
    def find(self) -> list[str] | None:
        """Descriptions of the processes that are running setup; ``[]`` when there are none and
        ``None`` when they could not be looked for (that is never taken as "none")."""


class WindowsSetupProcesses:
    """Looks for ``setup-wsl.ps1`` (the setup run) and ``provision-eda.sh`` (what it runs inside the
    environment). Either one alive means a setup run has an owner."""

    # The patterns are regular expressions with an escaped dot: this probe's own command line holds
    # the escaped text, which does not match, and its own process id is left out as well.
    SCRIPT = (
        "$own = $PID; "
        "Get-CimInstance -ClassName Win32_Process | "
        "Where-Object { $_.ProcessId -ne $own -and $_.CommandLine -and "
        "($_.CommandLine -match 'setup-wsl\\.ps1' "
        "-or $_.CommandLine -match 'provision-eda\\.sh') } | "
        "ForEach-Object { '{0} {1}' -f $_.ProcessId, $_.Name }"
    )

    def find(self) -> list[str] | None:
        if sys.platform != "win32":
            return None
        try:
            result = subprocess.run(
                ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", self.SCRIPT],
                check=False, capture_output=True, timeout=PROBE_SECONDS,
                **background_process_kwargs())
        except (OSError, subprocess.TimeoutExpired):
            return None
        if result.returncode != 0:
            return None
        return [line.strip() for line in _decode_windows_output(result.stdout).splitlines()
                if line.strip()]


class WslControl(Protocol):
    def terminate(self, distribution: str) -> tuple[bool, str]:
        """Stop one distribution. Returns (succeeded, what WSL said)."""


def terminate_command(distribution: str) -> list[str]:
    """The only WSL command this module ever runs besides reading: stop the managed distribution."""
    if not DISTRIBUTION_NAME.fullmatch(distribution):
        raise ValueError(f"not a distribution name: {distribution!r}")
    return ["wsl.exe", "--terminate", distribution]


class SubprocessWslControl:
    def terminate(self, distribution: str) -> tuple[bool, str]:
        command = terminate_command(distribution)
        try:
            result = subprocess.run(command, check=False, capture_output=True, timeout=60,
                                    stdin=subprocess.DEVNULL, **background_process_kwargs())
        except (OSError, subprocess.TimeoutExpired) as error:
            return False, describe_error(error)
        text = _decode_windows_output(result.stdout or b"") + _decode_windows_output(
            result.stderr or b"")
        return result.returncode == 0, " ".join(text.split())[:300]


# ------------------------------------------------------------------------------------------ facts


@dataclass(frozen=True)
class FolderFacts:
    path: str
    exists: bool
    is_dir: bool
    writable: bool | None


@dataclass(frozen=True)
class Facts:
    """Everything the plan is derived from. Anything that was not asked is ``None``."""

    now: datetime
    state_folder: FolderFacts
    setup: RuntimeSetupState | None
    setup_problem: str | None = None
    setup_running_here: bool = False
    record_damaged: bool = False
    # A setup process found alive (``[]`` none, ``None`` could not be asked).
    processes: list[str] | None = None
    runtime: RuntimeStatus | None = None
    tools: ToolchainStatus | None = None
    tools_problem: str | None = None
    tools_timed_out: bool = False
    # What each tool said when it last answered, for one that gives no answer now.
    last_answers: Mapping[str, str] = field(default_factory=dict)
    report: ReadinessReport | None = None
    report_problem: str | None = None
    disk_path: str | None = None
    disk_free: int | None = None
    drives: list[DriveNeed] = field(default_factory=list)  # all that setup writes to
    # What the environment answered when asked (``None``: not asked, or it did not answer).
    environment_answers: bool | None = None
    doctor_present: bool | None = None
    running_oom_policy: str | None = None
    swap_unit_present: bool | None = None
    busy: list[Busy] = field(default_factory=list)


def aware(moment: datetime) -> datetime:
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)


def short_paths(text: str, limit: int = 160) -> str:
    return text if len(text) <= limit else text[: limit - 1] + "…"


# ----------------------------------------------------------------------------- deriving the plan


def _item(item_id: str, **fields: Any) -> RepairItem:
    return RepairItem(id=item_id, order=ORDER[item_id], **fields)


def _guided_action(label: str = "Open Runtime Setup and choose Resume setup") -> RepairAction:
    return RepairAction(kind="open_runtime_setup", label=label)


def _setup_button(setup: RuntimeSetupState) -> str:
    """What Runtime Setup calls its button now (setupActionLabel in app/src/ide/readiness.ts)."""
    if setup.status in {"failed", "reboot_required"}:
        return "Resume setup"
    return "Repair / verify" if setup.status == "ready" else "Repair (re-run setup)"


def _last_lines(setup: RuntimeSetupState, count: int = 3) -> list[str]:
    return [short_paths(line.strip(), 200) for line in setup.logs[-count:] if line.strip()]


def derive_items(facts: Facts) -> list[RepairItem]:
    """The ordered fixes for what was found. Pure: the same facts give the same plan."""
    items: list[RepairItem] = []
    setup = facts.setup
    runtime = facts.runtime
    active = setup is not None and setup.status in ACTIVE_STATUSES
    wsl_here = runtime is not None and runtime.type == "wsl" and runtime.status == "available"
    installed = setup is not None and setup.distributionInstalled

    # 1. The folder that holds the setup record and the logs.
    folder = facts.state_folder
    if not folder.exists:
        items.append(_item(
            "state-folder",
            title="Recreate NanoMuck's settings folder",
            problem=("The folder where NanoMuck keeps its setup record, its logs and this "
                     "repair log does not exist. Something removed it while the app was "
                     "running, or a clean-up tool did. Until it exists the setup record and "
                     "the logs cannot be saved."),
            evidence=[Evidence(label="Folder", value=folder.path),
                      Evidence(label="Exists", value="no")],
            steps=[f"Create the empty folder {folder.path} and its logs folder.",
                   "Nothing else is created, changed or removed."],
            action=RepairAction(kind="run", label="Recreate the folder"),
            executable=True,
            dataSafety="Creates an empty folder. Nothing is deleted or overwritten."))
    elif not folder.is_dir:
        items.append(_item(
            "state-folder-blocked",
            title="A file is where NanoMuck's settings folder should be",
            problem=("A file, not a folder, has the name of the folder where NanoMuck keeps "
                     "its setup record and logs, so neither can be saved."),
            evidence=[Evidence(label="Path", value=folder.path),
                      Evidence(label="Is a folder", value="no")],
            steps=["Rename or move that file in Windows Explorer, then check again. NanoMuck "
                   "will not move or delete it for you."],
            action=RepairAction(kind="manual", label="Rename or move the file"),
            executable=False,
            whyNotExecutable="Moving a file you own is not something repair does.",
            dataSafety="Nothing is changed by NanoMuck; you decide what happens to the file."))
    elif folder.writable is False:
        items.append(_item(
            "state-folder-blocked",
            title="NanoMuck cannot write to its settings folder",
            problem=("Your Windows account cannot write to the folder where NanoMuck keeps its "
                     "setup record and logs, so setup progress and logs cannot be saved."),
            evidence=[Evidence(label="Folder", value=folder.path),
                      Evidence(label="Writable", value="no")],
            steps=["In Windows Explorer open the folder's Properties, then Security, and let your "
                   "account change files in it."],
            action=RepairAction(kind="manual", label="Fix the folder's permissions"),
            executable=False,
            whyNotExecutable="Changing permissions is a Windows security setting, which repair "
                             "never touches.",
            dataSafety="Nothing is changed by NanoMuck."))

    # 2. A setup run that nothing owns.
    if setup is not None and active and not facts.setup_running_here and facts.processes == []:
        age = facts.now - aware(setup.updatedAt)
        if age >= STALE_QUIET:
            items.append(_item(
                "stale-setup-record",
                title="Mark the interrupted setup run as stopped",
                problem=(f"The setup record says setup is {STEP_WORDS[setup.status]}, but "
                         "no process is running it: the last update was "
                         f"{human_duration(age.total_seconds())} ago. While the record says so, "
                         "Resume setup and Verify stay disabled."),
                evidence=[Evidence(label="Recorded status", value=setup.status),
                          Evidence(label="Last update", value=aware(setup.updatedAt).isoformat()),
                          Evidence(label="Setup running in this service", value="no"),
                          Evidence(label="Setup processes found", value="none")],
                steps=["Copy runtime-setup.json to runtime-setup.before-repair-<time>.json "
                       "beside it.",
                       "Record the run as stopped in runtime-setup.json (status failed, with the "
                       "reason); its commands, its log and the install location are kept.",
                       "Nothing is deleted. Then choose Resume setup in Runtime Setup. What is "
                       "already installed stays."],
                action=RepairAction(kind="run", label="Mark it stopped"),
                executable=True,
                dataSafety=("A copy of the old record is kept next to it. The Linux environment, "
                            "your projects and your recorded runs are not touched.")))

    # 3. Disk space.
    no_space = bool(setup is not None and (
        NO_SPACE.search(setup.error or "")
        or any(NO_SPACE.search(line) for line in setup.logs[-40:])))
    low_disk = facts.disk_free is not None and facts.disk_free < LOW_DISK_BYTES and installed
    # The drive of Windows and the one of the temporary files can be the full one too. With room on
    # all of them there is nothing to free: Resume setup is the next step then.
    short = [drive for drive in facts.drives if drive.short]
    not_told = facts.disk_free is None or any(drive.free is None for drive in facts.drives)
    if (no_space and (short or not_told)) or low_disk:
        where = facts.disk_path or facts.state_folder.path
        evidence = [Evidence(label="Drive checked", value=where)]
        if facts.disk_free is not None:
            evidence.append(Evidence(label="Free space", value=free_words(facts.disk_free)))
        evidence.extend(Evidence(label=drive.label, value=f"{free_words(drive.free or 0)} free")
                        for drive in short if not drive.linux)
        if no_space:
            evidence.append(Evidence(label="Setup said", value="no space left on the device"))
        items.append(_item(
            "free-disk-space",
            title="Free up disk space",
            problem=(f"{'Drives' if len(short) > 1 else 'Drive'} "
                     f"{join_names([drive.letter for drive in short])} "
                     f"{'are' if len(short) > 1 else 'is'} full, or nearly: setup or a build "
                     "stopped because there was no space left." if no_space and short else
                     "Setup or a build stopped because there was no space left. How much is free "
                     "now could not be read." if no_space and not low_disk else
                     "The drive that holds the Linux disk is nearly full "
                     f"({free_words(facts.disk_free or 0)} free): builds start failing when the "
                     "disk fills up."),
            evidence=evidence,
            steps=["Free space in Windows (Settings, System, Storage, or move files you own "
                   "off the drive).",
                   "Then choose Check again, and Resume setup if setup had stopped."],
            action=RepairAction(kind="manual", label="Free up space"),
            executable=False,
            whyNotExecutable="Choosing what to delete on your drive is yours: repair never "
                             "deletes files to make room.",
            dataSafety="NanoMuck deletes nothing to free space."))

    # 4. A stuck or stale environment. ``stuck``: nothing answers, so nothing else can be judged
    # until it restarts. ``explained``: the doctor checks a restart alone fixes.
    restart_causes: list[Evidence] = []
    restart_problem = ""
    stuck = False
    explained: set[str] = set()
    tools = facts.tools
    # ``late``: they worked before and give no answer now. The protections were asked in the same
    # moment, so nothing is said about them then.
    missing, late = (tool_gaps(tools, setup, facts.last_answers) if tools is not None
                     else ([], []))
    if installed and wsl_here and not active:
        silent = tools is not None and not any(tool.available for tool in tools.tools)
        no_answer = facts.tools_timed_out or (tools is None and facts.tools_problem is not None)
        if (silent or no_answer) and facts.doctor_present is not False:
            stuck = True
            what = ("None of the tools answered" if silent
                    else f"The tool check did not finish ({facts.tools_problem})")
            restart_problem = (
                f"{what}. The Linux environment may be stuck: when one program is killed for "
                "lack of memory, WSL can keep failing every session until the environment "
                "restarts.")
            doctor = {True: "yes", False: "no", None: "could not be checked"}[facts.doctor_present]
            said = "no tool answered" if silent else (facts.tools_problem or "no answer")
            restart_causes = [Evidence(label="Tool check", value=said),
                              Evidence(label="Setup scripts installed", value=doctor)]
        elif tools is not None and not late:
            by_id = {check.id: check for check in tools.checks}
            oom = by_id.get("oom_policy")
            swap = by_id.get("swap")
            if oom is not None and oom.ok and facts.running_oom_policy not in {None, "continue"}:
                explained.add("oom_policy")
                restart_problem = (
                    "The out-of-memory protection is written into the Linux environment's "
                    "configuration, but systemd is still running with its default policy "
                    f"({facts.running_oom_policy}), so one program killed for lack of memory "
                    "can still stop every session. It takes effect when the environment "
                    "restarts.")
                running = str(facts.running_oom_policy)
                restart_causes = [
                    Evidence(label="Configured policy", value="DefaultOOMPolicy=continue"),
                    Evidence(label="Policy systemd is running", value=running)]
            elif swap is not None and not swap.ok and facts.swap_unit_present is True:
                explained.add("swap")
                restart_problem = (
                    "The extra swap for large builds is set up but not active: systemd ignores "
                    "swap entries in fstab under WSL, and the unit that enables it runs when "
                    "the environment starts.")
                restart_causes = [Evidence(label="Swap unit installed", value="yes"),
                                  Evidence(label="Swap active", value="no")]
    if restart_causes and runtime is not None:
        distribution = setup.distributionName if setup is not None else "NanoMuck"
        try:
            command: list[str] | None = terminate_command(distribution)
        except ValueError:
            command = None
        if command is not None:
            items.append(_item(
                "restart-wsl",
                title="Restart the Linux environment",
                problem=restart_problem,
                evidence=[*restart_causes, Evidence(label="Environment", value=distribution)],
                command=command,
                steps=[f"Stop the Linux environment '{distribution}' "
                       f"({' '.join(command)}). Only this one: other WSL distributions and WSL "
                       "itself keep running.",
                       "Do not start it: it starts by itself the next time a tool runs. Repair "
                       "then asks it one question and reports whether it answers."],
                action=RepairAction(kind="run", label="Restart the environment"),
                executable=True,
                needsRestart="wsl",
                restartNote="The Linux environment stops and starts again by itself.",
                interrupts=("Everything running inside the Linux environment stops: terminals "
                            "and tool windows (KLayout, Magic, Xschem) you have open close, and "
                            "unsaved work in them is lost. Save it first. Builds must have "
                            "finished."),
                dataSafety=("Your projects, your recorded runs and the environment itself are "
                            "not touched; it is only stopped and starts again.")))

    # 5. Every tool answers, but the setup record does not say so: it was never verified, it is
    # damaged, or it still says the last run failed or that Windows had to restart. As in the
    # readiness check, what the tools answer now outranks what the record says.
    works = bool(installed and tools is not None and tools.tools
                 and all(tool.available for tool in tools.tools))
    if (setup is not None and works and not active
            and setup.status in {"not_started", "failed", "reboot_required"}):
        damaged = facts.record_damaged
        answering = f"{len(tools.tools)} of {len(tools.tools)}"
        if damaged:
            said, shown, so = "is damaged and cannot be read", "damaged", (
                "so some screens still say 'installed, not verified'")
        elif setup.status == "failed":
            said = "says the last setup run failed" + (
                f" ({short_paths(setup.error, 120)})" if setup.error else "")
            shown, so = "failed", "so Runtime Setup still shows a failure"
        elif setup.status == "reboot_required":
            said, shown, so = ("says Windows has to restart to finish enabling WSL",
                               "restart required", "so Runtime Setup still asks for a restart")
        else:
            said, shown, so = ("says the environment was never verified", "not verified",
                               "so some screens still say 'installed, not verified'")
        items.append(_item(
            "reverify",
            title="Record that the tools pass now",
            problem=f"Every tool answers, but the setup record {said}, {so}.",
            evidence=[Evidence(label="Tools answering", value=answering),
                      Evidence(label="Setup record", value=shown)],
            steps=["Copy the current setup record aside if there is one "
                   "(runtime-setup.before-repair-<time>.json).",
                   "Ask every tool for its version: the same check as the Verify button.",
                   "Only if all of them answer, record 'ready' in the setup record."],
            action=RepairAction(kind="run", label="Verify and record"),
            executable=True,
            dataSafety=("Reads tool versions and writes the setup record. A copy of the old "
                        "record is kept. Nothing else is touched.")))

    # 6. Guided: setup has to run again, and that is the person's to start. (Managed setup
    # exists on Windows only; a Linux machine uses its own tools and is not told to set up WSL.)
    if setup is not None and setup.supported and not active:
        if (setup.status in {"failed", "reboot_required"} or not installed) and not works:
            reboot = setup.status == "reboot_required" and not setup.windowsRestarted
            missing_wsl = not setup.wslInstalled
            if reboot:
                title = "Restart Windows, then resume setup"
                problem = ("Windows has to restart to finish enabling WSL. Nothing that already "
                           "finished is repeated afterwards.")
            elif setup.status == "reboot_required":
                title = "Resume setup"
                problem = setup.detail
            elif setup.status == "failed":
                title = "Resume the setup that failed"
                problem = ("The last setup run failed"
                           + (f": {short_paths(setup.error, 240)}" if setup.error else ".")
                           + " Resuming repeats only what did not finish.")
            elif missing_wsl:
                title = "Set up the Linux environment"
                problem = ("Windows Subsystem for Linux is not installed, so there is nowhere to "
                           "run the design tools. Setup installs it and then the NanoMuck "
                           "environment.")
            else:
                title = "Set up the Linux environment"
                problem = (f"The NanoMuck Linux environment ('{setup.distributionName}') is "
                           "not installed. Setup installs it in a folder you choose, then the "
                           "tools.")
            evidence = [Evidence(label="Setup record", value=STEP_WORDS.get(
                setup.status, setup.status.replace("_", " ")))]
            if setup.installLocation:
                evidence.append(Evidence(label="Install location", value=setup.installLocation))
            evidence.extend(Evidence(label="Setup log", value=line) for line in _last_lines(setup))
            items.append(_item(
                "resume-setup",
                title=title, problem=problem, evidence=evidence,
                steps=["Open Runtime Setup, review the plan it shows, then choose Resume setup."],
                action=_guided_action(),
                executable=False,
                whyNotExecutable=("Setup can need administrator approval, a restart and a long "
                                  "download, so you start it in Runtime Setup, never from "
                                  "here."),
                needsElevation=missing_wsl,
                elevationNote=("Windows asks for administrator approval to install WSL."
                               if missing_wsl else
                               "Not expected: WSL is installed, so Windows does not ask."),
                needsRestart="windows" if reboot else "none",
                restartNote=("Restart Windows first (choose Restart, not Shut down), then reopen "
                             "NanoMuck.") if reboot else "",
                dataSafety=("Setup never deletes projects, recorded runs or your other WSL "
                            "distributions; it repeats only what did not finish.")))
        elif tools is not None and installed and wsl_here and not stuck:
            failing = [check for check in tools.checks
                       if not check.ok and check.id not in explained and not late]
            if late and not missing:
                items.append(_item(
                    "wait-for-tools",
                    title="Wait until Linux answers again",
                    problem=f"{gaps_sentence(missing, late)} Nothing is known to be missing.",
                    evidence=[Evidence(label=tool.name,
                                       value=facts.last_answers.get(tool.id, "no answer"))
                              for tool in late],
                    steps=["Wait until nothing runs, then choose Check again.",
                           "If it still gives no answer, run setup again: open Runtime Setup and "
                           f"choose {_setup_button(setup)}."],
                    action=_guided_action("Still no answer: open Runtime Setup"),
                    executable=False,
                    whyNotExecutable="A tool that is only late needs no repair.",
                    dataSafety="Waiting and checking change nothing."))
            elif missing or failing:
                parts = []
                if missing:
                    parts.append(f"{plural(len(missing), 'tool')} did not answer: "
                                 f"{join_names([tool.name for tool in missing])}")
                if failing:
                    parts.append("protections for large builds are missing: "
                                 f"{join_names([check.label.lower() for check in failing])}")
                names = {tool.name for tool in missing}
                evidence = [row for row in tool_evidence(tools, facts.last_answers)
                            if row.label in names]
                evidence.extend(Evidence(label=check.label, value="missing") for check in failing)
                found = "; ".join(parts)
                items.append(_item(
                    "reprovision-runtime",
                    title="Re-run setup to install what is missing",
                    # Only the first letter is raised: str.capitalize() would lower "OpenROAD".
                    problem=found[:1].upper() + found[1:]
                    + ". Setup installs what is missing and adds the protections; it needs the "
                    "network and takes minutes.",
                    evidence=evidence,
                    steps=["Open Runtime Setup, review the plan it shows, then choose "
                           f"{_setup_button(setup)}."],
                    action=_guided_action(
                        f"Open Runtime Setup and choose {_setup_button(setup)}"),
                    executable=False,
                    whyNotExecutable=("Installing software is a download that you start and watch "
                                      "in Runtime Setup, never something repair does by itself."),
                    needsElevation=False,
                    elevationNote="Not expected: WSL is already installed.",
                    dataSafety=("Setup never deletes projects, recorded runs or your other WSL "
                                "distributions.")))

    # 7. The process kit.
    report = facts.report
    if report is not None:
        pdk = next((part for part in report.components if part.id == "pdk"), None)
        # A process with its own toolchain is not installed by hand: its first build downloads it.
        by_first_build = pdk is not None and any(
            row.label == FIRST_BUILD_LABEL for row in pdk.evidence)
        if (pdk is not None and pdk.state in {"attention", "blocked"} and wsl_here and not active
                and not by_first_build):
            fix = next((a for a in pdk.actions if a.kind == "open_runtime_setup"), None)
            guide = next((a for a in pdk.actions if a.kind == "open_guide"), None)
            if fix is not None:
                action = _guided_action("Open Runtime Setup (Resume, with the SKY130 option)")
            elif guide is not None:
                action = RepairAction(kind="open_guide", label=guide.label, target=guide.target)
            else:
                action = RepairAction(kind="manual", label="Install the PDK")
            items.append(_item(
                "install-pdk",
                title="Install or update the process kit (PDK)",
                problem=pdk.summary,
                evidence=[Evidence(label=row.label, value=row.value) for row in pdk.evidence[:6]],
                steps=[pdk.detail or "Install the PDK as described by the guide."],
                action=action, executable=False,
                whyNotExecutable="A PDK is a multi-gigabyte download you start yourself.",
                dataSafety="Installing a PDK never deletes projects or recorded runs."))
        app = next((part for part in report.components if part.id == "app"), None)
        if app is not None and app.state == "attention":
            items.append(_item(
                "restart-app",
                title="Restart NanoMuck so window and service match",
                problem=app.summary,
                evidence=[Evidence(label=row.label, value=row.value) for row in app.evidence[:6]],
                steps=[app.detail or "Close and reopen NanoMuck. If this stays, restart the "
                       "computer, then run the newest installer."],
                action=RepairAction(kind="manual", label="Restart NanoMuck or the computer"),
                executable=False,
                whyNotExecutable="Closing the window and installing builds is yours to do.",
                needsRestart="app",
                restartNote="Close and reopen NanoMuck. If this stays, restart the computer.",
                dataSafety="Your projects and recorded runs are kept by a reinstall."))

    items.sort(key=lambda item: item.order)
    return items


def plan_summary(items: list[RepairItem], report: ReadinessReport | None,
                 unchecked: list[str]) -> str:
    if not items:
        if report is not None and report.overall == "ready":
            return "Nothing needs repairing: every check passed just now."
        suffix = (f" {plural(len(unchecked), 'part')} could not be checked, so nothing is assumed "
                  f"about {'it' if len(unchecked) == 1 else 'them'}." if unchecked else "")
        return "No repair is proposed for what was found." + suffix
    run = sum(1 for item in items if item.executable)
    guided = len(items) - run
    parts = [f"{len(items)} {'fix' if len(items) == 1 else 'fixes'} proposed"]
    if run:
        parts.append(f"{run} can be run from here")
    if guided:
        parts.append(f"{guided} {'needs' if guided == 1 else 'need'} you to act")
    return ", ".join(parts) + "."


# --------------------------------------------------------------------------------------- activity


SESSION_KINDS = frozenset({"terminal", "native_tool"})


def busy_from_activity(report: Any) -> list[Busy]:
    """What the daemon's activity report (``nanomuckd.updates.activity``, the same answer the
    update check asks) says is running, as the kinds repair distinguishes. A source the monitor
    could not read is ``unknown`` there and counts as work here: repair waits rather than guess."""
    busy: list[Busy] = []
    for reason in getattr(report, "reasons", []):
        kind = getattr(reason, "kind", "unknown")
        if kind in SESSION_KINDS:
            busy.append(Busy("session", str(reason.summary)))
        elif kind == "runtime_setup":
            busy.append(Busy("setup", str(reason.summary)))
        else:
            busy.append(Busy("work", str(reason.summary)))
    return busy


# --------------------------------------------------------------------------------------- service


class RepairService:
    """Builds the plan and runs the safe fixes. Everything outside the process is injected, so the
    tests use fakes and nothing here touches a real WSL, process list or disk by accident."""

    def __init__(
        self,
        runtime: Any,
        setup: Any,
        toolchain: Any,
        readiness: Any,
        *,
        activity: Callable[[], list[Busy]] | None = None,
        setup_running: Callable[[], bool] | None = None,
        host: SystemHost | None = None,
        processes: SetupProcesses | None = None,
        wsl: WslControl | None = None,
        verify: Callable[[], Awaitable[Any]] | None = None,
        state_root: Path | None = None,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        restart_wait: float = RESTART_WAIT_SECONDS,
    ) -> None:
        self.runtime, self.setup = runtime, setup
        self.toolchain, self.readiness = toolchain, readiness
        self._activity = activity or (lambda: [])
        self._setup_running = setup_running or (
            lambda: bool(getattr(setup, "_is_running", lambda: False)()))
        self.host = host or SystemHost()
        self.processes = processes or WindowsSetupProcesses()
        self.wsl = wsl or SubprocessWslControl()
        self._verify = verify or readiness.verify_runtime
        self.state_root = Path(
            state_root or getattr(setup, "state_root", Path.home() / "NanoMuck"))
        self.state_path = Path(getattr(setup, "state_path", self.state_root / "runtime-setup.json"))
        self.log_path = self.state_root / REPAIR_LOG_FILE
        self._now = now
        self._sleep = sleep
        self._restart_wait = restart_wait
        self._lock = asyncio.Lock()

    # ------------------------------------------------------------------ gathering what is wrong

    def _folder_facts(self) -> FolderFacts:
        path = self.state_root
        try:
            exists = path.exists()
            is_dir = path.is_dir()
            writable = os.access(path, os.W_OK) if is_dir else None
        except OSError:
            return FolderFacts(str(path), False, False, None)
        return FolderFacts(str(path), exists, is_dir, writable)

    def _record_damaged(self) -> bool:
        try:
            text = self.state_path.read_text(encoding="utf-8-sig")
        except FileNotFoundError:
            return False
        except (OSError, UnicodeError):
            return True
        try:
            return not isinstance(json.loads(text), dict)
        except ValueError:
            return True

    async def _tools_outcome(self) -> Outcome[ToolchainStatus]:
        probe = getattr(self.readiness, "_tools_probe", None)
        if probe is not None:  # shares the readiness check's cache: one probe, not two
            return await probe.get()
        try:
            return Outcome(await self.toolchain.status(), None, False, 0.0)
        except Exception as error:  # noqa: BLE001
            return Outcome(None, describe_error(error), False, 0.0)

    def _last_answers(self) -> Mapping[str, str]:
        said = getattr(self.readiness, "_last_answers", None)
        return said() if said is not None else {}

    async def _answers(self, path: str) -> bool | None:
        try:
            text = await asyncio.wait_for(self.runtime.read_text(path, 512), PROBE_SECONDS)
        except Exception:  # noqa: BLE001 - no answer is no answer
            return None
        return bool(text)

    async def _file_present(self, path: str) -> bool | None:
        try:
            return bool(await asyncio.wait_for(self.runtime.path_is_file(path), PROBE_SECONDS))
        except Exception:  # noqa: BLE001
            return None

    async def _running_oom_policy(self) -> str | None:
        command = ["systemctl", "show", "-p", "DefaultOOMPolicy", "--value"]
        found = await capture(self.runtime, command, Path.home(), PROBE_SECONDS)
        if found is None or found[0] != 0:
            return None
        text = next((line.strip().lower() for line in found[1] if line.strip()), "")
        return text if re.fullmatch(r"[a-z]+", text) else None

    async def gather(self, *, app_version: str | None = None, app_revision: str | None = None,
                     descriptor_path: str | None = None, refresh: bool = False) -> Facts:
        now = self._now()
        report: ReadinessReport | None = None
        report_problem: str | None = None
        try:
            report = await self.readiness.report(
                app_version=app_version, app_revision=app_revision,
                descriptor_path=descriptor_path, refresh=refresh)
        except Exception as error:  # noqa: BLE001 - the plan still says what it can
            report_problem = describe_error(error)
        setup: RuntimeSetupState | None = None
        setup_problem: str | None = None
        try:
            setup = await asyncio.to_thread(self.setup.status)
        except Exception as error:  # noqa: BLE001
            setup_problem = describe_error(error)
        runtime_status: RuntimeStatus | None = None
        try:
            runtime_status = await asyncio.to_thread(self.runtime.status)
        except Exception as error:  # noqa: BLE001
            setup_problem = setup_problem or describe_error(error)

        active = setup is not None and setup.status in ACTIVE_STATUSES
        running_here = bool(self._setup_running())
        processes: list[str] | None = None
        if active and not running_here:
            processes = await asyncio.to_thread(self.processes.find)

        wsl_here = (runtime_status is not None and runtime_status.type == "wsl"
                    and runtime_status.status == "available")
        tools: ToolchainStatus | None = None
        tools_problem: str | None = None
        timed_out = False
        answers = doctor = oom = swap = None
        if wsl_here and not active and setup is not None and setup.distributionInstalled:
            outcome = await self._tools_outcome()
            tools, tools_problem, timed_out = outcome.value, outcome.problem, outcome.timed_out
            answers = await self._answers("/etc/os-release")
            doctor = await self._file_present(RUNTIME_DOCTOR) if answers else None
            by_id = {check.id: check for check in (tools.checks if tools else [])}
            if answers and by_id.get("oom_policy") is not None and by_id["oom_policy"].ok:
                oom = await self._running_oom_policy()
            if answers and by_id.get("swap") is not None and not by_id["swap"].ok:
                swap = await self._file_present(SWAP_UNIT)

        disk_path = (setup.installLocation if setup is not None and setup.installLocation
                     else str(self.state_root))
        disk_free = await asyncio.to_thread(self.host.disk_free, disk_path)
        drives = await asyncio.to_thread(
            setup_drives, self.host, disk_path, wsl=bool(setup is not None and setup.wslInstalled),
            linux_bytes=LOW_DISK_BYTES)
        busy = list(self._activity())
        if active:
            if running_here:
                if not any(entry.kind == "setup" for entry in busy):
                    busy.append(Busy("setup", "Runtime setup is running."))
            elif processes:
                busy.append(Busy("setup", f"A setup process is still running ({processes[0]})."))
            elif processes is None:
                busy.append(Busy("setup", "The setup record says setup is running and "
                                          "NanoMuck could not look for the process that "
                                          "would be running it."))
            elif setup is not None and now - aware(setup.updatedAt) < STALE_QUIET:
                # No process was found, but the record changed a moment ago: setup may have only
                # just stopped, or just be starting. Wait until it has been quiet for a minute.
                busy.append(Busy("setup", (
                    f"The setup record says setup is {STEP_WORDS[setup.status]} and was "
                    f"updated {human_duration((now - aware(setup.updatedAt)).total_seconds())} "
                    "ago. No process was found, but repair waits until the record has been "
                    "quiet for a minute.")))
        return Facts(
            now=now, state_folder=await asyncio.to_thread(self._folder_facts), setup=setup,
            setup_problem=setup_problem, setup_running_here=running_here,
            record_damaged=await asyncio.to_thread(self._record_damaged), processes=processes,
            runtime=runtime_status, tools=tools, tools_problem=tools_problem,
            tools_timed_out=timed_out, last_answers=self._last_answers(),
            report=report, report_problem=report_problem,
            disk_path=disk_path, disk_free=disk_free, environment_answers=answers,
            doctor_present=doctor, running_oom_policy=oom, swap_unit_present=swap, busy=busy,
            drives=drives)

    # ------------------------------------------------------------------------------- the plan

    @staticmethod
    def _blockers(item_id: str, busy: list[Busy]) -> list[str]:
        """What keeps this fix from running now."""
        kinds = {"work", "setup"} | ({"session"} if item_id == "restart-wsl" else set())
        if item_id == "stale-setup-record":
            kinds = {"work"}  # it clears a setup record nobody runs; it proves that itself
        return [entry.text for entry in busy if entry.kind in kinds]

    async def plan(self, *, app_version: str | None = None, app_revision: str | None = None,
                   descriptor_path: str | None = None, refresh: bool = False) -> RepairPlan:
        facts = await self.gather(app_version=app_version, app_revision=app_revision,
                                  descriptor_path=descriptor_path, refresh=refresh)
        items = derive_items(facts)
        for item in items:
            if item.executable:
                item.blockedBy = self._blockers(item.id, facts.busy)
        unchecked = [f"{part.label}: {part.summary}" for part in (
            facts.report.components if facts.report is not None else []) if part.state == "unknown"]
        if facts.report_problem:
            unchecked.append(f"Readiness: {facts.report_problem}")
        if facts.setup_problem:
            unchecked.append(f"Setup record: {facts.setup_problem}")
        entries, log_problem = self.read_log()
        return RepairPlan(
            generatedAt=facts.now,
            overall=facts.report.overall if facts.report is not None else "unknown",
            summary=plan_summary(items, facts.report, unchecked), items=items,
            busy=[entry.text for entry in facts.busy], unchecked=unchecked,
            log=list(reversed(entries))[:SHOWN_LOG_ENTRIES], logProblem=log_problem)

    # ----------------------------------------------------------------------- the repair log

    def read_log(self) -> tuple[list[RepairLogEntry], str | None]:
        """The recorded repairs, oldest first, and what is wrong with the file when it cannot be
        read (an empty log and a damaged one are different things)."""
        try:
            text = self.log_path.read_text(encoding="utf-8-sig")
        except FileNotFoundError:
            return [], None
        except (OSError, UnicodeError):
            return [], "The repair log could not be read."
        try:
            data = json.loads(text)
            entries = [RepairLogEntry.model_validate(item) for item in data["entries"]]
        except (ValueError, KeyError, TypeError):
            return [], "The repair log is damaged; a copy is kept when the next repair is recorded."
        return entries, None

    def _write_atomic(self, path: Path, text: str) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_name(path.name + ".tmp")
        temporary.write_text(text, encoding="utf-8")
        os.replace(temporary, path)

    def _stamp(self) -> str:
        return self._now().strftime("%Y%m%dT%H%M%SZ")

    def _keep_copy(self, path: Path, label: str) -> Path | None:
        """A copy of ``path`` beside it before it is changed. None when there is nothing to copy."""
        if not path.is_file():
            return None
        copy = path.with_name(f"{path.stem}.{label}-{self._stamp()}{path.suffix}")
        number = 1
        while copy.exists():  # never write over an earlier copy
            number += 1
            copy = path.with_name(f"{path.stem}.{label}-{self._stamp()}-{number}{path.suffix}")
        shutil.copy2(path, copy)
        return copy

    def record(self, entry: RepairLogEntry) -> bool:
        """Append one entry. A damaged log is copied aside, never overwritten blindly. False when
        the log could not be written."""
        try:
            entries, problem = self.read_log()
            if problem and self.log_path.exists():
                self._keep_copy(self.log_path, "damaged")
            entries.append(entry)
            kept = entries[-MAX_LOG_ENTRIES:]
            document = {"schemaVersion": 1,
                        "entries": [item.model_dump(mode="json") for item in kept]}
            self._write_atomic(self.log_path, json.dumps(document, indent=2) + "\n")
        except OSError:
            return False
        return True

    # ------------------------------------------------------------------------------- running

    async def run(self, action_ids: list[str], *, acknowledged: bool,
                  app_version: str | None = None, app_revision: str | None = None,
                  descriptor_path: str | None = None) -> RepairRunResult:
        if not acknowledged:
            raise RepairRefused("Say that you have read what the repair does before it runs "
                                "(acknowledged).", 400)
        wanted = list(dict.fromkeys(action_ids))
        for action_id in wanted:
            if action_id not in EXECUTABLE:
                known = action_id in ORDER
                raise RepairRefused(
                    f"'{action_id}' is not a repair this service runs"
                    + (": it is a step you take yourself in Runtime Setup." if known else "."),
                    409 if known else 400)
        if self._lock.locked():
            raise RepairRefused("A repair is already running; wait for it to finish.")
        async with self._lock:
            plan = await self.plan(app_version=app_version, app_revision=app_revision,
                                   descriptor_path=descriptor_path)
            listed = {item.id: item for item in plan.items}
            for action_id in wanted:
                item = listed.get(action_id)
                if item is None or not item.executable:
                    raise RepairRefused(
                        f"'{action_id}' is not in the repair plan now: there is nothing to fix, or "
                        "it was already fixed. Read the plan again.")
                if item.blockedBy:
                    raise RepairRefused("Repair is paused while something is running: "
                                        + " ".join(item.blockedBy))
            results: list[RepairActionResult] = []
            stopped = False
            for item in sorted((listed[action_id] for action_id in wanted), key=lambda i: i.order):
                moment = self._now()
                if stopped:
                    results.append(RepairActionResult(
                        actionId=item.id, title=item.title, outcome="skipped",
                        message="Not run: an earlier repair did not finish.", startedAt=moment,
                        finishedAt=moment, logged=False))
                    continue
                result = await self._execute(item)
                results.append(result)
                if result.outcome == "failed":
                    stopped = True
            entries, _ = self.read_log()
            return RepairRunResult(
                ok=all(result.outcome in {"done", "unchanged"} for result in results),
                results=results, log=list(reversed(entries))[:SHOWN_LOG_ENTRIES])

    async def _execute(self, item: RepairItem) -> RepairActionResult:
        runner = {
            "state-folder": self._fix_state_folder,
            "stale-setup-record": self._fix_stale_setup_record,
            "restart-wsl": self._fix_restart_wsl,
            "reverify": self._fix_reverify,
        }[item.id]
        started = self._now()
        details: list[str] = []
        outcome: ResultState
        try:
            blockers = self._blockers(item.id, list(self._activity()))
            if self._setup_running() and item.id != "stale-setup-record":
                blockers.append("Runtime setup is running.")
            if blockers:
                outcome, message = "failed", "Not run: " + " ".join(blockers)
            else:
                outcome, message = await runner(details)
        except Exception as error:  # noqa: BLE001 - one failing fix is reported, not raised
            outcome, message = "failed", describe_error(error)
        finished = self._now()
        entry = RepairLogEntry(
            id=uuid.uuid4().hex[:12], actionId=item.id, title=item.title, startedAt=started,
            finishedAt=finished, outcome=outcome, message=message, command=item.command,
            details=details)
        logged = await asyncio.to_thread(self.record, entry)
        return RepairActionResult(
            actionId=item.id, title=item.title, outcome=outcome, message=message,
            details=details, startedAt=started, finishedAt=finished, logged=logged)

    # --- the four fixes. Each re-checks its own preconditions, so running one twice is harmless.

    async def _fix_state_folder(self, details: list[str]) -> tuple[ResultState, str]:
        folder = self.state_root
        if folder.is_dir():
            return "unchanged", f"The folder {folder} already exists."
        if folder.exists():
            return "failed", f"A file named {folder} is in the way. Nothing was changed."
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "logs").mkdir(exist_ok=True)
        details.append(f"Created {folder}")
        details.append(f"Created {folder / 'logs'}")
        return "done", f"Created {folder}."

    async def _fix_stale_setup_record(self, details: list[str]) -> tuple[ResultState, str]:
        state: RuntimeSetupState = await asyncio.to_thread(self.setup.status)
        if state.status not in ACTIVE_STATUSES:
            return "unchanged", "The setup record no longer says setup is running."
        if self._setup_running():
            return "failed", "Setup is running in this service now. Nothing was changed."
        found = await asyncio.to_thread(self.processes.find)
        if found is None:
            return "failed", ("NanoMuck could not look for a running setup process, so it "
                              "cannot tell whether one exists. Nothing was changed.")
        if found:
            return "failed", f"A setup process is still running ({found[0]}). Nothing was changed."
        moment = self._now()
        age = moment - aware(state.updatedAt)
        if age < STALE_QUIET:
            return "failed", (f"The record was updated {human_duration(age.total_seconds())} ago; "
                              "wait a minute and look again. Nothing was changed.")
        copy = await asyncio.to_thread(self._keep_copy, self.state_path, "before-repair")
        if copy is not None:
            details.append(f"Kept a copy of the record as {copy.name}")
        was = STEP_WORDS.get(state.status, state.status.replace("_", " "))
        reason = (f"Setup stopped before it finished: its record said that it was {was}, but no "
                  "process was running it. Marked as stopped by Repair "
                  f"at {moment.strftime('%Y-%m-%d %H:%M')} UTC.")
        stopped = state.model_copy(update={
            "status": "failed", "error": reason, "updatedAt": moment,
            "detail": (f"Setup was interrupted while it was {was}. Choose Resume setup to go "
                       "on. What is already installed stays."),
            "logs": [*state.logs, f"[repair] {reason}"][-500:]})
        await asyncio.to_thread(self._write_atomic, self.state_path,
                                stopped.model_dump_json(indent=2) + "\n")
        details.append(f"Recorded status {state.status} -> failed in {self.state_path.name}")
        return "done", ("Marked the interrupted setup run as stopped. Open Runtime Setup and "
                        "choose Resume setup.")

    async def _fix_restart_wsl(self, details: list[str]) -> tuple[ResultState, str]:
        state: RuntimeSetupState = await asyncio.to_thread(self.setup.status)
        status: RuntimeStatus = await asyncio.to_thread(self.runtime.status)
        if state.status in ACTIVE_STATUSES:
            return "failed", ("Runtime setup is running; a restart would stop it. Nothing was "
                              "changed.")
        if status.type != "wsl" or status.status != "available":
            return "failed", "The managed Linux environment is not installed. Nothing was changed."
        name = state.distributionName
        if not DISTRIBUTION_NAME.fullmatch(name):
            return "failed", f"'{name}' is not a distribution name this repair will use."
        await asyncio.to_thread(awake.stop)
        stopped, said = await asyncio.to_thread(self.wsl.terminate, name)
        details.append(f"wsl.exe --terminate {name}: {'ok' if stopped else 'failed'}"
                       + (f" ({said})" if said else ""))
        if not stopped:
            return "failed", f"WSL did not stop '{name}': {said or 'no reason given'}."
        linux_restarted()  # what was asked before gets no answer any more
        # It starts again by itself; one cheap question shows whether it does.
        waited = 0.0
        while True:
            try:
                text = await asyncio.wait_for(self.runtime.read_text("/etc/os-release", 512),
                                              PROBE_SECONDS)
            except Exception:  # noqa: BLE001 - not answering yet
                text = None
            if text:
                details.append(f"The environment answered after about {int(waited)} s")
                return "done", (f"Stopped '{name}'. It started again by itself and answers. "
                                "Check again to see whether the problem is gone.")
            if waited >= self._restart_wait:
                break
            await self._sleep(RESTART_POLL_SECONDS)
            waited += RESTART_POLL_SECONDS
        seconds = int(self._restart_wait)
        details.append(f"No answer within {seconds} s")
        return "failed", (f"Stopped '{name}', but it did not answer within {seconds} seconds. It "
                          "may still be starting: check again in a minute; if it stays silent, "
                          "restart Windows.")

    async def _fix_reverify(self, details: list[str]) -> tuple[ResultState, str]:
        state: RuntimeSetupState = await asyncio.to_thread(self.setup.status)
        if state.status in ACTIVE_STATUSES:
            return "failed", "Runtime setup is running; verify when it has finished."
        if not state.distributionInstalled:
            return "failed", ("The Linux environment is not installed, so there is nothing to "
                              "verify.")
        if state.status == "ready" and not await asyncio.to_thread(self._record_damaged):
            return "unchanged", "The setup record already says the environment is verified."
        copy = await asyncio.to_thread(self._keep_copy, self.state_path, "before-repair")
        if copy is not None:
            details.append(f"Kept a copy of the record as {copy.name}")
        result = await self._verify()
        details.append(("Verified: " if result.passed else "Not verified: ") + result.message)
        if result.passed:
            return "done", result.message
        return "failed", result.message


# ----------------------------------------------------------------------------------------- routes


class RepairRouter(APIRouter):
    service: RepairService


def build_router(runtime: Any, setup: Any, toolchain: Any, readiness: Any, *,
                 origin_allowed: Callable[[str | None, str | None], bool] | None = None,
                 service: RepairService | None = None,
                 **options: Any) -> RepairRouter:
    """The repair routes, as an APIRouter the daemon app includes::

        app.include_router(build_repair_router(runtime, runtime_setup, toolchain,
                                               readiness_api.service, activity=...,
                                               origin_allowed=ide_origin_allowed))

    ``service`` lets a caller (the tests) hand in a service it built itself."""
    router = RepairRouter()
    router.service = service = service or RepairService(
        runtime, setup, toolchain, readiness, **options)

    @router.get("/api/v1/repair/plan", response_model=RepairPlan)
    async def repair_plan(
        descriptorPath: str | None = Query(None, max_length=4096),
        appVersion: str | None = Query(None, max_length=64),
        appRevision: str | None = Query(None, max_length=64),
        refresh: bool = False,
    ) -> RepairPlan:
        return await service.plan(app_version=appVersion, app_revision=appRevision,
                                  descriptor_path=descriptorPath, refresh=refresh)

    @router.post("/api/v1/repair/run", response_model=RepairRunResult)
    async def repair_run(request: RepairRunRequest, http: Request) -> RepairRunResult:
        # A repair stops processes and rewrites the setup record: only the IDE may ask for one.
        if origin_allowed is not None and not origin_allowed(
                http.headers.get("origin"), http.headers.get("host")):
            raise HTTPException(status_code=403, detail="Use this action from the NanoMuck IDE")
        try:
            return await service.run(
                request.actionIds, acknowledged=request.acknowledged,
                app_version=request.appVersion, app_revision=request.appRevision,
                descriptor_path=request.descriptorPath)
        except RepairRefused as error:
            raise HTTPException(status_code=error.status, detail=str(error)) from error

    return router
