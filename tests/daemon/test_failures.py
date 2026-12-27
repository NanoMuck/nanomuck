"""One form of a failure, from the words of a tool to the window (nanomuckd/failures.py)."""

from __future__ import annotations

import re
from dataclasses import replace
from pathlib import Path

import pytest
from nanomuckd import failures
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.blocks import missing_files
from nanomuckd.failures import (
    REPORT_HINT,
    STOP_SAID,
    Reason,
    diagnostics,
    first_error,
    flow_reason,
    sentence,
)
from nanomuckd.flows import FlowFailed

FIXTURES = Path(__file__).parent / "fixtures" / "sim-events"
ENDED = "Verilator compilation failed with exit code 1"


@pytest.mark.parametrize(("reason", "said"), [
    (Reason("syntax error, unexpected end", "src/top.sv", 32),
     f"src/top.sv, line 32: syntax error, unexpected end. ({ENDED})"),
    (Reason("The circuit has no parts.", "analog/amp.cir"),
     f"analog/amp.cir: The circuit has no parts. ({ENDED})"),
    (Reason("The file src/a.sv is not in the folder.", "src/a.sv"),  # named already
     f"The file src/a.sv is not in the folder. ({ENDED})"),
    (Reason("No design was found!"), f"No design was found! ({ENDED})"),
    (None, ENDED),
])
def test_a_reason_keeps_the_tools_words_at_the_end(reason: Reason | None, said: str) -> None:
    assert sentence(reason, ENDED) == said
    assert sentence(reason, ENDED + ".") == (said if reason else ENDED + ".")


def test_a_reason_alone_is_a_sentence_with_its_place() -> None:
    assert sentence(Reason("This is no number: 1,5k", "analog/amp.cir", 3)) == (
        "analog/amp.cir, line 3: This is no number: 1,5k.")


@pytest.mark.parametrize("error", [SimulationFailed, FlowFailed])
def test_a_failure_carries_its_reason(error: type[Exception]) -> None:
    reason = Reason("syntax error", "src/top.sv", 32, hint="Look at line 31.", action="open.file")
    raised = error(sentence(reason, ENDED), reason=reason)
    assert raised.reason is reason and str(raised) == sentence(reason, ENDED)
    assert error(ENDED).reason is None and str(error(ENDED)) == ENDED
    assert failures.details(raised, stage="compile", tool="verilator", log="runs/a/job.json") == {
        "stage": "compile", "tool": "verilator", "category": "runtime",
        "message": sentence(reason, ENDED), "rawLogReference": "runs/a/job.json",
        "file": "src/top.sv", "line": 32, "hint": "Look at line 31.", "action": "open.file"}
    plain = failures.details(error(ENDED), stage="run", tool="verilator", category="unknown")
    assert plain["message"] == ENDED and plain["category"] == "unknown"
    assert {plain[name] for name in ("file", "line", "hint", "action", "rawLogReference")} == {None}


def test_a_reason_can_be_the_whole_message() -> None:
    assert str(SimulationFailed(reason=Reason("R1 has no value", "analog/amp.cir", 3))) == (
        "analog/amp.cir, line 3: R1 has no value.")


def test_the_place_is_read_back_from_a_record_and_a_damaged_one_is_no_failure() -> None:
    saved = failures.details(SimulationFailed(reason=Reason("Wrong", "a.cir", 3, hint="Look.")),
                             stage="run", tool="ngspice")
    assert failures.recorded({"errorDetails": saved}) == Reason(
        "a.cir, line 3: Wrong.", "a.cir", 3, hint="Look.")
    for nothing in ({}, {"errorDetails": None}, {"errorDetails": ["no", "record"]}):
        assert failures.recorded(nothing) == Reason("")
    edited = {"message": "Stopped", "file": 7, "line": "3", "hint": [], "action": {}}
    assert failures.recorded({"errorDetails": edited}) == Reason("Stopped")


def located(lines: list[str], names: tuple[str, ...] = ()) -> list[tuple]:
    return [(item.severity, item.message, item.file, item.line)
            for item in diagnostics(lines, names)]


