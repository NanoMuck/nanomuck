"""QUAL-3: the evidence ledger (scripts/evidence_ledger.py), and the checks that keep the published
support documents honest (QUAL-2, INS-5): their links resolve, their source references still point
at the message they quote, and the version statements agree with the build.

The ledger tests run on small fixture repositories made in a temporary folder (fake evidence files,
a fake toolchain manifest, a fake git) and on the repository's real evidence. Nothing here installs,
signs, publishes or commits anything, and no test reads the clock or a machine name.
"""

from __future__ import annotations

import copy
import json
import os
import re
import shutil
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "scripts"
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

import evidence_ledger as ledger  # noqa: E402

TOOLS = {
    "verilator": "Verilator 5.020 2024-01-01 rev (Debian 5.020-1)",
    "librelane": "LibreLane v3.0.14",
    "yosys": "Yosys 0.62 (git sha1 7326bb7d6641500ecb285c291a54a662cb1e76cf, clang++ 21.1.2)",
    "pdk": "sky130A open_pdks 8afc8346a57f (matches the LibreLane pin)",
}


# ------------------------------------------------------------------------------- fixtures


def write_json(root: Path, rel: str, data: Any, newline: str = "\n") -> Path:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline=newline) as handle:
        handle.write(json.dumps(data, indent=2) + "\n")
    return path


def make_repo(tmp_path: Path, files: dict[str, Any], name: str = "repo") -> Path:
    root = tmp_path / name
    (root / "docs" / "evidence").mkdir(parents=True)
    (root / "schemas").mkdir()
    shutil.copy(ROOT / ledger.SCHEMA_FILE, root / ledger.SCHEMA_FILE)
    for rel, data in files.items():
        write_json(root, rel, data)
    return root


def counter_evidence(**changes: Any) -> dict[str, Any]:
    """The shape scripts/verify_rtl_to_gds.py writes: a daemon version string, no host."""
    data: dict[str, Any] = {
        "date": "2026-11-23", "example": "counter",
        "checks": [{"check": f"check {number}", "passed": True, "detail": ""}
                   for number in range(3)],
        "daemon": "0.4.0-alpha.5",
        "passing": {"stages": {"gds": "passed"}, "tools": dict(TOOLS)},
        "failure": {"stages": {"timing": "failed"}, "clockNs": 1.0},
        "result": "passed",
    }
    data.update(changes)
    return data


def inference_evidence(**changes: Any) -> dict[str, Any]:
    """The shape scripts/verify_inference_lab.py writes: host platform, daemon version, revision."""
    data: dict[str, Any] = {
        "date": "2026-11-23", "script": "scripts/verify_inference_lab.py",
        "host": {"platform": "Windows-11-10.0.26300-SP0", "python": "3.13.15"},
        "skipped": [],
        "checks": [{"check": "1. one", "passed": True, "detail": ""},
                   {"check": "2. two", "passed": True, "detail": ""}],
        "daemon": {"version": "0.4.0-alpha.5", "revision": "02aed21"},
        "versions": {"toolsFromPipeline": {
            **{key: value for key, value in TOOLS.items() if key != "pdk"},
            "toolchain": "unpinned: default bundle lts-2026.1-candidate",
            "pdk": TOOLS["pdk"]}},
        "result": "passed", "failedChecks": [], "checksPassed": 2, "checksRun": 2,
    }
    data.update(changes)
    return data


def only_entry(root: Path) -> dict[str, Any]:
    entries = ledger.build_ledger(root)["entries"]
    assert len(entries) == 1
    return entries[0]


# ------------------------------------------------------------------------ interpretation


def test_a_counter_style_file_is_read_and_unknown_facts_are_named(tmp_path):
    root = make_repo(tmp_path, {"docs/evidence/rtl-to-gds-counter.json": counter_evidence()})
    data = ledger.build_ledger(root)
    entry = data["entries"][0]
    assert entry["id"] == entry["testCase"] == "rtl-to-gds-counter"
    assert entry["result"] == "passed"
    assert entry["checks"] == {"total": 3, "passed": 3, "failed": []}
    assert entry["checklistItems"] == ["FLOW-1", "FLOW-3"]
    assert entry["evidenceClass"] == "S"  # the producer is a script this repository ships
    assert entry["date"] == "2026-11-23"
    assert entry["appBuild"] == {"version": "0.4.0-alpha.5", "revision": None, "dirty": None}
    assert entry["platform"] == {"os": None, "build": None, "edition": None, "wsl": None}
    assert entry["toolchain"]["bundleId"] is None  # the file records no toolchain environment
    assert set(entry["toolchain"]["tools"]) == {"verilator", "librelane", "yosys"}
    assert entry["toolchain"]["pdk"].startswith("sky130A")
    assert entry["unknown"] == ["appBuild.revision", "appBuild.dirty", "platform.os",
                                "platform.build", "platform.edition", "platform.wsl",
                                "toolchain.bundleId"]
    assert entry["source"]["file"] == "docs/evidence/rtl-to-gds-counter.json"
    assert ledger.validate_ledger(data, root) == []


def test_an_inference_style_file_gives_platform_revision_and_the_unpinned_record(tmp_path):
    root = make_repo(tmp_path, {"docs/evidence/inference-lab-accelerator.json":
                                inference_evidence()})
    entry = only_entry(root)
    assert entry["appBuild"] == {"version": "0.4.0-alpha.5", "revision": "02aed21", "dirty": None}
    assert entry["platform"] == {"os": "Windows 11", "build": "10.0.26300", "edition": None,
                                 "wsl": None}
    assert entry["toolchain"]["bundleId"] == "unpinned"
    assert not {"pdk", "toolchain"} & set(entry["toolchain"]["tools"])
    assert entry["checklistItems"] == ["FLOW-2"]
    assert entry["unknown"] == ["appBuild.dirty", "platform.edition", "platform.wsl"]
    assert any("unpinned: default bundle lts-2026.1-candidate" in note for note in entry["notes"])
    # a revision alone does not say the working tree was clean
    assert any("uncommitted" in note for note in entry["notes"])


def test_a_dirty_revision_is_split_and_a_linux_host_says_whether_it_is_wsl(tmp_path):
    root = make_repo(tmp_path, {"docs/evidence/a.json": inference_evidence(
        daemon={"version": "0.4.0-alpha.6", "revision": "ABC1234-dirty"},
        host={"platform": "Linux-6.6.87.2-microsoft-standard-WSL2-x86_64-with-glibc2.39"}),
        "docs/evidence/b.json": inference_evidence(
            host={"platform": "Linux-6.8.0-45-generic-x86_64-with-glibc2.39"})})
    first, second = ledger.build_ledger(root)["entries"]
    assert first["appBuild"] == {"version": "0.4.0-alpha.6", "revision": "abc1234", "dirty": True}
    assert first["platform"] == {"os": "Linux", "build": "6.6.87.2-microsoft-standard-WSL2",
                                 "edition": None, "wsl": True}
    assert second["platform"]["wsl"] is False
    assert not any("uncommitted" in note for note in first["notes"])


