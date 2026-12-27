"""When something was last done to a file or a folder.

Of the times that Windows shows, a file keeps both when it is moved: cut and paste, or another name,
leaves the time of the last change and the time when the file was made. The disk keeps one more,
and that one a move sets as well."""

from __future__ import annotations

import ctypes
import os
from pathlib import Path

READ_ATTRIBUTES, SHARED, OPEN_EXISTING, ALSO_FOLDERS = 0x80, 7, 3, 0x02000000
SINCE_1601 = 11_644_473_600  # seconds from the beginning of Windows time to 1970


class _Times(ctypes.Structure):
    _fields_ = [("made", ctypes.c_int64), ("read", ctypes.c_int64), ("written", ctypes.c_int64),
                ("touched", ctypes.c_int64), ("attributes", ctypes.c_uint32)]


def last_touched(path: Path) -> float:
    """The newest of these times in seconds since 1970. ``OSError`` when it is not known."""
    seen = path.stat()
    newest = max(seen.st_mtime, seen.st_ctime)  # other systems show the third time as st_ctime
    return max(newest, _touched(path)) if os.name == "nt" else newest


def _touched(path: Path) -> float:
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateFileW.restype = ctypes.c_void_p
    kernel32.CreateFileW.argtypes = (ctypes.c_wchar_p, ctypes.c_uint32, ctypes.c_uint32,
                                     ctypes.c_void_p, ctypes.c_uint32, ctypes.c_uint32,
                                     ctypes.c_void_p)
    kernel32.GetFileInformationByHandleEx.argtypes = (
        ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32)
    kernel32.CloseHandle.argtypes = (ctypes.c_void_p,)
    handle = kernel32.CreateFileW(str(path), READ_ATTRIBUTES, SHARED, None, OPEN_EXISTING,
                                  ALSO_FOLDERS, None)
    if handle in (None, ctypes.c_void_p(-1).value):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        times = _Times()
        if not kernel32.GetFileInformationByHandleEx(
                handle, 0, ctypes.byref(times), ctypes.sizeof(times)):
            raise ctypes.WinError(ctypes.get_last_error())
    finally:
        kernel32.CloseHandle(handle)
    if times.touched <= 0:  # a memory stick has no such time
        raise OSError(f"The disk does not say when {path.name} was moved")
    return times.touched / 10_000_000 - SINCE_1601
