"""Two quick presses on Build chip start one build. The tools are asked before a job exists, and
that takes a moment: a second press in this moment finds the place taken."""

from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient
from nanomuckd import app as service
from nanomuckd.adapters.librelane import STAGES
from nanomuckd.events import EventHub
from nanomuckd.jobs import FlowJobManager
from nanomuckd.jobs.build_slot import BuildSlot
from nanomuckd.models import FlowAdapterStatus

READY = SimpleNamespace(available=True, version="3.0.14", detail="", toolAvailable=True)


def made(folder: Path, name: str):
    answer = TestClient(service.app).post("/api/v1/projects", json={
        "parentPath": str(folder), "name": name, "template": "counter"})
    return service.projects.open(answer.json()["descriptorPath"])


@pytest.fixture
def press(tmp_path: Path, monkeypatch):
    """A press on Build chip in the real service. LibreLane answers after a moment, and a build that
    has begun goes on until the test ends."""
    going = asyncio.Event()

    async def probe(*_words):
        await asyncio.sleep(0.2)
        return READY

    async def build(*_words) -> None:
        await going.wait()

    monkeypatch.setattr(service.flow_jobs.adapter, "probe", probe)
    monkeypatch.setattr(service.flow_jobs, "_run", build)
    monkeypatch.setattr(service.flow_jobs, "environment", None)
    # Made through the service: a project that it did not make is not trusted.
    project = made(tmp_path, "Twice")

    async def send(**more) -> httpx.Response:
        transport = httpx.ASGITransport(app=service.app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as window:
            return await window.post("/api/v1/flows/asic", json={
                "descriptorPath": project.descriptorPath, **more})

    send.project = project
    yield send
    going.set()
    for job in service.flow_jobs.list(project.root):
        service.flow_jobs._jobs.pop(job.id, None)  # noqa: SLF001
        service.flow_jobs._tasks.pop(job.id, None)  # noqa: SLF001


async def test_two_presses_at_once_start_one_build(press) -> None:
    first, second = await asyncio.gather(press(), press())
    assert sorted([first.status_code, second.status_code]) == [202, 409], (first.text, second.text)
    started, refused = (first, second) if first.status_code == 202 else (second, first)
    said = refused.json()["detail"]
    assert said["code"] == "already_building"
    # The number leads to the build that the first press has begun, also when it is not there yet.
    assert said["job"] == started.json()["id"]
    assert said["startedAt"] is None and said["status"] == "starting"
    assert said["message"].startswith("This chip is being built already.")
    assert len(service.flow_jobs.list(press.project.root)) == 1
    assert not service.flow_jobs._starting  # noqa: SLF001


async def test_a_second_build_that_is_asked_for_starts(press) -> None:
    first = asyncio.create_task(press())
    while not service.flow_jobs.beginning(press.project.root):
        await asyncio.sleep(0.01)
    assert (await press(again=True)).status_code == 202
    assert (await first).status_code == 202


async def test_other_work_of_the_project_is_no_second_build(press, monkeypatch) -> None:
    async def steps(_root):
        return None

    monkeypatch.setattr(service.librelane_catalogue, "get", steps)
    answers = await asyncio.gather(press(toStep="OpenROAD.STAPrePNR"), press())
    assert [one.status_code for one in answers] == [202, 202], [one.text for one in answers]


async def test_a_build_that_could_not_start_leaves_its_place(press, monkeypatch) -> None:
    async def missing(*_words):
        await asyncio.sleep(0)
        return SimpleNamespace(available=False, toolAvailable=False, detail="LibreLane is missing.")

    good = service.flow_jobs.adapter.probe
    monkeypatch.setattr(service.flow_jobs.adapter, "probe", missing)
    refused = await press()
    assert (refused.status_code, refused.json()["detail"]) == (409, "LibreLane is missing.")
    monkeypatch.setattr(service.flow_jobs.adapter, "probe", good)
    assert (await press()).status_code == 202


async def test_another_project_is_not_held(press, tmp_path: Path) -> None:
    other = made(tmp_path, "Other")
    answers = await asyncio.gather(press(), press(descriptorPath=other.descriptorPath))
    assert [one.status_code for one in answers] == [202, 202]


async def test_a_build_that_was_stopped_is_not_under_way(press, monkeypatch) -> None:
    """After Stop a build copies its finished steps, which can take minutes. The next one waits in
    line behind it, and nothing says that the chip is being built already."""
    first = (await press()).json()["id"]
    said = (await press()).json()["detail"]
    assert (said["code"], said["job"]) == ("already_building", first)
    service.flow_jobs._cancel[first].set()  # noqa: SLF001
    assert service.flow_jobs.get(first).status in {"queued", "running"}
    again = await press()
    assert again.status_code == 202, again.text
    assert (await press()).json()["detail"]["job"] == again.json()["id"]


async def test_the_next_build_waits_until_the_stopped_one_has_copied_its_steps(
        tmp_path: Path) -> None:
    """Two builds at once would use up the memory of the PC, also when one of them was stopped."""
    copied, ran = asyncio.Event(), []

    class Tool:
        id = "tool"

        async def probe(self, pdk: str, scl: str) -> FlowAdapterStatus:
            return FlowAdapterStatus(id="tool", name="Tool", available=True, toolAvailable=True,
                                     pdkAvailable=True, version="test", detail="", pdk=pdk,
                                     scl=scl, pdkRoot="/pdk")

        async def run(self, job, project, cancel, on_stage, on_log) -> None:
            ran.append(job.id)
            await cancel.wait()
            await copied.wait()

    async def until(what) -> None:
        for _ in range(400):
            if what():
                return
            await asyncio.sleep(0.01)
        raise AssertionError("it did not happen")

    manager = FlowJobManager(Tool(), EventHub(), service.projects, STAGES)
    manager.slot, project = BuildSlot(), made(tmp_path, "Line")
    first = await manager.create(project)
    await until(lambda: ran == [first.id])
    await manager.cancel(first.id)
    second = await manager.create(project)
    await until(lambda: manager.get(second.id).logs)
    await asyncio.sleep(0.1)
    assert manager.stopping() == {first.id} and manager.get(second.id).status == "queued"
    assert ran == [first.id]
    copied.set()
    await until(lambda: ran == [first.id, second.id])
    await manager.cancel(second.id)
    await asyncio.wait_for(manager.wait(second.id), 10)


def test_the_frame_page_knows_that_its_build_was_stopped(tmp_path: Path, monkeypatch) -> None:
    client = TestClient(service.app)
    project = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Frame", "template": "ws-chip"}).json()
    monkeypatch.setattr("nanomuckd.guide.wafer_space_build", lambda *_: {
        "state": "running", "job": "asic-1", "status": "running"})
    ask = lambda: client.get("/api/v1/targets/waferspace", params={  # noqa: E731
        "descriptorPath": project["descriptorPath"]}).json()["build"]
    assert ask()["stopping"] is False
    monkeypatch.setattr(service.flow_jobs, "stopping", lambda: {"asic-1"})
    assert ask()["stopping"] is True
