"""The install journal (TC-4): where a staged toolchain install is, persisted so that a crash can be
recovered from.

``install-journal.json`` records the one install (or staged bundle) the daemon is working on. Every
change of state is written to disk (a temporary file, ``fsync``, then an atomic replace) *before*
the work it announces starts, so the file never claims more than what happened and the next start
can tell exactly how far an interrupted install got:

    queued -> fetching -> verifying -> health -> activating -> done
                  \\            \\          \\          \\
                   +------------+----------+----------+--> failed | cancelled | interrupted

* ``done`` has an ``outcome``: ``activated`` (the bundle is the active one) or ``staged`` (verified
  and healthy, waiting for the moment nothing is running; ``resumable``). A bundle that was
  activated, failed its check and was rolled back is ``failed`` with ``rolledBack`` true.
* ``interrupted`` is written by the recovery at the next start for a state that was still active
  when the process died; ``interruptedAt`` names that state and ``resumable`` says it can continue.
* ``failed`` and ``cancelled`` are final: the staging folder is removed; nothing was activated
  (or, after a rollback, the previous bundle is active again). A staged bundle whose files have
  disappeared is ``failed`` (``staging-missing``) at the next start.

Nothing here touches the runtime or a project: the file lives in the daemon's own toolchain folder.
"""

from __future__ import annotations

import copy
import json
import os
import time
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

from nanomuckd.toolchains.lock import utc_text

JOURNAL_NAME = "install-journal.json"
SCHEMA_VERSION = 1
ACTIVE_STATES = ("queued", "fetching", "verifying", "health", "activating")
RESUMABLE_STAGES = ("fetching", "verifying", "health", "activating")
STATES = (*ACTIVE_STATES, "done", "failed", "cancelled", "interrupted")
TERMINAL_STATES = ("done", "failed", "cancelled")
STAGE_LABELS = {
    "queued": "Waiting to start", "fetching": "Downloading", "verifying": "Verifying signature "
    "and digests", "health": "Checking compatibility and health", "activating": "Activating",
    "done": "Done", "failed": "Failed", "cancelled": "Cancelled", "interrupted": "Interrupted",
}
_TRANSITIONS: dict[str, frozenset[str]] = {
    "queued": frozenset({"fetching", "failed", "cancelled", "interrupted"}),
    "fetching": frozenset({"verifying", "failed", "cancelled", "interrupted"}),
    "verifying": frozenset({"health", "failed", "cancelled", "interrupted"}),
    "health": frozenset({"activating", "done", "failed", "cancelled", "interrupted"}),
    "activating": frozenset({"done", "failed", "interrupted"}),
    "interrupted": frozenset({"fetching", "verifying", "health", "activating", "failed",
                              "cancelled"}),
    # a staged bundle (done, outcome "staged") is verified again before it is activated, or it is
    # discarded (cancelled: the person chose; failed: its files are gone); nothing else leaves a
    # final state
    "done": frozenset({"verifying", "cancelled", "failed"}),
    "failed": frozenset(),
    "cancelled": frozenset(),
}


class JournalError(ValueError):
    """A state change the journal does not allow (a bug in the caller, never user input)."""


