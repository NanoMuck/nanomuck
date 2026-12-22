"""Shared code of the NanoMuck SBOM tools (checklist item INS-3).

Standard library only, except that evaluating requirement markers for ``--from-environment``
needs ``packaging``, which pip and pytest always bring along. The tools only read: they never
install, download or execute anything from the inputs, and PyInstaller's TOC files are parsed with
``ast.literal_eval`` (never pickle or exec).

Vocabulary
----------
* *bundle*: what PyInstaller packed into ``nanomuckd.exe``, as listed by its analysis output
  (``Analysis-00.toc``), optionally checked against the executable itself.
* *member*: one component of the bundle (a Python distribution, the CPython runtime, a Microsoft
  runtime DLL set, the application itself).
* *SBOM*: a CycloneDX 1.5 JSON document, written deterministically.
"""

from __future__ import annotations

import ast
import base64
import binascii
import csv
import fnmatch
import hashlib
import io
import json
import re
import tomllib
import uuid
from collections import deque
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field
from email.parser import Parser
from pathlib import Path
from typing import Any
from urllib.parse import quote

TOOL_NAME = "nanomuck-sbom"
TOOL_VERSION = "1"
SPEC_VERSION = "1.5"
NOASSERTION = "NOASSERTION"
PROP = "nanomuck:"

DECISIONS = ("ship-with-source-offer", "separate-process", "replace")
COUNSEL_STATES = ("pending", "approved", "rejected")
COMPONENT_TYPES = (
    "application", "framework", "library", "container", "platform", "operating-system",
    "device", "device-driver", "firmware", "file", "machine-learning-model", "data",
)
HASH_LENGTHS = {"SHA-256": 64, "SHA-384": 96, "SHA-512": 128, "SHA-1": 40, "MD5": 32}
NATIVE_SUFFIXES = (".pyd", ".dll", ".so", ".dylib", ".exe")
MAX_TOC_BYTES = 128 * 1024 * 1024
# How an embedded component's licence was established (policy ``embeddedThirdParty`` entries):
# "verified" = read in a licence file that is part of the package; "stated" = the upstream
# project's published licence, not present in the package; "unverified" = identified, licence open.
EMBEDDED_STATUSES = ("verified", "stated", "unverified")
# Text that marks a field the owner must still fill in before a release (see SOURCE_OFFER.txt).
PLACEHOLDER = "OWNER-TO-SET"

# --------------------------------------------------------------------------------------------
# Names
# --------------------------------------------------------------------------------------------


def canonical_name(name: str) -> str:
    """PEP 503 normalisation of a distribution name."""
    return re.sub(r"[-_.]+", "-", name).strip().lower()


def purl(kind: str, name: str, version: str | None) -> str:
    """A package URL. PyPI names are lower-case with dashes (purl-spec); others keep their case.

    Name and version are percent-encoded (a version such as ``open_pdks 8afc8346a57f`` or a local
    version ``1.0+cu118`` is not a valid URL part as it stands).
    """
    shown = canonical_name(name) if kind == "pypi" else name
    text = f"pkg:{kind}/{quote(shown, safe='')}"
    return text + (f"@{quote(version, safe='')}" if version else "")


# --------------------------------------------------------------------------------------------
# SPDX licences: table, expression parser, copyleft classification
# --------------------------------------------------------------------------------------------

KNOWN_SPDX = (
    "0BSD", "AGPL-3.0-only", "AGPL-3.0-or-later", "Apache-1.1", "Apache-2.0", "Artistic-1.0",
    "Artistic-2.0", "BSD-1-Clause", "BSD-2-Clause", "BSD-2-Clause-Patent", "BSD-3-Clause",
    "BSD-3-Clause-Clear", "BSD-4-Clause", "BSL-1.0", "BlueOak-1.0.0", "CC-BY-3.0", "CC-BY-4.0",
    "CC-BY-SA-3.0", "CC-BY-SA-4.0", "CC0-1.0", "CDDL-1.0", "CDDL-1.1", "CPL-1.0", "ECL-2.0",
    "EPL-1.0", "EPL-2.0", "EUPL-1.1", "EUPL-1.2", "FTL", "GPL-2.0-only", "GPL-2.0-or-later",
    "GPL-3.0-only", "GPL-3.0-or-later", "HPND", "ISC", "LGPL-2.0-only", "LGPL-2.0-or-later",
    "LGPL-2.1-only", "LGPL-2.1-or-later", "LGPL-3.0-only", "LGPL-3.0-or-later", "MIT", "MIT-0",
    "MIT-CMU", "MPL-1.1", "MPL-2.0", "NCSA", "OFL-1.1", "OSL-3.0", "OpenSSL", "PSF-2.0",
    "Python-2.0", "Unicode-3.0", "Unicode-DFS-2016", "Unlicense", "UPL-1.0", "WTFPL", "X11",
    "Zlib", "blessing", "bzip2-1.0.6", "curl", "libpng-2.0", "libtiff",
)
KNOWN_EXCEPTIONS = (
    "Autoconf-exception-3.0", "Bootloader-exception", "Classpath-exception-2.0",
    "GCC-exception-3.1", "LLVM-exception", "OpenSSL-exception", "Font-exception-2.0",
)
_SPDX_BY_LOWER = {name.lower(): name for name in KNOWN_SPDX}
_EXCEPTION_BY_LOWER = {name.lower(): name for name in KNOWN_EXCEPTIONS}
# Deprecated SPDX identifiers and their precise successors.
_DEPRECATED = {
    "gpl-2.0": "GPL-2.0-only", "gpl-2.0+": "GPL-2.0-or-later",
    "gpl-3.0": "GPL-3.0-only", "gpl-3.0+": "GPL-3.0-or-later",
    "lgpl-2.0": "LGPL-2.0-only", "lgpl-2.0+": "LGPL-2.0-or-later",
    "lgpl-2.1": "LGPL-2.1-only", "lgpl-2.1+": "LGPL-2.1-or-later",
    "lgpl-3.0": "LGPL-3.0-only", "lgpl-3.0+": "LGPL-3.0-or-later",
    "agpl-3.0": "AGPL-3.0-only", "agpl-3.0+": "AGPL-3.0-or-later",
}

# Free-text spellings found in package metadata (License field and trove classifiers),
# keyed by lower-case text with collapsed whitespace. Ambiguous spellings ("BSD License" does
# not say which clause count) are deliberately absent: they stay unknown until a licence text
# or a policy override decides.
_ALIASES = {
    "mit": "MIT", "mit license": "MIT", "the mit license": "MIT", "mit licence": "MIT",
    "expat": "MIT", "mit-0": "MIT-0", "mit no attribution": "MIT-0",
    "bsd 3-clause": "BSD-3-Clause", "bsd-3-clause": "BSD-3-Clause",
    "bsd 3 clause": "BSD-3-Clause", "bsd 3-clause license": "BSD-3-Clause",
    "3-clause bsd": "BSD-3-Clause", "3-clause bsd license": "BSD-3-Clause",
    "new bsd": "BSD-3-Clause", "new bsd license": "BSD-3-Clause",
    "modified bsd": "BSD-3-Clause", "modified bsd license": "BSD-3-Clause",
    "revised bsd": "BSD-3-Clause", "bsd-3": "BSD-3-Clause", "bsd3": "BSD-3-Clause",
    "bsd 2-clause": "BSD-2-Clause", "bsd-2-clause": "BSD-2-Clause",
    "bsd 2 clause": "BSD-2-Clause", "bsd 2-clause license": "BSD-2-Clause",
    "2-clause bsd": "BSD-2-Clause", "simplified bsd": "BSD-2-Clause",
    "simplified bsd license": "BSD-2-Clause", "freebsd": "BSD-2-Clause", "bsd-2": "BSD-2-Clause",
    "isc": "ISC", "isc license": "ISC", "isc license (iscl)": "ISC",
    "apache": "Apache-2.0", "apache 2": "Apache-2.0", "apache 2.0": "Apache-2.0",
    "apache-2": "Apache-2.0", "apache2": "Apache-2.0", "apache license 2.0": "Apache-2.0",
    "apache license, version 2.0": "Apache-2.0", "apache license version 2.0": "Apache-2.0",
    "apache software license": "Apache-2.0", "apache software license 2.0": "Apache-2.0",
    "asl 2.0": "Apache-2.0",
    "psf": "PSF-2.0", "psf 2.0": "PSF-2.0", "psfl": "PSF-2.0",
    "python software foundation license": "PSF-2.0",
    "python software foundation license v2": "PSF-2.0",
    "mpl 2.0": "MPL-2.0", "mpl2": "MPL-2.0", "mozilla public license 2.0": "MPL-2.0",
    "mozilla public license 2.0 (mpl 2.0)": "MPL-2.0", "mozilla public license, v. 2.0": "MPL-2.0",
    "gplv2+": "GPL-2.0-or-later", "gpl v2+": "GPL-2.0-or-later",
    "gnu general public license v2 or later (gplv2+)": "GPL-2.0-or-later",
    "gplv2": "GPL-2.0-only", "gpl v2": "GPL-2.0-only",
    "gnu general public license v2 (gplv2)": "GPL-2.0-only",
    "gplv3+": "GPL-3.0-or-later", "gpl v3+": "GPL-3.0-or-later",
    "gnu general public license v3 or later (gplv3+)": "GPL-3.0-or-later",
    "gplv3": "GPL-3.0-only", "gpl v3": "GPL-3.0-only",
    "gnu general public license v3 (gplv3)": "GPL-3.0-only",
    "gnu lesser general public license v2 (lgplv2)": "LGPL-2.0-only",
    "gnu lesser general public license v2 or later (lgplv2+)": "LGPL-2.0-or-later",
    "lgplv2.1+": "LGPL-2.1-or-later", "lgplv2.1": "LGPL-2.1-only",
    "gnu lesser general public license v3 (lgplv3)": "LGPL-3.0-only", "lgplv3": "LGPL-3.0-only",
    "gnu lesser general public license v3 or later (lgplv3+)": "LGPL-3.0-or-later",
    "lgplv3+": "LGPL-3.0-or-later",
    "gnu affero general public license v3": "AGPL-3.0-only", "agplv3": "AGPL-3.0-only",
    "gnu affero general public license v3 or later (agplv3+)": "AGPL-3.0-or-later",
    "agplv3+": "AGPL-3.0-or-later",
    "unlicense": "Unlicense", "the unlicense": "Unlicense",
    "the unlicense (unlicense)": "Unlicense",
    "cc0": "CC0-1.0", "cc0 1.0": "CC0-1.0", "cc0 1.0 universal": "CC0-1.0",
    "cc0 1.0 universal (cc0 1.0) public domain dedication": "CC0-1.0",
    "zlib": "Zlib", "zlib/libpng": "Zlib", "zlib license": "Zlib", "zlib/libpng license": "Zlib",
    "bsd zero clause": "0BSD", "boost software license 1.0 (bsl-1.0)": "BSL-1.0",
    "boost": "BSL-1.0", "eclipse public license 2.0 (epl-2.0)": "EPL-2.0",
    "eclipse public license 1.0 (epl-1.0)": "EPL-1.0",
    "european union public licence 1.2 (eupl 1.2)": "EUPL-1.2",
    "public domain": "LicenseRef-Public-Domain",
}
_PREFIX_ALIASES = (
    ("bsd 3-clause license", "BSD-3-Clause"),
    ("bsd 2-clause license", "BSD-2-Clause"),
    ("mit license", "MIT"),
    ("gplv2-or-later with a special exception which allows to use pyinstaller",
     "GPL-2.0-or-later WITH Bootloader-exception"),
)
_FAMILY = re.compile(
    r"^(agpl|lgpl|gpl|mpl|epl|eupl|cddl|cpl|osl|sspl|cc-by-sa)(?:-|$)", re.IGNORECASE
)
_HINT = re.compile(
    r"\b(affero general public licen[cs]e|lesser general public licen[cs]e|"
    r"general public licen[cs]e|agpl|affero|lgpl|gpl|mozilla public|mpl|eclipse public|epl|"
    r"eupl|cddl|common public|cpl|cc-by-sa|share-?alike)\b",
    re.IGNORECASE,
)
_HINT_FAMILY = {
    "affero general public license": "AGPL", "lesser general public license": "LGPL",
    "general public license": "GPL",
    "agpl": "AGPL", "affero": "AGPL", "lgpl": "LGPL", "gpl": "GPL", "mozilla public": "MPL",
    "mpl": "MPL", "eclipse public": "EPL", "epl": "EPL", "eupl": "EUPL", "cddl": "CDDL",
    "common public": "CPL", "cpl": "CPL", "cc-by-sa": "CC-BY-SA", "sharealike": "CC-BY-SA",
    "share-alike": "CC-BY-SA",
}
_TOKEN = re.compile(r"\(|\)|[^\s()]+")


