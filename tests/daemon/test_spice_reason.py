"""What ngspice says about a circuit that it cannot simulate, in one sentence with its place."""

from __future__ import annotations

import pytest
from nanomuckd.adapters.spice_reason import refuse_unusable, spice_reason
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
     "could not find a valid modelname: M2 out in 0 0 nch w=1"),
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
