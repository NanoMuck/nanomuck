"""NanoMuck asks once before it runs code from a project it did not make (project_trust.py).

Two written lists decide it: every route of the application is in exactly one of them, so a route
that is added later fails here until somebody has said whether it runs something of a project. The
gated ones are driven over HTTP: the refusal, with its code, and nothing started, then the same
request after the person's yes. No tool is started: doubles stand where a run would begin.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd import app as service
from nanomuckd import project_trust
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.experiments import ExperimentConflict
from nanomuckd.flows import FlowFailed
from nanomuckd.jobs import FlowJobManager, JobManager
from nanomuckd.models import RuntimeStatus
from nanomuckd.projects import ProjectError
from nanomuckd.projects.project_file import project_files
from nanomuckd.runtime.base import Runtime
from nanomuckd.targets import tt_repo_checks
from nanomuckd.targets.tt_export import ExportError
from test_token import all_routes

IDE = {"Origin": "http://tauri.localhost"}
TRUST = "/api/v1/projects/trust"
CODE = "project-not-trusted"
PAD_LEF = Path(__file__).parent / "fixtures" / "sky130_ef_io_interface.lef"

# ------------------------------------------------------------------------------- the two lists
#
# Routes that run something a project brought with it, or read it with a tool. Each has the
# template its request is tried with and what the request has besides ``descriptorPath``; ``root``
# marks the routes that know only the folder.

RUNS_PROJECT_CODE: dict[tuple[str, str], tuple[str, dict]] = {
    ("POST", "/api/v1/simulations"): ("counter", {}),
    ("POST", "/api/v1/test-lists"): ("counter", {}),
    ("POST", "/api/v1/simulations/spice"): ("sky130-ota", {}),
    ("POST", "/api/v1/engineering/rtl-lint"): ("counter", {}),
    ("POST", "/api/v1/engineering/digital"): ("digital-verification", {"mode": "formal"}),
    ("POST", "/api/v1/engineering/synth-stats"): ("counter", {}),
    ("POST", "/api/v1/scripts/run"): ("counter", {"script": "scripts/vectors.py"}),
    ("POST", "/api/v1/timing/sta"): ("counter", {
        "netlist": "n.v", "liberty": ["l.lib"], "sdc": "c.sdc", "top": "counter",
        "trustedInputs": True}),
    # Xschem reads the drawing, and Magic makes its parts.
    ("POST", "/api/v1/layout/start"): ("empty", {}),
    ("POST", "/api/v1/layout/verify"): ("sky130-ota", {}),
    ("POST", "/api/v1/layout/transient"): ("sky130-ota", {}),
    ("POST", "/api/v1/layout/rc-transient"): ("sky130-ota", {}),
    ("POST", "/api/v1/characterization/cace"): ("rc-transient", {}),
    ("POST", "/api/v1/characterization/monte-carlo"): ("sky130-ota", {}),
    ("POST", "/api/v1/characterization/conditions"): ("sky130-ota", {
        "choice": {"corners": ["tt"], "temperatures": [27]}}),
    ("POST", "/api/v1/signoff/run"): ("counter", {}),
    ("POST", "/api/v1/flows/asic"): ("counter", {}),
    ("POST", "/api/v1/pipelines"): ("counter", {}),
    ("POST", "/api/v1/experiments"): ("build-experiment", {
        "name": "Sweep", "workflow": "asic", "parameters": [{"id": "clock", "values": [10]}]}),
    ("POST", "/api/v1/experiments/{experiment_id}/resume"): ("build-experiment", {}),
    ("POST", "/api/v1/experiments/{experiment_id}/candidates/{candidate_id}/retry"):
        ("build-experiment", {}),
    ("POST", "/api/v1/targets/tinytapeout/repo-checks"): ("tt-counter", {}),
    ("POST", "/api/v1/tools/launch"): ("counter", {"root": "projectRoot", "tool": "klayout"}),
    ("POST", "/api/v1/tools/embedded"): ("counter", {"root": "projectRoot", "tool": "klayout"}),
    ("POST", "/api/v1/projects/schematic"): ("counter", {
        "root": "root", "path": "cell.sch", "runProjectCode": True}),
    # Only with a command: a plain terminal is the person's own shell.
    ("POST", "/api/v1/terminals"): ("counter", {"command": "make"}),
    # Yosys elaborates the project's RTL. Its script takes no command from the project
    # (test_chip_script_values.py), yet "looking at files runs nothing" has to stay true.
    ("GET", "/api/v1/chip/core-ports"): ("chip-padframe", {}),
    ("POST", "/api/v1/chip/plan"): ("chip-padframe", {}),
    ("POST", "/api/v1/projects/sdc-template"): ("digital-mux", {}),
}

# Routes that do not, with the reason.
RUNS_NO_PROJECT_CODE: dict[str, list[str]] = {
    "reads files or records, or answers from memory": [
        "GET /api/v1/activity",
        "GET /api/v1/characterization/conditions",
        "GET /api/v1/experiments",
        "GET /api/v1/experiments/catalogue",
        "GET /api/v1/experiments/{experiment_id}",
        "GET /api/v1/experiments/{experiment_id}/promotion",
        "GET /api/v1/gds/info",
        "GET /api/v1/gds/window",
        "GET /api/v1/health",
        "GET /api/v1/inference/lab",
        "GET /api/v1/inference/summary",
        "GET /api/v1/mixed/defaults",
        "GET /api/v1/jobs",
        "GET /api/v1/jobs/{job_id}",
        "GET /api/v1/jobs/{job_id}/artifacts/{artifact_path:path}",
        "HEAD /api/v1/jobs/{job_id}/artifacts/{artifact_path:path}",
        "GET /api/v1/jobs/{job_id}/compare",
        "GET /api/v1/jobs/{job_id}/evidence",
        "GET /api/v1/jobs/{job_id}/findings",
        "GET /api/v1/jobs/{job_id}/reached",
        "GET /api/v1/jobs/{job_id}/sim-events",
        "GET /api/v1/jobs/{job_id}/steps",
        "GET /api/v1/layout/start",  # whether a layout can begin from the drawing
        "GET /api/v1/microfabrication/coupon",
        "GET /api/v1/microfabrication/device",
        "GET /api/v1/microfabrication/measurements",
        "GET /api/v1/microfabrication/measurements/{dataset_id}",
        "GET /api/v1/microfabrication/measurements/{dataset_id}/raw",
        "GET /api/v1/microfabrication/profile",
        "GET /api/v1/microfabrication/properties/catalogue",
        # The MNT workbench computes and draws in the service itself; it starts no program.
        "GET /api/v1/mnt/calculators",
        "GET /api/v1/mnt/calculators/{calculator_id}/examples",
        "GET /api/v1/mnt/lab",
        "GET /api/v1/mnt/masks",
        "GET /api/v1/mnt/masks/library",
        "GET /api/v1/mnt/materials",
        "GET /api/v1/mnt/process",
        "GET /api/v1/mnt/process/kinds",
        "GET /api/v1/mnt/runs",
        "GET /api/v1/mnt/runs/{run_id}",
        "GET /api/v1/mnt/runs/{run_id}/print",
        "GET /api/v1/mnt/showcase",
        "GET /api/v1/pipelines",
        "GET /api/v1/pipelines/{run_id}",
        "GET /api/v1/test-lists",
        "GET /api/v1/projects/cross-probe",
        "GET /api/v1/projects/declared-files",
        "GET /api/v1/projects/file-uses",
        "GET /api/v1/projects/default-folder",
        "GET /api/v1/projects/location",
        "GET /api/v1/projects/drc-findings",
        "GET /api/v1/projects/earlier-runs",
        "GET /api/v1/projects/file",
        "GET /api/v1/projects/files",
        "GET /api/v1/projects/guide",
        "GET /api/v1/projects/hierarchy",
        "GET /api/v1/projects/latest-synthesis",
        "GET /api/v1/projects/modules",
        "GET /api/v1/projects/overview",
        "GET /api/v1/projects/portability",
        "GET /api/v1/projects/raw",
        "GET /api/v1/projects/reached",
        "HEAD /api/v1/projects/raw",
        "GET /api/v1/projects/search",
        "GET /api/v1/projects/trash",
        "GET /api/v1/projects/settings-schema",
        "GET /api/v1/projects/signoff",
        "GET /api/v1/projects/trust",
        "GET /api/v1/repair/plan",
        "GET /api/v1/runtime/wsl",
        "GET /api/v1/suite",
        "GET /api/v1/system/memory",
        "GET /api/v1/targets/tinytapeout",
        "GET /api/v1/targets/waferspace",
        "GET /api/v1/terminals",
        "GET /api/v1/toolchains/channels",
        "GET /api/v1/tools/embedded/{launch_id}",
        "GET /api/v1/tools/launch/{launch_id}",
        "GET /api/v1/updates/pair",
        "GET /api/v1/updates/settings",
        "GET /docs", "HEAD /docs", "GET /docs/oauth2-redirect", "HEAD /docs/oauth2-redirect",
        "GET /openapi.json", "HEAD /openapi.json", "GET /redoc", "HEAD /redoc",
        "POST /api/v1/engineering/timing-paths",
        "POST /api/v1/experiments/preview",
        "POST /api/v1/inference/check",
        "POST /api/v1/microfabrication/coupon/preview",
        "POST /api/v1/microfabrication/measurements/compare",
        "POST /api/v1/microfabrication/measurements/validate",
        "POST /api/v1/microfabrication/preview",
        "POST /api/v1/mnt/calculators/{calculator_id}",
        "POST /api/v1/mnt/masks/preview",
        "POST /api/v1/mnt/process/simulate",
        "POST /api/v1/projects/module-parameters",
        "POST /api/v1/projects/new-test",
        "POST /api/v1/toolchains/custom/verdict",
        "WEBSOCKET /ws/v1/events",
    ],
    "writes the person's change, a record or an export; starts nothing": [
        "POST /api/v1/ai/proposals",
        "POST /api/v1/ai/proposals/approve",
        "POST /api/v1/ai/proposals/reject",
        "POST /api/v1/diagnostics/export",
        "POST /api/v1/diagnostics/preview",
        "POST /api/v1/experiments/{experiment_id}/export",
        "POST /api/v1/experiments/{experiment_id}/promote",
        "POST /api/v1/inference/apply",
        "POST /api/v1/layout/block-files",  # copies what a finished check wrote; starts no tool
        "PUT /api/v1/microfabrication/coupon",
        "POST /api/v1/microfabrication/coupon/export",
        "PUT /api/v1/microfabrication/device",
        "POST /api/v1/microfabrication/export",
        "POST /api/v1/microfabrication/measurements/adopt-fit",
        "POST /api/v1/microfabrication/measurements/import",
        "POST /api/v1/microfabrication/profile",
        "PUT /api/v1/microfabrication/profile",
        # These two copy the edges of a recorded waveform into the project's own benches.
        "POST /api/v1/mixed/bridge-pwm",
        "POST /api/v1/mixed/signal-handoff",
        "PUT /api/v1/mnt/lab",
        "PUT /api/v1/mnt/masks",
        "POST /api/v1/mnt/masks/export",
        "POST /api/v1/mnt/masks/import",
        "POST /api/v1/mnt/materials/adopt",
        "POST /api/v1/mnt/process",
        "PUT /api/v1/mnt/process",
        "POST /api/v1/mnt/runs",
        "PUT /api/v1/mnt/runs/{run_id}/row",
        "PUT /api/v1/mnt/runs/{run_id}/title",
        "POST /api/v1/mnt/runs/{run_id}/trash",
        "POST /api/v1/pipelines/external-outcome",
        "POST /api/v1/projects",
        "POST /api/v1/projects/check",
        "PUT /api/v1/projects/file",
        "PUT /api/v1/projects/upload",  # stores the bytes and reads nothing in them
        "POST /api/v1/projects/file-ops",
        "POST /api/v1/projects/folder",
        "POST /api/v1/projects/handoff",
        "POST /api/v1/projects/import-proposal",  # reads names and texts, writes and starts nothing
        "POST /api/v1/projects/import-rtl",
        "POST /api/v1/projects/lock",
        "POST /api/v1/projects/lock/custom-run",
        "POST /api/v1/projects/open",
        "POST /api/v1/projects/port-timing",
        "POST /api/v1/projects/port-timing/file",
        "PUT /api/v1/projects/settings",
        "POST /api/v1/projects/timing-file",
        "POST /api/v1/projects/trust",
        "POST /api/v1/projects/waivers",
        "POST /api/v1/projects/waivers/remove",
        "POST /api/v1/submission/prepare",
        "PUT /api/v1/suite",
        "POST /api/v1/suite/export",
        "POST /api/v1/suite/import",
        "POST /api/v1/targets/tinytapeout/export",
        "POST /api/v1/updates/applying",
        "POST /api/v1/updates/applying/clear",
        "POST /api/v1/updates/last-check",
        "PUT /api/v1/updates/settings",
        # Re-reads the saved outputs of a finished build with the current rules; reruns nothing.
        "POST /api/v1/jobs/{job_id}/recheck",
    ],
    "stops, or talks to, something that was started with the person's yes": [
        "POST /api/v1/experiments/{experiment_id}/cancel",
        "POST /api/v1/experiments/{experiment_id}/candidates/{candidate_id}/cancel",
        "POST /api/v1/jobs/{job_id}/cancel",
        "POST /api/v1/jobs/{job_id}/start-now",
        "POST /api/v1/pipelines/{run_id}/cancel",
        "POST /api/v1/terminals/{terminal_id}/close",
        "POST /api/v1/test-lists/{list_id}/cancel",
        "POST /api/v1/tools/embedded/{launch_id}/probe",
        "POST /api/v1/tools/embedded/{launch_id}/stop",
        "POST /api/v1/tools/launch/{launch_id}/cancel",
        "WEBSOCKET /ws/v1/terminals/{terminal_id}",
    ],
    "asks another server, with the person's consent": [
        "POST /api/v1/ai/review",
        "POST /api/v1/targets/tinytapeout/github",
    ],
    "looks after the runtime itself: NanoMuck's own commands, nothing of a project": [
        "POST /api/v1/repair/run",
        "POST /api/v1/service/end",
        "POST /api/v1/service/window",
        "POST /api/v1/runtime/wsl/plan",
        "POST /api/v1/runtime/wsl/setup",
        "POST /api/v1/runtime/wsl/verify",
        "POST /api/v1/suite/available-versions",
        "POST /api/v1/suite/install",
        "POST /api/v1/suite/install-plan",
        "POST /api/v1/toolchains/activate",
        "POST /api/v1/toolchains/install",
        "POST /api/v1/toolchains/restore",
        # A link in the runtime's /tmp to a finished run, named by the job id.
        "POST /api/v1/jobs/{job_id}/debug-alias",
    ],
    # The executables come from the person's private bindings, never from the project, and a probe
    # starts in a folder of the service's own (test_project_code_isolation.py).
    "asks an installed tool for its version": [
        "GET /api/v1/flows/adapters",
        "GET /api/v1/pdks",
        "GET /api/v1/projects/lock",
        "GET /api/v1/readiness",
        "GET /api/v1/readiness/preflight",
        "GET /api/v1/toolchains",
        "GET /api/v1/tools",
        "GET /api/v1/tools/cace",
        "GET /api/v1/tools/layout",
        "GET /api/v1/tools/librelane",
        "GET /api/v1/tools/ngspice",
        "GET /api/v1/tools/post-layout",
        "GET /api/v1/tools/rc-transient",
        "GET /api/v1/tools/verilator",
        "GET /api/v1/tools/yosys",
        "POST /api/v1/suite/check",
    ],
    # LibreLane lists its own variables with NanoMuck's script, in a folder of the service's
    # own; the project says nothing but who asked.
    "reads LibreLane's catalogue of variables": [
        "GET /api/v1/flows/librelane/catalogue",
        "POST /api/v1/flows/librelane/validate-overrides",
    ],
    # awk lists the cells of a library file of the process; the project only picks its name from
    # the fixed table in pdks.py, and its own build reports are read as text.
    "lists the cells of the process's library": [
        "GET /api/v1/flows/cells",
    ],
}

#: The GET routes that start a process on a project nobody has trusted yet, and which one: the
#: windows ask for these by themselves. None of them reads the project (the reasons are above):
#: wsl.exe and powershell.exe describe this PC, git reads the app's or LibreLane's own checkout.
GET_STARTS_A_PROCESS = {
    "GET /api/v1/flows/cells": {"run awk"},
    "GET /api/v1/flows/librelane/catalogue": {"run bash"},
    "GET /api/v1/health": {"process git"},
    "GET /api/v1/projects/lock": {"run git"},
    "GET /api/v1/readiness": {"process wsl.exe"},
    "GET /api/v1/readiness/preflight": {"process wsl.exe", "process powershell.exe"},
    "GET /api/v1/repair/plan": {"process wsl.exe"},
    "GET /api/v1/runtime/wsl": {"process wsl.exe"},
    "GET /api/v1/toolchains": {"run git"},
}


def served() -> list[str]:
    found = []
    for path, route in all_routes():
        if path == "" or type(route).__name__ == "Mount":
            continue  # the window's own files
        methods = getattr(route, "methods", None) or {"WEBSOCKET"}
        found += [f"{method} {path}" for method in methods]
    return sorted(found)


def classified() -> list[str]:
    return sorted([f"{method} {path}" for method, path in RUNS_PROJECT_CODE]
                  + [route for routes in RUNS_NO_PROJECT_CODE.values() for route in routes])


def test_every_route_is_in_exactly_one_of_the_two_lists() -> None:
    listed = classified()
    assert len(listed) == len(set(listed)), sorted({r for r in listed if listed.count(r) > 1})
    assert [route for route in served() if route not in listed] == [], \
        "say whether these run something of a project (RUNS_PROJECT_CODE) or not, and why"
    assert [route for route in listed if route not in served()] == [], "routes that are gone"


def test_a_route_that_is_added_later_has_to_be_classified() -> None:
    before = served()
    service.app.add_api_route("/api/v1/brand-new-run", lambda: None, methods=["GET", "POST"])
    try:
        new = [route for route in served() if route not in classified()]
    finally:
        added = service.app.router.routes.pop()
        assert added.path == "/api/v1/brand-new-run"
    assert new == ["GET /api/v1/brand-new-run", "POST /api/v1/brand-new-run"]
    assert served() == before


# ------------------------------------------------------------------------ doubles and projects


class SpyRuntime(Runtime):
    """A ready runtime that writes down what would have run, and runs nothing."""

    def __init__(self, started: list[str]) -> None:
        self.started = started

    def status(self) -> RuntimeStatus:
        return RuntimeStatus(type="wsl", status="available", detail="test double")

    def default_pdk_root(self) -> str:
        return "/pdks"

    async def tool_version(self, executable: str) -> str:
        return f"{executable} 1.0"

    async def path_is_file(self, path: str) -> bool:
        return True

    async def path_is_dir(self, path: str) -> bool:
        return True

    async def read_text(self, path: str, limit: int = 65536) -> str | None:
        return PAD_LEF.read_text(encoding="utf-8") if path.endswith(".lef") else None

    async def run(self, command, cwd, on_output, cancel):
        self.started.append(f"run {command[0]}")
        raise ProjectError("test double")

    async def spawn(self, command, cwd):
        self.started.append(f"spawn {command[0]}")
        raise ProjectError("test double")


@pytest.fixture
def started(monkeypatch) -> list[str]:
    """Everything that would have been started, in order. Each double stops the request there."""
    log: list[str] = []

    def stop(target, name: str, error: Exception) -> None:
        async def double(*_args, **_options):
            log.append(name)
            raise error

        monkeypatch.setattr(target, name.rsplit(".", 1)[-1], double)

    stop(JobManager, "JobManager.create_simulation", SimulationFailed("test double"))
    stop(FlowJobManager, "FlowJobManager.create", FlowFailed("test double"))
    stop(service.pipelines, "pipelines.start", FlowFailed("test double"))
    stop(service.test_lists, "test_lists.start", SimulationFailed("test double"))
    for action in ("create", "resume", "retry"):
        stop(service.experiments, f"experiments.{action}", ExperimentConflict("test double"))
    stop(service.interactive_tools, "interactive_tools.launch", ProjectError("test double"))
    stop(service.embedded_tools, "embedded_tools.launch", ProjectError("test double"))
    stop(service.terminals, "terminals.create", ProjectError("test double"))
    stop(tt_repo_checks, "tt_repo_checks.run_repo_checks", ExportError("test double"))
    monkeypatch.setattr(service.runtime, "delegate", SpyRuntime(log))

    async def no_process(*command, **_options):
        log.append(f"process {command[0]}")
        raise FileNotFoundError("test double")

    class NoProcess:
        def __init__(self, command, *_args, **_options) -> None:
            log.append(f"process {command if isinstance(command, str) else command[0]}")
            raise FileNotFoundError("test double")

    monkeypatch.setattr(asyncio, "create_subprocess_exec", no_process)
    monkeypatch.setattr(subprocess, "Popen", NoProcess)
    return log


@pytest.fixture
def client() -> TestClient:
    return TestClient(service.app, headers=IDE)


def received(folder: Path, template: str = "counter"):
    """A project that somebody else made: on the disk, and not through POST /api/v1/projects."""
    parent = folder / "von Jürgen O'Brien"
    parent.mkdir(exist_ok=True)
    project = service.projects.create(str(parent), "Received", template)
    root = Path(project.root)
    (root / "scripts").mkdir(exist_ok=True)
    (root / "scripts" / "vectors.py").write_text("print('ran')\n", encoding="utf-8")
    (root / "cell.sch").write_text("v {xschem version=3.4.4}\n", encoding="utf-8")
    if template == "counter":
        descriptor = {**project.descriptor, "signoff": {
            "target": "t", "ruleReference": "r", "requiredChecks": ["drc"],
            "checks": [{"id": "drc", "label": "DRC", "command": ["python3", "evil.py"],
                        "passPattern": "ok"}]}}
        descriptor["asic"] = {key: value for key, value in project.descriptor["asic"].items()
                              if key != "sdc"}
        project = service.projects.replace_descriptor(project, descriptor)
    if template == "empty":  # a drawing whose layout is not begun
        project = service.projects.replace_descriptor(project, {
            **project.descriptor, "layout": {
                "engine": "magic", "source": "layout/cell.mag", "cell": "cell", "pdk": "sky130A",
                "reference": {"spice": "cell.sch", "cell": "cell"}}})
    return project


def send(client: TestClient, route: tuple[str, str], project):
    method, path = route
    extra = dict(RUNS_PROJECT_CODE[route][1])
    folder_field = extra.pop("root", None)
    target = {folder_field: project.root} if folder_field \
        else {"descriptorPath": project.descriptorPath}
    path = re.sub(r"\{[^}]+\}", "exp-0123456789ab", path)
    if method == "GET":
        return client.get(path, params={**target, **extra})
    return client.request(method, path, json={**target, **extra})


def files(root: str) -> dict[str, int]:
    return {str(path): path.stat().st_mtime_ns for path in Path(root).rglob("*")}


# --------------------------------------------------------------------- what a gated route does


@pytest.mark.parametrize("route", RUNS_PROJECT_CODE, ids=" ".join)
def test_nothing_starts_before_the_yes_and_the_same_request_starts_after_it(
    route, tmp_path: Path, client: TestClient, started: list[str],
) -> None:
    project = received(tmp_path, RUNS_PROJECT_CODE[route][0])
    before = files(project.root)

    refused = send(client, route, project)
    assert refused.status_code == 409, refused.text
    answer = refused.json()
    assert answer["code"] == CODE
    assert answer["detail"] == project_trust.NOT_TRUSTED
    assert (answer["root"], answer["name"], answer["descriptorPath"]) == (
        project.root, "Received", project.descriptorPath)
    # The installed window is another origin than the service: without this it cannot read the code.
    assert refused.headers["access-control-allow-origin"] == IDE["Origin"]
    # No job, no process, no run folder, no experiment record, no preview.
    assert started == []
    assert files(project.root) == before

    said = client.post(TRUST, json={"root": answer["root"]})
    assert said.status_code == 200 and said.json()["how"] == "asked", said.text
    again = send(client, route, project)
    assert "code" not in again.json(), again.text
    assert started, f"the request never reached a run: {again.text}"


def test_a_terminal_without_a_command_is_the_persons_own_shell(
    tmp_path: Path, client: TestClient, started: list[str],
) -> None:
    project = received(tmp_path)
    client.post("/api/v1/terminals", json={"descriptorPath": project.descriptorPath})
    assert started == ["terminals.create"]


def test_a_routes_own_question_stays_after_the_yes(
    tmp_path: Path, client: TestClient, started: list[str],
) -> None:
    project = received(tmp_path)
    project_trust.record_trust(project.root, "asked")
    drawn = client.post("/api/v1/projects/schematic",
                        json={"root": project.root, "path": "cell.sch"})
    assert drawn.status_code == 409
    assert drawn.json()["detail"] == service.XSCHEM_RUNS_PROJECT_CODE
    timing = client.post("/api/v1/timing/sta", json={
        "descriptorPath": project.descriptorPath, "netlist": "n.v", "liberty": ["l.lib"],
        "sdc": "c.sdc", "top": "counter"})
    assert "Approve trusted SDC/Tcl inputs" in timing.json()["detail"]
    assert started == []


def test_a_folder_that_is_not_there_keeps_its_own_message(
    tmp_path: Path, client: TestClient, started: list[str],
) -> None:
    answer = client.post("/api/v1/tools/launch", json={
        "tool": "klayout", "projectRoot": str(tmp_path / "gone")})
    assert answer.status_code == 409 and "code" not in answer.json()
    assert started == []


GET_PARAMETERS = {
    "path": "src/counter.sv", "signal": "clk", "query": "counter", "jobId": "asic-0123456789ab",
    "other": "asic-0123456789ab", "candidateId": "baseline", "x0": 0, "y0": 0, "x1": 1, "y1": 1,
    "view": "synthesis", "refresh": "true"}


def test_no_listed_get_route_reaches_a_run_or_a_process(
    tmp_path: Path, started: list[str],
) -> None:
    """The views ask for these by themselves, on a project nobody has trusted yet.

    What this does not show: the ids and file names are made up, so the routes about one job, run,
    experiment, GDS file or data set refuse the request before they do any work, and the POST and
    PUT routes of the second list are not sent at all. Those were classified by reading them."""
    client = TestClient(service.app, raise_server_exceptions=False)  # the double's own error
    project = received(tmp_path, "chip-padframe")
    reached = {}
    for route in served():
        method, path = route.split(" ", 1)
        if method != "GET" or (method, path) in RUNS_PROJECT_CODE:
            continue
        started.clear()
        concrete = path.replace("{job_id}", "asic-0123456789ab")
        concrete = re.sub(r"\{[^}]+\}", "x", concrete)
        client.get(concrete, params={
            **GET_PARAMETERS, "descriptorPath": project.descriptorPath, "root": project.root})
        if started:
            reached[route] = sorted(set(started))
    assert "GET /api/v1/flows/librelane/catalogue" in reached  # the doubles do see a run
    assert {route: set(what) - GET_STARTS_A_PROCESS.get(route, set())
            for route, what in reached.items()
            if set(what) - GET_STARTS_A_PROCESS.get(route, set())} == {}


# ---------------------------------------------------------------------------- the two new routes


def trusted(client: TestClient, project) -> dict:
    answer = client.get(TRUST, params={"descriptorPath": project.descriptorPath})
    assert answer.status_code == 200
    assert answer.json() == client.get(TRUST, params={"root": project.root}).json()
    return answer.json()


def test_the_question_is_asked_once_and_the_answer_can_be_read(tmp_path, client) -> None:
    project = received(tmp_path)
    assert trusted(client, project) == {"trusted": False, "how": None, "at": None}
    said = client.post(TRUST, json={"descriptorPath": project.descriptorPath}).json()
    assert said["trusted"] is True and said["how"] == "asked"
    assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", said["at"])
    assert trusted(client, project) == said


def test_only_the_ide_can_say_yes_and_only_as_json(tmp_path, client) -> None:
    project = received(tmp_path)
    body = {"descriptorPath": project.descriptorPath}
    plain = TestClient(service.app)
    assert plain.post(TRUST, json=body).status_code == 403
    assert plain.post(TRUST, json=body, headers={"Origin": "https://example.com"}).status_code \
        == 403
    for kind in ("text/plain", "application/x-www-form-urlencoded", "application/vnd.x+json"):
        answer = client.post(TRUST, content=json.dumps(body), headers={"Content-Type": kind})
        assert answer.status_code in (415, 422), kind
    assert trusted(client, project)["trusted"] is False


def test_a_yes_needs_a_project(tmp_path, client) -> None:
    (tmp_path / "empty").mkdir()
    for body in ({}, {"root": str(tmp_path / "empty")}, {"root": str(tmp_path / "gone")},
                 {"descriptorPath": str(tmp_path / "gone.sbproj")}):
        assert client.post(TRUST, json=body).status_code == 400, body


def test_a_yes_that_cannot_be_saved_is_said_and_starts_nothing(
    tmp_path, client, started, monkeypatch,
) -> None:
    project = received(tmp_path)
    blocked = tmp_path / "settings-is-a-file"
    blocked.write_text("", encoding="utf-8")
    monkeypatch.setenv("NANOMUCK_SETTINGS_DIR", str(blocked))
    said = client.post(TRUST, json={"descriptorPath": project.descriptorPath})
    assert said.status_code == 500
    assert said.json()["detail"].startswith("Nothing was started: your answer could not be saved")
    refused = client.post("/api/v1/simulations", json={"descriptorPath": project.descriptorPath})
    assert refused.json()["code"] == CODE and started == []


# --------------------------------------------------------------------------- who is trusted


def simulate(client: TestClient, project) -> dict:
    path = project["descriptorPath"] if isinstance(project, dict) else project.descriptorPath
    return client.post("/api/v1/simulations", json={"descriptorPath": path}).json()


def create(client: TestClient, parent: Path, name: str = "Counter Lab") -> dict:
    made = client.post("/api/v1/projects", json={
        "parentPath": str(parent), "name": name, "template": "counter"})
    assert made.status_code == 201, made.text
    return made.json()


def import_own_rtl(client: TestClient, root: str, name: str = "Imported") -> dict:
    made = client.post("/api/v1/projects/import-rtl", json={
        "root": root, "name": name, "top": "counter", "sources": ["src/counter.sv"]})
    assert made.status_code == 201, made.text
    return made.json()


def shared_zip(client: TestClient, project: dict) -> str:
    exported = client.post("/api/v1/suite/export", json={
        "descriptorPath": project["descriptorPath"], "acknowledged": True,
        "files": [Path(project["descriptorPath"]).name, "src/counter.sv", "tb/counter_tb.sv"]})
    assert exported.status_code == 200, exported.text
    return str(Path(project["root"]) / exported.json()["path"])


def test_a_project_from_a_template_is_never_asked_about(tmp_path, client, started) -> None:
    project = create(client, tmp_path)
    assert simulate(client, project) == {"detail": "test double"}
    assert started == ["JobManager.create_simulation"]
    state = client.get(TRUST, params={"descriptorPath": project["descriptorPath"]}).json()
    assert state["trusted"] is True and state["how"] == "created"


def test_an_imported_zip_and_imported_rtl_are_asked_about(tmp_path, client, started) -> None:
    mine = create(client, tmp_path)
    archive = shared_zip(client, mine)
    theirs = client.post("/api/v1/suite/import", json={
        "archivePath": archive, "destination": str(tmp_path / "From grace")})
    assert theirs.status_code == 200, theirs.text
    assert simulate(client, theirs.json())["code"] == CODE

    rtl = tmp_path / "rtl"
    (rtl / "src").mkdir(parents=True)
    shutil.copy(Path(mine["root"]) / "src" / "counter.sv", rtl / "src")
    assert simulate(client, import_own_rtl(client, str(rtl)))["code"] == CODE
    assert started == []


def test_importing_into_a_trusted_folder_asks_again(tmp_path, client, started) -> None:
    """The folder is the same one: only removing its record makes the question come back."""
    mine = create(client, tmp_path)
    imported = import_own_rtl(client, mine["root"])
    assert simulate(client, imported)["code"] == CODE and started == []


def assert_refused_and_still_trusted(client, started, mine: dict, path: str, body: dict) -> None:
    before = client.get(TRUST, params={"root": mine["root"]}).json()
    record, written = project_trust.record_path(mine["root"]), files(mine["root"])
    saved = record.read_bytes()
    refused = client.post(path, json=body)
    assert refused.status_code == 400, refused.text
    assert files(mine["root"]) == written
    assert record.read_bytes() == saved
    assert client.get(TRUST, params={"root": mine["root"]}).json() == before
    assert before["trusted"] is True and before["how"] == "created"
    assert simulate(client, mine) == {"detail": "test double"}
    assert started == ["JobManager.create_simulation"]


def test_a_zip_refused_because_the_folder_is_there_keeps_its_trust(
    tmp_path, client, started,
) -> None:
    """A whole ZIP, and the folder of a project of the person's own typed as its destination."""
    mine = create(client, tmp_path)
    assert_refused_and_still_trusted(client, started, mine, "/api/v1/suite/import", {
        "archivePath": shared_zip(client, mine), "destination": mine["root"]})


