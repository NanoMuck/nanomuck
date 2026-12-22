"""The Open evidence route, through the real daemon app: what it answers for a saved failed build
(after the daemon was restarted too), what it refuses, and that asking starts nothing and writes
nothing. No EDA tool runs and the runtime is never asked anything."""

from __future__ import annotations

import asyncio
import os
import re
import subprocess
import uuid
from pathlib import Path

import pytest
from evidence_fixtures import install_counter_1ns
from fastapi.testclient import TestClient
from nanomuckd import app as daemon
from pipeline_fixtures import PASSING, new_project, write_job, write_run
from pipeline_fixtures import evidence as build_evidence_record

NEWLINE = re.compile(r"\r\n|\r|\n")


@pytest.fixture
def client(monkeypatch) -> TestClient:
    monkeypatch.setattr(daemon, "live_job_ids", lambda: set())
    return TestClient(daemon.app, base_url="http://127.0.0.1:8765")


@pytest.fixture
def saved(tmp_path: Path):
    """A saved failed build the daemon has loaded, as it does when a project is opened."""
    job_id = f"asic-c1ns{uuid.uuid4().hex[:8]}"
    projects, project = new_project(tmp_path)
    run = install_counter_1ns(projects, project, job_id)
    daemon.flow_jobs.load_history(project)
    yield project, job_id, run
    daemon.flow_jobs._jobs.pop(job_id, None)  # noqa: SLF001


def evidence_url(job_id: str, **query: str) -> str:
    suffix = ("?" + "&".join(f"{key}={value}" for key, value in query.items())) if query else ""
    return f"/api/v1/jobs/{job_id}/evidence{suffix}"


def tree(base: Path) -> dict[str, tuple[int, int]]:
    return {path.relative_to(base).as_posix(): (path.stat().st_size, path.stat().st_mtime_ns)
            for path in sorted(base.rglob("*")) if path.is_file()}


def test_the_route_answers_and_the_report_it_names_opens_through_the_artifact_route(
        client: TestClient, saved) -> None:
    project, job_id, run = saved
    answer = client.get(evidence_url(job_id))
    assert answer.status_code == 200, answer.text
    body = answer.json()
    assert body["readOnly"] is True and body["runId"] == job_id
    assert body["stageLabel"] == "Timing & power analysis"
    assert body["line"]["confidence"] == "exact" and body["line"]["number"] == 43
    # The viewer fetches the report the way it fetches any run output: this very path.
    fetched = client.get(f"/api/v1/jobs/{job_id}/artifacts/{body['report']['path']}")
    assert fetched.status_code == 200
    assert fetched.headers["content-type"].startswith("text/plain")
    assert NEWLINE.split(fetched.text)[42].strip() == body["line"]["text"]
    hold = client.get(evidence_url(job_id, step="73-checker-holdviolations")).json()
    assert hold["line"]["number"] == 44 and hold["report"]["name"] == "min.rpt"


def test_after_a_restart_the_saved_run_answers_the_same_and_nothing_is_started(
        client: TestClient, saved, monkeypatch) -> None:
    project, job_id, run = saved
    first = client.get(evidence_url(job_id)).json()
    jobs_before = [(job.id, job.status) for job in daemon.flow_jobs.list()]
    files_before = tree(Path(project.root) / ".wafersmith")

    # The daemon stops and starts again: nothing of the run is in memory, the project is opened.
    daemon.flow_jobs._jobs.pop(job_id)  # noqa: SLF001
    assert client.get(evidence_url(job_id)).status_code == 404
    daemon.flow_jobs.load_history(project)

    def refuse(*args, **kwargs):
        raise AssertionError("opening evidence must not start a process")

    monkeypatch.setattr(subprocess, "Popen", refuse)
    monkeypatch.setattr(asyncio, "create_subprocess_exec", refuse)
    monkeypatch.setattr(asyncio, "create_subprocess_shell", refuse)
    monkeypatch.setattr(os, "system", refuse)
    again = client.get(evidence_url(job_id))
    assert again.status_code == 200 and again.json() == first
    assert client.get(evidence_url(job_id, step="73-checker-holdviolations")).status_code == 200
    assert [(job.id, job.status) for job in daemon.flow_jobs.list()] == jobs_before
    assert tree(Path(project.root) / ".wafersmith") == files_before


@pytest.mark.parametrize("query, status", [
    ({"step": "55-openroad-stapostpnr"}, 404),  # a step that finished is no finding
    ({"check": "setup"}, 404), ({"check": "lvs"}, 404),
    ({"step": "../x"}, 422), ({"step": "72-checker-setupviolations/.."}, 422),
    ({"step": "..%2F..%2Fsecret"}, 422), ({"check": "A%20B"}, 422), ({"check": ".."}, 422),
    ({"check": "setup", "step": "72-checker-setupviolations"}, 422),
])
def test_a_selector_that_names_no_finding_or_is_not_a_name_is_refused(
        client: TestClient, saved, query: dict, status: int) -> None:
    project, job_id, run = saved
    assert client.get(evidence_url(job_id, **query)).status_code == status


def test_unknown_passing_and_running_builds_have_nothing_to_open(
        client: TestClient, saved, tmp_path: Path) -> None:
    project, job_id, run = saved
    assert client.get(evidence_url("asic-doesnotexist1")).status_code == 404
    daemon.flow_jobs._jobs[job_id].status = "running"  # noqa: SLF001
    live = client.get(evidence_url(job_id))
    assert live.status_code == 409 and "still running" in live.json()["detail"]
    daemon.flow_jobs._jobs[job_id].status = "failed"  # noqa: SLF001

    (tmp_path / "second").mkdir()
    projects, other = new_project(tmp_path / "second")
    passing = f"asic-pass{uuid.uuid4().hex[:8]}"
    passed = [check for check in PASSING if check["status"] == "passed"]
    write_job(projects, other, passing, evidence=build_evidence_record(passed))
    write_run(other, passing)
    daemon.flow_jobs.load_history(other)
    try:
        nothing = client.get(evidence_url(passing))
        assert nothing.status_code == 404
        assert "no failing finding" in nothing.json()["detail"]
        assert client.get(f"/api/v1/jobs/{passing}/findings").json()["findings"] == []
    finally:
        daemon.flow_jobs._jobs.pop(passing, None)  # noqa: SLF001


def test_the_run_review_lists_the_findings_evidence_can_be_opened_for(
        client: TestClient, saved) -> None:
    project, job_id, run = saved
    review = client.get(f"/api/v1/jobs/{job_id}/findings").json()
    assert [(item["kind"], item["id"], item["stage"]) for item in review["findings"]] == [
        ("step", "72-checker-setupviolations", "timing"),
        ("step", "73-checker-holdviolations", "timing")]
    assert review["findings"][0]["stageLabel"] == "Timing & power analysis"
    assert review["checks"] == []  # a build that failed before it was judged has no checks


def test_the_route_only_reads(client: TestClient, saved) -> None:
    project, job_id, run = saved
    for method in (client.post, client.put, client.delete, client.patch):
        assert method(evidence_url(job_id)).status_code == 405
