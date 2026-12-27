"""One clock, one place: the period in the settings and the one in a project's own timing file.

The file is the one of a customer's CPU on SKY130: its clock is written in line 3, and none of the
limits that the chip tools would have set themselves is in it.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from nanomuckd import timing_file
from nanomuckd.constraints import port_names, sdc_template
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectService
from nanomuckd.timing_check import clock_of

CPU = ("# Timing of the CPU\n# Clock definition - 100 MHz\n"
       "create_clock -name clk -period 10.000 [get_ports clk]\n\n"
       "set_clock_uncertainty 0.1 [get_clocks clk]\n"
       "set_input_delay -clock clk 2.0 [get_ports rst_n]\n"
       "set_output_delay -clock clk 2.0 [get_ports {led[*]}]\n")
SKY = {"flow": "librelane", "pdk": "sky130A", "scl": "sky130_fd_sc_hd",
       "sdc": "constraints/cpu.sdc"}


@pytest.fixture
def make(tmp_path: Path):
    def project(text: str = CPU, period: float | None = 10, **parts) -> ProjectInfo:
        path = tmp_path / "constraints" / "cpu.sdc"
        path.parent.mkdir(exist_ok=True)
        path.write_text(text, encoding="utf-8", newline="")
        asic = SKY | {"clock": {"port": "clk", "periodNs": period}} | parts.pop("asic", {})
        descriptor = {"schemaVersion": 1, "name": "cpu", "asic": asic, **parts,
                      "design": {"top": "cpu", "sources": [], "testbenches": []}}
        (tmp_path / "cpu.nanomuck").write_text(json.dumps(descriptor), encoding="utf-8")
        return ProjectInfo(root=str(tmp_path), descriptorPath=str(tmp_path / "cpu.nanomuck"),
                           descriptor=descriptor)
    return project


# ------------------------------------------------------------------------- the line of the clock


def test_only_the_number_changes_and_both_lines_are_shown() -> None:
    made = timing_file.change(CPU, 12.9)
    assert made["text"] == CPU.replace("10.000", "12.9")
    assert made["line"] == 3 and made["rows"] == [
        {"now": "create_clock -name clk -period 10.000 [get_ports clk]",
         "new": "create_clock -name clk -period 12.9 [get_ports clk]"}]
    assert made["outside"]   # the times outside the chip stay as they are, and that is said


@pytest.mark.parametrize("line, new", [
    ("create_clock -period 10 clk", "create_clock -period 8.5 clk"),
    ("create_clock [get_ports clk] -name c -period 10", "create_clock [get_ports clk] -name c "
                                                        "-period 8.5"),
    ("create_clock -period {10} [get_ports {clk}] ;# fast",
     "create_clock -period {8.5} [get_ports {clk}] ;# fast"),
    ("create_clock -name c \\\n  -period 1.0e1 \\\n  [get_ports clk]",
     "create_clock -name c \\\n  -period 8.5 \\\n  [get_ports clk]"),
    ("# create_clock -period 3 [get_ports old]\ncreate_clock -period 10 [get_ports clk]",
     "# create_clock -period 3 [get_ports old]\ncreate_clock -period 8.5 [get_ports clk]"),
])
def test_the_ways_a_plain_clock_is_written(line: str, new: str) -> None:
    assert timing_file.change(line + "\n", 8.5)["text"] == new + "\n"
    windows = timing_file.change(line.replace("\n", "\r\n"), 8.5)
    assert windows["text"] == new.replace("\n", "\r\n")   # the ends of the lines stay


def test_the_comment_of_nanomuck_above_the_line_moves_along() -> None:
    ports = {"clk": {"direction": "input", "width": 1}, "q": {"direction": "output", "width": 1}}
    text = sdc_template("top", ports, "clk", 10)
    made = timing_file.change(text, 12.5)
    assert "# Clock: 80 MHz on clk." in made["text"] and "100 MHz" not in made["text"]
    assert [row["new"] for row in made["rows"]] == [
        "create_clock -name clk -period 12.5 [get_ports clk]", "# Clock: 80 MHz on clk."]
    text = "# Clock: 100 MHz on clk.\ncreate_clock -period 10 clk\n"
    for period, said in ((0.8, "1.25 GHz"), (0.05, "far too fast for any chip here"),
                         (2000, "0.5 MHz"), (10, "100 MHz")):  # and from each one to the next
        text = timing_file.change(text, period)["text"]
        assert text == f"# Clock: {said} on clk.\ncreate_clock -period {period:g} clk\n"
    old = "# Clock: 1250 MHz on clk.\ncreate_clock -period 0.8 clk\n"  # of rc.9
    assert timing_file.change(old, 10)["text"].startswith("# Clock: 100 MHz on clk.")
    starter = "# The clock: one edge every 10 ns.\ncreate_clock -period 10 [get_ports clk]\n"
    assert "every 20 ns." in timing_file.change(starter, 20)["text"]
    sample = "# The clock: one edge every 10 ns, which is 100 MHz.\n" + starter.split("\n", 1)[1]
    assert "every 20 ns, which is 50 MHz." in timing_file.change(sample, 20)["text"]
    for period, said in ((0.8, "1.25 GHz"), (0.05, "far too fast for any chip here"),
                         (1000 / 999.96, "1 GHz"), (12.9, "77.52 MHz")):
        sample = timing_file.change(sample, period)["text"]
        assert f", which is {said}.\ncreate_clock " in sample
    # A comment that says something else already is the person's, not ours.
    odd = "# The clock: one edge every 7 ns.\ncreate_clock -period 10 [get_ports clk]\n"
    assert "every 7 ns." in timing_file.change(odd, 20)["text"]


@pytest.mark.parametrize("text, period, comments", [
    (CPU, 20, [{"line": 2, "said": "100 MHz"}]),
    ("# 10ns, that is 0.1 GHz\n\ncreate_clock -period 10 clk ;# = 100MHz\n", 8.5,
     [{"line": 3, "said": "100MHz"}]),                      # an empty line ends the comment above
    ("# 10ns,\n# that is 0.1 GHz\ncreate_clock -period 10 clk\n", 8.5,
     [{"line": 1, "said": "10ns"}, {"line": 2, "said": "0.1 GHz"}]),
    ("# 50 MHz later, 1100 MHz never\ncreate_clock -period 10 clk\n", 8.5, []),
    ("# Clock: 100 MHz on clk.\ncreate_clock -period 10 clk\n", 8.5, []),   # moves along
    (CPU, 10, []),
])
def test_a_comment_that_keeps_the_old_number_is_named(text, period, comments) -> None:
    """The person's own words are not changed, but nobody is left with a comment that is wrong."""
    made = timing_file.change(text, period)
    assert made["comments"] == comments
    for comment in comments:
        assert comment["said"] in made["text"].split("\n")[comment["line"] - 1]


