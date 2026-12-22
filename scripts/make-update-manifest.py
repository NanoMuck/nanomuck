#!/usr/bin/env python3
"""Build the update manifest (latest.json, Tauri updater format) from release artifacts and their
signature files (checklist UPD-1). It never signs.

    .venv\\Scripts\\python.exe scripts\\make-update-manifest.py --version 0.4.1 ^
        --artifact windows-x86_64-nsis=dist-release\\NanoMuck_0.4.1_x64-setup.exe ^
        --url-prefix https://downloads.example.org/nanomuck/v0.4.1/ ^
        --notes-file docs/RELEASE_NOTES.md --output dist-release/latest.json

``tauri build`` signs the installer when ``TAURI_SIGNING_PRIVATE_KEY`` is set (release
infrastructure only; the key is never in this repository) and writes ``<installer>.sig`` beside it.
This script takes that file as it is. It refuses, exit status 2 and every reason listed, when:

* an artifact has no signature file, or the file is empty, is not base64, or is not a minisign
  signature (four lines: untrusted comment, signature, trusted comment, global signature);
* the signature was made for another file or another version than the one announced (the signed
  trusted comment names the file and the version: the app is configured with
  ``requireSignedVersion``, so such an update would be refused on every machine anyway);
* the signature was made by another key than the public key in ``src-tauri/tauri.conf.json``;
* the configuration still holds the placeholder key or the placeholder update address, or its
  version is not the version announced (``--no-config-check`` skips these, for tests only);
* an address is not https, does not name the artifact's file, or a platform is named wrongly or
  twice.

Signature check. The manifest is not signed (a limit of the updater: the endpoint's answer is only
protected by TLS), the installer is. When the ``cryptography`` package is installed and the public
key is known, the signature of every installer is verified here with the same algorithm the app
uses (BLAKE2b prehash, Ed25519, the global signature over the trusted comment): a wrong key or a
changed file is stopped before anything is published. Without that package the structure is checked
and the result says so; ``--verify always`` turns that into a refusal. The app verifies again on
every machine: that check, the download and the install are class C evidence and are not made here.

    --check FILE     validate an existing manifest instead of building one
    --artifact-dir D with --check: also check the sizes, hashes and signatures of the files in D
"""

from __future__ import annotations

import argparse
import base64
import binascii
import hashlib
import json
import os
import re
import sys
import tempfile
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "daemon"))

from nanomuckd.updates.compat import Version, compare_versions  # noqa: E402

DEFAULT_CONFIG = "src-tauri/tauri.conf.json"
PLATFORM = re.compile(
    r"^(windows|linux|darwin)-(x86_64|aarch64|i686|armv7)(-(nsis|msi|deb|rpm|appimage|app))?$")
PUBLIC_KEY_COMMENT = "untrusted comment: minisign public key"
TRUSTED_PREFIX = "trusted comment: "
MAX_NOTES = 20_000
CHUNK = 1024 * 1024
UNSIGNED_HELP = (
    "This script never signs. Build with TAURI_SIGNING_PRIVATE_KEY set in the release "
    "infrastructure (tauri build then writes the .sig beside the installer), or sign the "
    "installer there with `tauri signer sign --app-version <version>`, and pass that file.")


class Refused(Exception):
    """The input cannot become a manifest. ``problems`` lists every reason found."""

    def __init__(self, problems: list[str]) -> None:
        super().__init__("; ".join(problems))
        self.problems = problems


# ----------------------------------------------------------------------------------- minisign


@dataclass(frozen=True)
class Signature:
    untrusted_comment: str
    algorithm: bytes
    key_id: bytes
    signature: bytes
    trusted_comment: str
    global_signature: bytes

    @property
    def prehashed(self) -> bool:
        return self.algorithm == b"ED"

    def fields(self) -> dict[str, str]:
        """The trusted comment's tab-separated ``key:value`` fields (the file, the version)."""
        found: dict[str, str] = {}
        for field in self.trusted_comment.split("\t"):
            name, _, value = field.partition(":")
            if name and name not in found:
                found[name] = value
        return found


@dataclass(frozen=True)
class PublicKey:
    algorithm: bytes
    key_id: bytes
    key: bytes


def _b64(text: str, size: int | None, what: str) -> bytes:
    try:
        raw = base64.b64decode("".join(text.split()), validate=True)
    except (binascii.Error, ValueError):
        raise Refused([f"{what} is not valid base64"]) from None
    if size is not None and len(raw) != size:
        raise Refused([f"{what} has {len(raw)} bytes, expected {size}"])
    return raw


