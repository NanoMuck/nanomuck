"""Truthful readiness of the app, the service, the runtime, the tools and the PDK (checklist INS-1).

Five components, each answered by probing now and never by the existence of a file (ONBOARD-001
showed Ready for a distribution whose toolchain nobody had checked):

* ``app``      the window's version and build match the service's (the window reports its own);
* ``daemon``   the service answers (this route is served by it) and which build it is;
* ``runtime``  WSL and the managed distribution exist and the doctor's checks pass now: every tool
               answers and the large-build protections are in place; the setup record is evidence;
* ``tools``    every required tool answers with its version, the missing ones are named;
* ``pdk``      the project's PDK is installed at the revision this release pins (``pdks.py``).

``overall`` is ``ready`` only when all five are ``ready``. ``unknown`` (a probe that failed or
timed out, or a fact that cannot be read) never counts as ready. Probes are bounded by timeouts,
cached for a few seconds, share one flight when several callers ask at once, and never start an
installation: this module writes only on the explicit ``POST /api/v1/runtime/wsl/verify``, and then
only the setup record of a verification that passed.

Routes (``build_router``):

* ``GET  /api/v1/readiness``            the report; query: ``descriptorPath`` (the project whose PDK
  is checked, default SKY130A), ``appVersion`` and ``appRevision`` (the window's own build),
  ``refresh`` (skip the cache), ``preflight`` and ``location`` (embed the preflight block);
* ``GET  /api/v1/readiness/preflight``  the preflight of this PC, computed only when asked;
* ``POST /api/v1/runtime/wsl/verify``   explicit verification that never installs anything.

The tools probe is ``ToolchainService.status()``: the same ten ``--version`` calls as the
``siliconbench-toolchain-doctor`` script that setup-wsl.ps1 runs before it writes ``ready``.
"""

from __future__ import annotations

import asyncio
import configparser
import ctypes
import os
import platform
import re
import shutil
import subprocess
import time
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path, PureWindowsPath
from typing import Any, Generic, Literal, TypeVar
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from nanomuckd import __version__, build_info, pdks
from nanomuckd.models import RuntimeSetupState, RuntimeStatus, ToolchainStatus, ToolProbe
from nanomuckd.projects import ProjectError
from nanomuckd.runtime.awake import repeated_question
from nanomuckd.runtime.base import NoAnswer, background_process_kwargs
from nanomuckd.runtime.drives import (
    DISK_FILE,
    GIB,
    TEMPORARY,
    DriveNeed,
    SetupHost,
    folder_on,
    folder_use,
    free_words,
    human_bytes,
    letter_of,
    linux_disk_needs,
    make_room,
    new_folder,
    setup_drives,
    used_folder,
)
from nanomuckd.runtime.setup import ACTIVE_STATUSES, STEP_WORDS, RuntimeSetupError
from nanomuckd.runtime.stops import AGAIN, Reason
from nanomuckd.runtime.wsl import _decode_windows_output

T = TypeVar("T")

State = Literal["ready", "attention", "blocked", "working", "unknown"]
Overall = Literal["ready", "attention", "blocked", "working"]
ComponentId = Literal["app", "daemon", "runtime", "tools", "pdk"]
ActionKind = Literal["open_runtime_setup", "verify", "repair", "open_guide"]
CheckState = Literal["ok", "attention", "blocked", "unknown"]

COMPONENT_ORDER: tuple[ComponentId, ...] = ("app", "daemon", "runtime", "tools", "pdk")
LABELS: dict[str, str] = {
    "app": "NanoMuck app",
    "daemon": "Background service",
    "runtime": "Linux runtime (WSL2)",
    "tools": "Design tools",
    "pdk": "Process kit (PDK)",
}
DEFAULT_PDK = "sky130A"
GUIDE = "docs/user-guide/FIRST_RUN.md"
PDK_GUIDE = "docs/PDKS.md#installing-gf180mcu-and-ihp-sg13g2"

# The tools a digital build (simulate, synthesize, place, route, check, stream out) cannot run
# without: Verilator plus LibreLane and the tools its Classic flow calls. The analog tools are the
# rest of toolchain.TOOLS; their absence leaves the digital flow usable, so it is "attention".
DIGITAL_FLOW_TOOLS = frozenset(
    {"verilator", "librelane", "yosys", "openroad", "klayout", "magic", "netgen"})

# The Verilator this release was checked with (runtime/toolchains/lts-candidate.json). Ubuntu
# installs the one it has, so setup can end with another.
CHECKED_VERILATOR = "5.020"

# Disk need, from what was measured and read (MINIMUM_DERIVATION says the same to the user): the
# managed distribution's virtual disk (full toolchain, SKY130, and the 8 GB swap file that
# runtime/windows/provision-eda.sh reserves inside it) was 16.2 GB when the installability audit
# recorded it and 17.6 GB (18,950,914,048 bytes) when read again on 2026-11-23; the minimum rounds
# that up to 20 GB. The peak while setup downloads was never measured. The wafer.space RISC-V
# tutorial asks for about 20 GB of free disk on top of an installed runtime.
MINIMUM_FREE_BYTES = 20 * GIB
RECOMMENDED_FREE_BYTES = 40 * GIB
MINIMUM_DERIVATION = (
    "Measured on one machine, not on a clean one: the managed distribution's virtual disk "
    "(toolchain, SKY130 and the 8 GB swap file that setup reserves inside it) was 16.2 GB when "
    "the installability audit recorded it (docs/INSTALLABILITY_AND_PARITY_AUDIT.md) and 17.6 GB "
    "(18,950,914,048 bytes) when read again on 2026-11-23. The minimum is that size rounded up "
    "to 20 GB. How much room setup needs at its peak, while it downloads, was never measured, "
    "so a drive with only 20 GB free can still run out; setup then stops with an error and "
    "resumes once you free space. The wafer.space RISC-V tutorial asks for about 20 GB of free "
    "disk on top of an installed runtime (examples/riscv-ooo/BUILD_FROM_SCRATCH.md), so 40 GB "
    "is recommended. Sizes are in GB of 1,073,741,824 bytes, as Windows shows them. The drive of "
    "Windows needs 5 GB besides that, or 2 GB when WSL is there already. Measured on one machine: "
    "the folder of WSL itself takes 1168 MB, its swap file 36 MB while nothing runs (it can grow "
    "to a quarter of the memory), and the file of Ubuntu 370 MB until it is unpacked. The rest is "
    "an estimate: room for the installation of WSL and for Windows itself."
)
MAX_LOCATION_CHARS = 200  # Windows paths stop at 260 characters; WSL adds a file name under it
WSL_MEMORY_COMFORTABLE = 8 * GIB  # the RISC-V tutorial's stated need; small designs need less
MIN_WINDOWS_BUILD = 19041  # Windows 10 version 2004, the first with `wsl --install`
WINDOWS_11_BUILD = 22000
PROXY_VARIABLES = ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY")


# ------------------------------------------------------------------------------------------ models


class Evidence(BaseModel):
    label: str
    value: str


class Action(BaseModel):
    id: str
    label: str
    kind: ActionKind
    target: str | None = None


class Component(BaseModel):
    id: ComponentId
    label: str
    state: State
    summary: str
    detail: str = ""
    evidence: list[Evidence] = Field(default_factory=list)
    actions: list[Action] = Field(default_factory=list)


class PreflightCheck(BaseModel):
    id: str
    label: str
    state: CheckState
    value: str
    message: str
    nextStep: str


class SetupStop(BaseModel):
    """The setup that stopped last. What the blocked checks say already is not said again here."""
    at: datetime          # of the record that it belongs to
    why: str | None       # None: the error itself says it
    wayOut: str | None
    again: bool           # the one before it stopped at the same place, for the same reason


class Preflight(BaseModel):
    checkedAt: datetime
    location: str
    suggestedLocation: str
    alternativeLocation: str | None = None
    minimumFreeBytes: int
    recommendedFreeBytes: int
    minimumDerivation: str
    canStart: bool
    summary: str
    checks: list[PreflightCheck]
    stop: SetupStop | None = None


class ReadinessReport(BaseModel):
    overall: Overall
    ready: bool
    components: list[Component]
    checkedAt: datetime
    preflight: Preflight | None = None


class VerifyResult(BaseModel):
    passed: bool
    message: str
    checkedAt: datetime
    state: RuntimeSetupState
    evidence: list[Evidence] = Field(default_factory=list)
    missing: list[str] = Field(default_factory=list)


class VerifyRefused(Exception):
    """Verification cannot run now (setup is running, or there is nothing to verify)."""


# ------------------------------------------------------------------------------------------ probes


@dataclass(frozen=True)
class Outcome(Generic[T]):
    """What a probe produced: a value, or the reason there is none."""

    value: T | None
    problem: str | None = None
    timed_out: bool = False
    at: float = 0.0


def describe_error(error: BaseException) -> str:
    text = str(error).strip() or type(error).__name__
    return (text if isinstance(error, (OSError, ValueError)) else
            f"{type(error).__name__}: {text}")[:300]


