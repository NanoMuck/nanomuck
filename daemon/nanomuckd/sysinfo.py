"""Memory figures of the machine, for the waveform viewer's memory budget.

``GET /api/v1/system/memory`` answers ``{"totalBytes": n, "availableBytes": n}`` so the viewer
can size the one memory budget it shares between documents (docs/WAVEFORM_V2.md 5.11, PRF-05):
12.5 % of the available RAM, clamped to 512 MiB and 2 GiB. Windows reads
``GlobalMemoryStatusEx`` through ``ctypes``, Linux reads ``/proc/meminfo`` and every other
platform (or any failure) answers ``null`` for both numbers, which the viewer takes as
"no route" and falls back to the browser's ``navigator.deviceMemory``. Nothing here starts a
process, touches a project or writes anything.
"""

from __future__ import annotations

import sys
from pathlib import Path

from fastapi import APIRouter
from pydantic import BaseModel

MEMINFO = Path("/proc/meminfo")


class MemoryInfo(BaseModel):
    """Physical memory in bytes; both are ``None`` where the platform offers no reading."""

    totalBytes: int | None = None
    availableBytes: int | None = None


def parse_meminfo(text: str) -> MemoryInfo:
    """``MemTotal`` and ``MemAvailable`` (kB in the file) of a ``/proc/meminfo`` text, as bytes.

    Kernels before 3.14 have no ``MemAvailable``; the sum of free, buffers and cached memory is
    the usual estimate. A text without ``MemTotal`` gives ``None`` for both numbers.
    """
    fields: dict[str, int] = {}
    for line in text.splitlines():
        name, _, rest = line.partition(":")
        parts = rest.split()
        if parts and parts[0].isdigit():
            fields[name.strip()] = int(parts[0]) * (
                1024 if len(parts) > 1 and parts[1].lower() == "kb" else 1)
    total = fields.get("MemTotal")
    if not total or total <= 0:
        return MemoryInfo()
    available = fields.get("MemAvailable")
    if available is None:
        available = sum(fields.get(key, 0) for key in ("MemFree", "Buffers", "Cached"))
    return MemoryInfo(totalBytes=total, availableBytes=max(0, min(available, total)))


def _windows_memory() -> MemoryInfo:
    import ctypes

    class MemoryStatusEx(ctypes.Structure):
        _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("sullAvailExtendedVirtual", ctypes.c_ulonglong)]

    status = MemoryStatusEx()
    status.dwLength = ctypes.sizeof(MemoryStatusEx)
    if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):  # type: ignore[attr-defined]
        return MemoryInfo()
    return MemoryInfo(totalBytes=int(status.ullTotalPhys), availableBytes=int(status.ullAvailPhys))


def read_memory() -> MemoryInfo:
    """The machine's memory now. Never raises: any failure answers ``None`` for both numbers."""
    try:
        if sys.platform == "win32":
            return _windows_memory()
        if sys.platform.startswith("linux"):
            return parse_meminfo(MEMINFO.read_text(encoding="ascii", errors="replace"))
    except (OSError, ValueError, AttributeError):
        pass
    return MemoryInfo()


router = APIRouter()


@router.get("/api/v1/system/memory", response_model=MemoryInfo)
def system_memory() -> MemoryInfo:
    """Total and available physical memory, or nulls where the platform cannot say."""
    return read_memory()
