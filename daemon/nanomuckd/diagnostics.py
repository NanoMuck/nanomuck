"""A local, redacted diagnostics bundle (checklist INS-8).

When something goes wrong the person needs a way to hand a bug report the facts without handing over
their machine. This module collects what the service already knows, shows exactly what would be
saved, redacts it, and writes one zip into a folder the person chose. Nothing is sent anywhere: this
module imports no networking library and opens no connection (``tests/daemon/test_diagnostics.py``
scans it and also fails any socket call made while a preview and an export run).

What a bundle holds (``ENTRY_IDS``), each one a separate entry the person can leave out:

* ``versions``      app, service and runtime versions, the build, the managed distribution;
* ``platform``      Windows or Linux build, processor, memory, WSL, virtualization, free disk, the
                    PC check of Runtime Setup, the names (not the values) of proxy settings;
* ``readiness``     the readiness record of the five parts with their evidence;
* ``doctor``        every tool's answer and the runtime protections the doctor checks;
* ``toolchains``    the toolchain bundles this app knows and what the runtime has installed;
* ``locks``         the toolchain lock state of the projects with recent runs (not their sources);
* ``setup-record``  the Runtime Setup record, and ``setup-log`` its log lines;
* ``jobs``          recent job RECORDS: metadata, the commands as run, the last N log lines;
* ``pipelines``     recent pipeline run records and the toolchain environment each recorded;
* ``daemon-log``    the tail of the service's log file;
* ``repair-log``    what Repair did and when.

What it never holds: project source files, waveforms, GDS or any run output, keys or tokens.

Redaction (``Redactor``) is by pattern and is not a guarantee: user names in paths become
``<user>``, the user's home ``~``, the machine name ``<machine>``, the WSL install location
``<wsl-location>``, e-mail addresses ``<email>``, IPv4 and IPv6 addresses ``<ip>`` (loopback and
version numbers stay), proxy settings ``<proxy>``, and tokens and secrets ``<secret>`` (``Bearer``
tokens, well-known key formats, URL credentials, private keys, and the value of any field named
token, secret, key, password and the like). A project's own file and folder names, and the text of
tool messages, stay as written: the preview shows all of it before anything is saved.

Routes (``build_router``):

* ``POST /api/v1/diagnostics/preview``  what would be saved: each entry's file name, size, redacted
  preview and what was redacted in it. Writes nothing.
* ``POST /api/v1/diagnostics/export``   ``{destination, include[], previewId?}``: writes
  ``nanomuck-diagnostics-<time>.zip`` into the folder, with a ``manifest.json`` that holds the
  SHA-256 of every file. Refuses a folder inside a project's ``.wafersmith`` or the install
  folder; needs an IDE origin. The zip is deterministic apart from its timestamp field.
"""

from __future__ import annotations

import asyncio
import hashlib
import io
import ipaddress
import json
import os
import platform
import re
import sys
import time
import uuid
import zipfile
from collections import Counter
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from nanomuckd.earlier_name import RUN_FOLDER
from nanomuckd.projects.project_file import project_files
from nanomuckd.readiness import SystemHost, describe_error

TOP = "nanomuck-diagnostics"
ZIP_STAMP = (2020, 1, 1, 0, 0, 0)  # every entry carries this date: the zip is deterministic
MAX_ENTRY_BYTES = 512 * 1024
PREVIEW_CHARS = MAX_ENTRY_BYTES  # the person is asked to read what is saved: all of it
MAX_JOB_FILE_BYTES = 4 * 1024 * 1024
MAX_DAEMON_LOG_READ = 256 * 1024
SNAPSHOT_SECONDS = 900
MAX_ROOTS = 5

ENTRY_IDS: tuple[str, ...] = (
    "versions", "platform", "readiness", "doctor", "toolchains", "locks", "setup-record",
    "setup-log", "jobs", "pipelines", "daemon-log", "repair-log",
)
NEVER: tuple[str, ...] = (
    "your project source files, testbenches or constraints",
    "waveforms, layouts (GDS) or any other output of a run",
    "passwords, tokens or keys (anything that looks like one is replaced)",
    "anything from outside NanoMuck's own records and logs",
)
NETWORK = ("Nothing is sent anywhere. This bundle is written to a folder you choose; sharing it is "
           "up to you.")
NOTICE = (
    "Redaction works by pattern and is not a guarantee: read the preview before you save. User "
    "names in paths, your home folder, this computer's name, the Linux disk's folder, e-mail and "
    "IP addresses, proxy settings and anything that looks like a key or a token are replaced. "
    "Project names, file and folder names and the text of tool messages are kept as they are."
)

README = (
    "NanoMuck diagnostics bundle\n"
    "================================\n\n"
    "This zip was made on your computer by NanoMuck and saved where you chose. Nothing was "
    "sent anywhere.\n\n"
    "What is inside: manifest.json lists every file with its size and SHA-256 and says what was "
    "left out. Each other file is one part of the bundle: versions, platform facts, the "
    "readiness record, the tool checks, toolchain detection, lock states, the Runtime Setup "
    "record and log, recent run and pipeline records, the end of the service log and the repair "
    "log. Only the parts you ticked are here.\n\n"
    "What is never inside: project source files, waveforms, layouts, run outputs, passwords, "
    "tokens or keys.\n\n"
    "Redaction: user names in paths became <user>, your home folder ~, this computer's name "
    "<machine>, the Linux disk's folder <wsl-location>, e-mail addresses <email>, IP addresses "
    "<ip>, proxy settings <proxy> and anything that looks like a secret <secret>. This works by "
    "pattern and is not a guarantee: open the files and read them before you share the bundle. "
    "Project names, file and folder names and the text of tool messages are kept as they "
    "were.\n\n"
    "To share it: attach this zip to a bug report. To check it, compare each file's SHA-256 "
    "with manifest.json.\n"
)

RULES: tuple[tuple[str, str, str], ...] = (
    ("user-path", "User names in paths", r"C:\Users\ada\Documents  ->  C:\Users\<user>\Documents"),
    ("home", "Your home folder", r"C:\Users\ada\chips  ->  ~\chips"),
    ("user-name", "Your user name", "Logged in as ada  ->  Logged in as <user>"),
    ("machine-name", "This computer's name", "DESKTOP-4F2A  ->  <machine>"),
    ("wsl-location", "The folder of the Linux disk", r"D:\NanoMuck\wsl  ->  <wsl-location>"),
    ("email", "E-mail addresses", "ada@example.org  ->  <email>"),
    ("ip", "IPv4 and IPv6 addresses (loopback and versions stay)", "10.1.2.3  ->  <ip>"),
    ("mac", "Hardware addresses", "aa:bb:cc:dd:ee:ff  ->  <mac>"),
    ("proxy", "Proxy settings", "HTTPS_PROXY=http://proxy.corp:8080  ->  HTTPS_PROXY=<proxy>"),
    ("secret", "Tokens, keys and passwords",
     "Authorization: Bearer abc...  ->  Authorization: Bearer <secret>"),
    ("private-key", "Private key blocks", "-----BEGIN PRIVATE KEY----- ...  ->  <private-key>"),
    ("onedrive", "The organisation in a OneDrive folder name",
     "OneDrive - Acme Ltd  ->  OneDrive - <org>"),
    ("sid", "Windows account identifiers", "S-1-5-21-...  ->  <sid>"),
)


