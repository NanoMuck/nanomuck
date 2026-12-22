"""Runs that came with a copied or moved project folder: listed read-only, never counted.

A saved record counts only where it names this folder. These tests check the complement: such
records are visible as "earlier runs", their files are served from the opened folder only, and
nothing else (jobs, overview results, guide, sign-off, export, pipelines) takes them for results
of this folder. Everything is local to ``tmp_path``.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import unicodedata
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import quote
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from nanomuckd import app as service
from nanomuckd.events import EventHub
from nanomuckd.freshness import settings_digest
from nanomuckd.guide import _jobs, chip_guide
from nanomuckd.inference_lab import recorded_jobs
from nanomuckd.job_records import same_folder
from nanomuckd.jobs.flow_manager import FlowJobManager
from nanomuckd.jobs.manager import UNOWNED_ERROR
from nanomuckd.pipeline import list_runs, manifests
from nanomuckd.projects import ProjectService
from nanomuckd.signoff import assess_signoff
from nanomuckd.targets import tinytapeout, tt_export

VCD = "$timescale 1ns $end\n$var wire 1 ! clk $end\n$enddefinitions $end\n#0\n0!\n#5\n1!\n"
CHECKS = [{"id": "route_drc", "label": "Routing DRC", "status": "passed", "detail": "0"}]
ACCEPTED = {"accepted": True, "policy": "p", "checks": CHECKS}
MEDIA = {".vcd": "application/vnd.vcd", ".png": "image/png", ".html": "text/html",
         ".svg": "image/svg+xml"}


def run_id(prefix: str) -> str:
    return f"{prefix}-{uuid4().hex[:12]}"


def record(root: Path, job_id: str, *, recorded_in: str | None = None, kind: str = "asic_flow",
           status: str = "succeeded", files: dict[str, str] | None = None, **extra) -> Path:
    """A run folder as the job managers write it. ``recorded_in`` is the folder the record
    names (default: ``root``); a None value in ``extra`` leaves that key out."""
    folder = root / ".wafersmith" / "runs" / job_id
    folder.mkdir(parents=True, exist_ok=True)
    artifacts = []
    for name, text in (files or {}).items():
        target = folder / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(text.encode("utf-8"))  # the same bytes on every system
        artifacts.append({"name": target.name, "path": f".wafersmith/runs/{job_id}/{name}",
                          "mediaType": MEDIA.get(target.suffix, "text/plain")})
    data = {"id": job_id, "kind": kind, "status": status,
            "projectRoot": str(root) if recorded_in is None else recorded_in,
            "projectName": "RV", "createdAt": "2026-11-20T10:00:00Z", "artifacts": artifacts,
            **extra}
    data = {key: value for key, value in data.items() if value is not None}
    (folder / "job.json").write_text(json.dumps(data), encoding="utf-8")
    return folder


def make(tmp_path: Path, template: str = "counter") -> tuple[TestClient, dict]:
    client = TestClient(service.app)
    created = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "RV", "template": template})
    assert created.status_code == 201, created.text
    return client, created.json()


def descriptor_in(folder: Path, project: dict) -> str:
    return str(folder / Path(project["descriptorPath"]).name)


def copy_of(project: dict, folder: Path) -> str:
    shutil.copytree(project["root"], folder)
    return descriptor_in(folder, project)


def open_project(client: TestClient, path: str) -> dict:
    response = client.post("/api/v1/projects/open", json={"descriptorPath": path})
    assert response.status_code == 200, response.text
    return response.json()


def earlier(client: TestClient, path: str) -> dict:
    response = client.get("/api/v1/projects/earlier-runs", params={"descriptorPath": path})
    assert response.status_code == 200, response.text
    return response.json()


def by_run(client: TestClient, path: str) -> dict[str, dict]:
    return {item["runId"]: item for item in earlier(client, path)["runs"]}


def overview(client: TestClient, path: str) -> dict:
    response = client.get("/api/v1/projects/overview", params={"descriptorPath": path})
    assert response.status_code == 200, response.text
    return response.json()


def fetch(client: TestClient, view_id: str, path: str, **params):
    return client.get(f"/api/v1/jobs/{view_id}/artifacts/{quote(path)}", params=params)


def snapshot(*folders: Path) -> dict[str, tuple[str, int]]:
    return {str(path): (hashlib.sha256(path.read_bytes()).hexdigest(), path.stat().st_mtime_ns)
            for folder in folders for path in sorted(folder.rglob("*")) if path.is_file()}


def directory_link(link: Path, target: Path) -> None:
    """A symbolic link, or a junction on Windows (which needs no privilege)."""
    try:
        os.symlink(target, link, target_is_directory=True)
        return
    except (OSError, NotImplementedError):
        pass
    if os.name == "nt":
        done = subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(target)],
                              capture_output=True, check=False)
        if done.returncode == 0 and link.exists():
            return
    pytest.skip("this account cannot create directory links")


# --- listed, and counted nowhere -------------------------------------------------------------


def _states(project, projects: ProjectService) -> tuple:
    """Everything that must not change because a folder arrived with someone's history."""
    guide = [(stage["number"], stage["status"]) for stage in
             chip_guide(project, projects)["stages"]]
    signoff = [(check["name"], check["passed"]) for check in
               assess_signoff(project, projects)["checks"]]
    with pytest.raises(tt_export.ExportError, match="No Tiny Tapeout build exists yet"):
        tt_export.latest_accepted_build(project, projects)
    return guide, signoff, list_runs(project, projects)


