"""Which lines of a design a test reached (nanomuckd/reached.py). The files of fixtures/reached come
from Verilator 5.020: the counter with its own test, and with one that stops at a $fatal and never
sets enable. counter.txt is what Verilator's own reader says about the second. early.sv is a design
with ways out of a block, and early.dat what it counted there with a test that uses all of it but
the last way of the last "if"."""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from nanomuckd import reached
from nanomuckd.models import Job
from nanomuckd.projects import ProjectService
from test_tests_row import NAMES, PASS, ThreeTests

FIXTURES = Path(__file__).parent / "fixtures" / "reached"


def record(file: str, line: int, what: str = "block", times: int = 1, lines: str | None = None,
           column: int = 3, module: str = "counter", place: str = "TOP.tb.dut") -> str:
    page = "v_branch" if what in {"if", "else"} else "v_line"
    fields = {"f": file, "l": line, "n": column, "page": f"{page}/{module}", "o": what,
              **({"S": lines} if lines else {}), "h": place}
    text = "".join(f"\x01{name}\x02{value}" for name, value in fields.items())
    return f"C '{text}' {times}"


class Design:
    """A project with a run folder, whose counts the test writes."""

    def __init__(self, folder: Path, sources: dict[str, str] | None = None) -> None:
        self.projects = ProjectService()
        self.project = self.projects.create(str(folder), "Counted", "counter")
        self.root = Path(self.project.root)
        for name, text in (sources or {}).items():
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8", newline="\n")
        if sources:
            self.project.descriptor["design"]["sources"] = [
                name for name in sources if name.endswith((".sv", ".v"))]
        self.run = self.root / ".wafersmith" / "runs" / "sim-0123456789ab"
        self.run.mkdir(parents=True)

    def says(self, *records: str, head: str = "# SystemC::Coverage-3") -> dict:
        (self.run / reached.COUNTS).write_bytes("\n".join([head, *records, ""]).encode())
        return self.finish()

    def real(self, name: str) -> dict:
        (self.run / reached.COUNTS).write_bytes((FIXTURES / name).read_bytes())
        return self.finish()

    def finish(self) -> dict:
        reached.finish(self.project, self.projects, self.run, "counter_tb")
        return json.loads((self.run / reached.REPORT).read_text(encoding="utf-8"))

    def file(self, *records: str) -> dict:
        (only,) = self.says(*records)["files"]
        return only

    def job(self, **more) -> Job:
        return Job(**{
            "id": self.run.name, "kind": "simulation", "projectRoot": str(self.root),
            "projectName": "Counted", "status": "succeeded", "runOptions": {"measure": True},
            "inputFingerprint": self.projects.input_fingerprint(self.project), **more})


@pytest.fixture
def design(tmp_path: Path) -> Design:
    return Design(tmp_path)


def of(tmp_path: Path, text: str, *records: str) -> dict:
    return Design(tmp_path, {"src/counter.sv": text}).file(*records)


def places(entries: list[dict]) -> list[tuple]:
    return [(one["line"], one["last"], *([one["missing"]] if "missing" in one else []))
            for one in entries]


# ------------------------------------------------------------------- the files of a real run


def test_the_counter_with_its_own_test(design: Design) -> None:
    assert design.real("counter.dat") == {
        "schemaVersion": 1, "tests": ["counter_tb"], "why": None, "nothingToCount": [],
        "files": [{"file": "src/counter.sv", "lines": 5, "reached": 5, "never": [], "partly": []}]}


def test_the_counter_with_a_test_that_never_enables_it(design: Design) -> None:
    assert design.real("counter-failed.dat")["files"] == [{
        "file": "src/counter.sv", "lines": 5, "reached": 4,
        "never": [{"module": "counter", "line": 15, "last": 15}],
        "partly": [{"module": "counter", "line": 14, "last": 14, "missing": "if"}]}]


