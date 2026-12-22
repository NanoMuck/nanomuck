#!/usr/bin/env python3
"""The licence and SBOM gate: what is in the bundle must be what the SBOM says, licensed, decided.

The bundle is read independently of the SBOM: from PyInstaller's analysis output (``--toc``),
optionally proven against the executable itself (``--exe``), from ``cargo metadata`` for the Rust
shell (``--cargo-metadata``), and from ``package-lock.json`` for the web interface
(``--npm-lock``). One or more CycloneDX documents (``--sbom``) are then compared with it. The gate
FAILS when

* a component found in the bundle is missing from the SBOM, or listed with another version;
* a component of the SBOM is not in the bundle (for example the whole-venv SBOM that lists the
  dev tools);
* a bundled component has no licence, or ``NOASSERTION`` (unknown), in the SBOM; for code inside
  a bundled package also when the policy's own entry for it names no licence;
* the bundle holds something that the policy lists under ``notShipped``;
* the service program packs the web interface and no list of its npm packages was given;
* a component (nested embedded ones included) is under a copyleft licence (GPL, LGPL, AGPL, MPL,
  EPL, EUPL, CC-BY-SA, CDDL, CPL, OSL, SSPL families, after taking the cheapest side of ``OR``)
  and ``THIRD_PARTY/policy.json`` records no decision for it, or the decision contradicts the
  bundle (``separate-process`` or ``replace`` for a component that is in it), or the files the
  decision names (licence texts, source offer) do not exist;
* a bundle file belongs to no component, or the TOC does not describe the executable.

Components marked ``provisioned, not redistributed`` (the tool inventory) are not part of any
bundle: they are exempt from the bundle comparison, and their unknown licences or missing
decisions are warnings.

A pass is an engineering consistency check. It never says "compliant": whether the decisions are
acceptable is for counsel, which the report shows (``legal``) and ``--require-counsel`` enforces.

Exit codes: 0 passed, 1 findings, 2 unreadable or unusable input. The JSON report goes to
``--report`` and a short summary to standard error.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any

from npm_sbom import full_name, shipped_members
from sbomlib import (
    NOASSERTION,
    PLACEHOLDER,
    TOOL_VERSION,
    Inventory,
    Member,
    Policy,
    Rules,
    SiteIndex,
    attribute_toc,
    canonical_name,
    cargo_checksums,
    copyleft_families,
    discover_site_dirs,
    dumps,
    embedded_for,
    expression_exceptions,
    flatten_components,
    installer_members,
    inventory_from_cargo_metadata,
    licences_to_expression,
    load_toc,
    normalise_licence,
    property_value,
    read_pyproject,
    refused_parts,
    validate_bom,
    verify_against_executable,
    write_text,
)

REPO = Path(__file__).resolve().parents[2]
DEFAULT_POLICY = REPO / "THIRD_PARTY" / "policy.json"
DEFAULT_COMPONENTS = REPO / "THIRD_PARTY" / "runtime-components.json"
DEFAULT_INSTALLER = REPO / "THIRD_PARTY" / "installer-components.json"
DEFAULT_PYPROJECT = REPO / "pyproject.toml"
MAX_LISTED = 20
VALID_DECISIONS = ("ship-with-source-offer", "separate-process", "replace")
WEB_INTERFACE = "nanomuckd/resources/ui/"  # where the service program keeps app/dist


def ecosystem_of(comp: dict[str, Any]) -> str:
    declared = property_value(comp, "ecosystem")
    if declared:
        return declared
    match = re.match(r"pkg:([a-z]+)/", str(comp.get("purl", "")))
    if match and match.group(1) in ("pypi", "cargo", "npm"):
        return match.group(1)
    return "generic"


def is_provisioned(comp: dict[str, Any]) -> bool:
    return (property_value(comp, "distribution") or "").startswith("provisioned")


def group_key(ecosystem: str, name: str) -> tuple[str, str]:
    """Bundle members and SBOM components meet on (ecosystem class, name)."""
    if ecosystem in ("cargo", "npm"):
        return (ecosystem, name)
    if ecosystem == "pypi":
        return ("pypi", canonical_name(name))
    return ("other", canonical_name(name))


def _label(name: str, version: str | None) -> str:
    return f"{name} {version}" if version else name


def _order(finding: dict[str, str]) -> tuple[str, str, str]:
    return (finding["id"], finding["component"], finding["message"])


def _listed(items: list[str]) -> str:
    shown = ", ".join(items[:MAX_LISTED])
    return shown + (f" and {len(items) - MAX_LISTED} more" if len(items) > MAX_LISTED else "")


class _Gate:
    """One evaluation: collects findings (errors) and warnings and builds the report."""

    def __init__(
        self,
        boms: list[dict[str, Any]],
        inventory: Inventory | None,
        policy: Policy,
        root: Path,
        require_counsel: bool,
        sbom_names: list[str] | None,
    ) -> None:
        self.boms = boms
        self.inventory = inventory
        self.policy = policy
        self.root = root
        self.require_counsel = require_counsel
        self.sbom_names = sbom_names or []
        self.findings: list[dict[str, str]] = []
        self.warnings: list[dict[str, str]] = []
        self.tops: list[dict[str, Any]] = []
        self.nested: list[tuple[dict[str, Any], dict[str, Any]]] = []
        self.roots: set[str] = set()
        self.sboms: list[dict[str, Any]] = []
        self.in_bundle: set[int] = set()
        self.copyleft: list[dict[str, Any]] = []
        self.used: dict[int, dict[str, Any]] = {}
        self.incomplete: dict[str, list[str]] = {}
        self._seen: set[tuple[str, str, str]] = set()

    # -- small helpers --------------------------------------------------------------------
    def error(self, rule: str, component: str, message: str) -> None:
        self.findings.append(
            {"id": rule, "severity": "error", "component": component, "message": message}
        )

    def warn(self, rule: str, component: str, message: str) -> None:
        self.warnings.append(
            {"id": rule, "severity": "warning", "component": component, "message": message}
        )

    def checked(self, comp: dict[str, Any]) -> bool:
        """Whether a top-level SBOM component takes part in the licence checks."""
        return self.inventory is None or is_provisioned(comp) or id(comp) in self.in_bundle

    # -- steps ------------------------------------------------------------------------------
    def collect(self) -> None:
        for error in self.policy.validate():
            self.error("policy-invalid", self.policy.path or "policy", error)
        for position, bom in enumerate(self.boms):
            name = self.sbom_names[position] if position < len(self.sbom_names) else str(position)
            for problem in validate_bom(bom)[:MAX_LISTED]:
                self.error("sbom-invalid", name, problem)
            meta = bom.get("metadata", {}).get("component") if isinstance(bom, dict) else None
            if isinstance(meta, dict) and isinstance(meta.get("name"), str):
                self.roots.add(canonical_name(meta["name"]))
            parent: dict[str, Any] | None = None
            count = 0
            for comp, top in flatten_components(bom if isinstance(bom, dict) else {}):
                count += 1
                if top:
                    self.tops.append(comp)
                    parent = comp
                elif parent is not None:
                    self.nested.append((parent, comp))
            self.sboms.append({"file": name, "components": count,
                               "serialNumber": bom.get("serialNumber")
                               if isinstance(bom, dict) else None})

    def compare_bundle(self) -> dict[str, Any]:
        inventory = self.inventory
        if inventory is None:
            self.warn("no-bundle-input", "bundle",
                      "no --toc, --cargo-metadata or --npm-lock given: only licences and "
                      "decisions were checked")
            return {"checked": False}
        bundle_groups: dict[tuple[str, str], list[Member]] = {}
        for member in inventory.members.values():
            bundle_groups.setdefault(group_key(member.ecosystem, member.name), []).append(member)
        app_name = canonical_name(inventory.app.name) if inventory.app else None
        sbom_groups: dict[tuple[str, str], list[dict[str, Any]]] = {}
        for comp in self.tops:
            if is_provisioned(comp):
                continue
            is_app = canonical_name(full_name(comp)) == app_name
            eco = "application" if is_app else ecosystem_of(comp)
            sbom_groups.setdefault(group_key(eco, full_name(comp)), []).append(comp)
        listed_names = {canonical_name(str(c["name"])) for c in self.tops} | self.roots
        for key in sorted(set(bundle_groups) | set(sbom_groups)):
            members = bundle_groups.get(key, [])
            comps = sbom_groups.get(key, [])
            if members and not comps:
                for member in members:
                    if member.ecosystem == "application" and (
                        canonical_name(member.name) in listed_names
                    ):
                        continue
                    self.error(
                        "component-missing-from-sbom", member.name,
                        f"{_label(member.name, member.version)} is in the bundle "
                        f"({member.file_count} files) but no SBOM lists it")
            elif comps and not members:
                for comp in comps:
                    self.error(
                        "sbom-component-not-in-bundle", full_name(comp),
                        f"{_label(full_name(comp), comp.get('version'))} is listed by the "
                        f"SBOM but is not in the bundle")
            else:
                self.in_bundle.update(id(c) for c in comps)
                bundle_versions = {m.version for m in members}
                sbom_versions = {c.get("version") or None for c in comps}
                if None not in bundle_versions and None not in sbom_versions and (
                    bundle_versions != sbom_versions
                ):
                    self.error(
                        "version-mismatch", members[0].name,
                        f"the bundle has {', '.join(sorted(str(v) for v in bundle_versions))} "
                        f"but the SBOM lists {', '.join(sorted(str(v) for v in sbom_versions))}")
        if inventory.unattributed:
            names = [f"{e.typecode} {e.dest}" for e in inventory.unattributed]
            self.error(
                "unattributed-bundle-file", "bundle",
                f"{len(names)} bundle files belong to no component (add a rule to "
                f"runtime-components.json or find the owner): {_listed(names)}")
        for problem in inventory.problems:
            self.error("bundle-inventory-problem", "bundle", problem)
        for component, names, reason in refused_parts(
            self.policy, inventory.packed + [m.name for m in inventory.members.values()]
        ):
            self.error("not-shipped-part-in-bundle", component,
                       f"the bundle holds {_listed(names)}, which must not be packed: {reason}")
        if any(name.startswith(WEB_INTERFACE) for name in inventory.packed) and not any(
            member.ecosystem == "npm" for member in inventory.members.values()
        ):
            self.error("web-interface-not-checked", "bundle",
                       "the service program packs the web interface, but its npm packages were not "
                       "read: pass --npm-lock package-lock.json and the SBOM of npm_sbom.py")
        return {
            "checked": True,
            "source": inventory.source,
            "pythonVersion": inventory.python_version,
            "members": [
                {"name": m.name, "version": m.version, "ecosystem": m.ecosystem}
                for m in sorted(inventory.members.values(), key=lambda m: m.key)
            ],
            "unattributedFiles": len(inventory.unattributed),
        }

    def check_executable(self, problems: list[str] | None) -> None:
        for line in (problems or [])[:MAX_LISTED]:
            self.error("exe-mismatch", "nanomuckd.exe", line)
        if problems and len(problems) > MAX_LISTED:
            self.error("exe-mismatch", "nanomuckd.exe",
                       f"and {len(problems) - MAX_LISTED} more differences")

    def check_licences(self) -> None:
        for comp in (c for c in self.tops if self.checked(c)):
            name, version = full_name(comp), comp.get("version")
            expression = licences_to_expression(comp.get("licenses"))
            provisioned = is_provisioned(comp)
            if expression is None:
                self.error("licence-missing", name,
                           f"{_label(name, version)} has no licence in the SBOM")
            elif expression == NOASSERTION:
                declared = property_value(comp, "licence-declared")
                detail = f" (stated: {declared})" if declared else ""
                if provisioned:
                    self.warn("licence-unknown-provisioned", name,
                              f"{_label(name, version)} is provisioned, not redistributed, and "
                              f"its licence is not established{detail}")
                else:
                    self.error(
                        "licence-unknown", name,
                        f"{_label(name, version)} has licence NOASSERTION{detail}; read its "
                        f"licence text and record it as a policy licenceOverrides entry")
            source = property_value(comp, "licence-source")
            if source == "policy-override":
                self.warn(
                    "licence-override-used", name,
                    f"{_label(name, version)}: licence {expression} comes from a reviewed policy "
                    f"override, not from package metadata "
                    f"({property_value(comp, 'licence-evidence')})")
            elif source == "licence-file-text":
                self.warn(
                    "licence-inferred-from-text", name,
                    f"{_label(name, version)}: licence {expression} was recognised from the text "
                    f"of its licence file, because its metadata names none")
        unknown: dict[tuple[str, bool], list[str]] = {}
        for parent, comp in self.nested:
            if comp.get("type") == "file" or not self.checked(parent):
                continue
            if self._judged_by_embedded_entry(comp, parent):
                continue  # reported by check_embedded, with the evidence the policy holds
            expression = licences_to_expression(comp.get("licenses"))
            if expression is None or expression == NOASSERTION:
                if any(normalise_licence(str(e.get("licence") or ""))
                       for e in self._embedded_entries(comp, parent)):
                    continue  # the policy holds what the package's own list leaves out
                key = (full_name(parent), is_provisioned(parent))
                unknown.setdefault(key, []).append(
                    _label(full_name(comp), comp.get("version")))
        for (parent_name, provisioned), names in sorted(unknown.items()):
            if provisioned:
                self.warn("nested-licence-unknown", parent_name,
                          f"{len(names)} components embedded in {parent_name} list no licence")
            else:
                self.error("nested-licence-unknown", parent_name,
                           f"{len(names)} components embedded in {parent_name} list no licence "
                           f"({_listed(sorted(names))}); read it and record it in the policy's "
                           f"embeddedThirdParty")

    def _decision_files(self, decision: dict[str, Any], label: str, name: str) -> None:
        """A ship-with-source-offer decision must name licence texts and a source offer.

        The files must exist; a file that still holds an owner-to-fill-in marker is a warning
        (an error under ``--require-counsel``): the offer is not yet something to ship.
        """
        texts = list(decision.get("licenceTexts", []))
        offer = decision.get("sourceOffer")
        if not texts or not offer:
            self.error("decision-file-missing", name,
                       f"the decision for {label} must name licenceTexts and a sourceOffer")
        for relative in texts + ([offer] if offer else []):
            path = self.root / relative
            if not path.is_file():
                self.error("decision-file-missing", name,
                           f"the decision for {label} names {relative}, which does not exist")
                continue
            try:
                incomplete = PLACEHOLDER in path.read_text(encoding="utf-8", errors="replace")
            except OSError:
                incomplete = False
            if incomplete:
                self.incomplete.setdefault(relative, []).append(label)

    def check_incomplete(self) -> None:
        """One finding per decision file that still holds an owner-to-fill-in marker.

        A warning for now; an error under ``--require-counsel``, because a file with open
        fields is not something to ship.
        """
        for relative in sorted(self.incomplete):
            labels = sorted(set(self.incomplete[relative]))
            message = (f"{relative} still contains {PLACEHOLDER}, a field the owner must fill "
                       f"in before a release (named by the decisions for {_listed(labels)})")
            if self.require_counsel:
                self.error("decision-file-incomplete", relative, message)
            else:
                self.warn("decision-file-incomplete", relative, message)

    def _apply_decision(
        self, decision: dict[str, Any], label: str, name: str, *, shipped: bool, provisioned: bool
    ) -> None:
        """Checks that hold for any recorded decision once the component is known to be there."""
        if decision["decision"] in ("separate-process", "replace") and shipped:
            self.error("decision-contradicts-bundle", name,
                       f"the policy says {decision['decision']} for {label}, but it is in the "
                       f"bundle")
        if decision["decision"] == "ship-with-source-offer" and not provisioned:
            self._decision_files(decision, label, name)
        if decision.get("counselReview") == "rejected":
            self.error("counsel-rejected", name, f"counsel rejected the decision for {label}")

    def _judged_by_embedded_entry(
        self, comp: dict[str, Any], parent: dict[str, Any] | None
    ) -> bool:
        """Whether ``comp`` is a policy-identified embedded component the policy still holds.

        Those are judged by ``check_embedded``. One that an older policy put into the SBOM and
        the current policy no longer describes is not: it is judged like any other component.
        """
        if parent is None or property_value(comp, "embedded-policy") != "true":
            return False
        return bool(self._embedded_entries(comp, parent))

    def _embedded_entries(
        self, comp: dict[str, Any], parent: dict[str, Any]
    ) -> list[dict[str, Any]]:
        """The policy's embeddedThirdParty entries for this component inside this parent."""
        wanted = (canonical_name(full_name(parent)), canonical_name(full_name(comp)))
        return [
            e for e in self.policy.embedded
            if (canonical_name(str(e.get("parent", ""))),
                canonical_name(str(e.get("component", "")))) == wanted
        ]

    def _consider(self, comp: dict[str, Any], top: bool, parent: dict[str, Any] | None) -> None:
        if self._judged_by_embedded_entry(comp, parent):
            return
        name, version = full_name(comp), comp.get("version")
        expression = licences_to_expression(comp.get("licenses"))
        unknown = expression in (None, NOASSERTION)
        families = copyleft_families(
            expression, hint=property_value(comp, "licence-declared") if unknown else None
        )
        if not families:
            return
        parent_name = full_name(parent) if parent is not None else None
        key = (name, str(version), parent_name or "")
        if key in self._seen:
            return
        self._seen.add(key)
        provisioned = is_provisioned(comp if top else (parent or comp))
        ecosystem = ecosystem_of(comp) if top else "any"
        decision = self.policy.decision_for(ecosystem, name, version)
        entry: dict[str, Any] = {
            "component": name, "version": version, "ecosystem": ecosystem_of(comp),
            "embeddedIn": parent_name, "provisioned": provisioned,
            "licence": expression, "families": sorted(families),
            "exceptions": expression_exceptions(expression),
            "decision": None, "counselReview": None,
        }
        self.copyleft.append(entry)
        label = _label(name, version) + (f" (embedded in {parent_name})" if parent_name else "")
        if decision is None:
            message = (f"{label} is under {expression or NOASSERTION} "
                       f"({', '.join(sorted(families))}) and THIRD_PARTY/policy.json records no "
                       f"decision: ship-with-source-offer, separate-process or replace")
            if provisioned:
                self.warn("copyleft-without-decision", name, message)
            else:
                self.error("copyleft-without-decision", name, message)
            return
        self.used[id(decision)] = decision
        entry["decision"] = decision["decision"]
        entry["counselReview"] = decision["counselReview"]
        shipped = top and self.inventory is not None and id(comp) in self.in_bundle
        self._apply_decision(decision, label, name, shipped=shipped, provisioned=provisioned)

    def check_copyleft(self) -> None:
        for comp in (c for c in self.tops if self.checked(c)):
            self._consider(comp, True, None)
        for parent, comp in self.nested:
            if comp.get("type") != "file" and self.checked(parent):
                self._consider(comp, False, parent)

    def _embedded_candidates(self) -> list[tuple[str, dict[str, Any], bool]]:
        """``(parent name, policy entry, read from the bundle)`` for every entry that applies.

        With a bundle reading an entry applies when one of the member's real files matches its
        patterns; with only SBOMs it applies when its parent component is listed.
        """
        found: list[tuple[str, dict[str, Any], bool]] = []
        if self.inventory is not None:
            for member in sorted(self.inventory.members.values(), key=lambda m: m.key):
                if member.ecosystem != "application":
                    found += [(member.name, e, True) for e in embedded_for(self.policy, member)]
        else:
            for comp in self.tops:
                if not is_provisioned(comp):
                    stub = Member(f"sbom:{full_name(comp)}", ecosystem_of(comp), full_name(comp),
                                  comp.get("version"))
                    found += [(stub.name, e, False) for e in embedded_for(self.policy, stub)]
        return found

    def check_embedded(self) -> None:
        """Third-party code the policy knows sits inside a bundled package.

        Package metadata does not list it (a DLL a wheel carries for itself, a vendored
        library), so the policy does, with the evidence. It must appear in the SBOM under
        its parent, its licence status is reported, and copyleft needs a decision like any
        other component.
        """
        listed = {(canonical_name(full_name(p)), canonical_name(full_name(c)))
                  for p, c in self.nested}
        parents = {canonical_name(full_name(c)) for c in self.tops}
        for parent_name, entry, from_bundle in self._embedded_candidates():
            name, version = str(entry.get("component")), entry.get("version")
            label = f"{_label(name, version)} (embedded in {parent_name})"
            licence = str(entry.get("licence") or NOASSERTION)
            if canonical_name(parent_name) in parents and (
                (canonical_name(parent_name), canonical_name(name)) not in listed
            ):
                self.error("embedded-component-missing-from-sbom", name,
                           f"{label} is in the bundle but the SBOM does not list it under "
                           f"{parent_name}; regenerate the SBOM with the current policy")
            if normalise_licence(str(entry.get("licence") or "")) is None:
                self.error("embedded-licence-unknown", name,
                           f"{label} is handed out, and the policy's entry for it names no "
                           f"licence; read its licence text and record it, or stop shipping it")
            elif entry.get("status") != "verified":
                self.warn("embedded-licence-unverified", name,
                          f"{label}: licence {licence} is {entry.get('status', 'unverified')}, "
                          f"not read from a licence file in the package")
            declared = str(entry.get("declared", "")).strip() or None
            families = copyleft_families(entry.get("licence"), hint=declared)
            if not families:
                continue
            valid = entry.get("decision") in VALID_DECISIONS
            self.copyleft.append({
                "component": name, "version": version, "ecosystem": "embedded",
                "embeddedIn": parent_name, "provisioned": False, "licence": licence,
                "families": sorted(families), "exceptions": expression_exceptions(licence),
                "decision": entry.get("decision") if valid else None,
                "counselReview": entry.get("counselReview") if valid else None,
            })
            if not valid:
                self.error("copyleft-without-decision", name,
                           f"{label} is under {licence} ({', '.join(sorted(families))}) and has "
                           f"no valid decision in embeddedThirdParty")
                continue
            self.used[id(entry)] = entry
            self._apply_decision(entry, label, name, shipped=from_bundle, provisioned=False)

    def check_counsel(self) -> list[str]:
        pending = sorted({str(d.get("component")) for d in self.used.values()
                          if d.get("counselReview") != "approved"})
        for name in pending:
            message = f"counsel has not approved the decision for {name}"
            if self.require_counsel:
                self.error("counsel-review-pending", name, message)
            else:
                self.warn("counsel-review-pending", name, message)
        return pending

    def report(self, bundle: dict[str, Any], pending: list[str]) -> dict[str, Any]:
        self.copyleft.sort(key=lambda e: (str(e["component"]).lower(), str(e["version"])))
        self.findings.sort(key=_order)
        self.warnings.sort(key=_order)
        return {
            "tool": "check_bundle_vs_sbom.py",
            "toolVersion": TOOL_VERSION,
            "status": "failed" if self.findings else "passed",
            "exitCode": 1 if self.findings else 0,
            "bundle": bundle,
            "sboms": self.sboms,
            "findings": self.findings,
            "warnings": self.warnings,
            "copyleft": self.copyleft,
            "legal": {
                "counselReviewComplete": not pending,
                "pendingCounselReview": pending,
                "complianceClaimAllowed": False,
                "note": "This gate checks that the bundle, the SBOM and the recorded decisions "
                        "agree. It does not establish that the decisions satisfy any licence; "
                        "that is a question for counsel.",
            },
            "policy": {"file": self.policy.path, "decisions": len(self.policy.decisions),
                       "licenceOverrides": len(self.policy.overrides),
                       "embeddedThirdParty": len(self.policy.embedded),
                       "notShipped": len(self.policy.not_shipped)},
        }


