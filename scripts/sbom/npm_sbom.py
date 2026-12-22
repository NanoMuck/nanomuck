#!/usr/bin/env python3
"""CycloneDX 1.5 SBOM of the npm packages that the web interface ships, read from package-lock.json.

The web interface (app/) is built by Vite into app/dist, which the daemon packs and the Tauri
shell serves. What it can contain is the *production* closure of the workspace: the packages
that ``dependencies`` (never ``devDependencies``) reach, through their own ``dependencies``,
``optionalDependencies`` and non-optional ``peerDependencies``, resolved the way Node resolves
them (the nearest ``node_modules`` going up). That closure is computed here from the lockfile
alone: no ``node_modules``, no network, no ``npm``. (``npm ls`` is not reliable in a worktree
that links ``node_modules`` from another checkout, and no CycloneDX npm tool is installed.)

Each package carries the licence the lockfile records (``license``, normalised to an SPDX
expression; ``NOASSERTION`` when it is missing or not recognised), its integrity hash and its
registry address. ``--licence-dir`` also copies the licence files that the installed packages carry,
byte for byte, from a ``node_modules`` directory whose versions match the lockfile.

The output is deterministic: sorted, no clock unless ``--timestamp`` is given.
Exit codes: 0 written, 2 the inputs do not allow a truthful SBOM.
"""

from __future__ import annotations

import argparse
import base64
import binascii
import hashlib
import json
import re
import sys
from pathlib import Path
from typing import Any
from urllib.parse import quote

from sbomlib import (
    NOASSERTION,
    Member,
    Policy,
    canonical_name,
    cdx_licences,
    copyleft_families,
    dumps,
    embedded_component,
    make_bom,
    normalise_licence,
    prop,
    validate_bom,
    write_text,
)

REPO = Path(__file__).resolve().parents[2]
DEFAULT_LOCK = REPO / "package-lock.json"
DEFAULT_POLICY = REPO / "THIRD_PARTY" / "policy.json"
TIMESTAMP = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$")
# LICENSE, LICENCE.md, LICENSE-MPL, COPYING, NOTICE and also ThirdPartyNotices.txt (Monaco's
# notices of the code and the specification texts it carries); never a code or data file that
# merely has such a name
LICENCE_FILE = re.compile(
    r"^(licen[cs]e|copying|unlicense|notices?|third[-_ ]?party)", re.IGNORECASE)
NOT_A_NOTICE = (
    ".js", ".mjs", ".cjs", ".ts", ".tsx", ".json", ".map", ".css", ".html", ".py", ".wasm")
INTEGRITY = {"sha512": "SHA-512", "sha384": "SHA-384", "sha256": "SHA-256", "sha1": "SHA-1"}
DEFAULT_PLATFORM = ("win32", "x64")


def package_name(lock_path: str) -> str:
    """``node_modules/@scope/name`` or ``a/node_modules/b/node_modules/c`` -> the package name."""
    return lock_path.rsplit("node_modules/", 1)[-1]


def purl_npm(name: str, version: str | None) -> str:
    """``pkg:npm/%40scope/name@1.2.3`` (the scope's @ is encoded, the slash is not)."""
    if name.startswith("@") and "/" in name:
        scope, _, base = name.partition("/")
        text = f"pkg:npm/%40{quote(scope[1:], safe='')}/{quote(base, safe='')}"
    else:
        text = f"pkg:npm/{quote(name, safe='')}"
    return text + (f"@{quote(version, safe='')}" if version else "")


def resolve(packages: dict[str, Any], parent: str, name: str) -> str | None:
    """The lockfile path Node would load for ``name`` required from the package at ``parent``."""
    base = parent
    while True:
        candidate = (base + "/" if base else "") + "node_modules/" + name
        if candidate in packages:
            return candidate
        if not base:
            return None
        cut = base.rfind("/node_modules/")
        if cut != -1:
            base = base[:cut]
        elif base.startswith("node_modules/"):
            base = ""
        else:
            # a workspace directory such as "app": its own node_modules, then the root's
            base = ""


def _platform_ok(entry: dict[str, Any], platform: tuple[str, str]) -> bool:
    """False for an optional package that the lockfile limits to other systems."""

    def allowed(listed: Any, value: str) -> bool:
        if not isinstance(listed, list) or not listed:
            return True
        positive = [item for item in listed if not str(item).startswith("!")]
        negative = [str(item)[1:] for item in listed if str(item).startswith("!")]
        if value in negative:
            return False
        return value in positive if positive else True

    return allowed(entry.get("os"), platform[0]) and allowed(entry.get("cpu"), platform[1])


