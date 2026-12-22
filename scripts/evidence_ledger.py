#!/usr/bin/env python3
"""The evidence ledger: what was verified, on which app build, platform and toolchain (QUAL-3).

    python scripts/evidence_ledger.py            # write docs/evidence/ledger.json
    python scripts/evidence_ledger.py --check    # fail when the ledger is stale
    python scripts/evidence_ledger.py --summary  # the table for the release review

It reads every ``docs/evidence/*.json`` (the output of the verification scripts such as
``scripts/verify_rtl_to_gds.py`` and ``scripts/verify_inference_lab.py``, plus any file named with
``--source``) and writes one entry per test result. An entry says the test case, its result, the
app build (version, revision, dirty), the platform (OS, build, edition, WSL), the toolchain (bundle,
tool versions, PDK), the evidence class (S source, H hosted CI, C clean machine, I independent
tester), the date, and the evidence file with its SHA-256.

Rules that make the ledger worth trusting:

* **Nothing is guessed.** A fact the evidence does not state is ``null`` and its dotted name is
  listed in the entry's ``unknown`` array. The class of a file that no known producer or declared
  block vouches for is unknown too.
* **A class above S has to be earned.** A file may declare ``"ledger": {"evidenceClass": "C", ...}``
  (see ``ledger_block``), but C needs a named ``environment.image`` and an OS, H needs
  ``environment.runner``, I needs an opaque ``environment.tester`` and an OS. Without them the class
  stays unknown and the entry says why.
* **A failure is never softened.** A file whose own ``result`` says passed but whose check list
  has a failed check is ``failed``; a run that skipped parts of its plan is ``incomplete``.
* **Deterministic.** No clock, no machine name, no absolute path: the same evidence files give the
  same bytes on any machine. Hashes are of the file with CRLF read as LF (the rule of the toolchain
  manifest's evidence links), so a Windows and a Linux checkout agree. Text copied from evidence
  passes through ``scrub``, which replaces local paths.
* **Every file is accounted for.** ``sources`` lists each file scanned, an SBOM as an
  *inventory* (it holds no test result) and JSON it cannot interpret as *unrecognized*;
  ``problems`` lists what could not be read.

The result is validated against ``schemas/evidence-ledger.schema.json`` before it is written.
Exit status: 0 written / current, 1 stale or missing (``--check``), 2 invalid or problems found.
Nothing is installed, signed, published or committed by this script.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform as _platform
import re
import subprocess
import sys
import tempfile
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE_DIR = "docs/evidence"
LEDGER_FILE = "docs/evidence/ledger.json"
SCHEMA_FILE = "schemas/evidence-ledger.schema.json"
MANIFEST_DIR = "runtime/toolchains"
VERSION_FILE = "daemon/nanomuckd/__init__.py"

SCHEMA_VERSION = 1
HASHING = "lf-normalized"
MAX_BYTES = 32 * 1024 * 1024
MAX_FAILED_NAMES = 50
CLASS_NAMES = ("S", "H", "C", "I")
EVIDENCE_CLASSES = {
    "S": "Source: unit, integration or browser tests on a developer machine or CI from source",
    "H": "Hosted CI runner (carries developer tools; not a clean user machine)",
    "C": "Clean machine or VM on a named image, no developer tools, unattended",
    "I": "An independent tester on their own machine, including one design they brought",
}
# The nullable fields of an entry, in the order `unknown` names them.
NULLABLE_FIELDS = (
    "appBuild.version", "appBuild.revision", "appBuild.dirty",
    "platform.os", "platform.build", "platform.edition", "platform.wsl",
    "toolchain.bundleId", "toolchain.tools", "toolchain.pdk",
    "evidenceClass", "date",
)


@dataclass(frozen=True)
class KnownCase:
    """A verification script this repository ships: its output is source evidence (class S)."""

    title: str
    items: tuple[str, ...]
    producer: str
    evidence_class: str = "S"
    # Top-level keys a complete run of the producer writes. A file without one of them did not do
    # that part of its plan (for example `--skip-failure`): it is incomplete, never passed.
    requires: tuple[str, ...] = ()


KNOWN_CASES: dict[str, KnownCase] = {
    "rtl-to-gds-counter": KnownCase(
        "Counter RTL to GDSII on SKY130A: simulate, build, accepted GDS, restart, 1 ns clock "
        "failure and recovery",
        ("FLOW-1", "FLOW-3"), "scripts/verify_rtl_to_gds.py", requires=("passing", "failure")),
    "inference-lab-accelerator": KnownCase(
        "Inference accelerator (inference-mac): lab checks, simulation, synthesis, LibreLane "
        "build, handoff, restart",
        ("FLOW-2",), "scripts/verify_inference_lab.py"),
}

# Patterns for places on somebody's machine; the ledger holds none of them.
LOCAL_PATH_PATTERNS = (
    re.compile(r"(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\s\"'<>|]*"),
    re.compile(r"\\\\[^\s\\\"'<>|]+\\[^\s\"'<>|]*"),
    re.compile(r"(?<![\w.-])/(?:home|Users|root|mnt/[a-z]|private/var)(?:/[^\s\"'<>|]*)?"),
)
IDENT = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
REVISION = re.compile(r"^[0-9a-f]{7,40}$")
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
VERSION = re.compile(r"^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$")
CHECKLIST_ITEM = re.compile(r"^[A-Z]{2,6}-[0-9]{1,3}$")
TEST_CASE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$")
PORTABLE_PATH = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/-]{0,238}$")
WINDOWS_PLATFORM = re.compile(
    r"^Windows-(?P<release>[A-Za-z0-9.]+)-(?P<build>\d+\.\d+\.\d+)(?:-SP\d+)?$")
LINUX_PLATFORM = re.compile(
    r"^Linux-(?P<kernel>.+?)-(?:x86_64|aarch64|arm64|armv\d\w*|i[3-6]86)(?:-.*)?$")
UNKNOWN_WORDS = {"", "unknown", "none", "n/a", "null"}
EDITIONS = {
    "core": "Home", "coresinglelanguage": "Home Single Language", "corecountryspecific": "Home",
    "professional": "Pro", "professionalworkstation": "Pro for Workstations",
    "enterprise": "Enterprise", "education": "Education", "professionaleducation": "Pro Education",
    "serverstandard": "Server Standard", "serverdatacenter": "Server Datacenter",
}
IGNORED_TOOL_KEYS = {"cpuresources", "runtimepython", "python"}


# ------------------------------------------------------------------------------------- text


def scrub(text: str) -> str:
    """Replace places on somebody's machine (drive paths, UNC shares, home folders) with <local>."""
    for pattern in LOCAL_PATH_PATTERNS:
        text = pattern.sub("<local>", text)
    return text


