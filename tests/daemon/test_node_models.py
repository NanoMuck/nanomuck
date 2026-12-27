"""Device models, corners and statistics of each process node, as they reach the tools.

Nothing here starts a tool: the stand-ins write down the commands and answer. That a section name
is right, and that the models load, is proved only by a real run (docs/PDKS.md says which were
made). These tests hold the text still that a real run has seen, or will see.
"""

from __future__ import annotations

import asyncio
import hashlib
import io
import json
import os
import re
import subprocess
import tarfile
from pathlib import Path
from types import SimpleNamespace

import pytest
from nanomuckd import pdks
from nanomuckd.adapters import NgSpiceAdapter
from nanomuckd.adapters.cace import CaceAdapter
from nanomuckd.adapters.drawn_values import PLAIN_LINE, PLAIN_SCRIPT
from nanomuckd.adapters.monte_carlo import MonteCarloAdapter
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.events import EventHub
from nanomuckd.experiments.parameters import WORKFLOWS, applicability, describe
from nanomuckd.experiments.service import ExperimentManager, ExperimentRequest
from nanomuckd.jobs import JobManager
from nanomuckd.models import Job, ProjectInfo, RuntimeStatus
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime import ProcessResult, Runtime
from nanomuckd.runtime.base import background_process_kwargs
from test_setup_scripts import BASH, needs_bash, unix

ROOT = "/opt/siliconbench/pdks"
OWN = "/opt/siliconbench/pdks-ll/e73adb404573"
SKY130, GF180, SG13G2, SG13CMOS5L = "sky130A", "gf180mcuD", "ihp-sg13g2", "ihp-sg13cmos5l"
NETLIST = """* One transistor and its load.
Vdd vdd 0 1.2
XM1 out in 0 0 some_nmos w=1u l=0.13u
Rl vdd out 10k
.end
"""


class Tools(Runtime):
    """Every file of a kit is there, except the ones named in ``absent``."""

    def __init__(self, absent: str | None = None) -> None:
        self.absent = absent
        self.commands: list[list[str]] = []

    def status(self) -> RuntimeStatus:
        return RuntimeStatus(type="linux", status="available", detail="Test runtime")

    async def tool_version(self, executable: str) -> str | None:
        return "ngspice-44"

    def default_pdk_root(self) -> str:
        return ROOT

    async def path_is_file(self, path: str) -> bool:
        return self.absent is None or not path.endswith(self.absent)

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        self.commands.append(command)
        if command[0] == "cp":
            (cwd / command[-1]).write_text("* start-up file\n", encoding="utf-8")
        elif command[-1].endswith("simulation.cir"):
            folder = (cwd / command[-1]).parent
            (folder / "waveforms.dat").write_text("time v(out)\n0 0\n1 0.5\n", encoding="utf-8")
        return ProcessResult(returncode=0)


async def ignore(*_args) -> None:
    pass


def project(tmp_path: Path, pdk: str | None, *, corner: str = "tt", netlist: str = NETLIST,
            **settings) -> ProjectInfo:
    (tmp_path / "bench.cir").write_text(netlist, encoding="utf-8")
    analog = {"engine": "ngspice", "netlist": "bench.cir", "corner": corner,
              "analysis": {"type": "transient", "step": "1n", "stop": "1",
                           "signals": ["v(out)"]}}
    if pdk:
        analog["pdk"] = pdk
    return ProjectInfo(root=str(tmp_path), descriptorPath=str(tmp_path / "p.sbproj"),
                       descriptor={"schemaVersion": 1, "name": "p", "analog": analog, **settings})


def run(adapter, info: ProjectInfo, **options) -> None:
    asyncio.run(adapter.run(Job(id="run", projectRoot=info.root, projectName="p"), info,
                            asyncio.Event(), ignore, ignore, **options))


def monte_carlo(tmp_path: Path, pdk: str | None, variation: str, **options) -> tuple[Tools, Path]:
    """The commands of a run with one sample, and the folder of that sample."""
    info = project(tmp_path, pdk, monteCarlo={
        "samples": 1, "seed": 7, "variation": variation,
        "measurements": [{"name": "final", "signal": "v(out)"}]}, **options)
    tools = Tools()
    run(MonteCarloAdapter(tools, ProjectService()), info)
    return tools, tmp_path / ".wafersmith" / "runs" / "run" / "sample-0001"


# --------------------------------------------------------------------------------- SKY130 stays

SKY130_HEADER = (
    "* NanoMuck SkyWater SKY130 transistor-level simulation ({corner})\n"
    '.lib "/opt/siliconbench/pdks/sky130A/libs.tech/ngspice/sky130.lib.spice" {corner}\n')
SKY130_NETLIST = NETLIST.removesuffix("\n.end\n")


@pytest.mark.parametrize("corner", ["tt", "ss", "ff", "sf", "fs"])
def test_sky130_deck_and_commands_are_the_recorded_ones(tmp_path: Path, corner: str) -> None:
    tools = Tools()
    run(NgSpiceAdapter(tools, ProjectService()), project(tmp_path, SKY130, corner=corner))
    folder = tmp_path / ".wafersmith" / "runs" / "run"
    assert (folder / "simulation.cir").read_text(encoding="utf-8") == (
        SKY130_HEADER.format(corner=corner) + SKY130_NETLIST
        + "\n.control\nset wr_vecnames\nset wr_singlescale\ntran 1n 1\n"
          "wrdata waveforms.dat v(out)\nquit\n.endc\n.end\n")
    assert tools.commands == [
        ["cp", "/opt/siliconbench/pdks/sky130A/libs.tech/ngspice/spinit",
         ".wafersmith/runs/run/.spiceinit"],
        ["env", "PDK_ROOT=/opt/siliconbench/pdks", "PDK=sky130A", "ngspice", "-b",
         "simulation.cir"]]


@pytest.mark.parametrize(("variation", "section", "switches"), [
    ("mismatch", "tt", ".param mc_mm_switch=1\n.param mc_pr_switch=0\n"),
    ("process", "mc", ".param mc_mm_switch=0\n.param mc_pr_switch=1\n"),
    ("combined", "mc", ".param mc_mm_switch=1\n.param mc_pr_switch=1\n")])
