"""The slowest path of a timing step in the names of the source, and what it is made of.

The report and the netlist have the form that the real tools write, with a few gates of a small
design."""

from __future__ import annotations

from pathlib import Path

from nanomuckd import slow_path

ENDS = ("Startpoint: _19_ (rising edge-triggered flip-flop clocked by clk)\n"
        "Endpoint: _47_ (rising edge-triggered flip-flop clocked by clk)\n")
TABLE = """Path Group: clk
Path Type: max

Fanout         Cap        Slew       Delay        Time   Description
---------------------------------------------------------------------------------------------
                      0.150000    0.000000    0.000000   clock clk (rise edge)
                                  0.000000    0.000000   clock network delay (ideal)
"""
FIRST = """                      0.150000    0.000000    0.000000 ^ _19_/CLK (sky130_dfxtp_2)
   135    0.418162    3.248349    3.112516    3.112516 ^ _19_/Q (sky130_dfxtp_2)
                                                         one.weight[12] (net)
"""
GATE = """                      3.248349    0.000000    {at:.6f} ^ _{name}_/A2 (sky130_a22oi_2)
{fan:6d}    0.008400    0.428552    {ns:.6f}    {at:.6f} v _{name}_/Y (sky130_a22oi_2)
                                                         _{net}_ (net)
"""
LAST = """                                              12.000000   data arrival time

                      0.150000   10.000000   10.000000   clock clk (rise edge)
                                             12.000000   data required time
---------------------------------------------------------------------------------------------
                                             {slack:.6f}   slack (VIOLATED)
"""
NETLIST = rb"""module core(clk, sum);
  sky130_fd_sc_hd__dfxtp_2 _19_ (
    .CLK(clk),
    .D(_00001_),
    .Q(\one.weight[12] )
  );
  sky130_fd_sc_hd__dfxtp_2 _47_ (
    .CLK(clk),
    .D(_00129_),
    .Q(sum[7])
  );
  sky130_fd_sc_hd__dfxtp_2 _48_ (
    .CLK(clk),
    .D(_00130_),
    .Q(_00131_)
  );
endmodule
"""


def report(slack: float, ends: str = ENDS, first: str = FIRST, gates: int = 2, fan: int = 3,
           ns: float = 0.9) -> str:
    row = "".join(GATE.format(name=100 + one, net=200 + one, at=4 + one, fan=fan, ns=ns)
                  for one in range(gates))
    return ends + TABLE + first + row + LAST.format(slack=slack)


def test_a_path_is_said_in_the_names_of_the_source() -> None:
    """Both ends stood there as _19_ and _47_, names that the synthesis had made."""
    found = slow_path.parse(report(-2.0), NETLIST)
    assert found is not None
    assert slow_path.words(found, late=True) == (
        "The slowest path goes from the register one.weight[12] to the register sum[7], through 2 "
        "gates in a row. The signal one.weight[12] drives 135 inputs, which takes 3.1 ns. The "
        "build puts amplifiers there.")
    # What it is made of is no news for a path that is fast enough, or after the build did it.
    assert slow_path.words(found, late=False).endswith("through 2 gates in a row.")
    assert "amplifiers" not in slow_path.words(found, late=True, routed=True)


def test_a_register_that_the_source_does_not_name_gets_no_made_up_name() -> None:
    found = slow_path.parse(report(-2.0, ENDS.replace("_47_", "_48_"), gates=1), NETLIST)
    assert found is not None and found["to"] == "a register without a name of its own"
    below = slow_path.parse(report(-2.0, ENDS.replace("_47_", "u_core/_361_")), NETLIST)
    assert below is not None and below["to"] == "a register without a name of its own"
    # Without the netlist the report still has the wire behind the first register.
    found = slow_path.parse(report(-2.0, gates=1))
    assert found is not None
    assert slow_path.words(found, late=False) == (
        "The slowest path goes from the register one.weight[12] to a register without a name of "
        "its own, through 1 gate.")