def decode_text(text: str, what: str) -> str:
    try:
        return _b64(text, None, what).decode("utf-8")
    except UnicodeDecodeError:
        raise Refused([f"{what} does not decode to text"]) from None


def parse_signature(file_text: str) -> Signature:
    """The contents of a ``.sig`` file: the base64 of a four-line minisign signature."""
    if not file_text.strip():
        raise Refused(["the signature file is empty"])
    lines = decode_text(file_text, "the signature").split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    if len(lines) != 4 or not lines[0].startswith("untrusted comment:") \
            or not lines[2].startswith(TRUSTED_PREFIX):
        raise Refused(["the signature is not a minisign signature "
                       "(untrusted comment, signature, trusted comment, global signature)"])
    body = _b64(lines[1], 74, "the signature")
    if body[:2] not in (b"Ed", b"ED"):
        raise Refused(["the signature uses an algorithm the updater does not support"])
    return Signature(lines[0], body[:2], body[2:10], body[10:],
                     lines[2][len(TRUSTED_PREFIX):], _b64(lines[3], 64, "the global signature"))


def parse_public_key(file_text: str) -> PublicKey:
    """The public key as ``plugins.updater.pubkey`` holds it: the base64 of a minisign .pub file."""
    lines = decode_text(file_text, "the public key").split("\n")
    if len(lines) < 2 or not lines[0].startswith(PUBLIC_KEY_COMMENT):
        raise Refused(["the public key is not a minisign public key"])
    body = _b64(lines[1], 42, "the public key")
    if body[:2] not in (b"Ed", b"ED"):
        raise Refused(["the public key uses an algorithm the updater does not support"])
    return PublicKey(body[:2], body[2:10], body[10:])


def _blake2b(path: Path) -> bytes:
    digest = hashlib.blake2b(digest_size=64)
    with path.open("rb") as handle:
        while chunk := handle.read(CHUNK):
            digest.update(chunk)
    return digest.digest()


def cryptography_available() -> bool:
    try:
        import cryptography.hazmat.primitives.asymmetric.ed25519  # noqa: F401
    except ImportError:
        return False
    return True


def verify_signature(artifact: Path, signature: Signature, key: PublicKey) -> None:
    """The check the app makes (minisign-verify): same key id, then the signature of the file (or
    of its BLAKE2b-512 hash, for a prehashed signature), then the global signature over the
    signature and the trusted comment. Needs the ``cryptography`` package."""
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

    if signature.key_id != key.key_id:
        raise Refused(["the signature was made by a different key than the public key"])
    public = Ed25519PublicKey.from_public_bytes(key.key)
    message = _blake2b(artifact) if signature.prehashed else artifact.read_bytes()
    try:
        public.verify(signature.signature, message)
        public.verify(signature.global_signature,
                      signature.signature + signature.trusted_comment.encode("utf-8"))
    except InvalidSignature:
        raise Refused(["the signature does not verify with the public key (the file or the "
                       "signature was changed, or another key made it)"]) from None


# ------------------------------------------------------------------------------------ config


@dataclass(frozen=True)
class Config:
    version: str | None
    pubkey: str | None
    endpoints: list[str]
    create_artifacts: bool


def read_config(path: Path) -> Config:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise Refused([f"{path}: cannot read the Tauri configuration ({error})"]) from None
    updater = (data.get("plugins") or {}).get("updater") or {}
    endpoints = [item for item in updater.get("endpoints", []) if isinstance(item, str)]
    artifacts = (data.get("bundle") or {}).get("createUpdaterArtifacts")
    return Config(data.get("version"), updater.get("pubkey"), endpoints,
                  artifacts in (True, "v1Compatible"))


def config_problems(config: Config, version: str) -> list[str]:
    problems = []
    if config.version != version:
        problems.append(f"the Tauri configuration is for version {config.version}, not {version}")
    if not config.create_artifacts:
        problems.append("bundle.createUpdaterArtifacts is not enabled in the Tauri configuration")
    try:
        parse_public_key(config.pubkey or "")
    except Refused:
        problems.append("plugins.updater.pubkey is not a public key yet (it still holds the "
                        "placeholder): set the public key of the release signing key")
    if not config.endpoints:
        problems.append("plugins.updater.endpoints is empty")
    for endpoint in config.endpoints:
        parts = urlsplit(endpoint)
        if parts.scheme != "https" or not parts.hostname or parts.hostname.endswith(".invalid"):
            problems.append(f"update endpoint {endpoint!r} is a placeholder or not https: set the "
                            "address the manifest is published at")
    return problems


# ---------------------------------------------------------------------------------- manifest


