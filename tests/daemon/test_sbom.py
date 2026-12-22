"""INS-3: licence closure and the SBOM of what is packaged (scripts/sbom).

Four tools and one gate, all read-only and deterministic:

* ``bundle_sbom.py``: CycloneDX 1.5 of what PyInstaller packed into nanomuckd.exe (from its
  analysis TOC) or, without a build, of the runtime dependency closure of pyproject.toml.
* ``cargo_sbom.py``: the Rust crates of the shell, from ``cargo metadata``, plus the installer.
* ``tool_inventory.py``: the tools and PDKs that are provisioned, not shipped.
* ``check_bundle_vs_sbom.py``: the gate: bundle, SBOM, licences and the copyleft policy must agree.
  It also reads the npm packages of the web interface from a lockfile and compares them with the
  list of ``npm_sbom.py`` (whose own tests are in ``test_release_assets.py``).

The tests run on a small fake world (``fixtures/sbom``: fake dist-info trees, a fake PyInstaller
TOC, a fake ``cargo metadata``) and on the checked-in data of the repository. Nothing here builds
or installs anything. The CycloneDX 1.5 JSON schema is vendored under ``fixtures/sbom/schema`` so
the generated documents are validated against the specification itself, offline.
"""

from __future__ import annotations

import ast
import base64
import copy
import hashlib
import importlib.metadata
import json
import platform
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[2]
SBOM_DIR = ROOT / "scripts" / "sbom"
FX = Path(__file__).resolve().parent / "fixtures" / "sbom"
THIRD_PARTY = ROOT / "THIRD_PARTY"

if str(SBOM_DIR) not in sys.path:
    sys.path.insert(0, str(SBOM_DIR))

import bundle_sbom  # noqa: E402
import cargo_sbom  # noqa: E402
import check_bundle_vs_sbom  # noqa: E402
import npm_sbom  # noqa: E402
import sbomlib  # noqa: E402
import tool_inventory  # noqa: E402

# ---------------------------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------------------------

BUNDLE_ARGS = [
    "--toc", FX / "pyinstaller", "--site-packages", FX / "site-packages",
    "--pyproject", FX / "fixture-pyproject.toml", "--policy", FX / "policy.json",
    "--components", FX / "components.json",
]


def read(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path: Path, data: Any) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2), encoding="utf-8")
    return path


def run(main: Any, *args: object) -> int:
    return int(main([str(a) for a in args]))


