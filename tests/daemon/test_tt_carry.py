"""The exported Tiny Tapeout repository carries everything the accepted local build used.

The configuration comes from a real run of the build adapter (a fake runtime answers for the
tools); the official merge is imitated the way tt_tool.py does it: config.json, then the
tool's own keys on top."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest
from nanomuckd.adapters.librelane import STAGES, LibreLaneAdapter
from nanomuckd.events import EventHub
from nanomuckd.job_records import read_record
from nanomuckd.jobs import FlowJobManager
from nanomuckd.librelane_vars import LibreLaneCatalogue
from nanomuckd.projects import ProjectService
from nanomuckd.runtime.base import ProcessResult
from nanomuckd.targets import tinytapeout as tt
from nanomuckd.targets import tt_carry
from nanomuckd.targets.tt_export import ExportError, export_repository
from test_ihp_toolchain import TOP, IhpRuntime
from test_librelane_vars import CATALOGUE, _finish

RTL = f"src/{TOP}.v"
every_tile = pytest.mark.parametrize("template", ["tt-counter", "ttgf-counter", "ttihp-counter"])


def _edit(projects: ProjectService, project, change):
    descriptor = json.loads(json.dumps(project.descriptor))
    change(descriptor)
    return projects.save_settings(project.descriptorPath, project.descriptor, descriptor)


def _write(project, name: str, text: str, newline: str = "\n") -> None:
    path = Path(project.root) / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8", newline=newline)


async def _accepted_build(projects: ProjectService, project) -> dict:
    """The adapter writes the configuration; its record is then marked accepted."""
    runtime = IhpRuntime(ready=True)  # every PDK is there
    adapter = LibreLaneAdapter(runtime, projects, LibreLaneCatalogue(runtime, projects))
    manager = FlowJobManager(adapter, EventHub(), projects, STAGES)
    job = await _finish(manager, (await manager.create(
        project, options={"toStep": "Yosys.Synthesis"})).id)
    assert job.status == "succeeded", job.error
    folder = Path(project.root) / ".wafersmith" / "runs" / job.id
    # The job says "succeeded" a moment before its record is saved for the last time.
    async with asyncio.timeout(10):
        while (record := read_record(folder / "job.json")) is None or not record["completedAt"]:
            await asyncio.sleep(0.01)
    # A whole build was asked for no last step. A run up to one is no build of the tile.
    record.update(stage="gds", runOptions=None,
                  buildEvidence={"accepted": True, "policy": "", "checks": []})
    (folder / "job.json").write_text(json.dumps(record), encoding="utf-8")
    return json.loads((folder / "design" / "config.json").read_text(encoding="utf-8"))


def _ready(tmp_path: Path, template: str = "ttihp-counter"):
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Tile", template)
    return projects, _edit(projects, project, lambda d: d["target"]["info"].update(author="Ada"))


@every_tile
async def test_github_gets_every_setting_of_the_accepted_build(
        tmp_path: Path, template: str) -> None:
    projects, project = _ready(tmp_path, template)
    _write(project, "constraints/tile.sdc", "create_clock -period 25 [get_ports clk]\n")
    _write(project, "include/cfg.vh", "`define START 8'h00\n`include \"sub/more.vh\"\n")
    _write(project, "include/sub/more.vh", '`include "deep.vh"\n')
    _write(project, "include/sub/deep.vh", "`define DEEP 1\n")
    _write(project, "src/tables/rom.hex", "00\n01\n")
    _write(project, "pins/order.cfg", "#N\nclk\n")
    source = Path(project.root) / RTL
    source.write_text('`include "cfg.vh"\n' + source.read_text(encoding="utf-8")
                      + '\n// initial $readmemh("not/there.hex", m);\n'
                        'module rom_user; reg [7:0] m [0:1];\n'
                        'initial $readmemh("tables/rom.hex", m);\nendmodule\n', encoding="utf-8")

    def change(descriptor):
        descriptor["design"].update(includeDirs=["include"], dependencies=["src/tables/rom.hex"],
                                    defines={"WIDTH": "8'hFF", "FAST": "1"})
        descriptor["asic"].update(
            sdc="constraints/tile.sdc", clock={"port": "clk", "periodNs": 25},
            tuning={"SYNTH_STRATEGY": "DELAY 1", "PL_TARGET_DENSITY_PCT": 70},
            overrides={"GRT_ADJUSTMENT": 0.2, "FP_PIN_ORDER_CFG": "pins/order.cfg",
                       "CORE_AREA": [1, 2, 3, 4]},
            resources={"staWorkers": 2})
    project = _edit(projects, project, change)
    local = await _accepted_build(projects, project)
    result = export_repository(project, projects)
    out = Path(project.root) / result["path"]

    exported = json.loads((out / "src" / "config.json").read_text(encoding="utf-8"))
    official = {key: value for key, value in exported.items() if key != "//"}
    official.update(tt.tool_config(project.descriptor))
    assert set(local) - set(official) - tt_carry.LOCAL_ONLY == set()
    assert {"PDK", "STD_CELL_LIBRARY", "STA_THREADS"} <= set(local) - set(official)
    differs = {key for key in official if official[key] != local.get(key)}
    # Files are in src/ there; the KLayout checks are NanoMuck's addition here.
    assert differs - {"RUN_KLAYOUT_XOR", "RUN_KLAYOUT_DRC"} == {
        "PNR_SDC_FILE", "SIGNOFF_SDC_FILE", "FP_PIN_ORDER_CFG", "VERILOG_INCLUDE_DIRS"}
    assert official["SYNTH_STRATEGY"] == "DELAY 1" and official["CLOCK_PERIOD"] == 25
    assert official["PL_TARGET_DENSITY_PCT"] == 70 and official["GRT_ADJUSTMENT"] == 0.2
    assert sorted(official["SYNTH_DEFINES"]) == ["FAST=1", "WIDTH=8'hFF"]
    assert official["PNR_SDC_FILE"] == official["SIGNOFF_SDC_FILE"] == "dir::tile.sdc"
    assert official["VERILOG_INCLUDE_DIRS"] == ["dir::."]
    # deep.vh twice: found from src/ by the build, beside more.vh by tt_tool.py's port check.
    for name in ("tile.sdc", "cfg.vh", "sub/more.vh", "sub/deep.vh", "deep.vh",
                 "tables/rom.hex", "order.cfg", f"{TOP}.v"):
        assert (out / "src" / name).is_file(), name
    makefile = (out / "test" / "Makefile").read_text(encoding="utf-8")
    assert "\nCOMPILE_ARGS += -DFAST=1\n" in makefile
    assert "\nCOMPILE_ARGS += '-DWIDTH=8'\"'\"'hFF'\n" in makefile
    info = (out / "info.yaml").read_text(encoding="utf-8")
    assert f'- "{TOP}.v"' in info and "cfg.vh" not in info


@every_tile
async def test_a_project_without_extra_settings_keeps_the_official_configuration(
        tmp_path: Path, template: str) -> None:
    projects, project = _ready(tmp_path, template)
    # This test is about a project without a timing file.
    project = _edit(projects, project, lambda d: d["asic"].pop("sdc", None))
    await _accepted_build(projects, project)
    out = Path(project.root) / export_repository(project, projects)["path"]
    official = tt.assets(tt.shuttle_of(project.descriptor)) / "template"
    assert (out / "src" / "config.json").read_bytes() == (
        official / "src" / "config.json").read_bytes()
    makefile = (official / "test" / "Makefile").read_text(encoding="utf-8")
    assert (out / "test" / "Makefile").read_text(encoding="utf-8") == makefile.replace(
        "PROJECT_SOURCES = project.v", f"PROJECT_SOURCES = {TOP}.v")


async def test_a_setting_that_github_would_ignore_stops_the_export(tmp_path: Path) -> None:
    projects, project = _ready(tmp_path)
    await _accepted_build(projects, project)
    config = next((Path(project.root) / ".wafersmith" / "runs").glob("*/design/config.json"))
    changed = {**json.loads(config.read_text(encoding="utf-8")), "RT_MAX_LAYER": "Metal3"}
    config.write_text(json.dumps(changed), encoding="utf-8")
    with pytest.raises(ExportError, match="RT_MAX_LAYER is set by Tiny Tapeout's own tools"):
        export_repository(project, projects)
    config.unlink()
    with pytest.raises(ExportError, match="cannot be read; build again"):
        export_repository(project, projects)
    assert not (Path(project.root) / ".wafersmith" / "submissions").exists()


async def test_such_a_setting_stops_the_build_already(tmp_path: Path, monkeypatch) -> None:
    flow = json.loads(json.dumps(CATALOGUE["flows"]["Classic"]["variables"]))
    flow.append({"name": "RT_MAX_LAYER", "type": "Optional[str]", "default": None, "units": None})
    monkeypatch.setitem(CATALOGUE["flows"]["Classic"], "variables", flow)
    projects, project = _ready(tmp_path)
    project = _edit(projects, project, lambda d: d["asic"].update(
        overrides={"RT_MAX_LAYER": "Metal3"}))
    runtime = IhpRuntime()
    adapter = LibreLaneAdapter(runtime, projects, LibreLaneCatalogue(runtime, projects))
    manager = FlowJobManager(adapter, EventHub(), projects, STAGES)
    job = await _finish(manager, (await manager.create(project)).id)
    assert job.status == "failed"
    assert "RT_MAX_LAYER is set by Tiny Tapeout's own tools" in job.error


async def test_a_source_that_needs_a_define_stops_the_build(tmp_path: Path) -> None:
    """tt_tool.py reads the ports without the project's defines, before GitHub builds."""
    class NeedsDefine(IhpRuntime):
        scripts: list[str] = []

        async def run(self, command, cwd, on_output, cancel):
            if command[0] == "yosys":
                script = (cwd / command[-1]).read_text(encoding="utf-8")
                self.scripts.append(script.splitlines()[0])
                if "-DSTEP=2" not in script:
                    await on_output(f"{RTL}:4: ERROR: undefined macro `STEP.")
                    return ProcessResult(returncode=1)
            return await super().run(command, cwd, on_output, cancel)

    projects, project = _ready(tmp_path)
    project = _edit(projects, project, lambda d: d["design"].update(defines={"STEP": "2"}))
    runtime = NeedsDefine()
    adapter = LibreLaneAdapter(runtime, projects, LibreLaneCatalogue(runtime, projects))
    manager = FlowJobManager(adapter, EventHub(), projects, STAGES)
    job = await _finish(manager, (await manager.create(project)).id)
    assert job.status == "failed" and "undefined macro `STEP" in job.error
    assert "Give each define a default in the source" in job.error
    assert [line.split(" ")[1] for line in runtime.scripts] == ["-sv", "-lib"]
    assert not any(command[0] == "librelane" for command in runtime.commands)


