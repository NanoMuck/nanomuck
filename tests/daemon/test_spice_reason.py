"""What ngspice says about a circuit that it cannot simulate, in one sentence with its place."""

from __future__ import annotations

import pytest
from nanomuckd.adapters.spice_reason import (
    drawing_reason,
    lost_symbols,
    open_input,
    refuse_unusable,
    spice_reason,
)
from nanomuckd.adapters.spice_times import missed_wave, refuse_times
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.failures import Reason

FILE = "analog/mine.cir"
CIRCUIT = """\
* a circuit
Vin in 0 SIN(0 1 200)
R1 in out {rload}
.step param rv list 5k 10k 20k
XM1 out in 0 0
+ sky130_fd_pr__nfet_01v8 w=1 l=0.15
M2 out in 0 0 nch w=1
.include ../parts/amp.spice
.end
"""
LAST = "ERROR: fatal error in ngspice, exit(1)"


def said(*lines: str, text: str = CIRCUIT, header: int = 0, pdk: str | None = None) -> Reason:
    reason = spice_reason([*lines, LAST], text, FILE, header, pdk)
    assert reason is not None
    return reason


@pytest.mark.parametrize(("lines", "line", "message"), [
    # The line of the circuit stands between the place and the words, in some versions not.
    (("Error on line 4 or its substitute:", "  .step param rv list 5k 10k 20k",
      "unimplemented dot command '.step'"), 4, "ngspice does not know the command .step."),
    (("Error on line 4 or its substitute:", "unimplemented dot command '.step'"), 4,
     "ngspice does not know the command .step."),
    (("Error on line 7 or its substitute:", "  m2 out in 0 0 nch w=1",
      "could not find a valid modelname"), 7,
     "There is no transistor model nch: M2 out in 0 0 nch w=1"),
    # The number stands before or behind the words.
    (("Undefined parameter [rload]", "Netlist line no. 3"), 3,
     "The parameter rload is not defined: R1 in out {rload}"),
    (("Original line no.: 3, new internal line no.: 40:", "Undefined parameter [rload]",
      "Original line no.: 3, new internal line no.: 40:", "Cannot compute substitute"), 3,
     "The parameter rload is not defined: R1 in out {rload}"),
    (("Netlist line no. 3, new internal line no. 40:", "Cannot compute substitute"), 3,
     "Cannot compute substitute: R1 in out {rload}"),
    (("Error: unknown subckt: xm1 out in 0 0 sky130_fd_pr__nfet_01v8 w=1 l=0.15",), 5,
     "This transistor belongs to SKY130, and the project has no process."),
    (("Error: Could not find include file ../parts/amp.spice",), 8,
     "The file ../parts/amp.spice was not found."),
])
def test_known_spice_mistakes(lines: tuple[str, ...], line: int, message: str) -> None:
    reason = said("Note: No compatibility mode selected!", "Circuit: * a circuit", *lines)
    assert (reason.message, reason.file, reason.line) == (message, FILE, line)


def test_the_lines_before_the_circuit_do_not_count() -> None:
    reason = said("Error on line 6 or its substitute:", "unimplemented dot command '.step'",
                  header=2)
    assert reason.line == 4
    assert "Take the line out." in reason.hint


@pytest.mark.parametrize("lines", [
    # Line 4 of a model file, or of the commands behind the circuit: another line than ours.
    ("Error on line 4 or its substitute:", "  .model nch nmos level=99", "unknown model level"),
    ("Error on line 40 or its substitute:", "  .model nch nmos level=99", "unknown model level"),
])
def test_a_line_of_another_file_is_not_taken_for_one_of_the_circuit(lines) -> None:
    reason = said(*lines)
    assert (reason.file, reason.line) == (None, None)
    assert reason.message == "unknown model level: .model nch nmos level=99"


@pytest.mark.parametrize(("header", "line", "message"), [
    # The line of the circuit, whatever stands before it in ngspice's copy.
    (40, 3, "ngspice stopped at this line and did not say why: R1 in out {rload}"),
    # A line that the program wrote: no number would be true.
    (0, None, "ngspice stopped at one line and did not say why"),
])
def test_the_number_of_the_copy_is_never_shown(header, line, message) -> None:
    """The copy that ngspice gets is written by the program: its numbers are those of no file that
    the person knows."""
    for lines in (("Error on line 43 or its substitute:",),
                  ("Error on line 43 or its substitute:", LAST)):
        reason = said(*lines, header=header)
        assert (reason.message, reason.line) == (message, line)
        assert reason.file == (FILE if line else None)


@pytest.mark.parametrize(("printed", "message"), [
    ("Error: syntax error in line 43: unexpected end", "syntax error: unexpected end"),
    ("Error in line no. 43, bad bracket", "Error, bad bracket"),
    ("Error: bad function at line number 43", "bad function"),
    ("Error: a line of 43 words", "a line of 43 words"),
])
def test_other_words_lose_the_number_of_the_copy(printed: str, message: str) -> None:
    reason = said(printed, header=40)
    assert (reason.message, reason.file, reason.line) == (message, None, None)


