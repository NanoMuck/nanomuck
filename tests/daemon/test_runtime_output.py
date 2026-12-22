import asyncio
import sys

import pytest
from nanomuckd.runtime import output as output_module
from nanomuckd.runtime.linux import LinuxRuntime
from nanomuckd.runtime.output import OutputLines, output_chunks


class Ended:
    """A program that has ended, while its last output is still on the way."""

    def __init__(self):
        self.stdout = asyncio.StreamReader()
        self.returncode = 0


async def test_the_last_output_of_an_ended_program_is_not_lost():
    process = Ended()
    loop = asyncio.get_running_loop()
    loop.call_later(0.35, process.stdout.feed_data, b"RESULT docs pass\n")
    loop.call_later(0.6, process.stdout.feed_eof)
    received = [data async for data in output_chunks(process, asyncio.Event())]
    assert received == [b"RESULT docs pass\n"]


async def test_a_helper_that_keeps_the_pipe_open_does_not_hold_the_run(monkeypatch):
    monkeypatch.setattr(output_module, "AFTER_EXIT", 0.3)
    process = Ended()
    process.stdout.feed_data(b"done\n")
    async with asyncio.timeout(5):
        received = [data async for data in output_chunks(process, asyncio.Event())]
    assert received == [b"done\n"]


@pytest.mark.parametrize("stop", [False, True])
async def test_a_run_ends_with_its_result_or_as_cancelled(tmp_path, stop):
    cancel, lines = asyncio.Event(), []

    async def collect(line):
        lines.append(line)
        if stop:
            cancel.set()

    wait = 30 if stop else 0
    code = f"import time; print('first', flush=True); time.sleep({wait}); print('last')"
    async with asyncio.timeout(20):
        result = await LinuxRuntime().run([sys.executable, "-c", code], tmp_path, collect, cancel)
    assert result.cancelled is stop
    assert lines == (["first"] if stop else ["first", "last"])
    assert stop or result.returncode == 0


def test_progress_without_newlines_does_not_overrun_stream_limit():
    output = OutputLines()
    received = []
    for _ in range(100):
        received.extend(output.feed(b"progress 1%\r" * 1000))
    assert len(received) == 100000
    assert set(received) == {b"progress 1%"}
    assert output.finish() == []


def test_split_lines_and_unbounded_message_preserve_bytes():
    output = OutputLines()
    payload = b"x" * 100000
    received = []
    for start in range(0, len(payload), 4096):
        received.extend(output.feed(payload[start : start + 4096]))
        assert len(output.pending) <= 16384
    received.extend(output.finish())
    assert b"".join(received) == payload
    assert output.feed(b"Circuits match ") == []
    assert output.feed(b"uniquely.\r\n") == [b"Circuits match uniquely."]
