"""TC-1 (versioned toolchain manifest) and TC-2 (portable project lock, resolved before every run).

A fake runtime answers with the exact strings the managed runtime printed on the developer machine
(docs/evidence/rtl-to-gds-counter.json), so nothing here needs WSL or an EDA tool. One opt-in test
(NANOMUCK_NATIVE_TESTS=1) asks the real managed runtime which bundle it matches.
"""

from __future__ import annotations

import asyncio
import copy
import importlib.util
import json
import os
import re
import shutil
import threading
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from nanomuckd import pdks as pdk_registry
from nanomuckd.events import EventHub
from nanomuckd.flows import FlowFailed
from nanomuckd.jobs import FlowJobManager
from nanomuckd.models import FlowAdapterStatus, RuntimeStatus
from nanomuckd.pipeline import build_pipeline
from nanomuckd.pipeline_runs import PipelineManager
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import ProcessResult, Runtime
from nanomuckd.toolchains import draft
from nanomuckd.toolchains import lock as lockmod
from nanomuckd.toolchains import manifest as mf
from nanomuckd.toolchains.api import build_router
from nanomuckd.toolchains.installed import (
    LIBRELANE_CHECKOUT,
    RUNTIME_DOCTOR,
    detect_installed,
    parse_os_release,
    parse_pdk_sources,
)
from nanomuckd.toolchains.record import read_environment
from nanomuckd.toolchains.resolve import (
    EnvironmentResolver,
    ToolchainRefused,
    resolve_environment,
)
from nanomuckd.toolchains.versions import normalize_version, same_revision

ROOT = Path(__file__).resolve().parents[2]
CANDIDATE = ROOT / "runtime" / "toolchains" / "lts-candidate.json"
EVIDENCE = ROOT / "docs" / "evidence" / "rtl-to-gds-counter.json"
FIXED_NOW = datetime(2026, 11, 23, 12, 0, 0, tzinfo=UTC)

COMMIT = "f24e0ea5db2260719e9a0c7d51d07db74a87fa23"
YOSYS_SHA = "7326bb7d6641500ecb285c291a54a662cb1e76cf"
OPENROAD_SHA = "dcf36133a369abc8f3c5e5738cd4d82e4903c0e0"
PDK_COMMIT = "8afc8346a57fe1ab7934ba5a6056ea8b43078e71"
DEB_SHA = "bb74ca8c32c73eb903ee91da64c8b58cfbe095c229967a95782108afb67bb3ca"
# What the managed runtime printed on the developer machine (the evidence file records the same).
REAL_TOOLS = {
    "verilator": "Verilator 5.020 2024-01-01 rev (Debian 5.020-1)",
    "librelane": "LibreLane v3.0.14",
    "yosys": f"Yosys 0.62 (git sha1 {YOSYS_SHA}, clang++ 21.1.2 -fPIC -O3)",
    "openroad": OPENROAD_SHA,
    "klayout": "KLayout 0.30.7",
    "magic": "8.3.623",
    "netgen": "Netgen 1.5.316 compiled on Tue Feb 10 11:09:08 UTC 2026",
}


# ---------------------------------------------------------------------------------------
# Fixtures: a manifest, a fake runtime, a project
# ---------------------------------------------------------------------------------------


def flake_source(inputs: bool = False) -> dict[str, Any]:
    source: dict[str, Any] = {
        "kind": "nix-flake", "url": f"github:librelane/librelane/{COMMIT}", "ref": "3.0.14",
        "revision": COMMIT, "digest": None, "lockSha256": "b" * 64}
    if inputs:
        source["inputs"] = [{"name": "nix-eda", "revision": "c" * 40, "narHash": None}]
    return source


def tool(tool_id: str, version: str, reported: str | None = None,
         source: dict[str, Any] | None = None) -> dict[str, Any]:
    return {"id": tool_id, "version": version, "external": False, "reportedRevision": reported,
            "source": source or flake_source(), "evidence": ["e1"], "notes": None}


def good_manifest(**changes: Any) -> dict[str, Any]:
    apt = {"kind": "apt", "url": "http://archive.example/pool/v/verilator_5.020-1_amd64.deb",
           "ref": "5.020-1", "revision": None, "digest": DEB_SHA}
    data: dict[str, Any] = {
        "schemaVersion": 1, "id": "lts-test", "channel": "lts", "status": "candidate",
        "title": "Test bundle", "createdAt": "2026-11-23T12:00:00Z", "platforms": ["windows-x64"],
        "runtime": {"platform": "wsl2", "base": "Ubuntu-24.04", "generation": 1},
        "tools": [
            tool("verilator", "5.020", None, apt),
            tool("librelane", "3.0.14", COMMIT, flake_source(inputs=True)),
            tool("yosys", "0.62", YOSYS_SHA), tool("openroad", OPENROAD_SHA, OPENROAD_SHA),
            tool("klayout", "0.30.7"), tool("magic", "8.3.623"), tool("netgen", "1.5.316"),
        ],
        "pdks": [{"name": "sky130A", "version": "open_pdks 8afc8346a57f", "revision": PDK_COMMIT,
                  "source": {"kind": "ciel", "url": "https://ciel.example/releases",
                             "ref": "sky130", "revision": PDK_COMMIT, "digest": None},
                  "evidence": ["e1"], "notes": None}],
        "evidence": [{"id": "e1", "kind": "verification-run", "class": "S",
                      "description": "A verification run.", "path": "docs/evidence/x.json",
                      "url": None, "sha256": "a" * 64, "hashing": "lf-normalized"}],
        "compatibility": ["Source evidence only."], "supersedes": None,
    }
    data.update(changes)
    return data


def problems_at(data: Any, path: str) -> list[mf.Problem]:
    return [item for item in mf.validate_manifest(data) if item.path == path]


class FakeRuntime(Runtime):
    """The managed runtime's answers, scripted. ``calls`` counts tool probes."""

    def __init__(self, *, tools: dict[str, str | None] | None = None, available: bool = True,
                 base: str = "Ubuntu", release: str = "24.04", generation: bool = True,
                 pdk_sources: str | None = f"open_pdks {PDK_COMMIT}\n", commit: str = COMMIT,
                 dirty: bool = False, git_works: bool = True, kind: str = "wsl") -> None:
        self.tools = dict(REAL_TOOLS if tools is None else tools)
        self.available, self.kind, self.git_works = available, kind, git_works
        self.commit, self.dirty = commit, dirty
        self.files: dict[str, str] = {
            "/etc/os-release": f'NAME="{base}"\nVERSION_ID="{release}"\n'}
        if generation:
            self.files[RUNTIME_DOCTOR] = "#!/usr/bin/env bash\n"
            self.files[f"{LIBRELANE_CHECKOUT}/flake.lock"] = "{}"
        if pdk_sources is not None:
            self.files["/opt/siliconbench/pdks/sky130A/SOURCES"] = pdk_sources
        self.calls: list[str] = []

    def status(self) -> RuntimeStatus:
        return RuntimeStatus(type=self.kind,  # type: ignore[arg-type]
                             status="available" if self.available else "not_configured",
                             detail="fake runtime" if self.available else
                             "Managed WSL2 distribution 'NanoMuck' is not installed.")

    def default_pdk_root(self) -> str:
        return "/opt/siliconbench/pdks"

    async def tool_version(self, executable: str) -> str | None:
        self.calls.append(executable)
        return self.tools.get(executable)

    async def read_text(self, path: str, limit: int = 65536) -> str | None:
        return self.files.get(path)

    async def path_is_file(self, path: str) -> bool:
        return path in self.files

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        if command[0] == "git" and self.git_works:
            if "rev-parse" in command:
                await on_output(self.commit)
            elif "status" in command and self.dirty:
                await on_output(" M flake.nix")
            return ProcessResult(returncode=0)
        return ProcessResult(returncode=1)


class World:
    """A project, a directory of manifests and a resolver over a fake runtime."""

    def __init__(self, tmp_path: Path, runtime: FakeRuntime | None = None, *,
                 manifests: dict[str, dict[str, Any]] | None = None,
                 template: str = "counter", cache_seconds: float = 0.0) -> None:
        self.tmp = tmp_path
        self.bundles = tmp_path / "bundles"
        self.bundles.mkdir(parents=True)
        for name, data in (manifests if manifests is not None else
                           {"lts-test": good_manifest()}).items():
            self.write_manifest(name, data)
        self.runtime = runtime or FakeRuntime()
        self.projects = ProjectService()
        work = tmp_path / "work"
        work.mkdir(parents=True)
        self.project = self.projects.create(str(work), "p", template)
        self.clock = SimpleNamespace(now=1000.0)
        self.resolver = EnvironmentResolver(
            self.runtime, self.projects, manifests=mf.ManifestSource([self.bundles]),
            cache_seconds=cache_seconds, clock=lambda: self.clock.now, now=lambda: FIXED_NOW,
            daemon_version="0.0-test")

    def write_manifest(self, name: str, data: dict[str, Any]) -> Path:
        path = self.bundles / f"{name}.json"
        path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8", newline="\n")
        return path

    @property
    def lock_file(self) -> Path:
        return Path(self.project.descriptorPath).parent / lockmod.LOCK_NAME

    async def pin(self, bundle: str | None = "lts-test", **options: Any) -> dict[str, Any]:
        return await self.resolver.pin(self.project, bundle, **options)

    def app(self, busy: bool = False) -> TestClient:
        app = FastAPI()
        app.include_router(build_router(self.runtime, self.projects, resolver=self.resolver,
                                        project_busy=lambda root: busy))
        return TestClient(app)


def tree(root: Path) -> dict[str, bytes]:
    return {path.relative_to(root).as_posix(): path.read_bytes()
            for path in sorted(root.rglob("*")) if path.is_file()}


# ---------------------------------------------------------------------------------------
# TC-1: the manifest
# ---------------------------------------------------------------------------------------


def test_the_checked_in_candidate_is_valid_and_pins_every_tool_and_pdk() -> None:
    loaded = mf.load_manifest_file(CANDIDATE)
    assert isinstance(loaded, mf.Manifest), getattr(loaded, "problems", None)
    assert loaded.status == "candidate" and loaded.channel == "lts"  # promoted by a maintainer
    ids = {item["id"] for item in loaded.data["tools"]}
    assert ids == {"verilator", "librelane", "yosys", "openroad", "klayout", "magic", "netgen"}
    for item in loaded.data["tools"]:
        source = item["source"]
        assert item["external"] is False and item["evidence"] == ["rtl-to-gds-counter"]
        assert (source["revision"] or source["digest"]), item["id"]
    assert loaded.data["pdks"][0]["name"] == "sky130A"
    assert loaded.data["pdks"][0]["evidence"] == ["rtl-to-gds-counter"]
    assert loaded.data["evidence"][0]["class"] == "S"  # a release note may claim no more than S
    assert any("clean-machine" in note for note in loaded.data["compatibility"])


@pytest.mark.skipif(not EVIDENCE.is_file(), reason="needs docs/evidence/rtl-to-gds-counter.json")
def test_the_candidate_equals_what_the_verification_run_recorded() -> None:
    """TC-1 acceptance: the manifest equals what scripts/verify_rtl_to_gds.py records, and its
    evidence link is the SHA-256 of that very file. A re-run of the verification on other tool
    versions makes this fail on purpose: make the manifest again
    (scripts/make-toolchain-manifest.py)."""
    data = json.loads(CANDIDATE.read_text(encoding="utf-8"))
    assert mf.verify_evidence(data, ROOT) == []
    document = json.loads(EVIDENCE.read_text(encoding="utf-8"))
    assert draft.consistency_problems(data, document) == []
    assert all(check["passed"] for check in document["checks"])


def test_the_candidate_agrees_with_the_repositorys_own_pins() -> None:
    data = json.loads(CANDIDATE.read_text(encoding="utf-8"))
    sky130 = pdk_registry.node("sky130A")
    assert data["pdks"][0]["revision"] == sky130.librelane_pin
    provision = (ROOT / "runtime" / "windows" / "provision-eda.sh").read_text(encoding="utf-8")
    pins = draft.parse_provision_pins(provision)
    librelane = next(item for item in data["tools"] if item["id"] == "librelane")
    assert librelane["source"]["ref"] == pins["librelaneRelease"]  # the tag provisioning installs
    assert librelane["reportedRevision"] == librelane["source"]["revision"]


