from __future__ import annotations

import asyncio
import os
import shlex
import subprocess
from abc import ABC, abstractmethod
from collections.abc import Awaitable, Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from functools import wraps
from pathlib import Path
from time import monotonic
from typing import Literal, TypeVar

from nanomuckd.models import RuntimeStatus

Answer = TypeVar("Answer")
# After each of these pauses, in seconds, a run asks once more for what gave no answer. Then it is
# refused. After ASK_AGAIN_LIMIT seconds nothing is asked again, however long the questions took.
ASK_AGAIN_PAUSES = (0.5, 2.0, 5.0)
ASK_AGAIN_LIMIT = 60.0


class Start:
    """What a person started, with the moment from which on it waits for the system."""

    waits_since: float | None = None


_started: ContextVar[Start | None] = ContextVar("nanomuck_started", default=None)


@contextmanager
def a_person_started() -> Iterator[None]:
    """For a run: it waits until Windows has said which Linux it has. A view does not: the window
    has only a few lines to the service, and nobody can stop a view."""
    token = _started.set(_started.get() or Start())
    try:
        yield
    finally:
        _started.reset(token)


def waits_for_the_system() -> bool:
    return _started.get() is not None


def waits_since(asked: float) -> float:
    """When the waiting of this start began: with this question, or with an earlier one. A run asks
    for several tools, one after the other, and together they wait only once."""
    start = _started.get()
    if start is None:
        return asked
    if start.waits_since is None:
        start.waits_since = asked
    return start.waits_since


class RunStopped(Exception):
    """Stop was pressed while a run waited for an answer (``stops_with_run``)."""


_stop: ContextVar[asyncio.Event | None] = ContextVar("nanomuck_stop", default=None)


def stops_with_run(method):  # noqa: ANN001, ANN201
    """For the ``run`` of an adapter: its Stop also ends the waiting in ``asked_again``. A run that
    was stopped there has no result and no fault."""
    @wraps(method)
    async def run(self, job, project, cancel, *args, **kwargs):  # noqa: ANN001, ANN002, ANN003, ANN202
        token = _stop.set(cancel)
        try:
            return await method(self, job, project, cancel, *args, **kwargs)
        except RunStopped:
            return []
        finally:
            _stop.reset(token)

    return run


async def unless_stopped(stop: asyncio.Event, asked: Awaitable[Answer]) -> Answer | None:
    """The same for a start that has no job yet: ``stop`` ends the waiting, and there is no answer
    then. Only for the question for the tools: what else is asked can be kept for other runs."""
    token = _stop.set(stop)
    try:
        return await asked
    except RunStopped:
        return None
    finally:
        _stop.reset(token)


async def _or_stop(asked: Awaitable[Answer]) -> Answer:
    if (stop := _stop.get()) is None:
        return await asked
    waits = {asyncio.ensure_future(asked), stopping := asyncio.ensure_future(stop.wait())}
    try:
        done, _ = await asyncio.wait(waits, return_when=asyncio.FIRST_COMPLETED)
        if stopping in done:
            raise RunStopped
        return done.pop().result()
    finally:
        for waiting in waits:
            waiting.cancel()


async def asked_again(runtime: Runtime, ask: Callable[[], Awaitable[Answer]],
                      silent: Callable[[Answer], bool]) -> Answer:
    """The answer to a small question to Linux. In what ``a_person_started`` one without an answer
    is asked again: on a busy PC a question fails now and then, and the next one does not. Never in
    a view, and never after the questions were ended or while Windows has not said that there is a
    Linux. A question is not ended here: each has its own limit, or none (``tool_version``)."""
    began = monotonic()
    answer = await _or_stop(ask())
    for pause in ASK_AGAIN_PAUSES if waits_for_the_system() else ():
        if (not silent(answer) or monotonic() - began >= ASK_AGAIN_LIMIT
                or runtime.known_status().status != "available"):
            break
        await _or_stop(asyncio.sleep(pause))
        if runtime.questions_ended(began):
            break
        answer = await _or_stop(ask())
    if silent(answer) and (stop := _stop.get()) and stop.is_set():
        raise RunStopped
    return answer


def background_process_kwargs() -> dict[str, int]:
    """Keep background tools attached to the IDE instead of flashing consoles."""
    if os.name != "nt":
        return {}
    return {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)}


