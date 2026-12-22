"""Which ports a timing file names, and whether they are the pins of a chip with pads."""

from __future__ import annotations

import pytest
from nanomuckd.constraints import chip_timing, port_names, sdc_template

PINS = ["clk_pad", "rst_n_pad", "led0_pad", "led1_pad"]


@pytest.mark.parametrize("text, names", [
    ("create_clock -name c -period 10 [get_ports clk]", {"clk"}),
    ("set_load 1 [get_ports {rst_n a0[*] b[3] c[7:0]}]", {"rst_n", "a0", "b", "c"}),
    ('set_load 1 [get_ports "x y"]\nset_load 2 [get_ports led[0]]', {"x", "y", "led"}),
    (r"set_load 1 [get_ports {led\[0\]}]", {"led"}),
    ("set_load 1 [get_ports {a \\\n    b}]", {"a", "b"}),
    ("set_load 1 [get_ports -quiet a]", {"a"}),
    ("# set_false_path -from [get_ports old]\nset_load 1 [get_ports a] ;# not [get_ports b]",
     {"a"}),
    # A variable beside get_ports does not matter, and -source is an option, not the command.
    ("create_clock -period $::env(CLOCK_PERIOD) [get_ports clk]", {"clk"}),
    ("create_generated_clock -name g -source [get_ports clk] -divide_by 2 [get_pins u/q]",
     {"clk"}),
])
def test_the_names_are_read(text: str, names: set[str]) -> None:
    assert port_names(text) == names


@pytest.mark.parametrize("text", [
    "", "# only a note", "set_input_delay 2 -clock c [all_inputs]",
    "create_clock -period 10 [get_ports $clk_port]", "set_load 1 [get_ports led*]",
    "set_load 1 [get_ports {a b?}]", "set_load 1 [get_ports [list a b]]",
    "set_load 1 [get_ports -filter {direction == in} *]",
    "set_load 1 [get_ports -regexp -quiet a]",
    "foreach name {a b} {\n  set_load 1 [get_ports a]\n}", "source other.sdc\n[get_ports a]",
    "if {$corner} { set_load 1 [get_ports a] }",
])
def test_more_tcl_than_names_cannot_be_compared(text: str) -> None:
    assert port_names(text) is None


def test_a_file_for_the_pins_of_the_chip_is_used_without_a_word() -> None:
    text = ("create_clock -name clk -period 10 [get_ports clk_pad]\n"
            "set_input_delay 2 -clock clk [get_ports {rst_n_pad}]\n")
    timing = chip_timing("constraints/chip.sdc", text, PINS)
    assert timing.used and timing.note is None


def test_a_file_for_the_inner_design_is_not_used_and_that_is_said() -> None:
    ports = {"clk": {"direction": "input", "width": 1}, "rst_n": {"direction": "input"},
             "led": {"direction": "output", "width": 2}}
    timing = chip_timing("constraints/top.sdc", sdc_template("top", ports, "clk", 10), PINS)
    assert not timing.used
    assert timing.note == (
        "constraints/top.sdc names clk, led, rst_n. The pins of the chip have other names: "
        "clk_pad, rst_n_pad, led0_pad, led1_pad. So the build does not use this file. It uses the "
        "clock and the I/O timing of Chip & pads.")
    assert timing.record == "generic (constraints/top.sdc does not name the pins of the chip)"


def test_long_lists_are_cut() -> None:
    text = "set_load 1 [get_ports {" + " ".join(f"p{index}" for index in range(9)) + "}]"
    note = chip_timing("a.sdc", text, [f"p{index}_pad" for index in range(9)]).note
    assert "names p0, p1, p2, p3 and 5 more." in note
    assert "p0_pad, p1_pad, p2_pad, p3_pad and 5 more." in note


def test_a_file_that_cannot_be_compared_is_used_and_that_is_said() -> None:
    timing = chip_timing("a.sdc", "create_clock -period 9 [get_ports $port]", PINS)
    assert timing.used and timing.note == (
        "The names in a.sdc could not be compared with the pins of the chip. The build uses the "
        "file as it is.")
