from __future__ import annotations

import argparse
import contextlib
import io
import logging
import os
import sys
import tempfile
import threading
import traceback
from datetime import UTC, datetime
from pathlib import Path

from nanomuckd import listening

# The desktop shell sets this to 1 for the service it starts (src-tauri/src/launch_trust.rs).
SERVICE_LOG = "NANOMUCK_SERVICE_LOG"
LOG_LIMIT = 5 * 1024 * 1024


class ServiceLog(io.TextIOBase):
    """The service's log file as an output stream. A file that is full becomes ``<name>.1``
    (replacing the one before) and a new one starts, also while the service runs, so the two
    together never hold more than twice LOG_LIMIT."""

    encoding = "utf-8"

    def __init__(self, path: Path) -> None:
        self._path = path
        self._lock = threading.RLock()
        self._file = path.open("ab", buffering=0)

    def writable(self) -> bool:
        return True

    def fileno(self) -> int:
        return self._file.fileno()

    def close(self) -> None:
        self._file.close()
        super().close()

    def _start_over(self) -> None:
        self._file.close()
        try:
            os.replace(self._path, self._path.with_name(self._path.name + ".1"))
        except OSError:
            # Windows refuses this while another service process holds the file open (the app was
            # started twice in a row). Empty the file instead: it must not grow without limit.
            self._path.open("wb").close()
        self._file = self._path.open("ab", buffering=0)

    def write(self, text: str) -> int:
        data = text.encode("utf-8", "backslashreplace")[-LOG_LIMIT:]
        # A full disk or a folder that is gone costs log lines, never the service.
        with self._lock, contextlib.suppress(OSError, ValueError):
            if os.fstat(self._file.fileno()).st_size + len(data) > LOG_LIMIT:
                self._start_over()
            self._file.write(data)
        return len(text)


def configure_windowless_stdio() -> bool:
    """PyInstaller's Windows GUI bootloader has no stdout/stderr, and the desktop shell starts the
    service with its output discarded.

    Give Uvicorn a usable stream without allocating a console. Keep startup and
    service diagnostics on disk; normal tool/job logs still live in the IDE.
    Development and command-line invocations retain their existing streams.
    Returns whether the output goes to the log file.
    """
    # Taken out of the environment: a terminal or a tool this service starts must not inherit it.
    asked = os.environ.pop(SERVICE_LOG, "") == "1"
    if not asked and sys.stdout is not None and sys.stderr is not None:
        return False
    log_root = Path(os.environ.get("LOCALAPPDATA") or tempfile.gettempdir())
    log_directory = log_root / "NanoMuck" / "logs"
    to_file = True
    try:
        log_directory.mkdir(parents=True, exist_ok=True)
        stream: io.TextIOBase = ServiceLog(log_directory / "nanomuckd.log")
    except OSError:
        # A read-only/full user folder must not prevent the IDE from starting.
        stream, to_file = open(os.devnull, "w", encoding="utf-8"), False
    if sys.stdout is None or (asked and to_file):
        sys.stdout = stream
    if sys.stderr is None or (asked and to_file):
        sys.stderr = stream
    if to_file:
        from nanomuckd import __version__
        from nanomuckd.build_info import revision

        stream.write(f"{datetime.now(UTC):%Y-%m-%dT%H:%M:%SZ} NanoMuck service {__version__}, "
                     f"build {revision()}, process {os.getpid()}\n")
    return to_file


class DroppedConnections(logging.Filter):
    """Leaves out what Python's event loop on Windows logs now and then when the window drops a
    connection (a reload does). It is harmless and reads like a crash. Only two shapes: WinError
    10054 from asyncio's own two functions, with no other error behind it, and a connection that
    was gone before it was taken (listening.py waits for the next one). Every other trace stays."""

    def filter(self, record: logging.LogRecord) -> bool:
        error, trace = record.exc_info[1:] if record.exc_info else (None, None)
        if listening.gone(error) and any(
                frame.f_code.co_name == "accept_coro" for frame, _ in traceback.walk_tb(trace)):
            return False
        if (not isinstance(error, ConnectionResetError) or getattr(error, "winerror", 0) != 10054
                or error.__context__ is not None):
            return True
        places = [(*Path(frame.f_code.co_filename).parts[-2:], frame.f_code.co_name)
                  for frame, _ in traceback.walk_tb(trace)]
        return places != [("asyncio", "events.py", "_run"),
                          ("asyncio", "proactor_events.py", "_call_connection_lost")]


def main() -> None:
    to_file = configure_windowless_stdio()
    import uvicorn

    from nanomuckd import service_life
    from nanomuckd.app import app

    listening.keep_listening()

    if to_file:
        # People attach this file to reports. The lines of single requests (the window sends them
        # all the time, with project folders in the address) stay out of it, and the secret of a
        # terminal is blanked in the line uvicorn writes for its socket.
        from nanomuckd.trust import install_log_redaction

        install_log_redaction()
        logging.getLogger("asyncio").addFilter(DroppedConnections())

    parser = argparse.ArgumentParser(prog="nanomuckd")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", default=8765, type=int)
    parser.add_argument("--reload", action="store_true")
    args = parser.parse_args()
    options = {
        "host": args.host, "port": args.port, "access_log": not to_file,
        # One picture or log that is still being sent would hold the end for ever.
        "timeout_graceful_shutdown": 5,
    }
    if args.reload:
        uvicorn.run("nanomuckd.app:app", reload=True, **options)
    else:
        service_life.serve(uvicorn.Server(uvicorn.Config(app, **options)))


if __name__ == "__main__":
    main()
