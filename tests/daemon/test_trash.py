"""The project trash: what lies in it, and bringing it back, after a restart too."""

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd import workspace_ops
from nanomuckd.app import app
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.workspace_ops import WorkspaceOps


@pytest.fixture
def project(tmp_path: Path):
    made = ProjectService().create(str(tmp_path), "Lab", "counter")
    for name in ("rtl/a.v", "rtl/sub/b.v", "docs/deep/only.md"):
        path = Path(made.root, name)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(name, encoding="utf-8")
    return made


def trash(project, path: str) -> str:
    return WorkspaceOps(ProjectService()).trash(project.root, path, project.descriptorPath)[
        "trashed"]


def listed(project) -> list[dict]:
    answer = TestClient(app).get("/api/v1/projects/trash",
                                 params={"descriptorPath": project.descriptorPath})
    assert answer.status_code == 200, answer.text
    return answer.json()["items"]


def test_everything_in_the_trash_is_listed_and_comes_back_to_its_place(project) -> None:
    assert listed(project) == []
    before = {path: path.read_bytes() for path in Path(project.root).rglob("*") if path.is_file()}
    Path(project.root, "empty/folder").mkdir(parents=True)
    started = datetime.now(UTC) - timedelta(seconds=2)
    for path in ("rtl", "src/counter.sv", "docs/deep", "empty/folder"):
        trash(project, path)
    items = {item["original"]: item for item in listed(project)}
    # A folder that held one file is named by that file: bringing it back is the same.
    assert {name: (item["kind"], item["files"]) for name, item in items.items()} == {
        "rtl": ("directory", 2), "src/counter.sv": ("file", 1), "docs/deep/only.md": ("file", 1),
        "empty/folder": ("directory", 0)}
    for item in items.values():
        moved = datetime.fromisoformat(item["when"])
        assert started <= moved <= datetime.now(UTC)
        # Another WorkspaceOps, as after a restart: nothing is remembered but the folder itself.
        assert WorkspaceOps(ProjectService()).restore(project.root, item["trashed"]) == (
            item["original"])
    after = {path: path.read_bytes() for path in Path(project.root).rglob("*") if path.is_file()}
    assert after == before
    assert Path(project.root, "empty/folder").is_dir()
    assert listed(project) == []
    assert list(Path(project.root, ".wafersmith/trash").iterdir()) == []  # no empty folders stay


def test_the_newest_is_first_and_a_long_list_says_how_many_are_not_in_it(
        project, monkeypatch) -> None:
    folder = Path(project.root, ".wafersmith/trash")
    for day in ("01", "03", "02"):
        path = folder / f"202612{day}T120000-abcdef" / f"day{day}.v"
        path.parent.mkdir(parents=True)
        path.write_text("x", encoding="utf-8")
    (folder / "20261204T120000-abcdef").mkdir()  # left empty by an earlier version
    (folder / "by hand").mkdir()
    (folder / "by hand" / "note.txt").write_text("x", encoding="utf-8")
    assert [(item["original"], item["when"]) for item in listed(project)] == [
        ("note.txt", None), ("day03.v", "2026-12-03T12:00:00Z"),
        ("day02.v", "2026-12-02T12:00:00Z"), ("day01.v", "2026-12-01T12:00:00Z")]
    monkeypatch.setattr(workspace_ops, "MAX_TRASHED", 3)
    whole = WorkspaceOps(ProjectService()).trashed(project.root)
    assert (len(whole["items"]), whole["more"]) == (3, 1)


def test_a_file_that_is_there_is_kept_and_nothing_outside_the_trash_is_moved(project) -> None:
    moved = trash(project, "rtl/a.v")
    Path(project.root, "rtl/a.v").write_text("new", encoding="utf-8")
    work = WorkspaceOps(ProjectService())
    with pytest.raises(ProjectError, match="already exists; rename it first"):
        work.restore(project.root, moved)
    assert Path(project.root, "rtl/a.v").read_text(encoding="utf-8") == "new"
    assert Path(project.root, moved).read_text(encoding="utf-8") == "rtl/a.v"
    for outside in ("src/counter.sv", ".wafersmith/trash", "../x"):
        with pytest.raises(ProjectError):
            work.restore(project.root, outside)
