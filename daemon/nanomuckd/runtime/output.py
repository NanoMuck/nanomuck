"""Bound tool output even when progress messages use carriage returns."""

import asyncio
import re
from collections.abc import AsyncIterator

AFTER_EXIT = 2.0  # seconds to wait for the last output of a program that has ended


async def output_chunks(
    process: asyncio.subprocess.Process, cancel: asyncio.Event
) -> AsyncIterator[bytes]:
    """Everything that the program writes, until its pipe closes or somebody cancels.

    The end of the program can be known before its last output has arrived, so the end alone does
    not stop the reading. A helper that the program left behind can keep the pipe open for ever;
    then the reading stops when nothing has come for AFTER_EXIT seconds.
    """
    assert process.stdout is not None
    loop = asyncio.get_running_loop()
    quiet_since = None
    while not cancel.is_set():
        try:
            data = await asyncio.wait_for(process.stdout.read(4096), timeout=0.1)
        except TimeoutError:
            if process.returncode is not None:
                quiet_since = quiet_since or loop.time()
                if loop.time() - quiet_since > AFTER_EXIT:
                    return
            continue
        if not data:
            return
        quiet_since = None
        yield data


class OutputLines:
    def __init__(self, limit: int = 16384):
        self.pending = b""
        self.limit = limit

    def feed(self, data: bytes) -> list[bytes]:
        parts = re.split(rb"[\r\n]", self.pending + data)
        self.pending = parts.pop()
        lines = [part for part in parts if part]
        while len(self.pending) > self.limit:
            lines.append(self.pending[: self.limit])
            self.pending = self.pending[self.limit :]
        return lines

    def finish(self) -> list[bytes]:
        remaining, self.pending = self.pending, b""
        return [remaining] if remaining else []
