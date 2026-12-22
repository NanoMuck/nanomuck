"""Upgrade safety: what an earlier release wrote must still open in this one.

fixtures/release-68adab0/ holds every example project descriptor exactly as release commit
68adab0 shipped them (the 2026-10-07 installer), and a job record written by an installed
build on 2026-09-29. When the project schema changes, add a migration and keep these files:
they are the projects people already have on disk.
"""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest
from nanomuckd.guide import chip_guide
from nanomuckd.models import Job
from nanomuckd.projects import ProjectService

FIXTURES = Path(__file__).parent / "fixtures" / "release-68adab0"
DESCRIPTORS = sorted(FIXTURES.glob("*.sbproj"))


def test_the_snapshot_covers_the_released_examples() -> None:
    assert len(DESCRIPTORS) == 18


@pytest.mark.parametrize("fixture", DESCRIPTORS, ids=lambda path: path.stem)
def test_released_project_descriptors_still_open(tmp_path: Path, fixture: Path) -> None:
    target = tmp_path / "project" / "old.sbproj"
    target.parent.mkdir()
    shutil.copy2(fixture, target)
    project = ProjectService().open(str(target))
    assert project.descriptor["schemaVersion"] == 1
    assert project.descriptor == json.loads(fixture.read_text(encoding="utf-8"))


def test_released_job_records_load_but_never_count_as_current_evidence(
        tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Old", "tt-counter")
    old = json.loads((FIXTURES / "job-asic_flow-2026-09-29.json").read_text(encoding="utf-8"))
    job = Job.model_validate(old)
    assert job.settingsDigest is None and job.buildEvidence is None

    old["projectRoot"] = project.root
    run = Path(project.root) / ".wafersmith" / "runs" / old["id"]
    run.mkdir(parents=True)
    (run / "job.json").write_text(json.dumps(old), encoding="utf-8")
    guide = chip_guide(project, projects)
    build_stage = guide["stages"][4]
    assert build_stage["status"] == "todo" and build_stage["evidence"] == old["id"]
    assert "out of date" in build_stage["detail"]
