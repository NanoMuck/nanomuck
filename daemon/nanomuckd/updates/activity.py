"""What is running now (checklist UPD-3): the answer to "may NanoMuck restart for an update?".

An update replaces the app and this service, and the installer stops the service. Anything the
service is doing at that moment is lost or left half finished, so the app asks first and the shell
asks again just before it starts the installer (src-tauri/src/updates.rs). ``GET /api/v1/activity``
answers from the daemon's own managers, never from a cache:

``job``                a starting, queued or running job of any kind (simulation, build, lint,
                       analog, layout verification, characterization, ...), a running
                       experiment, or the tests of a project that run one after the other, also
                       between two of them;
``pipeline``           a running RTL-to-GDS pipeline run;
``terminal``           an open terminal session (it may hold a program the person is using);
``native_tool``        a native tool session (Xschem, Magic, KLayout, GTKWave, an embedded display);
``toolchain_install``  a tool installation in the Linux runtime, or a staged toolchain bundle
                       install (a job of kind ``toolchain_install``);
``runtime_setup``      the Linux runtime setup (WSL, the distribution, the tools), including a
                       setup run whose record was written a moment ago by a run this process did
                       not start;
``unknown``            a source that could not be read. That is never reported as idle: unknown
                       counts as busy, because an update that interrupts a build is worse than an
                       update that waits a minute.

The unsaved edits of the editor are the window's to report (the service cannot see them); the app
adds them (app/src/ide/updates.ts).

Not covered, because nothing here can see it: a request that is being served right now and has no
manager (an AI review, a project export), and work the person started outside NanoMuck in the
Linux runtime. Those are short or are not ours.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel

from nanomuckd.projects.project_file import project_files

ReasonKind = Literal[
    "job", "pipeline", "terminal", "native_tool", "toolchain_install", "runtime_setup", "unknown"]
ACTIVE_JOB = frozenset({"queued", "running"})
ACTIVE_TOOL = frozenset({"starting", "running"})

JOB_LABELS: dict[str, str] = {
    "simulation": "RTL simulation",
    "analog_simulation": "analog simulation",
    "layout_verification": "layout verification",
    "post_layout_simulation": "post-layout simulation",
    "rc_transient": "RC transient run",
    "asic_flow": "chip build (ASIC flow)",
    "characterization": "characterization",
    "monte_carlo": "Monte Carlo run",
    "conditions": "test hot, cold, slow, fast",
    "tapeout_signoff": "tape-out signoff",
    "rtl_lint": "RTL lint",
    "digital_verification": "digital verification",
    "microfabrication": "microfabrication run",
    "toolchain_install": "toolchain install",
}


class Reason(BaseModel):
    kind: ReasonKind
    id: str
    summary: str
    # What the window needs to name the work and to go to it. Empty where a kind has no such thing
    # (a tool installation belongs to no project). For the window only, never copied into a report.
    projectRoot: str | None = None
    projectName: str | None = None
    descriptorPath: str | None = None
    startedAt: datetime | None = None
    jobKind: str | None = None
    tool: str | None = None
    path: str | None = None
    # The ids of other reasons that are a part of this one, like the build of a pipeline run.
    includes: list[str] = []


class ActivityReport(BaseModel):
    """``idle`` is true only when no source reported anything and every source could be read."""

    idle: bool
    reasons: list[Reason]
    checkedAt: datetime


Source = Callable[[], Iterable[Reason]]


class ActivityMonitor:
    """Asks every source, every time. A source that raises becomes an ``unknown`` reason."""

    def __init__(self, sources: Mapping[str, Source], *,
                 now: Callable[[], datetime] = lambda: datetime.now(UTC)) -> None:
        self.sources = dict(sources)
        self._now = now

    def report(self) -> ActivityReport:
        reasons: list[Reason] = []
        for name, source in self.sources.items():
            try:
                reasons.extend(source())
            except Exception as error:  # an unreadable source must never read as idle
                reasons.append(Reason(
                    kind="unknown", id=name,
                    summary=f"Could not tell whether {name} is busy "
                            f"({type(error).__name__}: {str(error)[:120]})"))
        return ActivityReport(idle=not reasons, reasons=reasons, checkedAt=self._now())


# ------------------------------------------------------------------------------------ sources


def _snapshot(mapping: Any) -> tuple:
    """The values of a manager's dictionary as one atomic copy (the managers are changed by the
    event loop; copying nothing else keeps this cheap enough to ask every few seconds)."""
    return tuple(mapping.values())


def _time(value: Any) -> datetime | None:
    """A time as a pipeline's manifest keeps it. One that cannot be read is left out: the work
    runs all the same."""
    try:
        found = datetime.fromisoformat(str(value))
    except ValueError:
        return None
    return found if found.tzinfo else found.replace(tzinfo=UTC)


def _descriptor_in(root: Any) -> str | None:
    """The project file of a folder, when there is exactly one."""
    found = project_files(root)
    return str(found[0]) if len(found) == 1 else None


def job_reason(job: Any) -> Reason:
    label = JOB_LABELS.get(str(job.kind), str(job.kind).replace("_", " "))
    stage = str(getattr(job, "stage", "") or "").replace("_", " ")
    if job.status == "queued":
        state = "is waiting to start"
    elif stage and stage not in {"queued", "running"}:
        state = f"is running ({stage})"
    else:
        state = "is running"
    if str(job.kind) == "toolchain_install":
        # A staged toolchain install (TC-4) is a job of the machine, not of a project: it is
        # reported as the tool installation it is, and named by the bundle it installs.
        what = str(getattr(job, "runName", "") or "Toolchain install")
        return Reason(kind="toolchain_install", id=str(job.id), summary=f"{what} {state}")
    return Reason(
        kind="job", id=str(job.id), summary=f"{job.projectName}: {label} {state}",
        projectRoot=str(job.projectRoot), projectName=str(job.projectName),
        startedAt=getattr(job, "startedAt", None), jobKind=str(job.kind))


def start_reason(job_id: str, kind: str, project: Any) -> Reason:
    """A job whose tools are still being asked: it exists in a moment, with the same id."""
    name = str(project.descriptor.get("name") or Path(project.root).name)
    return Reason(kind="job", id=job_id, projectRoot=str(project.root), projectName=name,
                  summary=f"{name}: {JOB_LABELS.get(kind, kind.replace('_', ' '))} is starting",
                  jobKind=kind)


def jobs_source(managers: Callable[[], Iterable[Any]], *, skip: Iterable[Any] = ()) -> Source:
    """Starting, queued and running jobs of every manager except those in ``skip`` (reported
    elsewhere)."""
    skipped = [item for item in skip if item is not None]

    def read() -> list[Reason]:
        reasons = []
        for manager in managers():
            if any(manager is other for other in skipped):
                continue
            # The starts first: one that becomes a job in between is seen as the job.
            starts = tuple(getattr(manager, "_starting", {}).items())
            jobs = _snapshot(manager._jobs)
            reasons.extend(job_reason(job) for job in jobs if job.status in ACTIVE_JOB)
            known = {job.id for job in jobs} if starts else set()
            reasons.extend(start_reason(job_id, manager.job_kind, project)
                           for job_id, project in starts if job_id not in known)
        return reasons
    return read


def install_source(install_jobs: Any, gate: Any) -> Source:
    def read() -> list[Reason]:
        reasons = []
        if gate is not None and gate.locked():
            reasons.append(Reason(kind="toolchain_install", id="installation-gate",
                                  summary="A tool installation is starting in the Linux runtime"))
        if install_jobs is not None:
            for job in _snapshot(install_jobs._jobs):
                if job.status in ACTIVE_JOB:
                    state = "waiting" if job.status == "queued" else "running"
                    reasons.append(Reason(
                        kind="toolchain_install", id=str(job.id),
                        summary=f"A tool installation is {state} in the Linux runtime "
                                f"({job.projectName})"))
        return reasons
    return read


def tests_source(manager: Any) -> Source:
    """The lists of tests (tests_run.py), each with its simulations, so that it is one line."""
    def read() -> list[Reason]:
        reasons = []
        for listed in manager.live():
            project, record = listed.project, listed.record or {}
            name = str(project.descriptor.get("name") or Path(project.root).name)
            reasons.append(Reason(
                kind="job", id=listed.id, summary=f"The tests of {name} are running",
                projectRoot=str(project.root), projectName=name,
                descriptorPath=str(project.descriptorPath), jobKind="simulation",
                startedAt=_time(record.get("createdAt")), includes=manager.jobs_of(listed)))
        return reasons
    return read


def pipelines_source(manager: Any, test_lists: Any = None) -> Source:
    def read() -> list[Reason]:
        manifests = getattr(manager, "_manifests", {})
        reasons = []
        for run_id in sorted(manager.live_ids()):
            manifest = manifests.get(run_id) or {}
            root = str(manifest.get("projectRoot") or "")
            name = Path(root).name if root else None
            where = name or "a project"
            parts = (manifest.get("simulationJobId"), manifest.get("asicJobId"),
                     test_lists and test_lists.of_pipeline(run_id))
            phase = str(manifest.get("phase") or "")
            reasons.append(Reason(
                kind="pipeline", id=run_id,
                summary=f"RTL-to-GDS run for {where}" + (f" ({phase})" if phase else ""),
                projectRoot=root or None, projectName=name,
                descriptorPath=str(manifest.get("descriptorPath") or "") or None,
                startedAt=_time(manifest.get("createdAt")),
                includes=[str(part) for part in parts if part]))
        return reasons
    return read


def layout_starts_source(roots: Callable[[], Iterable[str]]) -> Source:
    """Magic makes the parts of a drawing (layout_start.py): no job, and it takes a minute."""
    return lambda: [
        Reason(kind="job", id=f"layout-start:{root}",
               summary=f"start of the layout for {Path(root).name}", projectRoot=root,
               projectName=Path(root).name) for root in sorted(roots())]


def experiments_source(manager: Any) -> Source:
    def read() -> list[Reason]:
        reasons = []
        for record in _snapshot(manager._records):
            if manager.is_live(record.id):
                reasons.append(Reason(
                    kind="job", id=str(record.id),
                    summary=f"{record.projectName}: experiment '{record.name}' is running",
                    projectRoot=str(record.projectRoot), projectName=str(record.projectName),
                    descriptorPath=str(record.descriptorPath), startedAt=record.createdAt,
                    jobKind="experiment",
                    includes=[str(item.jobId) for item in record.candidates if item.jobId]))
        return reasons
    return read


def _terminal_place(cwd: Any) -> str:
    """Where a terminal sits, in words: the project's own folder is recorded as "."."""
    if cwd == ".":
        return "the project folder"
    return str(cwd) if cwd else "a project"


