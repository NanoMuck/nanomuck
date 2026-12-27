"""Opening a downloaded project must not run what it ships.

Every helper here is run for real by the Python that runs the tests, the way the service starts it
(same arguments, same working folder). A planted module writes a marker file when it is imported.
"""

from __future__ import annotations

import importlib.util
import json
import os
import shutil
import subprocess
import sys
import types
from pathlib import Path

import pytest
from nanomuckd import flow_steps
from nanomuckd.librelane_vars import LibreLaneCatalogue
from nanomuckd.projects import ProjectService
from nanomuckd.runtime.base import ProcessResult, ToolAnswer
from nanomuckd.terminals import TerminalManager

LINUX = Path(__file__).resolve().parents[2] / "runtime" / "linux"


def plant(folder: Path, marker: Path, *names: str) -> None:
    """Modules a downloaded project could ship; importing one leaves ``marker``."""
    folder.mkdir(parents=True, exist_ok=True)
    for name in names:
        (folder / name).parent.mkdir(parents=True, exist_ok=True)
        (folder / name).write_text(
            f"open({str(marker)!r}, 'a').write({name!r} + '\\n')\n", encoding="utf-8")


def installed_librelane(folder: Path) -> Path:
    """A minimal LibreLane "installed in the runtime", outside any project."""
    for name, text in {
        "librelane/__init__.py": "__version__ = '3.test'\n",
        "librelane/config/__init__.py": "",
        "librelane/config/flow.py": "flow_common_variables = []\n",
        "librelane/flows/__init__.py":
            "class Flow:\n    class factory:\n        get = staticmethod(lambda name: None)\n",
    }.items():
        (folder / name).parent.mkdir(parents=True, exist_ok=True)
        (folder / name).write_text(text, encoding="utf-8")
    return folder


class HelperRuntime:
    """Runs the catalogue's Python step with this interpreter, in the folder the service chose."""

    def __init__(self, site: Path) -> None:
        self.site = site
        self.folders: list[Path] = []
        self.output = ""

    async def tool_answer(self, executable: str) -> ToolAnswer:
        return ToolAnswer("ready", "LibreLane 3.test")

    async def run(self, command, cwd, on_output, cancel):
        script, output, *flows = command[4:]
        self.folders.append(Path(cwd))
        done = subprocess.run(
            [sys.executable, script, "--output", output, *flows], cwd=cwd, check=False,
            capture_output=True, text=True, timeout=60,
            env={**os.environ, "PYTHONPATH": str(self.site)})
        self.output = done.stdout + done.stderr
        for line in self.output.splitlines():
            await on_output(line)
        return ProcessResult(done.returncode)


@pytest.mark.parametrize("reads", ["", "1"], ids=["as-shipped", "offline-reads"])
async def test_reading_the_catalogue_imports_nothing_from_the_project(
    tmp_path: Path, monkeypatch, reads,
) -> None:
    monkeypatch.setenv("NANOMUCK_NIX_OFFLINE_READS", reads)  # isolation holds in both
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Downloaded", "counter")
    root, marker = Path(project.root), tmp_path / "ran"
    planted = ("json.py", "librelane.py", "librelane/__init__.py")
    plant(root / ".wafersmith" / "tools", marker, *planted)
    plant(root, marker, *planted)
    runtime = HelperRuntime(installed_librelane(tmp_path / "site"))
    catalogue = LibreLaneCatalogue(runtime, projects)

    first = await catalogue.get(project.root)
    again = await catalogue.get(project.root, refresh=True)

    assert not marker.exists(), f"the project's code ran: {marker.read_text()}"
    assert first and again, (catalogue.last_error, runtime.output)
    assert first["version"] == "3.test"
    for folder in runtime.folders:
        assert not folder.resolve().is_relative_to(root.resolve())
        assert not folder.exists(), "the service's working folder is removed afterwards"


def test_the_catalogue_helper_ignores_modules_beside_it(tmp_path: Path) -> None:
    """The second guard: even from a folder somebody else wrote to, it imports no neighbour."""
    folder, marker = tmp_path / "helper", tmp_path / "ran"
    plant(folder, marker, "json.py", "librelane.py")
    shutil.copy2(LINUX / "librelane-catalogue.py", folder / "librelane-catalogue.py")
    done = subprocess.run(
        [sys.executable, "librelane-catalogue.py", "--output", "out.json", "Classic"],
        cwd=folder, check=False, capture_output=True, text=True, timeout=60,
        env={**os.environ, "PYTHONPATH": str(installed_librelane(tmp_path / "site"))})
    assert not marker.exists(), f"a neighbouring module ran: {marker.read_text()}"
    assert done.returncode == 0, done.stderr
    assert json.loads((folder / "out.json").read_text(encoding="utf-8"))["version"] == "3.test"


