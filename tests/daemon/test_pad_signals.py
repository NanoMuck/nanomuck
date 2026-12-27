"""Which signal of the design each input pad of the wafer.space frame carries."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd import app as service
from nanomuckd.pad_signals import pad_signals
from nanomuckd.projects import ProjectService

CORE = """module chip_core #(parameter NUM_INPUT_PADS = 4, parameter NUM_BIDIR_PADS = 38,
  parameter NUM_ANALOG_PADS = 4)(
  input wire clk, input wire rst_n,
  input wire [NUM_INPUT_PADS-1:0] input_in, input wire [NUM_BIDIR_PADS-1:0] bidir_in,
  output wire [NUM_BIDIR_PADS-1:0] bidir_out);
%s
endmodule
"""


def carried(tmp_path: Path, body: str, more: str = "") -> dict[str, list[str]]:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Chip", "ws-chip")
    (Path(project.root) / "src" / "chip_core.sv").write_text(CORE % body + more, encoding="utf-8")
    return pad_signals(project, projects)


def test_the_window_gets_the_signal_of_each_input_pad(tmp_path: Path) -> None:
    client = TestClient(service.app)
    project = client.post("/api/v1/projects", json={
        "parentPath": str(tmp_path), "name": "Chip", "template": "ws-chip"}).json()
    status = client.get("/api/v1/targets/waferspace",
                        params={"descriptorPath": project["descriptorPath"]}).json()
    said = status["padSignals"]
    assert {pad for pad in status["pads"] if not pad.startswith("bidir_")} <= set(said)
    assert said["rst_n_PAD"] == ["rst_n"]
    assert said["input_PAD[0]"] == ["the code of chip_core"]  # if (input_in[0])
    assert said["input_PAD[1]"] == ["count"]
    # The wire _unused takes it, so that the check of the code is quiet about it.
    assert said["input_PAD[2]"] == []


def test_a_pad_for_both_ways_is_never_called_unused(tmp_path: Path) -> None:
    """No part reads it, but the circuit can drive it: the counter stands on these pads."""
    said = carried(tmp_path, "  assign bidir_out = {38{input_in[0]}};\n  wire rx = bidir_in[7];")
    assert {pad: read for pad, read in said.items() if pad.startswith("bidir_")} == {
        "bidir_PAD[7]": ["rx"]}
    assert said["input_PAD[1]"] == []  # this one can only be read


def test_a_part_and_its_pin_are_named(tmp_path: Path) -> None:
    said = carried(tmp_path, """
  localparam RX = 2;
  soc u_soc (.uart_rxd(input_in[RX]), .gpio_in(bidir_in[8:1]), .d({bidir_in[10:9], input_in[0]}),
             .up(bidir_in[12:11]));
  wire start = input_in[1];
  assign bidir_out = {38{start}};""", """
module soc(input uart_rxd, input [7:0] gpio_in, input [2:0] d, input [2:1] up); endmodule
""")
    assert said["input_PAD[2]"] == ["uart_rxd of u_soc"]
    assert said["bidir_PAD[1]"] == ["gpio_in[0] of u_soc"]
    assert said["bidir_PAD[8]"] == ["gpio_in[7] of u_soc"]
    assert said["bidir_PAD[9]"] == said["input_PAD[0]"] == ["d of u_soc"]
    assert said["bidir_PAD[11]"] == ["up of u_soc"]  # its first bit is not 0
    assert said["input_PAD[1]"] == ["start"]
    assert said["input_PAD[3]"] == [] and "bidir_PAD[0]" not in said


@pytest.mark.parametrize("body", [
    "  genvar i; generate for (i = 0; i < 4; i = i + 1) begin : g\n"
    "    sync u_sync (.d(input_in[i])); end endgenerate",
    "  always @(posedge clk) if (input_in[`FIRST]) seen <= 1;",
    "`ifdef OTHER_BOARD\n  assign bidir_out = {38{input_in[0]}};\n`endif",
    '  `include "body.svh"',
    "  `include `BODY",
    "  wire rx = `FIRST_PAD;",  # a header that stands before the module can define it
])
def test_what_is_not_told_apart_is_not_called_unused(tmp_path: Path, body: str) -> None:
    said = carried(tmp_path, body)
    assert not any(pad.startswith(("input_PAD", "bidir_PAD")) for pad in said)


@pytest.mark.parametrize("text, board", [
    ("`ifndef CORE_SV\n`define CORE_SV\n" + CORE % '  `include "body.svh"' + "`endif\n", ""),
    ("`ifdef BOARD\n" + CORE % "  wire rx = input_in[0];" + "`endif\n", "`define BOARD\n"),
], ids=["guard", "switched on in another file"])
def test_a_module_that_a_define_guards_is_not_told_apart_wrongly(tmp_path: Path, text: str,
                                                                 board: str) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Chip", "ws-chip")
    folder = Path(project.root) / "src"
    (folder / "chip_core.sv").write_text(text, encoding="utf-8")
    (folder / "board.v").write_text(board, encoding="utf-8")
    project.descriptor["design"]["sources"].insert(0, "src/board.v")
    assert [] not in pad_signals(project, projects).values()


def test_an_include_before_the_module_hides_nothing(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Chip", "ws-chip")
    core = Path(project.root) / "src" / "chip_core.sv"
    core.write_text('`include "sizes.svh"\n' + CORE % "  wire rx = input_in[0];\n"
                    + 'module other;\n  `include "body.svh"\nendmodule\n', encoding="utf-8")
    said = pad_signals(project, projects)
    assert (said["input_PAD[0]"], said["input_PAD[1]"]) == (["rx"], [])


@pytest.mark.parametrize("body, reader", [
    ("  wire _unused = &{input_in[0], 1'b0};", None),
    ("  wire _unused;\n  assign _unused = &{input_in[0], 1'b0};", None),
    ("  reg unused_q;\n  always @(posedge clk) begin if (rst_n) unused_q <= input_in[0]; end",
     None),
    ("  reg unused_seen;\n  always @(posedge clk) unused_seen <= input_in[0];\n"
     "  assign bidir_out[0] = unused_seen;", "unused_seen"),
    ("  wire [3:0] unused_n = input_in;\n  assign bidir_out[0] = (unused_n <= 3);", "unused_n[0]"),
    ("  wire unused_rx = input_in[0];\n  soc u_soc (.d(unused_rx));", "unused_rx"),
    ("  soc u_soc (.unused_pin(input_in[0]));", "unused_pin of u_soc"),
    # It chooses the light: a name that stands in an index left of the = is read there.
    ("  wire [2:0] unused_i = input_in[2:0];\n  reg [7:0] led;\n"
     "  always @* begin led = 0; led[unused_i] = 1'b1; end\n  assign bidir_out[7:0] = led;",
     "unused_i[0]"),
    ("  wire [2:0] unused_i = input_in[2:0];\n  reg [7:0] led;\n"
     "  always @(posedge clk) led[unused_i +: 1] <= 1'b1;", "unused_i[0]"),
    ("  wire [2:0] unused_i;\n  assign unused_i[2:0] = input_in[2:0];", None),
])
def test_only_a_signal_that_nothing_reads_is_unused(tmp_path: Path, body: str,
                                                    reader: str | None) -> None:
    """The name alone is no proof: this signal can drive an output all the same."""
    assert carried(tmp_path, body)["input_PAD[0]"] == ([reader] if reader else [])


def test_a_design_without_its_core_says_nothing(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Chip", "ws-chip")
    (Path(project.root) / "src" / "chip_core.sv").write_text("module other; endmodule",
                                                             encoding="utf-8")
    assert pad_signals(project, projects) == {}
