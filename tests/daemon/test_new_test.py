"""A test made from the pins of a module: it compiles, and it fails until a value is expected."""

from __future__ import annotations

import json
import re
import time
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from nanomuckd.module_header import headers_of
from nanomuckd.new_test import WORDS, build_router, write_test
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.reset_level import level

ROUTE = "/api/v1/projects/new-test"
# This text has run in Verilator and in Icarus Verilog. Change it only together with such a run.
COUNTER = """`timescale 1ns/1ps

// A test for counter, made from its pins. It fails until you write what you expect: see CHECK.
module my_test;
  // The parameters of counter, with the values of its source.
  parameter int WIDTH = 8;

  logic             clk = 0;
  logic             rst_n = 0;  // reset, active at 0 (guessed)
  logic             enable = 0;
  logic [WIDTH-1:0] count;

  counter #(
    .WIDTH(WIDTH)
  ) dut (
    .clk(clk),
    .rst_n(rst_n),
    .enable(enable),
    .count(count)
  );

  int checks = 0;  // how many values were compared

  // The clock: 10 ns, as in the project settings.
  always #5 clk = ~clk;

  initial begin
    $dumpfile("my_test.vcd");
    $dumpvars(0, my_test);

    // The reset is on for three clocks. Inputs change at the falling edge, the circuit works at the rising one.
    repeat (3) @(negedge clk);
    rst_n = 1;

    // Set the inputs here, for example: enable = 1;
    repeat (2) @(negedge clk);

    // CHECK: take the // away from the next line, and write the value that count must have here in place of EXPECTED.
    // if (count !== EXPECTED) $fatal(1, "count is %0d, and that is not the expected value", count); checks = checks + 1;

    if (checks == 0) $fatal(1, "No expected value is written yet. count is %0d here.", count);
    $display("PASS: my_test");
    $finish;
  end

  // A test that hangs ends here.
  initial begin
    #10000;
    $fatal(1, "The time limit of the test is reached.");
  end
endmodule
"""  # noqa: E501


@pytest.fixture
def make(tmp_path: Path):
    """A project with this source, whose top is counter, and the test for its module m."""
    service = ProjectService()
    project = service.create(str(tmp_path), "Tests", "counter")

    def ask(source: str, module: str = "m", test: str = "t", clock: dict | None = None,
            top: str = "counter", testbenches: tuple[str, ...] = (), **more: str) -> dict:
        root = Path(project.root)
        (root / "src/m.sv").write_text(source, encoding="utf-8")
        for name, text in more.items():
            (root / f"src/{name}.sv").write_text(text, encoding="utf-8")
        descriptor = {**project.descriptor, "design": {
            "top": top, "testbenches": [*testbenches],
            "sources": [*(f"src/{name}.sv" for name in more), "src/counter.sv",
                        *(["src/m.sv"] if not testbenches else [])]}}
        asic = descriptor.pop("asic")   # a project without a chip build has no clock period
        if clock:
            descriptor["asic"] = {**asic, "clock": clock}
        now = service.replace_descriptor(service.open(project.descriptorPath), descriptor)
        return write_test(now, service, module, test)
    ask.project, ask.service = project, service
    return ask


def pinned(answer: dict) -> str:
    assert (answer["from"], answer["unread"]) == ("pins", None), answer["unread"]
    return answer["text"]


def framed(answer: dict) -> str:
    """Why there is only a frame."""
    assert (answer["from"], answer["clocks"], answer["resets"]) == ("frame", [], [])
    assert "dut (.*)" in answer["text"] and "CHECK" not in answer["text"]
    return answer["unread"]


def lines(text: str) -> list[str]:
    return [" ".join(line.split()) for line in text.splitlines()]


def only_a_written_value_makes_it_pass(text: str) -> None:
    """The one line that counts a check is a comment, it names something that is declared nowhere,
    and in front of PASS stands the line that ends a test without a check."""
    counting = [line for line in lines(text) if "checks_ = " in line or "checks = " in line]
    assert len(counting) == 2 and counting[0].startswith("int checks")
    assert counting[1].startswith("// if (")
    missing = re.search(r"\b(EXPECTED_*|SOMETHING_WRONG_*)\)", counting[1])[1]
    code = re.sub(r"//[^\n]*", "", text)
    assert not re.search(rf"\b{missing}\b", code)
    checks = re.search(r"int (checks_*) = 0;", code)[1]
    assert code.count("PASS") == 1
    assert code.index(f"if ({checks} == 0) $fatal(1,") < code.index("PASS")


def test_the_counter_gives_this_text(make) -> None:
    service, project = make.service, make.project
    answer = write_test(project, service, "counter", "my_test")
    assert answer["text"] == COUNTER
    assert {key: value for key, value in answer.items() if key != "text"} == {
        "module": "counter", "from": "pins", "unread": None, "clocks": ["clk"],
        "resets": [{"name": "rst_n", "active": 0, "guessed": True}]}
    only_a_written_value_makes_it_pass(COUNTER)


def test_the_frame_is_the_one_of_the_window(make) -> None:
    window = (Path(__file__).parents[2] / "app/src/ide/addFiles.ts").read_text(encoding="utf-8")
    text = re.search(r'kind === "testbench"\) return `(.*?[^\\])`;', window)[1]
    for written, meant in (("\\`", "`"), ("\\n", "\n"), ("${name}", "t"),
                           ('${top ?? "my_design"}', "nothing")):
        assert written in text
        text = text.replace(written, meant)
    answer = make("module m(input a);\nendmodule\n", "nothing")
    assert answer["text"] == text
    assert framed(answer) == ("The module nothing was not found in the circuit files, so its pins "
                              "are not known here.")


SOURCE = "module m(input clk, input %s, input [3:0] d, output reg [3:0] q);\n%s\nendmodule\n"


