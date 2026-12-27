"""The two setup scripts, run for real against stand-ins (first-run setup, INS-1 and INS-8).

runtime/windows/setup-wsl.ps1 runs under Windows PowerShell 5.1 with functions in place of
wsl.exe, Start-Process and the registry (fixtures/wsl/harness.ps1); runtime/windows/
provision-eda.sh runs under bash with stand-in commands and every absolute path moved into a
temporary folder. Nothing here reaches WSL, Nix, the network, the registry or an administrator
prompt, and nothing here proves what real WSL does: that needs one run on a real PC.
"""

from __future__ import annotations

import base64
import json
import os
import re
import shutil
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from nanomuckd.models import RuntimeSetupRequest, RuntimeStatus
from nanomuckd.runtime import WslSetupManager
from nanomuckd.runtime.base import background_process_kwargs

ROOT = Path(__file__).resolve().parents[2]
SETUP_SCRIPT = ROOT / "runtime" / "windows" / "setup-wsl.ps1"
PROVISION_SCRIPT = ROOT / "runtime" / "windows" / "provision-eda.sh"
FIXTURES = Path(__file__).resolve().parent / "fixtures" / "wsl"
POWERSHELL = shutil.which("powershell.exe") if os.name == "nt" else None
PYTHON = getattr(sys, "_base_executable", sys.executable)

needs_powershell = pytest.mark.skipif(
    POWERSHELL is None, reason="needs Windows PowerShell 5.1 (powershell.exe)")

def powershell(arguments: list[str], **options: Any) -> subprocess.CompletedProcess[bytes]:
    """Started as the service starts it: a hidden console and no window."""
    return subprocess.run(
        [str(POWERSHELL), "-NoProfile", "-ExecutionPolicy", "Bypass", *arguments], check=False,
        capture_output=True, stdin=subprocess.DEVNULL, timeout=120,
        **background_process_kwargs(), **options)


class SetupCase:
    """One run (or several) of setup-wsl.ps1 on a PC described by a scenario."""

    def __init__(self, folder: Path, account: str = "ada") -> None:
        self.folder = folder / "case"
        self.folder.mkdir()
        profile = folder / account
        self.state_path = profile / "NanoMuck" / "runtime-setup.json"
        self.provision = profile / "Temp" / "provision-eda.sh"
        self.provision.parent.mkdir(parents=True)
        self.provision.write_text("# stand-in\n", encoding="utf-8")
        self.location = profile / "NanoMuck-Linux"
        self.script = SETUP_SCRIPT
        self.scenario(available=True, distributions=[], virtualization=True)
        self.output = ""

    def scenario(self, **changes: Any) -> None:
        path = self.folder / "scenario.json"
        before = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
        path.write_text(json.dumps({**before, **changes}), encoding="utf-8")

    def arguments(self, plan: dict[str, Any], extra: list[str]) -> list[str]:
        encoded = base64.b64encode(json.dumps(plan).encode()).decode("ascii")
        return ["-File", str(FIXTURES / "harness.ps1"), "-Case", str(self.folder),
                "-Script", str(self.script), "-Python", PYTHON, "-PlanBase64", encoded, *extra]

    def environment(self) -> dict[str, str]:
        """Only PowerShell's own folder is on the PATH: never System32, WindowsApps or
        C:\\Program Files\\WSL, which hold a wsl.exe. A stand-in that is missing is then an
        unknown command, never the real program. (A stub program called wsl.exe is not used: an
        antivirus program removes it, as it should.)"""
        return {**os.environ, "PATH": str(Path(str(POWERSHELL)).parent)}

    def check(self, **environment: str) -> subprocess.CompletedProcess[bytes]:
        return powershell(self.arguments({}, ["-CheckOnly"]),
                          env={**self.environment(), **environment})

    def run(self, *extra: str, **plan: Any) -> dict[str, Any]:
        """The setup record after one run."""
        request = {
            "installLocation": str(self.location), "distribution": "Ubuntu-24.04",
            "distributionName": "NanoMuck", "installToolchain": True, "installSky130": True,
            "statePath": str(self.state_path), "provisionScript": str(self.provision),
            "commands": [], "restartedSinceRequest": False, **plan}
        result = powershell(self.arguments(request, list(extra)), env=self.environment())
        self.output = (result.stdout + result.stderr).decode(errors="replace")
        assert "not isolated" not in self.output, self.output
        assert self.state_path.is_file(), self.output
        record = json.loads(self.state_path.read_text(encoding="utf-8-sig"))
        assert record["status"] in {"failed", "ready", "reboot_required"}, (record, self.output)
        assert (result.returncode != 0) is (record["status"] == "failed"), self.output
        return record

    def calls(self) -> list[str]:
        path = self.folder / "calls.txt"
        return path.read_text(encoding="utf-8-sig").splitlines() if path.exists() else []


@pytest.fixture
def setup_case(tmp_path: Path) -> SetupCase:
    case = SetupCase(tmp_path)
    checked = case.check()                         # first of all: the real wsl.exe is out of reach
    assert checked.returncode == 0 and checked.stdout.strip() == b"isolated", checked.stdout
    return case