# ------------------------------------------------------------------------------------ redaction

# An account name with one of these as its first word is left alone too ("All Users").
SYSTEM_ACCOUNTS = frozenset({"public", "default", "all", "nanomuck", "root", "shared",
                             "siliconbench", "defaultuser0", "<user>", "~"})
# Values that are not a secret: absent ones, redactions already made, and the scheme word of an
# "Authorization: Bearer <token>" header whose token the Bearer rule has replaced.
SKIP_VALUES = frozenset({"", "null", "none", "true", "false", "<secret>", "<proxy>", "***",
                         "****", "*****", "undefined", "bearer", "basic", "digest"})
STRONG_SECRET_ENDINGS = ("token", "secret", "password", "passwd", "pwd", "passphrase", "apikey",
                         "accesskey", "secretkey", "privatekey", "credential", "credentials",
                         "authorization", "cookie", "sessionid")
WEAK_SECRET_ENDINGS = ("key", "auth")
NOT_SECRET_NAMES = frozenset({"nopasswd"})

_PRIVATE_KEY = re.compile(
    r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|\Z)", re.S)
_URL_CREDENTIALS = re.compile(
    r"(?P<scheme>\b[A-Za-z][A-Za-z0-9+.\-]*://)(?P<userinfo>[^/\s@:]+(?::[^/\s@]*)?)@")
_AUTH_LINE = re.compile(
    r"""(?im)^(?P<head>\s*["']?(?:Proxy-)?Authorization["']?\s*[:=]\s*)(?P<value>[^\r\n]+)$""")
_BEARER = re.compile(
    r"(?i)\b(?P<scheme>Bearer)(?P<space>\s+)(?P<token>[A-Za-z0-9._~+/\-]{8,}={0,2})")
_BASIC = re.compile(
    r"(?i)\b(?P<scheme>Basic|Digest)(?P<space>\s+)(?P<token>(?=[A-Za-z0-9+/=_\-]*[0-9+/=])"
    r"[A-Za-z0-9+/=._\-]{12,})")
_TOKEN_FORMATS = tuple(re.compile(pattern) for pattern in (
    r"\bgh[pousr]_[A-Za-z0-9]{30,}\b",
    r"\bgithub_pat_[A-Za-z0-9_]{20,}\b",
    r"\bsk-[A-Za-z0-9_\-]{20,}",
    r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b",
    r"\bxox[abprs]-[A-Za-z0-9\-]{10,}",
    r"\bAIza[0-9A-Za-z_\-]{35}\b",
    r"\beyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}",
    r"\bnpm_[A-Za-z0-9]{30,}\b",
    r"\bglpat-[A-Za-z0-9_\-]{16,}",
))
_SECRET_FLAG = (r"--?[A-Za-z0-9_\-]*(?:token|secret|password|passwd|pwd|passphrase"
                r"|api[-_]?key|access[-_]?key|private[-_]?key)[A-Za-z0-9_\-]*")
_FLAG_SECRET = re.compile(
    rf"(?P<flag>(?<![A-Za-z0-9_]){_SECRET_FLAG})(?P<sep>\s+)(?P<value>[^\s\-][^\s]*)", re.I)
# A flag on its own in a list of arguments (a command as the job record keeps it): the next
# argument is its value.
_ARGV_FLAG = re.compile(_SECRET_FLAG, re.I)
_KEY_VALUE = re.compile(
    r"""(?P<name>(?<![A-Za-z0-9_])[A-Za-z_][A-Za-z0-9_.\-]{0,63})"""
    r"""(?P<sep>["']?\s*[:=]\s*)"""
    r"""(?P<value>"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;&)}\]"']+)""")
_EMAIL = re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9\-]+(?:\.[A-Za-z0-9\-]+)*\.[A-Za-z]{2,}")
_NAME_CHARACTER = r"""[^\\/\s"'<>|:*?`,;()\[\]{}]"""
# In a Windows account name also what the text around a path does not look like: an apostrophe
# inside a word (O'Brien) and words in brackets (Grace (Work)).
_ACCOUNT_WORD = (rf"""(?:{_NAME_CHARACTER}|(?<=\w)['`](?=\w)"""
                 r"""|\([^\\/\r\n"<>|:*?()]*\)|\{[^\\/\r\n"<>|:*?{}]*\})+""")
# Such a name can hold spaces: up to five words, when the path goes on or is in quotes.
_USER_PATH = re.compile(
    r"""(?<![A-Za-z0-9_.\-])(?P<head>(?:\\\\\?\\)?(?:[A-Za-z]:|/mnt/[A-Za-z])?[\\/]+"""
    rf"""(?:(?P<windows>Users)|home)[\\/]+)(?P<name>(?(windows){_ACCOUNT_WORD}"""
    rf"""(?:[ ]{_ACCOUNT_WORD}){{0,4}}(?=[\\/"])|(?!))|{_NAME_CHARACTER}+)""", re.I)
_ONEDRIVE = re.compile(r"(?i)\bOneDrive - [^\\/\r\n\"']+")
_SID = re.compile(r"\bS-1-5-21-\d+-\d+-\d+-\d+\b")
_MAC = re.compile(r"(?<![0-9A-Fa-f:\-])(?:[0-9A-Fa-f]{2}[:\-]){5}[0-9A-Fa-f]{2}(?![0-9A-Fa-f:\-])")
_IPV6 = re.compile(
    r"(?<![0-9A-Za-z:.])[0-9A-Fa-f:.]{3,}(?:%[0-9A-Za-z_.\-]+)?(?![0-9A-Za-z:])")
_OCTET = r"(?:25[0-5]|2[0-4]\d|1?\d?\d)"
_IPV4 = re.compile(rf"(?<![\w.])(?:{_OCTET}\.){{3}}{_OCTET}(?![\w])(?!\.\d)")
_VERSION_CONTEXT = re.compile(
    r"(?i)(?:\bversion|\bver|\bbuild|\brelease|\brev|\bkernel|\bv)\W{0,6}$")


def flat_name(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.lower())