def test_files_keep_the_place_where_the_sources_look_for_them() -> None:
    folder = tt_carry.SourceFolder(["rtl/a.v", "b.v"])
    assert folder.place("./inc/x.vh", "rtl/inc/x.vh") == "inc/x.vh"
    assert folder.place("a.v", "rtl/a.v") == "a.v"  # the same file twice is fine
    for name, path, reason in (("../x.vh", "x.vh", "outside the source folder"),
                               ("C:/x.vh", "x.vh", "outside the source folder"),
                               ("a.v", "other/a.v", "would both be src/a.v"),
                               ("config.json", "config.json", "would overwrite")):
        with pytest.raises(tt_carry.CarryError, match=reason):
            folder.place(name, path)


async def test_exported_sources_have_the_line_ends_git_commits(tmp_path: Path) -> None:
    projects, project = _ready(tmp_path)
    source = Path(project.root) / RTL
    source.write_bytes(source.read_bytes().replace(b"\r\n", b"\n").replace(b"\n", b"\r\n"))
    await _accepted_build(projects, project)
    out = Path(project.root) / export_repository(project, projects)["path"]
    assert b"\r" not in (out / "src" / f"{TOP}.v").read_bytes()


async def test_a_tile_on_another_process_than_its_shuttle_is_not_built(tmp_path: Path) -> None:
    """The shuttle was changed in the settings, the PDK was not."""
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Sky", "tt-counter")
    project = _edit(projects, project, lambda d: d["target"].update(
        profile="tinytapeout-ihp-ttihp27a"))
    errors = tt.info_errors(project.descriptor)
    assert any("process kit (pdk) is sky130A, but ttihp27a takes ihp-sg13cmos5l only" in e
               for e in errors)
    assert any("cell library (scl) is sky130_fd_sc_hd" in e for e in errors)
    runtime = IhpRuntime(ready=True)
    adapter = LibreLaneAdapter(runtime, projects, LibreLaneCatalogue(runtime, projects))
    manager = FlowJobManager(adapter, EventHub(), projects, STAGES)
    job = await _finish(manager, (await manager.create(project)).id)
    assert job.status == "failed" and "takes ihp-sg13cmos5l only" in job.error
    assert not any(command[0] == "librelane" for command in runtime.commands)