def is_administrator() -> bool:
    if os.name != "nt":
        return False
    import ctypes

    return bool(ctypes.windll.shell32.IsUserAnAdmin())


needs_ordinary_account = pytest.mark.skipif(
    is_administrator(), reason="these tests run as an administrator: nobody is asked to approve")

READY = "WSL2 and the open-source EDA toolchain are ready."


@needs_powershell
def test_the_real_wsl_program_cannot_be_reached_from_the_harness(
        tmp_path: Path) -> None:
    case = SetupCase(tmp_path)
    assert case.check().stdout.strip() == b"isolated"
    # With any program of that name on the PATH it refuses to start (a text file is enough).
    (case.folder / "wsl.exe").write_text("not a program", encoding="utf-8")
    refused = case.check(PATH=f"{case.environment()['PATH']};{case.folder}")
    assert refused.returncode == 96 and b"not isolated" in refused.stdout
    assert case.calls() == [] and not case.state_path.exists()


@needs_powershell
def test_a_pc_with_wsl_gets_the_environment_and_the_tools(setup_case: SetupCase) -> None:
    record = setup_case.run()
    assert record["status"] == "ready" and record["detail"] == READY and record["error"] is None
    calls = "\n".join(setup_case.calls())
    assert "elevate" not in calls                             # WSL is there: nobody is asked
    assert "--install Ubuntu-24.04 --name NanoMuck --location" in calls
    assert "--sky130 --full" in calls and "siliconbench-toolchain-doctor" in calls
    assert (setup_case.location / "ext4.vhdx").is_file()
    assert "--set-default-version" not in calls            # other distributions stay as they are
    assert set(record) == {           # the record's fields are an interface
        "platform", "supported", "wslInstalled", "distributionInstalled", "distributionName",
        "installLocation", "status", "progress", "detail", "commands", "logs", "error",
        "updatedAt", "windowsRestarted"}


VIRTUALIZATION_OFF = (
    "Windows has restarted, but virtualization is turned off in this PC's firmware. Turn on Intel "
    "VT-x or AMD SVM, then choose Resume setup.")
NO_VIRTUALIZATION = (
    "Virtualization is turned off in this PC's firmware, and the Linux environment cannot start "
    "without it. Restart Windows into the firmware settings (BIOS or UEFI), turn on Intel VT-x or "
    "AMD SVM, then choose Resume setup.")
RESTART = (
    "Windows enabled WSL components. Restart Windows (choose Restart, not Shut down), reopen "
    "NanoMuck, and select Resume setup.")
ANOTHER_ACCOUNT = (
    "Windows approved setup with another account. The Linux environment would belong to that "
    "account. Ask an administrator to run \"wsl --install --no-distribution\" once in an "
    "administrator terminal and restart Windows. Then choose Resume setup here.")


@needs_powershell
@needs_ordinary_account
def test_a_fresh_pc_is_asked_once_and_set_up(setup_case: SetupCase) -> None:
    setup_case.scenario(available=False, elevation="approved")
    record = setup_case.run()
    assert record["status"] == "ready", record
    elevations = [call for call in setup_case.calls() if call.startswith("elevate")]
    assert len(elevations) == 1 and "-RequestedBySid S-1-" in elevations[0]
    assert "wsl --install --no-distribution --web-download" in setup_case.calls()


@needs_powershell
@needs_ordinary_account
def test_a_declined_administrator_prompt_changes_nothing(setup_case: SetupCase) -> None:
    setup_case.scenario(available=False, elevation="declined")
    record = setup_case.run()
    assert record["status"] == "failed"
    assert record["detail"] == "Administrator approval was declined or could not be requested."
    assert [call for call in setup_case.calls() if not call.startswith("elevate")] == [
        "wsl --status"]
    assert not setup_case.location.exists()


@needs_powershell
def test_approval_by_another_account_stops_before_anything_changes(setup_case: SetupCase) -> None:
    """The Linux environment would otherwise be installed for the administrator's account."""
    setup_case.scenario(available=False)
    record = setup_case.run("-RequestedBySid", "S-1-5-21-1-2-3-1001")
    assert record["status"] == "failed" and record["error"] == ANOTHER_ACCOUNT
    assert record["detail"] == ANOTHER_ACCOUNT
    assert setup_case.calls() == [] and not setup_case.location.exists()


@needs_powershell
@needs_ordinary_account
def test_the_approved_run_learns_which_account_asked(setup_case: SetupCase) -> None:
    """The same through the prompt: the first run hands over its own account."""
    setup_case.scenario(available=False, elevation="approved", askedByAnotherAccount=True)
    record = setup_case.run()
    assert record["error"] == ANOTHER_ACCOUNT
    assert not any("--install" in call for call in setup_case.calls())
    assert not setup_case.location.exists()


# From here on the runs are the approved one: -RequestedBySid is this account's own.

def own_account() -> str:
    found = subprocess.run(["whoami", "/user", "/fo", "csv", "/nh"], capture_output=True,
                           text=True, check=True, **background_process_kwargs()).stdout
    return found.strip().rsplit(",", 1)[-1].strip('"')


def approved(case: SetupCase, **plan: Any) -> dict[str, Any]:
    return case.run("-RequestedBySid", own_account(), **plan)


