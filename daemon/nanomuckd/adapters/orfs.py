"""OpenROAD-flow-scripts adapter for ASAP7, a predictive (learning-only) 7 nm node.

ASAP7 is not in LibreLane or ciel; ORFS is its maintained open flow. This adapter runs the
ORFS stages (synth, floorplan, place, cts, route, finish) on the project's RTL with the
OpenROAD/Yosys/KLayout of the managed runtime, ORFS pinned to the revision whose OpenROAD
matches LibreLane 3.0.14's (``runtime/linux/orfs-run.sh``).

Evidence is deliberately modest: ASAP7 has no foundry, so a build is never fit for
fabrication; routing DRC and timing are reported from ORFS's metrics, while signoff DRC,
LVS and the equivalence check are recorded as not performed.
"""

from __future__ import annotations

import asyncio
import json
import shutil
from collections.abc import Awaitable, Callable
from pathlib import Path

from nanomuckd.build_evidence import no_registers, timed_slack, untimed
from nanomuckd.flows import FlowAdapter, FlowFailed
from nanomuckd.models import (
    BuildCheck,
    BuildEvidence,
    FlowAdapterStatus,
    FlowMetrics,
    Job,
    JobArtifact,
    ProjectInfo,
)
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import Runtime
from nanomuckd.runtime.base import stops_with_run
from nanomuckd.targets import tt_carry
from nanomuckd.targets.tinytapeout import runtime_script
from nanomuckd.tool_ready import tool_status

ORFS_COMMIT = "a0baaefbb57b81d5be93d47a0bbf876a87effc4c"
SCRIPT = "orfs-run.sh"
NICKNAME = "nanomuck"  # ORFS names results/logs/reports after DESIGN_NICKNAME
STAGES = [
    ("synthesis", "synth", "Synthesis"),
    ("floorplan", "floorplan", "Floorplan"),
    ("placement", "place", "Placement"),
    ("cts", "cts", "Clock tree"),
    ("routing", "route", "Routing"),
    ("gds", "finish", "Finish & GDSII"),
]
POLICY = ("ASAP7 is a predictive learning PDK: results are model estimates and are never "
          "accepted for fabrication. Routing DRC and timing come from OpenROAD-flow-scripts; "
          "signoff DRC, LVS and equivalence are not performed.")


