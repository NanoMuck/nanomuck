import asyncio
import json
import os
import shutil
from pathlib import Path

import pytest
from nanomuckd.adapters.digital import DigitalAdapter, quote
from nanomuckd.adapters.verilator import SimulationFailed, VerilatorAdapter
from nanomuckd.digital import (
    constraints_draft,
    structural_review,
    timing_inventory,
    timing_paths,
)
from nanomuckd.models import Job
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime import ProcessResult, detect_runtime
from test_counterexample import RULES, WAVE


def ff(clock, data, output, reset=None):
    connections = {"CLK": [clock], "D": [data], "Q": [output]}
    if reset is not None:
        connections["ARST"] = [reset]
    return {
        "type": "$adff" if reset is not None else "$dff",
        "connections": connections,
        "port_directions": {p: "output" if p == "Q" else "input" for p in connections},
    }


def test_structural_crossing_through_logic():
    report = structural_review(
        {
            "cells": {
                "launch": ff(1, 2, 3),
                "logic": {
                    "type": "$not",
                    "connections": {"A": [3], "Y": [4]},
                    "port_directions": {"A": "input", "Y": "output"},
                },
                "receive": ff(5, 4, 6, 7),
            }
        }
    )
    assert report["crossings"][0]["cell"] == "receive"
    assert report["resets"][0]["releaseSynchronization"] == "not_proven"
    assert report["qualified"] is False


def test_single_clock_not_claimed_qualified():
    report = structural_review({"cells": {"a": ff(1, 2, 3), "b": ff(1, 3, 4)}})
    assert report["crossings"] == []
    assert report["status"] == "review_required"


def test_declared_async_input_is_reported_as_crossing():
    report = structural_review(
        {
            "ports": {
                "clk": {"direction": "input", "bits": [1]},
                "external": {"direction": "input", "bits": [2]},
            },
            "cells": {"receiver": ff(1, 2, 3)},
        },
        {"inputDomains": {"external": "async"}},
    )
    assert report["crossings"][0]["sourceClockBits"] == [["async:external"]]


def test_unsupported_cell_recorded():
    assert structural_review({"cells": {"macro": {"type": "custom_macro"}}})[
        "unsupportedCells"
    ] == ["macro"]


def test_single_bit_synchronizer_candidate_not_waived():
    module = {
        "ports": {
            "clk": {"direction": "input", "bits": [1]},
            "external": {"direction": "input", "bits": [2]},
        },
        "cells": {"first": ff(1, 2, 3), "second": ff(1, 3, 4)},
    }
    review = structural_review(module, {"inputDomains": {"external": "async"}})
    assert review["synchronizerCandidates"][0]["secondStage"] == "second"
    assert review["qualified"] is False
    module["cells"]["extra"] = ff(1, 3, 5)
    assert not structural_review(module, {"inputDomains": {"external": "async"}})[
        "synchronizerCandidates"
    ]


def test_reset_synchronizer_candidate_requires_matching_reset():
    module = {"cells": {"first": ff(1, "1", 3, 7), "second": ff(1, 3, 4, 7)}}
    result = structural_review(module)
    assert result["resetSynchronizerCandidates"][0]["releaseBits"] == [4]
    assert result["qualified"] is False
    module["cells"]["second"]["connections"]["ARST"] = [8]
    assert not structural_review(module)["resetSynchronizerCandidates"]


