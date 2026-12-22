"""A file of this PC comes into a project as it is: which ones, how large, only into the folder."""

import asyncio
import re
from pathlib import Path
from urllib.parse import urlencode

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from nanomuckd import app as service
from nanomuckd import file_upload
from nanomuckd.projects import ProjectService
from nanomuckd.trust import TOKEN_HEADER, TokenGate

ROUTE = "/api/v1/projects/upload"
OCTETS = {"Content-Type": "application/octet-stream"}
BYTES = bytes(range(256)) * 5 + b"\r\n\n\x00"


def application() -> FastAPI:
    app = FastAPI()
    app.include_router(file_upload.build_router(ProjectService()))
    return app


@pytest.fixture
def made(tmp_path: Path):
    project = ProjectService().create(str(tmp_path), "My chip", "counter")
    client = TestClient(application())

    def send(path, content=BYTES, headers=OCTETS, **more):
        return client.put(ROUTE, params={"descriptorPath": project.descriptorPath, "path": path,
                                         **more}, content=content, headers=headers)
    send.descriptor = project.descriptorPath
    return Path(project.root), send


def test_the_window_offers_the_same_files() -> None:
    text = (Path(__file__).parents[2] / "app/src/ide/addFiles.ts").read_text(encoding="utf-8")
    never, or_text = re.search(r"NEVER_TEXT = /\\\.\(([^)]*)\)\$/i, OR_TEXT = /\\\.\(([^)]*)\)\$/i",
                               text).groups()
    window = f"{never}|{or_text}".replace("jpe?g", "jpg|jpeg").split("|")
    assert {f".{ending}" for ending in window} == file_upload.ENDINGS
    assert "MOST_DATA = 256 * 1024 * 1024" in text and file_upload.MOST_BYTES == 256 * 1024 * 1024


def everything(root: Path) -> set[str]:
    return {path.relative_to(root).as_posix() for path in root.rglob("*")}


def test_bytes_arrive_unchanged(made) -> None:
    root, send = made
    before = everything(root)
    answer = send("layout/new/vref (1) ä.GDS")
    assert (answer.status_code, answer.json()) == (201, {"path": "layout/new/vref (1) ä.GDS"})
    assert (root / "layout/new/vref (1) ä.GDS").read_bytes() == BYTES
    assert everything(root) - before == {"layout", "layout/new", "layout/new/vref (1) ä.GDS"}
    assert send("empty.bin", b"").status_code == 201 and (root / "empty.bin").read_bytes() == b""


def test_an_existing_file_is_not_replaced_without_asking(made) -> None:
    root, send = made
    (root / "vref.lef").write_bytes(b"mine")
    answer = send("vref.lef")
    assert answer.status_code == 409 and "vref.lef" in answer.json()["detail"]
    assert (root / "vref.lef").read_bytes() == b"mine"
    assert send("vref.lef", replace="true").status_code == 201
    assert (root / "vref.lef").read_bytes() == BYTES
    (root / "folder.gds").mkdir()
    assert send("folder.gds", replace="true").status_code == 409


@pytest.mark.parametrize("path", [
    "../vref.gds", "/vref.gds", "C:/vref.gds", "//server/share/vref.gds", "a/../../vref.gds",
    "..\\vref.gds", ".wafersmith/vref.gds", ".git/vref.gds", "README.md:vref.gds", "CON.gds",
    "folder./vref.gds", "a\x01.gds",
])
def test_a_path_outside_the_project_is_refused(made, path) -> None:
    root, send = made
    before = everything(root.parent)
    assert send(path).status_code == 400
    assert everything(root.parent) == before


@pytest.mark.parametrize("name", ["tool.exe", "all.zip", "run.py", "lib.so", "vref.gds.exe",
                                  "vref", "My chip.nanomuck", "x.gds."])
def test_a_program_an_archive_or_a_project_file_is_refused(made, name) -> None:
    root, send = made
    before = everything(root)
    answer = send(name)
    assert answer.status_code in {400, 415}
    assert everything(root) == before


def test_too_many_bytes_leave_nothing_behind(made, monkeypatch) -> None:
    root, send = made
    monkeypatch.setattr(file_upload, "MOST_BYTES", len(BYTES))
    before = everything(root)
    answer = send("layout/vref.gds", BYTES + b"1")
    assert answer.status_code == 413 and "Windows Explorer" in answer.json()["detail"]
    assert everything(root) == before
    assert send("layout/vref.gds").status_code == 201


def test_a_window_that_goes_away_leaves_nothing_behind(made) -> None:
    root, sent = made
    before = everything(root)
    scope = {"type": "http", "method": "PUT", "path": ROUTE, "raw_path": ROUTE.encode(),
             "headers": [(b"content-type", b"application/octet-stream")], "http_version": "1.1",
             "scheme": "http", "server": ("127.0.0.1", 1), "client": ("127.0.0.1", 2),
             "query_string": urlencode({"descriptorPath": sent.descriptor,
                                        "path": "layout/vref.gds"}).encode()}
    messages = iter([{"type": "http.request", "body": BYTES, "more_body": True},
                     {"type": "http.disconnect"}])

    async def receive():
        return next(messages)

    async def send(_message):
        return None

    asyncio.run(application()(scope, receive, send))
    assert everything(root) == before


@pytest.mark.parametrize("kind", ["text/plain", "multipart/form-data; boundary=x",
                                  "application/x-www-form-urlencoded", ""])
def test_another_content_type_is_refused(made, kind) -> None:
    """These three a page of another program may send without asking the service first."""
    root, send = made
    assert send("vref.gds", headers={"Content-Type": kind}).status_code == 415
    assert not (root / "vref.gds").exists()


def test_the_token_is_needed(made, monkeypatch) -> None:
    root, sent = made
    token = "0123456789abcdef" * 2
    monkeypatch.setenv("NANOMUCK_TOKEN", token)
    app = application()
    app.add_middleware(TokenGate)
    params = {"descriptorPath": sent.descriptor, "path": "vref.gds"}
    client = TestClient(app)
    assert client.put(ROUTE, params=params, content=BYTES, headers=OCTETS).status_code == 401
    assert not (root / "vref.gds").exists()
    right = {**OCTETS, TOKEN_HEADER: token}
    assert client.put(ROUTE, params=params, content=BYTES, headers=right).status_code == 201


def test_the_window_may_send_this_content_type_and_another_page_may_not() -> None:
    client = TestClient(service.app, base_url="http://127.0.0.1:8765")

    def asked(origin):
        return client.options(ROUTE, headers={
            "Origin": origin, "Access-Control-Request-Method": "PUT",
            "Access-Control-Request-Headers": "content-type"})
    assert asked("http://tauri.localhost").status_code == 200
    assert asked("https://example.com").status_code in {400, 403}