def test_a_wrong_number_does_not_name_a_wrong_part() -> None:
    reason = said("Undefined parameter [rload]", "Netlist line no. 2")
    assert reason.line == 3
    reason = said("Error on line 2 or its substitute:", "  m2 out in 0 0 nch w=1",
                  "could not find a valid modelname")
    assert reason.line == 7


@pytest.mark.parametrize(("part", "pdk", "message"), [
    ("sky130_fd_pr__nfet_01v8", "gf180mcuD",
     "This transistor belongs to SKY130, the project is set to GF180MCU."),
    ("nfet_03v3", "sky130A", "This transistor belongs to GF180MCU, the project is set to SKY130."),
    ("sg13_lv_nmos", "sky130A",
     "This transistor belongs to IHP SG13G2, the project is set to SKY130."),
    ("sky130_fd_pr__res_high_po", "ihp-sg13g2",
     "This part belongs to SKY130, the project is set to IHP SG13G2."),
])
def test_a_part_of_another_process(part: str, pdk: str, message: str) -> None:
    text = f"* a circuit\nVin in 0 1\nXMN out in 0 0 {part} w=1 l=0.15\n"
    reason = said(f"Error: unknown subckt: xmn out in 0 0 {part} w=1 l=0.15", text=text, pdk=pdk)
    assert (reason.message, reason.file, reason.line) == (message, FILE, 3)
    assert reason.action == "settings.analog"


@pytest.mark.parametrize(("part", "pdk", "way", "message", "hint"), [
    ("XM1 out in 0 0 sky130_fd_pr__nfet_01v8 w=1u l=0.15u", "sky130A",
     "m.xm1.msky130_fd_pr__nfet_01v8 out in 0 0 sky130_fd_pr__nfet_01v8__model l= 1.5e-07",
     "XM1: the process has no transistor of this size, w=1u l=0.15u.", "w=1 l=0.15"),
    ("XM1 out in 0 0 nfet_03v3 w = 1 l = 0.28 nf=1", "gf180mcuD",
     "m.x7.xm1.m0 out in 0 0 nfet_03v3 w= 1.000000000000000e+00 l= 2.800000000000000e-01",
     "XM1: the process has no transistor of this size, w=1 l=0.28.", "w=1u l=0.28u"),
])
def test_a_size_that_the_process_does_not_have(part, pdk, way, message, hint) -> None:
    """ngspice names a line of the kit and forty digits of the size."""
    text = f"* a circuit\nVin in 0 1\n{part}\n"
    reason = said("Error on line 56 or its substitute:", f"  {way}",
                  "could not find a valid modelname", text=text, pdk=pdk, header=2)
    assert (reason.message, reason.file, reason.line) == (message, FILE, 3)
    assert hint in reason.hint


def test_a_part_that_no_file_has() -> None:
    text = "* a circuit\nXM1 out in 0 0 sky130_fd_pr__nfet_01v9 w=1\nX2 in out amp\n"
    for name, line in {"sky130_fd_pr__nfet_01v9": 2, "amp": 3}.items():
        part = text.splitlines()[line - 1]
        reason = said(f"Error: unknown subckt: {part.lower()}", text=text, pdk="sky130A")
        assert (reason.message, reason.line) == (
            f"There is no model or circuit {name}: {part}", line)
        assert reason.action is None


def test_an_unknown_signal_lists_those_of_the_circuit() -> None:
    text = "* c\nVin in 0 1\nR1 in out 1k\nX1 out b[0] vdd amp m=1\nM1 d g s b nch\n.end\n"
    reason = said("Error: no such vector ouut", "Error: no such vector ouut", text=text)
    assert reason.message == "There is no signal v(ouut)."
    assert reason.hint == ("Signals of this circuit: v(in), v(out), v(b[0]), v(vdd), v(d), v(g), "
                           "v(s), v(b).")
    assert (reason.file, reason.line, reason.action) == (None, None, "settings.analog")
    current = said("Error: no such vector vxx#branch", text=text)
    assert (current.message, current.hint) == (
        "There is no signal i(vxx).", "Currents of this circuit: i(Vin).")


def test_a_signal_that_the_circuit_has_is_not_called_unknown() -> None:
    """The run stopped, so no curve is there: the reason is another one."""
    stopped = 'doAnalyses: TRAN:  Timestep too small; time = 1e-09: trouble with node "out"'
    missing = "Error: no such vector out"
    text = "* c\nVin in 0 1\nR1 in out 1k\n"
    assert said(stopped, missing, text=text).message == (
        'The simulator found no solution: TRAN: Timestep too small; time = 1e-09: trouble with '
        'node "out"')
    assert said(missing, text=text).message == "The run gave no curve for v(out)."
    for name, called in {"Vin#branch": "i(Vin)", "v(out)": "v(out)", "i(vin)": "i(vin)"}.items():
        assert said(f"Error: no such vector {name}", text=text).message == (
            f"The run gave no curve for {called}.")