class CachedProbe(Generic[T]):
    """One bounded, cached probe. Callers that arrive while it runs share its single flight, so a
    slow tool cannot pile up processes; a call that waits longer than ``timeout`` gets ``unknown``
    while the probe keeps going and fills the cache when it ends."""

    def __init__(self, name: str, call: Callable[[], Awaitable[T]], *, timeout: float,
                 ttl: float, clock: Callable[[], float]) -> None:
        self.name = name
        self.timeout = timeout
        self.ttl = ttl
        self._call = call
        self._clock = clock
        self._cached: Outcome[T] | None = None
        self._flight: asyncio.Task[Outcome[T]] | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._started = 0.0

    def invalidate(self) -> None:
        self._cached = None

    async def _run(self) -> Outcome[T]:
        try:
            outcome: Outcome[T] = Outcome(await self._call(), None, False, self._clock())
        except asyncio.CancelledError:
            raise
        except Exception as error:  # a probe must never take the report down
            outcome = Outcome(None, describe_error(error), False, self._clock())
        self._cached = outcome
        return outcome

    def _join_or_start(self) -> asyncio.Task[Outcome[T]]:
        loop = asyncio.get_running_loop()
        flight = self._flight
        if flight is not None:
            stuck = self._clock() - self._started > self.timeout * 3
            if flight.done() or self._loop is not loop or stuck:
                if stuck and not flight.done() and self._loop is loop:
                    flight.cancel()
                flight = None
        if flight is None:
            flight = loop.create_task(self._run())
            self._flight, self._loop, self._started = flight, loop, self._clock()
        return flight

    async def get(self, *, refresh: bool = False) -> Outcome[T]:
        cached = self._cached
        if not refresh and cached is not None and self._clock() - cached.at < self.ttl:
            return cached
        flight = self._join_or_start()
        try:
            return await asyncio.wait_for(asyncio.shield(flight), self.timeout)
        except TimeoutError:
            return Outcome(None, f"did not answer within {self.timeout:g} seconds", True,
                           self._clock())
        except asyncio.CancelledError:
            if flight.cancelled():  # abandoned as stuck by another caller; not this request
                return Outcome(None, "stopped answering and was restarted", True, self._clock())
            raise


# ------------------------------------------------------------------------------------------- facts


@dataclass(frozen=True)
class DaemonInfo:
    version: str
    revision: str
    api_version: int
    uptime_seconds: float
    python: str
    system: str


@dataclass(frozen=True)
class PdkFacts:
    pdk: str
    node: Any  # pdks.Node | None
    installation: dict[str, Any] | None  # None for a kit that is known: Linux gave no answer


@dataclass(frozen=True)
class Facts:
    """Everything the five component builders read. A probe that was not run is ``None``."""

    daemon: DaemonInfo
    app_version: str | None
    app_revision: str | None
    runtime: Outcome[RuntimeStatus]
    setup: Outcome[RuntimeSetupState]
    tools: Outcome[ToolchainStatus] | None
    pdk: Outcome[PdkFacts] | None
    pdk_id: str
    pdk_note: str | None = None
    # What each tool said when it last answered, for one that gives no answer now.
    last_answers: Mapping[str, str] = field(default_factory=dict)


# --------------------------------------------------------------------------------------- wording


def join_names(names: list[str]) -> str:
    if len(names) <= 1:
        return "".join(names)
    return ", ".join(names[:-1]) + " and " + names[-1]


def plural(count: int, noun: str) -> str:
    return f"{count} {noun}" if count == 1 else f"{count} {noun}s"


def no_answer(tool: ToolProbe) -> bool:
    return getattr(tool, "state", None) == "no_answer"


def tool_gaps(status: ToolchainStatus, setup: RuntimeSetupState | None,
              last_answers: Mapping[str, str]) -> tuple[list[ToolProbe], list[ToolProbe]]:
    """(missing, silent) of the tools that are not available. Silent: it worked before and gives no
    answer now, so it is only late. Setup writes the commands of the tools before it downloads the
    tools: after one that did not finish they are there and never answer, which is missing."""
    worked = setup is None or not setup.supported or setup.status == "ready"
    absent = [tool for tool in status.tools if not tool.available]
    silent = [tool for tool in absent
              if no_answer(tool) and (worked or tool.id in last_answers)]
    return [tool for tool in absent if tool not in silent], silent


def not_there(missing: list[ToolProbe], noun: str = "tool") -> str:
    known = (any(getattr(tool, "state", None) == "missing" for tool in missing)
             and not any(map(no_answer, missing)))
    verb = f"{'was' if len(missing) == 1 else 'were'} not found" if known else "did not answer"
    return f"{plural(len(missing), noun)} {verb}"


def gaps_sentence(missing: list[ToolProbe], silent: list[ToolProbe]) -> str:
    said = []
    if missing:
        said.append(f"{not_there(missing)}: {join_names([tool.name for tool in missing])}.")
    if silent:
        said.append(f"{plural(len(silent), 'tool')} gave no answer: "
                    f"{join_names([tool.name for tool in silent])}.")
    if silent and not missing:
        said.append("Linux may be busy.")
    return " ".join(said)


def tool_evidence(status: ToolchainStatus, last_answers: Mapping[str, str]) -> list[Evidence]:
    return [Evidence(label=tool.name, value=(
        short_version(tool.version) if tool.available
        else last_answers.get(tool.id, "no answer") if no_answer(tool) else "not found"))
        for tool in status.tools]


def human_duration(seconds: float) -> str:
    seconds = max(0, int(seconds))
    if seconds < 90:
        return f"{seconds} s"
    minutes = seconds // 60
    if minutes < 90:
        return f"{minutes} min"
    return f"{minutes // 60} h {minutes % 60} min"


def short_version(text: str | None) -> str:
    """One readable line of a tool's own version output."""
    line = " ".join((text or "").split())
    return line if len(line) <= 110 else line[:107] + "..."


def short_rev(value: str) -> str:
    return value[:12]


def _revision(value: str | None) -> tuple[str | None, bool]:
    """(commit, built from a working tree with uncommitted changes)."""
    text = (value or "").strip()
    if not text or text.lower() == "unknown":
        return None, False
    dirty = text.endswith("-dirty")
    return (text[:-len("-dirty")] if dirty else text), dirty


def same_commit(first: str, second: str) -> bool:
    return first.startswith(second) or second.startswith(first)  # short against full hash


# -------------------------------------------------------------------------- component builders


def _component(component_id: ComponentId, state: State, summary: str, detail: str = "",
               evidence: list[Evidence] | None = None,
               actions: list[Action] | None = None) -> Component:
    return Component(id=component_id, label=LABELS[component_id], state=state, summary=summary,
                     detail=detail, evidence=evidence or [], actions=actions or [])


def _guide(component_id: str, anchor: str, label: str = "What this means") -> Action:
    return Action(id=f"{component_id}.guide", label=label, kind="open_guide",
                  target=f"{GUIDE}#{anchor}")


# Closing the window leaves the service running, so reopening alone does not replace one that hangs
# or is old. app/src/ide/readiness.ts and the user guide say the same words.
RESTART_ADVICE = (
    "Close and reopen NanoMuck. If this stays, restart the computer: the background service "
    "can keep running after the window closes. If it still stays, run the newest installer; your "
    "projects and recorded runs are kept.")
SILENT_ADVICE = (
    "A PC that is busy with a build answers late, so nothing was assumed. If this stays when "
    "nothing runs, repair the runtime.")


def app_component(facts: Facts) -> Component:
    daemon = facts.daemon
    evidence = [Evidence(label="Service version", value=daemon.version),
                Evidence(label="Service build", value=daemon.revision)]
    guide = [_guide("app", "the-app")]
    if not facts.app_version and not facts.app_revision:
        return _component(
            "app", "unknown",
            "This window did not say which build it is, so it was not matched with the "
            "background service.",
            "The window sends its version and build revision with every readiness check. A "
            "caller that does not (a command-line check, for example) gets no comparison.",
            evidence, guide)
    evidence = [Evidence(label="Window version", value=facts.app_version or "not reported"),
                Evidence(label="Window build", value=facts.app_revision or "not reported"),
                *evidence]
    if facts.app_version and facts.app_version != daemon.version:
        return _component(
            "app", "attention",
            f"This window is version {facts.app_version} but the background service is version "
            f"{daemon.version}.",
            f"They come from different releases and may disagree about the API. {RESTART_ADVICE}",
            evidence, guide)
    window, window_dirty = _revision(facts.app_revision)
    service, _ = _revision(daemon.revision)
    if window and service and not same_commit(window, service):
        return _component(
            "app", "attention",
            f"This window was built from {window} but the background service from {service}.",
            f"The two parts come from different builds. {RESTART_ADVICE}", evidence, guide)
    if not facts.app_version or not window or not service:
        return _component(
            "app", "unknown",
            f"The versions match ({daemon.version}) but the build revision could not be read on "
            "one side, so the two builds are not confirmed identical.",
            "Installed builds record their revision; a source checkout without git cannot.",
            evidence, guide)
    note = " (built from a working tree with uncommitted changes)" if window_dirty else ""
    return _component(
        "app", "ready",
        f"This window and the background service are the same build ({daemon.version}, "
        f"{service}){note}.", "", evidence)


