"""How long this service lives.

The desktop program starts the service and tells it when a window opens and closes. The service
then ends itself, because only it can say without a gap whether something still runs:

* nothing runs: it ends now, and its launcher tidies the folder it unpacked;
* work runs: it finishes it, also what waits, and ends afterwards ("finish"), or it cancels the
  work through its own managers first ("stop", only after the person chose it);
* the program is gone without a word (a crash, the Task Manager): the service sees that the process
  has ended and does the same as for "finish".

A service that was started by hand, in a terminal or by a script, is never ended by a window.

Three things hold it, each one alone: a living desktop program, an open connection of a window, and
work. Nothing here goes by the connection alone: a window that is minimised or a PC that slept
drops it.
"""

from __future__ import annotations

import asyncio
import ctypes
import logging
import os
import signal
import threading
import time
from collections.abc import Awaitable, Callable, Iterable
from typing import Any, Literal, Protocol

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from nanomuckd.experiments.service import _pid_alive
from nanomuckd.models import ProjectInfo
from nanomuckd.updates.activity import ACTIVE_JOB, ActivityMonitor, Reason

# The process number of the desktop program, set for the service it starts
# (src-tauri/src/launch_trust.rs).
SHELL_PID = "NANOMUCK_SHELL_PID"
# What an open terminal and the tool in NanoMuck's own tab do not do: hold the service.
KEEPS = frozenset({"job", "pipeline", "toolchain_install", "runtime_setup", "unknown"})
LOOK_SECONDS = 5.0
LOOKS = 3                  # so many looks in a row without a program, a window and work
SOCKET_SECONDS = 2.0       # the connection of a window that has just closed needs a moment
STOP_SECONDS = 660.0       # a cancelled chip build brings its finished steps into the project first
ANSWER_SECONDS = 20.0      # a stop waits so long for Linux to answer a run that only starts
END_SECONDS = 20.0         # then the process ends hard, whatever still holds it

State = Literal["ending", "stopping", "finishing", "in_use", "not_ours"]
Work = Literal["finish", "stop"]

log = logging.getLogger("uvicorn.error")


def first_shell() -> int | None:
    """Taken out of the environment: a terminal or a tool this service starts must not inherit
    it. Without a number the service was started by hand."""
    text = os.environ.pop(SHELL_PID, "")
    return int(text) if text.isascii() and text.isdigit() and int(text) > 0 else None


class ShellProcess:
    """One desktop program. On Windows the process is held open, so a number that Windows gives to
    another program later cannot be taken for it. In doubt it lives: staying does no harm."""

    def __init__(self, pid: int) -> None:
        self.pid = pid
        self._handle: Any = None
        self._gone = False
        if os.name != "nt":
            return
        self._kernel32 = kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.OpenProcess.restype = ctypes.c_void_p
        kernel32.OpenProcess.argtypes = (ctypes.c_ulong, ctypes.c_int, ctypes.c_ulong)
        kernel32.WaitForSingleObject.argtypes = (ctypes.c_void_p, ctypes.c_ulong)
        kernel32.WaitForSingleObject.restype = ctypes.c_ulong
        kernel32.CloseHandle.argtypes = (ctypes.c_void_p,)
        self._handle = kernel32.OpenProcess(0x00100000, 0, pid)          # SYNCHRONIZE
        self._gone = not self._handle and not _pid_alive(pid)

    def alive(self) -> bool:
        if self._gone:
            return False
        if self._handle:
            return self._kernel32.WaitForSingleObject(self._handle, 0) != 0     # 0: it has ended
        return _pid_alive(self.pid)

    def close(self) -> None:
        if self._handle:
            self._kernel32.CloseHandle(self._handle)
            self._handle = None
        self._gone = True