@pytest.mark.parametrize("wrong", [
    {"sources": ["src/typo.sv"]},           # the first check on the files
    {"includeDirs": ["includes"]},          # a later one
    {"clockPort": "clk"},                   # a clock without a period
    {"defines": {"INJECT": "1;exec"}},      # the last one, on the whole descriptor
    {"name": "Counter Lab"},                # its own project file is never overwritten
], ids=lambda wrong: next(iter(wrong)))
def test_a_refused_rtl_import_keeps_the_trust_of_the_folder(
    wrong, tmp_path, client, started,
) -> None:
    mine = create(client, tmp_path)
    assert_refused_and_still_trusted(client, started, mine, "/api/v1/projects/import-rtl", {
        "root": mine["root"], "name": "Imported", "top": "counter",
        "sources": ["src/counter.sv"], **wrong})


def test_a_zip_at_the_path_of_a_deleted_project_asks_again(tmp_path, client, started) -> None:
    mine = create(client, tmp_path)
    archive = shutil.copy(shared_zip(client, mine), tmp_path / "shared.zip")
    record = project_trust.record_path(mine["root"])
    assert record.is_file()
    shutil.rmtree(mine["root"])
    theirs = client.post("/api/v1/suite/import", json={
        "archivePath": str(archive), "destination": mine["root"]})
    assert theirs.status_code == 200, theirs.text
    assert not record.exists()
    assert simulate(client, theirs.json())["code"] == CODE and started == []