def parse_pairs(items: list[str], what: str) -> dict[str, str]:
    pairs: dict[str, str] = {}
    problems = []
    for item in items:
        key, separator, value = item.partition("=")
        if not separator or not key or not value:
            problems.append(f"{what} must be written PLATFORM=VALUE, not {item!r}")
        elif key in pairs:
            problems.append(f"{what} for {key} is given twice")
        else:
            pairs[key] = value
    if problems:
        raise Refused(problems)
    return pairs


def check_url(url: str, artifact_name: str | None) -> str | None:
    parts = urlsplit(url)
    if parts.scheme != "https" or not parts.hostname:
        return f"{url!r} is not an https address"
    last = unquote(parts.path.rsplit("/", 1)[-1])
    if artifact_name is not None and last != artifact_name:
        return f"{url!r} does not end in the artifact's file name {artifact_name!r}"
    return None


def check_signature_for(signature: Signature, artifact_name: str | None, version: str) -> list[str]:
    problems = []
    fields = signature.fields()
    if artifact_name is not None and "file" in fields and fields["file"] != artifact_name:
        problems.append(f"the signature was made for {fields['file']!r}, not {artifact_name!r}")
    signed = fields.get("version")
    if signed is None:
        problems.append("the signature does not say which version it was made for (sign with "
                        "`tauri build`, or `tauri signer sign --app-version`)")
    elif compare_versions(signed.lstrip("v"), version) != 0:
        problems.append(f"the signature was made for version {signed}, not {version}")
    return problems


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(CHUNK):
            digest.update(chunk)
    return digest.hexdigest()


def rfc3339(value: str) -> str:
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise Refused([f"--pub-date {value!r} is not an RFC 3339 date and time"]) from None
    if parsed.tzinfo is None:
        raise Refused([f"--pub-date {value!r} has no time zone (write it as ...Z)"])
    return parsed.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def build_manifest(
    *, version: str, artifacts: dict[str, str], signatures: dict[str, str],
    url_prefix: str | None, urls: dict[str, str], notes: str, pub_date: str,
    channel: str, config: Config | None, verify: str,
) -> tuple[dict, list[str]]:
    """The manifest and the notes about what was and was not checked. Raises ``Refused`` with
    every problem found, so one run shows everything that has to be fixed."""
    problems: list[str] = []
    messages: list[str] = []
    if Version.parse(version) is None:
        raise Refused([f"{version!r} is not a version (for example 0.4.1 or 0.5.0-beta.1)"])
    if not artifacts:
        raise Refused(["no artifact was given (--artifact PLATFORM=PATH)"])
    if not url_prefix and not urls:
        problems.append("no address was given (--url-prefix or --url PLATFORM=URL)")
    if url_prefix and not url_prefix.startswith("https://"):
        problems.append(f"--url-prefix {url_prefix!r} is not an https address")
    if len(notes) > MAX_NOTES:
        problems.append(f"the release notes are {len(notes)} characters; the limit is {MAX_NOTES}")
    if any(ord(char) < 32 and char not in "\n\t\r" for char in notes):
        problems.append("the release notes contain control characters")
    if config is not None:
        problems += config_problems(config, version)
    key = None
    if config is not None:
        try:
            key = parse_public_key(config.pubkey or "")
        except Refused:
            key = None
    can_verify = cryptography_available() and key is not None
    if verify == "always" and not can_verify:
        problems.append("--verify always needs the cryptography package and a public key from the "
                        "Tauri configuration")
    platforms: dict[str, dict] = {}
    details: dict[str, dict] = {}
    for name, path_text in sorted(artifacts.items()):
        if not PLATFORM.match(name):
            problems.append(f"{name!r} is not a platform key (for example windows-x86_64-nsis)")
            continue
        artifact = Path(path_text)
        if not artifact.is_file() or artifact.stat().st_size == 0:
            problems.append(f"{name}: the artifact {path_text} is missing or empty")
            continue
        sig_path = Path(signatures.get(name, f"{path_text}.sig"))
        if not sig_path.is_file():
            problems.append(f"{name}: UNSIGNED, {sig_path} does not exist. {UNSIGNED_HELP}")
            continue
        sig_text = sig_path.read_text(encoding="utf-8-sig").strip()
        try:
            signature = parse_signature(sig_text)
        except Refused as error:
            problems += [f"{name}: {sig_path}: {item}. {UNSIGNED_HELP}" for item in error.problems]
            continue
        problems += [f"{name}: {item}" for item in
                     check_signature_for(signature, artifact.name, version)]
        if key is not None and signature.key_id != key.key_id:
            problems.append(f"{name}: the signature was made by a different key than the public "
                            "key in the Tauri configuration, so no installed app would accept it")
        elif can_verify and verify != "never":
            try:
                verify_signature(artifact, signature, key)
                messages.append(f"{name}: signature verified with the public key of the "
                                "configuration")
            except Refused as error:
                problems += [f"{name}: {item}" for item in error.problems]
        elif verify != "never":
            messages.append(f"{name}: signature structure checked only (no cryptography package or "
                            "no public key here); the app verifies it on every machine")
        url = urls.get(name) or (f"{url_prefix.rstrip('/')}/{quote(artifact.name, safe='')}"
                                 if url_prefix else None)
        if url is None:
            problems.append(f"{name}: no address (--url {name}=URL)")
            continue
        if (found := check_url(url, artifact.name)) is not None:
            problems.append(f"{name}: {found}")
            continue
        platforms[name] = {"signature": sig_text, "url": url}
        details[name] = {"file": artifact.name, "sha256": sha256_of(artifact),
                         "size": artifact.stat().st_size}
    for name in {*signatures, *urls} - set(artifacts):
        problems.append(f"{name}: a signature or address was given without an --artifact for it")
    if problems:
        raise Refused(problems)
    manifest = {
        "version": version,
        "notes": notes,
        "pub_date": pub_date,
        "platforms": dict(sorted(platforms.items())),
        # Not read by the updater (it keeps unknown fields in `rawJson`); for people and tools.
        "nanomuck": {"manifestVersion": 1, "channel": channel, "artifacts": details},
    }
    return manifest, messages


