#!/usr/bin/env python3
"""CycloneDX 1.5 SBOM of the Rust crates in the Tauri shell, plus the installer's own parts.

The crate list comes from ``cargo metadata --format-version 1 --locked --offline``: it is read
from the lockfile and the local crate cache, never downloaded, and ``cargo-cyclonedx`` is not
needed. Only the crates reachable from the shell through normal dependencies for the target
platform are listed (build scripts, dev dependencies and other platforms' crates are not
shipped). Each crate carries its licence as ``cargo metadata`` reports it (``MIT/Apache-2.0``
is read as ``MIT OR Apache-2.0``) and the SHA-256 of its archive from ``Cargo.lock``.

The NSIS installer wraps the shell. Its stub and compression module are not crates, so they are
listed from ``THIRD_PARTY/installer-components.json`` (licences read from the NSIS ``COPYING``
file that the build tool used, see docs/THIRD_PARTY.md).

Exit codes: 0 written, 2 the inputs do not allow a truthful SBOM.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

from sbomlib import (
    Inventory,
    Policy,
    build_bom,
    cargo_checksums,
    dumps,
    installer_members,
    inventory_from_cargo_metadata,
    prop,
    validate_bom,
    write_text,
)

REPO = Path(__file__).resolve().parents[2]
DEFAULT_MANIFEST = REPO / "src-tauri" / "Cargo.toml"
DEFAULT_POLICY = REPO / "THIRD_PARTY" / "policy.json"
DEFAULT_INSTALLER = REPO / "THIRD_PARTY" / "installer-components.json"
DEFAULT_PLATFORM = "x86_64-pc-windows-msvc"
TIMESTAMP = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$")
LICENCE_FILE = re.compile(r"^(licen[cs]e|copying|unlicense|notice)([-_.].*)?$", re.IGNORECASE)


def collect_crate_licences(inventory: Inventory, directory: Path) -> list[dict[str, Any]]:
    """Copy the licence files of every crate's source directory into ``directory``.

    The files come byte for byte from the local crate sources that ``cargo metadata`` names.
    A crate that ships no licence file is listed with an empty file list, so the gap shows.
    """
    index: list[dict[str, Any]] = []
    for member in sorted(inventory.members.values(), key=lambda m: m.key):
        if member.ecosystem != "cargo":
            continue
        copied: list[dict[str, Any]] = []
        source = member.source_dir
        if source is not None and source.is_dir():
            for child in sorted(source.iterdir(), key=lambda p: p.name.lower()):
                if child.is_file() and LICENCE_FILE.match(child.name):
                    data = child.read_bytes()
                    target = directory / "cargo" / f"{member.name}-{member.version}" / child.name
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(data)
                    copied.append({"file": child.name, "bytes": len(data),
                                   "sha256": hashlib.sha256(data).hexdigest()})
        index.append({"component": member.name, "version": member.version, "files": copied})
    write_text(directory / "INDEX-cargo.json", dumps({"licenceFiles": index}))
    return index


def run_cargo_metadata(cargo: str, manifest: Path, platform: str) -> dict:
    """Run ``cargo metadata`` read-only: locked lockfile, offline cache, no shell."""
    command = [cargo, "metadata", "--format-version", "1", "--locked", "--offline",
               "--manifest-path", str(manifest)]
    if platform:
        command += ["--filter-platform", platform]
    # Bytes, decoded as UTF-8 by hand: cargo writes UTF-8 whatever the console code page is
    # (text=True would use cp1252 on Windows and fail on any crate author's name).
    result = subprocess.run(
        command, capture_output=True, timeout=300, check=False, cwd=manifest.parent
    )
    if result.returncode != 0:
        message = result.stderr.decode("utf-8", errors="replace").strip()[-1500:]
        raise RuntimeError(message or f"cargo exited {result.returncode}")
    return json.loads(result.stdout.decode("utf-8"))


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    p.add_argument("--manifest-path", type=Path, default=DEFAULT_MANIFEST)
    p.add_argument("--metadata-file", type=Path,
                   help="a saved 'cargo metadata' output, instead of running cargo")
    p.add_argument("--cargo", default="cargo", help="cargo executable (default: from PATH)")
    p.add_argument("--platform", default=DEFAULT_PLATFORM,
                   help="target triple the shell is built for ('' keeps every platform)")
    p.add_argument("--lock", type=Path, help="Cargo.lock (default: beside the manifest)")
    p.add_argument("--include-build", action="store_true",
                   help="also list build-time crates (compiled, not shipped)")
    p.add_argument("--installer-components", type=Path, default=DEFAULT_INSTALLER)
    p.add_argument("--policy", type=Path, default=DEFAULT_POLICY)
    p.add_argument("--timestamp", help="ISO 8601 time to record; the output has none otherwise")
    p.add_argument("--output", type=Path, help="write here instead of standard output")
    p.add_argument("--licence-dir", type=Path,
                   help="copy the licence files of the crates' sources into this directory")
    p.add_argument("--save-metadata", type=Path,
                   help="also write the raw 'cargo metadata' output here (UTF-8), for the gate's "
                        "--cargo-metadata; it holds local paths, so it is a build file, not a "
                        "release file")
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.timestamp and not TIMESTAMP.match(args.timestamp):
        print("error: --timestamp must be an ISO 8601 date-time such as 2026-11-23T12:00:00Z",
              file=sys.stderr)
        return 2
    policy = Policy.load(args.policy)
    errors = policy.validate()
    if errors:
        print("error: invalid policy file:\n  " + "\n  ".join(errors), file=sys.stderr)
        return 2
    try:
        if args.metadata_file:
            metadata = json.loads(args.metadata_file.read_text(encoding="utf-8"))
        else:
            metadata = run_cargo_metadata(args.cargo, args.manifest_path, args.platform)
        if args.save_metadata:
            write_text(args.save_metadata, json.dumps(metadata, separators=(",", ":")) + "\n")
        lock = args.lock or args.manifest_path.parent / "Cargo.lock"
        inventory = inventory_from_cargo_metadata(
            metadata, cargo_checksums(lock), include_build=args.include_build
        )
    except (OSError, ValueError, KeyError, RuntimeError, subprocess.TimeoutExpired) as error:
        print(f"error: cannot read the Rust dependency graph: {error}", file=sys.stderr)
        return 2
    for member in installer_members(args.installer_components):
        inventory.add(member)
    inventory.source = "cargo-metadata"
    bom = build_bom(
        inventory, policy, tool="cargo_sbom.py", timestamp=args.timestamp,
        extra_properties=[prop("target-platform", args.platform or "all"),
                          prop("build-dependencies", str(args.include_build).lower())],
        distribution="compiled into nanomuck.exe (Tauri shell)",
    )
    structure = validate_bom(bom)
    if structure:
        print("error: internal: generated document is not structurally valid:\n  "
              + "\n  ".join(structure[:10]), file=sys.stderr)
        return 2
    text = dumps(bom)
    if args.output:
        write_text(args.output, text)
    else:
        sys.stdout.buffer.write(text.encode("utf-8"))
    crates = [c for c in bom["components"] if c["purl"].startswith("pkg:cargo/")]
    print(f"crates: {len(crates)}; installer parts: {len(bom['components']) - len(crates)}",
          file=sys.stderr)
    if args.licence_dir:
        index = collect_crate_licences(inventory, args.licence_dir)
        without = sorted(f"{i['component']} {i['version']}" for i in index if not i["files"])
        print(f"licence files copied for {len(index) - len(without)} of {len(index)} crates"
              + (f"; none found for: {', '.join(without)}" if without else ""), file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
