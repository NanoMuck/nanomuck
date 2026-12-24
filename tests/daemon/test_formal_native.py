"""Small designs with one fault each, asked with the real Yosys: a broken rule is never proven.

Each of them was once called proven by one way of asking: Yosys compares the steps with one another
and leaves out what it saw before, it does not judge a rule or an assumption whose condition is
unknown, and a question about many steps forgets every way that an assumption ends before the last
one. NANOMUCK_NATIVE_TESTS=1 runs them (NanoMuck's Linux part, or the Yosys of a Linux system).
"""

import os

import pytest
from nanomuckd.runtime import detect_runtime
from test_formal import prove

pytestmark = pytest.mark.skipif(os.environ.get("NANOMUCK_NATIVE_TESTS") != "1",
                                reason="Requires native Yosys (NANOMUCK_NATIVE_TESTS=1)")
COUNT = "reg [4:0] c = 0; always @(posedge clk) c <= c + 1;\n"
# With a memory the solver knows no x, so everything unknown has to be a free value.
MEMORY = ("  reg [1:0] ram [0:3]; reg [1:0] out;\n"
          "  always @(posedge clk) begin ram[c[1:0]] <= c[1:0]; out <= ram[c[2:1]]; end\n"
          "  always @(posedge clk) cover (out == 3);\n")
RULE = "  always @(posedge clk) "
BROKEN = {
    # Registers that begin with the value of their reset: the second step looks like the first one.
    "reset": "input rst, input en); reg [3:0] n = 0;\n"
             "  always @(posedge clk) if (rst) n <= 0; else if (en) n <= n + 1;\n"
             "  initial assume (rst);\n  always @* assert (n < 5);",
    "fifo": "input rst, input push, input pop, input [3:0] d, output [3:0] q);\n"
            "  reg [3:0] mem [0:3]; reg [1:0] w = 0, r = 0; reg [2:0] n = 0; assign q = mem[r];\n"
            "  always @(posedge clk) if (rst) begin w <= 0; r <= 0; n <= 0; end else begin\n"
            "    if (push) begin mem[w] <= d; w <= w + 1; end if (pop) r <= r + 1;\n"
            "    n <= n + push - pop; end\n  initial assume (rst);\n  always @* assert (n <= 4);",
    # Only the first step sets it, and an induction begins behind this step.
    "first": "input a); reg bad = 0;\n  always @(posedge clk) if ($initstate) bad <= 1;\n"
             "  always @* assert (!bad);",
    # It can break at one time only, and one clock later an assumption ends this way.
    "ended": f"input a); {COUNT}  reg over = 0; always @(posedge clk) over <= a && c == 5;\n"
             f"{RULE}assert (!(a && c == 5));\n{RULE}assume (!over);",
    "x_in_if": f"input a); {COUNT}  reg r = 0; always @(posedge clk) if (c == 3) r <= 1'bx;\n"
               f"{RULE}if (r) assert (c == 20);",
    "x_in_assume": f"input a); {COUNT}  reg r = 0; always @(posedge clk) if (c == 3) r <= 1'bx;\n"
                   f"{RULE}if (c == 4) assume (r);\n{RULE}assert (c != 6);",
    "x_in_case": f"input a); {COUNT}  reg k; always @* case (c) 6: k = 1'bx; default: k = 0; "
                 f"endcase\n{RULE}if (k) assert (a);",
    "x_asked": f"input a); {COUNT}  reg r; always @(posedge clk) if (c == 31) r <= a;\n"
               f"{RULE}if (c == 10) assert (r !== 1'bx);",
    "undriven": f"input a); {COUNT}  wire w;\n{RULE}if (w) assert (c != 6);",
    "outside": f"input [2:0] i, input [4:0] a); {COUNT}  wire b = a[i];\n"
               f"{RULE}if (c == 6 && i > 4) assert (b == 0);",
    "by_zero": f"input [2:0] a, input [2:0] b); {COUNT}  wire [2:0] q = a / b;\n"
               f"{RULE}if (c == 6 && b == 0) assert (q == 7);",
    "both": f"input a, input b); {COUNT}  reg [1:0] y; always @* unique case (1'b1) a: y = 1; "
            f"b: y = 2; default: y = 0; endcase\n{RULE}if (c == 6 && a && b) assert (y != 0);",
    "loop": f"input b, output w); {COUNT}  assign w = ~(w & b);\n{RULE}if (c == 3) assert (!b);",
    # The same as the condition of a rule: nobody knows if it is true, so the rule counts.
    "outside_if": f"input [2:0] i, input [4:0] a); {COUNT}  wire b = a[i];\n"
                  f"{RULE}if (b && i > 4) assert (c != 6);",
    "by_zero_if": f"input [2:0] a, input [2:0] b); {COUNT}  wire [2:0] q = a % b;\n"
                  f"{RULE}if (q == 1 && b == 0) assert (c != 6);",
    "both_if": f"input a, input b); {COUNT}  reg [1:0] y; always @* unique case (1'b1) a: y = 1; "
               f"b: y = 2; default: y = 0; endcase\n{RULE}if (y == 0 && a) assert (c != 6);",
    "loop_if": f"input b, output w); {COUNT}  assign w = ~(w & b);\n"
               f"{RULE}if (w && b) assert (c != 6);",
    # A number that is always 0 has no bit left when the division is reached.
    "nothing_by_zero": f"input [2:0] b); {COUNT}  wire [2:0] q = 3'd0 % b;\n"
                       f"{RULE}if (c == 6 && b == 0) assert (q == 0);",
    # With a condition that is always true the tool decides what comes out, before anybody asks.
    "both_always": f"input a); {COUNT}  reg [1:0] y; always @* unique case (1'b1) a: y = 1; "
                   f"({{1'b0, a}} != 2'd2): y = 2; default: y = 0; endcase\n"
                   f"{RULE}if (c == 6 && a) assert (y != 1);",
    # Nobody drives the wire: for the solver that was a 0.
    "floating": f"input on, input a); {COUNT}  wire y = on ? a : 1'bz;\n"
                f"{RULE}if (c == 6 && !on) assert (y == 0);",
    "floating_start": f"input a); {COUNT}  reg r = 1'bz; always @(posedge clk) if (c == 31) r <= a;"
                      f"\n{RULE}if (c == 6) assert (r == 0);",
    "floating_if": f"input on, input a, inout p); {COUNT}  assign p = on ? a : 1'bz;\n"
                   f"{RULE}if (p && !on) assert (c != 6);",
}


