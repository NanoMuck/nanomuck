"""What a staged install needs from the machine it installs onto (TC-4): the ``InstallBackend``.

The install engine (``staging.py``) never touches a runtime itself. It asks a backend to fetch the
pieces of a bundle into a staging folder, to say what is installed, to check a bundle's health and
to move the active pointer, and it verifies everything the backend hands back on its own.

* ``InstallBackend`` is the contract: ``fetch``, ``probe_installed``, ``health``, ``activate``,
  ``current`` and ``previous``. ``activate`` is one atomic pointer swap that also makes a staged
  bundle part of the store (an installed bundle is one that has been activated at least once);
  ``current`` and ``previous`` are the pointer's two ends.
* ``FakeBackend`` is the test double the TC-8 tests drive. It keeps a small on-disk runtime (so a
  "restart" can open the same one), copies artifacts from a local *update server* directory, and
  injects every fault the scenarios need. **It installs nothing on a real machine and must never be
  wired into the app.**
* ``WslRuntimeBackend`` is the real backend of this release, and **it only reads**: ``current``,
  ``probe_installed`` and ``health`` go through the same detection the toolchain API uses, and
  ``fetch`` and ``activate`` raise ``NotAvailable``. Adding another bundle to the managed runtime
  needs clean-machine verification (checklist TC-4, class C); until that exists this app can say
  which toolchain is installed and cannot change it.

Nothing in this module writes to the managed WSL runtime.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath
from typing import Any, Protocol
from urllib.parse import urlsplit

from nanomuckd.toolchains.installed import InstalledTool, InstalledToolchain
from nanomuckd.toolchains.journal import atomic_write_text, json_text
from nanomuckd.toolchains.manifest import Manifest, ManifestSet
from nanomuckd.toolchains.resolve import label, show

# Checklist TC-4, class C (shown to the person, so it names no checklist item).
NOT_AVAILABLE = ("adding another bundle to the managed runtime needs clean-machine verification, "
                 "which has not been done yet")


class NotAvailable(RuntimeError):
    """The backend cannot do this on this machine (yet); the message says exactly why."""


class InstallCancelled(Exception):  # noqa: N818 - a signal, raised from Progress.report
    """The user cancelled the install; raised by ``Progress.report`` inside a fetch."""


class FetchFailed(OSError):
    """A piece of the bundle could not be fetched (the server lacks it, the transfer broke)."""


# ---------------------------------------------------------------------------------------
# What is fetched, and what comes back
# ---------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Component:
    """One thing a bundle is made of: a tool or a PDK, with the immutable pin the manifest gives
    it. ``digest`` is the SHA-256 of a downloaded artifact; ``revision`` is a commit or a flake
    narHash (a source the backend resolves, not a file the engine can hash)."""

    id: str
    kind: str
    name: str
    version: str
    source_kind: str
    url: str
    digest: str | None
    revision: str | None

    @property
    def label(self) -> str:
        """``Yosys 0.62``, ``OpenROAD dcf36133a369``, ``PDK sky130A open_pdks 8afc8346a57f``."""
        if self.kind == "pdk":
            return f"PDK {self.name} {self.version}"
        return f"{label(self.name)} {show(self.version)}"

    def expectation(self) -> tuple[str, str] | None:
        """What the verification compares: ``("digest", sha256)`` or ``("revision", pin)``."""
        if self.digest:
            return "digest", self.digest
        if self.revision:
            return "revision", self.revision
        return None


def components_of(manifest: Manifest) -> tuple[Component, ...]:
    """Every pinned piece of a bundle, tools first (a tool the user provides is not part of it)."""
    found: list[Component] = []
    for tool in manifest.data["tools"]:
        if tool["external"]:
            continue
        source = tool["source"]
        found.append(Component(f"tool:{tool['id']}", "tool", tool["id"], tool["version"],
                               source["kind"], source["url"], source.get("digest"),
                               source.get("revision")))
    for pdk in manifest.data["pdks"]:
        source = pdk["source"]
        found.append(Component(f"pdk:{pdk['name']}", "pdk", pdk["name"], pdk["version"],
                               source["kind"], source["url"], source.get("digest"),
                               source.get("revision")))
    return tuple(found)


@dataclass(frozen=True)
class BundleSpec:
    """A bundle as the backend sees it: the verified manifest and the pieces to fetch."""

    manifest: Manifest
    components: tuple[Component, ...]

    @classmethod
    def of(cls, manifest: Manifest) -> BundleSpec:
        return cls(manifest, components_of(manifest))


@dataclass(frozen=True)
class FetchedArtifact:
    """What a backend reports it fetched. ``sha256`` is what the backend computed while fetching;
    the engine hashes the staged file again and never trusts it. A component pinned by a revision
    has no file (``path`` None): the backend reports the revision it resolved."""

    component: str
    name: str
    path: str | None  # relative to the staging folder, forward slashes
    size: int = 0
    sha256: str | None = None
    revision: str | None = None


class Progress(Protocol):
    """Handed to ``fetch``: report each chunk, and stop when told to."""

    @property
    def cancelled(self) -> bool: ...

    async def report(self, item: str, done: int, total: int | None) -> None:
        """Say how far ``item`` has come. Raises ``InstallCancelled`` once the user cancelled."""


@dataclass(frozen=True)
class HealthCheck:
    id: str
    ok: bool | None  # None: could not be checked (never counts as ok)
    message: str

    def as_dict(self) -> dict[str, Any]:
        return {"id": self.id, "ok": self.ok, "message": self.message}


@dataclass
class HealthReport:
    """The backend's verdict on a bundle. ``tools`` is the version each tool of the bundle reports
    about itself (None: it did not answer); the engine compares it with the manifest."""

    ok: bool
    checks: list[HealthCheck] = field(default_factory=list)
    tools: dict[str, str | None] = field(default_factory=dict)

    def as_dict(self) -> dict[str, Any]:
        return {"ok": self.ok, "checks": [item.as_dict() for item in self.checks],
                "tools": dict(self.tools)}


@dataclass
class InstalledBundle:
    """A bundle that is part of the runtime's store, with the toolchain view of it that run
    resolution compares a project's lock with."""

    bundle_id: str
    manifest_sha256: str | None
    toolchain: InstalledToolchain
    installed_at: str | None = None
    source: str = "backend"  # backend: installed through this app; detected: recognised in place