class OrfsAdapter(FlowAdapter):
    id = "orfs"
    name = "OpenROAD-flow-scripts (ASAP7, learning only)"

    def __init__(self, runtime: Runtime, projects: ProjectService) -> None:
        self.runtime = runtime
        self.projects = projects

    async def probe(self, pdk: str, scl: str) -> FlowAdapterStatus:
        tool = await tool_status(self.runtime, "openroad", "")
        version = tool.version if tool.available else None
        supported = pdk == "asap7"
        if not supported:
            detail = "The ORFS adapter builds the ASAP7 learning node only."
        elif not version:
            detail = tool.detail
        else:
            detail = (f"OpenROAD ready; ORFS {ORFS_COMMIT[:7]} and the ASAP7 platform are "
                      "fetched on first use. ASAP7 is predictive: learning only, no fab.")
        return FlowAdapterStatus(
            id=self.id, name=self.name, available=bool(version and supported),
            toolAvailable=version is not None, pdkAvailable=supported, version=version,
            state=tool.state if supported else None,
            detail=detail, pdk=pdk, scl=scl, pdkRoot="/opt/siliconbench/sources/orfs")

    @staticmethod
    def config_mk(descriptor: dict) -> str:
        design, asic = descriptor["design"], descriptor["asic"]
        tuning = asic.get("tuning") or {}
        lines = [
            "# Written by NanoMuck for OpenROAD-flow-scripts (ASAP7, learning only).",
            f"export DESIGN_NAME = {design['top']}",
            "export PLATFORM = asap7",
            f"export DESIGN_NICKNAME = {NICKNAME}",
            "export VERILOG_FILES = " + " ".join(f"$(dir $(DESIGN_CONFIG))src/{Path(p).name}"
                                                  for p in design["sources"]),
            "export SDC_FILE = $(dir $(DESIGN_CONFIG))constraint.sdc",
            f"export CORE_UTILIZATION = {tuning.get('FP_CORE_UTIL', 40)}",
            f"export PLACE_DENSITY = {tuning.get('PL_TARGET_DENSITY_PCT', 60) / 100:.2f}",
        ]
        return "\n".join(lines) + "\n"

    @staticmethod
    def constraint_sdc(descriptor: dict) -> str:
        """ASAP7 libraries use picoseconds."""
        clock = descriptor["asic"]["clock"]
        period_ps = clock["periodNs"] * 1000
        return (f"current_design {descriptor['design']['top']}\n"
                f"set clk_period {period_ps:g}\n"
                f"create_clock -name {clock['port']} -period $clk_period "
                f"[get_ports {clock['port']}]\n"
                f"set non_clock_inputs [all_inputs -no_clocks]\n"
                f"set_input_delay [expr $clk_period * 0.2] -clock {clock['port']} "
                f"$non_clock_inputs\n"
                f"set_output_delay [expr $clk_period * 0.2] -clock {clock['port']} "
                f"[all_outputs]\n")

    @stops_with_run
    async def run(self, job: Job, project: ProjectInfo, cancel: asyncio.Event,
                  on_stage: Callable[[str, str], Awaitable[None]],
                  on_log: Callable[[str], Awaitable[None]]) -> None:
        descriptor = project.descriptor
        if descriptor["asic"]["pdk"] != "asap7":
            raise FlowFailed("The ORFS adapter builds ASAP7 only", category="configuration")
        root = Path(project.root)
        design_dir = root / ".wafersmith" / "runs" / job.id / "design"
        (design_dir / "src").mkdir(parents=True, exist_ok=True)
        for relative in descriptor["design"]["sources"]:
            source = self.projects._inside_root(project.root, relative)  # noqa: SLF001
            if not source.is_file():
                raise FlowFailed(f"ASIC input does not exist: {relative}",
                                 category="configuration")
            shutil.copy2(source, design_dir / "src" / source.name)
        folder = tt_carry.SourceFolder(descriptor["design"]["sources"], reserved=())
        left_out: list[str] = []
        try:
            tt_carry.place_dependencies(project, self.projects, folder, left_out)
        except tt_carry.CarryError as error:
            raise FlowFailed(
                "This build puts every file into one folder, and a file that the sources read has "
                "no place there. Put the data and header files beside the sources, under "
                "different names.", category="configuration") from error
        for relative in left_out:
            why = ("its one folder has no place for a second file of that name"
                   if (root / relative).is_file() else "it is not in the project folder")
            await on_log(f"[nanomuck] This build leaves out {relative}: no source names it, and "
                         f"{why}.")
        for name, relative in folder.files.items():
            target = design_dir / "src" / name
            if not target.exists():
                source = self.projects._inside_root(project.root, relative)  # noqa: SLF001
                if not source.is_file():
                    raise FlowFailed(f"ASIC input does not exist: {relative}",
                                     category="configuration")
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(source, target)
        self.projects._atomic_write(design_dir / "config.mk", self.config_mk(descriptor))  # noqa: SLF001
        self.projects._atomic_write(design_dir / "constraint.sdc",  # noqa: SLF001
                                    self.constraint_sdc(descriptor))
        shutil.copy2(runtime_script(SCRIPT), design_dir / SCRIPT)
        job.toolVersions["orfs"] = ORFS_COMMIT[:7]
        job.toolVersions["pdk"] = "asap7 (predictive)"
        job.generatedConfig = (design_dir / "config.mk").relative_to(root).as_posix()
        job.artifacts = [JobArtifact(name="config.mk", path=job.generatedConfig,
                                     mediaType="text/plain")]
        for stage_id, target, label in STAGES:
            command = ["bash", SCRIPT, ORFS_COMMIT, target]
            job.commands.append(command)
            await on_stage(stage_id, f"ORFS {label}")
            result = await self.runtime.run(command, design_dir, on_log, cancel)
            if result.cancelled:
                return
            if result.returncode != 0:
                raise FlowFailed(f"ORFS {target} failed with exit code {result.returncode}",
                                 stage=stage_id, category="tool")
        base = design_dir / "orfs"
        results = base / "results" / "asap7" / NICKNAME / "base"
        gds = results / "6_final.gds"
        if not gds.is_file():
            raise FlowFailed("ORFS finished but no 6_final.gds was produced", stage="gds")
        metrics = self._metrics(base / "logs" / "asap7" / NICKNAME / "base")
        job.metrics = FlowMetrics(
            wns=self.slack_ns(metrics),
            areaUm2=metrics.get("finish__design__instance__area"),
            cellCount=metrics.get("finish__design__instance__count"),
            drcCount=metrics.get("detailedroute__route__drc_errors"))
        job.buildEvidence = self.evidence(metrics)
        for path, media in ((gds, "application/octet-stream"),
                            (results / "6_final.def", "text/plain"),
                            (results / "6_final.v", "text/plain"),
                            (results / "6_final.odb", "application/octet-stream")):
            if path.is_file():
                job.artifacts.append(JobArtifact(name=path.name,
                                                 path=path.relative_to(root).as_posix(),
                                                 mediaType=media))
        for check in job.buildEvidence.checks:
            await on_log(f"[nanomuck] {check.label}: {check.status} - {check.detail}")
        if not job.buildEvidence.accepted:
            raise FlowFailed("Build not accepted (learning flow): " + "; ".join(
                f"{check.label}: {check.detail}" for check in job.buildEvidence.checks
                if check.blocking), stage="gds", category="evidence")

    @staticmethod
    def _metrics(logs: Path) -> dict[str, float]:
        merged: dict[str, float] = {}
        for path in sorted(logs.glob("*.json")):
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            for key, value in data.items():
                if isinstance(value, int | float) and not isinstance(value, bool):
                    merged[key] = float(value)
        return merged

    @staticmethod
    def slack_ns(metrics: dict[str, float], kind: str = "setup") -> float | None:
        slack = timed_slack(metrics.get(f"finish__timing__{kind}__ws"))  # in picoseconds
        return None if slack is None else slack / 1000

    @staticmethod
    def evidence(metrics: dict[str, float]) -> BuildEvidence:
        def number(key: str) -> float | None:
            return metrics.get(key)

        checks = []
        drc = number("detailedroute__route__drc_errors")
        checks.append(BuildCheck(
            id="route_drc", label="Routing DRC (OpenROAD)",
            status="missing" if drc is None else ("passed" if drc == 0 else "failed"),
            value=drc, detail="Not recorded." if drc is None else f"{drc:g} findings."))
        for kind in ("setup", "hold"):
            slack = OrfsAdapter.slack_ns(metrics, kind)
            if slack is not None:
                status = "passed" if slack >= 0 else "failed"
                detail = f"Worst {kind} slack {slack * 1000:g} ps (ASAP7 typical corner)."
            elif number(f"finish__timing__{kind}__ws") is None:
                status, detail = "missing", "Not recorded."
            else:
                status, detail = untimed(kind, no_registers(metrics, "finish__"))
            checks.append(BuildCheck(id=kind, label=f"{kind.capitalize()} timing", status=status,
                                     value=slack, detail=detail))
        checks.append(BuildCheck(
            id="signoff", label="Signoff DRC, LVS and equivalence", status="not_performed",
            required=False, detail="Not performed: ASAP7 has no foundry signoff decks here, and "
                                   "ORFS equivalence checking needs kepler-formal."))
        checks.append(BuildCheck(
            id="fabrication", label="Fabrication", status="review", required=False,
            detail="ASAP7 is predictive (ASU/Arm): no foundry makes it. Results are estimates "
                   "for learning, never a tapeout."))
        accepted = not any(check.blocking for check in checks)
        return BuildEvidence(accepted=accepted, policy=POLICY, checks=checks, scope="learning")
