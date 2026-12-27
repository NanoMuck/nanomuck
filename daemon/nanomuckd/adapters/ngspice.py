from __future__ import annotations

import asyncio
import contextlib
import csv
import math
import re
from collections.abc import Awaitable, Callable
from pathlib import Path

from nanomuckd import pdks
from nanomuckd.adapters import waveform_checks
from nanomuckd.adapters.drawn_values import plain_values
from nanomuckd.adapters.netlist_numbers import refuse_comma
from nanomuckd.adapters.spice_deck import IgnoredParts, includes_from, with_included
from nanomuckd.adapters.spice_hints import low_supply, open_nodes, refuse_other_temperature
from nanomuckd.adapters.spice_reason import (
    drawing_reason,
    lost_symbols,
    open_input,
    refuse_unusable,
    spice_reason,
)
from nanomuckd.adapters.spice_times import missed_wave, refuse_times
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.failures import sentence
from nanomuckd.models import Job, JobArtifact, ProjectInfo, ToolStatus
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import Runtime
from nanomuckd.runtime.base import stops_with_run
from nanomuckd.tool_ready import tool_status


def spice_expression(signal: str) -> str:
    """Protect extracted bus node names from ngspice expression indexing."""

    def node(match):
        name = match[2]
        return f'{match[1]}("{name}")' if "[" in name or "]" in name else match[0]

    return re.sub(r"([vi])\(([^()\"\s]+)\)", node, signal, flags=re.I)


