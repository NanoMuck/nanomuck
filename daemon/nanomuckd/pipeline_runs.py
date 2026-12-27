"""Start a simulation and a build as one reopenable run (the IDE's "Run RTL to GDS").

This adds no tool runner. It calls the managers that already run Verilator and the ASIC
flow, one after the other, and writes ``.wafersmith/pipelines/<id>/pipeline.json`` naming
the two jobs. A failed simulation stops the run before the build starts; the record then
shows the build as not reached rather than leaving it out. The record itself is built by
``pipeline.build_pipeline`` from the jobs' own files, so nothing here has to survive a
restart: after one, a run that was still going is reported as interrupted, never as passed.

Two rules keep a run from being lost or doubled:

* A project is reserved before ``start`` awaits anything: the tool probes take a second or more, and
  two requests in that window both started a simulation and a build.
* A cancel is remembered, not only forwarded. Creating a job probes the tool and hashes the
  inputs (a second or more) before the job exists to be cancelled, so a Cancel pressed in that
  window found nothing to stop and the build then ran to its end. ``_run`` looks at the cancel
  flag again as soon as each job exists.

A project with several tests has a list of runs in place of the one simulation (tests_run.py). The
build waits for all of them, and starts only when each has a result and none has failed.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

from nanomuckd import windows_wait
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.events import EventHub
from nanomuckd.flows import FlowFailed, cannot_start
from nanomuckd.models import EventEnvelope, ProjectInfo
from nanomuckd.overview import simulation_rows
from nanomuckd.pipeline import PIPELINES_DIR, PipelineError, manifests
from nanomuckd.project_tests import NAME_LIMIT, several, tests_of
from nanomuckd.projects import ProjectService
from nanomuckd.run_verdict import bench_files, verdict
from nanomuckd.runtime.base import a_person_started, unless_stopped
from nanomuckd.runtime.suite import suite_scope
from nanomuckd.tests_row import as_they_ended, sentence


class PipelineBusy(PipelineError):
    """A pipeline run is already active in the project (HTTP 409)."""


class PipelineManager:
    def __init__(self, projects: ProjectService, events: EventHub, simulations: Any,
                 builds: dict[str, Any], flows: Any, test_lists: Any = None) -> None:
        self.projects = projects
        self.events = events
        self.simulations = simulations
        self.builds = builds
        self.flows = flows
        self.test_lists = test_lists
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._cancel: dict[str, asyncio.Event] = {}
        self._manifests: dict[str, dict[str, Any]] = {}
        # Project root -> id of the run that holds the project, from the first check of start()
        # to the end of the run (or the failure of its start).
        self._reserved: dict[str, str] = {}
        self._will_test: set[str] = set()   # those that simulate before they build
        # The toolchain resolver (nanomuckd.toolchains.resolve), set by the daemon app. A run
        # is refused when the project's toolchain lock is not satisfied; None resolves nothing.
        self.environment: Any = None
        self._environments: dict[str, dict[str, Any]] = {}

    def live_ids(self) -> set[str]:
        """Pipeline runs this daemon is executing now (a run being admitted counts)."""
        return ({run_id for run_id, task in self._tasks.items() if not task.done()}
                | set(self._reserved.values()))

    def active_for(self, root: str) -> bool:
        return root in self._reserved

    def tests_to_come(self, root: str) -> bool:
        """Whether a run of this project still has its tests before it. While the tools are being
        asked there is no record of it."""
        if (run_id := self._reserved.get(root)) not in self._will_test:
            return False
        manifest = self._manifests.get(run_id)
        return manifest is None or manifest["phase"] == "simulation"

    def _release(self, root: str, run_id: str) -> None:
        self._will_test.discard(run_id)
        if self._reserved.get(root) == run_id:
            del self._reserved[root]

    def _forget(self, root: str, run_id: str) -> None:
        """Drop everything a run that never started had registered."""
        self._release(root, run_id)
        for table in (self._manifests, self._cancel, self._environments):
            table.pop(run_id, None)

    def refuse(self, project: ProjectInfo, to_step: str | None = None,
               simulate: bool = True) -> None:
        """Raise when this run cannot start at all."""
        descriptor = project.descriptor
        if not descriptor.get("design") or not descriptor.get("asic"):
            raise PipelineError("A pipeline needs RTL inputs and an ASIC build in the project "
                                "(Project switcher > Project settings)")
        if self.active_for(project.root):
            raise PipelineBusy("A pipeline run is already active in this project")
        lists = self.test_lists
        if lists and (lists.active_for(project.root) or (
                simulate and several(descriptor) and lists.busy(project.root))):
            raise PipelineBusy("The tests of this project are running. Wait for them, or press "
                               "Stop.")
        adapter_id = descriptor["asic"]["flow"]
        if self.flows.get(adapter_id) is None or adapter_id not in self.builds:
            raise PipelineError(f"Unknown ASIC flow adapter: {adapter_id}")
        if to_step and adapter_id != "librelane":
            raise PipelineError("Stopping after a step is a LibreLane feature")

    async def _ready(self, project: ProjectInfo, do_simulation: bool,
                     cancel: asyncio.Event) -> dict[str, Any] | None:
        """The environment of this run, None after a Cancel. Refuses when the tools are missing:
        the same 409 the single-stage routes give (FlowJobManager.create checks `available`: the
        tool AND the PDK), instead of a run that simulates for minutes and then fails. Also when
        the project's toolchain lock is not satisfied by the installed toolchain (409 naming the
        exact versions and the options)."""
        await unless_stopped(cancel, self._tools(project, do_simulation))
        return None if self.environment is None or cancel.is_set() else (
            await self.environment.resolve(project, run_kind="pipeline", simulate=do_simulation))

    async def _tools(self, project: ProjectInfo, do_simulation: bool) -> None:
        asic = project.descriptor["asic"]
        # As create() does: a project may bind its own tools, and Windows may not have answered.
        with suite_scope(project), a_person_started():
            flow_status = await self.flows.get(asic["flow"]).probe(asic["pdk"], asic["scl"])
            available = getattr(flow_status, "available", flow_status.toolAvailable)
            if not available:
                raise cannot_start(flow_status)
            if do_simulation and several(project.descriptor):
                await self.test_lists.ready(project)
            elif do_simulation:
                engine = project.descriptor["simulation"].get("engine")
                adapter = getattr(self.simulations, "adapters", {}).get(
                    engine, self.simulations.adapter)
                tool = await adapter.probe()
                if not tool.available:
                    raise SimulationFailed(tool.detail)

    async def _keep(self, manifest: dict[str, Any], environment: dict[str, Any] | None) -> None:
        """The environment beside the manifest, for the build job too."""
        if environment is None:
            return
        # Through _inside_root, like the manifest: it resolves links, so a project whose
        # .wafersmith/pipelines is a link to another folder cannot make the daemon write
        # environment.json there.
        folder = self.projects._inside_root(  # noqa: SLF001
            manifest["projectRoot"], (PIPELINES_DIR / manifest["id"]).as_posix())
        manifest["environment"] = await self.environment.record(folder, environment)
        self._environments[manifest["id"]] = environment

    async def start(self, project: ProjectInfo, *, simulate: bool = True,
                    to_step: str | None = None) -> dict[str, Any]:
        self.refuse(project, to_step, simulate)
        descriptor, root = project.descriptor, project.root
        adapter_id = descriptor["asic"]["flow"]
        do_simulation = bool(simulate and descriptor.get("simulation"))
        run_id = f"pl-{uuid4().hex[:12]}"
        # Reserve the project NOW: nothing above awaited, so no other request can have passed the
        # check between it and this line, and everything below may await.
        self._reserved[root] = run_id
        if do_simulation:
            self._will_test.add(run_id)
        self._cancel[run_id] = asyncio.Event()
        manifest: dict[str, Any] | None = None
        try:
            # Refuses before anything is recorded. As long as Windows is silent no tool can be
            # asked: then the run is there at once with its Stop, and asks them itself (_run).
            waits = await windows_wait.is_silent(self._runtime(adapter_id))
            environment = None if waits else await self._ready(
                project, do_simulation, self._cancel[run_id])
            created = datetime.now(UTC).isoformat()
            manifest = {
                "schemaVersion": 1, "id": run_id, "projectRoot": root,
                "descriptorPath": project.descriptorPath,
                "createdAt": created, "completedAt": None,
                "status": "running", "phase": "simulation" if do_simulation else "build",
                "options": {"simulate": do_simulation, "toStep": to_step},
                "simulationJobId": None, "asicJobId": None, "error": None,
                **({"tests": [{"name": test.name[:NAME_LIMIT], "jobId": None}
                              for test in tests_of(descriptor)]}
                   if do_simulation and several(descriptor) else {}),
                **({"waits": {"for": windows_wait.WINDOWS, "since": created}} if waits else {}),
            }
            await self._keep(manifest, environment)
            self._manifests[run_id] = manifest
            await self._save(manifest)
            await self._emit(manifest)
            self._tasks[run_id] = asyncio.create_task(self._run(project, manifest, do_simulation))
        except Exception as error:
            await self._abandon(root, run_id, manifest, error)
            raise
        except BaseException:  # the request was cancelled: nothing may stay reserved
            self._forget(root, run_id)
            raise
        return dict(manifest)

    async def _abandon(self, root: str, run_id: str, manifest: dict[str, Any] | None,
                       error: Exception) -> None:
        """A run whose start failed: if its record already reached the disk, say how it ended
        (instead of leaving "running" there), then release the project."""
        if manifest is not None and (Path(root) / PIPELINES_DIR / run_id).is_dir():
            self._finish(manifest, "failed", f"The run could not be started: {error}")
            manifest["phase"] = "done"
            manifest["completedAt"] = datetime.now(UTC).isoformat()
            with contextlib.suppress(Exception):  # best effort: the original error is raised
                await self._save(manifest)
        self._forget(root, run_id)

    async def wait(self, run_id: str) -> dict[str, Any] | None:
        task = self._tasks.get(run_id)
        if task is not None:
            await asyncio.shield(task)
        manifest = self._manifests.get(run_id)
        return dict(manifest) if manifest else None

    async def cancel(self, run_id: str) -> dict[str, Any] | None:
        live = run_id in self.live_ids()
        if live:
            # The flag first: _run looks at it, also when the tools are still being asked and there
            # is no record yet. A job that is still being created is stopped there when it exists.
            self._cancel[run_id].set()
        manifest = self._manifests.get(run_id)
        if manifest is None:
            return None
        if live:
            if self.test_lists and (list_id := self.test_lists.of_pipeline(run_id)):
                await self.test_lists.cancel(list_id)
            for job_id, manager in ((manifest.get("simulationJobId"), self.simulations),
                                    (manifest.get("asicJobId"), self._build_manager(manifest))):
                if job_id:
                    await manager.cancel(job_id)
        return dict(manifest)

    def _build_manager(self, manifest: dict[str, Any]) -> Any:
        return self.builds[manifest.get("flow") or next(iter(self.builds))]

    def _runtime(self, adapter_id: str) -> Any:
        return getattr(self.flows.get(adapter_id), "runtime", None)

    async def _all_tests(self, project: ProjectInfo, manifest: dict[str, Any],
                         cancel: asyncio.Event) -> tuple[str, str] | None:
        """Runs every test of the project. How the run ends because of them, or None: then the
        build can start."""
        def note(job_id: str | None, tests: list[dict[str, Any]]) -> None:
            manifest["tests"] = [{"name": test["name"][:NAME_LIMIT], "jobId": test["jobId"]}
                                 for test in tests]
            manifest["simulationJobId"] = job_id

        async def told(record: dict[str, Any]) -> None:
            begun = [test["jobId"] for test in record["tests"] if test["jobId"]]
            note(begun[-1] if begun else None, record["tests"])
            await self._update(manifest)

        listed = await self.test_lists.start(project, pipeline=manifest["id"], told=told)
        if cancel.is_set():  # Cancel was pressed while the simulators were being asked
            await self.test_lists.cancel(listed["id"])
        record = await self.test_lists.wait(listed["id"])
        if record is None or record["status"] != "done":
            return "cancelled", "Cancelled."
        ran = [await self.simulations.wait(test["jobId"]) for test in record["tests"]
               if test["jobId"]]
        parts = await asyncio.to_thread(lambda: as_they_ended(simulation_rows(
            project, [job.model_dump(mode="json") for job in ran if job is not None],
            self.projects.input_fingerprint(project))))
        failed = [part for part in parts if part["state"] == "failed"]
        note((failed[0].get("job") if failed else None) or manifest["simulationJobId"],
             record["tests"])
        await self._update(manifest)
        why, again, step = [sentence(parts, "failed")] if failed else [], "", "Try again."
        for test in record["tests"]:
            if test["state"] == "not_started":
                if (said := str(test["error"]).rstrip()).endswith(f" {step}"):
                    said, again = said.removesuffix(step), f" {step}"   # once, and at the end
                said = said.rstrip(". ")
                why.append(f'The test "{test["name"]}" could not be started: {said}.')
        if not why and any(part["state"] not in {"passed", "review"} for part in parts):
            why.append(sentence(parts, "not_run") if any(
                part["state"] == "not_run" for part in parts) else "A test has no result.")
        return ("failed", f"{' '.join(why)} So the build was not started.{again}") if why else None

    async def _run(self, project: ProjectInfo, manifest: dict[str, Any],
                   do_simulation: bool) -> None:
        run_id = manifest["id"]
        cancel = self._cancel[run_id]

        async def on_wait(what: str) -> None:
            if what != manifest["waits"]["for"]:  # the first wait began with the run
                manifest["waits"] = {"for": what, "since": datetime.now(UTC).isoformat()}
                await self._update(manifest)

        try:
            if manifest.get("waits"):
                try:
                    await self._keep(manifest, await windows_wait.ask(
                        self._runtime(project.descriptor["asic"]["flow"]),
                        lambda: self._ready(project, do_simulation, cancel), cancel.is_set,
                        on_wait))
                finally:
                    del manifest["waits"]
                await self._update(manifest)
            if do_simulation and several(project.descriptor) and not cancel.is_set():
                manifest["phase"] = "simulation"
                if ended := await self._all_tests(project, manifest, cancel):
                    self._finish(manifest, *ended)
                    return
            elif do_simulation and not cancel.is_set():
                manifest["phase"] = "simulation"
                sim = await self.simulations.create_simulation(project, stop=cancel)
                manifest["simulationJobId"] = sim.id
                if cancel.is_set():  # Cancel was pressed while the job was being created
                    await self.simulations.cancel(sim.id)
                await self._update(manifest)
                finished = await self.simulations.wait(sim.id)
                if finished is None or finished.status != "succeeded":
                    stopped = cancel.is_set() or (finished is not None
                                                  and finished.status == "cancelled")
                    self._finish(manifest, "cancelled" if stopped else "failed",
                                 "Cancelled." if stopped else
                                 "The simulation did not pass, so the build was not started.")
                    return
                # A test that only prints FAIL ends without an error of the simulator.
                said = verdict(finished.model_dump(mode="json"), Path(project.root),
                               bench_files(project.descriptor))
                if said and said.state == "failed":
                    self._finish(manifest, "failed",
                                 f"{said.findings[0].message} So the build was not started.")
                    return
            if cancel.is_set():
                self._finish(manifest, "cancelled", "Cancelled before the build started.")
                return
            manifest["phase"] = "build"
            adapter_id = project.descriptor["asic"]["flow"]
            manifest["flow"] = adapter_id
            options = ({"toStep": manifest["options"]["toStep"]}
                       if manifest["options"].get("toStep") else None)
            if self.environment is not None and run_id in self._environments:
                # One run, one resolution: the build job records the environment resolved above.
                self.environment.hand_off(project.root, self._environments[run_id])
            build = await self.builds[adapter_id].create(project, options=options, stop=cancel)
            manifest["asicJobId"] = build.id
            if cancel.is_set():  # the same window, for the build job
                await self.builds[adapter_id].cancel(build.id)
            await self._update(manifest)
            done = await self.builds[adapter_id].wait(build.id)
            if done is not None and done.status == "succeeded":
                # A cancel that arrived after the build finished does not rewrite what happened,
                # and the record says it was asked for and not obeyed (the panel then tells the
                # user, instead of leaving them to wonder why the run they cancelled succeeded).
                self._finish(manifest, "succeeded", None)
                if cancel.is_set():
                    manifest["cancelRequested"] = True
            elif cancel.is_set() or (done is not None and done.status == "cancelled"):
                self._finish(manifest, "cancelled", "Cancelled.")
            else:
                self._finish(manifest, "failed",
                             (done.error if done is not None else None) or "The build failed.")
        except (SimulationFailed, FlowFailed, PipelineError, OSError, ValueError) as error:
            self._finish(manifest, "failed", str(error))
        except Exception as error:  # noqa: BLE001 - a bug must not leave a run "running"
            self._finish(manifest, "failed", f"Internal error: {type(error).__name__}: {error}")
        finally:
            try:
                self._environments.pop(run_id, None)
                if self.environment is not None:
                    self.environment.clear_handoff(project.root)  # nothing handed over outlives it
                manifest["phase"] = "done"
                manifest["completedAt"] = datetime.now(UTC).isoformat()
                await self._save(manifest)
                await self._emit(manifest)
            finally:
                self._release(project.root, run_id)

    @staticmethod
    def _finish(manifest: dict[str, Any], status: str, error: str | None) -> None:
        manifest["status"] = status
        manifest["error"] = error

    async def _update(self, manifest: dict[str, Any]) -> None:
        await self._save(manifest)
        await self._emit(manifest)

    async def _save(self, manifest: dict[str, Any]) -> None:
        # Through _inside_root: it resolves links, so a project whose .wafersmith (or
        # .wafersmith/pipelines) is a link to another folder cannot make the daemon write there.
        path = self.projects._inside_root(  # noqa: SLF001
            manifest["projectRoot"], (PIPELINES_DIR / manifest["id"] / "pipeline.json").as_posix())
        path.parent.mkdir(parents=True, exist_ok=True)
        await asyncio.to_thread(self.projects._atomic_write,  # noqa: SLF001
                                path, json.dumps(manifest, indent=2) + "\n")

    async def _emit(self, manifest: dict[str, Any]) -> None:
        await self.events.publish(EventEnvelope(
            type="pipeline.updated" if manifest["status"] == "running" else "pipeline.completed",
            payload={"pipeline": dict(manifest)}))

    def history(self, project: ProjectInfo) -> list[dict[str, Any]]:
        """Saved manifests of the project; one that says running without a live task here is an
        interrupted run (outcome unknown)."""
        live = self.live_ids()
        result = []
        for manifest in manifests(Path(project.root)):
            if manifest.get("status") == "running" and manifest.get("id") not in live:
                manifest = {**manifest, "status": "interrupted",
                            "error": "The daemon stopped during this run; its outcome is "
                                     "unknown."}
            result.append(manifest)
        return result
