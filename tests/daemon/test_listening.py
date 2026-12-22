"""The door of the service stays open when a client breaks off its connection (listening.py)."""
import asyncio
import logging
import sys

import pytest
from nanomuckd import listening
from nanomuckd.__main__ import DroppedConnections

windows = pytest.mark.skipif(sys.platform != "win32", reason="the event loop of Windows")


def broken(winerror: int) -> OSError:
    return OSError(22, "The specified network name is no longer available", None, winerror)


class Listener:
    """A socket that listens; fileno() is -1 once it is closed."""

    number = 5

    def fileno(self) -> int:
        return self.number


class Proactor:
    """Hands out the answers one after the other, as Windows does for one new connection each."""

    def __init__(self, answers) -> None:
        self._loop, self.answers = asyncio.get_running_loop(), list(answers)

    def accept(self, _listener):
        future, answer = self._loop.create_future(), self.answers.pop(0)
        if isinstance(answer, OSError):
            future.set_exception(answer)
        elif answer is not None:
            future.set_result(answer)
        return future


accept = listening._waits_again(Proactor.accept)


def test_a_connection_that_is_gone_is_left_out_and_the_next_one_is_taken():
    async def run():
        door = Proactor([broken(64), broken(10054), "the next one"])
        assert await asyncio.wait_for(accept(door, Listener()), 5) == "the next one"
        assert door.answers == []

    asyncio.run(run())


@pytest.mark.parametrize(("winerror", "number"), [(995, 5), (10038, 5), (64, -1)])
def test_an_error_of_the_door_itself_still_ends_it(winerror, number):
    async def run():
        listener = Listener()
        listener.number = number
        with pytest.raises(OSError, match="network name"):
            await asyncio.wait_for(accept(Proactor([broken(winerror), "never"]), listener), 5)

    asyncio.run(run())


def test_the_end_of_the_service_still_cancels_the_waiting():
    async def run():
        waiting = accept(Proactor([None]), Listener())
        await asyncio.sleep(0)
        waiting.cancel()
        with pytest.raises(asyncio.CancelledError):
            await waiting

    asyncio.run(run())


@windows
def test_a_real_server_can_be_reached_after_a_broken_connection(monkeypatch):
    from asyncio import windows_events

    real, asked = windows_events.IocpProactor.accept, []

    def first_one_is_gone(self, listener):
        asked.append(listener)
        if len(asked) > 1:
            return real(self, listener)
        future = self._loop.create_future()
        future.set_exception(broken(64))
        return future

    monkeypatch.setattr(windows_events.IocpProactor, "accept", first_one_is_gone)
    assert listening.keep_listening() is True
    assert listening.keep_listening() is False      # a second call wraps nothing twice

    async def run():
        async def hello(_reader, writer):
            writer.write(b"here")
            writer.close()

        server = await asyncio.start_server(hello, "127.0.0.1", 0)
        try:
            for _ in range(2):
                reader, writer = await asyncio.wait_for(
                    asyncio.open_connection(*server.sockets[0].getsockname()), 5)
                assert await asyncio.wait_for(reader.read(), 5) == b"here"
                writer.close()
        finally:
            server.close()

    asyncio.run(run())
    assert len(asked) > 2


def test_the_log_leaves_out_the_broken_connection_and_nothing_else():
    async def accept_coro(error):
        raise error

    def record(error, function=accept_coro):
        try:
            asyncio.run(function(error))
        except OSError as raised:
            info = (type(raised), raised, raised.__traceback__)
        return logging.LogRecord("asyncio", logging.ERROR, "", 0,
                                 "Task exception was never retrieved", None, info)

    async def something_else(error):
        raise error

    keep = DroppedConnections().filter
    if sys.platform == "win32":
        assert keep(record(broken(64))) is False
    assert keep(record(broken(995))) is True
    assert keep(record(broken(64), something_else)) is True