@pytest.mark.parametrize("how", ["copy", "move"])
def test_a_copied_or_moved_folder_lists_its_runs_as_earlier_and_counts_none(
        tmp_path: Path, how: str) -> None:
    (tmp_path / "old").mkdir()
    client, original = make(tmp_path / "old", "tt-counter")
    old = Path(original["root"])
    projects = ProjectService()
    here = projects.open(original["descriptorPath"])
    profile = tinytapeout.shuttle_of(here.descriptor).profile
    current = {"inputFingerprint": projects.input_fingerprint(here),
               "settingsDigest": settings_digest(here.descriptor, "asic_flow")}
    sim, build = run_id("sim"), run_id("asic")
    record(old, sim, kind="simulation", files={"waves.vcd": VCD},
           inputFingerprint=current["inputFingerprint"],
           settingsDigest=settings_digest(here.descriptor, "simulation"))
    record(old, build, files={"reports/summary.rpt": "clean"}, buildEvidence=ACCEPTED,
           toolVersions={"target": f"{profile} x",
                         "targetBuildDigest": tinytapeout.build_digest(here.descriptor)},
           **current)
    manifest = old / ".wafersmith" / "pipelines" / "pl-0123456789ab" / "pipeline.json"
    manifest.parent.mkdir(parents=True)
    manifest.write_text(json.dumps({
        "schemaVersion": 1, "id": "pl-0123456789ab", "projectRoot": here.root,
        "descriptorPath": here.descriptorPath, "createdAt": "2026-11-20T10:00:00Z",
        "status": "succeeded", "phase": "done", "options": {"simulate": True},
        "simulationJobId": sim, "asicJobId": build}), encoding="utf-8")
    # Where they were built, the records count.
    open_project(client, original["descriptorPath"])
    assert overview(client, original["descriptorPath"])["earlierRuns"] == 0
    assert tt_export.latest_accepted_build(here, projects)["id"] == build
    assert {run["id"] for run in list_runs(here, projects)} >= {"pl-0123456789ab"}

    new = tmp_path / "new" / old.name
    if how == "copy":
        path = copy_of(original, new)
    else:
        new.parent.mkdir()
        old.rename(new)
        path = descriptor_in(new, original)
    opened = open_project(client, path)
    listing = earlier(client, path)
    assert listing["notShown"] == 0
    runs = {item["runId"]: item for item in listing["runs"]}
    assert set(runs) == {sim, build}
    for item in runs.values():
        assert item["id"].startswith("earlier-") and item["id"].endswith(item["runId"])
        assert item["recordedIn"] == here.root and item["sameFolder"] is False
        assert item["projectRoot"] == opened["root"]
        assert item["runName"].startswith("Earlier run · ")
        assert "status" not in item and item["recordedStatus"] == "succeeded"
    assert runs[build]["recordedAccepted"] is True and runs[sim]["recordedAccepted"] is False
    assert not [job for job in client.get("/api/v1/jobs").json()
                if job["projectRoot"] == opened["root"]]
    body = overview(client, path)
    assert body["earlierRuns"] == 2 and body["runs"] == []
    assert {result["state"] for result in body["results"]} == {"not_run"}
    # Guide, sign-off, export and pipelines read like the same folder without any history.
    bare = tmp_path / "bare" / old.name
    shutil.copytree(new, bare, ignore=shutil.ignore_patterns(".wafersmith"))
    guide, signoff, pipelines = _states(projects.open(path), projects)
    assert (guide, signoff, pipelines) == _states(
        projects.open(descriptor_in(bare, original)), projects)
    assert pipelines == []

    if how == "move":  # returned to its exact old path, the folder lists its runs as before
        new.rename(old)
        open_project(client, original["descriptorPath"])
        assert earlier(client, original["descriptorPath"])["runs"] == []
        assert {run["id"] for run in overview(client, original["descriptorPath"])["runs"]} == {
            sim, build}


def test_each_saved_run_is_counted_or_earlier_and_never_both(tmp_path: Path) -> None:
    client, project = make(tmp_path)
    root = Path(project["root"])
    mine = {run_id("sim"): "simulation", run_id("asic"): "asic_flow",
            run_id("spice"): "analog_simulation"}
    theirs = {run_id("sim"): "simulation", run_id("asic"): "asic_flow",
              run_id("spice"): "analog_simulation"}
    for job_id, kind in mine.items():
        record(root, job_id, kind=kind)
    for job_id, kind in theirs.items():
        record(root, job_id, kind=kind, recorded_in="D:/somebody-elses-machine/project")
    open_project(client, project["descriptorPath"])
    counted = {job["id"] for job in client.get("/api/v1/jobs").json()
               if job["projectRoot"] == project["root"]}
    guide = {job["id"] for job in _jobs(ProjectService().open(project["descriptorPath"]))}
    listed = set(by_run(client, project["descriptorPath"]))
    assert counted == set(mine) and guide == set(mine) and listed == set(theirs)