def test_sky130_statistics_are_the_recorded_ones(tmp_path: Path, variation: str, section: str,
                                                 switches: str) -> None:
    """In the section tt the switch for process spread changes nothing."""
    tools, sample = monte_carlo(tmp_path, SKY130, variation)
    title, models = SKY130_HEADER.format(corner="tt").splitlines()
    assert (sample / "simulation.cir").read_text(encoding="utf-8") == (
        f"{title}\n{models.removesuffix(' tt')} {section}\n" + switches + SKY130_NETLIST
        + "\n.control\nset wr_vecnames\nset wr_singlescale\nsetseed 695425565\nreset\n"
          "tran 1n 1\nwrdata waveforms.dat v(out)\nquit\n.endc\n.end\n")
    assert (sample / ".spiceinit").read_text(encoding="utf-8") == (
        "* start-up file\n\nset seed=695425565\n")
    assert [command[0] for command in tools.commands] == ["cp", "env"]


def test_sky130_draws_mismatch_at_any_corner(tmp_path: Path) -> None:
    _, sample = monte_carlo(tmp_path, SKY130, "mismatch", corner="ss")
    assert 'sky130.lib.spice" ss\n.param' in (sample / "simulation.cir").read_text("utf-8")


# ------------------------------------------------------------------- the header of each node

TYPICAL = ("* The corner sets the transistors. Resistors, capacitors, bipolars and diodes stay "
           "typical.")


def header(pdk: str, root: str, corner: str = "tt", variation: str | None = None) -> list[str]:
    """The lines after the title, with the folder of the models cut off."""
    text = pdks.spice_model_header(pdk, root, corner, variation)
    assert text.endswith("\n")
    title, *lines = text.splitlines()
    assert title == (f"* NanoMuck {pdks.NODES[pdk].title} transistor-level simulation "
                     f"({corner})")
    folder = f"{root}/{pdk}/libs.tech/ngspice/"
    return [line.replace(folder, "") for line in lines]


@pytest.mark.parametrize(("corner", "section"), [
    ("tt", "typical"), ("ss", "ss"), ("ff", "ff"), ("sf", "sf"), ("fs", "fs")])
def test_gf180_loads_every_device_at_every_corner(corner: str, section: str) -> None:
    assert header(GF180, ROOT, corner) == [
        '.include "design.ngspice"',
        f'.lib "sm141064.ngspice" {section}',
        f'.lib "smbb000149.ngspice" {section}',
        '.lib "sm141064.ngspice" res_typical',
        '.lib "sm141064.ngspice" cap_mim',
        '.lib "sm141064.ngspice" mimcap_typical',
        '.lib "sm141064.ngspice" moscap_typical',
        '.lib "sm141064.ngspice" bjt_typical',
        '.lib "sm141064.ngspice" diode_typical',
        TYPICAL]


@pytest.mark.parametrize("corner", ["tt", "ss", "ff", "sf", "fs"])
def test_sg13g2_loads_every_device_at_every_corner(corner: str) -> None:
    assert header(SG13G2, ROOT, corner) == [
        f'.lib "models/cornerMOSlv.lib" mos_{corner}',
        f'.lib "models/cornerMOShv.lib" mos_{corner}',
        '.lib "models/cornerRES.lib" res_typ',
        '.lib "models/cornerCAP.lib" cap_typ',
        '.lib "models/cornerHBT.lib" hbt_typ',
        '.lib "models/cornerDIO.lib" dio_tt',
        TYPICAL]


@pytest.mark.parametrize("corner", ["tt", "ss", "ff", "sf", "fs"])
def test_sg13cmos5l_loads_every_device_at_every_corner(corner: str) -> None:
    assert header(SG13CMOS5L, OWN, corner) == [
        f'.lib "models/cornerMOSlv.lib" mos_{corner}',
        f'.lib "models/cornerMOShv.lib" mos_{corner}',
        '.lib "models/cornerRES.lib" res_typ',
        '.lib "models/cornerCAP.lib" cap_typ',
        '.lib "models/cornerMOSCAP.lib" moscap_tt',
        '.lib "models/cornerPNP.lib" typ',
        '.lib "models/cornerDIO.lib" dio_tt',
        TYPICAL]


def test_statistics_of_gf180() -> None:
    assert pdks.variations(GF180) == ("mismatch", "process", "combined")
    plain = header(GF180, ROOT, "ss")
    assert header(GF180, ROOT, "ss", "mismatch") == [*plain, ".param sw_stat_mismatch=1"]
    spread = [
        '.include "design.ngspice"',
        '.lib "sm141064.ngspice" statistical',
        '.lib "smbb000149.ngspice" statistical',
        '.lib "sm141064.ngspice" res_statistical',
        '.lib "sm141064.ngspice" cap_mim',
        '.lib "sm141064.ngspice" mimcap_statistical',
        '.lib "sm141064.ngspice" moscap_typical',
        '.lib "sm141064.ngspice" bjt_statistical',
        '.lib "sm141064.ngspice" diode_typical',
        TYPICAL]
    assert header(GF180, ROOT, "tt", "process") == [*spread, ".param sw_stat_global=1"]
    assert header(GF180, ROOT, "tt", "combined") == [
        *spread, ".param sw_stat_mismatch=1", ".param sw_stat_global=1"]
    for kind in ("process", "combined"):
        with pytest.raises(ValueError, match="around the typical corner only.*it is ss"):
            pdks.spice_model_header(GF180, ROOT, "ss", kind)


def test_statistics_of_the_ihp_nodes() -> None:
    assert header(SG13G2, ROOT, "fs", "mismatch")[:7] == [
        '.lib "models/cornerMOSlv.lib" mos_fs_mismatch',
        '.lib "models/cornerMOShv.lib" mos_fs_mismatch',
        '.lib "models/cornerRES.lib" res_typ_mismatch',
        '.lib "models/cornerCAP.lib" cap_typ_mismatch',
        '.lib "models/cornerHBT.lib" hbt_typ_mismatch',
        '.lib "models/cornerDIO.lib" dio_tt',
        TYPICAL]
    said = header(SG13G2, ROOT, "fs", "mismatch")[7:]
    assert "+1 sigma" in " ".join(said) and all(line.startswith("* ") for line in said)
    assert header(SG13CMOS5L, OWN, "ff", "mismatch") == [
        '.lib "models/cornerMOSlv.lib" mos_ff_mismatch',
        '.lib "models/cornerMOShv.lib" mos_ff_mismatch',
        '.lib "models/cornerRES.lib" res_typ_mismatch',
        '.lib "models/cornerCAP.lib" cap_typ_mismatch',
        '.lib "models/cornerMOSCAP.lib" moscap_tt_mismatch',
        '.lib "models/cornerPNP.lib" typ',
        '.lib "models/cornerDIO.lib" dio_tt',
        TYPICAL]
    for pdk in (SG13G2, SG13CMOS5L):
        assert pdks.variations(pdk) == ("mismatch",)
        for kind in ("process", "combined"):
            with pytest.raises(ValueError, match="supports: tolerance, mismatch"):
                pdks.spice_model_header(pdk, ROOT, "tt", kind)


