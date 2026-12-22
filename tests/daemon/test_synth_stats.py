"""Yosys synthesis statistics: parsers on recorded tool output, script construction, the job
adapter with a fake runtime, and (opt in) the real Yosys in the managed WSL runtime."""

import asyncio
import copy
import hashlib
import json
import os
import re
import shutil
from datetime import datetime
from pathlib import Path

import pytest
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.events import EventHub
from nanomuckd.jobs import JobManager
from nanomuckd.models import RuntimeStatus
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime import ProcessResult, Runtime, RuntimeUnavailable, detect_runtime
from nanomuckd.synth_stats import (
    SynthStatsAdapter,
    SynthStatsRequest,
    cell_counts,
    parse_librelane_stat,
    parse_yosys_stat,
    read_stat_json,
    summarise,
)

FIXTURES = Path(__file__).parent / "fixtures" / "synth"
REPO = Path(__file__).resolve().parents[2]
NATIVE = pytest.mark.skipif(
    os.environ.get("NANOMUCK_NATIVE_TESTS") != "1",
    reason="Requires the managed WSL runtime (NANOMUCK_NATIVE_TESTS=1)",
)


def fixture_text(name: str) -> str:
    return (FIXTURES / name).read_text(encoding="utf-8")


def put(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(text.encode("utf-8"))


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


# ------------------------------------------------------------------ recorded tool output


@pytest.mark.parametrize("name,target,cells,summary", [
    ("counter-generic-stat.json", "generic", 24,
     {"logicCells": 16, "flipFlops": 8, "carryCells": 0, "memoryCells": 0, "dspCells": 0,
      "otherCells": 0, "logicKind": "gates"}),
    ("counter-ice40-stat.json", "ice40", 23,
     {"logicCells": 9, "flipFlops": 8, "carryCells": 6, "memoryCells": 0, "dspCells": 0,
      "otherCells": 0, "logicKind": "LUTs"}),
    ("counter-xc7-stat.json", "xc7", 19,
     {"logicCells": 9, "flipFlops": 8, "carryCells": 2, "memoryCells": 0, "dspCells": 0,
      "otherCells": 0, "logicKind": "LUTs"}),
])
def test_recorded_yosys_statistics_parse_for_each_target(name, target, cells, summary):
    parsed = parse_yosys_stat(fixture_text(name), target, "counter")
    assert parsed["target"] == target and parsed["top"] == "counter"
    assert parsed["cells"] == cells == sum(parsed["byType"].values())
    assert parsed["summary"] == summary
    assert sum(value for key, value in summary.items() if key.endswith("Cells")
               ) + summary["flipFlops"] == cells
    assert parsed["areaUm2"] is None  # no liberty file: no area
    assert parsed["creator"].startswith("Yosys 0.62 (git sha1 7326bb7d")
    assert list(parsed["byType"]) == sorted(parsed["byType"])


def test_known_cell_types_of_the_recorded_runs():
    generic = parse_yosys_stat(fixture_text("counter-generic-stat.json"), "generic")
    assert generic["byType"] == {"$_ANDNOT_": 3, "$_DFFE_PN0P_": 8, "$_NAND_": 3, "$_NOT_": 1,
                                 "$_OR_": 2, "$_XNOR_": 3, "$_XOR_": 4}
    assert parse_yosys_stat(fixture_text("counter-ice40-stat.json"), "ice40")["byType"] == {
        "SB_CARRY": 6, "SB_DFFER": 8, "SB_LUT4": 9}
    assert parse_yosys_stat(fixture_text("counter-xc7-stat.json"), "xc7")["byType"] == {
        "CARRY4": 2, "FDCE": 8, "INV": 9}


def test_without_a_design_object_the_named_top_module_is_used():
    data = json.loads(fixture_text("counter-generic-stat.json"))
    del data["design"]
    assert parse_yosys_stat(json.dumps(data), "generic", "counter")["cells"] == 24
    assert parse_yosys_stat(json.dumps(data), "generic")["cells"] == 24  # the only module
    data["modules"]["\\other"] = copy.deepcopy(data["modules"]["\\counter"])
    assert parse_yosys_stat(json.dumps(data), "generic", "other")["top"] == "other"
    with pytest.raises(ValueError, match="neither a design nor a top module"):
        parse_yosys_stat(json.dumps(data), "generic")  # two modules, no top: ambiguous


def test_inconsistent_or_malformed_statistics_are_refused():
    data = json.loads(fixture_text("counter-generic-stat.json"))
    data["design"]["num_cells"] = 25  # does not equal the sum by type
    with pytest.raises(ValueError, match="25 cells but 24 by type"):
        parse_yosys_stat(json.dumps(data), "generic")
    with pytest.raises(ValueError, match="not valid JSON"):
        read_stat_json("this is not json")
    with pytest.raises(ValueError, match="unexpected layout"):
        read_stat_json("[1, 2, 3]")
    with pytest.raises(ValueError, match="unexpected layout"):
        read_stat_json('{"modules": 3}')
    with pytest.raises(ValueError):
        parse_yosys_stat("{}", "generic")
    assert cell_counts({"num_cells_by_type": {"b": 2, "a": 1}}) == (3, {"a": 1, "b": 2})


def test_a_design_with_no_cells_at_all_is_zero_cells_not_an_error():
    # what Yosys 0.62 writes when everything was optimised away or the module is empty
    empty = '{"creator": "Yosys 0.62 (test)", "invocation": "stat -json ", "modules": {\n\n}\n}\n'
    parsed = parse_yosys_stat(empty, "ice40", "mv_accel")
    assert parsed["cells"] == 0 and parsed["byType"] == {} and parsed["top"] == "mv_accel"
    assert parsed["summary"]["logicCells"] == 0 and parsed["areaUm2"] is None


def test_cells_are_grouped_for_display_but_by_type_stays_authoritative():
    generic = summarise("generic", {"$_AND_": 5, "$_SDFF_PP0_": 2, "$_DLATCH_P_": 1,
                                    "$_ALDFF_PP_": 1, "$mem_v2": 1, "some_blackbox": 2})
    assert generic == {"logicCells": 5, "flipFlops": 4, "carryCells": 0, "memoryCells": 1,
                       "dspCells": 0, "otherCells": 2, "logicKind": "gates"}
    ice40 = summarise("ice40", {"SB_LUT4": 10, "SB_CARRY": 4, "SB_DFFESR": 3, "SB_RAM40_4K": 1,
                                "SB_MAC16": 2, "SB_IO": 5})
    assert ice40 == {"logicCells": 10, "flipFlops": 3, "carryCells": 4, "memoryCells": 1,
                     "dspCells": 2, "otherCells": 5, "logicKind": "LUTs"}
    xc7 = summarise("xc7", {"LUT6": 7, "LUT2": 3, "INV": 1, "FDRE": 6, "FDCE": 1, "CARRY4": 2,
                            "RAMB36E1": 1, "RAM32X1D": 4, "DSP48E1": 2, "MUXF7": 3, "BUFG": 1})
    assert xc7 == {"logicCells": 11, "flipFlops": 7, "carryCells": 2, "memoryCells": 5,
                   "dspCells": 2, "otherCells": 4, "logicKind": "LUTs"}


def librelane_run(tmp_path: Path, run_id="asic-abc123", record=True) -> Path:
    root = tmp_path / "project"
    reports = (root / ".wafersmith/runs" / run_id / "design/runs" / run_id
               / "06-yosys-synthesis/reports")
    reports.mkdir(parents=True)
    shutil.copyfile(FIXTURES / "librelane-counter-stat.json", reports / "stat.json")
    if record:
        job = {"id": run_id, "kind": "asic_flow", "projectRoot": str(root),
               "toolVersions": {"librelane": "LibreLane v3.0.14"}}
        put(root / ".wafersmith/runs" / run_id / "job.json", json.dumps(job))
    return reports / "stat.json"


def test_librelane_synthesis_report_gives_cells_area_and_provenance(tmp_path):
    path = librelane_run(tmp_path)
    stat = parse_librelane_stat(path)
    assert stat["top"] == "counter" and stat["cells"] == 26
    assert stat["cells"] == sum(stat["byType"].values())
    assert stat["byType"]["sky130_fd_sc_hd__dfrtp_2"] == 8
    assert stat["areaUm2"] == pytest.approx(380.3648)
    assert stat["sequentialAreaUm2"] == pytest.approx(210.2016)
    assert stat["library"] == "sky130_fd_sc_hd"
    provenance = stat["provenance"]
    assert provenance["tool"] == "Yosys" and provenance["version"].startswith("Yosys 0.62")
    assert provenance["runId"] == "asic-abc123"
    assert provenance["libreLaneVersion"] == "LibreLane v3.0.14"
    assert provenance["reportPath"] == (
        ".wafersmith/runs/asic-abc123/design/runs/asic-abc123/06-yosys-synthesis/"
        "reports/stat.json")
    assert provenance["reportSha256"] == sha(path)
    assert provenance["command"].startswith("stat -json -liberty ")
    assert provenance["scope"] == "estimate"
    assert "before floorplan" in provenance["notIncluded"]


def test_librelane_report_takes_the_job_record_when_given_one(tmp_path):
    path = librelane_run(tmp_path, record=False)
    assert parse_librelane_stat(path)["provenance"]["libreLaneVersion"] is None
    stat = parse_librelane_stat(path, job={"id": "asic-given", "toolVersions": {
        "librelane": "LibreLane v9"}})
    assert stat["provenance"]["runId"] == "asic-given"
    assert stat["provenance"]["libreLaneVersion"] == "LibreLane v9"


def test_unreadable_librelane_report_is_a_value_error(tmp_path):
    with pytest.raises(ValueError, match="Cannot read"):
        parse_librelane_stat(tmp_path / "missing" / "stat.json")
    bad = tmp_path / "stat.json"
    put(bad, "{broken")
    with pytest.raises(ValueError, match="not valid JSON"):
        parse_librelane_stat(bad)


# ------------------------------------------------------------------ script construction

TOP = (
    '`include "params.svh"\n'
    "module top_mod(input [`SB_DATA_BITS-1:0] a, output [`SB_DATA_BITS-1:0] y);\n"
    "  assign y = ~a;\nendmodule\n"
)


def make_project(tmp_path: Path, *, sources=("src/a.sv", "src/b.sv"), defines=None,
                 extra_files=None):
    root = tmp_path / "synth project"
    files = {"src/a.sv": TOP, "src/b.sv": "module other_mod; endmodule\n",
             "inc/params.svh": "// parameters\n", "data/weights.mem": "00\n",
             "tb/top_tb.sv": "module top_tb; endmodule\n", **(extra_files or {})}
    for name, text in files.items():
        put(root / name, text)
    design = {"top": "top_mod", "sources": list(sources), "testbenches": ["tb/top_tb.sv"],
              "includeDirs": ["inc"], "dependencies": ["data/weights.mem"],
              "defines": defines if defines is not None else {"SB_LANES": "4", "SB_DATA_BITS": "8"}}
    descriptor = {"schemaVersion": 1, "name": "Synth Project", "design": design,
                  "simulation": {"engine": "verilator", "top": "top_tb", "trace": False}}
    put(root / "synth.sbproj", json.dumps(descriptor, indent=2))
    projects = ProjectService()
    return projects, projects.open(str(root / "synth.sbproj")), root


@pytest.mark.parametrize("target,synth", [
    ("generic", "synth -flatten -top top_mod"),
    ("ice40", "synth_ice40 -top top_mod"),
    ("xc7", "synth_xilinx -family xc7 -flatten -noiopad -noclkbuf -top top_mod"),
])
def test_script_reads_sources_with_defines_and_include_dirs_then_synthesises(tmp_path, target,
                                                                              synth):
    projects, info, root = make_project(tmp_path)
    script, defines, hashes = SynthStatsAdapter(None, projects).script(
        info, target, ".wafersmith/runs/synth-1/stat.json")
    assert script == (
        'read_verilog -sv -Iinc -DSB_DATA_BITS=8 -DSB_LANES=4 "src/a.sv" "src/b.sv"\n'
        "hierarchy -check -top top_mod\n"
        f"{synth}\n"
        'tee -q -o ".wafersmith/runs/synth-1/stat.json" stat -json\n')
    assert "tb/" not in script  # a testbench is never synthesised
    assert defines == {"SB_DATA_BITS": "8", "SB_LANES": "4"}
    assert list(hashes) == ["data/weights.mem", "inc/params.svh", "src/a.sv", "src/b.sv"]
    assert hashes["src/a.sv"] == sha(root / "src/a.sv")
    assert hashes["inc/params.svh"] == sha(root / "inc/params.svh")


def test_script_without_defines_or_include_dirs_is_a_plain_read(tmp_path):
    projects, info, _ = make_project(tmp_path, defines={})
    info.descriptor["design"].pop("includeDirs")
    info.descriptor["design"]["sources"] = ["src/b.sv"]
    script, defines, hashes = SynthStatsAdapter(None, projects).script(info, "generic", "o.json")
    assert script.splitlines()[0] == 'read_verilog -sv "src/b.sv"'
    assert defines == {} and list(hashes) == ["data/weights.mem", "src/b.sv"]


def test_script_refuses_bad_inputs(tmp_path):
    projects, info, root = make_project(tmp_path)
    adapter = SynthStatsAdapter(None, projects)
    with pytest.raises(ProjectError, match="Unknown synthesis target"):
        adapter.script(info, "asic", "o.json")
    (root / "src/b.sv").unlink()
    with pytest.raises(SimulationFailed, match="Missing digital input: src/b.sv"):
        adapter.script(info, "generic", "o.json")
    projects, info, root = make_project(tmp_path / "again", extra_files={
        "src/a.sv": '`include "nothere.svh"\nmodule top_mod; endmodule\n'})
    with pytest.raises(SimulationFailed, match="Unresolved HDL dependencies"):
        SynthStatsAdapter(None, projects).script(info, "generic", "o.json")
    projects, info, root = make_project(tmp_path / "third")
    info.descriptor["design"]["top"] = "top_mod; shell"
    with pytest.raises(SimulationFailed, match="Unsupported design top"):
        SynthStatsAdapter(None, projects).script(info, "generic", "o.json")
    info.descriptor["design"]["top"] = "top_mod"
    info.descriptor["design"]["sources"] = []
    with pytest.raises(SimulationFailed, match="No digital sources"):
        SynthStatsAdapter(None, projects).script(info, "generic", "o.json")


@pytest.mark.parametrize("change,message", [
    ({"includeDirs": ["my inc"]}, "include directory 'my inc'"),
    ({"includeDirs": ['in"c']}, "include directory"),
    ({"defines": {"SB_X": "8'd3"}}, r"define SB_X=\"8'd3\""),
    ({"defines": {"SB_X": "(1+2)"}}, "define SB_X"),
])
def test_options_yosys_cannot_carry_are_refused_not_mangled(tmp_path, change, message):
    projects, info, _ = make_project(tmp_path)
    info.descriptor["design"].update(change)
    with pytest.raises(SimulationFailed, match=message):
        SynthStatsAdapter(None, projects).script(info, "generic", "o.json")


def test_request_accepts_only_the_three_targets():
    assert SynthStatsRequest(descriptorPath="x").target == "generic"
    for bad in ("asic", "ICE40", "", "xc7; rm"):
        with pytest.raises(ValueError):
            SynthStatsRequest(descriptorPath="x", target=bad)
    with pytest.raises(ValueError):
        SynthStatsRequest(descriptorPath="x", target="xc7", flags="-abc9")


# ------------------------------------------------------------------ the job adapter


class FakeYosys(Runtime):
    """Plays Yosys: reads the script it is given and writes the statistics file it names."""

    def __init__(self, stat_text=None, returncode=0, lines=("Yosys output",),
                 version="Yosys 0.62 (test)"):
        self.stat_text, self.returncode, self.lines, self.version = (
            stat_text, returncode, list(lines), version)
        self.commands = []
        self.cancelled = False

    def status(self) -> RuntimeStatus:
        return RuntimeStatus(type="linux", status="available", detail="Test runtime")

    async def tool_version(self, executable):
        return self.version if executable == "yosys" else None

    async def run(self, command, cwd, on_output, cancel):
        self.commands.append(list(command))
        assert command[:4] == ["yosys", "-Q", "-T", "-s"]
        script = (cwd / command[4]).read_text(encoding="utf-8")
        for line in self.lines:
            await on_output(line)
        if self.stat_text is not None:
            target = re.search(r'tee -q -o "([^"]+)" stat -json', script).group(1)
            put(cwd / target, self.stat_text)
        return ProcessResult(self.returncode, self.cancelled)


async def run_synth(projects, runtime, info, target="generic", wait=30):
    manager = JobManager(SynthStatsAdapter(runtime, projects), EventHub(), projects,
                         job_prefix="synth", job_kind="digital_verification")
    created = await manager.create_simulation(
        info, adapter=SynthStatsAdapter(runtime, projects, target))
    return manager, await asyncio.wait_for(manager.wait(created.id), timeout=wait)


async def test_job_records_the_estimate_with_full_provenance(tmp_path):
    projects, info, root = make_project(tmp_path)
    runtime = FakeYosys(fixture_text("counter-ice40-stat.json"))
    manager, job = await run_synth(projects, runtime, info, "ice40")
    assert job.status == "succeeded", job.error
    assert job.toolVersions == {"yosys": "Yosys 0.62 (test)"}
    assert job.runOptions == {"target": "ice40", "top": "top_mod"}
    assert "Yosys synthesis estimate (ice40)" in job.runName
    assert [item.name for item in job.artifacts] == [
        "synth-stat.json", "stat.json", "synth.ys", "synth.log"]
    directory = root / ".wafersmith/runs" / job.id
    assert all((root / item.path).is_file() for item in job.artifacts)
    assert runtime.commands == [
        ["yosys", "-Q", "-T", "-s", f".wafersmith/runs/{job.id}/synth.ys"]]
    assert "Yosys output" in (directory / "synth.log").read_text(encoding="utf-8")

    record = json.loads((directory / "synth-stat.json").read_text(encoding="utf-8"))
    assert record["target"] == "ice40" and record["top"] == "counter"
    assert record["cells"] == 23 == sum(record["byType"].values())
    assert record["summary"]["logicCells"] == 9 and record["areaUm2"] is None
    assert record["scope"] == "estimate" and "creator" not in record
    provenance = record["provenance"]
    assert provenance["tool"] == "Yosys" and provenance["version"] == "Yosys 0.62 (test)"
    assert provenance["command"] == (directory / "synth.ys").read_text(encoding="utf-8")
    assert provenance["synthesis"] == "synth_ice40 -top top_mod"
    assert provenance["defines"] == {"SB_DATA_BITS": "8", "SB_LANES": "4"}
    assert provenance["includeDirs"] == ["inc"]
    assert set(provenance["sourceHashes"]) == {
        "data/weights.mem", "inc/params.svh", "src/a.sv", "src/b.sv"}
    assert provenance["sourceHashes"]["src/a.sv"] == sha(root / "src/a.sv")
    assert datetime.fromisoformat(provenance["ranAt"]).tzinfo is not None
    assert provenance["scope"] == "estimate"
    text = provenance["notIncluded"].lower()
    assert "no placement" in text and "no timing" in text and "vendor tool" in text
    assert "ice40" in provenance["mapping"].lower()
    # the same record is what a restarted daemon reloads
    restarted = JobManager(SynthStatsAdapter(runtime, projects), EventHub(), projects,
                           job_prefix="synth", job_kind="digital_verification")
    restarted.load_history(info)
    assert restarted.get(job.id).runOptions == {"target": "ice40", "top": "top_mod"}
    assert restarted.get(job.id).status == "succeeded"


async def test_yosys_failure_names_the_error_and_keeps_script_and_log(tmp_path):
    projects, info, root = make_project(tmp_path)
    runtime = FakeYosys(None, returncode=1, lines=[
        "1. Executing HIERARCHY pass",
        "ERROR: Module `top_mod' referenced in module `x' in cell `u' is not part of the design."])
    _, job = await run_synth(projects, runtime, info)
    assert job.status == "failed"
    assert "exit code 1" in job.error and "ERROR: Module `top_mod'" in job.error
    assert [item.name for item in job.artifacts] == ["synth.ys", "synth.log"]
    assert all((root / item.path).is_file() for item in job.artifacts)


@pytest.mark.parametrize("stat_text,message", [
    (None, "without usable statistics"),
    ("not json", "not valid JSON"),
    ('{"modules": {"\\\\a": {}, "\\\\b": {}}}', "neither a design nor a top module"),
])
async def test_missing_or_unusable_statistics_fail_the_job(tmp_path, stat_text, message):
    projects, info, _ = make_project(tmp_path)
    _, job = await run_synth(projects, FakeYosys(stat_text), info)
    assert job.status == "failed" and message in job.error
    assert [item.name for item in job.artifacts] == ["synth.ys", "synth.log"]


async def test_source_problems_fail_the_job_before_yosys_runs(tmp_path):
    projects, info, root = make_project(tmp_path)
    (root / "src/b.sv").unlink()
    runtime = FakeYosys(fixture_text("counter-generic-stat.json"))
    _, job = await run_synth(projects, runtime, info)
    assert job.status == "failed" and "Missing digital input: src/b.sv" in job.error
    assert runtime.commands == []


async def test_tool_trouble_is_reported_not_raised(tmp_path):
    projects, info, _ = make_project(tmp_path)
    runtime = FakeYosys(fixture_text("counter-generic-stat.json"))
    runtime.version = None
    manager = JobManager(SynthStatsAdapter(runtime, projects), EventHub(), projects,
                         job_prefix="synth", job_kind="digital_verification")
    with pytest.raises(SimulationFailed, match="Yosys is unavailable"):
        await manager.create_simulation(info, adapter=SynthStatsAdapter(runtime, projects, "xc7"))

    class Gone(FakeYosys):
        async def run(self, command, cwd, on_output, cancel):
            raise RuntimeUnavailable("The managed runtime stopped")

    _, job = await run_synth(projects, Gone(), info)
    assert job.status == "failed" and job.error == "The managed runtime stopped"

    cancelled = FakeYosys(fixture_text("counter-generic-stat.json"))
    cancelled.cancelled = True
    _, job = await run_synth(projects, cancelled, info)
    assert job.status in {"cancelled", "succeeded"} and not job.artifacts


# ------------------------------------------------------------------ real Yosys (opt in)


def real_project(tmp_path: Path, name: str, files: dict[str, str], top: str, **design):
    """A project whose sources are every file except headers (.svh)."""
    root = tmp_path / name
    for relative, text in files.items():
        put(root / relative, text)
    sources = sorted(relative for relative in files if not relative.endswith(".svh"))
    descriptor = {"schemaVersion": 1, "name": name,
                  "design": {"top": top, "sources": sources, "testbenches": [], **design},
                  "simulation": {"engine": "verilator", "top": top, "trace": False}}
    put(root / f"{name}.sbproj", json.dumps(descriptor))
    projects = ProjectService()
    return projects, projects.open(str(root / f"{name}.sbproj")), root


async def native_record(projects, info, target):
    runtime = detect_runtime()
    manager, job = await run_synth(projects, runtime, info, target, wait=300)
    assert job.status == "succeeded", (job.error, job.logs[-15:])
    directory = Path(info.root, ".wafersmith/runs", job.id)
    return job, json.loads((directory / "synth-stat.json").read_text(encoding="utf-8"))


@NATIVE
@pytest.mark.parametrize("target", ["generic", "ice40", "xc7"])
async def test_native_counter_synthesises_for_every_target(tmp_path, target):
    source = (REPO / "examples/counter/src/counter.sv").read_text(encoding="utf-8")
    projects, info, root = real_project(tmp_path, "counter", {"src/counter.sv": source}, "counter")
    job, record = await native_record(projects, info, target)
    assert record["target"] == target and record["top"] == "counter"
    assert record["cells"] > 0 and record["cells"] == sum(record["byType"].values())
    assert record["summary"]["flipFlops"] == 8  # the counter's eight state bits
    provenance = record["provenance"]
    assert provenance["tool"] == "Yosys" and provenance["version"].startswith("Yosys 0.62")
    assert provenance["statCreator"].startswith("Yosys 0.62")
    assert provenance["sourceHashes"] == {"src/counter.sv": sha(root / "src/counter.sv")}
    assert target != "generic" or all(name.startswith("$_") for name in record["byType"])
    assert target != "ice40" or all(name.startswith("SB_") for name in record["byType"])
    assert target != "xc7" or "SB_LUT4" not in record["byType"]


@NATIVE
@pytest.mark.parametrize("target", ["generic", "ice40", "xc7"])
async def test_native_stage_one_mac_synthesises_for_every_target(tmp_path, target):
    source = (REPO / "examples/inference-mac/src/inference_mac.sv").read_text(encoding="utf-8")
    projects, info, _ = real_project(
        tmp_path, "mac", {"src/inference_mac.sv": source}, "inference_mac")
    job, record = await native_record(projects, info, target)
    assert record["top"] == "inference_mac"
    assert record["cells"] > 100 and record["cells"] == sum(record["byType"].values())
    assert record["summary"]["flipFlops"] >= 49  # 24-bit accumulator, 24-bit result, valid
    assert record["summary"]["logicCells"] > 0
    assert record["scope"] == "estimate"
    # the 8x8 multiplier is real logic: more than the counter by a wide margin
    assert record["cells"] > 24


@NATIVE
async def test_native_defines_and_include_directories_reach_yosys(tmp_path):
    source = ('`include "width.svh"\n'
              "module not_bits(input [`SB_BITS-1:0] a, output [`SB_BITS-1:0] y);\n"
              "  assign y = ~a;\nendmodule\n")
    counts = {}
    for bits in (4, 8):
        projects, info, _ = real_project(
            tmp_path / f"bits{bits}", "notbits",
            {"src/not_bits.sv": source, "inc/width.svh": "// width comes from the define\n"},
            "not_bits", includeDirs=["inc"], defines={"SB_BITS": str(bits)})
        _, record = await native_record(projects, info, "generic")
        counts[bits] = record["byType"]["$_NOT_"]
        assert record["provenance"]["defines"] == {"SB_BITS": str(bits)}
        assert "inc/width.svh" in record["provenance"]["sourceHashes"]
    assert counts == {4: 4, 8: 8}  # the define changed the design Yosys saw
    header = ('`define SB_BITS 6\n')
    projects, info, _ = real_project(
        tmp_path / "header", "header",
        {"src/not_bits.sv": source, "inc/width.svh": header}, "not_bits", includeDirs=["inc"])
    _, record = await native_record(projects, info, "generic")
    assert record["byType"]["$_NOT_"] == 6  # the include directory was searched


@NATIVE
async def test_native_yosys_error_fails_the_job_with_the_message(tmp_path):
    projects, info, _ = real_project(
        tmp_path, "broken", {"src/broken.sv": "module broken(input a, output y);\n"}, "broken")
    manager, job = await run_synth(projects, detect_runtime(), info, "generic", wait=120)
    assert job.status == "failed"
    assert "exit code" in job.error and "ERROR" in job.error, job.error
    assert [item.name for item in job.artifacts] == ["synth.ys", "synth.log"]
