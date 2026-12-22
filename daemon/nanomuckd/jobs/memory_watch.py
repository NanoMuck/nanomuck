"""Looks after the memory of Linux while a chip build runs.

One step of a build can need more memory than the PC gives Linux. Linux then puts the rest on the
disk, every program in it gets slow, and when that is full too it ends the step. The watch says so
in the log of the build, with the name of the step: there the window finds it, and it stays with the
run. It stops nothing. The numbers are those of the whole Linux, not of the step alone.
"""

from __future__ import annotations

import asyncio
import re
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from time import monotonic

from nanomuckd.sysinfo import parse_meminfo

MEMINFO = "/proc/meminfo"
GB = 1024 ** 3  # as Windows counts it
# The first words of the lines. MemoryWarning.tsx looks for them, and for those of for_the_line.
SHORT = "[nanomuck] Memory is short:"
FULL = "[nanomuck] Memory is almost used up:"
UNKNOWN = "[nanomuck] Memory is not known:"
FREE = "[nanomuck] Memory is free again:"
SILENCE = 30.0
AGAIN = 300.0  # a job keeps its last 10,000 lines; some steps write that many in a minute
ROOM = 120.0  # a use just below "short" for this long ends the warning too

_SWAP = re.compile(r"^Swap(Total|Free):\s+(\d+) kB", re.MULTILINE)
_STEP = re.compile(r"Running '([A-Za-z0-9]+)\.([A-Za-z0-9]+)'")
# How far beyond the rule the first repair goes, in percent. LibreLane takes 20 for both; with 50
# the step of a real chip took 16 GB in eleven minutes and had not come to its end.
_REPAIR_MARGINS = ("DESIGN_REPAIR_MAX_SLEW_PCT", "DESIGN_REPAIR_MAX_CAP_PCT")
_USUAL_MARGIN = 20


@dataclass(frozen=True)
class Memory:
    ram: int
    ram_used: int
    swap: int = 0
    swap_used: int = 0

    @property
    def total(self) -> int:
        return self.ram + self.swap

    @property
    def used(self) -> int:
        return self.ram_used + self.swap_used

    @property
    def short(self) -> bool:
        """From 80 % of everything on, and before that when the real memory alone does not hold it.
        What an earlier program left on the disk does not count while there is room in memory."""
        return (self.used >= min(0.8 * self.total, self.ram)
                and self.ram_used >= 0.8 * self.ram)

    @property
    def full(self) -> bool:
        return self.short and self.used >= 0.95 * self.total

    def words(self) -> str:
        return f"{self.used / GB:.1f} of {self.total / GB:.1f} GB"


def read_meminfo(text: str | None) -> Memory | None:
    ram = parse_meminfo(text or "")
    if ram.totalBytes is None or ram.availableBytes is None:
        return None
    swap = {name: int(value) * 1024 for name, value in _SWAP.findall(text or "")}
    size = swap.get("Total", 0)
    return Memory(ram.totalBytes, ram.totalBytes - ram.availableBytes, size,
                  max(0, size - swap.get("Free", size)))


def running_step(logs: Sequence[str]) -> str | None:
    """The step LibreLane said last that it starts. The folder names in the log do not tell it: a
    step also names the folders of the steps before it."""
    return next((f"{found[1]}.{found[2]}" for line in reversed(logs)
                 if (found := _STEP.search(line))), None)


def advice(step: str | None, settings: dict) -> str:
    """The step by its name, and the project's own setting when it can be the reason."""
    if step is None:
        return ""
    text = f" The step that began last is {step}."
    if step.lower() == "openroad.repairdesignpostgpl":
        large = [f"{name} = {settings[name]}" for name in _REPAIR_MARGINS
                 if isinstance(settings.get(name), int | float) and settings[name] > _USUAL_MARGIN]
        if large:
            text += (f" Your setting {' and '.join(large)} can make this step endless; "
                     f"LibreLane uses {_USUAL_MARGIN}.")
    return text


def for_the_line(line: str, name: str) -> str:
    """The same line for a build that waits until this one has ended. It begins with other words:
    once that build runs itself, this is not its own memory."""
    return line.replace("[nanomuck] ", f"[nanomuck] The build of {name} runs. ", 1)


class MemoryWords:
    """What there is to say after each look: once when memory gets short or is almost used up, again
    for every further GB and every five minutes, and once when there is room again."""

    def __init__(self) -> None:
        self._last: Memory | None = None
        self._answered = 0.0
        self._level = FREE
        self._said = 0
        self._said_at = 0.0
        self._short_at = 0.0
        self._silent = False

    def hear(self, now: Memory | None, at: float) -> str | None:
        if now is None:
            # A Linux that has never told its memory is not called silent.
            if self._last is None or self._silent or at - self._answered < SILENCE:
                return None
            self._silent = True
            return (f"{UNKNOWN} Linux has not answered for {at - self._answered:.0f} s. "
                    f"Before that it used {self._last.words()}.")
        silent, self._silent = self._silent, False
        self._last, self._answered = now, at
        if now.short:
            self._short_at = at
            # A use that goes up and down around the limit does not change the words each time.
            level = (FULL if now.full or (self._level == FULL and now.used >= 0.9 * now.total)
                     else SHORT)
            if (not silent and level == self._level and now.used < self._said + GB
                    and at - self._said_at < AGAIN):
                return None
            self._level, self._said, self._said_at = level, now.used, at
            if level == FULL:
                return (f"{level} Linux uses {now.words()}. When nothing is left, Linux ends the "
                        "step and the build fails.")
            disk = (f", and only {now.ram / GB:.1f} GB of that are real memory. The rest lies on "
                    "the disk, so everything gets slow." if now.swap and now.used >= now.ram
                    else ".")
            return f"{level} Linux uses {now.words()}{disk}"
        if silent or (self._level != FREE and (now.ram_used < 0.7 * now.ram
                                               or at - self._short_at >= ROOM)):
            self._level, self._said = FREE, 0
            return f"{FREE} Linux uses {now.words()}."
        return None


async def watch(read: Callable[[], Awaitable[str | None]], say: Callable[[str], Awaitable[None]],
                *, every: float = 10.0) -> None:
    """Looks until it is cancelled. Only one question is open at a time: a Linux that is too busy to
    answer must not get a new program to start every few seconds."""
    words = MemoryWords()
    question: asyncio.Future[str | None] | None = None
    try:
        while True:
            await asyncio.sleep(every)
            if question is None:
                question = asyncio.ensure_future(read())
            await asyncio.wait({question}, timeout=every)
            now = None
            if question.done():
                now = None if question.exception() else read_meminfo(question.result())
                question = None
            if line := words.hear(now, monotonic()):
                await say(line)
    finally:
        if question is not None:
            question.cancel()