def validate_manifest(manifest: object, *, config: Config | None = None,
                      artifact_dir: Path | None = None, verify: str = "auto") -> list[str]:
    """Problems with a finished manifest (empty when it is sound)."""
    if not isinstance(manifest, dict):
        return ["the manifest is not a JSON object"]
    problems = []
    version = manifest.get("version")
    if not isinstance(version, str) or Version.parse(version.lstrip("v")) is None:
        problems.append(f"version {version!r} is not a version")
        version = None
    elif version.startswith("v"):
        version = version[1:]
    if "notes" in manifest and not isinstance(manifest["notes"], str):
        problems.append("notes must be text")
    if "pub_date" in manifest:
        try:
            rfc3339(str(manifest["pub_date"]))
        except Refused as error:
            problems += error.problems
    platforms = manifest.get("platforms")
    if not isinstance(platforms, dict) or not platforms:
        return [*problems, "platforms is missing or empty"]
    if config is not None and version:
        problems += config_problems(config, version)
    key = None
    if config is not None:
        try:
            key = parse_public_key(config.pubkey or "")
        except Refused:
            key = None
    extra = (manifest.get("nanomuck") or {}).get("artifacts") or {}
    for name, entry in sorted(platforms.items()):
        if not PLATFORM.match(name):
            problems.append(f"{name!r} is not a platform key")
        if not isinstance(entry, dict) or not isinstance(entry.get("url"), str) \
                or not isinstance(entry.get("signature"), str):
            problems.append(f"{name}: needs a url and a signature")
            continue
        name_in_url = unquote(urlsplit(entry["url"]).path.rsplit("/", 1)[-1])
        if (found := check_url(entry["url"], None)) is not None:
            problems.append(f"{name}: {found}")
        try:
            signature = parse_signature(entry["signature"])
        except Refused as error:
            problems += [f"{name}: {item}" for item in error.problems]
            continue
        if version:
            problems += [f"{name}: {item}" for item in
                         check_signature_for(signature, name_in_url, version)]
        if key is not None and signature.key_id != key.key_id:
            problems.append(f"{name}: the signature was made by a different key than the public "
                            "key in the Tauri configuration")
        if artifact_dir is not None:
            file = artifact_dir / name_in_url
            if not file.is_file():
                problems.append(f"{name}: {file} is not in the artifact folder")
                continue
            recorded = extra.get(name) or {}
            if recorded.get("sha256") and recorded["sha256"] != sha256_of(file):
                problems.append(f"{name}: {file.name} does not match the recorded SHA-256")
            if recorded.get("size") and recorded["size"] != file.stat().st_size:
                problems.append(f"{name}: {file.name} does not have the recorded size")
            if key is not None and verify != "never" and cryptography_available():
                try:
                    verify_signature(file, signature, key)
                except Refused as error:
                    problems += [f"{name}: {item}" for item in error.problems]
            elif verify == "always":
                problems.append(f"{name}: cannot verify the signature here (needs the "
                                "cryptography package and a public key)")
    return problems