@needs_powershell
def test_windows_has_to_restart_after_wsl_was_enabled(setup_case: SetupCase) -> None:
    setup_case.scenario(available=False, wslInstall="restart")
    record = approved(setup_case)
    assert record["status"] == "reboot_required" and record["error"] is None
    assert record["detail"] == RESTART
    assert not any("Ubuntu" in call for call in setup_case.calls())
    # After the restart the same request goes through: nothing that finished is in the way.
    setup_case.scenario(available=True, servicingPending=False)
    assert approved(setup_case, restartedSinceRequest=True)["status"] == "ready"


@needs_powershell
@pytest.mark.parametrize("scenario", [
    dict(wslInstall="fails", servicingPending=True),              # nothing more to download now
    dict(wslInstall="works", servicingPending=True)], ids=["install-failed", "wsl-works"])
def test_windows_servicing_that_is_pending_means_a_restart(
        setup_case: SetupCase, scenario: dict[str, Any]) -> None:
    setup_case.scenario(available=False, **scenario)
    record = approved(setup_case)
    assert record["status"] == "reboot_required" and record["detail"] == RESTART


@needs_powershell
def test_a_failed_download_is_an_error_and_not_a_restart(setup_case: SetupCase) -> None:
    """File renames are pending on this PC, as on most: that used to end in 'restart Windows'."""
    setup_case.scenario(available=False, wslInstall="fails")
    record = approved(setup_case)
    assert record["status"] == "failed"
    assert record["error"] == "Installing Windows Subsystem for Linux failed with exit code 1"
    assert "The server name or address could not be resolved" in record["logs"]


@needs_powershell
@pytest.mark.parametrize("install", ["works-not", "fails"])
def test_resume_after_the_restart_names_virtualization_not_another_restart(
        setup_case: SetupCase, install: str) -> None:
    setup_case.scenario(available=False, wslInstall=install, virtualization=False)
    record = approved(setup_case, restartedSinceRequest=True)
    assert record["status"] == "failed" and record["error"] == VIRTUALIZATION_OFF


@needs_powershell
@pytest.mark.parametrize("says", [
    "Error code: Wsl/0x80070001", "Das Windows-Subsystem für Linux ist nicht verfügbar.",
    "仮想マシン プラットフォーム"])
def test_resume_after_the_restart_with_virtualization_on_says_what_wsl_says(
        setup_case: SetupCase, says: str) -> None:
    setup_case.scenario(available=False, wslInstall="restart", statusText=says)
    record = approved(setup_case, restartedSinceRequest=True)
    assert record["status"] == "failed"
    assert record["error"] == (
        f"Windows has restarted, but WSL still does not work. It says: {says.rstrip('.')}. "
        "Windows also says that another restart is pending: choose Restart, then Resume setup.")


@needs_powershell
def test_without_virtualization_nobody_is_sent_to_restart_first(setup_case: SetupCase) -> None:
    setup_case.scenario(available=False, wslInstall="works-not", virtualization=False)
    record = approved(setup_case)
    assert record["status"] == "failed" and record["error"] == NO_VIRTUALIZATION


# What 'wsl --status' says when WSL2 cannot start. It then still ends with code 0. These texts are
# written from documentation, not recorded on a PC: shortened from MessageEnableVirtualization in
# the translations that Microsoft publishes with the source of WSL (github.com/microsoft/WSL,
# localization/strings), so a space or a quote may differ. WslClient.cpp there has the exit code.
# NORMAL_GERMAN only stands for an answer without a complaint; its wording was not looked up.
NORMAL_GERMAN = "Standardversion: 2"
CANNOT_START = {
    "german": ("WSL2 kann nicht gestartet werden, da die Virtualisierung auf diesem Computer nicht "
               "aktiviert ist.",
               "Weitere Informationen finden Sie unter https://aka.ms/enablevirtualization"),
    "french": ("WSL2 ne peut pas démarrer, car la virtualisation n’est pas activée sur cet "
               "ordinateur.",
               "Pour plus d’informations, visitez https://aka.ms/enablevirtualization")}


@needs_powershell
@pytest.mark.parametrize("language", ["german", "french"])
@pytest.mark.parametrize("with_address", [True, False], ids=["address", "words-only"])
def test_virtualization_is_named_in_every_language_of_windows(
        setup_case: SetupCase, language: str, with_address: bool) -> None:
    """Also without the address: then only Windows itself says what is wrong."""
    says = "\r\n".join(CANNOT_START[language] if with_address else CANNOT_START[language][:1])
    setup_case.scenario(available=False, statusExit=0, statusText=says, wslInstall="works-not",
                        virtualization=False, vmPlatform=False)
    record = approved(setup_case)
    assert record["status"] == "failed" and record["error"] == NO_VIRTUALIZATION
    assert not any("Ubuntu" in call for call in setup_case.calls())


@needs_powershell
@pytest.mark.parametrize("language", ["german", "french"])
def test_a_missing_part_of_windows_is_installed_in_every_language(
        setup_case: SetupCase, language: str) -> None:
    """Virtualization is on in the firmware; the Virtual Machine Platform of Windows is missing."""
    setup_case.scenario(available=False, statusExit=0, statusText=CANNOT_START[language][0],
                        wslInstall="restart", hypervisor=False, firmware=True, vmPlatform=False)
    record = approved(setup_case)
    assert record["status"] == "reboot_required" and record["detail"] == RESTART
    assert "wsl --install --no-distribution --web-download" in setup_case.calls()
    assert not any("Ubuntu" in call for call in setup_case.calls())