def test_a_failure_is_never_softened(tmp_path):
    checks = [{"check": "one", "passed": True}, {"check": "two", "passed": False}]
    root = make_repo(tmp_path, {"docs/evidence/x.json": counter_evidence(checks=checks)})
    entry = only_entry(root)
    assert entry["result"] == "failed"  # the file says passed; one of its checks did not
    assert entry["checks"] == {"total": 2, "passed": 1, "failed": ["two"]}
    assert any("says passed but 1 of its checks did not pass" in note for note in entry["notes"])


def test_a_run_that_skipped_its_own_plan_is_incomplete_not_passed(tmp_path):
    root = make_repo(tmp_path, {"docs/evidence/x.json": inference_evidence(
        skipped=["ASIC build (shortened run)"])})
    entry = only_entry(root)
    assert entry["result"] == "incomplete"
    assert any("not acceptance evidence" in note for note in entry["notes"])


def test_a_known_run_that_left_out_a_part_of_its_plan_is_incomplete(tmp_path):
    data = counter_evidence()
    del data["failure"]  # verify_rtl_to_gds.py --skip-failure writes no failure drill
    root = make_repo(tmp_path, {"docs/evidence/rtl-to-gds-counter.json": data})
    entry = only_entry(root)
    assert entry["result"] == "incomplete"
    assert any("`failure`" in note and "not acceptance evidence" in note for note in entry["notes"])
    assert entry["checks"]["failed"] == []  # every check it did run passed; it just ran fewer
    # a file nobody vouches for has no plan to compare with, and a failure stays a failure
    other = make_repo(tmp_path, {"docs/evidence/other.json": data}, name="other")
    assert only_entry(other)["result"] == "passed"
    broken = counter_evidence(checks=[{"check": "x", "passed": False}])
    del broken["failure"]
    assert only_entry(make_repo(tmp_path, {"docs/evidence/rtl-to-gds-counter.json": broken},
                                name="broken"))["result"] == "failed"


def test_a_recorded_failure_stays_a_failure_and_a_missing_result_is_unknown(tmp_path):
    root = make_repo(tmp_path, {"docs/evidence/a.json": counter_evidence(result="failed"),
                                "docs/evidence/b.json": {"checks": [], "note": "no result"}})
    first, second = ledger.build_ledger(root)["entries"]
    assert (first["id"], first["result"]) == ("a", "failed")
    assert (second["id"], second["result"]) == ("b", "unknown")
    assert any("no result" in note for note in second["notes"])


def test_json_nobody_vouches_for_is_recorded_with_everything_unknown(tmp_path):
    root = make_repo(tmp_path, {"docs/evidence/mystery.json": {"hello": "world"},
                                "docs/evidence/list.json": [1, 2, 3]})
    data = ledger.build_ledger(root)
    assert [entry["id"] for entry in data["entries"]] == ["list", "mystery"]
    for entry in data["entries"]:
        assert entry["result"] == "unknown" and entry["evidenceClass"] is None
        assert entry["unknown"] == list(ledger.NULLABLE_FIELDS)
        assert entry["checks"] is None and entry["title"] is None
    assert {item["kind"] for item in data["sources"]} == {"unrecognized"}
    assert data["summary"]["byClass"]["unknown"] == 2
    assert ledger.validate_ledger(data, root) == []


def test_an_sbom_is_an_inventory_and_gets_no_entry(tmp_path):
    root = make_repo(tmp_path, {"docs/evidence/sbom.cdx.json": {
        "bomFormat": "CycloneDX", "components": [{"name": "x"}]}})
    data = ledger.build_ledger(root)
    assert data["entries"] == []
    assert data["sources"][0]["kind"] == "inventory" and data["sources"][0]["entries"] == []
    assert data["summary"]["limits"] == [
        "The ledger has no entries: nothing has been verified that this ledger can show."]


def test_every_file_is_accounted_for_and_unusable_ones_are_problems(tmp_path, monkeypatch):
    root = make_repo(tmp_path, {"docs/evidence/good.json": counter_evidence()})
    (root / "docs/evidence/broken.json").write_text("{ not json", encoding="utf-8")
    (root / "docs/evidence/bad name.json").write_text("{}", encoding="utf-8")
    (root / "docs/evidence/big.json").write_text(json.dumps({"x": "y" * 5000}), encoding="utf-8")
    monkeypatch.setattr(ledger, "MAX_BYTES", 4000)
    data = ledger.build_ledger(root)
    assert [entry["id"] for entry in data["entries"]] == ["good"]
    messages = {item["file"]: item["message"] for item in data["problems"]}
    assert "not valid UTF-8 JSON" in messages["docs/evidence/broken.json"]
    assert "not portable" in messages["docs/evidence/bad name.json"]
    assert "larger than" in messages["docs/evidence/big.json"]
    assert ledger.validate_ledger(data, root) == []
    # a problem is reported by the command, never dropped
    assert ledger.main(["--root", str(root)]) == 2


def test_a_link_is_not_evidence(tmp_path):
    root = make_repo(tmp_path, {"docs/evidence/real.json": counter_evidence()})
    try:
        os.symlink(root / "docs/evidence/real.json", root / "docs/evidence/link.json")
    except (OSError, NotImplementedError):
        pytest.skip("this account cannot create symbolic links")
    data = ledger.build_ledger(root)
    assert [entry["id"] for entry in data["entries"]] == ["real"]
    assert any("is a link" in item["message"] for item in data["problems"])


def test_a_link_is_not_evidence_even_on_an_account_that_cannot_make_one(tmp_path, monkeypatch):
    root = make_repo(tmp_path, {"docs/evidence/real.json": counter_evidence(),
                                "docs/evidence/link.json": counter_evidence()})
    is_link = Path.is_symlink
    monkeypatch.setattr(Path, "is_symlink", lambda self: self.name == "link.json" or is_link(self))
    data = ledger.build_ledger(root)
    assert [entry["id"] for entry in data["entries"]] == ["real"]
    assert {item["file"]: item["message"] for item in data["problems"]} == {
        "docs/evidence/link.json": "is a link; a link is not evidence and was not followed"}
    assert ledger.main(["--root", str(root)]) == 2  # reported, never dropped


def test_the_ledger_itself_is_never_read_as_evidence(tmp_path):
    root = make_repo(tmp_path, {"docs/evidence/rtl-to-gds-counter.json": counter_evidence()})
    assert ledger.main(["--root", str(root)]) == 0
    assert (root / ledger.LEDGER_FILE).is_file()
    data = ledger.build_ledger(root)
    assert [item["file"] for item in data["sources"]] == ["docs/evidence/rtl-to-gds-counter.json"]


