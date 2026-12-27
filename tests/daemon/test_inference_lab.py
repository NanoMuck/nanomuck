"""The quantised inference lab's daemon plumbing: SB_RESULT capture, descriptor validation,
rules, apply, summary from recorded jobs, and the HTTP routes. Fake runtimes only: the real
tools are exercised by test_script_runner.py and test_synth_stats.py (opt-in native tests)."""

import asyncio
import copy
import hashlib
import json
import shutil
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI
from nanomuckd import inference_lab as lab_module
from nanomuckd.adapters.icarus import IcarusAdapter
from nanomuckd.adapters.verilator import SbResultCapture, VerilatorAdapter
from nanomuckd.events import EventHub
from nanomuckd.freshness import settings_digest
from nanomuckd.inference_api import build_router
from nanomuckd.inference_lab import (
    LAB_PATH,
    apply,
    check,
    compile_rule,
    current_values,
    describe,
    generated_files,
    load_lab,
    params_match,
    require_lab,
    rule_holds,
    stage_of,
    summary,
)
from nanomuckd.jobs import JobManager
from nanomuckd.models import Job, JobArtifact, RuntimeStatus
from nanomuckd.project_trust import record_trust
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime import ProcessResult, Runtime

FIXTURES = Path(__file__).parent / "fixtures" / "synth"
REPO = Path(__file__).resolve().parents[2]