LINE = "  reg [1:0] n = 0; always @(posedge clk) n <= n + 1;\n"
RAM = "input we, input [1:0] a, input [1:0] x); reg [3:0] r [0:3];\n"
WRITE = "\n  always @(posedge clk) if (we) r[a] <= {2'b0, x};\n  always @* assert (r[a] < 4);"
ROM = 'reg [7:0] r [0:3]; initial $readmemh("d.mem", r);\n  always @* assert (r[n] == '
CLEAR = ("  reg [7:0] r [0:3]; integer i;\n  initial begin for (i = 0; i < 4; i = i + 1) r[i] = 0;"
         " {} end\n  always @* assert (r[n] == ")
HALF = "  reg half = 0; always @(posedge clk) half <= !half;\n"
RIGHT_WORDS = "8'h11 * (n + 1));"
TWICE, UNKNOWN = "two parts of the design set ", "the tool does not know "
CLOCKS = "This design has more than one clock: clk and "
RESET = "always @(posedge clk or posedge rst) if (rst) "
WORDS = "reg r [0:3]; integer i; reg p = 0;\n"
WRITTEN = "  always @* if (p) assert (r[0] || r[1] || r[2] || r[3]);"
# Each of these was once proven, and each is wrong or cannot be judged. What it has to be now:
# broken after that many steps, or not checked with these words. (body, words or steps, settings)
NEVER_PROVEN = {
    # A constant on a wire that something else drives too: the solver looks only where both agree.
    "constant": ("input a); wire w; assign w = a; assign w = 1'b0;\n  always @* assert (!a);",
                 TWICE + "w."),
    "constant_register": ("input a); reg q = 0; always @(posedge clk) q <= a; wire w;\n"
                          "  assign w = q; assign w = 1'b0; always @* assert (!q);", TWICE + "w."),
    "constant_ready": ("input busy, output ready); assign ready = !busy; assign ready = 1'b1;\n"
                       "  always @* assert (ready);", TWICE + "ready."),
    "constant_bit": ("input a); wire [3:0] s; assign s = {3'b0, a}; assign s[0] = 1'b0;\n"
                     "  always @* assert (!a);", TWICE + "s."),
    "constant_elsewhere": (f"input a); {COUNT}  wire w; assign w = a; assign w = 1'b0;\n"
                           f"{RULE}if (c == 5 && a) assert (0);", TWICE + "w."),
    "constant_input": ("input a); wire w = a; part one (w); always @* assert (!a);\nendmodule\n"
                       "module part (input i); assign i = 1'b0;", TWICE),
    "two_values": ("input a, input b); wire w; assign w = a; assign w = b;\n"
                   "  always @* assert (a == b);", TWICE + "w."),
    # Several clocks, both edges or a clock made by the design, without the tick.
    "two_clocks": (f"input ck2); {LINE}  reg [1:0] s = 0; always @(posedge ck2) s <= n;\n"
                   f"  wire [1:0] lag = n - s;\n{RULE}assert (lag <= 1);", 2),
    "two_edges": (f"input a); {LINE}  reg [1:0] s = 0; always @(negedge clk) s <= n;\n"
                  "  always @* assert (s == n || s == n + 1);", 0),
    "divided": (f"input a); {LINE}{HALF}  reg [1:0] s = 0; always @(posedge half) s <= s + 1;\n"
                f"{RULE}assert (s == n);", 2),
    "gated": (f"input en); {LINE}  wire g = clk & en; reg [1:0] s = 0;\n"
              f"  always @(posedge g) s <= s + 1;\n{RULE}assert (s == n);", 1),
    "button": (f"input btn); {LINE}  reg led = 0, old = 0; always @(posedge btn) led <= !led;\n"
               f"  always @(posedge clk) old <= led;\n{RULE}if (n == 1) assert (led != old);", 1),
    "clock_of_a_part": (f"input ck2); {LINE}  wire [1:0] s; part one (ck2, n, s);\n"
                        "  always @* assert (s == n || s + 2'd1 == n);\nendmodule\n"
                        "module part (input c, input [1:0] d, output reg [1:0] q = 0);\n"
                        "  always @(posedge c) q <= d;", 1),
    "clock_of_a_rule": (f"input a); {LINE}  always @(negedge clk) assert (n != 1);", 0),
    # The steps are edges of the clock with several clocks too: this one breaks at the eighth.
    "last_edge": (f"input a); {COUNT}{RULE}assert (c != 7);", 7, {"multiclock": True, "depth": 8}),
    # At one moment a clock made from a register and the value behind it change: who is first?
    "same_moment": (f"input a); {LINE}{HALF}  reg [1:0] s = 0; always @(posedge half) s <= n;\n"
                    "  always @* assert (s != 3);", "a register makes the clock half"),
    "stopped": (f"input a); {LINE}  reg d = 0; always @(negedge clk) d <= n[0];\n"
                "  always @* assume (!clk);\n  always @* assert (n != 2);",
                "the assume lines do not let the clock clk tick"),
    # In the block of an asynchronous reset the tool forgets the if around the rule.
    "rule_with_reset": ("input rst); reg [3:0] n = 0;\n  always @(posedge clk or posedge rst) "
                        "if (rst) n <= 0;\n  else begin n <= n + 1; assert (n != 3); end", 2),
    "rule_in_reset": ("input rst); reg [3:0] n = 0;\n  always @(posedge clk or posedge rst) "
                      "if (rst) begin n <= 0; assert (n != 3); end\n  else n <= n + 1;",
                      "stands in the reset part of a block"),
    # What a file or an initial block writes last is what counts.
    "word_twice": (f"input a); {LINE}  {ROM}{RIGHT_WORDS}", 1, {"file": "11 22 33 44\n@2 55\n"}),
    "word_missing": (f"input a); {LINE}  {ROM}{RIGHT_WORDS}", 1, {"file": "11 22 @3 44\n"}),
    "loop_then_word": (f"input a); {LINE}{CLEAR.format('r[1] = 9;')}0);", 0),
    "loop_then_file": (f"input a); {LINE}{CLEAR.format('$readmemh(~d.mem~, r);')}0);", 0,
                       {"file": "11 22 33 44\n"}),
    "file_then_if": (f"input a); reg q; initial q = 0;\n{LINE}"
                     f"{CLEAR.format('if (q) $readmemh(~d.mem~, r);')}{RIGHT_WORDS}",
                     "loads a data file only if q says so", {"file": "11 22 33 44\n"}),
    "word_without_a_value": ("input [1:0] a); reg [3:0] r [0:3];\n  initial begin r[0] = 0; "
                             "r[1] = 0; r[3] = 0; end\n  always @* assert (r[a] == 0);", 0),
    "memory_with_a_loop": (RAM + "  integer i; initial for (i = 0; i < 4; i = i + 1) r[i] = 0;"
                           + WRITE.replace("< 4", "< 3"), 0),
    "past_five_words": ("input [2:0] a); reg r [0:4]; integer i;\n  initial for (i = 0; i < 5; "
                        "i = i + 1) r[i] = 0;\n  always @* assert (r[a] == 0);", 0),
    "started_twice": ("input a); reg [1:0] r = 1; always @(posedge clk) if (a) r <= r;\n"
                      "  initial r = 2;\n  always @* assert (r == 1);",
                      "gives r two different start values"),
    # A proof knows no time.
    "delay": (f"input a); reg rst; initial begin rst = 1; #20 rst = 0; end\n{RULE}assert (!rst);",
              "a proof knows no time and leaves out #20."),
    "delay_on_a_wire": ("input a); wire #3 w = a; always @* assert (w == a);", "leaves out #3."),
    "time": ("input a); reg q = 0; always @(posedge clk) if ($time > 5) q <= 1;\n"
             "  always @* assert (!q);", UNKNOWN + "$time."),
    "random": ("input a); reg [2:0] q = 0; always @(posedge clk) q <= $urandom;\n"
               "  always @* assert (q < 2);", UNKNOWN + "$urandom."),
    # The tool makes a new wire of one bit from this name, and one bit is below 5.
    "inside": ("input a); part u (clk); always @* assert (u.c < 5);\nendmodule\n"
               "module part (input clk);\n  " + COUNT, "reads u.c inside another module"),
    # Rules that the tool never sees.
    "bound": (f"input a); {LINE}  always @* assert (n <= 3);\nendmodule\n"
              "module rules (input clk, input [1:0] n); always @(posedge clk) assert (n != 2);\n"
              "endmodule\nbind m rules r (clk, n);\nmodule last;", "leaves out the line with bind"),
    "black_box": (f"input a, output y); {LINE}  part u (y); always @* assert (n <= 3);\nendmodule\n"
                  "(* blackbox *) module part (output y); assign y = 1; always @* assert (!y);",
                  "blackbox"),
    # The reset comes and goes between two edges of the clock, and a latch opens there.
    "reset_between": (f"input rst); reg q = 0, p = 0, was = 0;\n  {RESET}q <= 0; else q <= !q;\n"
                      "  always @(posedge clk) begin p <= !p; if (rst) was <= 1; end\n"
                      "  always @* if (!was && !rst) assert (q == p);", 0),
    "latch_between": ("input on, input d); reg q = 0, s = 0, was = 0; always @* if (on) q = d;\n"
                      "  always @(posedge clk) begin s <= q; if (on) was <= 1; end\n"
                      "  always @* if (!was && !on) assert (!s);", 0),
    "load": ("input load, input d); reg q = 0;\n  always @(posedge clk or posedge load) "
             "if (load) q <= d; else q <= !q;\n  always @* if (load) assert (q == d);",
             "q takes a value that can change without its clock"),
    "set_and_reset": ("input s, input r); reg q = 0;\n"
                      "  always @(posedge clk or posedge s or posedge r)\n"
                      "    if (r) q <= 0; else if (s) q <= 1; else q <= !q;\n"
                      "  always @* if (s && !r) assert (q);", "q has a set and a reset"),
    # What starts a block, and in which order its lines work.
    "forgotten_edge": ("input d); reg q; always @(clk) q = d;\n  always @* assert (q == d);",
                       "works only when clk changes, but it also uses d."),
    "short_list": ("input a, input b); reg y; always @(a) y = a & b;\n"
                   "  always @* assert (y == (a & b));",
                   "works only when a changes, but it also uses b."),
    "never_started": ("input a); reg y; always @* y = 1; always @* if (!a) assert (y);",
                      "this block reads nothing"),
    "function_outside": ("input a, input b); wire y;\n  function f; input x; f = x & b; "
                         "endfunction\n  assign y = f(a); always @* assert (y == (a & b));",
                         "the function f uses b"),
    # The tool lets go of the kept value for y also, and says y = a & b.
    "latch_in_use": ("input a, input b, input s); reg t, y;\n"
                     "  always @* begin if (s) t = a; y = t & b; end\n"
                     "  always @* assert (y == (a & b));",
                     "keeps the old value of t in some cases"),
    "latch_handed_on": ("input a, input s); reg t, y; wire w = s ? a : t; always @* t = w;\n"
                        "  always @* y = w; always @* assert (y == a);",
                        "keeps the old value of t in some cases"),
    "race_of_a_rule": ("input a); reg [1:0] n = 0, p = 0; always @(posedge clk) n = n + 1;\n"
                       f"  always @(posedge clk) p <= p + 1;\n{RULE}assert (n == p);",
                       "and a rule uses it at the same edge of clk"),
    "race_of_the_past": ("input a); reg [1:0] n = 0, p = 0; reg on = 0;\n"
                         "  always @(posedge clk) n = n + 1;\n"
                         "  always @(posedge clk) begin p <= p + 1; on <= 1; end\n"
                         f"{RULE}if (on) assert ($past(n) + 2'd1 == p);", "sets n with = and"),
    "used_before": ("input a); reg y, t; always @* begin y = t; t = a; end\n"
                    "  always @* assert (y == a);", "uses t before it sets t"),
    "rule_before": ("input a); reg t; always @* begin assert (t == a); t = a; end",
                    "uses t before it sets t"),
    "both_signs": ("input rst); reg n = 0, p = 0; always @(posedge clk) p <= rst;\n"
                   "  always @(posedge clk) begin n <= !n; if (rst) n = 0; end\n"
                   "  always @* if (p) assert (!n);", "sets n with = and with <=."),
    "both_signs_at_first": ("input a); reg n; initial begin n <= 1; n = 0; end\n"
                            "  always @(posedge clk) n <= n;\n  always @* assert (!n);",
                            "sets n with = and with <=."),
    "race": ("input a); reg [1:0] n = 0, b = 0; reg p = 0; always @(posedge clk) n = n + 1;\n"
             "  always @(posedge clk) begin b = n; p = 1; end\n  always @* if (p) assert (b != n);",
             "one block sets n with = and another block uses it at the same edge of clk"),
    "two_writers": ("input a, input d); reg r [0:1]; reg s = 0, p = 0;\n  initial begin r[0] = 0; "
                    "r[1] = 0; end\n  always @(posedge clk) r[a] <= d;\n  always @(posedge clk) "
                    "r[0] <= 1;\n  always @(posedge clk) begin s <= !a; p <= d; end\n"
                    "  always @* if (s) assert (r[0] == p);", "two blocks write"),
    # A word that the memory does not have, and a bit that the signal does not have.
    "past_four_words": ("input [2:0] a); reg r [0:3]; integer i;\n  initial for (i = 0; i < 4; "
                        "i = i + 1) r[i] = 0;\n  always @* assert (r[a] == 0);", 0),
    "write_past": (f"input we, input [2:0] a); {WORDS}  initial for (i = 0; i < 4; i = i + 1) "
                   "r[i] = 0;\n  always @(posedge clk) begin if (we) r[a] <= 1; p <= we; end\n"
                   + WRITTEN, 0),
    "wires_past_the_end": ("input [2:0] a); wire s [0:3]; genvar i; generate\n"
                           "  for (i = 0; i < 4; i = i + 1) begin : g assign s[i] = 1; end "
                           "endgenerate\n  wire y = s[a]; always @* assert (y);",
                           "nobody knows if this address goes past the last word of s"),
    "wires_by_a_sum": ("input [1:0] a); wire s [0:3]; genvar i; generate\n"
                       "  for (i = 0; i < 4; i = i + 1) begin : g assign s[i] = 1; end "
                       "endgenerate\n  wire y = s[a + 1]; always @* assert (y);",
                       "nobody knows if this address goes past the last word of s"),
    "wires_by_shifted": ("input [1:0] a); wire s [0:3]; genvar i; generate\n"
                         "  for (i = 0; i < 4; i = i + 1) begin : g assign s[i] = i == 0; end "
                         "endgenerate\n  wire y = s[{a, 2'b00}]; always @* assert (y);",
                         "nobody knows if this address goes past the last word of s"),
    "wire_behind_the_last": ("input a); wire s [0:3]; genvar i; generate\n"
                             "  for (i = 0; i < 4; i = i + 1) begin : g assign s[i] = 1; end "
                             "endgenerate\n  wire y = s[4]; always @* assert (y);", 0),
    "write_past_registers": (f"input rst, input we, input [2:0] a); {WORDS}  {RESET}for (i = 0; "
                             "i < 4; i = i + 1) r[i] <= 0; else if (we) r[a] <= 1;\n"
                             f"  {RESET}p <= 0; else p <= we;\n" + WRITTEN,
                             "an address can go past the last word of r (4 words)"),
    "bits_below_0": ("input y, input [1:0] v); reg [1:0] o; always @* begin o = 0; o[y -: 2] = v; "
                     "end\n  always @* if (!y) assert (!o[0]);", "below the first bit"),
    "never_0_or_1": ("input d); reg q; always @(posedge clk) q <= d;\n"
                     "  always @* assert (q === 1'b0 || q === 1'b1);", 0),
    "asks_for_z": ("input on, input a); wire w = on ? a : 1'bz;\n"
                   "  always @* if (!on) assert (w === 1'bz);", "this line asks for z"),
}
# Right, and the tool cannot read them. A beginner gets words that help.
IN_OTHER_WORDS = {
    "name_of_the_module": ("input [1:0] a); reg m [0:3]; integer i;\n"
                           "  initial for (i = 0; i < 4; i = i + 1) m[i] = 0;\n"
                           "  always @(posedge clk) m[a] <= 0;\n  always @* assert (!m[1]);",
                           "the memory m has the same name as its module", "m_words"),
    "name_in_a_loop": ("input [1:0] d); genvar g;\n  generate for (g = 0; g < 2; g = g + 1) "
                       "begin : e\n  always @* same: assert (d[g] || !d[g]);\n  end endgenerate",
                       "the rule same stands in a generate loop", "Take the name and its colon"),
    "bits_together": ("input y, input [1:0] d); reg b = 0; reg [1:0] a = 0;\n"
                      "  always @(posedge clk) {b, a[y]} <= d;\n  always @* assert (a < 4);",
                      "one bit at a place that changes inside { }", "one line for each signal"),
}
# Right designs that ended as "Rule broken" or "Not checked" without need, and everyday designs
# with a warning that is known to be harmless. (body, settings and a part of the notes)
RIGHT = {
    "let_go": "input a, output w); assign w = a; assign w = 1'bz; always @* assert (w == a);",
    "falling_edge": ("input x); reg a = 0, b = 0; always @(posedge clk) a <= x;\n"
                     "  always @(negedge clk) b <= a;\n  always @(posedge clk) assert (b == a);",
                     {"notes": "This design uses both edges of its clock clk."}),
    "divided": (f"input a); {HALF}  reg [2:0] s = 0;\n"
                "  always @(posedge half) s <= s == 5 ? 0 : s + 1;\n  always @* assert (s < 6);",
                {"notes": "This design has more than one clock: half and clk."}),
    "gated": ("input a); reg en; always @* if (!clk) en = a; wire g = clk & en; reg [1:0] s = 0;\n"
              "  always @(posedge g) s <= s == 2 ? 0 : s + 1;\n  always @* assert (s != 3);",
              {"notes": "This design makes its clock itself: g."}),
    "rule_with_reset": ("input rst); reg [3:0] n = 0;\n  always @(posedge clk or posedge rst) "
                        "if (rst) n <= 0;\n  else begin if (n < 6) n <= n + 1; assert (n < 7); "
                        "end", {"notes": "the asynchronous reset rst can change at any time"}),
    "counter_with_reset": (f"input rst); reg [2:0] n = 0; {RESET}n <= 0;\n"
                           "  else n <= n == 5 ? 0 : n + 1;\n"
                           "  always @* begin assert (n < 6); if (rst) assert (n == 0); end",
                           {"notes": "the asynchronous reset rst can change at any time"}),
    "table": ("input [2:0] d); reg [3:0] y; always @* case (d) 0: y = 1; 1: y = 2; 2: y = 3; "
              "3: y = 4;\n    4: y = 5; 5: y = 6; 6: y = 7; 7: y = 8; endcase\n"
              "  always @* assert (y == d + 1);"),
    "one_loop_name": ("input rst, input [1:0] a, input d); integer i; reg [3:0] q = 0, s = 0;\n"
                      "  always @(posedge clk) if (rst) for (i = 0; i < 4; i = i + 1) q[i] <= 0; "
                      "else q[a] <= d;\n  always @(posedge clk) if (rst) for (i = 0; i < 4; "
                      "i = i + 1) s[i] <= 0; else s[a] <= d;\n  always @* assert (q == s);"),
    # An array of wires. Yosys cannot read it as a memory, so its addresses are judged by the text.
    "wires_in_a_row": ("input [3:0] a); wire [2:0] s [0:4]; assign s[0] = 0; genvar i; generate\n"
                       "  for (i = 0; i < 4; i = i + 1) begin : g assign s[i + 1] = s[i] + a[i]; "
                       "end endgenerate\n  always @* assert (s[4] == a[0] + a[1] + a[2] + a[3]);"),
    "wires_by_a_number": ("input [1:0] a, input [7:0] d); wire [1:0] s [0:3]; genvar i; generate\n"
                          "  for (i = 0; i < 4; i = i + 1) begin : g assign s[i] = d[2 * i +: 2]; "
                          "end endgenerate\n  wire [1:0] y = s[a]; always @* if (a == 2) "
                          "assert (y == d[5:4]);"),
    # Five words need three bits: 5, 6 and 7 write nothing, in the registers as in a simulation.
    "five_words_with_reset": ("input rst, input [2:0] a, input [1:0] d); reg [1:0] r [0:4];\n"
                              "  integer i; initial for (i = 0; i < 5; i = i + 1) r[i] = 0;\n"
                              f"  {RESET}for (i = 0; i < 5; i = i + 1) r[i] <= 0;\n"
                              "  else if (d != 3) r[a] <= d;\n"
                              "  always @* if (a < 5) assert (r[a] != 3);",
                              {"notes": "the asynchronous reset rst"}),
    # A loop that clears all words is one block, and it sets them with <=.
    "clear_in_a_loop": ("input rst, input we, input [1:0] a, input [3:0] d); reg [3:0] r [0:3];\n"
                        "  integer i; reg on = 0; reg [3:0] q = 0;\n"
                        "  always @(posedge clk) begin on <= rst;\n"
                        "    if (rst) for (i = 0; i < 4; i = i + 1) r[i] <= 0;\n"
                        "    else begin if (we) r[a] <= d; q <= r[a]; end end\n"
                        "  always @* if (on) assert (r[a] == 0);\n"
                        f"{RULE}if (on) assert (r[1] == 0);"),
    # All cases are there, so nothing is kept.
    "all_cases": ("input [1:0] s); reg [1:0] t, y; always @* begin\n"
                  "    case (s) 0: t = 1; 1: t = 2; 2: t = 3; 3: t = 0; endcase y = t - 1; end\n"
                  "  always @* assert (y == s);"),
    "latch_beside": ("input a, input s); reg t = 0, y; always @* begin if (s) t = a; y = !s; end\n"
                     "  wire z = t; always @* if (s) assert (z == a); always @* assert (y != s);"),
    "own_function": ("input a, input b); wire y;\n  function f; input x, z; f = x & z; "
                     "endfunction\n  assign y = f(a, b); always @* assert (y == (a & b));"),
    "set_then_used": ("input a); reg y, t; always @* begin t = !a; y = !t; end\n"
                      "  always @* assert (y == a);"),
    "address_below_the_end": ("input we, input [2:0] a, input [1:0] x); reg [3:0] r [0:5];\n"
                              "  integer i; initial for (i = 0; i < 6; i = i + 1) r[i] = 0;\n"
                              "  always @(posedge clk) if (we && a < 6) r[a] <= {2'b0, x};\n"
                              "  always @* if (a < 6) assert (r[a] < 4);"),
    "start_lines": RAM + "  initial begin r[0] = 0; r[1] = 0; r[2] = 0; r[3] = 0; end" + WRITE,
    "start_loop": RAM + "  integer i; initial for (i = 0; i < 4; i = i + 1) r[i] = 0;" + WRITE,
    "last_words_first": (f"input a); {LINE}  {ROM}{RIGHT_WORDS}",
                         {"file": "@2 33 44\n@0 11 22\n"}),
    "word_twice": (f"input a); {LINE}  {ROM}{RIGHT_WORDS}", {"file": "11 22 99 44\n@2 33\n"}),
    "places_from_4": ("input [1:0] a); reg [7:0] r [4:7]; initial $readmemh(\"d.mem\", r);\n"
                      "  always @* assert (r[{1'b1, a}] == {2{4'd1 + {2'b0, a}}});",
                      {"file": "@6 33 44\n@4 11\n22\n"}),
    "loop_then_file": (f"input a); {LINE}{CLEAR.format('$readmemh(~d.mem~, r);')}{RIGHT_WORDS}",
                       {"file": "11 22 33 44\n"}),
    "past_four_words": (f"input [2:0] a); {WORDS}  initial for (i = 0; i < 4; i = i + 1) "
                        "r[i] = 0;\n  always @* if (a < 4) assert (r[a] == 0);",
                        {"notes": "An address can go past the last word of r (4 words)"}),
    "comma": (f"input a); {COUNT}{RULE}assume (!a || c != 3);\n{RULE}assert (!(a && c == 3));",
              {"source": "a,b.sv"}),
    "register_delay": ("input a); reg [1:0] c = 0;\n"
                       "  always @(posedge clk) c <= #1 c == 2 ? 0 : c + 1;\n"
                       "  always @* assert (c != 3);",
                       {"notes": "The proof leaves out #1 in lamps.sv, line 2."}),
    # Harmless warnings.
    "circle": "input x); wire a, b; assign a = b & x; assign b = a & x;\n"
              "  always @* if (!x) assert (!a);",
    "three_states": "input on, input a); wire b = on ? a : 1'bz;\n"
                    "  always @* if (on) assert (b == a);",
    "no_wire_line": "input x); assign w = x; always @* assert (w == x);",
    "other_width": "input x); wire [1:0] v = {x, 1'b1}; wire [5:0] o; part one (v, o);\n"
                   "  always @* assert (o == {4'b0, x, 1'b1});\nendmodule\n"
                   "module part (input [3:0] a, output [3:0] q); assign q = a;",
    "behind_the_end": "input [1:0] i); reg [2:0] v = 3'b010; always @(posedge clk) v <= v;\n"
                      "  always @* if (i < 3) assert (v[i] == (i == 1));",
    "all_words_at_once": "input x); reg [1:0] r [0:3]; integer i; reg s = 0;\n"
                         "  always @(posedge clk) if (x) begin\n"
                         "    for (i = 0; i < 4; i = i + 1) r[i] <= i; s <= 1; end\n"
                         "  always @* if (s) assert (r[2] == 2);",
    "printed": f"input a); {LINE}  initial $display(\"start\"); always @(posedge clk) "
               "$display(\"n %d\", n);\n  always @* assert (n < 4);",
}