def test_extra_sources_must_be_inside_the_repository(tmp_path):
    root = make_repo(tmp_path, {})
    write_json(root, "elsewhere/run.json", counter_evidence())
    outside = write_json(tmp_path, "outside.json", counter_evidence())
    data = ledger.build_ledger(root, ["elsewhere/run.json", str(outside), "missing.json"])
    assert [entry["id"] for entry in data["entries"]] == ["elsewhere/run"]
    assert {item["file"]: item["message"] for item in data["problems"]} == {
        "outside.json": "is outside the repository and was not read",
        "missing.json": "does not exist"}


# ------------------------------------------------------------ evidence class and declarations


def declared(block: dict[str, Any]) -> dict[str, Any]:
    return counter_evidence(ledger=block)


@pytest.mark.parametrize(("block", "expected", "needle"), [
    ({"evidenceClass": "S"}, "S", None),
    ({"evidenceClass": "C"}, None, "needs environment.image, platform.os"),
    ({"evidenceClass": "C", "environment": {"image": "win11-pro-clean-2026-11"}}, None,
     "needs platform.os"),
    ({"evidenceClass": "C", "environment": {"image": "win11-pro-clean-2026-11"},
      "platform": {"os": "Windows 11", "edition": "Pro"}}, "C", None),
    ({"evidenceClass": "H"}, None, "needs environment.runner"),
    ({"evidenceClass": "H", "environment": {"runner": "windows-latest"}}, "H", None),
    ({"evidenceClass": "I", "environment": {"tester": "tester-01"}}, None, "needs platform.os"),
    ({"evidenceClass": "I", "environment": {"tester": "tester-01"},
      "platform": {"os": "Windows 11"}}, "I", None),
    ({"evidenceClass": "Z"}, None, "is not one of S, H, C, I"),
])
def test_a_class_above_source_has_to_be_earned(tmp_path, block, expected, needle):
    # an unknown file name, so only the declaration can vouch for its class
    root = make_repo(tmp_path, {"docs/evidence/new-run.json": declared(block)})
    entry = only_entry(root)
    assert entry["evidenceClass"] == expected
    notes = " ".join(entry["notes"])
    if needle:
        assert needle in notes
    assert ("evidenceClass" in entry["unknown"]) == (expected is None)


def test_a_rejected_declaration_does_not_lower_a_known_producer(tmp_path):
    block = {"evidenceClass": "C"}
    root = make_repo(tmp_path, {"docs/evidence/rtl-to-gds-counter.json": declared(block)})
    entry = only_entry(root)
    assert entry["evidenceClass"] == "S"
    assert any("declared evidence class C was rejected" in note for note in entry["notes"])


def test_a_declared_block_fills_in_and_the_environment_is_kept(tmp_path):
    block = {"testCase": "ins-4-win11-pro", "title": "Fresh Windows 11 Pro", "evidenceClass": "C",
             "checklistItems": ["INS-4", "bogus", "INS-1"],
             "appBuild": {"version": "0.5.0", "revision": "abcdef0", "dirty": False},
             "platform": {"os": "Windows 11", "edition": "Pro", "build": "10.0.22631", "wsl": True},
             "toolchain": {"bundleId": "lts-2026.1", "pdk": "sky130A pinned"},
             "environment": {"image": "win11-pro-clean-2026-11"}}
    root = make_repo(tmp_path, {"docs/evidence/ins4.json": counter_evidence(ledger=block)})
    entry = only_entry(root)
    assert entry["testCase"] == "ins-4-win11-pro" and entry["title"] == "Fresh Windows 11 Pro"
    assert entry["evidenceClass"] == "C"
    assert entry["checklistItems"] == ["INS-1", "INS-4"]
    assert entry["appBuild"] == {"version": "0.5.0", "revision": "abcdef0", "dirty": False}
    assert entry["platform"] == {"os": "Windows 11", "build": "10.0.22631", "edition": "Pro",
                                 "wsl": True}
    assert entry["toolchain"]["bundleId"] == "lts-2026.1"
    assert entry["toolchain"]["pdk"] == "sky130A pinned"
    assert "verilator" in entry["toolchain"]["tools"]  # recognised tools stay beside declared ones
    assert entry["environment"] == {"image": "win11-pro-clean-2026-11"}
    assert entry["unknown"] == []


def test_a_declared_result_cannot_hide_a_failed_check(tmp_path):
    block = {"result": "passed", "evidenceClass": "S"}
    data = {"ledger": block, "checks": [{"check": "x", "passed": False}]}
    root = make_repo(tmp_path, {"docs/evidence/other.json": data})
    assert only_entry(root)["result"] == "failed"


# ------------------------------------------------------------------- bundles that cite evidence


def test_a_toolchain_bundle_that_cites_a_rerun_file_is_flagged(tmp_path):
    root = make_repo(tmp_path, {"docs/evidence/rtl-to-gds-counter.json": counter_evidence()})
    digest = ledger.sha256_lf((root / "docs/evidence/rtl-to-gds-counter.json").read_bytes())
    evidence = {"id": "rtl-to-gds-counter", "path": "docs/evidence/rtl-to-gds-counter.json",
                "sha256": digest, "hashing": "lf-normalized"}
    write_json(root, "runtime/toolchains/a.json", {"id": "lts-a", "evidence": [evidence]})
    write_json(root, "runtime/toolchains/b.json",
               {"id": "lts-b", "evidence": [{**evidence, "sha256": "0" * 64}]})
    write_json(root, "runtime/toolchains/c.json",
               {"id": "lts-c", "evidence": [{**evidence, "hashing": "raw"}]})
    (root / "runtime/toolchains/broken.json").write_text("nope", encoding="utf-8")
    entry = only_entry(root)
    assert entry["citedBy"] == [{"bundleId": "lts-a", "sha256Matches": True},
                                {"bundleId": "lts-b", "sha256Matches": False}]
    assert any("bundle lts-b links this file with a different SHA-256" in n for n in entry["notes"])


# --------------------------------------------------------------- hashes, determinism, privacy


def test_a_windows_and_a_linux_checkout_of_one_file_hash_alike(tmp_path):
    data = counter_evidence()
    lf = make_repo(tmp_path, {}, name="lf")
    crlf = make_repo(tmp_path, {}, name="crlf")
    write_json(lf, "docs/evidence/x.json", data, newline="\n")
    write_json(crlf, "docs/evidence/x.json", data, newline="\r\n")
    assert b"\r\n" in (crlf / "docs/evidence/x.json").read_bytes()
    assert ledger.render_json(ledger.build_ledger(lf)) == ledger.render_json(
        ledger.build_ledger(crlf))
    assert ledger.sha256_lf(b"a\r\nb\n") == ledger.sha256_lf(b"a\nb\n")