def clean_text(value: Any, limit: int = 300) -> str | None:
    """One line of evidence text, scrubbed and bounded; None for anything that is not text."""
    if not isinstance(value, str):
        return None
    text = " ".join(scrub(value).split())
    if not text:
        return None
    return text if len(text) <= limit else text[: limit - 3] + "..."


def find_local_paths(value: Any, where: str = "$") -> list[str]:
    """Every string under ``value`` that still contains a local path (for the checks and tests)."""
    found: list[str] = []
    if isinstance(value, str):
        if any(pattern.search(value) for pattern in LOCAL_PATH_PATTERNS):
            found.append(f"{where}: {value[:80]}")
    elif isinstance(value, Mapping):
        for key, item in value.items():
            found.extend(find_local_paths(key, f"{where}.<key>"))
            found.extend(find_local_paths(item, f"{where}.{key}"))
    elif isinstance(value, (list, tuple)):
        for index, item in enumerate(value):
            found.extend(find_local_paths(item, f"{where}[{index}]"))
    return found


def sha256_lf(data: bytes) -> str:
    """SHA-256 with CRLF read as LF: a Windows and a Linux checkout of one file agree."""
    return hashlib.sha256(data.replace(b"\r\n", b"\n")).hexdigest()


# --------------------------------------------------------------------------------- reading


@dataclass(frozen=True)
class Source:
    rel: str
    sha256: str | None
    data: Any
    problem: str | None


def read_source(root: Path, rel: str) -> Source:
    path = root / rel
    try:
        if path.is_symlink():
            return Source(rel, None, None, "is a link; a link is not evidence and was not followed")
        size = path.stat().st_size
        if size > MAX_BYTES:
            return Source(rel, None, None,
                          f"is larger than {MAX_BYTES // 2**20} MiB and was not read")
        raw = path.read_bytes()
    except OSError as error:
        return Source(rel, None, None, f"could not be read ({type(error).__name__})")
    digest = sha256_lf(raw)
    try:
        data = json.loads(raw.decode("utf-8-sig"))
    except (UnicodeError, ValueError, RecursionError):
        return Source(rel, digest, None, "is not valid UTF-8 JSON")
    return Source(rel, digest, data, None)


