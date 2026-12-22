"""The staged toolchain install, atomic activation and last known good (TC-4), and the channel view
around it (TC-3). Evidence class S: everything here is tested against ``FakeBackend``; the real
backend of this release only reads (``backend.WslRuntimeBackend``).

An install is a small state machine that is written to ``install-journal.json`` before each step:

    queued -> fetching -> verifying -> health -> activating -> done

* **fetching**: the manifest and its signature are judged first (``channels.admit``) and the exact
  bytes that were judged are copied into the staging folder, then the backend fetches the pieces
  *aside*, into that folder. Nothing live changes.
* **verifying**: the signature is checked again on the staged copy; every artifact is hashed here
  (never on the backend's word) against the digest its component pins; a component pinned by a
  commit or narHash is checked against the revision the backend resolved it to.
* **health**: compatibility (platform, base system, runtime layout, app and daemon ranges the
  manifest asks for), the backend's own health check, and the version each tool reports against the
  manifest's.
* **activating**: refused while anything runs; one atomic pointer swap (``backend.activate``), a
  health check of the new bundle, and the last known good is recorded. A bundle that fails that
  check is rolled back at once.

Any failure leaves the active bundle exactly as it was and removes the staging folder. A crash
leaves the journal in the state it died in: at the next start ``recover`` marks it ``interrupted``
and resumable (fetching again keeps every file that is whole), or, for ``activating``, asks the
backend where the pointer is and finishes the bookkeeping. A change refuses to start while a
project run, a pipeline, a terminal or a native tool session is active, and again right before
the pointer moves.

The install is also a *job* of kind ``toolchain_install`` (progress, cancellation, the job list and
the event stream). It never touches a project: a project's lock is only ever written by the explicit
``POST /api/v1/projects/lock``.
"""

from __future__ import annotations

import asyncio
import json
import os
import platform as platform_module
import shutil
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

from nanomuckd import __version__
from nanomuckd.events import EventHub
from nanomuckd.jobs.manager import copies
from nanomuckd.models import EventEnvelope, FlowStage, Job
from nanomuckd.toolchains import channels as ch
from nanomuckd.toolchains.backend import (
    BundleSpec,
    FetchedArtifact,
    HealthReport,
    InstallBackend,
    InstallCancelled,
    NotAvailable,
    RuntimeProbe,
    sha256_stream,
)
from nanomuckd.toolchains.installed import LAYOUT_GENERATION, InstalledToolchain
from nanomuckd.toolchains.journal import (
    ACTIVE_STATES,
    JOURNAL_NAME,
    STAGE_LABELS,
    InstallJournal,
    atomic_write_text,
    json_text,
)
from nanomuckd.toolchains.lock import UnknownBundle, utc_text
from nanomuckd.toolchains.manifest import Manifest, ManifestSet, manifest_directories
from nanomuckd.toolchains.signing import (
    SignatureVerdict,
    SignatureVerifier,
    TrustedKeys,
    ed25519_verify,
    load_trusted_keys,
    verify_manifest,
)

STATE_NAME = "state.json"
STATE_SCHEMA = 1
HISTORY_LIMIT = 60
INSTALL_PATH = "/api/v1/toolchains/install"
ACTIVATE_PATH = "/api/v1/toolchains/activate"
RESTORE_PATH = "/api/v1/toolchains/restore"
JOB_KIND = "toolchain_install"
STAGES = ("fetching", "verifying", "health", "activating")
_CHECK_CODES = {
    "host-platform": "incompatible-platform", "runtime-platform": "incompatible-runtime",
    "base": "incompatible-base", "generation": "incompatible-layout",
    "daemon-version": "incompatible-daemon", "app-version": "incompatible-app",
    "requirement": "incompatible-requirement",
}


def default_home() -> Path:
    """The daemon's own toolchain folder (journal, state, staging, accepted manifests), beside the
    runtime setup record; never inside a project."""
    return Path(os.environ.get("LOCALAPPDATA", Path.home())) / "NanoMuck" / "toolchains"


def detect_host_platform() -> str | None:
    """``windows-x64`` or ``linux-x64`` for this machine, None for anything else (never guessed)."""
    machine = platform_module.machine().lower()
    if machine not in {"amd64", "x86_64"}:
        return None
    return {"win32": "windows-x64", "linux": "linux-x64"}.get(sys.platform)


class ChangeRefused(Exception):  # noqa: N818 - a refusal, reported to the user, not an error
    """A change was refused and nothing was changed. ``code`` is stable (the window switches on
    it), ``message`` is a sentence for the screen, ``reasons`` the list behind a ``busy``."""

    def __init__(self, code: str, message: str, *, status: int = 409,
                 reasons: list[str] | None = None) -> None:
        super().__init__(message)
        self.code, self.message, self.status = code, message, status
        self.reasons = reasons or []


def sentence(message: str) -> str:
    """A machine message as a sentence for a screen (the NotAvailable text is lower case)."""
    text = message.strip()
    text = text[:1].upper() + text[1:]
    return text if text.endswith((".", "!", "?")) else text + "."


# ---------------------------------------------------------------------------------------
# The job face of an install
# ---------------------------------------------------------------------------------------


class InstallJobs:
    """The job list's view of the installs of this daemon: one ``Job`` of kind
    ``toolchain_install`` per install, in memory (the journal is the durable record). It answers
    the calls the daemon makes of every job manager (``list``, ``get``, ``cancel``, ``active``,
    ``load_history``) and publishes ``job.created``, ``job.updated``, ``job.completed`` and
    ``job.log`` on the event stream."""

    def __init__(self, events: EventHub | None) -> None:
        self.events = events
        self._jobs: dict[str, Job] = {}
        self.cancel_handler: Callable[[str], Job | None] | None = None
        self._last_publish = 0.0

    def list(self, root: str | None = None, logs: int | None = None) -> list[Job]:
        return copies(sorted(self._jobs.values(), key=lambda item: item.createdAt, reverse=True),
                      root, logs)

    def get(self, job_id: str) -> Job | None:
        job = self._jobs.get(job_id)
        return job.model_copy(deep=True) if job else None

    def active(self) -> bool:
        return any(job.status in {"queued", "running"} for job in self._jobs.values())

    def load_history(self, project: Any) -> None:
        """Installs belong to the machine, not to a project: nothing to restore."""

    async def cancel(self, job_id: str) -> Job | None:
        if job_id not in self._jobs:
            return None
        if self.cancel_handler is not None:
            self.cancel_handler(job_id)
        return self.get(job_id)

    # --- driven by the manager --------------------------------------------------------------

    async def create(self, bundle_id: str, journal: dict[str, Any]) -> Job:
        job = Job(
            id=f"toolchain-{uuid4().hex[:12]}", kind=JOB_KIND, projectRoot="",
            projectName="NanoMuck toolchains", runName=f"Toolchain install · {bundle_id}",
            toolVersions={"bundle": bundle_id},
            stages=[FlowStage(id=name, label=STAGE_LABELS[name], status="queued")
                    for name in STAGES])
        self._jobs[job.id] = job
        self._apply(job, journal)
        await self._emit("job.created", job)
        return job

    def _apply(self, job: Job, journal: dict[str, Any]) -> None:
        state = journal["state"]
        job.stage = journal.get("interruptedAt") and "interrupted" or state
        if state == "queued":
            job.status = "queued"
        elif state in ACTIVE_STATES:
            job.status = "running"
            job.startedAt = job.startedAt or datetime.now(UTC)
        elif state == "done":
            job.status = "succeeded"
        elif state == "cancelled":
            job.status = "cancelled"
        else:
            job.status = "failed"
        progress = journal.get("progress") or {}
        job.progress = _overall_progress(state, progress.get("fraction"))
        reached = journal.get("failedAt") or journal.get("interruptedAt") or state
        for stage in job.stages:
            if state == "done":
                stage.status = "success"
            elif state in {"failed", "cancelled", "interrupted"}:
                stage.status = ("failed" if stage.id == reached and state != "cancelled"
                                else "success" if _before(stage.id, reached) else "idle")
            elif stage.id == state:
                stage.status = "running"
            elif _before(stage.id, state):
                stage.status = "success"
            else:
                stage.status = "queued"
        error = journal.get("error")
        job.error = error["message"] if error else None
        if state in {"done", "failed", "cancelled", "interrupted"}:
            job.completedAt = job.completedAt or datetime.now(UTC)

    async def update(self, job: Job, journal: dict[str, Any], *, throttle: float = 0.0) -> None:
        if throttle and time.monotonic() - self._last_publish < throttle:
            self._apply(job, journal)
            return
        self._apply(job, journal)
        self._last_publish = time.monotonic()
        await self._emit("job.updated", job)

    async def finish(self, job: Job, journal: dict[str, Any]) -> None:
        self._apply(job, journal)
        await self._emit("job.completed", job)
        await self._emit("job.updated", job)

    async def log(self, job: Job, line: str) -> None:
        job.logs.append(line)
        del job.logs[:-500]
        if self.events is not None:
            await self.events.publish(EventEnvelope(type="job.log",
                                                    payload={"jobId": job.id, "line": line}))

    async def _emit(self, event_type: str, job: Job) -> None:
        if self.events is not None:
            await self.events.publish(EventEnvelope(
                type=event_type, payload={"job": job.model_dump(mode="json")}))

    def adopt(self, job: Job) -> None:
        self._jobs[job.id] = job


