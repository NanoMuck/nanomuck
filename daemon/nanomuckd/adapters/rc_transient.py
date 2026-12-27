from __future__ import annotations

import asyncio
import json
import re
import shutil
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import TYPE_CHECKING, Any

from nanomuckd import magic_parts, pdks
from nanomuckd.adapters import layout as layouts
from nanomuckd.adapters import pnp_size, waveform_checks, wire_totals
from nanomuckd.adapters.netlist_numbers import refuse_comma
from nanomuckd.adapters.ngspice import NgSpiceAdapter
from nanomuckd.adapters.postlayout import (
    copy_startup_file,
    drawn_bench,
    drawn_circuit,
    missing_models,
)
from nanomuckd.adapters.spice_deck import (
    IgnoredParts,
    includes_from,
    is_drawing,
    without_double,
)
from nanomuckd.adapters.spice_reason import refuse_unusable, spice_reason
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.design_suite import short_version
from nanomuckd.failures import sentence
from nanomuckd.models import Job, JobArtifact, ProjectInfo, ToolStatus
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import Runtime
from nanomuckd.runtime.base import NoAnswer, stops_with_run
from nanomuckd.tool_ready import kit_status, silent, tool_status

if TYPE_CHECKING:
    from nanomuckd.jobs.manager import JobManager