def test_another_spelling_of_this_folder_is_earlier_and_says_so(tmp_path: Path) -> None:
    client, project = make(tmp_path)
    root = Path(project["root"])
    if os.name == "nt":
        spellings = [project["root"].upper(), project["root"].replace("\\", "/")]
    else:
        spellings = [project["root"] + "/"]
    ids = [run_id("sim") for _ in spellings]
    for job_id, spelling in zip(ids, spellings, strict=True):
        record(root, job_id, kind="simulation", recorded_in=spelling)
    foreign = run_id("sim")
    record(root, foreign, kind="simulation", recorded_in=str(tmp_path / "other"))
    manifest = root / ".wafersmith" / "pipelines" / "pl-0123456789ab" / "pipeline.json"
    manifest.parent.mkdir(parents=True)
    manifest.write_text(json.dumps({
        "schemaVersion": 1, "id": "pl-0123456789ab", "projectRoot": spellings[0],
        "createdAt": "2026-11-20T10:00:00Z", "status": "succeeded"}), encoding="utf-8")
    open_project(client, project["descriptorPath"])
    runs = by_run(client, project["descriptorPath"])
    assert [runs[job_id]["sameFolder"] for job_id in ids] == [True] * len(ids)
    assert runs[foreign]["sameFolder"] is False
    # Unchanged: job readers compare the saved text, pipelines and the lab compare paths.
    assert not set(ids) & {job["id"] for job in client.get("/api/v1/jobs").json()}
    assert [item["id"] for item in manifests(root)] == ["pl-0123456789ab"]
    assert set(ids) <= {item["id"] for item in recorded_jobs(root, "sim", "simulation")}
    assert foreign not in {item["id"] for item in recorded_jobs(root, "sim", "simulation")}


