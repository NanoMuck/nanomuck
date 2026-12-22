"""Timing-constraint assistant: a commented starting SDC from the design's real ports."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd import app as app_module
from nanomuckd.constraints import sdc_template

PORTS = {"clk": {"direction": "input", "width": 1},
         "rst_n": {"direction": "input", "width": 1},
         "enable": {"direction": "input", "width": 1},
         "data": {"direction": "inout", "width": 4},
         "count": {"direction": "output", "width": 8}}


def test_every_port_group_is_constrained() -> None:
    text = sdc_template("counter", PORTS, "clk", 10)
    assert "create_clock -name clk -period 10 [get_ports clk]" in text
    assert "set_input_delay -clock clk -max 2 [get_ports {enable data[*]}]" in text
    assert "set_input_delay -clock clk -max 2 [get_ports {rst_n}]" in text
    assert "#   set_false_path -from [get_ports {rst_n}]" in text  # suggested, not applied
    assert "set_output_delay -clock clk -max 2 [get_ports {count[*] data[*]}]" in text
    assert "set_output_delay -clock clk -min 0 [get_ports {count[*] data[*]}]" in text
    assert "set_load 0.033 [get_ports {count[*] data[*]}]" in text
    # LibreLane's own timing file has both; a project's file must not be softer there.
    lines = text.splitlines()
    assert "set_timing_derate -early 0.95" in lines and "set_timing_derate -late 1.05" in lines
    assert "set_max_fanout 10 [current_design]" in lines
    assert "ASSUMPTION" in text
    with pytest.raises(ValueError, match="not a port"):
        sdc_template("counter", PORTS, "clock", 10)


def test_route_writes_the_file_sets_asic_sdc_and_never_overwrites(tmp_path: Path,
                                                                   monkeypatch) -> None:
    async def ports(project):
        return {name: PORTS[name] for name in ("clk", "rst_n", "enable", "count")}

    monkeypatch.setattr(app_module.librelane.chip, "core_ports", ports)
    client = TestClient(app_module.app)
    created = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Timing", "template": "counter"}).json()
    # The sample brings its own timing file. Take it out: this test is about a project without one.
    path = Path(created["descriptorPath"])
    descriptor = json.loads(path.read_text(encoding="utf-8"))
    del descriptor["asic"]["sdc"]
    path.write_text(json.dumps(descriptor, indent=2), encoding="utf-8")
    (Path(created["root"]) / "constraints" / "counter.sdc").unlink()
    # A limit that an older version let through: the settings cannot be saved, so no file stays.
    limit = {"name": "Settled", "signal": "v(out)", "at": "1m", "minimum": 2, "maximum": 1}
    broken = {**descriptor, "analog": {
        "engine": "ngspice", "netlist": "a.cir", "checks": [limit],
        "analysis": {"type": "transient", "step": "1u", "stop": "1m", "signals": ["v(out)"]}}}
    path.write_text(json.dumps(broken, indent=2), encoding="utf-8")
    refused = client.post("/api/v1/projects/sdc-template",
                          json={"descriptorPath": created["descriptorPath"]})
    assert refused.status_code == 400 and "No circuit can meet" in refused.json()["detail"]
    assert not (Path(created["root"]) / "constraints" / "counter.sdc").exists()
    path.write_text(json.dumps(descriptor, indent=2), encoding="utf-8")
    response = client.post("/api/v1/projects/sdc-template",
                           json={"descriptorPath": created["descriptorPath"]})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["path"] == "constraints/counter.sdc" and body["ports"] == 4
    assert body["project"]["descriptor"]["asic"]["sdc"] == "constraints/counter.sdc"
    text = (Path(created["root"]) / "constraints" / "counter.sdc").read_text(encoding="utf-8")
    assert "create_clock -name clk -period 10" in text

    again = client.post("/api/v1/projects/sdc-template",
                        json={"descriptorPath": created["descriptorPath"]})
    assert again.status_code == 409 and "already uses" in again.json()["detail"]

    chip = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Chip", "template": "chip-padframe"}).json()
    refused = client.post("/api/v1/projects/sdc-template",
                          json={"descriptorPath": chip["descriptorPath"]})
    assert refused.status_code == 409 and "pad plan" in refused.json()["detail"]