def test_the_first_line_is_a_part_only_behind_the_models_of_a_process() -> None:
    text = "R1 in out 1k\nVin in 0 1\n"
    reason = said("Error: no such vector out", text=text)
    assert reason.message == "There is no signal v(out)."
    assert reason.hint == "Signals of this circuit: v(in)."
    assert said("Error: no such vector out", text=text, header=2).message == (
        "The run gave no curve for v(out).")
    title = "R2R ladder DAC\nVin in 0 1\n"
    assert said("Error: no such vector x", text=title, header=2).hint == (
        "Signals of this circuit: v(in).")


@pytest.mark.parametrize(("lines", "message"), [
    (("KLU Matrix is empty",) * 9 + ("Error: no such vector in",),
     "No part of the circuit reached the simulator."),
    (("Error: bad syntax of line", "module lamp(input a);"),
     "bad syntax of line: module lamp(input a);"),
    (("PPerror: syntax error",), "PPerror: syntax error"),
    (("Warning: an error is likely", "Error: something new"), "something new"),
])
def test_other_words_of_the_simulator(lines: tuple[str, ...], message: str) -> None:
    assert said(*lines, text="* c\nVin in 0 1\n").message == message


# The words of ngspice about a node without a way to ground, in their order.
OPEN = ("Warning: singular matrix:  check node {}", "Note: Starting dynamic gmin stepping",
        "Trying gmin =   1.0000E-03 Warning: Dynamic gmin stepping failed",
        "Warning: source stepping failed", "Note: Transient op started")
FLOATING = "* c\nVin in 0 1\nR1 in out 1k\nC1 out net1 1p\nC2 net1 0 1p\nI1 0 net1 1u\n"


@pytest.mark.parametrize("end", [
    ("Transient op failed, timestep too small",),
    ("Error: Transient op failed, timestep too small",),
    ("doAnalyses: TRAN:  Timestep too small; initial timepoint: trouble with node \"net1\"",),
    ("Error: The operating point could not be simulated successfully.",),
    ("doAnalyses: iteration limit reached", "Error: no such vector out"),
    ("Error: no such vector out",),
    (),
])
def test_an_open_wire_is_named_with_the_way_out(end: tuple[str, ...]) -> None:
    reason = said(*(line.format("net1") for line in OPEN), *end, text=FLOATING)
    assert (reason.message, reason.file, reason.line) == (
        "The node net1 hangs in the air, so the simulator found no solution.", FILE, 4)
    assert reason.hint == ("It is at C1, C2 and I1. Connect it, or give it a way to ground, for "
                           "example a resistor of 1G from net1 to 0.")


def test_an_open_wire_in_a_block_is_named_with_the_block() -> None:
    half = ".subckt half a b\nC1 a mid 1p\nC2 mid b 1p\n.ends\n"
    other = ".subckt other a b\nx7 a b half\n.ends\n"  # its X7 is not the one of the way
    for text, line in (("* c\nVin in 0 1\nX7 in out half\n" + half, 3),
                       ("* c\n" + other + "X7 in out half\n" + half, 5)):
        reason = said(*(row.format("x7.mid") for row in OPEN),
                      "Transient op failed, timestep too small", text=text)
        assert (reason.message, reason.line) == (
            "The node mid in X7 hangs in the air, so the simulator found no solution.", line)
        assert reason.hint.startswith("Connect it, or give it a way to ground")


def test_sources_in_a_loop_are_no_open_wire() -> None:
    text = "* c\nV1 in 0 1\nV2 in 0 1\nR1 in 0 1k\n"
    reason = said(*(line.format("v2#branch") for line in OPEN),
                  "Transient op failed, timestep too small", text=text)
    assert (reason.message, reason.line) == (
        "V2 stands in a loop of only voltage sources or coils, so its current has no single "
        "value.", 3)
    assert reason.hint == ("Take a part out of the loop, or put a small resistor into it, for "
                           "example 1m.")


def test_an_open_wire_that_the_simulator_could_solve_is_not_the_reason() -> None:
    """The working point was found and the run went on: it stopped later for another reason."""
    late = 'doAnalyses: TRAN:  Timestep too small; time = 1e-06, timestep = 1e-18: trouble'
    reason = said(*(line.format("net1") for line in OPEN), late, text=FLOATING)
    assert reason.message.startswith("The simulator found no solution: TRAN: Timestep too small")
    reason = said(OPEN[0].format("net1"), "Error: something new", text=FLOATING)
    assert reason.message == "something new"


