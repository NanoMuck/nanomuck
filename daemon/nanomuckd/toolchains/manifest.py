"""Versioned toolchain manifests (TC-1): one tested bundle of tools, PDKs and runtime layout.

A manifest (``runtime/toolchains/*.json``, schema ``schemas/toolchain-manifest.schema.json``)
says exactly what a bundle is: every tool and PDK with a version, an immutable pin (a commit SHA,
a flake narHash or an artifact digest) and the evidence it passed. A tool without an immutable pin
is invalid unless it is marked ``external`` (provided by the user), which makes it unverified.

``validate_manifest`` returns every problem with its JSON pointer, so a draft built from a runtime
that could not be read (null values) fails with the exact missing fields. ``load_manifests`` reads
a directory; an invalid file is reported, never used, and a bundle id found twice is used by
nobody (an ambiguous pin must not be resolved by file order).

The identity of a manifest is the SHA-256 of its canonical JSON (sorted keys, no whitespace), so a
checkout with CRLF endings and one with LF endings agree.
"""

from __future__ import annotations

import hashlib
import json
import re
import threading
from dataclasses import dataclass, field
from datetime import datetime
from functools import lru_cache
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator
from jsonschema.exceptions import best_match

from nanomuckd.resource_files import is_frozen

SCHEMA_VERSION = 1
MANIFEST_SCHEMA = "toolchain-manifest.schema.json"
LOCK_SCHEMA = "project-lock.schema.json"
MAX_MANIFEST_BYTES = 1024 * 1024
GIT_SHA = re.compile(r"^[0-9a-f]{40}$")
NAR_HASH = re.compile(r"^sha256-[A-Za-z0-9+/]{43}=$")
SHA256 = re.compile(r"^[0-9a-f]{64}$")
STATUS_RANK = {"released": 0, "candidate": 1, "draft": 2, "withdrawn": 3}
IMMUTABLE_KINDS = {
    "nix-flake": "a commit SHA or a flake narHash in source.revision",
    "git": "a commit SHA in source.revision",
    "ciel": "a commit SHA in source.revision",
    "release-asset": "the SHA-256 of the artifact in source.digest",
    "apt": "the SHA-256 of the package file in source.digest",
}


def repo_root() -> Path:
    return Path(__file__).resolve().parents[3]


def resource_dir() -> Path:
    return Path(__file__).resolve().parents[1] / "resources"


def schema_path(name: str) -> Path:
    """The copy packaged with the daemon, else the repository's own (a source checkout). The
    packaged one wins so that an installed daemon never reads a schema from a folder that merely
    sits where the repository would be, not even when its own copy is missing."""
    packaged = resource_dir() / name
    if packaged.is_file() or is_frozen():
        return packaged
    return repo_root() / "schemas" / name


@lru_cache(maxsize=8)
def _validator(name: str) -> Draft202012Validator:
    schema = json.loads(schema_path(name).read_text(encoding="utf-8"))
    Draft202012Validator.check_schema(schema)
    return Draft202012Validator(schema)


def schema_validator(name: str) -> Draft202012Validator:
    return _validator(name)


def manifest_directories() -> list[Path]:
    """Where the bundle manifests are: packaged with the daemon (``resources/toolchains``), else
    ``runtime/toolchains`` of a source checkout. What the manifests say is "verified", so an
    installed daemon reads only its own packaged copy."""
    packaged = resource_dir() / "toolchains"
    if packaged.is_dir():
        return [packaged]
    if is_frozen():
        return []
    repo = repo_root() / "runtime" / "toolchains"
    return [repo] if repo.is_dir() else []


# ---------------------------------------------------------------------------------------
# Identity
# ---------------------------------------------------------------------------------------


def canonical_json(data: Any) -> str:
    """Sorted keys, no whitespace, ASCII: the same bytes on every machine."""
    return json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=True)


