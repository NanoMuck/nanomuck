"""The wires behind the pins with too slow edges or too much load (nanomuckd/wire_load.py)."""

import json
from pathlib import Path

import pytest
from nanomuckd import wire_load

NETLIST = """module top (clk, go, din, q);
  input clk;
  input go;
  input [1:0] din;
  output q;
  wire \\IR[27] , \\IR[28] , \\GPR[3][0] , _0002_, _10_, _11_, net7;
  /* sky130_fd_sc_hd__inv_1 not_a_cell (.A(clk), .Y(_10_)); */
  sky130_fd_sc_hd__dfxtp_2 _01_ (.CLK(clk), .D(_10_), .Q(\\IR[27] ));
  sky130_fd_sc_hd__dfxtp_2 _02_ (.CLK(clk), .D(_10_), .Q(\\IR[28] ));
  sky130_fd_sc_hd__dfxtp_2 \\GPR[3][0]$_DFF_P_  (.CLK(clk), .D(_10_), .Q(\\GPR[3][0] ));
  sky130_fd_sc_hd__dfxtp_2 _03_ (.CLK(clk), .D(_10_), .Q(_0002_));
  sky130_fd_sc_hd__or4_2 _20_ (.A(\\IR[27] ), .B(\\IR[28] ), .C(\\GPR[3][0] ), .D(_0002_),
    .X(_10_));
  sky130_fd_sc_hd__buf_1 _21_ (.A(_10_), .X(_11_));
  sky130_fd_sc_hd__mux2_1 _22_ (.A0(_10_), .A1(go), .S(_11_), .X(net7));
  sky130_fd_sc_hd__dfxtp_2 _04_ (.CLK(clk), .D(net7), .Q(q));
endmodule
"""


def report(slew: list[tuple[str, float, float]], cap: list[tuple[str, float, float]]) -> str:
    def table(rows: list[tuple[str, float, float]]) -> str:
        return "".join(f"{pin:<40}{limit:>9.6f}{value:>12.6f}{limit - value:>12.6f} (VIOLATED)\n"
                       for pin, limit, value in rows)
    line = "=" * 76
    return (f"{line}\nreport_checks -unconstrained\n{line}\n"
            f"max slew\n\nPin    Limit    Slew    Slack\n{'-' * 72}\n{table(slew)}\n"
            f"max slew violation count {len(slew)}\nmax fanout violation count 0\n"
            f"max cap violation count {len(cap)}\n{line}\n"
            f"max capacitance\n\nPin    Limit    Cap    Slack\n{'-' * 72}\n{table(cap)}\n"
            f"max cap violation count {len(cap)}\n{line}\n")


def build(tmp_path: Path, reports: dict[str, str], netlist: str | None = NETLIST) -> Path:
    run = tmp_path / "runs" / "asic-1"
    step = run / "57-openroad-stapostpnr"
    for corner, text in reports.items():
        (step / corner).mkdir(parents=True)
        (step / corner / "checks.rpt").write_text(text, encoding="utf-8")
    step.mkdir(parents=True, exist_ok=True)
    if netlist is not None:
        (run / "54-openroad-fillinsertion").mkdir(parents=True)
        (run / "54-openroad-fillinsertion" / "top.nl.v").write_text(netlist, encoding="utf-8")
        (step / "state_in.json").write_text(json.dumps(
            {"nl": "/tmp/flow/runs/asic-1/54-openroad-fillinsertion/top.nl.v"}), encoding="utf-8")
    return run


def test_many_pins_are_one_wire(tmp_path: Path) -> None:
    run = build(tmp_path, {
        "max_ss": report([("_01_/D", 1.5, 1.8), ("_02_/D", 1.5, 1.7), ("_20_/X", 1.5, 1.6)],
                         [("_20_/X", 0.2, 0.25)]),
        "nom_tt": report([], [])})
    found = wire_load.overloaded(run)
    assert found is not None and found.unknown == {}
    wire, = found.wires
    assert (wire.net, wire.driver, wire.cell) == ("_10_", "_20_", "sky130_fd_sc_hd__or4_2")
    # The six cells that read it: four registers, the buffer and the multiplexer.
    assert wire.loads == 6
    assert {check: len(pins) for check, pins in wire.pins.items()} == {"max_slew": 3, "max_cap": 1}
    assert wire.worst["max_slew"] == (1.8, 1.5, "max_ss")


def test_a_wire_with_a_made_name_is_told_by_its_registers(tmp_path: Path) -> None:
    run = build(tmp_path, {"max_ss": report([("_01_/D", 1.5, 1.8)], [])})
    found = wire_load.overloaded(run)
    assert found is not None
    # _0002_ is a register too, but its name says nothing to a reader.
    assert found.wires[0].made_from == ["GPR", "IR[28:27]"]
    assert wire_load.sentence(found.wires[0]) == (
        "_10_ (made from GPR, IR[28:27]): the cell or4_2 drives 6 inputs")


def test_a_register_of_the_source_keeps_its_name(tmp_path: Path) -> None:
    run = build(tmp_path, {"max_ss": report([("_20_/A", 1.5, 1.8)], [])})
    found = wire_load.overloaded(run)
    assert found is not None
    assert wire_load.sentence(found.wires[0]) == "IR[27]: the cell dfxtp_2 drives 1 input"


def test_registers_stand_before_inputs(tmp_path: Path) -> None:
    run = build(tmp_path, {"max_ss": report([("_04_/D", 1.5, 1.8)], [])})
    found = wire_load.overloaded(run)
    assert found is not None
    assert found.wires[0].made_from == ["GPR", "IR[28:27]", "go"]