def daemon_component(facts: Facts) -> Component:
    daemon = facts.daemon
    evidence = [
        Evidence(label="Version", value=daemon.version),
        Evidence(label="Build", value=daemon.revision),
        Evidence(label="API version", value=str(daemon.api_version)),
        Evidence(label="Running for", value=human_duration(daemon.uptime_seconds)),
        Evidence(label="Python", value=daemon.python),
        Evidence(label="System", value=daemon.system),
    ]
    return _component(
        "daemon", "ready",
        f"The background service is running (version {daemon.version}, up "
        f"{human_duration(daemon.uptime_seconds)}).",
        "It answered this check, which is all this part proves; whether it can run tools is "
        "what the next three parts say.", evidence)


def _setup_evidence(setup: RuntimeSetupState) -> list[Evidence]:
    record = setup.status.replace("_", " ")
    if setup.status == "not_started":
        record += " (no completed setup run or verification is recorded)"
    rows = [
        Evidence(label="WSL", value="installed" if setup.wslInstalled else "not installed"),
        Evidence(label=f"Distribution '{setup.distributionName}'",
                 value="installed" if setup.distributionInstalled else "not installed"),
    ]
    if setup.installLocation:
        rows.append(Evidence(label="Stored at", value=setup.installLocation))
    rows.append(Evidence(label="Setup record", value=record))
    return rows


def runtime_component(facts: Facts) -> Component:
    if facts.runtime.value is None:
        return _component(
            "runtime", "unknown",
            f"The runtime could not be checked: it {facts.runtime.problem}.",
            "Nothing was assumed. Check again; if it keeps failing, open Runtime Setup.",
            [], [Action(id="runtime.verify", label="Check again", kind="verify",
                        target="runtime"), _guide("runtime", "the-linux-runtime")])
    status = facts.runtime.value
    if status.type == "unsupported":
        return _component(
            "runtime", "blocked",
            "This computer has no supported runtime for the design tools.",
            status.detail, [Evidence(label="Runtime", value=status.detail)],
            [_guide("runtime", "the-linux-runtime")])
    if status.type == "linux":
        ready = status.status == "available"
        return _component(
            "runtime", "ready" if ready else "blocked",
            "The tools run directly on this Linux computer." if ready else
            "No supported design tools were found on this Linux computer.",
            status.detail, [Evidence(label="Runtime", value=status.detail)],
            [] if ready else [_guide("runtime", "the-linux-runtime", "How to install the tools")])
    return _wsl_runtime_component(facts)


def _wsl_runtime_component(facts: Facts) -> Component:
    setup = facts.setup.value
    if setup is None:
        return _component(
            "runtime", "unknown",
            f"The setup record could not be read: it {facts.setup.problem}.",
            "Nothing was assumed. Check again.", [],
            [Action(id="runtime.verify", label="Check again", kind="verify", target="runtime")])
    evidence = _setup_evidence(setup)
    setup_action = Action(id="runtime.setup", label="Set up the runtime", kind="open_runtime_setup")
    guide = _guide("runtime", "the-linux-runtime")
    if setup.status in ACTIVE_STATUSES:
        return _component(  # no percentage: the recorded one is a mark per step, not a measure
            "runtime", "working", f"Setup is running: {STEP_WORDS[setup.status]}.",
            "Setup is resumable: if it is interrupted, choose Resume setup.", evidence,
            [Action(id="runtime.watch", label="Watch progress", kind="open_runtime_setup")])
    if facts.runtime.value is not None and facts.runtime.value.status == "unknown":
        return _component(
            "runtime", "unknown", "Windows has not answered yet, so the runtime is not checked.",
            facts.runtime.value.detail, [],
            [Action(id="runtime.verify", label="Check again", kind="verify", target="runtime"),
             guide])
    if not setup.distributionInstalled:
        if setup.status == "reboot_required":
            return _component(
                "runtime", "blocked",
                "Setup is not finished: Windows has restarted." if setup.windowsRestarted else
                "Windows has to restart to finish enabling WSL.",
                setup.detail if setup.windowsRestarted else
                "Choose Restart, not Shut down. Then reopen NanoMuck and choose Resume "
                "setup. Nothing that already finished is repeated.", evidence,
                [Action(id="runtime.resume", label="Resume setup", kind="open_runtime_setup"),
                 guide])
        if setup.status == "failed":
            return _component(
                "runtime", "blocked",
                "The last setup run failed" + (f": {setup.error}" if setup.error else "."),
                setup.detail, evidence,
                [Action(id="runtime.resume", label="Resume setup", kind="open_runtime_setup"),
                 guide])
        if not setup.wslInstalled:
            return _component(
                "runtime", "blocked",
                "Windows Subsystem for Linux (WSL) is not installed, so there is nowhere to run "
                "the design tools.",
                "Setup installs WSL, then a private Ubuntu called NanoMuck. Windows asks for "
                "administrator approval and may need a restart.", evidence, [setup_action, guide])
        return _component(
            "runtime", "blocked",
            f"The NanoMuck Linux environment ('{setup.distributionName}') is not installed "
            "yet.", "Setup installs a private Ubuntu in a folder you choose and then the design "
            "tools. It never touches your other WSL distributions.", evidence,
            [setup_action, guide])
    tools = facts.tools
    if tools is None or tools.value is None:
        reason = tools.problem if tools else "was not run"
        return _component(
            "runtime", "unknown",
            f"The distribution is installed but its tools could not be checked: the check "
            f"{reason}.",
            "Nothing was assumed. The first check after Windows starts can be slow because "
            "WSL has to start; check again.", evidence,
            [Action(id="runtime.verify", label="Check again", kind="verify", target="runtime"),
             guide])
    result = tools.value
    missing, silent = tool_gaps(result, setup, facts.last_answers)
    failing = [check for check in result.checks if not check.ok]
    answering = len(result.tools) - len(missing) - len(silent)
    evidence = [*evidence,
                Evidence(label="Tools answering", value=f"{answering} of {len(result.tools)}"),
                *[Evidence(label=check.label, value="in place" if check.ok else
                           "not checked" if silent else "missing") for check in result.checks]]
    repair = Action(id="runtime.repair", label="Repair the runtime", kind="repair",
                    target="runtime")
    verify = Action(id="runtime.verify", label="Check again", kind="verify", target="runtime")
    if silent and not missing:
        return _component(
            "runtime", "unknown",
            f"The Linux environment is installed, but {plural(len(silent), 'tool')} gave no "
            "answer. Linux may be busy.", SILENT_ADVICE, evidence, [verify, repair, guide])
    if missing:
        return _component(
            "runtime", "attention",
            f"The distribution is installed but not verified: {not_there(missing)}"
            + (f" and {len(silent)} gave no answer." if silent else "."),
            "The doctor's checks do not pass, so this is not called ready. Repair the runtime "
            "shows what fixes it; running setup again needs the network and takes minutes. Check "
            "again only looks.", evidence,
            [repair, verify, guide])
    if failing:
        return _component(
            "runtime", "attention",
            "The tools answer, but protections that keep large builds alive are missing.",
            " ".join(check.detail for check in failing) + " Small designs such as the Counter "
            "still build.", evidence, [repair, guide])
    return _component(
        "runtime", "ready",
        "The Linux environment is installed and every tool answered just now.",
        "Ready comes from these checks, not from the setup record." if setup.status != "ready"
        else "", evidence)


def other_verilator(status: ToolchainStatus) -> str:
    """A sentence when Ubuntu installed another Verilator than this release was checked with."""
    printed = next((tool.version for tool in status.tools if tool.id == "verilator"), None)
    found = re.search(r"\d+\.\d+", printed or "")
    if found is None or found.group() == CHECKED_VERILATOR:
        return ""
    return (f"Verilator {found.group()} is installed; this release was checked with "
            f"{CHECKED_VERILATOR}. If a project's lock file records another Verilator than yours, "
            "an RTL to GDS run that also simulates is refused; nothing else compares it. ")


def tools_component(facts: Facts) -> Component:
    runtime = facts.runtime.value
    guide = _guide("tools", "the-tools")
    if facts.setup.value is not None and facts.setup.value.status in ACTIVE_STATUSES:
        return _component(
            "tools", "working", "The tools are being installed; they are checked when setup ends.",
            "", [], [Action(id="tools.watch", label="Watch progress", kind="open_runtime_setup")])
    if runtime is None or runtime.status == "unknown":
        return _component(
            "tools", "unknown", "The tools could not be checked because the runtime could not.",
            "", [], [Action(id="tools.verify", label="Check again", kind="verify",
                            target="runtime")])
    if runtime.status != "available":
        return _component(
            "tools", "blocked", "No tool can run until the Linux runtime is installed.",
            "The design tools live inside the runtime, so none of them can be found yet.", [],
            [Action(id="tools.setup", label="Set up the runtime", kind="open_runtime_setup"),
             guide])
    outcome = facts.tools
    if outcome is None or outcome.value is None:
        reason = outcome.problem if outcome else "was not run"
        return _component(
            "tools", "unknown", f"The tools could not be checked: the check {reason}.",
            "Nothing was assumed. Check again.", [],
            [Action(id="tools.verify", label="Check again", kind="verify", target="runtime"),
             guide])
    result = outcome.value
    evidence = tool_evidence(result, facts.last_answers)
    missing, silent = tool_gaps(result, facts.setup.value, facts.last_answers)
    if not missing and not silent:
        return _component(
            "tools", "ready",
            f"All {len(result.tools)} tools answered with their versions.",
            other_verilator(result) + "The versions below are what each tool printed just now.",
            evidence)
    flow_missing = [tool for tool in missing if tool.id in DIGITAL_FLOW_TOOLS]
    repair = Action(id="tools.repair", label="Repair the runtime", kind="repair",
                    target="runtime")
    verify = Action(id="tools.verify", label="Check again", kind="verify", target="runtime")
    if not missing:
        return _component("tools", "unknown", gaps_sentence(missing, silent), SILENT_ADVICE,
                          evidence, [verify, repair, guide])
    if flow_missing:
        return _component(
            "tools", "blocked", gaps_sentence(missing, silent),
            "A digital build (simulate, synthesize, place and route, check, write the GDSII) "
            "needs " + join_names([tool.name for tool in flow_missing]) + ". Running setup "
            "again installs what is missing: Repair the runtime shows how.", evidence,
            [repair, verify, guide])
    names = join_names([tool.name for tool in missing])
    return _component(
        "tools", "attention",
        gaps_sentence(missing, silent) if silent else
        f"The digital build tools are there, but {not_there(missing, 'analog tool')}: {names}.",
        ("" if silent else "Digital builds work. ") + "The analog and mixed-signal labs need the "
        "missing tools. Running setup again installs them: Repair the runtime shows how.",
        evidence, [repair, verify, guide])