def sha256_json(data: Any) -> str:
    return hashlib.sha256(canonical_json(data).encode("ascii")).hexdigest()


def sha256_lf(data: bytes) -> str:
    """SHA-256 with CRLF read as LF: a text file hashes alike in a Windows and a Linux checkout."""
    return hashlib.sha256(data.replace(b"\r\n", b"\n")).hexdigest()


def sha256_file(path: Path, hashing: str = "lf-normalized") -> str | None:
    try:
        data = path.read_bytes()
    except OSError:
        return None
    return sha256_lf(data) if hashing == "lf-normalized" else hashlib.sha256(data).hexdigest()


# ---------------------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Problem:
    """One thing wrong (or worth saying) about a document, located by a JSON pointer."""

    path: str
    message: str
    code: str = "invalid"
    severity: str = "error"

    def as_dict(self) -> dict[str, str]:
        return {"path": self.path, "message": self.message, "code": self.code,
                "severity": self.severity}

    def __str__(self) -> str:
        return f"{self.path or '/'}: {self.message}"


def pointer(parts: Any) -> str:
    return "".join("/" + str(part).replace("~", "~0").replace("/", "~1") for part in parts)


def schema_problems(name: str, data: Any) -> list[Problem]:
    """Structural problems; a null where a value is required reads as "could not be read"."""
    problems: list[Problem] = []
    for error in sorted(schema_validator(name).iter_errors(data),
                        key=lambda item: [str(part) for part in item.absolute_path]):
        path = pointer(error.absolute_path)
        if error.validator == "required" and isinstance(error.instance, dict):
            for missing in error.validator_value:
                if missing not in error.instance:
                    problems.append(Problem(f"{path}/{missing}", "required value is missing",
                                            "missing-value"))
            continue
        if error.validator in {"anyOf", "oneOf"} and error.context:
            error = best_match(error.context) or error
            path = pointer(error.absolute_path) or path
        if error.instance is None:
            problems.append(Problem(path, "no value (null): it could not be read or was not "
                                    "provided", "missing-value"))
        else:
            problems.append(Problem(path, error.message[:300], "schema"))
    return problems


def _is_object(value: Any) -> bool:
    return isinstance(value, dict)


def _valid_time(text: Any) -> bool:
    try:
        datetime.fromisoformat(str(text).replace("Z", "+00:00"))
    except ValueError:
        return False
    return True


def _portable_path(path: str) -> bool:
    return not (path.startswith(("/", "\\")) or "\\" in path or re.match(r"^[A-Za-z]:", path)
                or ".." in path.split("/") or path == "")


def _pin_problems(index: int, tool: dict[str, Any]) -> list[Problem]:
    base = f"/tools/{index}"
    label = f"tool '{tool.get('id')}'"
    source = tool.get("source")
    if not _is_object(source):
        return [Problem(f"{base}/source", f"{label} has no source: an immutable revision or an "
                        "artifact digest is required unless the tool is external (provided by the "
                        "user, unverified)", "missing-immutable-pin")]
    kind = source.get("kind")
    revision, digest = source.get("revision"), source.get("digest")
    ok_revision = isinstance(revision, str) and bool(GIT_SHA.match(revision)
                                                     or NAR_HASH.match(revision))
    ok_digest = isinstance(digest, str) and bool(SHA256.match(digest))
    if kind in {"release-asset", "apt"}:
        if not ok_digest:
            return [Problem(f"{base}/source/digest", f"{label} ({kind}) needs the SHA-256 of the "
                            "artifact: a version string is not immutable", "missing-immutable-pin")]
        return []
    if kind in {"git", "ciel"}:
        if not (isinstance(revision, str) and GIT_SHA.match(revision)):
            return [Problem(f"{base}/source/revision", f"{label} ({kind}) needs a commit SHA",
                            "missing-immutable-pin")]
        return []
    if not (ok_revision or ok_digest):
        need = IMMUTABLE_KINDS.get(str(kind), "an immutable revision or digest")
        return [Problem(f"{base}/source/revision", f"{label} has no immutable pin: it needs {need}",
                        "missing-immutable-pin")]
    return []