def test_a_node_without_models_has_no_corner_and_no_statistics() -> None:
    assert pdks.variations("asap7") == pdks.variations(None) == pdks.variations("nowhere") == ()
    with pytest.raises(ValueError, match="asap7 has no analog model support"):
        pdks.spice_model_header("asap7", ROOT, "tt")
    for pdk in (SKY130, GF180, SG13G2, SG13CMOS5L):
        assert pdks.NODES[pdk].summary()["analogCorners"] == ["ff", "fs", "sf", "ss", "tt"]
        with pytest.raises(ValueError, match="no hot corner"):
            pdks.spice_model_header(pdk, ROOT, "hot")


# --------------------------------------------------------------------------- ngspice on a node


def test_sg13cmos5l_runs_from_its_own_kit_folder_with_the_runtimes_ngspice(tmp_path) -> None:
    tools = Tools()
    run(NgSpiceAdapter(tools, ProjectService()), project(tmp_path, SG13CMOS5L, corner="sf"))
    deck = (tmp_path / ".wafersmith/runs/run/simulation.cir").read_text(encoding="utf-8")
    assert f'.lib "{OWN}/{SG13CMOS5L}/libs.tech/ngspice/models/cornerMOSlv.lib" mos_sf' in deck
    assert f"{ROOT}/" not in deck
    assert tools.commands == [
        ["cp", f"{OWN}/{SG13CMOS5L}/libs.tech/ngspice/.spiceinit",
         ".wafersmith/runs/run/.spiceinit"],
        ["env", f"PDK_ROOT={OWN}", f"PDK={SG13CMOS5L}", "ngspice", "-b", "simulation.cir"]]


def test_gf180_has_no_start_up_file(tmp_path: Path) -> None:
    tools = Tools()
    run(NgSpiceAdapter(tools, ProjectService()), project(tmp_path, GF180))
    assert [command[0] for command in tools.commands] == ["env"]


@pytest.mark.parametrize(("pdk", "model"), [
    (pdk, model) for pdk in (SG13G2, SG13CMOS5L) for model in pdks.NODES[pdk].analog.needs_osdi])
def test_each_missing_compiled_model_stops_the_run_and_names_the_step(tmp_path: Path, pdk: str,
                                                                     model: str) -> None:
    tools = Tools(absent=f"/{model}")
    with pytest.raises(SimulationFailed) as caught:
        run(NgSpiceAdapter(tools, ProjectService()), project(tmp_path, pdk))
    assert f"compiled model {model} is missing" in str(caught.value)
    assert "no button that compiles the models. The command stands in the guide" in str(
        caught.value)
    assert tools.commands == []


@pytest.mark.parametrize(("pdk", "absent", "step"), [
    (SKY130, "sky130.lib.spice", "Runtime setup"),
    (GF180, "smbb000149.ngspice", "press How to install"),
    (SG13G2, "cornerHBT.lib", "press How to install"),
    (SG13CMOS5L, "cornerPNP.lib", "first ASIC build")])
def test_a_missing_model_file_names_the_step_that_brings_it(tmp_path: Path, pdk: str, absent: str,
                                                            step: str) -> None:
    with pytest.raises(SimulationFailed, match=f"{re.escape(absent)}.*{re.escape(step)}"):
        run(NgSpiceAdapter(Tools(absent=absent), ProjectService()), project(tmp_path, pdk))


def test_installation_of_sg13cmos5l_keeps_tiles_and_circuits_apart(tmp_path, monkeypatch) -> None:
    """The first build brings the kit without compiled models, and a tile needs none."""
    profile = pdks.NODES[SG13CMOS5L]

    class Kit(Tools):
        async def read_text(self, path: str, limit: int = 65536) -> str | None:
            return f"IHP-Open-PDK {profile.librelane_pin}\n" if path.endswith("SOURCES") else None

        async def path_is_dir(self, path: str) -> bool:
            return True

    state = asyncio.run(pdks.installation(profile, Kit(absent=".osdi")))
    assert state["pinMatches"] and state["missing"] == [] and not state["analogReady"]
    assert "no button that compiles the models" in state["detail"]
    state = asyncio.run(pdks.installation(profile, Kit(absent="cornerPNP.lib")))
    assert state["missing"] == ["model library cornerPNP.lib"] and not state["analogReady"]
    state = asyncio.run(pdks.installation(profile, Kit()))
    assert state["analogReady"] and state["detail"] == "Installed and complete."


# ------------------------------------------------------------------------------- Monte Carlo


def test_statistics_lines_come_after_the_models_and_before_the_circuit(tmp_path: Path) -> None:
    _, sample = monte_carlo(tmp_path, GF180, "combined")
    lines = (sample / "simulation.cir").read_text(encoding="utf-8").splitlines()
    switch = lines.index(".param sw_stat_global=1")
    assert max(i for i, line in enumerate(lines) if line.startswith(".lib")) < switch
    assert switch < lines.index("* One transistor and its load.")


@pytest.mark.parametrize(("pdk", "kind", "corner", "reason"), [
    (None, "mismatch", "tt", "set analog.pdk"),
    (SG13G2, "process", "tt", "supports: tolerance, mismatch"),
    (SG13CMOS5L, "combined", "tt", "supports: tolerance, mismatch"),
    (GF180, "process", "ff", "typical corner only"),
    (SKY130, "process", "ss", "typical corner only"),
    (SKY130, "combined", "sf", "typical corner only"),
    ("asap7", "mismatch", "tt", "no analog model support")])
def test_refused_statistics_start_nothing(tmp_path: Path, pdk: str | None, kind: str, corner: str,
                                          reason: str) -> None:
    info = project(tmp_path, pdk, corner=corner, monteCarlo={
        "samples": 1, "seed": 7, "variation": kind,
        "measurements": [{"name": "final", "signal": "v(out)"}]})
    tools = Tools()
    with pytest.raises(SimulationFailed, match=reason):
        run(MonteCarloAdapter(tools, ProjectService()), info)
    assert tools.commands == []