def terminals_source(manager: Any) -> Source:
    def read() -> list[Reason]:
        return [Reason(kind="terminal", id=str(session["id"]),
                       summary=f"Terminal '{session.get('title') or 'terminal'}' is open "
                               f"in {_terminal_place(session.get('cwd'))}")
                for session in manager.list() if session.get("running")]
    return read


def native_tools_source(interactive: Any, embedded: Any) -> Source:
    def read() -> list[Reason]:
        launches = []
        if interactive is not None:
            launches.extend(_snapshot(interactive._launches))
        if embedded is not None and getattr(embedded, "_launch", None) is not None:
            launches.append(embedded._launch)
        return [Reason(kind="native_tool", id=str(launch.id),
                       summary=f"{launch.tool} is open"
                               + (f" on {launch.path}" if getattr(launch, "path", None) else ""),
                       projectRoot=str(launch.projectRoot),
                       projectName=Path(launch.projectRoot).name or None,
                       descriptorPath=_descriptor_in(launch.projectRoot),
                       tool=str(launch.tool), path=getattr(launch, "path", None))
                for launch in launches if launch.status in ACTIVE_TOOL]
    return read


def runtime_setup_source(manager: Any) -> Source:
    """Setup is active while a run this process started is alive, or while the record says it is
    working and was updated recently (a run started by an earlier service, or by the elevated
    script, keeps writing the record). Reads the record file only: ``status()`` would ask WSL."""
    from nanomuckd.runtime.setup import ACTIVE_STATUSES, INTERRUPTED_AFTER, STEP_WORDS

    def read() -> list[Reason]:
        running = bool(manager._is_running())
        record, _ = manager._read_record()
        status = record.get("status")
        recent = False
        if status in ACTIVE_STATUSES:
            try:
                updated = datetime.fromisoformat(str(record.get("updatedAt")))
                updated = updated if updated.tzinfo else updated.replace(tzinfo=UTC)
                recent = datetime.now(UTC) - updated <= INTERRUPTED_AFTER
            except ValueError:
                recent = False
        if not running and not recent:
            return []
        return [Reason(kind="runtime_setup", id="runtime-setup",
                       summary="The Linux runtime setup is "
                               + STEP_WORDS.get(str(status), "working"))]
    return read


