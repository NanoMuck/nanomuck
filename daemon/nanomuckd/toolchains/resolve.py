"""Resolve the toolchain a run will use (TC-2): the project's lock against what is installed.

States of a project's pin:

* ``unpinned``: no lock beside the project. It runs, recorded as "unpinned: default bundle X"
  (X is the known bundle the installed toolchain matches exactly, if there is one).
* ``pinned-matches``: the installed toolchain satisfies the lock. It runs.
* ``pinned-mismatch``: tools are installed but differ from the lock (or the pin does not cover
  something the run needs). The run is refused.
* ``pinned-unavailable``: a pinned tool or PDK is not installed, or there is no usable runtime.
  The run is refused.
* ``invalid``: the lock cannot be read or understood. The run is refused.

A refused run says which versions differ or are missing and offers the options: install the pinned
bundle (not possible in this release: staged install is TC-4), explicitly move the project to the
installed bundle (``POST /api/v1/projects/lock``), or run once as a custom combination. A custom
run starts, and is recorded as ``custom`` and unverified in its ``environment.json``.

Resolving never writes a lock. ``resolve_environment`` is a function of the project, what is
installed and the known manifests; ``EnvironmentResolver`` adds the probing, the short cache and the
files. Only an explicit ``EnvironmentResolver.pin`` (the pin route) and ``pin_new_project`` (a
project that has just been created) write ``nanomuck.lock.json``, and nothing else of the
project.
"""

from __future__ import annotations

import asyncio
import json
import time
from collections.abc import Callable
from contextlib import ExitStack
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from nanomuckd import __version__
from nanomuckd import pdks as pdks_registry
from nanomuckd.flows import FlowFailed
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectService
from nanomuckd.toolchains.installed import (
    InstalledTool,
    InstalledToolchain,
    detect_installed,
)
from nanomuckd.toolchains.lock import (
    LockError,
    LockRead,
    UnknownBundle,
    build_lock,
    descriptor_sha256,
    lock_path,
    read_lock,
    utc_text,
    write_lock,
)
from nanomuckd.toolchains.manifest import Manifest, ManifestSet, ManifestSource, sha256_lf
from nanomuckd.toolchains.record import ENVIRONMENT_FILE
from nanomuckd.toolchains.versions import same_revision, short

ENVIRONMENT_SCHEMA = 1
RUNNABLE = {"pinned-matches", "unpinned", "custom"}
REFUSED = {"pinned-mismatch", "pinned-unavailable", "invalid"}
FLOW_TOOLS: dict[str, tuple[str, ...]] = {
    "librelane": ("librelane", "yosys", "openroad", "klayout", "magic", "netgen"),
    "orfs": ("yosys", "openroad", "klayout"),
}
SIMULATION_TOOLS = ("verilator",)
LABELS = {
    "librelane": "LibreLane", "openroad": "OpenROAD", "yosys": "Yosys", "klayout": "KLayout",
    "magic": "Magic", "netgen": "Netgen", "verilator": "Verilator", "ngspice": "ngspice",
    "xschem": "Xschem", "cace": "CACE", "iverilog": "Icarus Verilog", "gtkwave": "GTKWave",
}


def label(tool_id: str) -> str:
    return LABELS.get(tool_id, tool_id)


def show(version: str | None) -> str:
    """A version for a sentence: a bare commit (OpenROAD prints one) is shortened."""
    if not version:
        return "unknown"
    return version[:12] if len(version) == 40 and all(c in "0123456789abcdef" for c in version) \
        else version


# ---------------------------------------------------------------------------------------
# What a run needs
# ---------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Scope:
    """The tools and the PDK one kind of run depends on."""

    tools: tuple[str, ...]
    pdk: str | None
    run_kind: str
    flow: str

    def as_dict(self) -> dict[str, Any]:
        return {"tools": list(self.tools), "pdk": self.pdk, "runKind": self.run_kind,
                "flow": self.flow}


def own_toolchain(pdk: str | None, flow: str) -> dict[str, Any] | None:
    """The toolchain a process node brings itself (pdks.Toolchain): pinned by NanoMuck,
    outside every bundle."""
    profile = pdks_registry.node(pdk) if pdk and flow == "librelane" else None
    if profile is None or profile.toolchain is None:
        return None
    return {"librelane": profile.toolchain.librelane, "commit": profile.toolchain.commit,
            "pdk": profile.id, "pdkRevision": profile.librelane_pin}


def scope_of(descriptor: dict[str, Any], run_kind: str = "asic_flow",
             simulate: bool = False) -> Scope:
    asic = descriptor.get("asic") or {}
    flow = asic.get("flow") or "librelane"
    tools = FLOW_TOOLS.get(flow, FLOW_TOOLS["librelane"])
    own = own_toolchain(asic.get("pdk"), flow)
    if own is not None:
        tools = ()  # the runtime's tools do not build it
    if run_kind == "pipeline" and simulate:
        tools = (*tools, *SIMULATION_TOOLS)
    return Scope(tools, asic.get("pdk"), run_kind, flow)


# ---------------------------------------------------------------------------------------
# Comparing pins with what is installed
# ---------------------------------------------------------------------------------------


def _pin_view(pinned: dict[str, Any]) -> dict[str, Any]:
    return {key: pinned.get(key) for key in ("version", "revision", "reportedRevision")}