BENCH = ("descriptor", "src/counter.sv", "tb/counter_tb.sv")
MISTAKE = "The Verilog text has a mistake here or just before: syntax error"


@pytest.mark.parametrize(("lines", "names", "expected"), [
    (["%Error: tb/counter_tb.sv:12:5: syntax error, unexpected endmodule"], (),
     [("error", f"{MISTAKE}, unexpected endmodule.", "tb/counter_tb.sv", 12)]),
    # A $fatal: its second line says nothing, but it knows the folder.
    (["[15] %Fatal: counter_tb.sv:31: Assertion failed in counter_tb: count mismatch: got 255",
      "%Error: tb/counter_tb.sv:31: Verilog $stop", "Aborting..."], (),
     [("error", "count mismatch: got 255", "tb/counter_tb.sv", 31)]),
    (["%Fatal: counter_tb.sv:31: Assertion failed in counter_tb: wrong"], BENCH,
     [("error", "wrong", "tb/counter_tb.sv", 31)]),
    (["%Fatal: counter_tb.sv:31: Assertion failed in counter_tb: wrong"],
     ("a/counter_tb.sv", "b/counter_tb.sv"), [("error", "wrong", "counter_tb.sv", 31)]),
    # What Verilator 5.020 printed in saved runs.
    (["%Error: src/light.sv:32:7: syntax error, unexpected end", "   32 |       end",
      "      |       ^~~", "%Error: src/light.sv:55:11: syntax error, unexpected default",
      "%Error: Cannot continue"], (),
     [("error", f"{MISTAKE}, unexpected end.", "src/light.sv", 32),
      ("error", f"{MISTAKE}, unexpected default.", "src/light.sv", 55)]),
    (["%Warning-UNOPTFLAT: src/watch.v:10:14: Signal unoptimizable: Circular logic: 'tb.carry'",
      "                    : ... In instance tb.dut", "%Error: Exiting due to 1 warning(s)"], (),
     [("warning", "Signal unoptimizable: Circular logic: 'tb.carry'", "src/watch.v", 10)]),
    (["%Error: src/dice.sv:12:5: Cannot find file containing module: 'debounce'",
      "%Error: src/dice.sv:12:5: This may be because there's no search path specified with "
      "-I<dir>.",
      "%Error: Exiting due to 2 error(s)"], (),
     [("error", "No file on the list has the module debounce.", "src/dice.sv", 12)]),
    # A data file is no source file, and a file of the tool is none of the project.
    (["%Warning: tb/golden.hex:0: $readmem file not found",
      "%Warning-X: /usr/share/verilator/include/verilated_std.sv:9:1: odd"], (), []),
    (["%Warning-WIDTH: my design/top level.sv:3:4: odd"], ("my design/top level.sv",),
     [("warning", "odd", "my design/top level.sv", 3)]),
    (["count.sv is fine", "Error: not a simulator's line", "%Error: in a.sv:3: words"], (), []),
])
def test_the_located_lines_are_those_of_the_overview(
        lines: list[str], names: tuple[str, ...], expected: list[tuple]) -> None:
    assert located(lines, names) == expected
    assert located(["\n".join(lines)], names) == expected  # one entry of the log with many lines


def test_a_line_that_comes_again_is_listed_once() -> None:
    line = "[10] %Error: counter_tb.sv:12: Assertion failed in tb: wrong"
    assert len(located([line, line, line.replace("wrong", "too late")], BENCH)) == 2


def test_a_stop_without_a_word_before_it_is_the_failure() -> None:
    """A warning of the compiler is no reason for a $stop."""
    found = located(["%Warning-WIDTH: src/counter.sv:3:4: odd",
                     "%Error: tb/counter_tb.sv:44: Verilog $stop"])
    assert [item[0] for item in found] == ["warning", "error"]
    assert found[1][2:] == ("tb/counter_tb.sv", 44)


