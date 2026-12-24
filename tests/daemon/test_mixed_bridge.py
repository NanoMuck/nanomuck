import importlib
import json
from decimal import Decimal
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd.adapters.spice_deck import includes_from
from nanomuckd.freshness import settings_digest, staleness
from nanomuckd.mixed_bridge import (
    BridgeError,
    SignalHandoffRequest,
    bridge_pwm,
    core_voltage,
    export_signal_handoff,
    pwm_edges,
    signal_defaults,
    signal_edges,
    signal_names,
)
from nanomuckd.models import Job, JobArtifact
from nanomuckd.projects import ProjectService

VCD = """$timescale 1ps $end
$scope module pwm4_tb $end
$var wire 1 ! pwm_out $end
$upscope $end
$enddefinitions $end
#0
1!
#10000
0!
#20000
1!
"""


def test_general_scalar_export_is_non_destructive_and_records_hash(tmp_path):
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Signals", "counter")
    trace = Path(project.root) / "trace.vcd"
    trace.write_text(VCD)
    request = SignalHandoffRequest(
        descriptorPath=project.descriptorPath,
        sourceJob="sim-1",
        artifactPath="trace.vcd",
        mappings=[{"signal": "pwm4_tb.pwm_out", "node": "IN", "low": -1, "high": 3.3}],
    )
    result = export_signal_handoff(projects, project, request, trace)
    assert result["feedbackSupported"] is False
    assert result["edges"] == [3]
    assert len(result["vcdSha256"]) == 64
    content = (Path(project.root) / result["includePath"]).read_text()
    assert "VSB_IN IN 0 PWL(" in content and "0 3.3" in content
    assert trace.read_text() == VCD


def test_general_signal_hierarchy_and_bus_rejection():
    nested = VCD.replace(
        "$upscope", "$scope module other $end\n$var wire 1 ? pwm_out $end\n$upscope $end\n$upscope"
    )
    with pytest.raises(BridgeError, match="Ambiguous"):
        signal_edges(nested, "pwm_out")
    assert len(signal_edges(nested, "pwm4_tb.pwm_out")) == 3
    with pytest.raises(BridgeError, match=r"has 8 wires.*pwm_out\[0\]"):
        signal_edges(VCD.replace("wire 1", "wire 8"), "pwm4_tb.pwm_out")


def test_signal_tokens_comments_and_unknowns():
    compressed = VCD.replace("#10000\n0!", "#10000 0!")
    commented = compressed.replace("#20000", "$comment\n#999999\n$end\n#20000")
    assert signal_edges(commented, "pwm_out") == signal_edges(VCD, "pwm_out")
    for trace in [VCD + "#30000\nx!", VCD + "#30000\nb1 !", VCD + "\n$dumpoff $end"]:
        with pytest.raises(BridgeError):
            signal_edges(trace, "pwm_out")


def test_general_handoff_transition_rejection_and_duration(tmp_path):
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Edge timing", "counter")
    trace = Path(project.root) / "trace.vcd"
    trace.write_text(VCD)
    request = SignalHandoffRequest(
        descriptorPath=project.descriptorPath,
        sourceJob="sim-1",
        artifactPath="trace.vcd",
        mappings=[{"signal": "pwm_out", "node": "IN", "transitionSeconds": 1e-9}],
    )
    result = export_signal_handoff(projects, project, request, trace)
    assert Decimal(result["digitalDurationSeconds"]) == Decimal("2e-8")
    content = (Path(project.root) / result["includePath"]).read_text()
    points = [
        line[2:].split() for line in content.splitlines() if line.startswith("+ ") and line != "+ )"
    ]
    assert (Decimal("1e-8"), Decimal("1.8")) in [(Decimal(t), Decimal(v)) for t, v in points]
    assert (Decimal("1.1e-8"), Decimal("0")) in [(Decimal(t), Decimal(v)) for t, v in points]
    request.mappings[0].transitionSeconds = 1e-7
    with pytest.raises(BridgeError, match="shorter"):
        export_signal_handoff(projects, project, request, trace)


