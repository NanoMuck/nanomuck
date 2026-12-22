#!/usr/bin/env python3
"""CycloneDX 1.5 SBOM of what the PyInstaller bundle of nanomuckd.exe really contains.

Two ways to learn the contents:

``--toc PATH``
    PyInstaller's own analysis output (``Analysis-00.toc``, or the work directory that holds it,
    for example ``work/pyinstaller/nanomuckd``). Every file the executable packs is assigned
    to the distribution that owns it (through the dist-info RECORD files of the site-packages the
    build used), to the CPython runtime, to a Microsoft runtime DLL set, or to the application.
    With ``--exe`` the TOC is first compared with the archive inside the executable, so a stale
    work directory cannot describe a different build.

``--from-environment``
    No build directory: resolve the dependency closure of ``pyproject.toml``'s runtime
    dependencies (never the dev extras) with ``importlib.metadata``, for the installer's target
    platform. This is a prediction of the bundle, not a reading of it: PyInstaller also packs
    whatever it finds imported (for example ``setuptools`` through pydantic, ``pytest`` through
    anyio), which only ``--toc`` sees.

The output is deterministic: sorted, no clock. A timestamp appears only when ``--timestamp`` is
given. Exit codes: 0 written, 2 the inputs do not allow a truthful SBOM.
"""

from __future__ import annotations

import argparse
import platform
import re
import sys
from pathlib import Path
from typing import Any

from sbomlib import (
    NOASSERTION,
    Inventory,
    Policy,
    Rules,
    SiteIndex,
    attribute_toc,
    build_bom,
    copyleft_families,
    discover_site_dirs,
    dumps,
    inventory_from_environment,
    load_toc,
    parse_wheel_hashes,
    prop,
    read_pyproject,
    sha256_file,
    validate_bom,
    verify_against_executable,
    write_text,
)

REPO = Path(__file__).resolve().parents[2]
DEFAULT_POLICY = REPO / "THIRD_PARTY" / "policy.json"
DEFAULT_COMPONENTS = REPO / "THIRD_PARTY" / "runtime-components.json"
DEFAULT_PYPROJECT = REPO / "pyproject.toml"
TIMESTAMP = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$")


def collect_licences(
    inventory: Inventory, directory: Path, python_license: Path | None
) -> list[dict[str, Any]]:
    """Copy the licence files that the bundled distributions carry into ``directory``.

    The files are copied byte for byte from the installed dist-info directories, never retyped.
    The result (also written as ``INDEX.json``) lists what was copied with SHA-256 digests.
    """
    index: list[dict[str, Any]] = []
    for member in sorted(inventory.members.values(), key=lambda m: m.key):
        if member.dist is None:
            continue
        label = f"{member.dist.canonical}-{member.dist.version}"
        copied: list[dict[str, Any]] = []
        for source in member.dist.licence_file_paths():
            relative = source.relative_to(member.dist.path)
            if relative.parts and relative.parts[0] == "licenses":
                relative = Path(*relative.parts[1:])
            target = directory / "python" / label / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            data = source.read_bytes()
            target.write_bytes(data)
            copied.append({"file": relative.as_posix(), "sha256": sha256_file(target),
                           "bytes": len(data)})
        index.append({"component": member.name, "version": member.version, "files": copied})
    if python_license is not None and python_license.is_file():
        target = directory / "runtime" / f"cpython-{inventory.python_version}" / "LICENSE.txt"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(python_license.read_bytes())
        index.append({"component": "cpython", "version": inventory.python_version,
                      "files": [{"file": "LICENSE.txt", "sha256": sha256_file(target),
                                 "bytes": target.stat().st_size}]})
    write_text(directory / "INDEX.json", dumps({"licenceFiles": index}))
    return index


def summary_lines(bom: dict[str, Any], inventory: Inventory) -> list[str]:
    top = bom["components"]
    nested = sum(len(c.get("components", [])) for c in top)
    unknown = sorted(c["name"] for c in top if _expression(c) == NOASSERTION)
    copyleft = sorted(
        f"{c['name']} {c.get('version', '')} ({_expression(c)})"
        for c in top
        if copyleft_families(_expression(c))
    )
    return [
        f"components: {len(top)} (the application is the root); nested files/embedded: {nested}",
        f"licence unknown (NOASSERTION): {len(unknown)}"
        + (f" -> {', '.join(unknown)}" if unknown else ""),
        f"copyleft: {len(copyleft)}" + (f" -> {'; '.join(copyleft)}" if copyleft else ""),
        f"bundle files not attributed to any component: {len(inventory.unattributed)}",
    ]


