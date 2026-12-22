"""Build a DRAFT toolchain manifest from what is installed and pinned.

This is the engine of ``scripts/make-toolchain-manifest.py``. ``collect_facts`` reads the managed
runtime through the daemon's ``Runtime`` abstraction (the same probes the adapters use) plus the
repository's provisioning pins; ``build_draft`` turns the facts into a manifest. The draft never
invents a value: whatever could not be read is written as ``null``, and ``validate_manifest`` then
names every such field (a draft with a missing revision is not a valid manifest). The result is a
candidate that maintainers promote; it is not a release.

Reading is limited to the layout written by ``runtime/windows/provision-eda.sh`` (layout
generation 1): the LibreLane checkout the Nix wrappers run, ciel's PDK directories, apt.
"""

from __future__ import annotations

import asyncio
import json
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from nanomuckd import pdks as pdk_registry
from nanomuckd.toolchains.installed import (
    LAYOUT_GENERATION,
    LIBRELANE_CHECKOUT,
    RUNTIME_DOCTOR,
    capture,
    parse_os_release,
    parse_pdk_sources,
    read_checkout,
    read_runtime_text,
    runtime_is_file,
)
from nanomuckd.toolchains.manifest import (
    Problem,
    sha256_file,
    sha256_json,
    validate_manifest,
    verify_evidence,
)
from nanomuckd.toolchains.versions import normalize_version, same_revision, short

DEFAULT_TOOLS = ("verilator", "librelane", "yosys", "openroad", "klayout", "magic", "netgen")
FLAKE_TOOLS = ("librelane", "yosys", "openroad", "klayout", "magic", "netgen")
APT_PACKAGES = {"verilator": "verilator"}
NIX_PROFILE = "/nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh"
EVIDENCE_PATH = "docs/evidence/rtl-to-gds-counter.json"
_COMMIT = re.compile(r"^[0-9a-f]{40}$")


def _text(lines: list[str] | None) -> str:
    return "\n".join(lines or [])


def parse_apt_fields(lines: list[str]) -> dict[str, str]:
    """The first stanza of ``apt-cache show`` as a mapping."""
    fields: dict[str, str] = {}
    for line in lines:
        if not line.strip():
            if fields:
                break
            continue
        if line[0] in " \t":
            continue
        key, _, value = line.partition(":")
        fields.setdefault(key.strip(), value.strip())
    return fields


def parse_apt_origin(lines: list[str]) -> str | None:
    """The archive an installed package came from, in ``apt-cache policy`` output."""
    for line in lines:
        match = re.match(r"\s+\d+\s+(https?://\S+)\s+\S+\s+\S+\s+Packages", line)
        if match:
            return match.group(1).rstrip("/")
    return None


def parse_flake_lock(text: str | None) -> tuple[str | None, list[dict[str, Any]]]:
    """(canonical SHA-256, locked inputs) of a ``flake.lock``; (None, []) when unreadable."""
    try:
        data = json.loads(text or "")
        nodes = data["nodes"]
    except (ValueError, KeyError, TypeError):
        return None, []
    inputs = []
    for name in sorted(nodes):
        locked = nodes[name].get("locked") if isinstance(nodes[name], dict) else None
        if name == data.get("root") or not isinstance(locked, dict):
            continue
        inputs.append({"name": name, "revision": locked.get("rev"),
                       "narHash": locked.get("narHash")})
    return sha256_json(data), inputs


def parse_provision_pins(text: str) -> dict[str, str | None]:
    """The pins runtime/windows/provision-eda.sh declares."""
    def pin(name: str) -> str | None:
        match = re.search(rf'^{name}="([^"]+)"', text, re.M)
        return match.group(1) if match else None

    return {"librelaneRelease": pin("librelane_release"), "caceCommit": pin("cace_commit")}


def flake_url(remote: str | None, commit: str | None) -> str | None:
    """A flake reference pinned to the commit, from the checkout's own origin URL."""
    if not remote or not commit:
        return None
    match = re.match(r"^(?:https://|git@)github\.com[:/]([^/\s]+)/([^/\s]+?)(?:\.git)?/?$", remote)
    if match:
        return f"github:{match.group(1)}/{match.group(2)}/{commit}"
    if remote.startswith("https://"):
        return f"git+{remote}?rev={commit}"
    return None