def semantic_problems(data: dict[str, Any]) -> list[Problem]:
    """Rules a schema cannot say: duplicate ids, immutable pins, evidence links."""
    problems: list[Problem] = []
    tools = data.get("tools") if isinstance(data.get("tools"), list) else []
    pdks = data.get("pdks") if isinstance(data.get("pdks"), list) else []
    evidence = data.get("evidence") if isinstance(data.get("evidence"), list) else []
    for collection, section, key, label in ((tools, "tools", "id", "tool"),
                                            (pdks, "pdks", "name", "PDK"),
                                            (evidence, "evidence", "id", "evidence")):
        seen: dict[str, int] = {}
        for index, item in enumerate(collection):
            name = item.get(key) if _is_object(item) else None
            if isinstance(name, str):
                if name in seen:
                    problems.append(Problem(
                        f"/{section}/{index}/{key}",
                        f"duplicate {label} '{name}' (also entry {seen[name]})", "duplicate-id"))
                seen.setdefault(name, index)
    evidence_ids = {item.get("id") for item in evidence if _is_object(item)}
    for index, item in enumerate(evidence):
        if not _is_object(item):
            continue
        path, url = item.get("path"), item.get("url")
        if (path is None) == (url is None):
            problems.append(Problem(f"/evidence/{index}", "exactly one of path and url is "
                                    "required", "evidence-location"))
        if isinstance(path, str) and not _portable_path(path):
            problems.append(Problem(f"/evidence/{index}/path", "must be a relative path with "
                                    "forward slashes, inside the repository", "evidence-path"))
        if isinstance(url, str) and not url.startswith("https://"):
            problems.append(Problem(f"/evidence/{index}/url", "must be an https URL",
                                    "evidence-url"))
    for index, tool in enumerate(tools):
        if not _is_object(tool):
            continue
        external = tool.get("external") is True
        if not external:
            problems.extend(_pin_problems(index, tool))
        links = tool.get("evidence") if isinstance(tool.get("evidence"), list) else []
        if not external and not links:
            problems.append(Problem(f"/tools/{index}/evidence", f"tool '{tool.get('id')}' links "
                                    "no verification evidence", "no-evidence"))
        for link in links:
            if link not in evidence_ids:
                problems.append(Problem(f"/tools/{index}/evidence", f"unknown evidence '{link}'",
                                        "unknown-evidence"))
    for index, pdk in enumerate(pdks):
        if not _is_object(pdk):
            continue
        links = pdk.get("evidence") if isinstance(pdk.get("evidence"), list) else []
        if not links:
            problems.append(Problem(f"/pdks/{index}/evidence", f"PDK '{pdk.get('name')}' links "
                                    "no verification evidence", "no-evidence"))
        for link in links:
            if link not in evidence_ids:
                problems.append(Problem(f"/pdks/{index}/evidence", f"unknown evidence '{link}'",
                                        "unknown-evidence"))
    if data.get("supersedes") is not None and data.get("supersedes") == data.get("id"):
        problems.append(Problem("/supersedes", "a bundle cannot supersede itself", "supersedes"))
    if "createdAt" in data and not _valid_time(data.get("createdAt")):
        problems.append(Problem("/createdAt", "not a valid date and time", "timestamp"))
    return problems


def validate_manifest(data: Any) -> list[Problem]:
    """Every problem of a manifest document, with its JSON pointer; empty when it is valid."""
    if not _is_object(data):
        return [Problem("", "a manifest is a JSON object", "schema")]
    semantic = semantic_problems(data)
    # One problem per location: where a rule above says it better than the schema, keep the rule.
    covered = {item.path for item in semantic}
    unpinned = {item.path.split("/source")[0] for item in semantic
                if item.code == "missing-immutable-pin"}
    return [item for item in schema_problems(MANIFEST_SCHEMA, data)
            if item.path not in covered
            and not any(item.path.startswith(prefix + "/source") for prefix in unpinned)
            ] + semantic