def ask(folder, body, file=None, **config):
    _, _, error, _, report = prove(folder, detect_runtime(), **{
        "text": f"module m (input clk, {body}\nendmodule\n", "top": "m", "depth": 12,
        "files": {"d.mem": file} if file else None, **config})
    report["said"] = error and error.reason.message
    return error and error.reason.category, report


@pytest.mark.parametrize("mode", ["bounded", "induction"])
@pytest.mark.parametrize("name", NEVER_PROVEN)
def test_what_the_tool_reads_in_another_way_is_never_proven(tmp_path, name, mode):
    body, expected, config = (*NEVER_PROVEN[name], {})[:3]
    ending, report = ask(tmp_path, body.replace("~", '"'), **{"depth": 8, "mode": mode, **config})
    assert report["passed"] is False
    if isinstance(expected, int):
        assert (ending, report["holdsForSteps"]) == ("rule_broken", expected)
    else:
        assert ending == "not_checked" and expected in report["said"]


@pytest.mark.parametrize("name", RIGHT)
def test_right_designs_are_proven_and_not_only_not_checked(tmp_path, name):
    given = RIGHT[name] if isinstance(RIGHT[name], tuple) else (RIGHT[name], {})
    config = {"depth": 8, **given[1]}
    notes = config.pop("notes", None)
    ending, report = ask(tmp_path, given[0].replace("~", '"'), **config)
    assert (ending, report["passed"], report["rules"][0]["tried"]) == (None, True, True)
    if notes:
        assert any(notes in note for note in report["notes"])
    else:
        assert report["notes"] == (["Every clock ticks at its own time in this proof."]
                                   if config.get("multiclock") else [])