async def _read_ciel_source(runtime: Any, cwd: Path) -> str | None:
    """The data source ciel installs PDKs from, read from ciel's own source in the closure."""
    script = (f"source {NIX_PROFILE} && export PATH=/nix/var/nix/profiles/default/bin:/usr/bin:"
              f"/bin && nix develop --accept-flake-config --quiet {LIBRELANE_CHECKOUT} "
              # -c imports from the working folder first: drop it before importing anything.
              "--command python3 -c 'import sys;sys.path.pop(0);"
              "import ciel;print(ciel.__file__)'")
    found = await capture(runtime, ["bash", "-c", script], cwd, timeout=120.0)
    if not found or found[0] != 0 or not found[1]:
        return None
    module = found[1][-1].strip()
    if not module.endswith("/__init__.py"):
        return None
    text = await runtime.read_text(module[: -len("__init__.py")] + "source.py", 400_000)
    match = re.search(r'static-web:(https://[^"\'\s]+)', text or "")
    return match.group(1) if match else None


async def collect_facts(runtime: Any, repo_root: Path, *, tool_ids: tuple[str, ...] = DEFAULT_TOOLS,
                        pdk_names: tuple[str, ...] = ("sky130A",),
                        cwd: Path | None = None) -> dict[str, Any]:
    """Everything the draft needs, read-only. Unreadable values are None."""
    where = cwd or repo_root
    status = runtime.status()
    available = status.status == "available"
    facts: dict[str, Any] = {
        "collectedAt": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
        # A runtime that did not answer proves nothing about the platform: it stays null.
        "runtime": {"available": available, "reason": status.detail,
                    "platform": ({"wsl": "wsl2", "linux": "linux"}.get(status.type)
                                 if available else None),
                    "base": None, "generation": None},
        "tools": {}, "checkout": {}, "apt": {}, "pdks": {}, "ciel": {"source": None},
        "provision": {"librelaneRelease": None, "caceCommit": None},
    }
    provision = repo_root / "runtime" / "windows" / "provision-eda.sh"
    try:
        facts["provision"] = parse_provision_pins(provision.read_text(encoding="utf-8"))
    except OSError:
        pass
    if not facts["runtime"]["available"]:
        return facts
    raw = await asyncio.gather(*(runtime.tool_version(tool) for tool in tool_ids),
                               return_exceptions=True)
    for tool, answer in zip(tool_ids, raw, strict=True):
        facts["tools"][tool] = {"raw": answer if isinstance(answer, str) else None}
    facts["runtime"]["base"] = parse_os_release(
        await read_runtime_text(runtime, "/etc/os-release", 4096))
    layout = await runtime_is_file(runtime, RUNTIME_DOCTOR) and await runtime_is_file(
        runtime, f"{LIBRELANE_CHECKOUT}/flake.lock")
    facts["runtime"]["generation"] = LAYOUT_GENERATION if layout else None
    if layout:
        commit, dirty = await read_checkout(runtime, where)
        safe = ["git", "-c", f"safe.directory={LIBRELANE_CHECKOUT}", "-C", LIBRELANE_CHECKOUT]
        remote = await capture(runtime, [*safe, "remote", "get-url", "origin"], where)
        tag = await capture(runtime, [*safe, "describe", "--tags", "--exact-match", "HEAD"], where)
        lock_text = await runtime.read_text(f"{LIBRELANE_CHECKOUT}/flake.lock", 200_000)
        lock_sha, inputs = parse_flake_lock(lock_text)
        hashes = await runtime.read_text(f"{LIBRELANE_CHECKOUT}/librelane/pdk_hashes.yaml", 20_000)
        facts["checkout"] = {
            "commit": commit, "dirty": dirty,
            "remote": remote[1][0].strip() if remote and remote[0] == 0 and remote[1] else None,
            "tag": tag[1][0].strip() if tag and tag[0] == 0 and tag[1] else None,
            "lockSha256": lock_sha, "inputs": inputs,
            "pdkHashes": dict(re.findall(r"^([A-Za-z0-9_-]+):\s*([0-9a-f]{40})\s*$", hashes or "",
                                         re.M)),
        }
        facts["ciel"]["source"] = await _read_ciel_source(runtime, where)
    for tool, package in APT_PACKAGES.items():
        if tool not in tool_ids:
            continue
        installed = await capture(runtime, ["dpkg-query", "-W", "-f", "${Version}\\n", package],
                                  where)
        version = installed[1][0].strip() if installed and installed[0] == 0 and installed[1] \
            else None
        entry: dict[str, Any] = {"package": package, "version": version, "filename": None,
                                 "sha256": None, "size": None, "origin": None}
        if version:
            shown = await capture(runtime, ["apt-cache", "show", f"{package}={version}"], where)
            fields = parse_apt_fields(shown[1]) if shown and shown[0] == 0 else {}
            if fields.get("Version") == version:
                entry.update({"filename": fields.get("Filename"), "sha256": fields.get("SHA256"),
                              "size": fields.get("Size")})
            policy = await capture(runtime, ["apt-cache", "policy", package], where)
            entry["origin"] = parse_apt_origin(policy[1]) if policy and policy[0] == 0 else None
        facts["apt"][tool] = entry
    root = runtime.default_pdk_root().rstrip("/\\")
    for name in pdk_names:
        sources = await runtime.read_text(f"{root}/{name}/SOURCES", 4096)
        facts["pdks"][name] = {"commits": parse_pdk_sources(sources)
                               if sources is not None else None}
    return facts


