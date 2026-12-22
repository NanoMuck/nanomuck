"""Views that start a tool on their own, with and without NANOMUCK_NIX_OFFLINE_READS=1.

The chip planner reads the core's ports with Yosys as it opens. By default Yosys runs as in
0.5.0-beta.1; with the offline reads it may not download or build anything and gives up after a time
limit, and the native runtime asks each tool its own version question. A project tool suite's probe
never starts in the project. No EDA tool or Nix is started here: the commands are read from
deterministic doubles.
"""

from __future__ import annotations

import asyncio
import json
import types
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd import app as service
from nanomuckd.chip import service as chip_service
from nanomuckd.chip.planner import ChipPlanError
from nanomuckd.chip.service import ChipService
from nanomuckd.design_suite import MANIFEST, binding_path
from nanomuckd.models import RuntimeStatus
from nanomuckd.project_trust import record_trust
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import base, linux
from nanomuckd.runtime.base import ProcessResult, Runtime, RuntimeUnavailable
from nanomuckd.runtime.linux import LinuxRuntime
from nanomuckd.runtime.suite import SuiteRuntime, suite_scope

FIXTURE = (Path(__file__).parent / "fixtures" / "sky130_ef_io_interface.lef").read_text("utf-8")
SCRIPT = ".wafersmith/chip/core-ports.ys"
YOSYS = ["yosys", "-q", "-s", SCRIPT]


@pytest.fixture(autouse=True)
def as_shipped(monkeypatch) -> None:
    monkeypatch.delenv(base.NIX_OFFLINE_READS_VARIABLE, raising=False)


@pytest.fixture
def offline(monkeypatch) -> None:
    monkeypatch.setenv("NANOMUCK_NIX_OFFLINE_READS", "1")


@pytest.fixture(params=["", "1"], ids=["as-shipped", "offline-reads"])
def either_setting(request, monkeypatch) -> bool:
    """Runs a test in both settings; True with the offline reads."""
    monkeypatch.setenv("NANOMUCK_NIX_OFFLINE_READS", request.param)
    return request.param == "1"


class ViewRuntime(Runtime):
    """Records every tool the service starts and answers like Yosys would."""

    def __init__(self, *, version: str | None = "Tool 3.test", returncode: int = 0,
                 lines=(), hang: bool = False, delay: float = 0.0) -> None:
        self.version, self.returncode, self.lines = version, returncode, lines
        self.hang, self.delay = hang, delay
        self.stopped = False
        self.commands: list[list[str]] = []
        self.asked: list[str] = []

    def status(self) -> RuntimeStatus:
        return RuntimeStatus(type="linux", status="available", detail="test double")

    async def tool_version(self, executable: str) -> str | None:
        self.asked.append(executable)
        return self.version

    async def read_text(self, path: str, limit: int = 65536) -> str | None:
        return FIXTURE if path.endswith("sky130_ef_io.lef") else None

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        self.commands.append(command)
        if self.hang:
            await cancel.wait()
            return ProcessResult(-1, cancelled=True)
        await asyncio.sleep(self.delay)
        self.stopped = cancel.is_set()
        for line in self.lines:
            await on_output(line)
        if self.returncode == 0:
            script = (Path(cwd) / command[-1]).read_text(encoding="utf-8")
            output = Path(cwd) / script.split("write_json ")[1].strip()
            output.write_text(json.dumps({"modules": {"counter": {"ports": {
                "clk": {"direction": "input", "bits": [2]}}}}}), encoding="utf-8")
        return ProcessResult(self.returncode)


# --------------------------------------------------------------------------------- chip planner


def chip_project(projects: ProjectService, tmp_path: Path):
    from test_chip_flow import CHIP

    project = projects.create(str(tmp_path), "Chip", "counter")
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["asic"].pop("dieArea")
    descriptor["chip"] = CHIP
    return projects.save_settings(project.descriptorPath, project.descriptor, descriptor)


def read_only_yosys() -> list[str]:
    return base.read_only_probe(YOSYS, chip_service.CORE_PORTS_TIME_LIMIT)


def open_the_planner(monkeypatch, tmp_path: Path, runtime: Runtime) -> None:
    """The two requests the chip planner makes as it opens: the ports, then the draft plan."""
    project = chip_project(service.projects, tmp_path)
    record_trust(project.root, "asked")
    monkeypatch.setattr(service.librelane.chip, "runtime", runtime)
    monkeypatch.setattr(service.librelane.chip, "_lef", {})
    client = TestClient(service.app)
    opened = client.get("/api/v1/chip/core-ports",
                        params={"descriptorPath": project.descriptorPath})
    assert opened.status_code == 200 and "clk" in opened.json()["ports"]
    draft = client.post("/api/v1/chip/plan", json={
        "descriptorPath": project.descriptorPath, "chip": project.descriptor["chip"]})
    assert draft.status_code == 200