# --------------------------------------------------------------------------------------- cli


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--version", help="the version this release installs (0.4.1)")
    parser.add_argument("--artifact", action="append", default=[], metavar="PLATFORM=PATH",
                        help="an installer, for example windows-x86_64-nsis=...-setup.exe")
    parser.add_argument("--signature", action="append", default=[], metavar="PLATFORM=PATH",
                        help="its signature file (default: the artifact's path plus .sig)")
    parser.add_argument("--url-prefix", help="https folder the artifacts are published in")
    parser.add_argument("--url", action="append", default=[], metavar="PLATFORM=URL",
                        help="the full https address of one artifact")
    parser.add_argument("--notes", help="release notes (text)")
    parser.add_argument("--notes-file", help="release notes (a UTF-8 file)")
    parser.add_argument("--pub-date", help="RFC 3339 release time (default: now, UTC)")
    parser.add_argument("--channel", choices=("lts", "preview", "custom"), default="lts")
    parser.add_argument("--config", default=str(ROOT / DEFAULT_CONFIG))
    parser.add_argument("--no-config-check", action="store_true",
                        help="do not read the Tauri configuration (tests only)")
    parser.add_argument("--pubkey",
                        help="a public key (or @file) when the configuration is skipped")
    parser.add_argument("--verify", choices=("auto", "always", "never"), default="auto")
    parser.add_argument("--output", default="latest.json")
    parser.add_argument("--stdout", action="store_true")
    parser.add_argument("--check", metavar="FILE")
    parser.add_argument("--artifact-dir")
    return parser.parse_args(argv)


def load_config(args: argparse.Namespace) -> Config | None:
    if args.no_config_check:
        if args.pubkey:
            text = Path(args.pubkey[1:]).read_text(encoding="utf-8") if args.pubkey.startswith(
                "@") else args.pubkey
            return Config(args.version, text.strip(), ["https://example.org/"], True)
        return None
    return read_config(Path(args.config))


def write_atomic(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, name = tempfile.mkstemp(dir=path.parent, prefix=path.name + ".", suffix=".tmp")
    try:
        with os.fdopen(handle, "w", encoding="utf-8", newline="\n") as stream:
            stream.write(text)
        os.replace(name, path)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def run_check(args: argparse.Namespace) -> int:
    path = Path(args.check)
    try:
        manifest = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        print(f"{path}: NOT VALID: cannot read it ({error})")
        return 2
    config = None
    if not args.no_config_check:
        try:
            config = read_config(Path(args.config))
        except Refused as error:
            print("\n".join(error.problems))
            return 2
    problems = validate_manifest(
        manifest, config=config, verify=args.verify,
        artifact_dir=Path(args.artifact_dir) if args.artifact_dir else None)
    if problems:
        print(f"{path}: NOT VALID")
        for item in problems:
            print(f"  - {item}")
        return 2
    print(f"{path}: valid (version {manifest['version']}, "
          f"platforms {', '.join(sorted(manifest['platforms']))})")
    return 0


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.check:
        return run_check(args)
    try:
        if not args.version:
            raise Refused(["--version is required"])
        notes = args.notes or ""
        if args.notes_file:
            try:
                notes = Path(args.notes_file).read_text(encoding="utf-8-sig")
            except (OSError, UnicodeError) as error:
                raise Refused([f"cannot read the notes file ({error})"]) from None
        notes = notes.replace("\r\n", "\n").strip()
        pub_date = rfc3339(args.pub_date) if args.pub_date else \
            datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        manifest, messages = build_manifest(
            version=args.version.lstrip("v"), artifacts=parse_pairs(args.artifact, "--artifact"),
            signatures=parse_pairs(args.signature, "--signature"), url_prefix=args.url_prefix,
            urls=parse_pairs(args.url, "--url"), notes=notes, pub_date=pub_date,
            channel=args.channel, config=load_config(args), verify=args.verify)
        problems = validate_manifest(manifest, config=None)
        if problems:
            raise Refused([f"internal check of the finished manifest: {item}" for item in problems])
    except Refused as error:
        print("REFUSED: no manifest was written.", file=sys.stderr)
        for item in error.problems:
            print(f"  - {item}", file=sys.stderr)
        return 2
    text = json.dumps(manifest, indent=2, ensure_ascii=False) + "\n"
    if args.stdout:
        sys.stdout.write(text)
    else:
        write_atomic(Path(args.output), text)
        print(f"Wrote {args.output}: version {manifest['version']}, platforms "
              f"{', '.join(manifest['platforms'])}.")
    for item in messages:
        print(f"  {item}")
    if not notes:
        print("  note: the release notes are empty; the app will say none were published.")
    print("  This manifest is not signed (the updater signs only installers). Publish it over "
          "https, next to the installers it names.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
