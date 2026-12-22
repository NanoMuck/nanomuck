"""Links between a run's files. LibreLane 3.1 leaves ``<top>.drc.xml`` -> ``<top>.drc.lyrdb``;
on Windows such a Linux link cannot be opened, and asking for it raises WinError 1920."""

from __future__ import annotations

import os
import subprocess
from collections.abc import Iterator
from pathlib import Path

import pytest
from nanomuckd import pipeline
from nanomuckd.adapters.librelane import COPY_RUN_BACK
from nanomuckd.flow_steps import list_steps
from nanomuckd.models import Job
from nanomuckd.run_findings import review_run

LINK = "top.drc.xml"
STEP = "44-openroad-detailedrouting"


@pytest.fixture
def linked_run(tmp_path: Path, monkeypatch) -> tuple[Job, Path]:
    """A run whose routing step lists a file that Windows refuses to look at."""
    job = Job(id="asic-link", kind="asic_flow", status="succeeded", projectRoot=str(tmp_path),
              projectName="Linked",
              createdAt="2026-12-17T08:00:00Z")
    run = tmp_path / ".wafersmith" / "runs" / job.id / "design" / "runs" / job.id
    (run / STEP / "reports").mkdir(parents=True)
    (run / STEP / "state_out.json").write_text("{}", encoding="utf-8")
    (run / STEP / "route.log").write_text("[WARNING X-1] look here\n", encoding="utf-8")
    real = {name: getattr(Path, name) for name in ("is_file", "iterdir", "rglob", "stat")}

    def refuse(name: str):
        def answer(self: Path, *args, **kwargs):
            if self.name == LINK and kwargs.get("follow_symlinks", True):
                raise OSError(22, "The file cannot be accessed by the system", str(self), 1920)
            return real[name](self, *args, **kwargs)
        return answer

    def listing(name: str):
        def answer(self: Path, *args) -> Iterator[Path]:
            yield from real[name](self, *args)
            if self.name in {STEP, "reports", job.id}:
                yield self / LINK
        return answer

    for name in ("is_file", "stat"):
        monkeypatch.setattr(Path, name, refuse(name))
    for name in ("iterdir", "rglob"):
        monkeypatch.setattr(Path, name, listing(name))
    with pytest.raises(OSError, match="cannot be accessed"):
        (run / STEP / LINK).is_file()
    return job, run


def test_a_run_with_such_a_link_still_opens(linked_run) -> None:
    job, run = linked_run
    listed = list_steps(job, [])
    assert [step["slug"] for step in listed["steps"]] == ["openroad-detailedrouting"]
    names = [item["name"] for item in listed["steps"][0]["files"]]
    assert "route.log" in names and LINK not in names
    assert review_run(job)
    files = pipeline._step_artifacts(Path(job.projectRoot), None, {  # noqa: SLF001
        "directory": (run / STEP).relative_to(job.projectRoot).as_posix(),
        "slug": "openroad-detailedrouting"}, job.id)
    assert any(item["path"].endswith("route.log") for item in files)


@pytest.mark.skipif(os.name == "nt", reason="needs a Linux shell and links")
def test_a_finished_run_comes_back_without_links_between_its_files(tmp_path: Path) -> None:
    run, project = tmp_path / "scratch" / "asic-1", tmp_path / "design"
    (run / STEP).mkdir(parents=True)
    (project / "runs").mkdir(parents=True)
    outside = tmp_path / "outside.txt"
    outside.write_text("pdk", encoding="utf-8")
    (run / STEP / "top.drc.lyrdb").write_text("report", encoding="utf-8")
    (run / STEP / LINK).symlink_to("top.drc.lyrdb")
    (run / STEP / "pdk").symlink_to(outside)
    (run / STEP / "broken").symlink_to("gone")
    done = subprocess.run(["bash", "-c", COPY_RUN_BACK, "copy", str(run)], cwd=project,
                          check=False)
    copied = project / "runs" / "asic-1" / STEP
    assert done.returncode == 0
    assert not (copied / LINK).is_symlink()
    assert (copied / LINK).read_text(encoding="utf-8") == "report"
    assert (copied / "pdk").is_symlink() and (copied / "broken").is_symlink()
    assert subprocess.run(["bash", "-c", COPY_RUN_BACK, "copy", str(tmp_path / "none")],
                          cwd=project, check=False).returncode != 0
