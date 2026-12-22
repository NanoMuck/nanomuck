"""Release audit must fail closed and must not confuse integrity with approval."""

import importlib.util
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "alpha_readiness", Path(__file__).parents[2] / "scripts/alpha-readiness.py"
)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def test_equivalent_prerelease_spellings():
    assert module.version_key("0.4.0-alpha.1") == module.version_key("0.4.0a1")
    assert module.version_key("0.4.0-beta.2") == module.version_key("0.4.0b2")
    assert module.version_key("0.4.0") != module.version_key("0.4.0-alpha.1")


def test_missing_release_inputs_never_approve(tmp_path):
    report = module.audit(tmp_path)
    assert not report["sourceAndArtifactChecksPassed"]
    assert report["releaseApproved"] is False
    assert report["manualGates"]


def test_exact_checksum_required(tmp_path):
    artifact = tmp_path / "candidate.exe"
    artifact.write_bytes(b"test fixture, not an installer")
    manifest = tmp_path / "SHA256SUMS.txt"
    manifest.write_text("0" * 64 + "  older.exe\n", encoding="utf-8")
    report = module.audit(tmp_path, artifact, manifest)
    assert next(c for c in report["checks"] if c["id"] == "checksum-match")["status"] == "blocked"
    manifest.write_text(report["artifact"]["sha256"] + "  candidate.exe\n", encoding="utf-8")
    report = module.audit(tmp_path, artifact, manifest)
    assert next(c for c in report["checks"] if c["id"] == "checksum-match")["status"] == "passed"
    assert report["releaseApproved"] is False
    # Duplicate entries are ambiguous, even if both hashes happen to match.
    manifest.write_text(manifest.read_text() * 2, encoding="utf-8")
    assert (
        next(
            c
            for c in module.audit(tmp_path, artifact, manifest)["checks"]
            if c["id"] == "checksum-match"
        )["status"]
        == "blocked"
    )