@pytest.mark.parametrize(("name", "body", "level", "how"), [
    # The edge that a clocked block waits for beside its clock is the one fact.
    ("rst", "always @(posedge clk or negedge rst) if (!rst) q <= 0; else q <= d;", 0, "fact"),
    ("rst_n", "always @(posedge clk or posedge rst_n) if (rst_n) q <= 0; else q <= d;", 1, "fact"),
    ("rst", "always_ff @(posedge clk, posedge rst) if (rst) q <= 0; else q <= 1;", 1, "fact"),
    ("rst_n", "always @(posedge clk or negedge rst_n) if (rst_n) q <= q + 1; else q <= 0;", 0,
     "fact"),
    ("rst_n", "always @(posedge clk or negedge rst_n) if (!rst_n) q <= d; else q <= q + 1;", 0,
     "fact"),
    ("rst", "always @(posedge clk or posedge rst) q <= rst ? 0 : d;", 1, "fact"),
    ("rst_n", "always @(posedge clk or negedge rst_n) if (!rst_n || d[0]) q <= 0; else q <= d;",
     0, "fact"),
    ("rst_n", "reg v; always @* begin v = 0; if (rst_n) v = d[0]; end\n"
              "always @(posedge clk or negedge rst_n) begin : go if (~rst_n) q <= 0; else q <= d;\n"
              "end", 0, "fact"),
    # Not when something in the module says the opposite.
    ("rst", "reg p; always @(posedge clk or posedge rst) if (rst) q <= 0; else q <= d;\n"
            "always @(posedge clk or negedge rst) if (!rst) p <= 0; else p <= d[0];", 1, "guess"),
    ("rst", "reg p; always @(posedge clk or posedge rst) if (rst) q <= 0; else q <= d;\n"
            "always @(negedge rst) p <= 1;", 1, "guess"),
    ("rst_n", "reg p; always @(posedge clk or posedge rst_n) if (rst_n) q <= 0; else q <= d;\n"
              "always @(posedge clk) if (!rst_n) p <= 0; else p <= d[0];", 0, "guess"),
    ("rst", "always @(posedge clk or negedge rst) if (rst) q <= 0; else q <= d;", 1, "guess"),
    ("rst", "always @(posedge clk or negedge rst) if (1'b1 == rst) q <= 0; else q <= d;", 1,
     "guess"),
    ("rst", "always @(posedge clk or negedge rst) if (!(!rst)) q <= 0; else q <= d;", 1, "guess"),
    ("rst", "always @(posedge clk or negedge rst) if (!(rst == 1'b0)) q <= 0; else q <= d;", 1,
     "guess"),
    ("rst", "reg p; always @(posedge clk or negedge rst) q <= rst ? 0 : d;\n"
            "always @(posedge clk) if (1'b1 == rst) p <= 0; else p <= d[0];", 1, "guess"),
    # Nor when the edge starts something, or no clock stands beside it.
    ("rst_n", "reg run, go; always @(posedge rst_n or posedge go) run <= 1;\n"
              "always @(posedge clk) if (run) q <= q + 1;", 0, "guess"),
    ("rst", "reg on; always @(negedge rst) on <= 1; always @(posedge clk) q <= q + on;", 1,
     "guess"),
    ("rst_n", "reg on, clr; always @(posedge rst_n or posedge clr) if (rst_n) on <= 1;\n"
              "else on <= 0;  always @(posedge clk) q <= q + on;", 0, "guess"),
    # When the branches do not say it, or nobody can read what they ask, the edge is a better hint
    # than the name.
    ("rst", "always @(posedge clk or negedge rst) if (rst) q <= q + 1; else q <= d;", 0, "against"),
    ("rst", "always @(posedge clk or negedge rst) if (rst) q <= d; else q <= q + 1;", 0, "against"),
    ("rst", "always @(posedge clk or negedge rst) if (rst == `ON) q <= 0;\n"
            "else if (d[0]) q <= q + 1;", 0, "against"),
    ("rst", "always @(posedge clk or negedge rst) if (rst == `ON) q <= 0; else q <= d;", 0,
     "against"),
    ("rst_n", "always @(posedge clk or posedge rst_n) if (rst_n == `ON) q <= 0; else q <= d;", 1,
     "against"),
    ("rst_n", "always @(posedge clk or negedge rst_n) if (rst_n == `ON) q <= 0; else q <= d;", 0,
     "guess"),
    ("rst", "reg p; always @(posedge clk or negedge rst) if (rst == `ON) q <= 0; else q <= d;\n"
            "always @(posedge clk or negedge rst) if (rst == `ON) p <= 0; else p <= d[0];", 0,
     "against"),
    # A macro can hide the whole question. Without one nobody asks for the pin, and the edge only
    # starts something.
    ("rst", "always @(posedge clk or negedge rst) if (`RESET_ON) q <= 0; else q <= q + 1;", 0,
     "against"),
    ("rst_n", "always @(posedge clk or negedge rst_n) if (`RESET_ON) q <= 0; else q <= d;", 0,
     "guess"),
    ("rst_n", "always @(posedge clk or posedge rst_n) if (`RESET_ON) q <= 0; else q <= d;", 1,
     "against"),
    ("rst_n", "reg run; always @(posedge clk or posedge rst_n) run <= 1;\n"
              "always @(posedge clk) if (run) q <= #`TCQ q + 1;", 0, "guess"),
    # But not when another edge says the opposite, or no clock stands beside this one.
    ("rst", "reg p; always @(posedge clk or negedge rst) if (`RESET_ON) q <= 0; else q <= d;\n"
            "always @(posedge clk or posedge rst) if (rst == `ON) p <= 0; else p <= d[0];", 1,
     "guess"),
    ("rst", "reg on; always @(negedge rst) if (`RESET_ON) on <= 0; else on <= d[0];", 1, "guess"),
    ("rst", "reg p; always @(posedge clk or negedge rst) if (rst == `ON) q <= 0; else q <= d;\n"
            "always @(posedge rst) p <= 1;", 1, "guess"),
    ("rst", "reg on; always @(negedge rst) if (rst == `ON) on <= 0; else on <= d[0];", 1, "guess"),
    # What an "if" asks for, and what it does then, is a guess, also when it is the usual text.
    ("rst", "always @(posedge clk) if (!rst) q <= 0; else q <= d;", 0, "against"),
    ("rst", "always @(posedge clk) begin if ( ~ rst ) q <= 0; else q <= d; end", 0, "against"),
    ("rst", "always @(posedge clk) if (rst == 1'b0) q <= 0; else q <= d;", 0, "against"),
    ("rst_n", "always @(posedge clk) if (rst_n == 1) q <= 0; else q <= d;", 1, "against"),
    ("rst_n", "always @(posedge clk) if (rst_n) q <= 0; else q <= d;", 1, "against"),
    ("rst", "always @(posedge clk) if (rst !== 1'b1) q <= 0; else q <= d;", 0, "against"),
    # The branch with the constants is the reset, on whichever side it stands.
    ("rst_n", "always @(posedge clk) if (rst_n) q <= q + 1; else q <= 0;", 0, "guess"),
    ("resetn", "always @(posedge clk) begin if (resetn) begin q <= q + 1; end else begin q <= 0; "
               "end end", 0, "guess"),
    ("rst", "always @(posedge clk) if (!rst) q <= q + 1; else q <= 0;", 1, "guess"),
    ("rst_n", "reg v; always @* begin v = 0; if (rst_n) v = d[0]; end\n"
              "always @(posedge clk) if (!rst_n) q <= 0; else q <= q + 1;", 0, "guess"),
    ("rst", "always @(posedge clk) if (rst) q++; else q <= '0;", 0, "against"),
    ("rst", "always @(posedge clk) if (rst) q += 1; else q <= #1 {4{1'b1}};", 0, "against"),
    ("rst", "always @(posedge clk) if (rst) begin if (d[0]) q <= 1; else if (d[1]) q <= 0; end\n"
            "else q <= 0;", 0, "against"),
    ("rst", "always @(posedge clk) if (rst) case (d) 0: q <= 1; default: q <= 2; endcase\n"
            "else q <= 0;", 0, "against"),
    ("rst", "always @(posedge clk) if (rst) begin : go $display(\"end; else\"); q <= d; end : go\n"
            "else q <= 0;", 0, "against"),
    ("rst", "localparam FIRST = 4'd5;\nalways @(posedge clk) if (rst) q <= q - 1; else q <= FIRST;",
     0, "against"),
    ("rst", "typedef enum logic {IDLE, RUN = 1'b1} s_t; s_t s, next;\n"
            "always_comb next = s == IDLE ? RUN : IDLE;\n"
            "always_ff @(posedge clk) if (!rst) s <= IDLE; else s <= next;", 0, "against"),
    ("rst", "reg [3:0] mem [0:3]; integer i; always @(posedge clk)\n"
            "if (!rst) for (i = 0; i <= 3; i = i + 1) mem[i] <= 4'd0; else mem[d[1:0]] <= d;",
     0, "against"),
    ("rst", "wire [3:0] w; low u(.o(w)); always @(posedge clk) if (!rst) q <= 0; else q <= w;",
     0, "against"),
    # Without an else: the register works in the lines in front of it.
    ("rst", "always @(posedge clk) begin q <= d; if (!rst) q <= 4'h3; end", 0, "against"),
    ("rst", "always @(posedge clk) begin if (d[0]) begin q <= q + 1; end if (!rst) q <= 0; end",
     0, "against"),
    ("rst_n", "reg ok; always @* begin ok = 1'b0; if (rst_n) ok = 1'b1; if (d[1]) ok = d[0]; end",
     0, "guess"),
    ("rst_n", "always @(posedge clk) begin q <= q + 1; if (rst_n) q <= 1; if (d[0]) q <= d; end",
     1, "against"),
    ("rst_n", "reg p; always @(posedge clk) begin q <= d; p <= d[0]; end\n"
              "always @(posedge clk) if (rst_n) p <= 1;", 0, "guess"),
    # The reset takes pins, and what stays the same afterwards is only a flag, here or in some bits.
    ("rst_n", "reg ok; always @(posedge clk) if (!rst_n) q <= d; else ok <= 1'b1;", 0, "guess"),
    ("rst_n", "reg ok; always @(posedge clk) if (!rst_n) begin q <= d; ok <= 1'b0; end\n"
              "else ok <= 1'b1;", 0, "guess"),
    ("rst", "reg ok; always @(posedge clk) if (rst) begin q <= d; ok <= 1'b0; end\n"
            "else ok <= 1'b1;", 1, "guess"),
    ("rst", "reg ok; always @(posedge clk) if (rst) begin ok <= 0; if (d[0]) $display(\"x\"); end\n"
            "else ok <= 1'b1;", 1, "guess"),
    ("rst", "reg ok; integer i; always @(posedge clk) if (rst) begin\n"
            "for (i = 0; i < 4; i = i + 1) if (i == 0) q[i] <= 1; else q[i] <= 0; end\n"
            "else ok <= 1'b1;", 1, "guess"),
    ("rst_n", "reg ok; always @(posedge clk) if (!rst_n) begin q <= d; ok <= d[0]; end\n"
              "else ok <= 1'b1;", 1, "against"),
    ("rst_n", "reg ok; always @(posedge clk) if (!rst_n) {q, ok} <= {d, 1'b0}; else ok <= 1'b1;",
     0, "guess"),
    ("rst_n", "reg ok; always @(posedge clk) if (!rst_n) begin\n"
              "if ({q, d} == 0) {ok, q[1]} <= d; end else ok <= 1'b1;", 0, "guess"),
    ("rst_n", "localparam FAST = 1; always @(posedge clk) if (!rst_n) begin if (FAST) q <= 1;\n"
              "else q <= 0; end else q <= 1;", 0, "guess"),
    ("rst_n", "always @(posedge clk) if (!rst_n) q <= d; else case (1'b1) d[0]: q <= 1;\n"
              "default: q <= 2; endcase", 0, "guess"),
    ("rst_n", "always @(posedge clk) if (!rst_n) q <= d; else q <= `NEXT;", 0, "guess"),
    ("rst_n", "always @(posedge clk) if (!rst_n) q <= d; else q <= $random;", 0, "guess"),
    ("rst_n", "always @(posedge clk) if (!rst_n) begin q[2:0] <= d[2:0]; q[3] <= 1'b0; end\n"
              "else q[3] <= 1'b1;", 0, "guess"),
    ("rst", "always @(posedge clk) if (rst) begin q[2:0] <= d[2:0]; q[3] <= 1'b0; end\n"
            "else q[3] <= 1'b1;", 1, "guess"),
    ("rst_n", "typedef struct packed { logic [2:0] mode; logic ready; } cfg_t; cfg_t cfg;\n"
              "always_ff @(posedge clk) if (!rst_n) begin cfg.mode <= d[2:0]; cfg.ready <= 1'b0;\n"
              "end else cfg.ready <= 1'b1;", 0, "guess"),
    ("rst_n", "always @(posedge clk) begin q[0] <= d[0]; q[1] <= 1'b0; if (rst_n) q[1] <= 1'b1;\n"
              "end", 0, "guess"),
    # The input of a function has a name of its own.
    ("rst", "function [3:0] next(input rst); if (rst) next = 0; else next = q + 1; endfunction\n"
            "always @(posedge clk) q <= next(~rst);", 1, "guess"),
    # Common ways to write one.
    ("rst_n", "always @(posedge clk) if (!rst_n) q <= 0; else if (d[0]) q <= q + 1;", 0, "guess"),
    ("rst_n", "always @(posedge clk) if (!rst_n) q <= d; else q <= q + 1;", 0, "guess"),
    ("rst_n", "always @(posedge clk) if (!rst_n || d[0]) q <= 0; else q <= q + 1;", 0, "guess"),
    ("rst", "always @(posedge clk) if (rst) q <= 0; else begin if (d[0]) q <= d; else q <= q + 1;\n"
            "end", 1, "guess"),
    ("reset", "reg c; always @(posedge clk) if (!reset) {c, q} <= 0; else {c, q} <= q + 1;",
     0, "against"),
    ("rst", "always @(posedge clk) if (rst) q <= #1 0; else q <= #1 q + 1;", 1, "guess"),
    ("rst", "always @(posedge clk) if (rst) q <= #`TCQ 0; else q <= #`TCQ q + 1;", 1, "guess"),
    ("rst", "reg [3:0] p; always @(posedge clk) p <= d;\n"
            "always @(posedge clk) if (!rst) q <= 0; else q <= p;", 0, "against"),
    ("rst_n", "reg [3:0] p; always @(posedge clk) if (!rst_n) q <= 0; else begin q <= p; p <= d;\n"
              "end", 0, "guess"),
    ("set_n", "always @(posedge clk) if (!set_n) q <= 4'hF; else q <= q - 1;", 0, "guess"),
    ("rst", "reg [3:0] m [0:3]; integer i; always @(posedge clk) if (!rst)\n"
            "for (i = 0; i < 4; i = i + 1) m[i] <= i; else m[d[1:0]] <= d;", 0, "against"),
    ("rst", "always @(posedge clk) begin case (q) 0: if (d[0]) q <= 1; default: q <= 0; endcase\n"
            "if (!rst) q <= 0; end", 0, "against"),
    # What does not say it: the name counts.
    ("rst_n", "reg ready; always @* begin ready = 0; if (rst_n) ready = 1; end", 0, "guess"),
    ("rst_n", "always @(posedge clk) if (rst_n) q <= 1; else q <= 0;", 0, "guess"),
    ("rst_n", "always @(posedge clk) if (rst_n) q <= UNKNOWN; else q <= d;", 0, "guess"),
    ("rst_n", "always @(posedge clk) if (rst_n) $display(q); else q <= d;", 0, "guess"),
    ("rst", "reg [3:0] p; always @(posedge clk) if (rst) q <= 0; else q <= d;\n"
            "always @(posedge clk) if (!rst) p <= 0; else p <= d;", 1, "guess"),
    # The name, where the source does not say it.
    ("i_nrst", "always @(posedge clk) q <= i_nrst ? q + 1 : 0;", 0, "guess"),
    ("rst_n", "always @(posedge clk) q <= d & {4{rst_n}};", 0, "guess"),
    ("clk_rst_n", "always @(posedge clk) q <= d;", 0, "guess"),
    ("aresetn", "always @(posedge clk) q <= d;", 0, "guess"),
    ("rst_ni", "always @(posedge clk) q <= d;", 0, "guess"),
    ("rst_b", "always @(posedge clk) q <= d;", 0, "guess"),
    ("rst_n_pin", "always @(posedge clk) q <= d;", 0, "guess"),
    ("nrst", "always @(posedge clk) q <= d;", 0, "guess"),
    ("sys_rst", "always @(posedge clk) if (sys_rst && d) q <= 0; else q <= d;", 1, "guess"),
    ("sys_rst", "always @(posedge clk) if (sys_rst_seen) q <= 0; else q <= d;", 1, "guess"),
])
def test_at_which_level_a_reset_works(make, name, body, level, how) -> None:
    answer = make(SOURCE % (name, body))
    text = lines(pinned(answer))
    assert answer["resets"] == [{"name": name, "active": level, "guessed": how != "fact"}]
    assert answer["clocks"] == ["clk"]
    said = {"fact": "", "guess": " (guessed)",
            "against": f" (guessed: the code says {level}, but the name says {1 - level})"}[how]
    assert f"logic {name} = {level}; // reset, active at {level}{said}" in text
    assert text[text.index("repeat (3) @(negedge clk);") + 1] == f"{name} = {1 - level};"
    assert "// Set the inputs here, for example: d = 1;" in text