def test_many_gates_in_a_row_and_the_time_outside_are_named() -> None:
    ends = ("Startpoint: push (input port clocked by wclk)\n"
            "Endpoint: full (output port clocked by wclk)\n")
    first = """                                  2.000000    2.000000 v input external delay
     1    0.004000    0.010000    0.020000    2.020000 v push (in)
                                                         push (net)
"""
    text = report(-2.0, ends, first, gates=12).replace(
        "   data required time", "   data required time\n"
        "                                 -2.000000    8.000000   output external delay", 1)
    found = slow_path.parse(text, NETLIST)
    assert found is not None
    assert slow_path.words(found, late=True) == (
        "The slowest path goes from the input push to the output full, through 12 gates in a row. "
        "So many gates usually come from a wide addition, a multiplication or many conditions in "
        "one clock period. 4 ns of the period belong to what is outside the chip (input and output "
        "delay).")


def test_several_signals_with_many_inputs_are_counted() -> None:
    found = slow_path.parse(report(-2.0, gates=1, fan=40, ns=0.8), NETLIST)
    assert found is not None
    assert ("2 signals on this path drive many inputs, up to 135, which takes 3.9 ns."
            in slow_path.words(found, late=True))


def test_the_path_with_the_smallest_slack_of_the_case_counts(tmp_path: Path) -> None:
    step, made = tmp_path / "12-openroad-staprepnr", tmp_path / "06-yosys-synthesis"
    (step / "slow").mkdir(parents=True)
    made.mkdir()
    (made / "core.nl.v").write_bytes(NETLIST)
    (step / "slow" / "max.rpt").write_text(
        report(1.5, ENDS.replace("_47_", "_48_")) + report(-2.0) + report(0.1), encoding="utf-8")
    found = slow_path.describe(step, "slow")
    assert found is not None and found["to"] == "the register sum[7]"
    assert slow_path.describe(step, "fast") is None
    (step / "slow" / "max.rpt").write_text("nothing\n", encoding="utf-8")
    assert slow_path.describe(step, "slow") is None


def test_the_clock_of_each_end_is_known() -> None:
    """With two clocks the next step is about the one that this path belongs to."""
    def clocks(start: str, end: str) -> list[str]:
        found = slow_path.parse(report(-2.0, f"Startpoint: _19_{start}\nEndpoint: _47_{end}\n"),
                                NETLIST)
        assert found is not None and found["to"] == "the register sum[7]"
        return found["clocks"]

    a, b = (f" (rising edge-triggered flip-flop clocked by {name})" for name in ("a_clk", "b_clk"))
    assert clocks(a, a) == ["a_clk"] and clocks(a, b) == ["a_clk", "b_clk"]
    assert clocks(a, " (recovery check against rising-edge clock b_clk)") == ["a_clk", "b_clk"]
    assert clocks(a, " (falling edge-triggered flip-flop clocked by a_clk')") == ["a_clk"]
    assert clocks("", "") == [] and clocks(" (clock source 'a_clk')", b) == ["b_clk"]


def test_an_end_that_is_a_pin_of_the_chip_is_known() -> None:
    first, last = ENDS.splitlines()
    push, full = "Startpoint: push (input port clocked by a)", "Endpoint: full (output port)"
    for lines, pins in (((first, last), {}), ((push, last), {"input": "push"}),
                        ((first, full), {"output": "full"}),
                        ((push, full), {"input": "push", "output": "full"})):
        found = slow_path.parse(report(-2.0, "\n".join(lines) + "\n"), NETLIST)
        assert found is not None and found["pins"] == pins


def test_a_long_name_with_its_words_in_the_next_line() -> None:
    """OpenSTA breaks such a line, and the page lost the word input."""
    port = "configuration_data_from_the_outside_world[31]"
    found = slow_path.parse(report(-2.0, f"Startpoint: {port}\n            (input port clocked by "
                                         "clk)\n" + ENDS.splitlines()[1] + "\n"), NETLIST)
    assert found is not None
    assert (found["from"], found["clocks"]) == (f"the input {port}", ["clk"])


def test_amplifiers_repair_a_report_only_when_every_late_path_is_wide(tmp_path: Path) -> None:
    step = tmp_path / "12-openroad-staprepnr"
    (step / "slow").mkdir(parents=True)
    narrow = FIRST.replace("   135", "     3")

    def enough(*paths: str) -> bool:
        (step / "slow" / "max.rpt").write_text("".join(paths), encoding="utf-8")
        return slow_path.amplifiers_are_enough(step, "slow")

    assert enough(report(-2.0), report(-3.1), report(0.0, first=narrow))
    assert not enough(report(-2.0), report(-0.1, first=narrow))
    assert not enough(report(-3.2))
    assert not enough("nothing\n") and not slow_path.amplifiers_are_enough(step, "fast")
