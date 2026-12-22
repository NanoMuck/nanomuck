"""The raw project route for waveform files (docs/WAVEFORM_V2.md 5.11; milestone W2).

The viewer reads a trace as bytes from ``GET /api/v1/projects/raw`` (``.vcd`` and ``.csv`` joined
the images and PDF). Everything else of the route stays: the project root check, 404 for a missing
file, 415 for other types and the ``script-src 'none'`` header.
"""

from __future__ import annotations

import os
import stat
import subprocess
import sys
import warnings
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd.app import app

VCD = (b"$timescale 1ns $end\n$scope module tb $end\n$var wire 1 ! clk $end\n"
       b"$upscope $end\n$enddefinitions $end\n#0\n0!\n#5\n1!\n")
CSV = b"time,v(out)\n0,0\n1e-9,0.5\n2e-9,1.0\n"
URL = "/api/v1/projects/raw"


@pytest.fixture()
def project(tmp_path: Path) -> Path:
    root = tmp_path / "project"
    (root / "waves").mkdir(parents=True)
    (root / "waves" / "run.vcd").write_bytes(VCD)
    (root / "waves" / "run.csv").write_bytes(CSV)
    (root / "waves" / "tool.exe").write_bytes(b"MZ\x90\x00")
    (root / "waves" / "run.fst").write_bytes(b"\x00\x00\x00\x00\x00\x00\x00\x01")
    (tmp_path / "outside.vcd").write_bytes(b"secret trace")
    return root


def get(client: TestClient, root: Path, path: str, **kwargs):
    return client.get(URL, params={"root": str(root), "path": path}, **kwargs)


def test_w2_a5_raw_route_returns_the_bytes_of_vcd_and_csv_files(project: Path) -> None:
    client = TestClient(app)
    vcd = get(client, project, "waves/run.vcd")
    assert vcd.status_code == 200 and vcd.content == VCD
    assert vcd.headers["content-type"].startswith("application/vnd.vcd")
    assert vcd.headers["content-security-policy"] == "script-src 'none'"
    csv = get(client, project, "waves/run.csv")
    assert csv.status_code == 200 and csv.content == CSV
    assert csv.headers["content-type"].startswith("text/csv")
    upper = project / "waves" / "RUN2.VCD"
    upper.write_bytes(VCD)
    assert get(client, project, "waves/RUN2.VCD").content == VCD


def test_w2_a5_raw_route_honours_range_and_head(project: Path) -> None:
    client = TestClient(app)
    part = get(client, project, "waves/run.vcd", headers={"Range": "bytes=10-19"})
    assert part.status_code == 206
    assert part.content == VCD[10:20]
    assert part.headers["content-range"] == f"bytes 10-19/{len(VCD)}"
    assert part.headers["accept-ranges"] == "bytes"
    tail = get(client, project, "waves/run.vcd", headers={"Range": "bytes=-6"})
    assert tail.status_code == 206 and tail.content == VCD[-6:]
    rest = get(client, project, "waves/run.csv", headers={"Range": "bytes=12-"})
    assert rest.status_code == 206 and rest.content == CSV[12:]
    beyond = get(client, project, "waves/run.vcd", headers={"Range": f"bytes={len(VCD) + 50}-"})
    assert beyond.status_code == 416
    head = client.head(URL, params={"root": str(project), "path": "waves/run.vcd"})
    assert head.status_code == 200 and head.content == b""
    assert head.headers["content-length"] == str(len(VCD))
    assert head.headers["accept-ranges"] == "bytes"
    assert head.headers["etag"]
    assert client.head(
        URL, params={"root": str(project), "path": "waves/tool.exe"}).status_code == 415


def test_w2_a5_raw_route_refuses_parent_segments_absolute_paths_and_a_junction_escape(
        project: Path, tmp_path: Path) -> None:
    client = TestClient(app)
    assert get(client, project, "../outside.vcd").status_code == 400
    assert get(client, project, "waves/../../outside.vcd").status_code == 400
    assert get(client, project, "/outside.vcd").status_code == 400
    for absolute in (str(tmp_path / "outside.vcd"), (tmp_path / "outside.vcd").as_posix()):
        # Refused (400) or read as a name inside the root (404): never served.
        refused = get(client, project, absolute)
        assert (refused.status_code in (400, 404)
                and b"secret trace" not in refused.content), absolute
    link = project / "escape"
    if sys.platform == "win32":
        made = subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(tmp_path)],
                              capture_output=True, check=False)
        if made.returncode != 0:
            pytest.skip("a directory junction cannot be created here")
    else:
        try:
            os.symlink(tmp_path, link, target_is_directory=True)
        except OSError:
            pytest.skip("a symbolic link cannot be created here")
    try:
        # The link works, so the refusal below is real.
        assert (link / "outside.vcd").read_bytes() == b"secret trace"
        escaped = get(client, project, "escape/outside.vcd")
        assert escaped.status_code == 400 and b"secret trace" not in escaped.content
    finally:
        if sys.platform == "win32":
            os.rmdir(link)          # removes the junction only, never what it points to
        else:
            link.unlink()


def test_w2_a5_raw_route_keeps_415_for_other_types_and_404_for_a_missing_file(
        project: Path) -> None:
    client = TestClient(app)
    for name in ("waves/tool.exe", "waves/run.fst"):
        refused = get(client, project, name)
        assert refused.status_code == 415, name
    assert get(client, project, "waves/nothing.vcd").status_code == 404
    # A folder has no suffix: not a served type.
    assert get(client, project, "waves").status_code == 415


