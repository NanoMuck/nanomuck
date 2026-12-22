"""A file keeps its line ends when it is saved here: no digest changes when no word does."""

from pathlib import Path

import pytest
from nanomuckd.projects import ProjectService


@pytest.mark.parametrize(("before", "typed", "after"), [
    (b"a\r\nb\r\n", "a\nB\n", b"a\r\nB\r\n"),       # Windows line ends stay
    (b"a\nb\n", "a\nB\n", b"a\nB\n"),               # plain ones stay too
    (b"a\r\nb\n", "a\nB\n", b"a\nB\n"),             # mixed: the editor's own
    (b"a\r\nb\r\n", "a\r\nB\r\n", b"a\r\nB\r\n"),   # sent with Windows line ends: not doubled
    (b"one line", "one line\nmore\n", b"one line\nmore\n"),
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


def test_a_new_file_is_written_as_sent(tmp_path: Path) -> None:
    ProjectService().write_file(str(tmp_path), "new/a.sv", "a\nb\n")
    assert (tmp_path / "new" / "a.sv").read_bytes() == b"a\nb\n"