def test_the_ledger_is_deterministic_and_does_not_depend_on_where_it_is_made(tmp_path):
    files = {"docs/evidence/b.json": inference_evidence(),
             "docs/evidence/a.json": counter_evidence(),
             "docs/evidence/c.json": counter_evidence(date="2026-11-01")}
    first = make_repo(tmp_path, files, name="one")
    second = make_repo(tmp_path / "deeper" / "elsewhere", dict(reversed(list(files.items()))),
                       name="two")
    text = ledger.render_json(ledger.build_ledger(first))
    assert text == ledger.render_json(ledger.build_ledger(first))
    assert text == ledger.render_json(ledger.build_ledger(second))
    assert text.endswith("}\n") and "\r" not in text
    assert str(tmp_path) not in text and str(tmp_path).replace("\\", "/") not in text
    # ordered by date, then test case: the 1 November file first
    assert [entry["id"] for entry in json.loads(text)["entries"]] == ["c", "a", "b"]


def test_text_copied_from_evidence_never_carries_a_local_path(tmp_path):
    dirty_tools = {"klayout": r"KLayout 0.30.7 at C:\Users\someone\tools\klayout.exe",
                   "magic": "Magic 8.3 /home/alice/.nix-profile/bin/magic",
                   "netgen": r"Netgen \\fileserver\share\netgen",
                   "pdk": "sky130A in /mnt/c/Users/someone/pdk"}
    checks = [{"check": r"opened D:\work\design.gds", "passed": False},
              {"check": "loaded /Users/bob/x.v", "passed": True}]
    root = make_repo(tmp_path, {"docs/evidence/x.json": counter_evidence(
        checks=checks, passing={"tools": dirty_tools})})
    data = ledger.build_ledger(root)
    assert ledger.find_local_paths(data) == []
    entry = data["entries"][0]
    assert entry["checks"]["failed"] == ["opened <local>"]
    assert entry["toolchain"]["tools"]["klayout"] == "KLayout 0.30.7 at <local>"
    assert entry["toolchain"]["pdk"] == "sky130A in <local>"
    assert ledger.validate_ledger(data, root) == []


@pytest.mark.parametrize("text", [
    r"C:\Users\someone\x", "c:/work/x", r"\\server\share\x", "/home/alice/x", "/Users/bob/x",
    "/mnt/d/projects", "/root/.cache", "/private/var/folders/x"])
def test_the_local_path_detector_catches_every_kind_of_local_path(text):
    assert ledger.find_local_paths({"a": [text]}) != []
    assert "<local>" in ledger.scrub(f"see {text} now")
    assert ledger.find_local_paths({"a": ledger.scrub(text)}) == []


@pytest.mark.parametrize("text", [
    "docs/evidence/rtl-to-gds-counter.json", "../../schemas/evidence-ledger.schema.json",
    "http://127.0.0.1:8765/api/v1/health", "Windows-11-10.0.26300-SP0", "a:b", "/opt/siliconbench"])
def test_ordinary_text_is_not_taken_for_a_local_path(text):
    assert ledger.find_local_paths(text) == []
    assert ledger.scrub(text) == text


# ------------------------------------------------------------------------------ the schema


def valid_ledger(tmp_path: Path) -> tuple[dict[str, Any], Path]:
    root = make_repo(tmp_path, {"docs/evidence/rtl-to-gds-counter.json": counter_evidence(),
                                "docs/evidence/inference-lab-accelerator.json":
                                inference_evidence()})
    data = ledger.build_ledger(root)
    assert ledger.validate_ledger(data, root) == []
    return data, root


def test_the_schema_rejects_what_the_ledger_must_never_hold(tmp_path):
    good, root = valid_ledger(tmp_path)

    def broken(mutate) -> list[str]:
        data = copy.deepcopy(good)
        mutate(data)
        return ledger.validate_ledger(data, root)

    assert broken(lambda d: d.update(extra=1))
    assert broken(lambda d: d["entries"][0].update(evidenceClass="X"))
    assert broken(lambda d: d["entries"][0].update(result="green"))
    assert broken(lambda d: d["entries"][0].update(date="23 November"))
    assert broken(lambda d: d["entries"][0]["appBuild"].update(revision="not-a-sha"))
    assert broken(lambda d: d["entries"][0]["source"].update(file=r"C:\Users\x\evidence.json"))
    assert broken(lambda d: d["entries"][0]["source"].update(file="../outside.json"))
    assert broken(lambda d: d["entries"][0]["source"].update(file="/abs/path.json"))
    assert broken(lambda d: d["entries"][0]["source"].update(sha256="abc"))
    assert broken(lambda d: d["entries"][0].pop("appBuild"))
    assert broken(lambda d: d["sources"][0].update(hashing="raw"))
    assert broken(lambda d: d["entries"][0]["toolchain"].update(bundleId="Not A Bundle"))
    assert broken(lambda d: d["entries"][0]["unknown"].append("appBuild.dirty"))


def test_a_null_that_is_not_named_or_a_name_that_is_not_null_is_an_error(tmp_path):
    good, root = valid_ledger(tmp_path)
    data = copy.deepcopy(good)
    entry = data["entries"][0]
    entry["appBuild"]["version"] = None  # a null the entry does not name
    assert any("does not name exactly the null fields" in line
               for line in ledger.validate_ledger(data, root))
    data = copy.deepcopy(good)
    data["entries"][0]["unknown"] = []  # names nothing although fields are null
    assert any("does not name exactly" in line for line in ledger.validate_ledger(data, root))


def test_a_local_path_in_a_ledger_is_an_error(tmp_path):
    good, root = valid_ledger(tmp_path)
    data = copy.deepcopy(good)
    data["entries"][0]["notes"].append(r"saw C:\Users\someone\design")
    assert any("local path" in line for line in ledger.validate_ledger(data, root))


def test_two_entries_must_not_share_an_id(tmp_path):
    good, root = valid_ledger(tmp_path)
    data = copy.deepcopy(good)
    data["entries"][1]["id"] = data["entries"][0]["id"]
    assert "two entries share an id" in ledger.validate_ledger(data, root)


def test_the_summary_is_computed_from_the_entries(tmp_path):
    good, _ = valid_ledger(tmp_path)
    summary = good["summary"]
    assert summary["entries"] == 2
    assert summary["byResult"] == {"passed": 2}
    assert summary["byClass"] == {"S": 2, "H": 0, "C": 0, "I": 0, "unknown": 0}
    text = " ".join(summary["limits"])
    assert "No entry has evidence class C" in text and "No entry has evidence class I" in text
    assert "1 of 2 entries do not record the platform" in text
    assert "No entry records a run against a pinned toolchain bundle" in text


def test_the_review_table_says_not_recorded_where_the_ledger_does(tmp_path):
    good, _ = valid_ledger(tmp_path)
    table = ledger.render_summary(good)
    assert table.startswith("| Test case | Result | Class | App build |")
    assert "`rtl-to-gds-counter` | passed (3/3) | S | 0.4.0-alpha.5 (dirty state not recorded)" \
        in table
    assert "not recorded" in table
    assert "Windows 11 build 10.0.26300, edition not recorded" in table
    assert "unpinned; 3 tool version(s); sky130A" in table
    assert "* No entry has evidence class C" in table


# ----------------------------------------------------------------------------- the command