def test_samples_outside_their_limits_fail_the_run_and_keep_the_report(tmp_path: Path) -> None:
    info = project(tmp_path, None, monteCarlo={
        "samples": 2, "seed": 7, "variation": "tolerance",
        "parameters": {"r": {"distribution": "uniform", "minimum": 1, "maximum": 2}},
        "measurements": [{"name": "final", "signal": "v(out)", "maximum": 0.4}]},
        netlist=NETLIST.replace("Rl vdd out 10k", ".param r=1\nRl vdd out {r}"))
    job = Job(id="run", projectRoot=info.root, projectName="p")
    with pytest.raises(SimulationFailed, match="2 of 2 samples are outside the limits"):
        asyncio.run(MonteCarloAdapter(Tools(), ProjectService()).run(
            job, info, asyncio.Event(), ignore, ignore))
    assert {"monte-carlo.json", "samples.csv"} <= {item.name for item in job.artifacts}


class Drawing(Tools):
    """Xschem writes this netlist."""

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        if "xschem" in command:
            folder = cwd / command[command.index("--netlist_path") + 1]
            (folder / f"{Path(command[-1]).stem}.spice").write_text(
                "** sch_path: a drawing\n" + NETLIST.replace("Rl vdd out 10k",
                    ".param r=1\nRl vdd out {r} ad=\"expr('1+1')\""), encoding="utf-8")
        return await super().run(command, cwd, on_output, cancel)


def drawn(tmp_path: Path, *, netlist: bool, pdk: str | None = None) -> tuple[Drawing, list, str]:
    """Two samples of a project with a drawing: the commands, the log and the first sample."""
    info = project(tmp_path, pdk, monteCarlo={
        "samples": 2, "seed": 7, "variation": "tolerance",
        "parameters": {"r": {"distribution": "uniform", "minimum": 1, "maximum": 2}},
        "measurements": [{"name": "final", "signal": "v(out)"}]},
        netlist=NETLIST.replace("Rl vdd out 10k", ".param r=9\nRwritten vdd out {r}"))
    (tmp_path / "top.sch").write_text("v {xschem version=3.4.6}\n", encoding="utf-8")
    info.descriptor["analog"]["schematic"] = "top.sch"
    if not netlist:
        del info.descriptor["analog"]["netlist"]
    tools, log = Drawing(), []

    async def heard(line: str) -> None:
        log.append(line)

    asyncio.run(MonteCarloAdapter(tools, ProjectService()).run(
        Job(id="run", projectRoot=info.root, projectName="p"), info, asyncio.Event(), ignore,
        heard))
    sample = tmp_path / ".wafersmith" / "runs" / "run" / "sample-0001" / "bench.cir"
    return tools, log, sample.read_text(encoding="utf-8")


@pytest.mark.parametrize("pdk", [None, SKY130, GF180])
def test_the_samples_of_a_drawing_come_from_the_drawing(tmp_path: Path, pdk: str | None) -> None:
    tools, log, sample = drawn(tmp_path, netlist=False, pdk=pdk)
    exports = [command for command in tools.commands if "xschem" in command]
    assert len(exports) == 1 and exports[0][-1] == "top.sch"  # once for all samples
    assert ("--rcfile" in exports[0]) == (pdk is not None)
    assert "Rl vdd out {r} ad=\"'1+1'\"" in sample and ".param r=1." in sample
    assert log[0] == "The samples are made from top.sch."


def test_a_netlist_beside_a_drawing_is_a_test_of_its_own(tmp_path: Path) -> None:
    tools, log, sample = drawn(tmp_path, netlist=True)
    assert not any("xschem" in command for command in tools.commands)
    assert "Rwritten vdd out {r}" in sample
    assert log[0] == "The samples are made from bench.cir, not the drawing top.sch."


def test_a_drawing_with_missing_symbols_of_the_kit_starts_nothing(tmp_path: Path) -> None:
    info = project(tmp_path, GF180, monteCarlo={
        "samples": 1, "seed": 7, "variation": "mismatch",
        "measurements": [{"name": "final", "signal": "v(out)"}]})
    info.descriptor["analog"] |= {"schematic": "top.sch", "netlist": None}
    tools = Tools(absent="xschemrc")
    with pytest.raises(SimulationFailed, match="is missing"):
        run(MonteCarloAdapter(tools, ProjectService()), info)
    assert tools.commands == []


class Curves(Tools):
    """An ngspice that writes these curves for every sample."""

    def __init__(self, curves: str) -> None:
        super().__init__()
        self.curves = curves

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        result = await super().run(command, cwd, on_output, cancel)
        if command[-1].endswith("simulation.cir"):
            folder = (cwd / command[-1]).parent
            (folder / "waveforms.dat").write_text(self.curves, encoding="utf-8")
            (folder / "phase.dat").write_text(self.curves, encoding="utf-8")
        return result


def measured(tmp_path: Path, curves: str, *measurements: dict, analysis: dict | None = None,
             fails: str | None = None) -> dict:
    """The report of a Monte Carlo run with one sample."""
    info = project(tmp_path, None, monteCarlo={
        "samples": 1, "seed": 7, "measurements": list(measurements)})
    if analysis:
        info.descriptor["analog"]["analysis"] = {"signals": ["v(out)"], **analysis}
    if fails:
        with pytest.raises(SimulationFailed, match=fails):
            run(MonteCarloAdapter(Curves(curves), ProjectService()), info)
    else:
        run(MonteCarloAdapter(Curves(curves), ProjectService()), info)
    report = tmp_path / ".wafersmith" / "runs" / "run" / "monte-carlo.json"
    return json.loads(report.read_text(encoding="utf-8")) if report.is_file() else {}


# 1 V for 1 ns of 1 s: three rows, and the average of the rows would be 0.33.
PULSE = "time v(out)\n0 0\n1e-9 1\n1 0\n"


def test_the_average_is_weighted_with_time(tmp_path: Path) -> None:
    signal = {"signal": "v(out)"}
    report = measured(
        tmp_path, PULSE, {"name": "mean", "statistic": "mean", **signal},
        {"name": "half", "statistic": "mean", "from": "0.5", "to": "1", **signal},
        {"name": "at_half", "at": "0.5", **signal}, {"name": "last", **signal},
        {"name": "top", "statistic": "maximum", **signal})
    values = report["records"][0]["measurements"]
    assert values == {"mean": pytest.approx(0.5), "half": pytest.approx(0.25),
                      "at_half": pytest.approx(0.5), "last": 0, "top": 1}
    assert report["summary"]["half"]["where"] == "mean from 500 ms to 1 s"
    assert report["summary"]["at_half"]["where"] == "at 500 ms"


