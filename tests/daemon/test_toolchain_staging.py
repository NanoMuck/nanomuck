"""TC-3 (channels) and TC-4 (staged install, atomic activation, last known good), and the TC-8
scenarios (a) to (i), at source level (evidence class S).

Nothing here installs anything on this machine. ``FakeBackend`` is a small on-disk runtime inside
``tmp_path``, a local directory (``fixtures/toolchains/update_server.py``) is the "update server",
and every signing key is generated inside the test (the app's own trusted key list is empty). The
real backend of this release only reads and is tested as such. Each TC-8 test is named for the
scenario it proves:

    (a) a project pinned to A reopens and reruns after B is installed and activated
    (b) an invalid signature is refused, nothing staged is activated
    (c) an invalid digest is refused
    (d) a pin to a bundle that is not installed names the exact version and the options
    (e) an interrupted download resumes or is cleaned, the active bundle is untouched
    (f) an incompatible combination is refused or labelled
    (g) a change while a build is active is refused with the reason
    (h) a failed health check after staging leaves the previous bundle active, recorded
    (i) the last known good bundle is restored after a bad activation
"""

from __future__ import annotations

import asyncio
import importlib.util
import json
import os
import shutil
import sys
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from nanomuckd.events import EventHub
from nanomuckd.flows import FlowFailed
from nanomuckd.jobs import FlowJobManager
from nanomuckd.models import Job
from nanomuckd.projects import ProjectService
from nanomuckd.toolchains import channels as ch
from nanomuckd.toolchains import journal as jr
from nanomuckd.toolchains import lock as lockmod
from nanomuckd.toolchains import manifest as mf
from nanomuckd.toolchains import signing as sg
from nanomuckd.toolchains.api import build_router
from nanomuckd.toolchains.backend import (
    NOT_AVAILABLE,
    BundleSpec,
    FakeBackend,
    FetchFailed,
    InstallCancelled,
    NotAvailable,
    SimulatedCrash,
    WslRuntimeBackend,
    components_of,
)
from nanomuckd.toolchains.resolve import EnvironmentResolver, ToolchainRefused
from nanomuckd.toolchains.staging import ChangeRefused, ToolchainManager
from test_toolchains import REAL_TOOLS, FakeRuntime, InstantAdapter, good_manifest, tool

APP = "0.4.0-alpha.5"
DAEMON = "0.4.0-alpha.5"
HOST = "windows-x64"
FIXED = datetime(2026, 11, 23, 12, 0, 0, tzinfo=UTC)
BUSY = "A chip build (ASIC flow) is running."


# ---------------------------------------------------------------------------------------
# The update server (fixtures/toolchains/update_server.py), the machine and the people using it
# ---------------------------------------------------------------------------------------


