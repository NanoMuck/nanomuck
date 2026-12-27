"""The read-only checks (a version probe, the LibreLane catalogue) in both settings.

Without NANOMUCK_NIX_OFFLINE_READS=1, the default, Nix runs and is timed as in 0.5.0-beta.1.
With it they never download or build, and give up after a time limit. Nix is never started: the
commands are read from deterministic doubles."""

from __future__ import annotations

import asyncio
import json
import time
import types
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd import librelane_vars
from nanomuckd.design_suite import MANIFEST
from nanomuckd.librelane_vars import LibreLaneCatalogue
from nanomuckd.models import RuntimeStatus
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import base, linux, wsl
from nanomuckd.runtime.base import ProcessResult
from nanomuckd.runtime.linux import LinuxRuntime
from nanomuckd.runtime.suite import SuiteRuntime, suite_scope
from nanomuckd.runtime.wsl import WslRuntime

REPOSITORY = Path(__file__).resolve().parents[2]
OFFLINE = "nix develop --offline --max-jobs 0 --no-write-lock-file"
# The shell script 0.5.0-beta.1 ran Nix with, from "exec" on.
SHIPPED_CATALOGUE = (
    'exec nix develop --accept-flake-config --quiet "$SRC" --command python3 "$S" '
    '--output "$O" "$@"; else exec python3 "$S" --output "$O" "$@"; fi'
)
# The version questions 0.5.0-beta.1 asked the managed runtime.
SHIPPED_QUESTIONS = [
    ("librelane", ["--version"]), ("yosys", ["--version"]), ("openroad", ["--version"]),
    ("klayout", ["--version"]), ("magic", ["--version"]), ("verilator", ["--version"]),
    ("iverilog", ["-V"]), ("vvp", ["-V"]), ("sta", ["-version"]), ("netgen", ["-batch", "quit"]),
]


@pytest.fixture(autouse=True)
def as_shipped(monkeypatch) -> None:
    monkeypatch.delenv(base.NIX_OFFLINE_READS_VARIABLE, raising=False)


@pytest.fixture
def offline(monkeypatch) -> None:
    monkeypatch.setenv("NANOMUCK_NIX_OFFLINE_READS", "1")


# ------------------------------------------------------------------------------------ the opt-in


@pytest.mark.parametrize("value", [None, "", "0", "true", "yes", " 1", "11"])
def test_only_exactly_1_turns_the_offline_reads_on(monkeypatch, value) -> None:
    if value is not None:
        monkeypatch.setenv("NANOMUCK_NIX_OFFLINE_READS", value)
    assert not base.nix_offline_reads()
    assert base.read_only_probe(["librelane", "--version"]) == ["librelane", "--version"]


def test_a_version_probe_forbids_nix_downloads_and_builds_and_has_a_time_limit(offline) -> None:
    assert base.nix_offline_reads()
    command = base.read_only_probe(["librelane", "--version"])
    assert command[:2] == ["bash", "-c"] and command[-2:] == ["librelane", "--version"]
    script = command[2]
    for setting in ("substitute = false", "max-jobs = 0", "tarball-ttl = ", "connect-timeout = "):
        assert setting in script
    assert 'NIX_CONFIG="$(printf' in script and "${NIX_CONFIG:-}" in script
    assert f"exec timeout -k 5 {int(base.PROBE_TIME_LIMIT)} " in script
    assert "\n" not in script  # it crosses the Windows command line into wsl.exe


# ------------------------------------------------------------------------------- version probes


def managed_runtime(monkeypatch, asked: list) -> WslRuntime:
    """A managed runtime that records each probe and its time limit; wsl.exe is never started."""
    runtime = WslRuntime("not-installed")
    monkeypatch.setattr(runtime, "status",
                        lambda: RuntimeStatus(type="wsl", status="available", detail=""))

    async def capture(command, limit=None):
        asked.append((command, limit))
        return 0, "warning: ignoring a setting\nLibreLane v3.0.14"

    monkeypatch.setattr(runtime, "_capture", capture)
    return runtime