def test_by_default_the_chip_planner_runs_yosys_as_0_5_0_beta_1_did(tmp_path: Path,
                                                                    monkeypatch) -> None:
    monkeypatch.setattr(chip_service, "CORE_PORTS_TIME_LIMIT", 0.0)  # no limit without the opt-in
    monkeypatch.setattr(chip_service, "CANCEL_MARGIN", 0.0)
    runtime = ViewRuntime(delay=0.05)
    open_the_planner(monkeypatch, tmp_path, runtime)
    assert runtime.commands == [YOSYS, YOSYS]  # no wrapper
    assert not runtime.stopped  # and the service waits for it
    assert runtime.asked == []


@pytest.mark.parametrize("returncode", [1, 124])
async def test_by_default_a_failed_planner_read_is_reported_as_in_0_5_0_beta_1(
    tmp_path: Path, returncode,
) -> None:
    projects = ProjectService()
    project = chip_project(projects, tmp_path)
    runtime = ViewRuntime(version=None, returncode=returncode, lines=["error: unable to fetch"])
    with pytest.raises(ChipPlanError, match="Yosys could not elaborate") as refused:
        await ChipService(runtime, projects).core_ports(project)
    assert "unable to fetch" in str(refused.value)
    assert runtime.asked == []  # no second tool start


def test_opening_the_chip_planner_never_downloads_builds_or_waits_for_ever(
    tmp_path: Path, monkeypatch, offline,
) -> None:
    runtime = ViewRuntime()
    open_the_planner(monkeypatch, tmp_path, runtime)
    assert runtime.commands == [read_only_yosys(), read_only_yosys()]
    assert runtime.commands[0][0] == "bash"
    script = runtime.commands[0][2]
    assert "max-jobs = 0" in script and "substitute = false" in script
    assert f"exec timeout -k 5 {int(chip_service.CORE_PORTS_TIME_LIMIT)} " in script
    assert runtime.asked == []  # a successful read needs no second tool start


async def test_a_build_job_reads_the_ports_without_the_view_restrictions(
    tmp_path: Path, either_setting,
) -> None:
    projects = ProjectService()
    project = chip_project(projects, tmp_path)
    runtime = ViewRuntime()
    await ChipService(runtime, projects).core_ports(project, read_only=False)
    assert runtime.commands == [YOSYS]


async def test_a_planner_read_gives_up_after_its_time_limit(tmp_path: Path, monkeypatch,
                                                             offline) -> None:
    monkeypatch.setattr(chip_service, "CORE_PORTS_TIME_LIMIT", 0.05)
    monkeypatch.setattr(chip_service, "CANCEL_MARGIN", 0.0)
    projects = ProjectService()
    project = chip_project(projects, tmp_path)
    with pytest.raises(ChipPlanError, match="did not finish"):
        await asyncio.wait_for(
            ChipService(ViewRuntime(hang=True), projects).core_ports(project), 5)
    # The Linux side stopping itself (timeout's exit code) reads the same way.
    with pytest.raises(ChipPlanError, match="did not finish"):
        await ChipService(ViewRuntime(returncode=124), projects).core_ports(project)


async def test_a_missing_yosys_environment_says_to_run_setup(tmp_path: Path,
                                                             offline) -> None:
    projects = ProjectService()
    project = chip_project(projects, tmp_path)
    runtime = ViewRuntime(version=None, returncode=1, lines=["error: unable to start any build"])
    with pytest.raises(ChipPlanError) as refused:
        await ChipService(runtime, projects).core_ports(project)
    assert str(refused.value).startswith(chip_service.NOT_INSTALLED)
    assert "unable to start any build" in str(refused.value)
    assert runtime.asked == ["yosys"]


@pytest.mark.parametrize("version, lines", [
    ("Yosys 0.test", ["error: something else"]),  # installed, so not a setup problem
    (None, ["ERROR: syntax error in counter.v"]),  # Yosys itself answered
])
async def test_a_design_error_is_not_called_a_missing_install(tmp_path: Path, version,
                                                              lines, offline) -> None:
    projects = ProjectService()
    project = chip_project(projects, tmp_path)
    runtime = ViewRuntime(version=version, returncode=1, lines=lines)
    with pytest.raises(ChipPlanError, match="Yosys could not elaborate"):
        await ChipService(runtime, projects).core_ports(project)