def test_the_command_writes_checks_and_notices_a_changed_evidence_file(tmp_path, capsys):
    root = make_repo(tmp_path, {"docs/evidence/rtl-to-gds-counter.json": counter_evidence()})
    out = root / ledger.LEDGER_FILE
    assert ledger.main(["--root", str(root), "--check"]) == 1  # no ledger yet
    assert "missing" in capsys.readouterr().out
    assert ledger.main(["--root", str(root)]) == 0
    first = out.read_bytes()
    assert b"\r" not in first and first.endswith(b"}\n")
    assert ledger.main(["--root", str(root), "--check"]) == 0
    assert "current (1 entries)" in capsys.readouterr().out
    assert ledger.main(["--root", str(root)]) == 0 and out.read_bytes() == first
    # the evidence is rerun: the ledger is stale until it is written again
    write_json(root, "docs/evidence/rtl-to-gds-counter.json", counter_evidence(date="2026-12-01"))
    assert ledger.main(["--root", str(root), "--check"]) == 1
    assert "stale" in capsys.readouterr().out
    assert ledger.main(["--root", str(root)]) == 0
    assert ledger.main(["--root", str(root), "--check"]) == 0
    # a CRLF copy of the ledger (a Windows checkout) is still current
    out.write_bytes(out.read_bytes().replace(b"\n", b"\r\n"))
    assert ledger.main(["--root", str(root), "--check"]) == 0


def test_the_command_can_print_the_ledger_and_the_review_table(tmp_path, capsys):
    root = make_repo(tmp_path, {"docs/evidence/rtl-to-gds-counter.json": counter_evidence()})
    assert ledger.main(["--root", str(root), "--stdout"]) == 0
    printed = json.loads(capsys.readouterr().out)
    assert printed["kind"] == "wafersmith-evidence-ledger"
    assert not (root / ledger.LEDGER_FILE).exists()  # printing writes nothing
    assert ledger.main(["--root", str(root), "--summary"]) == 0
    assert "| Test case | Result |" in capsys.readouterr().out
    assert not (root / ledger.LEDGER_FILE).exists()


def test_the_command_refuses_to_write_an_invalid_ledger(tmp_path, capsys, monkeypatch):
    root = make_repo(tmp_path, {"docs/evidence/rtl-to-gds-counter.json": counter_evidence()})
    real = ledger.build_ledger

    def broken(*args: Any, **kwargs: Any) -> dict[str, Any]:
        data = real(*args, **kwargs)
        data["entries"][0]["evidenceClass"] = "Q"
        return data

    monkeypatch.setattr(ledger, "build_ledger", broken)
    assert ledger.main(["--root", str(root)]) == 2
    assert "would not be valid" in capsys.readouterr().out
    assert not (root / ledger.LEDGER_FILE).exists()


# --------------------------------------------------- stamping helpers for verification scripts


def fake_git(answers: dict[str, Any]):
    def run(command, **_kwargs):
        key = command[1]
        answer = answers[key]
        if isinstance(answer, BaseException):
            raise answer
        return SimpleNamespace(returncode=answer[0], stdout=answer[1])
    return run


def test_the_build_stamp_reads_the_version_and_asks_git_for_the_rest(tmp_path):
    root = tmp_path / "checkout"
    (root / "daemon/nanomuckd").mkdir(parents=True)
    (root / ledger.VERSION_FILE).write_text('__version__ = "0.4.0-alpha.9"\n', encoding="utf-8")
    clean = fake_git({"rev-parse": (0, "abc1234\n"), "status": (0, "")})
    assert ledger.describe_build(root, run=clean) == {
        "version": "0.4.0-alpha.9", "revision": "abc1234", "dirty": False}
    dirty = fake_git({"rev-parse": (0, "abc1234\n"), "status": (0, " M daemon/x.py\n")})
    assert ledger.describe_build(root, run=dirty)["dirty"] is True
    failing = fake_git({"rev-parse": (128, ""), "status": (128, "")})
    assert ledger.describe_build(root, run=failing) == {
        "version": "0.4.0-alpha.9", "revision": None, "dirty": None}
    missing = fake_git({"rev-parse": FileNotFoundError(), "status": FileNotFoundError()})
    assert ledger.describe_build(tmp_path / "nowhere", run=missing) == {
        "version": None, "revision": None, "dirty": None}


def test_the_platform_stamp_names_the_edition_and_never_guesses_wsl():
    windows = ledger.describe_platform(platform_string="Windows-11-10.0.22631-SP0",
                                       edition_id="Core")
    assert windows == {"os": "Windows 11", "build": "10.0.22631", "edition": "Home", "wsl": None}
    assert ledger.describe_platform(platform_string="Windows-10-10.0.19045-SP0",
                                    edition_id="Professional")["edition"] == "Pro"
    assert ledger.describe_platform(platform_string="Windows-11-10.0.22631-SP0",
                                    edition_id="Strange")["edition"] == "Strange"
    linux = ledger.describe_platform(platform_string="Linux-6.8.0-45-generic-x86_64-with-glibc2.39")
    assert linux == {"os": "Linux", "build": "6.8.0-45-generic", "edition": None, "wsl": False}
    assert ledger.describe_platform(platform_string="Plan9-1")["os"] is None


def test_a_script_can_stamp_its_evidence_and_the_ledger_reads_it_back(tmp_path):
    clean = fake_git({"rev-parse": (0, "abc1234\n"), "status": (0, "")})
    block = ledger.ledger_block("new-check", checklist_items=["FLOW-1", "FLOW-1", "UX-6"],
                                root=tmp_path, run=clean)
    assert block["checklistItems"] == ["FLOW-1", "UX-6"] and block["evidenceClass"] == "S"
    assert "environment" not in block
    with_env = ledger.ledger_block("new-check", evidence_class="H",
                                   environment={"runner": "windows-latest"}, root=tmp_path,
                                   run=clean)
    assert with_env["environment"] == {"runner": "windows-latest"}
    root = make_repo(tmp_path, {"docs/evidence/new-check.json": {
        "date": "2026-12-02", "result": "passed", "ledger": block,
        "checks": [{"check": "x", "passed": True}]}})
    entry = only_entry(root)
    assert entry["evidenceClass"] == "S" and entry["checklistItems"] == ["FLOW-1", "UX-6"]
    assert entry["appBuild"]["revision"] == "abc1234" and entry["appBuild"]["dirty"] is False


# ---------------------------------------------------------------------- the real repository


def real_evidence_files() -> list[str]:
    folder = ROOT / "docs" / "evidence"
    return sorted(f"docs/evidence/{path.name}" for path in folder.glob("*.json")
                  if path.name != "ledger.json")


def test_the_repository_evidence_makes_a_valid_deterministic_ledger():
    data = ledger.build_ledger(ROOT)
    assert ledger.validate_ledger(data, ROOT) == []
    assert ledger.render_json(data) == ledger.render_json(ledger.build_ledger(ROOT))
    assert [item["file"] for item in data["sources"]] == [
        name for name in real_evidence_files()
        if name in {item["file"] for item in data["sources"]}]
    accounted = {item["file"] for item in data["sources"]} | {
        item["file"] for item in data["problems"]}
    assert accounted == set(real_evidence_files())  # no file is silently skipped
    assert "docs/evidence/rtl-to-gds-counter.json" in accounted


