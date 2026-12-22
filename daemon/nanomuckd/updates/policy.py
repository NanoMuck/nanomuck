"""User-level update settings and the record of what the app last learned (checklist UPD-2).

These belong to the person using the computer, not to a project: one small file, ``updates.json``,
in the folder the daemon already keeps per-user settings in. That folder is
``NANOMUCK_SETTINGS_DIR`` when set, else ``%LOCALAPPDATA%\\NanoMuck``
(``~/.config/NanoMuck`` where there is no ``LOCALAPPDATA``): the rule
``design_suite.binding_path`` uses for the private tool bindings, which the tests keep identical.
Nothing here is ever written into a project folder, so sharing or exporting a project never
carries someone's update choice.

The file holds three things:

``settings``   ``mode``: ``notify`` (default), ``install_when_idle`` or ``off``; ``channel``:
               ``lts`` (default), ``preview`` or ``custom``. The channel is for display: it uses
               the toolchain channel names and does not change where updates come from
               (docs/UPDATES.md).
``lastCheck``  when the app last looked for an update, how it went and the version it found, so
               the settings screen can say so after a restart. The daemon only stores it; the
               desktop shell does the checking.
``applying``   the update the app last started installing (version, when). It lets the pair check
               tell "restart to finish the update" from "repair" (compat.py).

Reads never fail the caller: a missing file means the defaults; an unreadable or unknown value is
replaced by the default and ``problem`` says so, which the screen shows. Writes go through a
temporary file and an atomic replace, keep every key this version does not know (a newer
NanoMuck may have written it), and set a file that could not be read aside as
``updates.json.corrupt`` instead of overwriting it.
"""

from __future__ import annotations

import json
import os
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

MODES: tuple[str, ...] = ("notify", "install_when_idle", "off")
CHANNELS: tuple[str, ...] = ("lts", "preview", "custom")
DEFAULT_MODE = "notify"
DEFAULT_CHANNEL = "lts"
FILE_NAME = "updates.json"
SCHEMA_VERSION = 1
WRITE_ATTEMPTS = 5  # an antivirus scan can hold the file for a moment on Windows

UpdateMode = Literal["notify", "install_when_idle", "off"]
UpdateChannel = Literal["lts", "preview", "custom"]
CheckOutcome = Literal["up_to_date", "available", "failed", "skipped"]


def settings_directory() -> Path:
    """The per-user settings folder, resolved when asked so a test can point it elsewhere."""
    configured = os.environ.get("NANOMUCK_SETTINGS_DIR")
    if configured:
        return Path(configured)
    return Path(os.environ.get("LOCALAPPDATA", str(Path.home() / ".config"))) / "NanoMuck"


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=UTC)


class UpdateSettings(BaseModel):
    mode: UpdateMode = "notify"
    channel: UpdateChannel = "lts"
    automaticChecks: bool = Field(
        default=True, description="False only when updates are off: no request is ever made.")


class SettingsPatch(BaseModel):
    """What ``PUT /api/v1/updates/settings`` accepts: only the fields to change."""

    model_config = ConfigDict(extra="forbid")
    mode: UpdateMode | None = None
    channel: UpdateChannel | None = None


class LastCheck(BaseModel):
    at: datetime
    outcome: CheckOutcome
    trigger: Literal["automatic", "manual"] = "automatic"
    version: str | None = Field(default=None, max_length=64)
    message: str = Field(default="", max_length=600)

    _at_is_aware = field_validator("at")(_aware)


class CheckRecord(BaseModel):
    """What the app reports after a check (``POST /api/v1/updates/last-check``); the service adds
    the time itself."""

    model_config = ConfigDict(extra="forbid")
    outcome: CheckOutcome
    trigger: Literal["automatic", "manual"] = "automatic"
    version: str | None = Field(default=None, max_length=64)
    message: str = Field(default="", max_length=600)


class Applying(BaseModel):
    version: str = Field(max_length=64)
    at: datetime

    _at_is_aware = field_validator("at")(_aware)


class ApplyingRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: str = Field(min_length=1, max_length=64)


class StoredUpdates(BaseModel):
    """``GET /api/v1/updates/settings``: settings first, so a reader that looks for ``"mode"``
    finds the setting (the desktop shell reads this answer without a JSON parser)."""

    settings: UpdateSettings
    lastCheck: LastCheck | None = None
    applying: Applying | None = None
    problem: str | None = None
    location: str


@dataclass
class _Loaded:
    raw: dict[str, Any]
    problem: str | None
    existed: bool


