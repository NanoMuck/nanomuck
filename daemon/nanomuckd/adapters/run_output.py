"""What a test writes while it runs, and whether the disk has room for it.

A test that never reaches ``$finish`` writes its waveform for ever. The person sees the size
(``Job.writtenBytes``), the log says it once when it is large, and the run stops itself before the
disk is full. A run that is only long goes on, and nothing is ever deleted here.
"""

from __future__ import annotations

import asyncio
import re
import shutil
import sys
from collections.abc import Awaitable, Callable
from pathlib import Path
from time import monotonic

from nanomuckd.failures import Reason
from nanomuckd.models import Job
from nanomuckd.runtime.base import ProcessResult, Runtime

KB, MB, GB = 1024, 1024 ** 2, 1024 ** 3  # as Windows counts them
EVERY = 2.0  # seconds between two looks; a test writes some 10 MB in one
LARGE = GB  # from here on the log says the size, again each time it has doubled
ROOM = GB  # with less than this a disk is almost full
LARGE_LINE = "[nanomuck] This run is large: "


def size(count: int) -> str:
    if count >= GB:
        return f"{count / GB:.1f} GB"
    return f"{count / MB:.0f} MB" if count >= MB else f"{max(1, round(count / KB))} KB"


def _time(seconds: float) -> str:
    minutes = round(seconds / 60)
    return f"{minutes} minute{'s' * (minutes != 1)}" if minutes else f"{seconds:.0f} seconds"


def written(folder: Path) -> int:
    """The size of everything in a run folder."""
    total = 0
    for path in folder.rglob("*"):
        try:
            total += path.stat().st_size if path.is_file() else 0
        except OSError:
            continue
    return total


def linux_disk(name: str) -> Path | None:
    """The folder of Windows that holds the disk of a Linux environment."""
    if sys.platform != "win32":
        return None
    import winreg

    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER,
                            r"Software\Microsoft\Windows\CurrentVersion\Lxss") as listed:
            for at in range(winreg.QueryInfoKey(listed)[0]):
                with winreg.OpenKey(listed, winreg.EnumKey(listed, at)) as one:
                    if winreg.QueryValueEx(one, "DistributionName")[0].lower() == name.lower():
                        return Path(winreg.QueryValueEx(one, "BasePath")[0])
    except OSError:
        pass
    return None


def free_bytes(folder: Path) -> int | None:
    """The room on the disk that ``folder`` is on. Linux says a terabyte for its own disk, which
    is a file on a disk of Windows: then the smaller one counts. None: it cannot be read."""
    inside = re.match(r"//wsl(?:\.localhost|\$)/([^/]+)/", folder.as_posix(), re.I)
    places = [folder, *filter(None, [linux_disk(inside[1]) if inside else None])]
    try:
        return min(shutil.disk_usage(place)[2] for place in places)
    except OSError:
        return None


async def _watch(job: Job, folder: Path, before: int, full: list[Reason], stop: asyncio.Event,
                 say: Callable[[str], Awaitable[None]]) -> None:
    began, last, large = monotonic(), 0, LARGE
    while True:
        await asyncio.sleep(EVERY)
        now = await asyncio.to_thread(written, folder) - before
        job.writtenBytes, grew, last = max(0, now), now > last, now
        if now >= large:
            while now >= large:
                large *= 2
            await say(f"{LARGE_LINE}it has written {size(now)} in {_time(monotonic() - began)}. "
                      "Does the test reach $finish? If not, stop it. If it is only long, let it "
                      "run. Without $dumpvars it writes no waveform.")
        free = await asyncio.to_thread(free_bytes, folder)
        # A small run on a full disk goes on: it is not what fills it.
        if grew and free is not None and free < ROOM and free < now:
            full.append(Reason(
                f"The disk is almost full, so NanoMuck stopped this run: it has written "
                f"{size(now)}, and only {size(free)} are free.",
                hint="Look if the test reaches $finish. The files of this run are kept in "
                     f".wafersmith/runs/{job.id}: delete them when you do not need them."))
            stop.set()
            return


async def run_watched(runtime: Runtime, command: list[str], folder: Path,
                      on_output: Callable[[str], Awaitable[None]], cancel: asyncio.Event,
                      job: Job, say: Callable[[str], Awaitable[None]],
                      ) -> tuple[ProcessResult, Reason | None]:
    """``runtime.run`` with an eye on the disk. The reason is there when the disk ended the run;
    ``cancel`` stays what the person said."""
    stop, full = asyncio.Event(), []
    if cancel.is_set():
        stop.set()

    async def pass_on() -> None:
        await cancel.wait()
        stop.set()

    before = await asyncio.to_thread(written, folder)
    beside = [asyncio.create_task(pass_on()),
              asyncio.create_task(_watch(job, folder, before, full, stop, say))]
    try:
        result = await runtime.run(command, folder, on_output, stop)
    finally:
        for task in beside:
            task.cancel()
        await asyncio.gather(*beside, return_exceptions=True)
    job.writtenBytes = max(0, await asyncio.to_thread(written, folder) - before)
    return result, full[0] if full and result.cancelled and not cancel.is_set() else None
