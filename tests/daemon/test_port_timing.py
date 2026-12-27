"""The tables of Project settings with one row for each port: what they know of the design, the
timing file from the first one, and which times a chip build uses."""

from __future__ import annotations

import json
from copy import deepcopy
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd import app as app_module
from nanomuckd import port_timing, timing_file
from nanomuckd.constraints import port_names, sdc_template, timing_text
from nanomuckd.digital import constraints_draft
from nanomuckd.projects import ProjectError, ProjectService

client = TestClient(app_module.app)
CPU = """module cpu (
    input  wire        clk,
    input  wire        sys_rst,   // held for two clocks
    input  wire [15:0] din,
    output reg  [15:0] dout
);
  always @(posedge clk) if (sys_rst) dout <= 0; else dout <= din;
endmodule
"""
TIMES = {"sys_rst": {"minNs": 0.2, "maxNs": 2}, "din": {"minNs": 0.2, "maxNs": 2},
         "dout": {"minNs": -0.2, "maxNs": 2}}


def make(tmp_path: Path, source: str = CPU, top: str = "cpu", name: str = "Cpu", **asic):
    service = ProjectService()
    project = service.create(str(tmp_path), name, "counter")
    root = Path(project.root)
    (root / "src" / "cpu.sv").write_text(source, encoding="utf-8")
    descriptor = deepcopy(project.descriptor)
    descriptor["design"] = {"top": top, "sources": ["src/cpu.sv"], "testbenches": []}
    descriptor["asic"] = {"flow": "librelane", "pdk": "sky130A", "scl": "sky130_fd_sc_hd",
                          "clock": {"port": "clk", "periodNs": 10}, **asic}
    descriptor["digitalVerification"] = {"constraints": {"ioDelays": deepcopy(TIMES)}}
    return service, service.replace_descriptor(project, descriptor)


def look(project, descriptor=None) -> dict:
    response = client.post("/api/v1/projects/port-timing", json={
        "descriptorPath": project.descriptorPath, "descriptor": descriptor})
    assert response.status_code == 200, response.text
    return response.json()


def put(project, descriptor=None, replace=False):
    return client.post("/api/v1/projects/port-timing/file", json={
        "descriptorPath": project.descriptorPath, "expectedDescriptor": project.descriptor,
        "descriptor": descriptor or project.descriptor, "replace": replace})


def test_the_ports_and_the_clock_come_from_the_source(tmp_path: Path) -> None:
    _, project = make(tmp_path)
    seen = look(project)
    assert seen["ports"] == [
        {"name": "clk", "direction": "input", "range": "", "width": 1},
        {"name": "sys_rst", "direction": "input", "range": "", "width": 1},
        {"name": "din", "direction": "input", "range": "[15:0]", "width": 16},
        {"name": "dout", "direction": "output", "range": "[15:0]", "width": 16}]
    assert (seen["clocks"], seen["unread"], seen["held"], seen["notes"]) == (["clk"], None, None,
                                                                             [])


def test_ports_behind_a_type_and_with_a_parameter_keep_their_names(tmp_path: Path) -> None:
    source = """module cpu #(parameter W = 8) (input logic clk, input my_pkg::word_t data, more,
      input bit [3:0] kind, input [W-1:0] a, b, input [1:0][7:0] two, output logic q = 1'b0);
      always_ff @(posedge clk) q <= ^a;
    endmodule"""
    _, project = make(tmp_path, source)
    assert [(port["name"], port["range"], port["width"]) for port in look(project)["ports"]] == [
        ("clk", "", 1), ("data", "my_pkg::word_t", None), ("more", "my_pkg::word_t", None),
        ("kind", "[3:0]", 4), ("a", "[W-1:0]", None), ("b", "[W-1:0]", None),
        ("two", "[1:0][7:0]", 16), ("q", "", 1)]


def test_clocks_are_found_below_the_top_and_a_reset_is_none(tmp_path: Path) -> None:
    source = """module cpu (input clk, input fast_i, input rst_n, input go, output q, output r);
      wire fast = fast_i;
      stage a (.ck(fast), .rst(rst_n), .d(go), .q(q));
      stage b (clk, rst_n, go, r);
    endmodule
    module stage (input ck, input rst, input d, output reg q);
      always @(posedge ck or negedge rst) begin : take
        if (!rst) q <= 0; else q <= d;
      end
    endmodule"""
    _, project = make(tmp_path, source)
    seen = look(project)
    assert seen["clocks"] == ["clk", "fast_i"]
    assert seen["notes"] == [
        "fast_i is a clock too. The settings have a period for one clock only: write the "
        "create_clock line by hand into the timing file."]
    assert "# Clocks too. Write a create_clock line for each by hand:\n#   fast_i" in seen["sdc"]