def compare_tool(tool_id: str, pinned: dict[str, Any] | None,
                 installed: InstalledTool | None) -> dict[str, Any]:
    name = label(tool_id)
    base = {"kind": "tool", "id": tool_id, "checked": None,
            "installed": installed.as_dict() if installed and installed.version else None}
    if pinned is None:
        return {**base, "result": "not-pinned", "pinned": None,
                "message": f"{name} is used by this flow but the pinned bundle does not pin it."}
    view = _pin_view(pinned)
    if installed is None or not installed.version:
        return {**base, "result": "missing", "pinned": view,
                "message": f"{name} {show(pinned['version'])} is pinned but {name} is not "
                           "installed or did not answer."}
    reasons = []
    if installed.version != pinned["version"]:
        reasons.append(f"pinned {show(pinned['version'])}, installed {show(installed.version)}")
    checked = "version"
    wanted = pinned.get("reportedRevision")
    if wanted:
        if not installed.reported_revision:
            reasons.append(f"the pin requires revision {short(wanted)} but the installed {name} "
                           "reports none")
        elif not same_revision(wanted, installed.reported_revision):
            if installed.version != pinned["version"] and pinned["version"] == wanted:
                pass  # the version is the revision: said once above
            else:
                reasons.append(f"pinned revision {short(wanted)}, installed revision "
                               f"{short(installed.reported_revision)}")
        else:
            checked = "version+revision"
    if installed.dirty is True:
        reasons.append("its checkout has local modifications")
    if reasons:
        return {**base, "result": "differs", "pinned": view,
                "message": f"{name}: " + "; ".join(reasons) + "."}
    detail = " (version and revision checked)" if checked == "version+revision" \
        else " (version only: the tool reports no revision to check)"
    return {**base, "result": "match", "pinned": view, "checked": checked,
            "message": f"{name} {show(installed.version)}{detail}"}


def compare_pdk(name: str, pinned: dict[str, Any] | None,
                commits: list[str] | None) -> dict[str, Any]:
    base = {"kind": "pdk", "id": name, "checked": None,
            "installed": {"commits": list(commits)} if commits is not None else None}
    if pinned is None:
        return {**base, "result": "not-pinned", "pinned": None,
                "message": f"This project builds for the PDK {name} but the pinned bundle does "
                           "not pin that PDK."}
    view = {key: pinned.get(key) for key in ("name", "version", "revision")}
    if not commits:
        why = "is not installed" if commits is None else "has no open_pdks commit in its SOURCES"
        return {**base, "result": "missing", "pinned": view,
                "message": f"PDK {name} ({pinned['version']}) is pinned but it {why}."}
    if pinned["revision"] in commits:
        return {**base, "result": "match", "pinned": view, "checked": "revision",
                "message": f"PDK {name} open_pdks {short(pinned['revision'])} (revision checked)"}
    return {**base, "result": "differs", "pinned": view,
            "message": f"PDK {name}: pinned open_pdks {short(pinned['revision'])}, installed "
                       + ", ".join(short(item) for item in commits) + "."}


def compare_runtime(pinned: dict[str, Any], installed: InstalledToolchain) -> list[dict[str, Any]]:
    results = []
    for key, name in (("platform", "runtime platform"), ("base", "base system"),
                      ("generation", "runtime layout generation")):
        if key not in pinned:
            continue
        wanted, found = pinned[key], getattr(installed, key)
        entry = {"kind": "runtime", "id": key, "checked": None,
                 "pinned": {"value": wanted}, "installed": {"value": found}}
        if found is None:
            results.append({**entry, "result": "unknown",
                            "message": f"The {name} could not be read, so the pinned {wanted} "
                                       "is not checked."})
        elif found == wanted:
            results.append({**entry, "result": "match", "checked": "value",
                            "message": f"{name} {found}"})
        else:
            results.append({**entry, "result": "differs",
                            "message": f"The {name}: pinned {wanted}, installed {found}."})
    return results


def compare_pins(tools: dict[str, dict[str, Any]], pdks: dict[str, dict[str, Any]],
                 runtime: dict[str, Any], installed: InstalledToolchain, *,
                 tool_ids: tuple[str, ...], pdk_names: tuple[str, ...]) -> list[dict[str, Any]]:
    """Every comparison of the pins with the installed toolchain, in a stable order."""
    result = [compare_tool(tool_id, tools.get(tool_id), installed.tools.get(tool_id))
              for tool_id in tool_ids]
    result += [compare_pdk(name, pdks.get(name), installed.pdks.get(name)) for name in pdk_names]
    result += compare_runtime(runtime, installed)
    return result


def decide(comparison: list[dict[str, Any]], installed: InstalledToolchain) -> str:
    if not installed.available or any(item["result"] == "missing" for item in comparison):
        return "pinned-unavailable"
    if any(item["result"] in {"differs", "not-pinned"} for item in comparison):
        return "pinned-mismatch"
    return "pinned-matches"


def match_manifest(manifest: Manifest, installed: InstalledToolchain) -> dict[str, Any]:
    """How exactly the installed toolchain is this bundle (every verified tool, every PDK, the
    runtime). ``exact`` only when every one of them is known and equal."""
    pdks = {pdk["name"]: pdk for pdk in manifest.data["pdks"]}
    tools = manifest.pinned_tools()
    runtime = {"platform": manifest.runtime["platform"], "base": manifest.runtime["base"],
               "generation": manifest.runtime["generation"]}
    comparison = compare_pins(tools, pdks, runtime, installed, tool_ids=tuple(sorted(tools)),
                              pdk_names=tuple(sorted(pdks))) if installed.available else []
    exact = installed.available and bool(comparison) and all(
        item["result"] == "match" for item in comparison)
    return {"bundleId": manifest.id, "exact": exact,
            "matched": sum(item["result"] == "match" for item in comparison),
            "total": len(comparison),
            "differences": [item for item in comparison if item["result"] != "match"]}


def default_bundle(manifests: ManifestSet, installed: InstalledToolchain) -> Manifest | None:
    """The known bundle the installed toolchain matches exactly (released before candidate)."""
    for manifest in manifests.ordered():
        if manifest.status in {"released", "candidate"} and match_manifest(
                manifest, installed)["exact"]:
            return manifest
    return None


# ---------------------------------------------------------------------------------------
# The state of a project's pin
# ---------------------------------------------------------------------------------------


def problem(code: str, severity: str, message: str, subject: str | None = None) -> dict[str, Any]:
    return {"code": code, "severity": severity, "message": message, "subject": subject}