@pytest.mark.parametrize("tool, question", SHIPPED_QUESTIONS)
async def test_by_default_the_managed_runtime_probes_as_0_5_0_beta_1_did(monkeypatch, tool,
                                                                         question) -> None:
    asked: list = []
    runtime = managed_runtime(monkeypatch, asked)
    assert await runtime.tool_version(tool) == "LibreLane v3.0.14"
    assert asked == [([tool, *question], None)]  # no wrapper and no time limit


async def test_the_managed_runtime_probes_read_only(monkeypatch, offline) -> None:
    asked: list = []
    runtime = managed_runtime(monkeypatch, asked)
    assert await runtime.tool_version("librelane") == "LibreLane v3.0.14"
    command, limit = asked[0]
    assert command == base.read_only_probe(["librelane", "--version"])
    assert command[0] == "bash"
    assert limit and limit >= base.PROBE_TIME_LIMIT


@pytest.mark.parametrize("reads", ["", "1"], ids=["as-shipped", "offline-reads"])
async def test_a_caller_that_stops_waiting_ends_the_probe_only_with_the_offline_reads(
    monkeypatch, reads,
) -> None:
    """Callers such as the Design suite give up after seconds. 0.5.0-beta.1 left the probe running,
    so a first ``nix develop`` could finish and make the next check quick."""
    monkeypatch.setenv("NANOMUCK_NIX_OFFLINE_READS", reads)
    killed: list = []

    async def start(*command, **kwargs):
        async def communicate():
            await asyncio.sleep(10)

        return types.SimpleNamespace(pid=0, communicate=communicate, returncode=None,
                                     kill=lambda: killed.append(command))

    monkeypatch.setattr(wsl.asyncio, "create_subprocess_exec", start)  # wsl.exe is never started
    runtime = WslRuntime("not-installed")
    monkeypatch.setattr(runtime, "status",
                        lambda: RuntimeStatus(type="wsl", status="available", detail=""))
    with pytest.raises(TimeoutError):
        await asyncio.wait_for(runtime.tool_version("librelane"), 0.05)
    # The questions to Linux run on a loop of their own: that one ends the probe a moment later.
    limit = time.monotonic() + (5 if reads else 0.3)
    while not killed and time.monotonic() < limit:
        await asyncio.sleep(0.01)
    assert bool(killed) == bool(reads)


def native_runtime(monkeypatch, started: list, *, answer: bytes, returncode: int) -> LinuxRuntime:
    async def start(*command, **kwargs):
        started.append(list(command))

        async def communicate():
            return answer, b""

        return types.SimpleNamespace(pid=0, communicate=communicate, returncode=returncode)

    monkeypatch.setattr(linux.shutil, "which", lambda name: f"/usr/bin/{name}")
    monkeypatch.setattr(linux.asyncio, "create_subprocess_exec", start)
    return LinuxRuntime()


@pytest.mark.parametrize("tool, question", SHIPPED_QUESTIONS)
async def test_by_default_the_native_runtime_probes_as_0_5_0_beta_1_did(monkeypatch, tool,
                                                                        question) -> None:
    started: list = []
    runtime = native_runtime(monkeypatch, started, answer=b"  Tool 1.0\nmore\n", returncode=1)
    assert await runtime.tool_version(tool) == "Tool 1.0"  # the first line, whatever the exit code
    assert started == [[tool, *question]]
    silent = native_runtime(monkeypatch, started, answer=b"", returncode=0)
    assert await silent.tool_version(tool) is None


