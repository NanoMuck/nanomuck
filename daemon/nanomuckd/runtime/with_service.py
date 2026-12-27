"""Programs that must not outlive this service.

A question to Linux (``wsl.exe ... yosys -V``) that is still open when the service ends keeps
waiting. Twenty of them, from a window that was closed right after it opened, held Linux for
minutes on a PC with little memory: no other program there got an answer until they were ended.

Windows closes a job object with the last process that holds it, also when that one crashes or is
ended in the Task Manager, and ends the programs in it. The ``wsl.exe`` that is started here starts
a second one, and both end, with the program inside Linux.
"""

from __future__ import annotations

import ctypes
import os
import subprocess
import threading
from typing import Any

KILL_ON_JOB_CLOSE = 0x2000
EXTENDED_LIMITS = 9                  # JobObjectExtendedLimitInformation
SET_QUOTA_AND_TERMINATE = 0x0101

_lock = threading.Lock()
_job: int | None = None              # held until the process ends, never closed here


class _Basic(ctypes.Structure):
    _fields_ = [("PerProcessUserTimeLimit", ctypes.c_int64),
                ("PerJobUserTimeLimit", ctypes.c_int64),
                ("LimitFlags", ctypes.c_uint32), ("MinimumWorkingSetSize", ctypes.c_size_t),
                ("MaximumWorkingSetSize", ctypes.c_size_t), ("ActiveProcessLimit", ctypes.c_uint32),
                ("Affinity", ctypes.c_size_t), ("PriorityClass", ctypes.c_uint32),
                ("SchedulingClass", ctypes.c_uint32)]


class _Extended(ctypes.Structure):
    _fields_ = [("Basic", _Basic), ("IoInfo", ctypes.c_uint64 * 6),
                ("ProcessMemoryLimit", ctypes.c_size_t), ("JobMemoryLimit", ctypes.c_size_t),
                ("PeakProcessMemoryUsed", ctypes.c_size_t), ("PeakJobMemoryUsed", ctypes.c_size_t)]


def _windows():  # noqa: ANN202
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateJobObjectW.restype = ctypes.c_void_p
    kernel32.CreateJobObjectW.argtypes = (ctypes.c_void_p, ctypes.c_wchar_p)
    kernel32.SetInformationJobObject.argtypes = (
        ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32)
    kernel32.OpenProcess.restype = ctypes.c_void_p
    kernel32.OpenProcess.argtypes = (ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32)
    kernel32.AssignProcessToJobObject.argtypes = (ctypes.c_void_p, ctypes.c_void_p)
    kernel32.CloseHandle.argtypes = (ctypes.c_void_p,)
    return kernel32


def ends_with_service(pid: int) -> bool:
    """Tie the program ``pid``, just started, to this process. False: Windows did not allow it,
    and the program ends by itself, as before."""
    global _job
    if os.name != "nt":
        return False
    kernel32 = _windows()
    with _lock:
        if _job is None:
            job = kernel32.CreateJobObjectW(None, None)
            limits = _Extended()
            limits.Basic.LimitFlags = KILL_ON_JOB_CLOSE
            if not job or not kernel32.SetInformationJobObject(
                    job, EXTENDED_LIMITS, ctypes.byref(limits), ctypes.sizeof(limits)):
                return False
            _job = job
    process = kernel32.OpenProcess(SET_QUOTA_AND_TERMINATE, 0, pid)
    if not process:
        return False                 # it has ended already
    try:
        return bool(kernel32.AssignProcessToJobObject(_job, process))
    finally:
        kernel32.CloseHandle(process)


def run_with_service(command: list[str], timeout: float,
                     **options: Any) -> subprocess.CompletedProcess[bytes]:
    """``subprocess.run`` for a short question that must not outlive this service: the question
    to Windows for its Linux systems hangs, too, when Linux hangs."""
    with subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, **options) as process:
        ends_with_service(process.pid)
        try:
            output, errors = process.communicate(timeout=timeout)
        except BaseException:           # the time is over: as in subprocess.run
            process.kill()
            process.communicate()
            raise
    return subprocess.CompletedProcess(command, process.returncode, output, errors)
