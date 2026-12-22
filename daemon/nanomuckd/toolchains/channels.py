"""Channels, trust and compatibility of toolchain bundles (TC-3, TC-4, the verdict half of TC-5).

* **Channels**: LTS (tested bundles a maintainer signed), Preview (newer tools under test, signed)
  and Custom (the user's own combination, never verified). A bundle's channel is the one its
  manifest declares; what it may become depends on its signature (``admit``).
* **The feed** is where manifests come from: a directory with ``<name>.json`` and, beside it, the
  detached signature ``<name>.json.sig``. The update server of the TC-8 tests is such a directory;
  so are the manifests shipped with the app.
* **Trust rules** (``admit``): a bundle the daemon can install is ``candidate`` or ``released``; a
  valid signature from a key trusted for its channel admits it into LTS or Preview; **an unsigned
  manifest is never admitted into LTS**, and an unsigned Preview or Custom one only through the
  explicit Custom opt-in, where it stays labelled unverified; a signature that does not verify, or
  that was made by a key this app does not trust, is refused everywhere.
* **Tested** means both: the manifest links verification evidence *and* its signature is valid.
* **Compatibility** (``compatibility_checks``): the host platform, the runtime's platform, base
  system and layout generation, and the app and daemon version ranges the manifest asks for. The
  manifest schema is closed and has no range field, so a range is a line of the manifest's own
  ``compatibility`` list that begins ``requires:`` (``requires: daemon >=0.4.0a5,<0.5``); every
  other line is a plain-language note. A range this app cannot read blocks (fail closed); a version
  the window did not report is *not checked*, said so, never assumed fine.
* **Custom combinations** (``custom_verdict``): bring-your-own versions per tool where an adapter
  supports it. The verdict is *verified combination* only when a tested bundle lists exactly that
  set of tool versions, otherwise *custom combination, unverified*. An OpenROAD override inside a
  managed LibreLane bundle is custom until a manifest says otherwise.
"""

from __future__ import annotations

import json
import re
import threading
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, Protocol

from nanomuckd.toolchains.manifest import (
    MAX_MANIFEST_BYTES,
    InvalidManifest,
    Manifest,
    ManifestSet,
    Problem,
    load_manifests,
    sha256_json,
    validate_manifest,
)
from nanomuckd.toolchains.signing import (
    SIGNATURE_SUFFIX,
    SignatureVerdict,
    SignatureVerifier,
    TrustedKeys,
    ed25519_verify,
    verify_manifest,
)

CHANNELS: dict[str, dict[str, str]] = {
    "lts": {"label": "LTS", "meaning": "A tested set of tools that the maintainers signed. Only "
            "critical fixes change it."},
    "preview": {"label": "Preview", "meaning": "Newer tools that are still being tested. They "
                "may change before they are promoted."},
    "custom": {"label": "Custom", "meaning": "Your own combination of tools. It is recorded, and "
               "always labelled unverified."},
}
INSTALLABLE_STATUSES = ("candidate", "released")
EVIDENCE_RANK = ("I", "C", "H", "S")  # strongest first
# A bundle id names files (the accepted manifest, the runtime's record of the bundle). On Windows
# ``nul.json`` is the NUL device, whatever the extension, so those ids are never installed.
_WINDOWS_DEVICE = re.compile(r"^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$")

# ---------------------------------------------------------------------------------------
# The feed
# ---------------------------------------------------------------------------------------


@dataclass(frozen=True)
class FeedEntry:
    """One manifest file of a feed with its detached signature (None: there is none)."""

    file: str
    manifest_bytes: bytes
    signature_bytes: bytes | None
    origin: str


class BundleFeed(Protocol):
    def entries(self) -> list[FeedEntry]: ...


class DirectoryFeed:
    """The manifests of a directory: ``<name>.json`` and the optional ``<name>.json.sig`` beside
    it. Re-read on every call, so a feed that changes between two calls is seen as it is."""

    def __init__(self, *directories: Path) -> None:
        self.directories = [Path(item) for item in directories]

    def entries(self) -> list[FeedEntry]:
        found: list[FeedEntry] = []
        for directory in self.directories:
            for path in sorted(directory.glob("*.json")):
                try:
                    raw = path.read_bytes()[:MAX_MANIFEST_BYTES + 1]
                except OSError:
                    continue
                try:
                    signature: bytes | None = path.with_name(path.name + SIGNATURE_SUFFIX
                                                             ).read_bytes()
                except OSError:
                    signature = None
                found.append(FeedEntry(path.name, raw, signature, f"{directory.name}/{path.name}"))
        return found