@needs_powershell
@pytest.mark.parametrize("says", [
    "\r\n".join(CANNOT_START["german"]), "Fehlercode: Wsl/WSL_E_VM_MODE_INVALID_STATE",
    "HCS_E_SERVICE_NOT_AVAILABLE", "(0x80370102)"], ids=["address", "wsl", "hcs", "number"])
def test_a_code_in_the_answer_counts_also_when_the_command_ends_with_0(
        setup_case: SetupCase, says: str) -> None:
    setup_case.scenario(available=False, statusExit=0, statusText=says, vmPlatform=True)
    assert approved(setup_case)["status"] == "ready"
    assert "wsl --install --no-distribution --web-download" in setup_case.calls()


@needs_powershell
def test_a_wsl_that_answers_on_a_pc_without_virtualization_is_not_believed(
        setup_case: SetupCase) -> None:
    """Nobody is asked for approval and nothing is installed: the firmware comes first."""
    setup_case.scenario(available=True, normalText=NORMAL_GERMAN, virtualization=False)
    record = setup_case.run()
    assert record["status"] == "failed" and record["error"] == NO_VIRTUALIZATION
    assert setup_case.calls() == ["wsl --status"]
    assert setup_case.run(restartedSinceRequest=True)["error"] == VIRTUALIZATION_OFF


@needs_powershell
@pytest.mark.parametrize("scenario", [
    dict(hypervisor=True, firmware=False),       # what Windows says on a PC where WSL2 works
    dict(hypervisor=False, firmware=True),
    dict(hypervisor=None, firmware=False), dict(hypervisor=False, firmware=None),
    dict(cimFails=True), dict(vmPlatform="unreadable")],
    ids=["hypervisor-hides-firmware", "firmware-on", "no-hypervisor-value", "no-firmware-value",
         "cim-fails", "registry-closed"])
def test_a_value_that_is_hidden_or_cannot_be_read_stops_nobody(
        setup_case: SetupCase, scenario: dict[str, Any]) -> None:
    setup_case.scenario(available=True, normalText=NORMAL_GERMAN, **scenario)
    record = setup_case.run()
    assert record["status"] == "ready" and record["error"] is None
    assert not any("--no-distribution" in call for call in setup_case.calls())


@needs_powershell
def test_one_restart_is_asked_for_however_often_the_person_chooses_resume(
        setup_case: SetupCase, monkeypatch: pytest.MonkeyPatch) -> None:
    """The service and the script together: what the one records, the other plans with."""
    monkeypatch.setattr("nanomuckd.runtime.setup.WslRuntime.status", lambda _: RuntimeStatus(
        type="wsl", status="not_configured", detail=""))
    monkeypatch.setattr(WslSetupManager, "_wsl_installed", staticmethod(lambda: False))
    monkeypatch.setattr("nanomuckd.runtime.setup.virtualization_is_off", lambda: False)
    started = [datetime.now(UTC) - timedelta(days=1)]
    monkeypatch.setattr("nanomuckd.runtime.setup.windows_started_at", lambda: started[0])

    def resume() -> dict[str, Any]:
        service = WslSetupManager(setup_case.state_path.parent)            # opened again each time
        plan = service.plan(RuntimeSetupRequest(installLocation=str(setup_case.location)))
        return approved(setup_case, restartedSinceRequest=plan.windowsRestarted)

    setup_case.scenario(available=False, wslInstall="works-not", statusText="Error 1")
    assert resume()["status"] == "reboot_required"
    started[0] = datetime.now(UTC)                                                # the one restart
    for _ in range(2):
        record = resume()
        assert record["error"] == (
            "Windows has restarted, but WSL still does not work. It says: Error 1.")
    setup_case.scenario(available=True)
    record = resume()
    assert record["status"] == "ready" and record["windowsRestarted"] is False


@needs_powershell
def test_a_wsl_that_never_answers_is_given_up_on_and_installed(setup_case: SetupCase) -> None:
    setup_case.scenario(available=False, statusHangs=True, wslInstall="works")
    record = approved(setup_case)
    calls = setup_case.calls()
    assert calls[:3] == ["wsl --status", "waited 90000", "stopped the wsl program"]
    assert "wsl --install --no-distribution --web-download" in calls
    assert record["status"] == "reboot_required"


@needs_powershell
@pytest.mark.parametrize("knows_location", [True, False])
def test_a_failed_update_matters_only_when_this_wsl_is_too_old(
        setup_case: SetupCase, knows_location: bool) -> None:
    setup_case.scenario(updateExit=1, knowsLocation=knows_location)
    record = setup_case.run()
    assert ("Warning: Updating WSL failed with exit code 1. Setup goes on with the WSL that is "
            "installed.") in record["logs"]
    if knows_location:
        assert record["status"] == "ready"
    else:
        assert record["error"] == (
            "This WSL is too old. Run wsl --update in a terminal, then choose Resume setup.")
        assert not any("Ubuntu" in call for call in setup_case.calls())


