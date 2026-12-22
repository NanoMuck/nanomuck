import hashlib
import json
from pathlib import Path

import pytest
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.submission import ASSETS, prepare_submission


def test_submission_workspace_preserves_sources_and_official_template(tmp_path: Path):
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Learning chip", "pwm-analog-chip")
    original = (Path(project.root) / "src/pwm4.sv").read_bytes()
    report = prepare_submission(project, projects)
    exported = Path(project.root) / report["directory"]
    assert not report["readyForTapeout"]
    assert len(report["blockers"]) >= 2
    assert report["integration"]["precheck"] == {"passed": 15, "failed": 0}
    assert (exported / "source_design/src/pwm4.sv").read_bytes() == original
    assert (Path(project.root) / "src/pwm4.sv").read_bytes() == original
    assert (exported / "layout/tt_analog_1x2.def").read_bytes() == (
        exported / "upstream/tt_analog_1x2.def"
    ).read_bytes()
    assert not (exported / ".github/workflows/gds.yaml").exists()
    assert (exported / report["integration"]["layout"]).read_bytes() == (
        Path(project.root) / "layout/combined/routed.gds"
    ).read_bytes()
    assert 'top_module:  "tt_um_siliconbench_pwm"' in (exported / "info.yaml").read_text()
    assert "Copyright (c) 2024 Your Name" in (exported / "src/project.v").read_text()
    manifest = json.loads((exported / "submission-manifest.json").read_text())
    for relative, expected in manifest["files"].items():
        assert hashlib.sha256((exported / relative).read_bytes()).hexdigest() == expected
    assert prepare_submission(project, projects)["directory"] != report["directory"]


def test_the_sample_gets_a_workspace_from_the_packed_template(tmp_path: Path):
    """PWM to Analog Lab is offered, pwm-analog-chip is not: its folder is not in the program."""
    projects = ProjectService()
    project = projects.create(str(tmp_path), "PWM", "pwm-analog-lab")
    report = prepare_submission(project, projects)
    exported = Path(project.root) / report["directory"]
    assert (exported / "source_design/src/pwm4.sv").is_file() and report["integration"] is None
    assert not report["readyForTapeout"] and report["blockers"]
    # The example in the source keeps its own copy, because its recorded evidence names the files.
    example = Path(__file__).parents[2] / "examples/pwm-analog-chip/submission/upstream"
    packed = Path(__file__).parents[2] / ASSETS
    for path in example.iterdir():
        assert (packed / path.name).read_bytes() == path.read_bytes(), path.name
    assert {path.name for path in packed.iterdir()} == {
        "PROVENANCE.md", *(path.name for path in example.iterdir())}


def test_submission_rejects_non_mixed_project(tmp_path: Path):
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Counter", "counter")
    with pytest.raises(ProjectError, match="PWM to Analog Lab"):
        prepare_submission(project, projects)


def test_submission_rejects_stale_integrated_evidence(tmp_path: Path):
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Edited chip", "pwm-analog-chip")
    source = Path(project.root) / "src/pwm4.sv"
    source.write_text(source.read_text() + "\n// edited after verification\n")
    with pytest.raises(ProjectError, match="evidence is stale"):
        prepare_submission(project, projects)


def test_submission_without_evidence_is_preparation_only(tmp_path: Path):
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Unverified chip", "pwm-analog-chip")
    (Path(project.root) / "layout/combined/verification.json").unlink()
    report = prepare_submission(project, projects)
    assert report["integration"] is None
    assert not report["readyForTapeout"]
    assert len(report["blockers"]) >= 7
    assert not list((Path(project.root) / report["directory"]).rglob("*.gds"))


def test_bulk_pvt_waveform_is_retained_not_exported_as_source(tmp_path: Path):
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Waveform chip", "pwm-analog-chip")
    path = Path(project.root) / "layout/combined/pvt/generated.csv"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"0" * 10_000_001)
    report = prepare_submission(project, projects)
    assert path.is_file()
    assert "layout/combined/pvt/generated.csv" not in report["sourceFiles"]
    assert any(
        entry["path"] == "layout/combined/pvt/generated.csv"
        and entry["sha256"] == hashlib.sha256(path.read_bytes()).hexdigest()
        for entry in report["excludedGeneratedArtifacts"]
    )