@pytest.mark.parametrize("name", IN_OTHER_WORDS)
def test_what_the_tool_cannot_read_is_said_in_plain_words(tmp_path, name):
    body, said, hint = IN_OTHER_WORDS[name]
    _, _, error, _, report = prove(tmp_path, detect_runtime(), text=(
        f"module m (input clk, {body}\nendmodule\n"), top="m", depth=4)
    assert error.reason.category == "not_checked" and error.reason.line
    assert said in error.reason.message and hint in error.reason.hint


def test_a_proof_for_all_time_needs_ways_that_go_on(tmp_path):
    body = (f"input a); {COUNT}  always @* assume (c != 5);\n  always @* assert (c != 6);")
    ending, report = ask(tmp_path, body, depth=3, mode="induction")
    assert ending == "not_checked" and "let no case run for 35 steps" in report["said"]


def test_a_rule_that_is_not_in_the_design_is_named(tmp_path):
    body = (f"input a); {LINE}  always @* assert (n < 4);\nendmodule\n"
            "module alone (input b); always @* assert (b);")
    ending, report = ask(tmp_path, body, depth=3)
    assert ending is None and any(
        "This rule is not part of the proof: lamps.sv, line 4." in note
        for note in report["notes"])


def test_an_assumption_behind_the_last_step_takes_nothing_away(tmp_path):
    """The cover line and the rule come up at the last step; one step later every way ends."""
    ending, report = ask(tmp_path, f"input a); {COUNT}{RULE}if (c == 7 && a) assert (c < 8);\n"
                         f"{RULE}assume (c != 8);\n{RULE}cover (c == 7 && a);", depth=8)
    assert ending is None and report["rules"][0]["tried"] is True
    assert report["covers"][0]["result"] == "reached"