@pytest.mark.parametrize(("name", "expected"), [
    ("icarus-fatal.txt", ("count mismatch at cycle 3: got 2", "tb/counter_tb.sv", 22)),
    ("icarus-fatal-bare.txt", ("FAIL: reset, got 3", "tb/tt_counter_tb.sv", 24)),   # printed before
    ("icarus-stop.txt", (STOP_SAID, "tb/counter_tb.sv", 44)),
    ("verilator-fatal.txt", ("count mismatch at cycle 3: got 2", "tb/counter_tb.sv", 22)),
    ("verilator-finish.txt", None),
])
def test_both_simulators_name_the_failing_line(name: str, expected: tuple | None) -> None:
    lines = (FIXTURES / name).read_text(encoding="utf-8").splitlines()
    assert located(lines) == ([("error", *expected)] if expected else [])


@pytest.mark.parametrize(("lines", "expected"), [
    # Icarus while it compiles. The second row follows from the first one.
    (["tb/counter_tb.sv:12: syntax error", "tb/counter_tb.sv:12: error: Invalid module item.",
      "I give up."],
     [("error", f"{MISTAKE}.", "tb/counter_tb.sv", 12)]),
    (["src/top.sv:4: error: Unknown module type: debounce", "2 error(s) during elaboration."],
     [("error", "No file on the list has the module debounce.", "src/top.sv", 4)]),
    (["src/top.sv:4: warning: Port 2 (q) of alu expects 8 bits, got 4."],
     [("warning", "The pin q of alu has 8 bits, and 4 are connected.", "src/top.sv", 4)]),
    (["src/top.sv:1: Include file defs.vh not found"],
     [("error", "Include file defs.vh not found", "src/top.sv", 1)]),
    (["src/top.sv:9: sorry: constant selects are not supported."],
     [("error", "constant selects are not supported.", "src/top.sv", 9)]),
    # What the test says itself, in both simulators.
    (["WARNING: tb/counter_tb.sv:20: slow start"],
     [("warning", "slow start", "tb/counter_tb.sv", 20)]),
    (["[20] %Warning: counter_tb.sv:20: Assertion failed in counter_tb: slow start"],
     [("warning", "slow start", "tb/counter_tb.sv", 20)]),
    # A data file that is not there is no warning, and a printed line is none either.
    (["WARNING: tb/counter_tb.sv:9: $readmemh: Unable to open golden.hex for reading."], []),
    (["12:30: starting", "tb/counter_tb.sv:12: passed", "note.txt:3: error: words"], []),
])
def test_the_lines_of_icarus_and_of_a_test(lines: list[str], expected: list[tuple]) -> None:
    assert located(lines, BENCH) == expected