def production_closure(
    lock: dict[str, Any], roots: list[str], platform: tuple[str, str] = DEFAULT_PLATFORM
) -> tuple[dict[str, dict[str, Any]], dict[str, list[str]], list[str]]:
    """``(packages, edges, problems)``: lockfile path -> entry, path -> dependency paths."""
    packages: dict[str, Any] = lock["packages"]
    found: dict[str, dict[str, Any]] = {}
    edges: dict[str, list[str]] = {}
    problems: list[str] = []
    stack: list[tuple[str, str, bool]] = []
    for root in roots:
        for name in sorted(packages.get(root, {}).get("dependencies", {})):
            stack.append((root, name, False))
    while stack:
        parent, name, optional = stack.pop()
        target = resolve(packages, parent, name)
        if target is None:
            if not optional:
                where = parent or "the root"
                problems.append(f"{name} (required by {where}) is not in the lockfile")
            continue
        entry = packages[target]
        if entry.get("link"):
            target = entry.get("resolved", target)
            entry = packages.get(target, entry)
        if not _platform_ok(entry, platform):
            continue
        edges.setdefault(parent, [])
        if target not in edges[parent]:
            edges[parent].append(target)
        if target in found:
            continue
        found[target] = entry
        peer_meta = entry.get("peerDependenciesMeta", {}) or {}
        for key in ("dependencies", "optionalDependencies", "peerDependencies"):
            for dep in sorted(entry.get(key, {}) or {}):
                if key == "peerDependencies" and (peer_meta.get(dep) or {}).get("optional"):
                    continue
                stack.append((target, dep, key == "optionalDependencies"))
    return found, edges, problems


def shipped_roots(lock: dict[str, Any], workspace: str | None) -> tuple[str, list[str]]:
    """``(the web interface, every lockfile path whose production dependencies are shipped)``."""
    packages = lock["packages"]
    root = packages.get("", {})
    workspaces = [w for w in (root.get("workspaces") or []) if w in packages]
    app = workspace if workspace is not None else (workspaces[0] if workspaces else "")
    return app, sorted({app, *([""] if root.get("dependencies") else [])})


def shipped_members(
    lock: dict[str, Any], workspace: str | None = None
) -> tuple[list[Member], list[str]]:
    """The packages of the web interface as bundle members, for the licence gate, and problems.

    Read from the lockfile and not from an SBOM, so that the gate can compare the two.
    """
    found, _edges, problems = production_closure(lock, shipped_roots(lock, workspace)[1])
    members = {}
    for path, entry in found.items():
        name = str(entry.get("name") or package_name(path))
        version = str(entry["version"]) if entry.get("version") else None
        key = f"npm:{name}@{version or ''}"
        members[key] = Member(key, "npm", name, version, evidence="package-lock")
    return [members[key] for key in sorted(members)], problems


def integrity_hash(integrity: Any) -> dict[str, str] | None:
    """The first ``algo-base64`` token of an npm integrity string as a CycloneDX hash."""
    if not isinstance(integrity, str):
        return None
    for token in integrity.split():
        algo, _, digest = token.partition("-")
        alg = INTEGRITY.get(algo)
        if not alg or not digest:
            continue
        try:
            raw = base64.b64decode(digest, validate=True)
        except (binascii.Error, ValueError):
            continue
        return {"alg": alg, "content": raw.hex()}
    return None


def component_for(path: str, entry: dict[str, Any]) -> dict[str, Any]:
    name = str(entry.get("name") or package_name(path))
    version = str(entry["version"]) if entry.get("version") else None
    raw = entry.get("license")
    if isinstance(raw, dict):  # old lockfiles: {"type": "MIT"}
        raw = raw.get("type")
    normal = normalise_licence(str(raw)) if raw else None
    expression = normal.expression if normal else NOASSERTION
    ref = purl_npm(name, version)
    group, _, base = name.partition("/") if name.startswith("@") else ("", "", name)
    props = [
        prop("ecosystem", "npm"),
        prop("licence-source", "package-lock" if normal else "none"),
        prop("lock-path", path),
    ]
    if raw and str(raw) != expression:
        props.append(prop("licence-declared", str(raw)[:120]))
    families = copyleft_families(expression)
    if families:
        props.append(prop("copyleft", ",".join(sorted(families))))
    comp: dict[str, Any] = {
        "type": "library",
        "bom-ref": ref,
        "name": base,
        "purl": ref,
        "scope": "required",
        "licenses": cdx_licences(expression),
        "properties": sorted(props, key=lambda p: (p["name"], p["value"])),
    }
    if group:
        comp["group"] = group
    if version:
        comp["version"] = version
    digest = integrity_hash(entry.get("integrity"))
    if digest:
        comp["hashes"] = [digest]
    resolved = entry.get("resolved")
    if isinstance(resolved, str) and re.match(r"^https?://", resolved):
        comp["externalReferences"] = [{"type": "distribution", "url": resolved}]
    return comp