def test_setup_installs_the_very_versions_the_candidate_records() -> None:
    """Setup compares the commit of LibreLane and the version of Verilator with these two lines."""
    data = json.loads(CANDIDATE.read_text(encoding="utf-8"))
    tools = {item["id"]: item for item in data["tools"]}
    provision = (ROOT / "runtime" / "windows" / "provision-eda.sh").read_text(encoding="utf-8")
    assert f'\nlibrelane_commit="{tools["librelane"]["source"]["revision"]}"\n' in provision
    assert f'\nchecked_verilator="{tools["verilator"]["version"]}"\n' in provision


REQUIRED = {
    "": ["schemaVersion", "id", "channel", "status", "title", "createdAt", "platforms", "runtime",
         "tools", "pdks", "evidence", "compatibility", "supersedes"],
    "/runtime": ["platform", "base", "generation"],
    "/tools/2": ["id", "version", "external", "reportedRevision", "source", "evidence"],
    "/tools/2/source": ["kind", "url", "revision", "digest"],
    "/pdks/0": ["name", "version", "revision", "source", "evidence"],
    "/evidence/0": ["id", "kind", "class", "description", "path", "url", "sha256", "hashing"],
}


@pytest.mark.parametrize("where,field", [(path, key) for path, keys in REQUIRED.items()
                                         for key in keys])
def test_every_required_field_is_required_and_named(where: str, field: str) -> None:
    data = good_manifest()
    target: Any = data
    for part in [item for item in where.split("/") if item]:
        target = target[int(part)] if isinstance(target, list) else target[part]
    del target[field]
    assert problems_at(data, f"{where}/{field}"), f"{where}/{field} not reported"


def _object_nodes(node: Any, path: str = ""):
    """Every schema node that describes an object, with its pointer inside the schema."""
    if isinstance(node, dict):
        if node.get("type") == "object":
            yield path, node
        for key, value in node.items():
            yield from _object_nodes(value, f"{path}/{key}")
    elif isinstance(node, list):
        for index, value in enumerate(node):
            yield from _object_nodes(value, f"{path}/{index}")


@pytest.mark.parametrize("name", [mf.MANIFEST_SCHEMA, mf.LOCK_SCHEMA])
def test_every_object_of_both_schemas_is_closed(name: str) -> None:
    schema = json.loads(mf.schema_path(name).read_text(encoding="utf-8"))
    assert schema["$schema"] == "https://json-schema.org/draft/2020-12/schema"
    nodes = list(_object_nodes(schema))
    assert len(nodes) >= 5, "the walk found no objects"
    for path, node in nodes:
        # closed: no extra keys, or (a map) every value described and every key named by a pattern
        assert node.get("additionalProperties") is not True and "additionalProperties" in node, path
        if "properties" not in node:
            assert "propertyNames" in node, path
    assert mf.schema_validator(name).schema is not None  # and it is a valid 2020-12 schema


def test_a_valid_manifest_has_no_problems_and_closed_objects_refuse_extra_keys() -> None:
    assert mf.validate_manifest(good_manifest()) == []
    for path, key in (("", "surprise"), ("/tools/0", "surprise"), ("/tools/0/source", "surprise"),
                      ("/runtime", "surprise"), ("/evidence/0", "surprise")):
        data = good_manifest()
        target: Any = data
        for part in [item for item in path.split("/") if item]:
            target = target[int(part)] if isinstance(target, list) else target[part]
        target[key] = 1
        assert mf.validate_manifest(data), path


@pytest.mark.parametrize("mutate,path", [
    (lambda d: d["tools"][2].update(source=None), "/tools/2/source"),
    (lambda d: d["tools"][2]["source"].update(revision=None), "/tools/2/source/revision"),
    (lambda d: d["tools"][2]["source"].update(revision="3.0.14"), "/tools/2/source/revision"),
    (lambda d: d["tools"][2]["source"].update(revision="F" * 40), "/tools/2/source/revision"),
    (lambda d: d["tools"][0]["source"].update(digest=None), "/tools/0/source/digest"),
    (lambda d: d["tools"][0]["source"].update(digest="abc"), "/tools/0/source/digest"),
    (lambda d: d["pdks"][0]["source"].update(revision=None), "/pdks/0/source/revision"),
    (lambda d: d["tools"][2].update(version=None), "/tools/2/version"),
    (lambda d: d["pdks"][0].update(revision=None), "/pdks/0/revision"),
    (lambda d: d["evidence"][0].update(sha256=None), "/evidence/0/sha256"),
])
def test_a_tool_without_an_immutable_pin_is_invalid(mutate, path: str) -> None:
    data = good_manifest()
    mutate(data)
    problems = problems_at(data, path)
    assert problems, [str(item) for item in mf.validate_manifest(data)]


def test_immutability_rules_by_source_kind() -> None:
    data = good_manifest()
    data["tools"][2]["source"].update(revision="sha256-" + "A" * 43 + "=")  # a flake narHash
    assert mf.validate_manifest(data) == []
    data = good_manifest()
    data["tools"][2]["source"].update(kind="git", revision="sha256-" + "A" * 43 + "=")
    assert problems_at(data, "/tools/2/source/revision")  # a git source needs a commit
    data = good_manifest()
    data["tools"][2]["source"].update(kind="release-asset", revision=COMMIT, digest=None)
    assert problems_at(data, "/tools/2/source/digest")  # an artifact needs its digest
    data = good_manifest()
    data["tools"][2]["source"].update(kind="release-asset", revision=None, digest="d" * 64)
    assert mf.validate_manifest(data) == []


def test_a_null_reads_as_could_not_be_read_with_the_exact_pointer() -> None:
    data = good_manifest()
    data["pdks"][0]["revision"] = None
    data["runtime"]["base"] = None
    [revision] = problems_at(data, "/pdks/0/revision")
    assert revision.code == "missing-value" and "could not be read" in revision.message
    assert problems_at(data, "/runtime/base")


def test_an_external_tool_is_valid_but_unverified() -> None:
    data = good_manifest()
    data["tools"].append({"id": "gtkwave", "version": None, "external": True,
                          "reportedRevision": None, "source": None, "evidence": [], "notes": None})
    assert mf.validate_manifest(data) == []
    manifest = mf.Manifest(data, mf.sha256_json(data), "x.json")
    assert manifest.unverified_tools() == ["gtkwave"]
    assert "gtkwave" not in manifest.pinned_tools()  # a lock never pins what is not verified
    listed = {item["id"]: item for item in manifest.summary()["tools"]}
    assert listed["gtkwave"]["verified"] is False and listed["yosys"]["verified"] is True
    data["tools"][-1]["source"] = flake_source()  # an external tool claims no source
    assert mf.validate_manifest(data)


def test_duplicate_ids_are_refused() -> None:
    data = good_manifest()
    data["tools"].append(copy.deepcopy(data["tools"][1]))
    data["pdks"].append(copy.deepcopy(data["pdks"][0]))
    data["evidence"].append(copy.deepcopy(data["evidence"][0]))
    codes = {item.path: item.code for item in mf.validate_manifest(data)}
    duplicates = (codes["/tools/7/id"], codes["/pdks/1/name"], codes["/evidence/1/id"])
    assert duplicates == ("duplicate-id",) * 3


def test_a_bundle_id_in_two_files_is_used_by_neither(tmp_path: Path) -> None:
    for name in ("one", "two"):
        (tmp_path / f"{name}.json").write_text(json.dumps(good_manifest()), encoding="utf-8")
    (tmp_path / "other.json").write_text(json.dumps(good_manifest(id="lts-other")),
                                         encoding="utf-8")
    loaded = mf.load_manifests([tmp_path])
    assert list(loaded.manifests) == ["lts-other"]
    assert {item.file for item in loaded.invalid} == {"one.json", "two.json"}
    assert all(item.problems[0].code == "duplicate-bundle-id" for item in loaded.invalid)


def test_evidence_links_and_locations_are_checked() -> None:
    data = good_manifest()
    data["tools"][1]["evidence"] = ["nope"]
    data["tools"][2]["evidence"] = []
    data["pdks"][0]["evidence"] = []
    data["evidence"][0]["path"] = "C:/evidence.json"
    codes = {item.code for item in mf.validate_manifest(data)}
    assert {"unknown-evidence", "no-evidence", "evidence-path"} <= codes
    for bad in ("/abs/path.json", "..\\x.json", "../x.json", "docs\\x.json", ""):
        data = good_manifest()
        data["evidence"][0]["path"] = bad
        assert any(item.code == "evidence-path" for item in mf.validate_manifest(data)), bad
    data = good_manifest()
    data["evidence"][0]["url"] = "http://insecure.example/x"
    assert any(item.code in {"evidence-location", "evidence-url"}
               for item in mf.validate_manifest(data))
    data = good_manifest(supersedes="lts-test")
    assert problems_at(data, "/supersedes")


def test_unusable_files_are_reported_and_never_used(tmp_path: Path) -> None:
    (tmp_path / "good.json").write_bytes(b"\xef\xbb\xbf" + json.dumps(good_manifest()).encode())
    (tmp_path / "junk.json").write_text("{not json", encoding="utf-8")
    (tmp_path / "list.json").write_text("[]", encoding="utf-8")
    (tmp_path / "big.json").write_bytes(b" " * (mf.MAX_MANIFEST_BYTES + 1))
    future = good_manifest(id="lts-future")
    future["schemaVersion"] = 2
    (tmp_path / "future.json").write_text(json.dumps(future), encoding="utf-8")
    (tmp_path / "notes.txt").write_text("ignored", encoding="utf-8")
    loaded = mf.load_manifests([tmp_path])
    assert list(loaded.manifests) == ["lts-test"]  # the BOM is tolerated
    assert {item.file for item in loaded.invalid} == {
        "junk.json", "list.json", "big.json", "future.json"}
    assert mf.load_manifests([tmp_path / "missing"]).manifests == {}


def test_manifest_identity_is_the_canonical_json_not_the_file_bytes(tmp_path: Path) -> None:
    data = good_manifest()
    lf = tmp_path / "lf.json"
    lf.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8", newline="\n")
    crlf = tmp_path / "crlf.json"
    crlf.write_bytes(json.dumps(dict(reversed(list(data.items()))), indent=4)
                     .replace("\n", "\r\n").encode())
    first, second = mf.load_manifest_file(lf), mf.load_manifest_file(crlf)
    assert isinstance(first, mf.Manifest) and isinstance(second, mf.Manifest)
    assert first.sha256 == second.sha256 == mf.sha256_json(data)
    assert mf.sha256_lf(b"a\r\nb") == mf.sha256_lf(b"a\nb")


def test_evidence_hash_follows_the_file_and_not_its_line_endings(tmp_path: Path) -> None:
    (tmp_path / "docs" / "evidence").mkdir(parents=True)
    path = tmp_path / "docs" / "evidence" / "x.json"
    path.write_bytes(b'{"a": 1}\r\n')
    data = good_manifest()
    data["evidence"][0]["sha256"] = mf.sha256_lf(b'{"a": 1}\n')
    assert mf.verify_evidence(data, tmp_path) == []
    path.write_bytes(b'{"a": 2}\n')
    [changed] = mf.verify_evidence(data, tmp_path)
    assert changed.code == "evidence-changed" and "make the manifest again" in changed.message
    path.unlink()
    assert mf.verify_evidence(data, tmp_path)[0].code == "evidence-missing"


@pytest.mark.parametrize("tool_id,raw,version,revision", [
    ("verilator", REAL_TOOLS["verilator"], "5.020", None),
    ("librelane", "LibreLane v3.0.14", "3.0.14", None),
    ("yosys", REAL_TOOLS["yosys"], "0.62", YOSYS_SHA),
    ("openroad", OPENROAD_SHA, OPENROAD_SHA, OPENROAD_SHA),
    ("klayout", "KLayout 0.30.7", "0.30.7", None),
    ("magic", "8.3.623", "8.3.623", None),
    ("netgen", REAL_TOOLS["netgen"], "1.5.316", None),
    ("ngspice", "ngspice-44 : Circuit level simulation program", "44", None),
    ("cace", "cace 2.5.6", "2.5.6", None),
    ("mystery", "no digits here", "no digits here", None),
])
def test_version_lines_normalise_the_way_the_manifest_records_them(
        tool_id: str, raw: str, version: str, revision: str | None) -> None:
    observed = normalize_version(tool_id, raw)
    assert observed is not None and observed.version == version
    assert observed.reported_revision == revision
    assert normalize_version("x", None) is None and normalize_version("x", "  ") is None
    assert same_revision(YOSYS_SHA, YOSYS_SHA[:12]) and not same_revision(YOSYS_SHA, "abc")
    assert not same_revision(YOSYS_SHA, OPENROAD_SHA) and not same_revision(None, YOSYS_SHA)