FIRST_BUILD_LABEL = "Download by the first build"


def silent_kit(title: str, evidence: list[Evidence], more: list[Action]) -> Component:
    """Not seen is not the same as not there."""
    return _component(
        "pdk", "unknown", f"Linux did not answer every question, so it is not known yet whether "
        f"{title} is installed.", "Check again when nothing else runs.", evidence,
        [Action(id="pdk.verify", label="Check again", kind="verify", target="runtime"), *more])


def pdk_component(facts: Facts) -> Component:
    profile_name = facts.pdk_id
    guide = _guide("pdk", "the-pdk")
    runtime = facts.runtime.value
    if facts.setup.value is not None and facts.setup.value.status in ACTIVE_STATUSES:
        return _component(
            "pdk", "working", f"{profile_name} is installed as part of setup.", "", [],
            [Action(id="pdk.watch", label="Watch progress", kind="open_runtime_setup")])
    if runtime is None or runtime.status == "unknown":
        return _component(
            "pdk", "unknown", f"{profile_name} could not be checked because the runtime could "
            "not.", "", [], [Action(id="pdk.verify", label="Check again", kind="verify",
                                    target="runtime")])
    if runtime.status != "available":
        return _component(
            "pdk", "blocked", f"{profile_name} cannot be installed until the Linux runtime is.",
            "The PDK is stored inside the runtime.", [],
            [Action(id="pdk.setup", label="Set up the runtime", kind="open_runtime_setup"),
             guide])
    outcome = facts.pdk
    if outcome is not None and outcome.timed_out:
        return silent_kit(getattr(pdks.node(profile_name), "title", profile_name), [], [guide])
    if outcome is None or outcome.value is None:
        reason = outcome.problem if outcome else "was not run"
        return _component(
            "pdk", "unknown", f"{profile_name} could not be checked: the check {reason}.",
            "Nothing was assumed. Check again.", [],
            [Action(id="pdk.verify", label="Check again", kind="verify", target="runtime"),
             guide])
    found = outcome.value
    note = [Evidence(label="Note", value=facts.pdk_note)] if facts.pdk_note else []
    if found.node is None:
        return _component(
            "pdk", "unknown",
            f"NanoMuck does not know a process kit called '{found.pdk}'.",
            "Set a listed PDK in the project settings (Find an action > Process nodes lists them).",
            [Evidence(label="Project PDK", value=found.pdk), *note], [guide])
    node = found.node
    info = found.installation
    pin = node.librelane_pin
    evidence = [Evidence(label="PDK", value=f"{node.title} ({node.id})")]
    if info is None:
        return silent_kit(node.title, [*evidence, *note], [guide])
    evidence.append(Evidence(label="Location", value=f"{info['pdkRoot']}/{node.id}"))
    if pin:
        evidence.append(Evidence(label="Pinned revision", value=pin))
    installed = list(info.get("sourceCommits") or [])
    evidence.append(Evidence(label="Installed revision",
                             value=", ".join(installed) if installed else "none found"))
    for scl, present in (info.get("scls") or {}).items():
        evidence.append(Evidence(label=f"Cell library {scl}",
                                 value="present" if present else "missing"))
    if node.analog is not None:
        evidence.append(Evidence(label="Analog simulation models",
                                 value="complete" if info.get("analogReady") else "incomplete"))
    evidence.extend(note)
    if pin is None:
        return _component(
            "pdk", "unknown",
            f"{node.title} has no pinned release NanoMuck can compare against.",
            info.get("detail", ""), evidence, [guide])
    fix = ([Action(id="pdk.setup", label="Install the PDK (Runtime Setup)",
                   kind="open_runtime_setup")] if node.family == "sky130" else
           [Action(id="pdk.guide-install", label="How to install this PDK", kind="open_guide",
                   target=PDK_GUIDE)])
    if (not info.get("installed") and facts.tools is not None and facts.tools.value is not None
            and tool_gaps(facts.tools.value, facts.setup.value, facts.last_answers)[1]):
        # The same busy Linux was asked for the kit.
        return silent_kit(node.title, evidence, [*([] if node.toolchain else fix), guide])
    if not info.get("installed") and node.toolchain is not None:
        return _component(
            "pdk", "attention", f"{node.title} is not downloaded yet.",
            f"The first build downloads it with its own LibreLane {node.toolchain.librelane} "
            f"({node.toolchain.download}). That needs an internet connection once.",
            [*evidence, Evidence(label=FIRST_BUILD_LABEL, value=node.toolchain.download)],
            [guide])
    if not info.get("installed"):
        return _component(
            "pdk", "blocked", f"{node.title} is not installed in the Linux runtime.",
            info.get("detail", ""), evidence, [*fix, guide])
    if info.get("pinMatches") is False:
        return _component(
            "pdk", "attention",
            f"{node.id} is installed at revision {', '.join(short_rev(c) for c in installed)} "
            f"but this release pins {short_rev(pin)}.",
            "Builds use the installed revision, so results may differ from the ones this "
            "release was tested with. Re-running setup installs the pinned revision.",
            evidence, [*fix, guide])
    missing = list(info.get("missing") or [])
    if missing:
        return _component(
            "pdk", "attention",
            f"{node.id} is installed at the pinned revision, but {join_names(missing)} "
            f"{'is' if len(missing) == 1 else 'are'} missing.",
            info.get("detail", ""), evidence, [*fix, guide])
    return _component(
        "pdk", "ready",
        f"{node.id} is installed at the revision this release pins ({short_rev(pin)}).",
        "", evidence)


def aggregate(components: list[Component]) -> Overall:
    """ready only when every part is ready; a part that is unknown never counts as ready."""
    states = {component.state for component in components}
    if "working" in states:
        return "working"
    if "blocked" in states:
        return "blocked"
    if components and states == {"ready"}:
        return "ready"
    return "attention"


# ---------------------------------------------------------------------------- this PC (preflight)


@dataclass(frozen=True)
class WindowsInfo:
    release: str
    version: str
    build: int | None
    edition: str | None


@dataclass(frozen=True)
class Volume:
    filesystem: str | None
    kind: Literal["fixed", "removable", "network", "other", "missing"]