def test_the_counted_lines_are_those_of_verilators_own_reader(design: Design) -> None:
    """It writes the greatest count of a line in front of it, and a % when that is small."""
    theirs = {}
    text = (FIXTURES / "counter.txt").read_text(encoding="utf-8").splitlines()
    for number, line in enumerate(text[1:], 1):   # a title stands first
        if found := re.match(r"[%~ ](\d{6}) ", line):
            theirs[number] = int(found[1])
    assert sorted(theirs) == [11, 12, 13, 14, 15], "the number of the line in counter.sv"
    said = design.real("counter-failed.dat")["files"][0]
    assert said["lines"] == len(theirs)
    assert [line for line, times in theirs.items() if not times] == [
        line for one in said["never"] for line in range(one["line"], one["last"] + 1)]


# ------------------------------------------------------------------------ what a count says


def test_a_line_is_reached_when_one_instance_or_one_variant_has_reached_it(design: Design) -> None:
    said = design.file(
        record("src/counter.sv", 11, times=4, lines="11", module="counter__W8", place="TOP.tb.a"),
        record("src/counter.sv", 11, times=0, lines="11", module="counter", place="TOP.tb.b"),
        record("src/counter.sv", 13, times=0, lines="13", module="counter__W8", place="TOP.tb.a"),
        record("src/counter.sv", 13, times=2, lines="13", module="counter__W16", place="TOP.tb.b"),
        record("src/counter.sv", 15, times=0, lines="15", module="counter", place="TOP.tb.a"),
        record("src/counter.sv", 15, times=0, lines="15", module="counter", place="TOP.tb.b"))
    assert (said["lines"], said["reached"], places(said["never"]), said["partly"]) == (
        3, 2, [(15, 15)], [])


def test_neighbours_are_one_entry_and_each_has_its_module(tmp_path: Path) -> None:
    text = "module a;\n\n\n\nendmodule\nmodule b;\n\n\n\nendmodule\n"
    said = of(tmp_path, text, record("src/counter.sv", 3, times=0, lines="3-5", module="a"),
              record("src/counter.sv", 6, times=0, lines="6,9", module="b"))
    assert [(one["module"], one["line"], one["last"]) for one in said["never"]] == [
        ("a", 3, 5), ("b", 6, 6), ("b", 9, 9)]


CHAIN = """\
module counter(input logic clk, a, b, c, output logic [1:0] q);
  always_ff @(posedge clk) begin
    if (a) begin
      q <= 0;
    end
    else if (b && (c || a)) // else if (c)
      q <= 1;
    else if (c)
      q <= 2;
  end
endmodule
"""


def chain(first: int, second: int, third: int, other: int) -> list[str]:
    return [record("src/counter.sv", 2, times=9, lines="2"),
            record("src/counter.sv", 3, "elsif", first, "3-4", 5),
            record("src/counter.sv", 6, "elsif", second, "6-7", 10),
            record("src/counter.sv", 8, "if", third, "8-9", 10),
            record("src/counter.sv", 8, "else", other, None, 11)]


@pytest.mark.parametrize("ends", ["end", "end : first"])
def test_a_condition_that_was_looked_at_is_not_called_never_reached(
        tmp_path: Path, ends: str) -> None:
    """The last way of the chain was taken, so all three conditions were looked at."""
    said = of(tmp_path, CHAIN.replace("    end\n", f"    {ends}\n"), *chain(0, 0, 5, 0))
    assert (said["lines"], said["reached"]) == (7, 5)
    assert places(said["never"]) == [(4, 4), (7, 7)]
    assert places(said["partly"]) == [(3, 3, "if"), (6, 6, "if"), (8, 8, "else")]


def test_behind_a_way_that_was_always_taken_nothing_was_reached(tmp_path: Path) -> None:
    said = of(tmp_path, CHAIN, *chain(9, 0, 0, 0))
    assert (said["lines"], said["reached"]) == (7, 3)
    assert (places(said["never"]), said["partly"]) == ([(6, 9)], [])


def test_the_number_says_nothing_about_a_condition_that_nobody_can_know(tmp_path: Path) -> None:
    """A macro hides where the first way ends, so the reader does not find what goes on there."""
    text = CHAIN.replace("if (a) begin", "if (a) `BEGIN")
    said = of(tmp_path, text, *chain(0, 0, 5, 0))
    assert (said["lines"], said["reached"]) == (6, 4)
    assert places(said["partly"]) == [(3, 3, "if"), (6, 6, "if"), (8, 8, "else")]


