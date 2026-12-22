"""INS-3 and QUAL-4: the release folder tool, the npm SBOM and the shipped source offer.

``scripts/release_assets.py`` (run by ``scripts/make-release-assets.ps1``) collects the files of one
release into one folder. These tests run it on a small throw-away git repository with the SBOM
generators replaced by stubs (the generators have their own tests in ``test_sbom.py``), and check
the parts that must never drift: what it refuses, that its output is deterministic, that every file
is covered by ``SHA256SUMS.txt``, that a file handed in is accepted only when it equals its pin,
that the installer brings the licence collection the folder publishes. They also check that
``THIRD_PARTY/SOURCE_OFFER.txt`` names the files the pins describe and holds no open field, and that
the licence texts copied from crate sources are still equal to them.

Nothing here downloads, builds, signs or publishes anything.
"""

from __future__ import annotations

import ast
import base64
import gzip
import hashlib
import io
import json
import re
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path
from typing import Any

import pytest
from package_fixtures import nsis_installer, one_file_program

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "scripts"
SBOM_DIR = SCRIPTS / "sbom"
FX = Path(__file__).resolve().parent / "fixtures" / "sbom"
THIRD_PARTY = ROOT / "THIRD_PARTY"

for directory in (SCRIPTS, SBOM_DIR):
    if str(directory) not in sys.path:
        sys.path.insert(0, str(directory))

import licence_zip  # noqa: E402
import npm_sbom  # noqa: E402
import personal_data_gate  # noqa: E402
import release_assets  # noqa: E402
import sbomlib  # noqa: E402

# ---------------------------------------------------------------------------------------------
# npm_sbom.py
# ---------------------------------------------------------------------------------------------

INTEGRITY_A = "sha512-" + base64.b64encode(hashlib.sha512(b"a").digest()).decode()


def small_lock() -> dict[str, Any]:
    """A tiny lockfile: a workspace, a nested copy, a dev-only package, a foreign-OS package."""
    return {
        "lockfileVersion": 3,
        "packages": {
            "": {"name": "root", "version": "1.0.0", "workspaces": ["app"],
                 "devDependencies": {"devonly": "1"}},
            "app": {"name": "@acme/app", "version": "2.0.0",
                    "dependencies": {"a": "^1", "@s/e": "^3"},
                    "devDependencies": {"devonly": "1"}},
            "node_modules/a": {
                "version": "1.2.0", "license": "MIT", "integrity": INTEGRITY_A,
                "resolved": "https://registry.npmjs.org/a/-/a-1.2.0.tgz",
                "dependencies": {"b": "^2"},
                "optionalDependencies": {"native-linux": "1"},
                "peerDependencies": {"p": "1", "q": "1"},
                "peerDependenciesMeta": {"q": {"optional": True}},
            },
            "node_modules/a/node_modules/b": {
                "version": "2.0.0", "license": "(MPL-2.0 OR Apache-2.0)"},
            "node_modules/b": {"version": "1.0.0", "license": "MIT", "dev": True},
            "node_modules/p": {"version": "1.0.0", "license": "ISC", "peer": True},
            "node_modules/q": {"version": "1.0.0", "license": "MIT", "peer": True},
            "node_modules/native-linux": {"version": "1.0.0", "license": "MIT", "optional": True,
                                          "os": ["linux"]},
            "node_modules/@s/e": {"version": "3.1.0", "license": {"type": "BSD-3-Clause"}},
            "node_modules/devonly": {"version": "1.0.0", "license": "MIT", "dev": True},
        },
    }


def test_npm_closure_follows_node_resolution_and_leaves_out_what_is_not_shipped() -> None:
    bom, components, problems = npm_sbom.build(
        small_lock(), workspace=None, licence="Apache-2.0", timestamp=None)
    assert problems == []
    versions = {(c.get("group", "") + "/" if c.get("group") else "") + c["name"]: c["version"]
                for c in components.values()}
    # the nested b that a resolves to, not the hoisted dev-only b; the peer that is required, not
    # the optional one; the scoped package; nothing that only a dev dependency reaches, and
    # nothing the lockfile limits to another operating system
    assert versions == {"a": "1.2.0", "b": "2.0.0", "p": "1.0.0", "@s/e": "3.1.0"}
    by_name = {c["name"]: c for c in bom["components"]}
    assert by_name["e"]["purl"] == "pkg:npm/%40s/e@3.1.0" and by_name["e"]["group"] == "@s"
    assert by_name["b"]["licenses"] == [{"expression": "MPL-2.0 OR Apache-2.0"}]
    assert not any(p["name"].endswith("copyleft") for p in by_name["b"]["properties"])
    assert by_name["e"]["licenses"] == [{"license": {"id": "BSD-3-Clause"}}]
    assert by_name["a"]["hashes"] == [
        {"alg": "SHA-512", "content": hashlib.sha512(b"a").hexdigest()}]
    assert bom["metadata"]["component"]["purl"] == "pkg:npm/%40acme/app@2.0.0"
    assert sbomlib.validate_bom(bom) == []
    edges = {d["ref"]: d["dependsOn"] for d in bom["dependencies"]}
    assert edges["pkg:npm/%40acme/app@2.0.0"] == sorted(
        [by_name["a"]["bom-ref"], by_name["e"]["bom-ref"]])
    assert by_name["b"]["bom-ref"] in edges[by_name["a"]["bom-ref"]]


def test_npm_unknown_licences_stay_unknown_and_missing_packages_are_reported() -> None:
    lock = small_lock()
    del lock["packages"]["node_modules/p"]["license"]
    _bom, components, _problems = npm_sbom.build(
        lock, workspace=None, licence="Apache-2.0", timestamp=None)
    unknown = [c["name"] for c in components.values()
               if c["licenses"][0].get("license", {}).get("name") == sbomlib.NOASSERTION]
    assert unknown == ["p"]
    del lock["packages"]["node_modules/@s/e"]
    _bom, _components, problems = npm_sbom.build(
        lock, workspace=None, licence="Apache-2.0", timestamp=None)
    assert any("@s/e" in problem for problem in problems)


def schema_validator() -> Any:
    jsonschema = pytest.importorskip("jsonschema")
    referencing = pytest.importorskip("referencing")
    schema_dir = FX / "schema"

    def read(name: str) -> Any:
        return json.loads((schema_dir / name).read_text(encoding="utf-8"))

    bom_schema = read("bom-1.5.SNAPSHOT.schema.json")
    base = "http://cyclonedx.org/schema/"
    resources = []
    for name, alias in (("spdx.SNAPSHOT.schema.json", "spdx.schema.json"),
                        ("jsf-0.82.SNAPSHOT.schema.json", "jsf-0.82.schema.json")):
        resource = referencing.Resource.from_contents(read(name))
        resources += [(base + name, resource), (base + alias, resource)]
    registry = referencing.Registry().with_resources(resources)
    return jsonschema.validators.validator_for(bom_schema)(bom_schema, registry=registry)


def test_the_repository_lock_gives_a_valid_npm_sbom_with_no_unknown_licence(
    tmp_path: Path,
) -> None:
    out = tmp_path / "app.json"
    assert npm_sbom.main(["--output", str(out)]) == 0
    bom = json.loads(out.read_text(encoding="utf-8"))
    assert [e.message for e in schema_validator().iter_errors(bom)] == []
    lock = json.loads((ROOT / "package-lock.json").read_text(encoding="utf-8"))
    shipped = {next(p["value"] for p in c["properties"] if p["name"] == "nanomuck:lock-path")
               for c in bom["components"]}
    not_dev = {path for path, entry in lock["packages"].items()
               if path and not entry.get("dev") and not entry.get("devOptional")
               and not entry.get("link") and "node_modules" in path}
    assert shipped <= not_dev, sorted(shipped - not_dev)  # nothing dev-only is listed
    assert {"react", "react-dom", "monaco-editor"} <= {c["name"] for c in bom["components"]}
    assert all(sbomlib.licences_to_expression(c["licenses"]) != sbomlib.NOASSERTION
               for c in bom["components"])
    again = tmp_path / "again.json"
    assert npm_sbom.main(["--output", str(again)]) == 0
    assert again.read_bytes() == out.read_bytes()  # deterministic: no clock, sorted


