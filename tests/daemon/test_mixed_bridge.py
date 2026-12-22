import importlib
from decimal import Decimal
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd.freshness import settings_digest
from nanomuckd.mixed_bridge import (
    BridgeError,
    SignalHandoffRequest,
    bridge_pwm,
    export_signal_handoff,
    pwm_edges,
    signal_edges,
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
    with pytest.raises(BridgeError, match="scalar"):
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
        status="succeeded",
        inputFingerprint=app_module.projects.input_fingerprint(project),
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