# ---------------------------------------------------------------------------------------
# A loaded manifest and the set of them
# ---------------------------------------------------------------------------------------


def lock_pin(tool: dict[str, Any]) -> dict[str, Any]:
    """What a project lock records of a manifest tool: version, immutable pin, self-report."""
    source = tool.get("source") or {}
    return {"version": tool["version"], "revision": source.get("revision") or source.get("digest"),
            "reportedRevision": tool.get("reportedRevision")}


@dataclass(frozen=True)
class Manifest:
    data: dict[str, Any]
    sha256: str
    file: str

    @property
    def id(self) -> str:
        return self.data["id"]

    @property
    def channel(self) -> str:
        return self.data["channel"]

    @property
    def status(self) -> str:
        return self.data["status"]

    @property
    def title(self) -> str:
        return self.data["title"]

    @property
    def runtime(self) -> dict[str, Any]:
        return self.data["runtime"]

    def tool(self, tool_id: str) -> dict[str, Any] | None:
        return next((tool for tool in self.data["tools"] if tool["id"] == tool_id), None)

    def pdk(self, name: str) -> dict[str, Any] | None:
        return next((pdk for pdk in self.data["pdks"] if pdk["name"] == name), None)

    def pinned_tools(self) -> dict[str, dict[str, Any]]:
        """Tools a lock can pin: the verified (non-external) ones."""
        return {tool["id"]: lock_pin(tool) for tool in self.data["tools"] if not tool["external"]}

    def unverified_tools(self) -> list[str]:
        return [tool["id"] for tool in self.data["tools"] if tool["external"]]

    def has_evidence(self) -> bool:
        return bool(self.data["evidence"])

    def summary(self) -> dict[str, Any]:
        """The manifest as the API shows it."""
        data = self.data
        return {
            "id": data["id"], "channel": data["channel"], "status": data["status"],
            "title": data["title"], "createdAt": data["createdAt"],
            "manifestSha256": self.sha256, "file": self.file, "platforms": data["platforms"],
            "runtime": data["runtime"], "supersedes": data["supersedes"],
            "tools": [{"id": tool["id"], "version": tool["version"],
                       "external": tool["external"], "verified": not tool["external"],
                       "reportedRevision": tool["reportedRevision"],
                       "source": tool["source"], "evidence": tool["evidence"]}
                      for tool in data["tools"]],
            "pdks": data["pdks"], "evidence": data["evidence"],
            "compatibility": data["compatibility"],
        }


@dataclass(frozen=True)
class InvalidManifest:
    file: str
    problems: list[Problem]
    bundle_id: str | None = None

    def as_dict(self) -> dict[str, Any]:
        return {"file": self.file, "bundleId": self.bundle_id,
                "problems": [item.as_dict() for item in self.problems]}


@dataclass
class ManifestSet:
    manifests: dict[str, Manifest] = field(default_factory=dict)
    invalid: list[InvalidManifest] = field(default_factory=list)
    directories: list[Path] = field(default_factory=list)

    def get(self, bundle_id: str) -> Manifest | None:
        return self.manifests.get(bundle_id)

    def ordered(self) -> list[Manifest]:
        """Released bundles first, then candidates, newest first within a status."""
        return sorted(self.manifests.values(),
                      key=lambda item: (STATUS_RANK[item.status], _negative(item.data["createdAt"]),
                                        item.id))

    def tool_ids(self) -> set[str]:
        return {tool["id"] for item in self.manifests.values() for tool in item.data["tools"]
                if not tool["external"]}

    def pdk_names(self) -> set[str]:
        return {pdk["name"] for item in self.manifests.values() for pdk in item.data["pdks"]}