async def test_the_native_runtime_probes_read_only(monkeypatch, offline) -> None:
    started: list = []
    answer = b"warning: not a trusted user\nYosys 0.test\n"
    runtime = native_runtime(monkeypatch, started, answer=answer, returncode=0)
    assert await runtime.tool_version("yosys") == "Yosys 0.test"
    assert started == [base.read_only_probe(["yosys", "-V"])]
    failing = native_runtime(monkeypatch, started, answer=b"error: unable to start any build\n",
                             returncode=1)
    assert await failing.tool_version("yosys") is None


@pytest.mark.parametrize("reads", ["", "1"], ids=["as-shipped", "offline-reads"])
async def test_a_project_tool_suite_probes_in_both_settings(tmp_path: Path, monkeypatch,
                                                            reads) -> None:
    monkeypatch.setenv("NANOMUCK_NIX_OFFLINE_READS", reads)
    monkeypatch.setenv("NANOMUCK_SETTINGS_DIR", str(tmp_path / "settings"))
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Suite", "counter")
    manifest = Path(project.root) / MANIFEST
    manifest.parent.mkdir(parents=True, exist_ok=True)
    manifest.write_text(json.dumps({"tools": {"yosys": {}}}), encoding="utf-8")
    started = []

    class Delegate:
        def status(self):
            return RuntimeStatus(type="linux", status="available", detail="")

        async def spawn(self, command, cwd):
            started.append((command, Path(cwd).resolve()))

            async def read(limit):
                return b"Yosys 0.test\n"

            async def wait():
                return 0

            return types.SimpleNamespace(returncode=0, wait=wait,
                                         stdout=types.SimpleNamespace(read=read))

    with suite_scope(project):
        assert await SuiteRuntime(Delegate()).tool_version("yosys") == "Yosys 0.test"
    [(command, folder)] = started
    assert command == (base.read_only_probe(["yosys", "-V"]) if reads else ["yosys", "-V"])
    # Isolation does not depend on the setting: the probe never starts in the project.
    assert not folder.is_relative_to(Path(project.root).resolve())


# -------------------------------------------------------------------------------- the catalogue


class NixRuntime(base.Runtime):
    """A managed runtime whose LibreLane environment is missing, slow or present."""

    def __init__(self, *, version: str | None = "LibreLane 3.test", lines=(),
                 returncode: int = 1, hang: bool = False, delay: float = 0.0) -> None:
        self.version, self.lines, self.returncode, self.hang = version, lines, returncode, hang
        self.delay = delay
        self.commands: list[list[str]] = []
        self.stopped = False

    def status(self) -> RuntimeStatus:
        return RuntimeStatus(type="wsl", status="available", detail="test")

    async def tool_version(self, executable: str) -> str | None:
        return self.version

    async def run(self, command, cwd, on_output, cancel):
        self.commands.append(command)
        if self.hang:
            await cancel.wait()
            return ProcessResult(-1, cancelled=True)
        await asyncio.sleep(self.delay)
        self.stopped = cancel.is_set()
        for line in self.lines:
            await on_output(line)
        return ProcessResult(self.returncode)


async def test_by_default_the_catalogue_runs_nix_as_0_5_0_beta_1_did(tmp_path: Path,
                                                                     monkeypatch) -> None:
    monkeypatch.setattr(librelane_vars, "TIME_LIMIT", 0.0)  # no limit applies without the opt-in
    monkeypatch.setattr(librelane_vars, "CANCEL_MARGIN", 0.0)
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Shipped", "counter")
    runtime = NixRuntime(lines=["error: unable to download"], delay=0.05)
    catalogue = LibreLaneCatalogue(runtime, projects)
    assert await catalogue.get(project.root) is None
    [command] = runtime.commands
    assert command[:2] == ["bash", "-c"] and command[3] == "librelane-catalogue"
    assert command[4:6] == [librelane_vars.CATALOGUE_SCRIPT, librelane_vars.CATALOGUE_OUTPUT]
    script = command[2]
    assert script.endswith(SHIPPED_CATALOGUE)
    for restriction in ("--offline", "max-jobs", "timeout", librelane_vars.READY_MARKER):
        assert restriction not in script
    assert not runtime.stopped  # the service waits, as it did
    assert catalogue.last_error == (
        "Could not read the LibreLane catalogue: error: unable to download")

    own_exit = LibreLaneCatalogue(NixRuntime(returncode=124), projects)
    assert await own_exit.get(project.root) is None
    assert own_exit.last_error == "Could not read the LibreLane catalogue: exit code 124"

    missing = LibreLaneCatalogue(NixRuntime(version=None), projects)
    assert await missing.get(project.root) is None
    assert missing.last_error == librelane_vars.NOT_INSTALLED