@pytest.mark.parametrize(("node", "message", "line"), [
    ("d1#internal", "The simulator found no solution at D1.", 6),
    ("m.xm1.msky130_fd_pr__nfet_01v8#gate", "The simulator found no solution at XM1.", 7),
    ("m.x2.xm3.msky130_fd_pr__nfet_01v8#dbody", "The simulator found no solution at XM3.", 3),
    ("q.x2.q1#base", "The simulator found no solution at X2.", 8),  # Q1 is there twice
    ("q.xa.xb#base", "The simulator found no solution at q.xa.xb.", None),
    ("q1#base", "The simulator found no solution at Q1.", 9),  # the one outside of every block
])
def test_a_point_inside_a_part_is_no_node_of_the_circuit(node: str, message: str, line) -> None:
    text = ("* c\n.subckt stage a\nXM3 a a 0 0 n\nQ1 a a 0 q\n.ends\nD1 out net1 dmod\n"
            "XM1 out in 0 0 sky130_fd_pr__nfet_01v8 w=1 l=0.15\nX2 out stage\nQ1 out in 0 q\n")
    reason = said(*(entry.format(node) for entry in OPEN),
                  "Transient op failed, timestep too small", text=text)
    assert (reason.message, reason.file, reason.line) == (message, FILE if line else None, line)
    assert reason.hint == "Look at its wires: one of them can hang in the air."


@pytest.mark.parametrize(("node", "message", "line"), [
    ("m.xm1.m0#gate", "The simulator found no solution at XM1.", 5),  # no block stands before it
    ("m.x2.xm1.m0#gate", "The simulator found no solution at X2.", 6),  # it can be either one
])
def test_a_part_with_its_name_also_in_a_block_is_told_by_the_way_to_it(
        node: str, message: str, line: int) -> None:
    text = ("* c\n.subckt stage a\nXM1 a a 0 0 n\n.ends\nXM1 out in 0 0 "
            "sky130_fd_pr__nfet_01v8 w=1 l=0.15\nX2 out stage\n")
    reason = said(*(entry.format(node) for entry in OPEN),
                  "Transient op failed, timestep too small", text=text)
    assert (reason.message, reason.file, reason.line) == (message, FILE, line)


@pytest.mark.parametrize(("node", "message", "line"), [
    ("m.x1.xm1.m0#gate", "The simulator found no solution at X1.", 6),  # amp is in another file
    ("m.x3.xm9.m0#gate", "The simulator found no solution at X3.", 7),  # XM9 is in another block
    ("m.x2.x4.xm9.m0#gate", "The simulator found no solution at XM9.", 13),
    ("m.xm1.m0#gate", "The simulator found no solution at XM1.", 5),  # M0 is a part of the model
])
def test_a_part_of_the_same_name_elsewhere_is_not_taken_for_the_one_on_the_way(
        node: str, message: str, line: int) -> None:
    text = ("* c\n.include amp.spice\nM0 a b 0 0 nmod w=1u l=1u\nR1 out 0 1k\n"
            "XM1 out in 0 0 nfet_03v3 w=1u l=0.28u\nX1 a b amp\nX3 a b amp\nX2 a b outer\n"
            ".subckt outer a b\nX4 a b inner\n.ends\n"
            ".subckt inner a b\nXM9 a b 0 0 nfet_03v3 w=1u l=0.28u\n.ends\n")
    reason = said(*(entry.format(node) for entry in OPEN),
                  "Transient op failed, timestep too small", text=text)
    assert (reason.message, reason.file, reason.line) == (message, FILE, line)


@pytest.mark.parametrize("solved", [
    "Note: Dynamic gmin stepping completed", "Note: True gmin stepping completed",
    "Note: Source stepping completed", "Note: Transient op finished successfully"])
def test_an_open_wire_is_not_blamed_when_the_solution_was_found(solved: str) -> None:
    """The run ended for another reason after it, for example because Linux ran out of memory."""
    text, lines = FLOATING, [line.format("net1") for line in OPEN]
    for end in (("Killed",), (), (lines[0], "Killed")):  # a later step in time can warn again
        assert spice_reason([*lines, solved, *end, LAST], text, FILE, 0, None) is None
    # What ngspice only began is no solution.
    assert "net1 hangs in the air" in said(*lines, "Note: Starting source stepping",
                                           text=text).message


MODEL = "* a circuit\nVdd vdd 0 1.8\n{}\n"