@pytest.mark.parametrize("text, says", [
    ("create_clock -period $p [get_ports clk]\n", "is not a plain number"),
    ("create_clock -period [expr 1000/100] [get_ports clk]\n", "is not a plain number"),
    ('create_clock -period "$p" [get_ports clk]\n', "is not a plain number"),
    ("create_clock [get_ports clk]\n", "is not a plain number"),
    ("create_clock -period 4 [get_ports a]\ncreate_clock -period 8 [get_ports clk]\n",
     "It has 2 clocks, in lines 1 and 2."),
    ("create_clock -period 8 [get_ports clk]\ncreate_generated_clock -name g -divide_by 2 "
     "-source [get_ports clk] [get_pins u/q]\n", "another clock from this one, in line 2"),
    ("create_clock -period 8 -waveform {0 4} [get_ports clk]\n", "-waveform"),
    ("set_units -time ps\ncreate_clock -period 8000 [get_ports clk]\n", "its own units"),
    ("if {$fast} { create_clock -period 8 [get_ports clk] }\n", "a condition"),
    ("source more.sdc\ncreate_clock -period 8 [get_ports clk]\n", "another file"),
    ("# create_clock -period 8 [get_ports clk]\n", "No clock was found"),
])
def test_a_line_that_is_no_plain_number_is_left_to_the_person(text: str, says: str) -> None:
    assert timing_file.change(text, 12) is None
    assert says in timing_file.why_not(text)


@pytest.mark.parametrize("period", [0, -1, float("nan"), float("inf")])
def test_a_period_that_is_none_is_never_written(period: float) -> None:
    assert timing_file.change(CPU, period) is None


