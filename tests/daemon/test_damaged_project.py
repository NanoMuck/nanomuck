"""A project file that another program, a full disk or a slip of the hand damaged: the service says
which line it is, gives the text and the last good settings to the window, and never throws the
damaged file away."""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from nanomuckd import app as service
from nanomuckd import project_trust
from nanomuckd.events import EventHub
from nanomuckd.jobs import FlowJobManager, JobManager
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.projects.project_file import project_files

IDE = {"Origin": "http://tauri.localhost"}


def lab(folder: Path, state: bool = True) -> Path:
    path = Path(ProjectService().create(str(folder), "Lab", "counter").descriptorPath)
    if state:
        (path.parent / ".wafersmith").mkdir()
    return path


def last_good(path: Path) -> Path:
    return path.parent / ".wafersmith" / "last-good" / f"{path.name}.json"


def used(path: Path) -> ProjectService:
    """The project after a run began in it: that keeps a copy of its settings."""
    projects = ProjectService()
    projects.keep_good(projects.open(str(path)))
    return projects


def refusal_of(path: Path) -> str:
    with pytest.raises(ProjectError) as refused:
        ProjectService().open(str(path))
    return str(refused.value)


def test_a_damaged_project_file_is_said_with_its_name_and_line(tmp_path: Path) -> None:
    path = lab(tmp_path)
    good = path.read_text(encoding="utf-8")
    lines = good.splitlines()
    path.write_text("\n".join([lines[0], lines[1].rstrip(","), *lines[2:]]), encoding="utf-8")
    assert refusal_of(path) == ("The project file Lab.nanomuck cannot be read. Line 2: a comma is "
                                "missing.")
    path.write_text(good[: len(good) // 2], encoding="utf-8")
    said = refusal_of(path)
    assert said.startswith("The project file Lab.nanomuck cannot be read. Line ")
    assert "char " not in said and "column" not in said and "delimiter" not in said
    for empty in ("", " \n"):
        path.write_text(empty, encoding="utf-8")
        assert refusal_of(path) == ("The project file Lab.nanomuck cannot be read. It is empty.")
    path.write_bytes(good.encode("utf-16"))
    assert refusal_of(path) == ("The project file Lab.nanomuck cannot be read. It is not a text in "
                                "UTF-8: save it as UTF-8 in the program that wrote it.")


def test_the_mark_that_some_windows_editors_put_in_front_is_no_damage(tmp_path: Path) -> None:
    path = lab(tmp_path)
    path.write_bytes(b"\xef\xbb\xbf" + path.read_bytes())
    assert ProjectService().open(str(path)).descriptor["name"] == "Lab"


def test_the_last_good_settings_are_kept_and_a_damaged_file_never_replaces_them(
        tmp_path: Path) -> None:
    path = lab(tmp_path)
    good = path.read_text(encoding="utf-8")
    projects = used(path)
    record = json.loads(last_good(path).read_text(encoding="utf-8"))
    assert record["text"] == good and record["savedAt"].endswith("Z")
    before = last_good(path).stat().st_mtime_ns
    project = projects.open(str(path))
    projects.keep_good(project)
    assert last_good(path).stat().st_mtime_ns == before  # nothing new: nothing written
    for broken in (good[:40], "", json.dumps({"name": "Lab"})):
        path.write_text(broken, encoding="utf-8")
        with pytest.raises(ProjectError):
            projects.open(str(path))
        with pytest.raises(ProjectError):
            ProjectService().open(str(path))
        projects.keep_good(project)      # damaged between the press and the start of the run
        assert json.loads(last_good(path).read_text(encoding="utf-8"))["text"] == good


@pytest.mark.parametrize("way", ["settings", "text"])
def test_a_saved_change_is_the_new_last_good_copy(tmp_path: Path, way: str) -> None:
    path = lab(tmp_path, state=False)
    projects = ProjectService()
    project = projects.open(str(path))
    assert not (path.parent / ".wafersmith").exists()  # a folder that is only looked at stays
    changed = {**project.descriptor, "name": "Other"}
    if way == "settings":
        projects.save_settings(str(path), project.descriptor, changed)
    else:
        projects.write_file(project.root, path.name, json.dumps(changed))
    kept = json.loads(last_good(path).read_text(encoding="utf-8"))["text"]
    assert json.loads(kept)["name"] == "Other"


def test_a_project_that_is_only_looked_at_stays_as_it_is(tmp_path: Path) -> None:
    """Also one with runs and one of this PC: a copy for a colleague, a folder under git."""
    path = lab(tmp_path)
    project_trust.record_trust(path.parent, "created")
    ProjectService().open(str(path))
    assert list((path.parent / ".wafersmith").iterdir()) == []


async def _nothing(*_words) -> None:
    return None


@pytest.mark.parametrize("kind", ["simulation", "asic_flow"])
async def test_a_run_keeps_a_copy_of_the_settings_it_begins_with(
        tmp_path: Path, monkeypatch, kind: str) -> None:
    async def probe(*_words):
        return SimpleNamespace(available=True, name="tool", version="1", detail="",
                               toolAvailable=True)

    path, projects = lab(tmp_path, state=False), ProjectService()
    project, adapter = projects.open(str(path)), SimpleNamespace(probe=probe)
    if kind == "simulation":
        manager = JobManager(adapter, EventHub(), projects)
        monkeypatch.setattr(manager, "_run", _nothing)
        await manager.create_simulation(project)
    else:
        manager = FlowJobManager(adapter, EventHub(), projects, [("synthesis", "Synthesis")])
        monkeypatch.setattr(manager, "_run", _nothing)
        await manager.create(project)
    record = json.loads(last_good(path).read_text(encoding="utf-8"))
    assert record["text"] == path.read_text(encoding="utf-8")


def test_the_copy_is_no_project_and_does_not_leave_the_project(tmp_path: Path) -> None:
    path = lab(tmp_path)
    used(path)
    assert project_files(last_good(path).parent) == []
    assert not any("last-good" in item.path for item in ProjectService().list_files(
        str(path.parent)))
    outside = tmp_path / "elsewhere"
    outside.mkdir()
    (tmp_path / "second").mkdir()
    other = lab(tmp_path / "second")
    link = other.parent / ".wafersmith" / "last-good"
    if os.name == "nt":  # a junction needs no privilege
        subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(outside)], check=True,
                       capture_output=True)
    else:
        link.symlink_to(outside, target_is_directory=True)
    used(other)      # a copy is no condition: nothing is raised
    assert list(outside.iterdir()) == []