def bundle_view(manifest: Manifest | None, lock: dict[str, Any] | None) -> dict[str, Any] | None:
    if lock is None and manifest is None:
        return None
    pinned = (lock or {}).get("bundle") or {}
    return {
        "id": manifest.id if manifest else pinned.get("id"),
        "channel": manifest.channel if manifest else pinned.get("channel"),
        "title": manifest.title if manifest else None,
        "status": manifest.status if manifest else None,
        "known": manifest is not None,
        "manifestSha256": manifest.sha256 if manifest else pinned.get("manifestSha256"),
        "lockedManifestSha256": pinned.get("manifestSha256"),
        "manifestChanged": bool(manifest and pinned.get("manifestSha256")
                                and manifest.sha256 != pinned["manifestSha256"]),
        "hasEvidence": bool(manifest and manifest.has_evidence()),
    }


def evaluate(project: ProjectInfo, read: LockRead, installed: InstalledToolchain,
             manifests: ManifestSet, scope: Scope) -> dict[str, Any]:
    """The state of the project's pin against ``installed`` for a run of ``scope``."""
    descriptor_path = project.descriptorPath
    default = default_bundle(manifests, installed)
    status: dict[str, Any] = {
        "state": "unpinned", "lockFile": read.path.name, "lock": read.lock,
        "lockSha256": read.sha256,
        "bundle": None, "default": bundle_view(default, None) if default else None,
        "comparison": [], "problems": [], "scope": scope.as_dict(),
        "descriptorChanged": None,
    }
    problems: list[dict[str, Any]] = status["problems"]
    if own_toolchain(scope.pdk, scope.flow) and read.state != "absent":
        # The lock pins the runtime's tools and PDKs, and this build uses none of them.
        status.update(lock=None, lockSha256=None)
        problems.append(problem("lock-not-used", "info",
                                f"{read.path.name} is not used: {scope.pdk} builds with a "
                                "toolchain of its own, which NanoMuck pins.", scope.pdk))
        return status
    if read.state == "absent":
        if not installed.available:
            problems.append(problem("runtime-unavailable", "warning",
                                    installed.reason or "No EDA runtime is available.", None))
        return status
    if read.state == "invalid":
        status["state"] = "invalid"
        problems.extend(problem(item.code, "error", f"{read.path.name}{item.path or ''}: "
                                f"{item.message}", item.path or None) for item in read.problems)
        return status
    lock = read.lock or {}
    manifest = manifests.get(lock["bundle"]["id"])
    status["bundle"] = bundle_view(manifest, lock)
    try:
        status["descriptorChanged"] = descriptor_sha256(descriptor_path) != lock["descriptorSha256"]
    except OSError:
        status["descriptorChanged"] = None
    if status["descriptorChanged"]:
        problems.append(problem("descriptor-changed", "info",
                                "The project settings changed since the lock was written. This "
                                "alone never blocks a run; the PDK and tools below do.", None))
    bundle = status["bundle"]
    if not bundle["known"]:
        problems.append(problem("bundle-unknown", "info",
                                f"Bundle {bundle['id']} is not among the bundles this app knows; "
                                "the lock's own versions are checked.", bundle["id"]))
    else:
        if bundle["manifestChanged"]:
            problems.append(problem("manifest-changed", "warning",
                                    f"Bundle {bundle['id']} was edited after this project was "
                                    "pinned; the lock's own versions are checked.", bundle["id"]))
        if bundle["status"] == "withdrawn":
            problems.append(problem("bundle-withdrawn", "warning",
                                    f"Bundle {bundle['id']} has been withdrawn by its "
                                    "maintainers.", bundle["id"]))
        if bundle["status"] == "candidate":
            problems.append(problem("bundle-candidate", "info",
                                    f"Bundle {bundle['id']} is a candidate that no maintainer has "
                                    "promoted yet.", bundle["id"]))
    pdks = {lock["pdk"]["name"]: lock["pdk"]} if lock.get("pdk") else {}
    wanted_pdks = (scope.pdk,) if scope.pdk else ()
    comparison = compare_pins(lock["tools"], pdks, lock["runtime"], installed,
                              tool_ids=scope.tools, pdk_names=wanted_pdks)
    status["comparison"] = comparison
    if not installed.available:
        problems.append(problem("runtime-unavailable", "error",
                                installed.reason or "No EDA runtime is available, so the pinned "
                                "toolchain cannot be checked.", None))
    for item in comparison:
        if item["result"] in {"missing", "differs", "not-pinned"}:
            problems.append(problem(f"pin-{item['result']}", "error", item["message"], item["id"]))
        elif item["result"] == "unknown":
            problems.append(problem("pin-unknown", "info", item["message"], item["id"]))
        if item["kind"] == "tool" and (item["installed"] or {}).get("external"):
            problems.append(problem("tool-external", "warning",
                                    f"{label(item['id'])} is the project's own executable (a tool "
                                    "binding), not the managed one: it is unverified.", item["id"]))
        if item["kind"] == "tool" and (item["installed"] or {}).get("dirty") is None \
                and (item["installed"] or {}).get("via") == "checkout":
            problems.append(problem("checkout-unchecked", "info",
                                    "Git could not say whether the LibreLane checkout has local "
                                    "modifications.", item["id"]))
    status["state"] = decide(comparison, installed)
    return status


# ---------------------------------------------------------------------------------------
# Recovery options and the refusal
# ---------------------------------------------------------------------------------------


def install_option(pinned_id: str | None, install: dict[str, Any] | None) -> dict[str, Any]:
    """"Install the pinned bundle": unavailable with its reason, unless the staged installer
    (TC-4, ``install`` is its offer for that bundle) can do it."""
    if install is None:
        return {"id": "install-pinned", "label": f"Install the pinned bundle {pinned_id}",
                "available": False, "action": "install", "bundleId": pinned_id, "request": None,
                "reason": "This release cannot install or switch toolchain bundles yet. "
                          "Provision a runtime that has the versions listed above, then try "
                          "again.", "effect": None}
    available = bool(install.get("available"))
    return {"id": "install-pinned", "label": f"Install the pinned bundle {pinned_id}",
            "available": available, "action": "install", "bundleId": pinned_id,
            "request": ({"method": "POST", "path": "/api/v1/toolchains/install",
                         "body": {"bundleId": pinned_id}} if available else None),
            "reason": None if available else install.get("reason"),
            "effect": install.get("effect") if available else None}