def _key(text: str) -> str:
    return re.sub(r"\s+", " ", text.strip().lower()).rstrip(".;")


def _resolve_id(token: str) -> str:
    low = token.lower()
    if low in _DEPRECATED:
        return _DEPRECATED[low]
    if low in _SPDX_BY_LOWER:
        return _SPDX_BY_LOWER[low]
    if low.startswith(("licenseref-", "documentref-")):
        return token
    raise ValueError(f"unknown licence identifier {token!r}")


def _resolve_exception(token: str) -> str:
    low = token.lower()
    if low in _EXCEPTION_BY_LOWER:
        return _EXCEPTION_BY_LOWER[low]
    raise ValueError(f"unknown licence exception {token!r}")


class _ExpressionParser:
    """SPDX expression grammar: OR binds weaker than AND, WITH binds strongest."""

    def __init__(self, text: str) -> None:
        self.tokens = _TOKEN.findall(text)
        self.pos = 0

    def _peek(self) -> str:
        return self.tokens[self.pos] if self.pos < len(self.tokens) else ""

    def _next(self) -> str:
        if self.pos >= len(self.tokens):
            raise ValueError("licence expression ends early")
        token = self.tokens[self.pos]
        self.pos += 1
        return token

    def parse(self) -> tuple[Any, ...]:
        if not self.tokens:
            raise ValueError("empty licence expression")
        node = self._binary("OR")
        if self.pos != len(self.tokens):
            raise ValueError(f"unexpected token {self.tokens[self.pos]!r}")
        return node

    def _binary(self, op: str) -> tuple[Any, ...]:
        operand = self._or_operand if op == "OR" else self._with
        items = [operand()]
        while self._peek().upper() == op:
            self.pos += 1
            items.append(operand())
        if len(items) == 1:
            return items[0]
        kind = op.lower()
        flat: list[Any] = []
        for item in items:
            flat.extend(item[1] if item[0] == kind else (item,))
        return (kind, tuple(flat))

    def _or_operand(self) -> tuple[Any, ...]:
        return self._binary("AND")

    def _with(self) -> tuple[Any, ...]:
        node = self._atom()
        if self._peek().upper() == "WITH":
            self.pos += 1
            if node[0] != "id":
                raise ValueError("WITH needs a plain licence identifier on its left")
            return ("with", node[1], _resolve_exception(self._next()))
        return node

    def _atom(self) -> tuple[Any, ...]:
        token = self._next()
        if token == "(":
            node = self._binary("OR")
            if self._next() != ")":
                raise ValueError("missing closing parenthesis")
            return node
        if token == ")" or token.upper() in {"AND", "OR", "WITH"}:
            raise ValueError(f"unexpected token {token!r}")
        return ("id", _resolve_id(token))


def parse_expression(text: str) -> tuple[Any, ...]:
    """Parse an SPDX licence expression into a small tuple tree; ValueError when malformed."""
    return _ExpressionParser(text).parse()


def render_expression(node: tuple[Any, ...], outer: str | None = None) -> str:
    kind = node[0]
    if kind == "id":
        return str(node[1])
    if kind == "with":
        return f"{node[1]} WITH {node[2]}"
    op = "OR" if kind == "or" else "AND"
    text = f" {op} ".join(render_expression(child, kind) for child in node[1])
    return f"({text})" if outer == "and" and kind == "or" else text


def family_of(identifier: str) -> frozenset[str]:
    """The copyleft family an SPDX identifier belongs to, if any."""
    match = _FAMILY.match(identifier)
    if match:
        return frozenset({match.group(1).upper()})
    if identifier.lower().startswith("licenseref-"):
        return hint_families(identifier)
    return frozenset()


def hint_families(text: str) -> frozenset[str]:
    """Copyleft families a free-text licence description mentions (a hint, not a finding)."""
    found = set()
    for match in _HINT.findall(text):
        key = re.sub(r"licen[cs]e$", "license", re.sub(r"\s+", " ", match.lower()))
        found.add(_HINT_FAMILY[key])
    return frozenset(found)


def _families(node: tuple[Any, ...]) -> frozenset[str]:
    kind = node[0]
    if kind in ("id", "with"):
        return family_of(str(node[1]))
    sets = [_families(child) for child in node[1]]
    if kind == "and":
        return frozenset().union(*sets)
    # OR: the recipient may take the least restrictive alternative.
    return min(sets, key=lambda s: (len(s), sorted(s)))


def copyleft_families(expression: str | None, *, hint: str | None = None) -> frozenset[str]:
    """Copyleft families that bind a distributor of the component.

    ``A OR B`` counts the cheaper side (a dual-licensed crate offered under MIT or LGPL is taken
    under MIT); ``A AND B`` counts both; ``WITH`` never removes a family (the exception is
    reported separately). A licence that is unknown, or free text, but merely *looks* copyleft
    is classified by its wording, so it cannot slip past the policy.
    """
    if expression and expression != NOASSERTION:
        try:
            return _families(parse_expression(expression))
        except ValueError:
            return hint_families(expression)
    return hint_families(hint or "")


def expression_exceptions(expression: str | None) -> list[str]:
    """Licence exceptions (``WITH ...``) used by an expression."""
    if not expression or expression == NOASSERTION:
        return []
    try:
        node = parse_expression(expression)
    except ValueError:
        return []
    found: set[str] = set()
    stack = [node]
    while stack:
        item = stack.pop()
        if item[0] == "with":
            found.add(str(item[2]))
        elif item[0] in ("and", "or"):
            stack.extend(item[1])
    return sorted(found)


@dataclass(frozen=True)
class Normalised:
    expression: str
    how: str  # "spdx" | "alias" | "text"


def detect_licence_text(text: str) -> str | None:
    """Recognise a licence from its full text. Ambiguous or copyleft texts return None.

    GPL-family texts are not mapped to an identifier because the text alone cannot say "only"
    or "or later"; those must come from metadata or a reviewed policy override.
    """
    t = re.sub(r"\s+", " ", text.lower())
    found: set[str] = set()
    if "apache license" in t and "version 2.0" in t:
        found.add("Apache-2.0")
    if "mozilla public license" in t and re.search(r"(version|v\.) 2\.0", t):
        found.add("MPL-2.0")
    if "permission is hereby granted, free of charge, to any person obtaining a copy" in t:
        found.add("MIT")
    if "redistribution and use in source and binary forms" in t:
        if "all advertising materials mentioning features" in t:
            found.add("BSD-4-Clause")
        elif "endorse or promote products derived" in t:
            found.add("BSD-3-Clause")
        elif "redistributions in binary form must reproduce" in t:
            found.add("BSD-2-Clause")
    if "permission to use, copy, modify, and/or distribute this software for any purpose" in t:
        found.add("ISC")
    if "python software foundation license version 2" in t:
        found.add("PSF-2.0")
    if "this is free and unencumbered software released into the public domain" in t:
        found.add("Unlicense")
    if "provided 'as-is'" in t and "altered source versions must be plainly marked" in t:
        found.add("Zlib")
    if "cc0 1.0 universal" in t:
        found.add("CC0-1.0")
    if text_copyleft_hint(text):
        found.add("copyleft-text")
    if len(found) == 1 and "copyleft-text" not in found:
        return next(iter(found))
    return None