def by_name(bom: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {c["name"]: c for c in bom["components"]}


def licence_of(comp: dict[str, Any]) -> str | None:
    return sbomlib.licences_to_expression(comp.get("licenses"))


def prop(comp: dict[str, Any], name: str) -> str | None:
    return sbomlib.property_value(comp, name)


@pytest.fixture(scope="module")
def world(tmp_path_factory: pytest.TempPathFactory) -> dict[str, Any]:
    """The fake world's four SBOMs, generated once through the command-line entry points."""
    out = tmp_path_factory.mktemp("sbom-world")
    assert run(bundle_sbom.main, *BUNDLE_ARGS, "--output", out / "bundle.json") == 0
    assert run(
        cargo_sbom.main, "--metadata-file", FX / "cargo" / "metadata.json",
        "--lock", FX / "cargo" / "Cargo.lock",
        "--installer-components", FX / "cargo" / "installer-components.json",
        "--policy", FX / "policy.json", "--output", out / "shell.json",
    ) == 0
    assert run(
        tool_inventory.main, "--data", FX / "provisioned.json", "--manifest", FX / "toolchains",
        "--pyproject", FX / "fixture-pyproject.toml", "--policy", FX / "policy.json",
        "--output", out / "tools.json",
    ) == 0
    assert run(
        bundle_sbom.main, "--from-environment", "--site-packages", FX / "site-packages",
        "--pyproject", FX / "fixture-pyproject.toml", "--policy", FX / "policy.json",
        "--components", FX / "components.json", "--output", out / "env.json",
    ) == 0
    return {
        "dir": out,
        "bundle": read(out / "bundle.json"),
        "shell": read(out / "shell.json"),
        "tools": read(out / "tools.json"),
        "env": read(out / "env.json"),
    }


def gate(
    tmp_path: Path,
    world: dict[str, Any],
    *,
    mutate: Any = None,
    policy: dict[str, Any] | None = None,
    root: Path = FX,
    toc: Path | None = FX / "pyinstaller",
    bundle: bool = True,
    only: tuple[str, ...] = ("bundle", "shell", "tools"),
    extra: tuple[object, ...] = (),
) -> tuple[int, dict[str, Any]]:
    """Run the gate on (a mutated copy of) the world's SBOMs; return exit code and report."""
    boms = {name: copy.deepcopy(world[name]) for name in only}
    if mutate is not None:
        mutate(boms)
    args: list[object] = []
    for name, doc in boms.items():
        args += ["--sbom", write_json(tmp_path / f"{name}.json", doc)]
    policy_path = write_json(tmp_path / "policy.json", policy or read(FX / "policy.json"))
    report_path = tmp_path / "report.json"
    args += ["--policy", policy_path, "--root", root, "--report", report_path]
    if bundle:
        args += [
            "--toc", toc, "--site-packages", FX / "site-packages",
            "--pyproject", FX / "fixture-pyproject.toml", "--components", FX / "components.json",
            "--cargo-metadata", FX / "cargo" / "metadata.json",
            "--cargo-lock", FX / "cargo" / "Cargo.lock",
            "--installer-components", FX / "cargo" / "installer-components.json",
        ]
    code = run(check_bundle_vs_sbom.main, *args, *extra)
    return code, read(report_path)


def finding_ids(report: dict[str, Any], key: str = "findings") -> set[tuple[str, str]]:
    return {(f["id"], f["component"]) for f in report[key]}


def finding_rules(report: dict[str, Any], key: str = "findings") -> set[str]:
    return {f["id"] for f in report[key]}


def policy() -> dict[str, Any]:
    return copy.deepcopy(read(FX / "policy.json"))


def top(bom: dict[str, Any], name: str) -> dict[str, Any]:
    return next(c for c in bom["components"] if c["name"] == name)


def toc_without(folder: Path, fragment: str) -> Path:
    """A copy of the fixture TOC without the entries whose destination contains ``fragment``."""
    data = ast.literal_eval((FX / "pyinstaller" / "Analysis-00.toc").read_text(encoding="utf-8"))

    def prune(item: Any) -> Any:
        if isinstance(item, tuple):
            return tuple(prune(x) for x in item)
        if isinstance(item, list):
            return [
                prune(x) for x in item
                if not (isinstance(x, tuple) and len(x) == 3 and fragment in x[0])
            ]
        return item

    folder.mkdir(parents=True)
    (folder / "Analysis-00.toc").write_text(repr(prune(data)), encoding="utf-8")
    return folder


def squash(text: str) -> str:
    """Text with every run of whitespace collapsed, so a test does not depend on line wrapping."""
    return " ".join(text.split())


CLAIM = re.compile(r"\b(?:is|are|be|been|fully|now|remains?)\s+compliant\b", re.IGNORECASE)


# ---------------------------------------------------------------------------------------------
# SPDX normalisation
# ---------------------------------------------------------------------------------------------

NORMALISATION = [
    # plain identifiers and common spellings
    ("MIT", "MIT"),
    ("MIT License", "MIT"),
    ("The MIT License", "MIT"),
    ("Expat", "MIT"),
    ("Apache-2.0", "Apache-2.0"),
    ("apache-2.0", "Apache-2.0"),
    ("Apache 2.0", "Apache-2.0"),
    ("Apache License, Version 2.0", "Apache-2.0"),
    ("Apache Software License", "Apache-2.0"),
    ("BSD-3-Clause", "BSD-3-Clause"),
    ("BSD 3-Clause", "BSD-3-Clause"),
    ("New BSD License", "BSD-3-Clause"),
    ("BSD 3-Clause License\n\nCopyright (c) 2014, Someone", "BSD-3-Clause"),
    ("Simplified BSD License", "BSD-2-Clause"),
    ("ISC License (ISCL)", "ISC"),
    ("PSF", "PSF-2.0"),
    ("Python Software Foundation License", "PSF-2.0"),
    ("The Unlicense (Unlicense)", "Unlicense"),
    ("Public Domain", "LicenseRef-Public-Domain"),
    # expressions, including the slash spelling that crates use
    ("MIT/Apache-2.0", "MIT OR Apache-2.0"),
    ("Apache-2.0 / MIT", "Apache-2.0 OR MIT"),
    ("(MIT OR Apache-2.0) AND Unicode-3.0", "(MIT OR Apache-2.0) AND Unicode-3.0"),
    ("MIT AND (Apache-2.0 OR BSD-2-Clause)", "MIT AND (Apache-2.0 OR BSD-2-Clause)"),
    ("GPL-2.0-or-later WITH Bootloader-exception", "GPL-2.0-or-later WITH Bootloader-exception"),
    # deprecated identifiers become the precise ones
    ("GPL-3.0", "GPL-3.0-only"),
    ("GPL-3.0+", "GPL-3.0-or-later"),
    ("GPL-2.0+", "GPL-2.0-or-later"),
    ("LGPL-2.1", "LGPL-2.1-only"),
    ("LGPL-2.1+", "LGPL-2.1-or-later"),
    # trove-classifier and metadata spellings of the copyleft families
    ("GPLv3", "GPL-3.0-only"),
    ("GPLv3+", "GPL-3.0-or-later"),
    ("GPL v2+", "GPL-2.0-or-later"),
    ("GNU General Public License v3 (GPLv3)", "GPL-3.0-only"),
    ("LGPLv3", "LGPL-3.0-only"),
    ("GNU Lesser General Public License v3 or later (LGPLv3+)", "LGPL-3.0-or-later"),
    ("Mozilla Public License 2.0 (MPL 2.0)", "MPL-2.0"),
    (
        "GPLv2-or-later with a special exception which allows to use PyInstaller to build and "
        "distribute non-free programs (including commercial ones)",
        "GPL-2.0-or-later WITH Bootloader-exception",
    ),
]

NOT_RECOGNISED = [
    "BSD",  # which clauses? the text cannot say
    "BSD License",
    "Proprietary",
    "UNKNOWN",
    "",
    "   ",
    "NOASSERTION",
    "MIT AND",
    "MIT OR (Apache-2.0",
    "MIT WITH",
    "FooBar-1.0",
]


@pytest.mark.parametrize(("raw", "expected"), NORMALISATION)
def test_spdx_normalisation_table(raw: str, expected: str) -> None:
    result = sbomlib.normalise_licence(raw)
    assert result is not None, raw
    assert result.expression == expected


@pytest.mark.parametrize("raw", NOT_RECOGNISED)
def test_unrecognised_licences_stay_unknown(raw: str) -> None:
    """Unknown stays unknown: an ambiguous or invalid text is never guessed into an identifier."""
    assert sbomlib.normalise_licence(raw) is None


def test_licence_text_is_recognised_only_when_unambiguous() -> None:
    mit = "Permission is hereby granted, free of charge, to any person obtaining a copy of this"
    assert sbomlib.detect_licence_text(mit) == "MIT"
    gpl = mit + "\nGNU General Public License"
    assert sbomlib.detect_licence_text(gpl) is None  # a GPL text cannot say 'only' or 'or later'
    assert sbomlib.detect_licence_text("all rights reserved") is None


COPYLEFT = [
    ("MIT", set()),
    ("GPL-3.0-or-later", {"GPL"}),
    ("LGPL-2.1-or-later", {"LGPL"}),
    ("AGPL-3.0-only", {"AGPL"}),
    ("MPL-2.0", {"MPL"}),
    ("EPL-2.0", {"EPL"}),
    ("EUPL-1.2", {"EUPL"}),
    ("CC-BY-SA-4.0", {"CC-BY-SA"}),
    ("CPL-1.0", {"CPL"}),
    ("CDDL-1.0", {"CDDL"}),
    ("MIT OR GPL-3.0-only", set()),  # the recipient may take the permissive side
    ("MIT AND GPL-3.0-only", {"GPL"}),
    ("Apache-2.0 AND GPL-2.0-only", {"GPL"}),
    ("GPL-2.0-only OR GPL-3.0-only", {"GPL"}),
    ("LGPL-3.0-only OR Artistic-2.0", set()),
    ("GPL-2.0-or-later WITH Bootloader-exception", {"GPL"}),  # an exception never removes a family
    ("Apache-2.0 WITH LLVM-exception", set()),
    ("LicenseRef-Foo-GPL", {"GPL"}),
    ("LicenseRef-Microsoft-Distributable-Code", set()),
    ("GNU General Public License v3", {"GPL"}),  # unparsable text: classified by its wording
    ("NOASSERTION", set()),
]


@pytest.mark.parametrize(("expression", "families"), COPYLEFT)
def test_copyleft_family_table(expression: str, families: set[str]) -> None:
    assert set(sbomlib.copyleft_families(expression)) == families


def test_copyleft_hint_catches_unknown_licences_that_look_copyleft() -> None:
    assert set(sbomlib.copyleft_families("NOASSERTION", hint="GPL-style (NOTICE)")) == {"GPL"}
    lesser = sbomlib.copyleft_families(None, hint="GNU Lesser General Public License")
    assert set(lesser) == {"LGPL"}
    affero = sbomlib.copyleft_families(None, hint="GNU Affero General Public Licence v3")
    assert set(affero) == {"AGPL"}
    assert set(sbomlib.copyleft_families(None, hint="Mozilla Public License 2.0")) == {"MPL"}
    assert set(sbomlib.copyleft_families(None, hint="plain MIT text")) == set()
    assert sbomlib.expression_exceptions("GPL-2.0-or-later WITH Bootloader-exception") == [
        "Bootloader-exception"
    ]


def test_purl_is_percent_encoded() -> None:
    assert sbomlib.purl("pypi", "Foo_Bar.baz", "1.0+cu118") == "pkg:pypi/foo-bar-baz@1.0%2Bcu118"
    assert sbomlib.purl("generic", "sky130A", "open_pdks 8afc") == (
        "pkg:generic/sky130A@open_pdks%208afc"
    )
    assert sbomlib.purl("cargo", "serde", None) == "pkg:cargo/serde"


# ---------------------------------------------------------------------------------------------
# Licence of an installed distribution (the fake dist-info trees)
# ---------------------------------------------------------------------------------------------

DIST_LICENCES = {
    "alpha": ("MIT", "metadata:License-Expression"),
    "beta": ("Apache-2.0", "metadata:License"),
    "gamma-copyleft": ("GPL-3.0-or-later", "metadata:License-Expression"),
    "hookspack": ("Apache-2.0 AND GPL-2.0-only", "metadata:classifier(multiple)"),
    "epsilon": ("MIT", "licence-file-text"),
    "delta": ("NOASSERTION", "none"),
}


def test_distribution_licence_resolution_order() -> None:
    index = sbomlib.SiteIndex([FX / "site-packages"])
    assert {"alpha", "beta", "gamma-copyleft", "hookspack", "delta", "epsilon"} <= set(index.dists)
    for name, (expression, source) in DIST_LICENCES.items():
        found = sbomlib.resolve_dist_licence(index.dists[name])
        assert (found.expression, found.source) == (expression, source), name


def test_site_index_owns_files_by_record_and_top_level() -> None:
    index = sbomlib.SiteIndex([FX / "site-packages"])
    assert index.owner_of(["gamma_copyleft", "libfoo.dll"]) == "gamma-copyleft"
    assert index.owner_of(["alpha-1.0.dist-info", "METADATA"]) == "alpha"
    assert index.owner_of(["nobody", "__init__.py"]) is None


# ---------------------------------------------------------------------------------------------
# bundle_sbom.py: from PyInstaller's analysis output
# ---------------------------------------------------------------------------------------------

EXPECTED_BUNDLE = {
    "alpha": ("1.0", "MIT"),
    "beta": ("2.1", "Apache-2.0"),
    "cpython": ("3.13.15", "PSF-2.0"),
    "extrapkg": ("1.0", "BSD-3-Clause"),
    "gamma-copyleft": ("3.0", "GPL-3.0-or-later"),
    "hookspack": ("1.0", "Apache-2.0"),
    "microsoft-vc-runtime": (None, "LicenseRef-Microsoft-Distributable-Code"),
    "winonly": ("1.0", "MIT"),
}


def test_bundle_sbom_lists_exactly_what_the_toc_packs(world: dict[str, Any]) -> None:
    bom = world["bundle"]
    got = {c["name"]: (c.get("version"), licence_of(c)) for c in bom["components"]}
    assert got == EXPECTED_BUNDLE
    root = bom["metadata"]["component"]
    assert (root["name"], root["version"], licence_of(root)) == (
        "fixture-daemon", "1.0.0", "Apache-2.0"
    )
    # never listed: installed but not packed (the dev tool, the licence-less ones)
    assert not {"devtool", "delta", "epsilon"} & set(got)
    assert prop(top(bom, "alpha"), "distribution") == "bundled in nanomuckd.exe"
    assert top(bom, "alpha")["purl"] == "pkg:pypi/alpha@1.0"
    props = {p["name"]: p["value"] for p in bom["metadata"]["properties"]}
    assert props["nanomuck:bundle-source"] == "toc"
    assert props["nanomuck:python-version"] == "3.13.15"
    assert props["nanomuck:unattributed-files"] == "0"
    assert props["nanomuck:exe-matches-toc"] == "unchecked"


def test_bundle_sbom_lists_native_libraries_with_hashes(world: dict[str, Any]) -> None:
    gamma = top(world["bundle"], "gamma-copyleft")
    files = {c["name"]: c for c in gamma["components"] if c["type"] == "file"}
    assert set(files) == {"gamma_copyleft/libfoo.dll", "gamma_copyleft/native.dll"}
    native = files["gamma_copyleft/native.dll"]
    expected = hashlib.sha256((FX / "site-packages/gamma_copyleft/native.dll").read_bytes())
    assert native["hashes"] == [{"alg": "SHA-256", "content": expected.hexdigest()}]
    assert prop(native, "record-hash-matches") == "true"
    # the fake wheel's RECORD carries a wrong hash for beta's extension: the SBOM says so
    pyd = top(world["bundle"], "beta")["components"][0]
    assert pyd["name"] == "beta/_speedups.pyd"
    assert prop(pyd, "record-hash-matches") == "false"
    # the runtime's DLLs are listed under the component that owns them
    assert [c["name"] for c in top(world["bundle"], "cpython")["components"]] == ["python313.dll"]
    assert [c["name"] for c in top(world["bundle"], "microsoft-vc-runtime")["components"]] == [
        "VCRUNTIME140.dll"
    ]


def test_licence_sources_are_recorded(world: dict[str, Any]) -> None:
    bom = world["bundle"]
    assert prop(top(bom, "beta"), "licence-source") == "metadata:License"
    assert prop(top(bom, "beta"), "licence-declared") == "Apache License, Version 2.0"
    assert prop(top(bom, "cpython"), "licence-source") == "rule:verified-from-file"
    assert prop(top(bom, "microsoft-vc-runtime"), "licence-source") == "rule:stated"
    hooks = top(bom, "hookspack")
    assert prop(hooks, "licence-source") == "policy-override"
    assert prop(hooks, "licence-declared") == "Apache-2.0 AND GPL-2.0-only"
    assert prop(top(bom, "gamma-copyleft"), "copyleft") == "GPL"
    assert prop(top(bom, "alpha"), "copyleft") is None


def test_policy_identified_embedded_library_is_listed_under_its_parent(
    world: dict[str, Any],
) -> None:
    gamma = top(world["bundle"], "gamma-copyleft")
    libs = [c for c in gamma["components"] if c["type"] == "library"]
    assert [(c["name"], c["version"], licence_of(c)) for c in libs] == [
        ("libfoo", "1.2", "LGPL-2.1-or-later")
    ]
    assert prop(libs[0], "embedded-policy") == "true"
    assert prop(libs[0], "licence-status") == "stated"
    assert prop(libs[0], "copyleft") == "LGPL"


def test_override_applies_only_while_every_bundled_file_matches(
    tmp_path: Path,
) -> None:
    """hookspack is GPL in general; only its runtime hook is Apache-2.0 and only that is packed."""
    extra = tmp_path / "toc"
    shutil.copytree(FX / "pyinstaller", extra)
    (extra / "Analysis-01.toc").write_text(
        "[('hook-y', 'C:\\\\b\\\\.venv\\\\Lib\\\\site-packages\\\\hookspack\\\\hooks\\\\hook-y.py',"
        " 'PYSOURCE')]",
        encoding="utf-8",
    )
    args = [a if a != FX / "pyinstaller" else extra for a in BUNDLE_ARGS]
    assert run(bundle_sbom.main, *args, "--output", tmp_path / "wide.json") == 0
    hooks = top(read(tmp_path / "wide.json"), "hookspack")
    assert licence_of(hooks) == "Apache-2.0 AND GPL-2.0-only"  # the override switched itself off
    assert prop(hooks, "licence-source") == "metadata:classifier(multiple)"


def test_bundle_sbom_is_deterministic_sorted_and_has_no_clock(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    one, two = tmp_path / "one.json", tmp_path / "two.json"
    assert run(bundle_sbom.main, *BUNDLE_ARGS, "--output", one) == 0
    assert run(bundle_sbom.main, *BUNDLE_ARGS, "--output", two) == 0
    assert one.read_bytes() == two.read_bytes()
    assert one.read_bytes() == (world["dir"] / "bundle.json").read_bytes()
    text = one.read_text(encoding="utf-8")
    assert "\r" not in text
    assert text.endswith("}\n")
    bom = json.loads(text)
    assert text == json.dumps(bom, indent=2, sort_keys=True, ensure_ascii=False) + "\n"
    assert "timestamp" not in bom["metadata"]
    names = [c["name"].lower() for c in bom["components"]]
    assert names == sorted(names)
    refs = [d["ref"] for d in bom["dependencies"]]
    assert refs == sorted(refs)
    assert bom["serialNumber"].startswith("urn:uuid:")


def test_timestamp_is_the_only_clock_and_only_when_asked(tmp_path: Path) -> None:
    plain, stamped = tmp_path / "plain.json", tmp_path / "stamped.json"
    assert run(bundle_sbom.main, *BUNDLE_ARGS, "--output", plain) == 0
    stamp = "2026-11-23T12:00:00Z"
    assert run(bundle_sbom.main, *BUNDLE_ARGS, "--timestamp", stamp, "--output", stamped) == 0
    a, b = read(plain), read(stamped)
    assert b["metadata"]["timestamp"] == stamp
    del b["metadata"]["timestamp"]
    b["serialNumber"] = a["serialNumber"]  # the serial number is a hash of the content
    assert a == b


GENERATORS = {
    "environment": (bundle_sbom, [
        "--from-environment", "--site-packages", FX / "site-packages",
        "--pyproject", FX / "fixture-pyproject.toml", "--policy", FX / "policy.json",
        "--components", FX / "components.json"]),
    "shell": (cargo_sbom, [
        "--metadata-file", FX / "cargo" / "metadata.json", "--lock", FX / "cargo" / "Cargo.lock",
        "--installer-components", FX / "cargo" / "installer-components.json",
        "--policy", FX / "policy.json"]),
    "tools": (tool_inventory, [
        "--data", FX / "provisioned.json", "--manifest", FX / "toolchains",
        "--pyproject", FX / "fixture-pyproject.toml", "--policy", FX / "policy.json"]),
}


@pytest.mark.parametrize("which", sorted(GENERATORS))
def test_every_generator_is_deterministic_sorted_and_clockless(tmp_path: Path, which: str) -> None:
    module, args = GENERATORS[which]
    one, two, stamped = tmp_path / "1.json", tmp_path / "2.json", tmp_path / "3.json"
    assert run(module.main, *args, "--output", one) == 0
    assert run(module.main, *args, "--output", two) == 0
    assert one.read_bytes() == two.read_bytes()
    bom = read(one)
    assert "timestamp" not in bom["metadata"]
    names = [c["name"].lower() for c in bom["components"]]
    assert names == sorted(names)
    assert list(bom) == sorted(bom)  # keys are written sorted
    stamp = "2026-11-23T12:00:00+01:00"
    assert run(module.main, *args, "--timestamp", stamp, "--output", stamped) == 0
    assert read(stamped)["metadata"]["timestamp"] == stamp
    assert run(module.main, *args, "--timestamp", "tomorrow") == 2


def test_bad_timestamp_is_refused(capsys: pytest.CaptureFixture[str]) -> None:
    assert run(bundle_sbom.main, *BUNDLE_ARGS, "--timestamp", "yesterday") == 2
    assert "ISO 8601" in capsys.readouterr().err


def test_toc_is_parsed_never_executed(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    marker = tmp_path / "executed.txt"
    evil = tmp_path / "toc"
    evil.mkdir()
    code = f"__import__('pathlib').Path({str(marker)!r}).write_text('x')"
    (evil / "Analysis-00.toc").write_text(code, encoding="utf-8")
    args = [a if a != FX / "pyinstaller" else evil for a in BUNDLE_ARGS]
    assert run(bundle_sbom.main, *args, "--output", tmp_path / "out.json") == 2
    assert not marker.exists()
    assert "cannot read the PyInstaller TOC" in capsys.readouterr().err


def test_missing_toc_and_missing_site_packages_are_errors(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    empty = tmp_path / "empty"
    empty.mkdir()
    args = [a if a != FX / "pyinstaller" else empty for a in BUNDLE_ARGS]
    assert run(bundle_sbom.main, *args) == 2
    nowhere = [a if a != FX / "site-packages" else tmp_path / "nowhere" for a in BUNDLE_ARGS]
    assert run(bundle_sbom.main, *nowhere) == 2
    assert "no installed distributions" in capsys.readouterr().err


def test_executable_that_the_toc_does_not_describe_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(
        bundle_sbom, "verify_against_executable",
        lambda toc, exe: ["in the executable, not in the TOC: stale/file.dll"],
    )
    exe = tmp_path / "nanomuckd.exe"
    exe.write_bytes(b"not an executable")
    out = tmp_path / "out.json"
    assert run(bundle_sbom.main, *BUNDLE_ARGS, "--exe", exe, "--output", out) == 2
    assert "does not describe nanomuckd.exe" in capsys.readouterr().err
    assert run(bundle_sbom.main, *BUNDLE_ARGS, "--exe", exe, "--allow-exe-mismatch",
               "--output", out) == 0
    props = {p["name"]: p["value"] for p in read(out)["metadata"]["properties"]}
    assert props["nanomuck:exe-matches-toc"] == "false"
    monkeypatch.setattr(bundle_sbom, "verify_against_executable", lambda toc, exe: [])
    assert run(bundle_sbom.main, *BUNDLE_ARGS, "--exe", exe, "--output", out) == 0
    props = {p["name"]: p["value"] for p in read(out)["metadata"]["properties"]}
    assert props["nanomuck:exe-matches-toc"] == "true"


def test_wheel_hashes_from_json_and_requirements_files(tmp_path: Path) -> None:
    sha_a, sha_b = "a" * 64, "b" * 64
    assert sbomlib.parse_wheel_hashes(json.dumps({"Alpha==1.0": [sha_a.upper()]})) == {
        "alpha==1.0": [sha_a]
    }
    pip = (
        f"alpha==1.0 \\\n    --hash=sha256:{sha_a} \\\n    --hash=sha256:{sha_b}\n"
        f"beta[extra]==2.1 --hash=sha256:{sha_b} ; python_version >= '3.9'\n"
    )
    parsed = sbomlib.parse_wheel_hashes(pip)
    assert parsed == {"alpha==1.0": [sha_a, sha_b], "beta==2.1": [sha_b]}
    hashes = tmp_path / "hashes.txt"
    hashes.write_text(pip, encoding="utf-8")
    out = tmp_path / "out.json"
    assert run(bundle_sbom.main, *BUNDLE_ARGS, "--wheel-hashes", hashes, "--output", out) == 0
    bom = read(out)
    assert top(bom, "beta")["hashes"] == [{"alg": "SHA-256", "content": sha_b}]
    alpha = top(bom, "alpha")  # two candidate wheels: no single hash is claimed
    assert "hashes" not in alpha
    assert prop(alpha, "wheel-hash-candidates") == f"{sha_a},{sha_b}"


def test_licence_files_are_copied_byte_for_byte(tmp_path: Path) -> None:
    out = tmp_path / "licences"
    assert run(bundle_sbom.main, *BUNDLE_ARGS, "--licence-dir", out,
               "--python-license", FX / "SOURCE_OFFER.txt", "--output", tmp_path / "b.json") == 0
    source = FX / "site-packages/gamma_copyleft-3.0.dist-info/licenses/LICENSE"
    copied = out / "python" / "gamma-copyleft-3.0" / "LICENSE"
    assert copied.read_bytes() == source.read_bytes()
    index = read(out / "INDEX.json")["licenceFiles"]
    entry = next(e for e in index if e["component"] == "gamma-copyleft")
    assert entry["files"][0]["sha256"] == hashlib.sha256(source.read_bytes()).hexdigest()
    assert any(e["component"] == "cpython" for e in index)


def test_a_licence_file_that_points_outside_the_dist_info_is_never_read(tmp_path: Path) -> None:
    """License-File is metadata a package writes; '../' must not make the tool copy other files."""
    site = tmp_path / "site"
    dist = site / "sneaky-1.0.dist-info"
    dist.mkdir(parents=True)
    (site / "secret.txt").write_text("not a licence", encoding="utf-8")
    (dist / "LICENSE").write_text("MIT License (fixture)", encoding="utf-8")
    (dist / "METADATA").write_text(
        "Metadata-Version: 2.4\nName: sneaky\nVersion: 1.0\n"
        "License-File: ../secret.txt\nLicense-File: LICENSE\n", encoding="utf-8")
    info = sbomlib.read_dist_info(dist)
    assert info is not None
    assert [p.name for p in info.licence_file_paths()] == ["LICENSE"]


def test_embedded_sbom_of_a_wheel_is_carried_into_the_component(tmp_path: Path) -> None:
    """PEP 770: wheels that carry their own SBOM (Rust extensions) list their native crates."""
    site = tmp_path / "site"
    dist = site / "rustext-1.0.dist-info"
    (dist / "sboms").mkdir(parents=True)
    (site / "rustext").mkdir()
    (site / "rustext" / "__init__.py").write_text("", encoding="utf-8")
    (dist / "METADATA").write_text(
        "Metadata-Version: 2.4\nName: rustext\nVersion: 1.0\nLicense-Expression: MIT\n",
        encoding="utf-8",
    )
    embedded = {
        "components": [
            {"name": "crate-a", "version": "1.0", "purl": "pkg:cargo/crate-a@1.0",
             "licenses": [{"expression": "MIT/Apache-2.0"}]},
            {"name": "crate-b", "version": "2.0", "licenses": [{"license": {"name": "Mystery"}}]},
        ]
    }
    (dist / "sboms" / "rustext.cdx.json").write_text(json.dumps(embedded), encoding="utf-8")
    (dist / "RECORD").write_text(
        "rustext/__init__.py,,\nrustext-1.0.dist-info/METADATA,,\n"
        "rustext-1.0.dist-info/sboms/rustext.cdx.json,,\nrustext-1.0.dist-info/RECORD,,\n",
        encoding="utf-8",
    )
    info = sbomlib.read_dist_info(dist)
    assert info is not None
    nested = sbomlib.embedded_components(info, "pkg:pypi/rustext@1.0")
    assert [(c["name"], licence_of(c)) for c in nested] == [
        ("crate-a", "MIT OR Apache-2.0"), ("crate-b", "NOASSERTION")
    ]
    assert prop(nested[1], "licence-declared") == "Mystery"
    assert prop(nested[0], "embedded-in") == "rustext"


# ---------------------------------------------------------------------------------------------
# bundle_sbom.py --from-environment
# ---------------------------------------------------------------------------------------------


def test_from_environment_resolves_the_runtime_closure_only(world: dict[str, Any]) -> None:
    got = {c["name"]: c.get("version") for c in world["env"]["components"]}
    assert got == {
        "alpha": "1.0", "beta": "2.1", "extrapkg": "1.0", "gamma-copyleft": "3.0",
        "winonly": "1.0", "cpython": platform.python_version(),
    }
    assert not {"devtool", "hookspack", "delta", "epsilon"} & set(got)
    props = {p["name"]: p["value"] for p in world["env"]["metadata"]["properties"]}
    assert props["nanomuck:bundle-source"] == "environment"
    assert props["nanomuck:target-platform"] == "win32"
    assert prop(top(world["env"], "alpha"), "bundle-evidence") == "record"
    assert prop(top(world["env"], "cpython"), "bundle-evidence") == "assumed"


def environment(tmp_path: Path, *args: object) -> tuple[int, dict[str, Any] | None]:
    out = tmp_path / "env.json"
    code = run(
        bundle_sbom.main, "--from-environment", "--site-packages", FX / "site-packages",
        "--pyproject", FX / "fixture-pyproject.toml", "--policy", FX / "policy.json",
        "--components", FX / "components.json", "--output", out, *args,
    )
    return code, (read(out) if out.exists() else None)


def test_environment_markers_follow_the_target_platform(tmp_path: Path) -> None:
    code, windows = environment(tmp_path, "--target", "win32")
    assert code == 0 and windows is not None
    assert "winonly" in by_name(windows)
    code, linux = environment(tmp_path, "--target", "linux")
    assert code == 0 and linux is not None
    assert "winonly" not in by_name(linux)
    assert "extrapkg" in by_name(linux)  # reached through alpha[plus], whatever the platform


def test_environment_dev_extras_are_included_only_when_asked(tmp_path: Path) -> None:
    code, plain = environment(tmp_path)
    assert code == 0 and plain is not None
    assert "devtool" not in by_name(plain)
    code, with_dev = environment(tmp_path, "--extra", "dev", "--extra", "package")
    assert code == 0 and with_dev is not None
    assert {"devtool", "hookspack"} <= set(by_name(with_dev))


def test_environment_that_lacks_a_requirement_is_not_a_truthful_sbom(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    project = tmp_path / "pyproject.toml"
    project.write_text(
        '[project]\nname = "x"\nversion = "1"\nlicense = { text = "MIT" }\n'
        'dependencies = ["alpha", "not-installed-anywhere>=1"]\n',
        encoding="utf-8",
    )
    out = tmp_path / "out.json"
    args = ["--from-environment", "--site-packages", FX / "site-packages", "--pyproject", project,
            "--policy", FX / "policy.json", "--components", FX / "components.json",
            "--output", out]
    assert run(bundle_sbom.main, *args) == 2
    assert "not-installed-anywhere" in capsys.readouterr().err
    assert run(bundle_sbom.main, *args, "--allow-missing") == 0
    assert "alpha" in by_name(read(out))


# ---------------------------------------------------------------------------------------------
# CycloneDX validity
# ---------------------------------------------------------------------------------------------


def schema_validator() -> Any:
    jsonschema = pytest.importorskip("jsonschema")
    referencing = pytest.importorskip("referencing")
    schema_dir = FX / "schema"
    bom_schema = read(schema_dir / "bom-1.5.SNAPSHOT.schema.json")
    base = "http://cyclonedx.org/schema/"
    resources = []
    for name, alias in (("spdx.SNAPSHOT.schema.json", "spdx.schema.json"),
                        ("jsf-0.82.SNAPSHOT.schema.json", "jsf-0.82.schema.json")):
        resource = referencing.Resource.from_contents(read(schema_dir / name))
        resources += [(base + name, resource), (base + alias, resource)]
    registry = referencing.Registry().with_resources(resources)
    return jsonschema.validators.validator_for(bom_schema)(bom_schema, registry=registry)


def test_vendored_schema_is_the_recorded_one() -> None:
    record = read(FX / "schema" / "SOURCES.json")
    for entry in record["files"]:
        data = (FX / "schema" / entry["file"]).read_bytes()
        assert len(data) == entry["bytes"], entry["file"]
        assert hashlib.sha256(data).hexdigest() == entry["sha256"], entry["file"]


@pytest.mark.parametrize("which", ["bundle", "shell", "tools", "env"])
def test_generated_documents_validate_against_the_cyclonedx_1_5_schema(
    world: dict[str, Any], which: str
) -> None:
    validator = schema_validator()
    errors = [f"{'/'.join(map(str, e.absolute_path))}: {e.message[:120]}"
              for e in validator.iter_errors(world[which])]
    assert errors == []
    assert world[which]["specVersion"] == "1.5"
    assert sbomlib.validate_bom(world[which]) == []


def test_the_schema_check_is_not_vacuous(world: dict[str, Any]) -> None:
    validator = schema_validator()
    broken = copy.deepcopy(world["bundle"])
    del broken["specVersion"]
    broken["components"][0]["type"] = "gizmo"
    broken["components"][1]["hashes"] = [{"alg": "SHA-256", "content": "xyz"}]
    messages = [e.message for e in validator.iter_errors(broken)]
    assert len(messages) >= 3


def mutated(world: dict[str, Any], change: Any) -> list[str]:
    bom = copy.deepcopy(world["bundle"])
    change(bom)
    return sbomlib.validate_bom(bom)


def test_own_structural_checks_catch_each_kind_of_damage(world: dict[str, Any]) -> None:
    def drop(key: str) -> Any:
        return lambda bom: bom.pop(key)

    assert mutated(world, drop("bomFormat"))
    assert mutated(world, lambda bom: bom.update(specVersion="1.4"))
    assert mutated(world, lambda bom: bom.update(version=0))
    assert mutated(world, lambda bom: bom.update(serialNumber="not-a-uuid"))
    assert mutated(world, lambda bom: bom["metadata"].update(timestamp="yesterday"))
    assert mutated(world, lambda bom: bom["components"][0].pop("name"))
    assert mutated(world, lambda bom: bom["components"][0].update(type="gizmo"))
    assert mutated(world, lambda bom: bom["components"][0].update(licenses=[]))
    assert mutated(world, lambda bom: bom["components"][0].update(purl="alpha"))
    assert mutated(world, lambda bom: bom["components"][0].update(
        hashes=[{"alg": "SHA-256", "content": "short"}]))
    assert mutated(world, lambda bom: bom["components"][1].update(
        **{"bom-ref": bom["components"][0]["bom-ref"]}))
    assert mutated(world, lambda bom: bom["dependencies"].append({"ref": "nope", "dependsOn": []}))
    assert mutated(world, lambda bom: bom["components"][0].update(
        licenses=[{"license": {"id": "MIT", "name": "MIT"}}]))
    assert mutated(world, lambda bom: bom["components"][0].update(properties=[{"name": "a"}]))
    assert sbomlib.validate_bom([]) == ["document must be a JSON object"]
    assert mutated(world, lambda bom: None) == []


# ---------------------------------------------------------------------------------------------
# cargo_sbom.py
# ---------------------------------------------------------------------------------------------


def test_cargo_sbom_lists_the_crates_that_are_linked(world: dict[str, Any]) -> None:
    bom = world["shell"]
    got = {c["name"]: (c.get("version"), licence_of(c)) for c in bom["components"]}
    assert got == {
        "nsis": ("3.11", "Zlib"),
        "nsis-lzma-module": ("3.11", "CPL-1.0"),
        "perm": ("1.0.0", "MIT OR Apache-2.0"),  # 'MIT/Apache-2.0' as cargo writes it
        "trans": ("2.0.0", "(MIT OR Apache-2.0) AND Unicode-3.0"),
        "weak": ("0.2.1", "MPL-2.0"),
    }
    assert not {"buildtool", "testonly"} & set(got)  # build-time and test-only crates
    root = bom["metadata"]["component"]
    assert root["purl"] == "pkg:cargo/shell@0.1.0"
    assert top(bom, "perm")["hashes"] == [{"alg": "SHA-256", "content": "1" * 64}]
    assert prop(top(bom, "perm"), "ecosystem") == "cargo"
    assert prop(top(bom, "nsis"), "distribution") == "embedded in the NSIS installer"
    assert prop(top(bom, "weak"), "copyleft") == "MPL"


def test_cargo_sbom_can_include_build_time_crates(tmp_path: Path) -> None:
    out = tmp_path / "shell.json"
    args = ["--metadata-file", FX / "cargo" / "metadata.json",
            "--lock", FX / "cargo" / "Cargo.lock",
            "--installer-components", FX / "cargo" / "installer-components.json",
            "--policy", FX / "policy.json", "--output", out]
    assert run(cargo_sbom.main, *args, "--include-build") == 0
    bom = read(out)
    assert "buildtool" in by_name(bom)
    assert "testonly" not in by_name(bom)
    props = {p["name"]: p["value"] for p in bom["metadata"]["properties"]}
    assert props["nanomuck:build-dependencies"] == "true"


def test_cargo_metadata_output_is_decoded_as_utf8(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """cargo writes UTF-8 whatever the console code page is; text=True broke on cp1252."""
    metadata = read(FX / "cargo" / "metadata.json")
    metadata["packages"][1]["authors"] = ["Zoë Müller \u0081"]
    payload = json.dumps(metadata, ensure_ascii=False).encode("utf-8")
    calls: list[list[str]] = []

    def fake_run(command: list[str], **kwargs: Any) -> subprocess.CompletedProcess[bytes]:
        calls.append(command)
        assert kwargs.get("text") is not True and "encoding" not in kwargs
        return subprocess.CompletedProcess(command, 0, payload, b"")

    monkeypatch.setattr(cargo_sbom.subprocess, "run", fake_run)
    out, saved = tmp_path / "shell.json", tmp_path / "saved" / "metadata.json"
    assert run(cargo_sbom.main, "--lock", FX / "cargo" / "Cargo.lock", "--output", out,
               "--installer-components", FX / "cargo" / "installer-components.json",
               "--policy", FX / "policy.json", "--save-metadata", saved) == 0
    command = calls[0]
    assert command[1:6] == ["metadata", "--format-version", "1", "--locked", "--offline"]
    assert "--filter-platform" in command
    assert "perm" in by_name(read(out))
    # the saved copy is what the gate reads with --cargo-metadata: it must survive a round trip
    assert read(saved)["packages"][1]["authors"] == ["Zoë Müller \u0081"]
    assert run(check_bundle_vs_sbom.main, "--sbom", out, "--policy", FX / "policy.json",
               "--root", FX, "--cargo-metadata", saved, "--cargo-lock", FX / "cargo" / "Cargo.lock",
               "--installer-components", FX / "cargo" / "installer-components.json") == 0


def test_cargo_failure_is_reported_not_swallowed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def failing(command: list[str], **kwargs: Any) -> subprocess.CompletedProcess[bytes]:
        return subprocess.CompletedProcess(command, 101, b"", "no matching package \u00fc".encode())

    monkeypatch.setattr(cargo_sbom.subprocess, "run", failing)
    assert run(cargo_sbom.main, "--output", tmp_path / "x.json",
               "--policy", FX / "policy.json") == 2
    assert "no matching package" in capsys.readouterr().err
    assert not (tmp_path / "x.json").exists()


def test_crate_licence_files_are_copied_and_gaps_show(tmp_path: Path) -> None:
    registry = tmp_path / "registry"
    for name, files in (("perm-1.0.0", {"LICENSE-MIT": "mit text", "LICENSE-APACHE": "apache"}),
                        ("weak-0.2.1", {}), ("trans-2.0.0", {"COPYING": "copying"})):
        crate = registry / name
        crate.mkdir(parents=True)
        (crate / "Cargo.toml").write_text("", encoding="utf-8")
        for file, text in files.items():
            (crate / file).write_text(text, encoding="utf-8")
    metadata = read(FX / "cargo" / "metadata.json")
    for package in metadata["packages"]:
        folder = registry / f"{package['name']}-{package['version']}"
        package["manifest_path"] = str(folder / "Cargo.toml")
    inventory = sbomlib.inventory_from_cargo_metadata(metadata)
    index = cargo_sbom.collect_crate_licences(inventory, tmp_path / "out")
    got = {i["component"]: [f["file"] for f in i["files"]] for i in index}
    assert got == {"perm": ["LICENSE-APACHE", "LICENSE-MIT"], "trans": ["COPYING"], "weak": []}
    copied = tmp_path / "out" / "cargo" / "perm-1.0.0" / "LICENSE-MIT"
    assert copied.read_bytes() == (registry / "perm-1.0.0" / "LICENSE-MIT").read_bytes()
    assert (tmp_path / "out" / "INDEX-cargo.json").is_file()


def test_real_shell_sbom_when_cargo_can_read_its_cache(tmp_path: Path) -> None:
    """Smoke test on the real src-tauri; skipped where cargo or its offline cache is absent."""
    if shutil.which("cargo") is None:
        pytest.skip("cargo is not installed")
    out = tmp_path / "shell.json"
    if run(cargo_sbom.main, "--output", out) != 0:
        pytest.skip("cargo metadata --locked --offline cannot read the local crate cache")
    bom = read(out)
    crates = [c for c in bom["components"] if c["purl"].startswith("pkg:cargo/")]
    assert len(crates) > 50
    assert sbomlib.validate_bom(bom) == []
    unknown = [c["name"] for c in crates if licence_of(c) == "NOASSERTION"]
    assert unknown == []
    assert bom["metadata"]["component"]["purl"].startswith("pkg:cargo/nanomuck@")


# ---------------------------------------------------------------------------------------------
# tool_inventory.py: provisioned, not redistributed
# ---------------------------------------------------------------------------------------------


def test_tool_inventory_marks_everything_provisioned_not_redistributed(
    world: dict[str, Any],
) -> None:
    bom = world["tools"]
    assert {c["name"] for c in bom["components"]} == {
        "new-tool", "pdk-open", "tool-gpl", "tool-mystery"
    }
    for comp in bom["components"]:
        assert prop(comp, "distribution") == "provisioned, not redistributed"
        assert comp["scope"] == "excluded"
        assert prop(comp, "ecosystem") == "provisioned"
    props = {p["name"]: p["value"] for p in bom["metadata"]["properties"]}
    assert props["nanomuck:distribution"] == "provisioned, not redistributed"
    assert props["nanomuck:manifests"] == "fixture-2026.1"
    assert "not inventoried" in props["nanomuck:scope-note"]


def test_tool_versions_come_from_the_toolchain_manifest(world: dict[str, Any]) -> None:
    got = {c["name"]: c.get("version") for c in world["tools"]["components"]}
    assert got == {"new-tool": "0.1", "pdk-open": "open rev 2", "tool-gpl": "1.2.3",
                   "tool-mystery": None}
    gpl = top(world["tools"], "tool-gpl")
    digest = "bb74ca8c32c73eb903ee91da64c8b58cfbe095c229967a95782108afb67bb3ca"
    assert gpl["hashes"] == [{"alg": "SHA-256", "content": digest}]
    assert prop(gpl, "version-source") == "toolchain-manifest"
    assert prop(gpl, "source-kind") == "apt"
    assert prop(top(world["tools"], "pdk-open"), "optional") == "true"
    # a tool the manifest marks external is the user's own, not provisioned by NanoMuck
    assert "user-tool" not in {c["name"] for c in world["tools"]["components"]}


def test_a_manifest_tool_without_licence_data_is_listed_with_no_licence(
    world: dict[str, Any],
) -> None:
    new = top(world["tools"], "new-tool")
    assert licence_of(new) == "NOASSERTION"
    assert prop(new, "source-lock-sha256") == "c" * 64
    assert prop(top(world["tools"], "tool-mystery"), "licence-declared") == "unclear"


def test_inventory_without_any_manifest_keeps_script_pins_only(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    out = tmp_path / "tools.json"
    args = ["--data", FX / "provisioned.json", "--pyproject", FX / "fixture-pyproject.toml",
            "--policy", FX / "policy.json", "--output", out]
    assert run(tool_inventory.main, *args, "--manifest", tmp_path / "does-not-exist") == 0
    assert "no toolchain manifest found" in capsys.readouterr().err
    got = {c["name"]: c.get("version") for c in read(out)["components"]}
    assert got == {"pdk-open": "pin-rev-1", "tool-gpl": None, "tool-mystery": None}
    props = {p["name"]: p["value"] for p in read(out)["metadata"]["properties"]}
    assert props["nanomuck:manifests"] == "none"


def test_inventory_tolerates_manifests_that_cannot_be_read(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    folder = tmp_path / "toolchains"
    folder.mkdir()
    (folder / "broken.json").write_text("{not json", encoding="utf-8")
    (folder / "other.json").write_text('{"hello": 1}', encoding="utf-8")
    shutil.copy(FX / "toolchains" / "fixture-manifest.json", folder / "good.json")
    manifests, notes = tool_inventory.load_manifests([folder])
    assert [m["file"] for m in manifests] == ["good.json"]
    assert any("broken.json" in n for n in notes) and any("other.json" in n for n in notes)
    out = tmp_path / "tools.json"
    assert run(tool_inventory.main, "--data", FX / "provisioned.json", "--manifest", folder,
               "--pyproject", FX / "fixture-pyproject.toml", "--policy", FX / "policy.json",
               "--output", out) == 0
    assert "tool-gpl" in by_name(read(out))
    capsys.readouterr()


def test_inventory_data_file_must_be_usable(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    bad = read(FX / "provisioned.json")
    bad["components"][0]["licenceStatus"] = "believed"
    bad["components"][1].pop("evidence")
    bad["components"].append(dict(bad["components"][2]))  # duplicate id
    path = write_json(tmp_path / "bad.json", bad)
    with pytest.raises(ValueError, match="licenceStatus"):
        tool_inventory.load_data(path)
    out = tmp_path / "out.json"
    assert run(tool_inventory.main, "--data", path, "--manifest", tmp_path,
               "--pyproject", FX / "fixture-pyproject.toml", "--output", out) == 2
    err = capsys.readouterr().err
    assert "duplicate id" in err and "evidence is required" in err
    assert not out.exists()


def test_the_repository_inventory_data_is_valid_and_honest() -> None:
    components = tool_inventory.load_data(THIRD_PARTY / "provisioned-components.json")
    assert {"librelane", "yosys", "openroad", "klayout", "magic", "netgen", "verilator"} <= {
        c["id"] for c in components
    }
    for entry in components:
        if entry["licenceStatus"] == "unknown":
            assert not entry.get("licence"), entry["id"]  # unknown stays unknown
    # KLayout is GPL-3.0-or-later, not 2.0 as NOTICE once said; the tool and the bundled
    # Python package are two different things
    klayout = next(c for c in components if c["id"] == "klayout")
    assert klayout["licence"] == "GPL-3.0-or-later"
    assert "not the klayout Python package" in klayout["provisionedBy"]


# ---------------------------------------------------------------------------------------------
# The gate: a consistent set passes, each violation fails
# ---------------------------------------------------------------------------------------------


def test_gate_passes_on_a_consistent_set(tmp_path: Path, world: dict[str, Any]) -> None:
    code, report = gate(tmp_path, world)
    assert code == 0
    assert report["status"] == "passed" and report["exitCode"] == 0
    assert report["findings"] == []
    assert report["bundle"]["checked"] is True
    assert {m["name"] for m in report["bundle"]["members"]} >= {
        "alpha", "gamma-copyleft", "perm", "weak", "nsis-lzma-module"
    }
    decisions = {c["component"]: c["decision"] for c in report["copyleft"]}
    assert decisions == {
        "gamma-copyleft": "ship-with-source-offer",
        "libfoo": "ship-with-source-offer",
        "weak": "ship-with-source-offer",
        "nsis-lzma-module": "ship-with-source-offer",
        "tool-gpl": "separate-process",
    }
    warnings = finding_ids(report, "warnings")
    assert ("licence-override-used", "hookspack") in warnings
    assert ("embedded-licence-unverified", "libfoo") in warnings
    assert ("counsel-review-pending", "gamma-copyleft") in warnings
    legal = report["legal"]
    # a pass is a consistency check between bundle, SBOM and policy, never a claim of compliance
    assert legal["complianceClaimAllowed"] is False
    assert legal["counselReviewComplete"] is False
    assert "gamma-copyleft" in legal["pendingCounselReview"]
    assert [s["file"] for s in report["sboms"]] == ["bundle.json", "shell.json", "tools.json"]


def test_gate_report_is_deterministic(tmp_path: Path, world: dict[str, Any]) -> None:
    one = tmp_path / "one"
    two = tmp_path / "two"
    one.mkdir()
    two.mkdir()
    assert gate(one, world)[0] == 0 and gate(two, world)[0] == 0
    assert (one / "report.json").read_bytes() == (two / "report.json").read_bytes()
    assert "timestamp" not in (one / "report.json").read_text(encoding="utf-8").lower()


def test_gate_fails_for_a_copyleft_component_without_a_decision(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    changed = policy()
    changed["decisions"] = [d for d in changed["decisions"] if d["component"] != "gamma-copyleft"]
    code, report = gate(tmp_path, world, policy=changed)
    assert code == 1 and report["status"] == "failed"
    assert ("copyleft-without-decision", "gamma-copyleft") in finding_ids(report)
    entry = next(c for c in report["copyleft"] if c["component"] == "gamma-copyleft")
    assert entry["decision"] is None and entry["families"] == ["GPL"]


@pytest.mark.parametrize(
    ("component", "key"),
    [("weak", "decisions"), ("nsis-lzma-module", "decisions"), ("libfoo", "embeddedThirdParty")],
)
def test_gate_fails_for_copyleft_in_every_corner_of_the_bundle(
    tmp_path: Path, world: dict[str, Any], component: str, key: str
) -> None:
    """Rust crates, the installer's own parts and libraries embedded in a wheel count as well."""
    changed = policy()
    changed[key] = [e for e in changed[key] if e["component"] != component]
    code, report = gate(tmp_path, world, policy=changed)
    assert code == 1
    assert ("copyleft-without-decision", component) in finding_ids(report)


def test_gate_fails_for_copyleft_listed_inside_a_wheels_own_sbom(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    def add(boms: dict[str, Any]) -> None:
        alpha = top(boms["bundle"], "alpha")
        alpha["components"] = [{
            "type": "library", "bom-ref": "pkg:pypi/alpha@1.0#embedded:inner@1", "name": "inner",
            "version": "1", "licenses": [{"license": {"id": "AGPL-3.0-only"}}],
        }]

    code, report = gate(tmp_path, world, mutate=add)
    assert code == 1
    assert ("copyleft-without-decision", "inner") in finding_ids(report)


def test_gate_fails_for_a_bundled_component_the_sbom_does_not_list(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    def drop(boms: dict[str, Any]) -> None:
        boms["bundle"]["components"] = [c for c in boms["bundle"]["components"]
                                        if c["name"] != "beta"]

    code, report = gate(tmp_path, world, mutate=drop)
    assert code == 1
    assert ("component-missing-from-sbom", "beta") in finding_ids(report)


def test_gate_fails_for_an_sbom_component_that_is_not_in_the_bundle(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    """The whole-venv SBOM of the release workflow lists dev tools that are not packed."""
    def add(boms: dict[str, Any]) -> None:
        boms["bundle"]["components"].append({
            "type": "library", "bom-ref": "pkg:pypi/devtool@9.9", "name": "devtool",
            "version": "9.9", "purl": "pkg:pypi/devtool@9.9",
            "licenses": [{"license": {"id": "MIT"}}],
        })

    code, report = gate(tmp_path, world, mutate=add)
    assert code == 1
    assert ("sbom-component-not-in-bundle", "devtool") in finding_ids(report)


def test_gate_fails_for_the_ci_style_whole_environment_sbom(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    """An environment SBOM with the dev extra lists what is installed, not what is packed."""
    env = tmp_path / "wide.json"
    code = run(bundle_sbom.main, "--from-environment", "--site-packages", FX / "site-packages",
               "--pyproject", FX / "fixture-pyproject.toml", "--policy", FX / "policy.json",
               "--components", FX / "components.json", "--extra", "dev", "--extra", "package",
               "--output", env)
    assert code == 0
    wide = {**world, "wide": read(env)}
    code, report = gate(tmp_path, wide, only=("wide",), extra=("--cargo-include-build",))
    ids = finding_ids(report)
    assert code == 1
    assert ("sbom-component-not-in-bundle", "devtool") in ids
    assert ("component-missing-from-sbom", "microsoft-vc-runtime") in ids


@pytest.mark.parametrize(
    ("licenses", "rule"),
    [
        ([{"license": {"name": "NOASSERTION"}}], "licence-unknown"),
        ([{"license": {"id": "NOASSERTION"}}], "licence-unknown"),
    ],
)
def test_gate_fails_for_a_bundled_component_with_an_unknown_licence(
    tmp_path: Path, world: dict[str, Any], licenses: list[dict[str, Any]], rule: str
) -> None:
    def change(boms: dict[str, Any]) -> None:
        top(boms["bundle"], "alpha")["licenses"] = licenses

    code, report = gate(tmp_path, world, mutate=change)
    assert code == 1
    assert (rule, "alpha") in finding_ids(report)


@pytest.mark.parametrize("remove", ["empty", "absent"])
def test_gate_fails_for_a_bundled_component_with_no_licence_at_all(
    tmp_path: Path, world: dict[str, Any], remove: str
) -> None:
    def change(boms: dict[str, Any]) -> None:
        comp = top(boms["bundle"], "alpha")
        if remove == "empty":
            comp["licenses"] = []
        else:
            del comp["licenses"]

    code, report = gate(tmp_path, world, mutate=change)
    assert code == 1
    assert any(c == "alpha" for _, c in finding_ids(report))
    assert finding_rules(report) & {"licence-missing", "sbom-invalid"}


def test_gate_fails_when_the_sbom_lists_another_version_than_the_bundle(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    def change(boms: dict[str, Any]) -> None:
        top(boms["bundle"], "beta")["version"] = "2.0"

    code, report = gate(tmp_path, world, mutate=change)
    assert code == 1
    assert ("version-mismatch", "beta") in finding_ids(report)


def test_gate_fails_when_a_decision_contradicts_the_bundle(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    changed = policy()
    for entry in changed["decisions"]:
        if entry["component"] == "gamma-copyleft":
            entry["decision"] = "separate-process"
    code, report = gate(tmp_path, world, policy=changed)
    assert code == 1
    assert ("decision-contradicts-bundle", "gamma-copyleft") in finding_ids(report)
    changed["decisions"][0]["decision"] = "replace"
    assert ("decision-contradicts-bundle", "gamma-copyleft") in finding_ids(
        gate(tmp_path, world, policy=changed)[1])


def test_gate_fails_when_the_files_a_decision_names_do_not_exist(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    changed = policy()
    changed["decisions"][0]["licenceTexts"] = ["licences/does-not-exist.txt"]
    code, report = gate(tmp_path, world, policy=changed)
    assert code == 1 and ("decision-file-missing", "gamma-copyleft") in finding_ids(report)
    changed = policy()
    del changed["decisions"][0]["sourceOffer"]
    code, report = gate(tmp_path, world, policy=changed)
    assert code == 1 and ("decision-file-missing", "gamma-copyleft") in finding_ids(report)


def test_gate_fails_for_a_bundle_file_that_belongs_to_no_component(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    toc = tmp_path / "toc"
    shutil.copytree(FX / "pyinstaller", toc)
    (toc / "Analysis-01.toc").write_text(
        "[('mystery.dll', 'C:\\\\somewhere\\\\mystery.dll', 'BINARY')]", encoding="utf-8")
    code, report = gate(tmp_path, world, toc=toc)
    assert code == 1
    assert ("unattributed-bundle-file", "bundle") in finding_ids(report)
    assert "mystery.dll" in next(f["message"] for f in report["findings"]
                                 if f["id"] == "unattributed-bundle-file")


def test_gate_fails_when_the_toc_does_not_describe_the_executable(
    tmp_path: Path, world: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(check_bundle_vs_sbom, "verify_against_executable",
                        lambda toc, exe: ["in the TOC, not in the executable: old.dll"])
    exe = tmp_path / "nanomuckd.exe"
    exe.write_bytes(b"x")
    code, report = gate(tmp_path, world, extra=("--exe", exe))
    assert code == 1
    assert ("exe-mismatch", "nanomuckd.exe") in finding_ids(report)


def test_gate_fails_for_a_site_packages_file_that_no_installed_distribution_owns(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    """A TOC that names a site-packages file no installed distribution owns cannot be attributed."""
    toc = tmp_path / "toc"
    shutil.copytree(FX / "pyinstaller", toc)
    ghost = "C:\\\\b\\\\.venv\\\\Lib\\\\site-packages\\\\ghost\\\\__init__.py"
    (toc / "Analysis-01.toc").write_text(f"[('ghost', '{ghost}', 'PYMODULE')]", encoding="utf-8")
    code, report = gate(tmp_path, world, toc=toc)
    assert code == 1 and ("unattributed-bundle-file", "bundle") in finding_ids(report)


def test_gate_fails_for_an_invalid_policy_file(tmp_path: Path, world: dict[str, Any]) -> None:
    changed = policy()
    changed["decisions"][0]["decision"] = "ignore"
    del changed["decisions"][1]["rationale"]
    changed["decisions"][2]["counselReview"] = "maybe"
    code, report = gate(tmp_path, world, policy=changed)
    assert code == 1
    assert "policy-invalid" in finding_rules(report)
    assert len([f for f in report["findings"] if f["id"] == "policy-invalid"]) >= 3
    broken_override = policy()
    del broken_override["licenceOverrides"][0]["evidence"]
    assert "policy-invalid" in finding_rules(gate(tmp_path, world, policy=broken_override)[1])
    broken_embedded = policy()
    broken_embedded["embeddedThirdParty"][0]["status"] = "probably"
    assert "policy-invalid" in finding_rules(gate(tmp_path, world, policy=broken_embedded)[1])


def test_gate_fails_when_counsel_rejected_a_decision(tmp_path: Path, world: dict[str, Any]) -> None:
    changed = policy()
    changed["decisions"][0]["counselReview"] = "rejected"
    code, report = gate(tmp_path, world, policy=changed)
    assert code == 1 and ("counsel-rejected", "gamma-copyleft") in finding_ids(report)


def toc_with(folder: Path, *entries: tuple[str, str, str]) -> Path:
    """The fixture TOC and more entries. Their source lies below the application's own folder."""
    shutil.copytree(FX / "pyinstaller", folder)
    (folder / "Analysis-01.toc").write_text(repr(list(entries)), encoding="utf-8")
    return folder


# -- the web interface --------------------------------------------------------------------------


WEB_LOCK: dict[str, Any] = {
    "lockfileVersion": 3,
    "packages": {
        "": {"name": "root", "workspaces": ["app"]},
        "app": {"name": "@acme/app", "version": "2.0.0",
                "dependencies": {"@draw/wrapper": "^3", "plain": "^1"},
                "devDependencies": {"tool": "1"}},
        "node_modules/@draw/wrapper": {"version": "3.30.0", "license": "MIT"},
        "node_modules/plain": {"version": "1.0.0", "license": "ISC"},
        "node_modules/tool": {"version": "1.0.0", "license": "GPL-3.0-only", "dev": True},
    },
}
INSIDE_THE_WRAPPER: dict[str, Any] = {
    "component": "drawing-engine", "version": "16.0.0", "parent": "@draw/wrapper",
    "files": ["lib/*"], "licence": "EPL-2.0", "status": "stated",
    "evidence": "Fixture: the package is a build of it.", "decision": "ship-with-source-offer",
    "rationale": "Fixture: shipped unmodified inside the package.",
    "licenceTexts": ["licences/gamma-copyleft.txt"], "sourceOffer": "SOURCE_OFFER.txt",
    "counselReview": "pending",
}


def web_gate(
    tmp_path: Path, world: dict[str, Any], entry: dict[str, Any] | None, *,
    lock: dict[str, Any] = WEB_LOCK, mutate: Any = None, read_lock: bool = True, **options: Any,
) -> tuple[int, dict[str, Any]]:
    """The gate on the fixture world and a web interface; ``entry`` is the policy's for its part."""
    changed = policy()
    changed["embeddedThirdParty"] += [entry] if entry else []
    bom, _components, problems = npm_sbom.build(
        copy.deepcopy(WEB_LOCK), workspace=None, licence="Apache-2.0", timestamp=None,
        policy=sbomlib.Policy(changed))
    assert problems == []
    path = write_json(tmp_path / "package-lock.json", lock)
    return gate(tmp_path, {**world, "web": bom}, policy=changed, mutate=mutate,
                only=("bundle", "shell", "web", "tools"),
                extra=("--npm-lock", path) if read_lock else (), **options)


def test_gate_reads_the_web_interface_as_part_of_the_bundle(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    code, report = web_gate(tmp_path, world, INSIDE_THE_WRAPPER)
    assert code == 0, report["findings"]
    npm = {(m["name"], m["version"]) for m in report["bundle"]["members"]
           if m["ecosystem"] == "npm"}
    assert npm == {("@draw/wrapper", "3.30.0"), ("plain", "1.0.0")}  # nothing dev-only
    assert report["bundle"]["source"] == "toc+cargo-metadata+npm-lock"
    entry = next(c for c in report["copyleft"] if c["component"] == "drawing-engine")
    assert entry["embeddedIn"] == "@draw/wrapper" and entry["families"] == ["EPL"]
    assert entry["decision"] == "ship-with-source-offer"
    assert "drawing-engine" in report["legal"]["pendingCounselReview"]


def test_gate_fails_for_an_unknown_licence_inside_the_web_interface(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    """How Graphviz stood until 0.5.0-rc.3: an entry in the policy, and no licence in it."""
    unread = {k: INSIDE_THE_WRAPPER[k] for k in
              ("component", "version", "parent", "files", "evidence")}
    unread |= {"licence": None, "declared": "not read: no licence file", "status": "unverified"}
    for bundle in (True, False):  # with and without a reading of the bundle
        code, report = web_gate(tmp_path, world, unread, bundle=bundle, read_lock=bundle)
        assert code == 1
        assert finding_ids(report) == {("embedded-licence-unknown", "drawing-engine")}
        assert "names no licence" in report["findings"][0]["message"]


def test_gate_fails_for_an_npm_package_without_a_known_licence(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    for licences in ([], [{"license": {"name": sbomlib.NOASSERTION}}]):
        def forget(boms: dict[str, Any], licences: list[Any] = licences) -> None:
            top(boms["web"], "plain")["licenses"] = licences

        code, report = web_gate(tmp_path, world, INSIDE_THE_WRAPPER, mutate=forget)
        assert code == 1
        wanted = "licence-unknown" if licences else "licence-missing"
        assert (wanted, "plain") in finding_ids(report)


def test_gate_fails_for_a_licence_text_that_is_not_there_yet(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    waiting = {**INSIDE_THE_WRAPPER, "licenceTexts": ["licences/not-added-yet.txt"]}
    code, report = web_gate(tmp_path, world, waiting)
    assert code == 1 and finding_ids(report) == {("decision-file-missing", "drawing-engine")}


def test_gate_fails_when_the_web_list_and_the_lockfile_disagree(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    newer = copy.deepcopy(WEB_LOCK)
    newer["packages"]["node_modules/@draw/wrapper"]["version"] = "3.31.0"
    code, report = web_gate(tmp_path, world, INSIDE_THE_WRAPPER, lock=newer)
    assert code == 1 and ("version-mismatch", "@draw/wrapper") in finding_ids(report)

    def drop(boms: dict[str, Any]) -> None:
        boms["web"]["components"] = [c for c in boms["web"]["components"] if c["name"] != "plain"]

    code, report = web_gate(tmp_path, world, INSIDE_THE_WRAPPER, mutate=drop)
    assert code == 1 and ("component-missing-from-sbom", "plain") in finding_ids(report)
    # the list alone, without the lockfile to compare it with, is not taken on trust
    code, report = web_gate(tmp_path, world, INSIDE_THE_WRAPPER, read_lock=False)
    assert code == 1 and ("sbom-component-not-in-bundle", "@draw/wrapper") in finding_ids(report)
    broken = copy.deepcopy(WEB_LOCK)
    del broken["packages"]["node_modules/plain"]
    code, report = web_gate(tmp_path, world, INSIDE_THE_WRAPPER, lock=broken)
    assert code == 1 and "bundle-inventory-problem" in finding_rules(report)


def test_gate_fails_when_nobody_gives_it_the_web_interface(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    """The service program packs the interface, so a run without its list is not a whole run."""
    page = ("nanomuckd\\resources\\ui\\index.html", "C:\\b\\app\\dist\\index.html", "DATA")
    toc = toc_with(tmp_path / "toc", page)
    code, report = gate(tmp_path, world, toc=toc)
    assert code == 1 and finding_ids(report) == {("web-interface-not-checked", "bundle")}
    code, report = web_gate(tmp_path, world, INSIDE_THE_WRAPPER, toc=toc)
    assert code == 0, report["findings"]


def test_gate_cannot_read_a_lockfile_that_is_none(
    tmp_path: Path, world: dict[str, Any], capsys: pytest.CaptureFixture[str]
) -> None:
    bom = write_json(tmp_path / "bom.json", world["bundle"])
    lock = write_json(tmp_path / "lock.json", {"lockfileVersion": 1})
    assert run(check_bundle_vs_sbom.main, "--sbom", bom, "--npm-lock", lock,
               "--policy", FX / "policy.json") == 2
    assert "npm lockfile" in capsys.readouterr().err


def test_gate_fails_for_an_unknown_licence_that_a_wheels_own_list_shows(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    def add(boms: dict[str, Any]) -> None:
        top(boms["bundle"], "alpha")["components"] = [{
            "type": "library", "bom-ref": "pkg:pypi/alpha@1.0#embedded:inner@1", "name": "inner",
            "version": "1", "licenses": [{"license": {"name": sbomlib.NOASSERTION}}],
        }]

    code, report = gate(tmp_path, world, mutate=add)
    assert code == 1 and finding_ids(report) == {("nested-licence-unknown", "alpha")}
    assert "inner 1" in report["findings"][0]["message"]
    # the policy can say what the package's list leaves out, with the evidence
    known = policy()
    known["embeddedThirdParty"].append(
        {"component": "inner", "version": "1", "parent": "alpha", "files": ["*"],
         "licence": "MIT", "status": "stated", "evidence": "Fixture: read in its source."})
    code, report = gate(tmp_path, world, mutate=add, policy=known)
    assert code == 0, report["findings"]


# -- what must never be packed ------------------------------------------------------------------


NOT_SHIPPED = {"component": "windowkit", "parts": ["windowkit", "windowkit.*", "*Vendor.Window*"],
               "reason": "its terms were not read."}


def test_gate_fails_for_a_part_that_the_policy_keeps_out(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    changed = policy()
    changed["notShipped"] = [NOT_SHIPPED]
    assert gate(tmp_path, world, policy=changed)[0] == 0
    # the file is found whatever component it is counted to: here the application itself
    for number, name in enumerate(("windowkit.core", "nanomuckd\\lib\\Vendor.Window.dll")):
        toc = toc_with(tmp_path / f"toc{number}",
                       (name, "C:\\b\\daemon\\nanomuckd\\x", "DATA"))
        code, report = gate(tmp_path, world, policy=changed, toc=toc)
        assert code == 1 and ("not-shipped-part-in-bundle", "windowkit") in finding_ids(report)
        found = next(f for f in report["findings"] if f["id"] == "not-shipped-part-in-bundle")
        assert name.replace("\\", "/") in found["message"] and NOT_SHIPPED["reason"] in (
            found["message"])
    for damage in ({"parts": []}, {"parts": "x"}, {"reason": " "}, {"component": ""}):
        changed["notShipped"] = [{**NOT_SHIPPED, **damage}]
        assert "policy-invalid" in finding_rules(gate(tmp_path, world, policy=changed)[1]), damage


def test_embedded_component_that_the_sbom_does_not_list_fails(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    def strip(boms: dict[str, Any]) -> None:
        gamma = top(boms["bundle"], "gamma-copyleft")
        gamma["components"] = [c for c in gamma["components"] if c["name"] != "libfoo"]

    code, report = gate(tmp_path, world, mutate=strip)
    assert code == 1
    assert ("embedded-component-missing-from-sbom", "libfoo") in finding_ids(report)


def test_embedded_component_whose_files_are_not_bundled_needs_no_decision(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    """A policy entry for code that is not packed is silent: the SBOM and the bundle agree."""
    toc = toc_without(tmp_path / "toc", "libfoo")
    narrow = tmp_path / "narrow.json"
    args = [a if a != FX / "pyinstaller" else toc for a in BUNDLE_ARGS]
    assert run(bundle_sbom.main, *args, "--output", narrow) == 0
    bom = read(narrow)
    gamma = top(bom, "gamma-copyleft")
    assert "libfoo" not in {c["name"] for c in gamma.get("components", [])}
    changed = policy()
    changed["embeddedThirdParty"] = []
    code, report = gate(tmp_path, {**world, "bundle": bom}, policy=changed, toc=toc)
    assert code == 0, report["findings"]


def test_provisioned_components_are_exempt_from_the_bundle_comparison(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    code, report = gate(tmp_path, world)
    assert code == 0
    assert not any(f["id"] == "sbom-component-not-in-bundle" for f in report["findings"])
    warnings = finding_ids(report, "warnings")
    assert ("licence-unknown-provisioned", "tool-mystery") in warnings
    assert ("licence-unknown-provisioned", "new-tool") in warnings
    # a provisioned copyleft tool without a decision is a warning, not a failure
    changed = policy()
    changed["decisions"] = [d for d in changed["decisions"] if d["component"] != "tool-gpl"]
    code, report = gate(tmp_path, world, policy=changed)
    assert code == 0
    assert ("copyleft-without-decision", "tool-gpl") in finding_ids(report, "warnings")


def test_gate_with_crates_built_for_the_installer_counts_build_dependencies_on_request(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    def with_build(boms: dict[str, Any]) -> None:
        out = tmp_path / "shell-build.json"
        assert run(cargo_sbom.main, "--metadata-file", FX / "cargo" / "metadata.json",
                   "--lock", FX / "cargo" / "Cargo.lock", "--include-build",
                   "--installer-components", FX / "cargo" / "installer-components.json",
                   "--policy", FX / "policy.json", "--output", out) == 0
        boms["shell"] = read(out)

    code, report = gate(tmp_path, world, mutate=with_build, extra=("--cargo-include-build",))
    assert code == 1
    assert ("copyleft-without-decision", "buildtool") in finding_ids(report)
    # the default reading does not count them: they are compiled, not shipped
    code, report = gate(tmp_path, world, mutate=with_build)
    assert code == 1
    assert ("sbom-component-not-in-bundle", "buildtool") in finding_ids(report)


def test_gate_without_a_bundle_reading_still_checks_licences_and_decisions(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    code, report = gate(tmp_path, world, bundle=False)
    assert code == 0
    assert report["bundle"] == {"checked": False}
    assert ("no-bundle-input", "bundle") in finding_ids(report, "warnings")
    changed = policy()
    changed["decisions"] = [d for d in changed["decisions"] if d["component"] != "gamma-copyleft"]
    code, report = gate(tmp_path, world, policy=changed, bundle=False)
    assert code == 1 and ("copyleft-without-decision", "gamma-copyleft") in finding_ids(report)


# -- counsel and the owner's open fields --------------------------------------------------------


def test_require_counsel_fails_until_every_decision_is_approved(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    code, report = gate(tmp_path, world, extra=("--require-counsel",))
    assert code == 1
    assert ("counsel-review-pending", "gamma-copyleft") in finding_ids(report)
    approved = policy()
    for group in ("decisions", "embeddedThirdParty"):
        for entry in approved[group]:
            entry["counselReview"] = "approved"
    code, report = gate(tmp_path, world, policy=approved, extra=("--require-counsel",))
    assert code == 0, report["findings"]
    assert report["legal"]["counselReviewComplete"] is True
    assert report["legal"]["complianceClaimAllowed"] is False  # still never a claim of compliance


def test_open_owner_fields_are_a_warning_and_block_a_release_check(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    root = tmp_path / "root"
    shutil.copytree(FX / "licences", root / "licences")
    offer = root / "SOURCE_OFFER.txt"
    offer.write_text("Contact: OWNER-TO-SET\n", encoding="utf-8")
    approved = policy()
    for group in ("decisions", "embeddedThirdParty"):
        for entry in approved[group]:
            entry["counselReview"] = "approved"
    code, report = gate(tmp_path, world, policy=approved, root=root)
    assert code == 0
    warnings = [w for w in report["warnings"] if w["id"] == "decision-file-incomplete"]
    assert len(warnings) == 1  # one per file, naming every decision that depends on it
    assert "gamma-copyleft" in warnings[0]["message"] and "weak" in warnings[0]["message"]
    code, report = gate(tmp_path, world, policy=approved, root=root, extra=("--require-counsel",))
    assert code == 1
    assert ("decision-file-incomplete", "SOURCE_OFFER.txt") in finding_ids(report)


# -- exit codes and unreadable input ------------------------------------------------------------


def test_gate_exit_code_two_for_unusable_input(
    tmp_path: Path, world: dict[str, Any], capsys: pytest.CaptureFixture[str]
) -> None:
    sbom = write_json(tmp_path / "sbom.json", world["bundle"])
    assert run(check_bundle_vs_sbom.main, "--sbom", tmp_path / "missing.json",
               "--policy", FX / "policy.json") == 2
    broken = tmp_path / "broken.json"
    broken.write_text("{nope", encoding="utf-8")
    assert run(check_bundle_vs_sbom.main, "--sbom", broken, "--policy", FX / "policy.json") == 2
    assert run(check_bundle_vs_sbom.main, "--sbom", sbom, "--policy", tmp_path / "none.json") == 2
    assert "does not exist" in capsys.readouterr().err
    assert run(check_bundle_vs_sbom.main, "--sbom", sbom, "--policy", broken) == 2
    assert run(check_bundle_vs_sbom.main, "--sbom", sbom, "--policy", FX / "policy.json",
               "--toc", tmp_path / "no-toc") == 2


def test_gate_prints_json_on_request(
    tmp_path: Path, world: dict[str, Any], capsys: pytest.CaptureFixture[str]
) -> None:
    sbom = write_json(tmp_path / "sbom.json", world["bundle"])
    code = run(check_bundle_vs_sbom.main, "--sbom", sbom, "--policy", FX / "policy.json",
               "--root", FX, "--json")
    out = capsys.readouterr().out
    assert code == 0
    assert json.loads(out)["tool"] == "check_bundle_vs_sbom.py"


def test_gate_summary_never_says_compliant(
    tmp_path: Path, world: dict[str, Any], capsys: pytest.CaptureFixture[str]
) -> None:
    sbom = write_json(tmp_path / "sbom.json", world["bundle"])
    run(check_bundle_vs_sbom.main, "--sbom", sbom, "--policy", FX / "policy.json", "--root", FX)
    err = capsys.readouterr().err
    assert "does not establish compliance" in err
    assert "PASSED" in err


# ---------------------------------------------------------------------------------------------
# The repository's own data
# ---------------------------------------------------------------------------------------------

REPO_POLICY = THIRD_PARTY / "policy.json"


def test_the_repository_policy_is_valid_and_its_files_exist() -> None:
    loaded = sbomlib.Policy.load(REPO_POLICY)
    assert loaded.validate() == []
    decided = [e for e in loaded.decisions + loaded.embedded if "decision" in e]
    assert decided
    for entry in decided:
        if entry["decision"] == "ship-with-source-offer":
            assert entry["licenceTexts"] and entry["sourceOffer"], entry["component"]
            for relative in [*entry["licenceTexts"], entry["sourceOffer"]]:
                assert (ROOT / relative).is_file(), f"{entry['component']}: {relative}"
        assert entry["rationale"].strip(), entry["component"]
    # a decision is an engineering record; only counsel moves it from pending to approved
    assert {e["counselReview"] for e in decided} <= {"pending", "approved"}
    # an embedded component with a copyleft licence has a decision; the permissive ones need none
    for entry in loaded.embedded:
        families = sbomlib.copyleft_families(entry.get("licence"), hint=entry.get("declared"))
        assert bool(families) == ("decision" in entry), entry["component"]


def test_the_policy_decides_the_bundled_copyleft_components() -> None:
    loaded = sbomlib.Policy.load(REPO_POLICY)
    klayout = loaded.decision_for("pypi", "klayout", "0.30.12")
    assert klayout is not None and klayout["decision"] == "ship-with-source-offer"
    assert loaded.decision_for("pypi", "klayout", "0.31.0") is None  # a new minor needs a decision
    assert loaded.decision_for("pypi", "pyinstaller", "6.22.3") is not None
    assert loaded.decision_for("installer", "nsis-lzma-module", "3.11") is not None
    for crate, version in (("cssparser", "0.36.0"), ("cssparser-macros", "0.6.1"),
                           ("dtoa-short", "0.3.5"), ("option-ext", "0.2.0"),
                           ("selectors", "0.36.1")):
        assert loaded.decision_for("cargo", crate, version) is not None, crate
    embedded = {e["component"]: e for e in loaded.embedded}
    assert embedded["pthreads-win32"]["parent"] == "klayout"
    assert embedded["pthreads-win32"]["licence"] == "LGPL-2.1-only"
    assert embedded["autocommand"]["decision"] == "ship-with-source-offer"
    assert embedded["graphviz"]["parent"] == "@viz-js/viz"
    assert embedded["graphviz"]["licence"] == "EPL-2.0"
    assert embedded["graphviz"]["counselReview"] == "pending"
    assert embedded["graphviz"]["status"] == "stated"  # the package itself holds no text for it
    # an entry is there to say under which terms a part is handed out, so none is without them
    assert [e["component"] for e in loaded.embedded if not e.get("licence")] == []


# pywebview, the packages that came with it, and the file names of rc.3's program (2026-12-19)
CAME_WITH_PYWEBVIEW = [
    "webview", "webview.platforms.winforms", "webview/lib/Microsoft.Web.WebView2.Core.dll",
    "webview/lib/runtimes/win-x64/native/WebView2Loader.dll", "clr", "pythonnet",
    "pythonnet/runtime/netstandard.dll", "pythonnet/runtime/Python.Runtime.dll",
    "clr_loader.netfx", "clr_loader/ffi/dlls/amd64/ClrLoader.dll",
]


def test_the_policy_keeps_pywebview_and_what_came_with_it_out() -> None:
    loaded = sbomlib.Policy.load(REPO_POLICY)
    for name in CAME_WITH_PYWEBVIEW:
        assert sbomlib.refused_parts(loaded, [name]), name
    # names of today's program that only look alike
    assert sbomlib.refused_parts(loaded, ["websockets", "multiprocessing.managers"]) == []


def test_the_policy_keeps_the_web_interface_out_of_the_service_program() -> None:
    """It holds Graphviz (EPL-2.0); the service program is under the GPL because of KLayout."""
    loaded = sbomlib.Policy.load(REPO_POLICY)
    for name in ("nanomuckd/resources/ui", "nanomuckd/resources/ui/index.html",
                 "nanomuckd/resources/ui/assets/viz-BaB3p-ow.js"):
        assert [f[0] for f in sbomlib.refused_parts(loaded, [name])] == ["web-interface"], name
    assert sbomlib.refused_parts(loaded, ["nanomuckd/resources/targets/a.json"]) == []


def test_the_build_leaves_pywebview_out_and_nothing_asks_for_it() -> None:
    build = (ROOT / "scripts" / "build-windows.ps1").read_text(encoding="utf-8")
    command = build[build.index("-m PyInstaller"):build.index("if ($LASTEXITCODE -ne 0) { throw "
                                                              '"PyInstaller failed')]
    unwanted = {"webview", "pythonnet", "clr", "clr_loader"}
    assert set(re.findall(r"--exclude-module (\S+) `", command)) == unwanted
    for path in (ROOT / "daemon").rglob("*.py"):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            names = ([a.name for a in node.names] if isinstance(node, ast.Import)
                     else [node.module or ""] if isinstance(node, ast.ImportFrom) else [])
            assert not {n.split(".")[0] for n in names} & unwanted, path
    project = (ROOT / "pyproject.toml").read_text(encoding="utf-8")
    assert not re.search(r"(?i)pywebview|pythonnet|clr[-_]loader", project)


def test_the_hooks_contrib_override_is_limited_to_its_runtime_hooks() -> None:
    loaded = sbomlib.Policy.load(REPO_POLICY)
    override = loaded.override_for("pypi", "pyinstaller-hooks-contrib", "2026.7")
    assert override is not None and override["licence"] == "Apache-2.0"
    only = sbomlib.Member("m", "pypi", "pyinstaller-hooks-contrib", "2026.7")
    only.files = ["_pyinstaller_hooks_contrib/rthooks/pyi_rth_cryptography_openssl.py"]
    assert sbomlib.override_applies(override, only)
    only.files.append("_pyinstaller_hooks_contrib/stdhooks/hook-numpy.py")
    assert not sbomlib.override_applies(override, only)
    only.files = []
    assert not sbomlib.override_applies(override, only)  # unknown files never qualify


def test_every_licence_text_is_listed_with_its_hash_and_origin() -> None:
    record = read(THIRD_PARTY / "licenses" / "SOURCES.json")
    listed = {e["file"] for e in record["files"]}
    on_disk = {p.name for p in (THIRD_PARTY / "licenses").iterdir() if p.name != "SOURCES.json"}
    assert listed == on_disk
    for entry in record["files"]:
        data = (THIRD_PARTY / "licenses" / entry["file"]).read_bytes()
        assert len(data) == entry["bytes"], entry["file"]
        assert hashlib.sha256(data).hexdigest() == entry["sha256"], entry["file"]
        assert entry["origin"]["kind"] and entry["licence"] and entry["covers"]


def test_licence_texts_equal_the_files_of_the_installed_packages() -> None:
    """The texts are copies, never retyped: where the origin is installed here, compare bytes."""
    record = read(THIRD_PARTY / "licenses" / "SOURCES.json")
    compared = 0
    for entry in record["files"]:
        origin = entry["origin"]
        if origin["kind"] not in ("dist-info", "vendored-dist-info"):
            continue
        try:
            dist = importlib.metadata.distribution(origin["distribution"])
        except importlib.metadata.PackageNotFoundError:
            continue
        if dist.version != origin["version"]:
            continue
        source = Path(str(dist.locate_file(origin["path"])))
        if not source.is_file():
            continue
        assert source.read_bytes() == (THIRD_PARTY / "licenses" / entry["file"]).read_bytes(), (
            entry["file"]
        )
        compared += 1
    if compared == 0:
        pytest.skip("none of the packages the licence texts were copied from is installed here")


def test_the_python_licence_text_equals_the_interpreters_when_it_is_the_same_version() -> None:
    record = read(THIRD_PARTY / "licenses" / "SOURCES.json")
    entry = next(e for e in record["files"] if e["origin"]["kind"] == "python-installation")
    candidate = Path(sys.base_prefix) / "LICENSE.txt"
    version = ".".join(map(str, sys.version_info[:3]))
    if version != entry["origin"]["version"] or not candidate.is_file():
        pytest.skip("this interpreter is not the Python the licence text was copied from")
    assert candidate.read_bytes() == (THIRD_PARTY / "licenses" / entry["file"]).read_bytes()


# Entries that describe code a build might pack but today's bundle does not: NOTICE says what
# the installer contains, so it does not name them.
GUARD_ONLY = {"autocommand"}
# How NOTICE refers to a component whose policy name is a tool's internal id.
NOTICE_NAME = {
    "nsis-lzma-module": "LZMA compression module",
}


def test_notice_names_every_component_the_policy_ships_under_copyleft() -> None:
    notice = squash((ROOT / "NOTICE").read_text(encoding="utf-8")).lower()
    loaded = sbomlib.Policy.load(REPO_POLICY)
    for entry in loaded.decisions + loaded.embedded:
        name = str(entry["component"])
        if entry.get("ecosystem") == "provisioned" or name in GUARD_ONLY:
            continue
        assert NOTICE_NAME.get(name, name).lower() in notice, f"NOTICE does not name {name}"


def test_notice_says_what_the_installer_really_contains() -> None:
    notice = squash((ROOT / "NOTICE").read_text(encoding="utf-8"))
    assert "klayout Python package, 0.30.12 (GPL-3.0-or-later)" in notice
    # what the KLayout code in the service program means for the whole of it, in so many words
    assert ("It contains KLayout, which is licensed under the GNU General Public License, "
            "version 3 or later. This program as a whole is therefore offered to you under the "
            "GNU General Public License, version 3 or later") in notice
    assert "pthreads-win32 2.9.1 (LGPL-2.1)" in notice
    assert "PyInstaller bootloader and loader files (GPL-2.0-or-later" in notice
    assert "KLayout (GPL-2.0-or-later)" not in notice  # it was GPL-3.0-or-later all along
    assert "KLayout (GPL-3.0-or-later)" in notice  # the provisioned program, a different thing
    assert "THIRD_PARTY/SOURCE_OFFER.txt" in notice and "docs/THIRD_PARTY.md" in notice
    # what was right before is still there
    for statement in ("licensed under the Apache License, Version 2.0 (see LICENSE)",
                      "Tiny Tapeout (Apache License 2.0)", "GF180MCU KLayout DRC deck",
                      "SkyWater SKY130 PDK and open_pdks (Apache License 2.0)",
                      "and not redistributed by NanoMuck installers",
                      "OpenVAF-reloaded (GPL-3.0; run as a separate compiler"):
        assert statement in notice, statement


def test_notice_says_which_programs_hold_the_web_interface() -> None:
    """The interface brings Graphviz (EPL-2.0), so it matters which program it is packed into."""
    build = (ROOT / "scripts" / "build-windows.ps1").read_text(encoding="utf-8")
    packed = "nanomuckd/resources/ui" in build
    notice = squash((ROOT / "NOTICE").read_text(encoding="utf-8"))
    denied = "the service program does not contain it" in notice
    assert packed != denied, "NOTICE and build-windows.ps1 disagree about the web interface"


@pytest.mark.parametrize("name", ["NOTICE", "THIRD_PARTY/SOURCE_OFFER.txt"])
def test_shipped_texts_never_claim_compliance(name: str) -> None:
    text = (ROOT / name).read_text(encoding="utf-8")
    assert "compliant" not in text.lower()


def test_source_offer_is_honest_about_what_is_open() -> None:
    offer = squash((ROOT / "THIRD_PARTY" / "SOURCE_OFFER.txt").read_text(encoding="utf-8"))
    # while the owner's fields are open the text says so; the draft notice goes with them
    if sbomlib.PLACEHOLDER in offer:
        assert "This is a draft" in offer
        assert "not yet an offer anyone can accept" in offer
    if "This is a draft" in offer:
        assert "No lawyer has reviewed it" in offer
    for needed in ("klayout", "pthreads-win32", "PyInstaller", "scripts\\build-windows.ps1",
                   "valid for three years", "SBOMs published with it", "pip install -e",
                   "not guaranteed to be byte-identical"):
        assert needed in offer, needed


def test_the_checked_in_environment_sbom_is_valid_local_path_free_and_covered_by_the_policy(
    tmp_path: Path,
) -> None:
    path = ROOT / "docs" / "evidence" / "sbom-daemon-environment.cdx.json"
    if not path.is_file():
        pytest.skip("no checked-in environment SBOM")
    text = path.read_text(encoding="utf-8")
    bom = json.loads(text)
    assert sbomlib.validate_bom(bom) == []
    assert [e.message for e in schema_validator().iter_errors(bom)] == []
    for fragment in ("\\\\", "C:/", "D:/", "/Users/", "/home/", "site-packages", ".venv",
                     "AppData"):
        assert fragment not in text, f"local path fragment {fragment!r} in the evidence SBOM"
    props = {p["name"]: p["value"] for p in bom["metadata"]["properties"]}
    assert props["nanomuck:bundle-source"] == "environment"
    assert "timestamp" not in bom["metadata"]
    code, report = gate(tmp_path, {"env": bom}, bundle=False, only=("env",),
                        policy=read(REPO_POLICY), root=ROOT)
    assert code == 0, report["findings"]
    assert "klayout" in {c["component"] for c in report["copyleft"]}


def test_real_environment_closure_is_covered_by_the_policy(tmp_path: Path) -> None:
    """Shift-left of the CI gate: a runtime dependency with an unknown or undecided licence
    fails here, in the pull request that adds it, not when the installer is built."""
    target = "win32" if sys.platform == "win32" else "linux"
    out = tmp_path / "env.json"
    code = run(bundle_sbom.main, "--from-environment", "--target", target, "--output", out)
    if code != 0:
        pytest.skip("the runtime dependencies are not all installed in this environment")
    code, report = gate(tmp_path, {"env": read(out)}, bundle=False, only=("env",),
                        policy=read(REPO_POLICY), root=ROOT)
    assert code == 0, json.dumps(report["findings"], indent=1)


def test_the_documentation_covers_the_tools_and_claims_no_compliance() -> None:
    doc = (ROOT / "docs" / "THIRD_PARTY.md").read_text(encoding="utf-8")
    scripts = ("bundle_sbom.py", "cargo_sbom.py", "tool_inventory.py", "check_bundle_vs_sbom.py")
    for script in scripts:
        assert (SBOM_DIR / script).is_file()
        assert script in doc
    assert CLAIM.search(doc) is None, CLAIM.search(doc)
    for heading in ("Shipped and provisioned", "The gate", "Open questions for counsel",
                    "Proposed workflow change"):
        assert heading in doc, heading


def test_nothing_in_the_tools_writes_outside_the_paths_it_is_given(
    tmp_path: Path, world: dict[str, Any]
) -> None:
    """The tools only read their inputs: output goes where --output or --report say."""
    before = sorted(p.relative_to(FX).as_posix() for p in FX.rglob("*"))
    gate(tmp_path, world)
    run(bundle_sbom.main, *BUNDLE_ARGS, "--output", tmp_path / "x.json")
    after = sorted(p.relative_to(FX).as_posix() for p in FX.rglob("*"))
    assert before == after


def test_record_hash_helper_decodes_wheel_record_digests() -> None:
    digest = base64.urlsafe_b64encode(hashlib.sha256(b"abc").digest()).rstrip(b"=").decode()
    assert sbomlib.record_hash_to_hex(f"sha256={digest}") == hashlib.sha256(b"abc").hexdigest()
    assert sbomlib.record_hash_to_hex("md5=zzz") is None
    assert sbomlib.record_hash_to_hex("sha256=") is None