@pytest.mark.parametrize("mode", ["bounded", "induction"])
@pytest.mark.parametrize("memory", [False, True])
@pytest.mark.parametrize("name", BROKEN)
def test_a_broken_rule_is_never_proven(tmp_path, name, memory, mode):
    body = BROKEN[name]
    if memory:
        body += ("\n" if "] c = 0" in body else "\n  " + COUNT) + MEMORY
    ending, report = ask(tmp_path, body, mode=mode)
    assert report["passed"] is False
    if mode == "bounded":
        assert ending == "rule_broken" and report["holdsForSteps"] < 12


def test_a_block_that_sets_the_signal_of_another_one_is_not_proven(tmp_path):
    for mode in ("bounded", "induction"):
        ending, report = ask(tmp_path / mode, "input a); reg q = 0;\n"
                             "  always @(posedge clk) q <= a;\n  always @(posedge clk) q <= 0;\n"
                             "  always @(posedge clk) assert (!q);", mode=mode)
        assert (ending, report["passed"]) == ("not_checked", False)


def test_right_rules_are_still_proven(tmp_path):
    known = ("input rst, input a); reg r; reg past = 0;\n  always @(posedge clk) begin past <= 1; "
             "r <= rst ? 1'b0 : a; end\n  initial assume (rst);\n  always @(posedge clk) if (past) "
             "assert (r !== 1'bx);")
    for mode in ("bounded", "induction"):
        ending, report = ask(tmp_path / mode, known, mode=mode)
        assert (ending, report["passed"], report["rules"][0]["tried"]) == (None, True, True)