def test_an_if_on_one_line_is_partly_reached(design: Design) -> None:
    said = design.file(record("src/counter.sv", 12, "if", 0, "12", 5),
                       record("src/counter.sv", 12, "else", 3, None, 6),
                       record("src/counter.sv", 13, "if", 2, "13", 5),
                       record("src/counter.sv", 13, "else", 0, "14", 6))
    assert (said["lines"], said["reached"], places(said["never"])) == (3, 2, [(14, 14)])
    assert places(said["partly"]) == [(12, 12, "if"), (13, 13, "else")]


def test_a_case_that_never_came(design: Design) -> None:
    said = design.file(record("src/counter.sv", 12, "case", 0, "12-13"),
                       record("src/counter.sv", 14, "case", 0, "14", 5),
                       record("src/counter.sv", 14, "case", 3, "14", 25))
    assert places(said["never"]) == [(12, 13)] and places(said["partly"]) == [(14, 14, "case")]


def early(tmp_path: Path, **times: int) -> dict:
    """What the real counts of early.sv say. ``if_12=0``: this one of them is another number here,
    as it would be with a test that does not come there."""
    design = Design(tmp_path, {"src/early.sv": (FIXTURES / "early.sv").read_text(encoding="utf-8")})
    counts = (FIXTURES / "early.dat").read_text(encoding="utf-8")
    for name, number in times.items():
        what, line = name.split("_")
        counts, found = re.subn(
            rf"(src/early\.sv\x01l\x02{line}\x01.*\x01o\x02{what}\x01.*') \d+", rf"\g<1> {number}",
            counts)
        assert found == 1, name
    head, *records = counts.splitlines()
    (only,) = design.says(*records, head=head)["files"]
    return only


# Lines that ran, and that Verilator did not count: a way with a "return", a "break" and so on.
LEFT = [(13, 18, "left"), (24, 27, "left"), (36, 38, "left"), (53, 54, "left"), (61, 63, "left")]
LAST = (74, 74, "if")


def test_the_real_counts_of_code_that_is_left_early(tmp_path: Path) -> None:
    """Verilator counts at the end of a block, and a way out jumps over that. Only the last way of
    the last "if" was never used. This has no way out, and it stays."""
    said = early(tmp_path)
    assert (said["lines"], said["reached"], places(said["never"])) == (30, 29, [(75, 75)])
    assert places(said["partly"]) == [*LEFT, LAST]


@pytest.mark.parametrize(("times", "never", "left"), [
    # Of a function with a "return" the real count is that of its calls. Nobody calls it here, so
    # nothing in it ran.
    ({"block_12": 0, "else_13": 0}, [(12, 18)], LEFT[1:]),
    ({"block_22": 0, "case_29": 0}, [(22, 27), (29, 29)], [LEFT[0], *LEFT[2:]]),
    # A loop with a "continue", counted each time, too. It never began. The second way of the "if"
    # has no way out, so its count is sure: the condition was never false.
    ({"block_52": 0, "else_53": 0}, [(55, 55)], [
        *LEFT[:3], (52, 52, "part"), (53, 53, "else"), (54, 54, "left"), LEFT[4]]),
    # A process around the "disable" of its own block.
    ({"block_59": 0, "else_61": 0}, [(59, 60), (65, 65)], [
        *LEFT[:4], (61, 61, "else"), (62, 63, "left")]),
    # But a "break" jumps over the count of its loop: this one can have ended there each time.
    ({"block_35": 0, "else_36": 0}, [], [
        *LEFT[:2], (35, 35, "left"), (36, 36, "else"), (37, 38, "left"), *LEFT[3:]])])
def test_what_verilator_counts_in_any_case_is_never_reached_without_a_count(
        tmp_path: Path, times: dict, never: list, left: list) -> None:
    said = early(tmp_path, **times)
    assert places(said["never"]) == [*never, (75, 75)]
    assert places(said["partly"]) == [*left, LAST]