def _before(stage: str, other: str) -> bool:
    return stage in STAGES and other in STAGES and STAGES.index(stage) < STAGES.index(other)


def _overall_progress(state: str, fraction: float | None) -> float:
    if state == "done":
        return 1.0
    spans = {"fetching": (0.02, 0.6), "verifying": (0.6, 0.75), "health": (0.75, 0.88),
             "activating": (0.88, 0.99)}
    if state not in spans:
        return 0.0
    low, high = spans[state]
    return round(low + (high - low) * (fraction or 0.0), 4) if state == "fetching" else low


# ---------------------------------------------------------------------------------------
# One install in flight
# ---------------------------------------------------------------------------------------


@dataclass
class _Run:
    job: Job
    manifest: Manifest
    spec: BundleSpec
    manifest_bytes: bytes
    signature_bytes: bytes | None
    verdict: SignatureVerdict
    admission: ch.Admission
    activate: bool
    app_version: str | None
    install_id: str
    staging: Path
    cancelled: bool = False
    stage: str = "queued"
    resumed: bool = False
    task: asyncio.Task[None] | None = None

    @property
    def bundle_id(self) -> str:
        return self.manifest.id


class _Progress:
    """Handed to ``backend.fetch``: reports every chunk and stops the fetch when cancelled."""

    def __init__(self, manager: ToolchainManager, run: _Run) -> None:
        self._manager, self._run = manager, run

    @property
    def cancelled(self) -> bool:
        return self._run.cancelled

    async def report(self, item: str, done: int, total: int | None) -> None:
        if self._run.cancelled:
            raise InstallCancelled()
        self._manager.journal.progress(item, done, total)
        await self._manager.jobs.update(self._run.job, self._manager.journal.live or {},
                                        throttle=0.25)
        await asyncio.sleep(0)  # let a cancel or a status request in between two chunks


# ---------------------------------------------------------------------------------------
# The manager
# ---------------------------------------------------------------------------------------


