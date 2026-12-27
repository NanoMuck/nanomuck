"""What is said about a circuit that can be simulated, but not as the person thinks."""

from __future__ import annotations

import pytest
from nanomuckd.adapters.spice_hints import low_supply, open_nodes

SKY, GF, IHP = "sky130_fd_pr__{}fet_g5v0d10v5", "{}fet_06v0", "sg13_hv_{}mos"
CIRCUIT = "* an inverter\n{}\nVin in 0 PULSE(0 {} 0 1n 1n 5n 10n)\nXM1 out in 0 0 {} w=1 l=0.5\n"


def circuit(part: str, supply: str = "1.8", swing: str = "1.8") -> str:
    return CIRCUIT.format(f"Vdd vdd 0 {supply}", swing, part)


@pytest.mark.parametrize(("part", "supply", "told"), [
    (SKY.format("n"), "1.8", "XM1 is a 5 V transistor (sky130_fd_pr__nfet_g5v0d10v5), but no "
     "source of this circuit gives more than 1.8 V. With so little it switches on late or not at "
     "all. If no point of the circuit goes higher, take sky130_fd_pr__nfet_01v8 for 1.8 V, or "
     "raise the supply."),
    (GF.format("p"), "dc 1.8", "XM1 is a 6 V transistor (pfet_06v0), but no source of this circuit "
     "gives more than 1.8 V. With so little it switches on late or not at all. If no point of the "
     "circuit goes higher, take pfet_03v3 for 3.3 V, or raise the supply."),
    (IHP.format("n"), "1200m", "XM1 is a 3.3 V transistor (sg13_hv_nmos), but no source of this "
     "circuit gives more than 1.2 V. With so little it switches on late or not at all. If no "
     "point of the circuit goes higher, take sg13_lv_nmos for 1.2 V, or raise the supply."),
    # Too much for the other transistor: only the supply can change.
    (SKY.format("n"), "2.4", "XM1 is a 5 V transistor (sky130_fd_pr__nfet_g5v0d10v5), but no "
     "source of this circuit gives more than 2.4 V. With so little it switches on late or not at "
     "all. Raise the supply."),
])
def test_a_transistor_for_a_high_voltage_at_a_low_one_is_named(part, supply, told) -> None:
    assert low_supply(circuit(part, supply, "1.2")) == told


@pytest.mark.parametrize("text", [
    circuit(SKY.format("n"), "5"), circuit(SKY.format("n"), "3.3"), circuit(GF.format("n"), "3.3"),
    circuit(IHP.format("n"), "1.8"),
    circuit(SKY.format("n"), "1.8", "5"),  # a source that goes higher
    circuit(SKY.format("n"), "{vdd}"), circuit(SKY.format("n"), "PWL(0 0 1u 5)"),  # not known
    circuit(SKY.format("n"), "0", "0"),
    circuit("sky130_fd_pr__nfet_01v8"),
    circuit(SKY.format("n")) + ".include supply.cir\n",
    circuit(SKY.format("n")) + "Eup high 0 vdd 0 3\n",
    circuit(SKY.format("n")) + "Vss vss 0 -1.8\n",  # 3.6 V between the two supplies
    circuit(SKY.format("n")) + "Vss 0 vss 1.8\n",
    circuit(SKY.format("n")) + "Vup high vdd 1.8\n",  # one on top of the other
    "* nothing with a source\nXM1 out in 0 0 nfet_06v0 w=1u l=0.6u\nI1 0 out 1u\n",
    # A current through a resistor and a coil that is switched make a voltage that no source shows.
    "* 5 V from a current\nI1 0 vdd 1m\nR1 vdd 0 5k\nVin in 0 1\n"
    f"XM1 vdd in 0 0 {SKY.format('n')} w=1 l=0.5\n",
    "* a boost converter: 1.8 V in, 5 V out\nVin in 0 1.8\nVg gate 0 PULSE(0 1.8 0 1n 1n 500n 1u)\n"
    f"L1 in sw 10u\nXM1 sw gate 0 0 {SKY.format('n')} w=100 l=0.5\nD1 sw out dmod\nC1 out 0 1u\n",
    circuit(SKY.format("n")) + "G1 0 high vdd 0 1m\nR1 high 0 5k\n",
    circuit(SKY.format("n")) + "F1 0 high Vdd 10\nR1 high 0 5k\n",
    # The supply stands in another file, whatever the first line is.
    f"* t\n.include supply.cir\nVin in 0 1.8\nXM1 out in 0 0 {SKY.format('n')} w=1 l=0.5\n",
    f".include supply.cir\nVin in 0 1.8\nXM1 out in 0 0 {SKY.format('n')} w=1 l=0.5\n",
    f"Vdd vdd 0 5\nVin in 0 1.8\nXM1 vdd in 0 0 {SKY.format('n')} w=1 l=0.5\n",
    circuit("nfet_06v0_nvt"),  # it switches on at about 0 V
])
def test_nothing_is_said_where_it_is_right_or_cannot_be_known(text: str) -> None:
    assert low_supply(text) is None


