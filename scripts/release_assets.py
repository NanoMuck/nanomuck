#!/usr/bin/env python3
"""Collect the files of one NanoMuck release into one folder, from a committed source tree.

Given the installer that ``scripts/build-windows.ps1 -Release`` built and the build directories
it left behind, this writes (default folder ``C:/sbw/dist-release-<version>``):

* the installer, ``<installer>.sha256`` and ``<installer>.manifest.json`` (the build's own file);
* ``sbom-daemon-bundle.cdx.json`` (what PyInstaller packed into nanomuckd.exe),
  ``sbom-cargo.cdx.json`` (the Rust crates and the installer parts), ``sbom-app.cdx.json`` (the npm
  production packages, from package-lock.json) and ``sbom-tools.cdx.json`` (what is provisioned,
  not shipped), and ``sbom-gate-report.json`` (the licence gate's verdict on all four);
* ``nanomuck-<version>-source.zip`` (a deterministic ``git archive`` of the exact commit) and
  every upstream source file that THIRD_PARTY/licenses/SOURCES.json pins with ``"release": true``,
  so that THIRD_PARTY/SOURCE_OFFER.txt can be accepted from the same place as the installer. This
  tool downloads nothing: somebody else obtains the files and hands them in, all in one folder
  (``--source-folder``, each under the file name of its pin) or one by one (``--source-file``). A
  file whose size or SHA-256 differs from its pin is refused, and so is a run without all of them.
  A pin whose SHA-256 is still ``null`` counts as missing. A pin with ``"release": false`` is only
  reported;
* ``nanomuck-<version>-third-party-licences.zip`` (the licence files of the packages that are
  in the installer, copied byte for byte; the installer must hold the same zip, see
  ``scripts/sbom/licence_zip.py``), ``INSTALL.md``, ``RELEASE_NOTES.md`` and
  ``TESTER_GUIDE.md`` (the documents of that commit), ``readiness.json``
  (scripts/alpha-readiness.py);
* ``SHA256SUMS.txt`` over every file, and ``RELEASE_ASSETS.md`` that says what each file is.

Before the folder gets its name, ``scripts/personal_data_gate.py`` reads every file in it, also what
is packed inside the installer and the archives (not the upstream source archives, which it
recognises by their pinned SHA-256), and a finding or a file it cannot open stops the tool. Name a
list of private words in NANOMUCK_PRIVATE_TERMS to have them looked for too; without it the index
says ``private terms: not checked``.

It reads and writes files only. It does not build, sign, tag, push or publish anything, and it
needs no network. It refuses a source tree with uncommitted changes, an installer that is not the
one the build manifest describes, and a non-empty output folder. The folder is assembled next to
its final place and renamed when it is complete. The output is deterministic: sorted, fixed zip
dates, no clock unless ``--timestamp`` is passed.

Exit codes: 0 complete; 1 written, a check failed (the licence gate or the readiness audit);
2 refused or failed, nothing published; 3 written but not publishable as it stands (a pinned
source file is missing, or the source commit is not the tree the tools ran in).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import lzma
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import zipfile
from pathlib import Path
from typing import Any

import personal_data_gate

SCRIPTS = Path(__file__).resolve().parent
REPO = SCRIPTS.parent
if str(SCRIPTS / "sbom") not in sys.path:
    sys.path.insert(0, str(SCRIPTS / "sbom"))

from licence_zip import collect_licence_zip  # noqa: E402

# Put together here, so that this file does not hold the mark that it looks for.
COURSE_MARK = "-".join(("SB", "FIXTURE", "DO", "NOT", "SHIP"))
TIMESTAMP = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$")
SUMS_NAME = "SHA256SUMS.txt"
ASSETS_NAME = "RELEASE_ASSETS.md"
EXIT_OK, EXIT_CHECK_FAILED, EXIT_REFUSED, EXIT_NOT_PUBLISHABLE = 0, 1, 2, 3


class Refusal(Exception):
    """The inputs do not allow a truthful release folder; nothing is left behind."""


# --------------------------------------------------------------------------------------------
# small helpers
# --------------------------------------------------------------------------------------------


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def run(command: list[str], *, cwd: Path | None = None) -> tuple[int, str, str]:
    """Run a command without a shell; return (exit code, stdout, stderr) decoded as UTF-8."""
    result = subprocess.run(
        command, cwd=cwd, capture_output=True, check=False,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    return (result.returncode, result.stdout.decode("utf-8", errors="replace"),
            result.stderr.decode("utf-8", errors="replace"))


def git(repo: Path, *args: str) -> str:
    code, out, err = run(["git", "-C", str(repo), *args])
    if code != 0:
        raise Refusal(f"git {' '.join(args[:2])} failed: {err.strip()[-300:]}")
    return out


def git_bytes(repo: Path, *args: str) -> bytes:
    result = subprocess.run(
        ["git", "-C", str(repo), *args], capture_output=True, check=False,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if result.returncode != 0:
        message = result.stderr.decode("utf-8", errors="replace").strip()[-300:]
        raise Refusal(f"git {' '.join(args[:2])} failed: {message}")
    return result.stdout


def dump_json(data: Any) -> str:
    return json.dumps(data, indent=2, sort_keys=True, ensure_ascii=False) + "\n"


def parse_sums(text: str) -> dict[str, str]:
    """``name -> sha256`` from the text of a SHA256SUMS file (``<hash>  <name>`` lines)."""
    found: dict[str, str] = {}
    for line in text.splitlines():
        match = re.fullmatch(r"([0-9a-fA-F]{64})\s+\*?(.+)", line.strip())
        if match:
            found[match[2]] = match[1].lower()
    return found


def write_sums(folder: Path, names: list[str]) -> str:
    """Write SHA256SUMS.txt for ``names`` (sorted, LF, ASCII-safe) and return its text."""
    lines = [f"{sha256_of(folder / name)}  {name}" for name in sorted(names)]
    text = "\n".join(lines) + "\n"
    (folder / SUMS_NAME).write_bytes(text.encode("utf-8"))
    return text


# --------------------------------------------------------------------------------------------
# checks that refuse
# --------------------------------------------------------------------------------------------


def require_clean_tree(repo: Path) -> None:
    dirty = git(repo, "status", "--porcelain", "--untracked-files=normal").strip()
    if dirty:
        shown = "; ".join(dirty.splitlines()[:5])
        raise Refusal("the source tree has uncommitted changes, so no file here could be said to "
                      f"come from one commit ({len(dirty.splitlines())} paths: {shown})")


def read_version(repo: Path, commit: str) -> str:
    config = json.loads(git_bytes(repo, "show", f"{commit}:src-tauri/tauri.conf.json")
                        .decode("utf-8-sig"))
    version = config.get("version")
    if not isinstance(version, str) or not version:
        raise Refusal("src-tauri/tauri.conf.json at that commit has no version")
    return version


def load_manifest(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as error:
        raise Refusal(f"cannot read the build manifest {path.name}: {error}") from error
    if not isinstance(data, dict):
        raise Refusal(f"the build manifest {path.name} is not a JSON object")
    return data


def verify_installer(
    installer: Path, manifest_path: Path, *, version: str, commit: str
) -> tuple[dict[str, Any], str]:
    """The installer must be the file the build manifest describes, built from ``commit``."""
    expected_name = f"NanoMuck_{version}_x64-setup.exe"
    if installer.name != expected_name:
        raise Refusal(f"the installer is named {installer.name}; version {version} of this "
                      f"source commit would be {expected_name}")
    if not installer.is_file():
        raise Refusal(f"the installer {installer} does not exist")
    digest = sha256_of(installer)
    manifest = load_manifest(manifest_path)
    if manifest.get("version") != version:
        raise Refusal(f"the build manifest says version {manifest.get('version')!r}, "
                      f"the source says {version!r}")
    if manifest.get("releaseMode") is not True:
        raise Refusal("the build manifest says this was not a release build (-Release)")
    if str(manifest.get("sha256", "")).lower() != digest:
        raise Refusal("the SHA-256 in the build manifest is not the installer's: "
                      f"{manifest.get('sha256')} against {digest}")
    revision = str(manifest.get("revision", ""))
    if not re.fullmatch(r"[0-9a-f]{7,40}", revision) or not commit.startswith(revision):
        raise Refusal(f"the installer was built from revision {revision!r} (a '-dirty' suffix "
                      f"means uncommitted changes), not from the source commit {commit[:12]}")
    sidecar = installer.with_name(installer.name + ".sha256")
    if sidecar.is_file():
        listed = parse_sums(sidecar.read_text(encoding="utf-8-sig"))
        if listed.get(installer.name) != digest:
            raise Refusal(f"{sidecar.name} does not hold this installer's SHA-256")
    return manifest, digest


# --------------------------------------------------------------------------------------------
# pinned source files (the offer of corresponding source)
# --------------------------------------------------------------------------------------------


def load_pins(repo: Path) -> list[dict[str, Any]]:
    path = repo / "THIRD_PARTY" / "licenses" / "SOURCES.json"
    try:
        pins = json.loads(path.read_text(encoding="utf-8")).get("sourceArchives", [])
    except (OSError, ValueError) as error:
        raise Refusal(f"cannot read the pinned source files from {path.name}: {error}") from error
    for key in ("asset", "filename"):
        names = [str(pin.get(key)).lower() for pin in pins]
        if len(set(names)) != len(names):
            raise Refusal(f"two pinned source files in SOURCES.json have the same {key!r}")
    for pin in pins:
        for key in ("asset", "filename", "url", "sha256", "bytes"):
            if key not in pin:
                raise Refusal(f"a pinned source file in SOURCES.json has no {key!r}")
        if pin["sha256"] is not None and not re.fullmatch(r"[0-9a-f]{64}", str(pin["sha256"])):
            raise Refusal(f"the pinned SHA-256 of {pin['asset']} is not 64 hex digits")
        if not isinstance(pin.get("release", True), bool):
            raise Refusal(f"'release' of {pin['asset']} in SOURCES.json must be true or false")
    return list(pins)


def is_release_file(pin: dict[str, Any]) -> bool:
    """A pin is published next to the installer unless it says ``"release": false``."""
    return bool(pin.get("release", True))


def equals_pin(pin: dict[str, Any], size: int, digest: str) -> bool:
    """A pin without a recorded SHA-256 equals no file: nothing could be said about one."""
    return pin["sha256"] is not None and digest == pin["sha256"] and size == int(pin["bytes"])


def files_in_folder(folder: Path, pins: list[dict[str, Any]]) -> dict[str, Path]:
    """``asset -> path`` for the pinned files in a folder that somebody else filled.

    A file is looked for under the file name of its pin; other files in the folder are left alone.
    One with the right name and another size or SHA-256 is refused, not counted as missing.
    """
    if not folder.is_dir():
        raise Refusal(f"the source folder {folder} does not exist")
    found: dict[str, Path] = {}
    for pin in pins:
        path = folder / str(pin["filename"])
        if pin["sha256"] is None or not path.is_file():
            continue
        size, digest = path.stat().st_size, sha256_of(path)
        if not equals_pin(pin, size, digest):
            raise Refusal(f"{path.name} in the source folder has {size} bytes and SHA-256 "
                          f"{digest}, not the pinned {pin['bytes']} bytes and {pin['sha256']}; "
                          "it was not used")
        found[str(pin["asset"])] = path
    return found


def verify_source_files(paths: list[Path], pins: list[dict[str, Any]]) -> dict[str, Path]:
    """``asset -> path`` for files that somebody else obtained: each must equal a pin.

    Nothing is downloaded. A file whose size and SHA-256 equal no pinned source file is refused,
    so a wrong or altered file never reaches the release folder.
    """
    found: dict[str, Path] = {}
    for path in paths:
        if not path.is_file():
            raise Refusal(f"the source file {path} does not exist")
        size, digest = path.stat().st_size, sha256_of(path)
        for pin in pins:
            if equals_pin(pin, size, digest):
                found[str(pin["asset"])] = path
                break
        else:
            raise Refusal(f"{path.name} ({size} bytes, SHA-256 {digest}) equals none of the "
                          "pinned source files in THIRD_PARTY/licenses/SOURCES.json; it was "
                          "not used")
    return found


def check_installer_holds(installer: Path, wanted: Path) -> None:
    """The installer must bring the same licence collection as this folder, byte for byte."""
    digest, size = sha256_of(wanted), wanted.stat().st_size
    try:
        held = any(len(part) == size and hashlib.sha256(part).hexdigest() == digest
                   for _name, part in personal_data_gate.nsis_parts(installer.read_bytes()))
    except (personal_data_gate.Unreadable, ValueError, struct.error, lzma.LZMAError) as error:
        raise Refusal(f"the installer could not be opened ({type(error).__name__}), so nobody can "
                      "say which licence texts it brings") from error
    if not held:
        raise Refusal(f"the installer does not hold {wanted.name} as it was made here ({size} "
                      f"bytes, SHA-256 {digest}). It was built without the licence texts, or the "
                      "packages here are not the ones it was built from")


# --------------------------------------------------------------------------------------------
# the steps
# --------------------------------------------------------------------------------------------


class Steps:
    """Runs the generators of scripts/sbom and the audit, keeping what they said."""

    def __init__(self, repo: Path, python: str, cargo: str, timestamp: str | None) -> None:
        self.repo = repo
        self.python = python
        self.cargo = cargo
        self.timestamp = timestamp
        self.notes: dict[str, str] = {}
        self.timings: list[tuple[str, float]] = []

    def script(self, name: str, *args: object) -> tuple[int, str, str]:
        command = [self.python, str(self.repo / name), *[str(a) for a in args]]
        started = time.monotonic()
        result = run(command, cwd=self.repo)
        self.timings.append((name.rsplit("/", 1)[-1], time.monotonic() - started))
        return result

    def generate(self, label: str, name: str, *args: object) -> str:
        """Run a generator that must exit 0; return the summary it printed on stderr."""
        stamp = ["--timestamp", self.timestamp] if self.timestamp else []
        code, _out, err = self.script(name, *args, *stamp)
        if code != 0:
            raise Refusal(f"{label} failed (exit {code}): {err.strip()[-600:]}")
        self.notes[label] = err.strip()
        return err.strip()


def refuse_personal_data(repo: Path, paths: list[Path]) -> str:
    """Look for personal data in what is handed out; return the line for the index."""
    try:
        gate = personal_data_gate.Gate(
            personal_data_gate.load_allow(repo / personal_data_gate.ALLOW_FILE),
            personal_data_gate.load_terms(os.environ.get(personal_data_gate.TERMS_VARIABLE)),
            personal_data_gate.load_published(repo / personal_data_gate.PINS_FILE))
        gate.scan_package(paths)
    except personal_data_gate.Unreadable as problem:
        raise Refusal(f"the check for personal data could not run: {problem}") from problem
    lines = gate.lines(source=False)
    if gate.exit_code(source=False) != personal_data_gate.EXIT_OK:
        raise Refusal("the check for personal data did not pass:\n  " + "\n  ".join(lines))
    return lines[-1]


DESCRIPTIONS = (
    ("_x64-setup.exe.sha256", "SHA-256 of the installer, as the build wrote it (checked here)"),
    ("_x64-setup.exe.manifest.json",
     "the build manifest of scripts/build-windows.ps1: version, source revision (short), "
     "installer SHA-256, release mode, Authenticode status"),
    ("_x64-setup.exe", "the Windows installer (per user, x64)"),
    ("sbom-daemon-bundle.cdx.json",
     "CycloneDX SBOM of what PyInstaller packed into nanomuckd.exe"),
    ("sbom-cargo.cdx.json", "CycloneDX SBOM of the Rust crates of nanomuck.exe and the "
                            "installer's own parts"),
    ("sbom-app.cdx.json", "CycloneDX SBOM of the npm production packages of the web interface"),
    ("sbom-tools.cdx.json", "CycloneDX inventory of the tools and PDKs that setup provisions "
                            "(not in the installer)"),
    ("sbom-gate-report.json",
     "verdict of scripts/sbom/check_bundle_vs_sbom.py on the four SBOMs, the PyInstaller "
     "analysis, the daemon executable, the crate list and package-lock.json"),
    ("-source.zip", "the NanoMuck source of the exact commit (git archive)"),
    ("-third-party-licences.zip", "the licence files of the packages in the installer; the "
                                  "installer brings the same file"),
    ("readiness.json", "scripts/alpha-readiness.py: versions, clean source, documents, "
                       "installer checksum"),
    ("INSTALL.md", "**start here**: how to check, install, upgrade and remove NanoMuck "
                   "(docs/user-guide/INSTALL.md of that commit)"),
    ("RELEASE_NOTES.md", "docs/RELEASE_NOTES.md of that commit"),
    ("TESTER_GUIDE.md", "docs/ALPHA_TESTER_GUIDE.md of that commit"),
)


def describe(
    name: str, pins: list[dict[str, Any]], provenance: dict[str, str] | None = None
) -> str:
    for pin in pins:
        if name == pin["asset"]:
            how = (provenance or {}).get(name)
            return (f"{pin['component']} {pin['version']} source ({pin['licence']}), "
                    "pinned in THIRD_PARTY/licenses/SOURCES.json"
                    + (f"; {how}" if how else ""))
    for suffix, text in DESCRIPTIONS:
        if name.endswith(suffix):
            return text
    return ""


# The first lines of INSTALL.md say the same (tests/daemon/test_release_assets.py compares them).
UNSIGNED_NOTE = (
    "On some new Windows 11 PCs Smart App Control blocks unsigned programs. If it blocks this one, "
    "this version cannot be used on that PC. Do not turn it off.")


def render_assets(
    folder: Path, *, version: str, commit: str, head: str, manifest: dict[str, Any],
    pins: list[dict[str, Any]], missing: list[dict[str, Any]],
    held: list[tuple[dict[str, Any], str]], provenance: dict[str, str],
    gate: dict[str, Any] | None, readiness: dict[str, Any] | None, notes: dict[str, str],
    timestamp: str | None, tooling_differs: bool, personal_data: str,
) -> str:
    problems: list[str] = []
    if missing:
        problems.append("missing pinned source files: " + ", ".join(p["asset"] for p in missing))
    if tooling_differs:
        problems.append(f"the tools ran in tree {head[:12]}, not in the source commit "
                        f"{commit[:12]}: the SBOMs and the gate used that tree's policy")
    if gate is None or gate.get("status") != "passed":
        problems.append("the licence gate did not pass")
    if readiness is None or not readiness.get("sourceAndArtifactChecksPassed"):
        problems.append("the readiness audit did not pass")
    status = "COMPLETE" if not problems else "NOT READY TO PUBLISH"
    lines = [f"# NanoMuck {version}: release files", "",
             f"**Status: {status}.**" + ("" if not problems else " " + "; ".join(problems) + "."),
             "", "**To install NanoMuck, read `INSTALL.md` first.**"
             + ("" if manifest.get("signatureStatus") == "Valid" else
                f" {UNSIGNED_NOTE} (Not yet checked on such a PC.)"),
             "", "| | |", "| --- | --- |",
             f"| Version | {version} |",
             f"| Source commit | `{commit}` |",
             f"| Installer | `NanoMuck_{version}_x64-setup.exe` |",
             f"| Signature status | {manifest.get('signatureStatus', 'not recorded')}"
             " (from the build manifest) |"]
    if timestamp:
        lines.append(f"| Generated | {timestamp} |")
    lines += ["", "## Files", "",
              "`SHA256SUMS.txt` lists the SHA-256 of every file of this folder, this one included; "
              "it cannot list its own, so keep it with the release and compare it by another route "
              "when it matters.", "",
              "| File | What it is | Bytes | SHA-256 |", "| --- | --- | ---: | --- |"]
    # by name as plain strings: the same order on every platform (Windows paths ignore case)
    for path in sorted((p for p in folder.iterdir() if p.is_file()), key=lambda p: p.name):
        if path.name in (SUMS_NAME, ASSETS_NAME):
            continue
        lines.append(f"| `{path.name}` | {describe(path.name, pins, provenance)} | "
                     f"{path.stat().st_size} | `{sha256_of(path)}` |")
    for pin in missing:
        digest = f"SHA-256 `{pin['sha256']}`" if pin["sha256"] else "no SHA-256 recorded yet"
        lines.append(f"| `{pin['asset']}` | **MISSING**: {describe(pin['asset'], pins)}; "
                     f"{digest}, {pin['bytes']} bytes | | |")
    if held:
        lines += ["", "## Pinned, not part of this folder", "",
                  "These upstream source files are pinned in `THIRD_PARTY/licenses/SOURCES.json` "
                  "for a copy on request.", "",
                  "| File | Pinned SHA-256 | Bytes | State |", "| --- | --- | ---: | --- |"]
        for pin, state in held:
            lines.append(f"| `{pin['asset']}` | `{pin['sha256']}` | {pin['bytes']} | {state} |")
    lines += ["", "## What the tool checked", ""]
    if gate is not None:
        pending = gate.get("legal", {}).get("pendingCounselReview", [])
        copyleft = len(gate.get("copyleft", []))
        lines.append(f"* Licence gate: **{gate.get('status')}**, {len(gate.get('findings', []))} "
                     f"findings, {len(gate.get('warnings', []))} warnings, {copyleft} copyleft "
                     f"components with a recorded decision; counsel review pending for "
                     f"{len(pending)} of them. The gate does not establish that the licences "
                     "are met.")
    if readiness is not None:
        blocked = [c["id"] for c in readiness.get("checks", []) if c.get("status") != "passed"]
        lines.append("* Readiness audit: "
                     + ("all checks passed" if not blocked else "blocked: " + ", ".join(blocked))
                     + ". It does not approve a release.")
    lines.append(f"* Check for personal data (`scripts/personal_data_gate.py`): {personal_data}.")
    for label in ("daemon SBOM", "Rust SBOM", "npm SBOM"):
        if label in notes:
            lines.append(f"* {label}: " + " / ".join(notes[label].splitlines()[:4]))
    lines += ["", "## What these files do not show", "",
              "* The installer is **not signed** unless the signature status above says otherwise; "
              "a matching SHA-256 shows which file it is, not who published it.",
              "* Nothing here says the installer ran on a clean machine, or that an independent "
              "tester used it.",
              "* Counsel has not reviewed the licence decisions (see `docs/THIRD_PARTY.md` in the "
              "source archive); the gate report lists them.",
              "* The source of some parts is not in this folder: the Rust crates under the "
              "Mozilla Public License, NSIS, and the small libraries inside the klayout package. "
              "`THIRD_PARTY/SOURCE_OFFER.txt` says where their publishers keep it.",
              "* Nothing was tagged, pushed or published by the tool that wrote this folder.", ""]
    return "\n".join(lines)


def refuse_private_source(repo: Path, commit: str) -> None:
    """The source archive is the whole commit, so the commit must be one of the public source."""
    code, _out, err = run(["git", "-C", str(repo), "grep", "-q", "-F", "-e", COURSE_MARK, commit])
    if code == 0:
        raise Refusal("the source commit holds solutions of the course, which are never published. "
                      "Build and collect the release in the public source tree")
    if code != 1:
        raise Refusal(f"the source commit could not be searched: {err.strip()[-300:]}")


def refuse_other_versions(pins: list[dict[str, Any]], boms: list[Path]) -> None:
    """The pinned source must be the source of what was packed, not of another version.

    For parts inside a package (pthreads-win32, Graphviz, Expat) the SBOM repeats the version that
    ``THIRD_PARTY/policy.json`` states: look at that entry whenever klayout or @viz-js/viz changes.
    """
    packed: dict[str, set[str]] = {}

    def note(components: list[dict[str, Any]]) -> None:
        for component in components:
            packed.setdefault(component["name"], set()).add(str(component.get("version")))
            note(component.get("components", []))

    for path in boms:
        note(json.loads(path.read_text(encoding="utf-8")).get("components", []))
    for pin in pins:
        if not is_release_file(pin):
            continue
        name, version = str(pin["component"]), str(pin["version"])
        if version not in packed.get(name, set()):
            held = ", ".join(sorted(packed.get(name, set()))) or "no such part"
            raise Refusal(f"the build holds {name} in version {held}, but the pinned source is "
                          f"{version}: pin the source of the packed version in SOURCES.json")


def assemble(args: argparse.Namespace) -> int:
    repo = args.repo.resolve()
    if args.timestamp and not TIMESTAMP.match(args.timestamp):
        raise Refusal("--timestamp must be an ISO 8601 date-time such as 2026-11-24T12:00:00Z")
    require_clean_tree(repo)
    head = git(repo, "rev-parse", "HEAD").strip()
    commit = git(repo, "rev-parse", "--verify", f"{args.commit}^{{commit}}").strip()
    refuse_private_source(repo, commit)
    version = read_version(repo, commit)
    installer = args.installer.resolve()
    manifest_path = (args.manifest or installer.with_name(installer.name + ".manifest.json"))
    manifest_path = manifest_path.resolve()
    manifest, installer_digest = verify_installer(
        installer, manifest_path, version=version, commit=commit)
    build_root = (args.build_root or repo).resolve()
    toc = (args.toc or build_root / "work" / "pyinstaller" / "nanomuckd").resolve()
    exe = (args.daemon_exe
           or build_root / "src-tauri" / "resources" / "nanomuckd.exe").resolve()
    for label, path in (("the PyInstaller analysis", toc), ("the daemon executable", exe)):
        if not path.exists():
            raise Refusal(f"{label} was not found at {path}; pass the build directories")
    revision_file = exe.with_name("revision.txt")
    if revision_file.is_file():
        built = revision_file.read_text(encoding="ascii", errors="replace").strip()
        if built != str(manifest.get("revision")):
            raise Refusal(f"the daemon in {exe.parent.name} says revision {built!r} but the "
                          f"installer's manifest says {manifest.get('revision')!r}: they are "
                          "not from one build")
    output = (args.output or default_output(repo, version)).resolve()
    if output.exists() and any(output.iterdir()):
        raise Refusal(f"the output folder {output} is not empty; give a new folder")
    pins = load_pins(repo)
    provided = verify_source_files([p.resolve() for p in args.source_file], pins)
    provenance = {asset: "a file given with --source-file; its size and SHA-256 equal the pin"
                  for asset in provided}
    if args.source_folder:
        for asset, path in files_in_folder(args.source_folder.resolve(), pins).items():
            if asset not in provided:
                provided[asset] = path
                provenance[asset] = ("a file from the source folder; its size and SHA-256 equal "
                                     "the pin")
    missing = [p for p in pins if is_release_file(p) and str(p["asset"]) not in provided]
    if missing and not args.allow_missing_sources:
        names = "; ".join(
            f"{p['filename']} ({p['bytes']} bytes"
            + (")" if p["sha256"] else ", no SHA-256 recorded in SOURCES.json yet)")
            for p in missing)
        raise Refusal(
            f"the pinned source files are not at hand: {names}. This tool downloads nothing: put "
            "them into one folder under these names and run again with --source-folder <folder> "
            "(each is checked against its pin), or with --allow-missing-sources to write a folder "
            "that says it is not ready to publish")
    found = {str(p["asset"]): provided[str(p["asset"])] for p in pins
             if is_release_file(p) and str(p["asset"]) in provided}
    held = [(p, "the file handed in equals the pin" if str(p["asset"]) in provided
             else "not handed in") for p in pins if not is_release_file(p)]
    provenance = {asset: how for asset, how in provenance.items() if asset in found}

    staging = output.with_name(output.name + ".partial")
    if staging.exists():
        raise Refusal(f"{staging} exists from an earlier run; remove it first")
    staging.mkdir(parents=True)
    work = Path(tempfile.mkdtemp(prefix="release-assets-"))
    steps = Steps(repo, args.python, args.cargo, args.timestamp)
    try:
        shutil.copyfile(installer, staging / installer.name)
        (staging / (installer.name + ".sha256")).write_bytes(
            f"{installer_digest}  {installer.name}\n".encode("ascii"))
        shutil.copyfile(manifest_path, staging / (installer.name + ".manifest.json"))

        licences = work / "licences"
        steps.generate("daemon SBOM", "scripts/sbom/bundle_sbom.py", "--toc", toc, "--exe", exe,
                       "--licence-dir", licences,
                       "--output", staging / "sbom-daemon-bundle.cdx.json")
        steps.generate("Rust SBOM", "scripts/sbom/cargo_sbom.py", "--manifest-path",
                       repo / "src-tauri" / "Cargo.toml", "--cargo", args.cargo,
                       "--save-metadata", work / "cargo-metadata.json", "--licence-dir", licences,
                       "--output", staging / "sbom-cargo.cdx.json")
        steps.generate("npm SBOM", "scripts/sbom/npm_sbom.py", "--lock", repo / "package-lock.json",
                       "--node-modules", (args.node_modules or build_root / "node_modules"),
                       "--licence-dir", licences, "--output", staging / "sbom-app.cdx.json")
        steps.generate("tool inventory", "scripts/sbom/tool_inventory.py",
                       "--output", staging / "sbom-tools.cdx.json")
        refuse_other_versions(pins, [staging / "sbom-daemon-bundle.cdx.json",
                                     staging / "sbom-app.cdx.json"])
        licence_zip = staging / f"nanomuck-{version}-third-party-licences.zip"
        count = collect_licence_zip(licences, licence_zip, version)
        check_installer_holds(installer, licence_zip)
        steps.notes["licence files"] = f"{count} files collected"

        code, _out, err = steps.script(
            "scripts/sbom/check_bundle_vs_sbom.py",
            "--sbom", staging / "sbom-daemon-bundle.cdx.json",
            "--sbom", staging / "sbom-cargo.cdx.json", "--sbom", staging / "sbom-app.cdx.json",
            "--sbom", staging / "sbom-tools.cdx.json",
            "--toc", toc, "--exe", exe, "--cargo-metadata", work / "cargo-metadata.json",
            "--cargo-lock", repo / "src-tauri" / "Cargo.lock",
            "--npm-lock", repo / "package-lock.json", "--root", repo,
            "--report", staging / "sbom-gate-report.json")
        if code == 2:
            raise Refusal(f"the licence gate could not run: {err.strip()[-600:]}")
        steps.notes["gate"] = err.strip().splitlines()[0] if err.strip() else ""
        gate = json.loads((staging / "sbom-gate-report.json").read_text(encoding="utf-8"))

        archive = staging / f"nanomuck-{version}-source.zip"
        git(repo, "-c", "core.autocrlf=false", "-c", "core.eol=lf", "archive", "--format=zip",
            f"--prefix=nanomuck-{version}/", "-o", str(archive), commit)
        with zipfile.ZipFile(archive) as zipped:
            if zipped.comment.decode("ascii", errors="replace") != commit:
                raise Refusal("the source archive does not carry the id of the source commit")
        by_asset = {str(pin["asset"]): pin for pin in pins}
        for asset, path in sorted(found.items()):
            copy = staging / asset
            shutil.copyfile(path, copy)
            if not equals_pin(by_asset[asset], copy.stat().st_size, sha256_of(copy)):
                raise Refusal(f"the copy of {path.name} is not the pinned file")
        (staging / "INSTALL.md").write_bytes(
            git_bytes(repo, "show", f"{commit}:docs/user-guide/INSTALL.md"))
        (staging / "RELEASE_NOTES.md").write_bytes(
            git_bytes(repo, "show", f"{commit}:docs/RELEASE_NOTES.md"))
        (staging / "TESTER_GUIDE.md").write_bytes(
            git_bytes(repo, "show", f"{commit}:docs/ALPHA_TESTER_GUIDE.md"))

        interim = work / "interim-sums.txt"
        interim.write_text(f"{installer_digest}  {installer.name}\n", encoding="ascii")
        code, out, _err = steps.script(
            "scripts/alpha-readiness.py", "--root", repo, "--installer", staging / installer.name,
            "--checksums", interim)
        try:
            readiness = json.loads(out)
        except ValueError as error:
            raise Refusal(f"the readiness audit printed no JSON: {error}") from error
        (staging / "readiness.json").write_text(out.rstrip("\n") + "\n", encoding="utf-8")

        tooling_differs = head != commit
        # The window's pages are compressed inside its program: read them where they came from.
        personal_data = refuse_personal_data(repo, [staging, build_root / "app" / "dist"])
        (staging / ASSETS_NAME).write_text(
            render_assets(staging, version=version, commit=commit, head=head, manifest=manifest,
                          pins=pins, missing=missing, held=held, provenance=provenance,
                          gate=gate, readiness=readiness, notes=steps.notes,
                          timestamp=args.timestamp, tooling_differs=tooling_differs,
                          personal_data=personal_data),
            encoding="utf-8", newline="\n")
        refuse_personal_data(repo, [staging / ASSETS_NAME])  # it quotes what the tools printed
        names = [p.name for p in staging.iterdir() if p.is_file() and p.name != SUMS_NAME]
        sums = write_sums(staging, names)
        for name, digest in parse_sums(sums).items():
            if sha256_of(staging / name) != digest:
                raise Refusal(f"{name} changed while the folder was written")
        if output.exists():
            output.rmdir()  # it is empty (checked above); Windows will not rename onto it
        staging.rename(output)
    except BaseException:
        print(f"the unfinished folder was left at {staging} for inspection", file=sys.stderr)
        raise
    finally:
        shutil.rmtree(work, ignore_errors=True)

    summary = {
        "output": str(output), "version": version, "commit": commit,
        "files": sorted(p.name for p in output.iterdir() if p.is_file()),
        "gate": gate.get("status"), "gateFindings": len(gate.get("findings", [])),
        "gateWarnings": len(gate.get("warnings", [])),
        "readinessPassed": bool(readiness.get("sourceAndArtifactChecksPassed")),
        "missingSources": [p["asset"] for p in missing],
        "heldSources": {pin["asset"]: state for pin, state in held},
        "sourceFiles": provenance,
        "toolingDiffersFromCommit": tooling_differs,
        "personalData": personal_data,
        "seconds": {name: round(seconds, 1) for name, seconds in steps.timings},
    }
    if args.json:
        print(dump_json(summary), end="")
    else:
        print(f"wrote {len(summary['files'])} files to {output}")
        print(f"licence gate: {summary['gate']} ({summary['gateFindings']} findings, "
              f"{summary['gateWarnings']} warnings); readiness audit: "
              f"{'passed' if summary['readinessPassed'] else 'blocked'}")
        print(personal_data)
        if missing:
            print("NOT READY: missing " + ", ".join(summary["missingSources"]))
        if tooling_differs:
            print("NOT READY: the tools ran in a tree that is not the source commit")
    if summary["gate"] != "passed" or not summary["readinessPassed"]:
        return EXIT_CHECK_FAILED
    if missing or tooling_differs:
        return EXIT_NOT_PUBLISHABLE
    return EXIT_OK


def default_output(repo: Path, version: str) -> Path:
    """``C:/sbw/dist-release-<version>`` where that short path exists, else inside the repo
    (``dist-release/`` is ignored by git, so the tree stays clean)."""
    base = Path("C:/sbw")
    if base.is_dir():
        return base / f"dist-release-{version}"
    return repo / "dist-release" / version


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    p.add_argument("--installer", type=Path, required=True,
                   help="NanoMuck_<version>_x64-setup.exe built by "
                        "scripts/build-windows.ps1 -Release")
    p.add_argument("--output", type=Path,
                   help="new or empty folder (default C:/sbw/dist-release-<version>)")
    p.add_argument("--repo", type=Path, default=REPO, help="the committed source tree")
    p.add_argument("--commit", default="HEAD",
                   help="the commit the installer was built from (default HEAD)")
    p.add_argument("--build-root", type=Path,
                   help="the tree the installer was built in (default: --repo)")
    p.add_argument("--toc", type=Path,
                   help="PyInstaller work directory (default: <build root>/work/pyinstaller/"
                        "nanomuckd)")
    p.add_argument("--daemon-exe", type=Path,
                   help="nanomuckd.exe (default: <build root>/src-tauri/resources)")
    p.add_argument("--manifest", type=Path, help="default: <installer>.manifest.json")
    p.add_argument("--node-modules", type=Path,
                   help="node_modules for the npm licence files "
                        "(default: <build root>/node_modules)")
    p.add_argument("--source-folder", type=Path,
                   help="a folder with the pinned source files that somebody else obtained, each "
                        "under the file name of its pin in THIRD_PARTY/licenses/SOURCES.json. Its "
                        "size and SHA-256 must equal the pin. Nothing is downloaded")
    p.add_argument("--source-file", type=Path, action="append", default=[],
                   help="one such file, under any name (repeatable)")
    p.add_argument("--allow-missing-sources", action="store_true",
                   help="write the folder without the pinned source files; it says it is not ready")
    p.add_argument("--timestamp", help="ISO 8601 time to record in the SBOMs and the summary")
    p.add_argument("--python", default=sys.executable, help="python for the sbom scripts")
    p.add_argument("--cargo", default="cargo")
    p.add_argument("--json", action="store_true", help="print the summary as JSON")
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        return assemble(args)
    except Refusal as refusal:
        print(f"refused: {refusal}", file=sys.stderr)
        return EXIT_REFUSED


if __name__ == "__main__":
    sys.exit(main())