A, ALWAYS = "always @(posedge clk) ", "always_ff @(posedge clk) "
STRAPS = "typedef struct packed {logic [3:0] mode; logic ready;} cfg_t; cfg_t cfg; "
# Circuits that people write, each with the level at which its reset works.
SHAPES = [(name, right, right, body) for name, right, body in [
    # The reset takes pins, prints or has a loop, and behind it there is only a flag.
    ("rst_n", 0, A + "if (!rst_n) q <= strap; else ok <= 1'b1;"),
    ("rst_n", 0, A + "if (!rst_n) begin q <= strap; ok <= 1'b0; end else ok <= 1'b1;"),
    ("rst", 1, A + "if (rst) begin q <= strap; ok <= 1'b0; end else ok <= 1'b1;"),
    ("rst", 1, A + 'if (rst) begin ok <= 0; if (en) $display("x"); end else ok <= 1\'b1;'),
    ("rst", 1, "integer i; " + A + "if (rst) begin for (i=0;i<4;i=i+1) if (i==0) q[i] <= 1;\n"
               "else q[i] <= 0; end else ok <= 1'b1;"),
    ("rst", 1, A + "if (rst) q <= q + 1; else ok <= 1;"),
    ("rst_n", 0, "reg [3:0] s; " + A + "if (!rst_n) s[2:0] <= strap[2:0]; else s[3] <= 1'b1;"),
    ("rst_n", 0, "reg [3:0] s; " + A + "if (!rst_n) begin s[2:0] <= strap[2:0]; s[3] <= 1'b0;\n"
                 "end else s[3] <= 1'b1;"),
    ("rst", 1, "reg [3:0] s; " + A + "if (rst) begin s[2:0] <= strap[2:0]; s[3] <= 1'b0;\n"
               "end else s[3] <= 1'b1;"),
    ("rst_n", 0, STRAPS + ALWAYS + "if (!rst_n) begin cfg.mode <= strap; cfg.ready <= 1'b0;\n"
                 "end else cfg.ready <= 1'b1;"),
    ("rst_n", 0, "reg [3:0] r [0:1]; " + A + "if (!rst_n) r[0] <= strap; else r[1] <= 4'd1;"),
    ("rst_n", 0, "task load; q <= strap; endtask " + A + "if (!rst_n) begin load; ok <= 0; end\n"
                 "else ok <= en;"),
    # An "if" without an else.
    ("rst_n", 0, "always @* begin ok = 1'b0; if (rst_n) ok = 1'b1; if (en) ok = strap[0]; end"),
    ("rst_n", 0, "always @* begin ok = 0; if (rst_n) ok = en; end\n"
                 + A + "if (!rst_n) q <= 0; else q <= q + 1;"),
    ("rst_n", 0, "reg [1:0] s; " + A + "begin s[0] <= busy; if (rst_n) s[1] <= 1'b1; end"),
    ("rst_n", 0, "reg [1:0] s; " + A + "begin s[0] <= busy; s[1] <= 1'b0;\n"
                 "if (rst_n) s[1] <= 1'b1; end"),
    ("rst_n", 0, STRAPS + ALWAYS + "begin cfg.mode <= strap; if (rst_n) cfg.ready <= 1'b1; end"),
    ("rst_n", 0, "always @* begin q[2:0] = strap[2:0]; if (rst_n) q[3] = 1'b1; end"),
    ("clr", 1, A + "begin if (en) q <= q + 1; if (clr) q <= 0; end"),
    # An edge that only starts something.
    ("rst_n", 0, "reg run; always @(posedge rst_n or posedge busy) run <= 1;\n"
                 + A + "if (run) q <= q + 1;"),
    # The usual ones, in many spellings.
    ("rst_n", 0, A + "if (rst_n) q <= q + 1; else q <= 0;"),
    ("resetn", 0, A + "begin if (resetn) begin q <= q + 1; end else begin q <= 0; end end"),
    ("rst", 1, A + "if (!rst) q <= q + 1; else q <= 0;"),
    ("set", 1, A + "if (set) q <= 1; else if (en) q <= 0;"),
    ("rst_n", 0, A + "if (rst_n) q <= f(q); else q <= 0;\n"
                 "function [3:0] f(input [3:0] x); f = x + 1; endfunction"),
    ("rst_n", 0, A + "if (rst_n) q <= $random; else q <= 0;"),
    ("rst", 1, A + "if (rst) q <= p::IDLE; else q <= strap;"),
    ("rst", 1, A + "if (rst) q <= `IDLE; else q <= strap;"),
    ("rst", 1, A + "if (rst) q <= #`TCQ 0; else q <= #`TCQ strap;"),
    ("rst", 1, A + "if (1'b1 == rst) q <= 0; else q <= strap;"),
    ("rst_n", 0, A + "if (rst_n == '0) q <= 0; else q <= strap;"),
    ("rst_n", 0, A + "if (rst_n == 1'h0) q <= 0; else q <= strap;"),
    ("rst_n", 0, A + "if (rst_n !== 1'b1) q <= 0; else q <= 1;"),
    ("rst", 0, A + "if (rst == 0) q <= 0; else q <= q + 1;"),
    ("rst", 1, A + "if (!(rst == 1'b1)) q <= strap; else q <= 0;"),
    ("rst", 1, A + "if (!(!rst)) q <= 0; else q <= strap;"),
    ("rst_n", 0, A + "if (~rst_n) begin q <= {4{1'b0}}; end else begin if (en) q <= strap; end"),
    ("rst", 1, A + "if (rst) q <= 0; else q <= strap;\nfunction g(input rst);\n"
               "if (rst) g = strap[0]; else g = 0; endfunction"),
    ("rst_n", 0, ALWAYS + "if (!rst_n) q <= '{default: '0}; else q <= strap;"),
    ("rst", 1, A + "q <= rst ? 0 : q + 1;"),
    ("rst", 1, A + "if (rst) q <= 0; else if (en) q <= strap;\n"
               + A + "if (rst) ok <= 0; else ok <= busy;"),
    ("rst_n", 0, A + "begin : b if (!rst_n) begin : r q <= 0; end : r\n"
                 "else begin : w q <= strap; end : w end"),
    ("clr", 1, A + "if (!rst_n) q <= 0; else if (clr) q <= 0; else if (en) q <= q + 1;"),
    ("rst_n", 0, "localparam IDLE=0, RUN=1; reg s, n;\n" + A
                 + "if (!rst_n) s <= IDLE; else s <= n;\n"
                 "always @* begin n = s; case (s) IDLE: if (en) n = RUN; RUN: if (busy) n = IDLE;\n"
                 "endcase end"),
    ("rst_n", 0, A + "if (~rst_n) q <= 4'b0; else q <= {q[2:0], en};"),
    ("rst_n", 0, A + "if (!rst_n) /* else */ q <= 0; // x\n else q <= strap;"),
    ("rst_n", 0, ALWAYS + "unique if (!rst_n) q <= 0; else q <= strap;"),
    ("rst_n", 0, A + "(* full *) if (!rst_n) q <= 0; else q <= strap;"),
    ("rst", 1, A + "if (rst) {ok, q} <= 5'd0; else {ok, q} <= q + 1;"),
    # The edge of a clocked block.
    ("rst_n", 0, "always @(posedge clk or negedge rst_n) if (rst_n) q <= q+1; else q <= 0;"),
    ("rst", 1, "always_ff @(posedge clk, posedge rst) if (rst) q <= 0; else q <= 1;"),
    ("rst", 0, "always @(posedge clk or negedge rst) if (rst < 1) q <= 0; else q <= strap;"),
    ("rst", 0, "always @(posedge clk or negedge rst) if (rst) q <= q + 1; else q <= strap;"),
]] + [(name, right, 1 - right, body) for name, right, body in [
    # Here the code looks like the opposite, and only a person can know better.
    ("rst_n", 0, A + "if (!rst_n) q <= strap; else q <= 4'd0;"),
    ("rst", 1, A + "if (rst) q <= q + 1; else q <= 0;"),
    ("rst", 1, "reg [3:0] n; " + A + "if (rst) n <= n + 1; else n <= 0;"),
    ("rst", 1, "reg [3:0] n; " + A + "if (!rst) n <= 0; else if (n != 15) n <= n + 1;\n"
               + A + "if (n == 15) q <= 0; else q <= q + 1;"),
    ("rst_n", 0, "wire [3:0] INIT = 4'h5; " + A + "if (!rst_n) q <= INIT; else q <= 4'h0;"),
    ("rst_n", 0, "generate if (1) begin : g localparam INIT = 4'h5;\n"
                 + A + "if (!rst_n) q <= INIT; else q <= 4'h0; end endgenerate"),
    ("rst_n", 0, "reg [1:0] s, n; always @* begin n = s; if (rst_n) n = 2'd1; end\n"
                 + A + "s <= n;"),
]]