def evaluate(
    boms: list[dict[str, Any]],
    inventory: Inventory | None,
    policy: Policy,
    root: Path,
    *,
    require_counsel: bool = False,
    exe_problems: list[str] | None = None,
    sbom_names: list[str] | None = None,
) -> dict[str, Any]:
    """Compare SBOMs with the bundle and the policy; return the report."""
    gate = _Gate(boms, inventory, policy, root, require_counsel, sbom_names)
    gate.collect()
    bundle = gate.compare_bundle()
    gate.check_executable(exe_problems)
    gate.check_licences()
    gate.check_copyleft()
    gate.check_embedded()
    gate.check_incomplete()
    pending = gate.check_counsel()
    return gate.report(bundle, pending)


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    p.add_argument("--sbom", type=Path, action="append", required=True,
                   help="CycloneDX JSON to check (repeatable: daemon, shell, ...)")
    p.add_argument("--toc", type=Path, help="Analysis-00.toc or the PyInstaller work directory")
    p.add_argument("--exe", type=Path, help="nanomuckd.exe, to prove the TOC describes it")
    p.add_argument("--site-packages", type=Path, action="append", default=[],
                   help="site-packages to read distributions from (default: those the TOC names)")
    p.add_argument("--cargo-metadata", type=Path,
                   help="output of: cargo metadata --format-version 1 --locked --offline")
    p.add_argument("--cargo-lock", type=Path, help="Cargo.lock, for crate checksums")
    p.add_argument("--cargo-include-build", action="store_true",
                   help="count build-time crates as part of the bundle")
    p.add_argument("--npm-lock", type=Path,
                   help="package-lock.json, for the npm packages of the web interface")
    p.add_argument("--installer-components", type=Path, default=DEFAULT_INSTALLER,
                   help="parts of the NSIS installer that are not crates (with --cargo-metadata)")
    p.add_argument("--policy", type=Path, default=DEFAULT_POLICY)
    p.add_argument("--components", type=Path, default=DEFAULT_COMPONENTS)
    p.add_argument("--pyproject", type=Path, default=DEFAULT_PYPROJECT)
    p.add_argument("--root", type=Path, default=REPO,
                   help="repository root that the policy's file paths are relative to")
    p.add_argument("--report", type=Path, help="write the JSON report here")
    p.add_argument("--require-counsel", action="store_true",
                   help="fail while any copyleft decision is not approved by counsel")
    p.add_argument("--json", action="store_true", help="print the JSON report instead of a summary")
    return p.parse_args(argv)


