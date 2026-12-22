"""Normalise what a tool prints for ``--version`` into a version and a self-reported revision.

The managed runtime's tools print very different things (``LibreLane v3.0.14``; ``Yosys 0.62 (git
sha1 7326bb7d..., clang++ ...)``; a bare commit for OpenROAD; ``Netgen 1.5.316 compiled on ...``).
A manifest and a lock hold the *normalised* version so that two machines compare the same strings,
and the revision a tool prints about itself when it prints one. Nothing here guesses: a line that
holds no recognisable version is kept as it is, so it can never match a pinned version by accident.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

_DOTTED = re.compile(r"(?<![\w.])(\d+(?:\.\d+)+)(?![\w.])")
_FULL_SHA = re.compile(r"^[0-9a-f]{40}$")
MAX_LENGTH = 120


@dataclass(frozen=True)
class ObservedTool:
    """A tool as the runtime reports it."""

    version: str
    reported_revision: str | None = None
    raw: str = ""


def _first(pattern: str, text: str, flags: int = 0) -> str | None:
    match = re.search(pattern, text, flags)
    return match.group(1) if match else None


def normalize_version(tool_id: str, raw: str | None) -> ObservedTool | None:
    """The version and self-reported revision in a ``--version`` line; None without a line."""
    if raw is None:
        return None
    line = raw.strip()
    if not line:
        return None
    line = line.splitlines()[0].strip()[:400]
    version: str | None = None
    revision: str | None = None
    if tool_id == "openroad" and _FULL_SHA.match(line):
        # OpenROAD builds print only the commit they were built from.
        version, revision = line, line
    elif tool_id == "yosys":
        version = _first(r"Yosys (\d+(?:\.\d+)*)", line)
        revision = _first(r"git sha1 ([0-9a-f]{7,40})", line)
    elif tool_id == "librelane":
        version = _first(r"(?<![\w.])v?(\d+\.\d+\.\d+(?:[-+.][0-9A-Za-z.]+)?)", line)
    elif tool_id == "ngspice":
        version = _first(r"ngspice-(\d+(?:\.\d+)*)", line)
    elif tool_id == "xschem":
        version = _first(r"xschem-(\d+\.\d+(?:\.\d+)*)", line)
    if version is None:
        version = _first(_DOTTED.pattern, line)
    if version is None:
        version = line[:MAX_LENGTH]
    return ObservedTool(version=version[:MAX_LENGTH], reported_revision=revision, raw=line)


def same_revision(left: str | None, right: str | None) -> bool:
    """Equal revisions; a tool may print an abbreviation (7 characters or more) of the commit."""
    if not left or not right:
        return False
    left, right = left.lower(), right.lower()
    shorter, longer = sorted((left, right), key=len)
    return len(shorter) >= 7 and longer.startswith(shorter)


def short(value: str | None, length: int = 12) -> str:
    """A revision or digest for a sentence."""
    if not value:
        return "unknown"
    if value.startswith("sha256-"):
        return value[: 7 + length]
    return value[:length]