@pytest.mark.parametrize(("part", "pdk", "hint"), [
    ("M1 out in vdd vdd pmos W=1u L=0.15u", "sky130A",
     "A transistor of SKY130 is written with an X in front. Write this line in place of it: "
     "XM1 out in vdd vdd sky130_fd_pr__pfet_01v8 w=1 l=0.15"),
    ("M1 out in 0 0 sky130_fd_pr__nfet_01v8_lvt w=2 l=0.5 m=4", "sky130A",
     "A transistor of SKY130 is written with an X in front. Write this line in place of it: "
     "XM1 out in 0 0 sky130_fd_pr__nfet_01v8_lvt w=2 l=0.5 m=4"),
    # Shorter than the process can: the smallest length of it.
    ("M1 out in 0 0 nch w=1e-6 l=1.5e-7", "gf180mcuD",
     "A transistor of GF180MCU is written with an X in front. Write this line in place of it: "
     "XM1 out in 0 0 nfet_03v3 w=1u l=0.28u"),
    ("M1 out in 0 0 NMOS", "ihp-sg13g2",
     "A transistor of IHP SG13G2 is written with an X in front. Write this line in place of it: "
     "XM1 out in 0 0 sg13_lv_nmos w=0.15u l=0.13u"),
    ("M1 out in 0 0 mine w={wn} l=1u", "sky130A",
     "A transistor of SKY130 is written with an X in front, for example XM1 out in 0 0 "
     "sky130_fd_pr__nfet_01v8 w=0.42 l=0.15. For a p transistor: sky130_fd_pr__pfet_01v8."),
    # Only a name that says it tells n from p.
    ("M1 out in 0 0 power w=1u l=0.15u", "sky130A",
     "A transistor of SKY130 is written with an X in front, for example XM1 out in 0 0 "
     "sky130_fd_pr__nfet_01v8 w=0.42 l=0.15. For a p transistor: sky130_fd_pr__pfet_01v8."),
    ("M1 out in 0 0 new w=1u l=0.28u", "gf180mcuD",
     "A transistor of GF180MCU is written with an X in front, for example XM1 out in 0 0 "
     "nfet_03v3 w=0.22u l=0.28u. For a p transistor: pfet_03v3."),
    ("M1 out in vdd vdd P w=1u l=0.15u", "sky130A",
     "A transistor of SKY130 is written with an X in front. Write this line in place of it: "
     "XM1 out in vdd vdd sky130_fd_pr__pfet_01v8 w=1 l=0.15"),
    # Areas and edges have units that the process does not take, and nobody needs them here.
    ("M1 out in 0 0 nmos w=1u l=0.15u ad=0.3p pd=2.6u as = 0.3p ps=2.6u m=2", "sky130A",
     "A transistor of SKY130 is written with an X in front. Write this line in place of it: "
     "XM1 out in 0 0 sky130_fd_pr__nfet_01v8 w=1 l=0.15 m=2"),
    ("M1 out in 0 0 power", None,
     "Write a line .model power nmos into the circuit, or pmos for a p transistor, or include the "
     "file that holds the model. For a transistor of a process, choose the process first."),
    ("M1 out in vdd vdd pmos W=1u L=0.15u", None,
     "Write a line .model pmos pmos into the circuit, or include the file that holds the model. "
     "For a transistor of a process, choose the process first."),
    ("M1 out in 0 0 mine", None,
     "Write a line .model mine nmos into the circuit, or pmos for a p transistor, or include the "
     "file that holds the model. For a transistor of a process, choose the process first."),
])
def test_a_transistor_model_that_nobody_knows(part: str, pdk: str | None, hint: str) -> None:
    text, header = MODEL.format(part), 2 if pdk else 0
    for echo in ((f"  {part.lower()}",), ()):
        reason = said(f"Error on line {3 + header} or its substitute:", *echo,
                      "could not find a valid modelname", text=text, pdk=pdk, header=header)
        name = part.split()[5]
        assert (reason.message, reason.file, reason.line) == (
            f"There is no transistor model {name}: {part}", FILE, 3)
        assert reason.hint == hint


def test_a_model_of_the_circuit_that_has_no_such_size_is_not_called_missing() -> None:
    text = MODEL.format("M1 out in 0 0 nch w=1u l=9u") + ".model nch.1 nmos lmin=1u lmax=2u\n"
    reason = said("Error on line 3 or its substitute:", "  m1 out in 0 0 nch w=1u l=9u",
                  "could not find a valid modelname", text=text)
    assert reason.message == "The model nch has no transistor of this size, w=1u l=9u."
    assert (reason.line, reason.hint) == (3, "Check w and l, and their units.")


@pytest.mark.parametrize(("model", "hint"), [
    ("pmos", "sky130_fd_pr__pfet_01v8, in place of M1."),
    ("power", "sky130_fd_pr__nfet_01v8, in place of M1. For a p transistor: "
              "sky130_fd_pr__pfet_01v8."),
])
def test_a_drawn_transistor_without_a_model_is_changed_in_the_drawing(model, hint) -> None:
    line = f"M1 out in vdd vdd {model} w=1u l=0.15u m=1"
    reason = spice_reason(
        ["Error on line 3 or its substitute:", f"  {line.lower()}",
         "could not find a valid modelname", LAST], MODEL.format(line), "simulation.cir", 0,
        "sky130A", drawn=True)
    assert reason.hint == f"Take a transistor of SKY130 in the drawing, for example {hint}"


def test_the_last_line_is_never_the_reason() -> None:
    assert spice_reason(["Circuit: x", LAST], CIRCUIT, FILE, 0, None) is None
    assert spice_reason([], CIRCUIT, FILE, 0, None) is None


@pytest.mark.parametrize(("text", "line", "message"), [
    ("", None, "This circuit file has no parts."),
    ("* only a remark\n.end\n", None, "This circuit file has no parts."),
    ("// a lamp\nmodule lamp(input a, output b);\n  assign b = a;\nendmodule\n", None,
     "This is a Verilog file, not a circuit."),
    ("* c\nR1 in 0 1k\n.control\ntran 1u 1m\nQUIT\n.endc\n", 5,
     "The circuit file has its own .control part that ends the run, so there would be no curve."),
])
def test_what_cannot_be_simulated_is_said_before_the_run(text, line, message) -> None:
    with pytest.raises(SimulationFailed) as failure:
        refuse_unusable(text, FILE)
    reason = failure.value.reason
    assert (reason.message, reason.file, reason.line) == (message, FILE, line)