@pytest.mark.parametrize(("lines", "expected"), [
    (["%Warning-WIDTH: src/a.sv:3:4: odd", "%Error: src/a.sv:32:7: syntax error, unexpected end",
      "%Error: src/a.sv:40:1: later", "%Error: Exiting due to 2 error(s)"],
     Reason(f"{MISTAKE}, unexpected end.", "src/a.sv", 32)),
    # The first one, also when only a later one names a file of the project.
    (["%Error: Specified --top-module 'chip' was not found in design.",
      "%Error: src/a.sv:3:4: later"],
     Reason("Specified --top-module 'chip' was not found in design.")),
    (['error: Unable to find the root module "chip" in the Verilog source.'],
     Reason('Unable to find the root module "chip" in the Verilog source.')),
    # A place outside the project stays in the words: nothing here can open it.
    (["%Error: /usr/share/verilator/include/std.sv:9:1: odd"],
     Reason("/usr/share/verilator/include/std.sv, line 9: odd")),
    (["%Error: tb/golden.hex:0: odd"], Reason("tb/golden.hex: odd")),
    # Words about the end of a tool are no reason.
    (["%Error: Cannot continue", "%Error: Exiting due to 1 warning(s)",
      "%Error: make -C /tmp/x-obj -f Vtb.mk -j 1 exited with 2",
      "%Error: Command Failed ulimit -s unlimited; exec /usr/bin/verilator_bin"], None),
    (["Aborting..."], None), ([], None),
    (["[55000] %Fatal: counter_tb.sv:22: Assertion failed in counter_tb: got 4",
      "%Error: tb/counter_tb.sv:22: Verilog $stop", "Aborting..."],
     Reason("got 4", "tb/counter_tb.sv", 22, REPORT_HINT.format("$fatal"))),
    (["ERROR: tb/counter_tb.sv:27: disabled counter changed", "       Time: 85  Scope: tb",
      "FATAL: tb/counter_tb.sv:44: stopped"],
     Reason("disabled counter changed", "tb/counter_tb.sv", 27,
            REPORT_HINT.format("$error or an assert"))),
    # A test may say these words itself: then it is a failure with a place like any other.
    (["%Fatal: tb/counter_tb.sv:9: Assertion failed in tb: $readmemh: golden.hex not found"],
     Reason("$readmemh: golden.hex not found", "tb/counter_tb.sv", 9,
            REPORT_HINT.format("$fatal"))),
    (["%Error: src/a.sv:3:4: This may be because there's no search path specified with -I<dir>."],
     Reason("This may be because there's no search path specified with -I<dir>.", "src/a.sv", 3)),
    (["x" * 5 + "%Error: is inside a line", f"%Error: src/a.sv:3:4: {'long ' * 200}"],
     Reason(("long " * 200)[:399] + "\u2026", "src/a.sv", 3)),
])
def test_the_first_error_is_the_reason(lines: list[str], expected: Reason | None) -> None:
    assert first_error(lines, BENCH) == expected


def test_missing_files_are_named_with_the_way_to_repair_it() -> None:
    descriptor = {"design": {"sources": ["src/a.sv", "src/b.sv"], "testbenches": ["tb/c.sv"]},
                  "blocks": {"alu": {"sources": ["src/a.sv", "blocks/alu.sv"]}},
                  "target": {"blocks": [{"cell": "vref", "verilog": "layout/vref.v"}]}}
    one = missing_files(descriptor, ["src/a.sv"])
    assert sentence(one) == (
        "The file src/a.sv is on the project's list of files, but it is not in the folder.")
    assert (one.file, one.hint, one.action) == (
        "src/a.sv", "Put the file back, or take it off the list.", "settings.design")
    more = missing_files(descriptor, ["src/a.sv", "layout/vref.v", "src/b.sv", "tb/c.sv"])
    assert sentence(more) == ("The files src/a.sv, src/b.sv and tb/c.sv are on the project's list "
                              "of files, but they are not in the folder.")
    assert more.file == "src/a.sv"
    # Another list than the one of the design, a hardened block, and an own block.
    other = missing_files(descriptor, ["formal/x.sv"], "digitalVerification")
    assert other.action == "settings.digitalVerification"
    block = missing_files(descriptor, ["blocks/alu.sv"])
    assert block.message == ("The file blocks/alu.sv belongs to the block alu, but it is not in "
                             "the folder.") and block.action is None and block.file is None
    frame = missing_files(descriptor, ["layout/vref.v"])
    assert frame.message == ("The file layout/vref.v describes the own block vref, but it is not "
                             "in the folder.") and frame.action == "tools.waferspace"


FILES = {"rtl/bright.v": "1", "src/top.sv": "2", "level.mem": "3", "constraints/chip.sdc": "4"}
MORE_ROOM = "Give the chip more area."