def discover(root: Path, extra: Sequence[str] = ()) -> tuple[list[str], list[dict[str, str]]]:
    """The evidence files to read (sorted, repository-relative) and the problems finding them."""
    problems: list[dict[str, str]] = []
    found: set[str] = set()
    folder = root / EVIDENCE_DIR
    if folder.is_dir():
        for path in folder.glob("*.json"):
            if path.name != Path(LEDGER_FILE).name:
                found.add(path.relative_to(root).as_posix())
    for item in extra:
        candidate = (root / item).resolve()
        try:
            rel = candidate.relative_to(root.resolve()).as_posix()
        except ValueError:
            problems.append({"file": clean_text(Path(item).name) or "(source)",
                             "message": "is outside the repository and was not read"})
            continue
        if not candidate.is_file():
            problems.append({"file": rel, "message": "does not exist"})
            continue
        found.add(rel)
    files = []
    for rel in sorted(found):
        if PORTABLE_PATH.match(rel):
            files.append(rel)
        else:
            problems.append({"file": clean_text(rel, 200) or "(file)",
                             "message": "has a name that is not portable (letters, digits, "
                                        ". _ - and / only)"})
    return files, problems


def bundle_citations(root: Path) -> dict[str, list[tuple[str, str | None]]]:
    """evidence path -> [(bundle id, digest the bundle recorded)] from runtime/toolchains/*.json."""
    cited: dict[str, list[tuple[str, str | None]]] = {}
    folder = root / MANIFEST_DIR
    if not folder.is_dir():
        return cited
    for path in sorted(folder.glob("*.json")):
        try:
            manifest = json.loads(path.read_bytes().decode("utf-8-sig"))
        except (OSError, UnicodeError, ValueError, RecursionError):
            continue
        bundle = manifest.get("id") if isinstance(manifest, dict) else None
        if not isinstance(bundle, str) or not IDENT.match(bundle):
            continue
        for item in manifest.get("evidence") or []:
            if not isinstance(item, dict) or item.get("hashing", HASHING) != HASHING:
                continue
            target = item.get("path")
            if isinstance(target, str):
                digest = item.get("sha256") if isinstance(item.get("sha256"), str) else None
                cited.setdefault(target.replace("\\", "/"), []).append((bundle, digest))
    return cited


# --------------------------------------------------------------------------- interpretation


def entry_id(rel: str) -> str:
    stem = rel[len(EVIDENCE_DIR) + 1:] if rel.startswith(EVIDENCE_DIR + "/") else rel
    return stem[:-5] if stem.endswith(".json") else stem


def parse_platform_string(text: str) -> dict[str, Any]:
    """Python's ``platform.platform()`` text as {os, build, wsl}; {} when it is not understood."""
    text = text.strip()
    windows = WINDOWS_PLATFORM.match(text)
    if windows:
        return {"os": f"Windows {windows['release']}", "build": windows["build"]}
    linux = LINUX_PLATFORM.match(text)
    if linux:
        kernel = linux["kernel"]
        return {"os": "Linux", "build": kernel[:80],
                "wsl": bool(re.search(r"microsoft|wsl", kernel, re.IGNORECASE))}
    return {}


def read_checks(data: dict[str, Any]) -> tuple[dict[str, Any] | None, int, list[str]]:
    """(summary of the check list, number that did not pass, notes). The list is understood only
    when every row says passed true or false; any other shape is left uninterpreted."""
    rows = data.get("checks")
    if not isinstance(rows, list) or not rows:
        return None, 0, []
    if not all(isinstance(row, dict) and isinstance(row.get("passed"), bool) for row in rows):
        return None, 0, ["the file has a `checks` list in a shape this ledger does not understand"]
    failed = [clean_text(row.get("check"), 200) or "(unnamed check)"
              for row in rows if not row["passed"]]
    notes = []
    if len(failed) > MAX_FAILED_NAMES:
        notes.append(f"{len(failed) - MAX_FAILED_NAMES} more failed checks are not listed by name")
    return ({"total": len(rows), "passed": len(rows) - len(failed),
             "failed": failed[:MAX_FAILED_NAMES]}, len(failed), notes)


def read_result(data: dict[str, Any], declared: dict[str, Any], checks: dict[str, Any] | None,
                failed_count: int) -> tuple[str, list[str]]:
    notes: list[str] = []
    recorded = data.get("result", declared.get("result"))
    recorded = recorded.strip().lower() if isinstance(recorded, str) else None
    if failed_count:
        if recorded == "passed":
            notes.append(f"the file says passed but {failed_count} of its checks did not pass")
        return "failed", notes
    if recorded == "failed":
        return "failed", notes
    if recorded == "passed":
        skipped = data.get("skipped")
        if isinstance(skipped, list) and skipped:
            notes.append(f"the run skipped {len(skipped)} part(s) of its own plan; it is not "
                         "acceptance evidence")
            return "incomplete", notes
        if checks is None:
            notes.append("the file records a result but no list of checks")
        return "passed", notes
    notes.append("the file records no result" if recorded is None
                 else f"the file's result {recorded!r} is not one this ledger understands")
    return "unknown", notes