def test_os_release_and_pdk_sources_parsing() -> None:
    assert parse_os_release('NAME="Ubuntu"\nVERSION_ID="24.04"\n') == "Ubuntu-24.04"
    assert parse_os_release("PRETTY_NAME=x") is None and parse_os_release(None) is None
    twice = f"open_pdks {PDK_COMMIT}\nopen_pdks {PDK_COMMIT}\nnoise"
    assert parse_pdk_sources(twice) == [PDK_COMMIT]
    assert parse_pdk_sources("open_pdks nothex") == []


# ---------------------------------------------------------------------------------------
# TC-1: the draft script (a draft never invents a value)
# ---------------------------------------------------------------------------------------

FLAKE_LOCK = json.dumps({"nodes": {
    "nix-eda": {"locked": {"rev": "8f990fb77529c09e540e453cd836af9930ec58db",
                           "narHash": "sha256-nSKBMGP8/ZC7qB3Lzd+FwM8REqOxlh8wpYDf2hlK6Gg="}},
    "root": {"inputs": {"nix-eda": "nix-eda"}}}, "root": "root", "version": 7})
APT_SHOW = ["Package: verilator", "Version: 5.020-1", "Filename: pool/universe/v/verilator/"
            "verilator_5.020-1_amd64.deb", "Size: 6940528", f"SHA256: {DEB_SHA}", "Description: x",
            " continued line"]
APT_POLICY = ["verilator:", "  Installed: 5.020-1", "  Version table:", " *** 5.020-1 500",
              "        500 http://archive.ubuntu.com/ubuntu noble/universe amd64 Packages",
              "        100 /var/lib/dpkg/status"]