def parse_manifest(raw: bytes, file: str) -> tuple[Manifest | None, list[Problem], str | None]:
    """(manifest, problems, bundle id) of manifest bytes. A manifest with any problem is None."""
    if len(raw) > MAX_MANIFEST_BYTES:
        return None, [Problem("", "larger than 1 MiB", "too-large")], None
    try:
        data = json.loads(raw.decode("utf-8-sig"))
    except (UnicodeError, ValueError) as error:
        return None, [Problem("", f"not valid JSON: {error}", "json")], None
    bundle_id = data.get("id") if isinstance(data, dict) and isinstance(data.get("id"), str) \
        else None
    problems = validate_manifest(data)
    if problems:
        return None, problems, bundle_id
    return Manifest(data=data, sha256=sha256_json(data), file=file), [], bundle_id


# ---------------------------------------------------------------------------------------
# Trust: what a signature admits
# ---------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Admission:
    """Whether a bundle may be installed, and as what. ``trust`` is ``tested`` (signed, with
    evidence), ``signed`` (signed, no evidence), ``unverified`` (admitted only through the Custom
    opt-in) or ``refused``. ``needs_opt_in`` says the bundle would be admitted as Custom with the
    explicit opt-in."""

    allowed: bool
    code: str
    message: str
    trust: str
    unverified: bool = False
    needs_opt_in: bool = False
    channel: str = "lts"  # the channel it would be installed into

    def as_dict(self) -> dict[str, Any]:
        return {"allowed": self.allowed, "code": self.code, "message": self.message,
                "trust": self.trust, "unverified": self.unverified,
                "needsOptIn": self.needs_opt_in, "channel": self.channel}


def admit(manifest: Manifest, verdict: SignatureVerdict, *, allow_unverified: bool) -> Admission:
    """The trust rules, in one place (see the module docstring)."""
    channel = manifest.channel
    if _WINDOWS_DEVICE.match(manifest.id):
        return Admission(False, "unsafe-bundle-id", f"The bundle id {manifest.id} is a reserved "
                         "device name on Windows and cannot name files there, so the bundle is "
                         "refused.", "refused", channel=channel)
    if manifest.status not in INSTALLABLE_STATUSES:
        return Admission(False, "bundle-status", f"Bundle {manifest.id} is {manifest.status}: only "
                         "candidate and released bundles can be installed.", "refused",
                         channel=channel)
    if verdict.valid:
        trust = "tested" if manifest.has_evidence() else "signed"
        return Admission(True, "ok", verdict.message, trust, channel=channel)
    if verdict.state == "missing":
        if channel == "lts":
            return Admission(False, "unsigned", "An unsigned bundle is never accepted into the LTS "
                             "channel: it has no signature from a key this app trusts.", "refused",
                             channel=channel)
        if allow_unverified:
            return Admission(True, "unverified", "Installed as a Custom bundle because you chose "
                             "to: it is unsigned, so nothing vouches for it.", "unverified",
                             unverified=True, channel="custom")
        label = CHANNELS[channel]["label"]
        return Admission(False, "unsigned", f"This {label} bundle is unsigned. It can only be "
                         "installed as a Custom bundle, which you must choose explicitly; it "
                         "stays labelled unverified.", "refused", needs_opt_in=True,
                         channel=channel)
    code = "bad-signature" if verdict.state == "invalid" else "untrusted-signature"
    return Admission(False, code, f"{verdict.message} The bundle is refused.", "refused",
                     channel=channel)


@dataclass
class Inspected:
    """A feed entry read, validated and judged."""

    entry: FeedEntry
    manifest: Manifest | None
    problems: list[Problem]
    bundle_id: str | None
    verdict: SignatureVerdict
    admission: Admission | None