@pytest.mark.parametrize(("name", "right", "says", "body"), SHAPES)
def test_a_wrong_level_is_never_a_fact(name, right, says, body) -> None:
    read = headers_of("module m(input clk, rst, rst_n, resetn, clr, set, busy, en,\n"
                      "input [3:0] strap, output reg [3:0] q, output reg ok);\n"
                      f"{body}\nendmodule\n", "m.sv", set())["m"]
    active, doubt = level(name, read)
    assert active == says and (doubt or active == right)
    assert active == right or "but the name says" in doubt


@pytest.mark.parametrize(("asked", "at"), [
    ("rst == '0", 0), ("rst == '1", 1), ("'0 !== rst", 1), ("1'b0 == rst", 0), ("0 == rst", 0),
    ("(1'b1) === (rst)", 1), ("rst == 32'd0", 0), ("rst != 32'h0000_0001", 0), ("8'H01 == rst", 1),
    ("rst == 1'sb1", 1), ("!(!rst)", 1), ("!(rst == 1'b0)", 1), ("!(0 != rst)", 0),
    ("!rst == 0", 1), ("~rst == 1'b1", 0), ("'1 != (~rst)", 1), ("~(~rst)", 1),
    ("!(1'b1 == !rst)", 1),
    # A ~ beside a wide number turns all its bits, so "~rst == 1" is never true. The others ask for
    # something else, or for a value that is not known here.
    ("~rst == 1", None), ("32'd0 == ~rst", None), ("rst == 2'b10", None), ("rst == 32'd10", None),
    ("rst === 1'bx", None), ("rst == 1 + 1", None), ("rst == ~1'b0", None), ("^rst", None),
    ("rst > 0", None), ("rst == `ON", None), ("rst ==? 1'b0", None), ("rst[0] == 0", None)])