# The read-only checks (a version probe when a panel opens, the LibreLane catalogue, the chip
# planner's reading of the core's ports) can be told not to start a download or a build and to give
# up after a time limit. Opt-in: NANOMUCK_NIX_OFFLINE_READS=1. These settings have not been
# checked on a real managed runtime, where they could report the tools of a healthy installation as
# missing, so without the opt-in the checks run Nix and are timed as in 0.5.0-beta.1. What keeps a
# project's own code from running in them does not depend on this setting.
NIX_OFFLINE_READS_VARIABLE = "NANOMUCK_NIX_OFFLINE_READS"
# The managed runtime's tools are wrappers around `nix develop`; these settings make Nix fail
# instead. Explicit runtime setup (runtime/windows/provision-eda.sh) runs Nix without them.
READ_ONLY_NIX_SETTINGS = ("substitute = false", "max-jobs = 0", "tarball-ttl = 4294967295",
                          "connect-timeout = 1", "download-attempts = 1")
PROBE_TIME_LIMIT = 120.0
# The version question of the tools that do not take a plain "--version".
VERSION_ARGS = {
    "iverilog": ["-V"],
    "vvp": ["-V"],
    "yosys": ["-V"],
    "sta": ["-version"],
    "openroad": ["-version"],
    "netgen": ["-batch", "quit"],
    "klayout": ["-v"],
}


def version_command(executable: str) -> list[str]:
    return [executable, *VERSION_ARGS.get(executable, ["--version"])]


def wrapper_version_command(executable: str) -> list[str]:
    """The version question 0.5.0-beta.1 asked. The managed runtime's wrappers turn "--version"
    into what the tool behind them wants."""
    if executable == "netgen":
        return [executable, "-batch", "quit"]
    if executable in {"iverilog", "vvp"}:
        return [executable, "-V"]
    if executable == "sta":
        return [executable, "-version"]
    return [executable, "--version"]


def nix_offline_reads() -> bool:
    """Whether the opt-in for the read-only checks is on (exactly "1"), read at each check."""
    return os.environ.get(NIX_OFFLINE_READS_VARIABLE) == "1"


def read_only_probe(command: list[str], limit: float = PROBE_TIME_LIMIT) -> list[str]:
    """``command`` as a read-only check runs it in the runtime.

    Unchanged unless the offline reads are on: then Nix may not download or build, and a time limit
    also stops the process on the Linux side."""
    if not nix_offline_reads():
        return command
    settings = " ".join(shlex.quote(line) for line in READ_ONLY_NIX_SETTINGS)
    script = (f'export NIX_CONFIG="$(printf \'%s\\n\' "${{NIX_CONFIG:-}}" {settings})"; '
              f'exec timeout -k 5 {int(limit)} "$@"')
    return ["bash", "-c", script, "nanomuck-probe", *command]


def version_line(output: str) -> str | None:
    """The first line of a version answer that is not a banner rule or a Nix notice."""
    for raw_line in output.splitlines():
        line = raw_line.strip()
        if not line or not line.strip("*"):
            continue
        if line.startswith(("warning:", "waiting for ")):
            continue
        return line.strip("* ").removesuffix(" ()")     # Icarus: "12.0 (stable) ()"
    return None


@dataclass(frozen=True)
class ToolAnswer:
    """What is known about one tool. "missing" only when the Linux side itself says that the
    program is not there; every other failure is "no_answer": a busy PC looks the same."""

    state: Literal["ready", "off", "missing", "other_version", "no_answer"]
    version: str | None = None
    asked: str | None = None  # the version the project asks for, when another one is there