def test_parts_that_the_policy_found_inside_an_npm_package_are_listed_under_it() -> None:
    policy = sbomlib.Policy({"schemaVersion": 1, "decisions": [], "embeddedThirdParty": [
        {"component": "inner", "version": "9.1", "parent": "@s/e", "files": ["lib/*"],
         "licence": None, "declared": "not read", "status": "unverified",
         "evidence": "a package that is a build of something else"},
        {"component": "other", "parent": "a", "files": ["*"], "licence": "MIT",
         "status": "stated", "evidence": "read in the lock"}]})
    assert policy.validate() == []
    bom, _components, _problems = npm_sbom.build(
        small_lock(), workspace=None, licence="Apache-2.0", timestamp=None, policy=policy)
    by_name = {c["name"]: c for c in bom["components"]}
    inner = by_name["e"]["components"][0]
    assert (inner["name"], inner["version"]) == ("inner", "9.1")
    assert inner["licenses"] == [{"license": {"name": sbomlib.NOASSERTION}}]
    assert sbomlib.property_value(inner, "licence-status") == "unverified"
    assert by_name["a"]["components"][0]["licenses"] == [{"license": {"id": "MIT"}}]
    assert "components" not in by_name["b"] and sbomlib.validate_bom(bom) == []
    assert [e.message for e in schema_validator().iter_errors(bom)] == []


def test_the_shipped_web_interface_lists_graphviz_inside_viz_with_its_licence(
    tmp_path: Path,
) -> None:
    out = tmp_path / "app.json"
    assert npm_sbom.main(["--output", str(out)]) == 0
    bom = json.loads(out.read_text(encoding="utf-8"))
    viz = next(c for c in bom["components"] if c["name"] == "viz")
    nested = {n["name"]: n for n in viz["components"]}
    assert set(nested) == {"graphviz", "expat"} and nested["graphviz"]["version"] == "16.0.0"
    assert nested["graphviz"]["licenses"] == [{"license": {"id": "EPL-2.0"}}]
    # read on the project's site, not in the package: the list says so
    assert sbomlib.property_value(nested["graphviz"], "licence-status") == "stated"
    assert sbomlib.property_value(nested["graphviz"], "copyleft") == "EPL"
    assert nested["expat"]["licenses"] == [{"license": {"id": "MIT"}}]
    notice = " ".join((ROOT / "NOTICE").read_text(encoding="utf-8").split())
    assert "Graphviz 16.0.0 and Expat 2.8.4 compiled to WebAssembly" in notice
    # the pinned facts are the ones the package's own build record gives
    lock = json.loads((ROOT / "package-lock.json").read_text(encoding="utf-8"))
    assert lock["packages"]["node_modules/@viz-js/viz"]["version"] == "3.30.0"


def test_npm_licence_files_are_copied_byte_for_byte_and_gaps_show(tmp_path: Path) -> None:
    _bom, components, _problems = npm_sbom.build(
        small_lock(), workspace=None, licence="Apache-2.0", timestamp=None)
    nm = tmp_path / "node_modules"
    (nm / "a").mkdir(parents=True)
    (nm / "a" / "package.json").write_text('{"version": "1.2.0"}', encoding="utf-8")
    licence = b"MIT License\r\n\r\ncopyright holder\r\n"
    (nm / "a" / "LICENSE").write_bytes(licence)
    (nm / "a" / "ThirdPartyNotices.txt").write_bytes(b"notices of code inside a\n")  # Monaco's kind
    (nm / "a" / "LICENSE-MPL").write_bytes(b"second licence of a dual-licensed package\n")
    (nm / "a" / "license-checker.js").write_text("module.exports = 1", encoding="utf-8")
    (nm / "a" / "README.md").write_text("not a licence", encoding="utf-8")
    (nm / "p").mkdir()
    (nm / "p" / "package.json").write_text('{"version": "9.9.9"}', encoding="utf-8")
    (nm / "p" / "LICENSE").write_text("wrong version", encoding="utf-8")
    out = tmp_path / "licences"
    index = npm_sbom.collect_licences(components, nm, out)
    assert (out / "npm" / "a-1.2.0" / "LICENSE").read_bytes() == licence
    assert not (out / "npm" / "a-1.2.0" / "README.md").exists()
    assert not (out / "npm" / "a-1.2.0" / "license-checker.js").exists()  # code is not a notice
    by_name = {item["component"]: item for item in index}
    assert [f["file"] for f in by_name["a"]["files"]] == [
        "LICENSE", "LICENSE-MPL", "ThirdPartyNotices.txt"]
    assert by_name["p"]["files"] == [] and "9.9.9" in by_name["p"]["note"]
    assert by_name["b"]["files"] == [] and by_name["b"]["note"] == "not installed"


# ---------------------------------------------------------------------------------------------
# small helpers of release_assets.py
# ---------------------------------------------------------------------------------------------


def test_the_zip_depends_only_on_its_entries(tmp_path: Path) -> None:
    entries = [("b/two.txt", b"2"), ("a/one.txt", b"1" * 5000), ("README.txt", b"r")]
    first, second = tmp_path / "1.zip", tmp_path / "2.zip"
    licence_zip.deterministic_zip(first, entries)
    licence_zip.deterministic_zip(second, list(reversed(entries)))
    assert first.read_bytes() == second.read_bytes()
    with zipfile.ZipFile(first) as archive:
        assert [i.filename for i in archive.infolist()] == ["README.txt", "a/one.txt", "b/two.txt"]
        assert {i.date_time for i in archive.infolist()} == {(1980, 1, 1, 0, 0, 0)}


def test_sums_are_sorted_lf_and_read_back_by_the_readiness_audit(tmp_path: Path) -> None:
    (tmp_path / "b.bin").write_bytes(b"bb")
    (tmp_path / "A.txt").write_bytes(b"aa")
    text = release_assets.write_sums(tmp_path, ["b.bin", "A.txt"])
    assert text == (f"{hashlib.sha256(b'aa').hexdigest()}  A.txt\n"
                    f"{hashlib.sha256(b'bb').hexdigest()}  b.bin\n")
    assert (tmp_path / "SHA256SUMS.txt").read_bytes() == text.encode()
    assert release_assets.parse_sums(text) == {
        "A.txt": hashlib.sha256(b"aa").hexdigest(), "b.bin": hashlib.sha256(b"bb").hexdigest()}