@needs_powershell
def test_an_environment_that_exists_is_kept_and_repaired(setup_case: SetupCase) -> None:
    """Repair, also when an old WSL cannot be updated and when nobody recorded the folder."""
    setup_case.location.mkdir()
    (setup_case.location / "ext4.vhdx").write_bytes(b"disk")
    setup_case.scenario(distributions=["Ubuntu", "NanoMuck"], updateExit=1,
                        knowsLocation=False)
    assert setup_case.run()["status"] == "ready"
    assert setup_case.run(installLocation=None)["status"] == "ready"
    assert not any("--location" in call for call in setup_case.calls())


@needs_powershell
def test_the_environment_of_the_earlier_name_is_used_and_no_second_one_is_downloaded(
        setup_case: SetupCase) -> None:
    """The plan was made while WSL had not answered yet, so it names the new environment."""
    setup_case.scenario(distributions=["Ubuntu", "SiliconBench"])
    record = setup_case.run()
    assert record["status"] == "ready" and record["distributionName"] == "SiliconBench", record
    assert not record["installLocation"]          # the folder of the plan was for a new one
    calls = setup_case.calls()
    assert not any("--install Ubuntu" in call or "--location" in call for call in calls), calls
    assert not any("--distribution NanoMuck" in call for call in calls), calls
    setup_case.scenario(distributions=["SiliconBench", "Wafersmith"])
    assert setup_case.run()["distributionName"] == "Wafersmith"
    # With both, and with a name that somebody chose, the plan is followed.
    setup_case.scenario(distributions=["NanoMuck", "SiliconBench"])
    assert setup_case.run()["distributionName"] == "NanoMuck"
    setup_case.scenario(distributions=["Mine", "SiliconBench"])
    assert setup_case.run(distributionName="Mine")["distributionName"] == "Mine"


@needs_powershell
@pytest.mark.parametrize(("scenario", "status", "error"), [
    (dict(wslInstall="works"), "ready", None),
    (dict(wslInstall="works-not", virtualization=False), "failed", NO_VIRTUALIZATION),
    (dict(statusHangs=True), "reboot_required", None)], ids=["repaired", "firmware", "hangs"])
def test_an_environment_behind_a_wsl_that_does_not_work_is_not_called_missing(
        setup_case: SetupCase, scenario: dict[str, Any], status: str, error: str | None) -> None:
    """A firmware update can turn virtualization off: the Linux disk is still in its folder."""
    setup_case.location.mkdir()
    (setup_case.location / "ext4.vhdx").write_bytes(b"disk")
    setup_case.scenario(available=False, distributions=["NanoMuck"], **scenario)
    record = approved(setup_case)
    assert (record["status"], record["error"]) == (status, error)
    assert not any("--location" in call for call in setup_case.calls())


@needs_powershell
def test_a_record_that_is_being_read_is_written_a_moment_later(setup_case: SetupCase) -> None:
    setup_case.scenario(recordInUse=3)
    assert setup_case.run()["status"] == "ready"


@needs_powershell
def test_a_folder_with_other_content_is_named(setup_case: SetupCase) -> None:
    """Also what a distribution download that was cut short leaves behind."""
    setup_case.scenario(distributionInstall="stopped")
    first = setup_case.run()
    assert first["error"] == (
        "Downloading Ubuntu into the selected location failed with exit code 1")
    setup_case.scenario(distributionInstall="works")
    second = setup_case.run()
    assert second["status"] == "failed" and second["error"] == (
        f"The folder {setup_case.location} is not empty and the NanoMuck Linux environment is "
        "not installed there. Leave it as it is, choose a new folder, then choose Resume "
        "setup.")
    assert (setup_case.location / "ext4.vhdx").is_file()                  # nothing was deleted


@needs_powershell
@pytest.mark.parametrize("account", ["Jürgen", "O'Brien"])
def test_an_account_folder_with_a_letter_outside_ascii_or_a_quote(
        tmp_path: Path, account: str) -> None:
    case = SetupCase(tmp_path, account=account)
    case.scenario(provision=["[nanomuck] Installing base packages", "größer"])
    record = case.run()
    assert record["status"] == "ready", record
    assert any(f"/{account}/Temp/provision-eda.sh --sky130 --full" in call
               for call in case.calls())
    assert "größer" in record["logs"]


@needs_powershell
def test_a_failure_names_the_step_of_the_linux_script(setup_case: SetupCase) -> None:
    setup_case.scenario(provisionExit=6, provision=[
        "[nanomuck] Installing base packages", "Get:1 archive.ubuntu.com",
        "[nanomuck] Installing Nix with the FOSSi binary cache",
        "[nanomuck] Warning: the swap file could not be enabled",
        "curl: (6) Could not resolve host: artifacts.nixos.org"])
    record = setup_case.run()
    assert record["error"] == (
        "Installing Nix with the FOSSi binary cache failed with exit code 6")