def _negative(timestamp: str) -> list[int]:
    """Sort key that puts later timestamps first."""
    return [-ord(char) for char in timestamp]


def load_manifest_file(path: Path) -> Manifest | InvalidManifest:
    try:
        raw = path.read_bytes()
    except OSError as error:
        return InvalidManifest(path.name, [Problem("", f"cannot be read: {error.strerror or error}",
                                                   "unreadable")])
    if len(raw) > MAX_MANIFEST_BYTES:
        return InvalidManifest(path.name, [Problem("", "larger than 1 MiB", "too-large")])
    try:
        data = json.loads(raw.decode("utf-8-sig"))
    except (UnicodeError, ValueError) as error:
        return InvalidManifest(path.name, [Problem("", f"not valid JSON: {error}", "json")])
    problems = validate_manifest(data)
    bundle_id = data.get("id") if _is_object(data) and isinstance(data.get("id"), str) else None
    if problems:
        return InvalidManifest(path.name, problems, bundle_id)
    return Manifest(data=data, sha256=sha256_json(data), file=path.name)


def load_manifests(directories: list[Path] | None = None) -> ManifestSet:
    """Every ``*.json`` of the directories. Invalid files are listed, never used; a bundle id that
    appears in two files is used by neither."""
    chosen = list(directories) if directories is not None else manifest_directories()
    result = ManifestSet(directories=chosen)
    found: dict[str, list[Manifest]] = {}
    for directory in chosen:
        for path in sorted(directory.glob("*.json")):
            loaded = load_manifest_file(path)
            if isinstance(loaded, InvalidManifest):
                result.invalid.append(loaded)
            else:
                found.setdefault(loaded.id, []).append(loaded)
    for bundle_id, items in found.items():
        if len(items) == 1:
            result.manifests[bundle_id] = items[0]
            continue
        for item in items:
            result.invalid.append(InvalidManifest(
                item.file, [Problem("/id", f"bundle id '{bundle_id}' is also used by "
                                    + ", ".join(other.file for other in items if other is not item)
                                    + "; an ambiguous bundle is not used", "duplicate-bundle-id")],
                bundle_id))
    return result


class ManifestSource:
    """The manifests of a directory, reloaded when a file changes."""

    def __init__(self, directories: list[Path] | None = None) -> None:
        self._directories = directories
        self._lock = threading.Lock()
        self._signature: tuple | None = None
        self._set = ManifestSet()

    def current(self) -> ManifestSet:
        directories = (list(self._directories) if self._directories is not None
                       else manifest_directories())
        signature = []
        for directory in directories:
            for path in sorted(directory.glob("*.json")):
                try:
                    stat = path.stat()
                except OSError:
                    continue
                signature.append((str(path), stat.st_mtime_ns, stat.st_size))
        key = tuple(signature)
        with self._lock:
            if key != self._signature:
                self._set = load_manifests(directories)
                self._signature = key
            return self._set


def verify_evidence(data: dict[str, Any], root: Path) -> list[Problem]:
    """Check that every linked evidence file exists under ``root`` and has the recorded SHA-256
    (a developer and CI check: a packaged daemon does not carry the repository)."""
    problems: list[Problem] = []
    for index, item in enumerate(data.get("evidence", [])):
        if not _is_object(item) or not isinstance(item.get("path"), str):
            continue
        digest = sha256_file(root / item["path"], item.get("hashing", "lf-normalized"))
        if digest is None:
            problems.append(Problem(f"/evidence/{index}/path", f"{item['path']} does not exist",
                                    "evidence-missing"))
        elif digest != item.get("sha256"):
            problems.append(Problem(f"/evidence/{index}/sha256", f"{item['path']} has changed "
                                    f"since this manifest was made (now {digest}); make the "
                                    "manifest again", "evidence-changed"))
    return problems
