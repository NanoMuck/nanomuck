"""The HTTP routes of the pipeline record and the GDS viewer, through the real daemon app: what
they accept, what they refuse and how much work and output they allow (the security review of
milestone 1). No EDA tools run, and the runtime is never asked anything."""

from __future__ import annotations

import json
from pathlib import Path

import klayout.db as db
import pytest
from fastapi.testclient import TestClient
from nanomuckd import app as daemon
from nanomuckd import gds_view
from nanomuckd.targets import tinytapeout, tt_export
from pipeline_fixtures import PASSING, evidence, new_project, write_job, write_run

BUILD = "asic-aaaaaaaaaaaa"


@pytest.fixture
def client(monkeypatch) -> TestClient:
    # The PDK's layer file lives in the runtime: not asked here.
    async def no_palette(project, path=None):
        return None

    monkeypatch.setattr(daemon, "_pdk_palette", no_palette)
    monkeypatch.setattr(daemon, "live_job_ids", lambda: set())
    return TestClient(daemon.app, base_url="http://127.0.0.1:8765")


def write_layout(path: Path, instances: int = 3) -> Path:
    layout = db.Layout()
    layout.dbu = 0.001
    top, leaf = layout.create_cell("TOP"), layout.create_cell("LEAF")
    layer = layout.layer(68, 20)
    leaf.shapes(layer).insert(db.Box(0, 0, 4000, 1000))
    for index in range(instances):
        top.insert(db.CellInstArray(leaf.cell_index(), db.Trans(index * 20_000, 0)))
    path.parent.mkdir(parents=True, exist_ok=True)
    layout.write(str(path))
    return path


def window(client: TestClient, project, path: str, **query):
    params = {"descriptorPath": project.descriptorPath, "path": path,
              "x0": 0, "y0": 0, "x1": 100, "y1": 10, **query}
    return client.get("/api/v1/gds/window", params=params)


# --- /api/v1/gds/window and /gds/info ---------------------------------------------------------


def test_the_window_route_returns_the_shapes_and_asks_for_outlines_only_on_request(
        tmp_path: Path, client) -> None:
    projects, project = new_project(tmp_path)
    write_layout(Path(project.root) / "layout" / "a.gds")
    plain = window(client, project, "layout/a.gds")
    assert plain.status_code == 200, plain.text
    body = plain.json()
    assert body["shapes"] == 3 and body["truncated"] is False and body["limit"] is None
    assert body["instances"] == [] and body["instancesTruncated"] is False
    outlined = window(client, project, "layout/a.gds", cells="1").json()
    assert [item["cell"] for item in outlined["instances"]] == ["LEAF"] * 3
    assert outlined["instancesTruncated"] is False
    capped = window(client, project, "layout/a.gds", maxShapes=2).json()
    assert capped["truncated"] is True and capped["limit"] == "shapes" and capped["shapes"] == 2


def test_the_window_route_stops_a_scan_that_has_too_much_to_look_at(
        tmp_path: Path, client, monkeypatch) -> None:
    projects, project = new_project(tmp_path)
    write_layout(Path(project.root) / "layout" / "a.gds")
    monkeypatch.setattr(gds_view, "MAX_VISITED", 1)
    monkeypatch.setattr(gds_view, "CHECK_EVERY", 1)
    cut = window(client, project, "layout/a.gds").json()
    assert cut["truncated"] is True and cut["limit"] == "work"


def test_the_window_route_tells_no_layers_from_every_layer(tmp_path: Path, client) -> None:
    projects, project = new_project(tmp_path)
    write_layout(Path(project.root) / "layout" / "a.gds")
    every = window(client, project, "layout/a.gds", cells=True).json()
    none = window(client, project, "layout/a.gds", cells=True, layers="").json()
    assert every["layers"] and none["layers"] == []
    assert none["instances"] == every["instances"]