def atomic_write_text(path: Path, text: str) -> None:
    """Write ``text`` so that a reader (or a crash) sees the old file or the whole new one: a
    temporary file in the same folder, flushed to disk, then an atomic replace. A replace that
    meets a virus scanner or an indexer holding the target is retried briefly."""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.{os.getpid()}.{uuid4().hex[:8]}.tmp")
    try:
        with open(temporary, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        for attempt in range(6):
            try:
                os.replace(temporary, path)
                break
            except PermissionError:
                if attempt == 5:
                    raise
                time.sleep(0.02 * (attempt + 1))
    finally:
        try:
            temporary.unlink()
        except OSError:
            pass


def json_text(document: Any) -> str:
    return json.dumps(document, indent=2, ensure_ascii=True) + "\n"


class InstallJournal:
    """The journal file and its in-memory copy. One instance per daemon; not thread-safe (the
    daemon changes it from its event loop only)."""

    def __init__(self, path: Path, *, now: Callable[[], datetime] | None = None,
                 monotonic: Callable[[], float] = time.monotonic,
                 progress_interval: float = 0.5) -> None:
        self.path = path
        self.problems: list[str] = []
        self._now = now or (lambda: datetime.now(UTC))
        self._monotonic = monotonic
        self._interval = progress_interval
        self._last_progress = float("-inf")
        self._doc: dict[str, Any] | None = None
        self._loaded = False

    # --- reading -----------------------------------------------------------------------

    def read(self) -> dict[str, Any] | None:
        """The journal as it is on disk now (a copy). A file that is not a journal is moved aside
        (``install-journal.corrupt-N.json``, never deleted) and reported in ``problems``."""
        self._doc = self._load()
        self._loaded = True
        return copy.deepcopy(self._doc)

    @property
    def doc(self) -> dict[str, Any] | None:
        """A copy of the journal; read from disk the first time."""
        if not self._loaded:
            self.read()
        return copy.deepcopy(self._doc)

    @property
    def live(self) -> dict[str, Any] | None:
        """The journal itself, not a copy: for a quick read of what a transfer reports. Callers
        must not change it."""
        return self._doc

    def _load(self) -> dict[str, Any] | None:
        try:
            raw = self.path.read_bytes()
        except FileNotFoundError:
            return None
        except OSError as error:
            self.problems.append(f"The install journal cannot be read ({error.strerror or error}).")
            return None
        try:
            data = json.loads(raw.decode("utf-8-sig"))
            if (not isinstance(data, dict) or data.get("schemaVersion") != SCHEMA_VERSION
                    or data.get("state") not in STATES
                    or not isinstance(data.get("bundleId"), str)
                    or not isinstance(data.get("id"), str)):
                raise ValueError("not an install journal of this version")
        except (UnicodeError, ValueError) as error:
            self._quarantine(error)
            return None
        return data

    def _quarantine(self, error: Exception) -> None:
        for number in range(1, 100):
            target = self.path.with_name(f"install-journal.corrupt-{number}.json")
            if not target.exists():
                try:
                    os.replace(self.path, target)
                    self.problems.append(f"The install journal was unreadable ({error}); it was "
                                         f"moved to {target.name} and nothing was resumed.")
                except OSError:
                    self.problems.append(f"The install journal is unreadable ({error}).")
                return

    # --- writing -----------------------------------------------------------------------

    def _stamp(self) -> str:
        return utc_text(self._now())

    def _write(self) -> None:
        assert self._doc is not None
        self._doc["updatedAt"] = self._stamp()
        atomic_write_text(self.path, json_text(self._doc))

    def begin(self, **fields: Any) -> dict[str, Any]:
        """Start a journal for a new install (state ``queued``), replacing any finished one."""
        stamp = self._stamp()
        self._doc = {
            "schemaVersion": SCHEMA_VERSION, "id": f"inst-{uuid4().hex[:12]}", "state": "queued",
            "outcome": None, "startedAt": stamp, "updatedAt": stamp, "finishedAt": None,
            "history": [{"state": "queued", "at": stamp}], "resumable": False,
            "interruptedAt": None, "rolledBack": False, "error": None, "progress": None,
            "artifacts": [], "compatibility": None, "health": None, **fields,
        }
        self._loaded = True
        self._last_progress = float("-inf")
        self._write()
        return copy.deepcopy(self._doc)

    def transition(self, state: str, *, note: str | None = None, **fields: Any) -> dict[str, Any]:
        """Move to ``state`` (writing it to disk first) and merge ``fields`` into the journal."""
        if not self._loaded:
            self.read()
        if self._doc is None:
            raise JournalError("There is no install in progress.")
        current = self._doc["state"]
        if state not in STATES or state not in _TRANSITIONS.get(current, frozenset()):
            raise JournalError(f"An install cannot go from {current} to {state}.")
        if current == "done" and self._doc.get("outcome") != "staged":
            raise JournalError("Only a staged bundle can be activated or discarded.")
        stamp = self._stamp()
        entry: dict[str, Any] = {"state": state, "at": stamp}
        if note:
            entry["note"] = note
        self._doc.update(fields)
        self._doc["state"] = state
        self._doc["history"].append(entry)
        if state in ("done", "failed", "cancelled"):
            self._doc["finishedAt"] = stamp
            self._doc["progress"] = None
        elif state in ACTIVE_STATES:
            self._doc["finishedAt"] = None
            self._doc["resumable"] = False
            self._doc["interruptedAt"] = None
        self._last_progress = float("-inf")
        self._write()
        return copy.deepcopy(self._doc)

    def update(self, **fields: Any) -> dict[str, Any]:
        """Merge ``fields`` into the journal without changing its state."""
        if not self._loaded:
            self.read()
        if self._doc is None:
            raise JournalError("There is no install in progress.")
        self._doc.update(fields)
        self._write()
        return copy.deepcopy(self._doc)

    def progress(self, item: str, done: int, total: int | None, *, force: bool = False) -> None:
        """Remember the progress of a transfer; written to disk at most every half second (a
        transfer reports every chunk) unless ``force``."""
        if self._doc is None:
            return
        fraction = None if not total else max(0.0, min(1.0, done / total))
        self._doc["progress"] = {"item": item, "done": done, "total": total, "fraction": fraction}
        if force or self._monotonic() - self._last_progress >= self._interval:
            self._last_progress = self._monotonic()
            self._write()

    def forget(self) -> None:
        """Remove the journal file (the staging directory it named has been dealt with)."""
        self._doc = None
        self._loaded = True
        try:
            self.path.unlink()
        except OSError:
            pass

    # --- questions ---------------------------------------------------------------------

    @property
    def state(self) -> str | None:
        document = self._doc if self._loaded else self.read()
        return document["state"] if document else None
