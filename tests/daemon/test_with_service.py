"""A question to Linux ends with the service that asked it."""

import asyncio
import ctypes
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest
from nanomuckd.runtime import with_service, wsl
from nanomuckd.runtime.with_service import ends_with_service, run_with_service

DAEMON = Path(with_service.__file__).parents[2]

pytestmark = pytest.mark.skipif(os.name != "nt", reason="Windows only: job objects")

# A service with one open question, a program that starts a second one as wsl.exe does. The
# question holds its own pipe open, so nothing but the end of the service can end it.
SERVICE = """
import subprocess, sys, time
from nanomuckd.runtime.with_service import ends_with_service
inner = "import time; time.sleep(60)"
outer = ("import subprocess, sys; p = subprocess.Popen([sys.executable, '-c', sys.argv[1]]);"
         "print(p.pid, flush=True); p.wait()")
question = subprocess.Popen([sys.executable, "-c", outer, inner], stdout=subprocess.PIPE, text=True,
                            stdin=subprocess.DEVNULL)
tied = ends_with_service(question.pid) if sys.argv[1] == "tied" else None
print(question.pid, question.stdout.readline().strip(), tied, flush=True)
sys.stdin.readline()
"""


# A service that asked Windows for its Linux systems and has no answer. Nothing real is started.
LISTING = """
import subprocess, sys
from nanomuckd.runtime import wsl
start = subprocess.Popen.__init__
asked = []
def stand_in(self, command, **options):
    start(self, [sys._base_executable, "-c", "import time; time.sleep(60)"], **options)
    asked.append((self.pid, *command))
subprocess.Popen.__init__ = stand_in
wsl.DistributionList(patience=1.5).names()
print(*asked[0], flush=True)
sys.stdin.readline()
"""


def alive(pid: int) -> bool:
    kernel32 = ctypes.WinDLL("kernel32")
    kernel32.OpenProcess.restype = ctypes.c_void_p
    kernel32.WaitForSingleObject.argtypes = (ctypes.c_void_p, ctypes.c_uint32)
    kernel32.CloseHandle.argtypes = (ctypes.c_void_p,)
    handle = kernel32.OpenProcess(0x00100000, 0, pid)
    if not handle:
        return False
    try:
        return kernel32.WaitForSingleObject(handle, 0) != 0
    finally:
        kernel32.CloseHandle(handle)


@pytest.mark.parametrize("end", ["by itself", "in the Task Manager"])
def test_an_open_question_ends_with_the_service(end: str) -> None:
    service = subprocess.Popen([sys.executable, "-c", SERVICE, "tied"], stdin=subprocess.PIPE,
                               stdout=subprocess.PIPE, text=True,
                               env={**os.environ, "PYTHONPATH": str(DAEMON)})
    outer, inner, tied = service.stdout.readline().split()
    assert tied == "True"
    # The first one may be the start program of a Python environment: it has one more in between.
    assert alive(int(outer)) and alive(int(inner))
    if end == "by itself":
        service.stdin.close()
    else:
        service.kill()
    service.wait(20)
    until = time.monotonic() + 10
    while (alive(int(outer)) or alive(int(inner))) and time.monotonic() < until:
        time.sleep(0.05)
    assert not alive(int(outer)) and not alive(int(inner))


def test_the_question_for_the_linux_systems_ends_with_the_service() -> None:
    """Seen in the real window: Linux hung, NanoMuck was closed, and ``wsl.exe --list`` stayed."""
    service = subprocess.Popen([sys.executable, "-c", LISTING], stdin=subprocess.PIPE,
                               stdout=subprocess.PIPE, text=True,
                               env={**os.environ, "PYTHONPATH": str(DAEMON)})
    question, *command = service.stdout.readline().split()
    assert command == ["wsl.exe", "--list", "--quiet"] and alive(int(question))
    service.stdin.close()
    service.wait(20)
    until = time.monotonic() + 10
    while alive(int(question)) and time.monotonic() < until:
        time.sleep(0.05)
    assert not alive(int(question))


def test_a_short_question_gives_its_answer_and_ends_after_its_time() -> None:
    python = sys._base_executable
    said = run_with_service([python, "-c", "import sys; print(sys.stdin.read() or 'empty');"
                             "print('no', file=sys.stderr); sys.exit(3)"], timeout=30)
    assert (said.returncode, said.stdout.split(), said.stderr.split()) == (3, [b"empty"], [b"no"])
    began = time.monotonic()
    with pytest.raises(subprocess.TimeoutExpired):
        run_with_service([python, "-c", "import time; time.sleep(60)"], timeout=0.5)
    assert time.monotonic() - began < 20
    with pytest.raises(OSError):
        run_with_service(["nanomuck-no-such-program.exe"], timeout=1)


def test_a_program_that_has_ended_is_no_error() -> None:
    gone = subprocess.Popen([sys.executable, "-c", ""])
    gone.wait(20)
    assert ends_with_service(0) is False
    assert ends_with_service(gone.pid) in {True, False}   # it never raises


async def test_a_question_without_an_answer_can_be_ended(monkeypatch) -> None:
    start = asyncio.create_subprocess_exec

    async def hangs(*_, **how) -> asyncio.subprocess.Process:
        # Not the start program of a Python environment: that one would leave the real one behind.
        return await start(sys._base_executable, "-c", "import time; time.sleep(60)", **how)

    monkeypatch.setattr(wsl.asyncio, "create_subprocess_exec", hangs)
    runtime = wsl.WslRuntime("not-installed")
    questions = [asyncio.create_task(runtime._capture(["yosys", "-V"], limit))
                 for limit in (None, 50)]
    while len(wsl._open) < 2:
        await asyncio.sleep(0.05)
    assert wsl.end_questions() == 2
    for code, said in await asyncio.wait_for(asyncio.gather(*questions), 10):
        assert code != 0 and said == ""
    assert wsl.end_questions() == 0, "nothing is open any more"
