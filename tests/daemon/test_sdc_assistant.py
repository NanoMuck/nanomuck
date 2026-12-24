"""Timing-constraint assistant: a commented starting SDC from the design's real ports."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd import app as app_module
from nanomuckd.constraints import port_names, sdc_template
from nanomuckd.start_checks import open_points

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


OWN = {"MAX_FANOUT_CONSTRAINT": 40, "TIME_DERATING_CONSTRAINT": 3, "MAX_TRANSITION_CONSTRAINT": 1.5,
       "MAX_CAPACITANCE_CONSTRAINT": 0.4, "CLOCK_UNCERTAINTY_CONSTRAINT": 0.1,
       "CLOCK_TRANSITION_CONSTRAINT": 0.2, "IO_DELAY_CONSTRAINT": 30, "OUTPUT_CAP_LOAD": 50}


@pytest.mark.parametrize("pdk, scl", [("sky130A", "sky130_fd_sc_hd"),
                                      ("gf180mcuD", "gf180mcu_fd_sc_mcu7t5v0")])
def test_the_limits_of_the_settings_stay_when_the_file_takes_their_place(pdk, scl) -> None:
    """"Allow more inputs" sets MAX_FANOUT_CONSTRAINT to 40. The file that was made afterwards said
    10 again, and that this is what the flow sets."""
    text = sdc_template("counter", PORTS, "clk", 10, pdk=pdk, scl=scl, overrides=OWN)
    lines = text.splitlines()
    for line in ("set_max_fanout 40 [current_design]", "set_timing_derate -early 0.97",
                 "set_timing_derate -late 1.03", "set_max_transition 1.5 [current_design]",
                 "set_max_capacitance 0.4 [current_design]",
                 "set_clock_uncertainty 0.1 [all_clocks]", "set_clock_transition 0.2 [all_clocks]",
                 "set_input_delay -clock clk -max 3 [get_ports {enable data[*]}]",
                 "set_load 0.05 [get_ports {count[*] data[*]}]"):
        assert line in lines, line
    assert "at most 40 inputs" in text and "3 % slower" in text
    assert "The flow's own timing file sets the same" not in text
    assert "Assumed 30 % of the period (3 ns), as your build settings say." in text


@pytest.mark.parametrize("value", ["40; exit", "40", 0, -1, True, None, float("inf"), [40]])
def test_only_a_number_from_the_settings_gets_into_the_file(value) -> None:
    usual = sdc_template("counter", PORTS, "clk", 10, pdk="sky130A", scl="sky130_fd_sc_hd")
    assert usual == sdc_template("counter", PORTS, "clk", 10, pdk="sky130A", scl="sky130_fd_sc_hd",
                                 overrides=dict.fromkeys(OWN, value))
    assert "set_timing_derate -late 1.05" in sdc_template(
        "counter", PORTS, "clk", 10, overrides={"TIME_DERATING_CONSTRAINT": 100})


TWO_CLOCKS = """module fifo(input wclk, input rclk, input rst_n, input [7:0] wdata,
            output reg [7:0] rdata);
  reg [7:0] kept;
  always @(posedge wclk or negedge rst_n) if (!rst_n) kept <= 0; else kept <= wdata;
  always @(posedge rclk or negedge rst_n) if (!rst_n) rdata <= 0; else rdata <= kept;