@pytest.mark.parametrize("path", [
    "../outside.gds", "layout/../../outside.gds", "..\\outside.gds", "/etc/passwd.gds",
    "C:/Windows/system32/x.gds", "C:outside.gds", "//server/share/x.gds",
    "\\\\server\\share\\x.gds", "layout/notes.txt", "layout/missing.gds", "layout", "", ".",
])
def test_the_gds_routes_read_only_layout_files_inside_the_project(
        tmp_path: Path, client, path: str) -> None:
    """A real, readable layout sits next to the project: were the path not confined, the answer
    would be a 200 with its shapes."""
    projects, project = new_project(tmp_path)
    outside = write_layout(tmp_path / "outside.gds")
    write_layout(Path(project.root) / "layout" / "a.gds")
    (Path(project.root) / "layout" / "notes.txt").write_text("not a layout", encoding="utf-8")
    before = outside.read_bytes()
    for url, extra in (("/api/v1/gds/window", {"x0": 0, "y0": 0, "x1": 1, "y1": 1}),
                       ("/api/v1/gds/info", {})):
        answer = client.get(url, params={"descriptorPath": project.descriptorPath, "path": path,
                                         **extra})
        assert answer.status_code in {400, 422}, (url, path, answer.text)
        assert "TOP" not in answer.text  # nothing of the layout next to the project came back
    assert outside.read_bytes() == before


@pytest.mark.parametrize("query", [
    {"layers": "68/20; drop"}, {"layers": "a" * 10}, {"layers": "1/" * 3000},
    {"maxShapes": 0}, {"maxShapes": 250_001}, {"minSize": -1}, {"top": "t" * 201},
    {"x0": "not-a-number"},
])
def test_the_window_route_refuses_malformed_parameters_before_any_work(
        tmp_path: Path, client, query: dict) -> None:
    projects, project = new_project(tmp_path)
    write_layout(Path(project.root) / "layout" / "a.gds")
    assert window(client, project, "layout/a.gds", **query).status_code == 422


@pytest.mark.parametrize("query", [{"x1": "nan"}, {"x0": "inf"}, {"x1": 0}, {"minSize": "nan"}])
def test_the_window_route_refuses_a_window_that_is_not_a_finite_rectangle(
        tmp_path: Path, client, query: dict) -> None:
    projects, project = new_project(tmp_path)
    write_layout(Path(project.root) / "layout" / "a.gds")
    answer = window(client, project, "layout/a.gds", **query)
    assert answer.status_code in {422}, answer.text


def test_a_layout_that_is_not_readable_is_a_clear_422_not_a_crash(tmp_path: Path, client) -> None:
    projects, project = new_project(tmp_path)
    broken = Path(project.root) / "layout" / "broken.gds"
    broken.parent.mkdir(parents=True)
    broken.write_bytes(b"this is not a gds stream at all" * 20)
    for url, extra in (("/api/v1/gds/window", {"x0": 0, "y0": 0, "x1": 1, "y1": 1}),
                       ("/api/v1/gds/info", {})):
        answer = client.get(url, params={"descriptorPath": project.descriptorPath,
                                         "path": "layout/broken.gds", **extra})
        assert answer.status_code == 422 and "not a readable GDSII" in answer.json()["detail"]


def test_a_layout_larger_than_the_viewer_reads_is_refused_with_the_way_out(
        tmp_path: Path, client, monkeypatch) -> None:
    projects, project = new_project(tmp_path)
    write_layout(Path(project.root) / "layout" / "a.gds")
    monkeypatch.setattr(gds_view, "MAX_FILE_BYTES", 100)
    answer = window(client, project, "layout/a.gds")
    assert answer.status_code == 422 and "Open it in native KLayout" in answer.json()["detail"]