class NgSpiceAdapter:
    """Run declared transient, DC or AC analysis with the installed ngspice."""

    def __init__(
        self, runtime: Runtime, projects: ProjectService, *, executable: str = "ngspice"
    ) -> None:
        self.runtime = runtime
        self.projects = projects
        self.executable = executable

    async def probe(self) -> ToolStatus:
        return await tool_status(
            self.runtime, self.executable, "ngspice is ready for analog simulation.")

    def _xschem(self, pdk: str | None) -> list[str]:
        """How Xschem starts with the symbols of this kit."""
        profile = pdks.node(pdk) if pdk else None
        if profile is None or profile.analog is None:
            return ["xschem"]
        pdk_root = pdks.pdk_root(pdk, self.runtime)
        settings = profile.analog.xschemrc
        return ["env", f"PDK_ROOT={pdk_root}", f"PDK={pdk}", "xschem",
                *(["--rcfile", f"{pdk_root}/{pdk}/{settings}"] if settings else [])]

    async def _drawn_netlist(
        self, root: Path, project: ProjectInfo, drawing: str, pdk: str | None,
        xschem_prefix: list[str], run_dir: Path, cancel: asyncio.Event,
        on_stage: Callable[[str, list[str] | None], Awaitable[None]],
        on_log: Callable[[str], Awaitable[None]],
        block: bool = False,
    ) -> Path | None:
        """The netlist that Xschem writes for a drawing into ``run_dir``; None after Stop.
        ``block``: the drawing as a circuit with pins (``.subckt``), to compare a layout with."""
        schematic = self.projects._inside_root(project.root, drawing)  # noqa: SLF001
        if not schematic.is_file():
            raise SimulationFailed(f"Schematic does not exist: {drawing}")
        profile = pdks.node(pdk) if pdk else None
        form = profile.analog.block_form if profile and profile.analog else pdks.Analog.block_form
        netlist_command = [
            *xschem_prefix,
            "-x",
            "-q",
            "-n",
            "-s",
            *(["--preinit", form] if block else []),
            "--netlist_path",
            run_dir.relative_to(root).as_posix(),
            schematic.relative_to(root).as_posix(),
        ]
        await on_stage("netlist", netlist_command)
        said: list[str] = []

        async def heard(line: str) -> None:
            said.append(line)
            await on_log(line)

        result = await self.runtime.run(netlist_command, root, heard, cancel)
        if result.cancelled:
            return None
        netlist = run_dir / f"{schematic.stem}.spice"
        if result.returncode != 0:
            reason = (drawing_reason(said, drawing) or lost_symbols(said, drawing, pdk)
                      or open_input(said, drawing, *(
                          one.read_text(encoding="utf-8", errors="replace") if one.is_file()
                          else "" for one in (netlist, schematic))))
            raise SimulationFailed(sentence(
                reason, f"Xschem netlisting failed with exit code {result.returncode}"), reason)
        if lost := lost_symbols(said, drawing, pdk):
            raise SimulationFailed(sentence(lost), lost)
        if netlist.is_file():
            plain, changed = plain_values(netlist.read_text(encoding="utf-8"))
            if changed:  # written back: the recorded netlist is the one that was simulated
                self.projects._atomic_write(netlist, plain)  # noqa: SLF001
                await on_log(f"Wrote {changed} formulas of the drawn parts the way ngspice "
                             "reads them.")
        return netlist

    async def export_drawing(
        self, root: Path, project: ProjectInfo, drawing: str, pdk: str | None, run_dir: Path,
        cancel: asyncio.Event,
        on_stage: Callable[[str, list[str] | None], Awaitable[None]],
        on_log: Callable[[str], Awaitable[None]],
        block: bool = False,
    ) -> Path | None:
        """A drawing as a netlist in ``run_dir`` for a run that is no simulation of the drawing
        itself; None after Stop. Says what of the kit is missing before Xschem starts."""
        if pdk and (profile := pdks.node(pdk)) is not None and profile.analog is not None:
            missing = await pdks.missing_analog_files(pdk, self.runtime, schematic=True)
            for label, path in missing.items():
                raise SimulationFailed(f"{profile.title} {label} is missing: {path}. "
                                       f"{pdks.install_hint(profile, label)}")
        exported = await self._drawn_netlist(root, project, drawing, pdk, self._xschem(pdk),
                                             run_dir, cancel, on_stage, on_log, block)
        if exported is not None and not exported.is_file():
            raise SimulationFailed(f"Xschem wrote no netlist for {drawing}.")
        return exported

    @stops_with_run
    async def run(
        self,
        job: Job,
        project: ProjectInfo,
        cancel: asyncio.Event,
        on_stage: Callable[[str, list[str] | None], Awaitable[None]],
        on_log: Callable[[str], Awaitable[None]],
        *,
        random_seed: int | None = None,
        variation: str | None = None,
        written_in: str | None = None,
        drawn: bool = False,
    ) -> list[JobArtifact]:
        """``written_in``: the person's circuit, when the netlist of this run is a copy of it;
        ``drawn``: that circuit is a drawing."""
        analog = project.descriptor.get("analog")
        if not analog or analog.get("engine") != "ngspice":
            raise SimulationFailed("This project does not define an ngspice analog simulation.")
        root = Path(project.root)
        analysis = analog["analysis"]
        signals = analysis["signals"]
        run_dir = root / ".wafersmith" / "runs" / job.id
        run_dir.mkdir(parents=True, exist_ok=True)
        pdk = analog.get("pdk")
        temperature = analysis.get("temperature")  # None: that of the circuit, or 27
        # What this run was, for its name in the lists: the project's settings may change after it.
        job.runOptions = {**(job.runOptions or {}), "analysis": analysis["type"],
                          "circuit": Path(analog.get("schematic") or analog["netlist"]).name,
                          "corner": analog.get("corner", "tt") if pdk else None,
                          **({} if temperature is None else {"temperature": temperature})}
        pdk_root = pdks.pdk_root(pdk, self.runtime)
        isolated = bool(pdk or random_seed is not None)
        model_header = ""
        xschem_prefix = ["xschem"]
        pdk_spinit: str | None = None
        if pdk:
            profile = pdks.node(pdk)
            if profile is None or profile.analog is None:
                raise SimulationFailed(f"{pdk} has no analog model support in NanoMuck")
            spec = profile.analog
            base = f"{pdk_root}/{pdk}"
            if spec.spinit:
                pdk_spinit = f"{base}/{spec.spinit}"
            missing = await pdks.missing_analog_files(pdk, self.runtime,
                                                      schematic=bool(analog.get("schematic")))
            for label, path in missing.items():
                raise SimulationFailed(f"{profile.title} {label} is missing: {path}. "
                                       f"{pdks.install_hint(profile, label)}")
            xschem_prefix = self._xschem(pdk)
            try:
                model_header = pdks.spice_model_header(pdk, pdk_root,
                                                       analog.get("corner", "tt"), variation)
            except ValueError as error:
                raise SimulationFailed(str(error)) from error
        netlist = (
            self.projects._inside_root(project.root, analog["netlist"])  # noqa: SLF001
            if analog.get("netlist")
            else None
        )
        if analog.get("schematic"):
            netlist = await self._drawn_netlist(root, project, analog["schematic"], pdk,
                                                xschem_prefix, run_dir, cancel, on_stage, on_log)
            if netlist is None:
                return []
        if netlist is None or not netlist.is_file():
            location = netlist.relative_to(root) if netlist else "undeclared"
            raise SimulationFailed(f"Analog netlist does not exist: {location}")
        raw_path, csv_path = run_dir / "waveforms.dat", run_dir / "waveforms.csv"
        driver_path = run_dir / "simulation.cir"
        if pdk_spinit:
            spinit_target = run_dir / ".spiceinit"
            spinit_command = [
                "cp",
                pdk_spinit,
                spinit_target.relative_to(root).as_posix(),
            ]
            await on_stage("pdk_config", spinit_command)
            result = await self.runtime.run(spinit_command, root, on_log, cancel)
            if result.cancelled:
                return []
            if result.returncode != 0 or not spinit_target.is_file():
                raise SimulationFailed(f"Could not load the {pdk} ngspice startup settings")
        if random_seed is not None:
            startup = run_dir / ".spiceinit"
            existing = startup.read_text(encoding="utf-8") if startup.exists() else ""
            self.projects._atomic_write(startup, existing + f"\nset seed={random_seed}\n")  # noqa: SLF001
        drawing = written_in if drawn else analog.get("schematic")
        circuit_file = written_in or drawing or analog["netlist"]
        circuit_text = netlist.read_text(encoding="utf-8")
        # The netlist of a drawing begins with a remark of Xschem, never with a part.
        files = [] if drawing else list(with_included(project, circuit_file))
        whole = "\n".join(text for _, text in files)
        refuse_unusable(circuit_text, circuit_file, drawn=bool(drawing),
                        titled="" if model_header else whole)
        refuse_comma(circuit_text, circuit_file, drawn=bool(drawing))
        transient = analysis["type"] == "transient"
        if transient:
            refuse_times(circuit_text, circuit_file, float_spice(analysis["step"]),
                         float_spice(analysis["stop"]), drawn=bool(drawing))
        if temperature is not None:
            refuse_other_temperature(files or [(circuit_file, circuit_text)], temperature,
                                     drawn=bool(drawing))
            if random_seed is None:
                await on_log(f"Temperature: {temperature:g} °C.")
        if random_seed is None and (hint := low_supply(circuit_text)):
            await on_log(f"Hint: {hint}")
        circuit_text = includes_from(project, root / circuit_file, circuit_text,
                                     run_dir if isolated else root)
        source = re.sub(r"(?im)^\s*\.end\s*$", "", circuit_text).rstrip()
        if temperature is not None:
            source += f"\n.temp {temperature:g}"  # last, so that no line of the circuit moves
        if pdk and variation in {"mismatch", "combined"}:
            no_spread = pdks.unmarked_mismatch(pdk, source)
            if no_spread:
                raise SimulationFailed(no_spread)
        if analysis["type"] in {"dc", "ac"}:
            top_level_sources: set[str] = set()
            depth = 0
            for line in source.splitlines():
                words = line.strip().lower().split()
                if not words:
                    continue
                if words[0] == ".subckt":
                    depth += 1
                elif words[0] == ".ends":
                    depth = max(0, depth - 1)
                elif depth == 0 and words[0].startswith(("v", "i")):
                    top_level_sources.add(words[0])
            if analysis["source"].lower() not in top_level_sources:
                raise SimulationFailed(
                    f"Source {analysis['source']} is not a top-level source in the saved netlist. "
                    "Check its instance name in Xschem."
                )
        wrdata_path = "waveforms.dat" if isolated else raw_path.relative_to(root).as_posix()
        analysis_commands, axis, exported_signals = self._analysis_commands(analysis)
        phase_command = ""
        if analysis["type"] == "ac":
            phase_path = (
                "phase.dat" if isolated else (run_dir / "phase.dat").relative_to(root).as_posix()
            )
            phase_vectors = " ".join(f"180/PI*ph({spice_expression(s)})" for s in signals)
            phase_command = f"wrdata {phase_path} {phase_vectors}\n"
        seed_commands = f"setseed {random_seed}\nreset\n" if random_seed is not None else ""
        driver = (
            f"{model_header}{source}\n.control\nset wr_vecnames\nset wr_singlescale\n"
            f"{seed_commands}{analysis_commands}\n"
            f"wrdata {wrdata_path} {' '.join(spice_expression(s) for s in exported_signals)}\n"
            f"{phase_command}"
            "quit\n.endc\n.end\n"
        )
        self.projects._atomic_write(driver_path, driver)  # noqa: SLF001
        command = [*self._ngspice(pdk),
                   "simulation.cir" if isolated else driver_path.relative_to(root).as_posix()]
        await on_stage(analysis["type"], command)
        circuit = JobArtifact(name="simulation.cir", path=driver_path.relative_to(root).as_posix(),
                              mediaType="text/plain")
        curves = JobArtifact(name="waveforms.csv", path=csv_path.relative_to(root).as_posix(),
                             mediaType="text/csv; profile=waveform")
        job.artifacts = [circuit]
        parts = IgnoredParts(on_log)
        result = await self.runtime.run(command, run_dir if isolated else root, parts, cancel)
        if result.cancelled:
            return []
        ended = f"ngspice failed with exit code {result.returncode}" if result.returncode else ""
        left_out = parts.reason(None if drawing else circuit_text, circuit_file, whole)
        if left_out:
            if not ended and raw_path.is_file():  # for a look, not as an answer
                with contextlib.suppress(SimulationFailed):
                    self._convert_wrdata(raw_path, csv_path, exported_signals, axis)
                    job.artifacts = [curves, circuit]
            raise SimulationFailed(sentence(left_out, ended), left_out)
        if not ended and not raw_path.is_file():
            ended = "ngspice completed without producing waveform data"
        if ended:
            # A drawing has no lines, so there the recorded copy is named.
            reason = (spice_reason(parts.said, driver, circuit.path, 0, pdk, drawn=True)
                      if drawing else
                      spice_reason(parts.said, circuit_text, circuit_file,
                                   model_header.count("\n"), pdk))
            raise SimulationFailed(sentence(reason, ended), reason)
        artifacts = self._read_back(job, run_dir, root, analysis, circuit_text, circuit_file,
                                    drawn=bool(drawing))
        if random_seed is None:
            for hint in open_nodes(parts.said, circuit_text, model_header.count("\n")):
                await on_log(f"Hint: {hint}")
        if pdk_spinit:
            artifacts.append(
                JobArtifact(
                    name=".spiceinit",
                    path=(run_dir / ".spiceinit").relative_to(root).as_posix(),
                    mediaType="text/plain",
                )
            )
        if netlist.parent == run_dir:
            artifacts.append(
                JobArtifact(
                    name=netlist.name,
                    path=netlist.relative_to(root).as_posix(),
                    mediaType="text/plain",
                )
            )
        return await waveform_checks.finish(job, artifacts, csv_path, analysis,
                                            analog.get("checks"), run_dir, root, on_log)

    def _ngspice(self, pdk: str | None) -> list[str]:
        """The start of ngspice, without the circuit."""
        # PDK startup files (IHP's .spiceinit) expand $PDK_ROOT/$PDK from the environment.
        kit = ["env", f"PDK_ROOT={pdks.pdk_root(pdk, self.runtime)}", f"PDK={pdk}"] if pdk else []
        return [*kit, self.executable, "-b"]

    def _read_back(self, job: Job, run_dir: Path, root: Path, analysis: dict, circuit_text: str,
                   circuit_file: str, *, drawn: bool) -> list[JobArtifact]:
        """The curves that ngspice left in ``run_dir``. ``job.artifacts`` holds the circuit."""
        _, axis, exported_signals = self._analysis_commands(analysis)

        def curves(name: str, signals: list[str]) -> tuple[int, float]:
            path = run_dir / f"{name}.csv"
            ended = self._convert_wrdata(run_dir / f"{name}.dat", path, signals, axis)
            artifacts.append(JobArtifact(name=path.name, path=path.relative_to(root).as_posix(),
                                         mediaType="text/csv; profile=waveform"))
            return ended

        artifacts: list[JobArtifact] = []
        points, end = curves("waveforms", exported_signals)
        artifacts.extend(job.artifacts)
        if analysis["type"] == "transient" and (
                missed := missed_wave(circuit_text, circuit_file, end, points, drawn=drawn)):
            job.artifacts = artifacts  # for a look, not as an answer
            raise SimulationFailed(sentence(missed), missed)
        if analysis["type"] == "ac":
            curves("phase", [f"phase_deg({signal})" for signal in analysis["signals"]])
        return artifacts

    @staticmethod
    def _analysis_commands(analysis: dict) -> tuple[str, str, list[str]]:
        signals = analysis["signals"]
        kind = analysis["type"]
        if kind == "transient":
            return f"tran {analysis['step']} {analysis['stop']}", "time", signals
        start, stop = float_spice(analysis["start"]), float_spice(analysis["stop"])
        if stop <= start:
            raise SimulationFailed("Analysis stop must be greater than start")
        if kind == "dc":
            step = float_spice(analysis["step"])
            if step <= 0 or (stop - start) / step > 100000:
                raise SimulationFailed("DC sweep needs a positive step and at most 100,000 points")
            unit = "V" if analysis["source"].lower().startswith("v") else "A"
            return (
                f"dc {analysis['source']} {analysis['start']} "
                f"{analysis['stop']} {analysis['step']}",
                f"sweep_{unit}",
                signals,
            )
        if kind == "ac":
            if start <= 0:
                raise SimulationFailed("AC start frequency must be positive")
            return (
                f"alter @{analysis['source']}[acmag] = 1\n"
                f"ac dec {analysis['points']} {analysis['start']} {analysis['stop']}",
                "frequency_hz",
                [f"mag({signal})" for signal in signals],
            )
        raise SimulationFailed("Unsupported analog analysis")

    @staticmethod
    def _convert_wrdata(source: Path, target: Path, signals: list[str],
                        axis: str = "time") -> tuple[int, float]:
        """Write the curves. Returns how many points they have, and the last one."""
        rows: list[list[float]] = []
        for line in source.read_text(encoding="utf-8", errors="replace").splitlines():
            try:
                numeric = [float(value) for value in line.split()]
            except ValueError:
                continue
            if len(numeric) == len(signals) + 1:
                if not all(math.isfinite(value) for value in numeric):
                    raise SimulationFailed(f"The simulator gave no number at {axis} "
                                           f"{numeric[0]:.4g}. Look for a floating node or an "
                                           "abrupt source.")
                rows.append(numeric)
        if not rows:
            raise SimulationFailed("ngspice waveform output did not contain numeric samples")
        with target.open("w", encoding="utf-8", newline="") as handle:
            writer = csv.writer(handle)
            writer.writerow([axis, *signals])
            writer.writerows(rows)
        return len(rows), rows[-1][0]


def float_spice(value: str) -> float:
    match = re.fullmatch(r"(-?[0-9]+(?:\.[0-9]+)?)(meg|[fpnumkgt])?", value.lower())
    if not match:
        raise SimulationFailed("Invalid SPICE numeric value")
    scale = {
        None: 1,
        "f": 1e-15,
        "p": 1e-12,
        "n": 1e-9,
        "u": 1e-6,
        "m": 1e-3,
        "k": 1e3,
        "meg": 1e6,
        "g": 1e9,
        "t": 1e12,
    }
    return float(match[1]) * scale[match[2]]
