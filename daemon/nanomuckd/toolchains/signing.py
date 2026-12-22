"""Authenticity of a toolchain bundle manifest (TC-4): a detached Ed25519 signature.

A manifest says which tools a bundle is made of and the digest of each one, so whoever can change a
manifest can change what gets installed. A *detached signature* proves the manifest is the one a
holder of a trusted key published. It covers the **canonical manifest bytes**: the same
sorted-key, no-whitespace, ASCII JSON ``manifest.canonical_json`` already uses for the manifest's
identity, so line endings and key order never matter.

* The signature sits beside the manifest as ``<manifest file>.sig`` (a small JSON document, see
  ``parse_signature``). It is never inside the manifest, whose schema is closed.
* The public keys that count are listed in ``trusted-keys.json`` next to this file. **In this
  repository that list is empty**: no real signing key exists, real keys live in release
  infrastructure, and nothing here is signed. Tests generate throwaway keys at run time and hand
  them in as a ``TrustedKeys``; they never use the file.
* Verification is the RFC 8032 algorithm in pure standard-library Python (a manifest is verified
  once, a few milliseconds each). ``cryptography`` is installed in the developer environment but is
  not a declared runtime dependency of the daemon, so nothing here imports it; the tests compare
  this implementation with it when it is present. ``SignatureVerifier`` is the seam to swap it.
* This module can verify and never sign: signing code and private keys do not belong to the app.

The verdict is one of ``valid``, ``missing`` (no signature file), ``invalid`` (a signature that does
not verify, is malformed or was made for another manifest) and ``untrusted`` (well formed, but the
key is unknown, revoked, outside its validity window or not allowed to sign this channel).
Only ``valid`` is ever accepted into the LTS or Preview channel (``channels.admit``).
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import json
import re
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Protocol

from nanomuckd.toolchains.manifest import canonical_json, sha256_json

SIGNATURE_SCHEMA_VERSION = 1
ALGORITHM = "ed25519"
SIGNATURE_SUFFIX = ".sig"
MAX_SIGNATURE_BYTES = 8 * 1024
MAX_KEYS_BYTES = 256 * 1024
TRUSTED_KEYS_NAME = "trusted-keys.json"
CHANNEL_IDS = ("lts", "preview", "custom")
_IDENTIFIER = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
_SHA256 = re.compile(r"^[0-9a-f]{64}$")
_TIMESTAMP = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z$")

# ---------------------------------------------------------------------------------------
# Ed25519 (RFC 8032, section 5.1): the twisted Edwards curve -x^2 + y^2 = 1 + d x^2 y^2 over
# GF(2^255 - 19), points in extended homogeneous coordinates (X, Y, Z, T), x = X/Z, y = Y/Z,
# x*y = T/Z. Everything verified here is public, so no constant-time arithmetic is needed.
# ---------------------------------------------------------------------------------------

P = 2**255 - 19
GROUP_ORDER = 2**252 + 27742317777372353535851937790883648493
D = -121665 * pow(121666, P - 2, P) % P
_SQRT_M1 = pow(2, (P - 1) // 4, P)
Point = tuple[int, int, int, int]
IDENTITY: Point = (0, 1, 1, 0)


def point_add(p: Point, q: Point) -> Point:
    """The unified, complete addition of RFC 8032 section 5.1.4 (it also doubles a point)."""
    a = (p[1] - p[0]) * (q[1] - q[0]) % P
    b = (p[1] + p[0]) * (q[1] + q[0]) % P
    c = 2 * p[3] * q[3] * D % P
    d = 2 * p[2] * q[2] % P
    e, f, g, h = b - a, d - c, d + c, b + a
    return e * f % P, g * h % P, f * g % P, e * h % P


def point_mul(scalar: int, point: Point) -> Point:
    """``scalar * point`` by double and add."""
    result = IDENTITY
    while scalar > 0:
        if scalar & 1:
            result = point_add(result, point)
        point = point_add(point, point)
        scalar >>= 1
    return result


def point_equal(p: Point, q: Point) -> bool:
    return (p[0] * q[2] - q[0] * p[2]) % P == 0 and (p[1] * q[2] - q[1] * p[2]) % P == 0


def _recover_x(y: int, sign: int) -> int | None:
    if y >= P:
        return None
    x2 = (y * y - 1) * pow(D * y * y + 1, P - 2, P) % P
    if x2 == 0:
        return None if sign else 0
    x = pow(x2, (P + 3) // 8, P)
    if (x * x - x2) % P != 0:
        x = x * _SQRT_M1 % P
    if (x * x - x2) % P != 0:
        return None
    if (x & 1) != sign:
        x = P - x
    return x


def compress(point: Point) -> bytes:
    """The 32-byte encoding of a point: y, and the parity of x in the top bit."""
    z_inverse = pow(point[2], P - 2, P)
    x = point[0] * z_inverse % P
    y = point[1] * z_inverse % P
    return int.to_bytes(y | ((x & 1) << 255), 32, "little")


def decompress(data: bytes) -> Point | None:
    """The point a 32-byte encoding names; None for a non-canonical or off-curve encoding."""
    if len(data) != 32:
        return None
    y = int.from_bytes(data, "little")
    sign = y >> 255
    y &= (1 << 255) - 1
    x = _recover_x(y, sign)
    if x is None:
        return None
    return x, y, 1, x * y % P


_BASE_Y = 4 * pow(5, P - 2, P) % P
_BASE_X = _recover_x(_BASE_Y, 0)
assert _BASE_X is not None
BASE: Point = (_BASE_X, _BASE_Y, 1, _BASE_X * _BASE_Y % P)


def ed25519_verify(public_key: bytes, message: bytes, signature: bytes) -> bool:
    """RFC 8032 verification of a pure Ed25519 signature (the cofactorless equation OpenSSL
    checks). False for anything malformed, a signature scalar that is not reduced (malleability),
    or an encoding that is not canonical. Never raises on bad input."""
    if len(public_key) != 32 or len(signature) != 64:
        return False
    a = decompress(public_key)
    r = decompress(signature[:32])
    if a is None or r is None:
        return False
    s = int.from_bytes(signature[32:], "little")
    if s >= GROUP_ORDER:
        return False
    digest = hashlib.sha512(signature[:32] + public_key + message).digest()
    h = int.from_bytes(digest, "little") % GROUP_ORDER
    return point_equal(point_mul(s, BASE), point_add(r, point_mul(h, a)))


class SignatureVerifier(Protocol):
    """The seam for another implementation (for example ``cryptography`` once it is a declared
    dependency): the public key, the message and the 64-byte signature in, a verdict out."""

    def __call__(self, public_key: bytes, message: bytes, signature: bytes) -> bool: ...


# ---------------------------------------------------------------------------------------
# The signature document
# ---------------------------------------------------------------------------------------


class SignatureFormatError(ValueError):
    """The signature document cannot be read; the message says why."""


@dataclass(frozen=True)
class SignatureDocument:
    key_id: str
    signature: bytes
    manifest_sha256: str | None  # advisory: names the manifest the signer meant, never trusted


def canonical_manifest_bytes(manifest: dict[str, Any]) -> bytes:
    """The bytes a signature covers: the manifest's canonical JSON, ASCII."""
    return canonical_json(manifest).encode("ascii")


