"""One chip build at a time. The next one waits in line and starts by itself.

Several whole builds at once need more memory than Linux has on most PCs. A person can let a build
start beside the others all the same (``start_now``). One slot serves all managers of builds.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable

# Writes one line into the log of a build that waits.
Hear = Callable[[str], Awaitable[None]]


class BuildSlot:
    def __init__(self) -> None:
        self._running: dict[str, str] = {}
        # The builds in line, first come first: the name of the project, an event that says "look
        # again", and who writes down what the running builds tell.
        self._line: dict[str, tuple[str, asyncio.Event, Hear | None]] = {}
        self._told: dict[str, str] = {}

    def ahead(self, job_id: str) -> list[str]:
        """The projects whose builds run, or stand in line before this one."""
        names = [name for other, name in self._running.items() if other != job_id]
        for other, (name, *_) in self._line.items():
            if other == job_id:
                break
            names.append(name)
        return names

    def running(self) -> list[str]:
        """The projects whose builds run now."""
        return list(self._running.values())

    async def tell(self, job_id: str, line: str, *, over: bool = False) -> None:
        """A running build has a line for those that wait. One that comes into the line later gets
        it too, until it is ``over`` or the build has ended."""
        self._told[job_id] = line
        if over:
            del self._told[job_id]
        for *_, hear in tuple(self._line.values()):
            if hear is not None:
                await hear(line)

    async def take(self, job_id: str, name: str, cancel: asyncio.Event,
                   say: Callable[[list[str]], Awaitable[None]], hear: Hear | None = None) -> bool:
        """Waits until this build may run. False: it was cancelled. ``say`` gets the projects it
        waits for, again when they change, and ``hear`` what the running ones tell. The caller
        releases the slot in any case."""
        if not self._running:
            self._running[job_id] = name
            return True
        look = asyncio.Event()
        self._line[job_id] = (name, look, hear)
        stop = asyncio.ensure_future(cancel.wait())
        said: list[str] | None = None
        try:
            while job_id not in self._running and not cancel.is_set():
                look.clear()
                if (ahead := self.ahead(job_id)) != said:
                    said = ahead
                    await say(ahead)
                    for line in tuple(self._told.values()) if hear is not None else ():
                        await hear(line)
                    continue  # the line can have moved while it was said
                moved = asyncio.ensure_future(look.wait())
                await asyncio.wait({moved, stop}, return_when=asyncio.FIRST_COMPLETED)
                moved.cancel()
        finally:
            stop.cancel()
        return not cancel.is_set()

    def start_now(self, job_id: str) -> bool:
        """Lets a build out of the line, beside those that run. False: it does not stand in it."""
        if job_id not in self._line:
            return False
        self._admit(job_id)
        self._look()
        return True

    def release(self, job_id: str) -> None:
        """This build has ended or left the line. The first in line gets a free place at once, not
        when it wakes up: another one could come in between."""
        self._running.pop(job_id, None)
        self._line.pop(job_id, None)
        self._told.pop(job_id, None)
        if not self._running and self._line:
            self._admit(next(iter(self._line)))
        self._look()

    def _admit(self, job_id: str) -> None:
        name, look, _ = self._line.pop(job_id)
        self._running[job_id] = name
        look.set()

    def _look(self) -> None:
        for _, look, _ in self._line.values():
            look.set()