def test_what_a_condition_asks_for_is_read_or_nothing_is_said(asked, at) -> None:
    """With each edge and with none. Where it is not read, the edge or the name decides."""
    def found(events: str) -> tuple[int, str]:
        return level("rst", headers_of(
            f"module m(input clk, rst, input [3:0] d, output reg [3:0] q);\nalways @({events})\n"
            f"if ({asked}) q <= 0; else q <= d;\nendmodule\n", "m.sv", set())["m"])
    says = {0: "guessed: the code says 0, but the name says 1", 1: "guessed", None: "guessed"}[at]
    assert found("posedge clk") == (0 if at == 0 else 1, says)
    assert found("posedge clk or posedge rst") == (0 if at == 0 else 1, "" if at else says)
    assert found("posedge clk or negedge rst") == (
        1 if at else 0, "" if at == 0 else "guessed" if at
        else "guessed: the code says 0, but the name says 1")


def test_a_half_written_source_gets_a_level_too() -> None:
    text = ("always @(posedge clk or negedge rst) begin : a unique if (rst) begin : b q <= 0;\n"
            "case (q) 0: q <= 1; endcase end : b else if (q == 1) q++; else {q, q} <= #1 q;\n"
            "for (i = 0; i < 3; i = i + 1) q <= 1; if (!(!rst)) $display(\"a;\"); end : a")
    for cut in range(len(text)):
        for more in ("", ")", ";", " end", " else", " end :", " begin :"):
            source = f"module m(input clk,rst, output reg [3:0]q); {text[:cut]}{more}\nendmodule\n"
            for read in headers_of(source, "m.sv", set()).values():
                assert level("rst", read)[0] in (0, 1)


def test_a_long_empty_place_takes_no_time() -> None:
    gap = "\n" * 20_000
    read = headers_of(f"module m(input clk, rst, output reg q); always @(posedge clk) {gap}\n"
                      f"if (rst) q <= 0; {gap} else q <= ~q;\nendmodule\n", "m.sv", set())["m"]
    begin = time.perf_counter()
    assert level("rst", read) == (1, "guessed")
    assert time.perf_counter() - begin < 3