def test_counting_follows_no_folder_links_for_the_runs_that_count_here(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The count is part of every Overview, and most projects hold only their own runs."""
    from nanomuckd import earlier_runs

    client, project = make(tmp_path)
    root = Path(project["root"])
    for _ in range(3):
        record(root, run_id("sim"), kind="simulation")
    theirs = run_id("sim")
    record(root, theirs, recorded_in="D:/old", kind="simulation")
    followed: list[str] = []
    real = earlier_runs.run_folder

    def spy(folder: str, name: str):
        followed.append(name)
        return real(folder, name)

    monkeypatch.setattr(earlier_runs, "run_folder", spy)
    assert earlier_runs.count(ProjectService().open(project["descriptorPath"])) == 1
    assert followed == [theirs]


def test_odd_records_are_not_listed_and_odd_files_are_counted(tmp_path: Path) -> None:
    client, project = make(tmp_path)
    root = Path(project["root"])
    runs = root / ".wafersmith" / "runs"
    away = "D:/old/place"
    skipped = [run_id("sim") for _ in range(9)]
    record(root, skipped[0], recorded_in=away, id="sim-another-name")
    record(root, skipped[1], recorded_in="")
    record(root, skipped[2], recorded_in=away, projectRoot=5)
    record(root, skipped[3], recorded_in=away, status="whatever")
    record(root, skipped[4], recorded_in=away)
    (runs / skipped[4] / "job.json").write_text("{not json", encoding="utf-8")
    record(root, skipped[5], recorded_in=away)
    (runs / skipped[5] / "job.json").write_text("[1, 2]", encoding="utf-8")
    record(root, skipped[6], recorded_in=away)
    with (runs / skipped[6] / "job.json").open("r+b") as handle:
        handle.truncate(65 * 1024 * 1024)  # larger than any real record: not read
    record(root, skipped[7], recorded_in=away)
    (runs / skipped[7] / "job.json").unlink()
    (runs / skipped[7] / "job.json").mkdir()
    record(root, "sim-has.dot", recorded_in=away)
    outside = run_id("sim")
    folder = record(root, outside, recorded_in=away, kind="simulation",
                    files={"keep.log": "ok"})
    data = json.loads((folder / "job.json").read_text(encoding="utf-8"))
    bad = [f".wafersmith/runs/{skipped[0]}/x.log", "rtl/counter.v", "../outside.txt",
           "C:/Windows/win.ini", f".wafersmith/runs/{outside}/../{skipped[0]}/x.log",
           f".wafersmith/runs/{outside}", f".wafersmith/runs/{outside}x/x.log",
           f".wafersmith/runs/{outside}/bell\x07.log"]
    data["artifacts"] += [{"name": "bad", "path": path, "mediaType": "text/plain"}
                          for path in bad]
    # Backslashes are the same path written on Windows.
    data["artifacts"].append({"name": "back", "mediaType": "text/plain",
                              "path": f".wafersmith\\runs\\{outside}\\keep.log"})
    (folder / "job.json").write_text(json.dumps(data), encoding="utf-8")
    running, queued, undated = run_id("asic"), run_id("asic"), run_id("asic")
    record(root, running, recorded_in=away, status="running")
    record(root, queued, recorded_in=away, status="queued", error="ignored")
    record(root, undated, recorded_in=away, createdAt=None)
    listed = by_run(client, project["descriptorPath"])
    assert set(listed) == {outside, running, queued, undated}
    assert [item["path"] for item in listed[outside]["artifacts"]] == [
        f".wafersmith/runs/{outside}/keep.log"] * 2
    assert listed[outside]["filesNotShown"] == len(bad)
    for job_id in (running, queued):
        assert listed[job_id]["recordedStatus"] == "unknown"
        assert listed[job_id]["error"] == UNOWNED_ERROR
        assert listed[job_id]["recordedAccepted"] is False
    assert listed[undated]["createdAt"] is None and "Undated run" in listed[undated]["runName"]
    assert listed[outside]["createdAt"].startswith("2026-11-20")


def test_only_a_recorded_asic_success_with_checks_reads_accepted(tmp_path: Path) -> None:
    client, project = make(tmp_path)
    root = Path(project["root"])
    away = "D:/old/place"
    cases = {
        "accepted": {"buildEvidence": ACCEPTED},
        "failed": {"buildEvidence": ACCEPTED, "status": "failed", "error": "tool crashed"},
        "cancelled": {"buildEvidence": ACCEPTED, "status": "cancelled"},
        "unchecked": {"buildEvidence": {"accepted": True, "policy": "p", "checks": []}},
        "refused": {"buildEvidence": {"accepted": False, "policy": "p", "checks": CHECKS}},
        "simulation": {"buildEvidence": ACCEPTED, "kind": "simulation"},
    }
    ids = {name: run_id("asic") for name in cases}
    for name, extra in cases.items():
        record(root, ids[name], recorded_in=away, **extra)
    runs = by_run(client, project["descriptorPath"])
    assert {name: runs[ids[name]]["recordedAccepted"] for name in cases} == {
        name: name == "accepted" for name in cases}
    assert runs[ids["failed"]]["recordedStatus"] == "failed"
    assert runs[ids["failed"]]["error"] == "tool crashed"
    assert runs[ids["cancelled"]]["recordedStatus"] == "cancelled"


def test_the_list_is_capped_newest_first_and_says_how_many_it_leaves_out(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from nanomuckd import earlier_runs

    client, project = make(tmp_path)
    root = Path(project["root"])
    ids = [run_id("sim") for _ in range(5)]
    for age, job_id in enumerate(ids):  # the first is the newest file
        folder = record(root, job_id, recorded_in="D:/old", kind="simulation")
        stamp = 1_700_000_000 - age * 60
        os.utime(folder / "job.json", (stamp, stamp))
    monkeypatch.setattr(earlier_runs, "MAX_RUNS", 3)
    listing = earlier(client, project["descriptorPath"])
    assert [item["runId"] for item in listing["runs"]] == ids[:3]
    assert listing["notShown"] == 2
    assert overview(client, project["descriptorPath"])["earlierRuns"] == 5


# --- safety ----------------------------------------------------------------------------------


def _copied_run(tmp_path: Path, files: dict[str, str] | None = None
                ) -> tuple[TestClient, dict, Path, str, str, str]:
    """A project whose one saved run came from a copy: (client, original, copy folder, copy's
    descriptor, run id, view id)."""
    (tmp_path / "a").mkdir()
    client, original = make(tmp_path / "a")
    job_id = run_id("sim")
    record(Path(original["root"]), job_id, kind="simulation",
           files=files or {"waves.vcd": VCD, "run.log": "one\ntwo\nthree\n"})
    copy = tmp_path / "b" / "RV"
    path = copy_of(original, copy)
    open_project(client, path)
    return client, original, copy, path, job_id, by_run(client, path)[job_id]["id"]


def test_listing_and_viewing_write_nothing_in_either_folder(tmp_path: Path) -> None:
    (tmp_path / "a").mkdir()
    client, original = make(tmp_path / "a")
    job_id = run_id("sim")
    record(Path(original["root"]), job_id, kind="simulation", files={"waves.vcd": VCD})
    copy = tmp_path / "b" / "RV"
    path = copy_of(original, copy)
    before = snapshot(Path(original["root"]), copy)
    open_project(client, path)
    view = by_run(client, path)[job_id]["id"]
    file = f".wafersmith/runs/{job_id}/waves.vcd"
    assert fetch(client, view, file).text.startswith("$timescale")
    assert fetch(client, view, file, view="true").content == (
        copy / file).read_bytes()  # served as saved: no rewritten copy of the waveform
    assert fetch(client, view, file, tail=4).text == "1!\n"  # without the partial line
    assert client.head(f"/api/v1/jobs/{view}/artifacts/{file}").status_code == 200
    overview(client, path)
    assert snapshot(Path(original["root"]), copy) == before


def test_files_come_from_the_opened_folder_never_from_the_recorded_one(tmp_path: Path) -> None:
    client, original, _, _, job_id, view = _copied_run(tmp_path)
    file = f".wafersmith/runs/{job_id}/run.log"
    (Path(original["root"]) / file).write_text("the original changed", encoding="utf-8")
    assert fetch(client, view, file).text == "one\ntwo\nthree\n"
    Path(original["root"]).rename(tmp_path / "a" / "renamed-away")
    assert fetch(client, view, file).text == "one\ntwo\nthree\n"


def test_a_run_folder_that_is_a_link_is_not_listed(tmp_path: Path) -> None:
    client, project = make(tmp_path)
    root = Path(project["root"])
    runs = root / ".wafersmith" / "runs"
    runs.mkdir(parents=True, exist_ok=True)
    for place in (root / "hidden", tmp_path / "outside"):
        job_id = run_id("sim")
        record(place, job_id, recorded_in="D:/old", kind="simulation", files={"a.log": "a"})
        directory_link(runs / job_id, place / ".wafersmith" / "runs" / job_id)
    real = run_id("sim")
    record(root, real, recorded_in="D:/old", kind="simulation")
    assert set(by_run(client, project["descriptorPath"])) == {real}


def test_a_link_inside_a_run_folder_cannot_be_read_through(tmp_path: Path) -> None:
    client, project = make(tmp_path)
    root = Path(project["root"])
    job_id = run_id("sim")
    folder = record(root, job_id, recorded_in="D:/old", kind="simulation",
                    files={"a.log": "a"})
    directory_link(folder / "link", root)
    data = json.loads((folder / "job.json").read_text(encoding="utf-8"))
    sbproj = Path(project["descriptorPath"]).name
    inside = f".wafersmith/runs/{job_id}/link/{sbproj}"
    data["artifacts"].append({"name": sbproj, "path": inside, "mediaType": "text/plain"})
    (folder / "job.json").write_text(json.dumps(data), encoding="utf-8")
    view = by_run(client, project["descriptorPath"])[job_id]["id"]
    assert fetch(client, view, f".wafersmith/runs/{job_id}/a.log").text == "a"
    assert fetch(client, view, inside).status_code == 404


@pytest.mark.parametrize("linked", [".wafersmith", ".wafersmith/runs"])
def test_history_that_a_link_keeps_inside_the_project_is_listed(tmp_path: Path,
                                                                linked: str) -> None:
    client, project = make(tmp_path)
    root = Path(project["root"])
    job_id = run_id("sim")
    record(root, job_id, recorded_in="D:/old", kind="simulation", files={"a.log": "a"})
    (root / linked).rename(root / "history")
    directory_link(root / linked, root / "history")
    assert overview(client, project["descriptorPath"])["earlierRuns"] == 1
    view = by_run(client, project["descriptorPath"])[job_id]["id"]
    assert fetch(client, view, f".wafersmith/runs/{job_id}/a.log").text == "a"


@pytest.mark.parametrize("linked", [".wafersmith", ".wafersmith/runs"])
def test_history_that_a_link_leads_out_of_the_project_is_not_listed(tmp_path: Path,
                                                                    linked: str) -> None:
    client, project = make(tmp_path)
    root = Path(project["root"])
    record(root, run_id("sim"), recorded_in="D:/old", kind="simulation")
    (root / linked).rename(tmp_path / "outside")
    directory_link(root / linked, tmp_path / "outside")
    assert overview(client, project["descriptorPath"])["earlierRuns"] == 0
    assert by_run(client, project["descriptorPath"]) == {}


def test_only_listed_files_of_listed_runs_are_served(tmp_path: Path) -> None:
    from nanomuckd import earlier_runs

    client, _, copy, path, job_id, view = _copied_run(tmp_path)
    prefix = f".wafersmith/runs/{job_id}"
    (copy / prefix / "unlisted.log").write_text("x", encoding="utf-8")
    assert fetch(client, view, f"{prefix}/unlisted.log").status_code == 404
    assert fetch(client, view, f"{prefix}/job.json").status_code == 404
    own = Path(path).name
    assert (copy / own).is_file()  # it is there, and still not served
    for relative in (f"{prefix}/%2E%2E/%2E%2E/%2E%2E/{own}", own,
                     "%2E%2E/%2E%2E/secret"):
        assert client.get(f"/api/v1/jobs/{view}/artifacts/{relative}").status_code == 404
    for relative in (f"{prefix}/../run.log", f"{prefix}\\..\\run.log", "", "/etc/passwd"):
        assert earlier_runs.artifact(view, relative) is None
    for bad in (view[:-len(job_id)] + "..", view[:-len(job_id)] + "../x",
                "earlier-ffffffffffff-" + job_id, "earlier-" + job_id, view + "x"):
        assert earlier_runs.artifact(bad, f"{prefix}/run.log") is None
    assert client.get(f"/api/v1/jobs/earlier-ffffffffffff-{job_id}/artifacts/{prefix}/run.log"
                      ).status_code == 404
    # A record that now names this folder is no longer an earlier run.
    saved = copy / prefix / "job.json"
    data = json.loads(saved.read_text(encoding="utf-8"))
    data["projectRoot"] = str(copy)
    saved.write_text(json.dumps(data), encoding="utf-8")
    assert fetch(client, view, f"{prefix}/run.log").status_code == 404
    # After a restart of the service nothing is served until the list was asked for again.
    earlier_runs._folders.clear()  # noqa: SLF001
    assert fetch(client, view, f"{prefix}/run.log").status_code == 404
    assert path


def test_forged_keys_of_a_record_have_no_effect(tmp_path: Path) -> None:
    client, project = make(tmp_path)
    root = Path(project["root"])
    job_id = run_id("asic")
    record(root, job_id, recorded_in="D:/old", status="failed", recordedAccepted=True,
           recordedStatus="succeeded", recordedIn="D:/forged", runId="forged", sameFolder=True,
           filesNotShown=99, extra="x", logs=["secret"], commands=[["run"]],
           stages=[{"id": "a", "label": "a", "status": "success"}], progress=1)
    item = by_run(client, project["descriptorPath"])[job_id]
    assert set(item) == {
        "id", "runId", "projectRoot", "recordedIn", "sameFolder", "kind", "runName",
        "projectName", "createdAt", "startedAt", "completedAt", "recordedStatus",
        "recordedAccepted", "error", "benchId", "artifacts", "filesNotShown"}
    assert item["recordedAccepted"] is False and item["recordedStatus"] == "failed"
    assert item["recordedIn"] == "D:/old" and item["sameFolder"] is False
    assert item["filesNotShown"] == 0


def test_control_characters_and_oversized_text_are_cleaned(tmp_path: Path) -> None:
    client, project = make(tmp_path)
    root = Path(project["root"])
    job_id = run_id("sim")
    files = [{"name": "n\u202e\x00" + "x" * 500, "mediaType": "t\x1b" + "y" * 500,
              "path": f".wafersmith/runs/{job_id}/f{index}"} for index in range(2100)]
    files.append({"name": "long", "mediaType": "text/plain",
                  "path": f".wafersmith/runs/{job_id}/" + "p" * 1100})
    record(root, job_id, kind="simulation", status="failed",
           recorded_in="D:/old\u2066\n" + "z" * 3000, runName="r\u200f\x07" + "a" * 500,
           projectName="p\u2029" + "b" * 500, error="line one\nline two\x1b[31m" + "e" * 5000,
           benchId="tb\u202d" + "c" * 500, artifacts=files)
    item = by_run(client, project["descriptorPath"])[job_id]
    texts = [item["recordedIn"], item["runName"], item["projectName"], item["error"],
             item["benchId"], item["artifacts"][0]["name"], item["artifacts"][0]["mediaType"]]
    assert not [char for text in texts for char in text
                if unicodedata.category(char) in {"Cc", "Cf", "Cs", "Zl", "Zp"}]
    assert len(item["recordedIn"]) <= 1024 and len(item["error"]) <= 2000
    assert len(item["runName"]) <= 200 + len("Earlier run · ")
    assert len(item["projectName"]) <= 200 and len(item["benchId"]) <= 240
    assert len(item["artifacts"][0]["name"]) <= 200
    assert item["error"].startswith("line one line two")
    assert len(item["artifacts"]) == 2000 and item["filesNotShown"] == 101


def test_earlier_files_are_never_served_as_active_content(tmp_path: Path) -> None:
    client, _, _, _, job_id, view = _copied_run(tmp_path, {
        "page.html": "<script>alert(1)</script>", "plot.svg": "<svg onload='x'/>",
        "waves.vcd": VCD, "plot.png": "png", "layout.gds": "gds", "run.log": "log"})
    prefix = f".wafersmith/runs/{job_id}"
    expected = {"page.html": "application/octet-stream", "plot.svg": "application/octet-stream",
                "waves.vcd": "application/vnd.vcd", "plot.png": "image/png",
                "layout.gds": "application/octet-stream", "run.log": "text/plain"}
    for name, media in expected.items():
        for response in (fetch(client, view, f"{prefix}/{name}"),
                         fetch(client, view, f"{prefix}/{name}", tail=100),
                         client.head(f"/api/v1/jobs/{view}/artifacts/{prefix}/{name}")):
            assert response.status_code == 200, name
            served = response.headers["content-type"].split(";")[0]
            assert served in {media, "text/plain"}, (name, served)
            assert response.headers["x-content-type-options"] == "nosniff"
            assert response.headers["content-security-policy"].startswith("sandbox")
        assert fetch(client, view, f"{prefix}/{name}").headers["content-type"].startswith(media)


def test_a_view_id_is_not_a_job(tmp_path: Path) -> None:
    client, _, _, path, _, view = _copied_run(tmp_path)
    assert client.get(f"/api/v1/jobs/{view}").status_code == 404
    assert client.post(f"/api/v1/jobs/{view}/recheck", json={"descriptorPath": path}
                       ).status_code == 404
    assert client.post(f"/api/v1/jobs/{view}/cancel").status_code == 404
    assert client.get(f"/api/v1/jobs/{view}/steps").status_code == 404


def test_no_write_route_accepts_a_run_that_came_with_the_folder(tmp_path: Path) -> None:
    """Re-check, cancel, debug alias, waiver and external outcome: refused for a copy, and the two
    routes that read the saved records accept the same run in the folder it was made in."""
    (tmp_path / "a").mkdir()
    client, original = make(tmp_path / "a")
    job_id = run_id("asic")
    review = {"id": "lint", "label": "Lint warnings", "status": "review", "detail": "read them"}
    record(Path(original["root"]), job_id,
           buildEvidence={"accepted": True, "policy": "p", "checks": [review]})
    copy = tmp_path / "b" / "RV"
    path = copy_of(original, copy)
    open_project(client, path)
    view = by_run(client, path)[job_id]["id"]
    before = snapshot(Path(original["root"]), copy)

    def waiver(descriptor: str, job: str):
        return client.post("/api/v1/projects/waivers", json={
            "descriptorPath": descriptor, "jobId": job, "check": "lint",
            "reason": "reviewed and accepted here", "author": "a reviewer"})

    def outcome(descriptor: str, job: str):
        return client.post("/api/v1/pipelines/external-outcome", json={
            "descriptorPath": descriptor, "jobId": job, "status": "submitted",
            "reference": "r", "notes": ""})

    for job in (job_id, view):
        assert client.post(f"/api/v1/jobs/{job}/recheck",
                           json={"descriptorPath": path}).status_code == 404
        assert client.post(f"/api/v1/jobs/{job}/cancel").status_code == 404
        assert client.post(f"/api/v1/jobs/{job}/debug-alias").status_code == 404
        assert client.post(f"/api/v1/pipelines/{job}/cancel").status_code == 404
        assert waiver(path, job).status_code == 404
        refused = outcome(path, job)
        assert refused.status_code == 400, refused.text
        assert "Only a finished ASIC build" in refused.json()["detail"]
    assert snapshot(Path(original["root"]), copy) == before

    open_project(client, original["descriptorPath"])
    assert waiver(original["descriptorPath"], job_id).status_code == 200
    assert outcome(original["descriptorPath"], job_id).status_code == 200


def test_a_planted_record_cannot_claim_a_view_id(tmp_path: Path) -> None:
    client, project = make(tmp_path)
    root = Path(project["root"])
    claimed = "earlier-0123456789ab-" + run_id("sim")
    record(root, claimed, kind="microfabrication", files={"a.log": "planted"})
    open_project(client, project["descriptorPath"])
    assert client.get(f"/api/v1/jobs/{claimed}").status_code == 404
    assert fetch(client, claimed, f".wafersmith/runs/{claimed}/a.log").status_code == 404


def test_recheck_never_writes_the_folder_a_job_came_from(tmp_path: Path) -> None:
    """The reviewed defect: a re-check asked with the copy's descriptor, for a job held from the
    original, rewrote the original's record and evidence using the copy's settings."""
    (tmp_path / "a").mkdir()
    client, original = make(tmp_path / "a")
    job_id = run_id("asic")
    folder = record(Path(original["root"]), job_id, buildEvidence=ACCEPTED)
    run = folder / "design" / "runs" / job_id
    run.mkdir(parents=True)
    (run / "wafersmith-build-evidence.json").write_text(json.dumps(ACCEPTED), encoding="utf-8")
    open_project(client, original["descriptorPath"])
    copy = tmp_path / "b" / "RV"
    path = copy_of(original, copy)
    open_project(client, path)
    before = snapshot(Path(original["root"]), copy)
    response = client.post(f"/api/v1/jobs/{job_id}/recheck", json={"descriptorPath": path})
    assert response.status_code == 404, response.text
    assert snapshot(Path(original["root"]), copy) == before
    held = client.get(f"/api/v1/jobs/{job_id}").json()
    assert held["status"] == "succeeded" and held["logs"] == []


@pytest.mark.parametrize("order", [("a", "b"), ("b", "a")])
def test_a_second_folder_with_the_same_run_id_shows_its_own_run(
        tmp_path: Path, order: tuple[str, str]) -> None:
    """The reviewed defect: after opening one folder, another with a run of the same id listed no
    runs for the rest of the service session."""
    client = TestClient(service.app)
    job_id = run_id("sim")
    projects = {}
    for name in ("a", "b"):
        (tmp_path / name).mkdir()
        _, projects[name] = make(tmp_path / name)
        record(Path(projects[name]["root"]), job_id, kind="simulation", files={"run.log": name})
    for name in (*order, order[0]):
        open_project(client, projects[name]["descriptorPath"])
        mine = [job for job in client.get("/api/v1/jobs").json()
                if job["projectRoot"] == projects[name]["root"] and job["id"] == job_id]
        assert len(mine) == 1, name
        assert client.get(f"/api/v1/jobs/{job_id}").json()["projectRoot"] == projects[name]["root"]
        assert fetch(client, job_id, f".wafersmith/runs/{job_id}/run.log").text == name


def test_a_live_or_unfinished_job_is_never_replaced(tmp_path: Path) -> None:
    projects = ProjectService()
    job_id = run_id("asic")
    folders = []
    for name in ("a", "b"):
        (tmp_path / name).mkdir()
        project = projects.create(str(tmp_path / name), "RV", "counter")
        record(Path(project.root), job_id)
        folders.append(project)
    first, second = folders
    manager = FlowJobManager(None, EventHub(), projects, [])
    manager.load_history(first)
    for status in ("running", "queued"):
        manager._jobs[job_id].status = status  # noqa: SLF001
        manager.load_history(second)
        assert manager.get(job_id).projectRoot == first.root
    manager._jobs[job_id].status = "succeeded"  # noqa: SLF001
    manager._tasks[job_id] = SimpleNamespace(done=lambda: False)  # still saving its record
    manager.load_history(second)
    assert manager.get(job_id).projectRoot == first.root
    manager._tasks[job_id] = SimpleNamespace(done=lambda: True)  # noqa: SLF001
    manager.load_history(second)
    assert manager.get(job_id).projectRoot == second.root
    assert job_id not in manager._tasks  # noqa: SLF001


# --- the latest netlist ----------------------------------------------------------------------


def netlist_run(root: Path, saved: int, step: str = "final/nl", **extra) -> str:
    """An ASIC run folder holding one netlist with the file time ``saved``: its project path."""
    job_id = run_id("asic")
    name = f"design/runs/{job_id}/{step}/counter.nl.v"
    folder = record(root, job_id, files={name: "module counter; endmodule\n"}, **extra)
    os.utime(folder / name, (saved, saved))
    return (folder / name).relative_to(root).as_posix()


def latest_netlist(client: TestClient, project: dict) -> str | None:
    response = client.get("/api/v1/projects/latest-synthesis", params={"root": project["root"]})
    assert response.status_code == 200, response.text
    return (response.json() or {}).get("path")


def probed_netlists(client: TestClient, project: dict) -> set[str]:
    response = client.get("/api/v1/projects/cross-probe", params={
        "descriptorPath": project["descriptorPath"], "signal": "counter"})
    assert response.status_code == 200, response.text
    return {item["path"] for item in response.json()["references"]
            if item["path"].endswith(".nl.v")}


@pytest.mark.parametrize("step", ["final/nl", "06-yosys-synthesis"])
def test_the_latest_netlist_is_never_one_that_came_with_the_folder(tmp_path: Path,
                                                                   step: str) -> None:
    """"Latest gate schematic" and cross-probe took the newest netlist by file time from any
    run folder, and showed an earlier run's file as the project's own."""
    client, project = make(tmp_path)
    root = Path(project["root"])
    netlist_run(root, 2_000_000_000, step, recorded_in="D:/somebody-elses-machine/project")
    assert latest_netlist(client, project) is None
    assert probed_netlists(client, project) == set()
    mine = netlist_run(root, 1_000_000_000, step)  # older by file time than the carried one
    assert latest_netlist(client, project) == mine
    assert probed_netlists(client, project) == {mine}


@pytest.mark.parametrize("spelling", ["another-case", "trailing-separator", "extended-prefix"])
def test_the_latest_netlist_takes_a_run_that_only_spells_this_folder_differently(
        tmp_path: Path, spelling: str) -> None:
    if os.name != "nt" and spelling != "trailing-separator":
        pytest.skip("on Windows only is this another spelling of the same folder")
    client, project = make(tmp_path)
    root = Path(project["root"])
    spelled = {"another-case": project["root"].swapcase(),
               "trailing-separator": project["root"] + os.sep,
               "extended-prefix": "\\\\?\\" + project["root"]}
    mine = netlist_run(root, 1_000_000_000, recorded_in=spelled[spelling])
    assert latest_netlist(client, project) == mine
    assert probed_netlists(client, project) == {mine}
    # The job lists compare the saved text, so Results still lists the run, and says why.
    [listed] = by_run(client, project["descriptorPath"]).values()
    assert listed["sameFolder"] is True


@pytest.mark.skipif(os.name != "nt", reason="the extended path prefix is a Windows form")
def test_the_extended_share_prefix_is_a_spelling_too(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(os.path, "samefile",
                        lambda *_: pytest.fail("a saved path was looked up"))
    plain, extended = "\\\\server\\share\\p", "\\\\?\\UNC\\server\\share\\p"
    assert same_folder(extended + "\\", plain) and same_folder(plain, extended)
    assert not same_folder("\\\\another\\share\\p", plain)
    assert not same_folder("\\\\?\\UNC\\another\\share\\p", plain)


def test_a_copy_has_no_latest_netlist_and_the_original_keeps_its_own(tmp_path: Path) -> None:
    (tmp_path / "a").mkdir()
    client, original = make(tmp_path / "a")
    mine = netlist_run(Path(original["root"]), 1_000_000_000)
    copied = open_project(client, copy_of(original, tmp_path / "b" / "RV"))
    assert latest_netlist(client, copied) is None
    assert latest_netlist(client, original) == mine


def test_a_netlist_beside_a_record_that_cannot_be_read_is_not_the_latest(
        tmp_path: Path) -> None:
    """A copy that stopped half way can leave a run folder with a cut-off record."""
    client, project = make(tmp_path)
    root = Path(project["root"])
    netlist = netlist_run(root, 1_000_000_000)
    saved = (root / netlist).parents[5] / "job.json"
    saved.write_text('{"id": ', encoding="utf-8")
    assert latest_netlist(client, project) is None
    saved.unlink()  # a folder without a record is searched, as before
    assert latest_netlist(client, project) == netlist


# --- records that make a reader fail ---------------------------------------------------------


@pytest.mark.parametrize("created", ["0001-01-01T00:00:00+14:00", "9999-12-31T23:59:59-14:00"])
def test_a_date_with_no_utc_form_breaks_neither_the_list_nor_the_project(tmp_path: Path,
                                                                         created: str) -> None:
    """Naming a run without a saved name raised OverflowError for such a date: opening the
    project, the Overview and the earlier runs all answered 500."""
    client, project = make(tmp_path)
    root = Path(project["root"])
    odd, good, mine = run_id("sim"), run_id("sim"), run_id("sim")
    record(root, odd, recorded_in="D:/old", kind="simulation", createdAt=created)
    record(root, good, recorded_in="D:/old", kind="simulation")
    record(root, mine, kind="simulation", createdAt=created)
    open_project(client, project["descriptorPath"])
    assert overview(client, project["descriptorPath"])["earlierRuns"] == 2
    listed = by_run(client, project["descriptorPath"])
    assert set(listed) == {odd, good}
    assert listed[odd]["runName"].endswith("Undated run")
    counted = {job["id"]: job["runName"] for job in client.get("/api/v1/jobs").json()
               if job["projectRoot"] == project["root"]}
    assert set(counted) == {mine} and counted[mine].endswith("Undated run")


def test_a_record_that_makes_the_reader_raise_hides_only_itself(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from nanomuckd import earlier_runs

    client, project = make(tmp_path)
    root = Path(project["root"])
    odd, good = run_id("sim"), run_id("sim")
    for job_id in (odd, good):
        record(root, job_id, recorded_in="D:/old", kind="simulation")
    validate = earlier_runs.Job.model_validate

    def refuse(data: dict):
        if data["id"] == odd:
            raise ArithmeticError("an error nobody listed")
        return validate(data)

    monkeypatch.setattr(earlier_runs, "Job", SimpleNamespace(model_validate=refuse))
    assert overview(client, project["descriptorPath"])["earlierRuns"] == 1
    assert set(by_run(client, project["descriptorPath"])) == {good}
