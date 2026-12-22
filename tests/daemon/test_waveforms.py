"""Waveforms the viewer can load: empty timestamps dropped, values identical."""

from __future__ import annotations

from pathlib import Path

from nanomuckd.waveforms import compact_vcd, compacted

VCD = """$timescale 1ps $end
$scope module tb $end
$var wire 1 ! tx $end
$var wire 8 " bus [7:0] $end
$upscope $end
$enddefinitions $end
#0
0!
b0 "
#100
#200
#300
1!
#400
#500
b101 "
#600
#700
"""


def test_compact_drops_only_empty_timestamps(tmp_path: Path) -> None:
    source = tmp_path / "chip.vcd"
    source.write_text(VCD, encoding="utf-8", newline="\n")
    target = tmp_path / "out.vcd"
    compact_vcd(source, target)
    text = target.read_text(encoding="utf-8")
    head, body = text.split("$enddefinitions $end\n", 1)
    assert body == '#0\n0!\nb0 "\n#300\n1!\n#500\nb101 "\n#700\n'   # end time kept
    assert head == VCD.split("$enddefinitions $end\n", 1)[0]


def test_compacted_copy_is_cached_and_refreshed(tmp_path: Path) -> None:
    source = tmp_path / "chip.vcd"
    source.write_text(VCD, encoding="utf-8", newline="\n")
    first = compacted(source)
    assert first.name == "chip.view.vcd" and first.stat().st_size < source.stat().st_size
    assert compacted(source) == first


# --------------------------------------------------------------------------------------------------
# The artifact route as the waveform viewer v2 uses it (docs/WAVEFORM_V2.md 5.11; milestone W2):
# bytes, Range and HEAD, never a compacted copy unless ?view=true asks for one.


def _served_run(tmp_path: Path, monkeypatch):
    import nanomuckd.app as daemon
    from fastapi.testclient import TestClient
    from nanomuckd.models import Job

    root = tmp_path / "project"
    run = root / ".wafersmith" / "runs" / "wave-1" / "sim"
    run.mkdir(parents=True)
    source = run / "chip.vcd"
    source.write_text(VCD, encoding="utf-8", newline="\n")
    job = Job(id="wave-1", kind="simulation", status="succeeded", projectRoot=str(root),
              projectName="P", createdAt="2026-11-24T00:00:00Z")
    monkeypatch.setattr(daemon.jobs, "get", lambda job_id: job if job_id == "wave-1" else None)
    url = "/api/v1/jobs/wave-1/artifacts/.wafersmith/runs/wave-1/sim/chip.vcd"
    return TestClient(daemon.app), url, source


def test_w2_a4_artifact_range(tmp_path: Path, monkeypatch) -> None:
    client, url, source = _served_run(tmp_path, monkeypatch)
    data = source.read_bytes()
    part = client.get(url, headers={"Range": "bytes=10-19"})
    assert part.status_code == 206
    assert part.content == data[10:20]
    assert part.headers["content-range"] == f"bytes 10-19/{len(data)}"
    assert part.headers["accept-ranges"] == "bytes"
    assert part.headers["etag"]
    assert part.headers["content-length"] == "10"
    tail = client.get(url, headers={"Range": f"bytes={len(data) - 4}-"})
    assert tail.status_code == 206 and tail.content == data[-4:]
    whole = client.get(url)
    assert (whole.status_code == 200 and whole.content == data
            and whole.headers["etag"] == part.headers["etag"])
    assert client.get(url, headers={"Range": f"bytes={len(data) + 10}-"}).status_code == 416


def test_w2_a4_artifact_is_not_compacted_without_view_true(tmp_path: Path, monkeypatch) -> None:
    client, url, source = _served_run(tmp_path, monkeypatch)
    data = source.read_bytes()
    plain = client.get(url)
    assert plain.content == data  # byte for byte, empty timestamps included
    assert not list(source.parent.glob("*.view.vcd"))  # and no second copy was written
    compact = client.get(url, params={"view": "true"})
    # Compaction stays for other callers.
    assert compact.status_code == 200 and len(compact.content) < len(data)
    assert (source.parent / "chip.view.vcd").is_file()


def test_w2_a4_artifact_head_has_length(tmp_path: Path, monkeypatch) -> None:
    client, url, source = _served_run(tmp_path, monkeypatch)
    head = client.head(url)
    assert head.status_code == 200 and head.content == b""
    assert head.headers["content-length"] == str(source.stat().st_size)
    assert head.headers["accept-ranges"] == "bytes"
    assert head.headers["etag"] and head.headers["last-modified"]
    assert not list(source.parent.glob("*.view.vcd"))
    assert client.head(url.replace("wave-1/sim/chip.vcd", "wave-1/sim/none.vcd")).status_code == 404