def test_general_handoff_api_rejects_stale_and_unrecorded_evidence(tmp_path, monkeypatch):
    app_module = importlib.import_module("nanomuckd.app")
    project = app_module.projects.create(str(tmp_path), "General handoff", "counter")
    (Path(project.root) / "trace.vcd").write_text(VCD)
    job = Job(
        id="sim-example",
        projectRoot=project.root,
        projectName="General handoff",
        kind="simulation",
        status="succeeded",
        inputFingerprint=app_module.projects.input_fingerprint(project),
        settingsDigest=settings_digest(project.descriptor, "simulation"),
        artifacts=[
            JobArtifact(name="trace.vcd", path="trace.vcd", mediaType="application/vnd.vcd")
        ],
    )
    monkeypatch.setattr(app_module.jobs, "list", lambda: [job])
    monkeypatch.setattr(app_module, "project_jobs_active", lambda root: False)
    client = TestClient(
        app_module.app,
        base_url="http://127.0.0.1:8765",
        headers={"Origin": "http://127.0.0.1:8765"},
    )
    body = {
        "descriptorPath": project.descriptorPath,
        "sourceJob": job.id,
        "artifactPath": "trace.vcd",
        "mappings": [{"signal": "pwm_out", "node": "IN"}],
    }
    assert client.post("/api/v1/mixed/signal-handoff", json=body).status_code == 200
    body["artifactPath"] = "elsewhere.vcd"
    assert client.post("/api/v1/mixed/signal-handoff", json=body).status_code == 400
    body["artifactPath"] = "trace.vcd"
    # The line goes into the circuit; another signal of the same run can follow.
    asked = {"descriptorPath": project.descriptorPath}
    found = client.get("/api/v1/mixed/defaults", params=asked).json()
    assert (found["highVolts"], found["run"]["job"]) == (1.8, job.id)
    assert found["signals"] == [{"name": "pwm4_tb.pwm_out", "width": 1}]
    old = app_module.projects.input_fingerprint(project)
    job.inputFingerprint = old | {project.descriptor["design"]["sources"][0]: "another file"}
    answer = client.post("/api/v1/mixed/signal-handoff", json=body)
    assert answer.status_code == 400 and "design files changed since" in answer.json()["detail"]
    job.inputFingerprint = {}
    assert client.post("/api/v1/mixed/signal-handoff", json=body).status_code == 400
    assert (
        client.post(
            "/api/v1/mixed/signal-handoff",
            json=body,
            headers={"Origin": "https://untrusted.example"},
        ).status_code
        == 403
    )


@pytest.mark.parametrize(
    "mapping", [{"node": "IN\n.control"}, {"high": float("inf")}, {"transitionSeconds": 0}]
)
def test_signal_mapping_rejects_injection_and_invalid_numbers(mapping):
    from nanomuckd.mixed_bridge import SignalMapping
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        SignalMapping(**{"signal": "pwm_out", "node": "IN", **mapping})