@pytest.mark.parametrize(("line", "expected"), [
    ("rtl/bright.v:4: ERROR: Can not open file `level.mem` for \\$readmemh.",
     Reason("The data file level.mem was not found.", "rtl/bright.v", 4,
            hint="Add it in Project settings, RTL inputs, dependencies.")),
    ("/tmp/nanomuck-flow-asic-1/rtl/bright.v:9: ERROR: syntax error, unexpected TOK_ID",
     Reason("The Verilog text has a mistake here or just before: syntax error, unexpected TOK_ID",
            "rtl/bright.v", 9, hint="Often a ; is missing at the end of the line before.")),
    ("ERROR: Module `\\vref' referenced in module `\\top' in cell `\\u1' is not part of the "
     "design.",
     Reason("The module vref is used in top, but no file that the project uses holds it.",
            hint="Correct the name, or add its file in Project settings, RTL inputs, Circuit "
                 "files.")),
    ("ERROR: Module `\\adder' referenced in module `\\top' in cell `\\u1' does not have a port "
     "named 'cary'.",
     Reason("The module adder has no port cary, but top connects one in u1.",
            hint="Compare the names of the ports with the module.")),
    ("ERROR: Latch inferred for signal `\\top.\\y' from always_comb process "
     "`\\top.$proc$/x/src/top.sv:7$1'.",
     Reason("The signal y has no value in some case of its always_comb block.", "src/top.sv", 7,
            hint="Give it a value in every branch, for example at the start of the block.")),
    ("[ERROR PPL-0024] Number of IO pins (63) exceeds maximum number of available positions (52).",
     Reason("The pins do not fit: the design has 63, and the edges of the chip have room for 52.",
            hint=MORE_ROOM)),
    ("[ERROR GRT-0116] Global routing finished with congestion.",
     Reason("There is not enough room for all the wires.",
            hint="Lower the placement density, or give the chip more area.")),
    ("[ERROR PDN-0185] Insufficient width (20.0 um) to add straps on layer met5 in grid \"core\".",
     Reason("The chip area is too small for the power lines.", hint=MORE_ROOM)),
    ("ERROR: Re-definition of module `$abstract\\alu'!", Reason(
        "The module alu stands in two files. The chip build stops at this.", hint="Take one of the "
        "two files out of the list in Project settings, RTL inputs, Circuit files. The file itself "
        "stays in the project.")),
    ("ERROR: std::bad_alloc", Reason(
        "The PC did not have enough memory for this step.", hint="Close other programs and build "
        "again. If it happens again, set a lower Build thread limit under Build performance.")),
    ("[ERROR STA-0402] something else", Reason("something else")),
    # OpenSTA, which numbers its errors and names a file without its folder.
    ("Error 453: chip.sdc line 23, 'sky130_fd_sc_hd__inv_2' not found.",
     Reason("The timing file names the gate sky130_fd_sc_hd__inv_2, and the process of this chip "
            "has no such gate.", "constraints/chip.sdc", 23,
            hint="Search for Create timing constraints (SDC) from ports: it writes a new file for "
            "this process.")),
    ("Error 472: chip.sdc line 7, clock 'fast' not found.",
     Reason("chip.sdc line 7, clock 'fast' not found.", "constraints/chip.sdc", 7)),
    ("Error: base.sdc line 5, port clock not found",
     Reason("base.sdc line 5, port clock not found")),
])
def test_plain_words_for_known_build_errors(line: str, expected: Reason) -> None:
    text = ["Reading files.", "ERROR: an earlier one", line, "", "Error: step.tcl, 88 PDN-0185"]
    assert flow_reason(text, FILES) == (expected, 3)


def test_a_report_without_an_error_has_no_reason() -> None:
    assert flow_reason(["0 errors", "No ERROR here", "ERRORS: 0", "[INFO X-1] fine"], FILES) is None


def test_the_linter_of_the_build_names_its_first_error() -> None:
    text = ["%Error: /tmp/nanomuck-flow-asic-1/src/top.sv:3:4: Can't find definition of 'x'",
            "%Error: Exiting due to 1 error(s)"]
    assert flow_reason(text, FILES) == (Reason("Can't find definition of 'x'", "src/top.sv", 3), 1)