def test_an_ac_run_finds_its_signal(tmp_path: Path) -> None:
    analysis = {"type": "ac", "source": "Vdd", "start": "1", "stop": "100", "points": 1}
    report = measured(tmp_path, "f mag(v(out))\n1 1\n10 0.7\n100 0.1\n",
                      {"name": "last", "signal": "v(out)"},
                      {"name": "top", "signal": "V(out)", "statistic": "maximum"},
                      analysis=analysis)
    assert report["records"][0]["measurements"] == {"last": 0.1, "top": 1}
    assert report["summary"]["last"]["unit"] == ""


def test_a_signal_that_is_not_there_is_named(tmp_path: Path) -> None:
    measured(tmp_path, PULSE, {"name": "gain", "signal": "v(ouut)"},
             fails=r"gain: v\(ouut\) is not one of the signals of this analysis")


def test_every_measurement_has_its_own_verdict(tmp_path: Path) -> None:
    report = measured(
        tmp_path, PULSE,
        {"name": "last", "signal": "v(out)", "minimum": -0.1, "maximum": 0.1},
        {"name": "top", "signal": "v(out)", "statistic": "maximum", "maximum": 0.5},
        fails="1 of 1 samples are outside the limits")
    summary = report["summary"]
    assert (summary["last"]["limits"], summary["last"]["inside"]) == (
        {"minimum": -0.1, "maximum": 0.1}, 1)
    assert (summary["top"]["limits"], summary["top"]["inside"]) == (
        {"minimum": None, "maximum": 0.5}, 0)
    assert summary["top"]["unit"] == "V"
    assert report["records"][0]["passed"] is False


@pytest.mark.parametrize(("place", "valid"), [
    ({}, True), ({"statistic": "mean"}, True), ({"at": "1m"}, True),
    ({"from": "0", "to": "1m"}, True), ({"from": "0", "to": "1m", "statistic": "mean"}, True),
    ({"from": "0"}, False), ({"at": "1m", "statistic": "mean"}, False),
    ({"at": "1m", "from": "0", "to": "1m"}, False), ({"at": "10 ms"}, False)])
def test_a_measurement_says_where_it_measures(tmp_path: Path, place: dict, valid: bool) -> None:
    projects = ProjectService()
    descriptor = projects.create(str(tmp_path), "Where", "rc-transient").descriptor
    spread = {"r": {"distribution": "uniform", "minimum": 1, "maximum": 2}}
    descriptor["monteCarlo"] = {"samples": 2, "seed": 1, "parameters": spread, "measurements": [
        {"name": "out", "signal": "v(out)", **place}]}
    if valid:
        projects._validate(descriptor)
    else:
        with pytest.raises(ProjectError):
            projects._validate(descriptor)


def test_sg13cmos5l_mismatch_without_a_marked_device_is_refused(tmp_path: Path) -> None:
    """At this revision such a run would "succeed" with the same value in every sample."""
    with pytest.raises(SimulationFailed, match="only when their own line says mm_ok=1"):
        monte_carlo(tmp_path, SG13CMOS5L, "mismatch")
    tools, sample = monte_carlo(tmp_path, SG13CMOS5L, "mismatch",
                                netlist=NETLIST.replace("l=0.13u", "l=0.13u mm_ok=1"))
    assert "mos_tt_mismatch" in (sample / "simulation.cir").read_text(encoding="utf-8")
    assert tools.commands[-1][:3] == ["env", f"PDK_ROOT={OWN}", f"PDK={SG13CMOS5L}"]


@pytest.mark.parametrize(("line", "varies"), [
    ("XM1 d g s b sg13_lv_nmos w=1u l=0.13u mm_ok=1", True),
    ("xm1 d g s b sg13_lv_nmos w=1u l=0.13u MM_OK = 1", True),
    ("XM1 d g s b sg13_lv_nmos w=1u l=0.13u\n+ ng=1 mm_ok=1 m=1", True),
    ("XM1 d g s b sg13_lv_nmos w=1u l=0.13u mm_ok=0", False),
    ("XM1 d g s b sg13_lv_nmos w=1u l=0.13u mm_ok=10", False),
    ("* XM1 d g s b sg13_lv_nmos mm_ok=1", False),
    (".param mm_ok=1", False)])
def test_which_lines_mark_a_device(line: str, varies: bool) -> None:
    assert (pdks.unmarked_mismatch(SG13CMOS5L, line) is None) is varies
    assert pdks.unmarked_mismatch(SG13G2, line) is None  # there every device varies


# -------------------------------------------------------------------------------------- CACE


def datasheet(tmp_path: Path, pdk: str | None, sheet: str = "name: x\n") -> ProjectInfo:
    (tmp_path / "sheet.yaml").write_text(sheet, encoding="utf-8")
    return project(tmp_path, pdk, characterization={"datasheet": "sheet.yaml"})


CACE = ["cace", "sheet.yaml", "--source", "schematic", "--run-path",
        ".wafersmith/runs/run/cace", "--no-progress-bar", "--sequential"]


@pytest.fixture(autouse=True)
def one_case_at_a_time(monkeypatch: pytest.MonkeyPatch) -> None:
    """The commands below do not depend on the memory that is free on this computer."""
    monkeypatch.setattr("nanomuckd.adapters.cace.cases_at_once", lambda: (1, "a test"))


def test_cace_without_a_node_runs_sky130_without_its_start_up_file(tmp_path: Path) -> None:
    tools = Tools()
    run(CaceAdapter(tools, ProjectService()), datasheet(tmp_path, None))
    (characterize,) = tools.commands
    assert characterize[5:] == ["env", f"PDK_ROOT={ROOT}", "PDK=sky130A", *CACE]
    startup = (tmp_path / characterize[4] / ".spiceinit").read_text(encoding="utf-8")
    assert startup.split("\n") == ["", PLAIN_LINE, ""]


@pytest.mark.parametrize(("pdk", "root", "startup"), [
    (SKY130, ROOT, "spinit"), (SG13G2, ROOT, ".spiceinit"), (SG13CMOS5L, OWN, ".spiceinit")])