def read_app_build(data: dict[str, Any], declared: dict[str, Any]) -> dict[str, Any]:
    version = revision = dirty = None
    daemon = data.get("daemon")
    if isinstance(daemon, str):
        version = daemon
    elif isinstance(daemon, dict):
        version, revision = daemon.get("version"), daemon.get("revision")
        dirty = daemon.get("dirty")
    block = declared.get("appBuild") if isinstance(declared.get("appBuild"), dict) else {}
    version = block.get("version") if block.get("version") is not None else version
    revision = block.get("revision") if block.get("revision") is not None else revision
    dirty = block.get("dirty") if block.get("dirty") is not None else dirty
    version = (version.strip() if isinstance(version, str) else None)
    if version is not None and (version.lower() in UNKNOWN_WORDS or not VERSION.match(version)):
        version = None
    revision = revision.strip().lower() if isinstance(revision, str) else None
    if revision is not None and revision.endswith("-dirty"):
        revision, dirty = revision[: -len("-dirty")], True
    if revision is not None and not REVISION.match(revision):
        revision = None
    return {"version": version, "revision": revision,
            "dirty": dirty if isinstance(dirty, bool) else None}


def read_platform(data: dict[str, Any], declared: dict[str, Any]) -> dict[str, Any]:
    found: dict[str, Any] = {"os": None, "build": None, "edition": None, "wsl": None}
    host = data.get("host")
    text = host.get("platform") if isinstance(host, dict) else None
    if isinstance(text, str):
        found.update(parse_platform_string(text))
    block = declared.get("platform") if isinstance(declared.get("platform"), dict) else {}
    for key in ("os", "build", "edition"):
        value = clean_text(block.get(key), 80)
        if value and value.lower() not in UNKNOWN_WORDS:
            found[key] = value
    if isinstance(block.get("wsl"), bool):
        found["wsl"] = block["wsl"]
    return found


def bundle_from_record(text: str | None) -> str | None:
    """The bundle id a run's toolchain record names, 'unpinned' or 'custom'; None if unreadable."""
    if not text:
        return None
    lowered = text.lower()
    if lowered.startswith("unpinned"):
        return "unpinned"
    if lowered.startswith("custom"):
        return "custom"
    match = re.match(r"pinned: bundle ([a-z0-9][a-z0-9._-]{0,63})", lowered)
    return match.group(1) if match else None