class SystemHost(SetupHost):
    """Reads facts about this PC. Every method answers ``None`` instead of guessing; tests replace
    the whole object."""

    def system(self) -> str:
        return platform.system().lower()

    def machine(self) -> str:
        return platform.machine()

    def windows_info(self) -> WindowsInfo | None:
        if self.system() != "windows":
            return None
        version = platform.version()
        parts = version.split(".")
        build = int(parts[2]) if len(parts) > 2 and parts[2].isdigit() else None
        try:
            edition = platform.win32_edition()
        except (OSError, AttributeError):
            edition = None
        return WindowsInfo(release=platform.release(), version=version, build=build,
                           edition=edition or None)

    def wsl(self) -> tuple[bool | None, str | None]:
        """(installed, version). ``None`` for installed means it could not be determined."""
        def run(arguments: list[str]) -> subprocess.CompletedProcess[bytes] | None:
            try:
                return subprocess.run(["wsl.exe", *arguments], check=False, capture_output=True,
                    stdin=subprocess.DEVNULL, timeout=6, **background_process_kwargs())
            except FileNotFoundError:
                return None
            except (OSError, subprocess.TimeoutExpired):
                raise

        try:
            result = run(["--version"])
            if result is None:
                return False, None
            if result.returncode == 0:
                lines = _decode_windows_output(result.stdout).splitlines()
                match = re.search(r"(\d+\.\d+\.\d+(?:\.\d+)?)", lines[0] if lines else "")
                return True, match.group(1) if match else None
            status = run(["--status"])
            return (status is not None and status.returncode == 0), None
        except (OSError, subprocess.TimeoutExpired):
            return None, None

    def virtualization(self) -> tuple[bool | None, str]:
        """(on, how it was told). Windows hides the firmware switch from itself while its own
        hypervisor runs (``VirtualizationFirmwareEnabled`` and ``IsProcessorFeaturePresent`` read
        false on a PC where WSL2 works), so a running hypervisor is the first thing asked."""
        if self.system() != "windows":
            return None, "not applicable"
        script = ("$cs = Get-CimInstance -ClassName Win32_ComputerSystem; "
                  "$cpu = Get-CimInstance -ClassName Win32_Processor | Select-Object -First 1; "
                  "'HypervisorPresent=' + $cs.HypervisorPresent; "
                  "'VirtualizationFirmwareEnabled=' + $cpu.VirtualizationFirmwareEnabled")
        try:
            result = subprocess.run(
                ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
                check=False, capture_output=True, timeout=10, **background_process_kwargs())
        except (OSError, subprocess.TimeoutExpired):
            return None, "could not ask Windows"
        text = _decode_windows_output(result.stdout)
        hypervisor = re.search(r"HypervisorPresent=(True|False)", text)
        firmware = re.search(r"VirtualizationFirmwareEnabled=(True|False)", text)
        if hypervisor and hypervisor.group(1) == "True":
            return True, "a hypervisor is running"
        if firmware and firmware.group(1) == "True":
            return True, "the firmware reports it enabled"
        if hypervisor and firmware:
            return False, "the firmware reports it disabled and no hypervisor is running"
        return None, "Windows did not report it"

    def memory_total(self) -> int | None:
        try:
            if self.system() == "windows":
                class MemoryStatus(ctypes.Structure):
                    _fields_ = [("length", ctypes.c_ulong), ("load", ctypes.c_ulong),
                                ("total", ctypes.c_ulonglong), ("free", ctypes.c_ulonglong),
                                ("page_total", ctypes.c_ulonglong),
                                ("page_free", ctypes.c_ulonglong),
                                ("virtual_total", ctypes.c_ulonglong),
                                ("virtual_free", ctypes.c_ulonglong),
                                ("extended_free", ctypes.c_ulonglong)]
                status = MemoryStatus()
                status.length = ctypes.sizeof(MemoryStatus)
                if not ctypes.windll.kernel32.GlobalMemoryStatusEx(  # type: ignore[attr-defined]
                        ctypes.byref(status)):
                    return None
                return int(status.total)
            return os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
        except (OSError, AttributeError, ValueError):
            return None

    def wslconfig_memory(self) -> int | None:
        """The memory limit in ``%UserProfile%\\.wslconfig`` ([wsl2] memory=), in bytes."""
        path = Path.home() / ".wslconfig"
        parser = configparser.ConfigParser(interpolation=None, strict=False,
                                           inline_comment_prefixes=("#", ";"))
        try:
            parser.read_string(path.read_text(encoding="utf-8-sig"))
            raw = parser.get("wsl2", "memory", fallback=None)
        except (OSError, UnicodeError, configparser.Error):
            return None
        return parse_memory(raw) if raw else None

    def disk_free(self, path: str) -> int | None:
        candidate = Path(path) if path else Path.home()
        for folder in (candidate, *candidate.parents):
            try:
                if folder.exists():
                    return shutil.disk_usage(folder).free
            except OSError:
                return None
        return None

    def volume(self, path: str) -> Volume | None:
        if self.system() != "windows":
            return None
        drive = PureWindowsPath(path).drive
        if not drive:
            return None
        if drive.startswith("\\\\"):
            return Volume(filesystem=None, kind="network")
        root = drive + "\\"
        try:
            kernel = ctypes.windll.kernel32  # type: ignore[attr-defined]
            kind_code = kernel.GetDriveTypeW(root)
            if kind_code == 1:  # DRIVE_NO_ROOT_DIR: no drive has that letter
                return Volume(filesystem=None, kind="missing")
            buffer = ctypes.create_unicode_buffer(64)
            if not kernel.GetVolumeInformationW(root, None, 0, None, None, None, buffer, 64):
                return None
        except (OSError, AttributeError):
            return None
        kind = {2: "removable", 3: "fixed", 4: "network"}.get(kind_code, "other")
        return Volume(filesystem=buffer.value or None, kind=kind)  # type: ignore[arg-type]

    def fixed_drives(self) -> list[str]:
        if self.system() != "windows":
            return []
        try:
            kernel = ctypes.windll.kernel32  # type: ignore[attr-defined]
            mask = kernel.GetLogicalDrives()
            return [f"{chr(65 + index)}:\\" for index in range(26)
                    if mask & (1 << index) and kernel.GetDriveTypeW(f"{chr(65 + index)}:\\") == 3]
        except (OSError, AttributeError):
            return []

    def local_app_data(self) -> str | None:
        return os.environ.get("LOCALAPPDATA") or None

    def environ(self) -> Mapping[str, str]:
        return os.environ

    def folder_state(self, path: str) -> tuple[bool, bool, bool]:
        """(exists, is a folder, has content)."""
        try:
            target = Path(path)
            if not target.exists():
                return False, False, False
            if not target.is_dir():
                return True, False, False
            return True, True, any(target.iterdir())
        except OSError:
            return False, False, False


def parse_memory(raw: str) -> int | None:
    """``8GB``, ``8192MB``, ``4 G`` or a byte count, as .wslconfig writes them."""
    match = re.fullmatch(r"\s*(\d+(?:\.\d+)?)\s*([KMGT]?)B?\s*", raw, re.IGNORECASE)
    if not match:
        return None
    unit = {"": 1, "K": 1024, "M": 1024**2, "G": GIB, "T": 1024**4}[match.group(2).upper()]
    return int(float(match.group(1)) * unit)


def friendly_edition(edition: str | None) -> str:
    names = {"core": "Home", "coresinglelanguage": "Home Single Language",
             "corecountryspecific": "Home", "professional": "Pro",
             "professionalworkstation": "Pro for Workstations", "enterprise": "Enterprise",
             "education": "Education", "professionaleducation": "Pro Education",
             "serverstandard": "Server Standard", "serverdatacenter": "Server Datacenter"}
    return names.get((edition or "").lower(), edition or "edition not reported")


def redact_proxy(value: str) -> str:
    """scheme://host:port of a proxy setting; user names and passwords are never shown."""
    try:
        parts = urlsplit(value if "//" in value else f"//{value}")
        return f"{parts.scheme + '://' if parts.scheme else ''}{parts.hostname or '?'}" + (
            f":{parts.port}" if parts.port else "")
    except ValueError:
        return "(set)"


def roomiest_folder(host: SystemHost, minimum: int, wsl: bool,
                    not_on: str | None = None) -> str | None:
    """A folder that can take the Linux disk, on the drive inside the PC with the most room.
    ``wsl``: WSL is there already. ``not_on``: the letter of a drive that is no answer."""
    found = []
    for root in host.fixed_drives():
        space = host.disk_free(root)
        if space is None or space < minimum or letter_of(root) == not_on:
            continue
        folder = folder_on(host, root)
        # What Windows and the temporary files need on the same drive counts too.
        short = any(drive.linux and drive.short for drive in setup_drives(
            host, folder, wsl=wsl, linux_bytes=MINIMUM_FREE_BYTES))
        if not short and preflight_location(host, folder, folder).state != "blocked":
            found.append((space, folder))
    return max(found, key=lambda one: one[0])[1] if found else None


def suggest_location(host: SystemHost, minimum: int, wsl: bool) -> tuple[str, str | None]:
    """A short default folder under the user's local app data, and, when its drive is too full,
    the roomiest local drive that has enough space. The folder is next to NanoMuck's own, not
    inside it: that one is removed or replaced with the app."""
    base = host.local_app_data()
    suggestion = str(PureWindowsPath(base) / "NanoMuck-Linux") if base else ""
    if not suggestion or len(suggestion) > MAX_LOCATION_CHARS:
        suggestion = "C:\\NanoMuck\\wsl"  # short, so the path limit cannot be exceeded
    if host.folder_packed(suggestion):  # often only the folder of the account is compressed
        others = (folder_on(host, PureWindowsPath(suggestion).anchor),
                  roomiest_folder(host, MINIMUM_FREE_BYTES, wsl))
        suggestion = next((folder for folder in others
                           if folder and not host.folder_packed(folder)), suggestion)
    free = host.disk_free(suggestion)
    if free is not None and free >= minimum:
        return suggestion, None
    return suggestion, roomiest_folder(host, minimum, wsl)


def _check(check_id: str, label: str, state: CheckState, value: str, message: str,
           next_step: str) -> PreflightCheck:
    return PreflightCheck(id=check_id, label=label, state=state, value=value, message=message,
                          nextStep=next_step)