def test_the_select_input_of_a_multiplexer_drives_nothing(tmp_path: Path) -> None:
    run = build(tmp_path, {"max_ss": report([("_22_/S", 1.5, 1.8)], [])})
    found = wire_load.overloaded(run)
    assert found is not None
    assert found.wires[0].driver == "_21_"
    assert wire_load.is_output("sky130_fd_sc_hd__mux2_1", "S") is False
    assert wire_load.is_output("gf180mcu_fd_sc_mcu7t5v0__addf_1", "S") is True


def test_an_input_of_the_design_has_no_cell(tmp_path: Path) -> None:
    run = build(tmp_path, {"max_ss": report([("go", 1.5, 1.8), ("_22_/A1", 1.5, 1.9)], [])})
    found = wire_load.overloaded(run)
    assert found is not None
    wire, = found.wires
    assert wire_load.sentence(wire) == "go: an input of the design drives 1 input"


def test_the_pin_that_breaks_its_own_limit_most_counts(tmp_path: Path) -> None:
    run = build(tmp_path, {"max_ss": report([("_01_/D", 1.5, 1.6)], []),
                           "max_tt": report([("_01_/D", 0.75, 1.2)], [])})
    found = wire_load.overloaded(run)
    assert found is not None
    assert found.wires[0].worst["max_slew"] == (1.2, 0.75, "max_tt")


def test_the_worst_wire_is_first_and_unknown_pins_are_counted(tmp_path: Path) -> None:
    run = build(tmp_path, {"max_ss": report(
        [("_20_/A", 1.5, 1.6), ("_01_/D", 1.5, 2.4), ("gone/A", 1.5, 1.7)], [])})
    found = wire_load.overloaded(run)
    assert found is not None
    assert [wire.net for wire in found.wires] == ["_10_", "IR[27]"]
    assert found.unknown == {"max_slew": 1}


def test_only_the_wanted_check(tmp_path: Path) -> None:
    run = build(tmp_path, {"max_ss": report([("_01_/D", 1.5, 1.6)], [("_21_/X", 0.2, 0.3)])})
    found = wire_load.overloaded(run, ["max_cap"])
    assert found is not None
    assert [wire.net for wire in found.wires] == ["_11_"]


def test_nothing_over_a_limit(tmp_path: Path) -> None:
    found = wire_load.overloaded(build(tmp_path, {"max_ss": report([], [])}))
    assert found == wire_load.Overloaded()


@pytest.mark.parametrize("state", [None, "not json", '{"nl": 5}', "[]",
                                   '{"nl": "/tmp/flow/../top.nl.v"}', '{"nl": "/gone/top.nl.v"}'])
def test_without_its_netlist_nothing_is_claimed(tmp_path: Path, state: str | None) -> None:
    run = build(tmp_path, {"max_ss": report([("_01_/D", 1.5, 1.6)], [])}, netlist=None)
    if state is not None:
        (run / "57-openroad-stapostpnr" / "state_in.json").write_text(state, encoding="utf-8")
    assert wire_load.overloaded(run) is None


def test_bits_of_a_bus_are_joined() -> None:
    assert wire_load.short_names(["IR[31]", "IR[30]", "IR[28]", "zero", "GPR[1][4]", "GPR[2][4]"]
                                 ) == ["GPR", "zero", "IR[31:30]", "IR[28]"]


def test_a_buffer_of_a_repair_still_belongs_to_the_wire_before_it(tmp_path: Path) -> None:
    run = build(tmp_path, {"max_ss": report([("_22_/S", 1.5, 1.8), ("_01_/D", 1.5, 1.6)], [])})
    found = wire_load.overloaded(run)
    assert found is not None
    assert {wire.net: wire.root for wire in found.wires} == {"_11_": "_10_", "_10_": ""}
    assert found.wires[0].as_dict()["root"] == "_10_"
    assert found.wires[1].as_dict()["root"] is None


PADS = """module chip (clk_pad, a);
  inout clk_pad;
  input a;
  wire clk, ready, data;
  sky130_fd_io__top_gpiov2 clk_cell (.PAD(clk_pad), .IN(clk), .OUT(data));
  my_memory ram (.CLK(clk), .READY(ready));
  sky130_fd_sc_hd__buf_1 _1_ (.A(ready), .X(data));
  sky130_fd_sc_hd__inv_2 _2_ (.A(ready), .Y(_9_));
endmodule
"""


def test_the_pins_of_the_pad_ring_are_no_wires_of_the_core(tmp_path: Path) -> None:
    pins = [("clk_pad", 1.5, 3.0), ("clk_cell/OUT", 1.5, 2.9), ("_1_/X", 1.5, 1.6)]
    found = wire_load.overloaded(build(tmp_path, {"max_ss": report(pins, [])}, PADS))
    assert found is not None and found.unknown == {}
    assert [(wire.net, len(wire.pins["max_slew"])) for wire in found.wires] == [("data", 1)]


def test_a_block_that_drives_a_wire_is_not_called_an_input_of_the_design(tmp_path: Path) -> None:
    """The netlist does not say which pin of a memory is its output."""
    found = wire_load.overloaded(build(tmp_path, {"max_ss": report([("_1_/A", 1.5, 1.6)], [])},
                                       PADS))
    assert found is not None
    assert wire_load.sentence(found.wires[0]) == (
        "ready: a pad or a block drives it, and 3 pins of cells are on it")