WAYS_OUT = """\
module counter(input logic [1:0] n, input logic off, output logic [3:0] y);
  function automatic logic [3:0] code(input logic [1:0] n, input logic off);
    if (off)
      return 4'h0;
    else
      y = 1;
    case (n)
      2'd0: return 4'h1;
      default: begin
        if (n[0]) y = 3;
        else return 4'h8;
      end
    endcase
  endfunction
  always_comb begin
    for (int i = 0; i < 4; i++)
      if (n[i]) begin
        y = i;
        break;
      end
      else if (off) y = 2;
  end
endmodule
"""


def test_code_that_was_left_early_is_not_called_never_reached(tmp_path: Path) -> None:
    """More forms than early.sv has. The records are written by hand after its real ones."""
    f = "src/counter.sv"
    said = of(tmp_path, WAYS_OUT, record(f, 2, times=40, lines="2,7", column=34),
              record(f, 3, "if", 0, "3-4", 5), record(f, 3, "else", 0, "6", 6),
              record(f, 8, "case", 0, "8", 11), record(f, 9, "case", 0, "9", 7),
              record(f, 10, "if", 0, "10", 9), record(f, 10, "else", 0, "11", 10),
              record(f, 15, times=40, lines="15-16"), record(f, 16, times=0, lines="16", column=5),
              record(f, 17, "elsif", 0, "17-19", 7), record(f, 21, "if", 0, "21", 12),
              record(f, 21, "else", 0, None, 13))
    # Lines 6 and 21 have no way out: nobody came there. Whether line 3 was asked is not known.
    assert places(said["never"]) == [(6, 6), (21, 21)]
    assert places(said["partly"]) == [
        (3, 3, "else"), (4, 4, "left"), (8, 9, "left"), (10, 10, "if"), (11, 11, "left"),
        (16, 19, "left")]
    assert (said["lines"], said["reached"]) == (6, 4)


def test_a_way_out_that_ends_before_the_block_does_changes_nothing(tmp_path: Path) -> None:
    """The break leaves the loop and not the way around it, and "disable fork" leaves nothing."""
    f = "src/counter.sv"
    text = """\
module counter(input logic go, input logic [3:0] n);
  always_comb begin
    if (go) begin
      for (int i = 0; i < 4; i++) if (n[i]) break;
      y = 1;
    end
  end
  initial begin
    disable fork;
    y = "return";   // break
  end
endmodule
"""
    said = of(tmp_path, text, record(f, 2, times=9, lines="2"),
              record(f, 3, "if", 0, "3-5", 5), record(f, 3, "else", 9, None, 6),
              record(f, 8, times=0, lines="8-10"))
    assert places(said["never"]) == [(4, 5), (8, 10)]
    assert places(said["partly"]) == [(3, 3, "if")]


@pytest.mark.parametrize(("loop", "never"), [
    ("for (int i = 0; i < 4; i++) begin : one\n  if (n[i]) disable one;", True),
    ("for (int i = 0; i < 4; i++) begin : one\n  if (n[i]) disable all;", False),
    ("while (go) begin\n  begin : one y = 2; end if (n[0]) disable one;", False),
    ("repeat (4) begin\n  if (n[0]) disable all.one;", False),
    ("repeat (4) begin\n  if (n[0]) continue;", True),
    ("while (go) begin\n  while (n[0]) begin y = 2; break; end", True),
    ("while (go) begin\n  if (n[0]) return;", False),
    # Verilator writes the body of this one twice. Nobody has looked where a "continue" goes.
    ("do begin\n  if (n[0]) continue;", False)])
def test_what_leaves_a_loop_and_what_only_ends_its_pass(
        tmp_path: Path, loop: str, never: bool) -> None:
    ends = "end while (go);" if loop.startswith("do") else "end"
    text = f"module counter;\ninitial begin : all\n{loop}\n  y = 1;\n{ends}\nend\nendmodule\n"
    said = of(tmp_path, text, record("src/counter.sv", 2, times=9, lines="2-3", column=1),
              record("src/counter.sv", 3, times=0, lines="5", column=1))
    assert (places(said["never"]), places(said["partly"])) == (
        ([(5, 5)], [(3, 3, "part")]) if never else ([], [(3, 3, "left"), (5, 5, "left")]))