def preflight_windows(host: SystemHost) -> list[PreflightCheck]:
    info = host.windows_info()
    machine = host.machine()
    if info is None or info.build is None:
        return [_check(
            "windows", "Windows version", "unknown", "could not be read",
            "Windows did not report its version number.",
            "Setup can still be tried; WSL needs Windows 10 version 2004 or Windows 11.")]
    edition = friendly_edition(info.edition)
    system = f"Windows {'11' if info.build >= WINDOWS_11_BUILD else '10'} {edition}, " \
             f"build {info.build}, {machine}"
    if info.build < MIN_WINDOWS_BUILD:
        return [_check(
            "windows", "Windows version", "blocked", system,
            f"WSL's installer needs Windows 10 version 2004 (build {MIN_WINDOWS_BUILD}) or "
            f"newer. This PC has build {info.build}.",
            "Update Windows (Settings, Windows Update), then check again.")]
    if machine.lower() not in {"amd64", "x86_64"}:
        return [_check(
            "windows", "Windows version", "attention", system,
            "NanoMuck's runtime is built and tested for 64-bit Intel and AMD PCs (x64) only.",
            "You can try, but this processor type is not supported in this release.")]
    if "server" in (info.edition or "").lower():
        return [_check(
            "windows", "Windows version", "attention", system,
            "Windows Server is not a tested system for this release.",
            "Use Windows 11 where you can; otherwise continue at your own risk.")]
    if info.build < WINDOWS_11_BUILD:
        return [_check(
            "windows", "Windows version", "attention", system,
            "Windows 10 is not a tested system for this release; Windows 11 is. WSL2 itself "
            "runs on it.",
            "Continue if you accept that, or update to Windows 11 first.")]
    return [_check("windows", "Windows version", "ok", system,
                   "Windows 11 on a 64-bit PC is the system this release is tested on.",
                   "Nothing to do.")]


def preflight_wsl(installed: bool | None, version: str | None) -> PreflightCheck:
    if installed is None:
        return _check("wsl", "Windows Subsystem for Linux", "unknown", "could not be checked",
                      "WSL did not answer within a few seconds.",
                      "Setup installs or repairs WSL if needed; you can continue.")
    if not installed:
        return _check(
            "wsl", "Windows Subsystem for Linux", "attention", "not installed",
            "WSL is not installed yet. Setup installs it.",
            "Choose Set up the runtime and approve the Windows administrator prompt. Windows "
            "may ask you to restart; reopen NanoMuck and choose Resume setup.")
    return _check(
        "wsl", "Windows Subsystem for Linux", "ok",
        f"installed, version {version}" if version else "installed (older release)",
        "WSL is installed. Setup updates it before it creates the NanoMuck environment.",
        "Nothing to do.")


def preflight_virtualization(host: SystemHost) -> PreflightCheck:
    enabled, basis = host.virtualization()
    if enabled is None:
        return _check(
            "virtualization", "Virtualization", "unknown", f"unknown ({basis})",
            "Whether hardware virtualization is on could not be read. WSL2 needs it.",
            "If setup stops with a message about virtualization, turn on Intel VT-x or AMD "
            "SVM in the PC's firmware (BIOS/UEFI) settings, or enable nested virtualization "
            "if this is a virtual machine.")
    if enabled:
        return _check("virtualization", "Virtualization", "ok", f"on ({basis})",
                      "Hardware virtualization is on, which WSL2 needs.", "Nothing to do.")
    return _check(
        "virtualization", "Virtualization", "blocked", f"off ({basis})",
        "Hardware virtualization is off, and WSL2 cannot start without it.",
        "Turn on Intel VT-x or AMD SVM in the firmware (BIOS/UEFI) settings and restart; in a "
        "virtual machine, enable nested virtualization. Then check again.")


def preflight_location(host: SystemHost, location: str, suggestion: str,
                       may_be_ours: bool = False) -> PreflightCheck:
    """Whether that folder can take the Linux disk. ``suggestion``: one to name as an example.
    ``may_be_ours``: the disk that is in it can be the one of NanoMuck."""
    path = PureWindowsPath(location)
    if not path.is_absolute():
        return _check("location", "Where the Linux disk goes", "blocked", location,
                      "That is not a full path.",
                      "Enter a full folder path that starts with a drive letter, such as "
                      f"{suggestion}.")
    if path.drive.startswith("\\\\"):
        return _check("location", "Where the Linux disk goes", "blocked", location,
                      "WSL2 cannot keep its disk on a network share.",
                      "Choose a folder on a drive inside this PC.")
    if str(path) == path.anchor:
        return _check("location", "Where the Linux disk goes", "blocked", location,
                      "A whole drive cannot be used.", f"Choose a folder on it, such as "
                      f"{suggestion}.")
    if len(location) > MAX_LOCATION_CHARS:
        return _check(
            "location", "Where the Linux disk goes", "blocked", f"{len(location)} characters",
            f"That path is too long: Windows stops at 260 characters and WSL adds file names "
            f"under it (limit used here: {MAX_LOCATION_CHARS}).",
            f"Choose a shorter folder, such as {suggestion}.")
    exists, is_folder, has_content = host.folder_state(location)
    if exists and not is_folder:
        return _check("location", "Where the Linux disk goes", "blocked", location,
                      "That path is a file, not a folder.", "Choose a new folder.")
    use = folder_use(host, location, may_be_ours=may_be_ours) if has_content else "free"
    if use != "free":
        return _check("location", "Where the Linux disk goes", "blocked", location,
                      *used_folder(location, use, new_folder(host, location)))
    volume = host.volume(location)
    if volume is not None and volume.kind == "missing":
        return _check("location", "Where the Linux disk goes", "blocked", location,
                      f"There is no drive {path.drive} on this PC.",
                      f"Choose a folder on a drive that exists, such as {suggestion}.")
    if volume is not None and volume.filesystem and volume.filesystem.upper() != "NTFS":
        return _check("location", "Where the Linux disk goes", "blocked",
                      f"{volume.filesystem} drive",
                      "WSL2 keeps its disk on an NTFS drive; this drive uses "
                      f"{volume.filesystem}.", "Choose a folder on an NTFS drive.")
    if volume is not None and volume.kind == "removable":
        return _check("location", "Where the Linux disk goes", "attention", location,
                      "This is a removable drive: the Linux environment disappears when it is "
                      "unplugged.", "Prefer a drive that stays in the PC.")
    if volume is not None and volume.kind == "network":
        return _check("location", "Where the Linux disk goes", "blocked", location,
                      "WSL2 cannot keep its disk on a network drive.",
                      "Choose a folder on a drive inside this PC.")
    packed = host.folder_packed(location)
    if packed:
        word = "encrypting" if packed == "encrypted" else "compressing"
        return _check("location", "Where the Linux disk goes", "blocked", location,
                      f"Windows keeps what is in this folder {packed}, and WSL2 cannot use a disk "
                      f"file that is {packed}.",
                      f"Choose a folder that is not {packed}, for example {suggestion}."
                      if not host.folder_packed(suggestion) else
                      "Make a new folder, right-click it, choose Properties, then Advanced, and "
                      f"clear the tick for {word}. Then choose that folder.")
    if may_be_ours:
        return _check("location", "Where the Linux disk goes", "unknown", location,
                      f"There is a Linux disk in this folder (the file {DISK_FILE}). WSL has not "
                      "said yet whether it is the one of NanoMuck.",
                      "Go on with setup: it asks WSL first, and uses this disk only when it is its "
                      "own.")
    return _check("location", "Where the Linux disk goes", "ok", location,
                  "This folder can hold the Linux disk.", "Nothing to do.")


def preflight_disk(host: SystemHost, location: str, drive: DriveNeed | None = None,
                   alone: bool = True, other: str | None = None) -> PreflightCheck:
    """The drive of the Linux disk. ``drive`` is None where no drive letter is known; ``alone``:
    setup uses no other one; ``other``: a folder on another drive that has the room."""
    free = drive.free if drive else host.disk_free(location)
    needs = drive.needs if drive else MINIMUM_FREE_BYTES
    needed = drive.needs_words if drive else human_bytes(needs)
    label = drive.label if drive and not alone else "Free disk space"
    if free is None:
        return _check("disk", label, "unknown", "could not be read",
                      "The free space of that drive could not be read.",
                      f"Make sure about {needed} is free there.")
    value = f"{free_words(free)} free"
    if free < needs:
        here = f"drive {drive.letter}" if drive else "this drive"
        return _check(
            "disk", label, "blocked", value,
            f"Setup needs at least {needed} free and {here} has {free_words(free)}.",
            make_room(drive, other) if drive else
            "Free up space or choose a folder on a roomier drive.")
    if free < RECOMMENDED_FREE_BYTES:
        return _check(
            "disk", label, "attention", value,
            f"Enough to install ({needed} needed), tight for big "
            f"designs ({human_bytes(RECOMMENDED_FREE_BYTES)} recommended).",
            "Free up more space if you plan to build large chips.")
    return _check("disk", label, "ok", value,
                  f"More than the {human_bytes(RECOMMENDED_FREE_BYTES)} recommended.",
                  "Nothing to do.")


def preflight_memory(host: SystemHost) -> PreflightCheck:
    total = host.memory_total()
    if total is None:
        return _check("memory", "Memory", "unknown", "could not be read",
                      "The installed memory could not be read.",
                      "Builds of large chips want about 8 GB available to WSL.")
    configured = host.wslconfig_memory() if host.system() == "windows" else None
    if host.system() != "windows":
        visible, source = total, "installed"
    elif configured:
        visible, source = configured, "set in .wslconfig"
    else:
        visible, source = total // 2, "WSL's default of half the installed memory"
    value = f"{human_bytes(total)} installed; WSL can use {human_bytes(visible)} ({source})" \
        if host.system() == "windows" else f"{human_bytes(total)} installed"
    if visible < WSL_MEMORY_COMFORTABLE:
        return _check(
            "memory", "Memory", "attention", value,
            "Less than the 8 GB the largest tutorial design asks for. Small designs such as the "
            "Counter usually still build.",
            "Only if this PC has memory to spare: set memory=8GB under [wsl2] in "
            "%UserProfile%\\.wslconfig and run wsl --shutdown." if host.system() == "windows"
            else "Close other programs before big builds.")
    return _check("memory", "Memory", "ok", value,
                  "Enough for the tutorial designs.", "Nothing to do.")