def test_another_folder_at_the_same_path_asks_again(tmp_path, client, started) -> None:
    """Deleted and copied back in Explorer: NanoMuck is not told, the folder's identity is."""
    mine = create(client, tmp_path)
    aside = shutil.copytree(mine["root"], tmp_path / "aside")
    if os.name == "nt":
        shutil.rmtree(mine["root"])
    else:  # Linux may give the number of a deleted folder to the next one, and tells no birth time
        Path(mine["root"]).rename(tmp_path / "the first one")
    shutil.copytree(aside, mine["root"])
    assert simulate(client, mine)["code"] == CODE and started == []


def test_a_moved_or_copied_project_asks_again_and_moving_back_does_not(
    tmp_path, client, started,
) -> None:
    mine = create(client, tmp_path)
    root, name = Path(mine["root"]), Path(mine["descriptorPath"]).name
    copied = shutil.copytree(root, tmp_path / "copy")
    assert simulate(client, {"descriptorPath": str(Path(copied) / name)})["code"] == CODE
    moved = root.rename(tmp_path / "Umbenannt für ada")
    assert simulate(client, {"descriptorPath": str(moved / name)})["code"] == CODE
    assert started == []
    moved.rename(root)
    assert simulate(client, mine) == {"detail": "test double"}


def test_a_record_that_came_with_the_project_is_ignored(tmp_path, client, started) -> None:
    mine = create(client, tmp_path)
    record = project_trust.record_path(mine["root"])
    project = received(tmp_path)
    own = json.dumps({**json.loads(record.read_text(encoding="utf-8")), "root": project.root,
                      "folder": project_trust.folder_identity(project.root)})
    name = project_trust.record_path(project.root).name
    for folder in (".", ".wafersmith", ".wafersmith/local"):
        target = Path(project.root) / folder / "project-trust"
        target.mkdir(parents=True)
        (target / name).write_text(own, encoding="utf-8")
    assert simulate(client, project)["code"] == CODE and started == []


