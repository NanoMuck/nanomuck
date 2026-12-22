import json
from pathlib import Path

from nanomuckd.events import EventHub
from nanomuckd.jobs import JobManager
from nanomuckd.models import Job
from nanomuckd.projects import ProjectService


def test_saved_history_restores_terminal_and_unknown_runs(tmp_path):
    service = ProjectService()
    project = service.create(str(tmp_path), "History", "digital-verification")
    for status in ("succeeded", "running"):
        job = Job(id=f"formal-{status}", kind="digital_verification", projectRoot=project.root,
                  projectName="History", status=status)
        path = Path(project.root) / ".wafersmith/runs" / job.id / "job.json"
        path.parent.mkdir(parents=True)
        path.write_text(job.model_dump_json(), encoding="utf-8")
    manager = JobManager(None, EventHub(), service,
                         job_prefix="formal", job_kind="digital_verification")
    manager.load_history(project)
    assert manager.get("formal-succeeded").status == "succeeded"
    assert manager.get("formal-running").stage == "owner_unavailable"
    # Do not rewrite another owner's saved evidence or accidentally resume it.
    saved = Path(project.root) / ".wafersmith/runs/formal-running/job.json"
    record = json.loads(saved.read_text(encoding="utf-8"))
    assert record["status"] == "running"
    assert manager.get("formal-running").runName == record["runName"]
    assert not manager._tasks


def test_header_dependency_closure_and_explicit_models(tmp_path):
    service = ProjectService()
    project = service.create(str(tmp_path), "Headers", "digital-verification")
    root = Path(project.root)
    (root / "inc").mkdir()
    (root / "inc/a.svh").write_text('`include "b.svh"\n')
    (root / "inc/b.svh").write_text("`define WIDTH 4\n")
    source = root / "src/adder.sv"
    source.write_text('`include "a.svh"\n' + source.read_text())
    project.descriptor["design"]["includeDirs"] = ["inc"]
    before = service.input_fingerprint(project)
    assert "inc/a.svh" in before and "inc/b.svh" in before
    (root / "inc/b.svh").write_text("`define WIDTH 8\n")
    assert service.input_fingerprint(project) != before
    (root / "inc/b.svh").unlink()
    assert any(key.startswith("include:") for key in service.input_fingerprint(project))