def inspect_entry(entry: FeedEntry, keys: TrustedKeys, *, now: datetime | None = None,
                  allow_unverified: bool = False,
                  verifier: SignatureVerifier = ed25519_verify) -> Inspected:
    manifest, problems, bundle_id = parse_manifest(entry.manifest_bytes, entry.file)
    if manifest is None:
        verdict = SignatureVerdict("invalid", "invalid-manifest", "The manifest is not valid, so "
                                   "its signature cannot be judged.")
        return Inspected(entry, None, problems, bundle_id, verdict, None)
    verdict = verify_manifest(manifest.data, entry.signature_bytes, keys, now=now,
                              verifier=verifier)
    return Inspected(entry, manifest, [], manifest.id, verdict,
                     admit(manifest, verdict, allow_unverified=allow_unverified))


def inspect_feed(feed: BundleFeed, keys: TrustedKeys, *, now: datetime | None = None,
                 verifier: SignatureVerifier = ed25519_verify) -> list[Inspected]:
    """Every entry of the feed judged. A bundle id claimed by two files is refused for both (an
    ambiguous bundle must not be resolved by file order)."""
    items = [inspect_entry(entry, keys, now=now, verifier=verifier) for entry in feed.entries()]
    counts: dict[str, int] = {}
    for item in items:
        if item.bundle_id:
            counts[item.bundle_id] = counts.get(item.bundle_id, 0) + 1
    for item in items:
        if item.bundle_id and counts[item.bundle_id] > 1 and item.manifest is not None:
            item.problems = [Problem("/id", f"bundle id '{item.bundle_id}' is claimed by more "
                                     "than one file; an ambiguous bundle is not used",
                                     "duplicate-bundle-id")]
            item.manifest = None
            item.admission = None
    return items


def evidence_classes(manifest: Manifest) -> list[str]:
    present = {item["class"] for item in manifest.data["evidence"]}
    return [item for item in EVIDENCE_RANK if item in present]


def is_tested(manifest: Manifest, verdict: SignatureVerdict) -> bool:
    """Tested: the manifest links verification evidence and its signature is valid."""
    return manifest.has_evidence() and verdict.valid


# ---------------------------------------------------------------------------------------
# Versions and the ranges a manifest asks for
# ---------------------------------------------------------------------------------------

_VERSION = re.compile(r"^v?(\d+(?:\.\d+)*)(?:[-.]?(dev|a|alpha|b|beta|c|rc)\.?(\d+)?)?(?:[-+].*)?$",
                      re.IGNORECASE)
_PRE_RANK = {"dev": 0, "a": 1, "alpha": 1, "b": 2, "beta": 2, "c": 3, "rc": 3}
_SPEC = re.compile(r"^(>=|<=|==|>|<)\s*(\S+)$")
_REQUIRES = re.compile(r"^requires:\s*(\S+)\s+(.+?)\s*$", re.IGNORECASE)
REQUIREMENT_SUBJECTS = ("app", "daemon")
VersionKey = tuple[tuple[int, ...], int, int]


def parse_version(text: str | None) -> VersionKey | None:
    """A sortable key for ``0.4.0a5``, ``0.4.0-alpha.5``, ``1.2`` or ``2.0.0-rc.1``; None when the
    text is not a version. A pre-release sorts before its final release."""
    if not text:
        return None
    match = _VERSION.match(text.strip())
    if not match:
        return None
    release = tuple(int(part) for part in match.group(1).split("."))
    release = release + (0,) * (4 - len(release)) if len(release) < 4 else release
    while len(release) > 4 and release[-1] == 0:
        release = release[:-1]
    if match.group(2):
        return release, _PRE_RANK[match.group(2).lower()], int(match.group(3) or 0)
    return release, 4, 0


@dataclass(frozen=True)
class Requirement:
    subject: str
    specs: tuple[tuple[str, str], ...]  # (operator, version text)
    text: str


