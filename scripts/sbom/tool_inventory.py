#!/usr/bin/env python3
"""CycloneDX 1.5 inventory of the EDA tools and PDKs the installer provisions but does not ship.

NanoMuck's installer contains the shell and the daemon. The tools that do the work (LibreLane,
Yosys, OpenROAD, KLayout, Magic, Netgen, Verilator, ...) and the PDKs are downloaded and built
from upstream by the provisioning scripts inside the user's runtime. They are not part of any
bundle and not redistributed, so they are listed here, in a document of their own, with the
property ``nanomuck:distribution = provisioned, not redistributed`` and the scope
``excluded``. The licence gate treats them differently from the bundle: they are exempt from the
bundle comparison, and an unknown licence or a missing decision is a warning, not a failure.

Inputs
------
``THIRD_PARTY/provisioned-components.json``
    What is provisioned, with the licence of each and how that licence was established.
``runtime/toolchains/*.json``
    The toolchain manifests (checklist item TC-1). They give the exact version, revision and
    digest of each tool and PDK that a tested bundle pins. Optional: when there is no such
    directory or file, components keep the version their provisioning script pins, or none.
    A tool in a manifest that the data file does not know is listed with licence NOASSERTION.

Only the named tools and PDKs are inventoried. The closure of the Nix flake and of the apt
installs is not, and the document says so.

Exit codes: 0 written, 2 the inputs do not allow a truthful inventory.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any

from sbomlib import (
    COMPONENT_TYPES,
    Inventory,
    Member,
    Policy,
    build_bom,
    copyleft_families,
    dumps,
    prop,
    read_pyproject,
    validate_bom,
    write_text,
)

REPO = Path(__file__).resolve().parents[2]
DEFAULT_DATA = REPO / "THIRD_PARTY" / "provisioned-components.json"
DEFAULT_MANIFESTS = REPO / "runtime" / "toolchains"
DEFAULT_POLICY = REPO / "THIRD_PARTY" / "policy.json"
DEFAULT_PYPROJECT = REPO / "pyproject.toml"
DISTRIBUTION = "provisioned, not redistributed"
KINDS = ("tool", "pdk", "library", "group")
LICENCE_STATUSES = ("verified-from-file", "stated", "unknown")
TIMESTAMP = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$")
SHA256 = re.compile(r"^[0-9a-f]{64}$")
SCOPE_NOTE = (
    "Only the tools and PDKs named in THIRD_PARTY/provisioned-components.json or in a toolchain "
    "manifest; the closure of the Nix flake and of the apt installs is not inventoried."
)


def load_data(path: Path) -> list[dict[str, Any]]:
    """The component list of the data file; ValueError listing every problem when it is unusable."""
    data = json.loads(path.read_text(encoding="utf-8"))
    problems: list[str] = []
    if not isinstance(data, dict) or data.get("schemaVersion") != 1:
        raise ValueError("schemaVersion must be 1")
    components = data.get("components")
    if not isinstance(components, list) or not components:
        raise ValueError("components must be a non-empty list")
    seen: set[str] = set()
    for index, entry in enumerate(components):
        where = f"components[{index}]"
        if not isinstance(entry, dict):
            problems.append(f"{where}: must be an object")
            continue
        identifier = str(entry.get("id", "")).strip()
        where = f"components[{index}] ({identifier or '?'})"
        if not identifier:
            problems.append(f"{where}: id is required")
        elif identifier in seen:
            problems.append(f"{where}: duplicate id")
        seen.add(identifier)
        if not str(entry.get("name", "")).strip():
            problems.append(f"{where}: name is required")
        if entry.get("kind") not in KINDS:
            problems.append(f"{where}: kind must be one of {', '.join(KINDS)}")
        if entry.get("type") not in COMPONENT_TYPES:
            problems.append(f"{where}: type is not a CycloneDX component type")
        if entry.get("licenceStatus") not in LICENCE_STATUSES:
            problems.append(f"{where}: licenceStatus must be one of {', '.join(LICENCE_STATUSES)}")
        if not str(entry.get("evidence", "")).strip():
            problems.append(f"{where}: evidence is required (what was read, and where)")
        if entry.get("licenceStatus") != "unknown" and not entry.get("licence"):
            problems.append(f"{where}: a licence is required unless licenceStatus is unknown")
    if problems:
        raise ValueError("; ".join(problems))
    return [dict(c) for c in components]


def manifest_files(sources: list[Path]) -> list[Path]:
    """The ``*.json`` files of the given directories, and the given files, in a stable order."""
    files: list[Path] = []
    for source in sources:
        if source.is_dir():
            files += sorted(source.glob("*.json"), key=lambda p: p.name.lower())
        elif source.is_file():
            files.append(source)
    return files


def load_manifests(sources: list[Path]) -> tuple[list[dict[str, Any]], list[str]]:
    """Toolchain manifests that can be read, and one note for everything that could not.

    A missing directory or file, an unreadable file and a file that is not a manifest are not
    errors: the manifests are written by another process and may not exist yet.
    """
    manifests: list[dict[str, Any]] = []
    notes: list[str] = []
    for path in manifest_files(sources):
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            notes.append(f"{path.name}: skipped, not readable as JSON ({error})")
            continue
        if not isinstance(data, dict) or not (
            isinstance(data.get("tools"), list) or isinstance(data.get("pdks"), list)
        ):
            notes.append(f"{path.name}: skipped, it has neither tools nor pdks")
            continue
        manifests.append({"file": path.name, "data": data})
    if not manifests and not notes:
        notes.append("no toolchain manifest found: versions come from provisioning pins only")
    return manifests, notes


def manifest_pins(manifests: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    """``tool id or PDK name`` -> one record per distinct version the manifests pin.

    A tool marked ``external`` is provided by the user, not provisioned: it is left out.
    """
    found: dict[str, dict[str, dict[str, Any]]] = {}
    for manifest in manifests:
        data = manifest["data"]
        label = str(data.get("id") or manifest["file"])
        entries = [("tool", t) for t in data.get("tools", []) if isinstance(t, dict)]
        entries += [("pdk", p) for p in data.get("pdks", []) if isinstance(p, dict)]
        for kind, item in entries:
            identifier = str((item.get("id") if kind == "tool" else item.get("name")) or "")
            if not identifier or item.get("external") is True:
                continue
            version = item.get("version")
            source = item.get("source") if isinstance(item.get("source"), dict) else {}
            revision = (
                item.get("revision") if kind == "pdk" else item.get("reportedRevision")
            ) or source.get("revision")
            record = found.setdefault(identifier, {}).setdefault(
                str(version or ""),
                {"version": version or None, "revision": revision or None, "source": source,
                 "manifests": [], "status": []},
            )
            if label not in record["manifests"]:
                record["manifests"].append(label)
                record["status"].append(f"{label}={data.get('status', 'unknown')}")
    return {
        identifier: [versions[key] for key in sorted(versions)]
        for identifier, versions in found.items()
    }


Props = list[tuple[str, str]]


def _properties(entry: dict[str, Any], pin: dict[str, Any] | None, origin: str) -> Props:
    props: Props = [
        ("kind", str(entry.get("kind", "tool"))),
        ("version-source", origin),
    ]
    if entry.get("provisionedBy"):
        props.append(("provisioned-by", str(entry["provisionedBy"])))
    if entry.get("optional"):
        props.append(("optional", "true"))
    if entry.get("pinSource") and origin == "provision-script":
        props.append(("pin-source", str(entry["pinSource"])))
    for name, value in sorted((entry.get("properties") or {}).items()):
        props.append((str(name), str(value)))
    if pin is not None:
        props.append(("manifest", ",".join(pin["manifests"])))
        props.append(("manifest-status", ",".join(pin["status"])))
        source = pin["source"]
        for key, label in (("kind", "source-kind"), ("url", "source-url"), ("ref", "source-ref"),
                           ("revision", "source-revision")):
            if source.get(key):
                props.append((label, str(source[key])))
        if pin.get("revision"):
            props.append(("reported-revision", str(pin["revision"])))
        if source.get("lockSha256"):
            props.append(("source-lock-sha256", str(source["lockSha256"])))
        digest = source.get("digest")
        if digest and not SHA256.match(str(digest)):
            props.append(("source-digest", str(digest)))
    return props


def _member(entry: dict[str, Any], pin: dict[str, Any] | None, origin: str) -> Member:
    version = None
    if pin is not None:
        version = pin["version"]
    elif origin == "provision-script":
        version = entry.get("pin")
    checksum = None
    digest = pin["source"].get("digest") if pin is not None else None
    if digest and SHA256.match(str(digest)):
        checksum = str(digest)
    elif entry.get("checksumSha256") and SHA256.match(str(entry["checksumSha256"])):
        checksum = str(entry["checksumSha256"])
    rule = {
        "id": entry["id"], "name": entry["name"], "type": entry.get("type", "application"),
        "licence": entry.get("licence") or "", "declared": entry.get("declared") or "",
        "licenceStatus": entry.get("licenceStatus", "unknown"),
        "evidence": entry.get("evidence", ""),
    }
    return Member(
        f"provisioned:{entry['id']}@{version or ''}", "provisioned", str(entry["name"]),
        str(version) if version else None, rule=rule, evidence=origin,
        distribution=DISTRIBUTION, scope="excluded", checksum=checksum,
        properties=_properties(entry, pin, origin),
        urls={str(k): str(v) for k, v in (entry.get("urls") or {}).items()},
    )


def build_inventory(
    components: list[dict[str, Any]], manifests: list[dict[str, Any]]
) -> tuple[Inventory, list[str]]:
    """Members for every data entry (one per pinned version) and every manifest-only tool."""
    pins = manifest_pins(manifests)
    inventory = Inventory(source="provisioned-inventory")
    notes: list[str] = []
    known: set[str] = set()
    for entry in sorted(components, key=lambda c: str(c["id"]).lower()):
        manifest_id = str(entry.get("manifestId") or "")
        known.add(manifest_id or str(entry["id"]))
        matches = pins.get(manifest_id, []) if manifest_id else []
        if matches:
            for pin in matches:
                inventory.add(_member(entry, pin, "toolchain-manifest"))
        elif entry.get("pin"):
            inventory.add(_member(entry, None, "provision-script"))
        else:
            inventory.add(_member(entry, None, "none"))
    for identifier in sorted(set(pins) - known, key=str.lower):
        notes.append(f"{identifier} is pinned by a toolchain manifest but has no entry in the data "
                     f"file: listed with licence NOASSERTION")
        entry = {
            "id": identifier, "name": identifier, "kind": "tool", "type": "application",
            "licence": None, "licenceStatus": "unknown",
            "evidence": "Named by a toolchain manifest; THIRD_PARTY/provisioned-components.json "
                        "has no entry for it, so its licence was not established.",
        }
        for pin in pins[identifier]:
            inventory.add(_member(entry, pin, "toolchain-manifest"))
    return inventory, notes


def summary_lines(bom: dict[str, Any]) -> list[str]:
    def expression(comp: dict[str, Any]) -> str:
        entry = comp["licenses"][0]
        if "expression" in entry:
            return str(entry["expression"])
        return str(entry["license"].get("id") or entry["license"].get("name"))

    top = bom["components"]
    versioned = sum(1 for c in top if c.get("version"))
    unknown = sorted(c["name"] for c in top if expression(c) == "NOASSERTION")
    copyleft = sorted(
        f"{c['name']} ({expression(c)})"
        for c in top
        if copyleft_families(
            expression(c),
            hint=next(
                (p["value"] for p in c.get("properties", [])
                 if p["name"] == "nanomuck:licence-declared"),
                None,
            ),
        )
    )
    return [
        f"components: {len(top)} ({versioned} with a version)",
        f"licence not established (NOASSERTION): {len(unknown)}"
        + (f" -> {', '.join(unknown)}" if unknown else ""),
        f"copyleft: {len(copyleft)}" + (f" -> {'; '.join(copyleft)}" if copyleft else ""),
    ]


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    p.add_argument("--data", type=Path, default=DEFAULT_DATA)
    p.add_argument("--manifest", type=Path, action="append", default=None,
                   help="toolchain manifest file or directory (repeatable; default: "
                        "runtime/toolchains)")
    p.add_argument("--pyproject", type=Path, default=DEFAULT_PYPROJECT)
    p.add_argument("--policy", type=Path, default=DEFAULT_POLICY)
    p.add_argument("--timestamp", help="ISO 8601 time to record; the output has none otherwise")
    p.add_argument("--output", type=Path, help="write here instead of standard output")
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.timestamp and not TIMESTAMP.match(args.timestamp):
        print("error: --timestamp must be an ISO 8601 date-time such as 2026-11-23T12:00:00Z",
              file=sys.stderr)
        return 2
    try:
        components = load_data(args.data)
    except (OSError, ValueError) as error:
        print(f"error: cannot use {args.data}: {error}", file=sys.stderr)
        return 2
    policy = Policy.load(args.policy)
    errors = policy.validate()
    if errors:
        print("error: invalid policy file:\n  " + "\n  ".join(errors), file=sys.stderr)
        return 2
    manifests, notes = load_manifests(args.manifest or [DEFAULT_MANIFESTS])
    inventory, extra_notes = build_inventory(components, manifests)
    inventory.app = read_pyproject(args.pyproject)[0]
    for note in notes + extra_notes:
        print(f"note: {note}", file=sys.stderr)
    manifest_ids = [str(m["data"].get("id") or m["file"]) for m in manifests]
    bom = build_bom(
        inventory, policy, tool="tool_inventory.py", timestamp=args.timestamp,
        extra_properties=[prop("distribution", DISTRIBUTION), prop("scope-note", SCOPE_NOTE),
                          prop("manifests", ",".join(manifest_ids) or "none")],
        distribution=DISTRIBUTION,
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
    for line in summary_lines(bom):
        print(line, file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