def test_a_long_block_with_many_resets_is_read_at_once() -> None:
    count = 800
    read = headers_of(
        "module m(input clk, input rst, input [3:0] d, output reg [3:0] q);\n"
        + "".join(f"reg [3:0] r{at};\n" for at in range(count)) + "always @(posedge clk) begin\n"
        + "".join(f"r{at} <= d;\n if (rst) r{at} <= 0;\n" for at in range(count))
        + "end\nendmodule\n", "m.sv", set())["m"]
    begin = time.perf_counter()
    assert level("rst", read)[0] == 1
    assert time.perf_counter() - begin < 3   # with the square of the lines it was 7 seconds


def test_two_resets_are_read_each_for_itself(make) -> None:
    source = ("module m(input clk, %s, output reg [3:0] q);\n  always @(posedge clk) %s\n"
              "endmodule\n")
    for pins, body, levels in (
            ("reset, clear", "if (!reset) q <= 0; else if (clear) q <= 0; else q <= q + 1;",
             [("reset", 0, True), ("clear", 1, True)]),
            ("reset, clear", "if (!reset || clear) q <= 0; else q <= q + 1;",
             [("reset", 1, True), ("clear", 1, True)])):
        answer = make(source % (f"input {pins}", body))
        assert [(one["name"], one["active"], one["guessed"]) for one in answer["resets"]] == levels


def test_several_resets_are_let_go_together(make) -> None:
    text = lines(pinned(make(
        "module m(input clk, rst_n, clr, output reg q);\n  always @(posedge clk or negedge rst_n)\n"
        "    if (!rst_n) q <= 0; else if (clr) q <= 0; else q <= 1;\nendmodule\n")))
    at = text.index("repeat (3) @(negedge clk);")
    assert text[at + 1:at + 4] == ["rst_n = 1;", "clr = 0;", ""]
    assert text[at - 1].startswith("// The resets are on for three clocks.")
    assert not [line for line in text if line.startswith("// Set the inputs")]   # there is none


def test_a_wide_signal_with_the_name_of_a_reset_is_an_input(make) -> None:
    answer = make("module m(input clk, input [7:0] reset_value, output reg [7:0] q);\n"
                  "  always @(posedge clk) q <= reset_value;\nendmodule\n")
    text = lines(pinned(answer))
    assert answer["resets"] == [] and "logic [7:0] reset_value = '0;" in text
    # Without a reset its lines are not there, and the rest stands as it was.
    assert not [line for line in text if "reset is on" in line or "repeat (3)" in line]
    assert "repeat (2) @(negedge clk);" in text


def test_a_module_without_a_clock(make) -> None:
    answer = make("module m(input [3:0] a, b, output [4:0] sum);\n  assign sum = a + b;\nendmodule",
                  clock={"port": "clk", "periodNs": 4})
    text = pinned(answer)
    assert (answer["clocks"], answer["resets"]) == ([], [])
    assert not re.search(r"\balways\b|edge|The clock|repeat", text)
    assert "    // Set the inputs here, for example: a = 1;\n    #10;\n" in text
    assert "    #10000;\n" in text
    only_a_written_value_makes_it_pass(text)
    held = lines(pinned(make("module m(input rst, d, output q);\n  assign q = d & !rst;\n"
                             "endmodule")))
    at = held.index("// The reset is on for 10 ns.")
    assert held[at + 1:at + 6] == ["#10;", "rst = 0;", "",
                                   "// Set the inputs here, for example: d = 1;", "#10;"]


NAMES = ["wr_clk", "rd_clk", "clk_a", "clk_b", "clk_c"]


def test_several_clocks_keep_the_order_of_the_pins(make) -> None:
    source = (f"module m(input {', '.join(NAMES)}, input arst_n, output reg [4:0] q);\n" + "".join(
        f"  always @(posedge {name} or negedge arst_n) if (!arst_n) q[{at}] <= 0; else "
        f"q[{at}] <= 1;\n" for at, name in reversed(list(enumerate(NAMES)))) + "endmodule\n")
    answer = make(source, clock={"port": "clk", "periodNs": 8})
    text = lines(pinned(answer))
    assert answer["clocks"] == NAMES
    assert [line for line in text if line.startswith("always")] == [
        f"always #4 {name} = ~{name};" for name in NAMES]
    assert "repeat (3) @(negedge wr_clk);" in text and "@(negedge rd_clk)" not in " ".join(text)
    assert "// The clock: 8 ns, as in the project settings." in text
    assert ("// The settings have one clock only. The others run with 8 ns too: change it here."
            in text)
    assert make(source, clock={"port": "clk", "periodNs": 8}) == answer
    assert "// The clocks: 10 ns each. Change them here." in lines(make(source)["text"])


def test_the_top_takes_the_clock_of_the_settings_first(make) -> None:
    source = ("module m(input a_clk, b_clk, output reg p, q);\n  always @(posedge a_clk) p <= 1;\n"
              "  always @(posedge b_clk) q <= 1;\nendmodule\n")
    asked = {"clock": {"port": "b_clk", "periodNs": 10}}
    assert make(source, top="m", **asked)["clocks"] == ["b_clk", "a_clk"]
    assert make(source, **asked)["clocks"] == ["a_clk", "b_clk"]


def test_a_clock_that_only_a_module_below_uses(make) -> None:
    answer = make("module m(input tick, rst_n, output [7:0] n);\n  counter u (.clk(tick), "
                  ".rst_n(rst_n), .enable(1'b1), .count(n));\nendmodule\n")
    assert answer["clocks"] == ["tick"]
    assert answer["resets"] == [{"name": "rst_n", "active": 0, "guessed": True}]


BLOCK = ("module low(input c, input reset, output reg [3:0] q);\n"
         "  always @(negedge c) if (!reset) q <= 0; else q <= q + 1;\nendmodule\n")


def test_a_module_of_a_block_is_found(make) -> None:
    service, project = make.service, make.project
    root = Path(project.root)
    (root / "blocks").mkdir()
    (root / "blocks/low.v").write_text(BLOCK, encoding="utf-8")
    (root / "src/m.sv").write_text("module m(input clk, input rst_n, output [3:0] q);\n"
                                   "  low u(.c(clk), .reset(rst_n), .q(q));\nendmodule\n",
                                   encoding="utf-8")
    now = service.replace_descriptor(service.open(project.descriptorPath), {
        **project.descriptor, "design": {**project.descriptor["design"], "top": "m",
                                         "sources": ["src/m.sv"]},
        "blocks": {"low": {"sources": ["blocks/low.v"], "clock": {"port": "c", "periodNs": 10},
                           "dieArea": [0, 0, 60, 60]}}})
    before = json.dumps(now.descriptor)
    answer = write_test(now, service, "low", "t")
    # Its pins, its clock with the edge, and its reset are read as those of every other module.
    text = lines(pinned(answer))
    assert (answer["clocks"], answer["resets"]) == (
        ["c"], [{"name": "reset", "active": 0, "guessed": True}])
    assert "logic c = 0;" in text and FALLS in text
    # The clock of a module above goes into the block.
    assert FALLS in lines(pinned(write_test(now, service, "m", "t")))
    assert json.dumps(now.descriptor) == before