def is_secret_name(name: str) -> bool:
    """A field called token, secret, key, password and the like: whatever it holds is replaced."""
    flat = flat_name(name)
    if not flat or flat in NOT_SECRET_NAMES or re.search(r"[\\/:]", name):
        return False  # a path or a URL is not the name of a field
    return flat.endswith(STRONG_SECRET_ENDINGS + WEAK_SECRET_ENDINGS)


def is_proxy_name(name: str) -> bool:
    return "proxy" in name.lower()


def _path_pattern(path: str) -> re.Pattern[str] | None:
    """A pattern for ``path`` in every spelling logs use: any slash style, repeated slashes, any
    case, and the WSL view of a drive path."""
    text = path.strip().rstrip("\\/")
    parts = [part for part in re.split(r"[\\/]+", text) if part]
    if len(parts) < 2 and not text.startswith(("/", "\\")):
        return None
    if not parts:
        return None
    body = r"[\\/]+".join(re.escape(part) for part in parts)
    drive = re.fullmatch(r"([A-Za-z]):", parts[0])
    if drive:  # also the WSL spelling /mnt/c/...
        wsl = r"[\\/]+".join(["mnt", re.escape(drive.group(1)), *(re.escape(p) for p in parts[1:])])
        body = rf"(?:(?:\\\\\?\\)?{body}|[\\/]+{wsl})"
    elif text.startswith(("/", "\\")):
        body = r"[\\/]+" + body
    return re.compile(
        rf"(?<![A-Za-z0-9_])({body})(?![A-Za-z0-9_~\-]|\.[A-Za-z0-9_])", re.I)


def _word_pattern(names: Iterable[str]) -> re.Pattern[str] | None:
    cleaned = sorted({name.strip() for name in names if name and len(name.strip()) >= 3},
                     key=len, reverse=True)
    if not cleaned:
        return None
    return re.compile(r"(?<![A-Za-z0-9_])(?:" + "|".join(re.escape(n) for n in cleaned)
                      + r")(?![A-Za-z0-9_])", re.I)


class Redactor:
    """Replaces what identifies the person or opens something. Counts what it replaced, by rule."""

    def __init__(self, *, home: str | None = None, users: Iterable[str] = (),
                 machines: Iterable[str] = (), wsl_locations: Iterable[str] = ()) -> None:
        self._locations = [pattern for pattern in
                           (_path_pattern(item) for item in sorted(
                               {item for item in wsl_locations if item}, key=len, reverse=True))
                           if pattern is not None]
        self._home = _path_pattern(home) if home else None
        self._users = _word_pattern(users)
        self._machines = _word_pattern(machines)

    @classmethod
    def for_this_machine(cls, wsl_locations: Iterable[str] = ()) -> Redactor:
        env = os.environ
        names = {env.get("USERNAME", ""), env.get("USER", ""), env.get("LOGNAME", "")}
        try:
            names.add(Path.home().name)
        except RuntimeError:
            pass
        machines = {env.get("COMPUTERNAME", ""), env.get("HOSTNAME", ""), platform.node(),
                    env.get("USERDOMAIN", "")}
        machines.discard("")
        try:
            home = str(Path.home())
        except RuntimeError:
            home = None
        return cls(home=home, users={name for name in names if name}, machines=machines,
                   wsl_locations=wsl_locations)

    # ------------------------------------------------------------------------- text

    def scrub_text(self, text: str, counts: Counter[str] | None = None) -> str:
        """``text`` with everything above replaced. ``counts`` receives the number per rule."""
        counts = counts if counts is not None else Counter()

        def swap(pattern: re.Pattern[str], replacement: str | Callable[[re.Match[str]], str],
                 rule: str, value: str) -> str:
            result, number = pattern.subn(replacement, value)
            if number:
                counts[rule] += number
            return result

        text = swap(_PRIVATE_KEY, "<private-key>", "private-key", text)
        text = swap(_URL_CREDENTIALS, r"\g<scheme><credentials>@", "secret", text)
        text = swap(_AUTH_LINE, lambda m: m["head"] + "<secret>", "secret", text)
        text = swap(_BEARER, lambda m: f"{m['scheme']}{m['space']}<secret>", "secret", text)
        text = swap(_BASIC, lambda m: f"{m['scheme']}{m['space']}<secret>", "secret", text)
        for pattern in _TOKEN_FORMATS:
            text = swap(pattern, "<secret>", "secret", text)
        text = swap(_FLAG_SECRET, lambda m: f"{m['flag']}{m['sep']}<secret>", "secret", text)

        def key_value(match: re.Match[str]) -> str:
            name, value = match["name"], match["value"]
            bare = value.strip("\"'").strip().lower()
            if bare in SKIP_VALUES:
                return match[0]
            quote = value[0] if value[:1] in "\"'" else ""
            if is_proxy_name(name):
                counts["proxy"] += 1
                return f"{name}{match['sep']}{quote}<proxy>{quote}"
            if not is_secret_name(name):
                return match[0]
            if flat_name(name).endswith(WEAK_SECRET_ENDINGS) and not flat_name(name).endswith(
                    STRONG_SECRET_ENDINGS) and re.fullmatch(r"\d{1,4}", bare):
                return match[0]  # "key: 3" is not a key
            counts["secret"] += 1
            return f"{name}{match['sep']}{quote}<secret>{quote}"

        text = _KEY_VALUE.sub(key_value, text)
        text = swap(_EMAIL, "<email>", "email", text)
        for pattern in self._locations:
            text = swap(pattern, "<wsl-location>", "wsl-location", text)
        if self._home is not None:
            text = swap(self._home, "~", "home", text)

        def user_path(match: re.Match[str]) -> str:
            if match["name"].split(" ")[0].lower() in SYSTEM_ACCOUNTS:
                return match[0]
            counts["user-path"] += 1
            return match["head"] + "<user>"

        text = _USER_PATH.sub(user_path, text)
        text = swap(_ONEDRIVE, "OneDrive - <org>", "onedrive", text)
        if self._users is not None:
            text = swap(self._users, "<user>", "user-name", text)
        if self._machines is not None:
            text = swap(self._machines, "<machine>", "machine-name", text)
        text = swap(_SID, "<sid>", "sid", text)
        text = swap(_MAC, "<mac>", "mac", text)

        def ipv6(match: re.Match[str]) -> str:
            candidate = match[0]
            tail = "." if candidate.endswith(".") and not candidate.endswith("..") else ""
            core = candidate[:-1] if tail else candidate
            if core.count(":") < 2:
                return candidate
            try:
                address = ipaddress.ip_address(core)
            except ValueError:
                return candidate
            if address.version != 6 or address.is_loopback or address.is_unspecified:
                return candidate
            counts["ip"] += 1
            return "<ip>" + tail

        text = _IPV6.sub(ipv6, text)

        def ipv4(match: re.Match[str]) -> str:
            value = match[0]
            before = match.string[max(0, match.start() - 24):match.start()]
            if _VERSION_CONTEXT.search(before):
                return value  # "WSL version: 2.3.26.0" is a version, not an address
            if value.startswith("127.") or value == "0.0.0.0":
                return value
            counts["ip"] += 1
            return "<ip>"

        return _IPV4.sub(ipv4, text)

    # ------------------------------------------------------------------------- data

    def scrub_data(self, value: Any, counts: Counter[str] | None = None) -> Any:
        """The same over JSON-like data: every string, every key, and the value of any field whose
        name says it is a secret."""
        counts = counts if counts is not None else Counter()
        if isinstance(value, str):
            return self.scrub_text(value, counts)
        if isinstance(value, dict):
            result: dict[Any, Any] = {}
            for key, item in value.items():
                name = self.scrub_text(key, counts) if isinstance(key, str) else key
                scalar = isinstance(item, (str, int, float)) and not isinstance(item, bool)
                if isinstance(key, str) and scalar and str(item).strip().lower() not in SKIP_VALUES:
                    if is_proxy_name(key) and isinstance(item, str):
                        counts["proxy"] += 1
                        result[name] = "<proxy>"
                        continue
                    if is_secret_name(key) and not (
                            flat_name(key).endswith(WEAK_SECRET_ENDINGS)
                            and not flat_name(key).endswith(STRONG_SECRET_ENDINGS)
                            and re.fullmatch(r"\d{1,4}", str(item).strip())):
                        counts["secret"] += 1
                        result[name] = "<secret>"
                        continue
                result[name] = self.scrub_data(item, counts)
            return result
        if isinstance(value, (list, tuple)):
            return self.mask_arguments([self.scrub_data(item, counts) for item in value], counts)
        return value

    @staticmethod
    def mask_arguments(items: list[Any], counts: Counter[str]) -> list[Any]:
        """In a command (a list of arguments) the value of ``--password`` is the next argument."""
        result = list(items)
        for index in range(len(result) - 1):
            flag, following = result[index], result[index + 1]
            if (isinstance(flag, str) and isinstance(following, str)
                    and _ARGV_FLAG.fullmatch(flag) and not following.startswith("-")
                    and following.strip().lower() not in SKIP_VALUES):
                result[index + 1] = "<secret>"
                counts["secret"] += 1
        return result