# ---------------------------------------------------------------------- which of the two counts


def test_the_two_clocks_are_told_with_the_one_that_counts(make) -> None:
    project = make(period=12.9)
    two = timing_file.two_clocks(project)
    assert two == {"settingsNs": 12.9, "fileNs": 10.0, "file": "constraints/cpu.sdc", "line": 3}
    row = timing_file.open_point(project)
    assert row["severity"] == "warning" and row["message"] == (
        "The clock stands in two places: the settings say 12.9 ns, constraints/cpu.sdc, line 3, "
        "says 10 ns.")
    assert "The layout and the timing checks take the file." in row["hint"]
    assert clock_of(project) == {"periodNs": 10.0, "source": "sdc", "file": "constraints/cpu.sdc",
                                 "line": 3}


@pytest.mark.parametrize("text, parts", [
    (CPU, {"period": 10}),
    (CPU, {"period": None}),
    (CPU.replace("10.000", "$::env(CLOCK_PERIOD)"), {"period": 12}),
    (CPU.replace("10.000", "$p"), {"period": 12}),                    # nobody knows it: no claim
    ("set_units -time ps\n" + CPU, {"period": 12}),
    ("if {$x} { set y 1 }\n" + CPU, {"period": 12}),
    ("create_clock -period 4 a\ncreate_clock -period 8 b\n", {"period": 12}),
    (CPU, {"period": 12, "asic": {"flow": "orfs"}}),                  # ASAP7 has its own file
    (CPU, {"period": 12, "chip": {"pins": [{"name": "clk"}, {"name": "rst_n"}]}}),
], ids=["equal", "no setting", "follows", "worked out", "units", "condition", "strange clocks",
        "asap7", "chip with pads"])
def test_nothing_is_said_when_the_two_are_equal_or_not_known(make, text, parts) -> None:
    project = make(text, **parts)
    assert timing_file.two_clocks(project) is None and timing_file.open_point(project) is None


def test_a_file_with_several_clocks_or_a_condition_says_so(make) -> None:
    """One of two clocks was named as the clock of the chip, a number in an "if" as certain."""
    two = "create_clock -period 4 [get_ports ref]\ncreate_clock -period 8 [get_ports clk]\n"
    found = timing_file.clock_source(make(two))
    assert (found["periodNs"], found["line"], found["clocks"]) == (8.0, 2, 2)
    maybe = timing_file.clock_source(make("if {1} {\ncreate_clock -period 4 [get_ports clk]\n}\n"))
    assert (maybe["periodNs"], maybe["line"]) == (None, 2) and "clocks" not in maybe
    assert timing_file.clock_source(make("set_units -time ps\n" + two))["periodNs"] is None


def test_a_chip_with_pads_takes_the_file_only_when_it_names_the_pads(make) -> None:
    chip = {"pins": [{"name": "clk"}, {"name": "rst_n"}, {"name": "led0"}]}
    assert clock_of(make(period=12, chip=chip))["source"] == "settings"
    pads = CPU.replace("clk]", "clk_pad]").replace("rst_n]", "rst_n_pad]").replace(
        "led[*]", "led0_pad")
    assert clock_of(make(pads, period=12, chip=chip))["source"] == "sdc"


# ------------------------------------------------------------------------------ for the window


def test_the_answer_for_the_window_uses_the_text_of_the_editor(make) -> None:
    project, projects = make(), ProjectService()
    open_text = CPU.replace("10.000", "11")   # typed, not saved
    said = timing_file.inspect(project, projects, open_text, 12)
    assert said["used"] and said["clock"]["periodNs"] == 11 and said["two"]["fileNs"] == 11
    assert said["change"]["text"] == CPU.replace("10.000", "12") and said["why"] is None
    saved = timing_file.inspect(project, projects, None, 12)
    assert saved["change"]["rows"][0]["now"].count("10.000") == 1 and saved["two"] is None


def test_the_answer_says_why_the_line_is_not_changed(make) -> None:
    said = timing_file.inspect(make(CPU.replace("10.000", "$p")), ProjectService(), None, 12)
    assert said["change"] is None and said["clock"]["line"] == 3
    assert said["why"] == "The period there is not a plain number."
    assert said["lineText"] == "create_clock -name clk -period $p [get_ports clk]"


