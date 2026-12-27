"""What the window read itself is never taken for a change by another program."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd.app import app

client = TestClient(app)


@pytest.mark.parametrize("marks", [0, 1, 2])
@pytest.mark.parametrize("held", [
    "* a\r\n.end\r\n", "* a\n.end\n", "* a\r\n.end\n", "* 1 µA\r\n.end", ""])
def test_the_whole_text_is_replaced_and_taken_back(tmp_path: Path, held: str, marks: int) -> None:
    (tmp_path / "a.cir").write_bytes(b"\xef\xbb\xbf" * marks + held.encode())
    place = {"root": str(tmp_path), "path": "a.cir"}
    # A browser drops the first byte order mark of an answer.
    read = client.get("/api/v1/projects/file", params=place).content.decode("utf-8-sig")
    new = "* new\r\nR1 a b 1k\r\n.end\r\n"  # pasted from Windows
    for content, expected in [(new, read), (read, new), (new, read)]:
        answer = client.put("/api/v1/projects/file", json={
            **place, "content": content, "expected": expected})
        assert answer.status_code == 204, answer.text