class DraftRuntime(FakeRuntime):
    """Adds what the draft reads beyond the run-time probes: git remote and tag, apt, ciel."""

    def __init__(self, **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self.files[f"{LIBRELANE_CHECKOUT}/flake.lock"] = FLAKE_LOCK
        self.files[f"{LIBRELANE_CHECKOUT}/librelane/pdk_hashes.yaml"] = f"sky130: {PDK_COMMIT}\n"
        self.files["/nix/store/x-ciel/source.py"] = 'default="static-web:https://ciel.test/rel"'
        self.apt_ok = True

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        lines: list[str] = []
        if command[0] == "git" and "remote" in command:
            lines = ["https://github.com/librelane/librelane.git"]
        elif command[0] == "git" and "describe" in command:
            lines = ["3.0.14"]
        elif command[0] == "dpkg-query" and self.apt_ok:
            lines = ["5.020-1"]
        elif command[:2] == ["apt-cache", "show"] and self.apt_ok:
            lines = APT_SHOW
        elif command[:2] == ["apt-cache", "policy"] and self.apt_ok:
            lines = APT_POLICY
        elif command[0] == "bash":
            lines = ["/nix/store/x-ciel/__init__.py"]
        else:
            return await super().run(command, cwd, on_output, cancel)
        for line in lines:
            await on_output(line)
        return ProcessResult(returncode=0)


def repo_with_evidence(tmp_path: Path, tools: dict[str, str] | None = None) -> Path:
    """A throwaway repository root holding a verification output and the provisioning pins."""
    (tmp_path / "docs" / "evidence").mkdir(parents=True)
    (tmp_path / "runtime" / "windows").mkdir(parents=True)
    (tmp_path / "runtime" / "windows" / "provision-eda.sh").write_text(
        'librelane_release="3.0.14"\ncace_commit="' + "d" * 40 + '"\n', encoding="utf-8")
    recorded = dict(REAL_TOOLS if tools is None else tools)
    recorded["pdk"] = "sky130A open_pdks 8afc8346a57f (matches the LibreLane pin)"
    (tmp_path / "docs" / "evidence" / "rtl-to-gds-counter.json").write_text(json.dumps({
        "date": "2026-11-23", "example": "counter", "daemon": "0.0-test",
        "checks": [{"check": "a", "passed": True}, {"check": "b", "passed": True}],
        "passing": {"tools": recorded}}), encoding="utf-8")
    return tmp_path


async def test_a_draft_collected_through_the_runtime_is_valid_and_matches_its_evidence(
        tmp_path: Path) -> None:
    repo = repo_with_evidence(tmp_path)
    facts = await draft.collect_facts(DraftRuntime(), repo)
    manifest, problems, warnings = draft.build_draft(facts, repo, bundle_id="lts-draft")
    assert problems == [] and warnings == [] and manifest["status"] == "candidate"
    by_id = {item["id"]: item for item in manifest["tools"]}
    assert by_id["librelane"]["source"]["url"] == f"github:librelane/librelane/{COMMIT}"
    assert by_id["librelane"]["source"]["ref"] == "3.0.14"
    assert by_id["librelane"]["source"]["inputs"][0]["name"] == "nix-eda"
    assert "inputs" not in by_id["yosys"]["source"]  # listed once, on the flake's own entry
    assert by_id["yosys"]["reportedRevision"] == YOSYS_SHA
    assert by_id["openroad"]["version"] == OPENROAD_SHA
    assert by_id["verilator"]["source"] == {
        "kind": "apt", "ref": "5.020-1", "revision": None, "digest": DEB_SHA,
        "url": "http://archive.ubuntu.com/ubuntu/pool/universe/v/verilator/"
               "verilator_5.020-1_amd64.deb"}
    assert manifest["pdks"][0]["source"]["url"] == "https://ciel.test/rel"
    assert manifest["runtime"] == {"platform": "wsl2", "base": "Ubuntu-24.04", "generation": 1}
    assert manifest["evidence"][0]["hashing"] == "lf-normalized"
    assert mf.validate_manifest(manifest) == []


async def test_a_value_that_cannot_be_read_is_null_and_named_never_invented(
        tmp_path: Path) -> None:
    repo = repo_with_evidence(tmp_path)
    runtime = DraftRuntime(git_works=False, pdk_sources=None)
    runtime.apt_ok = False
    del runtime.files[f"{LIBRELANE_CHECKOUT}/flake.lock"]  # not the generation-1 layout
    facts = await draft.collect_facts(runtime, repo)
    manifest, problems, _ = draft.build_draft(facts, repo, bundle_id="lts-draft")
    paths = {item.path for item in problems}
    assert manifest["status"] == "draft"
    assert {"/runtime/generation", "/tools/0/source/digest", "/pdks/0/revision",
            "/pdks/0/version"} <= paths
    assert manifest["pdks"][0]["revision"] is None  # null, not a guess
    assert manifest["tools"][0]["source"]["digest"] is None
    assert manifest["tools"][1]["source"]["revision"] is None  # no checkout: nothing to pin
    assert any("could not be read" in item.message for item in problems)


async def test_a_dirty_librelane_checkout_pins_nothing(tmp_path: Path) -> None:
    repo = repo_with_evidence(tmp_path)
    facts = await draft.collect_facts(DraftRuntime(dirty=True), repo)
    manifest, problems, _ = draft.build_draft(facts, repo, bundle_id="lts-draft")
    librelane = next(item for item in manifest["tools"] if item["id"] == "librelane")
    assert librelane["source"]["revision"] is None and librelane["reportedRevision"] is None
    assert "local modifications" in librelane["notes"] and problems


async def test_a_draft_that_disagrees_with_its_evidence_or_pins_is_not_valid(
        tmp_path: Path) -> None:
    other = dict(REAL_TOOLS, klayout="KLayout 0.29.1")  # the verified run used another KLayout
    repo = repo_with_evidence(tmp_path, other)
    facts = await draft.collect_facts(DraftRuntime(), repo)
    _, problems, _ = draft.build_draft(facts, repo, bundle_id="lts-draft")
    [mismatch] = [item for item in problems if item.code == "evidence-mismatch"]
    assert "0.30.7" in mismatch.message and "0.29.1" in mismatch.message
    # provisioning pins another LibreLane tag than the checkout is at
    (repo / "runtime" / "windows" / "provision-eda.sh").write_text(
        'librelane_release="3.0.15"\n', encoding="utf-8")
    facts = await draft.collect_facts(DraftRuntime(), repo)
    _, problems, _ = draft.build_draft(facts, repo, bundle_id="lts-draft")
    assert "provision-mismatch" in {item.code for item in problems}
    # no verification output at all: no evidence to link
    (repo / "docs" / "evidence" / "rtl-to-gds-counter.json").unlink()
    _, problems, warnings = draft.build_draft(facts, repo, bundle_id="lts-draft")
    assert warnings and "/evidence/0/sha256" in {item.path for item in problems}


async def test_an_unavailable_runtime_gives_an_empty_draft_with_every_field_named(
        tmp_path: Path) -> None:
    repo = repo_with_evidence(tmp_path)
    facts = await draft.collect_facts(FakeRuntime(available=False), repo)
    manifest, problems, _ = draft.build_draft(facts, repo, bundle_id="lts-draft")
    assert manifest["status"] == "draft" and manifest["platforms"] == []
    assert {"/runtime/platform", "/runtime/base", "/tools/0/version", "/platforms"} <= {
        item.path for item in problems}


def load_script():
    spec = importlib.util.spec_from_file_location(
        "make_toolchain_manifest", ROOT / "scripts" / "make-toolchain-manifest.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


async def test_the_script_writes_a_candidate_and_check_flags_a_changed_evidence_file(
        tmp_path: Path, monkeypatch, capsys) -> None:
    script = load_script()
    repo = repo_with_evidence(tmp_path)
    monkeypatch.setattr(script, "ROOT", repo)
    facts = await draft.collect_facts(DraftRuntime(), repo)
    facts_file = tmp_path / "facts.json"
    facts_file.write_text(json.dumps(facts), encoding="utf-8")
    code = await asyncio.to_thread(script.main, [
        "--facts-in", str(facts_file), "--id", "lts-made", "--output",
        "runtime/toolchains/lts-made.json"])
    out = capsys.readouterr().out
    written = repo / "runtime" / "toolchains" / "lts-made.json"
    assert code == 0 and "status candidate" in out, out
    text = written.read_bytes()
    assert b"\r" not in text and text.endswith(b"}\n")  # LF, whatever the platform
    assert script.check(written) == 0
    (repo / "docs" / "evidence" / "rtl-to-gds-counter.json").write_text("{}", encoding="utf-8")
    assert script.check(written) == 2 and "does not match" in capsys.readouterr().out
    # a draft with a hole is still written (as a draft), says what is missing and fails
    broken = dict(facts, checkout={})
    broken_file = tmp_path / "broken.json"
    broken_file.write_text(json.dumps(broken), encoding="utf-8")
    code = await asyncio.to_thread(script.main, ["--facts-in", str(broken_file), "--output",
                                                 "runtime/toolchains/hole.json"])
    out = capsys.readouterr().out
    assert code == 2 and "/tools/1/source/revision" in out
    assert json.loads((repo / "runtime" / "toolchains" / "hole.json").read_text())[
        "status"] == "draft"
    code = await asyncio.to_thread(script.main, ["--facts-in", str(broken_file), "--output",
                                                 "runtime/toolchains/no.json", "--require-valid"])
    assert code == 2 and not (repo / "runtime" / "toolchains" / "no.json").exists()


# ---------------------------------------------------------------------------------------
# TC-2: the lock file
# ---------------------------------------------------------------------------------------


def make_lock(**changes: Any) -> dict[str, Any]:
    manifest = mf.Manifest(good_manifest(), mf.sha256_json(good_manifest()), "x.json")
    lock = lockmod.build_lock(manifest, pdk_name="sky130A", descriptor_digest="e" * 64,
                              daemon_version="0.4.0-alpha.5", app="IDE 0.4.0",
                              pinned_at="2026-11-23T12:00:00Z")
    lock.update(changes)
    return lock


def test_a_lock_round_trips_and_is_byte_deterministic(tmp_path: Path) -> None:
    first, second = lockmod.lock_text(make_lock()), lockmod.lock_text(make_lock())
    assert first == second  # same inputs, same bytes
    path = tmp_path / lockmod.LOCK_NAME
    lockmod.write_lock(path, make_lock())
    raw = path.read_bytes()
    assert raw == first.encode("ascii") and b"\r" not in raw and raw.endswith(b"}\n")
    read = lockmod.read_lock(path)
    assert read.state == "valid" and read.lock == make_lock()
    assert lockmod.lock_text(read.lock) == first  # reading and writing again changes nothing
    assert read.sha256 == lockmod.lock_digest(raw)
    # canonical order, whatever order the pieces were assembled in
    shuffled = dict(reversed(list(make_lock().items())))
    shuffled["tools"] = dict(reversed(list(shuffled["tools"].items())))
    assert lockmod.lock_text(shuffled) == first
    assert list(json.loads(first)) == list(lockmod.KEY_ORDER["top"])
    assert list(json.loads(first)["tools"]) == sorted(json.loads(first)["tools"])
    assert make_lock()["tools"]["yosys"] == {
        "version": "0.62", "revision": COMMIT, "reportedRevision": YOSYS_SHA}
    assert make_lock()["tools"]["verilator"]["revision"] == DEB_SHA  # an artifact pins by digest


def test_a_lock_holds_no_absolute_path_and_only_pins_verified_tools() -> None:
    text = lockmod.lock_text(make_lock())
    strings = re.findall(r'"([^"]*)"', text)
    assert not [item for item in strings if re.match(r"^([A-Za-z]:|/|\\\\)", item) or "\\" in item]
    assert lockmod.validate_lock(json.loads(text)) == []
    for bad in ("C:\\Users\\me\\x", "/home/me/x", "/mnt/c/Users/me", "\\\\server\\share"):
        broken = make_lock(createdBy={"app": bad, "daemon": "1"})
        assert lockmod.validate_lock(broken), bad
    assert lockmod.validate_lock(make_lock(
        tools={"x": {"version": "1", "revision": "/opt/x", "reportedRevision": None}}))


def test_the_lock_schema_is_closed_and_a_newer_format_says_so() -> None:
    assert lockmod.validate_lock(make_lock(surprise=1))
    assert lockmod.validate_lock({})
    assert lockmod.validate_lock([])
    broken = make_lock()
    broken["bundle"]["manifestSha256"] = "short"
    assert lockmod.validate_lock(broken)
    newer = make_lock(schemaVersion=2)
    [problem] = lockmod.validate_lock(newer)
    assert problem.code == "unsupported-schema" and "newer NanoMuck" in problem.message
    assert lockmod.validate_lock(make_lock(pdk=None)) == []  # a project without ASIC settings
    assert lockmod.validate_lock(make_lock(pinnedAt="yesterday"))


def test_a_corrupt_lock_is_invalid_and_never_a_crash(tmp_path: Path) -> None:
    path = tmp_path / lockmod.LOCK_NAME
    assert lockmod.read_lock(path).state == "absent"
    cases = {
        "empty": b"", "binary": b"\x00\xff\xfe\x01" * 20, "not an object": b"[1, 2]",
        "truncated": lockmod.lock_text(make_lock()).encode()[:200],
        "conflict": b"<<<<<<< HEAD\n{}\n=======\n{}\n>>>>>>> other\n",
        "bad utf-8": b'{"schemaVersion": 1, "x": "\xff"}',
        "huge": b" " * (lockmod.MAX_LOCK_BYTES + 1),
    }
    for name, content in cases.items():
        path.write_bytes(content)
        read = lockmod.read_lock(path)
        assert read.state == "invalid" and read.lock is None and read.problems, name
        assert read.sha256, name
    path.write_bytes(cases["conflict"])
    assert "conflict markers" in lockmod.read_lock(path).problems[0].message
    path.unlink()
    path.mkdir()  # a directory where the file should be
    assert lockmod.read_lock(path).state == "invalid"


def test_a_lock_that_is_a_link_out_of_the_project_is_not_followed(tmp_path: Path) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "real.json").write_text(lockmod.lock_text(make_lock()), encoding="utf-8")
    inside = tmp_path / "project"
    inside.mkdir()
    try:
        (inside / lockmod.LOCK_NAME).symlink_to(outside / "real.json")
    except (OSError, NotImplementedError):
        pytest.skip("symbolic links are not available")
    read = lockmod.read_lock(inside / lockmod.LOCK_NAME)
    assert read.state == "invalid" and read.problems[0].code == "outside-project"


def test_a_lock_is_only_built_for_a_bundle_that_covers_the_project() -> None:
    manifest = mf.Manifest(good_manifest(status="draft"), "f" * 64, "x.json")
    with pytest.raises(lockmod.LockError, match="only candidate and released"):
        lockmod.build_lock(manifest, pdk_name="sky130A", descriptor_digest="e" * 64,
                           daemon_version="1")
    manifest = mf.Manifest(good_manifest(), "f" * 64, "x.json")
    with pytest.raises(lockmod.LockError, match="no pin for the PDK gf180mcuD"):
        lockmod.build_lock(manifest, pdk_name="gf180mcuD", descriptor_digest="e" * 64,
                           daemon_version="1")
    assert lockmod.build_lock(manifest, pdk_name=None, descriptor_digest="e" * 64,
                              daemon_version="1")["pdk"] is None


def test_concurrent_pins_leave_one_complete_lock_and_no_stray_files(tmp_path: Path) -> None:
    path = tmp_path / lockmod.LOCK_NAME
    candidates = [make_lock(pinnedAt=f"2026-11-23T12:00:{second:02d}Z") for second in range(24)]
    texts = {lockmod.lock_text(item) for item in candidates}
    errors: list[BaseException] = []
    barrier = threading.Barrier(len(candidates))

    def pin(lock: dict[str, Any]) -> None:
        try:
            barrier.wait()
            lockmod.write_lock(path, lock)
        except BaseException as error:  # noqa: BLE001
            errors.append(error)

    threads = [threading.Thread(target=pin, args=(item,)) for item in candidates]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert errors == []
    assert path.read_text(encoding="utf-8") in texts  # one whole lock, never a mix
    assert lockmod.read_lock(path).state == "valid"
    assert [item.name for item in tmp_path.iterdir()] == [lockmod.LOCK_NAME]


def test_only_one_of_several_first_pins_wins_when_the_caller_saw_no_lock(tmp_path: Path) -> None:
    path = tmp_path / lockmod.LOCK_NAME
    results: list[str] = []
    barrier = threading.Barrier(8)

    def first_pin(index: int) -> None:
        barrier.wait()
        try:
            lockmod.write_lock(path, make_lock(pinnedAt=f"2026-11-23T12:00:0{index}Z"),
                               expected_sha256="absent")
            results.append("won")
        except lockmod.LockConflict:
            results.append("conflict")

    threads = [threading.Thread(target=first_pin, args=(index,)) for index in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert sorted(results) == ["conflict"] * 7 + ["won"]
    assert lockmod.read_lock(path).state == "valid"


def test_an_invalid_lock_is_replaced_only_on_purpose(tmp_path: Path) -> None:
    path = tmp_path / lockmod.LOCK_NAME
    path.write_text("{ broken", encoding="utf-8")
    with pytest.raises(lockmod.LockConflict, match="replaceInvalid"):
        lockmod.write_lock(path, make_lock())
    assert path.read_text(encoding="utf-8") == "{ broken"  # untouched
    lockmod.write_lock(path, make_lock(), replace_invalid=True)
    assert lockmod.read_lock(path).state == "valid"
    digest = lockmod.read_lock(path).sha256
    with pytest.raises(lockmod.LockConflict, match="changed since you looked"):
        lockmod.write_lock(path, make_lock(), expected_sha256="0" * 64)
    lockmod.write_lock(path, make_lock(pinnedAt="2026-11-24T00:00:00Z"), expected_sha256=digest)


# ---------------------------------------------------------------------------------------
# TC-2: the state of a pin (every state, exact messages, recovery options)
# ---------------------------------------------------------------------------------------


async def test_without_a_lock_a_project_is_unpinned_and_offers_to_pin(tmp_path: Path) -> None:
    world = World(tmp_path)
    status = await world.resolver.lock_status(world.project)
    assert status["state"] == "unpinned" and status["lock"] is None
    assert status["installed"]["bundleId"] == "lts-test"
    assert status["summary"] == "Not pinned. The installed toolchain is bundle lts-test."
    [offer] = status["options"]
    assert offer["id"] == "pin" and offer["available"] and offer["bundleId"] == "lts-test"
    assert offer["request"]["body"] == {
        "descriptorPath": world.project.descriptorPath, "bundleId": "lts-test"}
    assert offer["effect"] == (  # which runs the record counts for
        "Writes nanomuck.lock.json into the project. A chip build then refuses other tool "
        "versions. A simulation runs with any version.")
    assert not world.lock_file.exists()


async def test_an_unpinned_project_whose_toolchain_matches_no_bundle_says_so(
        tmp_path: Path) -> None:
    world = World(tmp_path, FakeRuntime(tools=dict(REAL_TOOLS, klayout="KLayout 0.29.1")))
    status = await world.resolver.lock_status(world.project)
    assert status["state"] == "unpinned" and status["default"] is None
    assert "matches no known bundle" in status["summary"]
    [offer] = status["options"]
    assert offer["available"] is False and offer["reason"] == (
        "This PC has a mix of tool versions that NanoMuck has no name for. "
        "Only a named set can be recorded.")
    environment = await world.resolver.resolve(world.project)  # still runs
    assert environment["summary"] == "unpinned: the installed toolchain matches no known bundle"
    assert environment["bundle"] is None and environment["verified"] is False


async def test_a_matching_lock_runs_and_checks_versions_and_revisions(tmp_path: Path) -> None:
    world = World(tmp_path)
    status = await world.pin()
    assert status["state"] == "pinned-matches" and status["written"] is True
    assert status["bundle"] == {
        "id": "lts-test", "channel": "lts", "title": "Test bundle", "status": "candidate",
        "known": True, "manifestSha256": mf.sha256_json(good_manifest()),
        "lockedManifestSha256": mf.sha256_json(good_manifest()), "manifestChanged": False,
        "hasEvidence": True}
    checked = {item["id"]: item["checked"] for item in status["comparison"]
               if item["kind"] == "tool"}
    assert checked["yosys"] == "version+revision" and checked["librelane"] == "version+revision"
    assert checked["klayout"] == "version"  # reports no revision: the record says so
    environment = await world.resolver.resolve(world.project)
    assert environment["state"] == "pinned-matches" and environment["source"] == "lock"
    assert environment["pinned"] is True and environment["verified"] is True
    assert environment["lock"]["content"] == json.loads(world.lock_file.read_text("utf-8"))
    assert set(environment["tools"]) == {"librelane", "yosys", "openroad", "klayout", "magic",
                                         "netgen"}  # what an ASIC run depends on
    assert environment["tools"]["yosys"]["installed"]["reportedRevision"] == YOSYS_SHA
    assert environment["pdk"]["result"] == "match"
    assert environment["summary"].startswith("pinned: bundle lts-test")


async def test_a_pipeline_with_a_simulation_also_checks_verilator(tmp_path: Path) -> None:
    runtime = FakeRuntime(tools=dict(REAL_TOOLS, verilator="Verilator 5.032 2025-01-01"))
    world = World(tmp_path, runtime)
    await world.pin()
    assert (await world.resolver.resolve(world.project, run_kind="pipeline"))["state"] == \
        "pinned-matches"  # no simulation: Verilator is not part of the run
    with pytest.raises(ToolchainRefused) as refused:
        await world.resolver.resolve(world.project, run_kind="pipeline", simulate=True)
    assert "Verilator: pinned 5.020, installed 5.032." in str(refused.value)


async def test_a_mismatch_refuses_the_run_naming_both_versions_and_the_options(
        tmp_path: Path) -> None:
    world = World(tmp_path)
    await world.pin()
    world.runtime.tools["yosys"] = "Yosys 0.61 (git sha1 " + "1" * 40 + ", clang)"
    world.runtime.tools["openroad"] = "1" * 40
    status = await world.resolver.lock_status(world.project)
    assert status["state"] == "pinned-mismatch"
    assert status["summary"] == ("Pinned to lts-test, but the installed toolchain differs "
                                 "(2 differences): runs are refused.")  # a status, not a refusal
    with pytest.raises(ToolchainRefused) as refused:
        await world.resolver.resolve(world.project)
    error = refused.value
    message = str(error)
    assert isinstance(error, FlowFailed) and error.category == "configuration"  # the routes' 409
    assert error.state == "pinned-mismatch" and message == status["message"]
    assert "pinned to toolchain bundle lts-test (nanomuck.lock.json)" in message
    assert "Yosys: pinned 0.62, installed 0.61" in message
    assert f"pinned revision {YOSYS_SHA[:12]}, installed revision {'1' * 12}" in message
    assert f"OpenROAD: pinned {OPENROAD_SHA[:12]}, installed {'1' * 12}" in message
    assert "KLayout" not in message and "Magic" not in message  # only what differs
    assert "(1) Install the pinned bundle lts-test - not available" in message
    assert "cannot install or switch toolchain bundles yet" in message
    assert not re.search(r"checklist|\bTC-\d", message)  # a person reads this
    assert "(2) Move this project to the installed bundle" in message
    assert "(3) Run once as a custom combination" in message
    ids = [option["id"] for option in error.options]
    assert ids == ["install-pinned", "migrate", "run-custom"]
    assert error.options[0]["available"] is False
    # the same toolchain matches no known bundle, so there is nothing to migrate to
    assert error.options[1]["available"] is False and error.options[2]["available"] is True


async def test_migrating_is_offered_when_the_installed_toolchain_is_a_known_bundle(
        tmp_path: Path) -> None:
    older = good_manifest(id="lts-old", createdAt="2026-01-01T00:00:00Z")
    older["tools"][4] = tool("klayout", "0.29.1")
    world = World(tmp_path, manifests={"lts-test": good_manifest(), "lts-old": older})
    await world.pin("lts-old")  # pinned to the older bundle; the machine has the newer one
    status = await world.resolver.lock_status(world.project)
    assert status["state"] == "pinned-mismatch"
    assert "KLayout: pinned 0.29.1, installed 0.30.7." in status["message"]
    migrate = next(option for option in status["options"] if option["id"] == "migrate")
    assert migrate["available"] and migrate["bundleId"] == "lts-test"
    assert migrate["request"] == {"method": "POST", "path": "/api/v1/projects/lock", "body": {
        "descriptorPath": world.project.descriptorPath, "bundleId": "lts-test"}}
    assert "Rewrites nanomuck.lock.json only" in migrate["effect"]


async def test_a_missing_tool_is_unavailable_and_its_pinned_version_is_named(
        tmp_path: Path) -> None:
    world = World(tmp_path)
    await world.pin()
    world.runtime.tools["magic"] = None  # did not answer
    world.runtime.files.pop("/opt/siliconbench/pdks/sky130A/SOURCES")
    status = await world.resolver.lock_status(world.project)
    assert status["state"] == "pinned-unavailable"
    assert status["summary"] == ("Pinned to lts-test, but the pinned toolchain is not available "
                                 "here (2 differences): runs are refused.")
    with pytest.raises(ToolchainRefused) as refused:
        await world.resolver.resolve(world.project)
    message = str(refused.value)
    assert "pinned toolchain is not available here" in message
    assert "Magic 8.3.623 is pinned but Magic is not installed or did not answer." in message
    assert "PDK sky130A (open_pdks 8afc8346a57f) is pinned but it is not installed." in message


async def test_without_a_runtime_a_pinned_project_is_unavailable_and_offers_setup(
        tmp_path: Path) -> None:
    world = World(tmp_path)
    await world.pin()
    world.runtime.available = False
    status = await world.resolver.lock_status(world.project)
    assert status["state"] == "pinned-unavailable"
    assert "not installed" in status["message"]
    ids = {option["id"]: option for option in status["options"]}
    assert ids["setup-runtime"]["action"] == "open-runtime-setup"
    assert ids["run-custom"]["available"] is False  # a custom run needs a runtime too
    world.runtime.available = True


async def test_the_installed_checkout_must_be_the_pinned_commit_and_unmodified(
        tmp_path: Path) -> None:
    world = World(tmp_path)
    await world.pin()
    world.runtime.commit = "9" * 40
    status = await world.resolver.lock_status(world.project)
    assert status["state"] == "pinned-mismatch"
    assert f"pinned revision {COMMIT[:12]}, installed revision {'9' * 12}" in status["message"]
    world.runtime.commit, world.runtime.dirty = COMMIT, True
    status = await world.resolver.lock_status(world.project)
    assert status["state"] == "pinned-mismatch"
    assert "LibreLane: its checkout has local modifications." in status["message"]
    world.runtime.dirty, world.runtime.git_works = False, False  # git cannot say
    status = await world.resolver.lock_status(world.project)
    assert status["state"] == "pinned-mismatch"  # a pinned revision that is not reported
    assert "requires revision" in status["message"]


async def test_a_tool_that_reports_a_different_build_of_the_same_version_differs(
        tmp_path: Path) -> None:
    world = World(tmp_path)
    await world.pin()
    world.runtime.tools["yosys"] = "Yosys 0.62 (git sha1 " + "2" * 40 + ", clang)"
    status = await world.resolver.lock_status(world.project)
    assert status["state"] == "pinned-mismatch"
    assert f"pinned revision {YOSYS_SHA[:12]}, installed revision {'2' * 12}" in status["message"]
    world.runtime.tools["yosys"] = "Yosys 0.62"  # prints no revision at all
    assert "reports none" in (await world.resolver.lock_status(world.project))["message"]


async def test_the_pdk_of_the_project_must_be_the_pinned_one(tmp_path: Path) -> None:
    world = World(tmp_path)
    await world.pin()
    world.runtime.files["/opt/siliconbench/pdks/sky130A/SOURCES"] = f"open_pdks {'8' * 40}\n"
    status = await world.resolver.lock_status(world.project)
    assert status["state"] == "pinned-mismatch"
    assert f"PDK sky130A: pinned open_pdks {PDK_COMMIT[:12]}, installed {'8' * 12}." in \
        status["message"]
    world.runtime.files["/opt/siliconbench/pdks/sky130A/SOURCES"] = f"open_pdks {PDK_COMMIT}\n"
    # the project is later changed to build for another PDK: the lock does not cover it
    descriptor = Path(world.project.descriptorPath)
    data = json.loads(descriptor.read_text(encoding="utf-8"))
    data["asic"]["pdk"], data["asic"]["scl"] = "gf180mcuD", "gf180mcu_fd_sc_mcu7t5v0"
    descriptor.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    project = world.projects.open(str(descriptor))
    status = await world.resolver.lock_status(project)
    assert status["state"] == "pinned-mismatch"
    assert "builds for the PDK gf180mcuD but the pinned bundle does not pin that PDK" in \
        status["message"]


async def test_the_runtime_base_and_layout_are_part_of_the_pin(tmp_path: Path) -> None:
    world = World(tmp_path)
    await world.pin()
    world.runtime.files["/etc/os-release"] = 'NAME="Ubuntu"\nVERSION_ID="22.04"\n'
    status = await world.resolver.lock_status(world.project)
    assert status["state"] == "pinned-mismatch"
    assert "The base system: pinned Ubuntu-24.04, installed Ubuntu-22.04." in status["message"]
    world.runtime.files["/etc/os-release"] = "PRETTY_NAME=unreadable\n"  # unknown stays unknown
    status = await world.resolver.lock_status(world.project)
    assert status["state"] == "pinned-matches"
    assert "pin-unknown" in {item["code"] for item in status["problems"]}


async def test_a_lock_is_resolved_by_its_own_pins_when_the_bundle_is_unknown_or_edited(
        tmp_path: Path) -> None:
    world = World(tmp_path)
    await world.pin()
    edited = good_manifest(title="Edited after pinning")
    world.write_manifest("lts-test", edited)
    status = await world.resolver.lock_status(world.project)
    assert status["state"] == "pinned-matches" and status["bundle"]["manifestChanged"] is True
    assert "manifest-changed" in {item["code"] for item in status["problems"]}
    (world.bundles / "lts-test.json").unlink()  # another app version that has never heard of it
    status = await world.resolver.lock_status(world.project)
    assert status["state"] == "pinned-matches" and status["bundle"]["known"] is False
    assert "bundle-unknown" in {item["code"] for item in status["problems"]}
    environment = await world.resolver.resolve(world.project)
    assert environment["verified"] is False  # nothing known backs it: not claimed


async def test_editing_the_project_after_pinning_is_reported_and_never_blocks(
        tmp_path: Path) -> None:
    world = World(tmp_path)
    await world.pin()
    descriptor = Path(world.project.descriptorPath)
    data = json.loads(descriptor.read_text(encoding="utf-8"))
    data["asic"]["clock"]["periodNs"] = 12.5
    descriptor.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    project = world.projects.open(str(descriptor))
    status = await world.resolver.lock_status(project)
    assert status["state"] == "pinned-matches" and status["descriptorChanged"] is True
    assert "descriptor-changed" in {item["code"] for item in status["problems"]}
    assert (await world.resolver.resolve(project))["state"] == "pinned-matches"


async def test_an_invalid_lock_refuses_the_run_and_offers_to_replace_it(tmp_path: Path) -> None:
    world = World(tmp_path)
    world.lock_file.write_text('{"schemaVersion": 1,', encoding="utf-8")
    status = await world.resolver.lock_status(world.project)
    assert status["state"] == "invalid" and status["lock"] is None
    assert status["summary"].startswith("The toolchain lock cannot be used")
    with pytest.raises(ToolchainRefused) as refused:
        await world.resolver.resolve(world.project)
    assert "toolchain lock (nanomuck.lock.json) cannot be used" in str(refused.value)
    options = {option["id"]: option for option in refused.value.options}
    assert options["restore-lock"]["available"] is False
    assert options["migrate"]["request"]["body"]["replaceInvalid"] is True
    assert world.lock_file.read_text(encoding="utf-8") == '{"schemaVersion": 1,'  # untouched
    world.lock_file.write_text(lockmod.lock_text(make_lock(schemaVersion=2)), encoding="utf-8")
    assert "newer NanoMuck" in (await world.resolver.lock_status(world.project))["message"]


async def test_a_refused_run_can_be_run_once_as_a_custom_combination(tmp_path: Path) -> None:
    world = World(tmp_path)
    await world.pin()
    world.runtime.tools["klayout"] = "KLayout 0.31.0"
    lock_before = world.lock_file.read_bytes()
    with pytest.raises(ToolchainRefused):
        await world.resolver.resolve(world.project)
    allowance = world.resolver.allow_custom_once(world.project)
    assert allowance["allowed"] is True and allowance["scope"] == "next run"
    environment = await world.resolver.resolve(world.project)
    assert environment["state"] == "custom" and environment["source"] == "custom"
    assert environment["verified"] is False and environment["runnable"] is True
    assert environment["custom"]["overrides"] == "pinned-mismatch"
    assert environment["custom"]["differences"] == ["KLayout: pinned 0.30.7, installed 0.31.0."]
    assert environment["summary"].startswith("custom (unverified): run once")
    assert world.lock_file.read_bytes() == lock_before  # the lock is never changed by it
    with pytest.raises(ToolchainRefused):  # once: the next run is refused again
        await world.resolver.resolve(world.project)
    world.resolver.allow_custom_once(world.project)
    world.clock.now += 301  # an allowance does not wait around
    with pytest.raises(ToolchainRefused):
        await world.resolver.resolve(world.project)


async def test_a_custom_allowance_is_not_spent_by_a_run_that_needed_none(tmp_path: Path) -> None:
    world = World(tmp_path)
    await world.pin()
    world.resolver.allow_custom_once(world.project)
    assert (await world.resolver.resolve(world.project))["state"] == "pinned-matches"
    world.runtime.tools["klayout"] = "KLayout 0.31.0"
    assert (await world.resolver.resolve(world.project))["state"] == "custom"


async def test_the_environment_is_a_function_of_the_project_what_is_installed_and_the_manifests(
        tmp_path: Path) -> None:
    world = World(tmp_path)
    installed, _ = await world.resolver.installed(world.project)
    manifests = world.resolver.manifest_set()
    unpinned = resolve_environment(world.project, installed, manifests, now=FIXED_NOW)
    assert unpinned["state"] == "unpinned" and unpinned["source"] == "default"
    assert unpinned["summary"] == "unpinned: default bundle lts-test"
    # verified describes the toolchain (it is a known bundle with evidence), not a pin
    assert unpinned["verified"] is True and unpinned["pinned"] is False
    assert unpinned["resolvedAt"] == "2026-11-23T12:00:00Z" and unpinned["lock"] is None
    assert not world.lock_file.exists()  # resolving never writes a lock
    assert {"state", "bundle", "tools", "pdk", "source", "problems"} <= set(unpinned)


async def test_a_process_with_its_own_toolchain_is_not_called_the_default_bundle(
        tmp_path: Path) -> None:
    world = World(tmp_path)
    world.project.descriptor["asic"].update(pdk="ihp-sg13cmos5l", scl="sg13cmos5l_stdcell")
    installed, _ = await world.resolver.installed(world.project)
    environment = resolve_environment(world.project, installed, world.resolver.manifest_set(),
                                      now=FIXED_NOW)
    assert environment["state"] == "unpinned" and environment["bundle"] is None
    assert environment["verified"] is False and environment["tools"] == {}
    assert environment["summary"].startswith("the process's own toolchain: LibreLane 3.1.0rc1 (")
    own = environment["ownToolchain"]
    assert own["pdk"] == "ihp-sg13cmos5l" and len(own["commit"]) == 40
    status = await world.resolver.lock_status(world.project)
    assert status["ownToolchain"] == own and status["scope"]["tools"] == []
    assert "builds with its own LibreLane 3.1.0rc1" in status["summary"]
    # Its PDK has its own folder, and the run's record must not call it missing.
    world.runtime.files[f"/opt/siliconbench/pdks-ll/{own['pdkRevision'][:12]}/ihp-sg13cmos5l/"
                        "SOURCES"] = f"IHP-Open-PDK {own['pdkRevision']}\n"
    installed, _ = await world.resolver.installed(world.project, refresh=True)
    assert installed.pdks["ihp-sg13cmos5l"] == [own["pdkRevision"]]
    # A lock of the runtime's bundle, written when the project was on another process (or one that
    # is broken), does not stop the build: nothing it pins is used.
    other = World(tmp_path / "locked")
    await other.resolver.pin(other.project, "lts-test")
    other.project.descriptor["asic"].update(pdk="ihp-sg13cmos5l", scl="sg13cmos5l_stdcell")
    for content in (None, "{"):
        if content:
            (Path(other.project.root) / lockmod.LOCK_NAME).write_text(content, encoding="utf-8")
        environment = await other.resolver.resolve(other.project)
        assert environment["state"] == "unpinned" and environment["runnable"]
        assert environment["summary"].startswith("the process's own toolchain: LibreLane 3.1.0rc1")
        assert environment["pinned"] is False and environment["lock"] is None
        assert [item["code"] for item in environment["problems"]] == ["lock-not-used"]
        status = await other.resolver.lock_status(other.project)
        assert status["state"] == "unpinned" and "do not apply" in status["summary"]
    # Other processes are as before.
    plain = World(tmp_path / "plain")
    before = await plain.resolver.lock_status(plain.project)
    assert before["ownToolchain"] is None


# ---------------------------------------------------------------------------------------
# TC-2: opening never rewrites; pinning is explicit and touches one file
# ---------------------------------------------------------------------------------------


async def test_opening_listing_and_running_an_unpinned_project_rewrites_nothing(
        tmp_path: Path) -> None:
    world = World(tmp_path)
    before = tree(Path(world.project.root))
    descriptor_bytes = Path(world.project.descriptorPath).read_bytes()
    world.projects.open(world.project.descriptorPath)
    client = world.app()
    assert client.get("/api/v1/projects/lock", params={
        "descriptorPath": world.project.descriptorPath}).status_code == 200
    assert client.get("/api/v1/toolchains").status_code == 200
    await world.resolver.resolve(world.project)
    await world.resolver.resolve(world.project, run_kind="pipeline", simulate=True)
    assert tree(Path(world.project.root)) == before
    assert Path(world.project.descriptorPath).read_bytes() == descriptor_bytes
    assert not world.lock_file.exists()


async def test_pinning_writes_the_lock_file_and_nothing_else(tmp_path: Path) -> None:
    world = World(tmp_path)
    before = tree(Path(world.project.root))
    client = world.app()
    answer = client.post("/api/v1/projects/lock", json={
        "descriptorPath": world.project.descriptorPath, "bundleId": "lts-test",
        "createdByApp": "IDE 0.4.0"})
    assert answer.status_code == 200, answer.text
    body = answer.json()
    assert body["state"] == "pinned-matches" and body["written"] is True
    after = tree(Path(world.project.root))
    assert set(after) - set(before) == {lockmod.LOCK_NAME}
    assert {key: after[key] for key in before} == before  # every other file byte-identical
    lock = json.loads(after[lockmod.LOCK_NAME])
    assert lock["createdBy"] == {"app": "IDE 0.4.0", "daemon": "0.0-test"}
    assert lock["pinnedAt"] == "2026-11-23T12:00:00Z"
    assert lock["descriptorSha256"] == lockmod.descriptor_sha256(world.project.descriptorPath)
    assert body["lockSha256"] == lockmod.lock_digest(after[lockmod.LOCK_NAME])
    assert [path.name for path in Path(world.project.root).iterdir()
            if path.name.startswith(".wafersmith.lock")] == []  # no temporary file left


async def test_the_pin_without_a_bundle_uses_the_one_the_installed_toolchain_matches(
        tmp_path: Path) -> None:
    world = World(tmp_path)
    assert (await world.pin(None))["bundle"]["id"] == "lts-test"
    other = World(tmp_path / "second", FakeRuntime(tools=dict(REAL_TOOLS, magic="8.3.1")))
    # (the second world needs its own folder)
    assert other.lock_file.parent.exists()
    with pytest.raises(lockmod.LockError, match="matches no known bundle"):
        await other.pin(None)
    assert not other.lock_file.exists()


async def test_migration_replaces_the_pin_only_when_asked_and_only_if_unchanged(
        tmp_path: Path) -> None:
    newer = good_manifest(id="lts-new", createdAt="2026-12-01T00:00:00Z")
    world = World(tmp_path, manifests={"lts-test": good_manifest(), "lts-new": newer})
    first = await world.pin("lts-test")
    client = world.app()
    stale = client.post("/api/v1/projects/lock", json={
        "descriptorPath": world.project.descriptorPath, "bundleId": "lts-new",
        "expectedLockSha256": "0" * 64})
    assert stale.status_code == 409 and "changed since you looked" in stale.json()["detail"]
    assert json.loads(world.lock_file.read_text("utf-8"))["bundle"]["id"] == "lts-test"
    moved = client.post("/api/v1/projects/lock", json={
        "descriptorPath": world.project.descriptorPath, "bundleId": "lts-new",
        "expectedLockSha256": first["lockSha256"]})
    assert moved.status_code == 200 and moved.json()["bundle"]["id"] == "lts-new"
    absent = client.post("/api/v1/projects/lock", json={
        "descriptorPath": world.project.descriptorPath, "bundleId": "lts-new",
        "expectedLockSha256": "absent"})
    assert absent.status_code == 409  # there is a lock now


async def test_pinning_refuses_unknown_unpinnable_and_uncovering_bundles(tmp_path: Path) -> None:
    withdrawn = good_manifest(id="lts-gone", status="withdrawn")
    other_pdk = good_manifest(id="lts-gf")
    other_pdk["pdks"][0]["name"] = "gf180mcuD"
    world = World(tmp_path, manifests={"lts-test": good_manifest(), "lts-gone": withdrawn,
                                       "lts-gf": other_pdk})
    client = world.app()
    descriptor = world.project.descriptorPath

    def post(bundle: str):
        return client.post("/api/v1/projects/lock", json={"descriptorPath": descriptor,
                                                          "bundleId": bundle})

    assert post("lts-nope").status_code == 404
    assert "known: lts-gf, lts-gone, lts-test" in post("lts-nope").json()["detail"]
    gone = post("lts-gone")
    assert gone.status_code == 400 and "withdrawn" in gone.json()["detail"]
    gf = post("lts-gf")
    assert gf.status_code == 400 and "no pin for the PDK sky130A" in gf.json()["detail"]
    assert client.post("/api/v1/projects/lock", json={
        "descriptorPath": descriptor, "bundleId": "Bad Id"}).status_code == 422
    assert client.post("/api/v1/projects/lock", json={
        "descriptorPath": descriptor, "extra": 1}).status_code == 422
    assert client.post("/api/v1/projects/lock", json={
        "descriptorPath": str(tmp_path / "missing.sbproj")}).status_code == 400
    assert not world.lock_file.exists()


async def test_pinning_is_refused_while_runs_are_active(tmp_path: Path) -> None:
    world = World(tmp_path)
    busy = world.app(busy=True)
    answer = busy.post("/api/v1/projects/lock", json={
        "descriptorPath": world.project.descriptorPath, "bundleId": "lts-test"})
    assert answer.status_code == 409 and "active runs" in answer.json()["detail"]
    assert not world.lock_file.exists()
    # reading is allowed while runs are active
    assert busy.get("/api/v1/projects/lock", params={
        "descriptorPath": world.project.descriptorPath}).status_code == 200


async def test_an_invalid_lock_is_replaced_through_the_api_only_with_the_flag(
        tmp_path: Path) -> None:
    world = World(tmp_path)
    world.lock_file.write_text("garbage", encoding="utf-8")
    client = world.app()
    body = {"descriptorPath": world.project.descriptorPath, "bundleId": "lts-test"}
    refused = client.post("/api/v1/projects/lock", json=body)
    assert refused.status_code == 409 and "replaceInvalid" in refused.json()["detail"]
    assert world.lock_file.read_text(encoding="utf-8") == "garbage"
    replaced = client.post("/api/v1/projects/lock", json={**body, "replaceInvalid": True})
    assert replaced.status_code == 200 and replaced.json()["state"] == "pinned-matches"


async def test_concurrent_pin_requests_leave_a_valid_lock(tmp_path: Path) -> None:
    newer = good_manifest(id="lts-new", createdAt="2026-12-01T00:00:00Z")
    world = World(tmp_path, manifests={"lts-test": good_manifest(), "lts-new": newer})
    results = await asyncio.gather(*(world.pin("lts-test" if index % 2 else "lts-new")
                                     for index in range(12)))
    assert all(item["written"] for item in results)
    read = lockmod.read_lock(world.lock_file)
    assert read.state == "valid" and read.lock["bundle"]["id"] in {"lts-test", "lts-new"}
    assert [item.name for item in Path(world.project.root).iterdir()
            if item.name.startswith(".wafersmith.lock")] == []


async def test_a_lock_copied_with_the_project_to_another_place_still_resolves(
        tmp_path: Path) -> None:
    world = World(tmp_path)
    await world.pin()
    copy_root = tmp_path / "somewhere" / "else" / "entirely"
    shutil.copytree(world.project.root, copy_root)
    moved = world.projects.open(str(copy_root / Path(world.project.descriptorPath).name))
    assert moved.root != world.project.root
    status = await world.resolver.lock_status(moved)
    assert status["state"] == "pinned-matches" and status["descriptorChanged"] is False
    assert not re.search(r"[A-Za-z]:[\\/]|/Users/|/home/", (copy_root / lockmod.LOCK_NAME)
                         .read_text(encoding="utf-8"))
    # and on a machine that has a different toolchain it is refused, naming the versions
    world.runtime.tools["netgen"] = "Netgen 1.5.299 compiled"
    status = await world.resolver.lock_status(moved)
    assert status["state"] == "pinned-mismatch" and "pinned 1.5.316, installed 1.5.299" in \
        status["message"]


# ---------------------------------------------------------------------------------------
# The routes
# ---------------------------------------------------------------------------------------


async def test_toolchains_lists_manifests_the_installed_bundle_and_what_it_matches(
        tmp_path: Path) -> None:
    older = good_manifest(id="lts-old", createdAt="2026-01-01T00:00:00Z")
    older["tools"][4] = tool("klayout", "0.29.1")
    world = World(tmp_path, manifests={"lts-test": good_manifest(), "lts-old": older})
    (world.bundles / "draft.json").write_text(json.dumps(good_manifest(id="draft", tools=[
        dict(tool("yosys", "0.62"), source=None)])), encoding="utf-8")
    client = world.app()
    body = client.get("/api/v1/toolchains").json()
    assert [item["id"] for item in body["manifests"]] == ["lts-test", "lts-old"]
    assert body["match"] == {"bundleId": "lts-test", "exact": True}
    assert body["default"]["id"] == "lts-test"
    reports = {item["bundleId"]: item for item in body["matches"]}
    assert reports["lts-test"]["exact"] is True and reports["lts-test"]["differences"] == []
    assert reports["lts-old"]["exact"] is False
    assert "KLayout: pinned 0.29.1, installed 0.30.7." in [
        item["message"] for item in reports["lts-old"]["differences"]]
    [invalid] = body["invalid"]
    assert invalid["file"] == "draft.json" and any(
        item["path"] == "/tools/0/source" for item in invalid["problems"])
    installed = body["installed"]
    assert installed["available"] and installed["base"] == "Ubuntu-24.04"
    assert installed["generation"] == 1 and installed["tools"]["yosys"]["version"] == "0.62"
    assert installed["tools"]["librelane"]["reportedRevision"] == COMMIT
    assert installed["tools"]["librelane"]["via"] == "checkout"
    assert installed["pdks"] == {"sky130A": [PDK_COMMIT]}
    assert body["manifests"][0]["manifestSha256"] == mf.sha256_json(good_manifest())


async def test_toolchains_without_a_runtime_says_why_and_matches_nothing(tmp_path: Path) -> None:
    world = World(tmp_path, FakeRuntime(available=False))
    body = world.app().get("/api/v1/toolchains").json()
    assert body["installed"]["available"] is False
    assert "not installed" in body["installed"]["reason"]
    assert body["match"] == {"bundleId": None, "exact": False} and body["default"] is None


async def test_a_toolchain_that_differs_in_one_pdk_commit_is_not_the_bundle(
        tmp_path: Path) -> None:
    world = World(tmp_path, FakeRuntime(pdk_sources="open_pdks " + "7" * 40 + "\n"))
    body = world.app().get("/api/v1/toolchains").json()
    assert body["match"]["bundleId"] is None
    [difference] = body["matches"][0]["differences"]
    assert difference["id"] == "sky130A" and difference["result"] == "differs"


async def test_detection_is_cached_briefly_and_refresh_probes_again(tmp_path: Path) -> None:
    world = World(tmp_path, cache_seconds=60.0)
    client = world.app()
    first = client.get("/api/v1/toolchains").json()
    probes = len(world.runtime.calls)
    assert probes == 7 and first["installed"]["cached"] is False
    assert client.get("/api/v1/toolchains").json()["installed"]["cached"] is True
    assert len(world.runtime.calls) == probes  # served from the cache
    assert client.get("/api/v1/toolchains", params={"refresh": "true"}).json()[
        "installed"]["cached"] is False
    assert len(world.runtime.calls) == 2 * probes
    world.clock.now += 61
    client.get("/api/v1/toolchains")
    assert len(world.runtime.calls) == 3 * probes  # expired
    # a run resolves from the same detection when it is fresh: one probe round for two runs
    count = len(world.runtime.calls)
    await world.resolver.resolve(world.project)
    await world.resolver.resolve(world.project)
    assert len(world.runtime.calls) - count <= probes


async def test_a_run_is_judged_by_a_fresh_detection_not_by_the_panels_cache(
        tmp_path: Path) -> None:
    world = World(tmp_path, cache_seconds=60.0)
    await world.pin()  # a detection at t=1000 is now cached for this project
    world.runtime.tools["klayout"] = "KLayout 0.31.0"  # the toolchain is replaced
    world.clock.now += 5
    count = len(world.runtime.calls)
    # a status check seconds later may still be served from the cache; so is a run that follows it
    assert (await world.resolver.resolve(world.project))["state"] == "pinned-matches"
    assert len(world.runtime.calls) == count
    world.clock.now += 30  # the panel's cache (60 s) has not expired, the run's allowance has
    assert (await world.resolver.lock_status(world.project))["state"] == "pinned-matches"
    with pytest.raises(ToolchainRefused, match="KLayout: pinned 0.30.7, installed 0.31.0"):
        await world.resolver.resolve(world.project)
    # the default bundle of a pin is decided the same way
    world.runtime.tools["klayout"] = "KLayout 0.30.7"
    other = World(tmp_path / "again", cache_seconds=60.0)
    await other.resolver.lock_status(other.project)
    other.runtime.tools["klayout"] = "KLayout 0.29.1"
    other.clock.now += 30
    with pytest.raises(lockmod.LockError, match="matches no known bundle"):
        await other.pin(None)


class SlowRuntime(FakeRuntime):
    """Every tool probe takes a moment, so that simultaneous requests really overlap."""

    async def tool_version(self, executable: str) -> str | None:
        await asyncio.sleep(0.02)
        return await super().tool_version(executable)


async def test_simultaneous_requests_share_one_probe_and_a_refresh_starts_its_own(
        tmp_path: Path) -> None:
    world = World(tmp_path, SlowRuntime(), cache_seconds=60.0)
    first, second, third = await asyncio.gather(
        world.resolver.lock_status(world.project), world.resolver.lock_status(world.project),
        world.resolver.resolve(world.project))
    assert first["state"] == second["state"] == "unpinned" and third["state"] == "unpinned"
    assert len(world.runtime.calls) == 7  # one probe of the seven tools, not three
    assert world.resolver._pending == {}  # noqa: SLF001 - nothing is left registered
    refreshed = await asyncio.gather(world.resolver.lock_status(world.project, refresh=True),
                                     world.resolver.lock_status(world.project, refresh=True))
    assert [item["installed"]["cached"] for item in refreshed] == [False, False]
    assert len(world.runtime.calls) == 21  # a refresh is a new probe each time


async def test_a_caller_that_gives_up_does_not_cancel_the_probe_others_wait_for(
        tmp_path: Path) -> None:
    world = World(tmp_path, SlowRuntime(), cache_seconds=60.0)
    impatient = asyncio.ensure_future(world.resolver.lock_status(world.project))
    patient = asyncio.ensure_future(world.resolver.lock_status(world.project))
    await asyncio.sleep(0.01)
    impatient.cancel()
    assert (await patient)["state"] == "unpinned"
    assert impatient.cancelled() and len(world.runtime.calls) == 7
    assert (await world.resolver.lock_status(world.project))["installed"]["cached"] is True


async def test_a_pipeline_hand_over_is_taken_once_by_the_build_and_never_outlives_its_run(
        tmp_path: Path) -> None:
    world = World(tmp_path)
    await world.pin()
    root = world.project.root
    world.resolver.hand_off(root, {"sentinel": True})
    # a pipeline start or any other kind of run resolves for itself and leaves the hand-over alone
    assert "sentinel" not in await world.resolver.resolve(world.project, run_kind="pipeline")
    assert await world.resolver.resolve(world.project, run_kind="asic_flow") == {"sentinel": True}
    assert "sentinel" not in await world.resolver.resolve(world.project)  # taken: only once
    world.resolver.hand_off(root, {"sentinel": True})
    world.resolver.clear_handoff(root)
    assert "sentinel" not in await world.resolver.resolve(world.project)
    # a pipeline whose build cannot even be created must not leave its resolution behind
    class FailingBuilds(FakeBuilds):
        async def create(self, project, *, options=None, **_):
            raise FlowFailed("The PDK is not installed.", category="pdk")

    manager = pipeline_manager(world, FailingBuilds(world))
    started = await manager.start(world.project, simulate=False)
    assert (await manager.wait(started["id"]))["status"] == "failed"
    world.runtime.tools["klayout"] = "KLayout 0.31.0"  # the next run must be judged afresh
    with pytest.raises(ToolchainRefused, match="KLayout: pinned 0.30.7, installed 0.31.0"):
        await world.resolver.resolve(world.project, run_kind="asic_flow")


def test_an_installed_daemon_reads_only_its_packaged_manifests_and_schemas(
        tmp_path: Path, monkeypatch) -> None:
    packaged = tmp_path / "resources"
    (packaged / "toolchains").mkdir(parents=True)
    (packaged / mf.MANIFEST_SCHEMA).write_text("{}", encoding="utf-8")
    monkeypatch.setattr(mf, "resource_dir", lambda: packaged)
    assert mf.manifest_directories() == [packaged / "toolchains"]
    assert mf.schema_path(mf.MANIFEST_SCHEMA) == packaged / mf.MANIFEST_SCHEMA
    monkeypatch.setattr(mf, "resource_dir", lambda: tmp_path / "not-packaged")
    assert mf.manifest_directories() == [mf.repo_root() / "runtime" / "toolchains"]
    assert mf.schema_path(mf.LOCK_SCHEMA) == mf.repo_root() / "schemas" / mf.LOCK_SCHEMA


async def test_the_custom_run_route_allows_the_next_refused_run_once(tmp_path: Path) -> None:
    world = World(tmp_path)
    await world.pin()
    world.runtime.tools["klayout"] = "KLayout 0.31.0"
    client = world.app()
    answer = client.post("/api/v1/projects/lock/custom-run", json={
        "descriptorPath": world.project.descriptorPath})
    assert answer.status_code == 200 and answer.json()["allowed"] is True
    assert (await world.resolver.resolve(world.project))["state"] == "custom"
    assert client.post("/api/v1/projects/lock/custom-run", json={
        "descriptorPath": str(tmp_path / "nope.sbproj")}).status_code == 400


async def test_a_new_project_is_pinned_only_when_the_default_bundle_is_already_known(
        tmp_path: Path) -> None:
    world = World(tmp_path, cache_seconds=60.0)
    assert world.resolver.pin_new_project(world.project) is False  # nothing detected yet
    assert not world.lock_file.exists()
    await world.resolver.toolchains()  # the IDE asks which toolchain is installed
    assert world.resolver.pin_new_project(world.project) is True
    assert lockmod.read_lock(world.lock_file).lock["bundle"]["id"] == "lts-test"
    before = world.lock_file.read_bytes()
    assert world.resolver.pin_new_project(world.project) is False  # never replaces a lock
    assert world.lock_file.read_bytes() == before
    world.clock.now += 61  # a detection that old is not trusted
    other = World(tmp_path / "again", cache_seconds=60.0)
    await other.resolver.toolchains()
    other.clock.now += 61
    assert other.resolver.pin_new_project(other.project) is False
    # an empty project builds for no PDK yet: a lock without one would refuse its first run once
    # ASIC settings are added, so it stays unpinned and offers the pin
    empty = World(tmp_path / "empty", cache_seconds=60.0, template="empty")
    await empty.resolver.toolchains()
    assert empty.resolver.pin_new_project(empty.project) is False
    assert not empty.lock_file.exists()
    assert (await empty.resolver.lock_status(empty.project))["state"] == "unpinned"


async def test_pinning_a_new_project_never_fails_its_creation(
        tmp_path: Path, monkeypatch) -> None:
    world = World(tmp_path, cache_seconds=60.0)
    await world.resolver.toolchains()

    def explode(*args: Any, **kwargs: Any) -> None:
        raise RuntimeError("something nobody expected")

    monkeypatch.setattr("nanomuckd.toolchains.resolve.build_lock", explode)
    assert world.resolver.pin_new_project(world.project) is False  # the creation goes on
    monkeypatch.undo()
    Path(world.project.descriptorPath).unlink()  # or the descriptor is gone by then
    assert world.resolver.pin_new_project(world.project) is False
    assert not world.lock_file.exists()


async def test_a_new_project_stays_unpinned_when_no_bundle_matches_or_covers_it(
        tmp_path: Path) -> None:
    world = World(tmp_path, FakeRuntime(tools=dict(REAL_TOOLS, magic="8.3.1")),
                  cache_seconds=60.0)
    await world.resolver.toolchains()
    assert world.resolver.pin_new_project(world.project) is False and not world.lock_file.exists()
    gf = good_manifest()
    gf["pdks"][0]["name"] = "gf180mcuD"
    covering = World(tmp_path / "gf", manifests={"lts-test": gf}, cache_seconds=60.0)
    await covering.resolver.toolchains()
    assert covering.resolver.pin_new_project(covering.project) is False  # no pin for sky130A


# ---------------------------------------------------------------------------------------
# Run records: environment.json beside the artifacts, shown by the pipeline record
# ---------------------------------------------------------------------------------------


class InstantAdapter:
    id = "instant"

    async def probe(self, pdk: str, scl: str) -> FlowAdapterStatus:
        return FlowAdapterStatus(id="instant", name="Instant", available=True, toolAvailable=True,
                                 pdkAvailable=True, version="test", detail="", pdk=pdk, scl=scl,
                                 pdkRoot="/pdk")

    async def run(self, job, project, cancel, on_stage, on_log) -> None:
        await on_log("done")


def flow_manager(world: World) -> FlowJobManager:
    manager = FlowJobManager(InstantAdapter(), EventHub(), world.projects, [("lint", "Lint")])  # type: ignore[arg-type]
    manager.environment = world.resolver
    return manager


async def test_a_flow_job_records_its_environment_beside_job_json(tmp_path: Path) -> None:
    world = World(tmp_path)
    await world.pin()
    manager = flow_manager(world)
    job = await manager.create(world.project)
    await manager.wait(job.id)
    run = Path(world.project.root) / ".wafersmith" / "runs" / job.id
    environment = json.loads((run / "environment.json").read_text(encoding="utf-8"))
    assert (run / "job.json").is_file() and environment["state"] == "pinned-matches"
    assert environment["lock"]["content"]["bundle"]["id"] == "lts-test"  # the run keeps its lock
    assert environment["bundle"]["id"] == "lts-test" and environment["pdk"]["name"] == "sky130A"
    saved = json.loads((run / "job.json").read_text(encoding="utf-8"))
    assert saved["toolVersions"]["toolchain"] == environment["summary"]
    # the pipeline record shows it, with the file's digest and where it lives
    record = build_pipeline(world.project, world.projects, run_id=job.id)
    shown = record["environment"]
    assert shown["state"] == "pinned-matches" and shown["bundle"]["id"] == "lts-test"
    assert shown["path"] == f".wafersmith/runs/{job.id}/environment.json"
    assert shown["sha256"] == mf.sha256_lf((run / "environment.json").read_bytes())
    assert record["tools"]["toolchain"] == environment["summary"]


async def test_an_unpinned_flow_job_is_recorded_as_the_default_bundle(tmp_path: Path) -> None:
    world = World(tmp_path)
    manager = flow_manager(world)
    job = await manager.create(world.project)
    await manager.wait(job.id)
    shown = build_pipeline(world.project, world.projects, run_id=job.id)["environment"]
    assert shown["state"] == "unpinned" and shown["summary"] == "unpinned: default bundle lts-test"
    assert shown["lock"] is None and shown["source"] == "default"


async def test_a_flow_job_is_refused_before_anything_is_recorded(tmp_path: Path) -> None:
    world = World(tmp_path)
    await world.pin()
    world.runtime.tools["openroad"] = "5" * 40
    manager = flow_manager(world)
    with pytest.raises(ToolchainRefused) as refused:
        await manager.create(world.project)
    assert f"OpenROAD: pinned {OPENROAD_SHA[:12]}, installed {'5' * 12}" in str(refused.value)
    assert manager.list() == []
    assert not (Path(world.project.root) / ".wafersmith" / "runs").exists()
    # one explicit custom run: it starts, and says so in its record
    world.resolver.allow_custom_once(world.project)
    job = await manager.create(world.project)
    await manager.wait(job.id)
    shown = build_pipeline(world.project, world.projects, run_id=job.id)["environment"]
    assert shown["state"] == "custom" and shown["verified"] is False
    assert shown["custom"]["differences"]


async def test_a_run_that_predates_locks_says_unrecorded_not_current(tmp_path: Path) -> None:
    world = World(tmp_path)
    run = Path(world.project.root) / ".wafersmith" / "runs" / "asic-aaaaaaaaaaaa"
    run.mkdir(parents=True)
    (run / "job.json").write_text(json.dumps({
        "id": "asic-aaaaaaaaaaaa", "kind": "asic_flow", "projectRoot": world.project.root,
        "projectName": "p", "status": "succeeded", "stage": "gds",
        "createdAt": "2026-11-20T12:00:00+00:00", "toolVersions": {"librelane": "LibreLane v3"},
        "stages": [], "inputFingerprint": {}}), encoding="utf-8")
    shown = build_pipeline(world.project, world.projects)["environment"]
    assert shown["state"] == "unrecorded" and "predates toolchain locks" in shown["summary"]
    assert shown["verified"] is False and shown["path"] is None
    (run / "environment.json").write_text("not json", encoding="utf-8")
    assert build_pipeline(world.project, world.projects)["environment"]["state"] == "unreadable"
    (run / "environment.json").write_text('{"nothing": true}', encoding="utf-8")
    assert read_environment(run / "environment.json")["state"] == "unreadable"


class FakeSimulations:
    def __init__(self) -> None:
        self.adapter = SimpleNamespace(probe=self._probe)

    async def _probe(self):
        return SimpleNamespace(available=True, detail="")

    async def create_simulation(self, project, **_):
        return SimpleNamespace(id="sim-111111111111")

    async def wait(self, job_id):
        return SimpleNamespace(id=job_id, status="succeeded",
                               model_dump=lambda mode: {"id": job_id, "kind": "simulation"})

    async def cancel(self, job_id):
        return None


class FakeBuilds:
    """Stands for the flow job manager: it resolves the environment the way create() does."""

    def __init__(self, world: World) -> None:
        self.world, self.environments = world, []

    async def create(self, project, *, options=None, **_):
        environment = await self.world.resolver.resolve(project, run_kind="asic_flow")
        self.environments.append(environment)
        return SimpleNamespace(id="asic-222222222222")

    async def wait(self, job_id):
        return SimpleNamespace(id=job_id, status="succeeded", error=None)

    async def cancel(self, job_id):
        return None


async def _probe_flow(pdk: str, scl: str):
    return SimpleNamespace(toolAvailable=True, detail="")


def pipeline_manager(world: World, builds: FakeBuilds) -> PipelineManager:
    flows = SimpleNamespace(get=lambda _id: SimpleNamespace(probe=_probe_flow))
    manager = PipelineManager(world.projects, EventHub(), FakeSimulations(),
                              {"librelane": builds}, flows)
    manager.environment = world.resolver
    return manager


async def test_a_pipeline_run_resolves_once_records_it_and_hands_it_to_the_build(
        tmp_path: Path) -> None:
    world = World(tmp_path)
    await world.pin()
    builds = FakeBuilds(world)
    manager = pipeline_manager(world, builds)
    probes_before = world.runtime.calls.count("yosys")  # the pin above detected once already
    started = await manager.start(world.project, simulate=True)
    done = await manager.wait(started["id"])
    assert done["status"] == "succeeded"
    folder = Path(world.project.root) / ".wafersmith" / "pipelines" / started["id"]
    environment = json.loads((folder / "environment.json").read_text(encoding="utf-8"))
    assert environment["state"] == "pinned-matches" and "verilator" in environment["tools"]
    reference = json.loads((folder / "pipeline.json").read_text(encoding="utf-8"))["environment"]
    assert reference["file"] == "environment.json" and reference["state"] == "pinned-matches"
    assert reference["sha256"] == mf.sha256_lf((folder / "environment.json").read_bytes())
    # the build job received this very resolution: one run, one detection
    assert builds.environments == [environment]
    assert world.runtime.calls.count("yosys") - probes_before == 1
    shown = build_pipeline(world.project, world.projects, run_id=started["id"])["environment"]
    assert shown["state"] == "pinned-matches" and shown["path"].endswith("environment.json")
    assert shown["path"].startswith(".wafersmith/pipelines/pl-")


async def test_a_pipeline_is_refused_before_a_manifest_or_a_job_exists(tmp_path: Path) -> None:
    world = World(tmp_path)
    await world.pin()
    world.runtime.tools["yosys"] = "Yosys 0.61 (git sha1 " + "3" * 40 + ")"
    manager = pipeline_manager(world, FakeBuilds(world))
    with pytest.raises(FlowFailed, match="Yosys: pinned 0.62, installed 0.61"):
        await manager.start(world.project, simulate=True)
    assert not (Path(world.project.root) / ".wafersmith").exists()
    assert manager.history(world.project) == []


async def test_a_pipeline_without_a_resolver_behaves_as_before(tmp_path: Path) -> None:
    world = World(tmp_path)
    builds = FakeBuilds(world)
    manager = pipeline_manager(world, builds)
    manager.environment = None
    started = await manager.start(world.project, simulate=False)
    assert "environment" not in started
    # the fake build resolves itself here (no hand-off without a resolver on the manager)
    assert (await manager.wait(started["id"]))["status"] == "succeeded"


# ---------------------------------------------------------------------------------------
# The daemon app: the hunks of app.py
# ---------------------------------------------------------------------------------------


def test_the_daemon_app_serves_the_routes_and_wires_every_run_manager(
        tmp_path: Path, monkeypatch) -> None:
    from nanomuckd import app as daemon

    resolver = daemon.toolchain_api.resolver
    assert daemon.pipelines.environment is resolver  # one resolver for every kind of run
    assert daemon.flow_jobs.environment is resolver and daemon.orfs_jobs.environment is resolver
    paths = daemon.app.openapi()["paths"]  # routers included later are part of it too
    assert set(paths["/api/v1/toolchains"]) == {"get"}
    assert set(paths["/api/v1/projects/lock"]) == {"get", "post"}
    assert set(paths["/api/v1/projects/lock/custom-run"]) == {"post"}
    # the guard of SEC-1 covers them: a foreign page cannot pin a project or read the toolchain
    client = TestClient(daemon.app)
    foreign = {"Origin": "http://evil.example"}
    assert client.get("/api/v1/toolchains", headers=foreign).status_code == 403
    assert client.post("/api/v1/projects/lock", headers=foreign, json={
        "descriptorPath": str(tmp_path / "x.sbproj")}).status_code == 403

    # creating a project through the real route never probes the runtime, and without a recent
    # detection of the toolchain leaves the project unpinned
    async def never(*args: Any, **kwargs: Any) -> None:
        raise AssertionError("creating a project must not probe the runtime")

    monkeypatch.setattr(resolver, "_global", None)
    monkeypatch.setattr(resolver, "installed", never)
    plain = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Plain", "template": "counter"})
    assert plain.status_code == 201, plain.text
    assert not (Path(plain.json()["root"]) / lockmod.LOCK_NAME).exists()

    # once a detection of the toolchain is known (here: this machine's real answers, scripted)
    # a new project is pinned to the bundle it equals, and nothing else in it changes
    manifests = resolver.manifest_set()
    found = asyncio.run(detect_installed(
        FakeRuntime(), manifests.tool_ids(), manifests.pdk_names(), cwd=tmp_path))
    monkeypatch.setattr(resolver, "_global", (resolver._clock(), found))  # noqa: SLF001
    pinned = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Pinned", "template": "counter"})
    assert pinned.status_code == 201, pinned.text
    root = Path(pinned.json()["root"])
    read = lockmod.read_lock(root / lockmod.LOCK_NAME)
    assert read.state == "valid" and read.lock["bundle"]["id"] == "lts-2026.1-candidate"
    assert read.lock["pdk"]["name"] == "sky130A"
    assert not (root / ".wafersmith").exists()  # creating a project records no run


# ---------------------------------------------------------------------------------------
# Real runtime (opt in: NANOMUCK_NATIVE_TESTS=1)
# ---------------------------------------------------------------------------------------


@pytest.mark.skipif(os.environ.get("NANOMUCK_NATIVE_TESTS") != "1",
                    reason="Requires the managed runtime (NANOMUCK_NATIVE_TESTS=1)")
async def test_the_real_managed_runtime_matches_the_candidate_bundle() -> None:
    from nanomuckd.runtime import detect_runtime

    runtime = detect_runtime()
    if runtime.status().status != "available":
        pytest.skip("the managed runtime is not set up on this machine")
    resolver = EnvironmentResolver(runtime, ProjectService(), cache_seconds=0.0)
    body = await resolver.toolchains()
    candidate = json.loads(CANDIDATE.read_text(encoding="utf-8"))
    differences = [item["message"] for report in body["matches"] for item in report["differences"]]
    assert body["match"]["bundleId"] == candidate["id"], differences