def test_an_assumption_that_no_value_can_meet_checks_nothing(tmp_path):
    for mode in ("bounded", "induction"):
        ending, report = ask(tmp_path / mode, "input [2:0] i, input [4:0] a, input b); reg q = 0;\n"
                             "  wire w = a[i]; always @(posedge clk) q <= b;\n"
                             "  always @(posedge clk) assume (i > 4 && w && !w);\n"
                             "  always @(posedge clk) assert (!q);", mode=mode)
        assert (ending, report["passed"]) == ("not_checked", False)


def test_an_assumption_whose_condition_nobody_knows_still_counts(tmp_path):
    """In a design that asks for x the solver knows x: it must not find a way around both."""
    body = ("input a); reg q = 0; reg r; wire w; always @(posedge clk) begin q <= a; r <= w; end\n"
            "  always @* if (r) assume (0);\n  always @* if (!r) assume (0);\n"
            "  always @(posedge clk) if (q) assert (r === 1'bx || r !== 1'bx);")
    for mode in ("bounded", "induction"):
        _, report = ask(tmp_path / mode, body, mode=mode)
        assert (report["passed"], report["assumptionsSatisfiable"]) == (False, False)


def test_a_register_without_a_start_value_begins_with_any_0_or_1(tmp_path):
    """The rule holds for both, so the steps and the induction have to say the same."""
    twins = ("input a); reg r, s; reg [4:0] c = 0;\n  always @(posedge clk) begin c <= c + 1; "
             "s <= r; if (c == 31) r <= a; end\n  always @(posedge clk) if (c == 10) "
             "assert ((r ^ s) == 0);")
    for mode in ("bounded", "induction"):
        for name, body, passed in (("right", twins, True),
                                   ("wrong", twins.replace("== 0);", "== 0 && !r);"), False)):
            _, report = ask(tmp_path / f"{mode}-{name}", body, mode=mode)
            assert report["passed"] is passed


def test_a_cover_line_and_an_if_that_an_assumption_excludes_are_not_reached(tmp_path):
    ending, report = ask(tmp_path, "input bad); reg q = 0; always @(posedge clk) q <= !q;\n"
                         "  always @(posedge clk) assume (!bad);\n  always @* cover (bad);\n"
                         "  always @* if (bad) assert (q || !q);\n  always @* cover (q);")
    assert ending is None and [rule["tried"] for rule in report["rules"]] == [False]
    assert [cover["result"] for cover in report["covers"]] == ["not_reached", "reached"]