# ---------------------------------------------------------------------------------------
# The draft
# ---------------------------------------------------------------------------------------


def evidence_entry(root: Path, relative: str) -> tuple[dict[str, Any], dict[str, Any] | None,
                                                      list[str]]:
    """(manifest evidence entry, the evidence document, warnings) for a verification output."""
    path = root / relative
    warnings: list[str] = []
    document: dict[str, Any] | None = None
    try:
        loaded = json.loads(path.read_text(encoding="utf-8"))
        document = loaded if isinstance(loaded, dict) else None
    except (OSError, ValueError):
        warnings.append(f"{relative} could not be read as JSON")
    description = f"{relative}: verification output"
    if document is not None:
        checks = [item for item in document.get("checks", []) if isinstance(item, dict)]
        passed = sum(1 for item in checks if item.get("passed") is True)
        description = (f"scripts/verify_rtl_to_gds.py, example {document.get('example')}, "
                       f"{document.get('date')}, daemon {document.get('daemon')}: "
                       f"{passed} of {len(checks)} checks passed (simulation, LibreLane build, "
                       "accepted GDS, restart, 1 ns failure and recovery). Source evidence on one "
                       "developer machine.")
        if checks and passed != len(checks):
            warnings.append(f"{relative} records failed checks ({len(checks) - passed}); a bundle "
                            "cannot link a run that did not pass")
    entry = {"id": Path(relative).stem.lower().replace("_", "-"), "kind": "verification-run",
             "class": "S", "description": description, "path": relative, "url": None,
             "sha256": sha256_file(path, "lf-normalized"), "hashing": "lf-normalized"}
    return entry, document, warnings


def consistency_problems(manifest: dict[str, Any],
                         document: dict[str, Any] | None) -> list[Problem]:
    """The manifest must equal what the verification run recorded (TC-1): same tool versions, the
    same PDK commit. Compared after the same normalisation the daemon applies at run time."""
    if document is None:
        return []
    recorded = (document.get("passing") or {}).get("tools") or {}
    problems: list[Problem] = []
    for index, tool in enumerate(manifest.get("tools", [])):
        raw = recorded.get(tool.get("id"))
        if raw is None:
            problems.append(Problem(f"/tools/{index}", f"the verification run recorded no "
                                    f"{tool.get('id')}", "evidence-mismatch"))
            continue
        observed = normalize_version(tool["id"], raw)
        if observed is None or observed.version != tool.get("version"):
            problems.append(Problem(
                f"/tools/{index}/version", f"manifest says {tool.get('version')} but the "
                f"verification run recorded {observed.version if observed else raw}",
                "evidence-mismatch"))
        elif observed.reported_revision and not same_revision(
                observed.reported_revision, tool.get("reportedRevision")):
            problems.append(Problem(
                f"/tools/{index}/reportedRevision", "differs from the revision the verification "
                "run recorded", "evidence-mismatch"))
    for index, pdk in enumerate(manifest.get("pdks", [])):
        raw = str(recorded.get("pdk") or "")
        if pdk.get("revision") and short(pdk["revision"], 12) not in raw:
            problems.append(Problem(f"/pdks/{index}/revision", f"the verification run recorded "
                                    f"'{raw}', not open_pdks {short(pdk['revision'])}",
                                    "evidence-mismatch"))
    return problems