def signature_path(manifest_path: str | Path) -> Path:
    """Where the detached signature of a manifest file lives: ``<name>.json.sig``."""
    path = Path(manifest_path)
    return path.with_name(path.name + SIGNATURE_SUFFIX)


def _b64(text: Any, size: int, what: str) -> bytes:
    if not isinstance(text, str):
        raise SignatureFormatError(f"{what} must be base64 text")
    try:
        raw = base64.b64decode(text.encode("ascii"), validate=True)
    except (binascii.Error, UnicodeError) as error:
        raise SignatureFormatError(f"{what} is not valid base64") from error
    if len(raw) != size:
        raise SignatureFormatError(f"{what} must be {size} bytes, not {len(raw)}")
    return raw


def parse_signature(raw: bytes) -> SignatureDocument:
    """Read a detached signature document. It is closed: an unknown key is an error, so a
    document with extra claims cannot be mistaken for a plain signature."""
    if len(raw) > MAX_SIGNATURE_BYTES:
        raise SignatureFormatError("the signature file is larger than 8 KiB")
    try:
        data = json.loads(raw.decode("utf-8-sig"))
    except (UnicodeError, ValueError) as error:
        raise SignatureFormatError(f"the signature file is not valid JSON ({error})") from error
    if not isinstance(data, dict):
        raise SignatureFormatError("the signature file must be a JSON object")
    unknown = sorted(set(data) - {"schemaVersion", "algorithm", "keyId", "signature",
                                  "manifestSha256"})
    if unknown:
        raise SignatureFormatError("the signature file has unknown fields: " + ", ".join(unknown))
    if data.get("schemaVersion") != SIGNATURE_SCHEMA_VERSION:
        raise SignatureFormatError(f"schemaVersion must be {SIGNATURE_SCHEMA_VERSION}")
    if data.get("algorithm") != ALGORITHM:
        raise SignatureFormatError(f"algorithm must be {ALGORITHM}")
    key_id = data.get("keyId")
    if not isinstance(key_id, str) or not _IDENTIFIER.match(key_id):
        raise SignatureFormatError("keyId must be a lower-case identifier")
    digest = data.get("manifestSha256")
    if digest is not None and not (isinstance(digest, str) and _SHA256.match(digest)):
        raise SignatureFormatError("manifestSha256 must be 64 lower-case hexadecimal digits")
    return SignatureDocument(key_id, _b64(data.get("signature"), 64, "signature"), digest)