def test_a_function_that_stopped_the_test_was_called(tmp_path: Path) -> None:
    """Its count stands at its end, and the test ended before that. The other way was used."""
    text = """\
module counter;
  function automatic int code(input int n);
    if (n == 0)
      return 1;
    $fatal(1, "n");
  endfunction
endmodule
"""
    said = of(tmp_path, text, record("src/counter.sv", 2, times=0, lines="2", column=26),
              record("src/counter.sv", 3, "if", 0, "3-4", 5),
              record("src/counter.sv", 3, "else", 2, None, 6))
    assert (said["never"], places(said["partly"])) == ([], [(2, 2, "end"), (3, 4, "left")])


MACROS = """\
`timescale 1ns/1ps
`define PLAIN(x) y = x;
{define}
module counter(input logic [1:0] n);
  function automatic int code(input logic [1:0] n);
    if (n == 1)
      {use}
    if (n == 2)
      `PLAIN(2)
    if (n == 3)
      `UNKNOWN(3)
  endfunction
endmodule
"""


@pytest.mark.parametrize(("define", "use"), [
    ("`define GIVE(x) return x;", "`GIVE(1)"),
    ("`define GIVE(x) begin \\\n  y = x; \\\n  return x; end", "`GIVE(1)"),
    ("`define GIVE(x) return x;\n`define CHECK(x) if (x) `GIVE(1)", "`CHECK(n[0])"),
    ('`include "give.svh"', "`GIVE(1)")])
def test_a_way_out_can_stand_in_a_macro(tmp_path: Path, define: str, use: str) -> None:
    text = MACROS.format(define=define, use=use)
    first = text[:text.index("    if (n == 1)")].count("\n") + 1
    design = Design(tmp_path, {"src/counter.sv": text, "src/give.svh": "`define GIVE(x) return x;"})
    ways = [way for line in (first, first + 2, first + 4) for way in (
        record("src/counter.sv", line, "if", 0, f"{line}-{line + 1}", 5),
        record("src/counter.sv", line, "else", 9, None, 6))]
    said = design.file(record("src/counter.sv", first - 1, times=9, lines=str(first - 1),
                              column=26), *ways)
    # What the unknown one holds nobody sees. Nearly every file uses one, so that says nothing.
    assert places(said["never"]) == [(first + 3, first + 3), (first + 5, first + 5)]
    assert places(said["partly"]) == [
        (first, first + 1, "left"), (first + 2, first + 2, "if"), (first + 4, first + 4, "if")]


def test_an_if_that_a_macro_writes_can_have_a_way_out(tmp_path: Path) -> None:
    """Behind a macro the columns of Verilator are those of its text and not those of the file."""
    text = ("`define CHECK(x) if (x) return 1;\nmodule counter;\n  function automatic int code();\n"
            "    {before}`CHECK(a)\n    y = 1;\n  endfunction\nendmodule\n")
    for number, before in enumerate(("", "y = 0; ")):
        folder = tmp_path / str(number)
        folder.mkdir()
        said = of(folder, text.format(before=before),
                  record("src/counter.sv", 3, times=9, lines="3,5", column=26),
                  record("src/counter.sv", 4, "if", 0, "4", 5 + 25 * number),
                  record("src/counter.sv", 4, "else", 9, None, 6 + 25 * number))
        assert (said["never"], places(said["partly"])) == ([], [(4, 4, "left")])


def test_a_case_with_the_name_of_a_macro_never_came(tmp_path: Path) -> None:
    """The place of its ":" is behind the text of the macro, and the way out stands elsewhere."""
    text = ("`define ADD 7'b0110011\nmodule counter(input logic [6:0] op);\n  always_comb\n"
            "    case (op)\n      `ADD: y = 1;\n      default: y = 2;\n    endcase\n"
            "  function int code(); return 1; endfunction\nendmodule\n")
    said = of(tmp_path, text, record("src/counter.sv", 3, times=9, lines="3-4"),
              record("src/counter.sv", 5, "case", 0, "5", 17),
              record("src/counter.sv", 6, "case", 9, "6", 7))
    assert (places(said["never"]), said["partly"]) == ([(5, 5)], [])


