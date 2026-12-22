"""The project lock (TC-2): ``nanomuck.lock.json`` beside the project file.

A lock says which bundle a project is pinned to and records the exact tool and PDK versions and
revisions and the runtime layout. It is portable (no absolute path, LF endings, canonical key
order, so the same inputs always give the same bytes) and it is only ever written by an explicit
pin: opening a project, listing a lock or running a build never creates or rewrites one.

Reading never raises: a missing file is ``absent``, anything unusable is ``invalid`` with the
reasons, so a corrupt lock is a message to the user and not a crash.
"""

from __future__ import annotations

import json
import re
import threading
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from nanomuckd import earlier_name
from nanomuckd.projects import ProjectService
from nanomuckd.toolchains.manifest import (
    LOCK_SCHEMA,
    Manifest,
    Problem,
    schema_problems,
    sha256_lf,
)

LOCK_NAME = "nanomuck.lock.json"
LOCK_SCHEMA_VERSION = 1
MAX_LOCK_BYTES = 256 * 1024
PINNABLE = {"candidate", "released"}
KEY_ORDER = {
    "top": ("schemaVersion", "bundle", "tools", "pdk", "runtime", "descriptorSha256", "createdBy",
            "pinnedAt"),
    "bundle": ("id", "channel", "manifestSha256"),
    "tool": ("version", "revision", "reportedRevision"),
    "pdk": ("name", "version", "revision"),
    "runtime": ("base", "generation"),
    "createdBy": ("app", "daemon"),
}
_PATHLIKE = re.compile(r"^(?:[A-Za-z]:[\\/]|[\\/]{1,2}[^\s])|\\|/(?:mnt|home|Users|usr|opt)/")


class LockError(ValueError):
    """The lock cannot be built or written (a message for the user)."""


class LockConflict(LockError):
    """The lock on disk is not the one the caller looked at, or is not valid (HTTP 409)."""


class UnknownBundle(LockError):
    """The bundle id is not among the known manifests (HTTP 404)."""


def lock_path(descriptor_path: str | Path) -> Path:
    """The lock beside a descriptor; a project from the program's earlier name keeps its own."""
    folder = Path(descriptor_path).parent
    return folder / earlier_name.kept_name(folder, LOCK_NAME, earlier_name.LOCK)


def descriptor_sha256(descriptor_path: str | Path) -> str:
    """SHA-256 of the project descriptor, CRLF read as LF."""
    return sha256_lf(Path(descriptor_path).read_bytes())


def utc_text(moment: datetime | None = None) -> str:
    return (moment or datetime.now(UTC)).astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def _ordered(data: dict[str, Any], keys: tuple[str, ...]) -> dict[str, Any]:
    return {key: data[key] for key in keys if key in data}


def canonical_lock(lock: dict[str, Any]) -> dict[str, Any]:
    """The lock with its keys in the fixed order and its tools sorted by id."""
    result = _ordered(lock, KEY_ORDER["top"])
    result["bundle"] = _ordered(lock["bundle"], KEY_ORDER["bundle"])
    result["tools"] = {tool_id: _ordered(lock["tools"][tool_id], KEY_ORDER["tool"])
                       for tool_id in sorted(lock["tools"])}
    result["pdk"] = (_ordered(lock["pdk"], KEY_ORDER["pdk"]) if lock.get("pdk") else None)
    result["runtime"] = _ordered(lock["runtime"], KEY_ORDER["runtime"])
    result["createdBy"] = _ordered(lock["createdBy"], KEY_ORDER["createdBy"])
    return _ordered(result, KEY_ORDER["top"])


def lock_text(lock: dict[str, Any]) -> str:
    """The bytes of a lock file: two-space indent, LF, one final newline."""
    return json.dumps(canonical_lock(lock), indent=2, ensure_ascii=True) + "\n"


def lock_digest(text: str | bytes) -> str:
    return sha256_lf(text.encode("utf-8") if isinstance(text, str) else text)


def build_lock(manifest: Manifest, *, pdk_name: str | None, descriptor_digest: str,
               daemon_version: str, app: str | None = None,
               pinned_at: str | None = None) -> dict[str, Any]:
    """The lock that pins a project to ``manifest``. Refuses a bundle that cannot be pinned (a
    draft or withdrawn one) and one without a pin for the project's PDK."""
    if manifest.status not in PINNABLE:
        raise LockError(f"Bundle {manifest.id} is {manifest.status}: only candidate and released "
                        "bundles can be pinned.")
    tools = manifest.pinned_tools()
    if not tools:
        raise LockError(f"Bundle {manifest.id} pins no verified tool.")
    pdk = None
    if pdk_name:
        entry = manifest.pdk(pdk_name)
        if entry is None:
            known = ", ".join(item["name"] for item in manifest.data["pdks"]) or "none"
            raise LockError(f"Bundle {manifest.id} has no pin for the PDK {pdk_name} this project "
                            f"builds for (it covers: {known}).")
        pdk = {"name": entry["name"], "version": entry["version"], "revision": entry["revision"]}
    runtime = manifest.runtime
    return canonical_lock({
        "schemaVersion": LOCK_SCHEMA_VERSION,
        "bundle": {"id": manifest.id, "channel": manifest.channel,
                   "manifestSha256": manifest.sha256},
        "tools": tools, "pdk": pdk,
        "runtime": {"base": runtime["base"], "generation": runtime["generation"]},
        "descriptorSha256": descriptor_digest,
        "createdBy": {"app": app, "daemon": daemon_version},
        "pinnedAt": pinned_at or utc_text(),
    })