def _bundle_from_toc(args: argparse.Namespace) -> tuple[Inventory, list[str] | None]:
    toc = load_toc(args.toc)
    site_dirs = args.site_packages or discover_site_dirs(e.src for e in toc.entries)
    index = SiteIndex(site_dirs)
    if not index.dists:
        raise ValueError("no installed distributions found; pass --site-packages DIR")
    inventory = attribute_toc(toc, index, Rules.load(args.components),
                              read_pyproject(args.pyproject)[0])
    problems = verify_against_executable(toc, args.exe) if args.exe else None
    return inventory, problems


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    boms: list[Any] = []
    for path in args.sbom:
        try:
            boms.append(json.loads(path.read_text(encoding="utf-8")))
        except (OSError, ValueError) as error:
            print(f"error: cannot read SBOM {path}: {error}", file=sys.stderr)
            return 2
    if not args.policy.is_file():
        print(f"error: policy file {args.policy} does not exist; the gate cannot pass without "
              "recorded decisions", file=sys.stderr)
        return 2
    try:
        policy = Policy.load(args.policy)
    except (OSError, ValueError) as error:
        print(f"error: cannot read the policy {args.policy}: {error}", file=sys.stderr)
        return 2

    inventory: Inventory | None = None
    exe_problems: list[str] | None = None
    if args.toc:
        try:
            inventory, exe_problems = _bundle_from_toc(args)
        except ImportError:
            print("error: --exe needs PyInstaller installed in this Python", file=sys.stderr)
            return 2
        except (OSError, ValueError, SyntaxError) as error:
            print(f"error: cannot read the bundle: {error}", file=sys.stderr)
            return 2
    if args.cargo_metadata:
        try:
            crates = inventory_from_cargo_metadata(
                json.loads(args.cargo_metadata.read_text(encoding="utf-8")),
                cargo_checksums(args.cargo_lock),
                include_build=args.cargo_include_build,
            )
        except (OSError, ValueError, KeyError) as error:
            print(f"error: cannot read cargo metadata: {error}", file=sys.stderr)
            return 2
        for member in installer_members(args.installer_components):
            crates.add(member)
        if inventory is None:
            inventory = crates
            inventory.app = None
        else:
            inventory.members.update(crates.members)
            inventory.source = "toc+cargo-metadata"
    if args.npm_lock:
        try:
            packages, problems = shipped_members(
                json.loads(args.npm_lock.read_text(encoding="utf-8")))
        except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
            print(f"error: cannot read the npm lockfile: {error}", file=sys.stderr)
            return 2
        if inventory is None:
            inventory = Inventory()
        for package in packages:
            inventory.add(package)
        inventory.problems += problems
        inventory.source = "+".join(filter(None, [inventory.source, "npm-lock"]))

    report = evaluate(
        boms, inventory, policy, args.root,
        require_counsel=args.require_counsel, exe_problems=exe_problems,
        sbom_names=[p.name for p in args.sbom],
    )
    text = dumps(report)
    if args.report:
        write_text(args.report, text)
    if args.json:
        sys.stdout.buffer.write(text.encode("utf-8"))
    else:
        print(f"{report['status'].upper()}: {len(report['findings'])} findings, "
              f"{len(report['warnings'])} warnings, {len(report['copyleft'])} copyleft "
              f"components", file=sys.stderr)
        for finding in report["findings"]:
            print(f"  error   [{finding['id']}] {finding['component']}: {finding['message']}",
                  file=sys.stderr)
        for finding in report["warnings"]:
            print(f"  warning [{finding['id']}] {finding['component']}: {finding['message']}",
                  file=sys.stderr)
        print("  legal: counsel review "
              + ("complete" if report["legal"]["counselReviewComplete"] else "NOT complete")
              + "; this gate does not establish compliance", file=sys.stderr)
    return int(report["exitCode"])


if __name__ == "__main__":
    sys.exit(main())