def test_a_macro_that_cannot_be_read_does_not_take_the_report_away(tmp_path: Path) -> None:
    design = Design(tmp_path, {"src/counter.sv": WAYS_OUT, "src/other.sv": "module other;\n"})
    (design.root / "src/other.sv").unlink()
    said = design.says(record("src/counter.sv", 15, times=0, lines="15"))
    assert said["why"] is None and places(said["files"][0]["never"]) == [(15, 15)]


def test_a_block_that_still_waited_was_not_never_reached(design: Design) -> None:
    """A block is counted at its end: one with a loop for ever never comes there."""
    said = design.file(record("src/counter.sv", 11, times=0, lines="11-13"),
                       record("src/counter.sv", 13, times=40, lines="13-14", column=5),
                       record("src/counter.sv", 16, times=0, lines="16-17"))
    assert places(said["never"]) == [(16, 17)]
    assert places(said["partly"]) == [(11, 13, "end")]
    assert (said["lines"], said["reached"]) == (4, 2)


# --------------------------------------------------------------------------- what is counted


def test_only_the_design_and_what_it_includes_counts(tmp_path: Path) -> None:
    design = Design(tmp_path, {
        "src/counter.sv": 'module counter;\n`include "../inc/steps.svh"\nendmodule\n',
        "inc/steps.svh": "always_comb x = 1;\n", "tb/only.svh": "initial x = 1;\n",
        "src/widths.sv": "package widths;\nendpackage\n",
        "src/wires.sv": "module wires(input a, output b);\n  assign b = a;\nendmodule\n"})
    (design.root / "tb/counter_tb.sv").write_text(
        'module counter_tb;\n`include "only.svh"\nendmodule\n', encoding="utf-8")
    said = design.says(
        record("src/../inc/steps.svh", 1, lines="1"), record("tb/only.svh", 1, lines="1"),
        record("tb/counter_tb.sv", 1, lines="1"), record("../other/counter.sv", 1, lines="1"),
        record("/tmp/counter.sv", 1, lines="1"),
        record(".wafersmith/runs/sim-0123456789ab/nanomuck_reached.sv", 1, lines="1"))
    assert [one["file"] for one in said["files"]] == ["inc/steps.svh"]
    assert said["nothingToCount"] == [
        {"file": name, "modules": []} for name in ("src/counter.sv", "src/widths.sv",
                                                   "src/wires.sv")]


def test_a_module_without_a_count_is_named_beside_the_number_of_its_file(tmp_path: Path) -> None:
    text = "".join(f"module {name};\n\nendmodule\n" for name in ("a", "a__sync", "b", "c"))
    said = Design(tmp_path, {"src/counter.sv": text}).says(
        record("src/counter.sv", 5, lines="5", module="a__sync__W8"),
        record("src/counter.sv", 8, lines="8", module="b__W8"))
    assert said["nothingToCount"] == [{"file": "src/counter.sv", "modules": ["a", "c"]}]


def test_the_empty_frame_of_a_finished_block_does_not_count(tmp_path: Path) -> None:
    design = Design(tmp_path, {"src/counter.sv": "module counter;\nendmodule\n",
                               "src/frame.v": "module dac(input a);\nendmodule\n"})
    design.project.descriptor["target"] = {"blocks": [{"cell": "dac", "verilog": "src/frame.v"}]}
    said = design.says(record("src/counter.sv", 1, lines="1"), record("src/frame.v", 1, lines="1"))
    assert [one["file"] for one in said["files"]] == ["src/counter.sv"]
    assert said["nothingToCount"] == []


# --------------------------------------------------------------------- damaged and too large


def test_a_damaged_record_is_left_out(design: Design) -> None:
    good = record("src/counter.sv", 11, times=0, lines="11")
    assert design.says(
        good, "C 'nothing' 3", good.replace(" 0", " many"), good.replace("\x01l\x0211", ""),
        good.replace("\x0211", "\x02eleven"), good.replace("\x02v_line", "\x02v_toggle"),
        record("src/counter.sv", 12, lines="12-99999999999"), good[:20], "",
    )["files"] == [{"file": "src/counter.sv", "lines": 1, "reached": 0, "partly": [],
                    "never": [{"module": "counter", "line": 11, "last": 11}]}]


