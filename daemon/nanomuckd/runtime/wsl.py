from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import subprocess
import threading
from collections.abc import Awaitable, Callable
from functools import wraps
from pathlib import Path
from time import monotonic

from nanomuckd.models import RuntimeStatus
from nanomuckd.runtime.awake import awake
from nanomuckd.runtime.base import (
    PROBE_TIME_LIMIT,
    ProcessResult,
    Runtime,
    RuntimeUnavailable,
    background_process_kwargs,
    nix_offline_reads,
    read_only_probe,
    wrapper_version_command,
)
from nanomuckd.runtime.base import version_line as _version_line
from nanomuckd.runtime.output import OutputLines, output_chunks
from nanomuckd.runtime.with_service import ends_with_service

# How long to wait before a path is asked for again, in seconds.
PATH_RETRY_PAUSES = (0.5, 2.0, 5.0)
# For WslRuntime.look: every argument is a letter (file, folder, text) and a path, every answer the
# letter and the number of the argument. No double quotes: they would pass two command lines.
LOOK = (
    "set -f; IFS=; i=0; for p; do case $p in "
    "f*) [ -f ${p#f} ] && echo f$i;; "
    "d*) [ -d ${p#d} ] && echo d$i;; "
    "t*) [ -r ${p#t} ] && echo t$i && head -c 65536 ${p#t} | "
    "while read -r l || [ x$l != x ]; do printf 't%s %s\\n' $i $l; done;; "
    "esac; i=$((i+1)); done; true"
)
# For WslRuntime.tool_is_there, without double quotes for the same reason.
IS_THERE = "set -f; IFS=; command -v $1 >/dev/null 2>&1 && echo there || echo gone"


def _decode_windows_output(data: bytes) -> str:
    if b"\x00" in data:
        return data.decode("utf-16-le", errors="replace").replace("\ufeff", "")
    return data.decode(errors="replace")


