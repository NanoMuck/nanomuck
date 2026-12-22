"""The place of a file for "Show in Explorer": only inside a project, and links are followed."""

import os
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from nanomuckd.projects import ProjectService
from nanomuckd.projects.location import build_location_router

ROUTE = "/api/v1/projects/location"


@pytest.fixture
def asked(tmp_path: Path):
    projects = ProjectService()
    root = Path(projects.create(str(tmp_path), "My chip", "counter").root)
    app = FastAPI()
    app.include_router(build_location_router(projects))
    client = TestClient(app)
    return root, lambda folder, path="": client.get(ROUTE, params={"root": str(folder),
                                                                   "path": path})


def test_a_file_and_a_folder_of_the_project_get_their_full_path(asked) -> None:
    root, ask = asked
    chip = root / ".wafersmith" / "runs" / "asic-1" / "counter (1) & ä.gds"
    chip.parent.mkdir(parents=True)
    chip.write_bytes(b"gds")
    for path in (chip, chip.parent, root):
        relative = "" if path == root else path.relative_to(root).as_posix()
        answer = ask(root, relative)
        assert answer.json() == {"path": str(path.resolve()), "found": True}


def test_a_file_that_is_gone_says_so(asked) -> None:
    root, ask = asked
    assert ask(root, "out/chip.gds").json()["found"] is False
    assert ask(root.parent / "never there", "a.gds").json() == {"path": None, "found": False}


@pytest.mark.parametrize("path", ["../secret.txt", "src/../../secret.txt", "/secret.txt",
                                  "\\\\server\\share\\a"])
def test_a_way_out_is_refused(asked, path: str) -> None:
    root, ask = asked
    (root.parent / "secret.txt").write_text("x", encoding="utf-8")
    answer = ask(root, path)
    assert answer.status_code == 400
    assert "secret.txt" not in str(answer.json().get("path"))


def test_a_place_with_a_drive_is_never_answered_outside_the_project(asked) -> None:
    root, ask = asked
    for path in ("C:/Windows/explorer.exe", "D:/chip.gds"):
        answer = ask(root, path)
        assert answer.status_code == 400 or (
            not answer.json()["found"] and Path(answer.json()["path"]).is_relative_to(root))


def test_a_link_that_leads_out_is_refused(asked) -> None:
    root, ask = asked
    (root.parent / "secret.txt").write_text("x", encoding="utf-8")
    try:
        os.symlink(root.parent / "secret.txt", root / "inside.txt")
    except OSError:
        pytest.skip("this account may not make links")
    assert ask(root, "inside.txt").status_code == 400


def test_a_folder_without_a_project_is_refused(asked, tmp_path: Path) -> None:
    _, ask = asked
    (tmp_path / "plain").mkdir()
    assert ask(tmp_path / "plain").status_code == 400