@pytest.mark.parametrize("text", [
    "module test of the amplifier\nR1 in 0 1k\n",  # a title
    ".include parts/amp.spice\n",
    "* c\nR1 in 0 1k\n.control\ntran 1u 1m\n.endc\n",
    "* c\nR1 in 0 1k\n.control\nif 1 > 2\n  quit\nend\n.endc\n",
    "* c\nR1 quit 0 1k\n* quit\n",
])
def test_a_circuit_that_works_is_not_refused(text: str) -> None:
    refuse_unusable(text, FILE)


def test_a_drawing_with_commands_that_end_the_run_is_named() -> None:
    with pytest.raises(SimulationFailed, match=r"^schematic/a.sch: The drawing has its own"):
        refuse_unusable("R1 in 0 1k\n.control\nexit\n.endc\n", "schematic/a.sch", drawn=True)


@pytest.mark.parametrize("text", [
    "* t\nV1 in 0 1\nR1 in out 1k\nC1 out 0 1n\n",
    "* t\nV1 in GND 1\nR1 in GND 1k\n",
    "* t\n.include parts.cir\nR1 in out 1k\n",  # the ground can stand in the other file
    "* t\nX1 in out half\n.subckt half a b\nR1 a 0 1k\n.ends\n",
])
def test_a_circuit_with_a_ground_is_run(text: str) -> None:
    refuse_unusable(text, FILE)


def test_a_circuit_without_a_ground_is_refused_with_the_way_out() -> None:
    """ngspice calls such a run good: every point stays near 0 V, whatever the source does."""
    text = 'V1 in net1 "PULSE(0 1 0 1u 1u 5m 10m)"\nR1 in out 1MEG m=1\nC1 out net1 1n m=1\n'
    for drawn, circuit, way in ((True, text, "Press GND above"), (False, "* t\n" + text, "name 0")):
        with pytest.raises(SimulationFailed, match="has no ground") as refused:
            refuse_unusable(circuit, FILE, drawn=drawn)
        assert way in refused.value.reason.hint


FAST = "* t\nVDD vdd 0 1.8\nVin in 0 {}\nR1 in out 1k\nC1 out 0 1p\n.end\n"
PRESET = (50e-6, 30e-3)  # the step and the stop time of a new analog project


@pytest.mark.parametrize(("source", "said", "way"), [
    ("PULSE(0 1.8 0 1n 1n 5n 10n)",
     "Vin repeats every 10 ns, so 0 to 30 ms would be 3 million periods. That can take hours and "
     "needs very much memory.",
     "Set the stop time to 100n and the step to 100p: that shows 10 periods."),
    ("dc 0 pulse ( 0 {vdd} 2ns 1n 1n 5n 10ns )",
     "Vin repeats every 10 ns, so 0 to 30 ms would be 3 million periods. That can take hours and "
     "needs very much memory.",
     "Set the stop time to 102n and the step to 102p: that shows 10 periods."),
    ("SIN(0.9 0.1 2.4G)",
     "Vin repeats every 416.7 ps, so 0 to 30 ms would be 72 million periods. That can take hours "
     "and needs very much memory.",
     "Set the stop time to 4.167n and the step to 4.167p: that shows 10 periods."),
])
def test_an_absurd_number_of_periods_is_said_before_the_run(source, said, way) -> None:
    with pytest.raises(SimulationFailed) as failure:
        refuse_times(FAST.format(source), FILE, *PRESET)
    reason = failure.value.reason
    assert (reason.message, reason.file, reason.line) == (said, FILE, 3)
    assert reason.hint == way and reason.action == "settings.analog"
    with pytest.raises(SimulationFailed) as failure:  # the lines of a drawing are seen by nobody
        refuse_times(FAST.format(f'"{source}"'), "schematic/a.sch", *PRESET, drawn=True)
    assert (failure.value.reason.message, failure.value.reason.line) == (said, None)


@pytest.mark.parametrize("source", [
    "PULSE(0 1.8 0 0 0 5u 100u)", "PULSE(0 1.8 0 0 0 95u 100u)", "PULSE 0 1.8 0 1n 0 5u 100u"])
def test_a_pulse_without_edges_is_not_shown_with_a_longer_step(source) -> None:
    """ngspice takes the step for an edge of 0. Measured: a pulse of 5 us in 100 us had the average
    of 1.0 V in place of 0.09 V, and one that is on for half the time never reached its 1.8 V."""
    with pytest.raises(SimulationFailed) as failure:
        refuse_times(FAST.format(source), FILE, *PRESET)
    reason = failure.value.reason
    assert (reason.file, reason.line, reason.action) == (FILE, 3, "settings.analog")
    assert reason.message == (
        "Vin has a rise or fall time of 0. ngspice takes the step for it, 50 us, and that is "
        "longer than the 5 us of its pulse: the curve would be wrong.")
    assert reason.hint == ("Write both times into PULSE, for example 50n, or set the step to 50n.")