@pytest.mark.skipif(
    os.environ.get("NANOMUCK_NATIVE_TESTS") != "1", reason="Requires native Verilator"
)
@pytest.mark.asyncio
@pytest.mark.parametrize("broken", [False, True])
async def test_native_concurrent_assertion_simulation(tmp_path, broken):
    root = tmp_path / "sva"
    root.mkdir()
    expression = "a ^ b" if broken else "a ^ b ^ cin"
    (root / "test.sv").write_text(
        "`timescale 1ns/1ps\nmodule sva_tb;\n"
        "logic clk=0; logic a=0,b=0,cin=1; wire sum;\n"
        f"assign sum = {expression};\n"
        "always #5 clk = ~clk;\n"
        "assert property (@(posedge clk) sum == (a ^ b ^ cin));\n"
        "initial begin #21; $finish; end\nendmodule\n"
    )
    descriptor = {
        "schemaVersion": 1,
        "name": "SVA native smoke",
        "design": {"top": "sva_tb", "sources": ["test.sv"], "testbenches": []},
        "simulation": {"engine": "verilator", "top": "sva_tb", "trace": False},
    }
    (root / "test.sbproj").write_text(json.dumps(descriptor))
    service = ProjectService()
    project = service.open(str(root / "test.sbproj"))
    job = Job(id="sva-smoke", kind="simulation", projectRoot=project.root, projectName="SVA")

    async def ignore(*args):
        pass

    adapter = VerilatorAdapter(detect_runtime(), service)
    if broken:
        with pytest.raises(SimulationFailed, match="Simulation failed"):
            await adapter.run(job, project, asyncio.Event(), ignore, ignore)
    else:
        await adapter.run(job, project, asyncio.Event(), ignore, ignore)


def test_draft_constraints_no_false_paths():
    module = {"ports": {"clk": {"direction": "input", "bits": [2]}}}
    report, text = constraints_draft(module, {"port": "clk", "periodNs": 20})
    assert "-period 20" in text
    assert "set_false_path" not in text
    assert report["status"] == "draft"


@pytest.mark.parametrize("port", ["unknown", "clk}; exec bad; #"])
def test_clock_name_must_match_safe_input(port):
    _, text = constraints_draft({"ports": {}}, {"port": port, "periodNs": 20})
    assert "create_clock" not in text


def test_timing_path_locations_and_slack():
    report = timing_paths("Startpoint: r/Q\nEndpoint: s/D\n  -0.25 slack (VIOLATED)\n")
    assert report == [{"startpoint": "r/Q", "endpoint": "s/D", "line": 1, "slackNs": -0.25}]
    assert timing_paths("Worst Slack: 10") == []


def test_yosys_path_injection_rejected():
    with pytest.raises(SimulationFailed):
        quote('a"; shell bad')


def test_timing_inventory_marks_changed_sources_stale(tmp_path):
    repo = Path(__file__).resolve().parents[2]
    root = tmp_path / "lab"
    shutil.copytree(
        repo / "examples/digital-verification", root, ignore=shutil.ignore_patterns(".wafersmith")
    )
    service = ProjectService()
    project = service.open(str(root / "digital-verification.sbproj"))
    directory = root / ".wafersmith/runs/asic-test"
    directory.mkdir(parents=True)
    (directory / "job.json").write_text(
        json.dumps(
            {
                "kind": "asic_flow",
                "status": "succeeded",
                "id": "asic-test",
                "projectRoot": project.root,
                "inputFingerprint": service.input_fingerprint(project),
            }
        )
    )
    (directory / "max.rpt").write_text("Startpoint: r/Q\nEndpoint: s/D\n -1.2 slack\n")
    assert timing_inventory(project, service)["reports"][0]["current"]
    (root / "src/adder.sv").write_text("// changed")
    assert not timing_inventory(project, service)["reports"][0]["current"]


def test_verification_inputs_are_fingerprinted(tmp_path):
    repo = Path(__file__).resolve().parents[2]
    root = tmp_path / "lab"
    shutil.copytree(
        repo / "examples/digital-verification", root, ignore=shutil.ignore_patterns(".wafersmith")
    )
    service = ProjectService()
    project = service.open(str(root / "digital-verification.sbproj"))
    before = service.input_fingerprint(project)
    reference = root / "reference/adder.sv"
    reference.write_text(reference.read_text() + "\n// modified\n")
    assert service.input_fingerprint(project) != before
    project.descriptor["digitalVerification"]["formal"]["depth"] = 0
    with pytest.raises(ProjectError):
        service._validate(project.descriptor)


