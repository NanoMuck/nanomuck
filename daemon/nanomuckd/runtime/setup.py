from __future__ import annotations

import asyncio
import base64
import ctypes
import json
import os
import platform
import re
import subprocess
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from nanomuckd.models import RuntimeSetupRequest, RuntimeSetupState
from nanomuckd.resource_files import shipped_file
from nanomuckd.runtime.base import background_process_kwargs
from nanomuckd.runtime.drives import (
    WSL_FOLDER_BYTES,
    DriveNeed,
    folder_use,
    free_words,
    linux_disk_needs,
    new_folder,
    setup_drives,
    used_folder,
)
from nanomuckd.runtime.stops import Reason, why_it_stopped
from nanomuckd.runtime.wsl import DISTRIBUTION, EARLIER_DISTRIBUTIONS, WslRuntime

# Setup states in which a run is (or claims to be) working, in the words of the steps on the screen.
STEP_WORDS = {
    "starting": "checking Windows", "installing_wsl": "turning on or updating WSL",
    "installing_distribution": "downloading Ubuntu",
    "installing_toolchain": "installing the chip tools", "verifying": "checking everything",
}
ACTIVE_STATUSES = frozenset(STEP_WORDS)
# An active record nobody has touched for this long, with no run of this daemon behind it, is a
# run that was cut short (the app, the daemon or the PC stopped), not one still working.
INTERRUPTED_AFTER = timedelta(minutes=30)
# What the script writes last: after one of these a run does nothing more.
FINAL_STATUSES = frozenset({"ready", "failed", "reboot_required"})
# setup-wsl.ps1 replaces the record by deleting and moving a file, so a read can meet a missing or
# half-written file. A few short retries separate that from a record that really is damaged.
RECORD_READ_ATTEMPTS = 3
RECORD_RETRY_SECONDS = 0.05
UNVERIFIED_DETAIL = (
    "The managed NanoMuck WSL2 distribution exists, but its tools have not been verified. "
    "Choose Verify to check them."
)
WINDOWS_RESTARTED = "Windows has restarted. Choose Resume setup to continue."
VIRTUALIZATION_OFF = (
    "Windows has restarted, but virtualization is turned off in this PC's firmware. Turn on Intel "
    "VT-x or AMD SVM, then choose Resume setup."
)
STEP_FAILED = re.compile(r"(failed with exit code|exited with code) -?\d+")


def windows_started_at() -> datetime | None:
    """When Windows last started. "Shut down" does not count while fast startup is on: Windows then
    sleeps and goes on, and WSL's new parts still wait for a restart."""
    try:
        ticks = ctypes.windll.kernel32.GetTickCount64  # type: ignore[attr-defined]
    except (AttributeError, OSError):
        return None
    ticks.restype = ctypes.c_ulonglong
    return datetime.now(UTC) - timedelta(milliseconds=ticks())


def this_pc() -> Any:
    from nanomuckd.readiness import SystemHost  # readiness imports this module

    return SystemHost()


def virtualization_is_off() -> bool:
    return this_pc().virtualization()[0] is False


def _utc(moment: datetime) -> datetime:
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)


class RuntimeSetupError(ValueError):
    pass