class RcTransientAdapter:
    """Run Magic's detailed RC extractor and ngspice on a verified layout."""

    by_kit = True   # ``probe`` takes the kit of the project

    def __init__(self, runtime: Runtime, projects: ProjectService, layout_jobs: JobManager) -> None:
        self.runtime = runtime
        self.projects = projects
        self.layout_jobs = layout_jobs

    async def probe(self, pdk: str | None = None) -> ToolStatus:
        if pdk is None:
            return await layouts.first_ready(self.probe)
        try:
            magic = (await pdks.magic_for(pdk, self.runtime)
                     if pdk in layouts.LAYOUT_NODES else None)
        except NoAnswer as error:
            return silent("rc-transient", error)
        return await self._status(pdk, magic)

    async def _status(self, pdk: str, program: pdks.Magic | None) -> ToolStatus:
        """``probe`` for the Magic that is going to run."""
        own = pdks.NODES[pdk].toolchain if pdk in pdks.NODES else None
        name, versions = "rc-transient", [f"LibreLane {own.label}"] if own else []
        for tool in ("ngspice",) if own else ("magic", "ngspice"):
            status = await tool_status(self.runtime, tool, "",
                                       program if tool == "magic" else None)
            if not status.available:
                return status.model_copy(update={"name": name})
            versions.append(status.version)
        number = re.search(r"\b(\d+)\.(\d+)\.(\d+)\b", versions[0])
        # A toolchain of its own brings a newer Magic (runtime/linux/ll-run.sh).
        if not own and not (number and tuple(map(int, number.groups())) >= (8, 3, 597)):
            return ToolStatus(name=name, available=False, version=", ".join(versions),
                              detail="RC transient needs Magic 8.3.597 or newer. This one is "
                                     f"{short_version(versions[0])}.")

        async def missing() -> str | None:
            return (await layouts.missing_file(pdk, self.runtime, "Magic configuration")
                    or await missing_models(pdk, self.runtime))

        return await kit_status(
            name, ", ".join(versions), missing(), "Magic detailed RC extraction, ngspice, and the "
            f"device models of {layouts.title(pdk)} are ready.")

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
        # For the name of this run beside others, as in postlayout.py.
        job.runOptions = {**(job.runOptions or {}), "circuit": layout["cell"],
                          "corner": post["corner"]}
        root = Path(project.root)
        source = self.projects._inside_root(project.root, layout["source"])  # noqa: SLF001
        bench = self.projects._inside_root(project.root, post["bench"])  # noqa: SLF001
        if not source.is_file() or not bench.is_file():
            raise SimulationFailed("Save the layout and transient bench before running.")
        drawn, order = is_drawing(post["bench"]), None
        written = "" if drawn else bench.read_text(encoding="utf-8")
        if not drawn:
            refuse_unusable(written, post["bench"])
            refuse_comma(written, post["bench"])
        verified: Job | None = None
        for candidate in self.layout_jobs.list():
            if candidate.projectRoot != project.root or candidate.status != "succeeded":
                continue
            checked = root / ".wafersmith" / "runs" / candidate.id
            if magic_parts.same_drawing(root, source, checked, layout["cell"]):
                verified = candidate
                break
        run_dir = root / ".wafersmith" / "runs" / job.id
        if verified is None:
            said = await layouts.not_checked(layout, self.runtime, root, source, run_dir, cancel)
            if cancel.is_set():
                return []
            raise SimulationFailed(said)

        run_dir.mkdir(parents=True, exist_ok=True)
        relative_run = run_dir.relative_to(root).as_posix()
        copied_layout = run_dir / f"{layout['cell']}.mag"
        shutil.copy2(source, copied_layout)
        threshold = post.get("rcThresholdMilliohms", 0)
        pdk = layout["pdk"]
        if pdk not in layouts.LAYOUT_NODES:
            raise SimulationFailed((await self.probe(pdk)).detail)
        magic = await pdks.magic_for(pdk, self.runtime)
        status = await self._status(pdk, magic)
        if not status.available:
            raise SimulationFailed(status.detail)
        job.toolVersions[status.name] = status.version or "unknown"
        if magic.warning:
            await on_log(f"[nanomuck] {magic.warning}")
        outside = await layouts.copy_parts(pdk, magic.root, self.runtime, root, source, run_dir,
                                           layout["cell"], on_log, cancel)
        if cancel.is_set():
            return []
        pdk_root = pdks.pdk_root(pdk, self.runtime)
        models = pdks.spice_model_header(pdk, pdk_root, post["corner"])
        layouts.copy_own_tools(pdk, run_dir)
        ext_path = f"{relative_run}/extfiles"
        # Newer versions of Magic also leave out every wire that is quick enough, without a word.
        # The runtime's own Magic 8.3.623 does not have this limit and does not know its name.
        profile = pdks.node(pdk)
        newer = magic.newer or (profile and profile.toolchain)
        quick_wires = "extresist mindelay 0\n" if newer else ""
        script = (
            f"load {relative_run}/{copied_layout.name}\nselect top cell\n"
            "flatten __sb_flat__\nload __sb_flat__\n"
            f"cellname delete {layout['cell']}\n"
            f"cellname rename __sb_flat__ {layout['cell']}\n"
            "select top cell\n"
            f"extract path {ext_path}\n"
            "extract do unique\nextract do resistance\n"
            f"extresist threshold {threshold}\n{quick_wires}"
            "extract all\next2spice lvs\next2spice cthresh 0\n"
            f"ext2spice -p {ext_path} -o {relative_run}/wires.spice\n"
            "ext2spice cthresh 0.01\next2spice extresist on\n"
            f"ext2spice -p {ext_path} -o {relative_run}/rc.spice\n"
            "quit -noprompt\n"
        )
        script_path = run_dir / "rc_extract.tcl"
        self.projects._atomic_write(script_path, script)  # noqa: SLF001
        magic_command = layouts.magic_command(
            pdk, magic, f"{relative_run}/rc_extract.tcl")
        command_error: str | None = None
        unread: set[str] = set()

        async def magic_log(line: str) -> None:
            nonlocal command_error
            if "Unknown option:" in line or "invalid command name" in line:
                command_error = line
            if match := layouts.UNREAD_PART.search(line):
                unread.add(match[1])
            await on_log(line)

        await on_stage("rc_extract", magic_command)
        result = await self.runtime.run(magic_command, root, magic_log, cancel)
        if result.cancelled:
            return []
        if unread:
            raise SimulationFailed(layouts.unread_parts(unread, layout["source"], outside))
        rc_netlist = run_dir / "rc.spice"
        if result.returncode != 0 or command_error or not rc_netlist.is_file():
            raise SimulationFailed(command_error or "Magic detailed RC extraction failed")
        netlist_text = rc_netlist.read_text(encoding="utf-8", errors="replace")
        to_silicon: dict[str, Any] = {}
        plain, extracted = run_dir / "wires.spice", run_dir / "extfiles" / f"{layout['cell']}.ext"
        if plain.is_file() and extracted.is_file() and (
                ground := wire_totals.ground_of(extracted.read_text("utf-8", "replace"))):
            self.projects._atomic_write(run_dir / "rc-magic.spice", netlist_text)  # noqa: SLF001
            sums = wire_totals.with_right_sums(
                netlist_text, plain.read_text("utf-8", "replace"), ground)
            netlist_text = sums.netlist
            self.projects._atomic_write(rc_netlist, netlist_text)  # noqa: SLF001
            if sums.magic > 0:
                to_silicon = {"magicFf": round(sums.magic, 3), "usedFf": round(sums.used, 3),
                              "putBackFf": round(sums.put_back, 3), "notChecked": sums.kept}
            for line in wire_totals.said(sums):
                await on_log(f"[nanomuck] {line}")
        else:
            await on_log(f"[nanomuck] {wire_totals.UNKNOWN}")
        if pdk == layouts.HAS_PNP_MISTAKES:
            checked = root / ".wafersmith" / "runs" / verified.id
            netlist_text = pnp_size.flat(netlist_text, checked, layout["cell"])
            self.projects._atomic_write(rc_netlist, netlist_text)  # noqa: SLF001
        resistors = len(re.findall(r"(?im)^R\S+\s+\S+\s+\S+\s+\S+", netlist_text))
        capacitors = len(re.findall(r"(?im)^C\S+\s+\S+\s+\S+\s+\S+", netlist_text))
        summary = {
            "cell": layout["cell"],
            "thresholdMilliohms": threshold,
            "resistorCount": resistors,
            "capacitorCount": capacitors,
            **({"capacitanceToSilicon": to_silicon} if to_silicon else {}),
            "verifiedBy": verified.id,
        }
        summary_path = run_dir / "rc-summary.json"
        self.projects._atomic_write(  # noqa: SLF001
            summary_path, json.dumps(summary, indent=2) + "\n"
        )
        artifacts = [
            JobArtifact(name="rc.spice", path=f"{relative_run}/rc.spice", mediaType="text/plain"),
            *([JobArtifact(name="rc-magic.spice", path=f"{relative_run}/rc-magic.spice",
                           mediaType="text/plain")] if to_silicon else []),
            JobArtifact(
                name="rc-summary.json",
                path=f"{relative_run}/rc-summary.json",
                mediaType="application/json",
            ),
            JobArtifact(
                name="rc_extract.tcl", path=f"{relative_run}/rc_extract.tcl", mediaType="text/plain"
            ),
        ]
        job.artifacts = artifacts
        if not resistors:
            raise SimulationFailed(
                "Magic generated no distributed resistors at this threshold; "
                "lower rcThresholdMilliohms and rerun."
            )
        if not capacitors:
            raise SimulationFailed("Magic generated no parasitic capacitors for the RC transient.")

        analysis = post["analysis"]
        signals = analysis["signals"]
        if drawn:
            sheet = await drawn_bench(self.runtime, self.projects, project, layout, run_dir,
                                      cancel, on_stage, on_log)
            if sheet is None:
                return []
            bench, written, order = sheet
        circuit = await drawn_circuit(project, layout, rc_netlist, run_dir, on_log,
                                      root / ".wafersmith" / "runs" / verified.id, order)
        bench_text, note = without_double(project, bench, layout["cell"],
                                          layout["reference"].get("spice"))
        if note:
            await on_log(f"[nanomuck] {note}")
        bench_text = includes_from(project, bench, bench_text, root)
        bench_text = re.sub(r"(?im)^\s*\.end\s*$", "", bench_text)
        head = (
            f"* NanoMuck RC transient; verified source job {verified.id}\n"
            f"{models}"
            f'.include "{relative_run}/{circuit.name}"\n'
        )
        driver = (
            f"{head}{bench_text.rstrip()}\n"
            ".control\nset wr_vecnames\nset wr_singlescale\n"
            f"tran {analysis['step']} {analysis['stop']}\n"
            f"wrdata {relative_run}/waveforms.dat {' '.join(signals)}\n"
            "quit\n.endc\n.end\n"
        )
        driver_path = run_dir / "rc-transient.cir"
        self.projects._atomic_write(driver_path, driver)  # noqa: SLF001
        artifacts.append(
            JobArtifact(
                name="rc-transient.cir", path=f"{relative_run}/rc-transient.cir",
                mediaType="text/plain",
            )
        )
        if circuit != rc_netlist:
            artifacts.append(JobArtifact(
                name=circuit.name, path=f"{relative_run}/{circuit.name}", mediaType="text/plain"))
        if not await copy_startup_file(pdk, self.runtime, run_dir, on_stage, on_log, cancel):
            return []
        # This run starts in the project folder, so ngspice is told where the start-up file is.
        command = ["env", f"PDK_ROOT={pdk_root}", f"PDK={pdk}",
                   f"SPICE_USERINIT_DIR={relative_run}", "ngspice", "-b",
                   f"{relative_run}/rc-transient.cir"]
        await on_stage("transient", command)
        parts = IgnoredParts(on_log)
        result = await self.runtime.run(command, root, parts, cancel)
        if result.cancelled:
            return []
        ended = (f"ngspice RC transient failed (exit {result.returncode})"
                 if result.returncode else "")
        raw = run_dir / "waveforms.dat"
        reason = parts.reason(None if drawn else written, post["bench"])
        if not reason and not ended and not raw.is_file():
            ended = "ngspice completed without RC waveform samples"
        if reason or ended:
            # A drawing has no lines, so there the recorded copy is named.
            reason = reason or (
                spice_reason(parts.said, driver, f"{relative_run}/rc-transient.cir", 0, pdk,
                             settings="settings.layout", drawn=True) if drawn else
                spice_reason(parts.said, written, post["bench"], head.count("\n"), pdk,
                             settings="settings.layout"))
            raise SimulationFailed(sentence(reason, ended), reason)
        csv = run_dir / "waveforms.csv"
        NgSpiceAdapter._convert_wrdata(raw, csv, signals)
        artifacts.insert(
            0,
            JobArtifact(
                name="waveforms.csv",
                path=f"{relative_run}/waveforms.csv",
                mediaType="text/csv; profile=waveform",
            ),
        )
        return await waveform_checks.finish(job, artifacts, csv, {"type": "transient", **analysis},
                                            post.get("checks"), run_dir, root, on_log)