@dataclass
class RuntimeProbe:
    """What a backend can say about the machine without changing it."""

    available: bool
    reason: str | None = None
    platform: str | None = None
    base: str | None = None
    generation: int | None = None
    bundles: list[InstalledBundle] = field(default_factory=list)
    detected: InstalledToolchain | None = None


class InstallBackend(Protocol):
    """The engine's view of a machine. Every method is read-only except ``fetch`` (writes only
    into the staging folder it is given) and ``activate`` (one atomic pointer swap)."""

    id: str
    #: True when several bundles can sit side by side and a project runs on its pinned one.
    multi_bundle: bool
    #: Why this backend cannot install a bundle here (None: it can).
    install_blocked: str | None

    async def fetch(self, bundle: BundleSpec, staging_dir: Path,
                    progress: Progress) -> list[FetchedArtifact]: ...

    async def probe_installed(self) -> RuntimeProbe: ...

    async def health(self, bundle: BundleSpec) -> HealthReport: ...

    async def activate(self, bundle: BundleSpec) -> None: ...

    async def current(self) -> str | None: ...

    async def previous(self) -> str | None: ...


def toolchain_from_manifest(manifest: dict[str, Any], *, platform: str | None, base: str | None,
                            generation: int | None, moment: str = "") -> InstalledToolchain:
    """The toolchain a runtime would report if exactly this bundle were installed (the fake's
    view, and the shape of what ``detect_installed`` returns)."""
    tools = {
        tool["id"]: InstalledTool(tool["version"], tool["reportedRevision"],
                                  raw=f"{tool['id']} {tool['version']}")
        for tool in manifest["tools"] if not tool["external"]}
    pdks = {pdk["name"]: [pdk["revision"]] for pdk in manifest["pdks"]}
    return InstalledToolchain(True, None, platform, base, generation, tools, pdks, moment)