def test_without_a_timing_file_the_settings_count_alone(make, tmp_path: Path) -> None:
    said = timing_file.inspect(make(asic={"sdc": None}), ProjectService(), None, 12)
    assert not said["used"] and said["change"] is None and said["limits"] == []
    assert said["clock"]["source"] == "settings"
    gone = make(asic={"sdc": "constraints/gone.sdc"})
    assert timing_file.inspect(gone, ProjectService(), None, 12)["change"] is None
    assert clock_of(gone) == {"periodNs": None, "source": "sdc", "line": None,
                              "file": "constraints/gone.sdc"}


# --------------------------------------------------------------------------------- the limits


def test_the_file_of_the_cpu_sets_none_of_the_usual_limits(make) -> None:
    rows = timing_file.limits(make(), CPU)
    assert [(row["id"], row["has"], row["usual"]) for row in rows] == [
        ("transition", False, "0.75 ns"), ("capacitance", False, "0.2 pF"),
        ("fanout", False, "10 inputs"), ("derate", False, "5 %"),
        ("driver", False, "sky130_fd_sc_hd__inv_2"), ("load", False, "0.03344 pF")]


def test_a_limit_counts_only_as_a_command_and_more_tcl_is_not_known(make) -> None:
    text = CPU + "# set_max_transition 0.75 [current_design]\nset_max_fanout 8 [current_design]\n"
    has = {row["id"]: row["has"] for row in timing_file.limits(make(), text)}
    assert has["fanout"] is True and has["transition"] is False
    more = {row["id"]: row["has"] for row in
            timing_file.limits(make(), text + "source more.sdc\n")}
    assert more["fanout"] is True and more["transition"] is None


def test_only_what_the_kit_names_is_missed(make) -> None:
    ihp = make(asic={"pdk": "ihp-sg13g2", "scl": "sg13g2_stdcell"})
    rows = {row["id"]: row["usual"] for row in timing_file.limits(ihp, CPU)}
    assert rows["driver"] == "sg13g2_buf_4" and not {"transition", "capacitance"} & set(rows)
    gf = make(asic={"pdk": "gf180mcuD", "scl": "gf180mcu_fd_sc_mcu7t5v0"})
    assert all(row["usual"] is None for row in timing_file.limits(gf, CPU))


# ------------------------------------------------------------------------------- the template

PORTS = {"clk": {"direction": "input", "width": 1}, "rst_n": {"direction": "input", "width": 1},
         "d": {"direction": "input", "width": 4}, "q": {"direction": "output", "width": 4}}


def test_the_new_file_for_a_known_process_sets_every_usual_limit(make) -> None:
    text = sdc_template("top", PORTS, "clk", 10, pdk="sky130A", scl="sky130_fd_sc_hd")
    for line in ("set_max_transition 0.75 [current_design]",
                 "set_max_capacitance 0.2 [current_design]", "set_max_fanout 10 [current_design]",
                 "set_driving_cell -lib_cell sky130_fd_sc_hd__inv_2 -pin Y "
                 "[get_ports {clk rst_n d[*]}]", "set_load 0.033442 [get_ports {q[*]}]"):
        assert text.count(line) == 1, line
    # A driving cell and a fixed edge for the same input would be two answers to one question.
    assert "set_input_transition" not in text
    assert all(row["has"] for row in timing_file.limits(make(), text))
    assert port_names(text) == {"clk", "rst_n", "d", "q"}
    assert timing_file.change(text, 12) is not None


def test_a_process_without_a_proven_value_gets_none() -> None:
    old = sdc_template("top", PORTS, "clk", 10)
    assert sdc_template("top", PORTS, "clk", 10, pdk="gf180mcuD", scl="x") == old
    assert "set_max_transition" not in old and "set_driving_cell" not in old
    ihp = sdc_template("top", PORTS, "clk", 10, pdk="ihp-sg13g2", scl="sg13g2_stdcell")
    assert "sg13g2_buf_4 -pin X" in ihp and "set_load 0.006 " in ihp
    assert "set_max_transition" not in ihp and "set_max_capacitance" not in ihp
