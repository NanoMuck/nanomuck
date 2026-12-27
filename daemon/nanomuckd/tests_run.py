"""Runs the tests of a project, one after the other.

Each run is an ordinary simulation (jobs/manager.py); this module only begins the next one when one
has ended. The list stands in the memory of the service and never in the project: after a restart
the results come from the runs, as always (tests_row.py), and a test that never began has not run.

Between two tests no simulation is there. Who asks whether something of a project runs asks
``active_for``, too, else an update, a closed window or another start would come in between.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from contextlib import suppress
from copy import deepcopy
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from nanomuckd import windows_wait
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.events import EventHub
from nanomuckd.models import EventEnvelope, ProjectInfo
from nanomuckd.project_tests import ProjectTest, several, tests_of
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.projects.plain_errors import plain
from nanomuckd.runtime.base import RuntimeUnavailable, a_person_started, unless_stopped
from nanomuckd.runtime.suite import suite_scope

Which = Literal["all", "failed"]
SIMULATORS = {"verilator": "Verilator", "icarus": "Icarus"}
BUSY = "The tests of this project are already running."
SOON = "A build of this project is about to run its tests."


class ListBusy(SimulationFailed):
    """The tests cannot start now, and nothing is wrong with them."""


@dataclass
class Listed:
    """One list. ``record`` is None as long as the simulators are asked. ``pipeline``: the id of the
    run that began it, when it was not a person."""

    id: str
    project: ProjectInfo
    cancel: asyncio.Event
    pipeline: str | None = None
    record: dict[str, Any] | None = None
    task: asyncio.Task[None] | None = None
    measure: bool = False   # count which lines each test reaches


class ListManager:
    def __init__(self, simulations: Any, events: EventHub, projects: ProjectService) -> None:
        self.simulations = simulations
        self.events = events
        self.projects = projects
        # By the folder of the project: the list at work, from the first check of start() to its
        # end, and the last one that has ended.
        self._at_work: dict[str, Listed] = {}
        self._last: dict[str, Listed] = {}

    def active_for(self, root: str) -> bool:
        return root in self._at_work

    def busy(self, root: str) -> bool:
        """Whether a test of this project runs or begins, in a list or alone."""
        return self.active_for(root) or bool(self._runs(root))

    def at_work(self, root: str) -> dict[str, Any] | None:
        """The record of the list that runs now, also between two of its tests."""
        listed = self._at_work.get(root)
        return deepcopy(listed.record) if listed else None

    def last(self, root: str) -> dict[str, Any] | None:
        listed = self._last.get(root)
        return deepcopy(listed.record) if listed else None

    def live(self) -> list[Listed]:
        return list(self._at_work.values())

    def live_ids(self) -> set[str]:
        return {listed.id for listed in self.live()}

    def of_job(self, job_id: str) -> str | None:
        """The list at work that this run belongs to."""
        return next((listed.id for listed in self.live() for test in (listed.record or {}).get(
            "tests", ()) if test["jobId"] == job_id), None)

    def of_pipeline(self, run_id: str) -> str | None:
        return next((listed.id for listed in self.live() if listed.pipeline == run_id), None)

    def jobs_of(self, listed: Listed) -> list[str]:
        """The ids of its runs, also of the one that is only just beginning."""
        return list(dict.fromkeys([
            *(test["jobId"] for test in (listed.record or {}).get("tests", ()) if test["jobId"]),
            *self._runs(listed.project.root)]))

    def _runs(self, root: str) -> list[str]:
        """The simulations of this project that run or begin. A trial of an experiment is no test.
        The starts first: one that becomes a job in between is seen as the job."""
        starts = tuple(getattr(self.simulations, "_starting", {}).items())
        return [*(job_id for job_id, project in starts if project.root == root),
                *(job.id for job in tuple(getattr(self.simulations, "_jobs", {}).values())
                  if job.projectRoot == root and not job.experiment
                  and job.status in {"queued", "running"})]

    async def ready(self, project: ProjectInfo, tests: tuple[ProjectTest, ...] = ()) -> None:
        """Refuses when a simulator is missing that one of the tests needs. One that cannot be asked
        yet, because Windows has not said which Linux it has, is no reason: its run waits."""
        needs: dict[str, ProjectTest] = {}
        for test in tests or tests_of(project.descriptor):
            needs.setdefault(test.settings["engine"], test)
        with suite_scope(project), a_person_started():
            for engine, test in needs.items():
                adapter = self.simulations.adapters.get(engine, self.simulations.adapter)
                if await windows_wait.is_silent(getattr(adapter, "runtime", None)):
                    continue
                tool = await adapter.probe()
                if not tool.available:
                    raise SimulationFailed(
                        f'{SIMULATORS.get(engine, engine)} is not ready, and the test '
                        f'"{test.name}" needs it. {tool.detail}'.rstrip())

    async def _failed(self, project: ProjectInfo) -> tuple[ProjectTest, ...]:
        """The tests that have to run again: ``failed`` of their row says it, and nothing else."""
        from nanomuckd.guide import _jobs
        from nanomuckd.overview import simulation_rows  # both reach the adapters

        rows = await asyncio.to_thread(lambda: simulation_rows(
            project, _jobs(project), self.projects.input_fingerprint(project)))
        return tuple(test for test, row in zip(tests_of(project.descriptor), rows, strict=True)
                     if row["failed"])

    async def start(self, project: ProjectInfo, which: Which = "all", pipeline: str | None = None,
                    told: Callable[[dict[str, Any]], Awaitable[None]] | None = None,
                    measure: bool = False) -> dict[str, Any]:
        """The record of the new list. ``told`` hears of each change before the windows do, but not
        of the end: who waits for that has ``wait``."""
        root = project.root
        if self.busy(root):
            raise ListBusy(BUSY)
        # Reserved now: nothing above waited, so no other request can have passed the check.
        listed = self._at_work[root] = Listed(
            f"tl-{uuid4().hex[:12]}", project, asyncio.Event(), pipeline, measure=measure)
        try:
            tests = tests_of(project.descriptor)
            if which == "failed" and not (tests := await self._failed(project)):
                raise ListBusy("No test has to run again.")
            # After a Stop in there the list begins all the same, and it ends at once as stopped.
            await unless_stopped(listed.cancel, self.ready(project, tests))
            listed.record = {
                "id": listed.id, "projectRoot": root, "createdAt": datetime.now(UTC).isoformat(),
                "completedAt": None, "status": "running", "pipeline": pipeline,
                "tests": [{"name": test.name, "jobId": None, "state": "waiting", "error": None}
                          for test in tests]}
            listed.task = asyncio.create_task(self._run(listed, told))
        finally:
            if listed.task is None:   # refused, or the request was cancelled
                del self._at_work[root]
        return deepcopy(listed.record)

    async def wait(self, list_id: str) -> dict[str, Any] | None:
        """The record at the end. An error of ``told`` ends the list, and it is raised here."""
        listed = next((one for one in (*self.live(), *self._last.values()) if one.id == list_id),
                      None)
        if listed is None:
            return None
        if listed.task is not None:
            await asyncio.shield(listed.task)
        return deepcopy(listed.record)

    async def cancel(self, list_id: str) -> dict[str, Any] | None:
        listed = next((one for one in self.live() if one.id == list_id), None)
        if listed is None:
            return None
        # The flag first: a run that is still being created is stopped as soon as it exists.
        listed.cancel.set()
        if listed.record:   # the test at work can need a moment, and nobody has to press again
            listed.record["stopping"] = True
        for test in (listed.record or {}).get("tests", ()):
            if test["state"] == "running" and test["jobId"]:
                await self.simulations.cancel(test["jobId"])
        return deepcopy(listed.record)

    async def _run(self, listed: Listed,
                   told: Callable[[dict[str, Any]], Awaitable[None]] | None) -> None:
        record, root = listed.record, listed.project.root

        async def announce(kind: str) -> None:
            await self.events.publish(EventEnvelope(type=kind, payload={"tests": deepcopy(record)}))

        async def say() -> None:
            if told:
                await told(deepcopy(record))
            await announce("tests.updated")

        try:
            for test in record["tests"]:
                if listed.cancel.is_set():
                    break
                await self._one(listed, test, say)
        except BaseException:   # its pipeline cannot follow it any more, so it does not go on
            listed.cancel.set()
            for test in record["tests"]:
                if test["state"] == "running" and test["jobId"]:
                    with suppress(Exception):
                        await self.simulations.cancel(test["jobId"])
            raise
        finally:
            for test in record["tests"]:
                if test["state"] in {"waiting", "running"}:
                    test["state"] = "ended" if test["jobId"] else "left_out"
            record.pop("stopping", None)
            record["status"] = "cancelled" if listed.cancel.is_set() else "done"
            record["completedAt"] = datetime.now(UTC).isoformat()
            # Free before it is announced: who hears it can start the next list.
            self._last[root] = self._at_work.pop(root)
            await announce("tests.completed")

    async def _one(self, listed: Listed, test: dict[str, Any],
                   say: Callable[[], Awaitable[None]]) -> None:
        """One test. A Stop on its run ends the whole list, wherever it was pressed."""
        test["state"] = "running"
        await say()
        if listed.cancel.is_set():
            return
        try:
            job = await self.simulations.create_simulation(
                listed.project, test=test["name"], stop=listed.cancel,
                **({"measure": True} if listed.measure else {}))
        except Exception as error:  # noqa: BLE001 - the tests behind it run all the same
            known = isinstance(error, (SimulationFailed, RuntimeUnavailable, OSError, ValueError))
            test["state"], test["error"] = "not_started", str(error) if known else (
                f"Internal error in NanoMuck: {type(error).__name__}: {error}")
            await say()
            return
        test["jobId"] = job.id
        if listed.cancel.is_set():   # Stop was pressed while the run was being created
            await self.simulations.cancel(job.id)
        await say()
        ended = await self.simulations.wait(job.id)
        if ended is None or ended.status == "cancelled":
            listed.cancel.set()
        test["state"] = "ended"
        await say()


# ------------------------------------------------------------------------------------ the routes


def refuse_beside(test_lists: ListManager, pipelines: Any, project: ProjectInfo) -> None:
    """One simulation of a project with several tests starts neither beside its list nor in front of
    the one that a build is about to begin: the list would find its project taken."""
    if test_lists.active_for(project.root):
        raise ListBusy(BUSY)
    if several(project.descriptor) and pipelines.tests_to_come(project.root):
        raise ListBusy(SOON)


class ListStartRequest(BaseModel):
    descriptorPath: str
    which: Which = "all"
    anyway: bool = False   # the answer to "ask_before_start"
    measure: bool = False   # count which lines each test reaches; Icarus cannot


def build_test_lists_router(test_lists: ListManager, pipelines: Any, projects: ProjectService,
                            project_trust: Any, ask_before: Callable[..., Awaitable[None]],
                            ) -> APIRouter:
    router = APIRouter(prefix="/api/v1/test-lists")

    @router.get("")
    def shown(descriptorPath: str = Query()) -> dict[str, Any] | None:
        """The list that runs now, else the last one since the service began."""
        try:
            root = projects.open(descriptorPath).root
        except (ProjectError, OSError) as error:
            raise HTTPException(status_code=400, detail=plain(str(error))) from error
        return test_lists.at_work(root) or test_lists.last(root)

    def refuse(project: ProjectInfo) -> None:
        if test_lists.busy(project.root):
            raise ListBusy(BUSY)
        if pipelines.tests_to_come(project.root):
            raise ListBusy(SOON)

    @router.post("", status_code=202)
    async def start(request: ListStartRequest) -> dict[str, Any]:
        """Every test of the project, or those that have failed, one after the other."""
        try:
            project = projects.open(request.descriptorPath)
            project_trust.require_trust(project)
            if not project.descriptor.get("design") or not project.descriptor.get("simulation"):
                raise HTTPException(status_code=409, detail=(
                    "Nothing to simulate yet: add RTL inputs and Digital simulation in "
                    "Project settings (project switcher)"))
            refuse(project)   # what cannot start is not asked
            await ask_before(project, "simulation", request.anyway)
            refuse(project)   # the question took its time
            return await test_lists.start(project, request.which, measure=request.measure)
        except (SimulationFailed, RuntimeUnavailable) as error:
            raise HTTPException(status_code=409, detail=str(error)) from error
        except (ProjectError, OSError) as error:
            raise HTTPException(status_code=400, detail=plain(str(error))) from error

    @router.post("/{list_id}/cancel")
    async def cancel(list_id: str) -> dict[str, Any] | None:
        if list_id not in test_lists.live_ids():
            raise HTTPException(status_code=404, detail="These tests do not run any more")
        return await test_lists.cancel(list_id)

    return router