def test_only_a_whole_record_of_this_folder_counts(tmp_path, client) -> None:
    project = received(tmp_path)
    project_trust.record_trust(project.root, "asked")
    path = project_trust.record_path(project.root)
    good = json.loads(path.read_text(encoding="utf-8"))
    assert project_trust.trust_of(project.root) == good
    other = {"index": good["folder"]["index"] + 1, "created": good["folder"]["created"]}
    later = {"index": good["folder"]["index"], "created": good["folder"]["created"] + 100}
    for text in ("", "{", "[]", "null", "\x00", json.dumps({**good, "schemaVersion": 2}),
                 json.dumps({**good, "how": "switch"}), json.dumps({**good, "root": "C:\\x"}),
                 json.dumps({**good, "folder": other}), json.dumps({**good, "folder": later}),
                 json.dumps({k: v for k, v in good.items() if k != "folder"})):
        path.write_text(text, encoding="utf-8")
        assert project_trust.trust_of(project.root) is None, text
    path.write_bytes(b"\xff\xfe\x00")
    assert project_trust.trust_of(project.root) is None
    path.unlink()
    path.mkdir()  # unreadable as a file
    assert project_trust.trust_of(project.root) is None


def test_a_project_is_created_even_when_the_record_cannot_be_written(
    tmp_path, client, started, monkeypatch,
) -> None:
    blocked = tmp_path / "settings-is-a-file"
    blocked.write_text("", encoding="utf-8")
    monkeypatch.setenv("NANOMUCK_SETTINGS_DIR", str(blocked))
    made = create(client, tmp_path)
    assert Path(made["descriptorPath"]).is_file()
    assert simulate(client, made)["code"] == CODE and started == []