# ------------------------------------------------------------------------------------- models


class PreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    descriptorPath: str | None = Field(default=None, max_length=4096)
    appVersion: str | None = Field(default=None, max_length=64)
    appRevision: str | None = Field(default=None, max_length=64)
    jobLimit: int = Field(default=10, ge=0, le=25)
    logLines: int = Field(default=80, ge=0, le=400)
    refresh: bool = False


class ExportRequest(PreviewRequest):
    destination: str = Field(max_length=4096)
    include: list[str] = Field(min_length=1, max_length=32)
    previewId: str | None = Field(default=None, pattern=r"^[0-9a-f]{16,64}$")


class PreviewEntry(BaseModel):
    id: str
    name: str
    title: str
    source: str
    kind: Literal["facts", "record", "log"]
    available: bool
    reason: str | None = None
    included: bool = True
    bytes: int = 0
    lines: int = 0
    sha256: str | None = None
    preview: str = ""
    previewTruncated: bool = False
    redactions: dict[str, int] = Field(default_factory=dict)


class RedactionRule(BaseModel):
    id: str
    label: str
    example: str


class DiagnosticsPreview(BaseModel):
    previewId: str
    generatedAt: datetime
    expiresInSeconds: int
    entries: list[PreviewEntry]
    totalBytes: int
    # Files that are in every bundle: the readme and the manifest (its size is known on export).
    alwaysIncluded: list[dict[str, Any]] = Field(default_factory=list)
    redaction: dict[str, Any]
    never: list[str]
    network: str


class ExportedEntry(BaseModel):
    name: str
    bytes: int
    sha256: str


class DiagnosticsExport(BaseModel):
    path: str
    fileName: str
    bytes: int
    sha256: str
    manifestSha256: str
    createdAt: datetime
    entries: list[ExportedEntry]
    skipped: list[dict[str, str]] = Field(default_factory=list)
    fromPreview: bool
    nextStep: str


class DiagnosticsRefused(Exception):
    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.status = status


@dataclass
class Entry:
    id: str
    name: str
    title: str
    kind: Literal["facts", "record", "log"]
    source: str
    available: bool = True
    reason: str | None = None
    text: str = ""
    counts: Counter[str] = field(default_factory=Counter)

    @property
    def data(self) -> bytes:
        return self.text.encode("utf-8")

    @property
    def sha256(self) -> str:
        return hashlib.sha256(self.data).hexdigest()


@dataclass
class Snapshot:
    """The redacted entries of one preview, kept briefly so that what is exported is exactly what
    was previewed."""

    made: float
    entries: list[Entry]


def dump_json(value: Any) -> str:
    return json.dumps(value, indent=2, sort_keys=True, ensure_ascii=False, default=str) + "\n"


def tail_lines(lines: list[str], keep: int) -> list[str]:
    return lines[-keep:] if keep > 0 else []


def within(path: Path, parent: Path) -> bool:
    child, root = os.path.normcase(str(path)), os.path.normcase(str(parent))
    return child == root or child.startswith(root.rstrip("\\/") + os.sep)


def check_destination(raw: str, forbidden: Iterable[Path]) -> Path:
    """The folder the bundle may be written to. Refuses what is not a real, existing folder, any
    place inside a project's ``.wafersmith`` and the folders NanoMuck itself lives in."""
    if not raw.strip() or "\x00" in raw:
        raise DiagnosticsRefused("Choose a folder to save the bundle in.")
    path = Path(raw).expanduser()
    if not path.is_absolute():
        raise DiagnosticsRefused("Choose a full folder path (starting with a drive letter).")
    try:
        resolved = path.resolve(strict=True)
    except OSError as error:
        raise DiagnosticsRefused(f"That folder cannot be used: {describe_error(error)}") from error
    if not resolved.is_dir():
        raise DiagnosticsRefused("That path is not a folder. Choose a folder.")
    for candidate in (path, resolved):
        if any(part.lower() in {".wafersmith", RUN_FOLDER} for part in candidate.parts):
            raise DiagnosticsRefused(
                "That folder is inside a project's .wafersmith folder, where NanoMuck keeps "
                "its run records. Choose another folder, such as Documents or the Desktop.")
    for root in forbidden:
        try:
            root_resolved = root.resolve()
        except OSError:
            continue
        if within(resolved, root_resolved):
            raise DiagnosticsRefused(
                "That folder is part of the NanoMuck installation or its settings. Choose "
                "another folder, such as Documents or the Desktop.")
    return resolved