@pytest.mark.parametrize("body", [
    "always @(posedge rst or posedge ck) q <= rst ? 1'b0 : d;",
    "always @(posedge rst or posedge ck) begin q <= d; if (rst) q <= 0; end stage u(.ck(ck));",
    "always_ff @(posedge set or posedge ck) begin : p begin q <= d; end if (set) q <= 1; end",
    "always @(posedge ck, posedge rst) if (rst) q <= 0; else q <= d;",
    "always @(negedge load_n or negedge ck) if (~load_n) q <= d; else q <= q;"])
def test_the_clock_of_a_register_with_a_reset_is_found_in_any_order(tmp_path: Path, body) -> None:
    """The first name counted when no `if` followed at once: the reset was a clock too."""
    _, project = make(tmp_path, f"""module cpu (input clk, input rst, input set, input load_n,
      input ck, input d, output reg q);
      {body}
    endmodule""")
    assert look(project)["clocks"] == ["clk", "ck"]


def test_the_text_has_every_time_and_the_safety_margins_of_the_flow() -> None:
    ports = {"clk": {"direction": "input"}, "din": {"direction": "input", "width": 16},
             "dout": {"direction": "output", "width": 16}, "go": {"direction": "input"},
             "pad": {"direction": "inout"}}
    made = timing_text("cpu", ports, {"port": "clk", "periodNs": 10}, {
        "uncertaintyNs": {"setup": 0.1},
        "ioDelays": {"din": TIMES["din"], "dout": TIMES["dout"], "gone": TIMES["din"]}})
    lines = made.text.splitlines()
    for line in ("create_clock -name clk -period 10 [get_ports {clk}]",
                 "set_clock_uncertainty -setup 0.1 [get_clocks {clk}]",
                 "set_clock_uncertainty -hold 0.25 [get_clocks {clk}]",
                 "set_input_delay -min 0.2 -clock [get_clocks {clk}] [get_ports {din[*]}]",
                 "set_input_delay -max 2 -clock [get_clocks {clk}] [get_ports {din[*]}]",
                 "set_output_delay -min -0.2 -clock [get_clocks {clk}] [get_ports {dout[*]}]",
                 "set_output_delay -max 2 -clock [get_clocks {clk}] [get_ports {dout[*]}]",
                 "set_load 0.033 [get_ports {dout[*]}]"):
        assert line in lines
    # What the assistant's file has to keep the build as strict as LibreLane's own, this one has.
    strict = [line for line in sdc_template("cpu", ports, "clk", 10).splitlines()
              if line.startswith(("set_timing_derate", "set_max_fanout"))]
    assert len(strict) == 3 and set(strict) <= set(lines)
    # Nothing is invented: a port without times is named, and has no line.
    assert (made.without, made.both_ways, made.strange) == (("go",), ("pad",), ("gone",))
    assert port_names(made.text) == {"clk", "din", "dout"}
    assert "# No times yet, so nothing checks them:\n#   go\n" in made.text
    assert timing_text("cpu", ports, {"port": "nope", "periodNs": 10}).clock


def test_the_file_of_the_table_sets_every_limit_that_the_build_had_before(tmp_path: Path) -> None:
    """Without a project file LibreLane sets a slowest edge and a largest load for SKY130. The file
    of the table takes its place: on a real layout it then showed 0 slow edges in place of 75."""
    service, project = make(tmp_path)
    text = look(project)["sdc"]
    lines = text.splitlines()
    assert "set_max_transition 0.75 [current_design]" in lines
    assert "set_max_capacitance 0.2 [current_design]" in lines
    assert "set_load 0.033442 [get_ports {dout[*]}]" in lines
    assert [item["id"] for item in timing_file.limits(project, text) if not item["has"]] == []
    # The same numbers as in the file that the ports alone give, for a kit that is known and for one
    # that is not: nothing is invented for that one.
    ports = {"clk": {"direction": "input"}, "a": {"direction": "input"},
             "y": {"direction": "output"}}
    clock, times = {"port": "clk", "periodNs": 10}, {"ioDelays": {"a": TIMES["din"],
                                                                  "y": TIMES["dout"]}}
    for pdk, scl in (("sky130A", "sky130_fd_sc_hd"), ("ihp-sg13g2", "sg13g2_stdcell"),
                     ("gf180mcuD", "gf180mcu_fd_sc_mcu7t5v0")):
        table, template = ({line.split(" [")[0] for line in made.splitlines()
                            if line.startswith(("set_max_", "set_timing_derate", "set_load"))}
                           for made in (
                               timing_text("cpu", ports, clock, times, pdk=pdk, scl=scl).text,
                               sdc_template("cpu", ports, "clk", 10, pdk=pdk, scl=scl)))
        assert table == template, pdk