@pytest.mark.parametrize(("before", "said"), [
    ("  assign y = a & b", 1), ("  q <= q + 1  // up\n\n  // a note", 1),
    ("  wire [3:0] n [7:0]", 1), ("  if (up) begin : counting", None),
    ("  assign y = a & b;", None), ("  if (up) begin", None), ("  always @(posedge clk)", None),
    ("  else", None), ("  assign y = a &", None), ("endcase", None), ("`define WIDTH 8", None),
    ("  end : counting", None), ("", None),
])
def test_a_missing_semicolon_is_named(before: str, said: int | None) -> None:
    line = before.count("\n") + 2
    reason = Reason("syntax error, unexpected end", "rtl/a.v", line)
    hint = failures.semicolon_hint(reason, f"{before}\n  end\n")
    assert hint == (f"Often a ; is missing at the end of the line before (line {said})."
                    if said else None)


@pytest.mark.parametrize(("line", "word"), [
    ("  logic before;", "before"), ("  wire [3:0] do;", "do"),
    ("  logic clk, table, rst;", "table"), ("  enum logic {wait, run} state;", "wait"),
    ("  function [3:0] final(input a);", "final"),
    ("  input logic bit,", "bit"), ("  reg [7:0] priority = 0;  // the first", "priority"),
    ("module table (", "table"), ("  output logic soft", "soft"),
    ("  logic a, table [3:0];", "table"), ("  logic a, do[W[1]-1:0], b;", "do"),
])
def test_a_word_of_the_language_used_as_a_name_is_said(line: str, word: str) -> None:
    text = f"// logic a\n  logic clk\n{line}\n"
    reason = Reason(f"syntax error, unexpected {word}", "tb/a.sv", 3)
    assert failures.reserved_hint(reason, text) == (
        f"'{word}' is a word of the language. Choose another name.")
    longer = replace(reason, message=f"{reason.message}, expecting IDENTIFIER")
    assert failures.reserved_hint(longer, text)


@pytest.mark.parametrize(("line", "message"), [
    ("  assign y = a[3]", "syntax error, unexpected endmodule"),
    ("  if (a) y <= b[3] end", "syntax error, unexpected end"),
    ("  if (a) y <= b[3] else", "syntax error, unexpected else"),
    ("  logic a, input b;", "syntax error, unexpected input"),   # a place for another declaration
    ("  output reg q", "syntax error, unexpected reg"),
    ("  y = b[3] if (a) z = 1;", "syntax error, unexpected if"),
    ("  assign before = 1;", "syntax error, unexpected ="),
    ("  logic start;", "syntax error, unexpected IDENTIFIER"),
    ("  // logic before;", "syntax error, unexpected before"),
    ("  logic before;", "Signal is not used: before"),
    # A second declaration behind a comma: the word is its type, no name.
    ("  wire [7:0] sum, wire [7:0] diff;", "syntax error, unexpected wire"),
    ("  input [3:0] a, input [3:0] b;", "syntax error, unexpected input"),
    ("  logic a, logic [W[1]-1:0][3:0] b;", "syntax error, unexpected logic"),
    ("  parameter W = 8, localparam [3:0] X = 2;", "syntax error, unexpected localparam"),
])
def test_other_syntax_errors_name_no_word_of_the_language(line: str, message: str) -> None:
    assert failures.reserved_hint(Reason(message, "a.sv", 1), f"{line}\n") is None
    other = Reason("syntax error, unexpected before", "a.sv", 9)
    assert failures.reserved_hint(other, line) is None


def test_the_words_of_the_language_are_those_of_the_window() -> None:
    window = (Path(__file__).parents[2] / "app/src/ide/fileNames.ts").read_text(encoding="utf-8")
    words = re.search(r'const VERILOG = words\("([^"]+)"\s*\+ "([^"]+)"\)', window)
    assert words and set((words[1] + words[2]).split()) == failures.LANGUAGE_WORDS


def test_only_a_syntax_error_is_about_a_semicolon() -> None:
    text = "assign y = a\nassign z = b;\n"
    assert failures.semicolon_hint(Reason("Signal is not used", "a.v", 2), text) is None
    assert failures.semicolon_hint(Reason("syntax error", "a.v"), text) is None
    assert failures.semicolon_hint(Reason("syntax error", "a.v", 99), text) is None