def _flake_source(facts: dict[str, Any], inputs: bool) -> dict[str, Any]:
    """The pin of the closure every flake-provided tool comes from: the LibreLane commit, whose
    flake.lock pins the rest. The locked inputs are listed once, on the flake's own entry."""
    checkout = facts.get("checkout") or {}
    commit = checkout.get("commit") if _COMMIT.match(str(checkout.get("commit"))) \
        and checkout.get("dirty") is False else None
    source = {"kind": "nix-flake", "url": flake_url(checkout.get("remote"), commit),
              "ref": checkout.get("tag"), "revision": commit, "digest": None,
              "lockSha256": checkout.get("lockSha256")}
    if inputs:
        source["inputs"] = list(checkout.get("inputs") or [])
    return source


def _apt_source(entry: dict[str, Any]) -> dict[str, Any]:
    filename, origin = entry.get("filename"), entry.get("origin")
    return {"kind": "apt", "url": f"{origin}/{filename}" if origin and filename else None,
            "ref": entry.get("version"), "revision": None, "digest": entry.get("sha256")}


def tool_entry(tool_id: str, facts: dict[str, Any], evidence: list[str]) -> dict[str, Any]:
    observed = normalize_version(tool_id, (facts["tools"].get(tool_id) or {}).get("raw"))
    reported = observed.reported_revision if observed else None
    notes = None
    if tool_id in APT_PACKAGES:
        source: dict[str, Any] | None = _apt_source(facts["apt"].get(tool_id) or {})
    elif tool_id in FLAKE_TOOLS:
        source = _flake_source(facts, inputs=tool_id == "librelane")
        if tool_id == "librelane":
            checkout = facts.get("checkout") or {}
            commit = checkout.get("commit")
            reported = commit if _COMMIT.match(str(commit)) and checkout.get("dirty") is False \
                else None
            if checkout.get("dirty") is True:
                notes = "The LibreLane checkout has local modifications, so no revision is pinned."
    else:
        source = None
    return {"id": tool_id, "version": observed.version if observed else None,
            "external": False, "reportedRevision": reported, "source": source,
            "evidence": evidence, "notes": notes}


def pdk_entry(name: str, facts: dict[str, Any], evidence: list[str]) -> dict[str, Any]:
    commits = (facts["pdks"].get(name) or {}).get("commits") or []
    revision = commits[0] if len(commits) == 1 else None
    node = pdk_registry.node(name)
    return {"name": name, "version": f"open_pdks {revision[:12]}" if revision else None,
            "revision": revision,
            "source": {"kind": "ciel", "url": (facts.get("ciel") or {}).get("source"),
                       "ref": node.family if node else None, "revision": revision, "digest": None},
            "evidence": evidence, "notes": None}


def compatibility_notes(facts: dict[str, Any], manifest: dict[str, Any],
                        evidence: dict[str, Any] | None) -> list[str]:
    notes = []
    if evidence is not None:
        notes.append("Evidence class S only: " + evidence["description"] + " It is not a "
                     "clean-machine or independent-tester result.")
    checkout = facts.get("checkout") or {}
    release = (facts.get("provision") or {}).get("librelaneRelease")
    if release and checkout.get("commit"):
        notes.append(f"runtime/windows/provision-eda.sh pins LibreLane by the tag {release}, which "
                     f"is mutable; this manifest pins the commit {checkout['commit']} the tag "
                     "resolves to on the machine it was made from.")
    if "verilator" in {tool["id"] for tool in manifest["tools"]}:
        notes.append("Verilator is installed from the Ubuntu archive at whatever version apt "
                     "chose; provision-eda.sh does not pin it (audit item INS-6). The manifest "
                     "records the installed version and the archive's SHA-256 of that package.")
    covered = ", ".join(pdk["name"] for pdk in manifest["pdks"]) or "no PDK"
    notes.append(f"Only {covered} is covered. The pins of other nodes in "
                 "daemon/nanomuckd/pdks.py have no bundle-level evidence.")
    notes.append("Defined for the managed WSL2 runtime; native Linux provisioning does not exist "
                 "yet (checklist item LIN-3). xschem, ngspice and CACE are provisioned by the "
                 "same script but are not part of this bundle.")
    return notes