async def test_the_catalogue_never_lets_nix_fetch_or_build(tmp_path: Path, offline) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Offline", "counter")
    runtime = NixRuntime(lines=["error: unable to start any build"])
    catalogue = LibreLaneCatalogue(runtime, projects)
    assert await catalogue.get(project.root) is None
    script = runtime.commands[0][2]
    assert f"{OFFLINE} --accept-flake-config" in script
    assert script.count("exec timeout -k 5 ") == 2  # with and without Nix
    assert catalogue.last_error.startswith(librelane_vars.NOT_INSTALLED)
    assert "unable to start any build" in catalogue.last_error

    missing = LibreLaneCatalogue(NixRuntime(version=None), projects)
    assert await missing.get(project.root) is None
    assert missing.last_error == librelane_vars.NOT_INSTALLED


async def test_a_failure_inside_the_environment_is_not_called_a_missing_install(
    tmp_path: Path, offline,
) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Broken", "counter")
    catalogue = LibreLaneCatalogue(
        NixRuntime(lines=[librelane_vars.READY_MARKER, "AttributeError: Flow"]), projects)
    assert await catalogue.get(project.root) is None
    assert catalogue.last_error.startswith("Could not read the LibreLane catalogue: ")
    assert "AttributeError" in catalogue.last_error
    assert librelane_vars.READY_MARKER not in catalogue.last_error


async def test_the_catalogue_read_has_a_time_limit(tmp_path: Path, monkeypatch, offline) -> None:
    monkeypatch.setattr(librelane_vars, "TIME_LIMIT", 0.05)
    monkeypatch.setattr(librelane_vars, "CANCEL_MARGIN", 0.0)
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Slow", "counter")
    catalogue = LibreLaneCatalogue(NixRuntime(hang=True), projects)
    assert await asyncio.wait_for(catalogue.get(project.root), 5) is None
    assert "did not finish" in catalogue.last_error


@pytest.mark.parametrize("reads", ["", "1"], ids=["as-shipped", "offline-reads"])
def test_the_catalogue_route_answers_409_with_the_setup_message(tmp_path: Path, monkeypatch,
                                                                reads) -> None:
    from nanomuckd import app as service

    monkeypatch.setenv("NANOMUCK_NIX_OFFLINE_READS", reads)
    project = service.projects.create(str(tmp_path), "Route", "counter")
    monkeypatch.setattr(service.librelane_catalogue, "runtime", NixRuntime(version=None))
    monkeypatch.setattr(service.librelane_catalogue, "_cache", {})
    answer = TestClient(service.app).get(
        "/api/v1/flows/librelane/catalogue",
        params={"descriptorPath": project.descriptorPath})
    assert answer.status_code == 409
    assert answer.json()["detail"] == librelane_vars.NOT_INSTALLED


def test_explicit_setup_can_download_and_keeps_what_it_downloaded() -> None:
    provision = (REPOSITORY / "runtime" / "windows" / "provision-eda.sh").read_text("utf-8")
    for restriction in ("--offline", "max-jobs 0", "max-jobs = 0", "substitute = false",
                        "NIX_CONFIG"):
        assert restriction not in provision
    assert "for environment in librelane cace; do" in provision
    assert "--profile /opt/siliconbench/gcroots/$environment" in provision