def parse_requirements(manifest: Manifest) -> tuple[list[Requirement], list[str]]:
    """The ``requires:`` lines of the manifest's compatibility notes, and the lines that begin
    ``requires:`` but cannot be read (they block: a range nobody can read protects nobody)."""
    found: list[Requirement] = []
    unreadable: list[str] = []
    for line in manifest.data["compatibility"]:
        if not line.lower().startswith("requires:"):
            continue
        match = _REQUIRES.match(line)
        if not match or match.group(1).lower() not in REQUIREMENT_SUBJECTS:
            unreadable.append(line)
            continue
        specs: list[tuple[str, str]] = []
        for part in re.split(r"[,\s]+(?=[<>=])|,\s*", match.group(2)):
            spec = _SPEC.match(part.strip())
            if not spec or parse_version(spec.group(2)) is None:
                specs = []
                break
            specs.append((spec.group(1), spec.group(2)))
        if not specs:
            unreadable.append(line)
            continue
        found.append(Requirement(match.group(1).lower(), tuple(specs), line))
    return found, unreadable


def satisfies(version: str, requirement: Requirement) -> bool | None:
    """Whether ``version`` meets every clause (None: ``version`` is not a version)."""
    have = parse_version(version)
    if have is None:
        return None
    for operator, wanted_text in requirement.specs:
        wanted = parse_version(wanted_text)
        assert wanted is not None
        ok = {">=": have >= wanted, "<=": have <= wanted, "==": have == wanted,
              ">": have > wanted, "<": have < wanted}[operator]
        if not ok:
            return False
    return True


# ---------------------------------------------------------------------------------------
# Compatibility of a bundle with this machine
# ---------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Check:
    """One compatibility fact. ``state`` is ``ok``, ``blocked`` (the bundle cannot be used here) or
    ``unknown`` (not checked: the fact is not known, and that is said, not assumed fine)."""

    id: str
    state: str
    message: str

    def as_dict(self) -> dict[str, str]:
        return {"id": self.id, "state": self.state, "message": self.message}


@dataclass(frozen=True)
class HostFacts:
    """What the machine and the running app can say about themselves (None: not known)."""

    host_platform: str | None = None  # windows-x64 | linux-x64
    runtime_platform: str | None = None  # wsl2 | linux
    base: str | None = None
    generation: int | None = None
    supported_generation: int = 1  # the one runtime layout this daemon knows how to run
    daemon_version: str | None = None
    app_version: str | None = None


def compatibility_checks(manifest: Manifest, facts: HostFacts) -> list[Check]:
    runtime = manifest.runtime
    checks: list[Check] = []

    def add(check_id: str, state: str, message: str) -> None:
        checks.append(Check(check_id, state, message))

    platforms = manifest.data["platforms"]
    if facts.host_platform is None:
        add("host-platform", "unknown", "The host platform is not known, so it was not checked.")
    elif facts.host_platform in platforms:
        add("host-platform", "ok", f"Verified on {', '.join(platforms)}; this machine is "
            f"{facts.host_platform}.")
    else:
        add("host-platform", "blocked", f"This bundle was verified on {', '.join(platforms)} only; "
            f"this machine is {facts.host_platform}.")
    if facts.runtime_platform is None:
        add("runtime-platform", "unknown", "The runtime's platform could not be read, so it was "
            "not checked.")
    elif facts.runtime_platform == runtime["platform"]:
        add("runtime-platform", "ok", f"Runtime platform {runtime['platform']}.")
    else:
        add("runtime-platform", "blocked", f"This bundle is for a {runtime['platform']} runtime; "
            f"this machine has {facts.runtime_platform}.")
    if facts.base is None:
        add("base", "unknown", "The runtime's base system could not be read, so it was not "
            "checked.")
    elif facts.base == runtime["base"]:
        add("base", "ok", f"Base system {runtime['base']}.")
    else:
        add("base", "blocked", f"This bundle needs the base system {runtime['base']}; the runtime "
            f"has {facts.base}.")
    if runtime["generation"] != facts.supported_generation:
        add("generation", "blocked", f"This bundle needs runtime layout generation "
            f"{runtime['generation']}; this app can run generation {facts.supported_generation}.")
    elif facts.generation is None:
        add("generation", "unknown", "The runtime's layout generation could not be read, so it "
            "was not checked.")
    elif facts.generation != runtime["generation"]:
        add("generation", "blocked", f"This bundle needs runtime layout generation "
            f"{runtime['generation']}; the runtime is generation {facts.generation}.")
    else:
        add("generation", "ok", f"Runtime layout generation {facts.generation}.")
    requirements, unreadable = parse_requirements(manifest)
    for line in unreadable:
        add("requirement", "blocked", f"The manifest asks for a version range this app cannot "
            f"read ({line!r}), so the bundle is not used.")
    for subject, have in (("daemon", facts.daemon_version), ("app", facts.app_version)):
        asked = [item for item in requirements if item.subject == subject]
        if not asked:
            continue
        if have is None:
            add(f"{subject}-version", "unknown", f"The bundle asks for a {subject} version "
                f"({'; '.join(item.text for item in asked)}); the {subject} version was not "
                "reported, so it was not checked.")
            continue
        for item in asked:
            verdict = satisfies(have, item)
            if verdict is None:
                add(f"{subject}-version", "unknown", f"The {subject} version {have!r} is not a "
                    "version that can be compared.")
            elif verdict:
                add(f"{subject}-version", "ok", f"The {subject} {have} meets {item.text!r}.")
            else:
                add(f"{subject}-version", "blocked", f"This bundle needs the {subject} "
                    f"{' '.join(op + ver for op, ver in item.specs)}; this is {have}.")
    return checks