def root_component(lock: dict[str, Any], workspace: str, licence: str) -> dict[str, Any]:
    entry = lock["packages"].get(workspace) or lock["packages"][""]
    name = str(entry.get("name") or "app")
    version = str(entry.get("version") or "")
    ref = purl_npm(name, version or None)
    group, _, base = name.partition("/") if name.startswith("@") else ("", "", name)
    comp: dict[str, Any] = {
        "type": "application", "bom-ref": ref, "name": base, "purl": ref,
        "licenses": cdx_licences(licence),
    }
    if group:
        comp["group"] = group
    if version:
        comp["version"] = version
    return comp


def full_name(comp: dict[str, Any]) -> str:
    return (comp["group"] + "/" if comp.get("group") else "") + comp["name"]


def add_embedded(components: dict[str, dict[str, Any]], policy: Policy) -> None:
    """List, under their package, the third-party parts that the policy found inside it.

    A package such as ``@viz-js/viz`` (Graphviz compiled to WebAssembly) carries code that no
    package metadata lists; ``embeddedThirdParty`` in THIRD_PARTY/policy.json describes it, with
    the evidence and the status of its licence, exactly as for the daemon and the shell.
    """
    for comp in components.values():
        name = full_name(comp)
        nested = [embedded_component(entry, comp["bom-ref"], name) for entry in policy.embedded
                  if canonical_name(str(entry.get("parent", ""))) == canonical_name(name)]
        if nested:
            comp["components"] = sorted(
                nested, key=lambda c: (c["type"], c["name"].lower(), c["bom-ref"]))


def build(
    lock: dict[str, Any], *, workspace: str | None, licence: str, timestamp: str | None,
    policy: Policy | None = None,
) -> tuple[dict[str, Any], dict[str, dict[str, Any]], list[str]]:
    app, roots = shipped_roots(lock, workspace)
    found, edges, problems = production_closure(lock, roots)
    components = {path: component_for(path, entry) for path, entry in found.items()}
    if policy is not None:
        add_embedded(components, policy)
    root = root_component(lock, app, licence)
    depends: dict[str, list[str]] = {root["bom-ref"]: []}
    for parent, targets in edges.items():
        refs = [components[t]["bom-ref"] for t in targets if t in components]
        if parent in roots:
            depends[root["bom-ref"]] += refs
        elif parent in components:
            depends.setdefault(components[parent]["bom-ref"], []).extend(refs)
    dependencies = [{"ref": ref, "dependsOn": sorted(set(refs))} for ref, refs in depends.items()]
    dependencies += [
        {"ref": c["bom-ref"], "dependsOn": []}
        for c in components.values() if c["bom-ref"] not in depends
    ]
    bom = make_bom(
        root, list(components.values()), timestamp=timestamp, tool="npm_sbom.py",
        dependencies=dependencies,
        properties=[
            prop("bundle-source", "package-lock.json"),
            prop("target-platform", "-".join(DEFAULT_PLATFORM)),
            prop("dev-dependencies", "false"),
        ],
    )
    return bom, components, problems


