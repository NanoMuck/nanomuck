"""A local *update server* for the TC-8 tests (tests/daemon/test_toolchain_staging.py).

Nothing here is real. The server is a directory,

    <root>/manifests/<bundle id>.json        a bundle manifest
    <root>/manifests/<bundle id>.json.sig    its detached Ed25519 signature (when it is signed)
    <root>/artifacts/<bundle id>/<file>      every piece of the bundle that a digest pins
    <root>/artifacts/<bundle id>/revisions.json
                                             what each piece pinned by a commit resolves to

the "tools" are a few kilobytes of text, and every signing key is generated at run time inside the
test and thrown away: the app's own trusted key list is empty, and no real key, certificate or
release credential ever enters the repository. The daemon can only verify a signature (it never
signs), so the signing half of RFC 8032 lives here, built on the verification primitives of
``nanomuckd.toolchains.signing``.

``UpdateServer.publish`` is generic (a manifest, the files it pins); the scenarios build their
manifests in the test and say what is wrong with the published bundle by editing the directory
afterwards (a changed artifact, a swapped signature, a removed file), which is how a bad mirror or
a tampered download looks to the daemon.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
from pathlib import Path
from typing import Any

from nanomuckd.toolchains import manifest as mf
from nanomuckd.toolchains import signing as sg


def _clamp(digest: bytes) -> int:
    scalar = int.from_bytes(digest[:32], "little")
    return (scalar & ((1 << 254) - 8)) | (1 << 254)


class SigningKey:
    """A throwaway Ed25519 key made inside a test. It is not a real key and signs nothing outside
    the tests; ``seed`` fixes it for a known-answer check."""

    def __init__(self, key_id: str, seed: bytes | None = None) -> None:
        self.id = key_id
        digest = hashlib.sha512(seed if seed is not None else os.urandom(32)).digest()
        self._scalar, self._prefix = _clamp(digest), digest[32:]
        self.public = sg.compress(sg.point_mul(self._scalar, sg.BASE))

    def sign(self, message: bytes) -> bytes:
        order = sg.GROUP_ORDER
        r = int.from_bytes(hashlib.sha512(self._prefix + message).digest(), "little") % order
        point = sg.compress(sg.point_mul(r, sg.BASE))
        k = int.from_bytes(hashlib.sha512(point + self.public + message).digest(),
                           "little") % order
        return point + ((r + k * self._scalar) % order).to_bytes(32, "little")

    def signature_file(self, manifest: dict[str, Any], *, bind: bool = False) -> str:
        """The text of ``<manifest>.json.sig``; ``bind`` also names the manifest it was made for."""
        signature = self.sign(sg.canonical_manifest_bytes(manifest))
        return sg.signature_text(self.id, signature, mf.sha256_json(manifest) if bind else None)

    def entry(self, channels: tuple[str, ...] = ("lts", "preview", "custom"),
              **changes: Any) -> dict[str, Any]:
        """The entry of this key in a ``trusted-keys.json`` document."""
        return {"id": self.id, "algorithm": "ed25519",
                "publicKey": base64.b64encode(self.public).decode("ascii"),
                "channels": list(channels), "status": "active", "notBefore": None,
                "notAfter": None, "note": "throwaway test key", **changes}


def trusted_keys(*keys: SigningKey, **changes: Any) -> sg.TrustedKeys:
    """The keys' public halves as the daemon would load them from a ``trusted-keys.json``."""
    document = {"schemaVersion": 1, "note": "test keys", "keys": [key.entry(**changes)
                                                                   for key in keys]}
    parsed = sg.parse_trusted_keys(json.dumps(document).encode("utf-8"), "test-keys.json")
    assert parsed.problems == [], parsed.problems
    return parsed


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def payload(bundle_id: str, name: str, size: int) -> bytes:
    """The bytes of an artifact: distinct per bundle and file, and big enough for several chunks."""
    seed = f"{bundle_id}/{name}/".encode()
    return (seed * (size // len(seed) + 1))[:size]


class UpdateServer:
    """A directory that serves bundles (see the module docstring)."""

    def __init__(self, root: Path, key: SigningKey) -> None:
        self.root, self.key = root, key
        self.manifests = root / "manifests"
        self.artifacts = root / "artifacts"
        self.manifests.mkdir(parents=True)

    def publish(self, manifest: dict[str, Any], files: dict[str, bytes],
                revisions: dict[str, str | None], *, sign: bool = True,
                key: SigningKey | None = None) -> None:
        """Put a bundle on the server: the manifest, the files it pins by digest and what each
        piece pinned by a commit resolves to, signed with ``key`` (default: the server's)."""
        bundle_id = manifest["id"]
        folder = self.artifacts / bundle_id
        folder.mkdir(parents=True, exist_ok=True)
        for name, content in files.items():
            (folder / name).write_bytes(content)
        (folder / "revisions.json").write_text(json.dumps(revisions), encoding="utf-8")
        path = self.manifests / f"{bundle_id}.json"
        path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8", newline="\n")
        if sign:
            self.sign(bundle_id, key or self.key)
        else:
            self.unsign(bundle_id)  # a bundle published again unsigned keeps no old signature

    def sign(self, bundle_id: str, key: SigningKey) -> None:
        """(Re)sign the manifest that is on the server now."""
        data = json.loads((self.manifests / f"{bundle_id}.json").read_text(encoding="utf-8"))
        (self.manifests / f"{bundle_id}.json.sig").write_text(
            key.signature_file(data), encoding="utf-8", newline="\n")

    def unsign(self, bundle_id: str) -> None:
        (self.manifests / f"{bundle_id}.json.sig").unlink(missing_ok=True)

    def edit(self, bundle_id: str, **changes: Any) -> None:
        """Change a field of the published manifest without touching its signature."""
        path = self.manifests / f"{bundle_id}.json"
        data = json.loads(path.read_text(encoding="utf-8"))
        data.update(changes)
        path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8", newline="\n")