def test_the_gds_info_route_lists_the_layers_and_the_cells(tmp_path: Path, client) -> None:
    projects, project = new_project(tmp_path)
    write_layout(Path(project.root) / "layout" / "a.gds")
    answer = client.get("/api/v1/gds/info", params={"descriptorPath": project.descriptorPath,
                                                    "path": "layout/a.gds"})
    assert answer.status_code == 200, answer.text
    info = answer.json()
    assert info["top"] == "TOP" and info["layers"][0]["key"] == "68/20"
    assert info["layers"][0]["shapes"] == 3 and info["palette"] == "generated"


# --- the pipeline routes ----------------------------------------------------------------------


def test_the_pipeline_start_route_refuses_what_could_become_a_command_line(
        tmp_path: Path, client) -> None:
    projects, project = new_project(tmp_path)
    for step in ("Yosys.Synthesis; rm -rf /", "$(whoami)", "a b", "x" * 81, "../../x", ""):
        answer = client.post("/api/v1/pipelines", json={"descriptorPath": project.descriptorPath,
                                                         "toStep": step})
        assert answer.status_code == 422, (step, answer.text)
    assert not (Path(project.root) / ".wafersmith" / "pipelines").exists()


def test_the_external_outcome_route_bounds_what_it_stores_and_names_a_finished_build(
        tmp_path: Path, client) -> None:
    projects, project = new_project(tmp_path)
    write_job(projects, project, BUILD, evidence=evidence(PASSING))
    write_run(project, BUILD)
    body = {"descriptorPath": project.descriptorPath, "jobId": BUILD, "status": "submitted",
            "reference": "SHUTTLE-1", "notes": "n"}
    refused = [{"notes": "n" * 2001}, {"reference": "r" * 301}, {"status": "approved"},
               {"jobId": "x" * 65}]
    for change in refused:
        assert client.post("/api/v1/pipelines/external-outcome",
                           json={**body, **change}).status_code == 422, change
    for bad in ("../x", "asic aaaa", "a/b", "asic-aaaaaaaaaaaa\\..\\x"):
        answer = client.post("/api/v1/pipelines/external-outcome", json={**body, "jobId": bad})
        assert answer.status_code == 400 and "Invalid build id" in answer.json()["detail"], bad
    unknown = client.post("/api/v1/pipelines/external-outcome",
                          json={**body, "jobId": "asic-bbbbbbbbbbbb"})
    assert unknown.status_code == 400 and "finished ASIC build" in unknown.json()["detail"]
    assert not (Path(project.root) / ".wafersmith" / "acceptance").exists()
    saved = client.post("/api/v1/pipelines/external-outcome", json=body)
    assert saved.status_code == 200, saved.text
    assert saved.json()["verifiedByNanoMuck"] is False and saved.json()["status"] == "submitted"
    files = list((Path(project.root) / ".wafersmith" / "acceptance").iterdir())
    assert [item.name for item in files] == [f"{BUILD}.json"]
    assert json.loads(files[0].read_text(encoding="utf-8"))["reference"] == "SHUTTLE-1"


def test_an_outcome_cannot_be_recorded_for_a_build_that_did_not_finish(
        tmp_path: Path, client) -> None:
    projects, project = new_project(tmp_path)
    write_job(projects, project, "asic-cccccccccccc", status="cancelled", error="Cancelled by user")
    write_job(projects, project, "asic-dddddddddddd", minutes=3, status="running")
    for job_id in ("asic-cccccccccccc", "asic-dddddddddddd"):
        answer = client.post("/api/v1/pipelines/external-outcome", json={
            "descriptorPath": project.descriptorPath, "jobId": job_id, "status": "accepted"})
        assert answer.status_code == 400 and "finished ASIC build" in answer.json()["detail"]
    assert not (Path(project.root) / ".wafersmith" / "acceptance").exists()