def test_the_first_letter_of_a_title_is_no_part() -> None:
    for title in ("Inverter for 5 V", "Level shifter", "boost of a signal"):
        assert "XM1 is a 5 V transistor" in low_supply(
            circuit(SKY.format("n")).replace("* an inverter", title)), title


@pytest.mark.parametrize("source", ["dc 1 ac 1", "SIN(0.9 0.9 1k)", "ac 1 0 dc 1.8", '"1.8"'])
def test_the_other_ways_to_write_a_source_are_read(source: str) -> None:
    assert "XM1 is a 5 V transistor" in low_supply(circuit(SKY.format("n"), source))


FLOATING = ("* c\nVin in 0 1\nR1 in out 1k\nC1 out net1 1n\nI1 0 NET1 1u\nX7 in out half\n"
            ".subckt half a b\nC1 a mid 1p\nC2 mid b 1p\n.ends\n")
WARNING = "Warning: singular matrix:  check node {}"
SOLVED = "Note: Starting dynamic gmin stepping\nNote: Dynamic gmin stepping completed\n"
TOLD = ("The simulator found nothing that holds the voltage of the node {}, so its curve and what "
        "depends on it can be wrong. Connect it. If it is open on purpose, put a large resistor "
        "from {} to 0 (ground), for example 1G.")
NET1 = TOLD.format("net1 (it is at C1 and I1)", "net1")


@pytest.mark.parametrize(("node", "told"), [
    ("net1", NET1), ("v(net1)", NET1),
    ("V(NET1)", TOLD.format("NET1 (it is at C1 and I1)", "NET1")),
    ("x7.mid", TOLD.format("mid in X7", "mid")), ("v(x7.mid)", TOLD.format("mid in X7", "mid")),
    ("far", TOLD.format("far", "far")),  # it stands in an included file
])
def test_a_node_that_nothing_holds_is_named_with_the_way_out(node: str, told: str) -> None:
    assert open_nodes([WARNING.format(node), SOLVED], FLOATING) == [told]


def test_a_sweep_says_it_once_and_not_for_each_of_its_points() -> None:
    point = [WARNING.format("net1"), SOLVED, "Note: No compatibility mode selected!"]
    assert open_nodes(point * 1000, FLOATING) == [NET1]


def test_a_node_is_named_once_and_no_more_than_three() -> None:
    """ngspice says it again at every step in time, and one entry can hold many lines."""
    said = "\n".join(WARNING.format(node) for node in ("net1", "a1", "NET1", "v(a1)", "a2", "a3"))
    hints = open_nodes([said, WARNING.format("a3")], FLOATING)
    assert [hint.split("node ")[1].split(" ")[0].rstrip(",") for hint in hints] == [
        "net1", "a1", "a2"]


@pytest.mark.parametrize("line", [
    "Note: Dynamic gmin stepping completed", "Circuit: * check node net1",
    # The current of a source in a loop, and a point inside a transistor: no node of the circuit.
    WARNING.format("v2#branch"), WARNING.format("m.xm1.m0#gate"),
])
def test_other_lines_of_the_log_say_nothing_about_a_node(line: str) -> None:
    assert open_nodes([line], FLOATING) == []


def test_the_first_line_is_a_part_behind_the_models_of_a_process() -> None:
    """Without them ngspice takes it for the title."""
    text = "C1 out net1 1n\nI1 0 net1 1u\nR1 out 0 1k\n"
    assert "(it is at C1 and I1)" in open_nodes([WARNING.format("net1")], text, 2)[0]
    assert "(it is at I1)" in open_nodes([WARNING.format("net1")], text)[0]