def signature_text(key_id: str, signature: bytes, manifest_sha256: str | None = None) -> str:
    """The text of a signature file (used by the release tooling and the tests; the app never
    writes one)."""
    document: dict[str, Any] = {
        "schemaVersion": SIGNATURE_SCHEMA_VERSION, "algorithm": ALGORITHM, "keyId": key_id,
        "signature": base64.b64encode(signature).decode("ascii")}
    if manifest_sha256 is not None:
        document["manifestSha256"] = manifest_sha256
    return json.dumps(document, indent=2) + "\n"


# ---------------------------------------------------------------------------------------
# Trusted keys
# ---------------------------------------------------------------------------------------


@dataclass(frozen=True)
class TrustedKey:
    id: str
    public_key: bytes
    channels: frozenset[str]
    status: str = "active"  # active | revoked
    not_before: datetime | None = None
    not_after: datetime | None = None
    note: str | None = None

    def as_dict(self) -> dict[str, Any]:
        return {"id": self.id, "channels": sorted(self.channels), "status": self.status,
                "notBefore": _time_text(self.not_before), "notAfter": _time_text(self.not_after),
                "fingerprint": hashlib.sha256(self.public_key).hexdigest()[:16],
                "note": self.note}


@dataclass
class TrustedKeys:
    """The public keys whose signatures count. ``problems`` lists what could not be used from the
    file (an invalid or ambiguous key is dropped, never half trusted)."""

    keys: dict[str, TrustedKey] = field(default_factory=dict)
    source: str = "(none)"
    note: str = ""
    problems: list[str] = field(default_factory=list)

    def get(self, key_id: str) -> TrustedKey | None:
        return self.keys.get(key_id)

    def as_dict(self) -> dict[str, Any]:
        return {"source": self.source, "note": self.note, "problems": list(self.problems),
                "keys": [key.as_dict() for key in self.keys.values()]}


def _time_text(moment: datetime | None) -> str | None:
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ") if moment else None


def _moment(value: Any, what: str) -> datetime | None:
    if value is None:
        return None
    if not (isinstance(value, str) and _TIMESTAMP.match(value)):
        raise ValueError(f"{what} must be a UTC time such as 2026-01-01T00:00:00Z or null")
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def _read_key(entry: Any) -> TrustedKey:
    if not isinstance(entry, dict):
        raise ValueError("a key entry must be an object")
    unknown = sorted(set(entry) - {"id", "algorithm", "publicKey", "channels", "status",
                                   "notBefore", "notAfter", "note"})
    if unknown:
        raise ValueError("unknown fields: " + ", ".join(unknown))
    key_id = entry.get("id")
    if not isinstance(key_id, str) or not _IDENTIFIER.match(key_id):
        raise ValueError("id must be a lower-case identifier")
    if entry.get("algorithm") != ALGORITHM:
        raise ValueError(f"algorithm must be {ALGORITHM}")
    try:
        public_key = _b64(entry.get("publicKey"), 32, "publicKey")
    except SignatureFormatError as error:
        raise ValueError(str(error)) from error
    point = decompress(public_key)
    if point is None:
        raise ValueError("publicKey is not a valid Ed25519 point")
    if point_equal(point_mul(8, point), IDENTITY):
        raise ValueError("publicKey has a small order, so it cannot be a signing key")
    channels = entry.get("channels")
    if (not isinstance(channels, list) or not channels
            or any(item not in CHANNEL_IDS for item in channels)):
        raise ValueError("channels must be a non-empty list of lts, preview or custom")
    status = entry.get("status", "active")
    if status not in {"active", "revoked"}:
        raise ValueError("status must be active or revoked")
    note = entry.get("note")
    if note is not None and not isinstance(note, str):
        raise ValueError("note must be text")
    return TrustedKey(key_id, public_key, frozenset(channels), status,
                      _moment(entry.get("notBefore"), "notBefore"),
                      _moment(entry.get("notAfter"), "notAfter"), note)