def read_toolchain(data: dict[str, Any],
                   declared: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
    candidates: list[Any] = []
    passing = data.get("passing")
    if isinstance(passing, dict):
        candidates.append(passing.get("tools"))
    versions = data.get("versions")
    if isinstance(versions, dict):
        candidates.append(versions.get("toolsFromPipeline"))
    candidates.extend([data.get("toolVersions"), data.get("tools")])
    raw = next((item for item in candidates if isinstance(item, dict) and item), {})
    tools: dict[str, str] = {}
    pdk = record = None
    for key, value in raw.items():
        if not isinstance(key, str) or not isinstance(value, str):
            continue
        name = key.strip().lower()
        if name == "pdk":
            pdk = clean_text(value, 200)
        elif name == "toolchain":
            record = clean_text(value, 200)
        elif name in IGNORED_TOOL_KEYS or not IDENT.match(name):
            continue
        else:
            text = clean_text(value, 200)
            if text:
                tools[name] = text
    block = declared.get("toolchain") if isinstance(declared.get("toolchain"), dict) else {}
    bundle = bundle_from_record(record)
    if isinstance(block.get("bundleId"), str) and IDENT.match(block["bundleId"]):
        bundle = block["bundleId"]
    if isinstance(block.get("pdk"), str):
        pdk = clean_text(block["pdk"], 200) or pdk
    if isinstance(block.get("tools"), dict):
        for key, value in block["tools"].items():
            text = clean_text(value, 200)
            if isinstance(key, str) and IDENT.match(key.lower()) and text:
                tools[key.lower()] = text
    notes = [f"toolchain record in the evidence: {record}"] if record else []
    return {"bundleId": bundle, "tools": dict(sorted(tools.items())) or None, "pdk": pdk}, notes


def read_environment(declared: dict[str, Any]) -> dict[str, str]:
    block = declared.get("environment") if isinstance(declared.get("environment"), dict) else {}
    out = {}
    for key in ("image", "runner", "run", "tester"):
        value = clean_text(block.get(key), 120)
        if value:
            out[key] = value
    return out


def gate_class(declared: dict[str, Any], environment: Mapping[str, str],
               platform_info: Mapping[str, Any]) -> tuple[str | None, list[str]]:
    """The class a file declares, when what it carries earns it. S needs nothing beyond the
    declaration (it is the lowest class); H, C and I name the machine they ran on."""
    wanted = declared.get("evidenceClass")
    if wanted is None:
        return None, []
    if wanted not in CLASS_NAMES:
        return None, [f"the declared evidence class {wanted!r} is not one of S, H, C, I; "
                      "it was ignored"]
    needs = {"S": [], "H": ["runner"], "C": ["image"], "I": ["tester"]}[wanted]
    missing = [f"environment.{name}" for name in needs if name not in environment]
    if wanted in {"C", "I"} and platform_info.get("os") is None:
        missing.append("platform.os")
    if missing:
        return None, [f"the declared evidence class {wanted} was rejected: it needs "
                      + ", ".join(missing)]
    return wanted, []


def read_date(data: dict[str, Any], declared: dict[str, Any]) -> str | None:
    value = data.get("date", declared.get("date"))
    return value if isinstance(value, str) and DATE.match(value) else None


def read_items(declared: dict[str, Any], known: KnownCase | None) -> list[str]:
    items = set(known.items) if known else set()
    declared_items = declared.get("checklistItems")
    if isinstance(declared_items, list):
        items.update(item for item in declared_items
                     if isinstance(item, str) and CHECKLIST_ITEM.match(item))
    return sorted(items)


def unknown_fields(entry: Mapping[str, Any]) -> list[str]:
    names = []
    for dotted in NULLABLE_FIELDS:
        value: Any = entry
        for part in dotted.split("."):
            value = value[part]
        if value is None:
            names.append(dotted)
    return names


def interpret(source: Source, citations: Mapping[str, list[tuple[str, str | None]]]
              ) -> tuple[str, dict[str, Any] | None, str | None]:
    """(kind, entry or None, note) for one readable file."""
    data = source.data
    ident = entry_id(source.rel)
    known = KNOWN_CASES.get(ident)
    if isinstance(data, dict) and data.get("bomFormat") == "CycloneDX":
        return ("inventory", None,
                "a CycloneDX SBOM lists components and holds no test result, so it has no entry")
    note = None
    if not isinstance(data, dict):
        data, note = {}, "the top level of the file is not an object; nothing was interpreted"
    declared = data.get("ledger") if isinstance(data.get("ledger"), dict) else {}
    notes: list[str] = []
    checks, failed_count, check_notes = read_checks(data)
    notes.extend(check_notes)
    result, result_notes = read_result(data, declared, checks, failed_count)
    notes.extend(result_notes)
    absent = [name for name in (known.requires if known else ()) if not data.get(name)]
    if absent and result == "passed":
        result = "incomplete"
        notes.append("the file has no " + ", ".join(f"`{name}`" for name in absent)
                     + f" record, so the run did not do that part of its plan ({known.producer} "
                     "can skip a part); it is not acceptance evidence")
    app_build = read_app_build(data, declared)
    platform_info = read_platform(data, declared)
    toolchain, toolchain_notes = read_toolchain(data, declared)
    environment = read_environment(declared)
    accepted, class_notes = gate_class(declared, environment, platform_info)
    notes.extend(class_notes)
    evidence_class = accepted if accepted is not None else (known.evidence_class if known else None)
    if known is None and accepted is None and not class_notes:
        notes.append("no known verification script and no declared ledger block vouches for "
                     "this file, so its evidence class is unknown")
    if app_build["revision"] and app_build["dirty"] is None:
        notes.append("the revision names a commit; the evidence does not say whether the working "
                     "tree had uncommitted changes")
    notes.extend(toolchain_notes)
    digest = source.sha256 or ""
    cited = []
    for bundle, recorded in sorted(citations.get(source.rel, [])):
        cited.append({"bundleId": bundle, "sha256Matches": recorded == digest})
        if recorded != digest:
            notes.append(f"bundle {bundle} links this file with a different SHA-256: the evidence "
                         "was rerun after the bundle was made")
    declared_case = declared.get("testCase")
    test_case = declared_case if isinstance(declared_case, str) and TEST_CASE.match(declared_case) \
        else (ident if TEST_CASE.match(ident) else ident.replace("/", "-"))
    title = clean_text(declared.get("title"), 300) or (known.title if known else None)
    entry: dict[str, Any] = {
        "id": ident, "testCase": test_case, "title": title,
        "checklistItems": read_items(declared, known), "result": result, "checks": checks,
        "appBuild": app_build, "platform": platform_info, "toolchain": toolchain,
        "evidenceClass": evidence_class, "date": read_date(data, declared),
    }
    if environment:
        entry["environment"] = environment
    entry["source"] = {"file": source.rel, "sha256": digest}
    entry["citedBy"] = cited
    entry["unknown"] = unknown_fields(entry)
    entry["notes"] = notes
    kind = "verification-evidence" if known or declared or checks is not None else "unrecognized"
    if kind == "unrecognized":
        note = note or "the file has no check list, no declared ledger block and no known producer"
    return kind, entry, note


# ----------------------------------------------------------------------------------- ledger


def summarise(entries: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    by_result: dict[str, int] = {}
    by_class = {name: 0 for name in CLASS_NAMES} | {"unknown": 0}
    for entry in entries:
        by_result[entry["result"]] = by_result.get(entry["result"], 0) + 1
        by_class[entry["evidenceClass"] or "unknown"] += 1
    return {"entries": len(entries), "byResult": dict(sorted(by_result.items())),
            "byClass": by_class, "limits": limits(entries, by_class)}


def limits(entries: Sequence[Mapping[str, Any]], by_class: Mapping[str, int]) -> list[str]:
    if not entries:
        return ["The ledger has no entries: nothing has been verified that this ledger can show."]
    count = len(entries)
    out = []
    if by_class["C"] == 0:
        out.append("No entry has evidence class C: nothing here supports saying the product was "
                   "tested on a clean machine.")
    if by_class["I"] == 0:
        out.append("No entry has evidence class I: nothing here supports saying an independent "
                   "tester completed the workflow.")
    if by_class["H"] == 0:
        out.append("No entry has evidence class H: no hosted-CI result is recorded in this ledger.")
    failing = sum(1 for entry in entries if entry["result"] == "failed")
    if failing:
        out.append(f"{failing} of {count} entries have result failed.")
    incomplete = sum(1 for entry in entries if entry["result"] == "incomplete")
    if incomplete:
        out.append(f"{incomplete} of {count} entries are incomplete (the run skipped part of "
                   "its plan).")
    unknown_result = sum(1 for entry in entries if entry["result"] == "unknown")
    if unknown_result:
        out.append(f"{unknown_result} of {count} entries record no result this ledger understands.")
    for label, field in (("the platform they ran on", "platform.os"),
                         ("the app revision", "appBuild.revision"),
                         ("whether the app build was clean or dirty", "appBuild.dirty"),
                         ("the toolchain versions", "toolchain.tools")):
        missing = sum(1 for entry in entries if field in entry["unknown"])
        if missing:
            out.append(f"{missing} of {count} entries do not record {label}.")
    pinned = sum(1 for entry in entries
                 if entry["toolchain"]["bundleId"] not in (None, "unpinned", "custom"))
    if pinned == 0:
        out.append("No entry records a run against a pinned toolchain bundle (each is unpinned or "
                   "does not say).")
    return out


def entry_sort_key(entry: Mapping[str, Any]) -> tuple[Any, ...]:
    return (entry["date"] is None, entry["date"] or "", entry["testCase"], entry["id"])


def build_ledger(root: Path = ROOT, extra_sources: Sequence[str] = ()) -> dict[str, Any]:
    """The ledger of the evidence files under ``root``. Reads only; deterministic."""
    root = Path(root)
    files, problems = discover(root, extra_sources)
    citations = bundle_citations(root)
    entries: list[dict[str, Any]] = []
    sources: list[dict[str, Any]] = []
    for rel in files:
        source = read_source(root, rel)
        if source.problem:
            problems.append({"file": rel, "message": source.problem})
            continue
        kind, entry, note = interpret(source, citations)
        if entry is not None:
            entries.append(entry)
        sources.append({"file": rel, "sha256": source.sha256, "hashing": HASHING, "kind": kind,
                        "entries": [entry["id"]] if entry else [], "note": note})
    entries.sort(key=entry_sort_key)
    problems.sort(key=lambda item: (item["file"], item["message"]))
    return {
        "$schema": "../../" + SCHEMA_FILE,
        "schemaVersion": SCHEMA_VERSION,
        "kind": "wafersmith-evidence-ledger",
        "generator": "scripts/evidence_ledger.py",
        "evidenceClasses": dict(EVIDENCE_CLASSES),
        "summary": summarise(entries),
        "entries": entries,
        "sources": sources,
        "problems": problems,
    }


def validate_ledger(ledger: Mapping[str, Any], root: Path = ROOT) -> list[str]:
    """Schema errors, local paths and null/named inconsistencies, as readable lines."""
    from jsonschema import Draft202012Validator

    schema = json.loads((Path(root) / SCHEMA_FILE).read_text(encoding="utf-8"))
    def where(error: Any) -> str:
        return "/".join(str(part) for part in error.absolute_path) or "(top)"

    problems = [f"{where(error)}: {error.message[:200]}"
                for error in sorted(Draft202012Validator(schema).iter_errors(ledger),
                                    key=lambda error: list(map(str, error.absolute_path)))]
    problems.extend(f"local path: {item}" for item in find_local_paths(ledger))
    for entry in ledger.get("entries", []):
        if isinstance(entry, Mapping) and "unknown" in entry:
            try:
                expected = unknown_fields(entry)
            except (KeyError, TypeError):
                continue
            if list(entry["unknown"]) != expected:
                problems.append(f"{entry.get('id')}: `unknown` does not name exactly the null "
                                f"fields (expected {expected})")
    ids = [entry.get("id") for entry in ledger.get("entries", []) if isinstance(entry, Mapping)]
    if len(set(ids)) != len(ids):
        problems.append("two entries share an id")
    return problems


def render_json(ledger: Mapping[str, Any]) -> str:
    return json.dumps(ledger, indent=2, ensure_ascii=False) + "\n"


def render_summary(ledger: Mapping[str, Any]) -> str:
    """The markdown table for the release review (docs/RELEASE_CANDIDATE_REVIEW.md)."""
    def build(entry: Mapping[str, Any]) -> str:
        app = entry["appBuild"]
        if app["version"] is None and app["revision"] is None:
            return "not recorded"
        text = app["version"] or "version not recorded"
        if app["revision"]:
            text += f" @ {app['revision']}"
        state = {True: "dirty", False: "clean", None: "dirty state not recorded"}[app["dirty"]]
        return f"{text} ({state})"

    def where(entry: Mapping[str, Any]) -> str:
        info = entry["platform"]
        if info["os"] is None:
            return "not recorded"
        text = info["os"] + (f" build {info['build']}" if info["build"] else "")
        return text + (f", {info['edition']}" if info["edition"] else ", edition not recorded")

    def tools(entry: Mapping[str, Any]) -> str:
        chain = entry["toolchain"]
        bundle = chain["bundleId"] or "bundle not recorded"
        count = len(chain["tools"] or {})
        return f"{bundle}; {count} tool version(s)" + (f"; {chain['pdk']}" if chain["pdk"] else "")

    lines = ["| Test case | Result | Class | App build | Platform | Toolchain | Date "
             "| Evidence (SHA-256) |",
             "| --- | --- | --- | --- | --- | --- | --- | --- |"]
    for entry in ledger["entries"]:
        checks = entry["checks"]
        result = entry["result"] + (f" ({checks['passed']}/{checks['total']})" if checks else "")
        lines.append("| " + " | ".join([
            f"`{entry['testCase']}`", result, entry["evidenceClass"] or "unknown", build(entry),
            where(entry), tools(entry), entry["date"] or "not recorded",
            f"`{entry['source']['file']}` {entry['source']['sha256'][:12]}",
        ]) + " |")
    if not ledger["entries"]:
        lines.append("| (none) | | | | | | | |")
    summary = ledger["summary"]
    classes = ", ".join(f"{name} {summary['byClass'][name]}" for name in (*CLASS_NAMES, "unknown"))
    lines += ["", f"Entries: {summary['entries']}. By class: {classes}.", ""]
    lines += [f"* {item}" for item in summary["limits"]]
    return "\n".join(lines) + "\n"


# --------------------------------------------------------- stamping (for verification scripts)


def describe_build(root: Path = ROOT, *,
                   run: Callable[..., Any] = subprocess.run) -> dict[str, Any]:
    """{version, revision, dirty} of the checkout, for a verification script to stamp into its
    evidence. A fact git cannot give is None: never a guess."""
    version = None
    try:
        text = (Path(root) / VERSION_FILE).read_text(encoding="utf-8")
        match = re.search(r'__version__\s*=\s*"([^"]+)"', text)
        version = match.group(1) if match else None
    except OSError:
        pass

    def git(*args: str) -> str | None:
        try:
            result = run(["git", *args], cwd=str(root), capture_output=True, text=True,
                         timeout=10, check=False)
        except (OSError, subprocess.SubprocessError):
            return None
        return result.stdout.strip() if getattr(result, "returncode", 1) == 0 else None

    revision = git("rev-parse", "--short=7", "HEAD")
    status = git("status", "--porcelain")
    return {"version": version,
            "revision": revision if revision and REVISION.match(revision) else None,
            "dirty": None if status is None else bool(status)}


def describe_platform(*, platform_string: str | None = None,
                      edition_id: str | None = None) -> dict[str, Any]:
    """{os, build, edition, wsl} of this machine. WSL is not guessed from a Windows host."""
    text = platform_string if platform_string is not None else _platform.platform()
    found: dict[str, Any] = {"os": None, "build": None, "edition": None, "wsl": None}
    found.update(parse_platform_string(text))
    if found["os"] and found["os"].startswith("Windows"):
        if edition_id is None:
            try:
                edition_id = _platform.win32_edition()
            except (AttributeError, OSError):
                edition_id = None
        if edition_id:
            found["edition"] = EDITIONS.get(edition_id.lower(), edition_id)
    return found


def ledger_block(test_case: str, *, evidence_class: str = "S",
                 checklist_items: Iterable[str] = (), environment: Mapping[str, str] | None = None,
                 root: Path = ROOT, run: Callable[..., Any] = subprocess.run) -> dict[str, Any]:
    """The ``ledger`` block a verification script embeds in its evidence JSON. The ledger accepts
    class S as declared; H, C and I need the matching ``environment`` entry (runner, image,
    tester)."""
    block: dict[str, Any] = {
        "testCase": test_case, "evidenceClass": evidence_class,
        "checklistItems": sorted(set(checklist_items)),
        "appBuild": describe_build(root, run=run), "platform": describe_platform(),
    }
    if environment:
        block["environment"] = dict(environment)
    return block


# -------------------------------------------------------------------------------------- CLI


def parse_args(argv: Sequence[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog="evidence_ledger.py",
                                     description=(__doc__ or "").split("\n\n")[0])
    parser.add_argument("--root", default=str(ROOT), help="repository root (default: this one)")
    parser.add_argument("--output", help=f"ledger file (default {LEDGER_FILE} under --root)")
    parser.add_argument("--source", action="append", default=[],
                        help="an extra evidence file, repository-relative (repeatable)")
    parser.add_argument("--check", action="store_true",
                        help="compare with the ledger on disk; write nothing; exit 1 when stale")
    parser.add_argument("--stdout", action="store_true",
                        help="print the ledger instead of writing it")
    parser.add_argument("--summary", action="store_true",
                        help="print the review table (markdown) instead of writing the ledger")
    return parser.parse_args(argv)


def write_atomic(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)
        os.replace(temporary, path)
    except BaseException:
        Path(temporary).unlink(missing_ok=True)
        raise


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    root = Path(args.root).resolve()
    output = Path(args.output) if args.output else root / LEDGER_FILE
    ledger = build_ledger(root, args.source)
    errors = validate_ledger(ledger, root)
    if errors:
        print("The ledger would not be valid; nothing was written:")
        for line in errors:
            print(f"  {line}")
        return 2
    text = render_json(ledger)
    if args.summary:
        sys.stdout.write(render_summary(ledger))
        return 2 if ledger["problems"] else 0
    if args.stdout:
        sys.stdout.write(text)
        return 2 if ledger["problems"] else 0
    if args.check:
        try:
            current = output.read_bytes().decode("utf-8-sig").replace("\r\n", "\n")
        except OSError:
            print(f"{LEDGER_FILE}: missing; run scripts/evidence_ledger.py to write it")
            return 1
        if current != text:
            print(f"{LEDGER_FILE}: stale; the evidence files changed since it was written. "
                  "Run scripts/evidence_ledger.py to rewrite it.")
            return 1
        if ledger["problems"]:
            print(f"{LEDGER_FILE}: current, but {len(ledger['problems'])} evidence file(s) "
                  "have problems")
            return 2
        print(f"{LEDGER_FILE}: current ({ledger['summary']['entries']} entries)")
        return 0
    write_atomic(output, text)
    for item in ledger["problems"]:
        print(f"problem: {item['file']} {item['message']}")
    summary = ledger["summary"]
    print(f"wrote {LEDGER_FILE}: {summary['entries']} entries, {len(ledger['sources'])} sources, "
          f"{len(ledger['problems'])} problems")
    return 2 if ledger["problems"] else 0


if __name__ == "__main__":
    sys.exit(main())