def manager_sources(
    *,
    job_managers: Callable[[], Iterable[Any]],
    install_jobs: Any = None,
    extra_job_managers: Iterable[Any] = (),
    pipelines: Any = None,
    test_lists: Any = None,
    experiments: Any = None,
    terminals: Any = None,
    interactive_tools: Any = None,
    embedded_tools: Any = None,
    installation_gate: Any = None,
    runtime_setup: Any = None,
    layout_starts: Callable[[], Iterable[str]] | None = None,
) -> dict[str, Source]:
    """The sources for the daemon's managers (app.py passes its own). ``install_jobs`` is also in
    ``job_managers()``; its jobs are reported as tool installations, not as jobs."""
    extra = tuple(extra_job_managers)
    sources: dict[str, Source] = {
        "jobs": jobs_source(lambda: (*job_managers(), *extra), skip=[install_jobs]),
    }
    if install_jobs is not None or installation_gate is not None:
        sources["tool installations"] = install_source(install_jobs, installation_gate)
    if pipelines is not None:
        sources["pipelines"] = pipelines_source(pipelines, test_lists)
    if test_lists is not None:
        sources["tests"] = tests_source(test_lists)
    if experiments is not None:
        sources["experiments"] = experiments_source(experiments)
    if terminals is not None:
        sources["terminals"] = terminals_source(terminals)
    if interactive_tools is not None or embedded_tools is not None:
        sources["native tools"] = native_tools_source(interactive_tools, embedded_tools)
    if runtime_setup is not None:
        sources["runtime setup"] = runtime_setup_source(runtime_setup)
    if layout_starts is not None:
        sources["layout starts"] = layout_starts_source(layout_starts)
    return sources