def test_w2_a5_get_and_head_are_separate_routes_with_distinct_operation_ids() -> None:
    """``api_route(methods=["GET", "HEAD"])`` gave both methods one operation id: FastAPI warned
    about a duplicate and an OpenAPI client generator would have refused the schema. The raw and the
    artifact route register GET and HEAD as two routes."""
    app.openapi_schema = None  # build the schema afresh: an earlier test may have cached one
    with warnings.catch_warnings():
        warnings.filterwarnings("error", message="Duplicate Operation ID")
        schema = app.openapi()
    for path in (URL, "/api/v1/jobs/{job_id}/artifacts/{artifact_path}"):
        operations = schema["paths"][path]
        assert {"get", "head"} <= set(operations), path
        assert operations["get"]["operationId"] != operations["head"]["operationId"], path


FILE_URL = "/api/v1/projects/file"
VIEW_PATH = "waveform-views/waveforms.csv_tran-1a2b3c4d.sbview.json"
# Saved views are UTF-8 with LF, two-space indent and sorted keys (PER-01), so the bytes must
# arrive unchanged.
VIEW = '{\n  "key": "counter µ.vcd",\n  "markers": [],\n  "version": 1\n}\n'


def put_view(client: TestClient, root: Path, path: str, content: str):
    return client.put(FILE_URL, json={"root": str(root), "path": path, "content": content})


def read_view(client: TestClient, root: Path, path: str):
    return client.get(FILE_URL, params={"root": str(root), "path": path})


def test_w6_a3_view_file_roundtrip(project: Path) -> None:
    client = TestClient(app)
    assert not (project / "waveform-views").exists()
    # Before the first save there is no file: the route answers "no content", which the viewer reads
    # as "no saved view".
    assert read_view(client, project, VIEW_PATH).status_code == 204
    saved = put_view(client, project, VIEW_PATH, VIEW)
    assert saved.status_code == 204, saved.text
    target = project / VIEW_PATH
    assert target.read_bytes() == VIEW.encode("utf-8")
    assert read_view(client, project, VIEW_PATH).text == VIEW
    # A second save replaces the file and leaves no temporary file next to it.
    changed = VIEW.replace('"markers": []', '"markers": [\n    "10"\n  ]')
    assert put_view(client, project, VIEW_PATH, changed).status_code == 204
    assert target.read_bytes() == changed.encode("utf-8")
    assert [entry.name for entry in target.parent.iterdir()] == [target.name]
    # The path stays inside the project.
    escaped = put_view(client, project, "waveform-views/../../outside.sbview.json", VIEW)
    assert escaped.status_code == 400
    assert not (project.parent / "outside.sbview.json").exists()


def test_w6_a3_view_file_roundtrip_read_only_folder_leaves_the_file_unchanged(
        project: Path) -> None:
    client = TestClient(app)
    assert put_view(client, project, VIEW_PATH, VIEW).status_code == 204
    target = project / VIEW_PATH
    folder = target.parent
    # Windows ignores the read-only attribute of a folder, so the file carries it there;
    # elsewhere the folder does.
    locked = target if os.name == "nt" else folder
    if os.name != "nt" and os.geteuid() == 0:
        pytest.skip("root ignores folder permissions")
    mode = locked.stat().st_mode
    locked.chmod(stat.S_IREAD if os.name == "nt" else stat.S_IREAD | stat.S_IEXEC)
    try:
        refused = put_view(client, project, VIEW_PATH, VIEW + "\n")
    finally:
        locked.chmod(mode)
    # The viewer shows the detail as the reason in
    # "Could not save the view. {reason}. The file was not changed."
    assert refused.status_code == 400 and refused.json()["detail"]
    assert target.read_bytes() == VIEW.encode("utf-8")
    assert [entry.name for entry in folder.iterdir()] == [target.name]


def test_w6_a3_view_file_roundtrip_folder_that_refuses_new_files(
        project: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client = TestClient(app)
    assert put_view(client, project, VIEW_PATH, VIEW).status_code == 204

    def refuse(*args: object, **kwargs: object):
        raise PermissionError(13, "Permission denied")

    monkeypatch.setattr("nanomuckd.projects.service.tempfile.mkstemp", refuse)
    refused = put_view(client, project, VIEW_PATH, VIEW + "\n")
    assert refused.status_code == 400 and "Permission denied" in refused.json()["detail"]
    assert (project / VIEW_PATH).read_bytes() == VIEW.encode("utf-8")


def test_fix2_8_a_view_never_saved_is_no_content_and_not_an_error(project: Path) -> None:
    client = TestClient(app)

    def read(path: str):
        return client.get("/api/v1/projects/file", params={"root": str(project), "path": path})

    missing = read("waveform-views/run.vcd.sbview.json")
    assert missing.status_code == 204 and missing.content == b""
    assert read("waveform-views/pvt/ss/waveforms.csv.sbview.json").status_code == 204
    (project / "waveform-views").mkdir()
    (project / "waveform-views" / "run.vcd.sbview.json").write_text('{"version": 1}', "utf-8")
    saved = read("waveform-views/run.vcd.sbview.json")
    assert saved.status_code == 200 and saved.text == '{"version": 1}'
    # Every other missing file stays an error, and a path out of the project is still refused.
    assert read("waveform-views/notes.txt").status_code == 400
    assert read("src/missing.sbview.json").status_code == 400
    assert read("waveform-views/../../outside.sbview.json").status_code == 400