def install_roots(state_root: Path) -> list[Path]:
    roots = [state_root, Path(__file__).resolve().parent]
    if getattr(sys, "frozen", False):
        roots.append(Path(sys.executable).resolve().parent)
        bundle = getattr(sys, "_MEIPASS", None)
        if bundle:
            roots.append(Path(bundle))
    return roots


# ------------------------------------------------------------------------------------ service


def job_summary(raw: dict[str, Any], log_lines: int) -> dict[str, Any]:
    """A job record as metadata: what ran, with what, how it ended and the last log lines. No
    artifact list, no metrics, no file names of the sources."""
    fingerprint = raw.get("inputFingerprint") or {}
    evidence = raw.get("buildEvidence") or {}
    checks = [{key: item.get(key) for key in ("id", "label", "status", "required", "detail")}
              for item in evidence.get("checks", []) if isinstance(item, dict)]
    stages = [{key: item.get(key) for key in ("id", "label", "status")}
              for item in raw.get("stages", []) if isinstance(item, dict)]
    logs = [line for line in raw.get("logs", []) if isinstance(line, str)]
    return {
        "id": raw.get("id"), "runName": raw.get("runName"), "kind": raw.get("kind"),
        "status": raw.get("status"), "stage": raw.get("stage"), "progress": raw.get("progress"),
        "createdAt": raw.get("createdAt"), "startedAt": raw.get("startedAt"),
        "completedAt": raw.get("completedAt"),
        "project": {"name": raw.get("projectName"), "root": raw.get("projectRoot")},
        "toolVersions": raw.get("toolVersions") or {},
        "commands": raw.get("commands") or [],
        "settingsDigest": raw.get("settingsDigest"),
        "inputFileCount": len(fingerprint) if isinstance(fingerprint, dict) else None,
        "runOptions": raw.get("runOptions"), "error": raw.get("error"),
        "errorDetails": raw.get("errorDetails"), "stages": stages,
        "buildEvidence": ({"accepted": evidence.get("accepted"), "policy": evidence.get("policy"),
                           "checks": checks} if evidence else None),
        "artifactCount": len(raw.get("artifacts") or []),
        "logLinesKept": len(tail_lines(logs, log_lines)), "logLinesTotal": len(logs),
        "logTail": tail_lines(logs, log_lines),
    }


def read_json_file(path: Path, limit: int) -> dict[str, Any] | None:
    try:
        if path.stat().st_size > limit:
            return None
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError, UnicodeError):
        return None
    return data if isinstance(data, dict) else None