def test_an_old_record_that_cannot_be_removed_stops_the_import(tmp_path, client) -> None:
    mine = create(client, tmp_path)
    record = project_trust.record_path(mine["root"])
    record.unlink()
    record.mkdir()  # cannot be removed as a file
    answer = client.post("/api/v1/projects/import-rtl", json={
        "root": mine["root"], "name": "Imported", "top": "counter",
        "sources": ["src/counter.sv"]})
    assert answer.status_code == 400
    assert project_files(mine["root"]) == [Path(mine["descriptorPath"])]


# ----------------------------------------------------------------------------- the rule itself


def test_the_records_of_the_tests_stay_in_the_temporary_folder(tmp_path) -> None:
    temporary = Path(tempfile.gettempdir()).resolve()
    assert project_trust.record_path(tmp_path).is_relative_to(temporary)
    assert project_trust.record_path(tmp_path).parent.name == "project-trust"


def test_the_refusal_is_no_relative_of_the_errors_that_the_routes_turn_into_other_answers() -> None:
    assert project_trust.ProjectNotTrusted.__mro__ == (
        project_trust.ProjectNotTrusted, Exception, BaseException, object)


def test_no_variable_switches_the_question_off() -> None:
    for name in ("project_trust.py", "project_trust_api.py"):
        source = (Path(project_trust.__file__).parent / name).read_text(encoding="utf-8")
        assert "environ" not in source and "getenv" not in source, name