def preflight_proxy(host: SystemHost) -> PreflightCheck:
    environment = {key.upper(): value for key, value in host.environ().items()
                   if key.upper() in PROXY_VARIABLES and value}
    if not environment:
        return _check(
            "proxy", "Network proxy", "ok", "no proxy variables set",
            "No proxy is configured through environment variables. Setup downloads packages "
            "inside Linux; a proxy configured only in Windows' own settings is not visible here.",
            "If the downloads fail, see the proxy notes in the first-run guide.")
    shown = ", ".join(f"{name}={redact_proxy(environment[name])}"
                      for name in PROXY_VARIABLES if name in environment)
    return _check(
        "proxy", "Network proxy", "attention", shown,
        "A proxy is configured here. Setup downloads packages inside Linux, which has to reach "
        "the same servers; credentials in these settings are not shown.",
        "If a download fails, make sure the proxy allows the hosts listed in the first-run "
        "guide and that WSL's automatic proxy setting is on.")


def preflight_other_drive(drive: DriveNeed, temporary_too: bool) -> PreflightCheck:
    """A drive that setup writes to although the Linux disk goes to another one."""
    check_id = "windows-drive" if drive.windows else "temporary-drive"
    what = ("WSL's swap file and the download of Ubuntu go to the folder for temporary files"
            if not drive.windows else
            "WSL itself, its swap file and the download of Ubuntu go there" if temporary_too else
            "WSL itself goes there")
    if drive.free is None:
        return _check(check_id, drive.label, "unknown", "could not be read",
                      "The free space of that drive could not be read.",
                      f"Make sure about {drive.needs_words} is free there: {what}.")
    value = f"{free_words(drive.free)} free"
    if drive.short:
        return _check(check_id, drive.label, "blocked", value,
                      f"Drive {drive.letter} has {value}, and setup needs at least "
                      f"{drive.needs_words} there: {what}, also when the Linux disk is on another "
                      "drive.", make_room(drive))
    if drive.free < 2 * drive.needs:
        return _check(check_id, drive.label, "attention", value,
                      f"Enough to install ({drive.needs_words} needed), but tight: {what}."
                      + (" The swap file can grow to a quarter of the memory of this PC."
                         if temporary_too or not drive.windows else ""),
                      "Free up more space there if you can.")
    return _check(check_id, drive.label, "ok", value, f"Enough: {what}.", "Nothing to do.")


def preflight_drives(host: SystemHost, location: str | None, drives: list[DriveNeed],
                     *, wsl: bool, installed: bool, may_move: bool) -> list[PreflightCheck]:
    """``location``: None for an environment whose folder nobody recorded: its drive is not known.
    ``may_move``: there is no Linux disk yet that has to stay on its drive."""
    others = [drive for drive in drives if not drive.linux]
    temporary_too = not any(drive.uses[0][0] == TEMPORARY for drive in drives)
    checks = [preflight_other_drive(drive, temporary_too) for drive in others]
    if location is not None:
        linux = next((drive for drive in drives if drive.linux), None)
        other = None
        if linux and linux.short and may_move:
            other = roomiest_folder(host, MINIMUM_FREE_BYTES, wsl, linux.letter)
        checks.append(preflight_disk(host, location, linux, alone=not others, other=other))
    # The environment is there: a repair is never told to wait for room.
    return [check.model_copy(update={"state": "attention"})
            if installed and check.state == "blocked" else check for check in checks]


class Preflighter:
    # What a blocked check says already about the cause of a stop.
    COVERS = {"space": {"windows-drive", "temporary-drive", "disk"},
              "virtualization": {"virtualization"}, "packed": {"location"}}

    def __init__(self, host: SystemHost, now: Callable[[], datetime]) -> None:
        self.host, self.now = host, now

    def run(self, location: str | None, setup: RuntimeSetupState | None = None,
            stopped: tuple[Reason | None, bool] = (None, False), *,
            answered: bool = True) -> Preflight:
        """``setup``: what is recorded. ``stopped``: why it stopped, and whether it did before.
        ``answered``: WSL has said what Linux environments there are."""
        host = self.host
        installed = bool(setup and setup.distributionInstalled)
        windows, minimum = host.system() == "windows", MINIMUM_FREE_BYTES
        wsl, version = host.wsl() if windows else (None, None)
        # Nobody knows whether WSL is there: then the smaller need, a wrong stop would be worse.
        has_wsl = wsl is not False
        suggestion, alternative = suggest_location(host, RECOMMENDED_FREE_BYTES, has_wsl) \
            if windows else (str(Path.home()), None)
        recorded = setup.installLocation if setup else None
        asked = (location or "").strip() or (recorded or "" if installed else "")
        chosen = asked or alternative or suggestion  # what Runtime Setup fills in
        checks: list[PreflightCheck] = []
        if windows:
            checks.extend(preflight_windows(host))
            checks.append(preflight_wsl(wsl, version))
            checks.append(preflight_virtualization(host))
            ours = bool(recorded and PureWindowsPath(recorded) == PureWindowsPath(chosen))
            # A disk is in the recorded folder, and nobody can say now whose it is.
            unsure = (ours and not installed and not answered
                      and host.linux_disk(chosen) is not None)
            if installed and not asked:
                folder = _check("location", "Where the Linux disk goes", "ok", "not recorded",
                                "The Linux environment is installed. Its folder was not recorded.",
                                "Nothing to do.")
            elif installed and ours:
                folder = _check("location", "Where the Linux disk goes", "ok", chosen,
                                "The Linux disk is in this folder.", "Nothing to do.")
            else:
                folder = preflight_location(host, chosen, alternative or suggestion, unsure)
                if folder.state == "ok" and not asked:
                    folder = folder.model_copy(update={
                        "message": "No folder chosen yet. " + (
                            "This one is on the drive with the most free space." if alternative
                            else "This short folder can hold the Linux disk."),
                        "nextStep": "Use it, or choose another new folder on a local drive."})
            checks.append(folder)
            place = None if installed and not asked else chosen
            drives = setup_drives(host, place, wsl=has_wsl,
                                  linux_bytes=linux_disk_needs(host, place, MINIMUM_FREE_BYTES)
                                  if installed or unsure else MINIMUM_FREE_BYTES)
            checks.extend(preflight_drives(host, place, drives, wsl=has_wsl, installed=installed,
                                           may_move=not (installed or unsure)))
            if not installed:
                minimum = next((drive.needs for drive in drives if drive.linux), minimum)
        else:
            checks.append(preflight_disk(host, chosen))
        checks.append(preflight_memory(host))
        checks.append(preflight_proxy(host))
        blocked = [check for check in checks if check.state == "blocked"]
        attention = [check for check in checks if check.state in {"attention", "unknown"}]
        if blocked:
            summary = ("Fix before installing: "
                       + join_names([check.label for check in blocked]) + ".")
        elif attention:
            summary = ("Setup can start. Worth a look: "
                       + join_names([check.label for check in attention]) + ".")
        else:
            summary = "This PC is ready for setup."
        return Preflight(
            checkedAt=self.now(), location=chosen, suggestedLocation=suggestion,
            alternativeLocation=alternative, minimumFreeBytes=minimum,
            recommendedFreeBytes=RECOMMENDED_FREE_BYTES, minimumDerivation=MINIMUM_DERIVATION,
            canStart=not blocked, summary=summary, checks=checks,
            stop=self._stop(setup, *stopped, {check.id for check in blocked}))

    def _stop(self, setup: RuntimeSetupState | None, reason: Reason | None, again: bool,
              blocked: set[str]) -> SetupStop | None:
        if setup is None or setup.status != "failed":
            return None
        way_out = reason.way_out or (AGAIN if again else None) if reason else None
        if reason and self.COVERS.get(reason.kind, set()) & blocked:
            way_out = None
        return SetupStop(at=setup.updatedAt, why=reason.said if reason else None, wayOut=way_out,
                         again=again and bool(way_out or blocked))


# --------------------------------------------------------------------------------------- service