class ServiceLife:
    def __init__(
        self,
        monitor: ActivityMonitor,
        shell: int | None,
        *,
        windows: Callable[[], int],
        outside_tools: Callable[[], Iterable[str]],
        stop_work: Callable[[], Awaitable[None]],
        end_process: Callable[[], None],
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self.managed = shell is not None
        self._monitor = monitor
        self._shells = {shell: ShellProcess(shell)} if shell is not None else {}
        self._windows = windows
        self._outside_tools = outside_tools
        self._stop_work = stop_work
        self._end_process = end_process
        self._sleep = sleep
        self._ending = False
        self._stops: set[asyncio.Task[None]] = set()
        self._quiet = 0

    @property
    def state(self) -> Literal["running", "ending"]:
        return "ending" if self._ending else "running"

    def holds(self) -> list[Reason]:
        """The work that keeps the service. A tool in a window of its own counts: the person sees
        that window and may have a drawing in it."""
        reasons = self._monitor.report().reasons
        outside = set(self._outside_tools())
        return [reason for reason in reasons
                if reason.kind in KEEPS or (reason.kind == "native_tool" and reason.id in outside)]

    def register(self, pid: int) -> None:
        """A window uses this service. One that comes while the service ends has to wait for the
        port and start its own."""
        if self._ending or not self.managed:
            return
        if pid not in self._shells:
            self._shells[pid] = ShellProcess(pid)
        self._quiet = 0

    async def end(self, pid: int, work: Work, connected: int = 0) -> State:
        """The desktop program ``pid`` closes its window. Before an update it says so while the
        window is still ``connected``."""
        if not self.managed:
            return "not_ours"
        shell = self._shells.pop(pid, None)
        if shell is not None:
            shell.close()
        if work == "stop" and not self._ending and self.holds():
            # At once, whatever follows: the person chose it.
            task = asyncio.create_task(self._stop())
            self._stops.add(task)
            task.add_done_callback(self._stops.discard)
            await asyncio.sleep(0)         # is there nothing it may stop, it is done after this
        waited = 0.0
        while (self._windows() > connected and not self._other_shell()
               and waited < SOCKET_SECONDS):
            await self._sleep(0.1)
            waited += 0.1
        if self._ending:
            return "ending"
        if self._other_shell() or self._windows() > connected:
            return "in_use"
        if self._stopping():
            return "stopping"
        return "ending" if self._end_if_idle() else "finishing"

    async def watch(self) -> None:
        """For the program that ended without a word and for the work that is finished later. It
        counts looks and not time, so a PC that slept is no surprise."""
        while self.managed and not self._ending:
            await self._sleep(LOOK_SECONDS)
            try:
                self._look()
            except Exception:
                log.exception("The service could not look whether it is still needed")
                self._quiet = 0

    def _look(self) -> None:
        idle = not self._used() and not self._stopping() and not self.holds()
        self._quiet = self._quiet + 1 if idle else 0
        if self._quiet >= LOOKS:
            self._end_if_idle()

    async def _stop(self) -> None:
        try:
            await self._stop_work()
        except Exception:
            log.exception("Not everything that runs could be stopped")
        if not self._stopping() and not self._used():
            self._end_if_idle()

    def _stopping(self) -> bool:
        """A stop is going on (inside one: another one)."""
        me = asyncio.current_task()
        return any(task is not me and not task.done() for task in self._stops)

    def _other_shell(self) -> bool:
        for pid, shell in tuple(self._shells.items()):
            if not shell.alive():
                shell.close()
                del self._shells[pid]
        return bool(self._shells)

    def _used(self) -> bool:
        return self._other_shell() or self._windows() > 0

    def _end_if_idle(self) -> bool:
        """The last decision. There is no ``await`` between the question and the answer, so work
        that came in the last moment wins."""
        if self._ending:
            return True
        if self.holds():
            return False
        self._ending = True
        log.info("The window is closed and nothing runs: the service ends.")
        # The answer to the desktop program goes out first.
        asyncio.get_running_loop().call_later(0.2, self._end_process)
        return True


# --------------------------------------------------------------------------- what the parts do


class Manager(Protocol):
    _jobs: dict[str, Any]

    async def cancel(self, job_id: str) -> Any: ...


async def stop_all(
    *,
    pipelines: Any,
    experiments: Any,
    managers: Callable[[], Iterable[Manager]],
    installs: Iterable[Any] = (),
    limit: float = STOP_SECONDS,
    end_questions: Callable[[], Any] = lambda: None,
    patience: float = ANSWER_SECONDS,
    test_lists: Any = None,
) -> None:
    """Cancel what runs now and wait until it has ended. Lists of tests, pipelines and experiments
    first: they would otherwise start their next job. A tool installation is never stopped. What a
    window starts after this moment is not touched. A run that is only starting still asks Linux for
    its tools; when Linux hangs, no answer comes, so after ``patience`` its questions are ended."""
    keep = [item for item in installs if item is not None]

    async def ask(cancel: Awaitable[Any], what: str) -> None:
        try:
            await cancel
        except Exception:                  # one that fails does not keep the others running
            log.exception("%s could not be stopped", what)

    def jobs() -> dict[str, Manager]:
        found: dict[str, Manager] = {}
        for manager in managers():
            if any(manager is other for other in keep):
                continue
            found.update((job.id, manager) for job in tuple(manager._jobs.values())  # noqa: SLF001
                         if job.status in ACTIVE_JOB and str(job.kind) != "toolchain_install")
            # One that is only just beginning has its id already and keeps the cancel.
            found.update((job_id, manager) for job_id in getattr(manager, "_starting", ()))
        return found

    lists = set(test_lists.live_ids()) if test_lists is not None else set()
    runs = set(pipelines.live_ids())
    records = [record for record in tuple(experiments._records.values())  # noqa: SLF001
               if experiments.is_live(record.id)]
    asked = set(jobs())
    for list_id in sorted(lists):
        await ask(test_lists.cancel(list_id), list_id)
    for run_id in sorted(runs):
        await ask(pipelines.cancel(run_id), run_id)
    for record in records:
        project = ProjectInfo(root=record.projectRoot, descriptorPath=record.descriptorPath,
                              descriptor={})
        await ask(experiments.cancel(project, record.id), record.id)
    for job_id, manager in jobs().items():
        if job_id in asked:
            await ask(manager.cancel(job_id), job_id)
    until = time.monotonic() + limit
    ran = time.monotonic()
    while time.monotonic() < until:
        now = jobs()
        if any(job_id not in getattr(manager, "_starting", ()) for job_id, manager in now.items()):
            ran = time.monotonic()         # a real run: it brings its finished steps in first
        elif time.monotonic() - ran > patience:
            end_questions()                # again and again: a start asks one after the other
        # The job an experiment was creating while it was cancelled.
        for record in records:
            for job_id in {item.jobId for item in record.candidates if item.jobId in now} - asked:
                asked.add(job_id)
                await ask(now[job_id].cancel(job_id), job_id)
        if (not asked & now.keys() and not runs & pipelines.live_ids()
                and not (lists and lists & test_lists.live_ids())
                and not any(experiments.is_live(record.id) for record in records)):
            return
        await asyncio.sleep(0.25)


_server: Any = None


def serve(server: Any) -> None:
    """Run uvicorn's server so that ``end_process`` can end it from the inside. The packed service
    has no console, so nothing here depends on a signal."""
    global _server
    _server = server
    try:
        server.run()
    except KeyboardInterrupt:
        pass
    if not server.started:
        raise SystemExit(3)


def end_process(limit: float = END_SECONDS) -> None:
    """The end that Ctrl+C gives: no new requests, then the terminals and the drawing tool are
    closed. A thread that hangs would hold Python for ever, so the process ends hard after
    ``limit``."""
    timer = threading.Timer(limit, os._exit, (0,))
    timer.daemon = True
    timer.start()
    if _server is not None:
        _server.should_exit = True
    else:
        signal.raise_signal(signal.SIGINT)


# -------------------------------------------------------------------------------- the two routes


class WindowRequest(BaseModel):
    pid: int = Field(gt=0, le=0xFFFFFFFF)


class EndRequest(WindowRequest):
    work: Work
    connected: int = Field(default=0, ge=0, le=16)


class WindowAnswer(BaseModel):
    managed: bool
    state: Literal["running", "ending"]


class EndAnswer(BaseModel):
    state: State
    running: list[str]


def _not_a_page(request: Request) -> None:
    """A page sends its origin with every POST and cannot leave it out."""
    if "origin" in request.headers:
        raise HTTPException(403, "Only the desktop program may ask this")


def build_service_router(life: ServiceLife) -> APIRouter:
    router = APIRouter(prefix="/api/v1/service", dependencies=[Depends(_not_a_page)])

    @router.post("/window", response_model=WindowAnswer)
    async def window(request: WindowRequest) -> WindowAnswer:
        life.register(request.pid)
        return WindowAnswer(managed=life.managed, state=life.state)

    @router.post("/end", response_model=EndAnswer)
    async def end(request: EndRequest) -> EndAnswer:
        state = await life.end(request.pid, request.work, request.connected)
        running = [] if state in {"ending", "not_ours"} else [
            reason.summary for reason in life.holds()]
        return EndAnswer(state=state, running=running)

    return router