def test_cace_gives_every_case_the_start_up_file_of_the_node(tmp_path: Path, pdk: str, root: str,
                                                             startup: str) -> None:
    tools = Tools()
    run(CaceAdapter(tools, ProjectService()), datasheet(tmp_path, pdk, f"PDK: {pdk}\n"))
    copy, characterize = tools.commands
    folder = ".wafersmith/runs/run/init"
    assert copy == ["cp", f"{root}/{pdk}/libs.tech/ngspice/{startup}", f"{folder}/.spiceinit"]
    assert characterize[:2] == ["bash", "-c"] and characterize[4] == folder
    assert characterize[5:] == ["env", f"PDK_ROOT={root}", f"PDK={pdk}", *CACE]


def test_cace_on_gf180_needs_no_start_up_file(tmp_path: Path) -> None:
    tools = Tools()
    run(CaceAdapter(tools, ProjectService()), datasheet(tmp_path, GF180))
    assert tools.commands == [["env", f"PDK_ROOT={ROOT}", f"PDK={GF180}", *CACE]]


def test_cace_refuses_a_datasheet_for_another_node(tmp_path: Path) -> None:
    """CACE would follow the datasheet and mix the two kits without a word."""
    tools = Tools()
    with pytest.raises(SimulationFailed, match="says PDK: sky130A, but analog.pdk .* gf180mcuD"):
        run(CaceAdapter(tools, ProjectService()),
            datasheet(tmp_path, GF180, "name: x\nPDK: sky130A\n"))
    with pytest.raises(SimulationFailed, match="compiled model mosvar.osdi is missing"):
        run(CaceAdapter(Tools(absent="mosvar.osdi"), ProjectService()),
            datasheet(tmp_path, SG13G2))
    assert tools.commands == []


@needs_bash
def test_the_start_up_folder_reaches_the_tool_as_a_full_path(tmp_path: Path) -> None:
    tools = Tools()
    run(CaceAdapter(tools, ProjectService()), datasheet(tmp_path, SKY130))
    words = tools.commands[-1][:5]
    assert BASH is not None
    shown = subprocess.run([BASH[0], *words[1:], "bash", "-c",
                            'echo "$SPICE_USERINIT_DIR|$1|${NANOMUCK_PLAIN_VALUES:0:3}"',
                            "x", "a b"], cwd=tmp_path, capture_output=True, text=True, check=True,
                           env={**os.environ, "PATH": str(Path(BASH[0]).parent)},
                           **background_process_kwargs()).stdout.strip()
    folder, argument, script = shown.split("|")
    assert script == PLAIN_SCRIPT[:3]
    assert folder.startswith("/") and folder.endswith("/.wafersmith/runs/run/init")
    assert argument == "a b"


# ------------------------------------------------------------------------------- experiments


@pytest.mark.parametrize("template", ["gf180-node", "ihp-node"])
def test_a_corner_sweep_can_be_planned_on_each_node(tmp_path: Path, template: str) -> None:
    projects = ProjectService()
    info = projects.create(str(tmp_path), "Node", template)
    jobs = JobManager(NgSpiceAdapter(Tools(), projects), EventHub(), projects,
                      job_prefix="spice", job_kind="analog_simulation")
    manager = ExperimentManager(projects, EventHub(), Tools(), flow_jobs=None, analog_jobs=jobs,
                                librelane=None, project_busy=lambda _root: False)
    plan = manager.plan(info, ExperimentRequest.model_validate({
        "descriptorPath": info.descriptorPath, "name": "Corners", "workflow": "analog",
        "parameters": [{"id": "analog.corner", "values": ["ss", "ff", "sf", "fs"]}]}))
    assert plan["errors"] == []
    assert [c["settings"]["analog.corner"] for c in plan["candidates"]] == [
        "tt", "ss", "ff", "sf", "fs"]


def test_the_corner_parameter_names_every_node_that_has_models() -> None:
    corner = next(spec for spec in WORKFLOWS["analog"].parameters if spec.id == "analog.corner")
    with_models = {name for name, node in pdks.NODES.items() if node.analog}
    assert all(name in corner.description for name in with_models)
    assert set(describe(corner, ProjectService())["options"]) == set(pdks.CORNERS)
    for name in with_models:
        with_kit = {"analog": {"pdk": name}}
        project = SimpleNamespace(descriptor=with_kit)
        assert applicability(corner, with_kit, project) == (True, None)
    for analog in ({}, {"pdk": "asap7"}, {"pdk": "nowhere"}):
        without = {"analog": analog}
        usable, reason = applicability(corner, without, SimpleNamespace(descriptor=without))
        assert not usable and "sky130A" in reason


@pytest.mark.parametrize(("pdk", "root"), [(GF180, ROOT), (SG13CMOS5L, OWN)])
def test_an_experiment_records_the_folder_of_its_kit(tmp_path: Path, pdk: str, root: str) -> None:
    read: list[str] = []

    class Reader(Tools):
        async def read_text(self, path: str, limit: int = 65536) -> str | None:
            read.append(path)
            return None

    projects, tools = ProjectService(), Reader()
    jobs = JobManager(NgSpiceAdapter(tools, projects), EventHub(), projects)
    manager = ExperimentManager(projects, EventHub(), tools, flow_jobs=None, analog_jobs=jobs,
                                librelane=None, project_busy=lambda _root: False)
    found = asyncio.run(manager._environment("analog", project(tmp_path, pdk).descriptor))
    assert found["pdk"] == pdk and found["pdkRoot"] == root
    assert read == [f"{root}/{pdk}/.config/nodeinfo.json"]


# ------------------------------------------------------------- layout files, for other packages