@pytest.mark.parametrize(("source", "step", "stop"), [
    ("PULSE(0 1 0 1u 1u 5m 10m)", *PRESET),  # the sample of a new project
    ("PULSE(0 1.8 0 1n 1n 5u 100u)", *PRESET),  # ngspice finds edges that have a time
    ("PULSE(0 1.8 0 1n 1n 100n 200n)", *PRESET),  # 150,000 periods: long, but it comes to its end
    ("PULSE(0 1 0 0 0 5m 10m)", *PRESET),
    ("PULSE(0 1.8 0 0 0 5n 10n)", 1e-9, 1e-7),
    ("PULSE(0 1.8 0 1n 1n 5n 10n 20)", *PRESET),  # 20 pulses, then no more
    ("PULSE(0 1.8 1n)", *PRESET),  # one step that stays
    ("PULSE(0 1.8 0 1n 1n 5n)", *PRESET),  # once
    ("PULSE(0 1.8 0 1n 1n {width} {period})", *PRESET),  # nobody knows it here
    ("SIN(0 1 100k)", *PRESET),
    ("SIN(0 1 0)", *PRESET),
    ("SIN(0 1)", *PRESET),
    ("PWL(0 0 1n 1.8 2n 0)", *PRESET),
    ("1.8", *PRESET),
])
def test_a_time_that_works_is_not_refused(source, step, stop) -> None:
    refuse_times(FAST.format(source), FILE, step, stop)


def test_a_fast_source_in_a_block_that_nobody_may_use_is_no_reason() -> None:
    refuse_times("* t\nV1 in 0 1\nR1 in 0 1k\n.subckt clock a\nV1 a 0 PULSE(0 1 0 1p 1p 1n 2n)\n"
                 ".ends\n", FILE, *PRESET)


def test_a_sine_that_the_run_stepped_over_is_no_answer() -> None:
    """Measured: 0 to 1 ms in steps of 50 us gave a flat line of 60 points, and it succeeded."""
    text = FAST.format("SIN(0.9 0.9 100MEG)")
    missed = missed_wave(text, FILE, 1e-3, 60)
    assert missed.message == ("Vin repeats every 10 ns, but the run has only 60 points from 0 to "
                              "1 ms: the curve is wrong.")
    assert missed.hint == "Set the step to 200p. A stop time of 100n shows 10 periods."
    assert (missed.file, missed.line, missed.action) == (FILE, 3, "settings.analog")
    assert missed_wave(text, FILE, 1e-3, 60, drawn=True).line is None
    assert missed_wave(text, FILE, 1e-3, 200_000) is None  # ngspice followed it
    for source in ("SIN(0 1 100)", "SIN(0 0 100MEG)", "SIN(0 1 100MEG 2m)", "SIN(0 1 100MEG 0 1k)",
                   "SIN(0 1 {f})", "SIN 0 1", "PULSE(0 1 0 1n 1n 4n 10n)", "AC 1"):
        assert missed_wave(FAST.format(source), FILE, 1e-3, 60) is None, source


def test_a_wire_with_two_names_is_the_reason_not_what_follows_from_it() -> None:
    lines = ["-----------/work/schematic/adc.sch", "Warning: open net: out",
             "Error: undriven node: vin", "Error: Net shorted: in - vin"]
    reason = drawing_reason(lines, "schematic/adc.sch")
    assert (reason.message, reason.file) == ("One wire has two names: in and vin.",
                                             "schematic/adc.sch")
    assert reason.hint == "Remove one of the two labels, or part the wire between them."
    assert drawing_reason(lines[:3], "schematic/adc.sch") is None