def test_what_cannot_be_read_says_why_and_shows_no_file(design: Design, monkeypatch) -> None:
    assert design.finish()["why"] == reached.NO_COUNTS
    assert design.says(record("src/counter.sv", 11), head="something else")["why"] == (
        reached.UNREADABLE)
    monkeypatch.setattr(reached, "MAX_COUNTS", 1_000)
    said = design.real("counter.dat")
    assert said["why"].startswith("The list of counts is too large to read (0 MB)")
    assert (said["files"], said["nothingToCount"]) == ([], [])


def test_a_fault_of_the_reader_is_no_fault_of_the_run(design: Design, monkeypatch) -> None:
    def breaks(*_given, **_more):
        raise RuntimeError("broken")

    monkeypatch.setattr(reached, "index_project", breaks)
    assert design.real("counter.dat")["why"] == reached.UNREADABLE


def test_a_run_without_counts_names_the_next_step(design: Design) -> None:
    (design.run / reached.COUNTS).unlink(missing_ok=True)
    for why in (design.finish()["why"], design.says(head="something else")["why"]):
        assert why.endswith(
            " Simulate again with the tick. If it happens again, look at the messages of the run "
            "under Technical command and log.")


# --------------------------------------------------------------------------------- the routes


def client(design: Design, *jobs: Job) -> TestClient:
    known = {job.id: job for job in jobs}

    def lookup(job_id: str) -> Job:
        if job_id not in known:
            raise HTTPException(status_code=404, detail="Job not found")
        return known[job_id]

    app = FastAPI()
    app.include_router(reached.build_router(lookup, design.projects))
    return TestClient(app)


def test_the_answer_of_a_run_and_a_file_that_changed_since(design: Design) -> None:
    report, job = design.real("counter-failed.dat"), design.job(status="failed")
    web, path = client(design, job), f"/api/v1/jobs/{design.run.name}/reached"
    assert web.get(path).json() == {"measured": True, "report": report, "changed": []}
    source = design.root / "src/counter.sv"
    text = source.read_text(encoding="utf-8")
    source.write_text(text + "\n", encoding="utf-8")
    assert web.get(path).json()["changed"] == ["src/counter.sv"]
    source.unlink()
    assert web.get(path).json() == {
        "measured": True, "report": report, "changed": ["src/counter.sv"]}
    assert web.get("/api/v1/jobs/sim-000000000000/reached").status_code == 404


def test_a_file_that_is_named_with_a_backslash_has_not_changed(design: Design) -> None:
    design.project.descriptor["design"]["sources"] = ["src\\counter.sv"]
    design.real("counter-failed.dat")
    assert reached.answer(design.job(), design.projects)["changed"] == []


@pytest.mark.parametrize("more, measured", [
    ({"runOptions": None}, False), ({"runOptions": {"toStep": "x"}}, False),
    ({"status": "running"}, True), ({"status": "cancelled"}, True)])
def test_a_run_without_a_report_has_none(design: Design, more: dict, measured: bool) -> None:
    design.real("counter.dat")   # and what lies there is not shown
    assert reached.answer(design.job(**more), design.projects) == {
        "measured": measured, "report": None, "changed": []}


# ------------------------------------------------------------------------------ several tests


class Together(ThreeTests):
    def counted(self, name: str, *records: str, **more) -> None:
        job_id = self.run(name, PASS, runOptions={"measure": True}, **more)
        (self.root / ".wafersmith/runs" / job_id / reached.COUNTS).write_text(
            "\n".join(["# SystemC::Coverage-3", *records, ""]), encoding="utf-8", newline="\n")

    def says(self) -> dict:
        self.save()
        return reached.together(self.project, self.projects)


def way(condition: int, otherwise: int) -> list[str]:
    return [record("src/counter.sv", 14, "if", condition, "14-15", 10),
            record("src/counter.sv", 14, "else", otherwise, None, 11)]