def text_copyleft_hint(text: str) -> bool:
    t = re.sub(r"\s+", " ", text.lower())
    return any(
        phrase in t
        for phrase in (
            "gnu general public license",
            "gnu lesser general public license",
            "gnu affero general public license",
            "mozilla public license",
            "eclipse public license",
        )
    )


def _try_spdx(text: str) -> str | None:
    candidate = text.strip()
    if re.fullmatch(r"[A-Za-z0-9.+\-]+(\s*/\s*[A-Za-z0-9.+\-]+)+", candidate):
        candidate = re.sub(r"\s*/\s*", " OR ", candidate)
    try:
        return render_expression(parse_expression(candidate))
    except ValueError:
        return None


def normalise_licence(raw: str | None) -> Normalised | None:
    """Map a metadata licence string to an SPDX expression, or None when it is not recognised."""
    if raw is None or not raw.strip():
        return None
    text = raw.strip()
    key = _key(text)
    if key in _ALIASES:
        return Normalised(_ALIASES[key], "alias")
    for prefix, expression in _PREFIX_ALIASES:
        if key.startswith(prefix):
            return Normalised(expression, "alias")
    if "\n" not in text and len(text) <= 200:
        expression = _try_spdx(text)
        return Normalised(expression, "spdx") if expression else None
    detected = detect_licence_text(text)
    return Normalised(detected, "text") if detected else None


def cdx_licences(expression: str | None) -> list[dict[str, Any]]:
    """The CycloneDX ``licenses`` array for an SPDX expression (NOASSERTION when unknown)."""
    if not expression or expression == NOASSERTION:
        return [{"license": {"name": NOASSERTION}}]
    node = parse_expression(expression)
    if node[0] == "id":
        identifier = str(node[1])
        key = "id" if identifier in KNOWN_SPDX else "name"
        return [{"license": {key: identifier}}]
    return [{"expression": render_expression(node)}]


def licences_to_expression(entries: Any) -> str | None:
    """The licence of a CycloneDX ``licenses`` array, as one expression string."""
    if not isinstance(entries, list):
        return None
    parts: list[str] = []
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        if isinstance(entry.get("expression"), str):
            return str(entry["expression"]).strip() or None
        lic = entry.get("license")
        if isinstance(lic, dict):
            value = lic.get("id") or lic.get("name")
            if isinstance(value, str) and value.strip():
                parts.append(value.strip())
    if not parts:
        return None
    return parts[0] if len(parts) == 1 else " AND ".join(f"({p})" if " " in p else p for p in parts)


# --------------------------------------------------------------------------------------------
# Files and hashes
# --------------------------------------------------------------------------------------------


def sha256_file(path: Path) -> str | None:
    try:
        digest = hashlib.sha256()
        with path.open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(chunk)
        return digest.hexdigest()
    except OSError:
        return None


def record_hash_to_hex(value: str) -> str | None:
    """RECORD stores ``sha256=<urlsafe base64 without padding>``; return the hex digest."""
    algo, _, digest = value.partition("=")
    if algo != "sha256" or not digest:
        return None
    try:
        return base64.urlsafe_b64decode(digest + "=" * (-len(digest) % 4)).hex()
    except (binascii.Error, ValueError):
        return None


def dumps(obj: Any) -> str:
    """Canonical JSON: sorted keys, two-space indent, LF, one trailing newline."""
    return json.dumps(obj, indent=2, sort_keys=True, ensure_ascii=False) + "\n"


def write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(text.encode("utf-8"))


# --------------------------------------------------------------------------------------------
# Installed distributions (dist-info directories)
# --------------------------------------------------------------------------------------------


@dataclass
class RecordEntry:
    path: str
    sha256: str | None
    size: int | None


@dataclass
class DistInfo:
    name: str
    version: str
    path: Path
    license_expression: str = ""
    license_field: str = ""
    classifiers: list[str] = field(default_factory=list)
    license_files: list[str] = field(default_factory=list)
    requires: list[str] = field(default_factory=list)
    urls: dict[str, str] = field(default_factory=dict)
    record: list[RecordEntry] = field(default_factory=list)
    top_level: list[str] = field(default_factory=list)

    @property
    def canonical(self) -> str:
        return canonical_name(self.name)

    def licence_file_paths(self) -> list[Path]:
        """Existing licence texts of this distribution (declared ones first, then by pattern).

        A ``License-File`` entry is metadata a package writes: one that points outside the
        dist-info directory (``../..``, an absolute path) is ignored, never read or copied.
        """
        found: dict[str, Path] = {}
        root = self.path.resolve()
        for declared in self.license_files:
            for base in (self.path / "licenses", self.path):
                candidate = base / declared
                if candidate.is_file() and candidate.resolve().is_relative_to(root):
                    found.setdefault(declared, candidate)
                    break
        if not found:
            pattern = re.compile(r"^(licen[cs]e|copying|notice|authors)", re.IGNORECASE)
            for base in (self.path, self.path / "licenses"):
                if base.is_dir():
                    for child in sorted(base.iterdir()):
                        if child.is_file() and pattern.match(child.name):
                            found.setdefault(child.name, child)
        return [found[k] for k in sorted(found)]


def _header(msg: Any, name: str) -> str:
    value = msg.get(name)
    return re.sub(r"\s+", " ", str(value)).strip() if value is not None else ""


