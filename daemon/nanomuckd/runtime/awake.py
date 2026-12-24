"""Keeps the Linux environment awake while somebody works.

Windows ends a WSL environment about 15 seconds after its last program. Measured on one PC: the
next question then takes 2.6 seconds, after a longer rest 6.5, and 0.15 to 0.3 while Linux is awake.
So one small program, ``cat`` with an open input, stays in it while a window is open and Linux was
used in the last ten minutes. Then it goes, because an awake Linux keeps its memory.

It never wakes Linux by itself: it starts only right after a call that worked. It ends when its
input closes, and with this service in any case, and ``wsl --shutdown`` ends it like any other
program. It is no work: nothing waits for it, and no question names it.
"""

from __future__ import annotations

import contextlib
import subprocess
import threading
import time
from collections.abc import Callable, Iterator
from contextvars import ContextVar
from typing import Any

from nanomuckd.runtime.base import background_process_kwargs
from nanomuckd.runtime.with_service import ends_with_service

IDLE_SECONDS = 600.0       # after the last use
GONE_SECONDS = 30.0        # after the last window; one that is loaded again is back before
RETRY_SECONDS = 60.0       # between two tries, when it could not start or ended early
LOOK_SECONDS = 5.0
END_SECONDS = 5.0
NEVER = float("-inf")

_repeated: ContextVar[bool] = ContextVar("repeated_question", default=False)


@contextlib.contextmanager
def repeated_question(by_itself: bool = True) -> Iterator[None]:
    """The window repeats a question by itself. Nobody uses Linux then, so what is asked in here,
    and in the tasks it starts, does not keep it awake."""
    token = _repeated.set(by_itself)
    try:
        yield
    finally:
        _repeated.reset(token)


def hold_linux(distribution: str) -> subprocess.Popen[bytes]:
    process = subprocess.Popen(
        ["wsl.exe", "--distribution", distribution, "--user", "siliconbench", "--exec", "cat"],
        stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        **background_process_kwargs())
    ends_with_service(process.pid)
    return process


class Awake:
    """``used`` comes from the event loop and only leaves a note. The program is started, looked
    after and ended by a thread of its own, which is there only while there is something to do."""

    def __init__(self, start: Callable[[str], Any] = hold_linux,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self._start, self._clock = start, clock
        # How many windows are connected. The app sets it; without it nothing is ever started.
        self.windows: Callable[[], int] = lambda: 0
        self._distribution = ""
        self._used = self._seen = self._tried = NEVER
        self._due = False
        self._process: Any = None
        self._thread: threading.Thread | None = None
        self._note = threading.Lock()      # the note and the thread, never held for long
        self._busy = threading.Lock()      # the program
        self._wake = threading.Event()

    def used(self, distribution: str) -> None:
        """A call to Linux has just worked."""
        if _repeated.get() or not self.windows():
            return
        with self._note:
            now = self._clock()
            self._used = self._seen = now
            if self._process is not None or now - self._tried < RETRY_SECONDS:
                return
            self._distribution, self._due = distribution, True
        self._watch()

    def look(self) -> bool:
        """Start, keep or end the program. False: there is none to look after."""
        with self._busy:
            with self._note:
                due, self._due = self._due, False
                now = self._clock()
                if self.windows():
                    self._seen = now
                wanted = now - self._used < IDLE_SECONDS and now - self._seen < GONE_SECONDS
            if self._process is not None and self._process.poll() is not None:
                self._process = None       # wsl --shutdown, or no memory
            if not wanted:
                self._end()
            elif due and self._process is None:
                self._tried = now
                with contextlib.suppress(OSError):
                    self._process = self._start(self._distribution)
            return self._process is not None

    def stop(self) -> None:
        """Before Linux is restarted, and when the service ends. The next use may start it again."""
        with self._busy:
            with self._note:
                self._due, self._used = False, NEVER
            self._end()

    def _end(self) -> None:
        process, self._process = self._process, None
        if process is None:
            return
        self._tried = NEVER                # ended on purpose: no reason to wait
        with contextlib.suppress(OSError):
            process.stdin.close()
        try:
            process.wait(END_SECONDS)
        except subprocess.TimeoutExpired:
            process.kill()

    def _watch(self) -> None:
        with self._note:
            self._wake.set()
            if self._thread is None:
                thread = threading.Thread(target=self._keep, name="linux-awake", daemon=True)
                with contextlib.suppress(RuntimeError):      # no memory for one: the next use tries
                    thread.start()
                    self._thread = thread

    def _keep(self) -> None:
        while True:
            self._wake.clear()
            held = self.look()
            with self._note:
                if not held and not self._due:
                    self._thread = None
                    return
            self._wake.wait(LOOK_SECONDS)


awake = Awake()