def test_the_file_of_the_table_keeps_the_limits_of_the_settings(tmp_path: Path) -> None:
    _, project = make(tmp_path, overrides={"MAX_FANOUT_CONSTRAINT": 40, "OUTPUT_CAP_LOAD": 50,
                                           "TIME_DERATING_CONSTRAINT": 3,
                                           "CLOCK_UNCERTAINTY_CONSTRAINT": 0.1})
    text = look(project)["sdc"]
    for line in ("set_max_fanout 40 [current_design]", "set_timing_derate -late 1.03",
                 "set_max_transition 0.75 [current_design]", "set_load 0.05 [get_ports {dout[*]}]",
                 "set_clock_uncertainty -setup 0.1 [get_clocks {clk}]"):
        assert line in text.splitlines(), line
    descriptor = deepcopy(project.descriptor)     # a margin in the table is nearer than that
    descriptor["digitalVerification"]["constraints"]["uncertaintyNs"] = {"setup": 0.3}
    assert "set_clock_uncertainty -setup 0.3 [get_clocks {clk}]" in look(project, descriptor)["sdc"]
    module = {"ports": {name: {"direction": way, "bits": list(range(width))} for name, way, width in
                        (("clk", "input", 1), ("sys_rst", "input", 1), ("din", "input", 16),
                         ("dout", "output", 16))}}
    asic = project.descriptor["asic"]
    _, draft = constraints_draft(module, asic["clock"], {"ioDelays": TIMES}, "cpu", asic["pdk"],
                                 asic["scl"], asic["overrides"])
    assert draft.endswith(text)


def test_the_draft_check_writes_the_same_text() -> None:
    module = {"ports": {"clk": {"direction": "input", "bits": [2]},
                        "din": {"direction": "input", "bits": [3, 4]}}}
    clock, config = {"port": "clk", "periodNs": 10}, {"ioDelays": {"din": TIMES["din"]}}
    _, text = constraints_draft(module, clock, config, "cpu")
    made = timing_text("cpu", {"clk": {"direction": "input", "width": 1},
                               "din": {"direction": "input", "width": 2}}, clock, config)
    assert text == ("# DRAFT ONLY: review I/O delays, clock uncertainty and domain "
                    f"relationships.\n{made.text}")


def test_the_table_is_used_by_the_build_only_as_its_timing_file(tmp_path: Path) -> None:
    service, project = make(tmp_path)
    before = look(project)
    assert before["build"] == {
        "uses": "usual", "file": "constraints/cpu.sdc", "asks": False,
        "text": "The chip build does not use this table yet. Without a timing file it gives every "
                "port 20 % of the clock period."}
    made = put(project)
    assert made.status_code == 200, made.text
    body = made.json()
    assert (body["path"], body["trashed"]) == ("constraints/cpu.sdc", None)
    assert body["project"]["descriptor"]["asic"]["sdc"] == "constraints/cpu.sdc"
    file = Path(project.root) / "constraints" / "cpu.sdc"
    assert file.read_text(encoding="utf-8") == before["sdc"]
    saved = service.open(project.descriptorPath)
    assert look(saved)["build"] == {
        "uses": "table", "file": "constraints/cpu.sdc", "asks": False,
        "text": "The chip build uses these times. They are in constraints/cpu.sdc."}

    # A change in the window is not in the file yet, and NanoMuck's own old text needs no question.
    draft = deepcopy(saved.descriptor)
    draft["digitalVerification"]["constraints"]["ioDelays"]["din"]["maxNs"] = 3
    changed = look(saved, draft)["build"]
    assert changed["uses"] == "file" and changed["asks"] is False
    assert "not this table" in changed["text"]
    again = put(saved, draft)
    assert again.status_code == 200 and again.json()["trashed"] is None
    assert "set_input_delay -max 3" in file.read_text(encoding="utf-8")


def test_a_file_written_by_hand_is_asked_about_and_goes_to_the_trash(tmp_path: Path) -> None:
    service, project = make(tmp_path, sdc="constraints/mine.sdc")
    root = Path(project.root)
    (root / "constraints" / "mine.sdc").write_text("# mine\n", encoding="utf-8")
    build = look(project)["build"]
    assert (build["uses"], build["file"], build["asks"]) == ("file", "constraints/mine.sdc", True)
    refused = put(project)
    assert refused.status_code == 409
    assert (root / "constraints" / "mine.sdc").read_text(encoding="utf-8") == "# mine\n"
    made = put(project, replace=True)
    assert made.status_code == 200, made.text
    assert (root / made.json()["trashed"]).read_text(encoding="utf-8") == "# mine\n"
    assert look(service.open(project.descriptorPath))["build"]["uses"] == "table"