def test_the_repository_ledger_says_what_the_counter_evidence_is_and_is_not():
    entries = {entry["id"]: entry for entry in ledger.build_ledger(ROOT)["entries"]}
    counter = entries["rtl-to-gds-counter"]
    assert counter["result"] == "passed" and counter["checks"]["failed"] == []
    assert counter["evidenceClass"] == "S"
    assert counter["toolchain"]["tools"]["librelane"] == "LibreLane v3.0.14"
    assert counter["platform"]["os"] is None  # the file does not say: the ledger does not guess
    assert {"bundleId": "lts-2026.1-candidate", "sha256Matches": True} in counter["citedBy"] or \
        any(item["bundleId"] == "lts-2026.1-candidate" for item in counter["citedBy"])
    for entry in entries.values():
        assert entry["evidenceClass"] in {"S", None}  # nothing here is C or I
        assert entry["unknown"] == ledger.unknown_fields(entry)


def test_the_committed_ledger_is_valid_private_and_names_real_files():
    path = ROOT / ledger.LEDGER_FILE
    assert path.is_file(), "run scripts/evidence_ledger.py to write docs/evidence/ledger.json"
    data = json.loads(path.read_bytes().decode("utf-8-sig"))
    assert ledger.validate_ledger(data, ROOT) == []
    assert ledger.find_local_paths(data) == []
    for item in data["sources"]:
        assert (ROOT / item["file"]).is_file(), item["file"]


@pytest.mark.skipif(os.environ.get("NANOMUCK_LEDGER_STRICT") != "1",
                    reason="set NANOMUCK_LEDGER_STRICT=1 (the release review does)")
def test_the_committed_ledger_is_current():
    """Evidence reruns change files other people own, so this runs for the release review, not for
    every developer run: `python scripts/evidence_ledger.py --check` says the same."""
    assert ledger.main(["--check"]) == 0


# ------------------------------------------------------- the published support documents
#
# QUAL-2 and INS-5: the documents say what the code and the evidence say. The checks below keep a
# link, a quoted message, a number or a version from drifting away from the thing it describes.

DOCS = ROOT / "docs"
PUBLISHED = ("SUPPORT_MATRIX.md", "PROJECT_FORMAT_AND_UPGRADE_POLICY.md",
             "ROLLBACK_AND_RECOVERY.md", "TROUBLESHOOTING.md", "MAINTENANCE_POLICY.md",
             "RELEASE_CANDIDATE_REVIEW.md")
LINE_TOLERANCE = 40  # other work edits these files; a message may move a little, not far
FENCE = re.compile(r"^```.*?^```", re.MULTILINE | re.DOTALL)
CODE_SPAN = re.compile(r"`([^`\n]+)`")
LINK = re.compile(r"\[([^\]]*)\]\(([^)\s]+)\)")
SOURCE_REFERENCE = re.compile(
    r"^(?P<path>[A-Za-z0-9_.@-]+(?:/[A-Za-z0-9_.@-]+)+)(?::(?P<first>\d+)(?:-(?P<last>\d+))?)?$")
CHECKED_SUFFIXES = (".md", ".py", ".json", ".ps1", ".sh", ".ts", ".tsx", ".rs", ".toml", ".yml",
                    ".yaml", ".nsh", ".sbproj", ".css", ".txt")
TOP_LEVEL = ("daemon/", "docs/", "schemas/", "scripts/", "runtime/", "tests/", "app/", "src-tauri/",
             "examples/", ".github/", "targets/")


def read_doc(path: Path) -> str:
    return path.read_text(encoding="utf-8").replace("\r\n", "\n")


def strip_fences(text: str) -> str:
    return FENCE.sub("", text)


def heading_slug(heading: str) -> str:
    """GitHub's anchor for a heading: lower case, punctuation removed, spaces to hyphens."""
    text = LINK.sub(lambda match: match.group(1), heading).replace("`", "").strip().lower()
    return re.sub(r"[^\w\- ]", "", text).replace(" ", "-")


def anchors(text: str) -> set[str]:
    seen: dict[str, int] = {}
    found = set()
    for match in re.finditer(r"^#{1,6}\s+(.+?)\s*$", strip_fences(text), re.MULTILINE):
        base = heading_slug(match.group(1))
        found.add(base if seen.get(base, 0) == 0 else f"{base}-{seen[base]}")
        seen[base] = seen.get(base, 0) + 1
    return found


def table_rows(text: str) -> list[tuple[list[str], list[list[str]]]]:
    """Every markdown table outside code fences as (header cells, body rows)."""
    def cells(line: str) -> list[str]:
        out, current, in_code = [], "", False
        for char in line.strip().strip("|") + "|":
            if char == "`":
                in_code = not in_code
            if char == "|" and not in_code:
                out.append(current.strip())
                current = ""
            else:
                current += char
        return out

    tables, block = [], []
    for line in strip_fences(text).split("\n") + [""]:
        if line.startswith("|"):
            block.append(cells(line))
        elif block:
            if len(block) >= 2 and all(re.fullmatch(r":?-{3,}:?", cell) for cell in block[1]):
                tables.append((block[0], block[2:]))
            block = []
    return tables


def source_lines(relative: str) -> list[str] | None:
    path = ROOT / relative
    if not path.is_file():
        return None
    return path.read_text(encoding="utf-8", errors="replace").splitlines()


def squash(text: str) -> str:
    """The text of a message as it reads, without the quotes and backticks around it."""
    return " ".join(text.replace('"', "").replace("'", "").replace("`", "").split())


@pytest.mark.parametrize("name", PUBLISHED)
def test_the_published_documents_exist_and_are_dated(name):
    text = read_doc(DOCS / name)
    assert re.search(r"^(Date|Template written) 2026-\d\d-\d\d", text, re.MULTILINE), name


@pytest.mark.parametrize("name", PUBLISHED)
def test_every_link_in_the_published_documents_resolves(name):
    path = DOCS / name
    bad = []
    for _label, target in LINK.findall(CODE_SPAN.sub("", strip_fences(read_doc(path)))):
        if re.match(r"^(https?:|mailto:)", target):
            continue
        file_part, _, fragment = target.partition("#")
        destination = path if not file_part else (path.parent / file_part).resolve()
        if not destination.exists():
            bad.append(f"{target}: there is no such file")
        elif fragment and destination.suffix == ".md" \
                and fragment not in anchors(read_doc(destination)):
            bad.append(f"{target}: {destination.name} has no heading for #{fragment}")
    assert bad == []