def test_a_damaged_file_is_kept_under_another_name_when_the_good_settings_come_back(
        tmp_path: Path) -> None:
    """Through the routes that the window has. It sends no ``expected``: it could not read the text,
    or the person chose the copy instead of it."""
    path = lab(tmp_path)
    good = path.read_text(encoding="utf-8")
    used(path)
    client = TestClient(service.app, headers=IDE)
    root = str(path.parent)
    damaged = (good[:60].encode(), good.encode("utf-16"))
    for broken in damaged:
        path.write_bytes(broken)
        refused = client.post("/api/v1/projects/open", json={"descriptorPath": str(path)})
        assert refused.status_code == 400
        assert refused.json()["detail"].startswith("The project file Lab.nanomuck cannot be read.")
        record = client.get("/api/v1/projects/file", params={
            "root": root, "path": ".wafersmith/last-good/Lab.nanomuck.json"})
        assert record.status_code == 200
        saved = client.put("/api/v1/projects/file", json={
            "root": root, "path": path.name, "content": record.json()["text"]})
        assert saved.status_code == 204, saved.text
        assert path.read_text(encoding="utf-8") == good
    assert (path.parent / "Lab damaged.txt").read_bytes() == damaged[0]
    assert (path.parent / "Lab damaged 2.txt").read_bytes() == damaged[1]
    assert [found.name for found in project_files(root)] == ["Lab.nanomuck"]


def test_a_text_that_is_corrected_is_checked_first_and_leaves_no_second_file(
        tmp_path: Path) -> None:
    path = lab(tmp_path)
    good = path.read_text(encoding="utf-8")
    broken = good.replace(",", "", 1)
    path.write_text(broken, encoding="utf-8")
    projects, root = ProjectService(), str(path.parent)
    with pytest.raises(ProjectError, match="Not saved"):
        projects.write_file(root, path.name, broken + " ", expected=broken)
    assert path.read_text(encoding="utf-8") == broken
    projects.write_file(root, path.name, good, expected=broken)
    assert path.read_text(encoding="utf-8") == good
    assert not list(path.parent.glob("*damaged*"))


def test_a_good_project_file_is_replaced_without_a_copy_of_the_old_one(tmp_path: Path) -> None:
    path = lab(tmp_path)
    settings = json.loads(path.read_text(encoding="utf-8"))
    ProjectService().write_file(str(path.parent), path.name, json.dumps(settings))
    assert not list(path.parent.glob("*damaged*"))


def test_nothing_is_replaced_when_the_damaged_file_cannot_be_kept(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    path = lab(tmp_path)
    good = path.read_text(encoding="utf-8")
    path.write_text("{", encoding="utf-8")
    real = Path.open

    def full(self: Path, mode: str = "r", *args: object, **options: object):
        if "x" in mode:
            raise OSError(28, "No space left on device")
        return real(self, mode, *args, **options)

    monkeypatch.setattr(Path, "open", full)
    with pytest.raises(OSError):
        ProjectService().write_file(str(path.parent), path.name, good)
    assert path.read_text(encoding="utf-8") == "{"