class QuestionLoop:
    """An event loop in a thread of its own, for the short questions to Linux.

    asyncio starts a program on the loop that asks for it, and Windows needs up to a second for
    one wsl.exe while memory is short. On the loop of the service the questions about ten tools
    held every other request for ten seconds.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._loop: asyncio.AbstractEventLoop | None = None

    def runs(self, method):  # noqa: ANN001, ANN201
        @wraps(method)
        async def asked(*args, **kwargs):  # noqa: ANN002, ANN003, ANN202
            with self._lock:
                if self._loop is None:
                    self._loop = asyncio.new_event_loop()
                    threading.Thread(target=self._loop.run_forever, name="wsl-questions",
                                     daemon=True).start()
            return await asyncio.wrap_future(
                asyncio.run_coroutine_threadsafe(method(*args, **kwargs), self._loop))

        return asked


_questions = QuestionLoop()
log = logging.getLogger("uvicorn.error")


class DistributionList:
    """The Linux distributions Windows has installed, asked for in the background.

    A PC that is short of memory needs several seconds for ``wsl.exe --list``. No answer is not the
    answer "nothing is installed": after ``patience`` the caller gets the last known list, or None,
    while the question goes on and its answer serves the next caller.
    """

    def __init__(self, patience: float = 2, limit: float = 60, fresh: float = 5) -> None:
        self._patience, self._limit, self._fresh = patience, limit, fresh
        self._lock = threading.Lock()
        self._names: list[str] | None = None
        self._read_at = self._gave_up_at = float("-inf")
        self._pending: threading.Event | None = None
        # Called when the list is another one than before, also when it is the first. And when
        # Windows did not answer and nothing is known yet: whoever shows that then asks again.
        self.changed: Callable[[], None] = lambda: None

    def _asked(self) -> threading.Event | None:
        """The question that is under way, a new one if need be. None: the answer is fresh."""
        if monotonic() - self._read_at < self._fresh:
            return None
        if self._pending is None:
            self._pending = threading.Event()
            threading.Thread(target=self._ask, args=(self._pending,), name="wsl-list",
                             daemon=True).start()
        return self._pending

    def names(self) -> list[str] | None:
        with self._lock:
            pending = self._asked()
            if pending is None:
                return self._names
            waited = monotonic() - self._gave_up_at < self._fresh
        # One wait for each question is enough: callers must not queue up behind a slow WSL.
        if not pending.wait(0 if waited else self._patience):
            with self._lock:
                if not waited:
                    self._gave_up_at = monotonic()
        with self._lock:
            return self._names

    def last(self) -> list[str] | None:
        """The last answer, at once. An old one is asked for again, and nobody waits for it."""
        with self._lock:
            self._asked()
            return self._names

    def known(self) -> list[str] | None:
        """The last answer, however old; Windows is asked only when there has been none."""
        with self._lock:
            if self._names is not None:
                return self._names
        return self.names()

    def lists(self, name: str) -> bool:
        """Whether the last answer has this name in it. Asks nobody."""
        with self._lock:
            return name.casefold() in {known.casefold() for known in self._names or ()}

    def _ask(self, done: threading.Event) -> None:
        names: list[str] | None = None
        try:
            result = subprocess.run(
                ["wsl.exe", "--list", "--quiet"],
                check=False, stdin=subprocess.DEVNULL,
                capture_output=True,
                timeout=self._limit,
                **background_process_kwargs(),
            )
            names = [] if result.returncode != 0 else [
                line.strip()
                for line in _decode_windows_output(result.stdout).splitlines()
                if line.strip()
            ]
        except subprocess.TimeoutExpired:
            pass  # still no answer: what was known stays
        except OSError:
            names = []  # there is no wsl.exe
        finally:
            with self._lock:
                other = self._names is None or names not in (None, self._names)
                if names is not None:
                    self._names, self._read_at = names, monotonic()
                self._gave_up_at = float("-inf")
                self._pending = None
            done.set()
            if other:
                self.changed()


# One for the process: every WslRuntime asks Windows the same question.
_distributions = DistributionList()

# The questions to Linux that have no answer yet, of every WslRuntime.
_open: dict[int, asyncio.subprocess.Process] = {}


class FirstQuestion:
    """One small question before all others, when Linux may be asleep.

    Seen on one busy PC (24 December 2026, WSL 3.0.5): now and then Linux, shortly after nobody had
    used it, answered none of the questions of a window that had just opened, nor any later one,
    until all of them were ended. Why is not known; it could not be repeated on purpose. So the
    others wait for the answer to this one. It does nothing, so it can be ended and asked again; a
    question about a tool may be building its environment and can not.
    """

    FRESH = 8.0                            # Linux has just answered: it is awake
    PATIENCE = (40.0, 60.0)                # a slow PC took 28 to start Linux; then the last

    def __init__(self) -> None:
        self._answered = self._ended = float("-inf")
        self._asking: asyncio.Task[bool] | None = None

    def answered(self, asked: float) -> None:
        """A question from that moment has come back. An error is an answer, too: Linux, or
        Windows for it, said something. One that ``end`` ended is none."""
        if self._ended < asked:
            self._answered = monotonic()

    def end(self) -> None:
        """Whoever waits now is told that there is no answer."""
        self._ended = monotonic()

    async def awake(self, start: Callable[[], Awaitable[asyncio.subprocess.Process]]) -> bool:
        """Wait until Linux answers. False: the questions were ended meanwhile."""
        if monotonic() - self._answered < self.FRESH:
            return True
        if self._asking is None or self._asking.done():
            self._asking = asyncio.create_task(self._ask(start))
        # Shielded: one that stops waiting does not end the question of the others.
        return await asyncio.shield(self._asking)

    async def _ask(self, start: Callable[[], Awaitable[asyncio.subprocess.Process]]) -> bool:
        began, tries = monotonic(), 0
        while self._ended < began:
            process = await start()
            _open[id(process)] = process
            try:
                await asyncio.wait_for(process.wait(),
                                       self.PATIENCE[min(tries, len(self.PATIENCE) - 1)])
            except TimeoutError:
                with contextlib.suppress(ProcessLookupError):
                    process.kill()
                await process.wait()
                tries += 1
                log.warning("Linux gave no answer. It is asked again (%d).", tries)
                continue
            finally:
                _open.pop(id(process), None)
            self.answered(began)
            return self._ended < began     # after an error the others say what it is
        return False


first_question = FirstQuestion()


def end_questions() -> int:
    """End every question to Linux that has no answer yet; whoever asked is told "no answer". For
    a stop while Linux hangs: a run that is only starting waits for these answers without a limit.
    The run of a tool is not touched."""
    first_question.end()
    asked = tuple(_open.values())
    for process in asked:
        with contextlib.suppress(ProcessLookupError):
            process.kill()
    return len(asked)


DISTRIBUTION = "NanoMuck"
# The program had these names before (0.5.0-rc.4, and until 0.5.0-rc.3), and so has the Linux
# environment it set up then. That environment goes on being used when there is none with the new
# name: the chip tools in it are many gigabytes, and nothing inside it depends on the name.
EARLIER_DISTRIBUTIONS = ("Wafersmith", "SiliconBench")


def managed_distribution(installed: list[str] | None) -> str:
    """The name of the managed Linux environment among those Windows lists."""
    known = {name.casefold() for name in installed or ()}
    return next((name for name in (DISTRIBUTION, *EARLIER_DISTRIBUTIONS)
                 if name.casefold() in known), DISTRIBUTION)


class WslRuntime(Runtime):
    def __init__(self, distribution: str | None = None) -> None:
        # A name that was asked for is used as it is; no other environment stands in for it.
        self._asked_for = distribution or os.environ.get("NANOMUCK_WSL_DISTRO") or None

    @property
    def distribution(self) -> str:
        return self._asked_for or managed_distribution(_distributions.known())

    def status(self) -> RuntimeStatus:
        return self._status(_distributions.names())

    def known_status(self) -> RuntimeStatus:
        return self._status(_distributions.last())

    def on_change(self, changed: Callable[[], None]) -> None:
        _distributions.changed = changed

    def _status(self, names: list[str] | None) -> RuntimeStatus:
        distribution = self._asked_for or managed_distribution(names)
        if names is None:
            return RuntimeStatus(
                type="wsl",
                status="unknown",
                detail=(
                    f"Windows has not said yet whether '{distribution}' is installed: this PC "
                    "is busy or WSL is starting. NanoMuck keeps asking; try again in a moment."
                ),
            )
        installed = distribution.casefold() in {name.casefold() for name in names}
        return RuntimeStatus(
            type="wsl",
            status="available" if installed else "not_configured",
            detail=(
                "The Linux environment is ready."
                if installed
                else (
                    f"Managed WSL2 distribution '{distribution}' is not installed. "
                    "Open Runtime Setup to install it at a location you choose."
                )
            ),
        )

    def default_pdk_root(self) -> str:
        return os.environ.get("NANOMUCK_PDK_ROOT", "/opt/siliconbench/pdks")

    def _worked(self) -> None:
        """Linux has just done something for somebody, so it is awake and may stay so."""
        if _distributions.lists(self.distribution):
            awake.used(self.distribution)

    @_questions.runs
    async def _capture(self, command: list[str], limit: float | None = None) -> tuple[int, str]:
        try:
            if not await asyncio.wait_for(
                    first_question.awake(
                        lambda: self._question(["true"], asyncio.subprocess.DEVNULL)),
                    limit):
                return -1, ""
        except TimeoutError:
            return -1, ""
        process = await self._question(command, asyncio.subprocess.PIPE)
        _open[id(process)] = process
        try:
            return await self._answer(process, limit)
        finally:
            _open.pop(id(process), None)

    async def _question(self, command: list[str], output: int) -> asyncio.subprocess.Process:
        process = await asyncio.create_subprocess_exec(
            "wsl.exe",
            "--distribution",
            self.distribution,
            "--user",
            "siliconbench",
            "--exec",
            *command,
            stdin=asyncio.subprocess.DEVNULL, stdout=output,
            stderr=asyncio.subprocess.STDOUT,
            **background_process_kwargs(),
        )
        ends_with_service(process.pid)
        return process

    async def _answer(self, process: asyncio.subprocess.Process,
                      limit: float | None) -> tuple[int, str]:
        asked = monotonic()
        if limit is None:
            # As in 0.5.0-beta.1: no limit, and a caller that stops waiting leaves the command
            # running (a first `nix develop` can then finish and the next check is quick), as long
            # as this service lives.
            output, _ = await process.communicate()
        else:
            try:
                output, _ = await asyncio.wait_for(process.communicate(), limit)
            except (TimeoutError, asyncio.CancelledError) as error:
                with contextlib.suppress(ProcessLookupError):
                    process.kill()
                if isinstance(error, asyncio.CancelledError):
                    raise
                await process.wait()
                return -1, ""
        first_question.answered(asked)
        if process.returncode == 0:
            self._worked()
        return process.returncode or 0, _decode_windows_output(output).strip()

    async def tool_version(self, executable: str) -> str | None:
        if (await asyncio.to_thread(self.status)).status != "available":
            return None
        command = read_only_probe(wrapper_version_command(executable))
        # With the offline reads the Linux side stops itself at PROBE_TIME_LIMIT; the margin
        # covers starting WSL.
        limit = PROBE_TIME_LIMIT + 15 if nix_offline_reads() else None
        returncode, output = await self._capture(command, limit)
        return _version_line(output) if returncode == 0 else None

    async def tool_is_there(self, executable: str) -> bool | None:
        status = (await asyncio.to_thread(self.status)).status
        if status != "available":
            return None if status == "unknown" else False
        returncode, output = await self._capture(["sh", "-c", IS_THERE, "nanomuck", executable], 15)
        said = output.splitlines()[-1].strip() if returncode == 0 and output else ""
        return {"there": True, "gone": False}.get(said)

    async def path_is_file(self, path: str) -> bool:
        returncode, _ = await self._capture(["test", "-f", path])
        return returncode == 0

    async def path_is_dir(self, path: str) -> bool:
        returncode, _ = await self._capture(["test", "-d", path])
        return returncode == 0

    async def look(self, files: list[str], folders: list[str],
                   texts: list[str]) -> tuple[set[str], dict[str, str]]:
        # One start of wsl.exe takes up to a second on a small PC, and they wait for each other:
        # 25 questions about the process kits took 27 seconds.
        asked = [*(f"f{path}" for path in files), *(f"d{path}" for path in folders),
                 *(f"t{path}" for path in texts)]
        returncode, output = await self._capture(["sh", "-c", LOOK, "look", *asked])
        if returncode != 0:
            return await super().look(files, folders, texts)
        there: set[str] = set()
        read: dict[str, str] = {}
        for line in output.splitlines():
            kind, text, rest = line.partition(" ")
            if not (kind[:1] in "fdt" and kind[1:].isdigit() and int(kind[1:]) < len(asked)):
                continue
            path = asked[int(kind[1:])][1:]
            if kind[0] == "t":
                read[path] = read.get(path, "") + (rest + "\n" if text else "")
            else:
                there.add(path)
        return there, read

    async def spawn(self, command: list[str], cwd: Path) -> asyncio.subprocess.Process:
        if self.status().status != "available":
            raise RuntimeUnavailable(self.status().detail)
        linux_cwd = await self._linux_path(cwd)
        return await asyncio.create_subprocess_exec(
            "wsl.exe", "--distribution", self.distribution, "--user", "siliconbench",
            "--cd", linux_cwd, "--exec", *command,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
            **background_process_kwargs(),
        )

    async def read_text(self, path: str, limit: int = 65536) -> str | None:
        returncode, output = await self._capture(["head", "-c", str(limit), path])
        return output if returncode == 0 else None

    async def _linux_path(self, path: Path) -> str:
        # Only a question, so it can be asked again. On a busy PC it failed once, for a reason that
        # was not recorded, and that ended a whole chip build.
        reason = ""
        for pause in (*PATH_RETRY_PAUSES, None):
            returncode, output = await self._capture(
                ["wslpath", "-a", "-u", str(path.resolve())])
            if returncode == 0 and output:
                return output.splitlines()[-1]
            reason = output.splitlines()[-1][:300] if output else f"exit code {returncode}"
            if pause is not None:
                await asyncio.sleep(pause)
        raise RuntimeUnavailable(f"Cannot map Windows path into WSL: {path} ({reason})")

    async def run(
        self,
        command: list[str],
        cwd: Path,
        on_output: Callable[[str], Awaitable[None]],
        cancel: asyncio.Event,
    ) -> ProcessResult:
        if self.status().status != "available":
            raise RuntimeUnavailable(self.status().detail)
        linux_cwd = await self._linux_path(cwd)
        process = await asyncio.create_subprocess_exec(
            "wsl.exe",
            "--distribution",
            self.distribution,
            "--user",
            "siliconbench",
            "--cd",
            linux_cwd,
            "--exec",
            *command,
            stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
            **background_process_kwargs(),
        )
        output = OutputLines()
        async for data in output_chunks(process, cancel):
            for message in output.feed(data):
                await on_output(_decode_windows_output(message).rstrip())
        if cancel.is_set():
            if process.returncode is None:
                process.terminate()
            await process.wait()
            return ProcessResult(returncode=process.returncode or -1, cancelled=True)
        for message in output.finish():
            await on_output(_decode_windows_output(message).rstrip())
        returncode = await process.wait()
        if returncode == 0:
            self._worked()
        return ProcessResult(returncode=returncode)
