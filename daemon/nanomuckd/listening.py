"""Keeps the door of the service open on Windows.

Python's event loop on Windows takes one new connection at a time. When the client breaks it off
in just that moment (the window is reloaded, a page is closed), Windows answers with an error, and
asyncio then closes the socket that listens. The process lives on, but nobody can reach it any
more: the window says that the service is offline, and a build that runs is out of sight.
Such an error is about that one connection. So the next one is waited for instead.
"""
from __future__ import annotations

import asyncio
import sys

# What Windows says about a connection that is gone before it was taken: ERROR_NETNAME_DELETED,
# ERROR_SEM_TIMEOUT, ERROR_CONNECTION_ABORTED, WSAECONNABORTED, WSAECONNRESET, WSAENOTCONN.
GONE = frozenset({64, 121, 1236, 10053, 10054, 10057})


def gone(error: BaseException | None) -> bool:
    """Whether the error is only about one connection that the client broke off."""
    return isinstance(error, OSError) and getattr(error, "winerror", None) in GONE


def _waits_again(accept):
    def accept_again(self, listener):
        async def next_connection():
            while True:
                try:
                    return await accept(self, listener)
                except OSError as error:
                    if not gone(error) or listener.fileno() == -1:
                        raise

        return asyncio.ensure_future(next_connection(), loop=self._loop)

    accept_again.waits_again = True
    return accept_again


def keep_listening() -> bool:
    """Changes the event loop of this process. Returns whether there was something to change."""
    if sys.platform != "win32":
        return False
    from asyncio import windows_events

    accept = windows_events.IocpProactor.accept
    if getattr(accept, "waits_again", False):
        return False
    windows_events.IocpProactor.accept = _waits_again(accept)
    return True