@pytest.mark.parametrize("name", PUBLISHED)
def test_every_repository_path_a_document_names_exists(name):
    """A path in code formatting that looks like a repository file must be one; a `:line` or
    `:first-last` suffix must lie inside the file."""
    bad = []
    for span in CODE_SPAN.findall(strip_fences(read_doc(DOCS / name))):
        match = SOURCE_REFERENCE.match(span)
        if not match:
            continue
        if not (span.startswith(TOP_LEVEL) or match["path"].endswith(CHECKED_SUFFIXES)):
            continue
        lines = source_lines(match["path"])
        if lines is None:
            if not (ROOT / match["path"]).exists():
                bad.append(f"{span}: no such file")
            continue
        for number in (match["first"], match["last"]):
            if number and int(number) > len(lines):
                bad.append(f"{span}: the file has {len(lines)} lines")
    assert bad == []


# ----------------------------------------------------------------------- the troubleshooting guide


def troubleshooting_entries() -> list[dict[str, str]]:
    text = read_doc(DOCS / "TROUBLESHOOTING.md")
    heads = list(re.finditer(r"^### (T-\d{2}): (.+)$", text, re.MULTILINE))
    entries = []
    for index, head in enumerate(heads):
        end = heads[index + 1].start() if index + 1 < len(heads) else len(text)
        body = re.split(r"^## ", text[head.end():end], maxsplit=1, flags=re.MULTILINE)[0]
        entry = {"id": head.group(1), "title": head.group(2)}
        for label in ("You see", "It means", "Try", "Evidence"):
            found = re.search(rf"^\*\*{label}:\*\*(.*?)(?=^\*\*[A-Za-z ]+:\*\*|\Z)", body,
                              re.MULTILINE | re.DOTALL)
            entry[label] = " ".join(found.group(1).split()) if found else ""
        entries.append(entry)
    return entries


def test_the_troubleshooting_guide_has_at_least_25_complete_entries():
    entries = troubleshooting_entries()
    assert len(entries) >= 25
    assert [entry["id"] for entry in entries] == [f"T-{n:02d}" for n in range(1, len(entries) + 1)]
    for entry in entries:
        for label in ("You see", "It means", "Try", "Evidence"):
            assert entry[label], f"{entry['id']} has no '{label}'"
        refs = [SOURCE_REFERENCE.match(span) for span in CODE_SPAN.findall(entry["Evidence"])]
        assert any(ref and ref["first"] for ref in refs), f"{entry['id']} cites no file:line"
        assert CODE_SPAN.search(entry["You see"]), f"{entry['id']} quotes no message"


def test_every_troubleshooting_entry_is_in_the_index_and_the_guide_links_the_panel_and_first_run():
    text = read_doc(DOCS / "TROUBLESHOOTING.md")
    for entry in troubleshooting_entries():
        assert f"[{entry['id']}](#" in text, f"{entry['id']} is not in the index"
    assert "user-guide/FIRST_RUN.md" in text and "Setup readiness" in text


def test_every_quoted_message_is_still_where_the_troubleshooting_guide_says():
    """The message in the 'You see' line must occur in a file the entry cites, within a few lines
    of the line it cites: so advice cannot outlive the message it was written for."""
    bad = []
    for entry in troubleshooting_entries():
        refs = [(match["path"], int(match["first"]))
                for match in (SOURCE_REFERENCE.match(span)
                              for span in CODE_SPAN.findall(entry["Evidence"]))
                if match and match["first"]]
        for span in CODE_SPAN.findall(entry["You see"]):
            for piece in re.split(r"\.\.\.|…", span):
                wanted = squash(piece)
                if len(wanted) < 10:
                    continue
                near = False
                for path, line in refs:
                    lines = source_lines(path) or []
                    window = lines[max(0, line - 1 - LINE_TOLERANCE): line + LINE_TOLERANCE]
                    near = near or any(wanted in squash(item) for item in window)
                if not near:
                    where = [f"{path}:{number + 1}" for path, _ in refs
                             for number, item in enumerate(source_lines(path) or [])
                             if wanted in squash(item)]
                    bad.append(f"{entry['id']}: '{wanted}' is not near its cited lines; "
                               f"found at {where or 'nowhere'}")
    assert bad == []


def test_entries_that_name_another_entry_name_one_that_exists():
    count = len(troubleshooting_entries())
    for name in PUBLISHED:
        for number in re.findall(r"\bT-(\d{2})\b", read_doc(DOCS / name)):
            assert 1 <= int(number) <= count, f"{name} mentions T-{number}, which does not exist"


BLOCK_START = re.compile(r"^\s*(?:[*-]|\d+\.)\s")
STRAIGHT_QUOTE = re.compile(r'(?<!\w)"([^"\n]{10,}?)"(?!\w)')  # not the gap between two quotes


def blocks(text: str) -> list[str]:
    """The paragraphs, list items and table rows of a markdown document, outside code fences."""
    out: list[str] = []
    current: list[str] = []

    def flush() -> None:
        if current:
            out.append(" ".join(current))
            current.clear()

    for line in strip_fences(text).split("\n"):
        if line.startswith("|"):
            flush()
            out.append(line)
        elif not line.strip() or line.startswith("#"):
            flush()
        elif BLOCK_START.match(line):
            flush()
            current.append(line.strip())
        else:
            current.append(line.strip())
    flush()
    return out


@pytest.mark.parametrize("name", [item for item in PUBLISHED if item != "TROUBLESHOOTING.md"])
def test_a_message_quoted_beside_a_source_reference_is_still_there(name):
    """Where a paragraph, list item or table row cites `file:line` and also quotes text in double
    quotes (ten characters or more), that text occurs within a few lines of the cited line.
    A reference with no quote beside it is only checked to exist (the troubleshooting guide has its
    own, stricter test)."""
    bad = []
    for block in blocks(read_doc(DOCS / name)):
        refs = [(match["path"], int(match["first"]))
                for match in (SOURCE_REFERENCE.match(span) for span in CODE_SPAN.findall(block))
                if match and match["first"]]
        if not refs:
            continue
        for quoted in STRAIGHT_QUOTE.findall(block):
            for piece in re.split(r"\.\.\.|…", quoted):
                wanted = squash(piece)
                if len(wanted) < 10:
                    continue
                near = any(
                    any(wanted in squash(item)
                        for item in (source_lines(path) or [])[
                            max(0, line - 1 - LINE_TOLERANCE): line + LINE_TOLERANCE])
                    for path, line in refs)
                if not near:
                    bad.append(f"'{wanted}' is not near {[f'{p}:{n}' for p, n in refs]}")
    assert bad == []


# -------------------------------------------------------------------------- the support matrix


def matrix_text() -> str:
    return read_doc(DOCS / "SUPPORT_MATRIX.md")