def test_a_model_that_only_the_tests_use(make) -> None:
    answer = make(SOURCE % ("rst", "always @(posedge clk) if (rst) q <= 0; else q <= d;"),
                  testbenches=("tb/counter_tb.sv", "src/m.sv"))
    assert answer["clocks"] == ["clk"] and answer["resets"][0]["active"] == 1


LOW = ("module low(input c, input rst_n, output reg [3:0] q);\n"
       "  always @(%sedge c) if (!rst_n) q <= 0; else q <= q + 1;\nendmodule\n")
FALLS = ("// The reset is on for three clocks. Inputs change at the rising edge, the circuit works "
         "at the falling one.")
RISES = ("// The reset is on for three clocks. Inputs change at the falling edge, the circuit "
         "works at the rising one.")
OPEN = "// The reset is on for three clocks. Inputs change at the falling edge of the clock."


@pytest.mark.parametrize(("way", "inside", "said", "wait"), [
    ("neg", "low u(.c(clk), .rst_n(rst_n), .q(q));", FALLS, "repeat (4) @(posedge clk);"),
    ("neg", "low u(clk, rst_n, q);", FALLS, "repeat (4) @(posedge clk);"),
    ("neg", "wire c;\n  assign c = clk;\n  low u(.*);", FALLS, "repeat (4) @(posedge clk);"),
    ("pos", "low u(.c(clk), .rst_n(rst_n), .q(q));", RISES, "repeat (3) @(negedge clk);"),
    # Both edges, and a clock that goes only into a block without a source: the edge is not said.
    ("neg", "reg p;\n  always @(posedge clk) p <= 1;\n  low u(.c(clk), .rst_n(rst_n), .q(q));",
     OPEN, "repeat (3) @(negedge clk);"),
    ("pos", "sram u(.clk0(clk), .rst(rst_n), .q(q));", OPEN, "repeat (3) @(negedge clk);")])
def test_the_edge_at_which_the_blocks_below_work(make, way, inside, said, wait) -> None:
    text = lines(pinned(make(f"{LOW % way}module m(input clk, input rst_n, output [3:0] q);\n"
                             f"  {inside}\nendmodule\n")))
    at = text.index(said)
    assert text[at + 1:at + 3] == [wait, "rst_n = 1;"]


def test_a_clock_that_only_its_name_shows(make) -> None:
    head = "module m(input clk, rst_n, input [3:0] a, output [7:0] q);\n"
    answer = make(f"{head}  sram u(.clk0(clk), .addr0(a), .dout0(q));\nendmodule\n")
    text = lines(pinned(answer))
    assert answer["clocks"] == ["clk"]
    assert "logic clk = 0; // clock (guessed from the name)" in text
    assert "always #5 clk = ~clk;" in text and "// Set the inputs here, for example: a = 1;" in text
    # One that the source shows is no guess, and no other pin becomes a clock beside it.
    answer = make("module m(input clk, sck, en, output reg q);\n"
                  "  always @(posedge clk) q <= sck & en;\nendmodule\n")
    text = lines(pinned(answer))
    assert answer["clocks"] == ["clk"] and "guessed" not in answer["text"]
    assert "// Set the inputs here, for example: en = 1;" in text and "logic sck = 0;" in text
    text = pinned(make("module m(input clk, sck, output reg q);\n"
                       "  always @(posedge clk) q <= sck;\nendmodule\n"))
    assert "    // Set the inputs here.\n" in text


def test_a_circuit_that_works_at_the_falling_edge(make) -> None:
    text = lines(pinned(make(SOURCE % (
        "rst_n", "always @(negedge clk or negedge rst_n) if (!rst_n) q <= 0; else q <= d;"))))
    assert ("// The reset is on for three clocks. Inputs change at the rising edge, the circuit "
            "works at the falling one.") in text
    # The clock begins at 0: the third falling edge comes before the fourth rising one.
    assert "repeat (4) @(posedge clk);" in text and "repeat (2) @(posedge clk);" in text


@pytest.mark.parametrize(("period", "half", "limit", "said"), [
    (7.5, "3.75", "7500", "7.5"), (10.0, "5", "10000", "10"), (6.25, "3.125", "6250", "6.25"),
    (1000, "500", "1000000", "1000"), (0.5, "0.25", "500", "0.5"),
    # The time scale has no smaller step than 1 ps. The limit counts 1000 periods as they run.
    (3.333, "1.666", "3332", "3.333"), (0.0001, "0.001", "2", "0.0001")])
def test_the_period_of_the_settings(make, period, half, limit, said) -> None:
    text = pinned(make(SOURCE % ("rst", "always @(posedge clk) q <= d;"),
                       clock={"port": "clk", "periodNs": period}))
    assert f"  always #{half} clk = ~clk;\n" in text and f"    #{limit};\n" in text
    assert f"  // The clock: {said} ns, as in the project settings.\n" in text


def test_without_a_period_the_clock_has_10_ns(make) -> None:
    text = pinned(make(SOURCE % ("rst", "always @(posedge clk) q <= d;")))
    assert "  // The clock: 10 ns. Change it here.\n  always #5 clk = ~clk;\n" in text


def test_a_module_without_outputs(make) -> None:
    text = pinned(make("module m(input clk, input signed [3:0] a, inout [1:0] pad);\n"
                       "  always @(posedge clk) $display(a);\nendmodule\n"))
    only_a_written_value_makes_it_pass(text)
    assert ('    // if (SOMETHING_WRONG) $fatal(1, "say here what is wrong"); checks = checks + 1;'
            in text)
    assert '"No check is written yet. m has no output: say here what must be true."' in text
    assert "  wire [1:0]         pad;  // goes both ways: drive it with an assign\n" in text
    assert "  logic signed [3:0] a = '0;\n" in text


def test_the_parameters_that_the_test_needs(make) -> None:
    text = pinned(make(
        "module m #(parameter DEPTH = 16, parameter logic [7:0] INIT = 8'hF0,\n"
        "           localparam int AW = $clog2(DEPTH), localparam NEVER = 3)\n"
        "  (input [AW-1:0] a, input [`W-1:0] b, input [pkg::N-1:0] c, output [7:0] q);\n"
        "  localparam UNUSED = NEVER;\n  assign q = INIT;\nendmodule\n"))
    assert ("  // The parameters of m, with the values of its source.\n"
            "  parameter DEPTH = 16;\n  parameter logic [7:0] INIT = 8'hF0;\n"
            "  localparam int AW = $clog2(DEPTH);\n\n") in text
    assert "  m #(\n    .DEPTH(DEPTH),\n    .INIT(INIT)\n  ) dut (\n    .a(a),\n" in text
    assert "NEVER" not in text and "UNUSED" not in text


def test_one_local_name_that_needs_another(make) -> None:
    text = lines(pinned(make(
        "module m(a, q);\n  parameter W = 4;\n  localparam HALF = W / 2;\n  localparam X = 1;\n"
        "  localparam TOP = HALF - 1;\n  input [TOP:0] a;\n  output q;\n  assign q = ^a;\n"
        "endmodule\n")))
    assert [line for line in text if "param" in line and "//" not in line] == [
        "parameter W = 4;", "localparam HALF = W / 2;", "localparam TOP = HALF - 1;"]


