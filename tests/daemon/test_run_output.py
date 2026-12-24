"""A simulation that never ends: its waveform is recorded, its size is known, the disk stays free.

The tests stand in for the simulator with a runtime that writes until somebody stops it.
"""

import asyncio
from pathlib import Path

import pytest
from nanomuckd.adapters import VerilatorAdapter, run_output
from nanomuckd.adapters.icarus import IcarusAdapter
from nanomuckd.events import EventHub
from nanomuckd.jobs import JobManager
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import ProcessResult
from test_jobs import FakeRuntime

PIECE = 1000


class Endless(FakeRuntime):
    """The test writes a piece of its waveform again and again. ``ends_after``: it is only long."""

    ends_after = None

    async def tool_version(self, name):
        return f"{name} test"

    async def run(self, command, cwd, on_output, cancel):
        if command[0] in {"verilator", "iverilog"}:
            return ProcessResult(0, cancel.is_set())
        pieces = 0
        while not cancel.is_set() and pieces != self.ends_after:
            with (cwd / "endless.vcd").open("a") as wave:
                wave.write("#" * PIECE)
            pieces += 1
            await asyncio.sleep(0.005)
        return ProcessResult(-1 if cancel.is_set() else 0, cancel.is_set())


@pytest.fixture(params=[VerilatorAdapter, IcarusAdapter])
def started(request, tmp_path, monkeypatch):
    """Starts a run of an endless test; the disk is asked every few milliseconds."""
    monkeypatch.setattr(run_output, "EVERY", 0.005)

    async def start(free=lambda folder: 10**12, **settings):
        monkeypatch.setattr(run_output, "free_bytes", free)
        service, runtime = ProjectService(), Endless()
        for name, value in settings.items():
            setattr(runtime, name, value)
        project = service.create(str(tmp_path), "Endless", "counter")
        manager = JobManager(request.param(runtime, service), EventHub(), service)
        return project, manager, (await manager.create_simulation(project)).id
    return start


async def _written(manager, job_id, size):
    async with asyncio.timeout(10):
        while (manager.get(job_id).writtenBytes or 0) < size:
            await asyncio.sleep(0.005)


async def test_a_stopped_run_keeps_its_waveform_and_says_how_large_it_is(started):
    project, manager, job_id = await started()
    await _written(manager, job_id, 3 * PIECE)
    assert manager.get(job_id).status == "running"  # the window asks for the size meanwhile
    await manager.cancel(job_id)
    job = await manager.wait(job_id)
    assert (job.status, job.error) == ("cancelled", "Cancelled by user")
    [wave] = job.artifacts
    there = Path(project.root, wave.path).stat().st_size
    assert (wave.name, wave.mediaType, wave.bytes) == (
        "endless.vcd", "application/vnd.vcd", there)
    assert job.writtenBytes == there >= 3 * PIECE
    assert job.logs[-1] == ("[nanomuck] Stopped. The waveform endless.vcd is kept: "
                            f"{run_output.size(there)}, in .wafersmith/runs/{job_id}.")
    manager.load_history(project)  # and so does the record on the disk
    assert manager.get(job_id).artifacts == job.artifacts


async def test_the_run_stops_itself_before_the_disk_is_full(started):
    room = 20 * PIECE

    def free(folder):
        return room - sum(file.stat().st_size for file in folder.glob("*.vcd"))

    project, manager, job_id = await started(free)
    async with asyncio.timeout(10):
        job = await manager.wait(job_id)
    assert job.status == "failed"  # nobody pressed Stop
    assert job.error.startswith("The disk is almost full, so NanoMuck stopped this run: ")
    assert "free" in job.error and "$finish" in job.errorDetails.hint
    [wave] = job.artifacts  # nothing is deleted
    assert 0 < Path(project.root, wave.path).stat().st_size < room


@pytest.mark.parametrize("free", [
    pytest.param(lambda folder: 10**12, id="much room"),
    pytest.param(lambda folder: 500 * PIECE, id="little room and a small waveform"),
    pytest.param(lambda folder: None, id="a disk that does not answer"),
])
async def test_a_long_run_is_not_cut_off(started, free):
    _, manager, job_id = await started(free, ends_after=40)
    async with asyncio.timeout(10):
        job = await manager.wait(job_id)
    assert job.status == "succeeded", job.error
    assert job.writtenBytes == 40 * PIECE == job.artifacts[0].bytes


async def test_a_large_waveform_is_said_once_and_again_when_it_has_doubled(started, monkeypatch):
    monkeypatch.setattr(run_output, "LARGE", 10 * PIECE)
    _, manager, job_id = await started(ends_after=100)
    async with asyncio.timeout(10):
        job = await manager.wait(job_id)
    said = [line for line in job.logs if line.startswith(run_output.LARGE_LINE)]
    assert 2 <= len(said) <= 4  # 10, 20, 40 and 80 pieces, when a look falls between them
    assert "$finish" in said[0] and "$dumpvars" in said[0]
    assert job.status == "succeeded"


def test_a_project_in_linux_needs_room_on_the_disk_of_windows_too(tmp_path, monkeypatch):
    """Linux says that it has a terabyte: its disk is a file on a disk of Windows."""
    monkeypatch.setattr(run_output, "linux_disk", lambda name: {"NanoMuck": tmp_path}.get(name))
    asked = {Path("//wsl.localhost/NanoMuck/home/me/run"): 10**12, tmp_path: 7}
    monkeypatch.setattr(run_output.shutil, "disk_usage", lambda folder: (0, 0, asked[folder]))
    assert run_output.free_bytes(Path("//wsl.localhost/NanoMuck/home/me/run")) == 7
    assert run_output.free_bytes(tmp_path) == 7
    monkeypatch.setattr(run_output.shutil, "disk_usage", _refuses)
    assert run_output.free_bytes(tmp_path) is None


def _refuses(folder):
    raise OSError("no answer")