@needs_powershell
def test_the_ready_text_says_what_is_there(setup_case: SetupCase) -> None:
    setup_case.scenario(doctor=["verilator    Verilator 5.020",
                                "[nanomuck] Warning: analog tools are missing"])
    assert setup_case.run()["detail"] == (
        "Digital design is ready. Xschem, ngspice and CACE could not be installed, so analog and "
        "mixed-signal projects will not run yet. Choose Repair / verify to try again.")
    record = setup_case.run(installToolchain=False, installSky130=False)
    assert record["status"] == "ready" and record["detail"] == (
        "The Linux environment is ready. The design tools were not installed; tick Digital + "
        "analog toolchain and choose Repair / verify to add them.")
    assert any("--no-sky130 --minimal" in call for call in setup_case.calls())


def test_the_windows_script_is_plain_ascii() -> None:
    """Windows PowerShell 5.1 reads a file without a byte order mark in the PC's code page."""
    assert SETUP_SCRIPT.read_bytes().isascii()


# ---------------------------------------------------------------------------------------------
# The Linux half: provision-eda.sh, run by bash in a folder that plays the Linux system.

STAND_INS = ("apt-get", "dpkg", "fallocate", "mkswap", "swapon", "id", "useradd", "install",
             "chmod", "chown", "systemctl", "curl", "git", "sudo", "nix", "verilator")
MOVED = r"(?:var|etc|nix|opt|usr/local|home|root|srv|lib|mnt|tmp|run|proc|sys)/"
TOOLS = ("verilator", "librelane", "yosys", "openroad", "klayout", "magic", "netgen", "xschem",
         "ngspice", "cace")


def find_bash() -> tuple[str, str] | None:
    """bash and git. On Windows only the bash of Git: C:\\Windows\\System32\\bash.exe is WSL."""
    git = shutil.which("git")
    if git is None:
        return None
    if os.name != "nt":
        bash = shutil.which("bash")
        return (bash, git) if bash else None
    for folder in Path(git).resolve().parents:
        if (folder / "usr" / "bin" / "bash.exe").is_file():
            return str(folder / "usr" / "bin" / "bash.exe"), git
    return None


BASH = find_bash()
needs_bash = pytest.mark.skipif(BASH is None, reason="needs git and its bash")


def unix(path: Path | str) -> str:
    text = Path(path).as_posix()
    return f"/{text[0].lower()}{text[2:]}" if text[1:2] == ":" else text


def last_lines(text: str) -> str:
    return "\n".join(text.splitlines()[-15:])


class LinuxCase:
    """A Linux system in a folder, with git repositories in place of github.com."""

    def __init__(self, folder: Path, script: Path = PROVISION_SCRIPT) -> None:
        assert BASH is not None
        self.root, self.state = folder / "root", folder / "state"
        self.stand_ins = folder / "bin"
        for path in (self.root / "etc" / "systemd" / "system", self.root / "etc" / "sudoers.d",
                     self.root / "usr" / "local" / "bin", self.state, self.stand_ins):
            path.mkdir(parents=True)
        (self.root / "etc" / "fstab").write_text("", encoding="utf-8")
        for name in STAND_INS:
            shutil.copyfile(FIXTURES / "stand_in.sh", self.stand_ins / name)
            (self.stand_ins / name).chmod(0o755)
        system = Path(BASH[0]).parent
        self.environment = {
            **{key: value for key, value in os.environ.items() if not key.startswith("GIT_")},
            "PATH": os.pathsep.join([str(self.stand_ins), str(self.root / "usr" / "local" / "bin"),
                                     str(system), str(Path(BASH[1]).parent)]),
            "HOME": str(folder), "ROOT": unix(self.root), "STATE": unix(self.state),
            "STAND_INS": unix(self.stand_ins), "REAL_GIT": unix(BASH[1]),
            # git may use local folders only: without the two repositories below it fails.
            "GIT_ALLOW_PROTOCOL": "file", "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_CONFIG_GLOBAL": "/dev/null" if os.name != "nt" else "NUL",
            "GIT_CONFIG_COUNT": "2",
            "GIT_CONFIG_KEY_0": f"url.file:///{(folder / 'far').as_posix().lstrip('/')}/.insteadOf",
            "GIT_CONFIG_VALUE_0": "https://github.com/",
            "GIT_CONFIG_KEY_1": "advice.detachedHead", "GIT_CONFIG_VALUE_1": "false"}
        self.far = folder / "far"
        self.librelane = self.repository("librelane/librelane.git", {
            "flake.nix": "{}", "librelane/pdk_hashes.yaml": "sky130: 0123abcd\n"}, "3.0.14")
        self.cace = self.repository("efabless/cace.git", {"flake.nix": "{}"})
        self.script = folder / "provision.sh"
        self.script.write_text(self.moved(script.read_text(encoding="utf-8")), encoding="utf-8",
                               newline="\n")

    def git(self, *words: str) -> str:
        assert BASH is not None
        who = ["-c", "user.name=ada", "-c", "user.email=ada@example.com"]
        return subprocess.run([BASH[1], *who, *words], env=self.environment, capture_output=True,
                              text=True, check=True, **background_process_kwargs()).stdout.strip()

    def repository(self, name: str, files: dict[str, str], tag: str | None = None) -> str:
        """The commit of a small repository where the script expects the one on github.com."""
        folder = self.far / name
        self.git("init", "--quiet", str(folder))
        self.git("-C", str(folder), "config", "uploadpack.allowAnySHA1InWant", "true")
        return self.commit(name, files, tag)

    def commit(self, name: str, files: dict[str, str], tag: str | None) -> str:
        folder = self.far / name
        for relative, text in files.items():
            (folder / relative).parent.mkdir(parents=True, exist_ok=True)
            (folder / relative).write_text(text, encoding="utf-8")
        self.git("-C", str(folder), "add", ".")
        self.git("-C", str(folder), "commit", "--quiet", "-m", "content")
        if tag:
            self.git("-C", str(folder), "tag", "--force", tag)
        return self.git("-C", str(folder), "rev-parse", "HEAD")

    def moved(self, text: str) -> str:
        """The script with every path of the system below the root folder and the two commits of
        the repositories above. It is a copy: the script that runs as root has no such switch."""
        root = unix(self.root)
        text = re.sub(rf"(?<![\w.}}/$-])/(?={MOVED})", f"{root}/", text)
        left = re.findall(rf"/{MOVED}\S*", text.replace(root, ""))
        assert len(left) == text.count(root), "a path of the real system is left"
        text = re.sub(r'^(librelane_commit)="\w+"', rf'\1="{self.librelane}"', text, flags=re.M)
        text = re.sub(r'^(cace_commit)="\w+"', rf'\1="{self.cace}"', text, flags=re.M)
        return text.replace("\n", "\nexport SCRIPT_PID=$$\n", 1)

    def bash(self, *words: str) -> subprocess.CompletedProcess[str]:
        assert BASH is not None
        return subprocess.run([BASH[0], *words], env=self.environment, check=False, text=True,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, encoding="utf-8",
                              stdin=subprocess.DEVNULL, timeout=180, cwd=self.root,
                              **background_process_kwargs())

    def check(self) -> None:
        """Every command that could change a system is the stand-in."""
        found = self.bash("-c", f"command -v {' '.join(STAND_INS)}")
        assert found.stdout.split() == [f"{unix(self.stand_ins)}/{name}" for name in STAND_INS]

    def run(self, *options: str) -> subprocess.CompletedProcess[str]:
        return self.bash(unix(self.script), *(options or ("--sky130", "--full")))

    def doctor(self) -> subprocess.CompletedProcess[str]:
        return self.bash(unix(self.root / "usr/local/bin/siliconbench-toolchain-doctor"))

    def cut_at(self, call: str) -> None:
        (self.state / "cut").write_text(call, encoding="utf-8")

    def calls(self) -> str:
        return (self.state / "calls").read_text(encoding="utf-8")


