from __future__ import annotations

import asyncio
import os
import re
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import TYPE_CHECKING

from nanomuckd import magic_parts, pdks
from nanomuckd.adapters import layout as layouts
from nanomuckd.adapters import waveform_checks
from nanomuckd.adapters.netlist_numbers import refuse_comma
from nanomuckd.adapters.ngspice import NgSpiceAdapter
from nanomuckd.adapters.spice_deck import (
    IgnoredParts,
    includes_from,
    is_drawing,
    pins,
    pins_like,
    refuse_old_order,
    with_included,
    without_circuit,
    without_double,
)
from nanomuckd.adapters.spice_reason import refuse_unusable, spice_reason
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.failures import sentence
from nanomuckd.models import Job, JobArtifact, ProjectInfo, ToolStatus
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import Runtime
from nanomuckd.runtime.base import stops_with_run
from nanomuckd.tool_ready import kit_status, tool_status

if TYPE_CHECKING:
    from nanomuckd.jobs.manager import JobManager


async def missing_models(pdk: str, runtime: Runtime) -> str | None:
    """What is not installed of a node's files for circuit simulation, or None."""
    profile = pdks.node(pdk)
    if profile is None or profile.analog is None:
        return f"{pdk} has no analog model support in NanoMuck."
    for label, path in (await pdks.missing_analog_files(pdk, runtime)).items():
        return (f"{profile.title} {label} is missing: {path}. "
                f"{pdks.install_hint(profile, label)}")
    return None


async def copy_startup_file(
    pdk: str, runtime: Runtime, run_dir: Path,
    on_stage: Callable[[str, list[str] | None], Awaitable[None]],
    on_log: Callable[[str], Awaitable[None]], cancel: asyncio.Event,
) -> bool:
    """Puts the kit's start-up file for ngspice into the run, if the kit has one (GF180MCU has
    none). False: the run was cancelled."""
    spinit = pdks.NODES[pdk].analog.spinit
    if not spinit:
        return True
    command = ["cp", f"{pdks.pdk_root(pdk, runtime)}/{pdk}/{spinit}", ".spiceinit"]
    await on_stage("pdk_config", command)
    result = await runtime.run(command, run_dir, on_log, cancel)
    if result.cancelled:
        return False
    if result.returncode != 0 or not (run_dir / ".spiceinit").is_file():
        raise SimulationFailed(f"Could not load the {pdk} ngspice startup settings")
    return True


async def drawn_bench(
    runtime: Runtime, projects: ProjectService, project: ProjectInfo, layout: dict, run_dir: Path,
    cancel: asyncio.Event, on_stage: Callable[[str, list[str] | None], Awaitable[None]],
    on_log: Callable[[str], Awaitable[None]],
) -> tuple[Path, str, list[str]] | None:
    """The test sheet of the layout as a netlist: its file in the run, its text, and the pins of
    the block in the order in which the sheet connects them. The block itself is taken out: the
    run brings the one from the layout. None after Stop."""
    drawing, cell, root = layout["postLayout"]["bench"], layout["cell"], Path(project.root)
    folder = run_dir / "drawing"
    folder.mkdir(exist_ok=True)
    netlist = await NgSpiceAdapter(runtime, projects).export_drawing(
        root, project, drawing, layout["pdk"], folder, cancel, on_stage, on_log)
    if netlist is None:
        return None
    text = netlist.read_text(encoding="utf-8")
    order = pins(text, cell)
    if order is None:
        raise SimulationFailed(f"{drawing} does not use the circuit {cell}. Place the symbol "
                               f"{cell}.sym on it, and save the drawing.")
    refuse_unusable(text, drawing, drawn=True)
    refuse_comma(text, drawing, drawn=True)
    bench = run_dir / "bench.spice"
    projects._atomic_write(bench, without_circuit(text, cell))  # noqa: SLF001
    await on_log(f"[nanomuck] The test is the drawing {drawing}. Its block {cell} is the one from "
                 "the layout in this run.")
    return bench, bench.read_text(encoding="utf-8"), order