def test_every_row_of_the_support_matrix_states_its_evidence_class():
    tables = [(header, rows) for header, rows in table_rows(matrix_text())
              if "Evidence class" in header]
    assert len(tables) >= 3  # systems, hardware, features
    has = {name: ledger.build_ledger(ROOT)["summary"]["byClass"][name] > 0 for name in "CI"}
    allowed = {"S", "H"} | {name for name, present in has.items() if present}
    for header, rows in tables:
        column = header.index("Evidence class")
        for row in rows:
            cell = row[column]
            match = re.match(r"^(none|[SHCI](?:, ?[SHCI])*)\b", cell)
            assert match, f"no evidence class in: {row[0]} / {cell[:50]}"
            claimed = set(re.findall(r"[SHCI]", match[1])) if match[1] != "none" else set()
            assert claimed <= allowed, (
                f"{row[0]} claims class {sorted(claimed - allowed)} that no ledger entry has")


def test_every_feature_has_one_of_the_defined_levels():
    levels = {"Supported", "Supported (target)", "Preview", "Exploratory", "Planned", "Unsupported"}
    seen = 0
    for header, rows in table_rows(matrix_text()):
        if "Level" in header and "Evidence class" in header:
            for row in rows:
                seen += 1
                assert row[header.index("Level")] in levels, row[:2]
    assert seen >= 25


def test_the_support_matrix_states_the_numbers_the_code_holds():
    text = matrix_text()
    readiness = (ROOT / "daemon/nanomuckd/readiness.py").read_text(encoding="utf-8")
    for name in ("MINIMUM_FREE_BYTES", "RECOMMENDED_FREE_BYTES", "WSL_MEMORY_COMFORTABLE"):
        gib = re.search(rf"^{name} = (\d+) \* GIB", readiness, re.MULTILINE)
        assert gib and f"{gib[1]} GB" in text, name
    for name in ("MAX_LOCATION_CHARS", "MIN_WINDOWS_BUILD"):
        value = re.search(rf"^{name} = (\d+)", readiness, re.MULTILINE)
        assert value and value[1] in text, name


def test_the_support_matrix_states_the_pins_the_code_and_the_candidate_hold():
    text = matrix_text()
    pdks = (ROOT / "daemon/nanomuckd/pdks.py").read_text(encoding="utf-8")
    pins = re.findall(r'librelane_pin="([0-9a-f]{40})"', pdks)
    assert len(pins) == 4
    for pin in pins:
        assert pin in text and pin[:12] in text, pin
    manifest = json.loads((ROOT / "runtime/toolchains/lts-candidate.json").read_text("utf-8"))
    assert manifest["id"] in text and manifest["status"] in text
    for tool in manifest["tools"]:
        assert tool["version"][:12] in text, tool["id"]
        revision = tool["source"].get("revision")
        if revision:
            assert revision[:12] in text, tool["id"]
        digest = tool["source"].get("digest")
        if digest:
            assert digest[:12] in text, tool["id"]
    assert manifest["runtime"]["base"] in text


# ------------------------------------------------------- versions, drift and claims (INS-5)


def current_version() -> str:
    init = (ROOT / "daemon/nanomuckd/__init__.py").read_text(encoding="utf-8")
    return re.search(r'__version__ = "([^"]+)"', init)[1]


@pytest.mark.parametrize("relative", [
    "README.md", "SECURITY.md", "ROADMAP.md", "ARCHITECTURE.md", "docs/SUPPORT_MATRIX.md",
    "docs/MAINTENANCE_POLICY.md", "docs/RELEASE_CANDIDATE_REVIEW.md"])
def test_the_documents_that_state_a_version_state_the_current_one(relative):
    text = read_doc(ROOT / relative)
    assert current_version() in text, f"{relative} does not say {current_version()}"
    stale = [phrase for phrase in (
        "Status: 0.3.0", "| 0.3.x | Yes |", "where the project is (0.3.0)", "State in 0.3 |",
        "Current capability (0.3.0)", '"version": "0.3.0"') if phrase in text]
    assert stale == [], f"{relative} still carries {stale}"


@pytest.mark.parametrize("relative", ["README.md", "SECURITY.md", "ROADMAP.md", "ARCHITECTURE.md",
                                      "docs/ALPHA_RELEASE_CHECKLIST.md"])
def test_the_documents_point_at_the_lts_checklist(relative):
    assert "LTS_RELEASE_CHECKLIST.md" in read_doc(ROOT / relative)


def test_the_security_page_supports_the_version_of_the_source_and_no_earlier_one():
    security = read_doc(ROOT / "SECURITY.md")
    version = current_version()
    row = re.search(rf"^\| {re.escape(version)}[^|\n]*\| ([^|\n]+) \|", security, re.MULTILINE)
    assert row, "the supported-versions table has no row for the source version"
    assert row.group(1).startswith("Yes")
    assert f"| Everything before {version} | No. " in security


NEGATIONS = re.compile(
    r"\b(not|no|never|nothing|none|neither|nor|without|cannot|unsigned|until|unless|needs?|"
    r"requires?|before|if|only|open|missing|claims?|allows?|says?|means?|proposal|must|do)\b|"
    r"\bNotSigned\b|\bn[o']t\b", re.IGNORECASE)
CLAIMS = re.compile(
    r"clean[- ]machine tested|independently tested|tested on a clean machine|"
    r"\b(?:is|are|was|were) (?:code[- ])?signed\b|\bcertified\b|\bcompliant\b", re.IGNORECASE)


@pytest.mark.parametrize("name", PUBLISHED)
def test_the_documents_never_claim_what_the_evidence_class_does_not_support(name):
    """'Clean-machine tested', 'independently tested', 'signed', 'certified' and 'compliant' may
    appear only next to a word that denies, conditions or defines them."""
    lines = strip_fences(read_doc(DOCS / name)).split("\n")
    bad = []
    for number, line in enumerate(lines):
        for match in CLAIMS.finditer(line):
            window = " ".join(lines[max(0, number - 1): number + 2])
            if not NEGATIONS.search(window.replace(match[0], "")):
                bad.append(f"line {number + 1}: {line.strip()[:100]}")
    assert bad == []


def test_the_review_template_lists_every_gate_of_the_checklist():
    checklist = read_doc(DOCS / "LTS_RELEASE_CHECKLIST.md")
    section = re.search(r"^## 6\. Go/no-go.*?(?=^## 7\.)", checklist, re.MULTILINE | re.DOTALL)[0]
    gates = [row[0] for header, rows in table_rows(section) if header[0] == "Gate" for row in rows]
    assert len(gates) >= 7
    review = read_doc(DOCS / "RELEASE_CANDIDATE_REVIEW.md")
    assert [gate for gate in gates if gate not in review] == []
    for needed in ("Signed-off-by", "Nothing is published", "section 9"):
        assert needed in review


def test_the_review_template_names_only_checklist_items_that_exist():
    checklist = read_doc(DOCS / "LTS_RELEASE_CHECKLIST.md")
    known = set(re.findall(r"\b([A-Z]{2,5}-\d{1,2})\b", checklist))
    review = read_doc(DOCS / "RELEASE_CANDIDATE_REVIEW.md")
    named = set(re.findall(r"\b((?:INS|SEC|UPD|TC|FLOW|QUAL|LIN|UX)-\d{1,2})\b", review))
    assert named and named <= known, sorted(named - known)