@pytest.fixture
def linux(tmp_path: Path) -> LinuxCase:
    case = LinuxCase(tmp_path)
    case.check()
    return case


@needs_bash
def test_the_linux_script_installs_everything(linux: LinuxCase) -> None:
    result = linux.run()
    assert result.returncode == 0, result.stdout
    assert "Warning" not in result.stdout
    assert result.stdout.splitlines()[-1] == "[nanomuck] Toolchain provisioning complete"
    # The two long downloads have the names of the tools that come with them.
    steps = [line for line in result.stdout.splitlines()
             if line.startswith("[nanomuck] Installing")]
    assert steps[-2:] == ["[nanomuck] Installing OpenROAD, KLayout, Magic and the other chip tools",
                          "[nanomuck] Installing Xschem, ngspice and CACE"]
    doctor = linux.doctor()
    assert doctor.returncode == 0, doctor.stdout
    assert [line.split()[0] for line in doctor.stdout.splitlines()[:-1]] == list(TOOLS)
    assert doctor.stdout.splitlines()[-1] == "[nanomuck] All tools answered"
    calls = linux.calls()
    assert calls.index("dpkg --configure -a") < calls.index("apt-get ")
    assert "apt-get -o DPkg::Lock::Timeout=600 -o Acquire::Retries=3 install -y" in calls
    # A second run changes nothing and needs no repository.
    shutil.rmtree(linux.far, onexc=lambda remove, path, _: (os.chmod(path, 0o700), remove(path)))
    again = linux.run()
    assert again.returncode == 0 and "Warning" not in again.stdout, again.stdout
    # A tool that does not answer is named, with the last lines it printed.
    (linux.state / "broken").write_text("openroad\nmagic\n", encoding="utf-8")
    doctor = linux.doctor()
    lines = doctor.stdout.splitlines()
    assert doctor.returncode == 1
    assert "openroad message 7" in lines and "openroad message 3" in lines
    assert "openroad message 2" not in lines
    assert lines[-1] == "[nanomuck] Checking openroad, magic"       # setup adds "failed with"


@needs_bash
def test_the_linux_environment_alone_needs_no_tools(linux: LinuxCase) -> None:
    result = linux.run("--no-sky130", "--minimal")
    assert result.returncode == 0, result.stdout
    assert not any(call.startswith(("curl", "git", "nix")) for call in linux.calls().splitlines())


