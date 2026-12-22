"""Reading back the official GitHub workflows of a pushed Tiny Tapeout export (fake GitHub)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from nanomuckd.guide import chip_guide
from nanomuckd.targets import tt_github
from nanomuckd.targets.tt_export import export_repository
from nanomuckd.targets.tt_repo_checks import check_github
from test_guide import _checks, _job, _last_day, _netlist, _ready_tile, _tt_build

HEAD = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678"


class FakeGitHub:
    def __init__(self, files: dict[str, bytes], conclusions: dict[str, str],
                 private: bool = False) -> None:
        self.files, self.conclusions, self.private = files, conclusions, private
        self.urls: list[str] = []

    def __call__(self, url: str) -> bytes:
        self.urls.append(url)
        if url == f"{tt_github.API}/repos/ada/tile":
            return json.dumps({"default_branch": "main", "private": self.private}).encode()
        if url == f"{tt_github.API}/repos/ada/tile/commits/main":
            return json.dumps({"sha": HEAD}).encode()
        if url.startswith(f"{tt_github.API}/repos/ada/tile/actions/runs?head_sha={HEAD}"):
            return json.dumps({"workflow_runs": [
                {"name": name, "status": "completed", "conclusion": conclusion,
                 "created_at": "2026-10-08T10:00:00Z", "html_url": f"https://x/{name}"}
                for name, conclusion in self.conclusions.items()]}).encode()
        prefix = f"{tt_github.RAW}/ada/tile/{HEAD}/"
        if url.startswith(prefix) and url[len(prefix):] in self.files:
            return self.files[url[len(prefix):]]
        raise tt_github.GitHubError(f"404 {url}")


def _exported(tmp_path: Path):
    projects, project = _ready_tile(tmp_path)
    _job(project, projects, "sim-01", "simulation")
    _tt_build(project, projects, "asic-02")
    _netlist(project, "asic-02")
    exported = export_repository(project, projects)
    _checks(project, projects, {"test": "pass", "gl_test": "pass", "docs": "pass"})
    folder = Path(project.root) / exported["path"]
    files = {name: (folder / name).read_bytes() for name in exported["files"]}
    return projects, project, files


def test_repository_names_are_parsed_and_validated() -> None:
    assert tt_github.parse_repository("https://github.com/ada/tile.git") == "ada/tile"
    assert tt_github.parse_repository("ada/tile/") == "ada/tile"
    with pytest.raises(tt_github.GitHubError):
        tt_github.parse_repository("not a repo")


def test_green_workflows_on_this_export_verify_the_submission(tmp_path: Path,
                                                              monkeypatch) -> None:
    projects, project, files = _exported(tmp_path)
    _last_day(monkeypatch, project, "2999-12-31")
    guide = chip_guide(project, projects)
    assert guide["stages"][5]["status"] == "done" and not guide["githubVerified"]
    assert "Push it to a public GitHub repository" in guide["stages"][5]["detail"]

    fake = FakeGitHub(files, {"gds": "success", "docs": "success", "test": "success"})
    result = check_github(project, projects, "github.com/ada/tile", fetch=fake)
    assert result["mismatched"] == [] and result["compared"] >= 5
    guide = chip_guide(project, projects)
    assert guide["githubVerified"] and guide["stages"][5]["status"] == "done"
    assert "holds this export; gds: success, docs: success, test: success" in (
        guide["stages"][5]["detail"])
    assert guide["readyToSubmit"]
    _last_day(monkeypatch, project, "2026-11-30")
    guide = chip_guide(project, projects)
    assert guide["githubVerified"] and not guide["readyToSubmit"]
    assert "This round closed on 2026-11-30." in guide["stages"][5]["detail"]


def test_a_failed_workflow_reopens_the_stage(tmp_path: Path, monkeypatch) -> None:
    projects, project, files = _exported(tmp_path)
    _last_day(monkeypatch, project, "2999-12-31")
    check_github(project, projects, "ada/tile",
                 fetch=FakeGitHub(files, {"gds": "success", "docs": "success",
                                          "test": "failure"}))
    guide = chip_guide(project, projects)
    assert guide["stages"][5]["status"] == "todo" and not guide["githubVerified"]
    assert guide["stages"][5]["detail"].endswith("test: failure. Fix it before submitting.")
    _last_day(monkeypatch, project, "2026-11-30")   # nothing can be handed in any more
    guide = chip_guide(project, projects)
    assert guide["stages"][5]["status"] == "todo"
    assert guide["stages"][5]["detail"].endswith(
        "test: failure. This round closed on 2026-11-30. Keep the export and look for the next "
        "round on tinytapeout.com.")


def test_a_repository_holding_other_files_does_not_count(tmp_path: Path) -> None:
    projects, project, files = _exported(tmp_path)
    changed = dict(files, **{"info.yaml": files["info.yaml"] + b"# edited on GitHub\n"})
    check_github(project, projects, "ada/tile",
                 fetch=FakeGitHub(changed, {name: "success" for name in tt_github.WORKFLOWS}))
    guide = chip_guide(project, projects)
    assert guide["stages"][5]["status"] == "todo"
    assert "does not hold this export (info.yaml differ)" in guide["stages"][5]["detail"]


def test_private_repositories_are_refused(tmp_path: Path) -> None:
    projects, project, files = _exported(tmp_path)
    with pytest.raises(tt_github.GitHubError, match="private"):
        check_github(project, projects, "ada/tile",
                     fetch=FakeGitHub(files, {}, private=True))