def test_own_names_give_way_to_the_pins(make) -> None:
    text = pinned(make("module m #(parameter EXPECTED = 1) (input dut, dut_, output checks);\n"
                       "  assign checks = dut & dut_;\nendmodule\n"))
    assert "  ) dut__ (\n    .dut(dut),\n    .dut_(dut_),\n" in text
    assert "  int checks_ = 0;" in text and "if (checks_ == 0) $fatal" in text
    assert "// if (checks !== EXPECTED_) $fatal(" in text and "checks_ = checks_ + 1;" in text
    assert "in place of EXPECTED_.\n" in text
    only_a_written_value_makes_it_pass(text)
    taken = pinned(make("module m(input a, output q);\nendmodule\n", test="checks"))
    assert "module checks;\n" in taken and "  int checks_ = 0;" in taken


def test_a_type_of_a_package(make) -> None:
    text = pinned(make("module m(input clk, input pkg::mode_t mode, input en, output pkg::s_t s,\n"
                       "  output [1:0] q);\n  always @(posedge clk) q <= mode;\nendmodule\n"))
    # No value fits every type, so the person gives it one.
    assert "  pkg::mode_t mode;  // has no value yet: give it one below\n" in text
    assert "  pkg::s_t    s;\n" in text and "for example: en = 1;" in text
    assert "if (q !== EXPECTED)" in text


def test_the_words_of_the_language_are_those_of_the_window(make) -> None:
    window = (Path(__file__).parents[2] / "app/src/ide/fileNames.ts").read_text(encoding="utf-8")
    listed = re.search(r"const VERILOG = words\((.*?)\);", window, re.S)[1]
    assert WORDS == {word for part in re.findall(r'"([^"]*)"', listed) for word in part.split()}
    for name in ("class", "program", "always"):
        with pytest.raises(ProjectError, match="word of the language"):
            write_test(make.project, make.service, "counter", name)
    # A type of the language is none that the module would have to know.
    text = pinned(make("module m #(parameter shortreal S = 1.0) (input a, output q);\nendmodule\n"))
    assert "  parameter shortreal S = 1.0;\n" in text


NO_PINS = ("m has no pins, so there is nothing that a test can set or look at. Write its pins "
           "first.")


@pytest.mark.parametrize(("head", "why"), [
    ("(input [AW-1:0] din, output q)",
     "The width of din uses AW, and NanoMuck does not find AW in m."),
    ("#(parameter W = other(3)) (input a, output q)",
     "The parameter W uses other, and NanoMuck does not find other in m."),
    ("#(parameter mode_t W = 1) (input a, output q)",
     "The parameter W uses mode_t, and NanoMuck does not find mode_t in m."),
    ("(input a, bus.master b, other.x c)",
     "The pin b is an interface (bus.master). NanoMuck cannot write a test for one yet."),
    ("(input logic [7:0] a [0:3], output q)",
     "The pin a is an array (a[0:3]). NanoMuck cannot write a test for one yet."),
    ("(input state_t s, output q)",
     "The pin s has the type state_t. NanoMuck can write a test for wire, reg, logic, bit and a "
     "type of a package, as in pkg::name."),
    ("#(parameter type T = logic) (input a, output q)",
     "The parameter T is a type. NanoMuck cannot write a test with one yet."),
    ("#(parameter int T [2] = '{1, 2}) (input a, output q)",
     "The parameter T is an array. NanoMuck cannot write a test with one yet."),
    ("#(parameter int W) (input a, output q)",
     "The parameter W has no value in m, so the test does not know one."),
    ("#(parameter int W = 2, localparam int T [2] = '{1, 2}) (input [T[0]:0] a, output q)",
     "The parameter T is an array. NanoMuck cannot write a test with one yet."),
    ("(input a, output do)",
     "The pin do has a name that a test in SystemVerilog cannot use."),
    ("(input a, output \\q.1 )",
     "The pin \\q.1 has a name that a test in SystemVerilog cannot use."),
    ("(input a, output t)",
     "m has a pin with the name t. Give the test another name."),
    ("#(parameter t = 1) (input a, output q)",
     "m has a parameter with the name t. Give the test another name."),
    ("(input a, `MORE)", "NanoMuck could not read the pins of m."),
    ("(a, b)", "NanoMuck could not read the pins of m."),
    ("", NO_PINS), ("()", NO_PINS), ("#(parameter W = 1) ( )", NO_PINS),
    ("(input ref, output q)",
     "The pin ref has a name that a test in SystemVerilog cannot use."),
    ("#(parameter bins = 1) (input a, output q)",
     "The parameter bins has a name that a test in SystemVerilog cannot use."),
])
def test_what_gives_only_the_frame(make, head: str, why: str) -> None:
    assert framed(make(f"module m {head};\nendmodule\n")) == why


@pytest.mark.parametrize("source", [
    (Path(__file__).parents[2] / "examples/counter/src/counter.sv").read_text(encoding="utf-8")
    .replace("module counter", "module m"),
    "module m(input a, output q);\nendmodule\n",
    "module m(clk, q);\n  parameter signed [3:0] A = -1, B = 2;\n  localparam C = A * 2;\n"
    "  input clk;\n  output [C:0] q;\nendmodule\n"])
def test_the_text_is_a_module_without_pins_and_with_the_same_parameters(make, source) -> None:
    head = headers_of(source, "m.sv", set())["m"]
    text = pinned(make(source))
    made = headers_of(text, "t.sv", set())
    assert list(made) == ["t"] and made["t"].pins == ()
    same = [(one.name, one.type, one.value, one.local) for one in head.parameters]
    assert [(one.name, one.type, one.value, one.local) for one in made["t"].parameters] == same
    assert text.isascii() and "\r" not in text and not re.search(r"[ \t]\n", text)
    # What one of the two simulators does not take.
    assert not re.search(r"\.\*|clocking|program|'\{", text)
    assert text.count("begin") == len(re.findall(r"\bend\b", text)) == 2


def test_the_route(make) -> None:
    app = FastAPI()
    app.include_router(build_router(make.service))
    client, path = TestClient(app), make.project.descriptorPath
    before = {file: file.read_bytes() for file in Path(make.project.root).rglob("*")
              if file.is_file()}

    def ask(**more):
        return client.post(ROUTE, json={"descriptorPath": path, "module": "counter",
                                        "test": "my_test", **more})
    assert (ask().status_code, ask().json()["text"]) == (200, COUNTER)
    for more, why in (({"module": "my counter"}, "my counter"), ({"test": "2nd"}, "2nd"),
                      ({"test": "a\n"}, "name of a module"), ({"test": ""}, "name of a module"),
                      ({"test": "counter"}, "name of its own"), ({"test": "begin"}, "word of the")):
        answer = ask(**more)
        assert answer.status_code == 400 and why in answer.json()["detail"], more
    assert ask(descriptorPath=f"{path}.gone").status_code == 400
    assert ask(more=1).status_code == 422
    assert {file: file.read_bytes() for file in before} == before   # it only reads
    with pytest.raises(ProjectError):
        write_test(make.project, make.service, "counter", "counter")


def test_the_service_of_the_program_has_the_route(make) -> None:
    from nanomuckd.app import app

    answer = TestClient(app).post(ROUTE, json={"descriptorPath": make.project.descriptorPath,
                                               "module": "counter", "test": "my_test"})
    assert (answer.status_code, answer.json()["text"]) == (200, COUNTER)
