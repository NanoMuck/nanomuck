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