async def drawn_circuit(project: ProjectInfo, layout: dict, netlist: Path, run_dir: Path,
                        on_log: Callable[[str], Awaitable[None]], checked: Path,
                        order: list[str] | None = None) -> Path:
    """The netlist read back from the drawing, with its pins in the order of the reference.

    Magic writes them in the order of the drawing. The bench of a circuit in a kit library
    (``reference.library``) is written in that order, so it stays. ``checked``: the folder of the
    layout check, with the netlist of a drawn reference. ``order``: how a test sheet connects the
    pins of its symbol; then this counts."""
    reference = layout["reference"].get("spice")
    if not reference and order is None:
        return netlist
    cell = layout["reference"]["cell"]
    if order is not None:
        wanted, reference = order, layout["postLayout"]["bench"]
    elif is_drawing(reference):
        exported = checked / layouts.REFERENCE
        wanted = pins(exported.read_text(encoding="utf-8"), cell) if exported.is_file() else None
    else:
        wanted = next((found for _, text in with_included(project, reference)
                       if (found := pins(text, cell)) is not None), None)
    if wanted is None:
        raise SimulationFailed(f"{reference} has no circuit {cell}. Run DRC + LVS again.")
    text = netlist.read_text(encoding="utf-8", errors="replace")
    ordered = pins_like(wanted, text, layout["cell"])
    if ordered == text:
        return netlist
    if order is None:
        for place, bench in with_included(project, layout["postLayout"]["bench"]):
            refuse_old_order(bench, place, layout["cell"], pins(text, layout["cell"]) or [],
                             wanted)
    target = run_dir / "circuit-from-layout.spice"
    target.write_text(ordered, encoding="utf-8", newline="\n")
    drawn = " ".join(pins(text, layout["cell"]) or [])
    await on_log(
        f"[nanomuck] The layout has the pins {drawn}. " + (
            f"The bench is written in the order of {reference}: {' '.join(wanted)}. "
            if order is None else f"{reference} connects them as {' '.join(wanted)}. ")
        + f"{target.name} has this order.")
    return target