@needs_bash
def test_setup_that_is_cut_off_at_one_step_after_the_other_still_finishes(
        linux: LinuxCase) -> None:
    """A run that reaches the next cut has recovered from the one before it."""
    for call in ("apt-get -o DPkg::Lock::Timeout=600 -o Acquire::Retries=3 install", "mkswap",
                 "git clone", "nix develop --command ciel", "remote add", "checkout --detach"):
        linux.cut_at(call)
        result = linux.run()
        assert result.returncode != 0, call
        assert not (linux.state / "cut").exists(), f"{call}: {last_lines(result.stdout)}"
    result = linux.run()
    assert result.returncode == 0 and "Warning" not in result.stdout, last_lines(result.stdout)
    assert linux.doctor().stdout.splitlines()[-1] == "[nanomuck] All tools answered"


@needs_bash
def test_an_older_librelane_is_replaced_also_after_a_cut(linux: LinuxCase) -> None:
    """The copy in the Linux environment is the one an older NanoMuck has put there."""
    copy = linux.root / "opt/siliconbench/sources/librelane"
    copy.parent.mkdir(parents=True)
    linux.git("clone", "--quiet", str(linux.far / "librelane/librelane.git"), str(copy))
    newer = linux.commit("librelane/librelane.git", {"flake.nix": "{ newer = 1; }"}, "3.0.14")
    script = linux.script.read_text(encoding="utf-8")
    linux.script.write_text(script.replace(linux.librelane, newer), encoding="utf-8", newline="\n")
    linux.cut_at(f"checkout --detach {newer}")
    assert linux.run("--no-sky130").returncode != 0
    assert (copy / ".git/index.lock").is_file() and (copy / "flake.nix").read_text() == "{}"
    result = linux.run("--no-sky130")
    assert result.returncode == 0, last_lines(result.stdout)
    assert (copy / "flake.nix").read_text() == "{ newer = 1; }"


@needs_bash
def test_a_swap_file_that_an_older_setup_left_half_made_is_made_again(linux: LinuxCase) -> None:
    swap = linux.root / "var/lib/siliconbench/swapfile"
    swap.parent.mkdir(parents=True)
    swap.write_text("half", encoding="utf-8")
    result = linux.run("--no-sky130", "--minimal")
    assert result.returncode == 0 and "Warning" not in result.stdout, result.stdout
    assert swap.read_text(encoding="utf-8").strip() == "swap"


@needs_bash
def test_a_background_update_of_ubuntu_is_waited_for(linux: LinuxCase) -> None:
    (linux.state / "locked").touch()             # dpkg cannot wait; apt-get can (Lock::Timeout)
    assert linux.run("--no-sky130", "--minimal").returncode == 0


@needs_bash
def test_a_swap_file_that_cannot_be_used_is_only_a_warning(linux: LinuxCase) -> None:
    (linux.state / "no-swap").touch()
    result = linux.run("--no-sky130", "--minimal")
    assert result.returncode == 0
    assert ("[nanomuck] Warning: the 8 GB swap file could not be turned on. Large designs may "
            "run out of memory.") in result.stdout
    assert not (linux.root / "var/lib/siliconbench/swapfile.new").exists()


@needs_bash
def test_digital_design_works_without_the_analog_tools(linux: LinuxCase) -> None:
    """The repository of CACE is gone: LibreLane and the SKY130 PDK are there all the same."""
    shutil.move(linux.far / "efabless", linux.far / "gone")
    result = linux.run()
    assert result.returncode == 0, result.stdout
    assert ("[nanomuck] Warning: Xschem, ngspice and CACE could not be installed"
            in result.stdout)
    assert result.stdout.count("Warning") == 1
    assert "Installing Xschem" not in result.stdout
    programs = {path.name for path in (linux.root / "usr/local/bin").iterdir()}
    assert {"librelane", "openroad", "magic"} <= programs
    assert not programs & {"xschem", "ngspice", "cace"}
    assert (linux.root / "opt/siliconbench/pdks/sky130A/libs.tech/openlane/config.tcl").is_file()
    doctor = linux.doctor()
    assert doctor.returncode == 0
    assert doctor.stdout.splitlines()[-1] == "[nanomuck] Warning: analog tools are missing"
    # Once the repository answers again, the same setup adds them.
    shutil.move(linux.far / "gone", linux.far / "efabless")
    assert linux.run().returncode == 0
    assert linux.doctor().stdout.splitlines()[-1] == "[nanomuck] All tools answered"


@needs_bash
def test_another_librelane_commit_stops_setup(linux: LinuxCase) -> None:
    """The tag of the release points to something else than what was checked."""
    found = linux.commit("librelane/librelane.git", {"flake.nix": "{ changed = 1; }"}, "3.0.14")
    result = linux.run()
    assert result.returncode == 1 and "nix develop" not in linux.calls()
    assert (f"[nanomuck] Checking LibreLane 3.0.14: expected commit {linux.librelane}, found "
            f"{found}") in result.stdout


@needs_bash
def test_another_verilator_is_named(linux: LinuxCase) -> None:
    (linux.state / "verilator").write_text("5.032", encoding="utf-8")
    result = linux.run("--no-sky130", "--minimal")
    assert result.returncode == 0
    assert ("[nanomuck] Warning: Verilator 5.032 was installed, this release was checked with "
            "5.020. If a project's lock file records another Verilator than yours, an RTL to GDS "
            "run that also simulates is refused; nothing else compares it.") in result.stdout