def recovery_options(status: dict[str, Any], descriptor_path: str, installed: InstalledToolchain,
                     manifests: ManifestSet, scope: Scope,
                     install: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    """What the user can do about a pin that is not satisfied (or about a project without one)."""
    state = status["state"]
    target = status.get("default")
    target_id = target["id"] if target else None
    covers_pdk = True
    if target_id and scope.pdk:
        manifest = manifests.get(target_id)
        covers_pdk = bool(manifest and manifest.pdk(scope.pdk))
    pin_request = {"method": "POST", "path": "/api/v1/projects/lock",
                   "body": {"descriptorPath": descriptor_path, "bundleId": target_id}}
    custom_request = {"method": "POST", "path": "/api/v1/projects/lock/custom-run",
                      "body": {"descriptorPath": descriptor_path}}
    if state == "unpinned":
        if target_id and covers_pdk:
            return [{"id": "pin", "label": f"Pin this project to {target_id}", "available": True,
                     "reason": None, "action": "pin", "bundleId": target_id,
                     "request": pin_request,
                     "effect": "Writes nanomuck.lock.json into the project. A chip build then "
                               "refuses other tool versions. A simulation runs with any version."}]
        reason = ("This PC has a mix of tool versions that NanoMuck has no name for. Only a named "
                  "set can be recorded." if installed.available and not target_id else
                  f"The matching bundle has no pin for the PDK {scope.pdk}." if target_id else
                  "No EDA runtime is available to pin against.")
        return [{"id": "pin", "label": "Pin this project to a bundle", "available": False,
                 "reason": reason, "action": "pin", "bundleId": None, "request": None,
                 "effect": None}]
    pinned_id = (status.get("bundle") or {}).get("id")
    options: list[dict[str, Any]] = []
    if state in {"pinned-mismatch", "pinned-unavailable"}:
        if not installed.available:
            options.append({"id": "setup-runtime", "label": "Set up the managed runtime",
                            "available": True, "reason": None, "action": "open-runtime-setup",
                            "bundleId": pinned_id, "request": None,
                            "effect": "Opens Runtime Setup. What it installs is fixed by this "
                                      "release's provisioning script; check the result against "
                                      "the pin."})
        else:
            options.append(install_option(pinned_id, install))
    if state == "invalid":
        options.append({"id": "restore-lock", "label": f"Restore {status['lockFile']} from "
                        "version control", "available": False, "action": "manual",
                        "bundleId": None, "request": None,
                        "reason": "NanoMuck never edits a lock it cannot read; restore the "
                                  "file yourself, or replace it below.", "effect": None})
    if target_id and covers_pdk:
        body = {"descriptorPath": descriptor_path, "bundleId": target_id}
        if state == "invalid":
            body["replaceInvalid"] = True
        options.append({"id": "migrate", "label": f"Move this project to the installed bundle "
                        f"{target_id}", "available": True, "reason": None, "action": "pin",
                        "bundleId": target_id,
                        "request": {"method": "POST", "path": "/api/v1/projects/lock",
                                    "body": body},
                        "effect": f"Rewrites {status['lockFile']} only. Earlier runs keep the "
                                  "environment they recorded."})
    else:
        why = ("The installed toolchain matches no known bundle exactly, so there is no bundle "
               "to move the project to." if installed.available and not target_id else
               f"The matching bundle has no pin for the PDK {scope.pdk}." if target_id else
               "No EDA runtime is available.")
        options.append({"id": "migrate", "label": "Move this project to the installed bundle",
                        "available": False, "reason": why, "action": "pin", "bundleId": None,
                        "request": None, "effect": None})
    options.append({"id": "run-custom", "label": "Run once as a custom combination",
                    "available": installed.available,
                    "reason": None if installed.available else "No EDA runtime is available.",
                    "action": "custom-run", "bundleId": None,
                    "request": custom_request if installed.available else None,
                    "effect": "The run starts with the installed toolchain and is recorded as "
                              "custom and unverified. The lock is not changed."})
    return options


def refusal_message(status: dict[str, Any], options: list[dict[str, Any]]) -> str:
    """The plain-language refusal: what is pinned, what differs (exact versions) and the options."""
    bundle = status.get("bundle") or {}
    state, lock_file = status["state"], status["lockFile"]
    if state == "invalid":
        head = f"This project's toolchain lock ({lock_file}) cannot be used, so the run was not " \
               "started."
    elif state == "pinned-unavailable":
        head = (f"This project is pinned to toolchain bundle {bundle.get('id')} "
                f"({lock_file}), but the pinned toolchain is not available here, so the run was "
                "not started.")
    else:
        head = (f"This project is pinned to toolchain bundle {bundle.get('id')} ({lock_file}), "
                "but the installed toolchain differs, so the run was not started.")
    lines = [head]
    seen: set[str] = set()
    for item in status["comparison"]:
        if item["result"] in {"missing", "differs", "not-pinned"}:
            lines.append(f"  - {item['message']}")
            seen.add(item["message"])
    for item in status["problems"]:
        if item["severity"] == "error" and item["message"] not in seen:
            lines.append(f"  - {item['message']}")
    steps = []
    for number, option in enumerate(options, start=1):
        text = f"({number}) {option['label']}"
        if not option["available"]:
            text += f" - not available: {option['reason']}"
        steps.append(text)
    lines.append("Options: " + " ".join(steps))
    return "\n".join(lines)


class ToolchainRefused(FlowFailed):
    """A run was refused because the project's pin is not satisfied. A ``FlowFailed``, so the
    existing routes answer 409 with this message."""

    def __init__(self, status: dict[str, Any]) -> None:
        super().__init__(status["message"], stage="queued", category="configuration")
        self.status = status
        self.state: str = status["state"]
        self.problems: list[dict[str, Any]] = status["problems"]
        self.options: list[dict[str, Any]] = status["options"]


# ---------------------------------------------------------------------------------------
# The environment of a run
# ---------------------------------------------------------------------------------------


def _tools_view(status: dict[str, Any], installed: InstalledToolchain,
                scope: Scope) -> dict[str, Any]:
    by_id = {item["id"]: item for item in status["comparison"] if item["kind"] == "tool"}
    view: dict[str, Any] = {}
    for tool_id in scope.tools:
        found = installed.tools.get(tool_id)
        entry = by_id.get(tool_id)
        view[tool_id] = {
            "installed": found.as_dict() if found and found.version else None,
            "pinned": entry["pinned"] if entry else None,
            "result": entry["result"] if entry else "unpinned",
            "checked": entry["checked"] if entry else None,
        }
    return view


def _pdk_view(status: dict[str, Any], installed: InstalledToolchain,
              scope: Scope) -> dict[str, Any] | None:
    if not scope.pdk:
        return None
    entry = next((item for item in status["comparison"]
                  if item["kind"] == "pdk" and item["id"] == scope.pdk), None)
    commits = installed.pdks.get(scope.pdk)
    return {"name": scope.pdk, "installed": {"commits": commits} if commits is not None else None,
            "pinned": entry["pinned"] if entry else None,
            "result": entry["result"] if entry else "unpinned",
            "checked": entry["checked"] if entry else None}


def resolve_environment(project: ProjectInfo, installed: InstalledToolchain,
                        manifests: ManifestSet, *, run_kind: str = "asic_flow",
                        simulate: bool = False, allow_custom: bool = False,
                        now: datetime | None = None,
                        daemon_version: str = __version__,
                        bundles: dict[str, Any] | None = None) -> dict[str, Any]:
    """The environment a run of ``project`` would have: ``{state, bundle, tools, pdk, source,
    problems, ...}``. ``runnable`` says whether it may start; a refused state carries its
    ``message`` and ``options``. Reads the project's lock; writes nothing. ``bundles`` is the view
    of several installed bundles (TC-4) the resolver prepares; without it nothing changes."""
    scope = scope_of(project.descriptor, run_kind, simulate)
    read = read_lock(lock_path(project.descriptorPath))
    status = evaluate(project, read, installed, manifests, scope)
    if bundles:
        apply_bundle_view(status, bundles)
    status["options"] = recovery_options(status, project.descriptorPath, installed, manifests,
                                         scope, install=(bundles or {}).get("install"))
    refusing = status["state"] in REFUSED
    if refusing:
        status["message"] = refusal_message(status, status["options"])
    custom = None
    state = status["state"]
    if refusing and allow_custom and installed.available:
        custom = {"overrides": state, "acknowledgedAt": utc_text(now),
                  "differences": [item["message"] for item in status["comparison"]
                                  if item["result"] in {"missing", "differs", "not-pinned"}]}
        state = "custom"
    source = ("lock" if state == "pinned-matches" else "default" if state == "unpinned"
              else "custom" if state == "custom" else "lock")
    bundle = status["bundle"] if status["lock"] is not None else status["default"]
    own = own_toolchain(scope.pdk, scope.flow)
    if own and state == "unpinned":
        bundle = None  # whatever bundle the runtime is, this build does not use it
    pinned = status["lock"] is not None
    verified = bool(
        state == "pinned-matches" and bundle and bundle.get("known") and bundle.get("hasEvidence")
        and not bundle.get("manifestChanged")
        and all(item["result"] == "match" and not (item["installed"] or {}).get("external")
                for item in status["comparison"] if item["kind"] != "runtime")
    ) or bool(state == "unpinned" and bundle and bundle["hasEvidence"])
    summary = _summary(state, status, bundle, custom)
    if own and state == "unpinned":
        summary = (f"the process's own toolchain: LibreLane {own['librelane']} "
                   f"({short(own['commit'])}), {own['pdk']} {short(own['pdkRevision'])}")
    if bundles and bundles.get("retained") and state == "pinned-matches":
        summary = (f"pinned: bundle {bundle['id']} (kept installed beside the active bundle "
                   f"{bundles.get('active')}; the lock matches it)")
    environment = {
        "schemaVersion": ENVIRONMENT_SCHEMA,
        "state": state, "source": source, "summary": summary, "runnable": state in RUNNABLE,
        "pinned": pinned, "verified": verified,
        "bundle": bundle,
        "tools": _tools_view(status, installed, scope),
        "pdk": _pdk_view(status, installed, scope),
        "runtime": {"platform": installed.platform, "base": installed.base,
                    "generation": installed.generation},
        "lock": ({"path": status["lockFile"], "sha256": status["lockSha256"],
                  "content": status["lock"]}
                 if status["lock"] is not None else None),
        "problems": status["problems"], "comparison": status["comparison"],
        "scope": status["scope"], "custom": custom, "ownToolchain": own,
        "resolvedAt": utc_text(now), "detectedAt": installed.detected_at,
        "createdBy": {"daemon": daemon_version},
    }
    if bundles:
        environment["toolchain"] = {
            "bundleId": bundles.get("pinned"), "active": bundles.get("active"),
            "retained": bool(bundles.get("retained")), "installed": bundles.get("installed", [])}
    if state in REFUSED:
        environment["message"] = status["message"]
        environment["options"] = status["options"]
    return environment


def apply_bundle_view(status: dict[str, Any], view: dict[str, Any]) -> None:
    """Several bundles are installed (TC-4): a project pinned to a bundle that is not installed
    anywhere is *unavailable* (the pinned versions are not there to compare with), whatever the
    active bundle's tools happen to be; and ``default`` stays the bundle the *active* toolchain
    is."""
    if "default" in view:
        status["default"] = view["default"]
    missing = view.get("missing")
    if missing and status["state"] in {"pinned-matches", "pinned-mismatch", "pinned-unavailable"}:
        status["state"] = "pinned-unavailable"
        status["problems"].append(problem("bundle-not-installed", "error", missing["message"],
                                          missing["bundleId"]))


def _summary(state: str, status: dict[str, Any], bundle: dict[str, Any] | None,
             custom: dict[str, Any] | None) -> str:
    if state == "pinned-matches":
        return f"pinned: bundle {bundle['id']} (the installed toolchain matches the lock)"
    if state == "unpinned":
        if bundle:
            return f"unpinned: default bundle {bundle['id']}"
        return ("unpinned: the toolchain could not be detected" if _runtime_missing(status)
                else "unpinned: the installed toolchain matches no known bundle")
    if state == "custom":
        count = len(custom["differences"]) if custom else 0
        what = (f"pinned bundle {(status.get('bundle') or {}).get('id')}"
                if status["lock"] is not None else "the project's lock")
        return (f"custom (unverified): run once with a toolchain that differs from {what}"
                f" ({count} difference{'s' if count != 1 else ''}, acknowledged by the user)")
    return status.get("message", state).splitlines()[0]


def _runtime_missing(status: dict[str, Any]) -> bool:
    return any(item["code"] == "runtime-unavailable" for item in status["problems"])


# ---------------------------------------------------------------------------------------
# The service
# ---------------------------------------------------------------------------------------


class EnvironmentResolver:
    """Probes the runtime (briefly cached), reads the manifests and locks, and answers the API and
    the run managers. One instance serves the daemon (``api.build_router`` creates it)."""

    HANDOFF_SECONDS = 120.0
    # A run starts from a detection at most this old (a status check a moment ago is reused); the
    # panel's own polling may use the longer ``cache_seconds``. A run must not be judged by a
    # toolchain that was replaced a minute ago.
    RUN_MAX_AGE = 10.0

    def __init__(self, runtime: Any, projects: ProjectService, *,
                 manifests: ManifestSource | None = None, cache_seconds: float = 60.0,
                 custom_seconds: float = 300.0, clock: Callable[[], float] = time.monotonic,
                 now: Callable[[], datetime] | None = None,
                 daemon_version: str = __version__) -> None:
        self.runtime = runtime
        self.projects = projects
        self.manifests = manifests or ManifestSource()
        self.cache_seconds = cache_seconds
        self.custom_seconds = custom_seconds
        self.daemon_version = daemon_version
        self._clock = clock
        self._now = now or (lambda: datetime.now(UTC))
        self._cache: dict[tuple, tuple[float, InstalledToolchain]] = {}
        self._pending: dict[tuple, asyncio.Future[InstalledToolchain]] = {}
        self._global: tuple[float, InstalledToolchain] | None = None
        self._custom: dict[str, float] = {}
        self._handoff: dict[str, tuple[float, dict[str, Any]]] = {}
        # The staged-install engine (nanomuckd.toolchains.staging), set by the router. With a
        # backend that keeps several bundles installed (``multi_bundle``) a project is judged by
        # the bundle it is pinned to; None, or a backend with one toolchain, changes nothing.
        self.bundles: Any = None

    # --- detection -------------------------------------------------------------------

    async def _bundle_view(self, project: ProjectInfo, installed: InstalledToolchain
                           ) -> tuple[InstalledToolchain, dict[str, Any] | None]:
        """With several installed bundles, the toolchain a project's lock must be compared with and
        the facts about it: ``(toolchain, view)``. A project pinned to a retained bundle is judged
        by that bundle's own toolchain (it keeps working while another bundle is active); one
        pinned to a bundle that is installed nowhere is unavailable, with the exact versions that
        are missing and the offer to install it. ``(installed, None)`` with one toolchain."""
        bundles = self.bundles
        if bundles is None or not bundles.multi_bundle:
            return installed, None
        here = await bundles.installed_bundles()
        active = await bundles.active_bundle_id()
        manifests = self.manifest_set()
        found = default_bundle(manifests, installed)
        view: dict[str, Any] = {
            "active": active, "pinned": None, "retained": False, "missing": None, "install": None,
            "installed": [f"{name} (active)" if name == active else name for name in sorted(here)],
            "default": bundle_view(found, None) if found else None}
        read = read_lock(lock_path(project.descriptorPath))
        if read.state != "valid" or read.lock is None:
            return installed, view
        pinned = read.lock["bundle"]["id"]
        view["pinned"] = pinned
        retained = await bundles.retained_toolchain(pinned)
        if retained is not None:
            view["retained"] = True
            return retained, view
        if pinned != active and pinned not in here:
            lock = read.lock
            pins = ", ".join(f"{label(tool_id)} {show(pin['version'])}"
                             for tool_id, pin in sorted(lock["tools"].items()))
            if lock.get("pdk"):
                pins += f"; PDK {lock['pdk']['name']} {lock['pdk']['version']}"
            have = ", ".join(view["installed"]) or "none"
            view["missing"] = {"bundleId": pinned, "message": (
                f"Toolchain bundle {pinned} is not installed on this machine (installed: {have}). "
                f"It pins {pins}.")}
            view["install"] = await bundles.install_offer(pinned)
        return installed, view

    def manifest_set(self) -> ManifestSet:
        return self.manifests.current()

    @staticmethod
    def _suite_key(project: ProjectInfo | None) -> tuple:
        """Tool bindings change what ``tool_version`` answers, so they are part of the cache key."""
        if project is None:
            return ()
        from nanomuckd.design_suite import binding_path, suite_name

        parts = []
        for path in (binding_path(project.root), Path(project.root) / suite_name(project.root)):
            try:
                stat = path.stat()
                parts.append((str(path), stat.st_mtime_ns, stat.st_size))
            except OSError:
                continue
        return (project.root, tuple(parts))

    @staticmethod
    def _bound_tools(project: ProjectInfo | None) -> set[str]:
        if project is None:
            return set()
        try:
            from nanomuckd.design_suite import read_bindings

            return set(read_bindings(project.root))
        except Exception:  # noqa: BLE001 - bindings that cannot be read are not bindings
            return set()

    async def installed(self, project: ProjectInfo | None = None, *, refresh: bool = False,
                        max_age: float | None = None) -> tuple[InstalledToolchain, bool]:
        """(installed toolchain, served from the cache). The tools of every known bundle and of
        the flows are probed in parallel; the result is cached for ``cache_seconds`` (or for
        ``max_age`` when that is shorter). Simultaneous callers share one probe."""
        manifests = self.manifest_set()
        tools = manifests.tool_ids() | {t for group in FLOW_TOOLS.values() for t in group} \
            | set(SIMULATION_TOOLS)
        pdks = manifests.pdk_names()
        project_pdk = ((project.descriptor.get("asic") or {}).get("pdk") if project else None)
        if project_pdk:
            pdks = pdks | {project_pdk}
        key = (self._suite_key(project), tuple(sorted(pdks)), tuple(sorted(tools)))
        limit = self.cache_seconds if max_age is None else min(max_age, self.cache_seconds)
        entry = self._cache.get(key)
        if entry and not refresh and self._clock() - entry[0] < limit:
            return entry[1], True
        probe = None if refresh else self._pending.get(key)
        if probe is None:
            probe = asyncio.ensure_future(self._probe(key, project, tools, pdks))
            self._pending[key] = probe
        # shield: a caller that gives up (a closed window) must not cancel the shared probe
        return await asyncio.shield(probe), False

    async def _probe(self, key: tuple, project: ProjectInfo | None, tools: set[str],
                     pdks: set[str]) -> InstalledToolchain:
        try:
            with ExitStack() as stack:
                if project is not None:
                    try:
                        from nanomuckd.runtime.suite import suite_scope

                        stack.enter_context(suite_scope(project))
                    except Exception:  # noqa: BLE001 - an unreadable suite is the run's to report
                        pass
                found = await detect_installed(
                    self.runtime, tools, pdks, cwd=Path(project.root) if project else Path.home(),
                    external=self._bound_tools(project))
            if len(self._cache) > 32:
                self._cache.clear()
            self._cache[key] = (self._clock(), found)
            if project is None:
                self._global = (self._clock(), found)
            return found
        finally:
            if self._pending.get(key) is asyncio.current_task():
                del self._pending[key]

    # --- the API ---------------------------------------------------------------------

    async def toolchains(self, *, refresh: bool = False) -> dict[str, Any]:
        manifests = self.manifest_set()
        installed, cached = await self.installed(None, refresh=refresh)
        reports = [match_manifest(item, installed) for item in manifests.ordered()]
        default = default_bundle(manifests, installed)
        return {
            "manifests": [item.summary() for item in manifests.ordered()],
            "invalid": [item.as_dict() for item in manifests.invalid],
            "installed": {**installed.as_dict(), "cached": cached},
            "matches": reports,
            "match": ({"bundleId": default.id, "exact": True} if default
                      else {"bundleId": None, "exact": False}),
            "default": default.summary() if default else None,
            "directories": [path.name for path in manifests.directories],
        }

    async def lock_status(self, project: ProjectInfo, *, run_kind: str = "asic_flow",
                          refresh: bool = False) -> dict[str, Any]:
        manifests = self.manifest_set()
        installed, cached = await self.installed(project, refresh=refresh)
        installed, view = await self._bundle_view(project, installed)
        scope = scope_of(project.descriptor, run_kind)
        read = read_lock(lock_path(project.descriptorPath))
        status = evaluate(project, read, installed, manifests, scope)
        if view:
            apply_bundle_view(status, view)
        status["options"] = recovery_options(status, project.descriptorPath, installed, manifests,
                                             scope, install=(view or {}).get("install"))
        if status["state"] in REFUSED:
            status["message"] = refusal_message(status, status["options"])
        status["summary"] = self._status_summary(status)
        status["ownToolchain"] = own_toolchain(scope.pdk, scope.flow)
        if status["ownToolchain"] and status["state"] == "unpinned":
            status["summary"] = (
                f"{scope.pdk} builds with its own LibreLane "
                f"{status['ownToolchain']['librelane']}, which NanoMuck pins. The runtime's "
                "bundle and its lock do not apply.")
        status["descriptorPath"] = project.descriptorPath
        status["installed"] = {"available": installed.available, "reason": installed.reason,
                               "platform": installed.platform, "base": installed.base,
                               "generation": installed.generation, "cached": cached,
                               "detectedAt": installed.detected_at,
                               "bundleId": (status["default"] or {}).get("id")}
        return status

    @staticmethod
    def _status_summary(status: dict[str, Any]) -> str:
        state = status["state"]
        bundle = status.get("bundle") or {}
        if state == "unpinned":
            default = status.get("default")
            return (f"Not pinned. The installed toolchain is bundle {default['id']}."
                    if default else "Not pinned, and the installed toolchain matches no known "
                    "bundle.")
        if state == "pinned-matches":
            return f"Pinned to {bundle.get('id')}; the installed toolchain matches."
        if state == "invalid":
            return ("The toolchain lock cannot be used, so runs are refused until it is restored "
                    "or replaced.")
        count = sum(item["result"] in {"missing", "differs", "not-pinned"}
                    for item in status["comparison"])
        what = f" ({count} difference{'s' if count != 1 else ''})" if count else ""
        if state == "pinned-unavailable":
            return (f"Pinned to {bundle.get('id')}, but the pinned toolchain is not available "
                    f"here{what}: runs are refused.")
        return (f"Pinned to {bundle.get('id')}, but the installed toolchain differs{what}: runs "
                "are refused.")

    async def pin(self, project: ProjectInfo, bundle_id: str | None, *,
                  expected_lock_sha256: str | None = None, replace_invalid: bool = False,
                  app: str | None = None) -> dict[str, Any]:
        """Pin the project to a known bundle (the one the installed toolchain matches when
        ``bundle_id`` is None). Writes the lock file and nothing else."""
        manifests = self.manifest_set()
        if bundle_id is None:
            if self.bundles is not None and self.bundles.multi_bundle:
                default = await self.bundles.default_manifest()  # the channel default: active one
            else:
                # What the installed toolchain is right now decides the pin, not a stale reading.
                installed, _ = await self.installed(project, max_age=self.RUN_MAX_AGE)
                default = default_bundle(manifests, installed)
            if default is None:
                raise LockError("The installed toolchain matches no known bundle, so there is no "
                                "default to pin to. Choose a bundle explicitly.")
            manifest = default
        else:
            known = manifests.get(bundle_id)
            if known is None:
                listed = ", ".join(sorted(manifests.manifests)) or "none"
                raise UnknownBundle(f"Unknown toolchain bundle {bundle_id} (known: {listed}).")
            manifest = known
        pdk_name = (project.descriptor.get("asic") or {}).get("pdk")
        lock = build_lock(manifest, pdk_name=pdk_name,
                          descriptor_digest=descriptor_sha256(project.descriptorPath),
                          daemon_version=self.daemon_version, app=app,
                          pinned_at=utc_text(self._now()))
        path = lock_path(project.descriptorPath)
        await asyncio.to_thread(write_lock, path, lock, expected_sha256=expected_lock_sha256,
                                replace_invalid=replace_invalid)
        status = await self.lock_status(project)
        status["written"] = True
        return status

    def pin_new_project(self, project: ProjectInfo) -> bool:
        """Pin a project that has just been created to the default bundle, when the daemon already
        knows it (a recent detection); never probes and never raises. False when it did not.

        A project that builds for no PDK yet (an empty one) is left unpinned: a lock without a PDK
        would refuse its first run once ASIC settings are added. It offers the pin instead."""
        try:
            if self.bundles is not None and self.bundles.multi_bundle:
                default = self.bundles.default_manifest_recorded()  # the channel default
            elif self._global is None or self._clock() - self._global[0] >= self.cache_seconds:
                return False
            else:
                default = default_bundle(self.manifest_set(), self._global[1])
            if default is None:
                return False
            pdk_name = (project.descriptor.get("asic") or {}).get("pdk")
            if not pdk_name or default.pdk(pdk_name) is None:
                return False
            path = lock_path(project.descriptorPath)
            if read_lock(path).state != "absent":
                return False
            lock = build_lock(default, pdk_name=pdk_name,
                              descriptor_digest=descriptor_sha256(project.descriptorPath),
                              daemon_version=self.daemon_version, pinned_at=utc_text(self._now()))
            write_lock(path, lock, expected_sha256="absent")
            return True
        except Exception:  # noqa: BLE001 - optional: nothing may fail the project's creation
            return False

    # --- running ---------------------------------------------------------------------

    def allow_custom_once(self, project: ProjectInfo) -> dict[str, Any]:
        """Let the next refused run of this project start as a custom combination."""
        expires = self._clock() + self.custom_seconds
        self._custom[str(Path(project.root).resolve())] = expires
        return {"allowed": True, "scope": "next run", "expiresInSeconds": int(self.custom_seconds)}

    def _take_custom(self, project: ProjectInfo) -> bool:
        key = str(Path(project.root).resolve())
        expires = self._custom.get(key)
        return expires is not None and self._clock() < expires

    def _spend_custom(self, project: ProjectInfo) -> None:
        self._custom.pop(str(Path(project.root).resolve()), None)

    def hand_off(self, root: str, environment: dict[str, Any]) -> None:
        """A pipeline hands the environment it resolved to the build job it is about to create, so
        one run has one resolution."""
        self._handoff[str(Path(root).resolve())] = (self._clock(), environment)

    def clear_handoff(self, root: str) -> None:
        """Whatever a pipeline handed over has been taken or is no longer wanted."""
        self._handoff.pop(str(Path(root).resolve()), None)

    def _take_handoff(self, root: str) -> dict[str, Any] | None:
        entry = self._handoff.pop(str(Path(root).resolve()), None)
        if entry and self._clock() - entry[0] < self.HANDOFF_SECONDS:
            return entry[1]
        return None

    async def resolve(self, project: ProjectInfo, *, run_kind: str = "asic_flow",
                      simulate: bool = False) -> dict[str, Any]:
        """The environment of a run that is about to start; raises ``ToolchainRefused`` when the
        project's pin is not satisfied (unless the user allowed a custom run). The detection it
        judges the run by is at most ``RUN_MAX_AGE`` seconds old."""
        if self.bundles is not None and self.bundles.switching:
            raise FlowFailed("The toolchain is being switched right now, so the run was not "
                             "started. Try again in a moment.", stage="queued",
                             category="configuration")
        # Only the build job a pipeline creates takes over the pipeline's own resolution; a
        # pipeline start (or any other run) always resolves for itself.
        handed = self._take_handoff(project.root) if run_kind == "asic_flow" else None
        if handed is not None:
            return handed
        installed, _ = await self.installed(project, max_age=self.RUN_MAX_AGE)
        installed, view = await self._bundle_view(project, installed)
        environment = resolve_environment(
            project, installed, self.manifest_set(), run_kind=run_kind, simulate=simulate,
            allow_custom=self._take_custom(project), now=self._now(),
            daemon_version=self.daemon_version, bundles=view)
        if environment["state"] == "custom":
            self._spend_custom(project)
        if not environment["runnable"]:
            raise ToolchainRefused(environment)
        return environment

    async def record(self, directory: Path, environment: dict[str, Any]) -> dict[str, Any]:
        """Write ``environment.json`` into a run's directory; returns the reference the run's
        record keeps."""
        text = json.dumps(environment, indent=2, ensure_ascii=True) + "\n"
        directory.mkdir(parents=True, exist_ok=True)
        await asyncio.to_thread(ProjectService._atomic_write,  # noqa: SLF001
                                directory / ENVIRONMENT_FILE, text)
        return {"file": ENVIRONMENT_FILE, "sha256": sha256_lf(text.encode("utf-8")),
                "state": environment["state"], "summary": environment["summary"],
                "bundleId": (environment.get("bundle") or {}).get("id")}