def test_a_runtime_that_is_not_set_up_is_said_so_not_a_server_error(
    tmp_path: Path, monkeypatch, either_setting,
) -> None:
    class Unconfigured(ViewRuntime):
        async def run(self, command, cwd, on_output, cancel):
            raise RuntimeUnavailable("The managed runtime is not installed.")

    project = chip_project(service.projects, tmp_path)
    record_trust(project.root, "asked")
    monkeypatch.setattr(service.librelane.chip, "runtime", Unconfigured())
    answer = TestClient(service.app, raise_server_exceptions=False).get(
        "/api/v1/chip/core-ports", params={"descriptorPath": project.descriptorPath})
    assert answer.status_code == 409
    assert answer.json()["detail"] == "The managed runtime is not installed."


async def test_a_project_tool_suite_keeps_its_yosys_in_a_read_only_view(
    tmp_path: Path, monkeypatch, either_setting,
) -> None:
    monkeypatch.setenv("NANOMUCK_SETTINGS_DIR", str(tmp_path / "settings"))
    projects = ProjectService()
    project = chip_project(projects, tmp_path)
    (Path(project.root) / MANIFEST).write_text(json.dumps({"tools": {"yosys": {}}}),
                                               encoding="utf-8")
    bound = binding_path(project.root)
    bound.parent.mkdir(parents=True, exist_ok=True)
    bound.write_text(json.dumps({"yosys": "/opt/mine/bin/yosys"}), encoding="utf-8")
    runtime = ViewRuntime()
    with suite_scope(project):
        await ChipService(SuiteRuntime(runtime), projects).core_ports(project)
    bound_yosys = ["/opt/mine/bin/yosys", *YOSYS[1:]]
    [command] = runtime.commands
    assert command == (base.read_only_probe(bound_yosys, chip_service.CORE_PORTS_TIME_LIMIT)
                       if either_setting else bound_yosys)


# ------------------------------------------------------------------------------- version probes


@pytest.mark.parametrize("tool, question", [
    ("klayout", ["-v"]), ("yosys", ["-V"]), ("openroad", ["-version"]), ("iverilog", ["-V"]),
    ("sta", ["-version"]), ("netgen", ["-batch", "quit"]), ("magic", ["--version"]),
    ("librelane", ["--version"]),
])
async def test_the_native_runtime_asks_each_tool_its_own_version_question(
    monkeypatch, tool, question, offline,
) -> None:
    # Without the managed runtime's wrappers a tool that rejects "--version" would read as missing.
    started = []

    async def start(*command, **kwargs):
        started.append(list(command))

        async def communicate():
            return b"Tool 1.0\n", b""

        return types.SimpleNamespace(communicate=communicate, returncode=0)

    monkeypatch.setattr(linux.shutil, "which", lambda name: f"/usr/bin/{name}")
    monkeypatch.setattr(linux.asyncio, "create_subprocess_exec", start)
    assert await LinuxRuntime().tool_version(tool) == "Tool 1.0"
    assert started == [base.read_only_probe([tool, *question])]


async def test_a_project_tool_suite_probe_does_not_start_in_the_project(
    tmp_path: Path, monkeypatch, either_setting,
) -> None:
    monkeypatch.setenv("NANOMUCK_SETTINGS_DIR", str(tmp_path / "settings"))
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Probe", "counter")
    root = Path(project.root).resolve()
    (root / MANIFEST).write_text(json.dumps({"tools": {"magic": {}}}), encoding="utf-8")
    folders: list[Path] = []

    class Delegate:
        def status(self):
            return RuntimeStatus(type="linux", status="available", detail="")

        async def spawn(self, command, cwd):
            folder = Path(cwd).resolve()
            assert folder.is_dir() and list(folder.iterdir()) == []
            folders.append(folder)

            async def read(limit):
                return b"8.3.test\n"

            async def wait():
                return 0

            return types.SimpleNamespace(returncode=0, wait=wait,
                                         stdout=types.SimpleNamespace(read=read))

    with suite_scope(project):
        assert await SuiteRuntime(Delegate()).tool_version("magic") == "8.3.test"
    assert len(folders) == 1 and not folders[0].is_relative_to(root)
    assert not folders[0].exists()  # the service removes its folder again