class WslSetupManager:
    def __init__(self, state_root: Path | None = None) -> None:
        default_root = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "NanoMuck"
        self.state_root = state_root or default_root
        self.state_path = self.state_root / "runtime-setup.json"
        self._task: asyncio.Task[None] | None = None
        self._started: RuntimeSetupState | None = None  # what start() wrote, for this run only
        self._virtualization: tuple[datetime, bool] | None = None

    @staticmethod
    def _resource(name: str) -> Path:
        return shipped_file(f"runtime/{name}", f"runtime/windows/{name}")

    def status(self) -> RuntimeSetupState:
        """What setup has recorded, never more than that.

        ``ready`` comes only from the record: a completed setup run, or ``record_verified`` after
        an explicit verification that passed. A distribution that merely exists is reported as
        ``not_started`` with ``distributionInstalled`` true and a detail saying its tools have not
        been verified (ONBOARD-001: it used to be reported ready). A record that says ready
        while the distribution is gone is not believed either. Whether the tools work right now
        is the readiness service's question (nanomuckd.readiness), answered by probing them.
        """
        supported = platform.system().lower() == "windows"
        runtime = WslRuntime()
        record, problem = self._read_record()
        own_run = self._is_running()
        if supported and self._works_now(record) and (
                own_run or record.get("distributionInstalled")):
            # Setup is working on WSL right now: say what it recorded and ask WSL nothing. The
            # first steps of a repair do not record the environment: only the service that started
            # them knows of it.
            before = self._started if own_run else None
            distribution_installed, wsl_installed = (
                bool(record.get(name) or (before and getattr(before, name)))
                for name in ("distributionInstalled", "wslInstalled"))
        else:
            answer = runtime.status().status if supported else "unsupported"
            if answer == "unknown":
                # Windows has not answered yet. "Not installed" would offer an installation over an
                # environment that is there, so what setup recorded stands until it answers.
                distribution_installed = (record.get("distributionInstalled") is True
                                          or record.get("status") == "ready")
                wsl_installed = distribution_installed or record.get("wslInstalled") is True
            else:
                distribution_installed = answer == "available"
                # WSL answered for the distribution, so WSL is installed (`--status` not needed).
                wsl_installed = distribution_installed or (supported and self._wsl_installed())
        try:
            state = self._compose(
                record, supported, runtime, wsl_installed, distribution_installed, problem)
        except ValueError:  # pydantic's ValidationError is one
            # Wrong types in a readable file: damaged, not partial. Use none of it.
            state = self._compose(
                {}, supported, runtime, wsl_installed, distribution_installed,
                problem or "has values of the wrong type and was ignored")
        return self._explained(self._after_a_restart(self._without_stale_activity(state)))

    def is_active(self) -> bool:
        """Whether setup is working now. Reads the record file only, so it is quick and leaves WSL
        alone."""
        return self._works_now(self._read_record()[0])

    def _works_now(self, record: dict[str, Any]) -> bool:
        status = record.get("status")
        if self._is_running():
            # After its last word the script needs a moment to end: setup is over all the same.
            return not (isinstance(status, str) and status in FINAL_STATUSES)
        if not isinstance(status, str) or status not in ACTIVE_STATUSES:
            return False
        try:
            return not self._interrupted(datetime.fromisoformat(str(record.get("updatedAt"))))
        except ValueError:
            return False

    def _read_record(self) -> tuple[dict[str, Any], str | None]:
        """The setup record and, when a file exists but cannot be used, what is wrong with it."""
        problem: str | None = None
        for attempt in range(RECORD_READ_ATTEMPTS):
            if attempt:
                time.sleep(RECORD_RETRY_SECONDS)
            try:
                text = self.state_path.read_text(encoding="utf-8-sig")
            except FileNotFoundError:
                temporary = (self.state_path.with_suffix(".tmp"),
                             self.state_path.with_name(self.state_path.name + ".tmp"))
                if not any(path.exists() for path in temporary):
                    return {}, None  # no setup has been recorded here
                problem = "was being replaced while it was read"
                continue
            except (OSError, UnicodeError):
                problem = "could not be read"
                continue
            try:
                parsed = json.loads(text)
            except json.JSONDecodeError:
                problem = "is not complete JSON (a write may have been in progress)"
                continue
            if not isinstance(parsed, dict):
                return {}, "does not have the expected shape"
            return parsed, None
        return {}, problem

    def _compose(
        self,
        record: dict[str, Any],
        supported: bool,
        runtime: WslRuntime,
        wsl_installed: bool,
        distribution_installed: bool,
        problem: str | None,
    ) -> RuntimeSetupState:
        raw = dict(record)
        if "status" in raw and not isinstance(raw["status"], str):
            raise ValueError("the recorded status is not text")
        recorded = raw.get("status")
        if distribution_installed and recorded in {None, "not_started"}:
            raw.update(
                status="not_started",
                progress=0,
                detail=UNVERIFIED_DETAIL
                + (f" The saved setup record {problem}." if problem else ""),
            )
        elif not distribution_installed and recorded == "ready":
            raw.update(
                status="not_started",
                progress=0,
                detail=(
                    "The NanoMuck WSL2 distribution that setup recorded as ready is no "
                    "longer installed. Choose Install runtime to set it up again."
                ),
            )
        raw.update(
            platform=platform.system().lower(),
            supported=supported,
            wslInstalled=wsl_installed,
            distributionInstalled=distribution_installed,
            distributionName=raw.get("distributionName", runtime.distribution),
            installLocation=raw.get("installLocation") or None,
            # Kept by the script after that restart, until WSL works.
            windowsRestarted=raw.get("windowsRestarted") is True,
            # Worked out anew every time, never taken from the record.
            cause=None,
            startedAt=self._started.startedAt if self._started and self._is_running() else None,
            detail=raw.get(
                "detail",
                (
                    "Choose where NanoMuck should store its WSL2 virtual disk."
                    if supported
                    else "Managed WSL setup is available only on Windows."
                ),
            ),
        )
        raw.setdefault("status", "not_started")
        raw.setdefault("progress", 0)
        raw.setdefault("commands", [])
        raw.setdefault("logs", [])
        raw.setdefault("updatedAt", datetime.now(UTC).isoformat())
        return RuntimeSetupState.model_validate(raw)

    def _is_running(self) -> bool:
        return self._task is not None and not self._task.done()

    @staticmethod
    def _before_this_start(updated: datetime) -> bool:
        started = windows_started_at()
        return started is not None and _utc(updated) < started

    def _interrupted(self, updated: datetime) -> bool:
        """No update for a long while, or the last one was before Windows started."""
        return (datetime.now(UTC) - _utc(updated) > INTERRUPTED_AFTER
                or self._before_this_start(updated))

    def _after_a_restart(self, state: RuntimeSetupState) -> RuntimeSetupState:
        """A record that asks for a restart, read before or after that restart."""
        if state.status != "reboot_required":
            return state
        if not self._before_this_start(state.updatedAt):
            hint = "Choose Restart, not Shut down."
            return state if "not Shut down" in state.detail else state.model_copy(
                update={"detail": f"{state.detail} {hint}"})
        if self._virtualization is None or self._virtualization[0] != state.updatedAt:
            self._virtualization = (state.updatedAt, virtualization_is_off())  # asked once
        return state.model_copy(update={
            "windowsRestarted": True,
            "detail": VIRTUALIZATION_OFF if self._virtualization[1] else WINDOWS_RESTARTED})

    def _explained(self, state: RuntimeSetupState) -> RuntimeSetupState:
        """A step that failed with nothing but an exit code gets what the log says about it."""
        reason = self._reason(state)
        return state.model_copy(update={"cause": reason.full}) if reason else state

    def _reason(self, state: RuntimeSetupState) -> Reason | None:
        if state.status != "failed" or not STEP_FAILED.search(state.error or ""):
            return None
        return why_it_stopped(state.logs, state.error or "", lambda: self.drives(state))

    def _without_stale_activity(self, state: RuntimeSetupState) -> RuntimeSetupState:
        """An active record that no run stands behind any more was interrupted."""
        if state.status not in ACTIVE_STATUSES or self._is_running():
            return state
        updated = _utc(state.updatedAt)
        if not self._interrupted(updated):
            return state
        return state.model_copy(update={
            "status": "failed",
            "error": "Setup stopped before it finished (the app, the service or the PC stopped).",
            "detail": (
                f"Setup was interrupted while it was {STEP_WORDS[state.status]} "
                f"(last update {updated.strftime('%Y-%m-%d %H:%M')} UTC). Choose Resume setup to "
                "go on. What is already installed stays."
            ),
        })

    def record_verified(self, detail: str) -> RuntimeSetupState:
        """Record that an explicit verification passed. With a completed setup run this is the only
        way the record becomes ``ready``. The caller has run the checks; this only writes."""
        current = self.status()
        if current.status in ACTIVE_STATUSES:
            raise RuntimeSetupError("Runtime setup is running; wait for it to finish")
        if not current.distributionInstalled:
            raise RuntimeSetupError(
                "The managed distribution is not installed, so there is nothing to verify")
        verified = current.model_copy(update={
            "status": "ready", "progress": 1.0, "detail": detail, "error": None,
            "wslInstalled": True, "windowsRestarted": False, "updatedAt": datetime.now(UTC),
        })
        self._write_state(verified)
        return verified

    @staticmethod
    def _wsl_installed() -> bool:
        try:
            result = subprocess.run(
                ["wsl.exe", "--status"],
                check=False, stdin=subprocess.DEVNULL,
                capture_output=True,
                timeout=5,
                **background_process_kwargs(),
            )
        except (OSError, subprocess.TimeoutExpired):
            return False
        return result.returncode == 0

    @staticmethod
    def _for_the_environment_in_use(request: RuntimeSetupRequest) -> RuntimeSetupRequest:
        """Repair works on the environment this PC has, also when it was set up before the program
        was renamed. Without this, Repair would install a second one beside it."""
        in_use = WslRuntime().distribution
        if request.distributionName == DISTRIBUTION and in_use in EARLIER_DISTRIBUTIONS:
            return request.model_copy(update={"distributionName": in_use})
        return request

    def plan(self, request: RuntimeSetupRequest) -> RuntimeSetupState:
        if platform.system().lower() != "windows":
            raise RuntimeSetupError("Managed WSL setup can only run on Windows")
        request = self._for_the_environment_in_use(request)
        current = self.status()
        # The Linux disk stays where it is: a folder in the request is for a new one only.
        chosen = (current.installLocation if current.distributionInstalled else
                  self._checked_folder(request.installLocation, current.installLocation,
                                       self.answered(current)))
        commands = [
            ["wsl.exe", "--install", "--no-distribution", "--web-download"],
            ["wsl.exe", "--update", "--web-download"],
        ]
        if not current.distributionInstalled:
            commands.append([
                "wsl.exe",
                "--install",
                request.distribution,
                "--name",
                request.distributionName,
                "--location",
                str(chosen),
                "--version",
                "2",
                "--web-download",
                "--no-launch",
            ])
        commands.append(
            [
                "wsl.exe",
                "--distribution",
                request.distributionName,
                "--user",
                "root",
                "--exec",
                "bash",
                "provision-eda.sh",
                "--sky130" if request.installSky130 else "--no-sky130",
                "--full" if request.installToolchain else "--minimal",
            ]
        )
        return RuntimeSetupState(
            platform="windows",
            supported=True,
            wslInstalled=current.wslInstalled,
            distributionInstalled=current.distributionInstalled,
            distributionName=request.distributionName,
            installLocation=chosen,
            status="not_started",
            detail=(
                "Ready to install. Windows may request administrator approval and a reboot. "
                "The operation is resumable."
            ),
            commands=commands,
            windowsRestarted=current.windowsRestarted,
        )

    @staticmethod
    def answered(state: RuntimeSetupState) -> bool:
        """Whether WSL has said that NanoMuck's environment is not there. ``state`` is older than
        this question: one that WSL lists by now is nobody else's. The start and the check of the
        PC (readiness.py) both ask here, so they never judge the same folder differently."""
        return state.wslInstalled and WslRuntime().status().status == "not_configured"

    @staticmethod
    def _checked_folder(asked: str, recorded: str | None, answered: bool) -> str:
        location = Path(asked).expanduser()
        if not location.is_absolute():
            raise RuntimeSetupError("Choose an absolute Windows folder for the WSL distribution")
        resolved = location.resolve(strict=False)
        if resolved == Path(resolved.anchor):
            raise RuntimeSetupError("The root of a drive cannot be used as the install location")
        if resolved.exists() and not resolved.is_dir():
            raise RuntimeSetupError("The selected install location is not a directory")
        host, folder = this_pc(), str(resolved)
        use = folder_use(host, folder, may_be_ours=not answered and bool(
            recorded and Path(recorded) == resolved))
        if use != "free":
            raise RuntimeSetupError(" ".join(used_folder(folder, use, new_folder(host, folder))))
        return folder

    async def start(self, request: RuntimeSetupRequest) -> RuntimeSetupState:
        if self._task and not self._task.done():
            raise RuntimeSetupError("Runtime setup is already running")
        request = self._for_the_environment_in_use(request)
        planned = self.plan(request)
        self.state_root.mkdir(parents=True, exist_ok=True)
        provision_script = self._resource("provision-eda.sh")
        setup_script = self._resource("setup-wsl.ps1")
        if not setup_script.is_file() or not provision_script.is_file():
            raise RuntimeSetupError("Runtime setup resources are missing")
        payload = request.model_dump(mode="json") | {
            "installLocation": planned.installLocation,
            "statePath": str(self.state_path),
            "provisionScript": str(provision_script.resolve()),
            "commands": planned.commands,
            # After that restart setup does not ask for another one (setup-wsl.ps1), however often
            # the person chooses Resume setup.
            "restartedSinceRequest": planned.windowsRestarted,
        }
        encoded = base64.b64encode(json.dumps(payload).encode()).decode("ascii")
        now = datetime.now(UTC)
        self._keep_last_stop()
        full = self._no_room_for_wsl(planned)
        if full:  # before Windows asks for approval: nothing has been changed yet
            # How much has to be free is said by the check of the PC, once and with one figure.
            stopped = planned.model_copy(update={
                "status": "failed", "updatedAt": now,
                "error": (f"Drive {full.letter} had {free_words(full.free or 0)} free, and WSL, "
                          "the part of Windows that runs Linux, alone needs more than that."),
                "detail": ("Setup did not start, and nothing was changed on this PC. When drive "
                           f"{full.letter} has enough room, choose Resume setup.")})
            self._write_state(stopped)
            return stopped
        starting = planned.model_copy(
            update={
                "startedAt": now,
                "status": "starting",
                "progress": 0.01,
                "detail": "Requesting administrator approval for WSL setup…",
                "updatedAt": now,
            }
        )
        self._write_state(starting)
        self._started = starting
        self._task = asyncio.create_task(self._run_setup(setup_script, encoded))
        return starting

    async def _run_setup(self, script: Path, encoded: str) -> None:
        try:
            process = await asyncio.create_subprocess_exec(
                "powershell.exe",
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                str(script),
                "-PlanBase64",
                encoded,
                stdin=asyncio.subprocess.DEVNULL,  # the wsl.exe calls of the script inherit it
                **background_process_kwargs(),
            )
            returncode = await process.wait()
            if returncode != 0 and self.is_active():  # it ended without a last word
                state = self.status()
                state.status = "failed"
                state.error = f"Setup process exited with code {returncode}"
                state.detail = state.error
                state.updatedAt = datetime.now(UTC)
                self._write_state(state)
        except OSError as error:
            state = self.status()
            state.status = "failed"
            state.error = str(error)
            state.detail = f"Could not start runtime setup: {error}"
            state.updatedAt = datetime.now(UTC)
            self._write_state(state)

    def _write_state(self, state: RuntimeSetupState) -> None:
        self.state_root.mkdir(parents=True, exist_ok=True)
        temporary = self.state_path.with_suffix(".tmp")
        temporary.write_text(state.model_dump_json(indent=2) + "\n", encoding="utf-8")
        os.replace(temporary, self.state_path)

    @staticmethod
    def drives(state: RuntimeSetupState) -> list[DriveNeed]:
        """The drives that setup writes to, with the room they have now."""
        from nanomuckd.readiness import MINIMUM_FREE_BYTES  # readiness imports this module

        host, folder = this_pc(), state.installLocation
        return setup_drives(host, folder, wsl=state.wslInstalled,
                            linux_bytes=linux_disk_needs(host, folder, MINIMUM_FREE_BYTES))

    def _no_room_for_wsl(self, planned: RuntimeSetupState) -> DriveNeed | None:
        """The drive of Windows, when it has less room than WSL alone takes: no installation can end
        well. "Install anyway" cannot pass this stop, so it is only for a PC that has no WSL. A
        repair, a PC with WSL, and one whose WSL does not answer are never stopped here."""
        if planned.wslInstalled or planned.distributionInstalled:
            return None
        drive = next((drive for drive in self.drives(planned) if drive.windows), None)
        if drive is None or drive.free is None or drive.free >= WSL_FOLDER_BYTES:
            return None
        return drive if this_pc().wsl()[0] is False else None

    # The run before this one: the script replaces the whole record, so what stopped it has a file
    # of its own. It tells a stop at the same place for the same reason from a new one.
    @property
    def _last_stop_path(self) -> Path:
        return self.state_root / "runtime-setup-last-stop.json"

    def _keep_last_stop(self) -> None:
        record, _ = self._read_record()
        error, logs = record.get("error"), record.get("logs")
        try:
            if record.get("status") == "failed" and isinstance(error, str) and error:
                lines = [line for line in logs or [] if isinstance(line, str)]
                self._last_stop_path.write_text(json.dumps(_stop_key(error, lines)), "utf-8")
            else:
                self._last_stop_path.unlink(missing_ok=True)
        except (OSError, TypeError):
            pass  # then the next stop reads like a first one

    def stopped(self, state: RuntimeSetupState) -> tuple[Reason | None, bool]:
        """Why this setup stopped, and whether the one before it stopped in the same way."""
        if state.status != "failed" or not state.error:
            return None, False
        try:
            before = json.loads(self._last_stop_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            before = None
        return self._reason(state), before == _stop_key(state.error, state.logs)


def _stop_key(error: str, logs: list[str]) -> list[str]:
    """The step, without the sizes in its words, and what the log says about it."""
    return [re.sub(r"[\d.]+ [KMG]B", "", error), why_it_stopped(logs).kind]
