"""A real failed build, trimmed: the Counter with a 1 ns clock, as LibreLane 3.0.14 left it.

``fixtures/evidence/counter-1ns`` is a cut-down copy of the run directory of a real build (the
managed WSL runtime, SKY130A, 2026-11-24): every step directory, LibreLane's ``flow.log`` whole, the
staged constraints, the STA step's recorded timing metrics and summary, and three corners'
``max.rpt``/``min.rpt`` cut after line 50. ``scripts/make_pipeline_fixture.py`` and the browser
tests install it into a project; no EDA tool runs. ``flow.log`` is stored as ``flow.log.txt``
because ``*.log`` is git-ignored.
"""

from __future__ import annotations

import json
import shutil
from pathlib import Path

from nanomuckd import freshness
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectService

FIXTURE = Path(__file__).parent / "fixtures" / "evidence" / "counter-1ns"
FIXTURE_ID = "asic-c1ns00000001"
TINY_GDS = Path(__file__).parents[2] / "app" / "e2e" / "fixtures" / "tiny.gds"
# The text files that name the build: the id inside them follows the id given to the copy.
TEXT = {".json", ".rpt", ".txt", ".sdc", ".sv"}


def install_counter_1ns(projects: ProjectService, project: ProjectInfo,
                        job_id: str = FIXTURE_ID, *, layout: bool = True) -> Path:
    """Write the recorded failed build into ``project`` as build ``job_id``; returns its run
    directory (``design/runs/<id>``). The record carries the project's own input fingerprint."""
    run_root = Path(project.root) / ".wafersmith" / "runs" / job_id
    shutil.rmtree(run_root, ignore_errors=True)
    for source in sorted(FIXTURE.rglob("*")):
        if source.is_dir() or source.name == "job.json":
            continue
        name = source.relative_to(FIXTURE).as_posix().replace(FIXTURE_ID, job_id)
        if name.endswith("flow.log.txt"):
            name = name[:-len(".txt")]
        target = run_root / name
        target.parent.mkdir(parents=True, exist_ok=True)
        data = source.read_bytes()
        if source.suffix in TEXT:
            data = data.replace(FIXTURE_ID.encode(), job_id.encode())
        target.write_bytes(data)
    job = json.loads((FIXTURE / "job.json").read_text(encoding="utf-8")
                     .replace(FIXTURE_ID, job_id))
    job.update(projectRoot=project.root, projectName=project.descriptor["name"],
               inputFingerprint=projects.input_fingerprint(project),
               settingsDigest=freshness.settings_digest(project.descriptor, "asic_flow"))
    (run_root / "job.json").write_text(json.dumps(job, indent=2), encoding="utf-8")
    run = run_root / "design" / "runs" / job_id
    if layout:  # the real flow went on to write its final views after the checker failed
        (run / "final" / "gds").mkdir(parents=True)
        shutil.copy(TINY_GDS, run / "final" / "gds" / "counter.gds")
        (run / "final" / "metrics.json").write_text(json.dumps({"design__die__area": 10000.0}),
                                                    encoding="utf-8")
    return run