endmodule
"""


def test_a_second_clock_is_no_data_input_of_the_first() -> None:
    """It was written as a data input of the first clock, without a word: 26 registers of a real
    FIFO had no clock, and the build was refused half an hour later."""
    ports = {"wclk": {"direction": "input", "width": 1}, "rclk": {"direction": "input", "width": 1},
             "wdata": {"direction": "input", "width": 8}, "q": {"direction": "output", "width": 8}}
    text = sdc_template("fifo", ports, "wclk", 10, more_clocks=["rclk"])
    given = [line for line in text.splitlines() if not line.startswith("#")]
    assert "set_input_delay -clock wclk -max 2 [get_ports {wdata[*]}]" in given
    assert not [line for line in given if "rclk" in line]       # and no period is guessed
    assert "#   create_clock -name rclk -period <ns> [get_ports rclk]" in text
    assert "rclk is a clock too" in text and "How the clocks fit together" in text
    # Written before [all_clocks], so that the margin counts for it as soon as the # is gone.
    assert text.index("-name rclk") < text.index("[all_clocks]")
    assert not [line for line in given if "set_clock_groups" in line or "set_false_path" in line]
    # What drives the pin of the second clock decides how steep it is, as for the first.
    kit = sdc_template("fifo", ports, "wclk", 10, pdk="sky130A", scl="sky130_fd_sc_hd",
                       more_clocks=["rclk"])
    assert next(line for line in kit.splitlines() if line.startswith("set_driving_cell")).endswith(
        "[get_ports {wclk rclk wdata[*]}]")
    assert sdc_template("fifo", ports, "wclk", 10, more_clocks=[]) == sdc_template(
        "fifo", ports, "wclk", 10)


def test_the_route_names_the_clock_that_the_person_must_fill_in(tmp_path: Path,
                                                                monkeypatch) -> None:
    async def ports(project):
        return {"wclk": PORTS["clk"], "rclk": PORTS["clk"], "rst_n": PORTS["rst_n"],
                "wdata": {"direction": "input", "width": 8},
                "rdata": {"direction": "output", "width": 8}}

    monkeypatch.setattr(app_module.librelane.chip, "core_ports", ports)
    client = TestClient(app_module.app)
    created = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Fifo", "template": "counter"}).json()
    root, path = Path(created["root"]), Path(created["descriptorPath"])
    (root / "rtl").mkdir(exist_ok=True)
    (root / "rtl" / "fifo.v").write_text(TWO_CLOCKS, encoding="utf-8")
    descriptor = json.loads(path.read_text(encoding="utf-8"))
    del descriptor["asic"]["sdc"]
    descriptor["asic"]["clock"]["port"] = "wclk"
    descriptor["asic"]["overrides"] = {"MAX_FANOUT_CONSTRAINT": 40}
    descriptor["design"] |= {"top": "fifo", "sources": ["rtl/fifo.v"]}
    path.write_text(json.dumps(descriptor), encoding="utf-8")
    body = client.post("/api/v1/projects/sdc-template",
                       json={"descriptorPath": created["descriptorPath"]}).json()
    assert body["note"] == ("rclk is a clock too. NanoMuck does not know its period: write it in "
                            "the file, in the line create_clock that is prepared there.")
    text = (root / body["path"]).read_text(encoding="utf-8")
    assert "set_max_fanout 40 [current_design]" in text
    assert "#   create_clock -name rclk -period <ns> [get_ports rclk]" in text
    assert "set_input_delay -clock wclk -max 2 [get_ports {wdata[*]}]" in text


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
    assert body["note"] == ""
    assert body["project"]["descriptor"]["asic"]["sdc"] == "constraints/counter.sdc"
    text = (Path(created["root"]) / "constraints" / "counter.sdc").read_text(encoding="utf-8")
    assert "create_clock -name clk -period 10" in text

    again = client.post("/api/v1/projects/sdc-template",
                        json={"descriptorPath": created["descriptorPath"]})
    assert again.status_code == 409 and "already uses" in again.json()["detail"]["message"]

    chip = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Chip", "template": "chip-padframe"}).json()
    refused = client.post("/api/v1/projects/sdc-template",
                          json={"descriptorPath": chip["descriptorPath"]})
    assert refused.status_code == 409 and "pad plan" in refused.json()["detail"]


# ------------------------------------------------------- a timing file that is there already

STARTER_FILE = (
    "# Timing rules: what the circuit may expect from the world outside. The numbers are\n"
    "create_clock -name clk -period 10 [get_ports clk]\n"
    "set_input_delay 2 -clock clk [get_ports {rst_n enable}]\n"
    "set_output_delay 2 -clock clk [all_outputs]\n")
OWN_TEXT = STARTER_FILE.partition("\n")[2]
RECEIVER = ("module receiver(input wire clk, input wire rst_n, input wire rx, output reg led);\n"
            "  always @(posedge clk) led <= rst_n & rx;\nendmodule\n")


@pytest.fixture
def receiver(tmp_path: Path, monkeypatch):
    """The starting project with another design in its place: its timing file still names enable.
    ``ask`` presses "Create timing constraints" with this text in the file."""
    async def ports(_project):
        return {"clk": PORTS["clk"], "rst_n": PORTS["rst_n"], "rx": PORTS["enable"],
                "led": {"direction": "output", "width": 1}}

    monkeypatch.setattr(app_module.librelane.chip, "core_ports", ports)
    client = TestClient(app_module.app)
    made = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Receiver", "template": "counter"}).json()
    root, path = Path(made["root"]), Path(made["descriptorPath"])
    (root / "src").mkdir(exist_ok=True)
    (root / "src" / "receiver.v").write_text(RECEIVER, encoding="utf-8")
    descriptor = json.loads(path.read_text(encoding="utf-8"))
    descriptor["design"] |= {"top": "receiver", "sources": ["src/receiver.v"]}
    file = "constraints/receiver.sdc"

    def ask(text: str | None, named: bool, **more):
        descriptor["asic"].pop("sdc", None)
        if named:
            descriptor["asic"]["sdc"] = file
        path.write_text(json.dumps(descriptor), encoding="utf-8")
        (root / file).unlink(missing_ok=True)
        if text is not None:
            (root / file).write_text(text, encoding="utf-8")
        return client.post("/api/v1/projects/sdc-template",
                           json={"descriptorPath": str(path), **more})

    ask.root, ask.path, ask.file, ask.client = root, path, file, client
    return ask


@pytest.mark.parametrize("named", [True, False], ids=["in the settings", "only in the folder"])
def test_the_timing_file_of_the_starter_goes_to_the_trash_for_a_new_one(receiver, named) -> None:
    answer = receiver(STARTER_FILE, named)
    assert answer.status_code == 200, answer.text
    body = answer.json()
    assert body["path"] == receiver.file and body["existing"] is False
    assert body["project"]["descriptor"]["asic"]["sdc"] == receiver.file
    text = (receiver.root / receiver.file).read_text(encoding="utf-8")
    assert port_names(text) == {"clk", "rst_n", "rx", "led"}
    # The old one is in the trash of the project, and the note says it.
    assert (receiver.root / body["trashed"]).read_text(encoding="utf-8") == STARTER_FILE
    assert body["note"] == (
        "The file that was there does not fit this design: it names enable, and receiver has no "
        "such port. It is in the trash of the project now.")


def test_an_own_file_for_another_design_goes_only_when_the_person_says_so(receiver) -> None:
    asked = receiver(OWN_TEXT, True)
    assert asked.status_code == 409
    said = asked.json()["detail"]
    assert (said["code"], said["file"], said["fits"]) == (
        "timing_file_in_the_way", receiver.file, False)
    assert said["message"] == (
        "constraints/receiver.sdc does not fit this design: it names enable, and receiver has no "
        "such port. NanoMuck did not write this file, so it stays until you say that a new one may "
        "take its place.")
    assert (receiver.root / receiver.file).read_text(encoding="utf-8") == OWN_TEXT
    body = receiver(OWN_TEXT, True, replace=True).json()
    assert (receiver.root / body["trashed"]).read_text(encoding="utf-8") == OWN_TEXT


def test_a_file_that_fits_is_used_and_never_written_over(receiver) -> None:
    fits = OWN_TEXT.replace("enable", "rx")
    used = receiver(fits, False)
    assert used.status_code == 200, used.text
    body = used.json()
    assert (body["existing"], body["trashed"]) == (True, None)
    assert body["note"] == ("constraints/receiver.sdc was there already and fits the ports of "
                            "receiver, so it is used as it is.")
    assert body["project"]["descriptor"]["asic"]["sdc"] == receiver.file
    assert (receiver.root / receiver.file).read_text(encoding="utf-8") == fits
    again = receiver(fits, True)
    assert again.status_code == 409 and again.json()["detail"]["fits"] is True
    assert again.json()["detail"]["message"].startswith(
        "The project already uses constraints/receiver.sdc, and it fits the ports of receiver.")


@pytest.mark.parametrize("text", [
    "set c [get_ports $name]\ncreate_clock -period 10 $c\n", "# nothing yet\n",
    "set_input_delay 2 -clock clk [get_ports rx]\n"], ids=["variables", "empty", "no clock"])
@pytest.mark.parametrize("named", [True, False])
def test_what_nobody_can_compare_stays_and_is_no_other_design(receiver, text, named) -> None:
    asked = receiver(text, named)
    assert asked.status_code == 409
    said = asked.json()["detail"]
    assert "does not fit" not in said["message"] and "asic.sdc" not in said["message"]
    assert (receiver.root / receiver.file).read_text(encoding="utf-8") == text


def test_a_named_file_that_is_missing_is_written(receiver) -> None:
    body = receiver(None, True).json()
    assert body["path"] == receiver.file and body["note"] == "" and body["trashed"] is None


def test_the_old_file_comes_back_when_the_settings_cannot_be_saved(receiver, monkeypatch) -> None:
    def full(*_words):
        raise OSError("disk full")

    monkeypatch.setattr(app_module.projects, "save_settings", full)
    assert receiver(STARTER_FILE, True).status_code == 400
    assert (receiver.root / receiver.file).read_text(encoding="utf-8") == STARTER_FILE


GATE = "set_driving_cell -lib_cell {} -pin {} [all_inputs]\n"
OTHER_GATE = STARTER_FILE.replace("enable", "rx") + GATE.format("sg13g2_buf_4", "X")


def test_a_file_with_a_gate_of_another_process_does_not_fit(receiver) -> None:
    """The process was changed: the ports still fit, and no tool finds the gate."""
    body = receiver(OTHER_GATE, True).json()
    assert body["existing"] is False and body["note"] == (
        "The file that was there does not fit this design: it names sg13g2_buf_4, a gate of IHP "
        "SG13G2, and the chip uses SkyWater SKY130. It is in the trash of the project now.")
    text = (receiver.root / receiver.file).read_text(encoding="utf-8")
    assert "sg13g2" not in text and "sky130_fd_sc_hd__inv_2" in text
    own = receiver(OTHER_GATE.partition("\n")[2], True)
    assert own.status_code == 409 and own.json()["detail"]["fits"] is False


def test_problems_say_that_the_timing_file_does_not_fit(receiver) -> None:
    def points(text: str, named: bool = True) -> list[dict]:
        receiver(text, named)   # the command may have written a new file: the old one again
        (receiver.root / receiver.file).write_text(text, encoding="utf-8")
        project = app_module.projects.open(str(receiver.path))
        return [one for one in open_points(project, app_module.projects) if one.get("newTiming")]

    [point] = points(STARTER_FILE)
    assert (point["severity"], point["file"]) == ("warning", receiver.file)
    assert point["message"] == (
        "constraints/receiver.sdc does not fit this design: it names enable, and receiver has no "
        "such port.")
    assert "Create timing constraints (SDC) from ports" in point["hint"]
    assert points(OWN_TEXT.replace("enable", "rx")) == []
    assert points("set c [get_ports $name]\ncreate_clock -period 10 $c\n") == []
    [point] = points(OTHER_GATE)
    assert (point["severity"], point["line"]) == ("error", 5)
    assert point["message"] == (
        "constraints/receiver.sdc does not fit this chip: it names sg13g2_buf_4, a gate of IHP "
        "SG13G2, and the chip uses SkyWater SKY130.")
    assert "Create timing constraints (SDC) from ports" in point["hint"]