def read_dist_info(path: Path) -> DistInfo | None:
    """Read one ``*.dist-info`` directory; None when it has no usable METADATA."""
    try:
        text = (path / "METADATA").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    msg = Parser().parsestr(text, headersonly=True)
    name = _header(msg, "Name")
    if not name:
        return None
    urls: dict[str, str] = {}
    home = _header(msg, "Home-page")
    if home:
        urls["Homepage"] = home
    for line in msg.get_all("Project-URL") or []:
        label, _, url = str(line).partition(",")
        if url.strip():
            urls.setdefault(label.strip(), url.strip())
    info = DistInfo(
        name=name,
        version=_header(msg, "Version"),
        path=path,
        license_expression=_header(msg, "License-Expression"),
        license_field=_header(msg, "License"),
        classifiers=[
            str(c).strip()
            for c in (msg.get_all("Classifier") or [])
            if str(c).startswith("License")
        ],
        license_files=[str(f).strip() for f in (msg.get_all("License-File") or [])],
        requires=[str(r).strip() for r in (msg.get_all("Requires-Dist") or [])],
        urls=urls,
    )
    try:
        rows = csv.reader(io.StringIO((path / "RECORD").read_text(encoding="utf-8")))
        for row in rows:
            if not row or not row[0]:
                continue
            size = int(row[2]) if len(row) > 2 and row[2].isdigit() else None
            digest = record_hash_to_hex(row[1]) if len(row) > 1 and row[1] else None
            info.record.append(RecordEntry(row[0].replace("\\", "/"), digest, size))
    except OSError:
        pass
    try:
        info.top_level = [
            line.strip().replace("\\", "/").strip("/")
            for line in (path / "top_level.txt").read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
    except OSError:
        pass
    return info


def top_level_key(name: str) -> str:
    """``_cffi_backend.cp313-win_amd64.pyd`` -> ``_cffi_backend``; ``typing_extensions.py`` too."""
    base = name
    for suffix in (".pyd", ".so", ".dll", ".pyc", ".pyi", ".py"):
        if base.lower().endswith(suffix):
            base = base[: -len(suffix)]
            break
    return re.sub(r"\.(cp\d+|cpython-\d+|abi3|pypy\d+)[^.]*$", "", base)


class SiteIndex:
    """The distributions installed in one or more site-packages directories."""

    def __init__(self, directories: Iterable[Path]) -> None:
        self.directories = [Path(d) for d in directories if Path(d).is_dir()]
        self.dists: dict[str, DistInfo] = {}
        self.site_of: dict[str, Path] = {}
        self.by_file: dict[str, str] = {}
        self.by_top: dict[str, str] = {}
        for directory in self.directories:
            for child in sorted(directory.iterdir(), key=lambda p: p.name.lower()):
                if child.is_dir() and child.name.endswith(".dist-info"):
                    info = read_dist_info(child)
                    if info is not None and info.canonical not in self.dists:
                        self._add(info, directory)

    def _add(self, info: DistInfo, directory: Path) -> None:
        key = info.canonical
        self.dists[key] = info
        self.site_of[key] = directory
        for entry in info.record:
            if entry.path.startswith("../"):
                continue
            self.by_file.setdefault(entry.path.lower(), key)
            first = entry.path.split("/", 1)[0]
            if not first.endswith(".dist-info") and first != "__pycache__":
                self.by_top.setdefault(top_level_key(first), key)
        for top in info.top_level:
            self.by_top.setdefault(top_level_key(top.split("/", 1)[0]), key)

    def owner_of(self, relative: list[str]) -> str | None:
        """The distribution owning a path relative to site-packages, or None."""
        if not relative:
            return None
        found = self.by_file.get("/".join(relative).lower())
        if found:
            return found
        first = relative[0]
        if first.endswith(".dist-info"):
            stem = first[: -len(".dist-info")]
            name = canonical_name(stem.rsplit("-", 1)[0] if "-" in stem else stem)
            return name if name in self.dists else None
        return self.by_top.get(top_level_key(first))


def split_path(value: str) -> list[str]:
    return [part for part in re.split(r"[\\/]+", value) if part]


def site_relative(src: str) -> list[str] | None:
    """The path below the last ``site-packages`` component, whatever machine wrote it."""
    parts = split_path(src)
    for index in range(len(parts) - 1, -1, -1):
        if parts[index].lower() in ("site-packages", "dist-packages"):
            return parts[index + 1 :]
    return None


def discover_site_dirs(sources: Iterable[str]) -> list[Path]:
    """The ``site-packages`` directories named by TOC source paths that exist on this machine."""
    found: dict[str, Path] = {}
    for src in sources:
        match = re.search(r"^(.*?[\\/](?:site|dist)-packages)(?:[\\/]|$)", src, re.IGNORECASE)
        if match:
            candidate = Path(match.group(1))
            if candidate.is_dir():
                found.setdefault(str(candidate).lower(), candidate)
    return [found[k] for k in sorted(found)]


# --------------------------------------------------------------------------------------------
# PyInstaller analysis output
# --------------------------------------------------------------------------------------------

# Content typecodes only: PYZ and PKG entries are containers of the entries listed beside them.
TOC_TYPECODES = ("BINARY", "EXTENSION", "DATA", "PYMODULE", "PYSOURCE", "EXECUTABLE")
NATIVE_TYPECODES = ("BINARY", "EXTENSION", "EXECUTABLE")


@dataclass(frozen=True)
class TocEntry:
    dest: str
    src: str
    typecode: str


@dataclass
class Toc:
    entries: list[TocEntry]
    python_version: str | None
    pathex: list[str]
    files: list[str]


def _collect_triples(value: Any, entries: dict[tuple[str, str], str]) -> None:
    """Find every ``(dest, src, typecode)`` triple, whatever PyInstaller version wrote them."""
    stack = [value]
    while stack:
        item = stack.pop()
        if isinstance(item, (list, tuple)):
            if (
                len(item) == 3
                and all(isinstance(part, str) for part in item)
                and item[2] in TOC_TYPECODES
            ):
                entries.setdefault((item[0].replace("\\", "/"), item[2]), item[1])
            else:
                stack.extend(reversed(item))
        elif isinstance(item, dict):
            stack.extend(item.values())


def toc_files_in(path: Path) -> list[Path]:
    """The analysis files of a PyInstaller work directory (or the single file given)."""
    if path.is_file():
        return [path]
    found: list[Path] = []
    for pattern in ("Analysis-*.toc", "EXE-*.toc"):
        found.extend(sorted(path.glob(pattern)))
    return found


def load_toc(path: Path) -> Toc:
    """Parse ``Analysis-00.toc`` (and ``EXE-00.toc`` beside it when ``path`` is a directory)."""
    files = toc_files_in(path)
    if not files:
        raise FileNotFoundError(f"no PyInstaller Analysis-*.toc found in {path}")
    entries: dict[tuple[str, str], str] = {}
    python_version: str | None = None
    pathex: list[str] = []
    for toc_file in files:
        if toc_file.stat().st_size > MAX_TOC_BYTES:
            raise ValueError(f"{toc_file.name} is implausibly large")
        data = ast.literal_eval(toc_file.read_text(encoding="utf-8"))
        _collect_triples(data, entries)
        if isinstance(data, tuple):
            if (
                len(data) > 1
                and isinstance(data[0], list)
                and isinstance(data[1], list)
                and all(isinstance(x, str) for x in data[0] + data[1])
            ):
                pathex = pathex or [str(x) for x in data[1]]
            for item in data:
                if isinstance(item, str) and re.match(r"^\d+\.\d+\.\d+", item):
                    python_version = python_version or item.split()[0]
    ordered = sorted(
        (TocEntry(dest, src, code) for (dest, code), src in entries.items()),
        key=lambda e: (e.typecode, e.dest.lower()),
    )
    return Toc(ordered, python_version, pathex, [f.name for f in files])


def verify_against_executable(toc: Toc, exe: Path) -> list[str]:
    """Compare the TOC with the PyInstaller archive inside ``exe``; return the differences.

    Needs PyInstaller (the ``package`` extra). An empty list means the file entries of the TOC
    and of the executable are the same set and every module in the PYZ of the executable is
    listed by the TOC.
    """
    from PyInstaller.archive.readers import CArchiveReader

    reader = CArchiveReader(str(exe))
    in_exe = {name.replace("\\", "/") for name, entry in reader.toc.items() if entry[-1] == "b"}
    in_toc = {e.dest for e in toc.entries if e.typecode in ("BINARY", "EXTENSION", "DATA")}
    problems = [f"in the executable, not in the TOC: {n}" for n in sorted(in_exe - in_toc)]
    problems += [f"in the TOC, not in the executable: {n}" for n in sorted(in_toc - in_exe)]
    pyz_name = next((n for n, e in reader.toc.items() if e[-1] == "z"), None)
    if pyz_name:
        modules = set(reader.open_embedded_archive(pyz_name).toc)
        listed = {e.dest for e in toc.entries if e.typecode == "PYMODULE"}
        problems += [
            f"module in the PYZ of the executable, not in the TOC: {m}"
            for m in sorted(modules - listed)
        ]
    return problems


# --------------------------------------------------------------------------------------------
# Rules for what is not a Python distribution, and policy
# --------------------------------------------------------------------------------------------


@dataclass
class Rules:
    components: list[dict[str, Any]]

    @classmethod
    def load(cls, path: Path | None) -> Rules:
        if path is None or not path.is_file():
            return cls([])
        data = json.loads(path.read_text(encoding="utf-8"))
        return cls(sorted(data.get("components", []), key=lambda c: str(c.get("id"))))

    def by_id(self, identifier: str) -> dict[str, Any] | None:
        return next((c for c in self.components if c.get("id") == identifier), None)

    def match(self, dest: str) -> dict[str, Any] | None:
        base = dest.replace("\\", "/").rsplit("/", 1)[-1].lower()
        for component in self.components:
            if any(fnmatch.fnmatchcase(base, p.lower()) for p in component.get("patterns", [])):
                return component
        return None


@dataclass
class Policy:
    data: dict[str, Any]
    path: str = ""

    @classmethod
    def load(cls, path: Path | None) -> Policy:
        if path is None or not path.is_file():
            return cls({"schemaVersion": 1, "decisions": [], "licenceOverrides": []}, "")
        return cls(json.loads(path.read_text(encoding="utf-8")), path.name)

    @property
    def decisions(self) -> list[dict[str, Any]]:
        return list(self.data.get("decisions", []))

    @property
    def overrides(self) -> list[dict[str, Any]]:
        return list(self.data.get("licenceOverrides", []))

    @property
    def embedded(self) -> list[dict[str, Any]]:
        return list(self.data.get("embeddedThirdParty", []))

    @property
    def not_shipped(self) -> list[dict[str, Any]]:
        return list(self.data.get("notShipped", []))

    @staticmethod
    def _matches(entry: dict[str, Any], ecosystem: str, name: str, version: str | None) -> bool:
        wanted = entry.get("ecosystem", "any")
        if wanted not in ("any", ecosystem):
            return False
        component = str(entry.get("component", ""))
        if ecosystem == "cargo":
            same = component == name
        else:
            same = canonical_name(component) == canonical_name(name)
        if not same:
            return False
        patterns = entry.get("versions") or ["*"]
        return version is None or any(fnmatch.fnmatchcase(version, p) for p in patterns)

    def decision_for(self, ecosystem: str, name: str, version: str | None) -> dict[str, Any] | None:
        for entry in self.decisions:
            if self._matches(entry, ecosystem, name, version):
                return entry
        return None

    def override_for(self, ecosystem: str, name: str, version: str | None) -> dict[str, Any] | None:
        for entry in self.overrides:
            if self._matches(entry, ecosystem, name, version):
                return entry
        return None

    def validate(self) -> list[str]:
        """Errors in the policy file itself (an invalid policy fails the gate)."""
        errors: list[str] = []
        if self.data.get("schemaVersion") != 1:
            errors.append("schemaVersion must be 1")
        for index, entry in enumerate(self.decisions):
            where = f"decisions[{index}] ({entry.get('component')})"
            if not str(entry.get("component", "")).strip():
                errors.append(f"{where}: component is required")
            if entry.get("decision") not in DECISIONS:
                errors.append(f"{where}: decision must be one of {', '.join(DECISIONS)}")
            if not str(entry.get("rationale", "")).strip():
                errors.append(f"{where}: rationale is required")
            if entry.get("counselReview") not in COUNSEL_STATES:
                errors.append(f"{where}: counselReview must be one of {', '.join(COUNSEL_STATES)}")
            if "versions" in entry and not isinstance(entry["versions"], list):
                errors.append(f"{where}: versions must be a list of glob patterns")
        for index, entry in enumerate(self.overrides):
            where = f"licenceOverrides[{index}] ({entry.get('component')})"
            if not str(entry.get("evidence", "")).strip():
                errors.append(f"{where}: evidence is required (what was read, and where)")
            if normalise_licence(str(entry.get("licence", ""))) is None:
                errors.append(f"{where}: licence is not a recognised SPDX expression")
            only = entry.get("whenOnly")
            if only is not None and not (
                isinstance(only, list) and only and all(isinstance(p, str) and p for p in only)
            ):
                errors.append(f"{where}: whenOnly must be a non-empty list of file patterns")
        for index, entry in enumerate(self.embedded):
            where = f"embeddedThirdParty[{index}] ({entry.get('component')})"
            for key in ("component", "parent", "evidence"):
                if not str(entry.get(key, "")).strip():
                    errors.append(f"{where}: {key} is required")
            if entry.get("status") not in EMBEDDED_STATUSES:
                errors.append(f"{where}: status must be one of {', '.join(EMBEDDED_STATUSES)}")
            files = entry.get("files")
            if not (
                isinstance(files, list) and files and all(isinstance(f, str) and f for f in files)
            ):
                errors.append(f"{where}: files must be a non-empty list of file patterns")
            licence = entry.get("licence")
            if licence and normalise_licence(str(licence)) is None:
                errors.append(f"{where}: licence is not a recognised SPDX expression")
            if "decision" in entry and entry["decision"] not in DECISIONS:
                errors.append(f"{where}: decision must be one of {', '.join(DECISIONS)}")
            if "counselReview" in entry and entry["counselReview"] not in COUNSEL_STATES:
                errors.append(f"{where}: counselReview must be one of {', '.join(COUNSEL_STATES)}")
        for index, entry in enumerate(self.not_shipped):
            where = f"notShipped[{index}] ({entry.get('component')})"
            for key in ("component", "reason"):
                if not str(entry.get(key, "")).strip():
                    errors.append(f"{where}: {key} is required")
            parts = entry.get("parts")
            if not (
                isinstance(parts, list) and parts and all(isinstance(p, str) and p for p in parts)
            ):
                errors.append(f"{where}: parts must be a non-empty list of name patterns")
        return errors


# --------------------------------------------------------------------------------------------
# The bundle inventory
# --------------------------------------------------------------------------------------------


@dataclass
class NativeFile:
    name: str
    typecode: str
    sha256: str | None = None
    record_matches: bool | None = None


@dataclass
class Member:
    key: str
    ecosystem: str  # pypi | runtime | application | cargo
    name: str
    version: str | None
    dist: DistInfo | None = None
    rule: dict[str, Any] | None = None
    evidence: str = "toc"
    file_count: int = 0
    natives: list[NativeFile] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    licence_raw: str | None = None  # application (pyproject) and crates (Cargo): as written
    licence_origin: str = ""
    checksum: str | None = None  # SHA-256 of the crate archive, from Cargo.lock
    urls: dict[str, str] = field(default_factory=dict)
    distribution: str | None = None  # overrides the document-wide "how it ships" label
    # Paths of the bundled files below site-packages (or the destination names of runtime
    # files), sorted. Empty when the source of the inventory knows no file names.
    files: list[str] = field(default_factory=list)
    source_dir: Path | None = None  # crate source directory (cargo), for licence files
    scope: str = "required"  # CycloneDX scope; "excluded" for what is provisioned, not shipped
    properties: list[tuple[str, str]] = field(default_factory=list)  # extra nanomuck: props


@dataclass
class AppInfo:
    name: str
    version: str
    licence: str | None
    ecosystem: str = "pypi"  # purl type of the root component: pypi | cargo


@dataclass
class Inventory:
    members: dict[str, Member] = field(default_factory=dict)
    unattributed: list[TocEntry] = field(default_factory=list)
    problems: list[str] = field(default_factory=list)
    python_version: str | None = None
    source: str = ""
    app: AppInfo | None = None
    # Every name the TOC packs (a file's place in the program, a module's dotted name), whoever
    # owns it. Empty when the source of the inventory is not a TOC.
    packed: list[str] = field(default_factory=list)

    def add(self, member: Member) -> Member:
        return self.members.setdefault(member.key, member)


def read_pyproject(path: Path) -> tuple[AppInfo, list[str], dict[str, list[str]]]:
    """(application info, runtime dependency requirements, optional-dependency groups)."""
    data = tomllib.loads(path.read_text(encoding="utf-8"))
    project = data.get("project", {})
    licence = project.get("license")
    if isinstance(licence, dict):
        licence = licence.get("text")
    normal = normalise_licence(licence if isinstance(licence, str) else None)
    app = AppInfo(
        str(project.get("name", "unknown")),
        str(project.get("version", "")),
        normal.expression if normal else None,
    )
    return (
        app,
        [str(d) for d in project.get("dependencies", [])],
        {k: [str(x) for x in v] for k, v in project.get("optional-dependencies", {}).items()},
    )


def _is_under(src: str, roots: list[list[str]]) -> bool:
    parts = [p.lower() for p in split_path(src)]
    return any(parts[: len(root)] == root for root in roots if root)


def _first_hash(paths: Iterable[Path | None]) -> str | None:
    for path in paths:
        if path is not None:
            digest = sha256_file(path)
            if digest:
                return digest
    return None


def attribute_toc(
    toc: Toc, index: SiteIndex, rules: Rules, app: AppInfo, *, hash_files: bool = True
) -> Inventory:
    """Assign every TOC entry to the component it belongs to."""
    inventory = Inventory(python_version=toc.python_version, source="toc", app=app,
                          packed=sorted({e.dest for e in toc.entries}))
    roots = [[p.lower() for p in split_path(path)] for path in toc.pathex]

    def application() -> Member:
        return inventory.add(
            Member(f"application:{canonical_name(app.name)}", "application", app.name,
                   app.version or None, licence_raw=app.licence, licence_origin="pyproject")
        )

    def runtime(rule: dict[str, Any]) -> Member:
        version = toc.python_version if rule.get("versionSource") == "toc-python-version" else None
        return inventory.add(
            Member(f"runtime:{rule['id']}", "runtime", str(rule.get("name", rule["id"])),
                   version, rule=rule)
        )

    for entry in toc.entries:
        rel = site_relative(entry.src)
        member: Member | None = None
        local: Path | None = None
        record_hash: str | None = None
        if rel is not None:
            owner = index.owner_of(rel)
            if owner is None:
                inventory.unattributed.append(entry)
                continue
            dist = index.dists[owner]
            member = inventory.add(
                Member(f"pypi:{owner}", "pypi", dist.name, dist.version or None, dist=dist)
            )
            local = index.site_of[owner].joinpath(*rel)
            wanted = "/".join(rel).lower()
            record_hash = next(
                (r.sha256 for r in dist.record if r.path.lower() == wanted and r.sha256), None
            )
        elif _is_under(entry.src, roots) or entry.dest.startswith("nanomuckd"):
            member = application()
        else:
            rule = rules.match(entry.dest)
            if rule is not None:
                member = runtime(rule)
            elif (
                entry.typecode == "PYMODULE"
                or entry.dest == "base_library.zip"
                or (entry.typecode == "EXTENSION" and "/" not in entry.dest)
            ):
                fallback = {"id": "cpython", "name": "cpython",
                            "versionSource": "toc-python-version"}
                member = runtime(rules.by_id("cpython") or fallback)
            else:
                inventory.unattributed.append(entry)
                continue
        member.files.append("/".join(rel) if rel is not None else entry.dest)
        if entry.typecode in NATIVE_TYPECODES:
            digest = _first_hash([local, Path(entry.src)]) if hash_files else None
            matches = None if not (digest and record_hash) else digest == record_hash
            member.natives.append(NativeFile(entry.dest, entry.typecode, digest, matches))
    for member in inventory.members.values():
        # A file that PyInstaller lists twice (as binary and as data) is one file.
        member.files = sorted(set(member.files), key=str.lower)
        member.file_count = len(member.files)
        member.natives.sort(key=lambda n: n.name.lower())
    inventory.unattributed.sort(key=lambda e: (e.typecode, e.dest.lower()))
    return inventory


# --------------------------------------------------------------------------------------------
# Requirement closure from the environment
# --------------------------------------------------------------------------------------------


def marker_environment(target: str) -> dict[str, str]:
    """PEP 508 marker values for the platform the installer is built for."""
    from packaging.markers import default_environment

    env = dict(default_environment())
    if target == "win32":
        env.update(sys_platform="win32", os_name="nt", platform_system="Windows",
                   platform_machine="AMD64")
    elif target == "linux":
        env.update(sys_platform="linux", os_name="posix", platform_system="Linux",
                   platform_machine="x86_64")
    else:
        raise ValueError("target must be win32 or linux")
    return env


def _dist_info_of(dist: Any) -> DistInfo | None:
    for entry in dist.files or []:
        parts = str(entry).replace("\\", "/").split("/")
        if len(parts) >= 2 and parts[-1] == "METADATA" and parts[-2].endswith(".dist-info"):
            return read_dist_info(Path(str(dist.locate_file(entry))).parent)
    return None


def inventory_from_environment(
    pyproject: Path,
    *,
    target: str = "win32",
    site_dirs: list[Path] | None = None,
    include_extras: Iterable[str] = (),
    python_version: str | None = None,
    rules: Rules | None = None,
) -> Inventory:
    """The dependency closure of the project's runtime dependencies, from installed metadata.

    Two things are not in any requirement list but are always in a PyInstaller executable: the
    interpreter and the packager's bootloader. They are added as ``assumed`` members (the first
    from ``rules``, the second only when PyInstaller is installed in this environment).
    """
    import importlib.metadata as metadata

    from packaging.requirements import InvalidRequirement, Requirement

    app, requirements, groups = read_pyproject(pyproject)
    for extra in include_extras:
        requirements = requirements + groups.get(extra, [])
    env = marker_environment(target)
    paths = [str(d) for d in site_dirs] if site_dirs else None
    found = metadata.distributions(path=paths) if paths else metadata.distributions()
    installed: dict[str, Any] = {}
    for dist in found:
        name = dist.metadata.get("Name") if dist.metadata else None
        if name:
            installed.setdefault(canonical_name(str(name)), dist)

    inventory = Inventory(source="environment", app=app, python_version=python_version)
    requested_extras: dict[str, set[str]] = {}
    expanded: dict[str, frozenset[str]] = {}
    queue: deque[Requirement] = deque()
    for text in requirements:
        req = Requirement(text)
        if req.marker is None or req.marker.evaluate({**env, "extra": ""}):
            queue.append(req)
    while queue:
        req = queue.popleft()
        name = canonical_name(req.name)
        extras = requested_extras.setdefault(name, set())
        extras |= {e.lower() for e in req.extras}
        if expanded.get(name) == frozenset(extras):
            continue
        expanded[name] = frozenset(extras)
        dist = installed.get(name)
        if dist is None:
            note = f"requirement {req.name} is not installed in this environment"
            if note not in inventory.problems:
                inventory.problems.append(note)
            continue
        for line in dist.requires or []:
            try:
                sub = Requirement(line)
            except InvalidRequirement:
                inventory.problems.append(f"{name}: unparsable requirement {line!r}")
                continue
            wanted = {""} | extras
            if sub.marker is None or any(sub.marker.evaluate({**env, "extra": e}) for e in wanted):
                queue.append(sub)

    for name in sorted(expanded):
        dist = installed.get(name)
        if dist is None:
            continue
        info = _dist_info_of(dist)
        if info is None:
            inventory.problems.append(f"{name}: installed without a readable dist-info directory")
            continue
        member = Member(f"pypi:{name}", "pypi", info.name, info.version or None, dist=info,
                        evidence="record")
        for entry in info.record:
            if entry.path.lower().endswith(NATIVE_SUFFIXES) and not entry.path.startswith("../"):
                member.natives.append(NativeFile(entry.path, "RECORD", entry.sha256, None))
        member.files = sorted(
            {e.path for e in info.record if not e.path.startswith("../")}, key=str.lower
        )
        member.file_count = len(member.files)
        member.natives.sort(key=lambda n: n.name.lower())
        inventory.add(member)
    packager = installed.get("pyinstaller")
    packager_info = _dist_info_of(packager) if packager is not None else None
    if packager_info is not None and "pypi:pyinstaller" not in inventory.members:
        inventory.add(
            Member("pypi:pyinstaller", "pypi", packager_info.name, packager_info.version or None,
                   dist=packager_info, evidence="assumed",
                   notes=["bootloader and loader are embedded in every PyInstaller executable"])
        )
    cpython = rules.by_id("cpython") if rules is not None else None
    if cpython is not None:
        inventory.add(Member("runtime:cpython", "runtime", str(cpython.get("name", "cpython")),
                             python_version, rule=cpython, evidence="assumed"))
    inventory.add(Member(f"application:{canonical_name(app.name)}", "application", app.name,
                         app.version or None, licence_raw=app.licence,
                         licence_origin="pyproject", evidence="pyproject"))
    return inventory


# --------------------------------------------------------------------------------------------
# Rust crates (cargo metadata)
# --------------------------------------------------------------------------------------------


def cargo_checksums(lock_path: Path | None) -> dict[tuple[str, str], str]:
    """``(name, version)`` -> SHA-256 of the crate archive, from Cargo.lock (registry crates)."""
    if lock_path is None or not lock_path.is_file():
        return {}
    data = tomllib.loads(lock_path.read_text(encoding="utf-8"))
    return {
        (str(p["name"]), str(p["version"])): str(p["checksum"]).lower()
        for p in data.get("package", [])
        if p.get("checksum") and re.fullmatch(r"[0-9a-fA-F]{64}", str(p["checksum"]))
    }


def inventory_from_cargo_metadata(
    metadata: dict[str, Any],
    checksums: dict[tuple[str, str], str] | None = None,
    *,
    include_build: bool = False,
) -> Inventory:
    """The crates compiled into the root package: its normal-dependency closure.

    ``cargo metadata`` lists every crate of every target and kind; walking only normal edges from
    the root keeps what is linked into the shell (build scripts and tests are not shipped).
    ``include_build`` adds build-time dependencies for a complete view of what the build ran.
    """
    packages = {p["id"]: p for p in metadata["packages"]}
    nodes = {n["id"]: n for n in metadata["resolve"]["nodes"]}
    root_id = metadata["resolve"].get("root") or (metadata.get("workspace_members") or [None])[0]
    if root_id not in packages:
        raise ValueError("cargo metadata has no root package")
    wanted_kinds: set[str | None] = {None, "build"} if include_build else {None}
    closure: set[str] = set()
    stack = [root_id]
    while stack:
        package_id = stack.pop()
        if package_id in closure:
            continue
        closure.add(package_id)
        for dep in nodes.get(package_id, {}).get("deps", []):
            kinds = [k.get("kind") for k in dep.get("dep_kinds", [])] or [None]
            if any(kind in wanted_kinds for kind in kinds):
                stack.append(dep["pkg"])
    root = packages[root_id]
    root_licence = normalise_licence(root.get("license"))
    inventory = Inventory(
        source="cargo-metadata",
        app=AppInfo(str(root["name"]), str(root["version"]),
                    root_licence.expression if root_licence else None, ecosystem="cargo"),
    )
    sums = checksums or {}
    for package_id in sorted(closure - {root_id}):
        package = packages[package_id]
        name, version = str(package["name"]), str(package["version"])
        manifest = package.get("manifest_path")
        member = Member(
            f"cargo:{name}@{version}", "cargo", name, version, evidence="cargo-metadata",
            licence_raw=package.get("license") or None, licence_origin="cargo-metadata",
            checksum=sums.get((name, version)),
            urls={k: v for k, v in (("Homepage", package.get("homepage")),
                                    ("Repository", package.get("repository"))) if v},
            source_dir=Path(str(manifest)).parent if manifest else None,
        )
        if not package.get("license") and package.get("license_file"):
            member.notes.append(f"licence file: {Path(str(package['license_file'])).name}")
        if str(package.get("source", "")).startswith("registry+"):
            member.notes.append("source: crates.io")
        elif package.get("source"):
            member.notes.append("source: not crates.io")
        inventory.add(member)
    return inventory


# --------------------------------------------------------------------------------------------
# Licence resolution for a member
# --------------------------------------------------------------------------------------------


@dataclass
class LicenceInfo:
    expression: str  # SPDX expression, or NOASSERTION
    source: str
    declared: str | None = None
    evidence: str | None = None


def resolve_dist_licence(dist: DistInfo) -> LicenceInfo:
    """Licence of a distribution from its metadata, in the order PEP 639 prefers."""
    if dist.license_expression:
        normal = normalise_licence(dist.license_expression)
        if normal:
            return LicenceInfo(normal.expression, "metadata:License-Expression",
                               dist.license_expression)
    if dist.license_field:
        normal = normalise_licence(dist.license_field)
        if normal:
            return LicenceInfo(normal.expression, "metadata:License", dist.license_field[:120])
    classified: list[str] = []
    for classifier in dist.classifiers:
        normal = normalise_licence(classifier.split("::")[-1].strip())
        if normal and normal.expression not in classified:
            classified.append(normal.expression)
    if len(classified) == 1:
        return LicenceInfo(classified[0], "metadata:classifier", "; ".join(dist.classifiers))
    if len(classified) > 1:
        joined = " AND ".join(sorted(classified))
        return LicenceInfo(joined, "metadata:classifier(multiple)", "; ".join(dist.classifiers))
    for path in dist.licence_file_paths():
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        detected = detect_licence_text(text)
        if detected:
            return LicenceInfo(detected, "licence-file-text", path.name)
    declared = dist.license_field or "; ".join(dist.classifiers) or None
    return LicenceInfo(NOASSERTION, "none", declared[:120] if declared else None)


def _glob_any(path: str, patterns: Iterable[str]) -> bool:
    return any(fnmatch.fnmatchcase(path.lower(), str(p).lower()) for p in patterns)


def override_applies(override: dict[str, Any], member: Member) -> bool:
    """Whether a policy licence override covers what the bundle holds of this member.

    ``whenOnly`` lists file patterns: the override is valid only while *every* bundled file of
    the member matches one of them (a distribution that is GPL in general but whose only
    bundled file is an Apache-2.0 runtime hook). A member whose files are unknown never
    qualifies, and a new file outside the patterns switches the override off.
    """
    patterns = override.get("whenOnly")
    if not patterns:
        return True
    return bool(member.files) and all(_glob_any(path, patterns) for path in member.files)


def refused_parts(policy: Policy, names: Iterable[str]) -> list[tuple[str, list[str], str]]:
    """``(component, names found, reason)`` for what the policy says must never be packed.

    ``names`` are the packed names themselves (``webview/lib/x.dll``, ``webview.window``), so a
    part is found whatever distribution brought it. The result is empty when nothing is found.
    """
    listed = sorted(set(names), key=str.lower)
    found = []
    for entry in policy.not_shipped:
        hits = [name for name in listed if _glob_any(name, entry.get("parts", []))]
        if hits:
            found.append((str(entry["component"]), hits, str(entry.get("reason", ""))))
    return found


def resolve_licence(member: Member, policy: Policy) -> LicenceInfo:
    """Licence of any member, with a reviewed policy override taking precedence."""
    override = policy.override_for(member.ecosystem, member.name, member.version)
    if override is not None and not override_applies(override, member):
        override = None
    if member.dist is not None:
        info = resolve_dist_licence(member.dist)
    elif member.rule is not None:
        normal = normalise_licence(str(member.rule.get("licence") or ""))
        info = LicenceInfo(
            normal.expression if normal else NOASSERTION,
            "rule:" + str(member.rule.get("licenceStatus", "stated")),
            str(member.rule.get("declared") or "") or None,
            str(member.rule.get("evidence", "")) or None,
        )
    elif member.licence_raw:
        normal = normalise_licence(member.licence_raw)
        info = LicenceInfo(
            normal.expression if normal else NOASSERTION,
            member.licence_origin or "declared",
            member.licence_raw[:120],
        )
    else:
        info = LicenceInfo(NOASSERTION, "none")
    if override is not None:
        normal = normalise_licence(str(override.get("licence", "")))
        if normal:
            declared = info.expression if info.expression != NOASSERTION else info.declared
            return LicenceInfo(normal.expression, "policy-override", declared,
                               str(override.get("evidence", "")))
    return info


def embedded_for(policy: Policy, member: Member) -> list[dict[str, Any]]:
    """Policy entries for third-party code that sits inside this member's files.

    An entry applies when its ``parent`` is the member and, if the member's file names are
    known, at least one bundled file matches one of the entry's ``files`` patterns: code that
    is not packed into the bundle is not listed (and needs no decision).
    """
    parent = canonical_name(member.name)
    found = [
        entry
        for entry in policy.embedded
        if canonical_name(str(entry.get("parent", ""))) == parent
        and (
            not member.files
            or any(_glob_any(path, entry.get("files", [])) for path in member.files)
        )
    ]
    return sorted(found, key=lambda e: (str(e.get("component")).lower(), str(e.get("version", ""))))


# --------------------------------------------------------------------------------------------
# CycloneDX
# --------------------------------------------------------------------------------------------


def prop(name: str, value: Any) -> dict[str, str]:
    return {"name": PROP + name, "value": str(value)}


def external_references(urls: dict[str, str]) -> list[dict[str, str]]:
    refs: dict[str, dict[str, str]] = {}
    for label, url in sorted(urls.items()):
        if not re.match(r"^https?://", url):
            continue
        low = label.lower()
        kind = None
        if low in ("source", "repository", "source code", "sources", "code"):
            kind = "vcs"
        elif low in ("homepage", "home-page", "home", "documentation", "docs"):
            kind = "website"
        if kind:
            refs.setdefault(url, {"type": kind, "url": url})
    return sorted(refs.values(), key=lambda r: (r["type"], r["url"]))


def _file_component(parent_ref: str, native: NativeFile) -> dict[str, Any]:
    properties = [prop("typecode", native.typecode)]
    if native.record_matches is not None:
        properties.append(prop("record-hash-matches", str(native.record_matches).lower()))
    comp: dict[str, Any] = {
        "type": "file",
        "bom-ref": f"{parent_ref}#file:{native.name}",
        "name": native.name,
        "properties": sorted(properties, key=lambda p: p["name"]),
    }
    if native.sha256:
        comp["hashes"] = [{"alg": "SHA-256", "content": native.sha256}]
    return comp


def embedded_components(dist: DistInfo, parent_ref: str) -> list[dict[str, Any]]:
    """Components listed by SBOMs the wheel carries itself (PEP 770, ``dist-info/sboms``)."""
    found: dict[str, dict[str, Any]] = {}
    for entry in dist.record:
        parts = entry.path.split("/")
        if not (len(parts) == 3 and parts[1] == "sboms" and parts[2].endswith(".json")):
            continue
        try:
            data = json.loads((dist.path / "sboms" / parts[2]).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        for item in data.get("components", []) if isinstance(data, dict) else []:
            if not isinstance(item, dict) or not isinstance(item.get("name"), str):
                continue
            raw = licences_to_expression(item.get("licenses"))
            normal = normalise_licence(raw) if raw else None
            expression = normal.expression if normal else NOASSERTION
            version = item.get("version") if isinstance(item.get("version"), str) else None
            ref = f"{parent_ref}#embedded:{item['name']}@{version or ''}"
            properties = [
                prop("embedded-in", dist.name),
                prop("embedded-sbom", parts[2]),
                prop("licence-source", "embedded-sbom"),
            ]
            if raw and expression == NOASSERTION:
                properties.append(prop("licence-declared", raw[:120]))
            comp: dict[str, Any] = {
                "type": "library",
                "bom-ref": ref,
                "name": item["name"],
                "licenses": cdx_licences(expression),
                "properties": sorted(properties, key=lambda p: p["name"]),
            }
            if version:
                comp["version"] = version
            if isinstance(item.get("purl"), str) and item["purl"].startswith("pkg:"):
                comp["purl"] = item["purl"]
            found.setdefault(ref, comp)
    return [found[k] for k in sorted(found)]


def embedded_component(entry: dict[str, Any], parent_ref: str, parent_name: str) -> dict[str, Any]:
    """A nested component for third-party code the policy identified inside a package.

    Such code (a DLL that a wheel carries for its own use, a vendored library) is listed by no
    package metadata, so it is described by ``embeddedThirdParty`` in the policy together with
    the evidence of how it was identified. The licence status is carried into the SBOM.
    """
    name = str(entry["component"])
    version = str(entry["version"]) if entry.get("version") else None
    normal = normalise_licence(str(entry["licence"])) if entry.get("licence") else None
    expression = normal.expression if normal else NOASSERTION
    ref = f"{parent_ref}#embedded-policy:{name}@{version or ''}"
    declared = str(entry.get("declared", "")).strip()
    props = [
        prop("embedded-in", parent_name),
        prop("embedded-policy", "true"),
        prop("licence-source", "policy:embedded"),
        prop("licence-status", str(entry.get("status"))),
        prop("licence-evidence", str(entry.get("evidence", ""))),
    ]
    if declared:
        props.append(prop("licence-declared", declared))
    families = copyleft_families(expression, hint=declared or None)
    if families:
        props.append(prop("copyleft", ",".join(sorted(families))))
    comp: dict[str, Any] = {
        "type": "library",
        "bom-ref": ref,
        "name": name,
        "purl": purl("generic", name, version),
        "licenses": cdx_licences(expression),
        "properties": sorted(props, key=lambda p: (p["name"], p["value"])),
    }
    if version:
        comp["version"] = version
    return comp


def member_component(
    member: Member,
    policy: Policy,
    *,
    wheel_hashes: dict[str, list[str]] | None = None,
    distribution: str = "bundled in nanomuckd.exe",
) -> dict[str, Any]:
    """One CycloneDX component for a bundle member."""
    licence = resolve_licence(member, policy)
    kind = {"pypi": "pypi", "cargo": "cargo"}.get(member.ecosystem, "generic")
    ref = purl(kind, member.name, member.version)
    comp_type = "library"
    if member.rule and member.rule.get("type") in COMPONENT_TYPES:
        comp_type = str(member.rule["type"])
    comp: dict[str, Any] = {
        "type": comp_type,
        "bom-ref": ref,
        "name": member.name,
        "purl": ref,
        "scope": "required",
        "licenses": cdx_licences(licence.expression),
    }
    if member.scope != "required":
        comp["scope"] = member.scope
    if member.version:
        comp["version"] = member.version
    props = [
        prop("ecosystem", member.ecosystem),
        prop("bundle-evidence", member.evidence),
        prop("licence-source", licence.source),
        prop("distribution", member.distribution or distribution),
        prop("bundled-files", member.file_count),
    ]
    if licence.declared and licence.declared != licence.expression:
        props.append(prop("licence-declared", licence.declared))
    if licence.evidence:
        props.append(prop("licence-evidence", licence.evidence))
    families = copyleft_families(licence.expression, hint=licence.declared)
    if families:
        props.append(prop("copyleft", ",".join(sorted(families))))
    for note in member.notes:
        props.append(prop("note", note))
    props += [prop(name, value) for name, value in member.properties]
    if member.checksum:
        comp["hashes"] = [{"alg": "SHA-256", "content": member.checksum}]
    if member.dist is not None:
        key = f"{member.dist.canonical}=={member.dist.version}"
        known = sorted(set((wheel_hashes or {}).get(key, [])))
        if len(known) == 1:
            comp["hashes"] = [{"alg": "SHA-256", "content": known[0]}]
        elif known:
            props.append(prop("wheel-hash-candidates", ",".join(known)))
    refs = external_references(member.dist.urls if member.dist is not None else member.urls)
    if refs:
        comp["externalReferences"] = refs
    nested = [_file_component(ref, n) for n in member.natives]
    if member.dist is not None:
        nested += embedded_components(member.dist, ref)
    nested += [embedded_component(e, ref, member.name) for e in embedded_for(policy, member)]
    if nested:
        comp["components"] = sorted(
            nested, key=lambda c: (c["type"], c["name"].lower(), c["bom-ref"])
        )
    comp["properties"] = sorted(props, key=lambda p: (p["name"], p["value"]))
    return comp


def app_component(app: AppInfo) -> dict[str, Any]:
    ref = purl(app.ecosystem, app.name, app.version or None)
    comp: dict[str, Any] = {
        "type": "application",
        "bom-ref": ref,
        "name": app.name,
        "purl": ref,
        "licenses": cdx_licences(app.licence),
    }
    if app.version:
        comp["version"] = app.version
    return comp


def make_bom(
    root: dict[str, Any],
    components: list[dict[str, Any]],
    *,
    timestamp: str | None = None,
    tool: str = TOOL_NAME,
    dependencies: list[dict[str, Any]] | None = None,
    properties: list[dict[str, str]] | None = None,
) -> dict[str, Any]:
    """A CycloneDX 1.5 document. The only time in it is ``timestamp`` when the caller gives one."""
    ordered = sorted(
        components, key=lambda c: (c["name"].lower(), c.get("version", ""), c["bom-ref"])
    )
    deps = dependencies
    if deps is None:
        deps = [{"ref": root["bom-ref"], "dependsOn": [c["bom-ref"] for c in ordered]}]
        deps += [{"ref": c["bom-ref"], "dependsOn": []} for c in ordered]
    deps = sorted(
        ({"ref": d["ref"], "dependsOn": sorted(set(d["dependsOn"]))} for d in deps),
        key=lambda d: d["ref"],
    )
    metadata: dict[str, Any] = {
        "component": root,
        "tools": {"components": [{"type": "application", "name": tool, "version": TOOL_VERSION}]},
    }
    if timestamp:
        metadata["timestamp"] = timestamp
    if properties:
        metadata["properties"] = sorted(properties, key=lambda p: (p["name"], p["value"]))
    bom: dict[str, Any] = {
        "bomFormat": "CycloneDX",
        "specVersion": SPEC_VERSION,
        "version": 1,
        "metadata": metadata,
        "components": ordered,
        "dependencies": deps,
    }
    digest = hashlib.sha256(dumps(bom).encode("utf-8")).hexdigest()
    bom["serialNumber"] = "urn:uuid:" + str(uuid.uuid5(uuid.NAMESPACE_URL, digest))
    return bom


def build_bom(
    inventory: Inventory,
    policy: Policy,
    *,
    tool: str,
    timestamp: str | None = None,
    wheel_hashes: dict[str, list[str]] | None = None,
    extra_properties: list[dict[str, str]] | None = None,
    distribution: str = "bundled in nanomuckd.exe",
) -> dict[str, Any]:
    """The CycloneDX document for an inventory. The application itself is the root component."""
    if inventory.app is None:
        raise ValueError("inventory has no application information")
    components = [
        member_component(member, policy, wheel_hashes=wheel_hashes, distribution=distribution)
        for member in inventory.members.values()
        if member.ecosystem != "application"
    ]
    properties = [
        prop("bundle-source", inventory.source),
        prop("unattributed-files", len(inventory.unattributed)),
    ]
    if inventory.python_version:
        properties.append(prop("python-version", inventory.python_version))
    properties += extra_properties or []
    return make_bom(
        app_component(inventory.app), components, timestamp=timestamp, tool=tool,
        properties=properties,
    )


def installer_members(path: Path | None) -> list[Member]:
    """Parts of the NSIS installer that are not crates, as listed in installer-components.json."""
    if path is None or not path.is_file():
        return []
    data = json.loads(path.read_text(encoding="utf-8"))
    members = []
    for item in sorted(data.get("components", []), key=lambda c: str(c.get("id"))):
        members.append(
            Member(f"installer:{item['id']}", "installer", str(item.get("name", item["id"])),
                   item.get("version"), rule=item, evidence="stated",
                   notes=[str(n) for n in item.get("notes", [])],
                   distribution="embedded in the NSIS installer")
        )
    return members


def parse_wheel_hashes(text: str) -> dict[str, list[str]]:
    """``name==version`` -> sha256 digests, from JSON or from a pip requirements file."""
    result: dict[str, list[str]] = {}
    if text.lstrip().startswith("{"):
        for key, digests in json.loads(text).items():
            name, _, version = str(key).partition("==")
            if version:
                result[f"{canonical_name(name)}=={version}"] = sorted(
                    str(d).lower() for d in digests
                )
        return result
    joined = re.sub(r"\\\s*\n", " ", text)
    for line in joined.splitlines():
        match = re.match(r"\s*([A-Za-z0-9_.\-]+)(?:\[[^\]]*\])?==([^\s;]+)", line)
        digests = re.findall(r"--hash=sha256:([0-9a-fA-F]{64})", line)
        if match and digests:
            key = f"{canonical_name(match.group(1))}=={match.group(2)}"
            result.setdefault(key, []).extend(d.lower() for d in digests)
    return result


# --------------------------------------------------------------------------------------------
# Structural validation of a CycloneDX document
# --------------------------------------------------------------------------------------------

_SERIAL = re.compile(r"^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
_TIMESTAMP = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$")
_SPDX_TOKEN = re.compile(r"^[A-Za-z0-9.+\-]+$")


def _check_licences(entries: Any, where: str, errors: list[str]) -> None:
    if not isinstance(entries, list) or not entries:
        errors.append(f"{where}: licenses must be a non-empty array")
        return
    if any(isinstance(e, dict) and "expression" in e for e in entries) and len(entries) != 1:
        errors.append(f"{where}: an expression must be the only licenses entry")
    for entry in entries:
        if not isinstance(entry, dict):
            errors.append(f"{where}: licenses entries must be objects")
        elif "expression" in entry:
            if not isinstance(entry["expression"], str) or not entry["expression"].strip():
                errors.append(f"{where}: empty licence expression")
        else:
            lic = entry.get("license")
            lic_id = lic.get("id") if isinstance(lic, dict) else None
            lic_name = lic.get("name") if isinstance(lic, dict) else None
            ok = (isinstance(lic_id, str) != isinstance(lic_name, str)) and (
                (isinstance(lic_id, str) and bool(_SPDX_TOKEN.match(lic_id)))
                or (isinstance(lic_name, str) and bool(lic_name.strip()))
            )
            if not ok:
                errors.append(f"{where}: license needs exactly one of an SPDX id or a name")


def _check_component(comp: Any, where: str, refs: list[str], errors: list[str]) -> None:
    if not isinstance(comp, dict):
        errors.append(f"{where}: component must be an object")
        return
    if comp.get("type") not in COMPONENT_TYPES:
        errors.append(f"{where}: type {comp.get('type')!r} is not a CycloneDX component type")
    name = comp.get("name")
    if not isinstance(name, str) or not name.strip():
        errors.append(f"{where}: name is required")
    where = f"{where}/{name}"
    for key in ("version", "bom-ref", "scope", "description"):
        if key in comp and not isinstance(comp[key], str):
            errors.append(f"{where}: {key} must be a string")
    if isinstance(comp.get("bom-ref"), str):
        refs.append(comp["bom-ref"])
    if "purl" in comp and not (isinstance(comp["purl"], str) and comp["purl"].startswith("pkg:")):
        errors.append(f"{where}: purl must start with pkg:")
    if "licenses" in comp:
        _check_licences(comp["licenses"], where, errors)
    for hashed in comp.get("hashes", []) or []:
        alg = hashed.get("alg") if isinstance(hashed, dict) else None
        content = hashed.get("content") if isinstance(hashed, dict) else None
        wanted = HASH_LENGTHS.get(str(alg))
        if (
            wanted is None
            or not isinstance(content, str)
            or not re.fullmatch(rf"[0-9a-f]{{{wanted}}}", content)
        ):
            errors.append(f"{where}: invalid hash {hashed!r}")
    for item in comp.get("properties", []) or []:
        if not (
            isinstance(item, dict)
            and isinstance(item.get("name"), str)
            and isinstance(item.get("value"), str)
        ):
            errors.append(f"{where}: property needs string name and value")
    for ref in comp.get("externalReferences", []) or []:
        if not (isinstance(ref, dict) and isinstance(ref.get("url"), str) and ref.get("type")):
            errors.append(f"{where}: externalReference needs a type and a url")
    for index, child in enumerate(comp.get("components", []) or []):
        _check_component(child, f"{where}/components[{index}]", refs, errors)


def validate_bom(bom: Any) -> list[str]:
    """Structural CycloneDX 1.5 checks. Not a schema validation (the schema is not shipped here)."""
    errors: list[str] = []
    if not isinstance(bom, dict):
        return ["document must be a JSON object"]
    if bom.get("bomFormat") != "CycloneDX":
        errors.append("bomFormat must be CycloneDX")
    if bom.get("specVersion") != SPEC_VERSION:
        errors.append(f"specVersion must be {SPEC_VERSION}")
    if not isinstance(bom.get("version"), int) or bom["version"] < 1:
        errors.append("version must be a positive integer")
    if "serialNumber" in bom and not (
        isinstance(bom["serialNumber"], str) and _SERIAL.match(bom["serialNumber"])
    ):
        errors.append("serialNumber must be a urn:uuid")
    refs: list[str] = []
    metadata = bom.get("metadata", {})
    if not isinstance(metadata, dict):
        errors.append("metadata must be an object")
        metadata = {}
    if "timestamp" in metadata and not (
        isinstance(metadata["timestamp"], str) and _TIMESTAMP.match(metadata["timestamp"])
    ):
        errors.append("metadata.timestamp must be an ISO 8601 date-time")
    if "component" in metadata:
        _check_component(metadata["component"], "metadata.component", refs, errors)
    components = bom.get("components")
    if not isinstance(components, list):
        errors.append("components must be an array")
        components = []
    for index, comp in enumerate(components):
        _check_component(comp, f"components[{index}]", refs, errors)
    seen: set[str] = set()
    for ref in refs:
        if ref in seen:
            errors.append(f"duplicate bom-ref {ref}")
        seen.add(ref)
    for index, dep in enumerate(bom.get("dependencies", []) or []):
        ref = dep.get("ref") if isinstance(dep, dict) else None
        if ref not in seen:
            errors.append(f"dependencies[{index}]: ref {ref!r} is not a bom-ref")
            continue
        for target in dep.get("dependsOn", []) or []:
            if target not in seen:
                errors.append(f"dependencies[{index}]: dependsOn {target!r} is not a bom-ref")
    return errors


def flatten_components(bom: dict[str, Any]) -> Iterator[tuple[dict[str, Any], bool]]:
    """Every component, each with a flag telling whether it is top level (not nested)."""

    def walk(items: list[Any], top: bool) -> Iterator[tuple[dict[str, Any], bool]]:
        for item in items:
            if isinstance(item, dict):
                yield item, top
                yield from walk(item.get("components", []) or [], False)

    yield from walk(bom.get("components", []) or [], True)


def property_value(component: dict[str, Any], name: str) -> str | None:
    for item in component.get("properties", []) or []:
        if isinstance(item, dict) and item.get("name") == PROP + name:
            return str(item.get("value"))
    return None