class PostLayoutAdapter:
    """Run an editable bench against a verified Magic capacitance extraction."""

    by_kit = True   # ``probe`` takes the kit of the project

    def __init__(
        self, runtime: Runtime, projects: ProjectService, layout_jobs: JobManager
    ) -> None:
        self.runtime = runtime
        self.projects = projects
        self.layout_jobs = layout_jobs

    async def probe(self, pdk: str | None = None) -> ToolStatus:
        if pdk is None:
            return await layouts.first_ready(self.probe)
        name = "post-layout-ngspice"
        ngspice = await tool_status(self.runtime, "ngspice", "")
        if not ngspice.available:
            return ngspice.model_copy(update={"name": name})
        return await kit_status(
            name, ngspice.version, missing_models(pdk, self.runtime),
            f"ngspice and the device models of {layouts.title(pdk)} are ready.")

    @stops_with_run
    async def run(
        self,
        job: Job,
        project: ProjectInfo,
        cancel: asyncio.Event,
        on_stage: Callable[[str, list[str] | None], Awaitable[None]],
        on_log: Callable[[str], Awaitable[None]],
    ) -> list[JobArtifact]:
        layout = project.descriptor.get("layout")
        post = layout.get("postLayout") if layout else None
        if not post:
            raise SimulationFailed("This layout project has no post-layout transient bench.")
        # For the name of this run beside others. No "analysis" here: the kind of the run says more.
        job.runOptions = {**(job.runOptions or {}), "circuit": layout["cell"],
                          "corner": post["corner"]}
        source = self.projects._inside_root(project.root, layout["source"])  # noqa: SLF001
        bench = self.projects._inside_root(project.root, post["bench"])  # noqa: SLF001
        if not source.is_file() or not bench.is_file():
            raise SimulationFailed("Save the layout and post-layout bench before running.")
        drawn, order = is_drawing(post["bench"]), None
        written = "" if drawn else bench.read_text(encoding="utf-8")
        if not drawn:
            refuse_unusable(written, post["bench"])
            refuse_comma(written, post["bench"])

        verified: Job | None = None
        for candidate in self.layout_jobs.list():
            if candidate.projectRoot != project.root or candidate.status != "succeeded":
                continue
            checked = Path(project.root) / ".wafersmith" / "runs" / candidate.id
            if magic_parts.same_drawing(Path(project.root), source, checked, layout["cell"]):
                verified = candidate
                break
        if verified is None:
            said = await layouts.not_checked(layout, self.runtime, Path(project.root), source,
                                             Path(project.root) / ".wafersmith" / "runs" / job.id,
                                             cancel)
            if cancel.is_set():
                return []
            raise SimulationFailed(said)
        extracted_artifact = next(
            (artifact for artifact in verified.artifacts if artifact.name == "parasitic.spice"),
            None,
        )
        if extracted_artifact is None:
            raise SimulationFailed(
                "The verified run has no capacitance-aware extraction; rerun DRC + LVS."
            )
        extracted = self.projects._inside_root(project.root, extracted_artifact.path)  # noqa: SLF001
        if not extracted.is_file():
            raise SimulationFailed("The verified extraction is missing; rerun DRC + LVS.")

        root = Path(project.root)
        run_dir = root / ".wafersmith" / "runs" / job.id
        run_dir.mkdir(parents=True, exist_ok=True)
        relative_run = run_dir.relative_to(root).as_posix()
        pdk = layout["pdk"]
        status = await self.probe(pdk)
        if not status.available:
            raise SimulationFailed(status.detail)
        pdk_root = pdks.pdk_root(pdk, self.runtime)
        models = pdks.spice_model_header(pdk, pdk_root, post["corner"])
        started = await copy_startup_file(pdk, self.runtime, run_dir, on_stage, on_log, cancel)
        if not started:
            return []
        if drawn:
            sheet = await drawn_bench(self.runtime, self.projects, project, layout, run_dir,
                                      cancel, on_stage, on_log)
            if sheet is None:
                return []
            bench, written, order = sheet
        analysis = post["analysis"]
        signals = analysis["signals"]
        circuit = await drawn_circuit(project, layout, extracted, run_dir, on_log,
                                      extracted.parent, order)
        bench_text, note = without_double(project, bench, layout["cell"],
                                          layout["reference"].get("spice"))
        if note:
            await on_log(f"[nanomuck] {note}")
        bench_text = includes_from(project, bench, bench_text, run_dir)
        bench_text = re.sub(r"(?im)^\s*\.end\s*$", "", bench_text)
        head = (
            f"* NanoMuck post-layout transient; verified source job {verified.id}\n"
            f"{models}"
            f'.include "{Path(os.path.relpath(circuit, run_dir)).as_posix()}"\n'
        )
        driver = (
            f"{head}{bench_text.rstrip()}\n"
            ".control\nset wr_vecnames\nset wr_singlescale\n"
            f"tran {analysis['step']} {analysis['stop']}\n"
            f"wrdata waveforms.dat {' '.join(signals)}\n"
            "quit\n.endc\n.end\n"
        )
        driver_path = run_dir / "postlayout.cir"
        self.projects._atomic_write(driver_path, driver)  # noqa: SLF001
        command = ["env", f"PDK_ROOT={pdk_root}", f"PDK={pdk}", "ngspice", "-b", "postlayout.cir"]
        await on_stage("transient", command)
        circuits = [
            JobArtifact(
                name="postlayout.cir", path=f"{relative_run}/postlayout.cir", mediaType="text/plain"
            ),
            JobArtifact(
                name="parasitic.spice",
                path=extracted.relative_to(root).as_posix(),
                mediaType="text/plain",
            ),
        ]
        if circuit != extracted:
            circuits.append(JobArtifact(
                name=circuit.name, path=f"{relative_run}/{circuit.name}", mediaType="text/plain"))
        job.artifacts = circuits
        parts = IgnoredParts(on_log)
        result = await self.runtime.run(command, run_dir, parts, cancel)
        if result.cancelled:
            return []
        ended = (f"ngspice post-layout transient failed (exit {result.returncode})"
                 if result.returncode else "")
        raw = run_dir / "waveforms.dat"
        reason = parts.reason(None if drawn else written, post["bench"])
        if not reason and not ended and not raw.is_file():
            ended = "ngspice completed without waveform samples"
        if reason or ended:
            # A drawing has no lines, so there the recorded copy is named.
            reason = reason or (
                spice_reason(parts.said, driver, f"{relative_run}/postlayout.cir", 0, pdk,
                             settings="settings.layout", drawn=True) if drawn else
                spice_reason(parts.said, written, post["bench"], head.count("\n"), pdk,
                             settings="settings.layout"))
            raise SimulationFailed(sentence(reason, ended), reason)
        csv = run_dir / "waveforms.csv"
        NgSpiceAdapter._convert_wrdata(raw, csv, signals)
        artifacts = [
            JobArtifact(
                name="waveforms.csv",
                path=f"{relative_run}/waveforms.csv",
                mediaType="text/csv; profile=waveform",
            ),
            *circuits,
        ]
        if (run_dir / ".spiceinit").is_file():
            artifacts.append(JobArtifact(
                name=".spiceinit", path=f"{relative_run}/.spiceinit", mediaType="text/plain"))
        return await waveform_checks.finish(job, artifacts, csv, {"type": "transient", **analysis},
                                            post.get("checks"), run_dir, root, on_log)