def test_layout_files_of_each_node() -> None:
    files = {pdk: pdks.physical_files(pdk, Tools()) for pdk in pdks.NODES if pdk != "asap7"}
    assert files[SKY130] == {
        "Magic configuration": f"{ROOT}/sky130A/libs.tech/magic/sky130A.magicrc",
        "Netgen setup": f"{ROOT}/sky130A/libs.tech/netgen/sky130A_setup.tcl",
        "KLayout technology": f"{ROOT}/sky130A/libs.tech/klayout/tech/sky130A.lyt",
        "KLayout layer names": f"{ROOT}/sky130A/libs.tech/klayout/tech/sky130A.lyp",
        "KLayout DRC rules": f"{ROOT}/sky130A/libs.tech/klayout/drc/sky130A_mr.drc"}
    assert "KLayout DRC rules" not in files[GF180] and "KLayout LVS rules" not in files[GF180]
    assert pdks.NODES[GF180].physical.drc_deck is None and pdks.NODES[GF180].klayout_drc_asset
    for pdk, root, short in ((SG13G2, ROOT, "sg13g2"), (SG13CMOS5L, OWN, "sg13cmos5l")):
        assert files[pdk]["KLayout LVS rules"] == (
            f"{root}/{pdk}/libs.tech/klayout/tech/lvs/{short}.lvs")
        assert all(path.startswith(f"{root}/{pdk}/") for path in files[pdk].values())
    with pytest.raises(ValueError, match="no layout support"):
        pdks.physical_files("asap7", Tools())
    for node in pdks.NODES.values():
        if node.physical:
            assert set(node.physical.typical_liberty) == set(node.scls)


def test_layout_tools_run_plainly_except_on_the_node_with_its_own_toolchain() -> None:
    words = ("magic", "-dnull", "-noconsole")
    for pdk in (None, SKY130, GF180, SG13G2):
        assert pdks.tool_command(pdk, *words) == list(words)
    own = pdks.tool_command(SG13CMOS5L, *words, script="run/ll-run.sh")
    assert own == pdks.own_toolchain_command(pdks.NODES[SG13CMOS5L], "exec", *words,
                                             script="run/ll-run.sh")
    assert own[:2] == ["bash", "run/ll-run.sh"] and own[-4:] == ["exec", *words]


# ------------------------------------------------------------------------- the install script

SCRIPT = Path(__file__).resolve().parents[2] / "runtime" / "linux" / "install-pdk-nodes.sh"
FILE = re.compile(r"^(\d+) ([0-9a-f]{64}) (\w+) (\S+)$", re.M)
# Functions of the shell that runs the script, because starting a program is slow on Windows.
# The real curl is never reached: the files of the release lie in a folder.
FUNCTIONS = r"""
sudo() { shift 2; if [[ "$1" == *=* ]]; then env "$@"; else "$@"; fi; }
dpkg() { return 0; }
apt-get() { echo "apt-get $*" >>"$CALLS"; }
chown() { return 0; }
install() { mkdir -p "${@: -1}"; }
curl() { echo "curl $*" >>"$CALLS"; local url="${@: -3:1}"; cp "$FAR/${url##*/}" "${@: -1}"; }
"""
STAND_INS = {  # started by tar, and by the second shell of the script
    "zstd": "exec cat\n",
    "nix": 'echo "nix $*" >>"$CALLS"\nversion="$PDK_ROOT/ciel/$FAMILY/versions/${@: -1}"\n'
           'for kit in "$version"/*/; do rm -rf "$PDK_ROOT/$(basename "$kit")"; '
           'cp -r "$kit" "$PDK_ROOT/"; done\n',
}


def test_install_script_agrees_with_the_registry() -> None:
    text = SCRIPT.read_text(encoding="utf-8")
    assert "\r" not in text
    for pdk in (GF180, SG13G2):
        assert f"revision={pdks.NODES[pdk].librelane_pin}\n" in text
    own = pdks.NODES[SG13CMOS5L]
    assert f"$own_pdk_root/{own.librelane_pin[:12]}/{SG13CMOS5L}" in text
    assert f"own_pdk_root={pdks.OWN_PDK_ROOT}\n" in text
    compiled = {f"{Path(source).stem}.osdi" for source in re.findall(r"\w+/\w+\.va\b", text)}
    assert compiled == set(own.analog.needs_osdi) > set(pdks.NODES[SG13G2].analog.needs_osdi)
    files = {name: int(size) for size, _, name, _ in FILE.findall(text) if name != "common"}
    assert {*pdks.NODES[GF180].scls, *pdks.NODES[SG13G2].scls} <= set(files)
    for step in ("osdi", *(pdks.NODES[pdk].family for pdk in (GF180, SG13G2))):
        assert step in text


class Linux:
    """A folder that plays the Linux system, with small files in place of the release's."""

    def __init__(self, folder: Path) -> None:
        self.folder = folder
        (folder / "bin").mkdir()
        (folder / "far").mkdir()
        for name, body in STAND_INS.items():
            path = folder / "bin" / name
            path.write_text(f"#!/usr/bin/env bash\n{body}", encoding="utf-8", newline="\n")
            path.chmod(0o755)
        (folder / "functions.sh").write_text(FUNCTIONS, encoding="utf-8", newline="\n")
        self.text = SCRIPT.read_text(encoding="utf-8")
        profile = folder / "nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh"
        profile.parent.mkdir(parents=True)
        profile.touch()
        pins = folder / "opt/siliconbench/sources/librelane/librelane/pdk_hashes.yaml"
        pins.parent.mkdir(parents=True)
        pins.write_text("".join(f"{pdks.NODES[pdk].family}: {pdks.NODES[pdk].librelane_pin}\n"
                                for pdk in (GF180, SG13G2)), encoding="utf-8")
        self.pins = pins
        self.pdks = folder / "opt/siliconbench/pdks"

    def release(self, pdk: str, contents: dict[str, dict[str, str]]) -> None:
        """Files ``<name>.tar.zst`` in place of the real ones, and their digests in the script."""
        for name, members in contents.items():
            raw = io.BytesIO()
            with tarfile.open(fileobj=raw, mode="w") as archive:
                for path, text in members.items():
                    info = tarfile.TarInfo(f"{pdk}/{path}")
                    info.size = len(text)
                    archive.addfile(info, io.BytesIO(text.encode()))
            (self.folder / "far" / f"{name}.tar.zst").write_bytes(raw.getvalue())
            digest = hashlib.sha256(raw.getvalue()).hexdigest()
            family = self.text.index(f"    {pdks.NODES[pdk].family}) cat")
            start = re.compile(rf"^\d+ [0-9a-f]{{64}} {name} ", re.M).search(self.text, family)
            assert start
            self.text = (self.text[:start.start()] + f"{len(raw.getvalue())} {digest} {name} "
                         + self.text[start.end():])

    def run(self, *words: str) -> tuple[int, str, list[str]]:
        assert BASH is not None
        calls = self.folder / "calls"
        calls.write_text("", encoding="utf-8")
        script = self.folder / "install.sh"
        script.write_text(re.sub(r"(?<![\w.}/$-])/(?=(?:opt|nix)/)", f"{unix(self.folder)}/",
                                 self.text), encoding="utf-8", newline="\n")
        done = subprocess.run(
            [BASH[0], unix(script), *words], cwd=self.folder, stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, encoding="utf-8", timeout=300,
            check=False, env={
                **os.environ, "BASH_ENV": unix(self.folder / "functions.sh"),
                "CALLS": unix(calls), "FAR": unix(self.folder / "far"),
                "PATH": os.pathsep.join([str(self.folder / "bin"), str(Path(BASH[0]).parent)])},
            **background_process_kwargs())
        return done.returncode, done.stdout, calls.read_text(encoding="utf-8").splitlines()