def pin_for(data: bytes, **extra: Any) -> dict[str, Any]:
    pin = {"asset": "thing-1.0-source.tar.gz", "release": True, "filename": "thing-1.0.tar.gz",
           "component": "thing", "version": "1.0", "licence": "GPL-3.0-or-later",
           "url": "https://files.pythonhosted.org/packages/aa/bb/cc/thing-1.0.tar.gz",
           "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}
    pin.update(extra)
    return pin


HELD = b"held for the copy on request"
PINNED = gzip.compress(b"pinned", mtime=0)  # a real .gz: the check for personal data opens it


HELD_FILE = gzip.compress(HELD, mtime=0)
HELD_PIN = pin_for(HELD_FILE, asset="other-2.0-source.tar.gz", component="other", version="2.0",
                   filename="other-2.0.tar.gz", url="https://example.invalid/other-2.0.tar.gz")


def held_pin() -> dict[str, Any]:
    return pin_for(HELD, asset="other-2.0-source.tar.gz", release=False, component="other",
                   version="2.0", filename="other-2.0.tar.gz",
                   url="https://files.pythonhosted.org/packages/dd/ee/ff/other-2.0.tar.gz")


def test_a_file_in_the_source_folder_is_used_only_when_it_equals_its_pin(tmp_path: Path) -> None:
    data = b"source distribution bytes" * 100
    pin = pin_for(data)
    folder = tmp_path / "sources"
    with pytest.raises(release_assets.Refusal, match="does not exist"):
        release_assets.files_in_folder(folder, [pin])
    folder.mkdir()
    assert release_assets.files_in_folder(folder, [pin]) == {}
    (folder / "another-project.tar.gz").write_bytes(data)  # the right bytes under another name
    assert release_assets.files_in_folder(folder, [pin]) == {}
    given = folder / "thing-1.0.tar.gz"
    given.write_bytes(data)
    assert release_assets.files_in_folder(folder, [pin, held_pin()]) == {
        "thing-1.0-source.tar.gz": given}
    for wrong in (data[:-1] + b"?", data + b"!", data[:-1], b""):
        given.write_bytes(wrong)
        with pytest.raises(release_assets.Refusal, match="not the pinned"):
            release_assets.files_in_folder(folder, [pin])


def test_the_size_counts_as_well_as_the_digest(tmp_path: Path) -> None:
    (tmp_path / "thing-1.0.tar.gz").write_bytes(b"right")
    with pytest.raises(release_assets.Refusal, match="not the pinned 6 bytes"):
        release_assets.files_in_folder(tmp_path, [pin_for(b"right", bytes=6)])
    with pytest.raises(release_assets.Refusal, match="equals none of the pinned"):
        release_assets.verify_source_files(
            [tmp_path / "thing-1.0.tar.gz"], [pin_for(b"right", bytes=6)])


def test_a_pin_without_a_digest_equals_no_file(tmp_path: Path) -> None:
    given = tmp_path / "thing-1.0.tar.gz"
    given.write_bytes(b"right")
    pin = pin_for(b"right", sha256=None)
    assert release_assets.files_in_folder(tmp_path, [pin]) == {}
    with pytest.raises(release_assets.Refusal, match="equals none of the pinned"):
        release_assets.verify_source_files([given], [pin])


def test_the_tool_has_no_way_to_download() -> None:
    """Somebody else obtains the source files; the tool and its wrapper only compare them."""
    for name in ("release_assets.py", "sbom/licence_zip.py"):
        tree = ast.parse((SCRIPTS / name).read_text(encoding="utf-8"))
        used = {alias.name.split(".")[0] for node in ast.walk(tree)
                if isinstance(node, ast.Import) for alias in node.names}
        used |= {str(node.module).split(".")[0] for node in ast.walk(tree)
                 if isinstance(node, ast.ImportFrom)}
        assert not used & {"urllib", "http", "socket", "ftplib", "requests", "httpx"}, name
    for gone in ("--fetch-sources", "--source-cache"):
        with pytest.raises(SystemExit):
            release_assets.parse_args(["--installer", "x", gone, "y"])


@pytest.mark.parametrize("damage", [
    {"sha256": "0" * 63}, {"sha256": "A" * 64}, {"sha256": ""}, {"release": "yes"},
    {"asset": "other-2.0-source.tar.gz"}, {"filename": "OTHER-2.0.tar.gz"}, {"bytes": None}])
def test_pins_that_cannot_be_trusted_are_refused(tmp_path: Path, damage: dict[str, Any]) -> None:
    pin = pin_for(b"x", **damage)
    if "bytes" in damage:
        del pin["bytes"]
    target = tmp_path / "THIRD_PARTY" / "licenses" / "SOURCES.json"
    target.parent.mkdir(parents=True)
    target.write_text(json.dumps({"sourceArchives": [held_pin(), pin]}), encoding="utf-8")
    with pytest.raises(release_assets.Refusal):
        release_assets.load_pins(tmp_path)


# ---------------------------------------------------------------------------------------------
# what it refuses
# ---------------------------------------------------------------------------------------------

INSTALLER = "NanoMuck_1.2.3_x64-setup.exe"


def licence_collection(npm: bytes = b"licence of npm_sbom.py") -> bytes:
    """The zip that the stubs below lead to, as an installer of the same build would hold it."""
    packed = io.BytesIO()
    licence_zip.deterministic_zip(packed, [
        ("README.txt", licence_zip.licence_readme("1.2.3").encode()),
        ("bundle/LICENSE", b"licence of bundle_sbom.py"),
        ("cargo/LICENSE", b"licence of cargo_sbom.py"), ("npm/LICENSE", npm)])
    return packed.getvalue()


def setup_program(service: bytes = b"nothing private", licences: bytes | None = None) -> bytes:
    """An installer in the real format: the check for personal data opens it."""
    program = one_file_program(
        {"nanomuckd/resources/pwm-analog-chip/a.log": service}, {"nanomuckd": b"code"})
    return nsis_installer([b"installer script", b"MZ desktop shell",
                           licence_collection() if licences is None else licences, program])


SETUP = setup_program()
PAGES = b"export {};\n"
GUIDE = "# install\n"


def git_repo(path: Path) -> str:
    """A committed repository with what release_assets.py reads; returns the commit id."""
    def git(*args: str) -> str:
        done = subprocess.run(
            ["git", "-C", str(path), "-c", "user.name=t", "-c", "user.email=t@example.invalid",
             "-c", "core.autocrlf=false", *args],
            capture_output=True, text=True, check=True)
        return done.stdout.strip()

    def put(relative: str, text: str) -> None:
        target = path / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(text.encode("utf-8"))  # bytes: no line-ending conversion on Windows

    path.mkdir(parents=True)
    git("init", "-q")
    put("src-tauri/tauri.conf.json", '{"version": "1.2.3"}')
    put("src-tauri/Cargo.toml", "[package]\n")
    put("src-tauri/Cargo.lock", "version = 4\n")
    put("package-lock.json", "{}\n")
    put("docs/RELEASE_NOTES.md", "# notes\n")
    put("docs/ALPHA_TESTER_GUIDE.md", "# guide\n")
    put("docs/user-guide/INSTALL.md", GUIDE)
    put("THIRD_PARTY/licenses/SOURCES.json",
        json.dumps({"files": [], "sourceArchives": [pin_for(PINNED), held_pin()]}))
    git("add", "-A")
    git("commit", "-q", "-m", "fixture")
    return git("rev-parse", "HEAD")


def build_dir(path: Path, commit: str, *, revision: str | None = None) -> Path:
    """A build root with an installer, its manifest, a TOC directory and a daemon executable."""
    nsis = path / "src-tauri" / "target" / "release" / "bundle" / "nsis"
    nsis.mkdir(parents=True)
    installer = nsis / INSTALLER
    installer.write_bytes(SETUP)
    digest = hashlib.sha256(SETUP).hexdigest()
    short = revision or commit[:7]
    manifest = {"releaseMode": True, "revision": short, "sha256": digest, "version": "1.2.3",
                "signatureStatus": "NotSigned"}
    (nsis / (INSTALLER + ".manifest.json")).write_text(
        "\ufeff" + json.dumps(manifest, indent=4), encoding="utf-8")
    (nsis / (INSTALLER + ".sha256")).write_text(f"{digest}  {INSTALLER}\n", encoding="ascii")
    (path / "work" / "pyinstaller" / "nanomuckd").mkdir(parents=True)
    resources = path / "src-tauri" / "resources"
    resources.mkdir(parents=True)
    (resources / "nanomuckd.exe").write_bytes(b"MZ daemon")
    (resources / "revision.txt").write_text(short, encoding="ascii")
    (path / "app" / "dist" / "assets").mkdir(parents=True)
    (path / "app" / "dist" / "assets" / "index.js").write_bytes(PAGES)
    return installer


def test_a_dirty_source_tree_is_refused(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    git_repo(repo)
    release_assets.require_clean_tree(repo)
    (repo / "docs" / "RELEASE_NOTES.md").write_bytes(b"# changed\n")
    with pytest.raises(release_assets.Refusal, match="uncommitted"):
        release_assets.require_clean_tree(repo)
    subprocess.run(["git", "-C", str(repo), "checkout", "--", "."], check=True)
    release_assets.require_clean_tree(repo)
    (repo / "stray.txt").write_bytes(b"untracked")
    with pytest.raises(release_assets.Refusal, match="uncommitted"):
        release_assets.require_clean_tree(repo)


@pytest.mark.parametrize("damage", [
    "name", "version", "release-mode", "sha256", "dirty-revision", "other-revision", "sidecar"])
def test_an_installer_that_is_not_the_one_the_manifest_describes_is_refused(
    tmp_path: Path, damage: str
) -> None:
    repo = tmp_path / "repo"
    commit = git_repo(repo)
    installer = build_dir(tmp_path / "build", commit)
    manifest_path = installer.with_name(INSTALLER + ".manifest.json")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
    if damage == "name":
        renamed = installer.with_name("NanoMuck_9.9.9_x64-setup.exe")
        installer.rename(renamed)
        installer = renamed
    elif damage == "version":
        manifest["version"] = "9.9.9"
    elif damage == "release-mode":
        manifest["releaseMode"] = False
    elif damage == "sha256":
        installer.write_bytes(b"MZ another installer")
    elif damage == "dirty-revision":
        manifest["revision"] = commit[:7] + "-dirty"
    elif damage == "other-revision":
        manifest["revision"] = "0" * 7
    elif damage == "sidecar":
        installer.with_name(INSTALLER + ".sha256").write_text(
            f"{'0' * 64}  {INSTALLER}\n", encoding="ascii")
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    with pytest.raises(release_assets.Refusal):
        release_assets.verify_installer(installer, manifest_path, version="1.2.3", commit=commit)


def test_the_installer_the_manifest_describes_is_accepted(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    commit = git_repo(repo)
    installer = build_dir(tmp_path / "build", commit)
    manifest, digest = release_assets.verify_installer(
        installer, installer.with_name(INSTALLER + ".manifest.json"), version="1.2.3",
        commit=commit)
    assert digest == hashlib.sha256(SETUP).hexdigest()
    assert manifest["signatureStatus"] == "NotSigned"


# ---------------------------------------------------------------------------------------------
# the whole run, with the generators replaced by stubs
# ---------------------------------------------------------------------------------------------


def argument(args: tuple[object, ...], flag: str) -> Path:
    return Path(str(args[[str(a) for a in args].index(flag) + 1]))


@pytest.fixture
def stubbed(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """Replace the five scripts that Steps runs with functions that write plausible output."""
    state: dict[str, Any] = {"gate": "passed", "readiness": True, "calls": []}

    def script(self: release_assets.Steps, name: str, *args: object) -> tuple[int, str, str]:
        state["calls"].append(name.rsplit("/", 1)[-1])
        self.timings.append((name, 0.0))
        short = name.rsplit("/", 1)[-1]
        state[short] = [str(a) for a in args]
        if short in ("bundle_sbom.py", "cargo_sbom.py", "npm_sbom.py", "tool_inventory.py"):
            out = argument(args, "--output")
            packed = [{"name": "holder", "version": "3", "components": [
                {"name": "thing", "version": state.get("packed", "1.0")}]},
                {"name": "other", "version": "2.0"}]
            out.write_text(json.dumps({"bomFormat": "CycloneDX", "tool": short,
                                       "components": packed}), encoding="utf-8")
            if "--licence-dir" in [str(a) for a in args]:
                directory = argument(args, "--licence-dir") / short.split("_")[0]
                directory.mkdir(parents=True, exist_ok=True)
                (directory / "LICENSE").write_bytes(b"licence of " + short.encode())
            if short == "cargo_sbom.py":
                argument(args, "--save-metadata").write_text("{}", encoding="utf-8")
            return 0, "", f"{short}: summary line\nsecond line"
        if short == "check_bundle_vs_sbom.py":
            report = {"status": state["gate"], "findings": [], "warnings": [{}], "copyleft": [{}],
                      "legal": {"pendingCounselReview": ["klayout"]}}
            argument(args, "--report").write_text(json.dumps(report), encoding="utf-8")
            return (0 if state["gate"] == "passed" else 1), "", "PASSED: 0 findings"
        if short == "alpha-readiness.py":
            result = {"sourceAndArtifactChecksPassed": state["readiness"],
                      "checks": [{"id": "clean-source", "status": "passed"}]}
            return (0 if state["readiness"] else 1), json.dumps(result, indent=2) + "\n", ""
        raise AssertionError(name)

    monkeypatch.setattr(release_assets.Steps, "script", script)
    return state


def run_tool(tmp_path: Path, out_name: str, *extra: str, stamp: bool = False) -> tuple[int, Path]:
    repo = tmp_path / "repo"
    if not repo.exists():
        commit = git_repo(repo)
        build_dir(tmp_path / "build", commit)
    installer = tmp_path / "build" / "src-tauri" / "target" / "release" / "bundle" / "nsis" / (
        INSTALLER)
    output = tmp_path / out_name
    argv = ["--repo", str(repo), "--build-root", str(tmp_path / "build"), "--installer",
            str(installer), "--output", str(output), "--node-modules", str(tmp_path / "nm"), *extra]
    if (tmp_path / "sources").is_dir():
        argv += ["--source-folder", str(tmp_path / "sources")]
    if stamp:
        argv += ["--timestamp", "2026-11-24T12:00:00Z"]
    return release_assets.main(argv), output


def with_pinned_source_at_hand(tmp_path: Path) -> None:
    folder = tmp_path / "sources"
    folder.mkdir(exist_ok=True)
    (folder / "thing-1.0.tar.gz").write_bytes(PINNED)


def test_a_complete_run_writes_every_file_and_covers_each_with_a_checksum(
    tmp_path: Path, stubbed: dict[str, Any]
) -> None:
    with_pinned_source_at_hand(tmp_path)
    code, out = run_tool(tmp_path, "release")
    assert code == release_assets.EXIT_OK
    names = sorted(p.name for p in out.iterdir())
    assert names == sorted([
        INSTALLER, INSTALLER + ".sha256", INSTALLER + ".manifest.json", "SHA256SUMS.txt",
        "INSTALL.md", "RELEASE_ASSETS.md", "RELEASE_NOTES.md", "TESTER_GUIDE.md", "readiness.json",
        "sbom-app.cdx.json", "sbom-cargo.cdx.json", "sbom-daemon-bundle.cdx.json",
        "sbom-gate-report.json", "sbom-tools.cdx.json", "nanomuck-1.2.3-source.zip",
        "nanomuck-1.2.3-third-party-licences.zip", "thing-1.0-source.tar.gz"])
    sums = release_assets.parse_sums((out / "SHA256SUMS.txt").read_text(encoding="utf-8"))
    assert sorted(sums) == sorted(n for n in names if n != "SHA256SUMS.txt")
    for name, digest in sums.items():
        assert hashlib.sha256((out / name).read_bytes()).hexdigest() == digest, name
    assert (out / "thing-1.0-source.tar.gz").read_bytes() == PINNED
    assert (out / INSTALLER).read_bytes() == SETUP
    assert (out / (INSTALLER + ".sha256")).read_text(encoding="ascii") == (
        f"{hashlib.sha256(SETUP).hexdigest()}  {INSTALLER}\n")
    assert (out / "RELEASE_NOTES.md").read_text(encoding="utf-8") == "# notes\n"
    assert (out / "INSTALL.md").read_text(encoding="utf-8") == GUIDE
    assert not (tmp_path / "release.partial").exists()


def test_the_source_archive_is_the_exact_commit_and_says_so(
    tmp_path: Path, stubbed: dict[str, Any]
) -> None:
    with_pinned_source_at_hand(tmp_path)
    code, out = run_tool(tmp_path, "release")
    assert code == 0
    commit = subprocess.run(["git", "-C", str(tmp_path / "repo"), "rev-parse", "HEAD"],
                            capture_output=True, text=True, check=True).stdout.strip()
    with zipfile.ZipFile(out / "nanomuck-1.2.3-source.zip") as archive:
        assert archive.comment.decode() == commit
        names = archive.namelist()
        assert "nanomuck-1.2.3/src-tauri/tauri.conf.json" in names
        assert not any(".git/" in n for n in names)
    text = (out / "RELEASE_ASSETS.md").read_text(encoding="utf-8")
    assert f"`{commit}`" in text and "Status: COMPLETE" in text
    assert "NotSigned" in text and "does not establish" in text


def test_the_folder_is_the_same_bytes_every_time(tmp_path: Path, stubbed: dict[str, Any]) -> None:
    with_pinned_source_at_hand(tmp_path)
    assert run_tool(tmp_path, "one", stamp=True)[0] == 0
    assert run_tool(tmp_path, "two", stamp=True)[0] == 0
    one, two = tmp_path / "one", tmp_path / "two"
    assert sorted(p.name for p in one.iterdir()) == sorted(p.name for p in two.iterdir())
    for path in one.iterdir():
        assert path.read_bytes() == (two / path.name).read_bytes(), path.name
    assert "2026-11-24T12:00:00Z" in (one / "RELEASE_ASSETS.md").read_text(encoding="utf-8")


def test_a_pin_that_is_not_a_release_file_never_goes_into_the_folder(
    tmp_path: Path, stubbed: dict[str, Any]
) -> None:
    with_pinned_source_at_hand(tmp_path)
    code, out = run_tool(tmp_path, "first")
    assert code == release_assets.EXIT_OK  # a held file that is not at hand does not block
    text = (out / "RELEASE_ASSETS.md").read_text(encoding="utf-8")
    assert "## Pinned, not part of this folder" in text
    assert "other-2.0-source.tar.gz" in text and "not handed in" in text
    (tmp_path / "sources" / "other-2.0.tar.gz").write_bytes(HELD)
    code, out = run_tool(tmp_path, "second")
    assert code == release_assets.EXIT_OK
    assert "the file handed in equals the pin" in (
        out / "RELEASE_ASSETS.md").read_text(encoding="utf-8")
    for name in ("first", "second"):
        assert not (tmp_path / name / "other-2.0-source.tar.gz").exists()


def test_files_handed_in_one_by_one_are_checked_against_their_pins(
    tmp_path: Path, stubbed: dict[str, Any]
) -> None:
    given = tmp_path / "given" / "a-name-of-their-own.tar.gz"
    given.parent.mkdir()
    given.write_bytes(PINNED)
    held = tmp_path / "given" / "other-2.0.tar.gz"
    held.write_bytes(HELD)
    code, out = run_tool(tmp_path, "out", "--source-file", str(given), "--source-file", str(held))
    assert code == release_assets.EXIT_OK
    assert (out / "thing-1.0-source.tar.gz").read_bytes() == PINNED  # under its asset name
    assert not (out / "other-2.0-source.tar.gz").exists()  # a held file is reported, not published
    text = (out / "RELEASE_ASSETS.md").read_text(encoding="utf-8")
    assert "a file given with --source-file; its size and SHA-256 equal the pin" in text


def test_every_release_pin_must_be_handed_in_and_each_is_listed(
    tmp_path: Path, stubbed: dict[str, Any], capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two files to publish, one of them at hand: refused, and the message says which to get."""
    monkeypatch.setitem(globals(), "held_pin", lambda: {**HELD_PIN, "release": True})
    with_pinned_source_at_hand(tmp_path)
    code, out = run_tool(tmp_path, "out")
    error = capsys.readouterr().err
    assert code == release_assets.EXIT_REFUSED and not out.exists()
    assert f"other-2.0.tar.gz ({len(HELD_FILE)} bytes)" in error and "thing-1.0" not in error
    assert "downloads nothing" in error and "--source-folder" in error
    (tmp_path / "sources" / "other-2.0.tar.gz").write_bytes(HELD_FILE)
    code, out = run_tool(tmp_path, "out")
    assert code == release_assets.EXIT_OK
    sums = release_assets.parse_sums((out / "SHA256SUMS.txt").read_text(encoding="utf-8"))
    text = (out / "RELEASE_ASSETS.md").read_text(encoding="utf-8")
    for asset, data in (("thing-1.0-source.tar.gz", PINNED),
                        ("other-2.0-source.tar.gz", HELD_FILE)):
        assert (out / asset).read_bytes() == data
        assert sums[asset] == hashlib.sha256(data).hexdigest()
        assert f"| `{asset}` |" in text and "a file from the source folder" in text


@pytest.mark.parametrize("damage", ["content", "size"])
def test_a_wrong_file_in_the_source_folder_stops_the_run_before_anything_is_written(
    tmp_path: Path, stubbed: dict[str, Any], capsys: pytest.CaptureFixture[str], damage: str
) -> None:
    with_pinned_source_at_hand(tmp_path)
    (tmp_path / "sources" / "thing-1.0.tar.gz").write_bytes(
        PINNED[:-1] + b"?" if damage == "content" else PINNED + b"!")
    # not even a run that allows missing files takes a wrong one for a missing one
    code, out = run_tool(tmp_path, "out", "--allow-missing-sources")
    assert code == release_assets.EXIT_REFUSED and "not the pinned" in capsys.readouterr().err
    assert not out.exists() and not (tmp_path / "out.partial").exists()


def test_a_release_pin_without_a_digest_keeps_the_folder_from_being_ready(
    tmp_path: Path, stubbed: dict[str, Any], capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(
        globals(), "held_pin", lambda: {**HELD_PIN, "release": True, "sha256": None})
    with_pinned_source_at_hand(tmp_path)
    (tmp_path / "sources" / "other-2.0.tar.gz").write_bytes(HELD_FILE)  # at hand, not comparable
    code, out = run_tool(tmp_path, "out")
    assert code == release_assets.EXIT_REFUSED and not out.exists()
    assert "no SHA-256 recorded in SOURCES.json yet" in capsys.readouterr().err
    code, out = run_tool(tmp_path, "out", "--allow-missing-sources")
    assert code == release_assets.EXIT_NOT_PUBLISHABLE
    text = (out / "RELEASE_ASSETS.md").read_text(encoding="utf-8")
    assert "NOT READY TO PUBLISH" in text and "no SHA-256 recorded yet" in text
    assert not (out / "other-2.0-source.tar.gz").exists()


@pytest.mark.parametrize("damage", ["content", "size", "missing", "unknown"])
def test_a_file_that_does_not_equal_a_pin_is_refused_and_nothing_is_written(
    tmp_path: Path, stubbed: dict[str, Any], capsys: pytest.CaptureFixture[str], damage: str
) -> None:
    bad = tmp_path / "given" / "thing-1.0.tar.gz"
    bad.parent.mkdir()
    bad.write_bytes({"content": PINNED[:-1] + b"?", "size": PINNED + b"!",
                     "unknown": b"something else"}.get(damage, PINNED))
    if damage == "missing":
        bad.unlink()
    code, out = run_tool(tmp_path, "out", "--source-file", str(bad))
    assert code == release_assets.EXIT_REFUSED
    error = capsys.readouterr().err
    assert ("does not exist" if damage == "missing" else "equals none of the pinned") in error
    assert not out.exists() and not (tmp_path / "out.partial").exists()


def test_a_missing_pinned_source_refuses_unless_it_is_allowed_and_then_says_so(
    tmp_path: Path, stubbed: dict[str, Any], capsys: pytest.CaptureFixture[str]
) -> None:
    code, out = run_tool(tmp_path, "refused")
    assert code == release_assets.EXIT_REFUSED and not out.exists()
    assert "--source-folder" in capsys.readouterr().err
    assert not (tmp_path / "refused.partial").exists()  # it refused before writing anything
    code, out = run_tool(tmp_path, "partial", "--allow-missing-sources")
    assert code == release_assets.EXIT_NOT_PUBLISHABLE
    text = (out / "RELEASE_ASSETS.md").read_text(encoding="utf-8")
    assert "NOT READY TO PUBLISH" in text and "**MISSING**" in text and "thing-1.0-source" in text
    assert not (out / "thing-1.0-source.tar.gz").exists()


@pytest.mark.parametrize(("gate", "readiness"), [("failed", True), ("passed", False)])
def test_a_failed_check_is_written_down_and_exits_one(
    tmp_path: Path, stubbed: dict[str, Any], gate: str, readiness: bool
) -> None:
    with_pinned_source_at_hand(tmp_path)
    stubbed["gate"], stubbed["readiness"] = gate, readiness
    code, out = run_tool(tmp_path, "release")
    assert code == release_assets.EXIT_CHECK_FAILED
    assert "NOT READY TO PUBLISH" in (out / "RELEASE_ASSETS.md").read_text(encoding="utf-8")


def test_a_run_from_another_tree_than_the_source_commit_is_not_publishable(
    tmp_path: Path, stubbed: dict[str, Any]
) -> None:
    with_pinned_source_at_hand(tmp_path)
    repo = tmp_path / "repo"
    first_commit = git_repo(repo)
    build_dir(tmp_path / "build", first_commit)
    (repo / "NEWS.txt").write_bytes(b"later work\n")
    subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True)
    subprocess.run(["git", "-C", str(repo), "-c", "user.name=t",
                    "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "later"],
                   check=True)
    code, out = run_tool(tmp_path, "release", "--commit", first_commit)
    assert code == release_assets.EXIT_NOT_PUBLISHABLE
    text = (out / "RELEASE_ASSETS.md").read_text(encoding="utf-8")
    assert "the tools ran in tree" in text
    with zipfile.ZipFile(out / "nanomuck-1.2.3-source.zip") as archive:
        assert archive.comment.decode() == first_commit
        assert "nanomuck-1.2.3/NEWS.txt" not in archive.namelist()


def test_a_non_empty_output_folder_and_a_built_dirty_tree_are_refused(
    tmp_path: Path, stubbed: dict[str, Any], capsys: pytest.CaptureFixture[str]
) -> None:
    with_pinned_source_at_hand(tmp_path)
    assert run_tool(tmp_path, "release")[0] == 0
    assert run_tool(tmp_path, "release")[0] == release_assets.EXIT_REFUSED
    assert "not empty" in capsys.readouterr().err
    (tmp_path / "repo" / "stray.txt").write_bytes(b"x")
    assert run_tool(tmp_path, "other")[0] == release_assets.EXIT_REFUSED
    assert "uncommitted" in capsys.readouterr().err
    assert not (tmp_path / "other").exists() and not (tmp_path / "other.partial").exists()


def test_a_daemon_from_another_build_than_the_installer_is_refused(
    tmp_path: Path, stubbed: dict[str, Any], capsys: pytest.CaptureFixture[str]
) -> None:
    with_pinned_source_at_hand(tmp_path)
    repo = tmp_path / "repo"
    commit = git_repo(repo)
    build_dir(tmp_path / "build", commit)
    (tmp_path / "build" / "src-tauri" / "resources" / "revision.txt").write_text(
        "abcdef0", encoding="ascii")
    assert run_tool(tmp_path, "release")[0] == release_assets.EXIT_REFUSED
    assert "not from one build" in capsys.readouterr().err


# ---------------------------------------------------------------------------------------------
# personal data stops the release folder
# ---------------------------------------------------------------------------------------------

PLANTED = "C:" + "\\Users\\" + "Zo" + "ltan"  # put together here: the source check reads this file


@pytest.fixture(autouse=True)
def no_private_list(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(personal_data_gate.TERMS_VARIABLE, raising=False)


@pytest.mark.parametrize("place", ["service program", "source archive", "licence files",
                                   "pages of the window", "index", "build manifest"])
def test_personal_data_in_any_input_stops_the_release_folder(
    tmp_path: Path, stubbed: dict[str, Any], capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch, place: str
) -> None:
    if place == "pages of the window":
        monkeypatch.setitem(globals(), "PAGES", PLANTED.encode())
    if place == "service program":
        monkeypatch.setitem(globals(), "SETUP", setup_program(PLANTED.encode()))
    if place == "licence files":  # the installer of that build holds the same collection
        monkeypatch.setitem(globals(), "SETUP", setup_program(
            licences=licence_collection(PLANTED.encode())))
    if place == "source archive":
        monkeypatch.setitem(globals(), "GUIDE", f"# install {PLANTED}\n")
    with_pinned_source_at_hand(tmp_path)
    if place in ("licence files", "index"):
        before = release_assets.Steps.script

        def script(self: release_assets.Steps, name: str, *args: object) -> tuple[int, str, str]:
            code, out, err = before(self, name, *args)
            if name.endswith("npm_sbom.py") and place == "licence files":
                (argument(args, "--licence-dir") / "npm" / "LICENSE").write_text(PLANTED)
            return code, out, f"read {PLANTED}" if place == "index" else err

        monkeypatch.setattr(release_assets.Steps, "script", script)
    if place == "build manifest":
        build_dir(tmp_path / "build", git_repo(tmp_path / "repo"))
        manifest = next((tmp_path / "build").rglob("*.manifest.json"))
        data = json.loads(manifest.read_text(encoding="utf-8-sig"))
        manifest.write_text(json.dumps({**data, "builtIn": PLANTED}), encoding="utf-8")
    code, out = run_tool(tmp_path, "release")
    error = capsys.readouterr().err
    assert code == release_assets.EXIT_REFUSED and not out.exists()
    assert "the check for personal data did not pass" in error and "FOUND home-folder: " in error
    assert PLANTED not in error


def test_a_published_source_is_recognised_by_its_content_and_not_by_its_name(
    tmp_path: Path, stubbed: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Its authors' addresses are theirs, and it is passed on unchanged."""
    monkeypatch.setitem(globals(), "PINNED", gzip.compress(PLANTED.encode(), mtime=0))
    with_pinned_source_at_hand(tmp_path)
    code, out = run_tool(tmp_path, "release")
    text = (out / "RELEASE_ASSETS.md").read_text(encoding="utf-8")
    assert code == 0 and "1 published source archive recognised by SHA-256" in text
    published = personal_data_gate.load_published(
        tmp_path / "repo" / personal_data_gate.PINS_FILE)
    changed = tmp_path / "changed" / "thing-1.0-source.tar.gz"
    changed.parent.mkdir()
    changed.write_bytes(gzip.compress(PLANTED.encode() + b"!", mtime=0))
    gate = personal_data_gate.Gate(published=published)
    gate.scan_package([changed.parent])
    assert gate.unchanged == 0 and gate.findings
    with pytest.raises(personal_data_gate.Unreadable, match="published source files"):
        personal_data_gate.load_published(tmp_path / "nothing.json")


@pytest.mark.parametrize(("packed", "held"), [("1.1", "1.1"), (None, "None")])
def test_the_source_of_another_version_than_the_packed_one_is_refused(
    tmp_path: Path, stubbed: dict[str, Any], capsys: pytest.CaptureFixture[str],
    packed: str | None, held: str
) -> None:
    stubbed["packed"] = packed
    with_pinned_source_at_hand(tmp_path)
    code, out = run_tool(tmp_path, "release")
    assert code == release_assets.EXIT_REFUSED and not out.exists()
    error = capsys.readouterr().err
    assert f"the build holds thing in version {held}, but the pinned source is 1.0" in error


def test_a_source_with_solutions_of_the_course_makes_no_release_folder(
    tmp_path: Path, stubbed: dict[str, Any], capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(globals(), "GUIDE", f"# install\n{release_assets.COURSE_MARK}\n")
    with_pinned_source_at_hand(tmp_path)
    code, out = run_tool(tmp_path, "release")
    assert code == release_assets.EXIT_REFUSED and not out.exists()
    assert "solutions of the course" in capsys.readouterr().err


def test_an_installer_that_cannot_be_opened_stops_the_release_folder(
    tmp_path: Path, stubbed: dict[str, Any], capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(globals(), "SETUP", b"MZ installer in another format")
    with_pinned_source_at_hand(tmp_path)
    code, out = run_tool(tmp_path, "release")
    assert code == release_assets.EXIT_REFUSED and not out.exists()
    assert "the installer could not be opened" in capsys.readouterr().err


def test_the_index_says_what_was_looked_for(
    tmp_path: Path, stubbed: dict[str, Any], capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch
) -> None:
    with_pinned_source_at_hand(tmp_path)
    code, out = run_tool(tmp_path, "without")
    text = (out / "RELEASE_ASSETS.md").read_text(encoding="utf-8")
    assert code == 0 and "private terms: not checked" in text and "1 installer, 1 program," in text
    assert "private terms: not checked" in capsys.readouterr().out
    words = tmp_path / "words.txt"
    words.write_text("hush-hush\n", encoding="utf-8")
    monkeypatch.setenv(personal_data_gate.TERMS_VARIABLE, str(words))
    code, out = run_tool(tmp_path, "with")
    text = (out / "RELEASE_ASSETS.md").read_text(encoding="utf-8")
    assert code == 0 and "private terms: 1 checked" in text and "hush" not in text.lower()


def test_the_index_and_the_guide_begin_with_what_stops_an_unsigned_program(
    tmp_path: Path, stubbed: dict[str, Any]
) -> None:
    with_pinned_source_at_hand(tmp_path)
    _code, out = run_tool(tmp_path, "release")
    index = (out / "RELEASE_ASSETS.md").read_text(encoding="utf-8")
    head = index.split("| | |", 1)[0]
    assert "read `INSTALL.md` first" in head and release_assets.UNSIGNED_NOTE in head
    guide = " ".join((ROOT / "docs/user-guide/INSTALL.md").read_text(encoding="utf-8").split())
    assert release_assets.UNSIGNED_NOTE in guide[:600]


# ---------------------------------------------------------------------------------------------
# the shipped source offer and the pins it names
# ---------------------------------------------------------------------------------------------


def pins() -> list[dict[str, Any]]:
    record = json.loads((THIRD_PARTY / "licenses" / "SOURCES.json").read_text(encoding="utf-8"))
    return record["sourceArchives"]


def test_the_pinned_source_files_are_well_formed() -> None:
    found = {p["component"]: p for p in pins()}
    assert set(found) == {"klayout", "pyinstaller", "graphviz", "expat", "pthreads-win32"}
    assert len(found) == len(pins())
    for name, pin in found.items():
        assert pin["release"] is True, name  # each is published next to the installer
        assert isinstance(pin["bytes"], int) and pin["bytes"] > 300_000
        assert pin["asset"] == f"{name}-{pin['version']}-source.tar.gz"
        assert pin["url"].startswith("https://") and pin["url"].endswith("/" + pin["filename"])
        assert pin["licence"] and pin["covers"] and pin["digestOrigin"]
        if pin["sha256"] is None:  # nobody has the file yet: the pin says so and blocks a release
            assert pin["digestOrigin"].startswith("the SHA-256 is not known"), name
        else:
            assert re.fullmatch(r"[0-9a-f]{64}", pin["sha256"]), name
    for name in ("klayout", "pyinstaller"):
        assert found[name]["url"].startswith("https://files.pythonhosted.org/packages/")
    assert release_assets.load_pins(ROOT) == pins()


def test_the_pins_of_graphviz_and_expat_are_the_build_inputs_of_the_npm_package() -> None:
    record = ROOT / "node_modules" / "@viz-js" / "viz" / "lib" / "provenance.json"
    if not record.is_file():
        pytest.skip("the npm packages are not installed here")
    build = json.loads(record.read_text(encoding="utf-8"))["predicate"]["buildDefinition"]
    inputs = {d["uri"]: d["digest"]["sha256"] for d in build["resolvedDependencies"]}
    for pin in pins():
        if pin["component"] in ("graphviz", "expat"):
            assert inputs[pin["url"]] == pin["sha256"], pin["component"]
            assert "provenance.json" in pin["digestOrigin"]
    policy = json.loads((THIRD_PARTY / "policy.json").read_text(encoding="utf-8"))
    inside = {e["component"]: e["version"] for e in policy["embeddedThirdParty"]
              if e["parent"] == "@viz-js/viz"}
    assert inside == {p["component"]: p["version"] for p in pins()
                      if p["component"] in ("graphviz", "expat")}


def test_the_pinned_klayout_is_the_version_the_daemon_bundles() -> None:
    policy = json.loads((THIRD_PARTY / "policy.json").read_text(encoding="utf-8"))
    licence_file = next(e for e in policy["decisions"] if e["component"] == "klayout"
                        and e["ecosystem"] == "pypi")["licenceTexts"][0]
    klayout = next(p for p in pins() if p["component"] == "klayout")
    assert klayout["version"] in licence_file  # klayout-0.30.12-GPL-3.0-or-later.txt
    pyinstaller = next(p for p in pins() if p["component"] == "pyinstaller")
    pyinstaller_file = next(e for e in policy["decisions"] if e["component"] == "pyinstaller"
                            )["licenceTexts"][0]
    assert pyinstaller["version"] in pyinstaller_file


def test_the_source_offer_names_every_pinned_file_and_has_no_open_field() -> None:
    offer = " ".join((THIRD_PARTY / "SOURCE_OFFER.txt").read_text(encoding="utf-8").split())
    assert sbomlib.PLACEHOLDER not in offer
    for pin in pins():
        if pin["release"]:
            assert pin["asset"] in offer, pin["asset"]  # a file the release publishes
        else:
            # a file that is only pinned: the offer names the component and says it is on request
            assert pin["component"].lower() in offer.lower() and "on request" in offer, pin
    for needed in ("nanomuck-<version>-source.zip", "SHA256SUMS.txt", "RELEASE_ASSETS.md",
                   "sbom-daemon-bundle.cdx.json", "sbom-cargo.cdx.json",
                   "nanomuck-<version>-third-party-licences.zip",
                   "To ask, open an issue at https://github.com/", "three years",
                   "pthreads-win32", "git init"):
        assert needed in offer, needed
    assert "This is a draft" not in offer


def test_no_shipped_legal_text_holds_an_email_address_or_a_placeholder() -> None:
    address = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z0-9.-]+")
    for name in ("NOTICE", "THIRD_PARTY/SOURCE_OFFER.txt"):
        text = (ROOT / name).read_text(encoding="utf-8")
        found = [m for m in address.findall(text) if m != "builder@example.invalid"]
        assert found == [], (name, found)
        assert sbomlib.PLACEHOLDER not in text and "TODO" not in text, name
        assert not re.search(r"(?i)\b(alpha|beta)\b", text), name  # ships with every build


def test_the_notice_says_what_the_updater_added() -> None:
    notice = " ".join((ROOT / "NOTICE").read_text(encoding="utf-8").split())
    for needed in ("tauri-plugin-updater 2.12.0", "ring 0.17.14 is a mixture",
                   "minisign-verify 0.2.5", "rust-crypto", "fiat-crypto", "once_cell",
                   "ISC", "klayout Python package, 0.30.12 (GPL-3.0-or-later)",
                   "third-party-licences.zip"):
        assert needed in notice, needed


def test_licence_texts_copied_from_crate_sources_still_equal_them(tmp_path: Path) -> None:
    """The texts are copies, never retyped: compare each crate-source text with the crate."""
    if shutil.which("cargo") is None:
        pytest.skip("cargo is not installed")
    import cargo_sbom

    try:
        metadata = cargo_sbom.run_cargo_metadata(
            "cargo", ROOT / "src-tauri" / "Cargo.toml", cargo_sbom.DEFAULT_PLATFORM)
    except (RuntimeError, OSError, subprocess.TimeoutExpired):
        pytest.skip("cargo metadata --locked --offline cannot read the local crate cache")
    directories = {(p["name"], p["version"]): Path(p["manifest_path"]).parent
                   for p in metadata["packages"]}
    record = json.loads((THIRD_PARTY / "licenses" / "SOURCES.json").read_text(encoding="utf-8"))
    compared = 0
    for entry in record["files"]:
        origin = entry["origin"]
        if origin["kind"] != "crate-source":
            continue
        crate = directories.get((origin["crate"], origin["version"]))
        if crate is None or not (crate / origin["path"]).is_file():
            continue
        assert (crate / origin["path"]).read_bytes() == (
            THIRD_PARTY / "licenses" / entry["file"]).read_bytes(), entry["file"]
        compared += 1
    if compared == 0:
        pytest.skip("none of the crates the licence texts were copied from is in the local cache")
    assert compared >= 9  # cssparser and the eight added for the updater crates


def test_every_embedded_entry_for_a_crate_names_a_crate_of_the_shell() -> None:
    """A policy entry for code inside a crate is dead if the crate left the closure."""
    lock = (ROOT / "src-tauri" / "Cargo.lock").read_text(encoding="utf-8")
    crates = set(re.findall(r'^name = "([^"]+)"', lock, re.MULTILINE))
    policy = json.loads((THIRD_PARTY / "policy.json").read_text(encoding="utf-8"))
    for entry in policy["embeddedThirdParty"]:
        if entry["parent"] in ("ring", "minisign-verify"):
            assert entry["parent"] in crates
            assert "THIRD_PARTY/licenses/" in entry["evidence"] + entry.get("rationale", "")


def test_the_powershell_wrapper_passes_what_the_python_tool_needs() -> None:
    script = (SCRIPTS / "make-release-assets.ps1").read_text(encoding="utf-8")
    for needed in ("release_assets.py", "'--source-folder', $SourceFolder",
                   "'--source-file', $File", "'--allow-missing-sources'",
                   "exit $LASTEXITCODE", "NanoMuck_${Version}_x64-setup.exe"):
        assert needed in script, needed
    assert "Invoke-WebRequest" not in script and "git push" not in script
    help_text = script.split("#>", 1)[0]
    assert "-SourceFolder <folder>" in help_text and "It downloads nothing." in help_text
    assert "Fetch" not in script
    # every switch that the wrapper passes is one that the tool knows
    passed = set(re.findall(r"'(--[a-z-]+)'", script))
    known = release_assets.parse_args(["--installer", "x"])
    assert passed and all(hasattr(known, flag[2:].replace("-", "_")) for flag in passed)


# ---------------------------------------------------------------------------------------------
# the licence collection in the installer
# ---------------------------------------------------------------------------------------------


def test_an_installer_without_the_same_licence_collection_is_refused(
    tmp_path: Path, stubbed: dict[str, Any], capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch
) -> None:
    for number, held in enumerate((b"", licence_collection(b"of another package version"))):
        monkeypatch.setitem(globals(), "SETUP", setup_program(licences=held))
        case = tmp_path / str(number)
        case.mkdir()
        with_pinned_source_at_hand(case)
        code, out = run_tool(case, "release")
        assert code == release_assets.EXIT_REFUSED and not out.exists()
        assert "the installer does not hold nanomuck-1.2.3-third-party-licences.zip" in (
            capsys.readouterr().err)


def test_the_licence_gate_is_given_all_four_lists_and_the_lockfile(
    tmp_path: Path, stubbed: dict[str, Any]
) -> None:
    with_pinned_source_at_hand(tmp_path)
    assert run_tool(tmp_path, "release")[0] == 0
    args = stubbed["check_bundle_vs_sbom.py"]
    lists = {Path(args[i + 1]).name for i, a in enumerate(args) if a == "--sbom"}
    assert lists == {"sbom-daemon-bundle.cdx.json", "sbom-cargo.cdx.json", "sbom-app.cdx.json",
                     "sbom-tools.cdx.json"}
    assert lists == {p.name for p in (tmp_path / "release").glob("sbom-*.cdx.json")}
    assert Path(args[args.index("--npm-lock") + 1]).name == "package-lock.json"


RESOURCE = "work/installer/third-party-licences.zip"


def test_the_installer_ships_the_collection_that_the_build_makes_before_it() -> None:
    config = json.loads((ROOT / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8"))
    resources = config["bundle"]["resources"]
    assert resources["../" + RESOURCE] == "THIRD_PARTY/third-party-licences.zip"
    build = (SCRIPTS / "build-windows.ps1").read_text(encoding="utf-8")
    made = build.index('"scripts\\sbom\\licence_zip.py"')
    assert RESOURCE.replace("/", "\\") in build
    assert build.index("-m PyInstaller") < made < build.index("npm run tauri")
    # a failure of either step stops the build
    after = build[made:build.index("npm run tauri")]
    assert after.index("if ($LASTEXITCODE -ne 0) { throw") < after.index("Push-Location")
    # the file is made by the build and is not part of the source
    ignored = subprocess.run(["git", "-C", str(ROOT), "check-ignore", "-q", RESOURCE], check=False)
    assert ignored.returncode == 0


class Generators:
    """Stands in for the three list generators; writes what they would copy."""

    def __init__(self, fail: str = "") -> None:
        self.fail, self.names = fail, []

    def __call__(self, python: str, name: str, *args: object) -> None:
        self.names.append(name)
        if name == self.fail:
            raise ValueError(f"{name} failed (exit 2): no such crate")
        directory = argument(args, "--licence-dir") / name.split("_")[0]
        directory.mkdir(parents=True)
        (directory / "LICENSE").write_bytes(b"licence of " + name.encode())


def licence_args(tmp_path: Path, toc: str = "[('nanomuckd.app', 'app.py', 'PYMODULE')]",
                 ) -> list[str]:
    repo, work = tmp_path / "repo", tmp_path / "analysis"
    for folder in (repo / "src-tauri", work):
        folder.mkdir(parents=True, exist_ok=True)
    (repo / "src-tauri" / "tauri.conf.json").write_text('{"version": "1.2.3"}', encoding="utf-8")
    (work / "Analysis-00.toc").write_text(toc, encoding="utf-8")
    return ["--toc", str(work), "--exe", str(tmp_path / "nanomuckd.exe"),
            "--repo", str(repo), "--output", str(tmp_path / "out" / "licences.zip")]


def test_the_licence_collection_of_a_build_is_the_same_bytes_every_time(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    generators = Generators()
    monkeypatch.setattr(licence_zip, "run_generator", generators)
    out = tmp_path / "out" / "licences.zip"
    assert licence_zip.main(licence_args(tmp_path)) == 0
    first = out.read_bytes()
    assert generators.names == ["bundle_sbom.py", "cargo_sbom.py", "npm_sbom.py"]
    assert licence_zip.main(licence_args(tmp_path)) == 0 and out.read_bytes() == first
    assert first == licence_collection()  # what release_assets.py makes from the same files


def test_a_failed_collection_leaves_no_older_one_for_the_installer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    out = tmp_path / "out" / "licences.zip"
    out.parent.mkdir()
    out.write_bytes(b"of an earlier build")
    monkeypatch.setattr(licence_zip, "run_generator", Generators(fail="cargo_sbom.py"))
    assert licence_zip.main(licence_args(tmp_path)) == 2
    assert "no such crate" in capsys.readouterr().err and not out.exists()


@pytest.mark.parametrize("packed", [
    "('webview.window', 'x', 'PYMODULE')", "('webview', 'x', 'PYMODULE')",
    "('webview\\\\lib\\\\Microsoft.Web.WebView2.Core.dll', 'x', 'BINARY')",
    "('some/other/package/WebView2Loader.dll', 'x', 'BINARY')", "('clr', 'x', 'PYMODULE')",
    "('pythonnet/runtime/netstandard.dll', 'x', 'BINARY')",
    "('clr_loader/ffi/dlls/amd64/ClrLoader.dll', 'x', 'BINARY')"])
def test_a_service_program_with_a_part_that_is_not_shipped_stops_the_installer_build(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str],
    packed: str
) -> None:
    """With the repository's own policy: the packages that came with pywebview stay out."""
    generators = Generators()
    monkeypatch.setattr(licence_zip, "run_generator", generators)
    toc = f"[('nanomuckd.app', 'app.py', 'PYMODULE'), {packed}]"
    assert licence_zip.main(licence_args(tmp_path, toc)) == 2
    assert "the service program holds" in capsys.readouterr().err
    assert generators.names == [] and not (tmp_path / "out" / "licences.zip").exists()