class DiagnosticsService:
    """Collects, redacts, previews and writes. Everything outside the process is injected."""

    # (id, file name, title, kind, where it comes from, collector method)
    SPECS: tuple[tuple[str, str, str, str, str, str], ...] = (
        ("versions", "versions.json", "Versions", "facts",
         "The app, the service, the runtime and the build", "_collect_versions"),
        ("platform", "platform.json", "This computer", "facts",
         "Windows or Linux build, processor, memory, WSL, virtualization, disk and the names of "
         "proxy settings", "_collect_platform"),
        ("readiness", "readiness.json", "Setup readiness record", "record",
         "The five readiness parts and their evidence", "_collect_readiness"),
        ("doctor", "doctor.json", "Tool and runtime checks", "record",
         "Every tool's answer and the runtime protections the doctor checks", "_collect_doctor"),
        ("toolchains", "toolchains.json", "Toolchain detection", "record",
         "The toolchain bundles this app knows and what the runtime has installed",
         "_collect_toolchains"),
        ("locks", "locks.json", "Toolchain lock states", "record",
         "The pin state of the projects with recent runs (not their sources)", "_collect_locks"),
        ("setup-record", "setup-record.json", "Runtime Setup record", "record",
         "The Runtime Setup record without its log", "_collect_setup_record"),
        ("setup-log", "setup-log.txt", "Runtime Setup log", "log",
         "The last lines Runtime Setup wrote", "_collect_setup_log"),
        ("jobs", "jobs.json", "Recent runs (records)", "record",
         "Metadata, the commands as run and the last log lines of recent runs",
         "_collect_jobs"),
        ("pipelines", "pipelines.json", "Recent RTL to GDS runs (records)", "record",
         "Recent pipeline run records and the toolchain environment each recorded",
         "_collect_pipelines"),
        ("daemon-log", "daemon-log.txt", "Service log (tail)", "log",
         "The end of the service's log file", "_collect_daemon_log"),
        ("repair-log", "repair-log.json", "Repair log", "record",
         "What Repair did and when", "_collect_repair_log"),
    )

    def __init__(
        self,
        runtime: Any,
        setup: Any,
        readiness: Any,
        *,
        resolver: Any = None,
        projects: Any = None,
        jobs: Callable[[], Iterable[Any]] | None = None,
        pipelines: Any = None,
        repair_log: Callable[[], list[Any]] | None = None,
        daemon_log: Callable[[], Path | None] | Path | None = None,
        state_root: Path | None = None,
        forbidden: Iterable[Path] | None = None,
        redactor: Callable[[list[str]], Redactor] | None = None,
        app_name: str = "NanoMuck",
        version: str | None = None,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.runtime, self.setup, self.readiness = runtime, setup, readiness
        self.resolver, self.projects, self.pipelines = resolver, projects, pipelines
        self._job_source = jobs or (lambda: [])
        self._repair_source = repair_log or (lambda: [])
        self._log_source = daemon_log
        self.state_root = Path(state_root or getattr(setup, "state_root", Path.home()))
        self._forbidden = (list(forbidden) if forbidden is not None
                           else install_roots(self.state_root))
        self._redactor = redactor or (lambda locations: Redactor.for_this_machine(locations))
        self.app_name = app_name
        self.version = version
        self._now = now
        self._clock = clock
        self._previews: dict[str, Snapshot] = {}

    # ------------------------------------------------------------------ small helpers

    def _log_path(self) -> Path | None:
        source = self._log_source
        if callable(source):
            return source()
        if isinstance(source, Path):
            return source
        base = os.environ.get("LOCALAPPDATA")
        return Path(base) / "NanoMuck" / "logs" / "nanomuckd.log" if base else None

    def _roots(self, options: PreviewRequest) -> list[str]:
        """The project folders whose records are looked at: the open project first, then the
        projects of the newest runs this service knows."""
        roots: list[str] = []
        if options.descriptorPath and self.projects is not None:
            try:
                roots.append(self.projects.open(options.descriptorPath).root)
            except Exception:  # noqa: BLE001 - an unreadable project is just not a source here
                pass
        try:
            ordered = sorted(self._job_source(),
                             key=lambda job: str(getattr(job, "createdAt", "")), reverse=True)
        except Exception:  # noqa: BLE001
            ordered = []
        for job in ordered:
            root = getattr(job, "projectRoot", None)
            if isinstance(root, str) and root not in roots:
                roots.append(root)
        return roots[:MAX_ROOTS]

    # ------------------------------------------------------------------------ collectors
    # Each fills ``entry.text`` (JSON for facts and records, plain text for logs) or marks the entry
    # unavailable with the reason. An exception is turned into that reason by ``collect``.

    async def _collect_versions(self, entry: Entry, options: PreviewRequest) -> None:
        info = self.readiness.daemon_info() if hasattr(self.readiness, "daemon_info") else None
        runtime = await asyncio.to_thread(self.runtime.status)
        setup = await asyncio.to_thread(self.setup.status)
        service: dict[str, Any] = {"version": self.version}
        if info is not None:
            service = {"version": info.version, "build": info.revision,
                       "apiVersion": info.api_version, "uptimeSeconds": info.uptime_seconds,
                       "python": info.python}
        entry.text = dump_json({
            "app": {"version": options.appVersion, "build": options.appRevision},
            "service": service,
            "packaged": bool(getattr(sys, "frozen", False)),
            "runtime": {"type": runtime.type, "status": runtime.status, "detail": runtime.detail},
            "distribution": {"name": setup.distributionName, "wslInstalled": setup.wslInstalled,
                             "installed": setup.distributionInstalled},
        })

    async def _collect_platform(self, entry: Entry, options: PreviewRequest) -> None:
        preflight = await self.readiness.preflight(None)
        host: SystemHost | None = getattr(getattr(self.readiness, "_preflight", None), "host",
                                          None)
        facts: dict[str, Any] = {
            "system": platform.system(), "release": platform.release(),
            "version": platform.version(), "machine": platform.machine(),
            "python": platform.python_version(), "cpuCount": os.cpu_count(),
        }
        if host is not None:
            facts["memoryBytes"] = await asyncio.to_thread(host.memory_total)
            facts["proxyVariablesSet"] = sorted(
                key.upper() for key, value in host.environ().items()
                if key.upper() in {"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"} and value)
        facts["pcCheck"] = {
            "summary": preflight.summary, "canStart": preflight.canStart,
            "freeBytesNeeded": preflight.minimumFreeBytes,
            "checks": [{"id": check.id, "label": check.label, "state": check.state,
                        "value": check.value, "message": check.message}
                       for check in preflight.checks]}
        entry.text = dump_json(facts)

    async def _collect_readiness(self, entry: Entry, options: PreviewRequest) -> None:
        report = await self.readiness.report(
            app_version=options.appVersion, app_revision=options.appRevision,
            descriptor_path=options.descriptorPath, refresh=options.refresh)
        entry.text = dump_json(report.model_dump(mode="json"))

    async def _collect_doctor(self, entry: Entry, options: PreviewRequest) -> None:
        probe = getattr(self.readiness, "_tools_probe", None)
        if probe is not None:  # the readiness check's own cache: one probe, not two
            outcome = await probe.get(refresh=options.refresh)
            status, problem = outcome.value, outcome.problem
        else:
            status, problem = await self.readiness.toolchain.status(), None
        if status is None:
            raise RuntimeError(problem or "the tool check did not answer")
        entry.text = dump_json(status.model_dump(mode="json"))

    async def _collect_toolchains(self, entry: Entry, options: PreviewRequest) -> None:
        if self.resolver is None:
            raise RuntimeError("the toolchain model is not available")
        entry.text = dump_json(await self.resolver.toolchains(refresh=options.refresh))

    async def _collect_locks(self, entry: Entry, options: PreviewRequest) -> None:
        if self.resolver is None or self.projects is None:
            raise RuntimeError("the toolchain model is not available")
        rows: list[dict[str, Any]] = []
        for root in self._roots(options):
            descriptor = next(iter(project_files(root)), None)
            if descriptor is None:
                rows.append({"project": root, "state": "no project file found"})
                continue
            try:
                status = await self.resolver.lock_status(self.projects.open(str(descriptor)))
            except Exception as error:  # noqa: BLE001 - one project's lock does not stop the rest
                rows.append({"project": root,
                             "state": f"could not be read: {describe_error(error)}"})
                continue
            rows.append({
                "project": root, "state": status.get("state"), "summary": status.get("summary"),
                "bundle": status.get("bundle"), "lockSha256": status.get("lockSha256"),
                "comparison": [{key: item.get(key) for key in
                                ("kind", "id", "result", "pinned", "installed")}
                               for item in status.get("comparison", [])],
                "problems": status.get("problems", []), "installed": status.get("installed"),
                "descriptorChanged": status.get("descriptorChanged")})
        if not rows:
            entry.available = False
            entry.reason = "No project with a recent run is known to the service."
            return
        entry.text = dump_json({"projects": rows})

    async def _collect_setup_record(self, entry: Entry, options: PreviewRequest) -> None:
        state = (await asyncio.to_thread(self.setup.status)).model_dump(mode="json")
        state["logs"] = [f"({len(state.get('logs') or [])} lines: see setup-log.txt)"]
        entry.text = dump_json(state)

    async def _collect_setup_log(self, entry: Entry, options: PreviewRequest) -> None:
        state = await asyncio.to_thread(self.setup.status)
        if not state.logs:
            entry.available = False
            entry.reason = "Runtime Setup has not written a log."
            return
        entry.text = "\n".join(line.replace("\x00", "") for line in state.logs[-500:]) + "\n"

    async def _collect_jobs(self, entry: Entry, options: PreviewRequest) -> None:
        limit = options.jobLimit
        newest = sorted(self._job_source(), key=lambda job: str(getattr(job, "createdAt", "")),
                        reverse=True)[:limit]
        collected: dict[str, dict[str, Any]] = {}
        for job in newest:
            raw = job.model_dump(mode="json") if hasattr(job, "model_dump") else dict(job)
            if isinstance(raw.get("id"), str):
                collected[raw["id"]] = raw
        for root in self._roots(options):
            runs = Path(root) / ".wafersmith" / "runs"
            try:
                files = sorted(runs.glob("*/job.json"), key=lambda p: p.stat().st_mtime,
                               reverse=True)[:limit + 5]
            except OSError:
                continue
            for path in files:
                raw = read_json_file(path, MAX_JOB_FILE_BYTES)
                if raw and raw.get("id") == path.parent.name and raw["id"] not in collected:
                    collected[raw["id"]] = raw
        ordered = sorted(collected.values(), key=lambda r: str(r.get("createdAt")), reverse=True)
        kept = ordered[:limit]
        if not kept:
            entry.available = False
            entry.reason = "No run records are known."
            return
        entry.text = dump_json({
            "note": ("Metadata and the last log lines of each run. Sources, waveforms, layouts "
                     "and other outputs are not included."),
            "count": len(kept), "jobs": [job_summary(raw, options.logLines) for raw in kept]})

    async def _collect_pipelines(self, entry: Entry, options: PreviewRequest) -> None:
        from nanomuckd.pipeline import manifests
        from nanomuckd.toolchains.record import ENVIRONMENT_FILE, read_environment

        live = getattr(self.pipelines, "live_ids", lambda: set())()
        runs: list[dict[str, Any]] = []
        for root in self._roots(options):
            for manifest in manifests(Path(root))[:5]:
                run_id = str(manifest.get("id", ""))
                status = manifest.get("status")
                if status == "running" and run_id not in live:
                    status = "interrupted"
                record: dict[str, Any] = {
                    key: manifest.get(key) for key in (
                        "id", "createdAt", "completedAt", "phase", "options", "simulationJobId",
                        "asicJobId", "flow", "error", "projectRoot")}
                record["status"] = status
                environment = read_environment(
                    Path(root) / ".wafersmith" / "pipelines" / run_id / ENVIRONMENT_FILE)
                record["environment"] = {
                    key: environment.get(key) for key in (
                        "state", "source", "runnable", "summary", "pinned", "verified", "bundle",
                        "tools", "pdk", "problems", "resolvedAt")}
                runs.append(record)
        runs.sort(key=lambda r: str(r.get("createdAt")), reverse=True)
        if not runs:
            entry.available = False
            entry.reason = "No pipeline run records are known."
            return
        entry.text = dump_json({"count": len(runs[:10]), "pipelines": runs[:10]})

    async def _collect_daemon_log(self, entry: Entry, options: PreviewRequest) -> None:
        path = self._log_path()
        if path is None or not path.is_file():
            entry.available = False
            entry.reason = ("There is no service log file. The desktop app's service writes one; a "
                            "service started from a command line writes to its console.")
            return

        def read() -> list[str]:
            size = path.stat().st_size
            with path.open("rb") as handle:
                handle.seek(max(0, size - MAX_DAEMON_LOG_READ))
                data = handle.read()
            lines = data.decode("utf-8", errors="replace").splitlines()
            return lines[1:] if size > MAX_DAEMON_LOG_READ and lines else lines

        lines = await asyncio.to_thread(read)
        keep = tail_lines(lines, 300)
        omitted = len(lines) - len(keep)
        head = [f"[{omitted} earlier lines are not included]"] if omitted else []
        entry.text = "\n".join([*head, *keep]) + "\n"

    async def _collect_repair_log(self, entry: Entry, options: PreviewRequest) -> None:
        entries = self._repair_source()
        if not entries:
            entry.available = False
            entry.reason = "No repair has been run."
            return
        entry.text = dump_json({"entries": [
            item.model_dump(mode="json") if hasattr(item, "model_dump") else item
            for item in entries]})

    # ------------------------------------------------------------------------- collecting

    async def collect(self, options: PreviewRequest) -> list[Entry]:
        """Every entry, in the fixed order. A collector that fails leaves an entry that says why."""

        async def one(spec: tuple[str, str, str, str, str, str]) -> Entry:
            entry_id, name, title, kind, source, method = spec
            entry = Entry(id=entry_id, name=name, title=title, kind=kind,  # type: ignore[arg-type]
                          source=source)
            try:
                await getattr(self, method)(entry, options)
            except Exception as error:  # noqa: BLE001 - one source failing must not stop the rest
                entry.available = False
                entry.reason = f"Could not be collected: {describe_error(error)}"
                entry.text = ""
            return entry

        return list(await asyncio.gather(*(one(spec) for spec in self.SPECS)))

    # ---------------------------------------------------------------------------- redacting

    def _redact(self, entries: list[Entry], locations: list[str]) -> None:
        redactor = self._redactor(locations)
        for entry in entries:
            if not entry.available:
                continue
            counts: Counter[str] = Counter()
            if entry.kind == "log":
                entry.text = redactor.scrub_text(entry.text, counts)
            else:
                entry.text = dump_json(redactor.scrub_data(json.loads(entry.text), counts))
            entry.counts = counts
            if len(entry.data) <= MAX_ENTRY_BYTES:
                continue
            if entry.kind == "log":
                lines = entry.text.splitlines()
                while lines and len("\n".join(lines).encode("utf-8")) > MAX_ENTRY_BYTES:
                    lines = lines[len(lines) // 4 + 1:]
                entry.text = "[earlier lines are not included]\n" + "\n".join(lines) + "\n"
            else:
                entry.available = False
                entry.reason = (f"Too large to include ({len(entry.data)} bytes after "
                                "redaction); lower the number of runs or log lines.")
                entry.text = ""

    async def snapshot(self, options: PreviewRequest) -> Snapshot:
        entries = await self.collect(options)
        locations: list[str] = []
        try:
            state = await asyncio.to_thread(self.setup.status)
            if state.installLocation:
                locations.append(state.installLocation)
        except Exception:  # noqa: BLE001 - without it only that one rule has nothing to match
            pass
        self._redact(entries, locations)
        return Snapshot(made=self._clock(), entries=entries)

    # ----------------------------------------------------------------------------- preview

    @staticmethod
    def _view(entry: Entry) -> PreviewEntry:
        text = entry.text
        return PreviewEntry(
            id=entry.id, name=entry.name, title=entry.title, source=entry.source,
            kind=entry.kind, available=entry.available, reason=entry.reason,
            included=entry.available, bytes=len(entry.data), lines=len(text.splitlines()),
            sha256=entry.sha256 if entry.available else None,
            preview=text[:PREVIEW_CHARS] + ("\n…" if len(text) > PREVIEW_CHARS else ""),
            previewTruncated=len(text) > PREVIEW_CHARS,
            redactions=dict(sorted(entry.counts.items())))

    async def preview(self, options: PreviewRequest) -> DiagnosticsPreview:
        snapshot = await self.snapshot(options)
        for stale in [key for key, item in self._previews.items()
                      if self._clock() - item.made > SNAPSHOT_SECONDS]:
            del self._previews[stale]
        while len(self._previews) >= 2:  # a snapshot holds the redacted text: keep few
            del self._previews[next(iter(self._previews))]
        preview_id = uuid.uuid4().hex
        self._previews[preview_id] = snapshot
        views = [self._view(entry) for entry in snapshot.entries]
        return DiagnosticsPreview(
            previewId=preview_id, generatedAt=self._now(), expiresInSeconds=SNAPSHOT_SECONDS,
            entries=views, totalBytes=sum(view.bytes for view in views if view.available),
            alwaysIncluded=[
                {"name": "README.txt", "title": "What this bundle is and how to check it",
                 "bytes": len(README.encode("utf-8"))},
                {"name": "manifest.json", "title": "Every file with its size and SHA-256",
                 "bytes": None}],
            redaction={"notice": NOTICE, "rules": [
                RedactionRule(id=rule, label=label, example=example).model_dump()
                for rule, label, example in RULES]},
            never=list(NEVER), network=NETWORK)

    # ------------------------------------------------------------------------------ export

    def build_zip(self, entries: list[Entry], created: datetime,
                  skipped: list[dict[str, str]]) -> tuple[bytes, str, list[ExportedEntry]]:
        """The zip bytes, the SHA-256 of its manifest and the entry list. The same entries give
        the same bytes: only the manifest's ``createdAt`` differs between two bundles."""
        files: list[tuple[str, bytes]] = [(f"{TOP}/README.txt", README.encode("utf-8"))]
        files.extend((f"{TOP}/{entry.name}", entry.data) for entry in entries)
        listing = [ExportedEntry(name=name, bytes=len(data),
                                 sha256=hashlib.sha256(data).hexdigest())
                   for name, data in sorted(files)]
        totals: Counter[str] = Counter()
        for entry in entries:
            totals.update(entry.counts)
        manifest_bytes = dump_json({
            "schemaVersion": 1, "kind": "nanomuck-diagnostics",
            "createdAt": created.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "generator": {"app": self.app_name, "service": self.version},
            "network": NETWORK, "never": list(NEVER), "redactionNotice": NOTICE,
            "redactions": dict(sorted(totals.items())),
            "entries": [item.model_dump() for item in listing], "leftOut": skipped,
            "note": "A manifest cannot list its own hash; the export result reports it.",
        }).encode("utf-8")
        files.append((f"{TOP}/manifest.json", manifest_bytes))
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
            for name, data in sorted(files):
                info = zipfile.ZipInfo(name, date_time=ZIP_STAMP)
                info.compress_type = zipfile.ZIP_DEFLATED
                info.create_system = 3
                info.external_attr = 0o644 << 16
                archive.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=6)
        return buffer.getvalue(), hashlib.sha256(manifest_bytes).hexdigest(), listing

    async def export(self, request: ExportRequest) -> DiagnosticsExport:
        unknown = [item for item in request.include if item not in ENTRY_IDS]
        if unknown:
            raise DiagnosticsRefused(f"Unknown bundle item: {', '.join(unknown)}.")
        destination = check_destination(request.destination, self._forbidden)
        snapshot = self._previews.get(request.previewId or "")
        from_preview = snapshot is not None and self._clock() - snapshot.made <= SNAPSHOT_SECONDS
        if snapshot is None or not from_preview:
            snapshot, from_preview = await self.snapshot(request), False
        chosen = set(request.include)
        picked = [entry for entry in snapshot.entries if entry.id in chosen and entry.available]
        skipped = [{"id": entry.id, "reason": entry.reason or "not available"}
                   for entry in snapshot.entries if entry.id in chosen and not entry.available]
        if not picked:
            raise DiagnosticsRefused("None of the chosen items has anything to save. Choose "
                                     "other items.")
        created = self._now()
        data, manifest_sha, listing = self.build_zip(picked, created, skipped)
        path, handle = self._create_file(destination, created.strftime("%Y%m%dT%H%M%SZ"))
        try:
            with handle:
                handle.write(data)
                handle.flush()
                os.fsync(handle.fileno())
        except OSError as error:
            try:  # the file this call created, half written: do not leave a broken zip behind
                path.unlink()
            except OSError:
                pass
            raise DiagnosticsRefused(
                f"The bundle could not be written: {describe_error(error)}", 500) from error
        return DiagnosticsExport(
            path=str(path), fileName=path.name, bytes=len(data),
            sha256=hashlib.sha256(data).hexdigest(), manifestSha256=manifest_sha, createdAt=created,
            entries=listing, skipped=skipped, fromPreview=from_preview,
            nextStep=("Attach this file to your bug report. To see what is inside first, open "
                      "the zip: manifest.json lists every file with its SHA-256."))

    @staticmethod
    def _create_file(folder: Path, stamp: str) -> tuple[Path, Any]:
        """A new file that did not exist: an earlier bundle is never overwritten."""
        for number in range(1, 100):
            suffix = "" if number == 1 else f"-{number}"
            path = folder / f"nanomuck-diagnostics-{stamp}{suffix}.zip"
            try:
                return path, path.open("xb")
            except FileExistsError:
                continue
            except OSError as error:
                raise DiagnosticsRefused(
                    f"The bundle could not be created in that folder: {describe_error(error)}"
                ) from error
        raise DiagnosticsRefused("That folder already holds 99 bundles made this second.")


# ----------------------------------------------------------------------------------------- routes


class DiagnosticsRouter(APIRouter):
    service: DiagnosticsService


def build_router(runtime: Any, setup: Any, readiness: Any, *,
                 origin_allowed: Callable[[str | None, str | None], bool] | None = None,
                 service: DiagnosticsService | None = None,
                 **options: Any) -> DiagnosticsRouter:
    """The diagnostics routes, as an APIRouter the daemon app includes::

        app.include_router(build_diagnostics_router(runtime, runtime_setup, readiness_api.service,
                                                    resolver=..., jobs=..., origin_allowed=...))

    ``service`` lets a caller (the tests) hand in a service it built itself."""
    router = DiagnosticsRouter()
    router.service = service = service or DiagnosticsService(runtime, setup, readiness, **options)

    @router.post("/api/v1/diagnostics/preview", response_model=DiagnosticsPreview)
    async def diagnostics_preview(request: PreviewRequest) -> DiagnosticsPreview:
        return await service.preview(request)

    @router.post("/api/v1/diagnostics/export", response_model=DiagnosticsExport)
    async def diagnostics_export(request: ExportRequest, http: Request) -> DiagnosticsExport:
        # It writes a file where the caller says: only the IDE may ask.
        if origin_allowed is not None and not origin_allowed(
                http.headers.get("origin"), http.headers.get("host")):
            raise HTTPException(status_code=403, detail="Use this action from the NanoMuck IDE")
        try:
            return await service.export(request)
        except DiagnosticsRefused as error:
            raise HTTPException(status_code=error.status, detail=str(error)) from error

    return router
