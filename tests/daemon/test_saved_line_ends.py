"""A file keeps its line ends when it is saved here: no digest changes when no word does."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd.app import app
from nanomuckd.projects import ProjectService


@pytest.mark.parametrize(("before", "typed", "after"), [
    (b"a\r\nb\r\n", "a\nB\n", b"a\r\nB\r\n"),       # Windows line ends stay
    (b"a\nb\n", "a\nB\n", b"a\nB\n"),               # plain ones stay too
    (b"a\r\nb\n", "a\nB\n", b"a\nB\n"),             # mixed: the editor's own
    (b"a\r\nb\r\n", "a\r\nB\r\n", b"a\r\nB\r\n"),   # sent with Windows line ends: not doubled
    (b"one line", "one line\nmore\n", b"one line\nmore\n"),
    (b"one line", "one line\r\nmore\r\n", b"one line\nmore\n"),
    (b"", "a\r\nb\r\n", b"a\nb\n"),               # made with "+", then pasted into
    (b"a\nb\n", "a\r\nB\r\n", b"a\nB\n"),         # the next save of the same editor
    (b"a\r\nb\n", "a\r\nB\n", b"a\r\nB\n"),       # mixed and sent mixed: nothing is guessed
])
def test_a_saved_file_keeps_its_line_ends(tmp_path: Path, before, typed, after) -> None:
    (tmp_path / "a.sv").write_bytes(before)
    ProjectService().write_file(str(tmp_path), "a.sv", typed)
    assert (tmp_path / "a.sv").read_bytes() == after


def test_a_change_that_is_taken_back_leaves_the_same_file(tmp_path: Path) -> None:
    service = ProjectService()
    (tmp_path / "a.sv").write_bytes(b"module a;\r\nendmodule\r\n")
    digest = service.file_sha256(str(tmp_path), "a.sv")
    text = service.read_file(str(tmp_path), "a.sv")
    changed = text.replace("module a", "module b", 1)
    service.write_file(str(tmp_path), "a.sv", changed, expected=text)
    assert service.file_sha256(str(tmp_path), "a.sv") != digest
    service.write_file(str(tmp_path), "a.sv", text)
    assert service.file_sha256(str(tmp_path), "a.sv") == digest


@pytest.mark.parametrize("sent", ["a\nb\n", "a\r\nb\r\n"])
def test_a_new_file_has_plain_line_ends(tmp_path: Path, sent: str) -> None:
    """The text editor begins an empty file with Windows ones on a Windows PC."""
    ProjectService().write_file(str(tmp_path), "new/a.sv", sent)
    assert (tmp_path / "new" / "a.sv").read_bytes() == b"a\nb\n"


def test_a_file_that_was_pasted_into_stays_plain_with_every_save(tmp_path: Path) -> None:
    """As the window does it: the file is made empty, and each save says what stood in it before."""
    client, file, before = TestClient(app), tmp_path / "a.sv", None
    for typed in ("", "a\r\nb\r\n", "a\r\nb\r\nc\r\n", "a\r\nb\r\n"):
        answer = client.put("/api/v1/projects/file", json={
            "root": str(tmp_path), "path": "a.sv", "content": typed, "expected": before})
        assert answer.status_code < 300, answer.text
        assert file.read_bytes() == typed.replace("\r\n", "\n").encode()
        before = typed