def collect_licences(
    components: dict[str, dict[str, Any]], node_modules: Path, directory: Path
) -> list[dict[str, Any]]:
    """Copy the licence files of the installed packages into ``directory`` (byte for byte).

    ``node_modules`` is the directory the lockfile paths are relative to (its parent holds
    ``package-lock.json``). A package that is not installed there, or at another version, is
    listed with no files, so the gap shows.
    """
    index: list[dict[str, Any]] = []
    base = node_modules.parent
    for path, comp in sorted(components.items(), key=lambda item: item[0]):
        name = (comp.get("group", "") + "/" if comp.get("group") else "") + comp["name"]
        version = comp.get("version", "")
        source = base / path
        copied: list[dict[str, Any]] = []
        note = None
        manifest = source / "package.json"
        try:
            installed = json.loads(manifest.read_text(encoding="utf-8")).get("version")
        except (OSError, ValueError):
            installed = None
        if installed != version:
            note = "not installed" if installed is None else f"installed {installed}, not {version}"
        else:
            for child in sorted(source.iterdir(), key=lambda p: p.name.lower()):
                if (child.is_file() and LICENCE_FILE.match(child.name)
                        and not child.name.lower().endswith(NOT_A_NOTICE)):
                    data = child.read_bytes()
                    target = directory / "npm" / f"{name.replace('/', '__')}-{version}" / child.name
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(data)
                    copied.append({"file": child.name, "bytes": len(data),
                                   "sha256": hashlib.sha256(data).hexdigest()})
        entry: dict[str, Any] = {"component": name, "version": version, "files": copied}
        if note:
            entry["note"] = note
        index.append(entry)
    write_text(directory / "INDEX-npm.json", dumps({"licenceFiles": index}))
    return index


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    p.add_argument("--lock", type=Path, default=DEFAULT_LOCK, help="package-lock.json")
    p.add_argument("--workspace", help="lockfile path of the web interface (default: the first "
                                       "workspace of the root, 'app')")
    p.add_argument("--application-licence", default="Apache-2.0",
                   help="licence of the web interface itself (package.json states none; the "
                        "repository's LICENSE is Apache-2.0)")
    p.add_argument("--policy", type=Path, default=DEFAULT_POLICY,
                   help="THIRD_PARTY/policy.json: its embeddedThirdParty entries whose parent is "
                        "an npm package are listed under that package")
    p.add_argument("--timestamp", help="ISO 8601 time to record; the output has none otherwise")
    p.add_argument("--output", type=Path, help="write here instead of standard output")
    p.add_argument("--licence-dir", type=Path,
                   help="copy the licence files of the installed packages into this directory")
    p.add_argument("--node-modules", type=Path,
                   help="node_modules directory for --licence-dir (default: beside the lockfile)")
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.timestamp and not TIMESTAMP.match(args.timestamp):
        print("error: --timestamp must be an ISO 8601 date-time such as 2026-11-23T12:00:00Z",
              file=sys.stderr)
        return 2
    try:
        lock = json.loads(args.lock.read_text(encoding="utf-8"))
        if not isinstance(lock, dict) or not isinstance(lock.get("packages"), dict):
            raise ValueError("no 'packages' map: this needs a lockfile of version 2 or 3")
    except (OSError, ValueError) as error:
        print(f"error: cannot read {args.lock}: {error}", file=sys.stderr)
        return 2
    policy = Policy.load(args.policy)
    errors = policy.validate()
    if errors:
        print("error: invalid policy file:\n  " + "\n  ".join(errors), file=sys.stderr)
        return 2
    bom, components, problems = build(
        lock, workspace=args.workspace, licence=args.application_licence,
        timestamp=args.timestamp, policy=policy,
    )
    for problem in problems:
        print(f"problem: {problem}", file=sys.stderr)
    if problems:
        print("error: the lockfile does not hold the whole production closure", file=sys.stderr)
        return 2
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
    unknown = sorted(c["name"] for c in components.values()
                     if c["licenses"][0].get("license", {}).get("name") == NOASSERTION)
    copyleft = sorted(
        f"{c['name']} {c.get('version', '')}" for c in components.values()
        if any(p["name"].endswith("copyleft") for p in c["properties"])
    )
    print(f"packages: {len(components)} (production closure of the web interface)",
          file=sys.stderr)
    print(f"licence unknown (NOASSERTION): {len(unknown)}"
          + (f" -> {', '.join(unknown)}" if unknown else ""), file=sys.stderr)
    print(f"copyleft: {len(copyleft)}" + (f" -> {', '.join(copyleft)}" if copyleft else ""),
          file=sys.stderr)
    embedded = [(full_name(c), n) for c in components.values() for n in c.get("components", [])]
    open_items = sorted(f"{n['name']} {n.get('version', '')} in {parent}".replace("  ", " ")
                        for parent, n in embedded
                        if n["licenses"][0].get("license", {}).get("name") == NOASSERTION)
    print(f"embedded in packages (from the policy): {len(embedded)}; licence not established: "
          f"{len(open_items)}" + (f" -> {'; '.join(open_items)}" if open_items else ""),
          file=sys.stderr)
    if args.licence_dir:
        node_modules = args.node_modules or args.lock.parent / "node_modules"
        index = collect_licences(components, node_modules, args.licence_dir)
        without = sorted(f"{i['component']} {i['version']}" for i in index if not i["files"])
        print(f"licence files copied for {len(index) - len(without)} of {len(index)} packages"
              + (f"; none found for: {', '.join(without)}" if without else ""), file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