def test_the_list_and_record_routes_report_a_build_the_daemon_lost_as_interrupted(
        tmp_path: Path, client) -> None:
    projects, project = new_project(tmp_path)
    write_job(projects, project, BUILD, status="running", stage="cts")
    listed = client.get("/api/v1/pipelines", params={"descriptorPath": project.descriptorPath})
    assert listed.status_code == 200
    assert [(item["id"], item["status"]) for item in listed.json()["runs"]] == [
        (BUILD, "interrupted")]
    record = client.get("/api/v1/pipelines/latest",
                        params={"descriptorPath": project.descriptorPath}).json()
    assert record["buildStatus"] == "interrupted" and record["status"] == "failed"
    assert record["outcomes"][0]["state"] == "failed"
    assert "outcome is unknown" in record["outcomes"][0]["detail"]


def test_an_unknown_run_is_a_404_and_a_foreign_path_is_a_400(tmp_path: Path, client) -> None:
    projects, project = new_project(tmp_path)
    for run_id in ("pl-0123456789ab", "asic-ffffffffffff", "x"):
        answer = client.get(f"/api/v1/pipelines/{run_id}",
                            params={"descriptorPath": project.descriptorPath})
        assert answer.status_code == 404, (run_id, answer.text)
    assert client.post("/api/v1/pipelines/pl-0123456789ab/cancel").status_code == 404
    missing = client.get("/api/v1/pipelines/latest",
                         params={"descriptorPath": str(tmp_path / "nowhere.sbproj")})
    assert missing.status_code == 400


# --- records that were damaged or edited by hand -------------------------------------------------


@pytest.mark.parametrize("wrong", [
    {"runOptions": 5}, {"runOptions": {"skipSteps": [5]}}, {"toolVersions": ["a"]},
    {"toolVersions": None, "createdAt": None, "status": 7}, {"buildEvidence": {"checks": ["x"]}},
    {"stages": [5]}, {"stages": [{"id": []}]}, {"inputFingerprint": 5},
    {"artifacts": [{"name": "a"}]}, {"error": ["x"]},
], ids=str)
def test_a_damaged_record_is_left_out_of_every_list_of_runs_and_stays_on_disk(
        wrong: dict, tmp_path: Path, client) -> None:
    """One such file answered 500 for the whole project: the list of runs, the evidence list,
    the timing reports and the Tiny Tapeout page."""
    projects, project = new_project(tmp_path, "tt-counter")
    profile = tinytapeout.shuttle_of(project.descriptor).profile
    tools = {"target": f"{profile} x"}
    write_job(projects, project, BUILD, tools=tools)
    bad = write_job(projects, project, "asic-bbbbbbbbbbbb", minutes=5, tools=tools)
    saved = json.dumps({**json.loads(bad.read_text(encoding="utf-8")), **wrong})
    bad.write_text(saved, encoding="utf-8")
    other = bad.parent.parent / "asic-cccccccccccc" / "job.json"
    other.parent.mkdir()
    other.write_text("[5]", encoding="utf-8")
    for run in (BUILD, "asic-bbbbbbbbbbbb"):
        (bad.parent.parent / run / "max.rpt").write_text(
            "Startpoint: r/Q\nEndpoint: s/D\n -1.2 slack\n", encoding="utf-8")
    where = {"descriptorPath": project.descriptorPath}

    listed = client.get("/api/v1/pipelines", params=where)
    assert listed.status_code == 200, listed.text
    assert [item["id"] for item in listed.json()["runs"]] == [BUILD]
    assert client.get("/api/v1/pipelines/latest", params=where).json()["jobs"]["build"] == BUILD
    signoff = client.get("/api/v1/projects/signoff", params=where)
    assert signoff.status_code == 200, signoff.text
    paths = client.post("/api/v1/engineering/timing-paths", json=where)
    assert [item["jobId"] for item in paths.json()["reports"]] == [BUILD]
    with pytest.raises(tt_export.ExportError, match=BUILD):  # the readable build is the newest
        tt_export.latest_accepted_build(project, projects)
    assert bad.read_text(encoding="utf-8") == saved and other.is_file()
