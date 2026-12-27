"""What makes a folder a project when its name does not say it, and importing RTL inside one."""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd import project_trust
from nanomuckd.app import app
from nanomuckd.design_suite import DesignSuite
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService

FRIEND = json.dumps({"schemaVersion": 1, "name": "PWM"})
MANIFEST = json.dumps({"schemaVersion": 1, "descriptor": "Mine.nanomuck", "sha256": {}})


@pytest.fixture
def home(tmp_path: Path, monkeypatch) -> Path:
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path))
    return tmp_path


def empty_project(home: Path) -> ProjectInfo:
    """With files of the person that its settings do not name."""
    made = ProjectService().create(str(home), "Mine", "empty")
    (Path(made.root) / "src").mkdir()
    (Path(made.root) / "src" / "a.v").write_text("module a; endmodule\n", encoding="utf-8")
    return made


def refused_inside(folder: Path) -> None:
    (folder / "a friend's.nanomuck").write_text(FRIEND, encoding="utf-8")
    for parent in (folder, folder / "src"):
        with pytest.raises(ProjectError, match=re.escape(
                f"{parent} belongs to the project Mine. Its project file is "
                f"{folder / 'Mine.nanomuck'}. A project cannot stand inside another one.")):
            ProjectService().check_new(str(parent), "Second")


def test_a_project_that_was_run_is_one_under_every_folder_name(home: Path) -> None:
    made = empty_project(home)
    ProjectService().keep_good(made)
    refused_inside(Path(made.root).rename(home / "Mine old"))


def test_a_project_from_a_shared_zip_is_one_under_every_folder_name(home: Path) -> None:
    made, projects = empty_project(home), ProjectService()
    suite = DesignSuite(projects, None)
    shared = suite.export(made, ["Mine.nanomuck", "src/a.v"], True)
    suite.import_bundle(str(Path(made.root) / shared["path"]), str(home / "from Ada"))
    refused_inside(home / "from Ada")


@pytest.mark.parametrize("name", ["wafersmith-bundle.json", "siliconbench-bundle.json"])
def test_a_shared_zip_of_an_earlier_version_counts_too(home: Path, name: str) -> None:
    folder = Path(empty_project(home).root).rename(home / "from Ada")
    (folder / name).write_text(MANIFEST, encoding="utf-8")
    refused_inside(folder)


@pytest.mark.parametrize("manifest", [
    MANIFEST.replace("Mine", "Another"), MANIFEST.replace("Mine", "sub/Mine"),
    MANIFEST.replace('"Mine.nanomuck"', "7"), "[1]", "{ not json", "\udcff", "[" * 100_000],
    ids=["another file", "a folder", "a number", "a list", "broken", "no text", "deep"])
def test_a_list_that_does_not_name_the_file_blocks_nothing(home: Path, manifest: str) -> None:
    folder = home / "chips"
    (folder / ".wafersmith" / "last-good").mkdir(parents=True)
    (folder / ".wafersmith" / "last-good" / "Another.nanomuck.json").write_text("{}")
    (folder / "Mine.nanomuck").write_text(FRIEND, encoding="utf-8")
    (folder / "nanomuck-bundle.json").write_bytes(manifest.encode("utf-8", "surrogateescape"))
    assert ProjectService().check_new(str(folder), "Second") == folder / "Second"


def test_a_loose_file_that_was_run_does_not_close_the_suggested_folder(home: Path) -> None:
    folder = home / "NanoMuck"
    folder.mkdir()
    projects, loose = ProjectService(), folder / "from a friend.nanomuck"
    loose.write_text(FRIEND, encoding="utf-8")
    projects.keep_good(projects.open(str(loose)))
    assert (folder / ".wafersmith" / "last-good" / f"{loose.name}.json").is_file()
    assert projects.check_new(str(folder), "Second") == folder / "Second"


@pytest.mark.parametrize("chosen", ["src", "src/old"])
def test_rtl_that_lies_in_a_project_is_not_made_a_second_one(
        home: Path, monkeypatch, chosen: str) -> None:
    """The way out is another one than for a new project: a project file in the folder above would
    stand around the first project."""
    chips = home / "chips"
    chips.mkdir()
    made = ProjectService().create(str(chips), "Counter one", "counter")
    root = Path(made.root) / chosen
    root.mkdir(exist_ok=True)
    (root / "core.v").write_text("module core; endmodule\n", encoding="utf-8")
    monkeypatch.setattr(project_trust, "forget", lambda root: pytest.fail("the yes is gone"))
    before = sorted(chips.rglob("*"))
    answer = TestClient(app).post("/api/v1/projects/import-rtl", json={
        "root": str(root), "name": "Second", "top": "core", "sources": ["core.v"]})
    assert (answer.status_code, answer.json()["detail"]) == (400, (
        f"{root} belongs to the project Counter one. Its project file is {made.descriptorPath}. "
        "A project cannot stand inside another one. Copy this folder to a place outside the "
        f"project, for example to {chips}, and import the copy. If the file lies there by mistake, "
        "move it to another folder and try again."))
    assert sorted(chips.rglob("*")) == before


def test_rtl_beside_a_project_is_imported(home: Path) -> None:
    ProjectService().create(str(home), "Counter one", "counter")
    root = home / "core"
    root.mkdir()
    (root / "core.v").write_text("module core; endmodule\n", encoding="utf-8")
    assert TestClient(app).post("/api/v1/projects/import-rtl", json={
        "root": str(root), "name": "Second", "top": "core", "sources": ["core.v"]}
    ).status_code == 201