def validate_lock(data: Any) -> list[Problem]:
    """Every problem of a lock document: structure, a newer format, a path where none belongs."""
    if not isinstance(data, dict):
        return [Problem("", "a lock is a JSON object", "schema")]
    version = data.get("schemaVersion")
    if isinstance(version, int) and not isinstance(version, bool) and version > LOCK_SCHEMA_VERSION:
        return [Problem("/schemaVersion", f"written by a newer NanoMuck (lock format "
                        f"{version}; this one reads {LOCK_SCHEMA_VERSION}). Update the app.",
                        "unsupported-schema")]
    problems = schema_problems(LOCK_SCHEMA, data)

    def walk(node: Any, where: str) -> None:
        if isinstance(node, str) and _PATHLIKE.search(node):
            problems.append(Problem(where, "a lock holds no file paths (it must work on any "
                                    "machine)", "absolute-path"))
        elif isinstance(node, dict):
            for key, value in node.items():
                walk(value, f"{where}/{key}")
        elif isinstance(node, list):
            for index, value in enumerate(node):
                walk(value, f"{where}/{index}")

    walk(data, "")
    return problems


@dataclass
class LockRead:
    state: str  # absent | valid | invalid
    path: Path
    lock: dict[str, Any] | None = None
    sha256: str | None = None
    problems: list[Problem] = field(default_factory=list)


def read_lock(path: Path) -> LockRead:
    """The lock beside a descriptor. Never raises: unusable content is ``invalid``."""
    if not path.exists() and not path.is_symlink():
        return LockRead("absent", path)

    def invalid(*problems: Problem, digest: str | None = None) -> LockRead:
        return LockRead("invalid", path, None, digest, list(problems))

    if not path.is_file():
        return invalid(Problem("", f"{path.name} is not a regular file", "not-a-file"))
    try:
        if path.resolve().parent != path.parent.resolve():
            return invalid(Problem("", f"{path.name} must be a file in the project folder, not a "
                                   "link to another place", "outside-project"))
        raw = path.read_bytes()
    except OSError as error:
        return invalid(Problem("", f"cannot be read: {error.strerror or error}", "unreadable"))
    digest = sha256_lf(raw)
    if len(raw) > MAX_LOCK_BYTES:
        return invalid(Problem("", "larger than 256 KiB", "too-large"), digest=digest)
    try:
        data = json.loads(raw.decode("utf-8-sig"))
    except (UnicodeError, ValueError) as error:
        hint = (" It contains version-control conflict markers." if b"<<<<<<<" in raw
                or b">>>>>>>" in raw else "")
        return invalid(Problem("", f"not valid JSON: {error}.{hint}", "json"), digest=digest)
    problems = validate_lock(data)
    if problems:
        return invalid(*problems, digest=digest)
    return LockRead("valid", path, data, digest)


# One writer at a time per lock file: the pin routes run in worker threads, and two clicks (or two
# windows) must give one complete file, never a torn or interleaved one.
_GUARD = threading.Lock()
_WRITERS: dict[str, threading.Lock] = {}


def _writer(path: Path) -> threading.Lock:
    key = str(path.resolve()).lower()
    with _GUARD:
        return _WRITERS.setdefault(key, threading.Lock())


def write_lock(path: Path, lock: dict[str, Any], *, expected_sha256: str | None = None,
               replace_invalid: bool = False) -> str:
    """Write the lock atomically (temporary file, then replace) and return its digest.

    ``expected_sha256`` is the digest of the lock the caller looked at; ``"absent"`` means the
    caller saw none. A lock that changed in between raises ``LockConflict`` instead of being
    overwritten. An invalid lock is only replaced when ``replace_invalid`` says so. Only the lock
    file is touched.
    """
    text = lock_text(lock)
    problems = validate_lock(json.loads(text))
    if problems:
        raise LockError("The lock to write is not valid: "
                        + "; ".join(str(item) for item in problems))
    with _writer(path):
        current = read_lock(path)
        if expected_sha256 is not None:
            seen = "absent" if current.state == "absent" else current.sha256
            if seen != expected_sha256:
                raise LockConflict(f"{path.name} changed since you looked at it. Reload the "
                                   "project's toolchain state and choose again.")
        if current.state == "invalid" and not replace_invalid:
            raise LockConflict(f"{path.name} exists but is not valid (see its problems); replace "
                               "it only on purpose (replaceInvalid), or restore it from version "
                               "control.")
        ProjectService._atomic_write(path, text)  # noqa: SLF001 - the daemon's one atomic writer
    return lock_digest(text)
