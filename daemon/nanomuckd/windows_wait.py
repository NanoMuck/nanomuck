"""A run that was started before Windows has said which Linux it has.

No tool can be asked then, and the answer can take a minute on a busy PC. Then Linux has to wake up
before it says which tools it has. So the run is made at once: it says what it waits for, Stop ends
it at once, and it asks for its tools when Windows has answered. A run, a chip build, a pipeline run
and an experiment all wait here."""

from __future__ import annotations

import asyncio
import math
from collections.abc import Awaitable, Callable
from typing import Any, TypeVar

from nanomuckd.runtime import Runtime

Answer = TypeVar("Answer")
WINDOWS = "Windows to say whether Linux is there"
LINUX = "Linux to say which tools it has"
STOP_SECONDS = 0.1  # so soon a Stop is seen


def text(what: str) -> str:
    return f"Waiting for {what}."


async def is_silent(runtime: Any) -> bool:
    return isinstance(runtime, Runtime) and (
        await asyncio.to_thread(runtime.status)).status == "unknown"


async def ask(runtime: Runtime, question: Callable[[], Awaitable[Answer]],
              stop: Callable[[], bool], say: Callable[[str], Awaitable[None]]) -> Answer | None:
    """What the tools answer to ``question``, once Windows has answered; after any answer of Windows
    they are asked. ``say`` hears what is waited for: WINDOWS, when it is still silent, and LINUX,
    when it is there. None when ``stop`` says so first. The errors of the question are for the
    caller."""
    if await _unless(stop, is_silent(runtime)):
        await say(WINDOWS)
        await _unless(stop, runtime.answered_status(math.inf, stop))
    there = await _unless(stop, asyncio.to_thread(runtime.status))
    if there is None:
        return None
    if there.status == "available":
        await say(LINUX)
    return await _unless(stop, question())


async def _unless(stop: Callable[[], bool], asked: Awaitable[Answer]) -> Answer | None:
    """Linux can hang, and then no answer ever comes: after a Stop nobody waits for it."""
    asking = asyncio.ensure_future(asked)
    asking.add_done_callback(lambda ended: ended.cancelled() or ended.exception())
    try:
        while not stop():
            if (await asyncio.wait({asking}, timeout=STOP_SECONDS))[0]:
                return asking.result()
        return None
    finally:
        asking.cancel()