class ToolchainManager:
    """Install, activate and restore toolchain bundles, and report the channels.

    ``backend`` changes (or only reads) the machine; ``feed`` lists the manifests and their
    signatures; ``keys`` are the public keys that count; ``activity`` returns one sentence per
    thing that is running (empty: nothing). Everything it keeps lives in ``home``."""

    def __init__(self, backend: InstallBackend, feed: ch.BundleFeed, *, home: Path | None = None,
                 keys: TrustedKeys | None = None, activity: Callable[[], list[str]] | None = None,
                 events: EventHub | None = None, manifest_dirs: list[Path] | None = None,
                 daemon_version: str = __version__, host_platform: str | None = None,
                 supported_generation: int = LAYOUT_GENERATION,
                 now: Callable[[], datetime] | None = None,
                 verifier: SignatureVerifier = ed25519_verify) -> None:
        self.backend = backend
        self.feed = feed
        self.home = home or default_home()
        self.keys = keys if keys is not None else load_trusted_keys()
        self.activity = activity
        self.daemon_version = daemon_version
        self.host_platform = host_platform if host_platform is not None else detect_host_platform()
        self.supported_generation = supported_generation
        self.verifier = verifier
        self._now = now or (lambda: datetime.now(UTC))
        self.events = events
        self.jobs = InstallJobs(events)
        self.jobs.cancel_handler = self._cancel_by_job
        self.journal = InstallJournal(self.home / JOURNAL_NAME, now=self._now)
        self._shipped = list(manifest_dirs) if manifest_dirs is not None else manifest_directories()
        self._source = ch.UnionManifestSource(*self._shipped, self.home / "accepted")
        self._runs: dict[str, _Run] = {}
        self._working = False  # an install, an activation or a restore holds the one slot
        self.switching = False  # the pointer is moving: runs that resolve a toolchain wait
        self._recovered = False
        self._recover_lock = asyncio.Lock()
        self.notes: list[str] = []

    # --- locations ---------------------------------------------------------------------

    @property
    def state_path(self) -> Path:
        return self.home / STATE_NAME

    @property
    def staging_root(self) -> Path:
        return self.home / "staging"

    @property
    def accepted_dir(self) -> Path:
        return self.home / "accepted"

    @property
    def multi_bundle(self) -> bool:
        return bool(getattr(self.backend, "multi_bundle", False))

    def manifest_source(self) -> ch.UnionManifestSource:
        """The manifests the run resolver knows: the shipped ones and the bundles accepted here."""
        return self._source

    def known_manifests(self) -> ManifestSet:
        return self._source.current()

    # --- small helpers -----------------------------------------------------------------

    def busy_reasons(self) -> list[str]:
        """One sentence per thing that is running. If the daemon cannot say what runs, nothing is
        changed: that holds for a source that fails, and for a backend that can change the
        toolchain but was given no source at all."""
        if self.activity is None:
            if self.backend.install_blocked is None:
                return ["Nothing tells this service what is running, so the toolchain is not "
                        "changed."]
            return []  # a backend that only reads changes nothing, whatever runs
        try:
            return list(self.activity())
        except Exception:  # noqa: BLE001 - if the daemon cannot say what runs, nothing is changed
            return ["What is running could not be read, so the toolchain is not changed."]

    def _require_idle(self) -> None:
        reasons = self.busy_reasons()
        if reasons:
            raise ChangeRefused(
                "busy", "The toolchain is not changed while anything is running: " +
                " ".join(reasons) + " Wait for it to finish, then try again.", reasons=reasons)

    def _claim(self) -> None:
        """Take the one slot for a change (an install, an activation or a restore). Taken before
        the first ``await`` of a request, so two clicks cannot both start one."""
        if self._working or self.switching:
            raise ChangeRefused("change-in-progress", "Another toolchain change is in progress. "
                                "Wait for it to finish.")
        self._working = True

    def _facts(self, probe: RuntimeProbe, app_version: str | None) -> ch.HostFacts:
        return ch.HostFacts(self.host_platform, probe.platform, probe.base, probe.generation,
                            self.supported_generation, self.daemon_version, app_version)

    async def _publish(self, kind: str, **payload: Any) -> None:
        if self.events is not None:
            await self.events.publish(EventEnvelope(type=kind, payload=payload))

    # --- the state file ----------------------------------------------------------------

    def _note(self, text: str) -> None:
        """A problem worth showing once (the report lists ``notes``), however often it is met."""
        if text not in self.notes:
            self.notes.append(text)

    def _read_state(self) -> dict[str, Any]:
        fresh: dict[str, Any] = {"schemaVersion": STATE_SCHEMA, "active": None, "previous": None,
                                 "lastKnownGood": None, "bundles": {}, "history": [],
                                 "updatedAt": None, "known": False}
        try:
            data = json.loads(self.state_path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return fresh
        except (OSError, ValueError):
            self._note("The toolchain state file could not be read; it was ignored.")
            return fresh
        if not isinstance(data, dict) or data.get("schemaVersion") != STATE_SCHEMA:
            self._note("The toolchain state file is not of this version; it was ignored.")
            return fresh
        return {**fresh, **{key: data[key] for key in fresh if key in data}, "known": True}

    def _write_state(self, state: dict[str, Any], *, event: dict[str, Any] | None = None) -> None:
        stamp = utc_text(self._now())
        if event is not None:
            state["history"] = [*state["history"], {**event, "at": stamp}][-HISTORY_LIMIT:]
        state["updatedAt"] = stamp
        state["known"] = True
        atomic_write_text(self.state_path, json_text({key: state[key] for key in (
            "schemaVersion", "active", "previous", "lastKnownGood", "bundles", "history",
            "updatedAt")}))

    async def _reconciled(self, active_now: str | None, installed: set[str]) -> dict[str, Any]:
        """The state file made to agree with the backend's pointer, which is the truth. A pointer
        that moved without the file (a crash between the swap and the record, a runtime that was
        re-provisioned) is adopted, and the bundle it left becomes the last known good."""
        state = self._read_state()
        if self.switching:
            # this process is moving the pointer right now (and may put it back): a status poll
            # that adopted the half-way pointer would record a bundle that fails its check as the
            # one to fall back to
            return state
        event: dict[str, Any] | None = None
        if state["active"] != active_now and (state["known"] or active_now is not None):
            old = state["active"]
            if state["known"] and old and old != active_now and old in installed:
                state["previous"], state["lastKnownGood"] = old, old
            event = {"event": "adopted", "from": old, "to": active_now,
                     "note": "The active bundle was found different from the record."}
            state["active"] = active_now
        for key in ("previous", "lastKnownGood"):
            if state[key] and state[key] not in installed:
                state[key] = None
                event = event or {"event": "forgotten", "note": f"{key} is no longer installed."}
        if event is not None and self.multi_bundle:
            # a backend that cannot change anything keeps nothing: reading never writes
            self._write_state(state, event=event)
        return state

    # --- recovery ----------------------------------------------------------------------

    async def ensure_recovered(self) -> None:
        if self._recovered:
            return
        async with self._recover_lock:
            if not self._recovered:
                await self._recover()
                self._recovered = True

    async def _recover(self) -> None:
        """Decide what an install that was in flight when the process stopped is now (see the
        module docstring) and remove staging folders nothing refers to."""
        doc = self.journal.read()
        for problem in self.journal.problems:
            if problem not in self.notes:
                self.notes.append(problem)
        if doc is not None and doc["state"] in ACTIVE_STATES:
            if doc["state"] == "activating":
                await self._reconcile_activation(doc)
            else:
                self.journal.transition(
                    "interrupted", resumable=True, interruptedAt=doc["state"],
                    error={"code": "interrupted", "message": "The install was interrupted while "
                           f"{STAGE_LABELS[doc['state']].lower()}; the active bundle was not "
                           "changed. Install it again to resume."})
            doc = self.journal.read()
            if doc is not None and doc["state"] == "interrupted":
                self.jobs.adopt(self._interrupted_job(doc))
        if (doc is not None and doc["state"] == "done" and doc.get("outcome") == "staged"
                and not (self.staging_root / doc.get("stagingDir", doc["id"])).is_dir()):
            # verified and waiting, but the files are gone (cleaned by hand, a disk that was
            # swapped): it can no longer be activated, and it must not look as if it could
            self.journal.transition("failed", failedAt="staged", error={
                "code": "staging-missing", "message": f"The downloaded files of bundle "
                f"{doc['bundleId']} are gone, so it cannot be activated. Install it again."})
            doc = self.journal.read()
        # a staging folder is kept only for what can still continue: an interrupted install, or a
        # bundle that is verified and waiting to be activated
        keep = {doc.get("stagingDir", doc["id"])} if doc is not None and (
            doc["state"] == "interrupted"
            or (doc["state"] == "done" and doc.get("outcome") == "staged")) else set()
        if self.staging_root.is_dir():
            for folder in self.staging_root.iterdir():
                if folder.name not in keep:
                    shutil.rmtree(folder, ignore_errors=True)
        for folder in (self.home, self.accepted_dir):  # what a write that was cut short left
            if folder.is_dir():
                for leftover in folder.glob(".*.tmp"):
                    try:
                        leftover.unlink()
                    except OSError:
                        pass

    def _interrupted_job(self, doc: dict[str, Any]) -> Job:
        job = Job(id=f"toolchain-{uuid4().hex[:12]}", kind=JOB_KIND, projectRoot="",
                  projectName="NanoMuck toolchains",
                  runName=f"Toolchain install · {doc['bundleId']}",
                  toolVersions={"bundle": doc["bundleId"]},
                  stages=[FlowStage(id=name, label=STAGE_LABELS[name], status="idle")
                          for name in STAGES])
        self.jobs._apply(job, doc)  # noqa: SLF001 - the job list shows what the journal says
        job.error = (doc.get("error") or {}).get("message")
        return job

    async def _reconcile_activation(self, doc: dict[str, Any]) -> None:
        """The process died while activating: the pointer says whether the swap happened."""
        target, before = doc["bundleId"], doc.get("previousActive")
        staged = self.staging_root / doc.get("stagingDir", doc["id"])
        current = await self.backend.current()
        manifest = self._read_staged_manifest(staged)
        if current == target and manifest is not None:
            spec = BundleSpec.of(manifest)
            report = await self.backend.health(spec)
            if not _health_problems(spec, report):
                self._record_activation(self._read_state(), manifest, before=before, lkg=before,
                                        reason="install", channel=doc.get("channel"),
                                        unverified=bool(doc.get("unverified")))
                self.journal.transition("done", outcome="activated", resumable=False,
                                        note="Finished after a restart: the pointer had moved.")
            else:
                self.journal.transition(
                    "failed", failedAt="activating", error={
                        "code": "health-failed",
                        "message": "The bundle was activated just before the process stopped and "
                        "does not pass its health check. Restore the previous bundle."})
            shutil.rmtree(staged, ignore_errors=True)
        else:
            self.journal.transition(
                "interrupted", resumable=True, interruptedAt="activating",
                error={"code": "interrupted", "message": "The install was interrupted before the "
                       "pointer moved; the active bundle was not changed. Install it again to "
                       "resume."})

    # --- reading a staged bundle -------------------------------------------------------

    @staticmethod
    def _read_staged_manifest(staging: Path) -> Manifest | None:
        try:
            raw = (staging / "manifest.json").read_bytes()
        except OSError:
            return None
        manifest, _, _ = ch.parse_manifest(raw, "manifest.json")
        return manifest

    # --- the feed ----------------------------------------------------------------------

    def _inspect(self, bundle_id: str, *, allow_unverified: bool) -> ch.Inspected:
        matches = [item for item in ch.inspect_feed(self.feed, self.keys, now=self._now(),
                                                    verifier=self.verifier)
                   if item.bundle_id == bundle_id]
        if not matches:
            raise UnknownBundle(f"No update source offers a toolchain bundle named {bundle_id}.")
        item = matches[0]
        if item.manifest is None:
            first = "; ".join(str(problem) for problem in item.problems[:3])
            raise ChangeRefused("invalid-manifest", f"The manifest of bundle {bundle_id} is not "
                                f"valid: {first}")
        item.admission = ch.admit(item.manifest, item.verdict, allow_unverified=allow_unverified)
        return item

    # --- questions the resolver and the router ask -------------------------------------

    async def installed_bundles(self) -> dict[str, Any]:
        probe = await self.backend.probe_installed()
        return {bundle.bundle_id: bundle for bundle in probe.bundles}

    async def active_bundle_id(self) -> str | None:
        return await self.backend.current()

    async def retained_toolchain(self, bundle_id: str) -> InstalledToolchain | None:
        """The toolchain of an installed bundle that is *not* the active one (None for the active
        one, whose view is the runtime's own detection, and for a bundle that is not installed)."""
        if not self.multi_bundle:
            return None
        if bundle_id == await self.backend.current():
            return None
        bundle = (await self.installed_bundles()).get(bundle_id)
        return bundle.toolchain if bundle else None

    async def is_installed(self, bundle_id: str) -> bool:
        return bundle_id in await self.installed_bundles()

    def manifest_of_installed(self, bundle_id: str) -> Manifest | None:
        """The manifest an installed bundle is judged by: the verified copy kept when it was
        accepted (so a feed that later serves other content under the same id cannot change what
        the runtime has), else the manifest this app ships."""
        try:
            raw = (self.accepted_dir / f"{bundle_id}.json").read_bytes()
        except OSError:
            raw = None
        if raw is not None:
            manifest, _, _ = ch.parse_manifest(raw, f"{bundle_id}.json")
            if manifest is not None and manifest.id == bundle_id:
                return manifest
        return self.known_manifests().get(bundle_id)

    async def default_manifest(self) -> Manifest | None:
        """The bundle new projects pin: the active one, when this app knows its manifest."""
        active = await self.backend.current()
        return self.manifest_of_installed(active) if active else None

    def default_manifest_recorded(self) -> Manifest | None:
        """The same from the record of the last activation, without probing anything (creating a
        project never probes the runtime)."""
        active = self._read_state()["active"]
        return self.manifest_of_installed(active) if active else None

    async def install_offer(self, bundle_id: str) -> dict[str, Any] | None:
        """Whether the pinned bundle can be installed from here, for a refused run's options. None:
        this backend installs nothing, so the refusal keeps its fixed explanation."""
        if not self.multi_bundle:
            return None
        base: dict[str, Any] = {"available": False, "reason": None, "bundleId": bundle_id,
                                "effect": None}
        try:
            item = self._inspect(bundle_id, allow_unverified=False)
        except UnknownBundle:
            return {**base, "reason": f"No update source offers bundle {bundle_id}."}
        except ChangeRefused as error:
            return {**base, "reason": error.message}
        assert item.manifest is not None and item.admission is not None
        if not item.admission.allowed:
            return {**base, "reason": item.admission.message}
        probe = await self.backend.probe_installed()
        blocked = [check for check in ch.compatibility_checks(item.manifest,
                                                              self._facts(probe, None))
                   if check.state == "blocked"]
        if blocked:
            return {**base, "reason": blocked[0].message}
        reasons = self.busy_reasons()
        if reasons:
            return {**base, "reason": "Wait until nothing is running: " + " ".join(reasons)}
        return {**base, "available": True, "effect": (
            "Downloads the bundle aside, checks its signature and every digest, checks that it is "
            "healthy and then makes it the active bundle. No project's lock is changed.")}

    # --- the channels report -----------------------------------------------------------

    async def channels_report(self, app_version: str | None = None) -> dict[str, Any]:
        await self.ensure_recovered()
        probe = await self.backend.probe_installed()
        active = await self.backend.current()
        installed = {bundle.bundle_id: bundle for bundle in probe.bundles}
        state = await self._reconciled(active, set(installed))
        busy = self.busy_reasons()
        facts = self._facts(probe, app_version)
        inspected = ch.inspect_feed(self.feed, self.keys, now=self._now(), verifier=self.verifier)
        by_id = {item.bundle_id: item for item in inspected
                 if item.manifest is not None and item.bundle_id}
        accepted = {item.bundle_id: item for item in ch.inspect_feed(
            ch.DirectoryFeed(self.accepted_dir), self.keys, now=self._now(),
            verifier=self.verifier) if item.manifest is not None and item.bundle_id}
        for bundle_id, item in accepted.items():
            by_id.setdefault(bundle_id, item)  # retained, and no longer offered by the feed
        doc = self.journal.doc
        entries = [self._entry(item, installed, state, facts, busy, doc, active)
                   for item in by_id.values()]
        entries.sort(key=lambda entry: (entry["channelOrder"], entry["statusOrder"],
                                        _reverse_text(entry["createdAt"]), entry["id"]))
        for entry in entries:
            entry.pop("channelOrder"), entry.pop("statusOrder")
        invalid = [{"file": item.entry.file, "bundleId": item.bundle_id,
                    "problems": [problem.as_dict() for problem in item.problems]}
                   for item in inspected if item.manifest is None]
        groups = []
        for channel_id, meta in ch.CHANNELS.items():
            members = [entry for entry in entries if entry["channel"] == channel_id]
            groups.append({"id": channel_id, "label": meta["label"], "meaning": meta["meaning"],
                           "recommended": _recommended(members), "bundles": members})
        return {
            "channels": groups, "active": active, "previous": state["previous"],
            "lastKnownGood": state["lastKnownGood"], "newProjectDefault": active,
            "restore": self._restore_action(state, active, set(installed), busy),
            "installed": [self._installed_view(bundle, state, active)
                          for bundle in probe.bundles],
            "install": _journal_view(doc), "invalid": invalid,
            "busy": {"blocked": bool(busy), "reasons": busy},
            "switching": self.switching,
            "backend": {"id": self.backend.id, "multiBundle": self.multi_bundle,
                        "canInstall": self.backend.install_blocked is None,
                        "reason": (sentence(self.backend.install_blocked)
                                   if self.backend.install_blocked else None)},
            "runtime": {"available": probe.available, "reason": probe.reason,
                        "platform": probe.platform, "base": probe.base,
                        "generation": probe.generation},
            "host": {"platform": self.host_platform, "daemon": self.daemon_version,
                     "app": app_version},
            "detected": ({"matchesBundle": active, "summary": (
                f"The installed toolchain is bundle {active}." if active else
                "The installed toolchain matches no known bundle.")}
                         if probe.detected is not None else None),
            "trust": {**self.keys.as_dict(), "note": self.keys.note},
            "customAdapters": ch.adapter_support(), "notes": list(self.notes),
        }

    def _installed_view(self, bundle: Any, state: dict[str, Any], active: str | None
                        ) -> dict[str, Any]:
        meta = state["bundles"].get(bundle.bundle_id, {})
        return {"bundleId": bundle.bundle_id, "active": bundle.bundle_id == active,
                "retained": bundle.bundle_id != active, "installedAt": bundle.installed_at,
                "manifestSha256": bundle.manifest_sha256, "source": bundle.source,
                "previous": bundle.bundle_id == state["previous"],
                "lastKnownGood": bundle.bundle_id == state["lastKnownGood"],
                "unverified": bool(meta.get("unverified")),
                "channel": meta.get("channel")}

    def _entry(self, item: ch.Inspected, installed: dict[str, Any], state: dict[str, Any],
               facts: ch.HostFacts, busy: list[str], doc: dict[str, Any] | None,
               active: str | None) -> dict[str, Any]:
        manifest = item.manifest
        assert manifest is not None
        data = manifest.data
        is_installed = manifest.id in installed
        meta = state["bundles"].get(manifest.id, {})
        checks = ch.compatibility_checks(manifest, facts)
        compat = ch.overall_compatibility(checks)
        admission = ch.admit(manifest, item.verdict, allow_unverified=False)
        opt_in = ch.admit(manifest, item.verdict, allow_unverified=True)
        staged = bool(doc and doc["bundleId"] == manifest.id and doc["state"] == "done"
                      and doc.get("outcome") == "staged")
        interrupted = bool(doc and doc["bundleId"] == manifest.id and doc["state"] == "interrupted")
        # the installed copy is judged by the signature it was accepted with, whatever the feed says
        conflict = bool(is_installed and installed[manifest.id].manifest_sha256
                        and installed[manifest.id].manifest_sha256 != manifest.sha256)
        # Why the plain install is refused, most permanent first. A bundle that is refused only for
        # want of a signature can still be installed as an unverified Custom bundle on request
        # (``optIn``), as long as nothing else stands in its way.
        can_opt_in = (admission.needs_opt_in and opt_in.allowed and opt_in.unverified
                      and not is_installed)
        install_reason: str | None = None
        if is_installed:
            install_reason = "Already installed."
        elif staged:
            install_reason = "Already downloaded and verified: activate it."
        elif self.backend.install_blocked:
            install_reason = sentence(self.backend.install_blocked)
        elif not admission.allowed and not can_opt_in:
            install_reason = admission.message
        elif compat == "incompatible":
            install_reason = next(check.message for check in checks if check.state == "blocked")
        elif busy:
            install_reason = "Wait until nothing is running: " + " ".join(busy)
        apart_from_signature = install_reason  # what refuses it whatever its signature says
        if install_reason is None and not admission.allowed:
            install_reason = admission.message
        install_allowed = install_reason is None
        opt_in_action = None
        if can_opt_in:
            opt_in_action = {
                "allowed": apart_from_signature is None, "reason": apart_from_signature,
                "channel": "custom",
                "request": {"method": "POST", "path": INSTALL_PATH,
                            "body": {"bundleId": manifest.id, "allowUnverified": True}}
                if apart_from_signature is None else None}
        activate_reason: str | None = None
        if manifest.id == active:
            activate_reason = "Already the active bundle."
        elif not is_installed and not staged:
            activate_reason = "Not installed yet."
        elif compat == "incompatible":
            activate_reason = next(check.message for check in checks if check.state == "blocked")
        elif busy:
            activate_reason = "Wait until nothing is running: " + " ".join(busy)
        trust = ("unverified" if meta.get("unverified") else
                 ("tested" if manifest.has_evidence() else "signed") if item.verdict.valid else
                 {"missing": "unsigned", "invalid": "invalid-signature",
                  "untrusted": "untrusted-signature"}[item.verdict.state])
        entry: dict[str, Any] = {
            "id": manifest.id, "title": manifest.title,
            "channel": (meta.get("channel") or "custom") if meta.get("unverified")
            else data["channel"],
            "declaredChannel": data["channel"], "status": data["status"],
            "createdAt": data["createdAt"], "manifestSha256": manifest.sha256,
            "supersedes": data["supersedes"], "platforms": data["platforms"],
            "runtime": data["runtime"],
            "tools": [{"id": tool["id"], "version": tool["version"], "external": tool["external"]}
                      for tool in data["tools"]],
            "pdks": [{"name": pdk["name"], "version": pdk["version"]} for pdk in data["pdks"]],
            "signature": item.verdict.as_dict(),
            "tested": ch.is_tested(manifest, item.verdict),
            "trust": trust, "evidenceClasses": ch.evidence_classes(manifest),
            "installed": is_installed, "active": manifest.id == active,
            "retained": is_installed and manifest.id != active,
            "previous": manifest.id == state["previous"],
            "lastKnownGood": manifest.id == state["lastKnownGood"],
            "staged": staged, "interrupted": interrupted, "conflict": conflict,
            "unverified": bool(meta.get("unverified")),
            "compatibility": {"state": compat, "checks": [check.as_dict() for check in checks],
                              "notes": [line for line in data["compatibility"]
                                        if not line.lower().startswith("requires:")],
                              "requires": [line for line in data["compatibility"]
                                           if line.lower().startswith("requires:")]},
            "install": {"allowed": install_allowed, "reason": install_reason,
                        "needsOptIn": admission.needs_opt_in and not is_installed,
                        "optInChannel": "custom" if can_opt_in else None,
                        "optIn": opt_in_action,
                        "request": {"method": "POST", "path": INSTALL_PATH,
                                    "body": {"bundleId": manifest.id}} if install_allowed
                        else None},
            "activate": {"allowed": activate_reason is None, "reason": activate_reason,
                         "request": {"method": "POST", "path": ACTIVATE_PATH,
                                     "body": {"bundleId": manifest.id}} if activate_reason is None
                         else None},
            "channelOrder": list(ch.CHANNELS).index(data["channel"]),
            "statusOrder": {"released": 0, "candidate": 1, "draft": 2, "withdrawn": 3}[
                data["status"]],
        }
        if conflict:
            entry["install"] = {**entry["install"], "allowed": False, "request": None,
                                "optIn": None, "needsOptIn": False, "optInChannel": None,
                                "reason": "The update source now serves a different manifest "
                                "under this id than the installed one; that is refused."}
        return entry

    def _restore_action(self, state: dict[str, Any], active: str | None,
                        installed: set[str], busy: list[str]) -> dict[str, Any]:
        """Whether the last known good bundle can be put back, and why not (for the button)."""
        target = state["lastKnownGood"]
        reason: str | None = None
        if self.backend.install_blocked:
            reason = sentence(self.backend.install_blocked)
        elif not target:
            reason = ("There is no earlier bundle to restore: no bundle has been replaced since "
                      "this app started recording.")
        elif target == active:
            reason = f"The last known good bundle {target} is already the active one."
        elif target not in installed:
            reason = f"The last known good bundle {target} is no longer installed."
        elif busy:
            reason = "Wait until nothing is running: " + " ".join(busy)
        return {"allowed": reason is None, "reason": reason, "target": target,
                "request": {"method": "POST", "path": RESTORE_PATH, "body": {}}
                if reason is None else None}

    async def custom_verdict(self, base_id: str | None,
                             overrides: dict[str, str]) -> dict[str, Any]:
        """The verdict on a bundle with the user's own versions of some tools (read-only)."""
        known = self.known_manifests()
        inspected = {item.bundle_id: item for item in ch.inspect_feed(
            self.feed, self.keys, now=self._now(), verifier=self.verifier) if item.manifest}
        manifests = {**{key: item.manifest for key, item in inspected.items()},
                     **known.manifests}

        def tested(manifest: Manifest) -> bool:
            found = inspected.get(manifest.id)
            return bool(found and found.manifest is not None
                        and found.manifest.sha256 == manifest.sha256
                        and ch.is_tested(manifest, found.verdict))

        base = manifests.get(base_id) if base_id else None
        if base_id and base is None:
            raise UnknownBundle(f"No toolchain bundle named {base_id} is known.")
        return ch.custom_verdict(base, overrides, list(manifests.values()),
                                 tested=tested).as_dict()

    # --- install ------------------------------------------------------------------------

    async def install(self, bundle_id: str, *, activate: bool = True,
                      allow_unverified: bool = False, app_version: str | None = None) -> Job:
        """Start installing ``bundle_id``. Everything that can be refused is refused here, before
        a byte is downloaded: another change running, anything running, a backend that cannot
        install, an unknown or refused bundle, a bundle that is already installed, one that cannot
        work on this machine. Returns the job; the work continues in the background."""
        await self.ensure_recovered()
        self._claim()  # before the first await: two clicks cannot both start an install
        try:
            if self.backend.install_blocked:  # what cannot be done is said first, whatever runs
                raise NotAvailable(self.backend.install_blocked)
            self._require_idle()
            item = self._inspect(bundle_id, allow_unverified=allow_unverified)
            assert item.manifest is not None and item.admission is not None
            admission = item.admission
            if not admission.allowed:
                raise ChangeRefused(admission.code, admission.message)
            manifest = item.manifest
            probe = await self.backend.probe_installed()
            if not probe.available:
                raise ChangeRefused("runtime-unavailable", sentence(
                    probe.reason or "The managed runtime is not available"))
            existing = {bundle.bundle_id: bundle for bundle in probe.bundles}.get(bundle_id)
            if existing is not None:
                if existing.manifest_sha256 and existing.manifest_sha256 != manifest.sha256:
                    raise ChangeRefused(
                        "bundle-id-conflict", f"Bundle {bundle_id} is installed with a different "
                        "manifest than the update source serves now. A bundle id never changes "
                        "content, so this is refused.")
                raise ChangeRefused("already-installed", f"Bundle {bundle_id} is already "
                                    "installed. Activate it from the channel list.")
            staged = self.journal.read()
            if (staged and staged["state"] == "done" and staged.get("outcome") == "staged"
                    and staged["bundleId"] == bundle_id
                    and staged.get("manifestSha256") == manifest.sha256):
                raise ChangeRefused("already-staged", f"Bundle {bundle_id} is already downloaded "
                                    "and verified. Activate it from the channel list.")
            checks = ch.compatibility_checks(manifest, self._facts(probe, app_version))
            blocked = [check for check in checks if check.state == "blocked"]
            if blocked:
                raise ChangeRefused(
                    _CHECK_CODES.get(blocked[0].id, "incompatible"), blocked[0].message,
                    reasons=[check.message for check in blocked])
            previous = await self.backend.current()
            resumed = self._resume_or_discard(bundle_id, manifest)
            try:
                if resumed is None:
                    doc = self.journal.begin(
                        bundleId=bundle_id, channel=admission.channel, activate=activate,
                        unverified=admission.unverified, manifestSha256=manifest.sha256,
                        signature=item.verdict.as_dict(), previousActive=previous,
                        compatibility={"state": ch.overall_compatibility(checks),
                                       "checks": [check.as_dict() for check in checks]})
                    install_id = doc["id"]
                    self.journal.update(stagingDir=install_id)
                else:
                    install_id = resumed["id"]
                    self.journal.update(
                        activate=activate, previousActive=previous, channel=admission.channel,
                        unverified=admission.unverified, signature=item.verdict.as_dict())
                job = await self.jobs.create(bundle_id, self.journal.doc or {})
                run = _Run(job, manifest, BundleSpec.of(manifest), item.entry.manifest_bytes,
                           item.entry.signature_bytes, item.verdict, admission, activate,
                           app_version, install_id, self.staging_root / install_id,
                           resumed=resumed is not None)
                self._runs[job.id] = run
                run.task = asyncio.create_task(self._run_install(run))
            except BaseException:
                self._abandon_journal()  # the journal must not claim an install nobody runs
                raise
        except BaseException:
            self._working = False
            raise
        return job.model_copy(deep=True)

    def _abandon_journal(self) -> None:
        """An install that was begun but never started (an error between the two): its journal
        says ``failed`` and its staging folder goes, so nothing waits for a task that is not
        there."""
        try:
            doc = self.journal.doc
            if doc is not None and doc["state"] in ACTIVE_STATES:
                self.journal.transition("failed", failedAt=doc["state"], error={
                    "code": "internal-error", "message": "The install could not be started."})
                shutil.rmtree(self.staging_root / doc.get("stagingDir", doc["id"]),
                              ignore_errors=True)
        except Exception:  # noqa: BLE001 - already failing: report the first error, not this one
            pass

    def _resume_or_discard(self, bundle_id: str, manifest: Manifest) -> dict[str, Any] | None:
        """An interrupted install of this very bundle (same manifest, staging intact) is resumed;
        anything else left over (another bundle, a changed manifest, a staged bundle) is dropped
        with its staging folder, because there is one install at a time."""
        doc = self.journal.read()
        if doc is None:
            return None
        staged = self.staging_root / doc.get("stagingDir", doc["id"])
        same = (doc["bundleId"] == bundle_id and doc.get("manifestSha256") == manifest.sha256
                and staged.is_dir())
        if doc["state"] == "interrupted" and doc.get("resumable") and same:
            self.journal.transition("fetching", note="Resumed after an interruption.")
            return doc
        if doc["state"] in ACTIVE_STATES:
            return None  # cannot happen: _claim guards a live run; the journal is replaced
        shutil.rmtree(staged, ignore_errors=True)
        leftover = ("An interrupted install" if doc["state"] == "interrupted" else
                    "A downloaded bundle that was never activated"
                    if doc["state"] == "done" and doc.get("outcome") == "staged" else None)
        if leftover is not None:  # a finished install (activated, failed, cancelled) is no news
            reason = (f"bundle {bundle_id} was chosen instead" if doc["bundleId"] != bundle_id
                      else "it could not be continued")
            self._write_history_only("discarded", doc["bundleId"],
                                     f"{leftover} of {doc['bundleId']} was dropped: {reason}.")
        return None

    def _write_history_only(self, event: str, bundle_id: str | None, note: str,
                            **extra: Any) -> None:
        state = self._read_state()
        self._write_state(state, event={"event": event, "bundleId": bundle_id, "note": note,
                                        **extra})

    # --- the work of an install ----------------------------------------------------------

    async def _run_install(self, run: _Run) -> None:
        try:
            await self._fetch(run)
            artifacts = self.journal.doc["artifacts"]  # type: ignore[index]
            await self._verify(run, artifacts)
            await self._health(run)
            await self._finish(run)
        except InstallCancelled:
            await self._cancelled(run)
        except ChangeRefused as error:
            await self._fail(run, error.code, error.message)
        except NotAvailable as error:
            await self._fail(run, "not-available", sentence(str(error)))
        except OSError as error:
            if run.cancelled and run.stage != "activating":
                await self._cancelled(run)  # the transfer broke because it was stopped
            elif run.stage == "activating":
                await self._fail(run, "activation-failed", f"The active bundle was not changed: "
                                 f"{error.strerror or error}")
            else:
                await self._fail(run, "fetch-failed", f"A download failed: "
                                 f"{error.strerror or error}")
        except asyncio.CancelledError:
            raise  # the daemon is stopping: the journal stays as it is, recovery decides
        except Exception as error:  # noqa: BLE001 - nothing may leave the journal in a live state
            await self._fail(run, "internal-error", f"Unexpected error: {error}")
        finally:
            self._working = False

    def _checkpoint(self, run: _Run) -> None:
        if run.cancelled:
            raise InstallCancelled()

    async def _enter(self, run: _Run, state: str, **fields: Any) -> None:
        run.stage = state
        doc = self.journal.transition(state, **fields)
        await self.jobs.update(run.job, doc)
        await self.jobs.log(run.job, f"[nanomuck] {STAGE_LABELS[state]}")

    async def _fetch(self, run: _Run) -> None:
        if self.journal.state != "fetching":
            await self._enter(run, "fetching")
        else:
            run.stage = "fetching"
            await self.jobs.update(run.job, self.journal.doc or {})
        self._checkpoint(run)
        run.staging.mkdir(parents=True, exist_ok=True)
        # The exact bytes that were judged are what is kept: nothing is read from the feed again.
        atomic_write_text(run.staging / "manifest.json", run.manifest_bytes.decode("utf-8"))
        if run.signature_bytes is not None:
            atomic_write_text(run.staging / "manifest.json.sig",
                              run.signature_bytes.decode("utf-8"))
        fetched = await self.backend.fetch(run.spec, run.staging, _Progress(self, run))
        self._checkpoint(run)
        self.journal.update(artifacts=[_artifact_record(item) for item in fetched])

    def _staged_file(self, run: _Run, relative: str) -> Path:
        root = run.staging.resolve()
        target = (run.staging / relative).resolve()
        if root not in target.parents:
            raise ChangeRefused("artifact-outside-staging", f"The backend reported a file outside "
                                f"the staging folder ({relative}); the install is refused.")
        return target

    async def _verify(self, run: _Run, records: list[dict[str, Any]]) -> None:
        if self.journal.state != "verifying":
            await self._enter(run, "verifying")
        self._checkpoint(run)
        # the staged copy of the manifest and signature are the ones that were judged
        staged_manifest = self._read_staged_manifest(run.staging)
        if staged_manifest is None or staged_manifest.sha256 != run.manifest.sha256:
            raise ChangeRefused("staged-manifest-changed", "The staged manifest is not the one "
                                "that was verified; the install is refused.")
        try:
            staged_signature = (run.staging / "manifest.json.sig").read_bytes()
        except OSError:
            staged_signature = None
        verdict = verify_manifest(staged_manifest.data, staged_signature, self.keys,
                                  now=self._now(), verifier=self.verifier)
        if verdict.state != run.verdict.state or verdict.key_id != run.verdict.key_id:
            raise ChangeRefused("staged-signature-changed", "The staged signature no longer "
                                f"verifies as it did ({verdict.message}); the install is refused.")
        problems = await self._check_artifacts(run, records)
        if problems:
            code, message = problems[0]
            raise ChangeRefused(code, message + (
                "" if len(problems) == 1 else f" (and {len(problems) - 1} more problem"
                f"{'s' if len(problems) > 2 else ''}: " + " ".join(text for _, text in problems[1:])
                + ")"))
        self.journal.update(artifacts=records)

    async def _check_artifacts(self, run: _Run, records: list[dict[str, Any]]
                               ) -> list[tuple[str, str]]:
        problems: list[tuple[str, str]] = []
        wanted = {component.id: component for component in run.spec.components}
        seen: dict[str, dict[str, Any]] = {}
        for record in records:
            if record["component"] in seen:
                problems.append(("artifact-duplicate",
                                 f"The backend reported {record['component']} twice."))
            seen[record["component"]] = record
        for unexpected in sorted(set(seen) - set(wanted)):
            problems.append(("artifact-unexpected", f"The backend fetched {unexpected}, which the "
                             "manifest does not list."))
        for missing in sorted(set(wanted) - set(seen)):
            problems.append(("artifact-missing", f"{wanted[missing].label} was not fetched."))
        for component_id, component in wanted.items():
            record = seen.get(component_id)
            if record is None:
                continue
            expectation = component.expectation()
            if expectation is None:
                problems.append(("no-immutable-pin", f"{component.label} has nothing to verify "
                                 "against in the manifest."))
            elif expectation[0] == "digest":
                if not record.get("path"):
                    problems.append(("artifact-missing", f"{component.label} was reported without "
                                     "a file."))
                    continue
                target = self._staged_file(run, record["path"])
                try:
                    actual = await asyncio.to_thread(sha256_stream, target)
                except OSError:
                    problems.append(("artifact-missing", f"The staged file of {component.label} "
                                     "cannot be read."))
                    continue
                record.update(checked="sha256", actualSha256=actual, expected=expectation[1],
                              verified=actual == expectation[1])
                if actual != expectation[1]:
                    problems.append((
                        "digest-mismatch", f"{component.label}: the staged file has SHA-256 "
                        f"{actual[:16]}..., the signed manifest says {expectation[1][:16]}... The "
                        "download is not what was published."))
                elif record.get("sha256") and record["sha256"] != actual:
                    problems.append(("artifact-inconsistent", f"{component.label}: the backend "
                                     "reported a different digest than the staged file has."))
            else:
                reported = record.get("revision")
                record.update(checked="revision", expected=expectation[1], actualRevision=reported,
                              verified=reported == expectation[1])
                if reported != expectation[1]:
                    got = (reported or "nothing")[:20]
                    problems.append((
                        "revision-mismatch", f"{component.label}: the source resolved to {got}, "
                        f"the manifest pins {expectation[1][:20]}."))
        return problems

    async def _health(self, run: _Run) -> None:
        await self._enter(run, "health")
        self._checkpoint(run)
        probe = await self.backend.probe_installed()
        checks = ch.compatibility_checks(run.manifest, self._facts(probe, run.app_version))
        blocked = [check for check in checks if check.state == "blocked"]
        if blocked:
            raise ChangeRefused(_CHECK_CODES.get(blocked[0].id, "incompatible"),
                                blocked[0].message)
        report = await self.backend.health(run.spec)
        problems = _health_problems(run.spec, report)
        self.journal.update(
            compatibility={"state": ch.overall_compatibility(checks),
                           "checks": [check.as_dict() for check in checks]},
            health=_health_record(report, problems))
        if problems:
            raise ChangeRefused("health-failed", "The bundle failed its health check, so it was "
                                "not activated: " + " ".join(problems))

    async def _finish(self, run: _Run) -> None:
        self._checkpoint(run)
        if not run.activate:
            await self._staged(run, "Not activated, as requested. Activate it from the channel "
                               "list when you are ready.", [])
            return
        reasons = self.busy_reasons()
        if reasons:
            await self._staged(run, "Verified and healthy, but not activated: " + " ".join(reasons)
                               + " Activate it when nothing is running.", reasons)
            return
        await self._activate_run(run)

    async def _staged(self, run: _Run, message: str, reasons: list[str]) -> None:
        doc = self.journal.transition("done", outcome="staged", resumable=True,
                                      deferred={"message": message, "reasons": reasons})
        await self.jobs.log(run.job, f"[nanomuck] {message}")
        await self.jobs.finish(run.job, doc)

    async def _activate_run(self, run: _Run) -> None:
        await self._enter(run, "activating", target=run.bundle_id)
        try:
            outcome = await self._switch(
                run.spec, accept=(run.manifest, run.signature_bytes), reason="install",
                channel=run.admission.channel, unverified=run.admission.unverified,
                verdict=run.verdict)
        except ChangeRefused as error:
            if error.code != "busy":
                raise
            # something started while the bundle was being checked: it waits, verified, until
            # nothing is running (the pointer was not moved)
            await self._staged(run, "Verified and healthy, but not activated: "
                               + " ".join(error.reasons) + " Activate it when nothing is running.",
                               error.reasons)
            return
        doc = self.journal.transition("done", outcome="activated", resumable=False,
                                      activation=outcome)
        shutil.rmtree(run.staging, ignore_errors=True)
        await self.jobs.log(run.job, f"[nanomuck] Bundle {run.bundle_id} is now active.")
        await self.jobs.finish(run.job, doc)
        await self._publish("toolchain.changed", **outcome)

    async def _cancelled(self, run: _Run) -> None:
        doc = self.journal.transition("cancelled", failedAt=run.stage, error=None)
        shutil.rmtree(run.staging, ignore_errors=True)
        self._write_history_only("cancelled", run.bundle_id, "Cancelled by the user.",
                                 stage=run.stage)
        await self.jobs.log(run.job, "[nanomuck] Cancelled; nothing was changed.")
        await self.jobs.finish(run.job, doc)

    async def _fail(self, run: _Run, code: str, message: str) -> None:
        rolled_back = code == "activation-health-failed"
        doc = self.journal.transition(
            "failed", failedAt=run.stage, rolledBack=rolled_back,
            error={"code": code, "message": message})
        shutil.rmtree(run.staging, ignore_errors=True)
        # recorded beside the active bundle, which stays what it was (a rollback put it back)
        self._write_history_only("failed", run.bundle_id, message[:300], code=code,
                                 stage=run.stage, rolledBack=rolled_back)
        await self.jobs.log(run.job, f"[nanomuck] {message}")
        await self.jobs.finish(run.job, doc)

    def _cancel_by_job(self, job_id: str) -> Job | None:
        run = self._runs.get(job_id)
        if (run is None or (run.task is not None and run.task.done())
                or run.stage not in {"queued", "fetching", "verifying", "health"}):
            return None  # unknown, finished, or past the point where it can stop (activating)
        run.cancelled = True
        asyncio.ensure_future(self.jobs.log(run.job, "[nanomuck] Cancellation requested"))
        return None

    async def cancel(self, job_id: str) -> Job | None:
        return await self.jobs.cancel(job_id)

    async def wait(self, job_id: str) -> Job | None:
        run = self._runs.get(job_id)
        if run is not None and run.task is not None:
            await asyncio.shield(run.task)
        return self.jobs.get(job_id)

    # --- the one pointer swap -----------------------------------------------------------------

    async def _switch(self, spec: BundleSpec, *, reason: str,
                      accept: tuple[Manifest, bytes | None] | None = None,
                      channel: str | None = None, unverified: bool = False,
                      verdict: SignatureVerdict | None = None,
                      rollback: bool = True) -> dict[str, Any]:
        """Make ``spec`` the active bundle. While the pointer is being settled ``switching`` holds
        back runs that resolve a toolchain; the last look at what is running is taken after that,
        so a run that began before is seen and one that begins later waits. Then: remember the
        bundle (``accept``), move the pointer (one atomic step), check the new bundle, and either
        record it as active (the bundle it replaced is the last known good when it was healthy) or
        put the previous bundle back."""
        target = spec.manifest.id
        self.switching = True
        try:
            reasons = self.busy_reasons()
            if reasons:
                raise ChangeRefused(
                    "busy", "The toolchain is not changed while anything is running: "
                    + " ".join(reasons) + " Wait for it to finish, then try again.",
                    reasons=reasons)
            before = await self.backend.current()
            before_spec: BundleSpec | None = None
            lkg_candidate: str | None = None
            if before and before != target:
                manifest = self.manifest_of_installed(before)
                if manifest is not None:
                    before_spec = BundleSpec.of(manifest)
                    if not _health_problems(before_spec, await self.backend.health(before_spec)):
                        lkg_candidate = before
            if accept is not None:
                self._accept(*accept)
            try:
                await self.backend.activate(spec)
            except NotAvailable:
                raise
            except OSError as error:
                # the swap failed: whatever the pointer says now, put the previous bundle back
                if rollback and before_spec is not None and await self.backend.current() != before:
                    await self.backend.activate(before_spec)
                raise ChangeRefused(
                    "activation-failed", f"Bundle {target} could not be activated and "
                    f"{before or 'the previous toolchain'} is still active: "
                    f"{error.strerror or error}") from error
            problems = _health_problems(spec, await self.backend.health(spec))
            if problems:
                if rollback and before_spec is not None:
                    await self.backend.activate(before_spec)
                    self._write_history_only("rollback", target, "The new bundle failed its "
                                             f"health check; {before} was put back.")
                    raise ChangeRefused(
                        "activation-health-failed", f"Bundle {target} was activated and failed "
                        f"its health check, so {before} was put back: " + " ".join(problems))
                raise ChangeRefused("health-failed-after-switch", f"Bundle {target} was "
                                    "activated and fails its health check: " + " ".join(problems))
        finally:
            self.switching = False
        return self._record_activation(
            self._read_state(), spec.manifest, before=before, lkg=lkg_candidate, reason=reason,
            channel=channel, unverified=unverified, verdict=verdict)

    def _record_activation(self, state: dict[str, Any], manifest: Manifest, *,
                           before: str | None, lkg: str | None, reason: str,
                           channel: str | None = None, unverified: bool = False,
                           verdict: SignatureVerdict | None = None) -> dict[str, Any]:
        target = manifest.id
        state["previous"] = before if before and before != target else state["previous"]
        if reason == "restore":
            state["lastKnownGood"] = target
        elif lkg is not None:
            state["lastKnownGood"] = lkg
        state["active"] = target
        meta = state["bundles"].get(target, {})
        meta.setdefault("installedAt", utc_text(self._now()))
        meta.update(manifestSha256=manifest.sha256, channel=channel or manifest.channel,
                    unverified=unverified or bool(meta.get("unverified")))
        if verdict is not None:
            meta["signature"] = {"state": verdict.state, "keyId": verdict.key_id}
        state["bundles"][target] = meta
        self._write_state(state, event={"event": reason, "bundleId": target, "from": before,
                                        "to": target})
        return {"active": target, "previous": state["previous"],
                "lastKnownGood": state["lastKnownGood"], "reason": reason}

    def _accept(self, manifest: Manifest, signature: bytes | None) -> None:
        """Keep the verified manifest (and the signature it was accepted with) so that the bundle
        stays known to the resolver and can be judged again later."""
        atomic_write_text(self.accepted_dir / f"{manifest.id}.json", json_text(manifest.data))
        sidecar = self.accepted_dir / f"{manifest.id}.json.sig"
        if signature is not None:
            atomic_write_text(sidecar, signature.decode("utf-8"))
        else:
            try:
                sidecar.unlink()
            except OSError:
                pass

    # --- activate and restore ------------------------------------------------------------------

    async def activate(self, bundle_id: str, *, app_version: str | None = None) -> dict[str, Any]:
        """Make an installed (or staged) bundle the active one. Nothing is changed when anything
        is running, when the bundle is not installed, cannot work here or fails its health check."""
        await self.ensure_recovered()
        self._claim()
        try:
            probe = await self.backend.probe_installed()
            if not probe.available:
                raise ChangeRefused("runtime-unavailable", sentence(
                    probe.reason or "The managed runtime is not available"))
            installed = {bundle.bundle_id: bundle for bundle in probe.bundles}
            active = await self.backend.current()
            if bundle_id == active:
                return {"changed": False, "active": active, "reason": "already-active",
                        "message": f"Bundle {bundle_id} is already the active bundle."}
            if self.backend.install_blocked:  # one toolchain: another cannot be switched to
                raise NotAvailable(self.backend.install_blocked)
            self._require_idle()
            doc = self.journal.doc
            staged = bool(doc and doc["bundleId"] == bundle_id and doc["state"] == "done"
                          and doc.get("outcome") == "staged")
            if bundle_id not in installed and not staged:
                known = self.known_manifests().get(bundle_id)
                if known is None and not any(
                        item.bundle_id == bundle_id for item in ch.inspect_feed(
                            self.feed, self.keys, now=self._now(), verifier=self.verifier)):
                    raise UnknownBundle(f"No toolchain bundle named {bundle_id} is known.")
                raise ChangeRefused("not-installed", f"Bundle {bundle_id} is not installed here. "
                                    "Install it first.")
            if bundle_id in installed:
                manifest = self.manifest_of_installed(bundle_id)
                if manifest is None:
                    raise ChangeRefused("manifest-unknown", f"This app has no manifest for the "
                                        f"installed bundle {bundle_id}, so it cannot check it.")
                spec = BundleSpec.of(manifest)
                checks = ch.compatibility_checks(manifest, self._facts(probe, app_version))
                blocked = [check for check in checks if check.state == "blocked"]
                if blocked:
                    raise ChangeRefused(_CHECK_CODES.get(blocked[0].id, "incompatible"),
                                        blocked[0].message)
                problems = _health_problems(spec, await self.backend.health(spec))
                if problems:
                    raise ChangeRefused("health-failed", f"Bundle {bundle_id} fails its health "
                                        "check, so it was not activated: " + " ".join(problems))
                meta = self._read_state()["bundles"].get(bundle_id, {})
                result = await self._switch(spec, reason="activate",
                                            channel=meta.get("channel"),
                                            unverified=bool(meta.get("unverified")))
            else:
                result = await self._activate_staged(doc or {}, app_version)
        finally:
            self._working = False
        await self._publish("toolchain.changed", **result)
        return {"changed": True, **result}

    async def _activate_staged(self, doc: dict[str, Any], app_version: str | None
                               ) -> dict[str, Any]:
        """Activate a bundle that was installed without activation (or whose activation waited):
        the staged copy is verified again, health is checked again, then the pointer moves."""
        staging = self.staging_root / doc.get("stagingDir", doc["id"])
        manifest = self._read_staged_manifest(staging)
        if manifest is None:
            raise ChangeRefused("staging-missing", "The staged files are gone; install the bundle "
                                "again.")
        try:
            signature = (staging / "manifest.json.sig").read_bytes()
        except OSError:
            signature = None
        verdict = verify_manifest(manifest.data, signature, self.keys, now=self._now(),
                                  verifier=self.verifier)
        admission = ch.admit(manifest, verdict, allow_unverified=bool(doc.get("unverified")))
        if not admission.allowed:
            raise ChangeRefused(admission.code, admission.message)
        spec = BundleSpec.of(manifest)
        run = _StagedRun(self, manifest, spec, staging, doc)
        self.journal.transition("verifying", note="Verified again before activation.")
        records = [dict(item) for item in doc.get("artifacts", [])]
        problems = await self._check_artifacts(run, records)  # type: ignore[arg-type]
        if problems:
            self.journal.transition("failed", failedAt="verifying", error={
                "code": problems[0][0], "message": problems[0][1]})
            shutil.rmtree(staging, ignore_errors=True)
            raise ChangeRefused(*problems[0])
        self.journal.transition("health")
        probe = await self.backend.probe_installed()
        blocked = [check for check in ch.compatibility_checks(manifest,
                                                              self._facts(probe, app_version))
                   if check.state == "blocked"]
        report = await self.backend.health(spec)
        health = _health_problems(spec, report)
        self.journal.update(health=_health_record(report, health))
        if blocked or health:
            message = blocked[0].message if blocked else " ".join(health)
            self.journal.transition("failed", failedAt="health", error={
                "code": "health-failed", "message": message})
            shutil.rmtree(staging, ignore_errors=True)
            raise ChangeRefused("health-failed", "The staged bundle failed its checks: " + message)
        self.journal.transition("activating", target=manifest.id)
        try:
            result = await self._switch(spec, accept=(manifest, signature), reason="activate",
                                        channel=admission.channel,
                                        unverified=admission.unverified, verdict=verdict)
        except ChangeRefused as error:
            self.journal.transition("failed", failedAt="activating", rolledBack=error.code ==
                                    "activation-health-failed",
                                    error={"code": error.code, "message": error.message})
            shutil.rmtree(staging, ignore_errors=True)
            raise
        self.journal.transition("done", outcome="activated", resumable=False, activation=result)
        shutil.rmtree(staging, ignore_errors=True)
        return result

    async def restore(self) -> dict[str, Any]:
        """Put the last known good bundle back. Refused while anything runs, and when there is
        nothing to put back (no earlier bundle, or the active one already is it)."""
        await self.ensure_recovered()
        self._claim()
        try:
            self._require_idle()
            probe = await self.backend.probe_installed()
            installed = {bundle.bundle_id: bundle for bundle in probe.bundles}
            active = await self.backend.current()
            recorded = self._read_state()["lastKnownGood"]  # before the record is reconciled
            state = await self._reconciled(active, set(installed))
            target = state["lastKnownGood"]
            if not target:
                if recorded and recorded not in installed:
                    raise ChangeRefused(
                        "nothing-to-restore", f"The last known good bundle {recorded} is no "
                        "longer installed, so there is nothing to put back.")
                raise ChangeRefused("nothing-to-restore", "There is no earlier bundle to restore: "
                                    "no bundle has been replaced since this app started "
                                    "recording.")
            if target == active:
                raise ChangeRefused("nothing-to-restore", f"Bundle {target} is the last known "
                                    "good and is already active.")
            manifest = self.manifest_of_installed(target)
            if manifest is None or target not in installed:
                raise ChangeRefused("nothing-to-restore", f"The last known good bundle {target} "
                                    "is no longer installed.")
            spec = BundleSpec.of(manifest)
            problems = _health_problems(spec, await self.backend.health(spec))
            if problems:
                raise ChangeRefused("health-failed", f"The last known good bundle {target} fails "
                                    "its health check, so it was not restored: "
                                    + " ".join(problems))
            result = await self._switch(spec, reason="restore", rollback=False)
        finally:
            self._working = False
        await self._publish("toolchain.changed", **result)
        return {"changed": True, **result}


class _StagedRun:
    """The little of a run that artifact verification needs, for a staged bundle activated later."""

    def __init__(self, manager: ToolchainManager, manifest: Manifest, spec: BundleSpec,
                 staging: Path, doc: dict[str, Any]) -> None:
        self.manifest, self.spec, self.staging = manifest, spec, staging
        self.bundle_id = manifest.id
        self.stage = "verifying"


def _artifact_record(item: FetchedArtifact) -> dict[str, Any]:
    return {"component": item.component, "name": item.name, "path": item.path, "size": item.size,
            "sha256": item.sha256, "revision": item.revision, "verified": False, "checked": None}


def _health_problems(spec: BundleSpec, report: HealthReport) -> list[str]:
    """What is wrong with a bundle according to its health report: the backend's failed checks and
    every tool that reports a version other than the manifest's."""
    problems = [check.message for check in report.checks if check.ok is False]
    if not report.ok and not problems:
        problems.append("The health check failed.")
    for tool in spec.manifest.data["tools"]:
        if tool["external"]:
            continue
        reported = report.tools.get(tool["id"], None)
        if reported is None:
            problems.append(f"{tool['id']} did not report a version.")
        elif reported != tool["version"]:
            problems.append(f"{tool['id']} reports {reported}, the manifest says "
                            f"{tool['version']}.")
    return problems


def _health_record(report: HealthReport, problems: list[str]) -> dict[str, Any]:
    """The health report as the journal keeps it. ``ok`` is the engine's verdict (the backend's
    checks and the version every tool reports), ``backendOk`` is what the backend said alone."""
    return {**report.as_dict(), "ok": not problems, "backendOk": report.ok,
            "problems": list(problems)}


def _recommended(members: list[dict[str, Any]]) -> str | None:
    """The bundle a channel suggests: the newest tested one that can be used here."""
    for entry in members:  # already ordered released first, newest first
        if entry["tested"] and entry["compatibility"]["state"] != "incompatible" \
                and entry["status"] in {"released", "candidate"}:
            return entry["id"]
    return None


def _reverse_text(text: str) -> list[int]:
    return [-ord(char) for char in text]


def _journal_view(doc: dict[str, Any] | None) -> dict[str, Any] | None:
    """The install journal as the window shows it (no staging paths)."""
    if doc is None:
        return None
    keys = ("id", "bundleId", "state", "outcome", "channel", "unverified", "activate", "startedAt",
            "updatedAt", "finishedAt", "resumable", "interruptedAt", "rolledBack", "error",
            "progress", "artifacts", "compatibility", "health", "deferred", "signature",
            "previousActive", "failedAt", "history")
    view = {key: doc.get(key) for key in keys}
    view["artifacts"] = [{k: v for k, v in item.items() if k != "path"}
                         for item in doc.get("artifacts", [])]
    view["label"] = STAGE_LABELS.get(doc["state"], doc["state"])
    return view
