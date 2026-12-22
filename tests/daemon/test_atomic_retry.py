from pathlib import Path

import pytest
from nanomuckd.projects import ProjectService, service


def test_atomic_save_retries_transient_windows_lock(tmp_path, monkeypatch):
    target = tmp_path / "job.json"
    target.write_text("old")
    replace = service.os.replace
    attempts = []
    delays = []

    def locked(source, destination):
        attempts.append(source)
        if len(attempts) < 3:
            assert target.read_text() == "old"
            error = PermissionError("File temporarily locked")
            error.winerror = 5
            raise error
        replace(source, destination)

    monkeypatch.setattr(service.os, "replace", locked)
    monkeypatch.setattr(service.time, "sleep", delays.append)
    ProjectService._atomic_write(target, "new")
    assert target.read_text() == "new"
    assert delays == [0.02, 0.04]
    assert not list(tmp_path.glob(".job.json.*"))


@pytest.mark.parametrize("windows_error", [None, 5])
def test_atomic_save_preserves_original_when_denied(tmp_path, monkeypatch, windows_error):
    target = tmp_path / "original.txt"
    target.write_text("user data")

    def denied(source, destination):
        assert Path(source).is_file()
        error = PermissionError("Denied")
        if windows_error:
            error.winerror = windows_error
        raise error

    monkeypatch.setattr(service.os, "replace", denied)
    monkeypatch.setattr(service.time, "sleep", lambda _: None)
    with pytest.raises(PermissionError):
        ProjectService._atomic_write(target, "replacement")
    assert target.read_text() == "user data"
    assert not list(tmp_path.glob(".original.txt.*"))