def test_an_input_without_its_wire_is_named_by_its_part() -> None:
    """Xschem 3.4.6 on the SKY130 inverter without the wire to the gate of its p transistor: exit
    code 10, "undriven node: #net1", and a circuit all the same. The window showed the number."""
    circuit = ("** sch_path: /work/inv.sch\n**.subckt inv\nVin in 0 1.8\n"
               "XM_P out net1 vdd vdd sky130_fd_pr__pfet_01v8 L=0.15 W=1.0\n+ mult=1 m=1\n"
               "XM_N out in 0 0 sky130_fd_pr__nfet_01v8 L=0.15 W=0.42\nX3 y net2 amp\n"
               "R1 out net10 1k\n**.ends\n.end\n")
    drawing = ("C {sky130_fd_pr/pfet_01v8.sym} 400 -320 0 0 {name=M_P L=0.15}\n"
               "C {sky130_fd_pr/nfet_01v8.sym} 400 -200 0 0 {name=M_N\nL=0.15}\n"
               "C {amp.sym} 0 0 0 0 {name=X3}\n")

    def said(*wires: str) -> Reason | None:
        return open_input([f"Error: undriven node: {wire}" for wire in wires], "inv.sch", circuit,
                          drawing)
    one = said("#net1", "#net1")
    assert (one.message, one.file) == ("An input of M_P is not connected.", "inv.sch")
    assert one.hint == ("Open the drawing and connect it with a wire, or give it the same label "
                        "as the wire that drives it.")
    assert said("#net2").message == "An input of X3 is not connected."
    # Vin stands in a text block of the drawing: a drawn source would drive the wire.
    assert said("in").message == ("Xschem sees nothing that gives the wire in a voltage. The "
                                  "circuit has Vin there, but only as text.")
    assert said("in").hint.startswith("Draw Vin as a source")
    assert said("in", "#net1").message.endswith(
        "but only as text. Xschem sees no voltage for 1 more wire.")
    # Seen with the real Xschem 3.4.6: an E source that is drawn, with a control pin in the air.
    whole, sheet = circuit, drawing
    circuit += "E1 eo 0 net9 0 2\nE2 eo 0 ctl 0 2\n"
    drawing += "C {devices/vcvs.sym} 9 9 0 0 {name=E1 value=2}\n"
    assert said("#net9").message == "An input of E1 is not connected."
    # The control pin of an E source as text: it only listens.
    assert said("ctl").message == ("Xschem sees nothing that gives the wire ctl a voltage. "
                                   "It leads to E2.")
    circuit, drawing = whole.replace("Vin in", "H1 in"), sheet
    assert "The circuit has H1 there, but only as text." in said("in").message
    # Behind a resistor, or in an included file: it is not called an input.
    circuit = whole.replace("Vin in 0 1.8\n", "Vs a 0 1.8\nRs a in 50\n")
    assert said("in").message == ("Xschem sees nothing that gives the wire in a voltage. "
                                  "It leads to Rs, M_N.")
    assert said("in").hint.endswith("only as text or in an included file: draw it.")
    # A block of the sheet has a wire "in" and a "net1" of its own.
    block = ".subckt amp in out\nVmeas in n1 0\nXM1 out net1 0 0 nfet\n.ends\n"
    circuit = whole.replace("Vin in 0 1.8\n", "").replace(".end\n", block + ".end\n")
    assert said("in").message == ("Xschem sees nothing that gives the wire in a voltage. "
                                  "It leads to M_N.")
    assert said("#net1", "#net2", "in").message == (
        "An input of M_P is not connected. Xschem sees no voltage for 2 more wires.")
    # The same drawing as a block with pins: its own lines stand between .subckt and .ends.
    circuit = whole.replace("**.subckt inv", ".subckt inv in out").replace("**.ends", ".ends")
    assert "The circuit has Vin there" in said("in").message
    circuit = whole
    circuit, drawing = circuit.replace("X3 y", "XBUF y"), drawing.replace("name=X3", "name=BUF")
    assert said("#net2").message == "An input of BUF is not connected."  # a block, no source
    assert said("#net7").message == "An input is not connected."  # no circuit was written
    assert said() is None


def lost(*names: str, pdk: str | None = None) -> Reason | None:
    # Xschem 3.4.6 says each one three times.
    return lost_symbols([f"l_s_d(): Symbol not found: {name}" for name in names] * 3,
                        "schematic/rc.sch", pdk)


def test_symbols_that_xschem_did_not_find_are_named_once() -> None:
    one = lost("parts/my_res.sym", pdk="sky130A")
    assert one.message == ("Xschem did not find the symbol parts/my_res.sym in schematic/rc.sch. "
                           "What it stands for is missing in the circuit.")
    assert (one.file, one.hint) == ("schematic/rc.sch", "Put the symbol file into the project "
                                    "folder, or take another part.")
    several = lost("a.sym", "b.sym", "c.sym")
    assert several.message == ("Xschem did not find 3 symbols of schematic/rc.sch: a.sym, b.sym "
                               "and c.sym. What they stand for is missing in the circuit.")
    # A part of a process is only known when the settings name the process.
    assert several.hint.endswith("A part of a process is only found when Project settings, Analog "
                                 "simulation, name that process.")
    many = lost(*(f"p{number}.sym" for number in range(9)))
    assert "p0.sym, p1.sym, p2.sym, p3.sym, p4.sym and 4 more." in many.message


def test_the_folder_of_xschems_own_parts_is_the_cause_without_a_process() -> None:
    names = ("devices/vsource.sym", "devices/res.sym")
    assert lost(*names).hint == ("Without a process, Xschem finds its own parts by the short name. "
                                 "Write vsource.sym and not devices/vsource.sym in the source of "
                                 "the drawing.")
    assert "short name" not in lost(*names, pdk="sky130A").hint
    assert "short name" not in lost(*names, "mine.sym").hint


def test_a_symbol_that_brings_nothing_into_the_circuit_is_not_missed() -> None:
    assert lost("title.sym", "devices/launcher.sym", "noconn.sym") is None
    assert "2 symbols" not in lost("title.sym", "res.sym").message
    assert lost_symbols(["Symbol found: res.sym"], "x.sch", None) is None