def test_the_tests_together_reach_what_one_of_them_reached(tmp_path: Path) -> None:
    tests = Together(tmp_path)
    tests.counted(NAMES[0], *way(0, 3), record("src/counter.sv", 12, times=0, lines="12"))
    tests.counted(NAMES[1], *way(2, 0), record("src/counter.sv", 12, times=0, lines="12"))
    tests.counted(NAMES[2], *way(0, 1), record("src/counter.sv", 12, times=0, lines="12"))
    said = tests.says()
    assert (said["measured"], said["without"], said["changed"]) == (True, [], [])
    assert said["report"]["tests"] == list(NAMES)
    assert said["report"]["files"] == [{
        "file": "src/counter.sv", "lines": 3, "reached": 2, "partly": [],
        "never": [{"module": "counter", "line": 12, "last": 12}]}]


def test_the_last_run_of_a_test_takes_the_place_of_the_one_before(tmp_path: Path) -> None:
    tests = Together(tmp_path)
    for name in NAMES:
        tests.counted(name, *way(1, 1))
    assert tests.says()["report"]["files"][0]["never"] == []
    for name in NAMES:
        tests.counted(name, *way(0, 0))
    assert places(tests.says()["report"]["files"][0]["never"]) == [(14, 15)]


def test_a_test_that_is_not_in_the_sum_is_named_with_the_reason(tmp_path: Path) -> None:
    tests = Together(tmp_path)
    assert tests.says() == {"measured": False, "report": None, "changed": [], "without": []}
    tests.counted(NAMES[0], *way(1, 0))
    why = {one["test"]: one["why"] for one in tests.says()["without"]}
    assert why == dict.fromkeys(NAMES[1:], "it has no result yet.")
    tests.run(NAMES[1], PASS)
    tests.counted(NAMES[2], status="cancelled")
    said = tests.says()
    assert said["report"]["tests"] == [NAMES[0]]
    assert said["without"] == [
        {"test": NAMES[1], "why": "its last run did not measure lines."},
        {"test": NAMES[2], "why": "it has no result yet."}]
    tests.counted(NAMES[1], "", )
    tests.descriptor["simulation"]["moreTests"][1]["engine"] = "icarus"
    tests.run(NAMES[2], PASS, tool="iverilog")
    said = tests.says()
    assert said["report"]["tests"] == list(NAMES[:2])
    assert said["without"] == [
        {"test": NAMES[2], "why": "it runs in Icarus, which cannot measure lines."}]
    (next((tests.root / ".wafersmith/runs").glob(f"sim-{tests.runs - 1}"))
     / reached.COUNTS).unlink()
    assert tests.says()["without"][0] == {
        "test": NAMES[1], "why": "its last run has no counts that can be read."}


def test_a_run_from_before_a_change_is_not_in_the_sum(tmp_path: Path) -> None:
    tests = Together(tmp_path)
    for name in NAMES:
        tests.counted(name, *way(1, 0))
    tests.change("tb/reset_tb.sv")
    said = tests.says()
    old = "its result is out of date. Run it again."
    assert said["report"]["tests"] == [NAMES[0], NAMES[2]]
    assert said["without"] == [{"test": NAMES[1], "why": old}]
    tests.change("src/counter.sv")
    said = tests.says()
    assert (said["measured"], said["report"]) == (True, None)
    assert said["without"] == [{"test": name, "why": old} for name in NAMES]
    tests.counted(NAMES[0], *way(1, 0))
    assert tests.says()["report"]["tests"] == [NAMES[0]]


def test_the_route_of_all_tests(tmp_path: Path) -> None:
    tests = Together(tmp_path)
    tests.counted(NAMES[0], *way(1, 0))
    said = tests.says()
    app = FastAPI()
    app.include_router(reached.build_router(lambda job_id: None, tests.projects))
    web = TestClient(app)
    assert web.get("/api/v1/projects/reached", params={
        "descriptorPath": tests.made.descriptorPath}).json() == said
    assert web.get("/api/v1/projects/reached", params={
        "descriptorPath": str(tmp_path / "nothing.nanomuck")}).status_code == 400