def build_draft(facts: dict[str, Any], repo_root: Path, *, bundle_id: str, channel: str = "lts",
                evidence_path: str = EVIDENCE_PATH, tool_ids: tuple[str, ...] = DEFAULT_TOOLS,
                pdk_names: tuple[str, ...] = ("sky130A",), title: str | None = None,
                created_at: str | None = None,
                supersedes: str | None = None) -> tuple[dict[str, Any], list[Problem], list[str]]:
    """(manifest, problems, warnings). ``problems`` is empty exactly when the manifest is valid and
    matches its evidence; the manifest's status is ``candidate`` then and ``draft`` otherwise."""
    entry, document, warnings = evidence_entry(repo_root, evidence_path)
    links = [entry["id"]] if entry["sha256"] else []
    runtime = facts["runtime"]
    platform = runtime.get("platform")
    manifest: dict[str, Any] = {
        "$schema": "../../schemas/toolchain-manifest.schema.json",
        "schemaVersion": 1, "id": bundle_id, "channel": channel, "status": "draft",
        "title": title or "", "createdAt": created_at or facts["collectedAt"],
        "platforms": ["windows-x64"] if platform == "wsl2" else
        ["linux-x64"] if platform == "linux" else [],
        "runtime": {"platform": platform, "base": runtime.get("base"),
                    "generation": runtime.get("generation")},
        "tools": [tool_entry(tool, facts, links) for tool in tool_ids],
        "pdks": [pdk_entry(name, facts, links) for name in pdk_names],
        "evidence": [entry], "compatibility": [], "supersedes": supersedes,
    }
    librelane = next((tool for tool in manifest["tools"] if tool["id"] == "librelane"), None)
    if not title:
        pdk_text = ", ".join(pdk_names)
        manifest["title"] = (f"{bundle_id}: LibreLane "
                             f"{librelane['version'] if librelane else 'unknown'} on {pdk_text}")
    manifest["compatibility"] = compatibility_notes(facts, manifest, entry)
    problems = validate_manifest(manifest) + consistency_problems(manifest, document)
    problems += verify_evidence(manifest, repo_root)
    release = (facts.get("provision") or {}).get("librelaneRelease")
    tag = (facts.get("checkout") or {}).get("tag")
    if release and tag and release != tag:
        problems.append(Problem("/tools/librelane", f"provision-eda.sh pins LibreLane {release} "
                                f"but the installed checkout is at {tag}", "provision-mismatch"))
    family_pin = (facts.get("checkout") or {}).get("pdkHashes") or {}
    for index, pdk in enumerate(manifest["pdks"]):
        node = pdk_registry.node(pdk["name"])
        pinned = family_pin.get(node.family) if node else None
        if pinned and pdk["revision"] and pinned != pdk["revision"]:
            problems.append(Problem(f"/pdks/{index}/revision", f"the installed PDK is open_pdks "
                                    f"{short(pdk['revision'])} but this LibreLane pins "
                                    f"{short(pinned)}", "pdk-pin-mismatch"))
        if (node and node.librelane_pin and pdk["revision"]
                and node.librelane_pin != pdk["revision"]):
            problems.append(Problem(f"/pdks/{index}/revision", f"the installed PDK is open_pdks "
                                    f"{short(pdk['revision'])} but daemon/nanomuckd/pdks.py "
                                    f"pins {short(node.librelane_pin)}", "pdk-pin-mismatch"))
    manifest["status"] = "draft" if problems else "candidate"
    return manifest, problems, warnings


def manifest_text(manifest: dict[str, Any]) -> str:
    """The file text of a manifest: two-space indent, LF, one final newline."""
    return json.dumps(manifest, indent=2, ensure_ascii=True) + "\n"