def _expression(comp: dict[str, Any]) -> str:
    entry = comp["licenses"][0]
    if "expression" in entry:
        return str(entry["expression"])
    lic = entry.get("license", {})
    return str(lic.get("id") or lic.get("name") or NOASSERTION)


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    source = p.add_mutually_exclusive_group(required=True)
    source.add_argument("--toc", type=Path,
                        help="Analysis-00.toc or the PyInstaller work directory")
    source.add_argument("--from-environment", action="store_true",
                        help="dependency closure of pyproject.toml's runtime dependencies")
    p.add_argument("--site-packages", type=Path, action="append", default=[],
                   help="site-packages directory to read distributions from (repeatable); "
                        "default: those named by the TOC (--toc) or sys.path (--from-environment)")
    p.add_argument("--exe", type=Path,
                   help="nanomuckd.exe: refuse a TOC that does not describe it")
    p.add_argument("--pyproject", type=Path, default=DEFAULT_PYPROJECT)
    p.add_argument("--policy", type=Path, default=DEFAULT_POLICY)
    p.add_argument("--components", type=Path, default=DEFAULT_COMPONENTS,
                   help="rules for the runtime parts that are not Python distributions")
    p.add_argument("--wheel-hashes", type=Path,
                   help="JSON or pip requirements file with sha256 digests of the wheels")
    p.add_argument("--target", choices=("win32", "linux"), default="win32",
                   help="platform whose requirement markers apply (--from-environment)")
    p.add_argument("--extra", action="append", default=[],
                   help="also include this optional-dependency group (--from-environment)")
    p.add_argument("--timestamp", help="ISO 8601 time to record; the output has none otherwise")
    p.add_argument("--output", type=Path, help="write here instead of standard output")
    p.add_argument("--licence-dir", type=Path,
                   help="copy the licence files of the bundled distributions into this directory")
    p.add_argument("--python-license", type=Path,
                   help="LICENSE.txt of the bundled CPython (default: this interpreter's, if it "
                        "is the same version)")
    p.add_argument("--allow-missing", action="store_true",
                   help="continue when a requirement is not installed (the SBOM says so)")
    p.add_argument("--allow-exe-mismatch", action="store_true",
                   help="continue when --exe differs from the TOC (the SBOM says so)")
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
    rules = Rules.load(args.components)
    wheel_hashes = None
    if args.wheel_hashes:
        wheel_hashes = parse_wheel_hashes(args.wheel_hashes.read_text(encoding="utf-8"))
    extra_properties: list[dict[str, str]] = []

    if args.toc:
        try:
            toc = load_toc(args.toc)
        except (OSError, ValueError, SyntaxError) as error:
            print(f"error: cannot read the PyInstaller TOC: {error}", file=sys.stderr)
            return 2
        site_dirs = args.site_packages or discover_site_dirs(e.src for e in toc.entries)
        index = SiteIndex(site_dirs)
        if not index.dists:
            print("error: no installed distributions found; the TOC names no site-packages "
                  "directory that exists here. Pass --site-packages DIR.", file=sys.stderr)
            return 2
        app = read_pyproject(args.pyproject)[0]
        inventory = attribute_toc(toc, index, rules, app)
        extra_properties.append(prop("toc-files", ",".join(toc.files)))
        if args.exe:
            try:
                differences = verify_against_executable(toc, args.exe)
            except ImportError:
                print("error: --exe needs PyInstaller installed in this Python", file=sys.stderr)
                return 2
            for line in differences[:20]:
                print(f"exe check: {line}", file=sys.stderr)
            if differences and not args.allow_exe_mismatch:
                print(f"error: the TOC does not describe {args.exe.name} "
                      f"({len(differences)} differences); rebuild or pass --allow-exe-mismatch",
                      file=sys.stderr)
                return 2
            extra_properties.append(prop("exe-matches-toc", str(not differences).lower()))
        else:
            extra_properties.append(prop("exe-matches-toc", "unchecked"))
    else:
        try:
            inventory = inventory_from_environment(
                args.pyproject,
                target=args.target,
                site_dirs=args.site_packages or None,
                include_extras=args.extra,
                python_version=platform.python_version(),
                rules=rules,
            )
        except ImportError as error:
            print(f"error: --from-environment needs the 'packaging' module: {error}",
                  file=sys.stderr)
            return 2
        extra_properties.append(prop("target-platform", args.target))
    for problem in inventory.problems:
        print(f"problem: {problem}", file=sys.stderr)
    if inventory.problems and not args.allow_missing and not args.toc:
        print("error: the environment does not hold the whole dependency closure; "
              "install it or pass --allow-missing", file=sys.stderr)
        return 2
    if inventory.unattributed:
        for entry in inventory.unattributed[:10]:
            print(f"unattributed: {entry.typecode} {entry.dest}", file=sys.stderr)

    bom = build_bom(inventory, policy, tool="bundle_sbom.py", timestamp=args.timestamp,
                    wheel_hashes=wheel_hashes, extra_properties=extra_properties)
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
    if args.licence_dir:
        licence = args.python_license
        if licence is None and inventory.python_version == platform.python_version():
            candidate = Path(sys.base_prefix) / "LICENSE.txt"
            licence = candidate if candidate.is_file() else None
        collect_licences(inventory, args.licence_dir, licence)
    for line in summary_lines(bom, inventory):
        print(line, file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
