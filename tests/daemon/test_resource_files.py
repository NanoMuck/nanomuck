"""Files that ship with the service (resource_files.py). In the installed one-file service the
folder above the program is %TEMP%: nothing in there may be read as a schema or a template, or be
run as a setup script."""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

import pytest
from nanomuckd import resource_files
from nanomuckd.projects.service import ProjectService
from nanomuckd.projects.templates import RELEASE
from nanomuckd.runtime import WslSetupManager
from nanomuckd.toolchains import manifest

ROOT = Path(__file__).resolve().parents[2]
DAEMON = ROOT / "daemon" / "nanomuckd"
BUILD = (ROOT / "scripts" / "build-windows.ps1").read_text(encoding="utf-8")


def plant(path: Path, text: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


@pytest.fixture
def unpacked(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The folders of the installed service: tmp_path is %TEMP%, the program is unpacked into
    _MEI1234. Each file exists twice, the service's own and one somebody planted in %TEMP%."""
    package = tmp_path / "_MEI1234" / "nanomuckd"
    for name in ("setup-wsl.ps1", "provision-eda.sh"):
        plant(tmp_path / "runtime" / "windows" / name, "planted")
        plant(package / "resources" / "runtime" / name, "own")
    for name in ("project.schema.json", manifest.MANIFEST_SCHEMA):
        plant(tmp_path / "schemas" / name, '{"title": "planted"}')
        plant(package / "resources" / name, '{"title": "own"}')
    plant(tmp_path / "examples" / "counter" / "counter.sbproj", "planted")
    plant(package / "resources" / "counter" / "counter.sbproj", "own")
    plant(tmp_path / "runtime" / "toolchains" / "planted.json", "{}")
    monkeypatch.setattr(resource_files, "PACKAGE", package)
    monkeypatch.setattr(manifest, "repo_root", lambda: tmp_path)
    monkeypatch.setattr(manifest, "resource_dir", lambda: package / "resources")
    return package


def test_the_installed_service_ignores_files_planted_above_it(
        unpacked: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    assert WslSetupManager._resource("setup-wsl.ps1").read_text() == "own"
    assert WslSetupManager._resource("provision-eda.sh").read_text() == "own"
    assert ProjectService().settings_schema() == {"title": "own"}
    assert resource_files.shipped_file("counter", "examples/counter") == (
        unpacked / "resources" / "counter")
    assert json.loads(manifest.schema_path(manifest.MANIFEST_SCHEMA).read_text()) == {
        "title": "own"}


def test_the_installed_service_ignores_them_even_when_its_own_copy_is_missing(
        unpacked: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    (unpacked / "resources" / "runtime" / "setup-wsl.ps1").unlink()
    (unpacked / "resources" / manifest.MANIFEST_SCHEMA).unlink()
    assert not WslSetupManager._resource("setup-wsl.ps1").exists()      # setup then refuses to run
    assert not manifest.schema_path(manifest.MANIFEST_SCHEMA).exists()
    assert manifest.manifest_directories() == []


def test_a_source_checkout_still_reads_the_repositorys_files(unpacked: Path) -> None:
    assert not resource_files.is_frozen()
    assert WslSetupManager._resource("setup-wsl.ps1").read_text() == "planted"
    assert ProjectService().settings_schema() == {"title": "planted"}
    assert resource_files.shipped_file("nowhere", "nowhere") == unpacked / "resources" / "nowhere"


def packaged_names() -> set[str]:
    """Every resources/<name> that scripts/build-windows.ps1 puts into the service."""
    names = set()
    for source, target in re.findall(r"--add-data \"\$\(Join-Path \$\w+ '([^']+)'\);([^\"]+)\"",
                                     BUILD):
        leaf = source.replace("\\", "/").rsplit("/", 1)[-1]
        # PyInstaller copies a file into the target folder, and a folder's content over it.
        path = target if target.rsplit("/", 1)[-1] == leaf or leaf == "dist" else f"{target}/{leaf}"
        names.add(path.removeprefix("nanomuckd/resources/"))
    return names


def asked_for() -> set[str]:
    """Every name the code looks up beside itself: through shipped_file and, in the modules that
    look in their own resources folder first, by its literal parts."""
    names = {"runtime/setup-wsl.ps1", "runtime/provision-eda.sh", manifest.MANIFEST_SCHEMA,
             manifest.LOCK_SCHEMA, "toolchains"}
    for path in DAEMON.rglob("*.py"):
        text = path.read_text(encoding="utf-8")
        if "shipped_file(" in text:
            names.update(re.findall(r'"([a-z0-9-]+\.schema\.json)"', text))
        names.update(f"runtime/{name}" for name in re.findall(
            r'"((?:embedded-tool-session|librelane-catalogue|pty-bridge|sb-tools|tt-precheck'
            r'|install-pdk-nodes|tt-repo-checks|orfs-run|ws-run|ll-run)\.(?:sh|py))"', text))
    names.update(folder for folder, _ in RELEASE.values())
    return names


def test_every_file_the_service_asks_for_is_in_the_windows_build() -> None:
    """The installed service reads its own copies only, so one that is not packaged is missing."""
    packaged = packaged_names()
    asked = asked_for()
    assert {"project.schema.json", "process-profile.schema.json", "inference-lab.schema.json",
            "microfabrication-device.schema.json", "measurement-dataset.schema.json",
            "runtime/setup-wsl.ps1", "counter"} <= asked            # the search found the callers
    assert asked - packaged == set()
