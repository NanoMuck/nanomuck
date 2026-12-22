"""Read-only alpha source/artifact audit. Does not certify workflows or publish."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
import tomllib
from pathlib import Path


def version_key(value: str) -> str:
    """Compare npm/Cargo SemVer with Python's equivalent prerelease spelling."""
    return re.sub(
        r"-(alpha|beta|rc)\.?([0-9]+)$",
        lambda m: {"alpha": "a", "beta": "b", "rc": "rc"}[m[1]] + m[2],
        value,
    )


def audit(root: Path, installer: Path | None = None, sums: Path | None = None) -> dict:
    checks = []

    def check(name: str, passed: bool, detail: str) -> None:
        checks.append({"id": name, "status": "passed" if passed else "blocked", "detail": detail})

    def git(*args: str) -> str:
        return subprocess.check_output(
            ["git", "-C", str(root), *args],
            text=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        ).strip()

    versions = {}
    try:
        for name in ("package.json", "app/package.json"):
            versions[name] = json.loads((root / name).read_text(encoding="utf-8"))["version"]
        for name, section in (("pyproject.toml", "project"), ("src-tauri/Cargo.toml", "package")):
            versions[name] = tomllib.loads((root / name).read_text(encoding="utf-8"))[section][
                "version"
            ]
        versions["src-tauri/tauri.conf.json"] = json.loads(
            (root / "src-tauri/tauri.conf.json").read_text(encoding="utf-8")
        )["version"]
        daemon = (root / "daemon/nanomuckd/__init__.py").read_text(encoding="utf-8")
        versions["daemon"] = re.search(r"__version__\s*=\s*[\"\']([^\"\']+)", daemon)[1]
        lock = json.loads((root / "package-lock.json").read_text(encoding="utf-8"))
        versions["package-lock root"] = lock["packages"][""]["version"]
        versions["package-lock app"] = lock["packages"]["app"]["version"]
        cargo = tomllib.loads((root / "src-tauri/Cargo.lock").read_text(encoding="utf-8"))
        versions["Cargo.lock"] = next(
            p["version"] for p in cargo["package"] if p["name"] == "nanomuck"
        )
        check(
            "version-alignment",
            len({version_key(v) for v in versions.values()}) == 1,
            json.dumps(versions),
        )
    except (OSError, ValueError, KeyError, TypeError, StopIteration) as error:
        check(
            "version-alignment",
            False,
            f"Cannot read all release identities: {type(error).__name__}",
        )
    revision = None
    try:
        revision = git("rev-parse", "HEAD")
        dirty = git("status", "--porcelain", "--untracked-files=normal")
        check(
            "clean-source",
            not dirty,
            "Working tree is clean."
            if not dirty
            else "Uncommitted files exist; this is not an exact-commit release source. "
            + dirty[:4096],
        )
    except (OSError, subprocess.CalledProcessError):
        check("clean-source", False, "Git source identity could not be established.")
    for name in (
        "LICENSE",
        "NOTICE",
        "SECURITY.md",
        "CONTRIBUTING.md",
        "docs/ALPHA_RELEASE_CHECKLIST.md",
        "docs/ALPHA_TESTER_GUIDE.md",
        "docs/RELEASE_NOTES.md",
    ):
        path = root / name
        check(f"document:{name}", path.is_file() and path.stat().st_size > 0, name)
    artifact = None
    if installer is not None:
        try:
            digest = hashlib.sha256()
            with installer.open("rb") as stream:
                for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                    digest.update(chunk)
            artifact = {
                "name": installer.name,
                "bytes": installer.stat().st_size,
                "sha256": digest.hexdigest(),
            }
            check("artifact-exists", artifact["bytes"] > 0, installer.name)
            expected = []
            if sums:
                for line in sums.read_text(encoding="utf-8-sig").splitlines():
                    match = re.fullmatch(r"([a-fA-F0-9]{64})\s+\*?(.+)", line.strip())
                    if match and match[2] == installer.name:
                        expected.append(match[1].lower())
            check(
                "checksum-match",
                len(expected) == 1 and expected[0] == artifact["sha256"],
                "Exact artifact manifest match required; a hash is not publisher signing "
                "or proof of CI origin.",
            )
        except OSError:
            check("artifact-exists", False, "Installer or checksum manifest is unreadable.")
    else:
        check(
            "artifact-selected",
            False,
            "Supply the exact installer and its checksum manifest; "
            "wildcard selection is not supported.",
        )
    return {
        "revision": revision,
        "versions": versions,
        "artifact": artifact,
        "checks": checks,
        "sourceAndArtifactChecksPassed": all(c["status"] == "passed" for c in checks),
        "releaseApproved": False,
        "manualGates": [
            "Exact-revision CI and artifact provenance",
            "Packaged desktop first-use and recovery",
            "Fresh no-WSL setup",
            "Native viewer interaction",
            "Signature status and dependency inventory",
            "Explicit publication approval",
        ],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--installer", type=Path)
    parser.add_argument("--checksums", type=Path)
    args = parser.parse_args()
    result = audit(args.root, args.installer, args.checksums)
    print(json.dumps(result, indent=2))
    return 0 if result["sourceAndArtifactChecksPassed"] else 1


if __name__ == "__main__":
    sys.exit(main())