@pytest.mark.skipif(
    os.environ.get("NANOMUCK_NATIVE_TESTS") != "1",
    reason="Requires configured native Yosys runtime",
)
@pytest.mark.asyncio
@pytest.mark.parametrize(
    "mode,mutation",
    [
        ("formal", False),
        ("formal", True),
        ("equivalence", False),
        ("equivalence", True),
        ("formal", "no_assert"),
        ("formal", "unsatisfiable"),
        ("formal", "induction"),
    ],
)
async def test_native_proof_positive_and_negative(tmp_path, mode, mutation):
    repo = Path(__file__).resolve().parents[2]
    root = tmp_path / "lab"
    shutil.copytree(
        repo / "examples/digital-verification", root, ignore=shutil.ignore_patterns(".wafersmith")
    )
    if mutation == "no_assert":
        (root / "formal/adder_assert.sv").write_text("module adder_assert; endmodule\n")
    elif mutation == "unsatisfiable":
        (root / "formal/adder_assert.sv").write_text(
            "module adder_assert(input wire a); always @* begin "
            "assume(a); assume(!a); assert(a); end endmodule\n"
        )
    elif mutation and mutation != "induction":
        source = root / "src/adder.sv"
        source.write_text(source.read_text().replace("a ^ b ^ cin", "a ^ b"))
    service = ProjectService()
    project = service.open(str(root / "digital-verification.sbproj"))
    if mutation == "induction":
        project.descriptor["digitalVerification"]["formal"]["mode"] = "induction"
    job = Job(
        id="native-test",
        kind="digital_verification",
        projectRoot=project.root,
        projectName=project.descriptor["name"],
    )

    async def ignore(*args):
        pass

    adapter = DigitalAdapter(detect_runtime(), service, mode)
    if mutation and mutation != "induction":
        with pytest.raises(SimulationFailed):
            await adapter.run(job, project, asyncio.Event(), ignore, ignore)
        assert job.artifacts
        report = json.loads(
            (root / f".wafersmith/runs/native-test/{mode}-report.json").read_text()
        )
        assert report["passed"] is False
    else:
        artifacts = await adapter.run(job, project, asyncio.Event(), ignore, ignore)
        assert any(a.name == f"{mode}-report.json" for a in artifacts)


def test_explicit_interface_budgets():
    module = {
        "ports": {
            "clk": {"direction": "input", "bits": [1]},
            "data": {"direction": "input", "bits": [2]},
            "result": {"direction": "output", "bits": [3]},
        }
    }
    report, sdc = constraints_draft(
        module,
        {"port": "clk", "periodNs": 10},
        {
            "uncertaintyNs": {"setup": 0.2},
            "ioDelays": {"data": {"minNs": 0.1, "maxNs": 2}, "result": {"minNs": 0, "maxNs": 3}},
        },
    )
    assert "set_input_delay -max 2" in sdc
    assert "set_output_delay -min 0" in sdc
    assert "set_clock_uncertainty -setup 0.2" in sdc
    assert report["status"] == "draft"
    assert not any("No delay budget" in finding for finding in report["findings"])