def parse_trusted_keys(raw: bytes, source: str = TRUSTED_KEYS_NAME) -> TrustedKeys:
    """The key list of a ``trusted-keys.json`` document. Never raises: what cannot be read is
    reported in ``problems`` and trusts nothing."""
    result = TrustedKeys(source=source)
    if len(raw) > MAX_KEYS_BYTES:
        result.problems.append("the trusted keys file is larger than 256 KiB: no key is trusted")
        return result
    try:
        data = json.loads(raw.decode("utf-8-sig"))
    except (UnicodeError, ValueError) as error:
        result.problems.append(f"the trusted keys file is not valid JSON ({error}): no key is "
                               "trusted")
        return result
    if not isinstance(data, dict) or data.get("schemaVersion") != 1 \
            or not isinstance(data.get("keys"), list):
        result.problems.append("the trusted keys file is not a version 1 key list: no key is "
                               "trusted")
        return result
    result.note = data["note"] if isinstance(data.get("note"), str) else ""
    counts: dict[str, int] = {}
    parsed: list[TrustedKey] = []
    for index, entry in enumerate(data["keys"]):
        try:
            key = _read_key(entry)
        except ValueError as error:
            result.problems.append(f"key {index}: {error}; it is not trusted")
            continue
        counts[key.id] = counts.get(key.id, 0) + 1
        parsed.append(key)
    for key_id, count in counts.items():
        if count > 1:
            result.problems.append(f"key id '{key_id}' appears {count} times; none of them is "
                                   "trusted (an ambiguous key must not be resolved by order)")
    for key in parsed:
        if counts[key.id] == 1:
            result.keys[key.id] = key
    return result


def trusted_keys_path() -> Path:
    """The key list shipped with the daemon (beside this module)."""
    return Path(__file__).with_name(TRUSTED_KEYS_NAME)


def load_trusted_keys(path: Path | None = None) -> TrustedKeys:
    """The keys in ``path`` (default: the file shipped with the daemon). A missing file trusts
    nothing and says so: an installation that lost the file accepts no signature, it does not
    accept every one."""
    chosen = path or trusted_keys_path()
    try:
        raw = chosen.read_bytes()
    except OSError as error:
        result = TrustedKeys(source=chosen.name)
        result.problems.append(f"the trusted keys file cannot be read ({error.strerror or error}): "
                               "no signature can be accepted")
        return result
    return parse_trusted_keys(raw, chosen.name)


# ---------------------------------------------------------------------------------------
# The verdict
# ---------------------------------------------------------------------------------------


@dataclass(frozen=True)
class SignatureVerdict:
    """What a manifest's signature amounts to. ``state`` is valid, missing, invalid or untrusted;
    ``code`` says exactly why; ``message`` is a sentence for the screen."""

    state: str
    code: str
    message: str
    key_id: str | None = None

    @property
    def valid(self) -> bool:
        return self.state == "valid"

    def as_dict(self) -> dict[str, Any]:
        return {"state": self.state, "code": self.code, "message": self.message,
                "keyId": self.key_id}


def verify_manifest(manifest: dict[str, Any], signature: bytes | None, keys: TrustedKeys, *,
                    channel: str | None = None, now: datetime | None = None,
                    verifier: SignatureVerifier = ed25519_verify) -> SignatureVerdict:
    """The verdict on ``manifest`` (its parsed JSON) and the bytes of its detached signature
    (None: there is no signature file). ``channel`` defaults to the manifest's own."""
    if signature is None:
        return SignatureVerdict("missing", "no-signature", "This manifest has no signature.")
    try:
        document = parse_signature(signature)
    except SignatureFormatError as error:
        return SignatureVerdict("invalid", "bad-format", f"The signature cannot be read: {error}.")
    key = keys.get(document.key_id)
    if key is None:
        return SignatureVerdict(
            "untrusted", "unknown-key", f"The signing key '{document.key_id}' is not one this app "
            "trusts.", document.key_id)
    wanted = channel or str(manifest.get("channel"))
    moment = now or datetime.now(UTC)
    if key.status == "revoked":
        return SignatureVerdict("untrusted", "revoked-key",
                                f"The signing key '{key.id}' has been revoked.", key.id)
    if key.not_before and moment < key.not_before:
        return SignatureVerdict("untrusted", "key-not-yet-valid",
                                f"The signing key '{key.id}' is not valid yet.", key.id)
    if key.not_after and moment > key.not_after:
        return SignatureVerdict("untrusted", "key-expired",
                                f"The signing key '{key.id}' has expired.", key.id)
    if wanted not in key.channels:
        return SignatureVerdict(
            "untrusted", "key-not-for-channel",
            f"The signing key '{key.id}' is not allowed to sign {wanted} bundles.", key.id)
    if document.manifest_sha256 is not None and document.manifest_sha256 != sha256_json(manifest):
        return SignatureVerdict(
            "invalid", "manifest-mismatch",
            "The signature was made for a different manifest than this one: the manifest changed "
            "after it was signed.", key.id)
    try:
        genuine = verifier(key.public_key, canonical_manifest_bytes(manifest), document.signature)
    except Exception:  # noqa: BLE001 - a verifier that fails is a signature that does not verify
        genuine = False
    if not genuine:
        return SignatureVerdict(
            "invalid", "bad-signature",
            f"The signature does not verify with key '{key.id}': the manifest is not what was "
            "signed.", key.id)
    return SignatureVerdict("valid", "ok", f"Signed by key '{key.id}'.", key.id)
