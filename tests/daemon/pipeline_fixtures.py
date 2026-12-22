"""Run records written the way LibreLane 3.0.14 leaves them (step directories with state_out.json
only for finished steps, flow.log, final views) for the pipeline tests and for the browser tests
(scripts/make_pipeline_fixture.py). No EDA tools are involved."""

from __future__ import annotations

import json
import shutil
from datetime import UTC, datetime, timedelta
from pathlib import Path

from nanomuckd import freshness
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectService

TINY_GDS = Path(__file__).parents[2] / "app" / "e2e" / "fixtures" / "tiny.gds"

# A representative slice of LibreLane 3.0.14's Classic flow, in order.
SLUGS = [
    "verilator-lint", "checker-linterrors", "yosys-synthesis", "checker-yosyssynthchecks",
    "openroad-checksdcfiles", "openroad-staprepnr", "openroad-floorplan",
    "openroad-generatepdn", "checker-powergridviolations", "openroad-globalplacement",
    "openroad-detailedplacement", "openroad-cts", "openroad-globalrouting",
    "openroad-detailedrouting", "checker-trdrc", "openroad-stapostpnr", "magic-streamout",
    "magic-drc", "netgen-lvs", "checker-lvs", "checker-setupviolations",
    "misc-reportmanufacturability",
]
CLASSIC_STAGES = [
    ("lint", "RTL & lint"), ("synthesis", "Synthesis"), ("floorplan", "Floorplan"),
    ("pdn", "Power network"), ("placement", "Placement"), ("cts", "Clock tree"),
    ("routing", "Routing"), ("sta", "Timing analysis"), ("drc_lvs", "DRC & LVS"),
    ("gds", "GDSII"),
]
PASSING = [
    {"id": "route_drc", "label": "Routing DRC", "status": "passed", "required": True,
     "detail": "0 findings.", "step": "OpenROAD.DetailedRouting"},
    {"id": "lvs", "label": "LVS", "status": "passed", "required": True,
     "detail": "0 findings.", "step": "Netgen.LVS"},
    {"id": "setup", "label": "Setup timing", "status": "passed", "required": True,
     "detail": "Met at all 9 corners.", "step": "OpenROAD.STAPostPNR"},
    {"id": "constraints", "label": "Timing constraints", "status": "review", "required": True,
     "detail": "Complete, but generic: no project SDC.", "step": "OpenROAD.CheckSDCFiles"},
]
T0 = datetime(2026, 11, 20, 12, 0, tzinfo=UTC)


def stamp(minutes: int) -> str:
    return (T0 + timedelta(minutes=minutes)).isoformat()


def new_project(tmp_path: Path, template: str = "counter") -> tuple[ProjectService, ProjectInfo]:
    """A project without a timing file of its own: its inputs stage reads "review"."""
    projects = ProjectService()
    project = projects.create(str(tmp_path), "p", template)
    path = Path(project.descriptorPath)
    descriptor = json.loads(path.read_text(encoding="utf-8"))
    if descriptor.get("asic", {}).pop("sdc", None):
        path.write_text(json.dumps(descriptor), encoding="utf-8")
        project = projects.open(str(path))
    return projects, project


def write_job(projects: ProjectService, project: ProjectInfo, job_id: str, *, minutes: int = 0,
              kind: str = "asic_flow", status: str = "succeeded", stage: str = "gds",
              evidence: dict | None = None, error: str | None = None,
              stage_status: str = "success", tools: dict | None = None,
              options: dict | None = None, artifacts: list | None = None) -> Path:
    job = {
        "id": job_id, "kind": kind, "projectRoot": project.root, "projectName": "p",
        "status": status, "stage": stage, "createdAt": stamp(minutes),
        "startedAt": stamp(minutes), "completedAt": stamp(minutes + 1),
        "commands": [["librelane", "--flow", "Classic", "config.json"]],
        "toolVersions": tools if tools is not None else {
            "librelane": "LibreLane v3.0.14", "yosys": "Yosys 0.62",
            "pdk": "sky130A open_pdks 8afc8346a57f (matches the LibreLane pin)"},
        "inputFingerprint": projects.input_fingerprint(project),
        "settingsDigest": freshness.settings_digest(project.descriptor, kind),
        "logs": [], "artifacts": artifacts or [],
        "stages": ([{"id": s, "label": label, "status": stage_status,
                     "startedAt": stamp(minutes), "completedAt": stamp(minutes + 1)}
                    for s, label in CLASSIC_STAGES] if kind == "asic_flow" else []),
        "error": error, "runOptions": options, "buildEvidence": evidence,
    }
    path = Path(project.root) / ".wafersmith" / "runs" / job_id / "job.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(job, indent=2), encoding="utf-8")
    return path


def write_run(project: ProjectInfo, job_id: str, *, upto: int | None = None,
              broken: str | None = None, flow_log: str = "", gds: bool = True,
              slow: float = 1.5) -> Path:
    """Step directories as LibreLane leaves them: state_out.json only for finished steps."""
    run = (Path(project.root) / ".wafersmith" / "runs" / job_id / "design" / "runs" / job_id)
    for index, slug in enumerate(SLUGS[:upto], start=1):
        step = run / f"{index:02d}-{slug}"
        (step / "reports").mkdir(parents=True)
        (step / "config.json").write_text("{}", encoding="utf-8")
        (step / "runtime.txt").write_text(f"00:00:0{slow:.3f}\n", encoding="utf-8")
        (step / "reports" / f"{slug}.rpt").write_text("report", encoding="utf-8")
        if slug != broken:
            metrics = {"design__instance__count": 26 + index, "timing__setup__ws": 5.4}
            (step / "state_out.json").write_text(json.dumps({"metrics": metrics}),
                                                 encoding="utf-8")
    if broken:
        (run / "flow.log").write_text(flow_log, encoding="utf-8")
    if gds:
        final = run / "final"
        (final / "gds").mkdir(parents=True)
        shutil.copy(TINY_GDS, final / "gds" / "counter.gds")
        (final / "metrics.json").write_text(json.dumps({"design__die__area": 10000.0}),
                                            encoding="utf-8")
    return run


def evidence(checks: list[dict], accepted: bool = True) -> dict:
    return {"accepted": accepted, "policy": "fail-closed", "checks": checks,
            "scope": "fabrication"}


def stage_map(record: dict) -> dict[str, dict]:
    return {stage["id"]: stage for stage in record["stages"]}