def test_when_the_settings_cannot_be_saved_the_old_file_stays(tmp_path: Path, monkeypatch) -> None:
    service, project = make(tmp_path, sdc="constraints/mine.sdc")
    file = Path(project.root) / "constraints" / "mine.sdc"
    file.write_text("# mine\n", encoding="utf-8")
    stale = {**project.descriptor, "name": "Other"}
    response = client.post("/api/v1/projects/port-timing/file", json={
        "descriptorPath": project.descriptorPath, "expectedDescriptor": stale,
        "descriptor": project.descriptor, "replace": True})
    assert response.status_code == 400 and "changed on disk" in response.json()["detail"]
    assert file.read_text(encoding="utf-8") == "# mine\n"
    assert service.open(project.descriptorPath).descriptor == project.descriptor
    monkeypatch.setattr(app_module, "project_jobs_active", lambda root: True)
    assert put(project, replace=True).status_code == 409
    assert file.read_text(encoding="utf-8") == "# mine\n"


@pytest.mark.parametrize(("parts", "words"), [
    ({"asic": None}, "The project has no chip build."),
    ({"flow": "orfs", "pdk": "asap7", "scl": "asap7sc7p5t"}, "It gives every port 20 %"),
    ({"target": {"profile": "wafer-space-gf180"}}, "the frame of wafer.space"),
    ({"chip": {}}, "Their times come from Chip & pads"),
])
def test_builds_with_times_of_their_own_get_no_file(tmp_path: Path, monkeypatch, parts,
                                                    words) -> None:
    from nanomuckd.targets import wafer_space

    service, project = make(tmp_path)
    monkeypatch.setattr(service, "_validate", lambda descriptor: None)
    monkeypatch.setattr(wafer_space, "target_of", lambda descriptor: descriptor.get("target"))
    descriptor = deepcopy(project.descriptor)
    for key, value in parts.items():
        if key in {"target", "chip"}:
            descriptor[key] = value
        elif key == "asic":
            del descriptor["asic"]
        else:
            descriptor["asic"][key] = value
    build = port_timing.describe(project, service, descriptor)["build"]
    assert (build["uses"], build["file"]) == ("none", None) and words in build["text"]


def test_what_is_missing_is_said_before_a_build(tmp_path: Path) -> None:
    _, project = make(tmp_path)
    draft = deepcopy(project.descriptor)
    draft["digitalVerification"]["constraints"]["ioDelays"] = {"din": TIMES["din"]}
    held = "Give sys_rst and dout times first. A build is not accepted while a port has none."
    assert look(project, draft)["held"] == held
    refused = put(project, draft)
    assert refused.status_code == 400 and refused.json()["detail"] == held
    draft["asic"]["clock"]["port"] = "clock"
    seen = look(project, draft)
    assert seen["sdc"] is None and seen["held"].startswith("The clock is not right yet.")
    draft["design"]["top"] = "gone"
    seen = look(project, draft)
    assert seen["ports"] == [] and seen["unread"].startswith("The module gone was not found")
    # Settings with a mistake: the ports of the saved ones, and no text.
    draft["design"]["top"] = ""
    seen = look(project, draft)
    assert len(seen["ports"]) == 4 and seen["sdc"] is None and seen["wrong"]


@pytest.mark.parametrize("typed", ["din[*]", "din[15:0]", "din[3]", " din [3]"])
def test_a_name_with_bits_says_what_to_type(tmp_path: Path, typed: str) -> None:
    service, project = make(tmp_path)
    for part, value, said in (("constraints", {"ioDelays": {typed: TIMES["din"]}}, "The times are"),
                              ("cdc", {"inputDomains": {typed: "clk"}}, "The clock is")):
        descriptor = {**project.descriptor, "digitalVerification": {part: value}}
        with pytest.raises(ProjectError) as refused:
            service._validate(descriptor)
        assert str(refused.value).endswith(
            f'Write "din" in place of "{typed}". {said} for the whole port with all its bits.')


def test_min_above_max_names_the_port(tmp_path: Path) -> None:
    service, project = make(tmp_path)
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["digitalVerification"]["constraints"]["ioDelays"]["din"] = {"minNs": 3, "maxNs": 2}
    with pytest.raises(ProjectError, match="for din: min is larger than max"):
        service._validate(descriptor)