class ReadinessService:
    """Builds the report. Dependencies are injected so tests use fakes; none of them is asked to
    install anything."""

    def __init__(
        self,
        runtime: Any,
        runtime_setup: Any,
        toolchain: Any,
        projects: Any,
        *,
        version: str = __version__,
        revision: Callable[[], str] = build_info.revision,
        api_version: int = 1,
        started_at: float | None = None,
        host: SystemHost | None = None,
        pdk_installation: Callable[[Any, Any], Awaitable[dict[str, Any]]] = pdks.installation,
        timeouts: Mapping[str, float] | None = None,
        cache_seconds: float = 5.0,
        clock: Callable[[], float] = time.monotonic,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self.runtime, self.runtime_setup = runtime, runtime_setup
        self.toolchain, self.projects = toolchain, projects
        self.version, self._revision, self.api_version = version, revision, api_version
        self._clock = clock
        self._started = started_at if started_at is not None else clock()
        self._now = now
        self._pdk_installation = pdk_installation
        limits = {"runtime": 8.0, "setup": 15.0, "tools": 45.0, "pdk": 30.0, **(timeouts or {})}
        self._limits = limits
        self._cache_seconds = cache_seconds
        self._runtime_probe: CachedProbe[RuntimeStatus] = self._probe(
            "runtime", self._read_runtime)
        self._setup_probe: CachedProbe[RuntimeSetupState] = self._probe(
            "setup", self._read_setup)
        self._tools_probe: CachedProbe[ToolchainStatus] = self._probe(
            "tools", self._read_tools)
        self._pdk_probes: dict[str, CachedProbe[PdkFacts]] = {}
        self._last_versions: dict[str, tuple[str, datetime]] = {}
        self._preflight = Preflighter(host or SystemHost(), now)

    # probes
    def _probe(self, name: str, call: Callable[[], Awaitable[Any]]) -> CachedProbe[Any]:
        return CachedProbe(name, call, timeout=self._limits[name], ttl=self._cache_seconds,
                           clock=self._clock)

    async def _read_runtime(self) -> RuntimeStatus:
        return await asyncio.to_thread(self.runtime.status)

    async def _read_setup(self) -> RuntimeSetupState:
        return await asyncio.to_thread(self.runtime_setup.status)

    async def _read_tools(self) -> ToolchainStatus:
        status = await self.toolchain.status()
        self._last_versions.update({tool.id: (short_version(tool.version), self._now())
                                    for tool in status.tools if tool.available})
        return status

    def _last_answers(self) -> dict[str, str]:
        today, said = self._now().astimezone().date(), {}
        for tool_id, (version, moment) in self._last_versions.items():
            at = moment.astimezone()
            when = f"{at:%H:%M}" if at.date() == today else f"{at:%d %b %H:%M}"
            said[tool_id] = f"{version}, last answer at {when}"
        return said

    def _pdk_probe(self, pdk_id: str) -> CachedProbe[PdkFacts]:
        if pdk_id not in self._pdk_probes:
            async def read() -> PdkFacts:
                node = pdks.node(pdk_id)
                if node is None:
                    return PdkFacts(pdk_id, None, None)
                try:
                    return PdkFacts(pdk_id, node, await self._pdk_installation(node, self.runtime))
                except NoAnswer:
                    return PdkFacts(pdk_id, node, None)
            self._pdk_probes[pdk_id] = self._probe("pdk", read)
        return self._pdk_probes[pdk_id]

    def _project_pdk(self, descriptor_path: str | None) -> tuple[str, str | None]:
        if not descriptor_path:
            return DEFAULT_PDK, None
        try:
            descriptor = self.projects.open(descriptor_path).descriptor
        except (ProjectError, OSError, ValueError) as error:
            return DEFAULT_PDK, (f"The project could not be read ({error}); the default "
                                 f"{DEFAULT_PDK} was checked instead.")
        for section in ("asic", "layout", "analog"):
            block = descriptor.get(section)
            pdk = block.get("pdk") if isinstance(block, dict) else None
            if isinstance(pdk, str) and pdk:
                return pdk, None
        return DEFAULT_PDK, None

    def daemon_info(self) -> DaemonInfo:
        return DaemonInfo(
            version=self.version, revision=self._revision(), api_version=self.api_version,
            uptime_seconds=round(self._clock() - self._started, 3),
            python=platform.python_version(), system=platform.platform(terse=True))

    # the report
    async def report(
        self,
        *,
        app_version: str | None = None,
        app_revision: str | None = None,
        descriptor_path: str | None = None,
        refresh: bool = False,
        include_preflight: bool = False,
        location: str | None = None,
    ) -> ReadinessReport:
        runtime, setup = await asyncio.gather(
            self._runtime_probe.get(refresh=refresh), self._setup_probe.get(refresh=refresh))
        pdk_id, pdk_note = self._project_pdk(descriptor_path)
        installing = setup.value is not None and setup.value.status in ACTIVE_STATUSES
        tools: Outcome[ToolchainStatus] | None = None
        pdk: Outcome[PdkFacts] | None = None
        if runtime.value is not None and runtime.value.status == "available" and not installing:
            tools, pdk = await asyncio.gather(
                self._tools_probe.get(refresh=refresh),
                self._pdk_probe(pdk_id).get(refresh=refresh))
        facts = Facts(
            daemon=self.daemon_info(), app_version=(app_version or "").strip() or None,
            app_revision=(app_revision or "").strip() or None, runtime=runtime, setup=setup,
            tools=tools, pdk=pdk, pdk_id=pdk_id, pdk_note=pdk_note,
            last_answers=self._last_answers())
        components = [app_component(facts), daemon_component(facts), runtime_component(facts),
                      tools_component(facts), pdk_component(facts)]
        overall = aggregate(components)
        preflight = await self.preflight(location) if include_preflight else None
        return ReadinessReport(overall=overall, ready=overall == "ready", components=components,
                               checkedAt=self._now(), preflight=preflight)

    async def preflight(self, location: str | None) -> Preflight:
        # Read anew: a setup can have ended, or have stopped again, since the last answer.
        setup = (await self._setup_probe.get(refresh=True)).value
        # Reads the registry-free OS facts and runs `wsl.exe --version`: off the event loop.
        return await asyncio.to_thread(self._look, location, setup)

    def _look(self, location: str | None, setup: RuntimeSetupState | None) -> Preflight:
        failed = setup is not None and setup.status == "failed"
        return self._preflight.run(
            location, setup, self.runtime_setup.stopped(setup) if failed else (None, False),
            answered=setup is None or setup.distributionInstalled
            or self.runtime_setup.answered(setup))

    # explicit verification: the one place this module writes, and only after a pass
    async def verify_runtime(self) -> VerifyResult:
        setup = await self._setup_probe.get(refresh=True)
        if setup.value is None:
            raise VerifyRefused(f"The setup record could not be read: it {setup.problem}.")
        if setup.value.status in ACTIVE_STATUSES:
            raise VerifyRefused("Runtime setup is running; wait for it to finish, then verify.")
        if not setup.value.distributionInstalled:
            raise VerifyRefused("The managed distribution is not installed, so there is nothing "
                                "to verify. Set up the runtime first.")
        tools = await self._tools_probe.get(refresh=True)
        self._setup_probe.invalidate()
        now = self._now()
        if tools.value is None:
            return VerifyResult(
                passed=False, checkedAt=now, state=setup.value,
                message=f"The check did not finish: it {tools.problem}. Nothing was recorded.")
        result = tools.value
        last_answers = self._last_answers()
        missing, silent = tool_gaps(result, setup.value, last_answers)
        evidence = tool_evidence(result, last_answers)
        if missing or silent:
            return VerifyResult(
                passed=False, checkedAt=now, state=setup.value, evidence=evidence,
                missing=[tool.name for tool in result.tools if not tool.available],
                message=f"{gaps_sentence(missing, silent)} Nothing was recorded; "
                        + ("choose Repair to re-run setup." if missing else
                           "check again when nothing else runs."))
        try:
            state = self.runtime_setup.record_verified(
                f"Verified {now:%Y-%m-%d %H:%M} UTC: all {len(result.tools)} tools answered.")
        except RuntimeSetupError as error:
            raise VerifyRefused(str(error)) from error
        failing = [check for check in result.checks if not check.ok]
        note = (" Protections for large builds are missing: Repair adds them."
                if failing else "")
        return VerifyResult(
            passed=True, checkedAt=now, state=state, evidence=evidence,
            message=f"All {len(result.tools)} tools answered; the result was recorded.{note}")


class ReadinessRouter(APIRouter):
    service: ReadinessService


def build_router(runtime: Any, runtime_setup: Any, toolchain: Any, projects: Any,
                 **options: Any) -> ReadinessRouter:
    """The readiness routes, as an APIRouter the daemon app includes::

        app.include_router(build_readiness_router(runtime, runtime_setup, toolchain, projects,
                                                  started_at=started_at))
    """
    router = ReadinessRouter()
    router.service = service = ReadinessService(runtime, runtime_setup, toolchain, projects,
                                                **options)

    @router.get("/api/v1/readiness", response_model=ReadinessReport)
    async def readiness(
        descriptorPath: str | None = Query(None, max_length=4096),
        appVersion: str | None = Query(None, max_length=64),
        appRevision: str | None = Query(None, max_length=64),
        refresh: bool = False,
        preflight: bool = False,
        location: str | None = Query(None, max_length=1024),
        byItself: bool = False,
    ) -> ReadinessReport:
        with repeated_question(byItself):
            return await service.report(
                app_version=appVersion, app_revision=appRevision, descriptor_path=descriptorPath,
                refresh=refresh, include_preflight=preflight, location=location)

    @router.get("/api/v1/readiness/preflight", response_model=Preflight)
    async def readiness_preflight(
        location: str | None = Query(None, max_length=1024),
    ) -> Preflight:
        return await service.preflight(location)

    @router.post("/api/v1/runtime/wsl/verify", response_model=VerifyResult)
    async def verify_runtime() -> VerifyResult:
        try:
            return await service.verify_runtime()
        except VerifyRefused as error:
            raise HTTPException(status_code=409, detail=str(error)) from error

    return router