class Runtime(ABC):
    """Architecture boundary for a future managed EDA runtime."""

    @abstractmethod
    def status(self) -> RuntimeStatus:
        """Return availability without invoking any EDA tool."""

    def known_status(self) -> RuntimeStatus:
        """The last known ``status``, at once: only to show it. What starts a run asks ``status``,
        which waits for an answer."""
        return self.status()

    async def answered_status(self, limit: float | None = None,
                              stop: Callable[[], bool] = lambda: False) -> RuntimeStatus:
        """``status`` for a run: while the system has not said yet whether there is a runtime
        ("unknown"), this waits for it, up to ``limit`` seconds or until ``stop`` says so. None: a
        usual time for what ``a_person_started``, one for all its questions together, and no
        waiting for anything else. It only asks, so nothing is started twice."""
        return await asyncio.to_thread(self.status)

    def on_change(self, changed: Callable[[], None]) -> None:
        """``changed`` is called, in any thread, when ``known_status`` has become another one."""
        del changed   # a runtime that is asked anew each time has nothing to tell

    @abstractmethod
    async def tool_version(self, executable: str) -> str | None:
        """Return a version string when an executable is available."""

    async def tool_is_there(self, executable: str) -> bool | None:
        """Whether the program can be found, without starting it. None: could not be asked."""
        return False

    def questions_ended(self, since: float) -> bool:
        """Whether all questions to the system were ended after this moment (``monotonic``), for
        the end of the service for example. Then nobody asks again."""
        return False

    async def tool_answer(self, executable: str) -> ToolAnswer:
        """``tool_version`` with the reason when there is none. The one way in which a run asks
        whether it has a tool: "no_answer" stands there only after ``asked_again``."""
        return await asked_again(self, lambda: self._tool_answer(executable),
                                 lambda answer: answer.state == "no_answer")

    async def _tool_answer(self, executable: str) -> ToolAnswer:
        try:
            version = await self.tool_version(executable)
            if version is not None:
                return ToolAnswer("ready", version)
            there = await self.tool_is_there(executable)
        except (OSError, RuntimeUnavailable):  # also a time limit that passed
            return ToolAnswer("no_answer")
        return ToolAnswer("missing" if there is False else "no_answer")

    @abstractmethod
    async def run(
        self,
        command: list[str],
        cwd: Path,
        on_output: Callable[[str], Awaitable[None]],
        cancel: asyncio.Event,
    ) -> ProcessResult:
        """Execute one transparent command and stream combined output."""

    async def run_read_only(
        self,
        command: list[str],
        cwd: Path,
        on_output: Callable[[str], Awaitable[None]],
        cancel: asyncio.Event,
        limit: float = PROBE_TIME_LIMIT,
    ) -> ProcessResult:
        """``run`` for a view that only reads. With the offline reads on, Nix may not download or
        build and the command stops after ``limit`` seconds (exit code 124); without them it runs
        unchanged, with no time limit."""
        return await self.run(read_only_probe(command, limit), cwd, on_output, cancel)

    def default_pdk_root(self) -> str:
        configured = os.environ.get("NANOMUCK_PDK_ROOT") or os.environ.get("PDK_ROOT")
        return configured or str(Path.home() / ".ciel")

    async def own_answer(self, executable: str) -> ToolAnswer:
        """``tool_answer`` for the tool that is installed here, whatever a project asks for."""
        return await self.tool_answer(executable)

    def project_wish(self, executable: str) -> str | None:
        """What the project asks for: a version of the tool, "own program" or "off".
        None: the choice is left to NanoMuck."""
        return None

    def project_program(self, executable: str) -> str:
        """What is started for the tool: its name, or the program that the project names."""
        return executable

    # These three raise ``NoAnswer`` when the system does not say whether something is there. That
    # is never a "no": who reads "install it" has to be able to rely on it.
    async def path_is_file(self, path: str) -> bool:
        return Path(path).expanduser().is_file()

    async def path_is_dir(self, path: str) -> bool:
        return Path(path).expanduser().is_dir()

    async def look(self, files: list[str], folders: list[str],
                   texts: list[str]) -> tuple[set[str], dict[str, str]]:
        """Many small questions at once: which files and folders there are, and what short texts
        say. A text that cannot be read is left out."""
        there = {path for path in files if await self.path_is_file(path)}
        there |= {path for path in folders if await self.path_is_dir(path)}
        read = {path: await self.read_text(path) for path in texts}
        return there, {path: text for path, text in read.items() if text is not None}

    async def spawn(self, command: list[str], cwd: Path) -> asyncio.subprocess.Process:
        """Start a long-lived interactive process with stdin/stdout pipes (terminals)."""
        return await asyncio.create_subprocess_exec(
            *command,
            cwd=cwd,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
            **background_process_kwargs(),
        )

    async def read_text(self, path: str, limit: int = 65536) -> str | None:
        """Read a small runtime-side text file (e.g. PDK metadata); None if unreadable."""
        try:
            with Path(path).expanduser().open(encoding="utf-8", errors="replace") as handle:
                return handle.read(limit)
        except OSError:
            return None


@dataclass(frozen=True)
class ProcessResult:
    returncode: int
    cancelled: bool = False


class RuntimeUnavailable(RuntimeError):
    pass


class NoAnswer(RuntimeUnavailable, TimeoutError):
    """The system did not say whether something is there. Also a TimeoutError, because everything
    that asks for a file or a tool shows the words of an OSError already."""

    def __init__(self, said: str = "Linux gave no answer. It may be busy. Try again.") -> None:
        super().__init__(said)