class UpdateStore:
    """Reads and writes ``updates.json``. One lock serialises read-modify-write cycles; the file
    itself is replaced atomically, so a reader never sees half a write."""

    def __init__(self, directory: Callable[[], Path] | Path | None = None, *,
                 now: Callable[[], datetime] = lambda: datetime.now(UTC)) -> None:
        self._directory = directory
        self._now = now
        self._lock = threading.Lock()

    @property
    def path(self) -> Path:
        directory = self._directory() if callable(self._directory) else self._directory
        return (directory or settings_directory()) / FILE_NAME

    # ---------------------------------------------------------------------------------- read
    def _load(self) -> _Loaded:
        try:
            text = self.path.read_text(encoding="utf-8-sig")
        except FileNotFoundError:
            return _Loaded({}, None, False)
        except (OSError, UnicodeError) as error:
            return _Loaded({}, f"The saved update settings could not be read ({error}).", True)
        try:
            parsed = json.loads(text)
        except json.JSONDecodeError:
            return _Loaded({}, "The saved update settings are not valid JSON.", True)
        if not isinstance(parsed, dict):
            return _Loaded({}, "The saved update settings do not have the expected shape.", True)
        return _Loaded(parsed, None, True)

    def read(self) -> StoredUpdates:
        with self._lock:
            return self._stored(self._load())

    def _stored(self, loaded: _Loaded) -> StoredUpdates:
        raw, problems = loaded.raw, []
        if loaded.problem:
            problems.append(loaded.problem)
        block = raw.get("settings") if isinstance(raw.get("settings"), dict) else {}
        mode = block.get("mode", DEFAULT_MODE)
        if mode not in MODES:
            problems.append(f"The saved update mode {str(mode)[:40]!r} is not one this version "
                            f"knows; '{DEFAULT_MODE}' is used until you choose one.")
            mode = DEFAULT_MODE
        channel = block.get("channel", DEFAULT_CHANNEL)
        if channel not in CHANNELS:
            problems.append(f"The saved update channel {str(channel)[:40]!r} is not one this "
                            f"version knows; '{DEFAULT_CHANNEL}' is shown.")
            channel = DEFAULT_CHANNEL
        last_check = self._model(LastCheck, raw.get("lastCheck"))
        if raw.get("lastCheck") is not None and last_check is None:
            problems.append("The saved record of the last check could not be used and was ignored.")
        return StoredUpdates(
            settings=UpdateSettings(mode=mode, channel=channel, automaticChecks=mode != "off"),
            lastCheck=last_check, applying=self._model(Applying, raw.get("applying")),
            problem=" ".join(problems) or None, location=str(self.path))

    @staticmethod
    def _model(model: type[BaseModel], value: Any) -> Any:
        if not isinstance(value, dict):
            return None
        try:
            return model.model_validate(value)
        except ValueError:
            return None

    # --------------------------------------------------------------------------------- write
    def _write(self, loaded: _Loaded, changes: dict[str, Any]) -> StoredUpdates:
        """Apply ``changes`` to what was read. ``settings`` is merged field by field; any other
        key is replaced, and removed when its new value is ``None``."""
        raw = dict(loaded.raw)  # keeps the keys a newer version wrote
        settings = dict(raw["settings"]) if isinstance(raw.get("settings"), dict) else {}
        changes = dict(changes)
        settings.update(changes.pop("settings", {}))
        for key, value in changes.items():
            if value is None:
                raw.pop(key, None)
            else:
                raw[key] = value
        # A file written by a newer NanoMuck keeps its own (higher) version: this one must not
        # claim it as its own by writing a lower number over it.
        existing = raw.get("schemaVersion")
        raw["schemaVersion"] = (existing if isinstance(existing, int) and existing > SCHEMA_VERSION
                                else SCHEMA_VERSION)
        if settings:
            raw["settings"] = settings
        path = self.path
        path.parent.mkdir(parents=True, exist_ok=True)
        note = None
        if loaded.problem and loaded.existed:
            try:  # never destroy what could not be read: set it aside
                os.replace(path, path.with_name(path.name + ".corrupt"))
                note = (f"{loaded.problem} It was set aside as {path.name}.corrupt and "
                        "replaced by a new file.")
            except OSError:
                note = loaded.problem
        temporary = path.with_name(f"{path.name}.{os.getpid()}.tmp")
        try:
            temporary.write_text(json.dumps(raw, indent=2, sort_keys=True) + "\n",
                                 encoding="utf-8")
            for attempt in range(WRITE_ATTEMPTS):
                try:
                    os.replace(temporary, path)
                    break
                except PermissionError:
                    if attempt == WRITE_ATTEMPTS - 1:
                        raise
                    time.sleep(0.05)
        finally:
            temporary.unlink(missing_ok=True)
        stored = self._stored(_Loaded(raw, None, True))
        return stored.model_copy(update={"problem": " ".join(filter(None, [note, stored.problem]))
                                         or None})

    def update_settings(self, patch: SettingsPatch) -> StoredUpdates:
        with self._lock:
            loaded = self._load()
            changes = {key: value for key, value in patch.model_dump().items()
                       if value is not None}
            if not changes:
                return self._stored(loaded)
            return self._write(loaded, {"settings": changes})

    def record_check(self, record: CheckRecord) -> StoredUpdates:
        with self._lock:
            last = LastCheck(at=self._now(), **record.model_dump())
            return self._write(self._load(), {"lastCheck": last.model_dump(mode="json")})

    def record_applying(self, record: ApplyingRecord) -> StoredUpdates:
        with self._lock:
            marker = Applying(version=record.version, at=self._now())
            return self._write(self._load(), {"applying": marker.model_dump(mode="json")})

    def clear_applying(self) -> StoredUpdates:
        with self._lock:
            loaded = self._load()
            if "applying" not in loaded.raw:
                return self._stored(loaded)
            return self._write(loaded, {"applying": None})