@pytest.fixture
def linux(tmp_path: Path) -> Linux:
    case = Linux(tmp_path)
    sources = {f"libs.tech/verilog-a/{name}": "x" for name in (
        "psp103/psp103.va", "psp103/psp103_nqs.va", "r3_cmc/r3_cmc.va", "mosvar/mosvar.va")}
    case.release(SG13G2, {"common": sources, **{
        name: {f"libs.ref/{name}/x": "x"}
        for name in ("sg13g2_io", "sg13g2_pr", "sg13g2_sram", "sg13g2_stdcell")}})
    compiler = re.search(r'^openvaf="\$tools/([^"]+)"$', case.text, re.M)
    version = re.search(r"^openvaf_version=(\S+)$", case.text, re.M)
    assert compiler and version
    path = (tmp_path / "opt/siliconbench/tools"
            / compiler[1].replace("$openvaf_version", version[1]))
    path.parent.mkdir(parents=True)
    path.write_text('#!/usr/bin/env bash\necho "openvaf $1 ${2##*/}" >>"$CALLS"\n'
                    'echo model >"$4"\n', encoding="utf-8", newline="\n")
    path.chmod(0o755)
    return case


@needs_bash
def test_install_says_what_it_loads_checks_it_and_loads_it_once(linux: Linux) -> None:
    code, output, calls = linux.run("ihp-sg13g2")
    assert code == 0, output
    pin = pdks.NODES[SG13G2].librelane_pin
    title = output.index("IHP SG13G2 process kit")
    assert title < output.index("ciel-releases/releases/download/ihp-sg13g2-" + pin)
    assert output.index("common.tar.zst, 1 MB") < output.index("sg13g2_stdcell.tar.zst, 1 MB")
    assert len([call for call in calls if call.startswith("curl ")]) == 5
    assert calls[5].endswith(f"ciel enable --pdk-root {unix(linux.pdks)} --pdk-family ihp-sg13g2 "
                             + str(pin))
    assert calls[6:] == ["openvaf -D__NGSPICE__ " + name for name in (
        "psp103.va", "psp103_nqs.va", "r3_cmc.va", "mosvar.va")]
    kit = linux.pdks / "ihp-sg13g2"
    assert (kit / "SOURCES").read_text(encoding="utf-8") == f"IHP-Open-PDK {pin}\n"
    assert {path.name for path in (kit / "libs.tech/ngspice/osdi").iterdir()} == set(
        pdks.NODES[SG13G2].analog.needs_osdi)
    version = linux.pdks / "ciel" / "ihp-sg13g2" / "versions" / str(pin)
    assert [path.name for path in version.iterdir()] == ["ihp-sg13g2"]

    code, output, calls = linux.run("ihp-sg13g2")
    assert code == 0 and "is already there" in output
    assert not [call for call in calls if call.startswith("curl ")]


@needs_bash
def test_install_does_not_unpack_a_changed_file_and_resumes_after_it(linux: Linux) -> None:
    far = linux.folder / "far" / "sg13g2_pr.tar.zst"
    good = far.read_bytes()
    far.write_bytes(good + b"x")
    code, output, calls = linux.run("ihp-sg13g2")
    assert code == 1 and "sg13g2_pr.tar.zst does not have the expected SHA-256" in output
    assert not [call for call in calls if call.startswith("nix ")]
    version = next((linux.pdks / "ciel/ihp-sg13g2/versions").iterdir())
    assert not (version / "ihp-sg13g2/libs.ref/sg13g2_pr").exists()
    assert not list(version.glob(".download-*"))
    # Cut off while unpacking: the folder is there and the mark too, so it is not trusted.
    (version / ".unpacking-sg13g2_io").touch()
    far.write_bytes(good)
    code, output, calls = linux.run("ihp-sg13g2")
    assert code == 0, output
    loaded = [call.rsplit("/", 1)[-1] for call in calls if call.startswith("curl ")]
    assert loaded[0].startswith(".download-sg13g2_io") and len(loaded) == 4


@needs_bash
def test_install_stops_before_a_download_when_something_is_wrong(linux: Linux) -> None:
    for words, reason in ((("sky130",), "Unsupported node"), (("osdi",), "Name the PDK"),
                          (("osdi", GF180), "no models to compile"),
                          (("osdi", SG13CMOS5L), "first ASIC build"),
                          (("gf180mcu", "nowhere"), "Unsupported node")):
        code, output, calls = linux.run(*words)
        assert code != 0 and reason in output and calls == [], output
    linux.pins.write_text(f"ihp-sg13g2: {'0' * 40}\n", encoding="utf-8")
    for family in ("ihp-sg13g2", "gf180mcu"):
        code, output, calls = linux.run(family)
        assert code == 1 and "Nothing was downloaded" in output and calls == []


@needs_bash
def test_osdi_compiles_six_models_for_sg13cmos5l(linux: Linux) -> None:
    own = pdks.NODES[SG13CMOS5L]
    kit = (linux.folder / "opt/siliconbench/pdks-ll" / str(own.librelane_pin)[:12] / SG13CMOS5L)
    for name in ("psp103/psp103", "psp103/psp103_nqs", "r3_cmc/r3_cmc", "mosvar/mosvar",
                 "cap_cmomi/cap_cmomi", "cap_cmomf/cap_cmomf"):
        path = kit / "libs.tech/verilog-a" / f"{name}.va"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.touch()
    code, output, calls = linux.run("osdi", SG13CMOS5L)
    assert code == 0, output
    assert len(calls) == 6 and all(call.startswith("openvaf -D__NGSPICE__ ") for call in calls)
    assert {path.name for path in (kit / "libs.tech/ngspice/osdi").iterdir()} == set(
        own.analog.needs_osdi)
