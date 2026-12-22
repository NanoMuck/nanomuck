"""The memory route of the waveform viewer's budget (docs/WAVEFORM_V2.md 5.11, PRF-05;
milestone W2)."""

from __future__ import annotations

import sys

from fastapi.testclient import TestClient
from nanomuckd import sysinfo
from nanomuckd.app import app
from nanomuckd.sysinfo import MemoryInfo, parse_meminfo, read_memory

MEMINFO = """MemTotal:       16384000 kB
MemFree:         1024000 kB
MemAvailable:    8192000 kB
Buffers:          102400 kB
Cached:          2048000 kB
"""


def test_w2_a6_total_and_available_are_positive_integers_on_this_platform() -> None:
    info = read_memory()
    if sys.platform == "win32" or sys.platform.startswith("linux"):
        assert isinstance(info.totalBytes, int) and info.totalBytes > 0
        assert isinstance(info.availableBytes, int) and info.availableBytes > 0
        assert info.availableBytes <= info.totalBytes
    else:
        assert info == MemoryInfo(totalBytes=None, availableBytes=None)


def test_w2_a6_route_answers_the_numbers_with_a_stable_shape() -> None:
    answer = TestClient(app).get("/api/v1/system/memory")
    assert answer.status_code == 200
    body = answer.json()
    assert set(body) == {"totalBytes", "availableBytes"}
    if sys.platform == "win32" or sys.platform.startswith("linux"):
        assert isinstance(body["totalBytes"], int) and body["totalBytes"] > 0
        assert (isinstance(body["availableBytes"], int)
                and 0 < body["availableBytes"] <= body["totalBytes"])


def test_w2_a6_null_fallback_on_another_platform_and_on_a_failed_reading(monkeypatch) -> None:
    monkeypatch.setattr(sysinfo.sys, "platform", "darwin")
    assert read_memory() == MemoryInfo(totalBytes=None, availableBytes=None)
    monkeypatch.setattr(sysinfo.sys, "platform", "linux")

    def unreadable(*_args, **_kwargs):
        raise OSError("no /proc here")

    monkeypatch.setattr(sysinfo.Path, "read_text", unreadable)
    assert read_memory() == MemoryInfo(totalBytes=None, availableBytes=None)
    monkeypatch.setattr(sysinfo, "read_memory", lambda: MemoryInfo())
    answer = TestClient(app).get("/api/v1/system/memory")
    assert (answer.status_code == 200
            and answer.json() == {"totalBytes": None, "availableBytes": None})


def test_w2_a6_meminfo_is_read_in_bytes_with_the_old_kernel_estimate() -> None:
    assert parse_meminfo(MEMINFO) == MemoryInfo(
        totalBytes=16384000 * 1024, availableBytes=8192000 * 1024)
    old = "\n".join(
        line for line in MEMINFO.splitlines() if not line.startswith("MemAvailable")) + "\n"
    estimate = (1024000 + 102400 + 2048000) * 1024
    assert parse_meminfo(old) == MemoryInfo(totalBytes=16384000 * 1024, availableBytes=estimate)
    assert parse_meminfo("") == MemoryInfo()
    assert parse_meminfo("MemTotal: lots\nMemAvailable: 5 kB\n") == MemoryInfo()
    assert parse_meminfo("MemTotal: 10 kB\nMemAvailable: 99 kB\n").availableBytes == 10 * 1024
