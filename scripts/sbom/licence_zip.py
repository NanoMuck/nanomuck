#!/usr/bin/env python3
"""The licence files of everything in the installer, as one zip: for the installer and the release.

A package that asks for its licence text to go along with every copy is not served by a file on a
download page alone, so the installer holds the same collection. ``scripts/build-windows.ps1`` runs
this after PyInstaller and before the Tauri build; ``scripts/release_assets.py`` makes the zip again
from the same inputs and refuses an installer that does not hold exactly those bytes.

It runs ``bundle_sbom.py``, ``cargo_sbom.py`` and ``npm_sbom.py`` with ``--licence-dir`` and packs
what they copied. Before that it refuses a service program that holds something the policy lists
under ``notShipped``, so such a build stops here and no installer is made.

It reads files that the build already used and needs no network (``cargo metadata`` runs with
``--offline``). The zip depends only on its contents: sorted, fixed dates, no clock.

Exit codes: 0 written; 2 refused or failed, nothing written.
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path
from typing import IO

from sbomlib import Policy, load_toc, refused_parts

SBOM = Path(__file__).resolve().parent
REPO = SBOM.parents[1]
ZIP_DATE = (1980, 1, 1, 0, 0, 0)


def deterministic_zip(
    destination: Path | IO[bytes], entries: list[tuple[str, bytes]]
) -> None:
    """A zip whose bytes depend only on its entries: sorted, fixed date, fixed attributes."""
    with zipfile.ZipFile(destination, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for name, data in sorted(entries):
            info = zipfile.ZipInfo(name, ZIP_DATE)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            info.create_system = 3
            archive.writestr(info, data, compresslevel=9)


def licence_readme(version: str) -> str:
    return (
        f"NanoMuck {version}: licence and notice files of the third-party packages\n"
        "=====================================================================\n\n"
        "These are the licence files (LICENSE, COPYING, NOTICE and the like) that the packages\n"
        "inside the NanoMuck installer carry, copied byte for byte from the build's own\n"
        "package sources:\n\n"
        "  python/   and runtime/  the Python packages and CPython in nanomuckd.exe\n"
        "  cargo/                  the Rust crates compiled into nanomuck.exe\n"
        "  npm/                    the npm packages of the web interface\n\n"
        "INDEX.json, INDEX-cargo.json and INDEX-npm.json list every component with the SHA-256\n"
        "of each file. An empty list means that the package ships no licence file; its licence is\n"
        "still named in the SBOMs. The reviewed texts for the copyleft components are in the\n"
        "installer's THIRD_PARTY\\licenses folder, and the offer of corresponding source is\n"
        "THIRD_PARTY\\SOURCE_OFFER.txt. This collection is not legal advice.\n"
    )


def collect_licence_zip(directory: Path, destination: Path, version: str) -> int:
    entries: list[tuple[str, bytes]] = [("README.txt", licence_readme(version).encode("utf-8"))]
    for path in sorted(directory.rglob("*")):
        if path.is_file():
            entries.append((path.relative_to(directory).as_posix(), path.read_bytes()))
    deterministic_zip(destination, entries)
    return len(entries) - 1


def run_generator(python: str, name: str, *args: object) -> None:
    result = subprocess.run(
        [python, str(SBOM / name), *[str(a) for a in args]], capture_output=True, check=False,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if result.returncode != 0:
        said = result.stderr.decode("utf-8", errors="replace").strip()[-600:]
        raise ValueError(f"{name} failed (exit {result.returncode}): {said}")


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    p.add_argument("--toc", type=Path, required=True,
                   help="PyInstaller's work directory of the service (holds Analysis-00.toc)")
    p.add_argument("--exe", type=Path, required=True, help="the nanomuckd.exe it wrote")
    p.add_argument("--output", type=Path, required=True, help="the zip to write")
    p.add_argument("--repo", type=Path, default=REPO, help="the source tree of the build")
    p.add_argument("--node-modules", type=Path, help="default: <repo>/node_modules")
    p.add_argument("--cargo", default="cargo")
    p.add_argument("--policy", type=Path, default=REPO / "THIRD_PARTY" / "policy.json")
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    # a zip of an earlier build must not stay behind for the installer when this one fails
    args.output.unlink(missing_ok=True)
    work = Path(tempfile.mkdtemp(prefix="licence-zip-"))
    try:
        for component, names, reason in refused_parts(
            Policy.load(args.policy), [e.dest for e in load_toc(args.toc).entries]
        ):
            raise ValueError(f"the service program holds {component} ({len(names)} files and "
                             f"modules, the first is {names[0]}): {reason}")
        version = json.loads(
            (args.repo / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8"))["version"]
        licences = work / "licences"
        run_generator(sys.executable, "bundle_sbom.py", "--toc", args.toc, "--exe", args.exe,
                      "--licence-dir", licences, "--output", work / "daemon.json")
        run_generator(sys.executable, "cargo_sbom.py", "--manifest-path",
                      args.repo / "src-tauri" / "Cargo.toml", "--cargo", args.cargo,
                      "--licence-dir", licences, "--output", work / "cargo.json")
        run_generator(sys.executable, "npm_sbom.py", "--lock", args.repo / "package-lock.json",
                      "--node-modules", args.node_modules or args.repo / "node_modules",
                      "--licence-dir", licences, "--output", work / "app.json")
        args.output.parent.mkdir(parents=True, exist_ok=True)
        count = collect_licence_zip(licences, args.output, version)
    except (OSError, ValueError, KeyError, SyntaxError) as error:
        args.output.unlink(missing_ok=True)
        print(f"refused: {error}", file=sys.stderr)
        return 2
    finally:
        shutil.rmtree(work, ignore_errors=True)
    print(f"licence files of the installer: {count} files, {args.output.stat().st_size} bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main())