def _load_update_server() -> Any:
    """The fixture module, loaded by path: ``fixtures`` holds data folders, not a package."""
    path = Path(__file__).parent / "fixtures" / "toolchains" / "update_server.py"
    spec = importlib.util.spec_from_file_location("toolchain_update_server", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


_FIXTURE = _load_update_server()
SigningKey, UpdateServer = _FIXTURE.SigningKey, _FIXTURE.UpdateServer
payload, sha, trusted_keys = _FIXTURE.payload, _FIXTURE.sha, _FIXTURE.trusted_keys


class Server(UpdateServer):
    """The update server with the one kind of bundle these tests publish: a Verilator and a
    KLayout artifact pinned by digest, every other tool pinned by a commit."""

    def bundle(self, bundle_id: str, *, klayout: str = "0.30.7", channel: str = "lts",
               status: str = "candidate", created: str = "2026-11-23T12:00:00Z",
               compat: list[str] | None = None, base: str = "Ubuntu-24.04", generation: int = 1,
               platforms: list[str] | None = None, size: int = 96 * 1024, sign: bool = True,
               key: Any = None) -> dict[str, Any]:
        files = {"verilator_5.020-1_amd64.deb": payload(bundle_id, "verilator", size),
                 f"klayout-{klayout}.tar.gz": payload(bundle_id, "klayout", size)}
        data = good_manifest(id=bundle_id, channel=channel, status=status, createdAt=created)
        data["runtime"] = {"platform": "wsl2", "base": base, "generation": generation}
        data["platforms"] = platforms or [HOST]
        deb, tarball = "verilator_5.020-1_amd64.deb", f"klayout-{klayout}.tar.gz"
        data["tools"][0] = tool("verilator", "5.020", None, {
            "kind": "apt", "url": f"http://archive.example/pool/v/{deb}",
            "ref": "5.020-1", "revision": None, "digest": sha(files[deb])})
        data["tools"][4] = tool("klayout", klayout, None, {
            "kind": "release-asset", "url": f"https://releases.example/{tarball}",
            "ref": klayout, "revision": None, "digest": sha(files[tarball])})
        if compat is not None:
            data["compatibility"] = compat
        assert mf.validate_manifest(data) == [], mf.validate_manifest(data)
        manifest = mf.Manifest(data, mf.sha256_json(data), f"{bundle_id}.json")
        revisions = {item.id: item.revision for item in components_of(manifest) if not item.digest}
        self.publish(data, files, revisions, sign=sign, key=key)
        return data


class FollowingRuntime(FakeRuntime):
    """The runtime the resolver detects: it answers for whichever bundle the backend has active."""

    def __init__(self, backend: FakeBackend, variants: dict[str, dict[str, str]]) -> None:
        super().__init__()
        self.backend, self.variants = backend, variants

    async def tool_version(self, executable: str) -> str | None:
        self.calls.append(executable)
        return (self.variants.get(await self.backend.current() or "") or {}).get(executable)


class Swapping(FakeBackend):
    """A hostile download: the staged manifest is replaced after it was judged."""

    async def fetch(self, bundle, staging_dir, progress):  # type: ignore[no-untyped-def]
        artifacts = await super().fetch(bundle, staging_dir, progress)
        path = staging_dir / "manifest.json"
        data = json.loads(path.read_text(encoding="utf-8"))
        data["title"] = "Swapped after it was verified"
        path.write_text(json.dumps(data), encoding="utf-8")
        return artifacts


class Lab:
    """One machine: an update server, a runtime, the engine, a resolver and some projects."""

    def __init__(self, tmp_path: Path, *, backend_class: type[FakeBackend] = FakeBackend,
                 keys: sg.TrustedKeys | None = None) -> None:
        self.tmp = tmp_path
        self.key = SigningKey("release-test")
        self.server = Server(tmp_path / "server", self.key)
        self.runtime_dir, self.home = tmp_path / "runtime", tmp_path / "home"
        (tmp_path / "work").mkdir()
        self.busy: list[str] = []
        self.variants: dict[str, dict[str, str]] = {}
        self.events = EventHub()
        self.projects = ProjectService()
        self.registry: dict[str, Any] = {}
        self.backend = backend_class(self.runtime_dir, self.server.root, chunk_size=32 * 1024)
        self.manager = self._manager(keys or trusted_keys(self.key))
        self.runtime = FollowingRuntime(self.backend, self.variants)
        self.resolver = EnvironmentResolver(
            self.runtime, self.projects, manifests=self.manager.manifest_source(),
            cache_seconds=0.0, now=lambda: FIXED, daemon_version=DAEMON)
        self.resolver.bundles = self.manager

    def _manager(self, keys: sg.TrustedKeys) -> ToolchainManager:
        return ToolchainManager(
            self.backend, ch.DirectoryFeed(self.server.manifests), home=self.home, keys=keys,
            activity=lambda: list(self.busy), events=self.events,
            manifest_dirs=[self.server.manifests], daemon_version=DAEMON, host_platform=HOST,
            now=lambda: FIXED)

    def restart(self) -> None:
        """The daemon stops and starts again: a new engine over the same runtime and home."""
        self.backend = type(self.backend)(self.runtime_dir, self.server.root, chunk_size=32 * 1024)
        self.manager = self._manager(self.manager.keys)
        self.runtime.backend = self.backend
        self.resolver.bundles = self.manager
        self.resolver.manifests = self.manager.manifest_source()

    def bundle(self, bundle_id: str, *, klayout: str = "0.30.7", **options: Any) -> dict[str, Any]:
        self.variants[bundle_id] = dict(REAL_TOOLS, klayout=f"KLayout {klayout}")
        return self.server.bundle(bundle_id, klayout=klayout, **options)

    def project(self, name: str) -> Any:
        return self.projects.create(str(self.tmp / "work"), name, "counter")

    def lock_file(self, project: Any) -> Path:
        return Path(project.descriptorPath).parent / lockmod.LOCK_NAME

    async def install(self, bundle_id: str, **options: Any) -> tuple[Job, dict[str, Any] | None]:
        job = await self.manager.install(bundle_id, **options)
        done = await self.manager.wait(job.id)
        assert done is not None
        return done, self.manager.journal.read()

    def client(self) -> httpx.AsyncClient:
        app = FastAPI()
        app.include_router(build_router(
            self.runtime, self.projects, resolver=self.resolver, manager=self.manager,
            project_busy=lambda root: False, events=self.events, job_registry=self.registry))
        return httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://testserver")

    def builds(self) -> FlowJobManager:
        manager = FlowJobManager(InstantAdapter(), EventHub(), self.projects,  # type: ignore[arg-type]
                                 [("lint", "Lint")])
        manager.environment = self.resolver
        return manager

    async def run(self, project: Any) -> dict[str, Any]:
        """Start a build of the project and read the environment it recorded."""
        builds = self.builds()
        job = await builds.create(project)
        await builds.wait(job.id)
        record = Path(project.root) / ".wafersmith" / "runs" / job.id / "environment.json"
        return json.loads(record.read_text(encoding="utf-8"))

    def pointer(self) -> bytes:
        return (self.runtime_dir / "pointer.json").read_bytes()

    def state(self) -> dict[str, Any]:
        return json.loads((self.home / "state.json").read_text(encoding="utf-8"))

    def staged(self) -> list[str]:
        folder = self.home / "staging"
        return sorted(item.name for item in folder.iterdir()) if folder.is_dir() else []


def bundle_entry(report: dict[str, Any], bundle_id: str) -> dict[str, Any]:
    for group in report["channels"]:
        for entry in group["bundles"]:
            if entry["id"] == bundle_id:
                return entry
    raise AssertionError(f"{bundle_id} is not in the report")


def drain(queue: asyncio.Queue) -> list[Any]:
    events = []
    while True:
        try:
            events.append(queue.get_nowait())
        except asyncio.QueueEmpty:
            return events


def tree(root: Path) -> dict[str, bytes]:
    return {path.relative_to(root).as_posix(): path.read_bytes()
            for path in sorted(root.rglob("*")) if path.is_file()
            and ".wafersmith" not in path.relative_to(root).parts}


# ---------------------------------------------------------------------------------------
# Authenticity: Ed25519 over the canonical manifest bytes
# ---------------------------------------------------------------------------------------

RFC_VECTORS = [
    ("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", "",
     "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e3970"
     "1cf9b46bd25bf5f0595bbe24655141438e7a100b"),
    ("3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c", "72",
     "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613"
     "d0f11d8c387b2eaeb4302aeeb00d291612bb0c00"),
]


def test_the_verifier_is_rfc_8032_and_refuses_what_is_malformed_or_malleable() -> None:
    for public, message, signature in RFC_VECTORS:
        key, text, sig = bytes.fromhex(public), bytes.fromhex(message), bytes.fromhex(signature)
        assert sg.ed25519_verify(key, text, sig)
        assert not sg.ed25519_verify(key, text + b"x", sig)
        assert not sg.ed25519_verify(key, text, sig[:-1] + bytes([sig[-1] ^ 1]))
        reduced = int.from_bytes(sig[32:], "little")
        assert not sg.ed25519_verify(key, text, sig[:32] + (reduced + sg.GROUP_ORDER).to_bytes(
            32, "little"))  # S not reduced: a second valid-looking signature of the same message
    key, text, sig = (bytes.fromhex(item) for item in RFC_VECTORS[0])
    assert not sg.ed25519_verify(key[:31], text, sig) and not sg.ed25519_verify(key, text, sig[:63])
    assert not sg.ed25519_verify(b"\xff" * 32, text, sig)  # not a point
    assert not sg.ed25519_verify(key, text, b"\xff" * 32 + sig[32:])


def test_the_verifier_agrees_with_cryptography_when_it_is_installed() -> None:
    primitives = pytest.importorskip("cryptography.hazmat.primitives.asymmetric.ed25519")
    from cryptography.hazmat.primitives import serialization

    for size in (0, 1, 31, 500):
        private = primitives.Ed25519PrivateKey.generate()
        public = private.public_key().public_bytes(serialization.Encoding.Raw,
                                                   serialization.PublicFormat.Raw)
        message = os.urandom(size)
        assert sg.ed25519_verify(public, message, private.sign(message))
        assert not sg.ed25519_verify(public, message + b"!", private.sign(message))


def test_a_signature_is_a_verdict_on_the_canonical_manifest_and_a_trusted_key() -> None:
    key, stranger = SigningKey("release-test"), SigningKey("stranger")
    keys, data = trusted_keys(key), good_manifest()
    document = key.signature_file(data).encode("utf-8")
    valid = sg.verify_manifest(data, document, keys, now=FIXED)
    assert valid.valid and valid.key_id == "release-test" and valid.code == "ok"
    reordered = dict(reversed(list(data.items())))  # canonical bytes: key order never matters
    assert sg.verify_manifest(reordered, document, keys, now=FIXED).valid
    assert sg.verify_manifest(data, None, keys, now=FIXED).state == "missing"
    edited = sg.verify_manifest({**data, "title": "Edited"}, document, keys, now=FIXED)
    assert (edited.state, edited.code) == ("invalid", "bad-signature")
    bound = key.signature_file(data, bind=True).encode("utf-8")
    assert sg.verify_manifest({**data, "title": "Edited"}, bound, keys, now=FIXED).code == \
        "manifest-mismatch"
    unknown = sg.verify_manifest(data, stranger.signature_file(data).encode(), keys, now=FIXED)
    assert (unknown.state, unknown.code) == ("untrusted", "unknown-key")
    impostor = SigningKey("release-test")  # a trusted key id, another key
    forged = sg.verify_manifest(data, impostor.signature_file(data).encode(), keys, now=FIXED)
    assert (forged.state, forged.code) == ("invalid", "bad-signature")
    for raw, why in ((b"", "not valid JSON"), (b"[]", "JSON object"),
                     (b'{"schemaVersion": 1}', "algorithm"),
                     (document.replace(b'"keyId"', b'"extra": 1, "keyId"'), "unknown fields"),
                     (b"x" * 9000, "larger than 8 KiB")):
        verdict = sg.verify_manifest(data, raw, keys, now=FIXED)
        assert verdict.state == "invalid" and why in verdict.message, (raw[:20], verdict)
    calls: list[int] = []

    def broken(public: bytes, message: bytes, signature: bytes) -> bool:
        calls.append(1)
        raise RuntimeError("a verifier that fails is a signature that does not verify")

    assert sg.verify_manifest(data, document, keys, now=FIXED, verifier=broken).state == "invalid"
    assert calls == [1]


@pytest.mark.parametrize("changes,code", [
    ({"status": "revoked"}, "revoked-key"),
    ({"notAfter": "2026-01-01T00:00:00Z"}, "key-expired"),
    ({"notBefore": "2027-01-01T00:00:00Z"}, "key-not-yet-valid"),
    ({"channels": ["preview"]}, "key-not-for-channel"),
])
def test_a_key_that_is_revoked_expired_early_or_for_another_channel_is_untrusted(
        changes: dict[str, Any], code: str) -> None:
    key, data = SigningKey("release-test"), good_manifest()  # an lts manifest
    verdict = sg.verify_manifest(data, key.signature_file(data).encode(),
                                 trusted_keys(key, **changes), now=FIXED)
    assert (verdict.state, verdict.code) == ("untrusted", code)


def test_the_trusted_key_list_fails_closed_and_the_shipped_one_is_empty() -> None:
    shipped = sg.load_trusted_keys()
    assert shipped.keys == {} and shipped.problems == []
    assert "release infrastructure" in shipped.note and "empty" in shipped.note
    # the installer carries the list beside the module that reads it (PyInstaller --add-data), so
    # a packaged daemon reads the same file; a build that lost it would trust nothing, not all
    script = (Path(__file__).resolve().parents[2] / "scripts" / "build-windows.ps1").read_text(
        encoding="utf-8")
    assert "toolchains\\trusted-keys.json');nanomuckd/toolchains" in script
    assert sg.trusted_keys_path() == Path(sg.__file__).with_name("trusted-keys.json")
    good = SigningKey("one")
    document = {"schemaVersion": 1, "keys": [
        good.entry(), good.entry(), SigningKey("two").entry(publicKey="not base64!"),
        SigningKey("three").entry(channels=[]), {"id": "four"}]}
    parsed = sg.parse_trusted_keys(json.dumps(document).encode())
    assert parsed.keys == {}  # a duplicated id trusts neither entry; a bad entry is dropped
    assert len(parsed.problems) == 4 and any("appears 2 times" in item for item in parsed.problems)
    for raw in (b"", b"{", b"[]", b'{"schemaVersion": 2, "keys": []}', b"x" * (300 * 1024)):
        broken = sg.parse_trusted_keys(raw)
        assert broken.keys == {} and broken.problems
    missing = sg.load_trusted_keys(Path("does-not-exist") / "keys.json")
    assert missing.keys == {} and "no signature can be accepted" in missing.problems[0]


# ---------------------------------------------------------------------------------------
# The journal
# ---------------------------------------------------------------------------------------


def test_the_journal_writes_each_state_to_disk_and_refuses_an_impossible_move(
        tmp_path: Path) -> None:
    path = tmp_path / jr.JOURNAL_NAME
    journal = jr.InstallJournal(path, now=lambda: FIXED)
    assert journal.read() is None
    journal.begin(bundleId="lts-b")
    for state in ("fetching", "verifying", "health", "activating"):
        journal.transition(state)
        assert json.loads(path.read_text(encoding="utf-8"))["state"] == state  # before the work
        if state == "fetching":
            with pytest.raises(jr.JournalError):
                journal.transition("activating")  # a state cannot be skipped
    journal.transition("done", outcome="activated")
    with pytest.raises(jr.JournalError):
        journal.transition("fetching")  # a finished install is final
    assert [item["state"] for item in json.loads(path.read_text("utf-8"))["history"]] == [
        "queued", "fetching", "verifying", "health", "activating", "done"]
    assert [item.name for item in tmp_path.iterdir()] == [jr.JOURNAL_NAME]  # no temporary file


def test_a_journal_that_is_not_one_is_moved_aside_and_nothing_is_resumed(tmp_path: Path) -> None:
    path = tmp_path / jr.JOURNAL_NAME
    path.write_text("{ not a journal", encoding="utf-8")
    journal = jr.InstallJournal(path)
    assert journal.read() is None and journal.problems
    assert (tmp_path / "install-journal.corrupt-1.json").read_text("utf-8") == "{ not a journal"
    assert not path.exists()


# ---------------------------------------------------------------------------------------
# TC-8 (a): a project pinned to A keeps working after B is installed and activated
# ---------------------------------------------------------------------------------------


async def test_tc8_a_a_project_pinned_to_a_reopens_and_reruns_after_b_is_installed_and_activated(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    lab.bundle("lts-b", klayout="0.31.0", created="2026-12-01T00:00:00Z")
    done, journal = await lab.install("lts-a")
    assert done.status == "succeeded" and journal["outcome"] == "activated"
    one, two = lab.project("one"), lab.project("two")
    await lab.resolver.pin(one, "lts-a")
    first_two = await lab.resolver.pin(two, "lts-a")
    one_tree, lock_one = tree(Path(one.root)), lab.lock_file(one).read_bytes()
    assert (await lab.run(one))["tools"]["klayout"]["installed"]["version"] == "0.30.7"

    done, _ = await lab.install("lts-b")  # B is installed and becomes the active bundle
    assert done.status == "succeeded" and await lab.backend.current() == "lts-b"
    assert lab.backend.installed_ids() == ["lts-a", "lts-b"]  # A is retained

    # the daemon restarts, and the update source stops offering A: A is still installed and known
    lab.restart()
    for name in ("lts-a.json", "lts-a.json.sig"):
        (lab.server.manifests / name).unlink()
    kept = bundle_entry(await lab.manager.channels_report(), "lts-a")
    assert (kept["installed"], kept["retained"], kept["trust"]) == (True, True, "tested")

    # project one reopens: still pinned to A, judged by A's own tools, nothing rewritten
    status = await lab.resolver.lock_status(one)
    assert status["state"] == "pinned-matches" and status["bundle"]["id"] == "lts-a"
    assert status["bundle"]["known"] is True  # from the manifest that was accepted with A
    assert lab.lock_file(one).read_bytes() == lock_one and tree(Path(one.root)) == one_tree
    # ... and reruns on A's toolchain while B is active
    environment = await lab.run(one)
    assert environment["state"] == "pinned-matches" and environment["bundle"]["id"] == "lts-a"
    assert environment["tools"]["klayout"]["installed"]["version"] == "0.30.7"
    assert environment["toolchain"] == {"bundleId": "lts-a", "active": "lts-b", "retained": True,
                                        "installed": ["lts-a", "lts-b (active)"]}
    assert environment["verified"] is True and "kept installed beside" in environment["summary"]

    # project two is moved to B by the explicit pin route, and only that project
    async with lab.client() as api:
        moved = await api.post("/api/v1/projects/lock", json={
            "descriptorPath": two.descriptorPath, "bundleId": "lts-b",
            "expectedLockSha256": first_two["lockSha256"]})
    assert moved.status_code == 200 and moved.json()["bundle"]["id"] == "lts-b"
    assert moved.json()["state"] == "pinned-matches"
    assert lab.lock_file(one).read_bytes() == lock_one  # nobody else's lock moved
    after = await lab.run(two)
    assert after["bundle"]["id"] == "lts-b" and after["tools"]["klayout"]["installed"][
        "version"] == "0.31.0"
    assert (await lab.run(one))["bundle"]["id"] == "lts-a"  # and one still runs on A


async def test_a_new_project_pins_the_channel_default_and_no_install_ever_rewrites_a_lock(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    existing = lab.project("existing")
    await lab.install("lts-a")
    await lab.resolver.pin(existing, "lts-a")
    before = {name: tree(Path(item.root)) for name, item in (("existing", existing),)}
    await lab.install("lts-b")
    await lab.manager.activate("lts-a")
    await lab.manager.activate("lts-b")
    await lab.manager.restore()
    assert {name: tree(Path(item.root)) for name, item in (("existing", existing),)} == before
    assert (await lab.manager.channels_report())["newProjectDefault"] == "lts-a"
    fresh = lab.project("fresh")
    assert lab.resolver.pin_new_project(fresh) is True  # the default is the active bundle
    assert lockmod.read_lock(lab.lock_file(fresh)).lock["bundle"]["id"] == "lts-a"
    await lab.manager.activate("lts-b")
    newer = lab.project("newer")
    assert lab.resolver.pin_new_project(newer) is True
    assert lockmod.read_lock(lab.lock_file(newer)).lock["bundle"]["id"] == "lts-b"
    assert lockmod.read_lock(lab.lock_file(fresh)).lock["bundle"]["id"] == "lts-a"  # unchanged


# ---------------------------------------------------------------------------------------
# TC-8 (b): an invalid signature is refused and nothing staged is activated
# ---------------------------------------------------------------------------------------


@pytest.mark.parametrize("fault,code", [
    ("tampered-manifest", "bad-signature"), ("garbage-signature", "bad-signature"),
    ("impostor-key", "bad-signature"), ("signature-of-another-bundle", "bad-signature"),
    ("stranger-key", "untrusted-signature"),
])
async def test_tc8_b_an_invalid_signature_is_refused_and_nothing_staged_is_activated(
        tmp_path: Path, fault: str, code: str) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    await lab.install("lts-a")
    before = lab.pointer()
    lab.bundle("lts-b", klayout="0.31.0")
    if fault == "tampered-manifest":
        lab.server.edit("lts-b", title="Edited after it was signed")
    elif fault == "garbage-signature":
        (lab.server.manifests / "lts-b.json.sig").write_text("this is not a signature")
    elif fault == "impostor-key":
        lab.server.sign("lts-b", SigningKey("release-test"))  # a trusted id, another key
    elif fault == "signature-of-another-bundle":
        text = (lab.server.manifests / "lts-a.json.sig").read_text(encoding="utf-8")
        (lab.server.manifests / "lts-b.json.sig").write_text(text, encoding="utf-8")
    else:
        lab.server.sign("lts-b", SigningKey("stranger"))
    with pytest.raises(ChangeRefused) as refused:
        await lab.manager.install("lts-b")
    assert refused.value.code == code and refused.value.status == 409
    assert "refused" in refused.value.message
    assert ("fetch", "lts-b") not in lab.backend.calls  # not a byte was downloaded
    assert lab.staged() == [] and lab.pointer() == before
    assert await lab.backend.current() == "lts-a" and lab.backend.installed_ids() == ["lts-a"]
    entry = bundle_entry(await lab.manager.channels_report(), "lts-b")
    assert entry["tested"] is False and entry["install"]["allowed"] is False
    assert entry["trust"] in {"invalid-signature", "untrusted-signature"}
    assert entry["install"]["request"] is None
    async with lab.client() as api:  # the same refusal over the API
        answer = await api.post("/api/v1/toolchains/install", json={"bundleId": "lts-b"})
    assert answer.status_code == 409 and answer.json()["code"] == code
    assert "refused" in answer.json()["detail"]


async def test_tc8_b_a_manifest_swapped_after_it_was_judged_is_caught_when_it_is_staged(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path, backend_class=Swapping)
    lab.bundle("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    done, journal = await lab.install("lts-a")  # the swap hits every install
    assert done.status == "failed" and journal["error"]["code"] == "staged-manifest-changed"
    assert journal["failedAt"] == "verifying"
    assert await lab.backend.current() is None and lab.staged() == []
    assert ("activate", "lts-a") not in lab.backend.calls


async def test_an_unsigned_bundle_is_never_accepted_into_lts_and_only_custom_takes_the_rest(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-unsigned", sign=False)
    lab.bundle("preview-unsigned", channel="preview", sign=False)
    lab.bundle("custom-unsigned", channel="custom", sign=False)
    for option in ({}, {"allow_unverified": True}):  # even the explicit opt-in cannot admit LTS
        with pytest.raises(ChangeRefused) as lts:
            await lab.manager.install("lts-unsigned", **option)
        assert lts.value.code == "unsigned" and "never accepted into the LTS" in lts.value.message
    with pytest.raises(ChangeRefused) as preview:
        await lab.manager.install("preview-unsigned")
    assert preview.value.code == "unsigned" and "explicitly" in preview.value.message
    report = await lab.manager.channels_report()
    entry = bundle_entry(report, "preview-unsigned")
    assert entry["install"]["needsOptIn"] is True and entry["install"]["optInChannel"] == "custom"
    assert entry["install"]["allowed"] is False and entry["tested"] is False
    assert entry["install"]["optIn"] == {
        "allowed": True, "reason": None, "channel": "custom", "request": {
            "method": "POST", "path": "/api/v1/toolchains/install",
            "body": {"bundleId": "preview-unsigned", "allowUnverified": True}}}
    lts = bundle_entry(report, "lts-unsigned")["install"]  # nothing can make an unsigned LTS bundle
    assert lts["needsOptIn"] is False and lts["optIn"] is None and lts["request"] is None
    lab.busy.append(BUSY)  # the opt-in is offered only while nothing else stands in its way
    held = bundle_entry(await lab.manager.channels_report(), "preview-unsigned")["install"]
    assert held["optIn"]["allowed"] is False and BUSY in held["optIn"]["reason"]
    assert held["optIn"]["request"] is None and held["reason"] == held["optIn"]["reason"]
    lab.busy.clear()
    done, journal = await lab.install("preview-unsigned", allow_unverified=True)
    assert done.status == "succeeded" and journal["unverified"] is True
    assert journal["channel"] == "custom" and journal["signature"]["state"] == "missing"
    after = await lab.manager.channels_report()
    installed = bundle_entry(after, "preview-unsigned")
    assert installed["unverified"] is True and installed["trust"] == "unverified"
    assert installed["channel"] == "custom" and installed["declaredChannel"] == "preview"
    assert after["installed"][0]["unverified"] is True and after["active"] == "preview-unsigned"
    assert installed["tested"] is False  # tested needs a valid signature
    assert lab.backend.installed_ids() == ["preview-unsigned"]  # the others were never touched


async def test_a_signed_preview_bundle_is_tested_and_a_signature_with_no_evidence_is_only_signed(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("preview-1", channel="preview", status="released")
    report = await lab.manager.channels_report()
    groups = {group["id"]: group for group in report["channels"]}
    assert list(groups) == ["lts", "preview", "custom"]
    entry = bundle_entry(report, "preview-1")
    assert entry["tested"] is True and entry["trust"] == "tested" and entry["channel"] == "preview"
    assert entry["evidenceClasses"] == ["S"] and entry["signature"]["keyId"] == "release-test"
    assert groups["preview"]["recommended"] == "preview-1" and groups["lts"]["recommended"] is None
    assert groups["custom"]["bundles"] == []
    manifest = mf.Manifest(good_manifest(), "0" * 64, "x.json")
    valid = sg.SignatureVerdict("valid", "ok", "Signed.")
    assert ch.is_tested(manifest, valid) and not ch.is_tested(
        manifest, sg.SignatureVerdict("missing", "no-signature", "None."))
    assert ch.admit(manifest, valid, allow_unverified=False).trust == "tested"
    bare = mf.Manifest({**good_manifest(), "evidence": []}, "0" * 64, "x.json")
    assert ch.admit(bare, valid, allow_unverified=False).trust == "signed"  # no evidence
    withdrawn = mf.Manifest(good_manifest(status="withdrawn"), "0" * 64, "x.json")
    assert ch.admit(withdrawn, valid, allow_unverified=True).code == "bundle-status"


# ---------------------------------------------------------------------------------------
# TC-8 (c): an invalid digest is refused
# ---------------------------------------------------------------------------------------


@pytest.mark.parametrize("fault,code,needle", [
    ("artifact", "digest-mismatch", "KLayout 0.31.0: the staged file has SHA-256"),
    ("revision", "revision-mismatch", "Yosys 0.62: the source resolved to " + "f" * 20),
    ("missing-file", "fetch-failed", "has no file klayout-0.31.0.tar.gz"),
])
async def test_tc8_c_an_invalid_digest_is_refused_and_the_active_bundle_is_untouched(
        tmp_path: Path, fault: str, code: str, needle: str) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    await lab.install("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    before = lab.pointer()
    folder = lab.server.artifacts / "lts-b"
    if fault == "artifact":
        (folder / "klayout-0.31.0.tar.gz").write_bytes(b"not what was published " * 5000)
    elif fault == "revision":
        revisions = json.loads((folder / "revisions.json").read_text(encoding="utf-8"))
        revisions["tool:yosys"] = "f" * 40
        (folder / "revisions.json").write_text(json.dumps(revisions), encoding="utf-8")
    else:
        (folder / "klayout-0.31.0.tar.gz").unlink()
    done, journal = await lab.install("lts-b")
    assert done.status == "failed" and journal["state"] == "failed"
    assert journal["error"]["code"] == code and needle in journal["error"]["message"]
    assert journal["failedAt"] == ("fetching" if fault == "missing-file" else "verifying")
    assert ("activate", "lts-b") not in lab.backend.calls
    assert await lab.backend.current() == "lts-a" and lab.pointer() == before
    assert lab.backend.installed_ids() == ["lts-a"] and lab.staged() == []
    last = lab.state()["history"][-1]  # recorded, beside an active bundle that did not change
    assert (last["event"], last["bundleId"], last["code"]) == ("failed", "lts-b", code)
    assert lab.state()["active"] == "lts-a"
    assert done.error and needle in done.error  # and the job says so


async def test_a_digest_is_checked_by_the_engine_and_not_taken_from_the_backend(
        tmp_path: Path) -> None:
    class Liar(FakeBackend):
        async def fetch(self, bundle, staging_dir, progress):  # type: ignore[no-untyped-def]
            artifacts = await super().fetch(bundle, staging_dir, progress)
            from dataclasses import replace

            for item in artifacts:
                if item.path:  # the backend swears the digest is right, whatever is on disk
                    (staging_dir / item.path).write_bytes(b"corrupted after the copy")
                    artifacts[artifacts.index(item)] = replace(item, sha256=item.sha256)
            return artifacts

    lab = Lab(tmp_path, backend_class=Liar)
    lab.bundle("lts-a")
    done, journal = await lab.install("lts-a")
    assert done.status == "failed" and journal["error"]["code"] == "digest-mismatch"


# ---------------------------------------------------------------------------------------
# TC-8 (d): a pin to a bundle that is not installed names the exact version and the options
# ---------------------------------------------------------------------------------------


async def test_tc8_d_a_pin_to_a_bundle_that_is_not_installed_names_the_version_and_the_options(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    await lab.install("lts-b")  # this machine has only B
    project = lab.project("made-elsewhere")
    await lab.resolver.pin(project, "lts-a")  # a lock written on a machine that had A
    status = await lab.resolver.lock_status(project)
    assert status["state"] == "pinned-unavailable"
    assert "Toolchain bundle lts-a is not installed on this machine (installed: lts-b (active))." \
        in status["message"]
    assert "It pins KLayout 0.30.7" in status["message"] and "Yosys 0.62" in status["message"]
    assert "PDK sky130A open_pdks 8afc8346a57f" in status["message"]
    options = {item["id"]: item for item in status["options"]}
    assert options["install-pinned"]["available"] is True
    assert options["install-pinned"]["request"] == {
        "method": "POST", "path": "/api/v1/toolchains/install", "body": {"bundleId": "lts-a"}}
    assert "No project's lock is changed" in options["install-pinned"]["effect"]
    assert options["migrate"]["available"] and options["migrate"]["bundleId"] == "lts-b"
    assert options["run-custom"]["available"] is True
    with pytest.raises(ToolchainRefused) as refused:
        await lab.run(project)
    text = str(refused.value)
    assert "(1) Install the pinned bundle lts-a (2) Move this project to the installed bundle" \
        in text and "not available" not in text.split("Options:")[1]
    assert not (Path(project.root) / ".wafersmith").exists()  # nothing was recorded or started
    # the offered request does what it says: install A, and the project runs again
    async with lab.client() as api:
        answer = await api.post(options["install-pinned"]["request"]["path"],
                                json=options["install-pinned"]["request"]["body"])
        assert answer.status_code == 202 and answer.json()["kind"] == "toolchain_install"
    await lab.manager.wait(answer.json()["id"])
    assert (await lab.run(project))["bundle"]["id"] == "lts-a"
    assert lab.backend.installed_ids() == ["lts-a", "lts-b"]


async def test_tc8_d_the_offer_to_install_says_why_it_is_not_available(tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    lab.bundle("lts-gone", klayout="0.29.0", compat=["requires: daemon >=9.0"])
    await lab.install("lts-b")
    project = lab.project("p")
    await lab.resolver.pin(project, "lts-a")
    lab.busy.append(BUSY)
    options = {item["id"]: item for item in (await lab.resolver.lock_status(project))["options"]}
    assert options["install-pinned"]["available"] is False
    assert BUSY in options["install-pinned"]["reason"]
    lab.busy.clear()
    (lab.server.manifests / "lts-a.json.sig").unlink()  # the source no longer vouches for it
    options = {item["id"]: item for item in (await lab.resolver.lock_status(project))["options"]}
    assert "never accepted into the LTS" in options["install-pinned"]["reason"]
    await lab.resolver.pin(project, "lts-gone", expected_lock_sha256=None)
    options = {item["id"]: item for item in (await lab.resolver.lock_status(project))["options"]}
    assert "needs the daemon >=9.0" in options["install-pinned"]["reason"]


# ---------------------------------------------------------------------------------------
# TC-8 (e): an interrupted download resumes or is cleaned, and never touches the active bundle
# ---------------------------------------------------------------------------------------


async def test_tc8_e_an_interrupted_download_resumes_after_a_restart_and_active_stays_untouched(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    await lab.install("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    before = lab.pointer()
    lab.backend.crash_after_bytes = 128 * 1024  # dies a third of the way into the second file
    job = await lab.manager.install("lts-b")
    with pytest.raises(SimulatedCrash):
        await lab.manager.wait(job.id)
    assert json.loads((lab.home / jr.JOURNAL_NAME).read_text("utf-8"))["state"] == "fetching"

    lab.restart()  # the process started again
    report = await lab.manager.channels_report()
    install = report["install"]
    assert (install["state"], install["interruptedAt"], install["resumable"]) == (
        "interrupted", "fetching", True)
    assert report["active"] == "lts-a" and lab.pointer() == before  # not touched by any of it
    assert bundle_entry(report, "lts-b")["interrupted"] is True
    assert bundle_entry(report, "lts-b")["install"]["allowed"] is True  # it can continue
    listed = lab.manager.jobs.list()
    assert [(item.kind, item.status, item.stage) for item in listed] == [
        ("toolchain_install", "failed", "interrupted")]
    [staging] = [lab.home / "staging" / name for name in lab.staged()]
    assert (staging / "artifacts" / "verilator_5.020-1_amd64.deb").is_file()  # the whole file
    assert list(staging.rglob("*.part"))  # and the partial one

    done, journal = await lab.install("lts-b")  # resumes: whole files are kept
    assert done.status == "succeeded" and journal["outcome"] == "activated"
    assert lab.backend.skipped == [("lts-b", "verilator_5.020-1_amd64.deb")]
    assert [name for _, name, _ in lab.backend.fetched] == ["klayout-0.31.0.tar.gz"]
    states = [item["state"] for item in journal["history"]]
    assert "interrupted" in states and states[-1] == "done"
    assert await lab.backend.current() == "lts-b" and lab.staged() == []


async def test_tc8_e_an_interrupted_install_of_something_else_is_cleaned_and_not_resumed(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    await lab.install("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    lab.bundle("lts-c", klayout="0.32.0")
    lab.backend.crash_after_artifacts = 1
    job = await lab.manager.install("lts-b")
    with pytest.raises(SimulatedCrash):
        await lab.manager.wait(job.id)
    lab.restart()
    assert len(lab.staged()) == 1  # kept for a resume until something else is chosen
    done, journal = await lab.install("lts-c")  # a different bundle: the old staging is dropped
    assert done.status == "succeeded" and journal["bundleId"] == "lts-c"
    assert lab.staged() == [] and lab.backend.installed_ids() == ["lts-a", "lts-c"]
    assert any(item["event"] == "discarded" and item["bundleId"] == "lts-b"
               for item in lab.state()["history"])
    assert "lts-b" not in [name for name, _ in lab.backend.skipped]


async def test_tc8_e_a_crash_right_after_the_pointer_moved_is_finished_by_the_next_start(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    await lab.install("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    lab.backend.crash_after_swap = True
    job = await lab.manager.install("lts-b")
    with pytest.raises(SimulatedCrash):
        await lab.manager.wait(job.id)
    assert json.loads((lab.home / jr.JOURNAL_NAME).read_text("utf-8"))["state"] == "activating"
    assert lab.state()["active"] == "lts-a"  # the record has not caught up with the pointer
    lab.restart()
    report = await lab.manager.channels_report()
    assert report["active"] == "lts-b" and report["previous"] == "lts-a"
    assert report["lastKnownGood"] == "lts-a"
    assert (report["install"]["state"], report["install"]["outcome"]) == ("done", "activated")
    assert lab.staged() == [] and lab.state()["active"] == "lts-b"


async def test_a_pointer_that_moved_behind_the_apps_back_is_adopted_not_overwritten(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    await lab.install("lts-a")
    await lab.install("lts-b")
    spec = BundleSpec.of(lab.manager.known_manifests().get("lts-a"))
    await lab.backend.activate(spec)  # something else switched the runtime back to A
    report = await lab.manager.channels_report()
    assert report["active"] == "lts-a" and report["previous"] == "lts-b"
    assert report["lastKnownGood"] == "lts-b"  # what it replaced, as long as that is installed
    assert lab.state()["history"][-1]["event"] == "adopted"


# ---------------------------------------------------------------------------------------
# TC-8 (f): an incompatible combination is refused or labelled
# ---------------------------------------------------------------------------------------

INCOMPATIBLE = [
    ("daemon-range", {"compat": ["requires: daemon >=9.0"]}, None, "incompatible-daemon",
     "needs the daemon >=9.0; this is 0.4.0-alpha.5"),
    ("app-range", {"compat": ["requires: app >=9.0"]}, APP, "incompatible-app",
     "needs the app >=9.0; this is 0.4.0-alpha.5"),
    ("base-system", {"base": "Ubuntu-22.04"}, None, "incompatible-base",
     "needs the base system Ubuntu-22.04; the runtime has Ubuntu-24.04"),
    ("layout", {"generation": 2}, None, "incompatible-layout",
     "needs runtime layout generation 2; this app can run generation 1"),
    ("host-platform", {"platforms": ["linux-x64"]}, None, "incompatible-platform",
     "verified on linux-x64 only; this machine is windows-x64"),
    ("unreadable-range", {"compat": ["requires: python >=3.12"]}, None, "incompatible-requirement",
     "cannot read"),
]


@pytest.mark.parametrize("name,changes,app_version,code,needle", INCOMPATIBLE,
                         ids=[item[0] for item in INCOMPATIBLE])
async def test_tc8_f_an_incompatible_combination_is_refused_before_anything_is_downloaded(
        tmp_path: Path, name: str, changes: dict[str, Any], app_version: str | None, code: str,
        needle: str) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    await lab.install("lts-a")
    lab.bundle("lts-b", klayout="0.31.0", **changes)
    before = lab.pointer()
    with pytest.raises(ChangeRefused) as refused:
        await lab.manager.install("lts-b", app_version=app_version)
    assert refused.value.code == code and needle in refused.value.message
    assert ("fetch", "lts-b") not in lab.backend.calls
    assert lab.pointer() == before and lab.staged() == []
    entry = bundle_entry(await lab.manager.channels_report(app_version), "lts-b")
    assert entry["compatibility"]["state"] == "incompatible"
    assert entry["install"]["allowed"] is False and needle in entry["install"]["reason"]
    assert entry["activate"]["allowed"] is False
    async with lab.client() as api:
        answer = await api.post("/api/v1/toolchains/install", json={
            "bundleId": "lts-b", **({"appVersion": app_version} if app_version else {})})
    assert answer.status_code == 409 and answer.json()["code"] == code
    assert needle in answer.json()["detail"]


async def test_tc8_f_a_version_the_window_did_not_report_is_labelled_unchecked_not_assumed_fine(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-b", compat=["requires: app >=0.4.0a5", "Needs about 8 GB of free disk."])
    entry = bundle_entry(await lab.manager.channels_report(), "lts-b")
    assert entry["compatibility"]["state"] == "unchecked" and entry["install"]["allowed"] is True
    [check] = [item for item in entry["compatibility"]["checks"] if item["id"] == "app-version"]
    assert check["state"] == "unknown" and "was not reported, so it was not checked" in \
        check["message"]
    assert entry["compatibility"]["notes"] == ["Needs about 8 GB of free disk."]
    assert entry["compatibility"]["requires"] == ["requires: app >=0.4.0a5"]
    known = bundle_entry(await lab.manager.channels_report(APP), "lts-b")
    assert known["compatibility"]["state"] == "compatible"


def test_version_ranges_compare_pre_releases_before_their_release() -> None:
    low, alpha, beta = (ch.parse_version(item) for item in ("0.4.0", "0.4.0a5", "0.5.0-beta.1"))
    assert alpha < low < beta  # an alpha is before its release; 0.4 is before 0.5 beta
    assert ch.parse_version("0.4.0-alpha.5") == alpha
    assert ch.parse_version("v1.2") == ch.parse_version("1.2.0")
    assert ch.parse_version("nonsense") is None and ch.parse_version(None) is None
    manifest = mf.Manifest(good_manifest(compatibility=[
        "requires: daemon >=0.4.0a5,<0.5", "requires: app >0.3", "requires: daemon ~1",
        "Plain note"]), "0" * 64, "x.json")
    requirements, unreadable = ch.parse_requirements(manifest)
    assert [item.subject for item in requirements] == ["daemon", "app"]
    assert unreadable == ["requires: daemon ~1"]
    daemon = requirements[0]
    assert ch.satisfies("0.4.0-alpha.5", daemon) is True and ch.satisfies("0.5.0", daemon) is False
    assert ch.satisfies("0.4.0a4", daemon) is False and ch.satisfies("junk", daemon) is None


async def test_tc8_f_custom_combinations_are_verified_only_when_a_tested_bundle_lists_them(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    lab.bundle("lts-loose", klayout="0.29.0", sign=False, channel="preview")
    async with lab.client() as api:
        async def verdict(base: str | None, overrides: dict[str, str]) -> Any:
            return await api.post("/api/v1/toolchains/custom/verdict", json={
                "baseBundleId": base, "overrides": overrides})

        plain = (await verdict("lts-a", {})).json()
        assert (plain["verdict"], plain["verified"], plain["matchedBundle"]) == (
            "bundle", True, "lts-a") and plain["evidence"] == ["S"]
        same = (await verdict("lts-a", {"klayout": "0.31.0"})).json()  # exactly bundle B's tools
        assert (same["verdict"], same["verified"], same["matchedBundle"]) == (
            "verified-combination", True, "lts-b")
        assert same["label"] == "Verified combination"
        mixed = (await verdict("lts-a", {"klayout": "0.29.0"})).json()  # only an unsigned one
        assert (mixed["verdict"], mixed["verified"]) == ("custom-combination", False)
        assert mixed["label"] == "Custom combination (unverified)"
        assert "klayout 0.29.0 replaces 0.30.7 of bundle lts-a" in mixed["reasons"][0]
        openroad = (await verdict("lts-a", {"openroad": "1" * 40})).json()
        assert openroad["verified"] is False and openroad["verdict"] == "custom-combination"
        assert any("OpenROAD override inside a managed LibreLane bundle is always a custom "
                   "combination" in item for item in openroad["reasons"])
        assert any("your own executable is never verified" in item for item in openroad["reasons"])
        rows = {item["id"]: item for item in openroad["tools"]}
        assert rows["openroad"]["source"] == "override" and rows["yosys"]["source"] == "bundle"
        unknown = (await verdict("lts-a", {"frobnicate": "1"})).json()
        assert unknown["verdict"] == "refused"
        assert "has no tool frobnicate" in unknown["refusals"][0]
        assert (await verdict(None, {})).json()["verdict"] == "refused"
        assert (await verdict("lts-nope", {})).status_code == 404
        assert (await verdict("Bad Id", {})).status_code == 422
    manifest = mf.Manifest(good_manifest(), "0" * 64, "x.json")
    refused = ch.custom_verdict(manifest, {"klayout": "0.31.0"}, [manifest],
                                tested=lambda item: True, support={"klayout": []})
    assert refused.verdict == "refused" and "No adapter can run klayout" in refused.refusals[0]


# ---------------------------------------------------------------------------------------
# TC-8 (g): a change while something runs is refused with the reason
# ---------------------------------------------------------------------------------------


async def test_tc8_g_activation_while_a_build_is_active_is_refused_with_the_reason(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    lab.bundle("lts-c", klayout="0.32.0")
    await lab.install("lts-a")
    await lab.install("lts-b")
    before = lab.pointer()
    lab.busy.append(BUSY)
    with pytest.raises(ChangeRefused) as refused:
        await lab.manager.activate("lts-a")
    assert refused.value.code == "busy" and BUSY in refused.value.message
    assert refused.value.reasons == [BUSY] and lab.pointer() == before
    async with lab.client() as api:
        activate = await api.post("/api/v1/toolchains/activate", json={"bundleId": "lts-a"})
        restore = await api.post("/api/v1/toolchains/restore", json={})
        install = await api.post("/api/v1/toolchains/install", json={"bundleId": "lts-c"})
        report = (await api.get("/api/v1/toolchains/channels")).json()
    for answer in (activate, restore, install):
        assert answer.status_code == 409 and answer.json()["code"] == "busy"
        assert answer.json()["reasons"] == [BUSY] and BUSY in answer.json()["detail"]
    assert ("fetch", "lts-c") not in lab.backend.calls and lab.pointer() == before
    assert report["busy"] == {"blocked": True, "reasons": [BUSY]}
    assert report["restore"]["allowed"] is False and BUSY in report["restore"]["reason"]
    assert report["restore"]["target"] == "lts-a" and report["restore"]["request"] is None
    assert bundle_entry(report, "lts-a")["activate"]["allowed"] is False
    assert BUSY in bundle_entry(report, "lts-a")["activate"]["reason"]
    assert bundle_entry(report, "lts-c")["install"]["allowed"] is False
    lab.busy.clear()  # when the build is over the same request goes through
    assert (await lab.manager.activate("lts-a"))["changed"] is True
    assert await lab.backend.current() == "lts-a"


async def test_tc8_g_what_the_check_cannot_read_counts_as_busy(tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")

    def unreadable() -> list[str]:
        raise RuntimeError("a manager changed shape")

    lab.manager.activity = unreadable
    with pytest.raises(ChangeRefused) as refused:
        await lab.manager.install("lts-a")
    assert refused.value.code == "busy" and "could not be read" in refused.value.message
    assert ("fetch", "lts-a") not in lab.backend.calls


async def test_tc8_g_a_build_that_starts_during_the_download_leaves_the_bundle_staged_not_active(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    await lab.install("lts-a")
    gate = lab.backend.hold_next_fetch()
    job = await lab.manager.install("lts-b")
    await lab.backend.fetch_parked.wait()  # the transfer is under way
    lab.busy.append(BUSY)  # a build starts while the bundle is being fetched
    gate.set()
    done = await lab.manager.wait(job.id)
    journal = lab.manager.journal.read()
    assert done is not None and done.status == "succeeded"
    assert (journal["state"], journal["outcome"], journal["resumable"]) == ("done", "staged", True)
    assert BUSY in journal["deferred"]["message"] and journal["deferred"]["reasons"] == [BUSY]
    assert await lab.backend.current() == "lts-a" and ("activate", "lts-b") not in lab.backend.calls
    entry = bundle_entry(await lab.manager.channels_report(), "lts-b")
    assert entry["staged"] is True and entry["installed"] is False
    assert entry["activate"]["allowed"] is False
    with pytest.raises(ChangeRefused) as again:
        await lab.manager.install("lts-b")  # not a second download
    assert again.value.code == "busy"
    lab.busy.clear()
    bundle_entry(await lab.manager.channels_report(), "lts-b")
    with pytest.raises(ChangeRefused) as already:
        await lab.manager.install("lts-b")
    assert already.value.code == "already-staged"
    result = await lab.manager.activate("lts-b")  # verified again, then the pointer moves
    assert result["changed"] is True and result["active"] == "lts-b"
    assert result["previous"] == "lts-a" and result["lastKnownGood"] == "lts-a"
    final = lab.manager.journal.read()
    assert (final["state"], final["outcome"]) == ("done", "activated") and lab.staged() == []
    # download, checks, "staged"; then the same checks again right before the pointer moves
    assert [item["state"] for item in final["history"]] == [
        "queued", "fetching", "verifying", "health", "done", "verifying", "health", "activating",
        "done"]


async def test_tc8_g_a_build_that_starts_while_the_bundle_is_checked_is_seen_at_the_last_moment(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    await lab.install("lts-a")
    await lab.install("lts-b")
    before, mark = lab.pointer(), len(lab.backend.calls)

    async def a_build_starts(bundle_id: str, is_current: bool) -> None:
        if bundle_id == "lts-a" and not lab.busy:  # the request passed its first look, then this
            lab.busy.append(BUSY)

    lab.backend.health_hook = a_build_starts
    with pytest.raises(ChangeRefused) as refused:
        await lab.manager.activate("lts-a")
    assert refused.value.code == "busy" and BUSY in refused.value.message
    assert lab.pointer() == before and await lab.backend.current() == "lts-b"
    assert lab.manager.switching is False  # and the engine let go of the pointer again
    assert lab.state()["active"] == "lts-b"
    assert ("activate", "lts-a") not in lab.backend.calls[mark:]  # the pointer was never touched


async def test_a_run_that_starts_while_the_pointer_is_moving_is_refused_not_misjudged(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    await lab.install("lts-a")
    project = lab.project("p")
    lab.manager.switching = True
    with pytest.raises(FlowFailed, match="being switched right now"):
        await lab.resolver.resolve(project)
    lab.manager.switching = False
    assert (await lab.resolver.resolve(project))["state"] == "unpinned"
    with pytest.raises(ChangeRefused) as second:  # one change at a time
        lab.manager._working = True
        await lab.manager.restore()
    assert second.value.code == "change-in-progress"
    lab.manager._working = False


# ---------------------------------------------------------------------------------------
# TC-8 (h): a failed health check leaves the previous bundle active and recorded
# ---------------------------------------------------------------------------------------


@pytest.mark.parametrize("fault,message", [
    ("backend", "klayout does not start on this machine"),
    ("tool-version", "yosys reports 0.99, the manifest says 0.62."),
])
async def test_tc8_h_a_failed_health_check_after_staging_leaves_the_previous_bundle_active(
        tmp_path: Path, fault: str, message: str) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    await lab.install("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    if fault == "backend":
        lab.backend.health_failures["lts-b"] = message
    else:
        lab.backend.tool_reports["lts-b"] = {"yosys": "0.99"}
    before = lab.pointer()
    done, journal = await lab.install("lts-b")
    assert done.status == "failed" and journal["state"] == "failed"
    assert (journal["failedAt"], journal["error"]["code"]) == ("health", "health-failed")
    assert message in journal["error"]["message"] and journal["rolledBack"] is False
    assert journal["health"]["ok"] is False  # the report that failed is kept with the record
    assert await lab.backend.current() == "lts-a" and lab.pointer() == before
    assert ("activate", "lts-b") not in lab.backend.calls and lab.staged() == []
    state = lab.state()
    assert state["active"] == "lts-a" and state["lastKnownGood"] is None
    assert (state["history"][-1]["event"], state["history"][-1]["stage"]) == ("failed", "health")
    assert lab.backend.installed_ids() == ["lts-a"]
    project = lab.project("p")
    await lab.resolver.pin(project, "lts-a")
    assert (await lab.run(project))["state"] == "pinned-matches"  # work goes on as before


async def test_tc8_h_a_bundle_that_fails_its_check_after_the_pointer_moved_is_rolled_back(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    await lab.install("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    lab.backend.post_activation_failures["lts-b"] = "the new klayout aborts at start"
    done, journal = await lab.install("lts-b")
    assert done.status == "failed" and journal["rolledBack"] is True
    assert journal["error"]["code"] == "activation-health-failed"
    assert "lts-a was put back" in journal["error"]["message"]
    assert await lab.backend.current() == "lts-a"  # the pointer is back where it was
    assert [call for call in lab.backend.calls if call[0] == "activate"] == [
        ("activate", "lts-a"), ("activate", "lts-b"), ("activate", "lts-a")]
    state = lab.state()
    assert state["active"] == "lts-a" and state["lastKnownGood"] is None
    events = [item["event"] for item in state["history"]]
    assert events[-2:] == ["rollback", "failed"] and state["history"][-1]["rolledBack"] is True
    project = lab.project("p")
    await lab.resolver.pin(project, "lts-a")
    assert (await lab.run(project))["state"] == "pinned-matches"


async def test_a_failure_while_moving_the_pointer_changes_nothing_and_says_so(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    await lab.install("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    lab.backend.activate_failures["lts-b"] = "the runtime is read-only"
    before = lab.pointer()
    done, journal = await lab.install("lts-b")
    assert done.status == "failed" and journal["error"]["code"] == "activation-failed"
    assert "the runtime is read-only" in journal["error"]["message"]
    assert lab.pointer() == before and await lab.backend.current() == "lts-a"


# ---------------------------------------------------------------------------------------
# TC-8 (i): last known good restores after a bad activation
# ---------------------------------------------------------------------------------------


async def test_tc8_i_the_last_known_good_bundle_is_restored_after_a_bad_activation(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    await lab.install("lts-a")
    with pytest.raises(ChangeRefused) as nothing:
        await lab.manager.restore()
    assert nothing.value.code == "nothing-to-restore"  # nothing has been replaced yet
    assert (await lab.manager.channels_report())["restore"]["allowed"] is False  # nothing replaced
    await lab.install("lts-b")
    report = await lab.manager.channels_report()
    assert (report["active"], report["previous"], report["lastKnownGood"]) == (
        "lts-b", "lts-a", "lts-a")
    assert report["restore"] == {"allowed": True, "reason": None, "target": "lts-a", "request": {
        "method": "POST", "path": "/api/v1/toolchains/restore", "body": {}}}
    project = lab.project("p")
    await lab.resolver.pin(project, "lts-a")
    # B turns out to be bad after it was activated (it passed the checks when it was installed)
    lab.backend.post_activation_failures["lts-b"] = "klayout crashes on every start"
    async with lab.client() as api:
        answer = await api.post("/api/v1/toolchains/restore", json={})
    assert answer.status_code == 200, answer.text
    body = answer.json()
    assert body["action"]["changed"] is True and body["action"]["reason"] == "restore"
    assert body["channels"]["active"] == "lts-a" and body["channels"]["previous"] == "lts-b"
    assert body["channels"]["lastKnownGood"] == "lts-a"
    assert await lab.backend.current() == "lts-a" and lab.state()["active"] == "lts-a"
    assert (await lab.run(project))["state"] == "pinned-matches"
    with pytest.raises(ChangeRefused) as again:  # the last known good is already the active one
        await lab.manager.restore()
    assert again.value.code == "nothing-to-restore" and "already active" in again.value.message
    assert lab.state()["history"][-1]["event"] == "restore"
    shown = (await lab.manager.channels_report())["restore"]
    assert shown["allowed"] is False and "already the active one" in shown["reason"]


async def test_a_last_known_good_that_is_gone_or_unhealthy_is_not_restored(tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    await lab.install("lts-a")
    await lab.install("lts-b")
    lab.backend.health_failures["lts-a"] = "the old tools were damaged"
    before = lab.pointer()
    with pytest.raises(ChangeRefused) as unhealthy:
        await lab.manager.restore()
    assert unhealthy.value.code == "health-failed" and "damaged" in unhealthy.value.message
    assert lab.pointer() == before
    del lab.backend.health_failures["lts-a"]
    (lab.runtime_dir / "installed" / "lts-a.json").unlink()  # the store lost it
    with pytest.raises(ChangeRefused) as gone:
        await lab.manager.restore()
    assert gone.value.code == "nothing-to-restore" and "no longer installed" in gone.value.message


# ---------------------------------------------------------------------------------------
# Jobs, events and the API
# ---------------------------------------------------------------------------------------


async def test_an_install_is_a_job_of_kind_toolchain_install_in_the_job_list_and_the_events(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    queue = lab.events.subscribe()
    async with lab.client() as api:
        answer = await api.post("/api/v1/toolchains/install", json={"bundleId": "lts-a"})
    assert answer.status_code == 202
    started = answer.json()
    assert started["kind"] == "toolchain_install" and started["toolVersions"] == {
        "bundle": "lts-a"}
    done = await lab.manager.wait(started["id"])
    assert done is not None and done.status == "succeeded" and done.progress == 1.0
    assert [stage.status for stage in done.stages] == ["success"] * 4
    assert [stage.id for stage in done.stages] == ["fetching", "verifying", "health", "activating"]
    assert lab.registry["toolchain"].get(started["id"]).status == "succeeded"  # the job list
    assert [item.id for item in lab.registry["toolchain"].list()] == [started["id"]]
    seen = drain(queue)
    kinds = [item.type for item in seen]
    for kind in ("job.created", "job.updated", "job.log", "job.completed", "toolchain.changed"):
        assert kind in kinds, kinds
    completed = [item.payload["job"] for item in seen if item.type == "job.completed"]
    assert completed[0]["kind"] == "toolchain_install" and completed[0]["status"] == "succeeded"
    assert [item.payload["active"] for item in seen if item.type == "toolchain.changed"] == [
        "lts-a"]
    assert any("Downloading" in item.payload.get("line", "") for item in seen
               if item.type == "job.log")
    assert Job.model_validate(started).kind == "toolchain_install"  # a kind the daemon's model has


async def test_an_install_can_be_cancelled_and_nothing_is_changed(tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    await lab.install("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    before = lab.pointer()
    gate = lab.backend.hold_next_fetch()
    job = await lab.manager.install("lts-b")
    await lab.backend.fetch_parked.wait()  # a chunk is in: this is a cancel in the middle
    assert lab.manager.journal.live["progress"]["done"] > 0  # type: ignore[index]
    cancelled = await lab.manager.cancel(job.id)  # what POST /api/v1/jobs/{id}/cancel calls
    assert cancelled is not None
    gate.set()
    done = await lab.manager.wait(job.id)
    assert done is not None and done.status == "cancelled"
    assert [item[0] for item in lab.backend.fetched] == ["lts-a", "lts-a"]  # B finished no file
    journal = lab.manager.journal.read()
    assert (journal["state"], journal["failedAt"]) == ("cancelled", "fetching")
    assert lab.pointer() == before and lab.staged() == []
    assert ("activate", "lts-b") not in lab.backend.calls
    assert lab.state()["history"][-1]["event"] == "cancelled"
    assert await lab.manager.cancel("toolchain-unknown") is None
    # a finished install cannot be cancelled into something else
    again, _ = await lab.install("lts-b")
    assert again.status == "succeeded"
    await lab.manager.cancel(again.id)
    assert lab.manager.jobs.get(again.id).status == "succeeded"


async def test_the_api_validates_its_input_and_answers_a_second_install_with_a_reason(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    gate = lab.backend.hold_next_fetch()
    async with lab.client() as api:
        assert (await api.post("/api/v1/toolchains/install", json={"bundleId": "Bad Id"})
                ).status_code == 422
        assert (await api.post("/api/v1/toolchains/install", json={
            "bundleId": "lts-a", "surprise": 1})).status_code == 422
        assert (await api.post("/api/v1/toolchains/activate", json={})).status_code == 422
        assert (await api.post("/api/v1/toolchains/restore", json={"x": 1})).status_code == 422
        unknown = await api.post("/api/v1/toolchains/install", json={"bundleId": "lts-nope"})
        assert unknown.status_code == 404 and unknown.json()["code"] == "unknown-bundle"
        assert (await api.post("/api/v1/toolchains/activate", json={"bundleId": "lts-nope"})
                ).status_code == 404
        first = await api.post("/api/v1/toolchains/install", json={"bundleId": "lts-a"})
        assert first.status_code == 202
        await lab.backend.fetch_parked.wait()
        second = await api.post("/api/v1/toolchains/install", json={"bundleId": "lts-a"})
        assert second.status_code == 409 and second.json()["code"] == "change-in-progress"
        report = (await api.get("/api/v1/toolchains/channels")).json()
        assert report["install"]["state"] == "fetching" and report["install"]["progress"]
        assert report["install"]["progress"]["done"] > 0
        gate.set()
        await lab.manager.wait(first.json()["id"])
        not_installed = await api.post("/api/v1/toolchains/activate", json={"bundleId": "lts-a"})
        assert not_installed.json()["action"]["reason"] == "already-active"


# ---------------------------------------------------------------------------------------
# The channel report
# ---------------------------------------------------------------------------------------


async def test_the_channel_report_groups_the_bundles_and_says_why_a_button_is_disabled(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    lab.bundle("lts-unsigned", sign=False, created="2026-11-24T12:00:00Z")
    lab.bundle("lts-future", compat=["requires: daemon >=9.0"], created="2026-11-25T12:00:00Z")
    lab.bundle("preview-b", channel="preview", klayout="0.31.0", created="2026-12-01T12:00:00Z")
    lab.bundle("custom-c", channel="custom", sign=False, klayout="0.29.0")
    (lab.server.manifests / "broken.json").write_text("{not json", encoding="utf-8")
    await lab.install("lts-a")
    async with lab.client() as api:
        report = (await api.get("/api/v1/toolchains/channels", params={"appVersion": APP})).json()
    assert [group["id"] for group in report["channels"]] == ["lts", "preview", "custom"]
    groups = {group["id"]: group for group in report["channels"]}
    assert [item["id"] for item in groups["lts"]["bundles"]] == [
        "lts-future", "lts-unsigned", "lts-a"]  # newest first
    assert groups["lts"]["recommended"] == "lts-a"  # the newest tested one that works here
    assert [item["id"] for item in groups["preview"]["bundles"]] == ["preview-b"]
    assert groups["preview"]["recommended"] == "preview-b"
    assert [item["id"] for item in groups["custom"]["bundles"]] == ["custom-c"]
    assert groups["custom"]["recommended"] is None
    a = bundle_entry(report, "lts-a")
    assert (a["installed"], a["active"], a["tested"], a["trust"]) == (True, True, True, "tested")
    assert a["install"]["reason"] == "Already installed." and a["activate"]["reason"] == \
        "Already the active bundle."
    unsigned = bundle_entry(report, "lts-unsigned")
    assert unsigned["trust"] == "unsigned" and unsigned["tested"] is False
    assert "never accepted into the LTS" in unsigned["install"]["reason"]
    assert "needs the daemon >=9.0" in bundle_entry(report, "lts-future")["install"]["reason"]
    preview = bundle_entry(report, "preview-b")
    assert preview["install"]["allowed"] is True and preview["install"]["request"] == {
        "method": "POST", "path": "/api/v1/toolchains/install", "body": {"bundleId": "preview-b"}}
    assert preview["activate"]["reason"] == "Not installed yet."
    custom = bundle_entry(report, "custom-c")
    assert custom["install"]["needsOptIn"] is True and "Custom bundle" in custom["install"][
        "reason"]
    assert [item["file"] for item in report["invalid"]] == ["broken.json"]
    assert report["backend"] == {"id": "fake", "multiBundle": True, "canInstall": True,
                                 "reason": None}
    assert report["runtime"]["base"] == "Ubuntu-24.04" and report["host"]["platform"] == HOST
    assert [item["bundleId"] for item in report["installed"]] == ["lts-a"]
    assert report["trust"]["keys"][0]["id"] == "release-test" and len(
        report["trust"]["keys"][0]["fingerprint"]) == 16
    assert report["customAdapters"]["klayout"] == ["own-executable", "apt-version"]
    assert set(a) >= {"signature", "evidenceClasses", "runtime", "tools", "pdks", "supersedes"}


async def test_a_bundle_id_that_changes_content_is_refused_and_the_installed_one_is_kept(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    await lab.install("lts-a")
    await lab.install("lts-b")
    lab.server.edit("lts-a", title="Same id, different content")
    lab.server.sign("lts-a", lab.key)  # even validly signed
    with pytest.raises(ChangeRefused) as refused:
        await lab.manager.install("lts-a")
    assert refused.value.code == "bundle-id-conflict"
    entry = bundle_entry(await lab.manager.channels_report(), "lts-a")
    assert entry["conflict"] is True and entry["install"]["allowed"] is False
    # the resolver does not choose between two manifests under one id ...
    assert lab.manager.known_manifests().get("lts-a") is None
    assert any(item.bundle_id == "lts-a" for item in lab.manager.known_manifests().invalid)
    # ... but the installed bundle is still judged by the manifest it was accepted with, so it can
    # be activated and restored whatever the feed serves now
    assert lab.manager.manifest_of_installed("lts-a").data["title"] == "Test bundle"
    restored = await lab.manager.restore()
    assert (restored["active"], restored["reason"]) == ("lts-a", "restore")
    assert await lab.backend.current() == "lts-a"


def test_the_same_manifest_in_two_sources_is_one_bundle_and_two_manifests_are_none(
        tmp_path: Path) -> None:
    key = SigningKey("release-test")
    one, two = Server(tmp_path / "one", key), Server(tmp_path / "two", key)
    one.bundle("lts-a")
    two.bundle("lts-a")  # the same bytes: the shipped copy and the copy the daemon kept
    union = ch.UnionManifestSource(one.manifests, two.manifests)
    assert union.current().get("lts-a") is not None and union.current().invalid == []
    two.edit("lts-a", title="Another manifest under the same id")
    ambiguous = union.current()
    assert ambiguous.get("lts-a") is None  # an ambiguous bundle is used by nobody
    assert [item.bundle_id for item in ambiguous.invalid] == ["lts-a", "lts-a"]
    assert all("ambiguous" in item.problems[0].message for item in ambiguous.invalid)


# ---------------------------------------------------------------------------------------
# Hardening: what a crash, a cancel, a missing source or a hostile id must not do
# ---------------------------------------------------------------------------------------


@pytest.mark.parametrize("stage", ["verifying", "health"])
async def test_tc8_e_a_crash_while_verifying_or_checking_resumes_from_the_staged_files(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch, stage: str) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    await lab.install("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    before = lab.pointer()
    if stage == "verifying":
        async def died(*args: Any, **kwargs: Any) -> None:
            raise SimulatedCrash("the process died while the files were being hashed")

        monkeypatch.setattr(lab.manager, "_check_artifacts", died)
    else:
        lab.backend.crash_in_health.add("lts-b")
    job = await lab.manager.install("lts-b")
    with pytest.raises(SimulatedCrash):
        await lab.manager.wait(job.id)
    assert json.loads((lab.home / jr.JOURNAL_NAME).read_text("utf-8"))["state"] == stage
    lab.restart()
    install = (await lab.manager.channels_report())["install"]
    assert (install["state"], install["interruptedAt"], install["resumable"]) == (
        "interrupted", stage, True)
    assert lab.pointer() == before and await lab.backend.current() == "lts-a"
    done, journal = await lab.install("lts-b")  # resumes from the files that are already whole
    assert done.status == "succeeded" and journal["outcome"] == "activated"
    assert sorted(name for _, name in lab.backend.skipped) == [
        "klayout-0.31.0.tar.gz", "verilator_5.020-1_amd64.deb"]
    assert lab.backend.fetched == []  # nothing was downloaded a second time
    assert await lab.backend.current() == "lts-b" and lab.staged() == []


class SlowHealth(FakeBackend):
    """A backend whose health check of ``lts-b`` waits until the test lets it go on."""

    health_gate: asyncio.Event
    health_entered: asyncio.Event

    async def health(self, bundle):  # type: ignore[no-untyped-def]
        if bundle.manifest.id == "lts-b" and getattr(self, "health_gate", None) is not None:
            self.health_entered.set()
            await self.health_gate.wait()
        return await super().health(bundle)


class Wrapping(FakeBackend):
    """A backend that reports a stopped transfer as a failed one, as a network layer might."""

    async def fetch(self, bundle, staging_dir, progress):  # type: ignore[no-untyped-def]
        try:
            return await super().fetch(bundle, staging_dir, progress)
        except InstallCancelled as error:
            raise FetchFailed("the connection was reset") from error


async def test_a_cancel_is_a_cancel_even_when_the_backend_reports_a_broken_transfer(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path, backend_class=Wrapping)
    lab.bundle("lts-a")
    gate = lab.backend.hold_next_fetch()
    job = await lab.manager.install("lts-a")
    await lab.backend.fetch_parked.wait()
    await lab.manager.cancel(job.id)
    gate.set()
    done = await lab.manager.wait(job.id)
    assert done is not None and done.status == "cancelled"
    assert lab.manager.journal.read()["state"] == "cancelled" and lab.staged() == []
    assert await lab.backend.current() is None


async def test_a_cancel_while_the_bundle_is_checked_stops_before_the_pointer_moves(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path, backend_class=SlowHealth)
    lab.bundle("lts-a")
    await lab.install("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    before = lab.pointer()
    lab.backend.health_gate, lab.backend.health_entered = asyncio.Event(), asyncio.Event()
    job = await lab.manager.install("lts-b")
    await lab.backend.health_entered.wait()
    assert lab.manager.journal.live["state"] == "health"  # type: ignore[index]
    await lab.manager.cancel(job.id)
    lab.backend.health_gate.set()
    done = await lab.manager.wait(job.id)
    assert done is not None and done.status == "cancelled"
    journal = lab.manager.journal.read()
    assert (journal["state"], journal["failedAt"]) == ("cancelled", "health")
    assert lab.pointer() == before and ("activate", "lts-b") not in lab.backend.calls
    assert lab.staged() == [] and lab.backend.installed_ids() == ["lts-a"]


async def test_a_status_poll_during_an_activation_never_records_the_pointer_in_motion(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    await lab.install("lts-a")
    lab.backend.post_activation_failures["lts-b"] = "klayout crashes on its first start"
    polled: list[dict[str, Any]] = []

    async def poll(bundle_id: str, is_current: bool) -> None:
        if bundle_id == "lts-b" and is_current:  # the pointer is on B and B is being checked
            polled.append(await lab.manager.channels_report())

    lab.backend.health_hook = poll
    done, journal = await lab.install("lts-b")
    assert done.status == "failed" and journal["rolledBack"] is True
    assert polled and polled[0]["switching"] is True and polled[0]["active"] == "lts-b"
    state = lab.state()  # the half-way pointer was shown, and never written down
    assert (state["active"], state["previous"], state["lastKnownGood"]) == ("lts-a", None, None)
    assert [item["event"] for item in state["history"]] == ["install", "rollback", "failed"]
    report = await lab.manager.channels_report()
    assert (report["active"], report["lastKnownGood"], report["switching"]) == (
        "lts-a", None, False)


async def test_an_install_that_cannot_be_started_leaves_no_live_journal_and_frees_the_slot(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")

    async def broken(*args: Any, **kwargs: Any) -> None:
        raise RuntimeError("the job list is broken")

    with monkeypatch.context() as patch:
        patch.setattr(lab.manager.jobs, "create", broken)
        with pytest.raises(RuntimeError):
            await lab.manager.install("lts-a")
    journal = lab.manager.journal.read()
    assert journal["state"] == "failed" and journal["error"]["code"] == "internal-error"
    assert lab.staged() == [] and ("fetch", "lts-a") not in lab.backend.calls
    done, after = await lab.install("lts-a")  # the slot is free again
    assert done.status == "succeeded" and after["outcome"] == "activated"


async def test_a_manager_that_can_change_the_toolchain_without_an_activity_source_changes_nothing(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    lab.manager.activity = None  # nobody told the engine how to see what runs
    with pytest.raises(ChangeRefused) as refused:
        await lab.manager.install("lts-a")
    assert refused.value.code == "busy" and "Nothing tells this service" in refused.value.message
    assert ("fetch", "lts-a") not in lab.backend.calls and await lab.backend.current() is None
    report = await lab.manager.channels_report()
    assert report["busy"]["blocked"] is True
    # an engine over a backend that only reads changes nothing whatever runs, so it needs no source
    reader = build_router(FakeRuntime(), ProjectService(), home=tmp_path / "reader")
    assert reader.manager.busy_reasons() == [] and reader.manager.backend.install_blocked


async def test_a_bundle_installed_without_activation_waits_verified_and_is_activated_on_request(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    await lab.install("lts-a")
    before = lab.pointer()
    done, journal = await lab.install("lts-b", activate=False)
    assert done.status == "succeeded"
    assert (journal["state"], journal["outcome"], journal["resumable"]) == ("done", "staged", True)
    assert "Not activated, as requested" in journal["deferred"]["message"]
    assert lab.pointer() == before and ("activate", "lts-b") not in lab.backend.calls
    entry = bundle_entry(await lab.manager.channels_report(), "lts-b")
    assert (entry["staged"], entry["installed"], entry["activate"]["allowed"]) == (
        True, False, True)
    assert entry["install"]["reason"] == "Already downloaded and verified: activate it."
    async with lab.client() as api:
        answer = await api.post("/api/v1/toolchains/activate", json={"bundleId": "lts-b"})
    assert answer.status_code == 200 and answer.json()["action"]["active"] == "lts-b"
    assert answer.json()["channels"]["lastKnownGood"] == "lts-a"
    assert lab.staged() == [] and lab.backend.installed_ids() == ["lts-a", "lts-b"]


async def test_a_key_revoked_after_the_bundle_was_staged_refuses_the_activation(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    await lab.install("lts-a")
    await lab.install("lts-b", activate=False)
    key = lab.manager.keys.keys["release-test"]
    lab.manager.keys.keys["release-test"] = replace(key, status="revoked")
    before = lab.pointer()
    with pytest.raises(ChangeRefused) as refused:
        await lab.manager.activate("lts-b")
    assert refused.value.code == "untrusted-signature" and "revoked" in refused.value.message
    assert lab.pointer() == before and await lab.backend.current() == "lts-a"


async def test_a_staged_bundle_whose_files_are_gone_is_not_offered_after_the_next_start(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    await lab.install("lts-a")
    await lab.install("lts-b", activate=False)
    shutil.rmtree(lab.home / "staging")  # cleaned by hand, or a disk that was swapped
    lab.restart()
    report = await lab.manager.channels_report()
    assert (report["install"]["state"], report["install"]["error"]["code"]) == (
        "failed", "staging-missing")
    entry = bundle_entry(report, "lts-b")
    assert entry["staged"] is False and entry["activate"]["allowed"] is False
    assert entry["activate"]["reason"] == "Not installed yet."
    with pytest.raises(ChangeRefused) as refused:
        await lab.manager.activate("lts-b")
    assert refused.value.code == "not-installed"
    done, journal = await lab.install("lts-b")  # and it can be installed again
    assert done.status == "succeeded" and journal["outcome"] == "activated"


class MemoryFeed:
    """A feed that holds its entries in memory: a manifest named ``nul.json`` cannot be a file on
    Windows, which is the point of the test that uses it."""

    def __init__(self, *entries: ch.FeedEntry) -> None:
        self._entries = list(entries)

    def entries(self) -> list[ch.FeedEntry]:
        return list(self._entries)


@pytest.mark.parametrize("bundle_id", ["nul", "con", "aux", "prn", "com1", "lpt9.test", "nul.x"])
async def test_a_bundle_id_that_is_a_windows_device_name_is_refused(
        tmp_path: Path, bundle_id: str) -> None:
    key = SigningKey("release-test")
    data = good_manifest(id=bundle_id)  # a valid identifier for the schema, not for a Windows file
    entry = ch.FeedEntry(f"{bundle_id}.json", json.dumps(data).encode("utf-8"),
                         key.signature_file(data).encode("utf-8"), "memory")
    backend = FakeBackend(tmp_path / "runtime", tmp_path / "server")
    manager = ToolchainManager(
        backend, MemoryFeed(entry), home=tmp_path / "home", keys=trusted_keys(key),
        activity=lambda: [], manifest_dirs=[], daemon_version=DAEMON, host_platform=HOST,
        now=lambda: FIXED)
    with pytest.raises(ChangeRefused) as refused:
        await manager.install(bundle_id)
    assert refused.value.code == "unsafe-bundle-id" and "reserved" in refused.value.message
    assert backend.installed_ids() == [] and not (tmp_path / "home" / "accepted").exists()
    shown = bundle_entry(await manager.channels_report(), bundle_id)
    assert shown["install"]["allowed"] is False and shown["install"]["request"] is None
    fine = mf.Manifest(good_manifest(id="console"), "0" * 64, "x.json")  # only exact names count
    assert ch.admit(fine, sg.SignatureVerdict("valid", "ok", "Signed."),
                    allow_unverified=False).allowed


async def test_only_a_leftover_is_logged_as_discarded_never_a_finished_install(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    lab.bundle("lts-b", klayout="0.31.0")
    await lab.install("lts-a")
    await lab.install("lts-b")  # the journal of the first install was a finished one
    assert [item["event"] for item in lab.state()["history"]] == ["install", "install"]


async def test_a_write_that_was_cut_short_leaves_no_stray_file_after_the_next_start(
        tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    lab.bundle("lts-a")
    await lab.install("lts-a")
    strays = [lab.home / ".state.json.4242.deadbeef.tmp",
              lab.home / "accepted" / ".lts-a.json.4242.deadbeef.tmp"]
    for stray in strays:
        stray.write_text("half a record", encoding="utf-8")
    lab.restart()
    await lab.manager.channels_report()  # the start of the next process recovers
    assert not any(stray.exists() for stray in strays)
    assert (lab.home / "accepted" / "lts-a.json").is_file()  # what was whole stays


# ---------------------------------------------------------------------------------------
# The fixtures of the window (app/src/ide/fixtures/toolchain-*.json) are answers of this engine
# ---------------------------------------------------------------------------------------

FIXTURES = Path(__file__).resolve().parents[2] / "app" / "src" / "ide" / "fixtures"


def skeleton(value: Any) -> Any:
    """The shape of a JSON document: every key, the type of every scalar, and for a list the
    distinct shapes of its elements. Two answers of the same engine to the same scenario have the
    same shape whatever their times, ids and digests are."""
    if isinstance(value, dict):
        return {key: skeleton(item) for key, item in sorted(value.items())}
    if isinstance(value, list):
        shapes = {json.dumps(skeleton(item), sort_keys=True) for item in value}
        return [json.loads(item) for item in sorted(shapes)]
    return type(value).__name__


async def answers_for_the_window(root: Path) -> dict[str, Any]:
    """Run the scenarios the window's reader is tested against and return what the daemon answered,
    by fixture file name. ``NANOMUCK_WRITE_FIXTURES=1`` writes them next to the window's tests
    (run this test file after a change of the engine's answers, then the window's vitest)."""
    found: dict[str, Any] = {}

    async def get(api: httpx.AsyncClient, path: str, **params: str) -> Any:
        answer = await api.get(path, params=params)
        assert answer.status_code == 200, answer.text
        return answer.json()

    # B and A installed, B active, A kept; an unsigned LTS bundle, an incompatible one, a signed
    # and an unsigned Preview bundle, a Custom one and a broken file
    (root / "one").mkdir()
    one = Lab(root / "one")
    one.bundle("lts-a")
    one.bundle("lts-b", klayout="0.31.0", created="2026-12-01T00:00:00Z")
    one.bundle("lts-unsigned", sign=False, created="2026-11-24T12:00:00Z")
    one.bundle("lts-future", compat=["requires: daemon >=9.0", "Needs about 8 GB of free disk."],
               created="2026-11-25T12:00:00Z")
    one.bundle("preview-b", channel="preview", klayout="0.32.0", created="2026-12-02T12:00:00Z")
    one.bundle("custom-c", channel="custom", sign=False, klayout="0.29.0")
    one.bundle("preview-unsigned", channel="preview", sign=False, klayout="0.33.0",
               created="2026-12-03T12:00:00Z")
    (one.server.manifests / "broken.json").write_text("{not json", encoding="utf-8")
    await one.install("lts-a")
    await one.install("lts-b")
    async with one.client() as api:
        found["toolchain-channels.json"] = await get(
            api, "/api/v1/toolchains/channels", appVersion=APP)
        found["toolchain-verdict-verified.json"] = (await api.post(
            "/api/v1/toolchains/custom/verdict",
            json={"baseBundleId": "lts-a", "overrides": {"klayout": "0.31.0"}})).json()
        found["toolchain-verdict-custom.json"] = (await api.post(
            "/api/v1/toolchains/custom/verdict",
            json={"baseBundleId": "lts-b", "overrides": {"openroad": "1" * 40}})).json()
        found["toolchain-verdict-refused.json"] = (await api.post(
            "/api/v1/toolchains/custom/verdict",
            json={"baseBundleId": "lts-b", "overrides": {"frobnicate": "1"}})).json()
        one.busy.append(BUSY)
        found["toolchain-channels-busy.json"] = await get(
            api, "/api/v1/toolchains/channels", appVersion=APP)
        one.busy.clear()
        found["toolchain-action-restore.json"] = (await api.post(
            "/api/v1/toolchains/restore", json={})).json()
        one.busy.append(BUSY)
        found["toolchain-refusal-busy.json"] = (await api.post(
            "/api/v1/toolchains/activate", json={"bundleId": "lts-b"})).json()
        one.busy.clear()
        found["toolchain-refusal-not-installed.json"] = (await api.post(
            "/api/v1/toolchains/activate", json={"bundleId": "preview-b"})).json()
        found["toolchain-refusal-unsigned.json"] = (await api.post(
            "/api/v1/toolchains/install", json={"bundleId": "lts-unsigned"})).json()

    (root / "two").mkdir()  # an install in flight while a build runs
    two = Lab(root / "two")
    two.bundle("lts-a")
    two.bundle("lts-b", klayout="0.31.0", created="2026-12-01T00:00:00Z")
    await two.install("lts-a")
    gate = two.backend.hold_next_fetch()
    async with two.client() as api:
        started = await api.post("/api/v1/toolchains/install", json={"bundleId": "lts-b"})
        found["toolchain-install-job.json"] = started.json()
        await two.backend.fetch_parked.wait()
        two.busy.append(BUSY)
        found["toolchain-channels-installing.json"] = await get(
            api, "/api/v1/toolchains/channels", appVersion=APP)
        gate.set()
        await two.manager.wait(started.json()["id"])

    (root / "three").mkdir()  # a download that died, and the next start of the daemon
    three = Lab(root / "three")
    three.bundle("lts-a")
    three.bundle("lts-b", klayout="0.31.0", created="2026-12-01T00:00:00Z")
    await three.install("lts-a")
    three.backend.crash_after_bytes = 128 * 1024
    job = await three.manager.install("lts-b")
    with pytest.raises(SimulatedCrash):
        await three.manager.wait(job.id)
    three.restart()
    async with three.client() as api:
        found["toolchain-channels-interrupted.json"] = await get(
            api, "/api/v1/toolchains/channels", appVersion=APP)

    (root / "four").mkdir()  # the real backend of this release: it reads, it cannot install
    key = SigningKey("release-test")
    server = Server(root / "four" / "server", key)
    server.bundle("lts-test")
    server.bundle("lts-other", klayout="0.31.0")
    runtime, projects = FakeRuntime(), ProjectService()
    resolver = EnvironmentResolver(runtime, projects, manifests=mf.ManifestSource(
        [server.manifests]), cache_seconds=0.0, now=lambda: FIXED, daemon_version=DAEMON)
    router = build_router(runtime, projects, resolver=resolver, home=root / "four" / "home",
                          feed=ch.DirectoryFeed(server.manifests), keys=trusted_keys(key),
                          activity=lambda: [])
    app = FastAPI()
    app.include_router(router)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://testserver") as api:
        found["toolchain-channels-readonly.json"] = await get(
            api, "/api/v1/toolchains/channels", appVersion=APP)
        found["toolchain-refusal-not-available.json"] = (await api.post(
            "/api/v1/toolchains/install", json={"bundleId": "lts-other"})).json()
    return found


async def test_the_windows_fixtures_are_what_the_engine_answers(tmp_path: Path) -> None:
    found = await answers_for_the_window(tmp_path)
    if os.environ.get("NANOMUCK_WRITE_FIXTURES") == "1":
        for name, body in found.items():
            (FIXTURES / name).write_text(json.dumps(body, indent=2) + "\n", encoding="utf-8",
                                         newline="\n")
        return
    for name, body in found.items():
        stored = json.loads((FIXTURES / name).read_text(encoding="utf-8"))
        assert skeleton(stored) == skeleton(body), (
            f"{name} no longer has the shape the engine answers: run this test with "
            "NANOMUCK_WRITE_FIXTURES=1, then the window's vitest")
    prefixes = ("toolchain-channels", "toolchain-verdict", "toolchain-action", "toolchain-refusal",
                "toolchain-install")  # the others (locks, environments) are TC-2's
    on_disk = sorted(path.name for path in FIXTURES.glob("toolchain-*.json")
                     if path.name.startswith(prefixes))
    assert on_disk == sorted(found), "a fixture of the window is not made by this test"


# ---------------------------------------------------------------------------------------
# The real backend of this release only reads
# ---------------------------------------------------------------------------------------


async def test_the_real_backend_reads_the_runtime_and_never_installs_or_activates(
        tmp_path: Path) -> None:
    key = SigningKey("release-test")
    server = Server(tmp_path / "server", key)
    server.bundle("lts-test")  # the same tools the fake runtime reports
    server.bundle("lts-other", klayout="0.31.0")  # served, but not what the runtime has
    projects = ProjectService()
    runtime = FakeRuntime()
    resolver = EnvironmentResolver(runtime, projects, manifests=mf.ManifestSource(
        [server.manifests]), cache_seconds=0.0, now=lambda: FIXED, daemon_version=DAEMON)
    home = tmp_path / "home"
    router = build_router(runtime, projects, resolver=resolver, home=home,
                          feed=ch.DirectoryFeed(server.manifests), keys=trusted_keys(key),
                          activity=lambda: [])
    manager = router.manager
    assert isinstance(manager.backend, WslRuntimeBackend) and manager.multi_bundle is False
    with pytest.raises(NotAvailable) as fetch:
        await manager.backend.fetch(BundleSpec.of(resolver.manifest_set().get("lts-test")),
                                    tmp_path / "staging", None)  # type: ignore[arg-type]
    assert str(fetch.value) == NOT_AVAILABLE == (
        "adding another bundle to the managed runtime needs clean-machine verification, which "
        "has not been done yet")
    with pytest.raises(NotAvailable):
        await manager.backend.activate(BundleSpec.of(resolver.manifest_set().get("lts-test")))
    assert await manager.backend.previous() is None
    app = FastAPI()
    app.include_router(router)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://testserver") as api:
        report = (await api.get("/api/v1/toolchains/channels")).json()
        assert report["backend"] == {
            "id": "wsl2-readonly", "multiBundle": False, "canInstall": False,
            "reason": NOT_AVAILABLE[0].upper() + NOT_AVAILABLE[1:] + "."}
        assert report["active"] == "lts-test"  # read from the runtime, through the detection
        assert [(item["bundleId"], item["source"]) for item in report["installed"]] == [
            ("lts-test", "detected")]
        assert report["restore"] == {"allowed": False, "reason": report["backend"]["reason"],
                                     "target": None, "request": None}
        entry = bundle_entry(report, "lts-test")
        assert entry["installed"] and entry["install"]["allowed"] is False
        assert entry["install"]["reason"] == "Already installed."
        other = bundle_entry(report, "lts-other")  # not installed: the backend says why not
        assert other["installed"] is False and other["install"]["allowed"] is False
        assert other["install"]["reason"] == report["backend"]["reason"]
        assert other["install"]["request"] is None and other["activate"]["allowed"] is False
        install = await api.post("/api/v1/toolchains/install", json={"bundleId": "lts-other"})
        assert install.status_code == 501 and install.json()["code"] == "not-available"
        assert install.json()["detail"] == report["backend"]["reason"]
        switch = await api.post("/api/v1/toolchains/activate", json={"bundleId": "lts-other"})
        assert switch.status_code == 501 and switch.json()["code"] == "not-available"
        same = await api.post("/api/v1/toolchains/activate", json={"bundleId": "lts-test"})
        assert same.status_code == 200 and same.json()["action"]["changed"] is False
        restore = await api.post("/api/v1/toolchains/restore", json={})
        assert restore.status_code == 409 and restore.json()["code"] == "nothing-to-restore"
    assert not home.exists()  # reading never wrote a journal, a state file or a staging folder
    # the refusal of a pinned run keeps the TC-2 wording when nothing can be installed
    project = projects.create(str(tmp_path), "p", "counter")
    await resolver.pin(project, "lts-test")
    runtime.tools["klayout"] = "KLayout 0.31.0"
    status = await resolver.lock_status(project)
    assert status["state"] == "pinned-mismatch"
    options = {item["id"]: item for item in status["options"]}
    assert options["install-pinned"]["available"] is False
    assert "cannot install or switch toolchain bundles yet" in options["install-pinned"]["reason"]


# ---------------------------------------------------------------------------------------
# The daemon app: the hunks of app.py
# ---------------------------------------------------------------------------------------


def test_the_daemon_wires_the_channel_routes_the_job_registry_and_the_activity_check(
        tmp_path: Path) -> None:
    from nanomuckd import app as daemon

    manager = daemon.toolchain_api.manager
    assert daemon.digital_jobs["toolchain"] is manager.jobs  # the job list, lookup and cancel
    assert daemon.toolchain_api.resolver.bundles is manager
    paths = daemon.app.openapi()["paths"]
    assert set(paths["/api/v1/toolchains/channels"]) == {"get"}
    for path in ("install", "activate", "restore", "custom/verdict"):
        assert set(paths[f"/api/v1/toolchains/{path}"]) == {"post"}
    assert isinstance(manager.backend, WslRuntimeBackend)  # this release only reads
    client = TestClient(daemon.app)
    foreign = {"Origin": "http://evil.example"}  # the guard of SEC-1 covers the new routes
    assert client.get("/api/v1/toolchains/channels", headers=foreign).status_code == 403
    assert client.post("/api/v1/toolchains/install", headers=foreign,
                       json={"bundleId": "lts-2026.1-candidate"}).status_code == 403
    answer = client.post("/api/v1/toolchains/install", json={"bundleId": "lts-2026.1-candidate"})
    assert answer.status_code == 501 and answer.json()["code"] == "not-available"
    assert "clean-machine verification" in answer.json()["detail"]
    # a build that is running is seen by the check that guards every change of the toolchain
    assert manager.activity is daemon.toolchain_activity
    running = Job(id="asic-testbusy0001", kind="asic_flow", projectRoot=str(tmp_path),
                  projectName="Busy project", status="running")
    daemon.flow_jobs._jobs[running.id] = running  # noqa: SLF001
    try:
        reasons = daemon.toolchain_activity()
    finally:
        del daemon.flow_jobs._jobs[running.id]  # noqa: SLF001
    assert any("Busy project" in item and "chip build" in item for item in reasons), reasons


def test_the_daemons_job_routes_list_look_up_and_cancel_a_toolchain_install(
        tmp_path: Path) -> None:
    from nanomuckd import app as daemon

    registry = daemon.digital_jobs["toolchain"]
    job = Job(id="toolchain-routetest01", kind="toolchain_install", projectRoot="",
              projectName="NanoMuck toolchains", runName="Toolchain install · lts-x",
              status="running", stage="fetching")
    registry.adopt(job)
    try:
        client = TestClient(daemon.app)
        listed = client.get("/api/v1/jobs")
        assert listed.status_code == 200 and job.id in [item["id"] for item in listed.json()]
        found = client.get(f"/api/v1/jobs/{job.id}")
        assert found.status_code == 200 and found.json()["kind"] == "toolchain_install"
        assert client.post(f"/api/v1/jobs/{job.id}/cancel").status_code == 200
        # the update check counts a running install as work that must not be interrupted
        summaries = [item.summary for item in daemon.updates_api.monitor.report().reasons]
        assert any("lts-x" in item for item in summaries), summaries
    finally:
        registry._jobs.pop(job.id, None)  # noqa: SLF001
    assert client.get(f"/api/v1/jobs/{job.id}").status_code == 404


# ---------------------------------------------------------------------------------------
# Real runtime (opt in: NANOMUCK_NATIVE_TESTS=1). It only reads: nothing is installed.
# ---------------------------------------------------------------------------------------


@pytest.mark.skipif(os.environ.get("NANOMUCK_NATIVE_TESTS") != "1",
                    reason="Requires the managed runtime (NANOMUCK_NATIVE_TESTS=1)")
async def test_the_real_managed_runtime_is_only_read_by_the_channel_report(
        tmp_path: Path) -> None:
    from nanomuckd.runtime import detect_runtime
    from test_toolchains import CANDIDATE

    runtime = detect_runtime()
    if runtime.status().status != "available":
        pytest.skip("the managed runtime is not set up on this machine")
    home = tmp_path / "home"
    router = build_router(runtime, ProjectService(), home=home, activity=lambda: [])
    app = FastAPI()
    app.include_router(router)
    candidate = json.loads(CANDIDATE.read_text(encoding="utf-8"))["id"]
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://testserver", timeout=300) as api:
        report = (await api.get("/api/v1/toolchains/channels")).json()
        assert report["backend"]["id"] == "wsl2-readonly"
        assert report["backend"]["canInstall"] is False
        assert report["trust"]["keys"] == []  # no signing key is shipped: nothing can be tested
        assert report["active"] == candidate, report["detected"]
        entry = bundle_entry(report, candidate)
        assert entry["installed"] is True and entry["active"] is True
        assert entry["trust"] == "unsigned" and entry["tested"] is False
        assert entry["compatibility"]["state"] in {"compatible", "unchecked"}
        install = await api.post("/api/v1/toolchains/install", json={"bundleId": candidate})
        assert install.status_code == 501 and install.json()["code"] == "not-available"
        restore = await api.post("/api/v1/toolchains/restore", json={})
        assert restore.status_code == 409 and restore.json()["code"] == "nothing-to-restore"
    assert not home.exists()  # nothing was written: no journal, no state, no staging folder