def overall_compatibility(checks: list[Check]) -> str:
    """``incompatible`` (a blocked check), ``unchecked`` (some fact unknown) or ``compatible``."""
    if any(item.state == "blocked" for item in checks):
        return "incompatible"
    if any(item.state == "unknown" for item in checks):
        return "unchecked"
    return "compatible"


# ---------------------------------------------------------------------------------------
# Custom combinations
# ---------------------------------------------------------------------------------------


def adapter_support() -> dict[str, list[str]]:
    """Which tools an adapter can run in another version: ``own-executable`` (a binding to the
    user's own program, always unverified: Design Suite) and ``apt-version`` (an explicit
    repository version: Version install). Read from those modules, so there is one list."""
    from nanomuckd.design_suite import TOOL_IDS
    from nanomuckd.version_install import PACKAGES

    support: dict[str, list[str]] = {}
    for tool in sorted(TOOL_IDS):
        support.setdefault(tool, []).append("own-executable")
    for tool in sorted(PACKAGES):
        support.setdefault(tool, []).append("apt-version")
    return support


@dataclass
class CustomVerdict:
    """What a combination of a bundle's tools and the user's own versions amounts to."""

    verdict: str  # bundle | verified-combination | custom-combination | refused
    verified: bool
    label: str
    base: str | None
    overrides: dict[str, str]
    matched_bundle: str | None
    tools: list[dict[str, Any]] = field(default_factory=list)
    reasons: list[str] = field(default_factory=list)
    refusals: list[str] = field(default_factory=list)
    evidence: list[str] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        return {"verdict": self.verdict, "verified": self.verified, "label": self.label,
                "base": self.base, "overrides": dict(self.overrides),
                "matchedBundle": self.matched_bundle, "tools": self.tools,
                "reasons": self.reasons, "refusals": self.refusals, "evidence": self.evidence}