def sha256_stream(path: Path) -> str:
    """SHA-256 of a file, read in 1 MiB pieces."""
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        while True:
            block = handle.read(1024 * 1024)
            if not block:
                return digest.hexdigest()
            digest.update(block)


# ---------------------------------------------------------------------------------------
# The test double
# ---------------------------------------------------------------------------------------


class SimulatedCrash(BaseException):  # noqa: N818 - the process "dies": not an Exception
    """Raised by ``FakeBackend`` where a process kill would stop the install. It derives from
    ``BaseException`` so that no ordinary handler (and no cleanup) swallows it: the journal and the
    staging folder stay exactly as a kill leaves them."""


class FakeBackend:
    """A small on-disk runtime for the TC-8 tests, and an update server to fetch from.

    ``root`` holds the runtime (``installed/<id>.json`` and ``pointer.json``); ``server_dir`` is the
    update server: ``artifacts/<bundle id>/<file>`` for every component pinned by a digest (found by
    the file name of its ``source.url``) and ``artifacts/<bundle id>/revisions.json`` for the
    revision each other component resolves to. Opening the same two folders again is a restart.

    Fault injection (attributes the tests set): ``health_failures``, ``post_activation_failures``,
    ``tool_reports``, ``activate_failures``, ``crash_after_artifacts``, ``crash_after_bytes`` (bytes
    of one fetch), ``crash_in_health``, ``crash_after_swap`` and ``fetch_gate`` (see
    ``hold_next_fetch``). ``calls``, ``fetched`` and ``skipped`` record what happened.
    """

    id = "fake"
    multi_bundle = True
    install_blocked: str | None = None

    def __init__(self, root: Path, server_dir: Path, *, base: str = "Ubuntu-24.04",
                 generation: int = 1, platform: str = "wsl2", chunk_size: int = 64 * 1024) -> None:
        self.root = root
        self.server_dir = server_dir
        self.base, self.generation, self.platform = base, generation, platform
        self.chunk_size = chunk_size
        self.health_failures: dict[str, str] = {}
        self.post_activation_failures: dict[str, str] = {}
        self.tool_reports: dict[str, dict[str, str | None]] = {}
        self.activate_failures: dict[str, str] = {}
        self.crash_after_artifacts: int | None = None
        self.crash_after_bytes: int | None = None
        self.crash_after_swap = False
        self.crash_in_health: set[str] = set()
        #: awaited at the start of every health check with (bundle id, is it the active one):
        #: a test uses it to do something at the moment the engine is checking a bundle
        self.health_hook: Callable[[str, bool], Awaitable[None]] | None = None
        self.fetch_gate: asyncio.Event | None = None
        self.fetch_started = asyncio.Event()
        self.fetch_parked = asyncio.Event()
        self.calls: list[tuple[str, str]] = []
        self.fetched: list[tuple[str, str, int]] = []
        self.skipped: list[tuple[str, str]] = []
        self._bytes = 0

    # --- the on-disk runtime -------------------------------------------------------------

    @property
    def _pointer(self) -> Path:
        return self.root / "pointer.json"

    def _read_pointer(self) -> dict[str, str | None]:
        try:
            data = json.loads(self._pointer.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {"current": None, "previous": None}
        return {"current": data.get("current"), "previous": data.get("previous")}

    def installed_ids(self) -> list[str]:
        folder = self.root / "installed"
        return sorted(path.stem for path in folder.glob("*.json")) if folder.is_dir() else []

    def installed_manifest(self, bundle_id: str) -> dict[str, Any] | None:
        try:
            record = json.loads((self.root / "installed" / f"{bundle_id}.json")
                                .read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        return record.get("manifest")

    def toolchain_of(self, bundle_id: str) -> InstalledToolchain | None:
        manifest = self.installed_manifest(bundle_id)
        if manifest is None:
            return None
        return toolchain_from_manifest(manifest, platform=self.platform, base=self.base,
                                       generation=self.generation)

    def hold_next_fetch(self) -> asyncio.Event:
        """Make the next fetch park after its first chunk, until the returned event is set. A test
        waits for ``fetch_parked`` to know the transfer is under way (the events of an earlier
        fetch are not left set)."""
        self.fetch_gate = asyncio.Event()
        self.fetch_started = asyncio.Event()
        self.fetch_parked = asyncio.Event()
        return self.fetch_gate

    # --- the protocol --------------------------------------------------------------------

    async def current(self) -> str | None:
        return self._read_pointer()["current"]

    async def previous(self) -> str | None:
        return self._read_pointer()["previous"]

    async def probe_installed(self) -> RuntimeProbe:
        bundles = []
        for bundle_id in self.installed_ids():
            try:
                record = json.loads((self.root / "installed" / f"{bundle_id}.json")
                                    .read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            toolchain = self.toolchain_of(bundle_id)
            if toolchain is not None:
                bundles.append(InstalledBundle(bundle_id, record.get("manifestSha256"), toolchain,
                                               record.get("installedAt"), "backend"))
        return RuntimeProbe(True, None, self.platform, self.base, self.generation, bundles, None)

    async def health(self, bundle: BundleSpec) -> HealthReport:
        bundle_id = bundle.manifest.id
        self.calls.append(("health", bundle_id))
        if bundle_id in self.crash_in_health:
            raise SimulatedCrash("the process died while the bundle was being checked")
        is_current = self._read_pointer()["current"] == bundle_id
        if self.health_hook is not None:
            await self.health_hook(bundle_id, is_current)
        checks: list[HealthCheck] = []
        ok = True
        if bundle_id in self.health_failures:
            ok = False
            checks.append(HealthCheck("backend", False, self.health_failures[bundle_id]))
        if bundle_id in self.post_activation_failures and is_current:
            ok = False
            checks.append(HealthCheck("after-activation", False,
                                      self.post_activation_failures[bundle_id]))
        if ok:
            checks.append(HealthCheck("backend", True, "The fake runtime reports no problem."))
        reported = self.tool_reports.get(bundle_id, {})
        tools = {tool["id"]: reported.get(tool["id"], tool["version"])
                 for tool in bundle.manifest.data["tools"] if not tool["external"]}
        return HealthReport(ok, checks, tools)

    async def activate(self, bundle: BundleSpec) -> None:
        bundle_id = bundle.manifest.id
        self.calls.append(("activate", bundle_id))
        if bundle_id in self.activate_failures:
            raise OSError(self.activate_failures[bundle_id])
        record_path = self.root / "installed" / f"{bundle_id}.json"
        if not record_path.is_file():
            atomic_write_text(record_path, json_text({
                "bundleId": bundle_id, "manifestSha256": bundle.manifest.sha256,
                "installedAt": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "manifest": bundle.manifest.data}))
        pointer = self._read_pointer()
        if pointer["current"] != bundle_id:
            pointer = {"current": bundle_id, "previous": pointer["current"]}
        atomic_write_text(self._pointer, json_text(pointer))  # the one atomic swap
        if self.crash_after_swap:
            raise SimulatedCrash("the process died right after the pointer moved")

    async def fetch(self, bundle: BundleSpec, staging_dir: Path,
                    progress: Progress) -> list[FetchedArtifact]:
        bundle_id = bundle.manifest.id
        self.calls.append(("fetch", bundle_id))
        self._bytes = 0  # ``crash_after_bytes`` counts the bytes of this fetch, not of the lifetime
        source = self.server_dir / "artifacts" / bundle_id
        try:
            revisions = json.loads((source / "revisions.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            revisions = {}
        artifacts: list[FetchedArtifact] = []
        finished = 0
        self.fetch_started.set()
        for component in bundle.components:
            if not component.digest:
                artifacts.append(FetchedArtifact(component.id, component.name, None, 0, None,
                                                 revisions.get(component.id)))
                continue
            name = PurePosixPath(urlsplit(component.url).path).name
            origin = source / name
            if not origin.is_file():
                raise FetchFailed(f"The update server has no file {name} for bundle {bundle_id}.")
            target = staging_dir / "artifacts" / name
            relative = f"artifacts/{name}"
            if target.is_file() and sha256_stream(target) == component.digest:
                self.skipped.append((bundle_id, name))  # a resumed install keeps what is whole
                artifacts.append(FetchedArtifact(component.id, name, relative,
                                                 target.stat().st_size, component.digest))
                continue
            size = origin.stat().st_size
            part = target.with_name(name + ".part")
            part.parent.mkdir(parents=True, exist_ok=True)
            digest = hashlib.sha256()
            copied = 0
            with open(origin, "rb") as source_file, open(part, "wb") as target_file:
                while True:
                    block = source_file.read(self.chunk_size)
                    if not block:
                        break
                    target_file.write(block)
                    digest.update(block)
                    copied += len(block)
                    self._bytes += len(block)
                    await progress.report(name, copied, size)
                    if self.fetch_gate is not None:
                        self.fetch_parked.set()  # a chunk is in, and the fetch waits here
                        await self.fetch_gate.wait()
                    if self.crash_after_bytes is not None and self._bytes >= self.crash_after_bytes:
                        raise SimulatedCrash(f"the process died while fetching {name}")
            os.replace(part, target)
            self.fetched.append((bundle_id, name, copied))
            artifacts.append(FetchedArtifact(component.id, name, relative, copied,
                                             digest.hexdigest()))
            finished += 1
            if self.crash_after_artifacts is not None and finished >= self.crash_after_artifacts:
                raise SimulatedCrash(f"the process died after fetching {name}")
        return artifacts


# ---------------------------------------------------------------------------------------
# The real backend of this release: read-only
# ---------------------------------------------------------------------------------------


class WslRuntimeBackend:
    """The managed WSL2 runtime as it is now. ``current``, ``probe_installed`` and ``health``
    answer from the daemon's existing detection (``detect`` returns the cached probe of the
    runtime's tools, PDKs and layout); ``fetch`` and ``activate`` raise ``NotAvailable``: this
    release does not change the managed runtime's toolchain, because doing it safely was never run
    on a clean machine (checklist TC-4, class C)."""

    id = "wsl2-readonly"
    multi_bundle = False
    install_blocked = NOT_AVAILABLE

    def __init__(self, detect: Callable[[], Awaitable[InstalledToolchain]],
                 manifests: Callable[[], ManifestSet]) -> None:
        self._detect = detect
        self._manifests = manifests

    async def _matched(self) -> tuple[InstalledToolchain, Manifest | None]:
        from nanomuckd.toolchains.resolve import default_bundle

        detection = await self._detect()
        return detection, (default_bundle(self._manifests(), detection)
                           if detection.available else None)

    async def current(self) -> str | None:
        _, matched = await self._matched()
        return matched.id if matched else None

    async def previous(self) -> str | None:
        return None  # the managed runtime keeps one toolchain and records no earlier one

    async def probe_installed(self) -> RuntimeProbe:
        detection, matched = await self._matched()
        if not detection.available:
            return RuntimeProbe(False, detection.reason, detection.platform, detected=detection)
        # recognised in place, not installed by this app: when it was installed is not known
        bundles = [InstalledBundle(matched.id, matched.sha256, detection, None,
                                   "detected")] if matched else []
        return RuntimeProbe(True, None, detection.platform, detection.base, detection.generation,
                            bundles, detection)

    async def health(self, bundle: BundleSpec) -> HealthReport:
        from nanomuckd.toolchains.resolve import match_manifest

        detection = await self._detect()
        if not detection.available:
            return HealthReport(False, [HealthCheck(
                "runtime", False, detection.reason or "The managed runtime is not available.")])
        report = match_manifest(bundle.manifest, detection)
        checks = [HealthCheck(f"{item['kind']}:{item['id']}", False, item["message"])
                  for item in report["differences"]]
        if report["exact"]:
            checks = [HealthCheck("toolchain", True, f"Every tool, the PDK and the runtime layout "
                                  f"equal bundle {bundle.manifest.id}.")]
        tools = {tool_id: (found.version if (found := detection.tools.get(tool_id)) else None)
                 for tool_id in bundle.manifest.pinned_tools()}
        return HealthReport(bool(report["exact"]), checks, tools)

    async def fetch(self, bundle: BundleSpec, staging_dir: Path,
                    progress: Progress) -> list[FetchedArtifact]:
        raise NotAvailable(NOT_AVAILABLE)

    async def activate(self, bundle: BundleSpec) -> None:
        raise NotAvailable(NOT_AVAILABLE)