@pytest.mark.skipif(
    os.environ.get("NANOMUCK_SKY130_TESTS") != "1", reason="Requires installed SKY130 Liberty"
)
@pytest.mark.asyncio
@pytest.mark.parametrize("broken", [False, True])
@pytest.mark.parametrize("sequential", [False, "async", "sync"])
async def test_native_sky130_mapped_equivalence(tmp_path, broken, sequential):
    root = tmp_path / "mapped"
    shutil.copytree(
        Path(__file__).resolve().parents[2] / "examples/digital-verification",
        root,
        ignore=shutil.ignore_patterns(".wafersmith"),
    )
    runtime = detect_runtime()
    liberty = (
        "/opt/siliconbench/pdks/sky130A/libs.ref/sky130_fd_sc_hd/lib/"
        "sky130_fd_sc_hd__tt_025C_1v80.lib"
    )
    if sequential:
        (root / "src/adder.sv").write_text(
            "module adder(input clk, rst_n, enable, output reg [3:0] count);\n"
            + (
                "always @(posedge clk or negedge rst_n)\n"
                if sequential == "async"
                else "always @(posedge clk)\n"
            )
            + "if (!rst_n) count <= 0; else if (enable) count <= count + "
            + ("2" if broken else "1")
            + ";\nendmodule\n"
        )
        (root / "reference/adder.sv").write_text(
            "module adder_reference(input clk, rst_n, enable, output reg [3:0] count);\n"
            + (
                "always @(posedge clk or negedge rst_n)\n"
                if sequential == "async"
                else "always @(posedge clk)\n"
            )
            + "if (!rst_n) count <= 0; else if (enable) count <= count + 1;\nendmodule\n"
        )
    elif broken:
        source = root / "src/adder.sv"
        source.write_text(source.read_text().replace("a ^ b ^ cin", "a ^ b"))
    (root / "mapped.ys").write_text(
        f"read_liberty -ignore_miss_func {quote(liberty)}\nwrite_verilog models.v\ndesign -reset\n"
        "read_verilog -sv src/adder.sv\nsynth -top adder\n"
        + (f"dfflibmap -liberty {quote(liberty)}\n" if sequential else "")
        + f"abc -liberty {quote(liberty)}\nwrite_verilog -noattr candidate.v\n"
    )

    async def ignore(*args):
        pass

    mapping_log = []

    async def capture(line):
        mapping_log.append(line)

    result = await runtime.run(
        ["yosys", "-Q", "-T", "-s", "mapped.ys"], root, capture, asyncio.Event()
    )
    assert result.returncode == 0, "\n".join(mapping_log[-15:])
    assert "sky130_fd_sc_hd__" in (root / "candidate.v").read_text()
    service = ProjectService()
    project = service.open(str(root / "digital-verification.sbproj"))
    project.descriptor["digitalVerification"]["equivalence"].update(
        candidateSources=["candidate.v"], candidateTop="adder", cellModels=["models.v"]
    )
    job = Job(
        id="mapped-check",
        kind="digital_verification",
        projectRoot=project.root,
        projectName="Mapped",
    )
    adapter = DigitalAdapter(runtime, service, "equivalence")
    if broken:
        with pytest.raises(SimulationFailed):
            await adapter.run(job, project, asyncio.Event(), ignore, ignore)
    else:
        await adapter.run(job, project, asyncio.Event(), ignore, ignore)
    report = json.loads(
        (root / ".wafersmith/runs/mapped-check/equivalence-report.json").read_text()
    )
    assert report["passed"] is not broken
    if broken:
        native_log = (root / ".wafersmith/runs/mapped-check/native.log").read_text()
        assert "unproven" in native_log
        assert "No SAT model available" not in native_log


@pytest.mark.parametrize(("mode", "settings", "gone", "section"), [
    ("formal", {"formal": {"sources": ["src/adder.sv", "formal/gone.sv"], "top": "t", "depth": 2}},
     "formal/gone.sv", "settings.digitalVerification"),
    ("constraints", {}, "src/gone.sv", "settings.design"),
])
def test_a_missing_input_is_named_with_the_settings_that_list_it(
        tmp_path, mode, settings, gone, section):
    class Runtime:
        async def run(self, command, root, output, cancel):
            return ProcessResult(0, False)

    projects = ProjectService()
    project = projects.create(str(tmp_path), "Missing", "counter")
    (Path(project.root) / "src/adder.sv").write_text("module adder; endmodule\n")
    project.descriptor["design"]["sources"] = ["src/adder.sv", "src/gone.sv"]
    project.descriptor["digitalVerification"] = settings

    async def quiet(*_words):
        return None

    with pytest.raises(SimulationFailed) as failed:
        asyncio.run(DigitalAdapter(Runtime(), projects, mode).run(
            Job(id="check-1", kind="digital_verification", projectRoot=project.root,
                projectName="Missing"), project, asyncio.Event(), quiet, quiet))
    assert str(failed.value) == (
        f"The file {gone} is on the project's list of files, but it is not in the folder. "
        f"(Missing digital input: {gone})")
    assert failed.value.reason.action == section


class Yosys:
    """Knows ``chformal -lower`` and answers the script with a recorded run."""

    def __init__(self, returncode=0, lines=(), files=None, lower="    -lower"):
        self.returncode, self.lines, self.files = returncode, lines, files or {}
        self.lower, self.script = lower, ""

    async def tool_version(self, name):
        return "Yosys 0.62"

    async def run(self, command, root, output, cancel):
        if command[-1] == "help chformal":
            await output(self.lower)
            return ProcessResult(0, False)
        script = root / command[-1]
        self.script = script.read_text()
        for name, text in self.files.items():
            script.with_name(name).write_text(text)
        for line in self.lines:
            await output(line)
        return ProcessResult(self.returncode, False)