def custom_verdict(base: Manifest | None, overrides: dict[str, str], known: list[Manifest], *,
                   tested: Callable[[Manifest], bool], support: dict[str, list[str]] | None = None
                   ) -> CustomVerdict:
    """The verdict on ``base`` with ``overrides`` ({tool id: version}) applied.

    *Verified combination* only when a tested bundle lists exactly this set of tool versions;
    exact text equality, so a near version never counts. Everything else is *custom combination
    (unverified)*, with the reasons. A tool no adapter can run in another version is refused."""
    adapters = adapter_support() if support is None else support
    if base is None:
        return CustomVerdict("refused", False, "Refused", None, dict(overrides), None,
                             refusals=["Choose a bundle to start from: a custom combination is "
                                       "described as differences from one."])
    versions = {tool["id"]: tool["version"] for tool in base.data["tools"] if not tool["external"]}
    result = CustomVerdict("bundle", False, "", base.id, dict(overrides), None)
    for tool_id, version in sorted(overrides.items()):
        if tool_id not in versions:
            result.refusals.append(f"Bundle {base.id} has no tool {tool_id} to replace.")
        elif not adapters.get(tool_id):
            result.refusals.append(f"No adapter can run {tool_id} in another version here, so "
                                   f"{tool_id} {version} cannot be used.")
        elif not isinstance(version, str) or not version.strip() or len(version) > 120:
            result.refusals.append(f"{tool_id}: the version must be a short text.")
    if result.refusals:
        result.verdict, result.label = "refused", "Refused"
        return result
    combined = {**versions, **{key: value.strip() for key, value in overrides.items()}}
    changed = {key: value for key, value in combined.items() if versions.get(key) != value}
    result.tools = [{"id": tool_id, "version": version,
                     "source": "override" if tool_id in changed else "bundle",
                     "bundleVersion": versions[tool_id],
                     "adapters": adapters.get(tool_id, [])}
                    for tool_id, version in sorted(combined.items())]
    if not changed:
        result.label = "Bundle, no changes"
        result.verified = tested(base)
        result.matched_bundle = base.id if result.verified else None
        result.evidence = evidence_classes(base)
        if not result.verified:
            result.reasons.append(f"Bundle {base.id} is not tested (it is unsigned, or links no "
                                  "evidence), so nothing vouches for it.")
        return result
    for manifest in known:
        other = {tool["id"]: tool["version"] for tool in manifest.data["tools"]
                 if not tool["external"]}
        if other == combined and tested(manifest):
            result.verdict, result.verified, result.matched_bundle = (
                "verified-combination", True, manifest.id)
            result.label = "Verified combination"
            result.evidence = evidence_classes(manifest)
            result.reasons.append(f"Bundle {manifest.id} is tested with exactly these versions.")
            return result
    result.verdict, result.label = "custom-combination", "Custom combination (unverified)"
    for tool_id, version in sorted(changed.items()):
        result.reasons.append(f"{tool_id} {version} replaces {versions[tool_id]} of bundle "
                              f"{base.id}; no tested bundle lists this combination.")
    if "openroad" in changed and "librelane" in versions:
        result.reasons.append("An OpenROAD override inside a managed LibreLane bundle is always a "
                              "custom combination until a manifest says it is verified: LibreLane "
                              "drives OpenROAD through its own flow, and no verification run "
                              "covers this pair.")
    if any("own-executable" in adapters.get(tool_id, []) and "apt-version" not in
           adapters.get(tool_id, []) for tool_id in changed):
        result.reasons.append("A tool bound to your own executable is never verified.")
    return result


# ---------------------------------------------------------------------------------------
# The manifests the resolver knows: shipped ones plus the bundles this daemon accepted
# ---------------------------------------------------------------------------------------


class UnionManifestSource:
    """A ``ManifestSource`` over several directories where the *same* bundle in two of them is one
    bundle. The shipped manifests and the copy the daemon keeps of an installed bundle are the same
    file twice; ``load_manifests`` would call that ambiguous and use neither. Here a repeat with an
    identical manifest collapses, and one that differs is still ambiguous and used by nobody."""

    def __init__(self, *directories: Path) -> None:
        self._directories = [Path(item) for item in directories]
        self._lock = threading.Lock()
        self._signature: tuple | None = None
        self._set = ManifestSet()

    def current(self) -> ManifestSet:
        signature = []
        for directory in self._directories:
            for path in sorted(directory.glob("*.json")):
                try:
                    stat = path.stat()
                except OSError:
                    continue
                signature.append((str(path), stat.st_mtime_ns, stat.st_size))
        key = tuple(signature)
        with self._lock:
            if key != self._signature:
                self._set = self._load()
                self._signature = key
            return self._set

    def _load(self) -> ManifestSet:
        existing = [directory for directory in self._directories if directory.is_dir()]
        result = ManifestSet(directories=list(existing))
        found: dict[str, list[Manifest]] = {}
        for directory in existing:
            loaded = load_manifests([directory])
            result.invalid.extend(loaded.invalid)
            for manifest in loaded.manifests.values():
                found.setdefault(manifest.id, []).append(manifest)
        for bundle_id, items in found.items():
            if len({item.sha256 for item in items}) == 1:
                result.manifests[bundle_id] = items[0]
                continue
            for item in items:
                result.invalid.append(InvalidManifest(
                    item.file, [Problem("/id", f"bundle id '{bundle_id}' is also used by a "
                                        "different manifest; an ambiguous bundle is not used",
                                        "duplicate-bundle-id")], bundle_id))
        return result