def put(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(text.encode("utf-8"))


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


# ------------------------------------------------------------------ a lab project

LAB = {
    "schemaVersion": 1,
    "title": "Fixture lab",
    "parameters": [
        {"id": "SB_DATA_BITS", "label": "Data width", "type": "int", "min": 4, "max": 12,
         "default": 8, "unit": "bits"},
        {"id": "SB_ACC_BITS", "type": "int", "min": 12, "max": 32, "default": 24},
        {"id": "SB_LANES", "type": "int", "min": 1, "max": 12, "default": 4,
         "choices": [1, 2, 4, 6, 12]},
        {"id": "SB_COLS", "type": "int", "min": 36, "max": 36, "default": 36},
        {"id": "SB_SHIFT", "type": "int", "min": 0, "max": 16, "default": 6},
        {"id": "SB_SAT", "type": "int", "min": 0, "max": 1, "default": 1},
    ],
    "rules": [
        {"id": "lanes-divide-cols", "expr": "SB_COLS % SB_LANES == 0",
         "message": "SB_LANES must divide SB_COLS"},
        {"id": "product-fits", "expr": "SB_ACC_BITS >= 2 * SB_DATA_BITS",
         "message": "The accumulator must hold a full product"},
    ],
    "stages": [
        {"id": "mac", "label": "Stage 1: the MAC", "top": "inference_mac",
         "testbench": "inference_mac_tb",
         "files": ["src/inference_mac.sv", "tb/inference_mac_tb.sv"], "parameters": []},
        {"id": "qmac", "label": "Stage 2: the quantised MAC", "top": "qmac",
         "testbench": "qmac_tb", "files": ["src/qmac.sv", "tb/qmac_tb.sv"],
         "parameters": ["SB_DATA_BITS", "SB_ACC_BITS", "SB_SHIFT", "SB_SAT"]},
        {"id": "mv_accel", "label": "Stage 3: the accelerator", "top": "mv_accel",
         "testbench": "mv_accel_tb", "files": ["src/mv_accel.sv", "tb/mv_accel_tb.sv"],
         "defaults": {"SB_ACC_BITS": 20}},
    ],
    "presets": [
        {"id": "wide", "label": "Wide lanes", "stage": "mv_accel",
         "values": {"SB_LANES": 12, "SB_DATA_BITS": 8}},
        {"id": "narrow", "label": "Narrow", "stage": "mv_accel",
         "values": {"SB_DATA_BITS": 4, "SB_ACC_BITS": 12}},
    ],
    "scripts": [
        {"id": "vectors", "label": "Generate vectors", "path": "ref/gen_vectors.py",
         "args": ["--check"], "stages": ["mv_accel"], "timeoutSeconds": 60,
         "outputs": ["generated/vectors.svh", "generated/weights.svh",
                     "generated/reference-report.json"]},
        {"id": "train", "label": "Retrain", "path": "ref/train.py",
         "outputs": ["model/weights.json"]},
    ],
    "reference": {"report": "generated/reference-report.json"},
}

PROJECT = {
    "schemaVersion": 1,
    "name": "Lab Fixture",
    "design": {
        "top": "inference_mac",
        "sources": ["src/inference_mac.sv", "src/qmac.sv", "src/mv_accel.sv"],
        "testbenches": ["tb/inference_mac_tb.sv", "tb/qmac_tb.sv", "tb/mv_accel_tb.sv"],
        "includeDirs": ["src", "generated"],
        "defines": {"OTHER_FLAG": "1", "SB_DATA_BITS": "8"},
    },
    "simulation": {"engine": "verilator", "top": "inference_mac_tb", "trace": True},
    "asic": {"flow": "librelane", "pdk": "sky130A", "scl": "sky130_fd_sc_hd",
             "clock": {"port": "clk", "periodNs": 25}},
}


def make_lab_project(tmp_path: Path, lab=LAB, project=PROJECT):
    root = tmp_path / "lab"
    for module, folder in (("inference_mac", "src"), ("qmac", "src"), ("mv_accel", "src")):
        put(root / folder / f"{module}.sv", f"// {module}\nmodule {module}; endmodule\n")
        put(root / "tb" / f"{module}_tb.sv", f"module {module}_tb; endmodule\n")
    put(root / "src/sb_params.svh", "// parameters\n")
    put(root / "ref/gen_vectors.py", "print('vectors')\n")
    put(root / "ref/train.py", "print('train')\n")
    put(root / "generated/vectors.svh", "// vectors\n")
    put(root / "generated/weights.svh", "// weights\n")
    put(root / "ai/inference-lab.json", json.dumps(lab, indent=2))
    put(root / "lab.sbproj", json.dumps(project, indent=2))
    projects = ProjectService()
    return projects, projects.open(str(root / "lab.sbproj")), root


@pytest.fixture
def lab_project(tmp_path):
    return make_lab_project(tmp_path)


def reload(projects, info):
    return projects.open(info.descriptorPath)


def write_lab(root: Path, data) -> None:
    put(root / LAB_PATH, data if isinstance(data, str) else json.dumps(data, indent=2))


def mutated(mutate):
    data = copy.deepcopy(LAB)
    mutate(data)
    return data


def test_the_small_lab_in_the_guide_is_complete(tmp_path):
    """docs/INFERENCE_LAB.md, "A lab in a project of your own": what a person copies must work."""
    text = (REPO / "docs/INFERENCE_LAB.md").read_text(encoding="utf-8")
    part = text.split("## A lab in a project of your own\n")[1].split("\n## ")[0]
    lab = json.loads(part.split("```json\n")[1].split("```")[0])
    root = tmp_path / "neuron"
    put(root / "src/neuron.sv", "module neuron; endmodule\n")
    put(root / "tb/neuron_tb.sv", "module neuron_tb; endmodule\n")
    put(root / "ref/neuron.py", "print('reference')\n")
    put(root / LAB_PATH, json.dumps(lab))
    put(root / "neuron.nanomuck", json.dumps({
        "schemaVersion": 1, "name": "Neuron",
        "design": {"top": "neuron", "sources": ["src/neuron.sv"],
                   "testbenches": ["tb/neuron_tb.sv"], "includeDirs": ["generated"]},
        "simulation": {"engine": "verilator", "top": "neuron_tb", "trace": True}}))
    (root / "generated").mkdir()
    projects = ProjectService()
    info = projects.open(str(root / "neuron.nanomuck"))
    load = load_lab(projects, info)
    assert (load.errors, load.warnings) == ([], [])
    assert apply(projects, info, "neuron", {}).descriptor["design"]["defines"] == {"SB_BITS": "8"}
    report = json.loads(part.split("at least `")[1].split("`")[0])
    line = part.split("at the end: `")[1].split("`")[0]
    capture = SbResultCapture(None)
    capture.line = line
    result = capture.parsed()
    assert (result["bench"], result["vectors"], result["mismatches"]) == ("neuron_tb", 32, 0)
    assert params_match(report, {"SB_BITS": 8}) is True and report["vectors"] == 32


# ------------------------------------------------------------------ SB_RESULT capture


class BenchRuntime(Runtime):
    """Plays the compile step, then a simulation printing ``lines`` and exiting ``exit_code``."""

    def __init__(self, lines=(), exit_code=0):
        self.lines, self.exit_code = list(lines), exit_code

    def status(self) -> RuntimeStatus:
        return RuntimeStatus(type="linux", status="available", detail="Test runtime")

    async def tool_version(self, executable):
        return {"verilator": "Verilator 5.test", "iverilog": "Icarus Verilog 12.0",
                "vvp": "Icarus Verilog 12.0"}.get(executable)

    async def run(self, command, cwd, on_output, cancel):
        if Path(command[0]).name in {"verilator", "iverilog"}:
            return ProcessResult(0)
        for line in self.lines:
            await on_output(line)
        put(cwd / "counter.vcd", "$enddefinitions $end\n")
        return ProcessResult(self.exit_code)


RESULT = ('SB_RESULT {"bench":"mv_accel_tb","vectors":44,"mismatches":0,'
          '"cycles_per_inference":38,"params":{"SB_DATA_BITS":8}}')


async def simulate(tmp_path, runtime, adapter_class=VerilatorAdapter):
    projects = ProjectService()
    tmp_path.mkdir(parents=True, exist_ok=True)
    info = projects.create(str(tmp_path), "Sb Result", "counter")
    manager = JobManager(adapter_class(runtime, projects), EventHub(), projects)
    created = await manager.create_simulation(info)
    job = await asyncio.wait_for(manager.wait(created.id), timeout=30)
    return info, job


def result_artifact(info, job):
    artifact = next((item for item in job.artifacts if item.name == "sb-result.json"), None)
    if artifact is None:
        return None, None
    path = Path(info.root, artifact.path)
    return artifact, json.loads(path.read_text(encoding="utf-8"))


@pytest.mark.parametrize("adapter", [VerilatorAdapter, IcarusAdapter])
async def test_the_result_line_becomes_a_json_artifact_next_to_the_run_outputs(tmp_path, adapter):
    runtime = BenchRuntime(["PASS: bench", RESULT, "$finish called"])
    info, job = await simulate(tmp_path, runtime, adapter)
    assert job.status == "succeeded", job.error
    artifact, value = result_artifact(info, job)
    assert [item.name for item in job.artifacts] == ["counter.vcd", "sb-result.json"]
    assert artifact.mediaType == "application/json"
    assert artifact.path == f".wafersmith/runs/{job.id}/sb-result.json"
    assert value == {"bench": "mv_accel_tb", "vectors": 44, "mismatches": 0,
                     "cycles_per_inference": 38, "params": {"SB_DATA_BITS": 8}}
    assert RESULT in job.logs  # the raw line stays in the log


@pytest.mark.parametrize("adapter", [VerilatorAdapter, IcarusAdapter])
async def test_the_last_result_line_wins(tmp_path, adapter):
    lines = ['SB_RESULT {"bench":"first","mismatches":9}', "noise", RESULT,
             "SB_RESULT is mentioned in a message but not as a line start? yes: SB_RESULT {}"]
    # the last line that *starts* with the prefix is the fourth, which is not JSON
    info, job = await simulate(tmp_path, BenchRuntime(lines), adapter)
    _, value = result_artifact(info, job)
    assert value["error"].startswith("SB_RESULT line is not valid JSON")
    lines = ['SB_RESULT {"bench":"first","mismatches":9}', "noise", RESULT, "trailing noise"]
    info, job = await simulate(tmp_path / "second", BenchRuntime(lines), adapter)
    _, value = result_artifact(info, job)
    assert value["bench"] == "mv_accel_tb" and value["mismatches"] == 0
    assert [line for line in job.logs if line.startswith("SB_RESULT ")] == [lines[0], lines[2]]


@pytest.mark.parametrize("line,reason", [
    ('SB_RESULT {"bench": "x", "vectors": ', "not valid JSON"),
    ("SB_RESULT not json at all", "not valid JSON"),
    ("SB_RESULT ", "not valid JSON"),
    ("SB_RESULT [1, 2, 3]", "must be a JSON object"),
    ("SB_RESULT 42", "must be a JSON object"),
    ('SB_RESULT "text"', "must be a JSON object"),
    ("SB_RESULT null", "must be a JSON object"),
    ('SB_RESULT {"mismatches": NaN}', "NaN is not valid JSON"),
    ('SB_RESULT {"x": Infinity}', "Infinity is not valid JSON"),
])
async def test_a_malformed_line_is_kept_in_the_log_and_recorded_as_an_error(tmp_path, line, reason):
    info, job = await simulate(tmp_path, BenchRuntime(["PASS", line]))
    assert job.status == "succeeded"  # a malformed line never fails the job by itself
    _, value = result_artifact(info, job)
    assert set(value) == {"error", "line"} and reason in value["error"]
    assert value["line"] == line[:300]
    assert line in job.logs


async def test_a_deeply_nested_line_cannot_break_the_capture(tmp_path):
    line = "SB_RESULT " + "[" * 20000
    info, job = await simulate(tmp_path, BenchRuntime(["PASS", line]))
    assert job.status == "succeeded"
    _, value = result_artifact(info, job)
    assert "not valid JSON" in value["error"] and len(value["line"]) == 300


@pytest.mark.parametrize("line", [
    'SB_RESULT{"bench":"x"}',  # no space after the prefix
    ' SB_RESULT {"bench":"x"}',  # not at the start of the line
    'note: SB_RESULT {"bench":"x"}',
    'sb_result {"bench":"x"}',
    'SB_RESULTS {"bench":"x"}',
])
async def test_only_lines_that_start_with_the_prefix_count(tmp_path, line):
    info, job = await simulate(tmp_path, BenchRuntime([line]))
    assert job.status == "succeeded"
    assert [item.name for item in job.artifacts] == ["counter.vcd"]


async def test_a_failing_bench_still_reports_its_numbers(tmp_path):
    failing = ('SB_RESULT {"bench":"mv_accel_tb","vectors":44,"mismatches":3,"params":'
               '{"SB_DATA_BITS":8}}')
    for adapter in (VerilatorAdapter, IcarusAdapter):
        info, job = await simulate(tmp_path / adapter.__name__, BenchRuntime(
            ["FAIL: 3 mismatches", failing], exit_code=1), adapter)
        assert job.status == "failed" and "exit code 1" in job.error
        artifact, value = result_artifact(info, job)
        # A failed run lists the trace it wrote (FIX2), beside the numbers of its result line.
        assert [item.name for item in job.artifacts] == ["counter.vcd", "sb-result.json"]
        assert value["mismatches"] == 3 and artifact.mediaType == "application/json"


async def test_without_a_result_line_nothing_changes(tmp_path):
    info, job = await simulate(tmp_path, BenchRuntime(["PASS: a bench with no result line"]))
    assert [item.name for item in job.artifacts] == ["counter.vcd"]
    assert not list(Path(info.root, ".wafersmith/runs", job.id).glob("sb-result.json"))


async def test_the_capture_forwards_every_line_and_keeps_only_the_last_result():
    seen = []

    async def log(line):
        seen.append(line)

    capture = SbResultCapture(log)
    for line in ["a", 'SB_RESULT {"n":1}', "b", 'SB_RESULT {"n":2}', "c"]:
        await capture(line)
    assert seen == ["a", 'SB_RESULT {"n":1}', "b", 'SB_RESULT {"n":2}', "c"]
    assert capture.parsed() == {"n": 2}
    assert SbResultCapture(log).parsed() is None


# ------------------------------------------------------------------ rules


@pytest.mark.parametrize("expr,values,holds", [
    ("SB_COLS % SB_LANES == 0", {"SB_COLS": 36, "SB_LANES": 4}, True),
    ("SB_COLS % SB_LANES == 0", {"SB_COLS": 36, "SB_LANES": 5}, False),
    ("4 <= SB_X <= 12", {"SB_X": 8}, True),
    ("4 <= SB_X <= 12", {"SB_X": 13}, False),
    ("4 <= SB_X <= 12", {"SB_X": 3}, False),
    ("not (SB_A > SB_B)", {"SB_A": 1, "SB_B": 2}, True),
    ("SB_A > 1 and SB_B < 3 or SB_C == 0", {"SB_A": 0, "SB_B": 5, "SB_C": 0}, True),
    ("SB_A > 1 and SB_B < 3 or SB_C == 0", {"SB_A": 2, "SB_B": 5, "SB_C": 1}, False),
    ("SB_A << 2 == 16", {"SB_A": 4}, True),
    ("SB_A >> 1 == 2", {"SB_A": 5}, True),
    ("-SB_A < 0", {"SB_A": 3}, True),
    ("SB_A // 2 + 1 == 3", {"SB_A": 4}, True),
    ("SB_A * 2 - 1 != 7", {"SB_A": 4}, False),
    ("SB_A == True", {"SB_A": 1}, True),
    ("True", {}, True),
    ("False or SB_A", {"SB_A": 0}, False),
    ("  SB_A == 1  ", {"SB_A": 1}, True),
    ("(SB_A + SB_B) * 2 == 10", {"SB_A": 2, "SB_B": 3}, True),
])
def test_rules_evaluate_with_a_checked_evaluator(expr, values, holds):
    rule = compile_rule({"id": "r", "expr": expr, "message": "m"}, set(values) | {"SB_C", "SB_X"})
    assert rule_holds(rule, values) == (holds, None)


@pytest.mark.parametrize("expr,problem", [
    ("__import__('os').system('echo hi')", "Call is not allowed"),
    ("SB_A.real == 1", "Attribute is not allowed"),
    ("SB_A ** 2 == 4", "Pow is not allowed"),
    ("SB_A / 2 == 1", "Div is not allowed"),
    ("[SB_A]", "List is not allowed"),
    ("SB_A if SB_B else 0", "IfExp is not allowed"),
    ("lambda: 1", "Lambda is not allowed"),
    ("SB_A == 'x'", "only integer constants"),
    ("1.5 < SB_A", "only integer constants"),
    ("None", "only integer constants"),
    ("SB_A & 1", "BitAnd is not allowed"),
    ("SB_A | 1", "BitOr is not allowed"),
    ("~SB_A", "Invert is not allowed"),
    ("SB_A in (1, 2)", "In is not allowed"),
    ("SB_A is SB_B", "Is is not allowed"),
    ("SB_UNKNOWN == 1", "SB_UNKNOWN is not a parameter of this lab"),
    ("os.system", "Attribute is not allowed"),
    ("os", "os is not a parameter"),
    ("SB_A +", "expression is not valid"),
    ("SB_A; SB_B", "expression is not valid"),
    ("", "expression is not valid"),
    ("(" * 300 + "1" + ")" * 300, "expression is not valid"),
    (" + ".join(["1"] * 90), "expression is too long"),
])
def test_rules_outside_the_grammar_are_rejected_when_compiled(expr, problem):
    with pytest.raises(ValueError, match=problem):
        compile_rule({"id": "r", "expr": expr, "message": "m"}, {"SB_A", "SB_B"})


def test_a_rule_that_cannot_be_evaluated_does_not_hold():
    rule = compile_rule({"id": "r", "expr": "SB_A % SB_B == 0", "message": "m"}, {"SB_A", "SB_B"})
    holds, reason = rule_holds(rule, {"SB_A": 4, "SB_B": 0})
    assert holds is False and "modulo by zero" in reason
    rule = compile_rule({"id": "r", "expr": "SB_A << SB_B == 0", "message": "m"}, {"SB_A", "SB_B"})
    assert rule_holds(rule, {"SB_A": 1, "SB_B": 100}) == (
        False, "cannot be evaluated (shift distance must be between 0 and 64)")


# ------------------------------------------------------------------ validating the descriptor


def test_the_fixture_descriptor_is_valid(lab_project):
    projects, info, _ = lab_project
    load = load_lab(projects, info)
    assert load.present and load.errors == [] and load.warnings == [], load.errors
    assert load.lab is not None and load.sha256 == sha(Path(info.root, LAB_PATH))
    assert list(load.lab.parameters) == [item["id"] for item in LAB["parameters"]]
    assert require_lab(projects, info) is not None


def test_no_descriptor_is_reported_not_raised(tmp_path):
    projects = ProjectService()
    info = projects.create(str(tmp_path), "Plain", "counter")
    load = load_lab(projects, info)
    assert load.present is False and load.lab is None and load.errors == []
    with pytest.raises(ProjectError, match="no inference lab descriptor"):
        require_lab(projects, info)


def check_invalid(lab_project, data, expected, *, path=None):
    projects, info, root = lab_project
    write_lab(root, data)
    load = load_lab(projects, info)
    assert load.lab is None and load.errors, "the descriptor was accepted"
    text = describe(load.errors)
    assert expected in text, text
    if path is not None:
        assert any(item["path"] == path for item in load.errors), load.errors
    with pytest.raises(ProjectError, match="is not valid"):
        require_lab(projects, info)
    return load


SCHEMA_CASES = [
    ("unknown top-level key", lambda d: d.update(extra=1), "'extra' was unexpected", ""),
    ("unknown parameter key", lambda d: d["parameters"][0].update(note="x"),
     "'note' was unexpected", "parameters.0"),
    ("unknown stage key", lambda d: d["stages"][0].update(sources=[]),
     "'sources' was unexpected", "stages.0"),
    ("unknown rule key", lambda d: d["rules"][0].update(kind="divides"),
     "'kind' was unexpected", "rules.0"),
    ("unknown preset key", lambda d: d["presets"][0].update(note="x"),
     "'note' was unexpected", "presets.0"),
    ("unknown script key", lambda d: d["scripts"][0].update(env={}),
     "'env' was unexpected", "scripts.0"),
    ("unknown reference key", lambda d: d["reference"].update(model="m.json"),
     "'model' was unexpected", "reference"),
    ("wrong schema version", lambda d: d.update(schemaVersion=2), "was expected", "schemaVersion"),
    ("lower-case parameter id", lambda d: d["parameters"][0].update(id="sb_data_bits"),
     "does not match", "parameters.0.id"),
    ("parameter id without prefix", lambda d: d["parameters"][0].update(id="DATA_BITS"),
     "does not match", "parameters.0.id"),
    ("non-int type", lambda d: d["parameters"][0].update(type="float"), "'int' was expected",
     "parameters.0.type"),
    ("missing default", lambda d: d["parameters"][0].pop("default"),
     "'default' is a required property", "parameters.0"),
    ("fractional bound", lambda d: d["parameters"][0].update(min=4.5),
     "is not of type 'integer'", "parameters.0.min"),
    ("string default", lambda d: d["parameters"][0].update(default="8"),
     "is not of type 'integer'", "parameters.0.default"),
    ("boolean default", lambda d: d["parameters"][0].update(default=True),
     "is not of type 'integer'", "parameters.0.default"),
    ("duplicate choices", lambda d: d["parameters"][2].update(choices=[1, 1]),
     "non-unique", "parameters.2.choices"),
    ("empty parameter list", lambda d: d.update(parameters=[]), "should be non-empty",
     "parameters"),
    ("bad stage id", lambda d: d["stages"][0].update(id="Stage 1"), "does not match",
     "stages.0.id"),
    ("stage without files", lambda d: d["stages"][0].update(files=[]), "should be non-empty",
     "stages.0.files"),
    ("stage path traversal", lambda d: d["stages"][0]["files"].__setitem__(0, "../x.sv"),
     "does not match", "stages.0.files.0"),
    ("stage absolute path", lambda d: d["stages"][0]["files"].__setitem__(0, "/etc/x.sv"),
     "does not match", "stages.0.files.0"),
    ("stage drive path", lambda d: d["stages"][0]["files"].__setitem__(0, "C:/x.sv"),
     "does not match", "stages.0.files.0"),
    ("stage backslash path", lambda d: d["stages"][0]["files"].__setitem__(0, "src\\x.sv"),
     "does not match", "stages.0.files.0"),
    ("hidden output folder", lambda d: d["scripts"][0]["outputs"].__setitem__(
        0, ".wafersmith/x.json"), "does not match", "scripts.0.outputs.0"),
    ("script path outside", lambda d: d["scripts"][0].update(path="../evil.py"),
     "does not match", "scripts.0.path"),
    ("script not python", lambda d: d["scripts"][0].update(path="ref/gen_vectors.sh"),
     "does not match", "scripts.0.path"),
    ("script path with an option look", lambda d: d["scripts"][0].update(path="-c.py"),
     "does not match", "scripts.0.path"),
    ("script argument with a space", lambda d: d["scripts"][0].update(args=["two words"]),
     "does not match", "scripts.0.args.0"),
    ("script argument with a shell character", lambda d: d["scripts"][0].update(args=["a;b"]),
     "does not match", "scripts.0.args.0"),
    ("too many script arguments", lambda d: d["scripts"][0].update(args=["x"] * 17),
     "too long", "scripts.0.args"),
    ("script timeout over the limit", lambda d: d["scripts"][0].update(timeoutSeconds=301),
     "greater than the maximum", "scripts.0.timeoutSeconds"),
    ("script timeout zero", lambda d: d["scripts"][0].update(timeoutSeconds=0),
     "less than the minimum", "scripts.0.timeoutSeconds"),
    ("rule without message", lambda d: d["rules"][0].pop("message"),
     "'message' is a required property", "rules.0"),
    ("rule expression too long", lambda d: d["rules"][0].update(expr="1" * 201),
     "is too long", "rules.0.expr"),
    ("preset without values", lambda d: d["presets"][0].update(values={}),
     "should be non-empty", "presets.0.values"),
    ("preset value not an integer", lambda d: d["presets"][0]["values"].update(SB_LANES=2.5),
     "is not of type 'integer'", "presets.0.values.SB_LANES"),
    ("preset key not a parameter id", lambda d: d["presets"][0]["values"].update(lanes=2),
     "does not match", "presets.0.values"),
    ("reference path not relative", lambda d: d["reference"].update(report="/tmp/r.json"),
     "does not match", "reference.report"),
]


@pytest.mark.parametrize("name,mutate,expected,path", SCHEMA_CASES,
                         ids=[case[0] for case in SCHEMA_CASES])
def test_the_schema_rejects_malformed_descriptors(lab_project, name, mutate, expected, path):
    check_invalid(lab_project, mutated(mutate), expected, path=path)


SEMANTIC_CASES = [
    ("default below min", lambda d: d["parameters"][0].update(default=3),
     "default 3 is outside 4..12", "parameters.0.default"),
    ("default above max", lambda d: d["parameters"][0].update(default=13),
     "default 13 is outside 4..12", "parameters.0.default"),
    ("min above max", lambda d: d["parameters"][1].update(min=40),
     "max 32 is below min 40", "parameters.1.max"),
    ("default not a choice", lambda d: d["parameters"][2].update(default=3),
     "default is not one of the choices", "parameters.2.default"),
    ("choice outside range", lambda d: d["parameters"][2].update(choices=[1, 2, 4, 6, 14]),
     "[14] lie outside min..max", "parameters.2.choices"),
    ("duplicate parameter", lambda d: d["parameters"].append(dict(d["parameters"][0])),
     "duplicate SB_DATA_BITS", "parameters.6.id"),
    ("duplicate stage", lambda d: d["stages"].append(dict(d["stages"][0])),
     "duplicate mac", "stages.3.id"),
    ("duplicate preset", lambda d: d["presets"].append(dict(d["presets"][0])),
     "duplicate wide", "presets.2.id"),
    ("duplicate script", lambda d: d["scripts"].append(dict(d["scripts"][0])),
     "duplicate vectors", "scripts.2.id"),
    ("duplicate rule", lambda d: d["rules"].append(dict(d["rules"][0])),
     "duplicate lanes-divide-cols", "rules.2.id"),
    ("stage with an unknown parameter",
     lambda d: d["stages"][1]["parameters"].append("SB_NOPE"),
     "unknown parameter SB_NOPE", "stages.1.parameters"),
    ("stage default for an unknown parameter",
     lambda d: d["stages"][2]["defaults"].update(SB_NOPE=1),
     "unknown parameter", "stages.2.defaults.SB_NOPE"),
    ("stage default outside the stage's parameters",
     lambda d: d["stages"][1].update(defaults={"SB_LANES": 2}),
     "not a parameter of this stage", "stages.1.defaults.SB_LANES"),
    ("stage default out of range", lambda d: d["stages"][2]["defaults"].update(SB_ACC_BITS=40),
     "40 is outside 12..32", "stages.2.defaults.SB_ACC_BITS"),
    ("stage default not a choice", lambda d: d["stages"][2]["defaults"].update(SB_LANES=5),
     "5 is not one of 1, 2, 4, 6, 12", "stages.2.defaults.SB_LANES"),
    ("stage file missing", lambda d: d["stages"][1]["files"].append("src/missing.sv"),
     "file does not exist: src/missing.sv", "stages.1.files.2"),
    ("stage top not defined", lambda d: d["stages"][1].update(top="not_defined"),
     "module not_defined is not defined in the stage's files", "stages.1.top"),
    ("stage bench not defined", lambda d: d["stages"][1].update(testbench="not_a_bench"),
     "module not_a_bench is not defined", "stages.1.testbench"),
    ("rule with an unknown parameter",
     lambda d: d["rules"][0].update(expr="SB_COLS % SB_NOPE == 0"),
     "SB_NOPE is not a parameter of this lab", "rules.0.expr"),
    ("rule with a syntax error", lambda d: d["rules"][0].update(expr="SB_COLS %"),
     "expression is not valid", "rules.0.expr"),
    ("rule that calls a function",
     lambda d: d["rules"][0].update(expr="__import__('os').getcwd() == 1"),
     "Call is not allowed", "rules.0.expr"),
    ("rule violated by the stage defaults", lambda d: d["rules"][1].update(
        expr="SB_ACC_BITS >= 40"), "product-fits", "stages.1.defaults"),
    ("preset for an unknown stage", lambda d: d["presets"][0].update(stage="nope"),
     "unknown stage nope", "presets.0.stage"),
    ("preset value out of range", lambda d: d["presets"][0]["values"].update(SB_DATA_BITS=40),
     "40 is outside 4..12", "presets.0.values.SB_DATA_BITS"),
    ("preset value not a choice", lambda d: d["presets"][0]["values"].update(SB_LANES=5),
     "5 is not one of", "presets.0.values.SB_LANES"),
    ("preset parameter not in the stage",
     lambda d: d["presets"].append({"id": "odd", "label": "Odd", "stage": "qmac",
                                    "values": {"SB_LANES": 2}}),
     "not a parameter of stage qmac", "presets.2.values.SB_LANES"),
    ("preset breaking a rule", lambda d: d["presets"][1]["values"].update(SB_ACC_BITS=12,
                                                                          SB_DATA_BITS=12),
     "The accumulator must hold a full product", "presets.1.values"),
    ("script missing", lambda d: d["scripts"][0].update(path="ref/missing.py"),
     "script does not exist: ref/missing.py", "scripts.0.path"),
    ("script for an unknown stage", lambda d: d["scripts"][0].update(stages=["nope"]),
     "unknown stage nope", "scripts.0.stages"),
]


@pytest.mark.parametrize("name,mutate,expected,path", SEMANTIC_CASES,
                         ids=[case[0] for case in SEMANTIC_CASES])
def test_semantic_checks_reject_what_the_schema_cannot_express(lab_project, name, mutate,
                                                              expected, path):
    check_invalid(lab_project, mutated(mutate), expected, path=path)


def test_not_json_and_oversized_descriptors_are_errors_not_exceptions(lab_project):
    check_invalid(lab_project, "{not json", "is not valid JSON")
    check_invalid(lab_project, "[1, 2]", "is not of type 'object'")
    check_invalid(lab_project, json.dumps(LAB) + " " * 300_000, "is larger than 256 KB")
    projects, info, root = lab_project
    (root / LAB_PATH).write_bytes(b"\xff\xfe\x00 not utf-8")
    load = load_lab(projects, info)
    assert load.lab is None and "not valid JSON" in describe(load.errors)


def test_problems_are_collected_not_just_the_first(lab_project):
    def break_three(d):
        d["parameters"][0]["default"] = 99
        d["stages"][1]["files"].append("src/missing.sv")
        d["rules"][0]["expr"] = "SB_COLS %"

    load = check_invalid(lab_project, mutated(break_three), "default 99")
    paths = {item["path"] for item in load.errors}
    assert {"parameters.0.default", "stages.1.files.2", "rules.0.expr"} <= paths


def test_warnings_flag_inputs_the_flow_would_not_see(lab_project):
    projects, info, root = lab_project
    descriptor = copy.deepcopy(PROJECT)
    descriptor["design"]["sources"] = ["src/inference_mac.sv"]  # qmac and mv_accel missing
    descriptor["design"]["includeDirs"] = ["src"]  # generated/ is not an input
    put(root / "lab.sbproj", json.dumps(descriptor))
    load = load_lab(projects, reload(projects, info))
    assert load.errors == [] and load.lab is not None
    text = " | ".join(item["message"] for item in load.warnings)
    assert "src/qmac.sv is not in design.sources" in text
    assert "src/mv_accel.sv is not in design.sources" in text
    assert "generated/vectors.svh is generated but not listed in design.includeDirs" in text
    assert "generated/reference-report.json" not in text  # not an HDL input
    assert all(item["path"] for item in load.warnings)

    plain = {"schemaVersion": 1, "name": "No design"}
    put(root / "lab.sbproj", json.dumps(plain))
    load = load_lab(projects, reload(projects, info))
    assert "apply needs both" in " | ".join(item["message"] for item in load.warnings)


def test_the_packaged_schema_matches_the_repository_schema():
    schema = lab_module.schema()
    assert schema["$id"] == "urn:wafersmith:schema:inference-lab"
    assert schema["additionalProperties"] is False
    for name, definition in schema["$defs"].items():
        if definition.get("type") == "object":
            assert definition["additionalProperties"] is False, name


# ------------------------------------------------------------------ values and apply


def test_current_values_come_from_the_defines_then_the_stage_then_the_parameter(lab_project):
    projects, info, root = lab_project
    load = load_lab(projects, info)
    values = {item["id"]: item for item in current_values(load.lab, info.descriptor, "mv_accel")}
    assert values["SB_DATA_BITS"] == {"id": "SB_DATA_BITS", "value": 8, "source": "project",
                                      "raw": "8", "valid": True, "message": None}
    assert values["SB_ACC_BITS"]["value"] == 20
    assert values["SB_ACC_BITS"]["source"] == "stageDefault"
    assert values["SB_LANES"]["value"] == 4 and values["SB_LANES"]["source"] == "default"
    assert list(values) == [item["id"] for item in LAB["parameters"]]
    # no stage: every parameter
    assert len(current_values(load.lab, info.descriptor, None)) == 6
    # the stage with no parameters has none
    assert current_values(load.lab, info.descriptor, "mac") == []


def test_invalid_defines_are_reported_with_the_reason(lab_project):
    projects, info, _ = lab_project
    load = load_lab(projects, info)
    descriptor = copy.deepcopy(info.descriptor)
    descriptor["design"]["defines"].update(SB_DATA_BITS="20", SB_LANES="5", SB_SHIFT="x2",
                                           SB_SAT="-0")
    values = {item["id"]: item for item in current_values(load.lab, descriptor, "mv_accel")}
    assert values["SB_DATA_BITS"]["valid"] is False
    assert "outside 4..12" in values["SB_DATA_BITS"]["message"]
    assert values["SB_DATA_BITS"]["value"] == 20 and values["SB_DATA_BITS"]["source"] == "project"
    assert values["SB_LANES"]["valid"] is False and "not one of" in values["SB_LANES"]["message"]
    assert values["SB_SHIFT"]["value"] is None and values["SB_SHIFT"]["message"] == "not an integer"
    assert values["SB_SAT"]["value"] == 0 and values["SB_SAT"]["valid"] is True


def test_the_stage_is_found_from_the_design_and_simulation_tops(lab_project):
    projects, info, _ = lab_project
    lab = load_lab(projects, info).lab
    assert stage_of(lab, info.descriptor) == "mac"
    descriptor = copy.deepcopy(info.descriptor)
    descriptor["design"]["top"] = "mv_accel"
    assert stage_of(lab, descriptor) == "mv_accel"  # top alone is enough
    descriptor["simulation"]["top"] = "mv_accel_tb"
    assert stage_of(lab, descriptor) == "mv_accel"
    descriptor["design"]["top"] = "something_else"
    assert stage_of(lab, descriptor) is None
    assert stage_of(lab, {}) is None


def test_apply_writes_defines_top_and_simulation_top_and_nothing_else(lab_project):
    projects, info, root = lab_project
    before = copy.deepcopy(info.descriptor)
    updated = apply(projects, info, "mv_accel", {"SB_LANES": 6, "SB_DATA_BITS": 6})
    saved = json.loads((root / "lab.sbproj").read_text(encoding="utf-8"))
    assert saved == updated.descriptor
    design = saved["design"]
    assert design["top"] == "mv_accel" and saved["simulation"]["top"] == "mv_accel_tb"
    # every parameter of the stage is written, as strings; the user's own define is kept first
    assert list(design["defines"]) == ["OTHER_FLAG", "SB_DATA_BITS", "SB_ACC_BITS", "SB_LANES",
                                       "SB_COLS", "SB_SHIFT", "SB_SAT"]
    assert design["defines"] == {"OTHER_FLAG": "1", "SB_DATA_BITS": "6", "SB_ACC_BITS": "20",
                                 "SB_LANES": "6", "SB_COLS": "36", "SB_SHIFT": "6",
                                 "SB_SAT": "1"}
    for key in ("sources", "testbenches", "includeDirs"):
        assert design[key] == before["design"][key]
    assert saved["asic"] == before["asic"] and saved["name"] == before["name"]
    assert saved["simulation"] == {**before["simulation"], "top": "mv_accel_tb"}
    assert updated.root == info.root


def test_values_left_out_of_a_request_keep_what_the_project_has(lab_project):
    projects, info, _ = lab_project
    info = apply(projects, info, "mv_accel", {"SB_LANES": 12})
    info = apply(projects, info, "mv_accel", {"SB_SHIFT": 9})
    defines = info.descriptor["design"]["defines"]
    assert defines["SB_LANES"] == "12" and defines["SB_SHIFT"] == "9"
    assert defines["SB_DATA_BITS"] == "8"


def test_switching_stage_drops_the_lab_defines_it_does_not_use(lab_project):
    projects, info, _ = lab_project
    info = apply(projects, info, "mv_accel", {})
    assert "SB_LANES" in info.descriptor["design"]["defines"]
    info = apply(projects, info, "qmac", {"SB_SHIFT": 3})
    design = info.descriptor["design"]
    assert design["top"] == "qmac" and info.descriptor["simulation"]["top"] == "qmac_tb"
    assert design["defines"] == {"OTHER_FLAG": "1", "SB_DATA_BITS": "8", "SB_ACC_BITS": "20",
                                 "SB_SHIFT": "3", "SB_SAT": "1"}
    info = apply(projects, info, "mac", {})
    assert info.descriptor["design"]["defines"] == {"OTHER_FLAG": "1"}  # the user's one stays
    assert info.descriptor["design"]["top"] == "inference_mac"


def test_another_top_module_does_not_keep_the_values_of_the_last_one(lab_project):
    """The new one may have no parameter of that name, and then no run could start."""
    projects, info, _ = lab_project
    info = apply(projects, info, "mv_accel", {})
    given = copy.deepcopy(info.descriptor)
    given["design"]["parameters"] = {"WIDTH": 16}
    info = projects.save_settings(info.descriptorPath, info.descriptor, given)
    info = apply(projects, info, "mv_accel", {"SB_LANES": 6})
    assert info.descriptor["design"]["parameters"] == {"WIDTH": 16}
    info = apply(projects, info, "mac", {})
    assert info.descriptor["design"]["top"] == "inference_mac"
    assert "parameters" not in info.descriptor["design"]


def test_apply_changes_nothing_on_disk_when_nothing_changes(lab_project):
    projects, info, root = lab_project
    info = apply(projects, info, "mv_accel", {})
    path = root / "lab.sbproj"
    before_bytes, before_time = path.read_bytes(), path.stat().st_mtime_ns
    again = apply(projects, info, "mv_accel", {})
    assert path.read_bytes() == before_bytes and path.stat().st_mtime_ns == before_time
    assert again.descriptor == info.descriptor


def test_apply_with_no_lab_defines_and_an_empty_stage_does_not_invent_a_defines_key(tmp_path):
    descriptor = copy.deepcopy(PROJECT)
    descriptor["design"].pop("defines")
    projects, info, _ = make_lab_project(tmp_path, project=descriptor)
    info = apply(projects, info, "mac", {})
    assert "defines" not in info.descriptor["design"]


@pytest.mark.parametrize("stage,values,problem", [
    ("mv_accel", {"SB_DATA_BITS": 13}, "SB_DATA_BITS: 13 is outside 4..12"),
    ("mv_accel", {"SB_DATA_BITS": 3}, "SB_DATA_BITS: 3 is outside 4..12"),
    ("mv_accel", {"SB_LANES": 5}, "SB_LANES: 5 is not one of 1, 2, 4, 6, 12"),
    ("mv_accel", {"SB_COLS": 35}, "SB_COLS: 35 is outside 36..36"),
    ("mv_accel", {"SB_ACC_BITS": 12, "SB_DATA_BITS": 8},
     "The accumulator must hold a full product"),
    ("mv_accel", {"SB_NOPE": 1}, "SB_NOPE: unknown parameter"),
    ("qmac", {"SB_LANES": 4}, "SB_LANES: not a parameter of stage qmac"),
    ("mac", {"SB_SHIFT": 1}, "SB_SHIFT: not a parameter of stage mac"),
    ("nope", {}, "unknown stage 'nope'"),
    ("mv_accel", {"SB_SHIFT": 8.0}, "SB_SHIFT: must be an integer"),
    ("mv_accel", {"SB_SHIFT": "8"}, "SB_SHIFT: must be an integer"),
    ("mv_accel", {"SB_SHIFT": True}, "SB_SHIFT: must be an integer"),
    ("mv_accel", {"SB_SHIFT": None}, "SB_SHIFT: must be an integer"),
    ("mv_accel", {"SB_SHIFT": 17}, "SB_SHIFT: 17 is outside 0..16"),
])
def test_apply_refuses_bad_values_and_leaves_the_project_alone(lab_project, stage, values, problem):
    projects, info, root = lab_project
    before = (root / "lab.sbproj").read_bytes()
    with pytest.raises(ProjectError) as raised:
        apply(projects, info, stage, values)
    assert problem in str(raised.value)
    assert (root / "lab.sbproj").read_bytes() == before


def test_the_lane_rule_names_the_relation_that_failed(lab_project):
    projects, info, _ = lab_project
    lab = load_lab(projects, info).lab
    values, problems = check(lab, info.descriptor, "mv_accel", {"SB_LANES": 4})
    assert problems == [] and values["SB_LANES"] == 4
    descriptor = copy.deepcopy(info.descriptor)
    descriptor["design"]["defines"]["SB_COLS"] = "36"
    broken = copy.deepcopy(lab.data)
    broken["parameters"][3].update(min=30, max=40, default=36)  # let SB_COLS move
    other = lab_module.Lab(broken)
    _, problems = check(other, descriptor, "mv_accel", {"SB_COLS": 37})
    assert problems == [{"path": "rules.lanes-divide-cols",
                         "message": "SB_LANES must divide SB_COLS (SB_COLS % SB_LANES == 0)"}]


def test_a_stale_settings_view_is_refused(lab_project):
    projects, info, root = lab_project
    stale = copy.deepcopy(info.descriptor)
    # someone else edits the project after the caller looked at it
    changed = copy.deepcopy(info.descriptor)
    changed["description"] = "edited elsewhere"
    put(root / "lab.sbproj", json.dumps(changed))
    with pytest.raises(ProjectError, match="Project settings changed on disk"):
        apply(projects, reload(projects, info), "mv_accel", {}, expected=stale)
    assert json.loads((root / "lab.sbproj").read_text())["design"]["top"] == "inference_mac"
    # the same refusal when nothing would change
    with pytest.raises(ProjectError, match="Project settings changed on disk"):
        apply(projects, reload(projects, info), "mac", {}, expected=stale)
    # the current view is accepted
    current = reload(projects, info)
    done = apply(projects, current, "mv_accel", {}, expected=current.descriptor)
    assert done.descriptor["design"]["top"] == "mv_accel"
    assert done.descriptor["description"] == "edited elsewhere"  # their edit survived


def test_a_project_without_design_or_simulation_cannot_apply(tmp_path):
    projects, info, root = make_lab_project(tmp_path)
    plain = {"schemaVersion": 1, "name": "Lab Fixture"}
    put(root / "lab.sbproj", json.dumps(plain))
    with pytest.raises(ProjectError, match="needs a design and a simulation"):
        apply(projects, reload(projects, info), "mac", {})


def test_every_preset_of_the_fixture_applies_cleanly(lab_project):
    projects, info, _ = lab_project
    for preset in LAB["presets"]:
        info = apply(projects, info, preset["stage"], preset["values"])
        for name, value in preset["values"].items():
            assert info.descriptor["design"]["defines"][name] == str(value)


# ------------------------------------------------------------------ generated files


def test_generated_files_report_existence_size_and_hash(lab_project):
    projects, info, root = lab_project
    lab = load_lab(projects, info).lab
    files = {item["path"]: item for item in generated_files(lab, projects, info, "mv_accel")}
    assert list(files) == ["generated/vectors.svh", "generated/weights.svh",
                           "generated/reference-report.json", "model/weights.json"]
    assert files["generated/vectors.svh"] == {
        "path": "generated/vectors.svh", "script": "vectors", "exists": True,
        "bytes": len(b"// vectors\n"), "sha256": sha(root / "generated/vectors.svh")}
    assert files["generated/reference-report.json"]["exists"] is False
    assert files["generated/reference-report.json"]["sha256"] is None
    assert files["model/weights.json"]["script"] == "train"
    # a stage the vectors script does not apply to leaves only the unrestricted script's files
    assert [item["path"] for item in generated_files(lab, projects, info, "qmac")] == [
        "model/weights.json", "generated/reference-report.json"]


# ------------------------------------------------------------------ summary from recorded jobs

NOW = datetime(2026, 11, 23, 12, 0, 0, tzinfo=UTC)


def fabricate(projects, info, job_id, kind, *, status="succeeded", created=0, artifacts=(),
              run_options=None, metrics=None, evidence=None, error=None, digest=True,
              descriptor=None, files=None):
    """Write the job record the daemon would have saved, for the project as it is now."""
    descriptor = descriptor if descriptor is not None else info.descriptor
    job = Job(
        id=job_id, kind=kind, projectRoot=info.root, projectName=descriptor["name"],
        status=status, createdAt=NOW.replace(second=created),
        inputFingerprint=files if files is not None else projects.input_fingerprint(info),
        settingsDigest=settings_digest(descriptor, kind) if digest else None,
        artifacts=list(artifacts), runOptions=run_options, metrics=metrics,
        buildEvidence=evidence, error=error)
    put(Path(info.root, ".wafersmith/runs", job_id, "job.json"), job.model_dump_json(indent=2))
    return job


def run_file(info, job_id, name, text):
    put(Path(info.root, ".wafersmith/runs", job_id, name), text)
    return JobArtifact(name=name, path=f".wafersmith/runs/{job_id}/{name}",
                       mediaType="application/json")


def sim_record(info, job_id, **result):
    body = {"bench": "mv_accel_tb", "vectors": 44, "mismatches": 0, "cycles_per_inference": 38,
            "params": {"SB_DATA_BITS": 8, "SB_ACC_BITS": 20, "SB_LANES": 4, "SB_COLS": 36,
                       "SB_SHIFT": 6, "SB_SAT": 1}, **result}
    return run_file(info, job_id, "sb-result.json", json.dumps(body))


def synth_record(info, job_id, target, cells=100, by_type=None):
    body = {"schemaVersion": 1, "target": target, "top": "mv_accel", "cells": cells,
            "byType": by_type or {"X": cells}, "summary": {"logicKind": "LUTs"}, "areaUm2": None,
            "scope": "estimate",
            "provenance": {"tool": "Yosys", "version": "Yosys 0.62", "scope": "estimate"}}
    return run_file(info, job_id, "synth-stat.json", json.dumps(body))


@pytest.fixture
def at_stage3(lab_project):
    projects, info, root = lab_project
    return projects, apply(projects, info, "mv_accel", {}), root


def test_summary_of_a_project_with_no_runs_says_nothing_was_run(at_stage3):
    projects, info, _ = at_stage3
    result = summary(projects, info, require_lab(projects, info))
    assert result["stage"] == "mv_accel"
    assert result["params"] == {"SB_DATA_BITS": 8, "SB_ACC_BITS": 20, "SB_LANES": 4,
                                "SB_COLS": 36, "SB_SHIFT": 6, "SB_SAT": 1}
    assert result["simulation"] == {"jobId": None, "status": "none", "stale": False,
                                    "staleReason": None, "paramsMatch": None, "result": None,
                                    "error": None, "interruptedJobId": None}
    assert result["resources"] == [] and result["asic"] is None
    assert result["reference"]["report"] is None
    assert [item["path"] for item in result["reference"]["files"]] == [
        "generated/vectors.svh", "generated/weights.svh", "generated/reference-report.json",
        "model/weights.json"]
    rows = {item["target"]: item for item in result["verified"]}
    assert list(rows) == ["simulation", "synthesis-generic", "synthesis-ice40", "synthesis-xc7",
                          "asic", "fpga", "silicon"]
    assert all(item["status"] == "not_performed" for item in rows.values())
    assert "Vivado, Quartus or nextpnr" in rows["fpga"]["detail"]
    assert "Not applicable" in rows["silicon"]["detail"]


def test_a_fresh_passing_simulation_is_verified_with_its_numbers(at_stage3):
    projects, info, _ = at_stage3
    fabricate(projects, info, "sim-aaa", "simulation",
              artifacts=[sim_record(info, "sim-aaa")])
    result = summary(projects, info, require_lab(projects, info))
    simulation = result["simulation"]
    assert simulation["jobId"] == "sim-aaa" and simulation["status"] == "succeeded"
    assert simulation["stale"] is False and simulation["paramsMatch"] is True
    assert simulation["result"]["vectors"] == 44
    assert simulation["result"]["cycles_per_inference"] == 38
    row = result["verified"][0]
    assert row["status"] == "verified" and "44 vectors, 0 mismatches" in row["detail"]


def test_the_newest_simulation_is_the_one_reported(at_stage3):
    projects, info, _ = at_stage3
    fabricate(projects, info, "sim-old", "simulation", created=1,
              artifacts=[sim_record(info, "sim-old", vectors=1)])
    fabricate(projects, info, "sim-new", "simulation", created=2,
              artifacts=[sim_record(info, "sim-new", vectors=2)])
    result = summary(projects, info, require_lab(projects, info))
    assert result["simulation"]["jobId"] == "sim-new"
    assert result["simulation"]["result"]["vectors"] == 2


def test_a_simulation_run_with_other_parameters_is_flagged_even_though_fresh(at_stage3):
    projects, info, _ = at_stage3
    other = {"SB_DATA_BITS": 8, "SB_ACC_BITS": 20, "SB_LANES": 2, "SB_COLS": 36}
    fabricate(projects, info, "sim-aaa", "simulation",
              artifacts=[sim_record(info, "sim-aaa", params=other)])
    result = summary(projects, info, require_lab(projects, info))
    assert result["simulation"]["stale"] is False  # files and settings are the current ones
    assert result["simulation"]["paramsMatch"] is False
    row = result["verified"][0]
    assert row["status"] == "not_performed" and "different parameters" in row["detail"]


def test_params_match_compares_only_what_the_result_recorded():
    assert params_match({"params": {"A": 1, "B": 2}}, {"A": 1, "B": 2, "C": 3}) is True
    assert params_match({"params": {"A": 1, "B": 9}}, {"A": 1, "B": 2}) is False
    assert params_match({"params": {"A": "1"}}, {"A": 1}) is False  # a string is not the int
    assert params_match({"params": {"Z": 1}}, {"A": 1}) is None  # nothing in common
    assert params_match({"params": {}}, {"A": 1}) is None
    assert params_match({"vectors": 1}, {"A": 1}) is None
    assert params_match(None, {"A": 1}) is None
    assert params_match({"params": [1]}, {"A": 1}) is None


def test_changing_a_source_file_makes_earlier_runs_stale(at_stage3):
    projects, info, root = at_stage3
    fabricate(projects, info, "sim-aaa", "simulation", artifacts=[sim_record(info, "sim-aaa")])
    fabricate(projects, info, "synth-bbb", "digital_verification", run_options={
        "target": "ice40", "top": "mv_accel"}, artifacts=[synth_record(info, "synth-bbb", "ice40")])
    put(root / "src/mv_accel.sv", "// edited\nmodule mv_accel; endmodule\n")
    result = summary(projects, reload(projects, info), require_lab(projects, info))
    assert result["simulation"]["stale"] is True
    assert result["simulation"]["staleReason"] == "design files changed since"
    assert result["resources"][0]["stale"] is True
    rows = {item["target"]: item for item in result["verified"]}
    assert rows["simulation"]["status"] == "not_performed"
    assert "stale" in rows["simulation"]["detail"]
    assert rows["synthesis-ice40"]["status"] == "not_performed"


def test_changing_the_generated_headers_makes_earlier_runs_stale(at_stage3):
    projects, info, root = at_stage3
    fabricate(projects, info, "sim-aaa", "simulation", artifacts=[sim_record(info, "sim-aaa")])
    put(root / "generated/vectors.svh", "// regenerated\n")
    result = summary(projects, reload(projects, info), require_lab(projects, info))
    assert result["simulation"]["stale"] and result["simulation"]["staleReason"] == (
        "design files changed since")


def test_applying_other_parameters_makes_earlier_runs_stale_and_mismatched(at_stage3):
    projects, info, _ = at_stage3
    fabricate(projects, info, "sim-aaa", "simulation", artifacts=[sim_record(info, "sim-aaa")])
    changed = apply(projects, info, "mv_accel", {"SB_LANES": 6})
    result = summary(projects, changed, require_lab(projects, changed))
    assert result["params"]["SB_LANES"] == 6
    assert result["simulation"]["stale"] is True
    assert result["simulation"]["staleReason"] == "settings changed since"
    assert result["simulation"]["paramsMatch"] is False


def test_records_from_before_settings_were_tracked_count_as_stale(at_stage3):
    projects, info, _ = at_stage3
    fabricate(projects, info, "sim-aaa", "simulation", digest=False,
              artifacts=[sim_record(info, "sim-aaa")])
    result = summary(projects, info, require_lab(projects, info))
    assert result["simulation"]["staleReason"] == "recorded before settings were tracked"


def test_a_failing_simulation_still_shows_its_numbers(at_stage3):
    projects, info, _ = at_stage3
    fabricate(projects, info, "sim-bad", "simulation", status="failed",
              error="Simulation failed with exit code 1",
              artifacts=[sim_record(info, "sim-bad", mismatches=3)])
    result = summary(projects, info, require_lab(projects, info))
    assert result["simulation"]["status"] == "failed"
    assert result["simulation"]["result"]["mismatches"] == 3
    assert result["simulation"]["error"] == "Simulation failed with exit code 1"
    row = result["verified"][0]
    assert row["status"] == "not_performed" and "failed" in row["detail"]


def test_a_passing_run_with_mismatches_or_an_unusable_result_is_not_verified(at_stage3):
    projects, info, _ = at_stage3
    fabricate(projects, info, "sim-aaa", "simulation",
              artifacts=[sim_record(info, "sim-aaa", mismatches=2)])
    row = summary(projects, info, require_lab(projects, info))["verified"][0]
    assert row["status"] == "not_performed" and "2 mismatches" in row["detail"]
    unusable = {"error": "SB_RESULT line is not valid JSON: x", "line": "SB_RESULT {"}
    broken = run_file(info, "sim-bbb", "sb-result.json", json.dumps(unusable))
    fabricate(projects, info, "sim-bbb", "simulation", created=5, artifacts=[broken])
    result = summary(projects, info, require_lab(projects, info))
    assert result["simulation"]["result"]["error"].startswith("SB_RESULT line is not valid")
    assert result["verified"][0]["status"] == "not_performed"
    assert "unusable" in result["verified"][0]["detail"]


def test_zero_mismatches_out_of_zero_vectors_verifies_nothing(at_stage3):
    projects, info, _ = at_stage3
    fabricate(projects, info, "sim-aaa", "simulation",
              artifacts=[sim_record(info, "sim-aaa", vectors=0, mismatches=0)])
    row = summary(projects, info, require_lab(projects, info))["verified"][0]
    assert row["status"] == "not_performed" and "compared 0 vectors" in row["detail"]
    fabricate(projects, info, "sim-bbb", "simulation", created=5,
              artifacts=[sim_record(info, "sim-bbb", vectors=1, mismatches=0)])
    assert summary(projects, info, require_lab(projects, info))["verified"][0]["status"] == (
        "verified")


def test_a_bench_without_a_result_line_is_verified_as_self_checking(at_stage3):
    projects, info, _ = at_stage3
    fabricate(projects, info, "sim-aaa", "simulation")
    result = summary(projects, info, require_lab(projects, info))
    assert result["simulation"]["result"] is None and result["simulation"]["paramsMatch"] is None
    assert result["verified"][0]["status"] == "verified"
    assert "reports no SB_RESULT numbers" in result["verified"][0]["detail"]


def test_unsafe_or_broken_records_are_ignored(at_stage3):
    projects, info, root = at_stage3
    runs = root / ".wafersmith/runs"
    put(runs / "sim-broken/job.json", "{not json")
    put(runs / "sim-list/job.json", "[1]")
    fabricate(projects, info, "sim-wrong-kind", "rtl_lint")
    fabricate(projects, info, "sim-ok", "simulation", created=1)
    other = json.loads((runs / "sim-ok/job.json").read_text())
    other["id"] = "sim-renamed"  # the record's id must be its directory's name
    put(runs / "sim-impostor/job.json", json.dumps(other))
    fabricate(projects, info, "synth-damaged", "digital_verification", created=2)
    damaged = json.loads((runs / "synth-damaged/job.json").read_text())
    put(runs / "synth-damaged/job.json", json.dumps({**damaged, "runOptions": 5}))
    # an artifact path leading outside the run's own directory is never read
    secret = root / "outside.json"
    put(secret, json.dumps({"vectors": 999}))
    escape = JobArtifact(name="sb-result.json", path="outside.json", mediaType="application/json")
    fabricate(projects, info, "sim-escape", "simulation", created=9, artifacts=[escape])
    result = summary(projects, info, require_lab(projects, info))
    assert result["simulation"]["jobId"] == "sim-escape" and result["simulation"]["result"] is None
    escape2 = JobArtifact(name="sb-result.json",
                          path=".wafersmith/runs/sim-escape/../../../outside.json",
                          mediaType="application/json")
    fabricate(projects, info, "sim-escape", "simulation", created=9, artifacts=[escape2])
    assert summary(projects, info, require_lab(projects, info))["simulation"]["result"] is None


def test_resources_list_each_target_with_provenance_and_freshness(at_stage3):
    projects, info, root = at_stage3
    fabricate(projects, info, "synth-gen-old", "digital_verification", created=1,
              run_options={"target": "generic", "top": "mv_accel"},
              artifacts=[synth_record(info, "synth-gen-old", "generic", cells=500)])
    fabricate(projects, info, "synth-gen-failed", "digital_verification", created=2,
              status="failed", error="ERROR: boom", run_options={"target": "generic"})
    fabricate(projects, info, "synth-ice", "digital_verification", created=3,
              run_options={"target": "ice40", "top": "mv_accel"},
              artifacts=[synth_record(info, "synth-ice", "ice40", cells=300,
                                      by_type={"SB_LUT4": 200, "SB_DFF": 100})])
    fabricate(projects, info, "synth-xc7-failed", "digital_verification", created=4,
              status="failed", error="ERROR: only failures", run_options={"target": "xc7"})
    result = summary(projects, info, require_lab(projects, info))
    resources = result["resources"]
    assert [item["target"] for item in resources] == ["generic", "ice40", "xc7"]
    generic, ice40, xc7 = resources
    # the earlier success is reported, not the newer failure
    assert generic["jobId"] == "synth-gen-old" and generic["cells"] == 500
    assert generic["stale"] is False and generic["areaUm2"] is None
    assert generic["provenance"]["tool"] == "Yosys"
    assert ice40["byType"] == {"SB_LUT4": 200, "SB_DFF": 100} and ice40["cells"] == 300
    assert xc7["jobId"] == "synth-xc7-failed" and xc7["cells"] is None and xc7["byType"] == {}
    assert xc7["status"] == "failed" and xc7["error"] == "ERROR: only failures"
    rows = {item["target"]: item for item in result["verified"]}
    assert rows["synthesis-generic"]["status"] == "estimate"
    assert "no placement" in rows["synthesis-generic"]["detail"]
    assert rows["synthesis-ice40"]["status"] == "estimate"
    assert rows["synthesis-xc7"]["status"] == "not_performed"


def asic_run(projects, info, root, job_id="asic-aaa", **kwargs):
    run = (root / ".wafersmith/runs" / job_id / "design/runs" / job_id
           / "06-yosys-synthesis/reports")
    run.mkdir(parents=True)
    shutil.copyfile(FIXTURES / "librelane-counter-stat.json", run / "stat.json")
    record = fabricate(
        projects, info, job_id, "asic_flow",
        metrics={"wns": 5.44, "tns": 0.0, "areaUm2": 6761.48, "cellCount": 1803}, **kwargs)
    saved = json.loads((root / ".wafersmith/runs" / job_id / "job.json").read_text())
    saved["toolVersions"] = {"librelane": "LibreLane v3.0.14"}
    put(root / ".wafersmith/runs" / job_id / "job.json", json.dumps(saved))
    return record


ROUTE_DRC = {"id": "route_drc", "label": "Routing DRC", "status": "passed", "required": True,
             "detail": "0 findings."}


def test_an_accepted_asic_run_is_verified_and_its_synthesis_area_is_listed(at_stage3):
    projects, info, root = at_stage3
    asic_run(projects, info, root, evidence={"accepted": True, "policy": "p",
                                             "checks": [ROUTE_DRC]})
    result = summary(projects, info, require_lab(projects, info))
    # No metrics.json and no setup check were recorded for this run: the numbers that need them are
    # absent (None), not guessed.
    assert result["asic"] == {
        "jobId": "asic-aaa", "status": "succeeded", "accepted": True, "checks": 1,
        "areaUm2": 6761.48,
        "coreAreaUm2": None, "standardCellAreaUm2": None, "wns": 5.44, "cellCount": 1803,
        "setup": {"status": None, "judgedSlackNs": None, "judgedCorners": None,
                  "worstSlackNs": 5.44, "worstCorner": None, "corners": None,
                  "unjudgedBelowZero": 0},
        "stale": False, "staleReason": None, "error": None, "interruptedJobId": None}
    synthesis = result["resources"][-1]
    assert synthesis["target"] == "sky130A" and synthesis["jobId"] == "asic-aaa"
    assert synthesis["cells"] == 26 and synthesis["areaUm2"] == pytest.approx(380.3648)
    assert synthesis["provenance"]["libreLaneVersion"] == "LibreLane v3.0.14"
    assert synthesis["provenance"]["runId"] == "asic-aaa"
    row = {item["target"]: item for item in result["verified"]}["asic"]
    assert row["status"] == "verified" and "not a tapeout or signoff certification" in row["detail"]


def test_an_accepted_build_with_no_check_behind_it_is_not_verified(at_stage3):
    """Honesty: 'accepted' is the verdict of the checks. A record that carries the verdict and none
    of the results it was made from is a claim, and the table does not turn green on it."""
    projects, info, root = at_stage3
    asic_run(projects, info, root, evidence={"accepted": True, "policy": "p", "checks": []})
    result = summary(projects, info, require_lab(projects, info))
    assert result["asic"]["accepted"] is True and result["asic"]["checks"] == 0
    row = rows_of(result)["asic"]
    assert row["status"] == "not_performed" and "no check result is recorded" in row["detail"]


def test_a_run_that_makes_no_chip_is_not_the_build_of_the_lab(at_stage3):
    """"Check the timing" is a build that ends after the gates. Alone it was shown as an accepted
    build, and after an accepted one it took the place of it. The same goes for one block and for a
    trial of an experiment."""
    projects, info, root = at_stage3
    lab = require_lab(projects, info)
    check = {"run_options": {"toStep": "OpenROAD.STAPrePNR"}}
    asic_run(projects, info, root, "asic-check", created=2, **check)
    result = summary(projects, info, lab)
    assert result["asic"] is None and result["resources"] == []
    assert rows_of(result)["asic"]["detail"] == ("No LibreLane run has been recorded for this "
                                                 "project.")
    asic_run(projects, info, root, evidence={"accepted": True, "policy": "p",
                                             "checks": [ROUTE_DRC]})
    for status in ("succeeded", "failed", "running"):
        for index in range(30):   # more of them than records that are looked at
            fabricate(projects, info, f"asic-check{index}", "asic_flow", created=3 + index,
                      status=status, **check)
        fabricate(projects, info, "asic-block", "asic_flow", created=40, status=status,
                  run_options={"block": "qmac"})
        result = summary(projects, info, lab)
        assert (result["asic"]["jobId"], result["asic"]["accepted"]) == ("asic-aaa", True), status
        assert rows_of(result)["asic"]["status"] == "verified"


def test_a_stale_or_unaccepted_asic_run_is_not_verified(at_stage3):
    projects, info, root = at_stage3
    asic_run(projects, info, root, status="failed", error="Build not accepted: setup",
             evidence={"accepted": False, "policy": "p", "checks": []})
    result = summary(projects, info, require_lab(projects, info))
    assert result["asic"]["accepted"] is False and result["asic"]["status"] == "failed"
    row = {item["target"]: item for item in result["verified"]}["asic"]
    assert row["status"] == "estimate" and "380.3648" in row["detail"]
    put(root / "src/qmac.sv", "// edited\nmodule qmac; endmodule\n")
    result = summary(projects, reload(projects, info), require_lab(projects, info))
    row = {item["target"]: item for item in result["verified"]}["asic"]
    assert row["status"] == "not_performed" and "stale" in row["detail"]


def test_a_running_asic_run_is_neither_verified_nor_an_estimate(at_stage3):
    projects, info, root = at_stage3
    fabricate(projects, info, "asic-run", "asic_flow", status="running")
    result = summary(projects, info, require_lab(projects, info))
    assert result["asic"]["accepted"] is None and result["asic"]["status"] == "running"
    row = {item["target"]: item for item in result["verified"]}["asic"]
    assert row["status"] == "not_performed" and "in progress" in row["detail"]


def rows_of(result) -> dict:
    return {item["target"]: item for item in result["verified"]}


def test_a_run_a_stopped_daemon_left_running_is_interrupted_and_hides_nothing(at_stage3):
    """R4: job.json is only rewritten by its owner, so a daemon that was killed during a build left
    'running' for ever. The summary said 'A LibreLane run is still in progress' until a newer
    record was written, the older passing simulation was never considered, and the panel kept
    polling a run that no longer existed."""
    projects, info, _ = at_stage3
    fabricate(projects, info, "sim-old", "simulation", created=1,
              artifacts=[sim_record(info, "sim-old")])
    fabricate(projects, info, "sim-killed", "simulation", created=2, status="running")
    fabricate(projects, info, "asic-killed", "asic_flow", created=3, status="running")
    lab = require_lab(projects, info)

    after_a_restart = summary(projects, info, lab, live_ids=set())
    simulation = after_a_restart["simulation"]
    assert simulation["jobId"] == "sim-old" and simulation["status"] == "succeeded"
    assert simulation["interruptedJobId"] == "sim-killed"
    row = rows_of(after_a_restart)["simulation"]
    assert row["status"] == "verified" and "sim-killed" in row["detail"]
    assert "interrupted" in row["detail"] and "proves nothing" in row["detail"]
    asic = after_a_restart["asic"]
    assert asic["jobId"] == "asic-killed" and asic["status"] == "interrupted"
    row = rows_of(after_a_restart)["asic"]
    assert row["status"] == "not_performed" and "interrupted" in row["detail"]
    assert "in progress" not in row["detail"] and "outcome is unknown" in row["detail"]

    going = summary(projects, info, lab, live_ids={"sim-killed", "asic-killed"})
    assert going["simulation"]["jobId"] == "sim-killed"
    assert going["simulation"]["status"] == "running"
    assert going["simulation"]["interruptedJobId"] is None
    assert "in progress" in rows_of(going)["simulation"]["detail"]
    assert going["asic"]["status"] == "running"
    assert "in progress" in rows_of(going)["asic"]["detail"]

    unknown = summary(projects, info, lab)  # the caller cannot tell: records are taken as saved
    assert unknown["simulation"]["status"] == "running" and unknown["asic"]["status"] == "running"


def test_only_an_interrupted_simulation_is_reported_as_interrupted(at_stage3):
    projects, info, _ = at_stage3
    fabricate(projects, info, "sim-killed", "simulation", created=2, status="queued")
    result = summary(projects, info, require_lab(projects, info), live_ids=set())
    assert result["simulation"]["status"] == "interrupted"
    assert result["simulation"]["interruptedJobId"] is None  # nothing older to fall back on
    row = rows_of(result)["simulation"]
    assert row["status"] == "not_performed" and "outcome is unknown" in row["detail"]


def test_an_interrupted_estimate_is_not_shown_as_running(at_stage3):
    projects, info, _ = at_stage3
    fabricate(projects, info, "synth-killed", "digital_verification", status="running",
              run_options={"target": "ice40"})
    resources = summary(projects, info, require_lab(projects, info), live_ids=set())["resources"]
    assert [item["status"] for item in resources] == ["interrupted"]
    going = summary(projects, info, require_lab(projects, info), live_ids={"synth-killed"})
    assert going["resources"][0]["status"] == "running"


def accepted_run_with_slow_corners(projects, info, root, *, resolved=True, checks=True,
                                   core_area=115736.0, cell_area=74733.0):
    """The accelerator's real acceptance run (docs/evidence/inference-lab-accelerator.json):
    accepted because setup is judged at the typical corners (+9.30 ns), while the three slow
    corners the policy does not judge are at -4.79 ns."""
    final = {"design__instance__area": 115736.0, "design__core__area": core_area,
             "design__instance__area__stdcell": cell_area,
             "timing__setup__ws__corner:nom_tt_025C_1v80": 9.30,
             "timing__setup__ws__corner:nom_ss_100C_1v60": -4.79,
             "timing__setup__ws__corner:min_ss_100C_1v60": -4.12,
             "timing__setup__ws__corner:max_ss_100C_1v60": -4.55}
    final = {key: value for key, value in final.items() if value is not None}
    artifacts = [run_file(info, "asic-aaa", "metrics.json", json.dumps(final))]
    if resolved:
        artifacts.append(run_file(info, "asic-aaa", "resolved.json",
                                  json.dumps({"SETUP_VIOLATION_CORNERS": ["*tt*"]})))
    listed = [ROUTE_DRC]
    if checks:
        listed.append({
            "id": "setup", "label": "Setup timing", "status": "review", "required": True,
            "value": 9.30, "detail": "Met at checked corners ['*tt*'] (worst 9.300 ns); 3 "
                                     "unchecked corner(s) violate, worst -4.790 ns at "
                                     "nom_ss_100C_1v60."})
    evidence = {"accepted": True, "policy": "p", "checks": listed}
    return asic_run(projects, info, root, evidence=evidence, artifacts=artifacts)


def test_an_accepted_build_never_shows_a_negative_slack_without_the_reason(at_stage3):
    """Coordinator finding 1: the row printed 'worst setup slack -4.79 ns' beside 'accepted', but
    that slack is at corners the policy does not judge; at the judged ones it is +9.30 ns."""
    projects, info, root = at_stage3
    accepted_run_with_slow_corners(projects, info, root)
    result = summary(projects, info, require_lab(projects, info))
    setup = result["asic"]["setup"]
    assert setup["judgedSlackNs"] == 9.3 and setup["judgedCorners"] == ["*tt*"]
    assert setup["worstSlackNs"] == -4.79 and setup["worstCorner"] == "nom_ss_100C_1v60"
    assert setup["corners"] == 4 and setup["unjudgedBelowZero"] == 3
    assert result["asic"]["wns"] == 5.44  # the raw metric the flow reported is kept as it was
    row = rows_of(result)["asic"]
    assert row["status"] == "verified"
    assert "Setup slack is +9.30 ns at the corners the build policy judges (*tt*)" in row["detail"]
    assert "3 other corners the policy does not judge are below zero" in row["detail"]
    assert "worst -4.79 ns at nom_ss_100C_1v60" in row["detail"]
    assert "timing is not closed there" in row["detail"]
    assert "not a tapeout or signoff certification" in row["detail"]


def test_the_area_of_a_build_is_named_for_what_it_is(at_stage3):
    """Coordinator finding 1, second half: design__instance__area is the filled core, never 'cell
    area'; the standard cells (74,733 um2) are shown beside it when they are recorded."""
    projects, info, root = at_stage3
    accepted_run_with_slow_corners(projects, info, root)
    result = summary(projects, info, require_lab(projects, info))
    asic = result["asic"]
    assert asic["coreAreaUm2"] == 115736.0 and asic["standardCellAreaUm2"] == 74733.0
    assert asic["areaUm2"] == 6761.48  # the record's own number, unchanged
    detail = rows_of(result)["asic"]["detail"]
    assert "instance area 6,761 um^2" in detail  # the fixture's record, named as the instance area
    assert "standard cells 74,733 um^2" in detail
    assert "cell area" not in detail.replace("standard cells", "")
    # with the real numbers of the run: the instance area equals the core area, and says so
    assert lab_module.describe_area(
        {"areaUm2": 115736.0, "coreAreaUm2": 115736.0, "standardCellAreaUm2": 74733.0}) == (
        "Area: instance area 115,736 um^2 (every placed instance, fill cells included; it equals "
        "the core area); standard cells 74,733 um^2.")
    assert lab_module.describe_area({"areaUm2": 100.0, "coreAreaUm2": 300.0}) == (
        "Area: instance area 100 um^2 (every placed instance, fill cells included); the "
        "standard-cell area was not recorded.")
    assert lab_module.describe_area({}) == ""


def test_the_slack_is_only_described_as_far_as_the_run_recorded_it(at_stage3):
    projects, info, root = at_stage3
    accepted_run_with_slow_corners(projects, info, root, resolved=False, checks=False)
    setup = summary(projects, info, require_lab(projects, info))["asic"]["setup"]
    assert setup["judgedSlackNs"] is None and setup["judgedCorners"] is None
    detail = rows_of(summary(projects, info, require_lab(projects, info)))["asic"]["detail"]
    assert "which corners the build policy judges was not recorded" in detail
    assert "-4.79 ns at nom_ss_100C_1v60" in detail
    assert "Setup slack is +" not in detail  # nothing is called "the" slack when it was not judged


@pytest.mark.parametrize("setup,words", [
    ({"judgedSlackNs": 9.3, "judgedCorners": ["*tt*"], "worstSlackNs": -4.79,
      "worstCorner": "nom_ss", "unjudgedBelowZero": 1},
     ["+9.30 ns at the corners the build policy judges (*tt*)",
      "1 other corner the policy does not judge is below zero (worst -4.79 ns at nom_ss)"]),
    ({"judgedSlackNs": 0.0, "judgedCorners": None, "worstSlackNs": 0.0, "worstCorner": "c",
      "unjudgedBelowZero": 0},
     ["+0.00 ns at the corners the build policy judges; the worst of every corner timed is "
      "+0.00 ns at c"]),
    ({"judgedSlackNs": -1.5, "judgedCorners": ["*"], "worstSlackNs": -1.5, "worstCorner": "c",
      "unjudgedBelowZero": 0},
     ["-1.50 ns at a corner the build policy judges (*)"]),
    ({"judgedSlackNs": None, "worstSlackNs": 3.2, "worstCorner": None, "unjudgedBelowZero": 0},
     ["worst setup slack of every corner timed is +3.20 ns; which corners the build policy judges "
      "was not recorded"]),
])
def test_every_way_the_setup_slack_can_be_described(setup, words):
    text = lab_module.describe_setup(setup)
    for fragment in words:
        assert fragment in text, text
    assert lab_module.describe_setup(None) == "" and lab_module.describe_setup({}) == ""


def mismatch_record(info, job_id, first):
    return sim_record(info, job_id, mismatches=3, first_mismatch=first)


def test_a_failed_simulation_names_the_first_mismatch_in_the_row(at_stage3):
    """Coordinator finding 2: the row said only 'Simulation failed with exit code 134'."""
    projects, info, _ = at_stage3
    first = {"vector": 7, "field": "acc[0]", "expected": 123, "actual": 124}
    fabricate(projects, info, "sim-bad", "simulation", status="failed",
              error="Simulation failed with exit code 134.",
              artifacts=[mismatch_record(info, "sim-bad", first)])
    row = rows_of(summary(projects, info, require_lab(projects, info)))["simulation"]
    assert row["status"] == "not_performed"
    assert row["detail"] == ("The latest simulation failed: Simulation failed with exit code 134. "
                             "3 mismatches against the reference. First mismatch at vector 7: "
                             "acc[0], reference 123, RTL 124.")


def test_a_passing_run_with_mismatches_also_names_the_first_one(at_stage3):
    projects, info, _ = at_stage3
    final = {"vector": -1, "field": "ops", "expected": 44, "actual": 43}
    fabricate(projects, info, "sim-aaa", "simulation",
              artifacts=[mismatch_record(info, "sim-aaa", final)])
    row = rows_of(summary(projects, info, require_lab(projects, info)))["simulation"]
    assert row["status"] == "not_performed"
    assert "3 mismatches against the reference" in row["detail"]
    assert "First mismatch in the final counters: ops, reference 44, RTL 43." in row["detail"]


def test_a_failed_simulation_without_a_mismatch_says_just_what_happened(at_stage3):
    projects, info, _ = at_stage3
    fabricate(projects, info, "sim-bad", "simulation", status="failed", error="Verilator died")
    row = rows_of(summary(projects, info, require_lab(projects, info)))["simulation"]
    assert row["detail"] == "The latest simulation failed: Verilator died."
    fabricate(projects, info, "sim-stop", "simulation", status="cancelled", created=5)
    row = rows_of(summary(projects, info, require_lab(projects, info)))["simulation"]
    assert row["detail"] == "The latest simulation was cancelled."


@pytest.mark.parametrize("hostile,expected", [
    ({"vector": 3, "field": "\x1b[31mred\x1b[0m\nline two", "expected": "a" * 500, "actual": [1]},
     "First mismatch at vector 3: [31mred[0mline two, reference " + "a" * 60 + ", RTL ?."),
    ({"vector": True, "field": {"x": 1}, "expected": None, "actual": None}, "First mismatch."),
    ({"index": 9, "detail": "lane 2", "expected": 5, "got": 6},
     "First mismatch at vector 9: lane 2, reference 5, RTL 6."),
    ("not an object", ""), (None, ""),
])
def test_the_first_mismatch_sentence_shows_only_what_a_bench_can_safely_say(hostile, expected):
    """The values are the testbench's own output (project code): shortened, stripped of control
    characters and never taken for more than a number or a short text."""
    assert lab_module.first_mismatch_text({"first_mismatch": hostile}) == expected
    assert lab_module.first_mismatch_text(None) == "" and lab_module.first_mismatch_text({}) == ""


def test_the_reference_report_and_its_parameters_are_shown(at_stage3):
    projects, info, root = at_stage3
    report = {"accuracy": {"float": 0.96, "rtl": 0.92}, "images": 24,
              "params": {"SB_DATA_BITS": 8, "SB_LANES": 4}}
    put(root / "generated/reference-report.json", json.dumps(report))
    result = summary(projects, info, require_lab(projects, info))
    assert result["reference"]["report"] == report
    assert result["reference"]["reportPath"] == "generated/reference-report.json"
    assert result["reference"]["paramsMatch"] is True
    files = {item["path"]: item for item in result["reference"]["files"]}
    assert files["generated/reference-report.json"]["exists"] is True
    put(root / "generated/reference-report.json", json.dumps({**report, "params": {"SB_LANES": 2}}))
    assert summary(projects, info, require_lab(projects, info))["reference"]["paramsMatch"] is False
    put(root / "generated/reference-report.json", "{broken")
    again = summary(projects, info, require_lab(projects, info))["reference"]
    assert again["report"] is None and again["paramsMatch"] is None


# ------------------------------------------------------------------ the HTTP routes


class ApiRuntime(Runtime):
    """A fake runtime for the router's own job managers: a script or Yosys, as told."""

    def __init__(self):
        self.python = "Python 3.12.3"
        self.yosys = "Yosys 0.62 (test)"
        self.commands = []
        self.gate = None  # an Event a running script waits for
        self.busy = False
        # what asking the runtime for a tool's version takes (through wsl.exe: 0.2 to 0.4 s)
        self.probe_delay = 0.0

    def status(self) -> RuntimeStatus:
        return RuntimeStatus(type="linux", status="available", detail="Test runtime")

    async def tool_version(self, executable):
        if self.probe_delay:
            await asyncio.sleep(self.probe_delay)
        return {"python3": self.python, "yosys": self.yosys}.get(executable)

    async def run(self, command, cwd, on_output, cancel):
        self.commands.append(list(command))
        if command[0] == "yosys":
            script = (cwd / command[4]).read_text(encoding="utf-8")
            target = script.split('tee -q -o "')[1].split('"')[0]
            put(cwd / target, (FIXTURES / "counter-ice40-stat.json").read_text(encoding="utf-8"))
            await on_output("Yosys ran")
            return ProcessResult(0)
        await on_output("script ran")
        if self.gate is not None:
            await self.gate.wait()
        put(cwd / "generated/vectors.svh", "// regenerated\n")
        return ProcessResult(0)


@pytest.fixture
async def api(lab_project):
    projects, info, root = lab_project
    record_trust(info.root, "asked")
    runtime = ApiRuntime()
    registry: dict = {}
    router = build_router(runtime, projects, EventHub(), job_registry=registry,
                          project_busy=lambda _root: runtime.busy)
    app = FastAPI()
    app.include_router(router)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        yield SimpleNamespace(client=client, router=router, registry=registry, runtime=runtime,
                              projects=projects, info=info, root=root,
                              path=info.descriptorPath)


async def get_lab(api) -> dict:
    response = await api.client.get("/api/v1/inference/lab", params={"descriptorPath": api.path})
    assert response.status_code == 200, response.text
    return response.json()


async def get_summary(api) -> dict:
    response = await api.client.get("/api/v1/inference/summary",
                                    params={"descriptorPath": api.path})
    assert response.status_code == 200, response.text
    return response.json()


async def test_the_router_registers_its_job_managers_for_the_app(api):
    assert api.registry == {"script": api.router.script_jobs, "synth": api.router.synth_jobs}
    assert api.router.job_managers == (api.router.script_jobs, api.router.synth_jobs)
    scripts, synthesis = api.router.script_jobs, api.router.synth_jobs
    assert scripts.job_prefix == "script" and synthesis.job_prefix == "synth"
    assert scripts.job_kind == synthesis.job_kind == "digital_verification"
    routes = {(method, route.path) for route in api.router.routes for method in route.methods}
    assert routes == {
        ("GET", "/api/v1/inference/lab"), ("POST", "/api/v1/inference/apply"),
        ("POST", "/api/v1/inference/check"), ("GET", "/api/v1/inference/summary"),
        ("POST", "/api/v1/scripts/run"), ("POST", "/api/v1/engineering/synth-stats")}


async def test_lab_route_returns_descriptor_values_and_generated_files(api):
    response = await api.client.get("/api/v1/inference/lab", params={"descriptorPath": api.path})
    assert response.status_code == 200
    body = response.json()
    assert body["present"] is True and body["errors"] == [] and body["warnings"] == []
    assert body["labPath"] == "ai/inference-lab.json" and body["descriptor"] == LAB
    assert body["sha256"] == sha(api.root / LAB_PATH)
    assert body["stage"] == "mac" and body["values"] == [] and body["ruleViolations"] == []
    # the vectors script applies to stage 3 only, so stage 1 lists the unrestricted outputs
    assert [item["path"] for item in body["generated"]] == [
        "model/weights.json", "generated/reference-report.json"]
    await api.client.post("/api/v1/inference/apply", json={
        "descriptorPath": api.path, "stage": "mv_accel", "values": {"SB_LANES": 2}})
    body = await get_lab(api)
    assert body["stage"] == "mv_accel"
    values = {item["id"]: item for item in body["values"]}
    assert values["SB_LANES"]["value"] == 2 and values["SB_LANES"]["source"] == "project"
    assert [item["path"] for item in body["generated"]] == [
        "generated/vectors.svh", "generated/weights.svh", "generated/reference-report.json",
        "model/weights.json"]
    assert body["generated"][0]["exists"] is True and len(body["generated"][0]["sha256"]) == 64


async def test_lab_route_lists_rule_violations_of_hand_edited_defines(api):
    await api.client.post("/api/v1/inference/apply", json={
        "descriptorPath": api.path, "stage": "mv_accel", "values": {}})
    descriptor = json.loads((api.root / "lab.sbproj").read_text())
    descriptor["design"]["defines"]["SB_ACC_BITS"] = "12"  # accumulator too small for 8-bit data
    put(api.root / "lab.sbproj", json.dumps(descriptor))
    body = await get_lab(api)
    assert [item["path"] for item in body["ruleViolations"]] == ["rules.product-fits"]


async def test_lab_route_reports_a_missing_or_broken_descriptor(api):
    write_lab(api.root, "{broken")
    body = await get_lab(api)
    assert body["present"] is True and body["descriptor"] is None and body["values"] == []
    assert "not valid JSON" in body["errors"][0]["message"]
    write_lab(api.root, mutated(lambda d: d["parameters"][0].update(default=99)))
    body = await get_lab(api)
    assert body["descriptor"]["parameters"][0]["default"] == 99  # shown so it can be fixed
    assert body["errors"] and body["stage"] is None and body["values"] == []
    (api.root / LAB_PATH).unlink()
    body = await get_lab(api)
    assert body["present"] is False and body["descriptor"] is None and body["errors"] == []
    response = await api.client.get("/api/v1/inference/lab",
                                    params={"descriptorPath": "missing.sbproj"})
    assert response.status_code == 400


async def test_apply_route_updates_the_project_and_returns_it(api):
    response = await api.client.post("/api/v1/inference/apply", json={
        "descriptorPath": api.path, "stage": "mv_accel", "values": {"SB_LANES": 12, "SB_SHIFT": 2}})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["descriptor"]["design"]["top"] == "mv_accel"
    assert body["descriptor"]["design"]["defines"]["SB_LANES"] == "12"
    assert body["root"] == api.info.root and body["descriptorPath"] == api.path
    assert json.loads((api.root / "lab.sbproj").read_text()) == body["descriptor"]


@pytest.mark.parametrize("payload,fragment", [
    ({"stage": "mv_accel", "values": {"SB_DATA_BITS": 99}}, "SB_DATA_BITS: 99 is outside 4..12"),
    ({"stage": "mv_accel", "values": {"SB_LANES": 5}}, "SB_LANES: 5 is not one of"),
    ({"stage": "mv_accel", "values": {"SB_ACC_BITS": 12}},
     "The accumulator must hold a full product"),
    ({"stage": "nope", "values": {}}, "unknown stage 'nope'"),
    ({"stage": "qmac", "values": {"SB_LANES": 2}}, "not a parameter of stage qmac"),
])
async def test_apply_route_rejects_bad_requests_with_every_reason(api, payload, fragment):
    before = (api.root / "lab.sbproj").read_bytes()
    response = await api.client.post("/api/v1/inference/apply",
                                     json={"descriptorPath": api.path, **payload})
    assert response.status_code == 400 and fragment in response.json()["detail"]
    assert (api.root / "lab.sbproj").read_bytes() == before


async def test_apply_route_validation_and_busy_guard(api):
    response = await api.client.post("/api/v1/inference/apply", json={
        "descriptorPath": api.path, "stage": "mv_accel", "values": {}, "surprise": 1})
    assert response.status_code == 422
    response = await api.client.post("/api/v1/inference/apply", json={"descriptorPath": api.path})
    assert response.status_code == 422
    api.runtime.busy = True
    response = await api.client.post("/api/v1/inference/apply", json={
        "descriptorPath": api.path, "stage": "mv_accel", "values": {}})
    assert response.status_code == 409 and "active runs" in response.json()["detail"]
    api.runtime.busy = False
    assert (await api.client.post("/api/v1/inference/apply", json={
        "descriptorPath": api.path, "stage": "mv_accel", "values": {}})).status_code == 200


async def test_apply_route_refuses_a_stale_view_of_the_project(api):
    stale = copy.deepcopy(api.info.descriptor)
    changed = {**stale, "description": "edited by hand"}
    put(api.root / "lab.sbproj", json.dumps(changed))
    response = await api.client.post("/api/v1/inference/apply", json={
        "descriptorPath": api.path, "stage": "mv_accel", "values": {}, "expectedDescriptor": stale})
    assert response.status_code == 400
    assert "Project settings changed on disk" in response.json()["detail"]
    response = await api.client.post("/api/v1/inference/apply", json={
        "descriptorPath": api.path, "stage": "mv_accel", "values": {},
        "expectedDescriptor": changed})
    assert response.status_code == 200


async def test_check_route_validates_without_writing(api):
    before = (api.root / "lab.sbproj").read_bytes()
    ok = await api.client.post("/api/v1/inference/check", json={
        "descriptorPath": api.path, "stage": "mv_accel", "values": {"SB_LANES": 6}})
    assert ok.status_code == 200
    assert ok.json()["ok"] is True and ok.json()["errors"] == []
    assert ok.json()["values"]["SB_LANES"] == 6 and ok.json()["values"]["SB_ACC_BITS"] == 20
    bad = await api.client.post("/api/v1/inference/check", json={
        "descriptorPath": api.path, "stage": "mv_accel",
        "values": {"SB_LANES": 5, "SB_DATA_BITS": 40}})
    assert bad.json()["ok"] is False
    assert {item["path"] for item in bad.json()["errors"]} == {"SB_LANES", "SB_DATA_BITS"}
    assert (api.root / "lab.sbproj").read_bytes() == before
    write_lab(api.root, "{broken")
    response = await api.client.post("/api/v1/inference/check", json={
        "descriptorPath": api.path, "stage": "mv_accel", "values": {}})
    assert response.status_code == 400 and "is not valid" in response.json()["detail"]


async def test_summary_route_reflects_recorded_runs(api):
    info = (await api.client.post("/api/v1/inference/apply", json={
        "descriptorPath": api.path, "stage": "mv_accel", "values": {}})).json()
    project = api.projects.open(api.path)
    assert project.descriptor == info["descriptor"]
    fabricate(api.projects, project, "sim-aaa", "simulation",
              artifacts=[sim_record(project, "sim-aaa")])
    body = await get_summary(api)
    assert set(body) == {"stage", "params", "reference", "simulation", "resources", "asic",
                         "verified"}
    assert body["stage"] == "mv_accel" and body["simulation"]["paramsMatch"] is True
    assert body["simulation"]["result"]["vectors"] == 44
    (api.root / LAB_PATH).unlink()
    response = await api.client.get("/api/v1/inference/summary",
                                    params={"descriptorPath": api.path})
    assert response.status_code == 400 and "no inference lab" in response.json()["detail"]


async def test_the_summary_route_asks_the_daemon_which_jobs_it_owns(lab_project):
    """R4 through the router: a run left 'running' by a daemon that stopped is interrupted."""
    projects, info, root = lab_project
    info = apply(projects, info, "mv_accel", {})
    fabricate(projects, info, "sim-killed", "simulation", created=2, status="running")
    owned: set[str] = set()
    router = build_router(ApiRuntime(), projects, EventHub(), live_ids=lambda: owned)
    app = FastAPI()
    app.include_router(router)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        asked = {"params": {"descriptorPath": info.descriptorPath}}
        body = (await client.get("/api/v1/inference/summary", **asked)).json()
        assert body["simulation"]["status"] == "interrupted"
        assert "outcome is unknown" in {row["target"]: row for row in body["verified"]}[
            "simulation"]["detail"]
        owned.add("sim-killed")  # the daemon is now running it
        body = (await client.get("/api/v1/inference/summary", **asked)).json()
        assert body["simulation"]["status"] == "running"


def test_the_daemon_app_wires_its_live_jobs_into_the_summary(lab_project, monkeypatch):
    from fastapi.testclient import TestClient
    from nanomuckd import app as daemon

    projects, info, root = lab_project
    info = apply(projects, info, "mv_accel", {})
    fabricate(projects, info, "sim-killed", "simulation", created=2, status="running")
    fabricate(projects, info, "asic-killed", "asic_flow", created=3, status="running")
    monkeypatch.setattr(daemon, "live_job_ids", lambda: set())
    client = TestClient(daemon.app, base_url="http://127.0.0.1:8765")
    body = client.get("/api/v1/inference/summary",
                      params={"descriptorPath": info.descriptorPath}).json()
    assert body["simulation"]["status"] == "interrupted" and body["asic"]["status"] == "interrupted"
    monkeypatch.setattr(daemon, "live_job_ids", lambda: {"sim-killed", "asic-killed"})
    body = client.get("/api/v1/inference/summary",
                      params={"descriptorPath": info.descriptorPath}).json()
    assert body["simulation"]["status"] == "running" and body["asic"]["status"] == "running"


async def test_script_route_starts_a_recorded_job_the_app_can_find(api):
    response = await api.client.post("/api/v1/scripts/run", json={
        "descriptorPath": api.path, "script": "ref/gen_vectors.py", "args": ["--check"],
        "timeoutSeconds": 30})
    assert response.status_code == 202, response.text
    created = response.json()
    assert created["id"].startswith("script-") and created["kind"] == "digital_verification"
    job = await asyncio.wait_for(api.router.script_jobs.wait(created["id"]), timeout=30)
    assert job.status == "succeeded", job.error
    assert api.runtime.commands[0] == ["timeout", "-s", "KILL", "30", "python3", "-I", "-B",
                                       "ref/gen_vectors.py", "--check"]
    assert job.runOptions == {"script": "ref/gen_vectors.py", "args": ["--check"],
                              "timeoutSeconds": 30}
    manifest = json.loads(Path(api.info.root, ".wafersmith/runs", job.id,
                               "script-manifest.json").read_text())
    assert [item["path"] for item in manifest["files"]["changed"]] == ["generated/vectors.svh"]
    # the app finds it through digital_jobs once the router registered the manager there
    assert api.registry["script"].get(created["id"]).status == "succeeded"


@pytest.mark.parametrize("payload,fragment", [
    ({"script": "../evil.py"}, "Script must be a project-relative path"),
    ({"script": "/etc/passwd.py"}, "Script must be a project-relative path"),
    ({"script": "ref/gen_vectors.txt"}, "must be a .py file"),
    ({"script": "ref/missing.py"}, "does not exist"),
    ({"script": "ref/gen_vectors.py", "args": ["a b"]}, "is not allowed"),
    ({"script": "ref/gen_vectors.py", "args": ["x"] * 17}, "At most 16"),
])
async def test_script_route_refuses_unsafe_requests_before_any_job_exists(api, payload, fragment):
    response = await api.client.post("/api/v1/scripts/run",
                                     json={"descriptorPath": api.path, **payload})
    assert response.status_code == 400 and fragment in response.json()["detail"]
    assert api.router.script_jobs.list() == [] and api.runtime.commands == []


@pytest.mark.parametrize("payload", [
    {"script": "ref/gen_vectors.py", "timeoutSeconds": 0},
    {"script": "ref/gen_vectors.py", "timeoutSeconds": 301},
    {"script": "ref/gen_vectors.py", "shell": True},
    {},
])
async def test_script_route_validates_the_request_shape(api, payload):
    response = await api.client.post("/api/v1/scripts/run",
                                     json={"descriptorPath": api.path, **payload})
    assert response.status_code == 422


async def test_only_one_script_runs_at_a_time_per_project(api):
    api.runtime.gate = asyncio.Event()
    first = await api.client.post("/api/v1/scripts/run", json={
        "descriptorPath": api.path, "script": "ref/gen_vectors.py"})
    assert first.status_code == 202
    second = await api.client.post("/api/v1/scripts/run", json={
        "descriptorPath": api.path, "script": "ref/train.py"})
    assert second.status_code == 409 and "already running" in second.json()["detail"]
    api.runtime.gate.set()
    await asyncio.wait_for(api.router.script_jobs.wait(first.json()["id"]), timeout=30)
    third = await api.client.post("/api/v1/scripts/run", json={
        "descriptorPath": api.path, "script": "ref/train.py"})
    assert third.status_code == 202
    await asyncio.wait_for(api.router.script_jobs.wait(third.json()["id"]), timeout=30)


async def test_two_script_requests_arriving_together_start_one_script(api):
    """R6: the 'already running' check looked at jobs that exist, and a job exists only after the
    runtime has been asked for python3's version (a few tenths of a second through wsl.exe), so
    two quick requests both passed it and two scripts writing the same generated files ran at
    once."""
    api.runtime.probe_delay = 0.15
    api.runtime.gate = asyncio.Event()
    payloads = [{"descriptorPath": api.path, "script": "ref/gen_vectors.py"},
                {"descriptorPath": api.path, "script": "ref/train.py"}]
    answers = await asyncio.gather(*(api.client.post("/api/v1/scripts/run", json=payload)
                                     for payload in payloads))
    assert sorted(answer.status_code for answer in answers) == [202, 409]
    refused = next(answer for answer in answers if answer.status_code == 409)
    assert "already running" in refused.json()["detail"]
    started = next(answer for answer in answers if answer.status_code == 202)
    assert len(api.router.script_jobs.list()) == 1
    # while the one script runs the project stays reserved; once it ends the next request is served
    assert (await api.client.post("/api/v1/scripts/run", json=payloads[0])).status_code == 409
    api.runtime.gate.set()
    await asyncio.wait_for(api.router.script_jobs.wait(started.json()["id"]), timeout=30)
    api.runtime.probe_delay = 0.0
    assert (await api.client.post("/api/v1/scripts/run", json=payloads[1])).status_code == 202


async def test_a_script_start_that_fails_does_not_keep_the_project_reserved(api):
    api.runtime.probe_delay = 0.05
    api.runtime.python = None
    payload = {"descriptorPath": api.path, "script": "ref/gen_vectors.py"}
    first, second = await asyncio.gather(api.client.post("/api/v1/scripts/run", json=payload),
                                         api.client.post("/api/v1/scripts/run", json=payload))
    assert {first.status_code, second.status_code} <= {409}  # unavailable, or already starting
    assert api.router.script_jobs.list() == []
    api.runtime.python = "Python 3.12.3"
    again = await api.client.post("/api/v1/scripts/run", json=payload)
    assert again.status_code == 202  # not stuck "already running"
    await asyncio.wait_for(api.router.script_jobs.wait(again.json()["id"]), timeout=30)
    assert api.router.script_jobs.list()[0].status == "succeeded"


async def test_script_route_reports_missing_python_as_unavailable(api):
    api.runtime.python = None
    response = await api.client.post("/api/v1/scripts/run", json={
        "descriptorPath": api.path, "script": "ref/gen_vectors.py"})
    assert response.status_code == 409 and "Python 3 was not found" in response.json()["detail"]


async def test_a_running_script_blocks_settings_changes_through_the_job_registry(api):
    api.runtime.gate = asyncio.Event()
    started = await api.client.post("/api/v1/scripts/run", json={
        "descriptorPath": api.path, "script": "ref/gen_vectors.py"})
    response = await api.client.post("/api/v1/inference/apply", json={
        "descriptorPath": api.path, "stage": "mv_accel", "values": {}})
    assert response.status_code == 409  # the router's own managers count, even without project_busy
    api.runtime.gate.set()
    await asyncio.wait_for(api.router.script_jobs.wait(started.json()["id"]), timeout=30)


async def test_synth_route_starts_a_recorded_estimate_job(api):
    for target in ("generic", "ice40", "xc7"):
        response = await api.client.post("/api/v1/engineering/synth-stats", json={
            "descriptorPath": api.path, "target": target})
        assert response.status_code == 202, response.text
        created = response.json()
        assert created["id"].startswith("synth-") and created["kind"] == "digital_verification"
        job = await asyncio.wait_for(api.router.synth_jobs.wait(created["id"]), timeout=30)
        assert job.status == "succeeded", job.error
        assert job.runOptions == {"target": target, "top": "inference_mac"}
    assert api.registry["synth"].get(created["id"]).status == "succeeded"
    status = await api.client.post("/api/v1/engineering/synth-stats",
                                   json={"descriptorPath": api.path, "target": "asic"})
    assert status.status_code == 422
    status = await api.client.post("/api/v1/engineering/synth-stats",
                                   json={"descriptorPath": api.path})
    assert status.status_code == 202  # the default target is generic
    await asyncio.wait_for(api.router.synth_jobs.wait(status.json()["id"]), timeout=30)


async def test_synth_route_needs_a_digital_design_and_yosys(api):
    api.runtime.yosys = None
    response = await api.client.post("/api/v1/engineering/synth-stats", json={
        "descriptorPath": api.path, "target": "generic"})
    assert response.status_code == 409 and "Yosys was not found" in response.json()["detail"]
    put(api.root / "lab.sbproj", json.dumps({"schemaVersion": 1, "name": "No design"}))
    api.runtime.yosys = "Yosys 0.62"
    response = await api.client.post("/api/v1/engineering/synth-stats", json={
        "descriptorPath": api.path, "target": "generic"})
    assert response.status_code == 409 and "no digital design" in response.json()["detail"]


async def test_the_full_story_apply_run_scripts_synthesise_and_summarise(api):
    """The sequence the IDE drives, end to end, with fake tools."""
    await api.client.post("/api/v1/inference/apply", json={
        "descriptorPath": api.path, "stage": "mv_accel", "values": {"SB_LANES": 6}})
    script = await api.client.post("/api/v1/scripts/run", json={
        "descriptorPath": api.path, "script": "ref/gen_vectors.py"})
    await asyncio.wait_for(api.router.script_jobs.wait(script.json()["id"]), timeout=30)
    synth = await api.client.post("/api/v1/engineering/synth-stats", json={
        "descriptorPath": api.path, "target": "ice40"})
    await asyncio.wait_for(api.router.synth_jobs.wait(synth.json()["id"]), timeout=30)
    body = await get_summary(api)
    assert body["stage"] == "mv_accel" and body["params"]["SB_LANES"] == 6
    [entry] = body["resources"]
    assert entry["target"] == "ice40" and entry["jobId"] == synth.json()["id"]
    assert entry["stale"] is False and entry["cells"] == 23
    assert entry["provenance"]["defines"]["SB_LANES"] == "6"
    # the script rewrote generated/vectors.svh, which the design reads: the estimate is now stale
    again = await api.client.post("/api/v1/engineering/synth-stats", json={
        "descriptorPath": api.path, "target": "ice40"})
    await asyncio.wait_for(api.router.synth_jobs.wait(again.json()["id"]), timeout=30)
    body = await get_summary(api)
    assert body["resources"][0]["jobId"] == again.json()["id"]
    assert body["resources"][0]["stale"] is False


# ------------------------------------------------------------------ the shipped example


EXAMPLE = REPO / "examples/inference-mac"


@pytest.mark.skipif(not (EXAMPLE / LAB_PATH).is_file(),
                    reason="the example's lab descriptor is not written yet")
def test_the_shipped_example_descriptor_is_valid_and_every_stage_applies(tmp_path):
    root = tmp_path / "example"
    shutil.copytree(EXAMPLE, root, ignore=shutil.ignore_patterns(".wafersmith"))
    projects = ProjectService()
    info = projects.open(str(root / "inference-mac.sbproj"))
    load = load_lab(projects, info)
    assert load.errors == [], describe(load.errors)
    assert load.warnings == [], describe(load.warnings)
    lab = load.lab
    for stage_id in lab.stages:
        info = apply(projects, info, stage_id, {})
        assert stage_of(lab, info.descriptor) == stage_id
        assert summary(projects, info, lab)["stage"] == stage_id
    for preset in lab.data.get("presets", []):
        # Each apply rewrites the project file, so the next one starts from the project it returned
        # (a stale copy is refused: that is the behaviour under test elsewhere).
        info = apply(projects, info, preset["stage"], preset["values"])
        assert info.descriptor["design"]["top"] == lab.stages[preset["stage"]]["top"]
