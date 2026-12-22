"""The test session has a profile of its own (conftest.py): nothing of the person's is touched.

Every test that creates a project through the service writes a record beside the tool bindings, so a
session without its own folders would write into the settings of the installed NanoMuck.
"""

import importlib.util
import os
import socket
import subprocess
import sys
import tempfile
from pathlib import Path

import pytest
from nanomuckd.design_suite import binding_path

ROOT = Path(__file__).resolve().parents[2]


def test_the_settings_folder_is_inside_the_temporary_folder() -> None:
    temporary = Path(tempfile.gettempdir()).resolve()
    for name in ("NANOMUCK_SETTINGS_DIR", "LOCALAPPDATA"):
        assert Path(os.environ[name]).resolve().is_relative_to(temporary), name
    # Where the records about a project go: beside the private tool bindings.
    assert binding_path(ROOT).resolve().is_relative_to(temporary)


def test_the_callers_own_folders_are_never_used(tmp_path: Path) -> None:
    """On a developer's PC both variables already lead to the installed app's settings."""
    probe = ("import os, runpy; runpy.run_path(r'tests/daemon/conftest.py'); "
             "print(os.environ['NANOMUCK_SETTINGS_DIR']); print(os.environ['LOCALAPPDATA'])")
    own = {name: str(tmp_path / "the-persons-own" / name)
           for name in ("NANOMUCK_SETTINGS_DIR", "LOCALAPPDATA")}
    said = subprocess.run([sys.executable, "-c", probe], cwd=ROOT, check=True, text=True,
                          capture_output=True, env={**os.environ, **own}).stdout.splitlines()
    assert len(said) == 2
    assert not [path for path in said if "the-persons-own" in path]


@pytest.mark.parametrize("name", ["verify_rtl_to_gds", "verify_inference_lab"])
def test_a_verification_script_gives_the_service_it_starts_a_profile_in_its_work_folder(
        name: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Each creates a project, which the service records among its settings (project_trust.py)."""
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / f"{name}.py")
    script = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(script)
    started = []

    def not_started(command, **options):
        started.append((command, options["env"]))
        raise OSError("this test starts nothing")

    monkeypatch.setattr(script.subprocess, "Popen", not_started)
    with socket.socket() as free:
        free.bind(("127.0.0.1", 0))
        port = free.getsockname()[1]
    work = tmp_path / "a" / "work"
    monkeypatch.setattr(sys, "argv", [name, "--workdir", str(work), "--port", str(port),
                                      "--evidence", str(tmp_path / "evidence.json")])
    assert script.main() == 1
    [(command, env)] = started
    assert command[1:3] == ["-m", "nanomuckd"]
    assert Path(env["PYTHONPATH"]) == ROOT / "daemon"
    for variable in ("LOCALAPPDATA", "NANOMUCK_SETTINGS_DIR"):
        assert Path(env[variable]).is_relative_to(work.resolve()), variable
    assert Path(env["LOCALAPPDATA"]).is_dir()