def formal_run(folder, runtime, **formal):
    projects = ProjectService()
    folder.mkdir(exist_ok=True)
    project = projects.create(str(folder), "Dice", "counter")
    (Path(project.root) / "formal").mkdir()
    (Path(project.root) / "formal/dice_formal.sv").write_text("module dice_formal; endmodule\n")
    project.descriptor["digitalVerification"] = {"formal": {
        "sources": ["formal/dice_formal.sv"], "top": "dice_formal", "depth": 8, **formal}}
    job = Job(id="check-1", kind="digital_verification", projectRoot=project.root,
              projectName="Dice")
    log = []

    async def on_log(line):
        log.append(line)

    async def quiet(*_words):
        return None

    try:
        asyncio.run(DigitalAdapter(runtime, projects, "formal").run(
            job, project, asyncio.Event(), quiet, on_log))
    except SimulationFailed as error:
        return Path(project.root), job, error, log
    return Path(project.root), job, None, log


PROVEN = ("SAT solving finished - model found:", "SAT proof finished - no model found: SUCCESS!")


@pytest.mark.parametrize(
    ("multiclock", "conversion"), [(False, "async2sync"), (True, "clk2fflogic")])
def test_the_lowering_stands_after_the_clock_conversion(tmp_path, multiclock, conversion):
    yosys = Yosys(lines=PROVEN)
    assert formal_run(tmp_path, yosys, multiclock=multiclock)[2] is None
    order = [line.split()[0] for line in yosys.script.splitlines()]
    assert order == ["read_verilog", "hierarchy", "prep", conversion, "chformal", "select",
                     "select", "dffunmap", "opt_clean", "tee", "select", "sat", "sat"]
    assert "select -assert-min 1 t:$assert\n" in yosys.script
    old = Yosys(lines=PROVEN, lower="")
    formal_run(tmp_path / "old", old)
    assert "chformal" not in old.script


@pytest.mark.parametrize("mode", ["bounded", "induction"])
def test_no_step_of_a_proof_is_left_out(tmp_path, mode):
    yosys = Yosys(lines=PROVEN)
    formal_run(tmp_path, yosys, mode=mode, depth=1)
    first, proof = [line for line in yosys.script.splitlines() if line.startswith("sat ")]
    # A rule in a clocked block is judged one step after its clock edge.
    assert "-seq 2 " in first
    # With induction, Yosys proves only what comes after the steps of -seq.
    assert ("-seq" in proof, "-tempinduct -maxsteps 1 " in proof) == (
        (True, False) if mode == "bounded" else (False, True))


def test_a_broken_rule_and_a_tool_error_say_different_things(tmp_path):
    broken = Yosys(1, [PROVEN[0], "SAT proof finished - model found: FAIL!",
                       "ERROR: Called with -verify and proof did fail!"],
                   {"rules.txt": RULES, "counterexample.vcd": WAVE})
    root, job, error, log = formal_run(tmp_path / "broken", broken)
    ended = "(Native formal failed or was unproven; see tool log)"
    assert str(error) == ("formal/dice_formal.sv, line 15: The rule rule_leds is broken. Open the "
                          f"counterexample. {ended}")
    assert (error.reason.file, error.reason.line) == ("formal/dice_formal.sv", 15)
    # The first look has the names of the design; the file of the tool stays beside it, unlisted.
    waves = [artifact for artifact in job.artifacts if artifact.name.endswith(".vcd")]
    assert [wave.name for wave in waves] == ["counterexample.vcd"]
    assert "$var wire 7 v16 led $end" in (root / waves[0].path).read_text()
    raw = root / ".wafersmith/runs/check-1/counterexample.raw.vcd"
    assert raw.read_text() == WAVE
    assert any(raw.name in line for line in log)

    stopped = Yosys(1, ["formal/dice_formal.sv:2: ERROR: syntax error, unexpected TOK_ID"])
    root, job, error, _ = formal_run(tmp_path / "stopped", stopped)
    assert str(error) == ("formal/dice_formal.sv, line 2: The tool stopped: syntax error, "
                          f"unexpected TOK_ID. {ended}")
    assert not [artifact for artifact in job.artifacts if artifact.name.endswith(".vcd")]