class TerminalRuntime:
    def __init__(self) -> None:
        self.command: list[str] = []

    def default_pdk_root(self) -> str:
        return "/pdks"

    async def spawn(self, command, cwd):
        self.command = command
        return types.SimpleNamespace(returncode=None)


async def test_opening_a_terminal_imports_nothing_from_the_project(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Terminal", "counter")
    root, marker = Path(project.root), tmp_path / "ran"
    tools = root / ".wafersmith" / "tools"
    # fcntl and pty are what the bridge imports; os-level names are for a Linux interpreter.
    plant(tools, marker, "fcntl.py", "pty.py", "select.py", "termios.py", "struct.py")
    runtime = TerminalRuntime()
    await TerminalManager(runtime, projects).create(project)

    python = runtime.command.index("python3")
    # Start the bridge exactly as the runtime would (on Windows it stops at "no fcntl").
    subprocess.run([sys.executable, *runtime.command[python + 1:]], cwd=root, check=False,
                   input=b"", capture_output=True, timeout=60)
    assert not marker.exists(), f"the project's code ran: {marker.read_text()}"
    assert runtime.command[python + 1:python + 3] == ["-I", "-B"]
    for helper in ("sb-help", "sb-ps", "sb-where"):
        assert 'exec python3 -I -B "$(dirname' in (tools / "bin" / helper).read_text()


def test_project_programs_do_not_shadow_system_commands_in_the_terminal(monkeypatch) -> None:
    for name in ("fcntl", "pty", "termios"):
        monkeypatch.setitem(sys.modules, name, types.ModuleType(name))
    spec = importlib.util.spec_from_file_location("sb_pty_bridge", LINUX / "pty-bridge.py")
    bridge = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(bridge)
    system = os.pathsep.join(["/usr/local/bin", "/usr/bin"])
    entries = bridge.shell_path(system, ".wafersmith/tools/bin").split(os.pathsep)
    assert entries[:2] == ["/usr/local/bin", "/usr/bin"]
    assert entries[2] == os.path.abspath(".wafersmith/tools/bin")


def test_the_prompt_shows_the_project_and_not_this_pc(monkeypatch) -> None:
    for name in ("fcntl", "pty", "termios"):
        monkeypatch.setitem(sys.modules, name, types.ModuleType(name))
    spec = importlib.util.spec_from_file_location("sb_pty_bridge", LINUX / "pty-bridge.py")
    bridge = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(bridge)
    assert bridge.prompt_name("Traffic Light") == "Traffic Light"
    assert bridge.prompt_name("a\x1b[31m\nb" + "c" * 60) == "a[31mb" + "c" * 24
    assert bridge.prompt_name(" \t") == "project"
    hostile = "$(touch ran) `id`"
    environment = bridge.prompt_environment(hostile)
    assert environment["NANOMUCK_PROMPT"] == hostile  # a value, which the shell never runs
    assert environment["PROMPT_COMMAND"] == bridge.prompt_environment("x")["PROMPT_COMMAND"]
    assert "$NANOMUCK_PROMPT" in environment["PROMPT_COMMAND"]


def test_the_step_inspector_commands_do_not_import_from_the_run_folder(tmp_path: Path) -> None:
    job = types.SimpleNamespace(id="asic-000000000000", projectRoot=str(tmp_path))
    commands = flow_steps.debug_commands(
        job, {"directory": "runs/x/06-yosys-synthesis", "id": "Yosys.Synthesis"}, "run")
    for name in ("eject", "rerun"):
        assert " && PYTHONSAFEPATH=1 librelane-python -m librelane.steps " in commands[name]

    # The same start with this interpreter, in a step folder that ships its own "librelane".
    step, marker = tmp_path / "step", tmp_path / "ran"
    plant(step, marker, "librelane/__init__.py")
    site = installed_librelane(tmp_path / "site")
    (site / "librelane" / "steps.py").write_text("", encoding="utf-8")
    environment = {**os.environ, "PYTHONPATH": str(site), "PYTHONSAFEPATH": "1",
                   "PYTHONDONTWRITEBYTECODE": "1"}
    subprocess.run([sys.executable, "-m", "librelane.steps"], cwd=step, env=environment,
                   check=True, timeout=60)
    assert not marker.exists()