def test_mixed_template_and_pwm_handoff(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Mixed Lab", "pwm-analog-chip")
    assert project.descriptor.keys() >= {"design", "simulation", "asic", "analog", "layout"}
    vcd = Path(project.root) / "pwm4.vcd"
    vcd.write_text(VCD, encoding="utf-8")
    assert bridge_pwm(projects, project.root, "analog/pwm_rc_ota.cir", vcd) == 3
    deck = (Path(project.root) / "analog" / "pwm_rc_ota.cir").read_text()
    assert "VPWM PWM 0 PWL(" in deck
    assert "PULSE(0 1.8" not in deck
    assert "RFILTER PWM FILTER 100k" in deck
    assert "* END AUTO PWM" in deck


def test_bridge_rejects_waveform_without_pwm() -> None:
    with pytest.raises(BridgeError, match="pwm_out"):
        pwm_edges("$timescale 1ps $end\n#0\n1!\n")


@pytest.mark.parametrize("state", ["x", "z", "X", "Z"])
def test_bridge_rejects_unknown_selected_signal(state: str) -> None:
    with pytest.raises(BridgeError, match="unknown"):
        pwm_edges(VCD + f"#30000\n{state}!\n")


def test_bridge_rejects_ambiguous_signals_and_backwards_time() -> None:
    with pytest.raises(BridgeError, match="ambiguous"):
        pwm_edges(VCD.replace("$upscope", "$var wire 1 ? pwm_out $end\n$upscope"))
    with pytest.raises(BridgeError, match="nondecreasing"):
        pwm_edges(VCD + "#1\n0!\n")
    # Multiple scope aliases using the same symbol are not ambiguous.
    assert len(pwm_edges(VCD.replace("$upscope", "$var wire 1 ! pwm_out $end\n$upscope"))) == 3


@pytest.mark.parametrize("unit", ["ms", "s"])
def test_bridge_accepts_standard_large_time_units(unit: str) -> None:
    assert pwm_edges(VCD.replace("1ps", f"1{unit}"))[1][0] > 0


def test_ide_bridge_endpoint_uses_latest_successful_vcd(tmp_path: Path, monkeypatch) -> None:
    app_module = importlib.import_module("nanomuckd.app")
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Bridge Lab", "pwm-analog-chip")
    vcd = Path(project.root) / "trace.vcd"
    vcd.write_text(VCD, encoding="utf-8")
    source_job = Job(
        id="digital-test",
        projectRoot=project.root,
        projectName="Bridge Lab",
        status="succeeded",
        inputFingerprint=projects.input_fingerprint(project),
        settingsDigest=settings_digest(project.descriptor, "simulation"),
        artifacts=[
            JobArtifact(name="trace.vcd", path="trace.vcd", mediaType="application/vnd.vcd")
        ],
    )
    monkeypatch.setattr(app_module.jobs, "list", lambda: [source_job])
    response = TestClient(app_module.app).post(
        "/api/v1/mixed/bridge-pwm", json={"descriptorPath": project.descriptorPath}
    )
    assert response.status_code == 200, response.text
    assert response.json() == {
        "edges": 3,
        "paths": ["analog/pwm_rc_ota.cir", "tb/postlayout_pwm.cir"],
        "sourceJob": "digital-test",
    }
    assert "PWL(" in (Path(project.root) / "tb" / "postlayout_pwm.cir").read_text()


BUNDLE = """$timescale 1ns $end
$scope module top $end
$var wire 4 # code [3:0] $end
$var wire 4 % flip [0:3] $end
$var wire 1 ! clk $end
$var real 64 r level $end
$upscope $end
$enddefinitions $end
#0
b1 #
b1 %
0!
r0.5 r
#10
b1010 #
b1010 %
#40
bx010 #
#50
"""


@pytest.mark.parametrize(
    ("descriptor", "volts"),
    [
        # The target decides: the same cells of GF180MCU run at 5 V here and at 3.3 V there.
        ({"target": {"profile": "wafer-space-gf180-run3", "domain": "5v"}}, 5.0),
        ({"target": {"profile": "wafer-space-gf180-run3", "domain": "3v3"}}, 3.3),
        ({"target": {"profile": "wafer-space-gf180-run3"}}, 5.0),
        ({"target": {"profile": "tinytapeout-gf180-ttgf26c"},
          "asic": {"pdk": "gf180mcuD", "scl": "gf180mcu_fd_sc_mcu7t5v0"}}, 3.3),
        ({"target": {"profile": "tinytapeout-ihp-ttihp27a"},
          "asic": {"pdk": "ihp-sg13cmos5l", "scl": "sg13cmos5l_stdcell"}}, 1.2),
        ({"asic": {"pdk": "sky130A", "scl": "sky130_fd_sc_hd"}}, 1.8),
        ({"asic": {"pdk": "sky130A", "scl": "sky130_fd_sc_hvl"}}, 3.3),
        ({"asic": {"pdk": "gf180mcuD", "scl": "gf180mcu_fd_sc_mcu9t5v0"}}, 5.0),
        ({"asic": {"pdk": "gf180mcuD", "scl": "gf180mcu_as_sc_mcu7t3v3"}}, 3.3),
        ({"asic": {"pdk": "gf180mcuD"}}, 5.0),  # a build takes the library of the node
        ({"asic": {"pdk": "asap7"}}, 0.7),
        ({"analog": {"pdk": "ihp-sg13g2"}}, 1.2),
        ({"analog": {"pdk": "gf180mcuD"}}, None),  # 3.3 V or 5 V: nobody can know
        ({"asic": {"pdk": "gf180mcuD", "scl": "own_library"}}, None),
        ({"analog": {"netlist": "analog/rc.cir"}}, None),
        ({"target": {"profile": "wafer-space-gf180-run3", "domain": "9v"}}, None),
        ({}, None),
    ],
)
def test_the_voltage_of_a_one_comes_from_the_project(descriptor, volts):
    assert core_voltage(descriptor) == volts


def test_the_pwm_block_has_the_voltage_of_the_chip(tmp_path):
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Five volts", "pwm-analog-chip")
    vcd = Path(project.root) / "pwm4.vcd"
    vcd.write_text(VCD, encoding="utf-8")
    assert bridge_pwm(projects, project.root, "analog/pwm_rc_ota.cir", vcd, 5.0) == 3
    block = (Path(project.root) / "analog/pwm_rc_ota.cir").read_text().split("AUTO PWM")[1]
    assert "+ 0 5.0" in block and " 1.8" not in block


def handoff(tmp_path, trace_text, mappings, **descriptor):
    tmp_path.mkdir(exist_ok=True)
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Bundle", "counter")
    project.descriptor.pop("asic", None)
    project.descriptor.update(descriptor)
    trace = Path(project.root) / "trace.vcd"
    trace.write_text(trace_text)
    request = SignalHandoffRequest(descriptorPath=project.descriptorPath, sourceJob="sim-1",
                                   artifactPath="trace.vcd", mappings=mappings)
    result = export_signal_handoff(projects, project, request, trace)
    return result, (Path(project.root) / result["includePath"]).read_text()


def test_a_missing_voltage_is_taken_from_the_project_or_asked_for(tmp_path):
    five = {"target": {"profile": "wafer-space-gf180-run3", "domain": "5v"}}
    result, content = handoff(tmp_path / "a", VCD, [{"signal": "pwm_out", "node": "IN"}], **five)
    assert "+ 0 5.0\n" in content and result["mappings"][0]["high"] == 5.0
    _, content = handoff(tmp_path / "b", VCD, [{"signal": "pwm_out", "node": "IN", "high": 3.3}],
                         **five)
    assert "+ 0 3.3\n" in content
    with pytest.raises(BridgeError, match="The voltage of a 1 is not known. Enter it."):
        handoff(tmp_path / "c", VCD, [{"signal": "pwm_out", "node": "IN"}])


def test_a_wire_of_a_bundle_can_be_used():
    ten = Decimal("1e-8")
    known = BUNDLE.replace("bx010 #\n", "")
    # code [3:0] has wire 0 at the right end of 1010, flip [0:3] at the left end.
    assert signal_edges(known, "code[0]") == [(0, 1), (ten, 0)]
    assert signal_edges(known, "top.code[3]") == [(0, 0), (ten, 1)]
    assert signal_edges(known, "flip[0]") == [(0, 0), (ten, 1)]
    assert signal_edges(known, "flip[3]") == [(0, 1), (ten, 0)]
    # Only the wire that is unknown is refused, and the message says when.
    assert signal_edges(BUNDLE, "code[0]") == [(0, 1), (ten, 0)]
    with pytest.raises(BridgeError, match=r"unknown \(x\) at 40 ns"):
        signal_edges(BUNDLE, "code[3]")
    # Some simulators write each wire of a bundle for itself.
    split = VCD.replace("pwm_out", "bit [2]")
    assert len(signal_edges(split, "bit[2]")) == len(signal_edges(split, "pwm4_tb.bit")) == 3


def test_a_whole_bundle_gets_one_source_for_each_wire(tmp_path):
    known = BUNDLE.replace("bx010 #\n", "")
    result, content = handoff(tmp_path, known, [{"signal": "code", "node": "TRIM", "high": 3.3}])
    assert result["nodes"] == ["TRIM_0", "TRIM_1", "TRIM_2", "TRIM_3"]
    assert [f"VSB_{node} {node} 0 PWL(" in content for node in result["nodes"]] == [True] * 4
    assert result["edges"] == [2, 2, 1, 2]
    with pytest.raises(BridgeError, match="code\\[3\\]: the value is unknown"):
        handoff(tmp_path / "x", BUNDLE, [{"signal": "code", "node": "TRIM", "high": 3.3}])
    with pytest.raises(BridgeError, match="TRIM_1.*twice"):
        handoff(tmp_path / "y", known, [{"signal": "code", "node": "TRIM", "high": 1},
                                        {"signal": "clk", "node": "trim_1", "high": 1}])
    wide = known.replace("wire 4 # code [3:0]", "wire 33 # code [32:0]")
    with pytest.raises(BridgeError, match="at most 32"):
        handoff(tmp_path / "z", wide, [{"signal": "code", "node": "TRIM", "high": 1}])


@pytest.mark.parametrize(
    ("trace", "name", "message"),
    [
        (BUNDLE, "cod[0]", r"no signal named cod\[0\]\. Near: .*code\[0\]"),
        (BUNDLE, "nothing.like.it", r"no signal named nothing\.like\.it\.$"),
        (BUNDLE, "code[4]", r"code has the wires code\[0\] to code\[3\]"),
        (BUNDLE, "level", "level is a real"),
        (BUNDLE.replace("flip [0:3]", "flip [1:0][1:0]"), "flip[0]", "no plain numbers"),
        (BUNDLE.replace("$timescale 1ns $end\n", ""), "code[0]", "no time unit"),
    ],
)
def test_each_reason_has_its_own_sentence(trace, name, message):
    with pytest.raises(BridgeError, match=message):
        signal_edges(trace, name)


def test_the_include_line_is_found_and_keeps_the_recorded_run_valid(tmp_path):
    """The line makes the circuit read one more file. The digital run reads neither of them, so a
    second signal of the same run can be used after the first."""
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Two signals", "pwm-analog-chip")
    root = Path(project.root)
    (root / "trace.vcd").write_text(VCD)
    record = {"kind": "simulation", "inputFingerprint": projects.input_fingerprint(project),
              "settingsDigest": settings_digest(project.descriptor, "simulation")}
    request = SignalHandoffRequest(
        descriptorPath=project.descriptorPath, sourceJob="sim-1", artifactPath="trace.vcd",
        mappings=[{"signal": "pwm_out", "node": "IN"}])
    result = export_signal_handoff(projects, project, request, root / "trace.vcd")
    deck = root / project.descriptor["analog"]["netlist"]
    line = f'.include "{result["includePath"]}"'
    deck.write_text(f"{deck.read_text()}{line}\n")
    files = projects.input_fingerprint(project)
    assert result["includePath"] in files
    assert staleness(record, project.descriptor, files) is None
    # The circuit itself is a new one for every SPICE result.
    spice = record | {"kind": "analog_simulation", "settingsDigest": settings_digest(
        project.descriptor, "analog_simulation")}
    assert staleness(spice, project.descriptor, files) == "design files changed since"
    run = root / ".wafersmith" / "runs" / "spice-1"
    name = result["includePath"].split("/", 1)[1]
    assert includes_from(project, deck, line, run) == f'.include "../../{name}"'


def test_the_window_is_told_the_voltage_the_runs_and_the_signals(tmp_path):
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Defaults", "pwm-analog-chip")
    root = Path(project.root)
    (root / "trace.vcd").write_text(BUNDLE)
    wave = JobArtifact(name="trace.vcd", path="trace.vcd", mediaType="application/vnd.vcd")

    def job(name, **patch):
        return Job(**{"id": name, "kind": "simulation", "projectRoot": project.root,
                      "projectName": "Defaults", "status": "succeeded", "artifacts": [wave],
                      **patch})

    none = signal_defaults(projects, project, [job("a", status="failed"),
                                               job("b", projectRoot="C:/other"),
                                               job("c", artifacts=[])])
    assert none == {"highVolts": 1.8, "run": None, "signals": [], "more": 0}
    found = signal_defaults(projects, project, [job("a", status="failed"), job("new"), job("old")])
    assert found["run"] == {"job": "new", "artifactPath": "trace.vcd", "name": "trace.vcd"}
    assert found["signals"] == [{"name": "top.code", "width": 4}, {"name": "top.flip", "width": 4},
                                {"name": "top.clk", "width": 1}]
    asked = signal_defaults(projects, project, [job("new"), job("old")], "old", "trace.vcd")
    assert asked["run"]["job"] == "old"
    # A test that only prints FAIL ends without an error. It is not offered by itself.
    bad = job("bad", commands=[["verilator"], ["./Vtop"]], logs=["$ ./Vtop", "FAIL: 3 errors"])
    assert signal_defaults(projects, project, [bad, job("old")])["run"]["job"] == "old"
    assert signal_defaults(projects, project, [bad, job("old")], "bad")["run"]["job"] == "bad"
    json.dumps(found)
    assert signal_names(VCD) == [{"name": "pwm4_tb.pwm_out", "width": 1}]
    (root / "trace.vcd").unlink()
    assert signal_defaults(projects, project, [job("new")])["signals"] == []
