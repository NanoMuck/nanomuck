"""The suggested projects folder: one absolute path, and reading it creates nothing."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd import default_folder
from nanomuckd.app import app

ROUTE = "/api/v1/projects/default-folder"


@pytest.mark.parametrize("person", ["ada", "O'Brien", "Jürgen"])
def test_the_default_folder_is_named_and_not_created(tmp_path, monkeypatch, person):
    home = tmp_path / person
    home.mkdir()
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: home))
    expected = home / default_folder.FOLDER_NAME
    client = TestClient(app)
    assert client.get(ROUTE).json() == {"path": str(expected), "exists": False}
    assert not expected.exists()
    expected.mkdir()
    assert client.get(ROUTE).json() == {"path": str(expected), "exists": True}


def test_a_file_of_that_name_is_not_a_folder(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path))
    (tmp_path / default_folder.FOLDER_NAME).write_text("", encoding="utf-8")
    assert TestClient(app).get(ROUTE).json()["exists"] is False
