"""Two parts of an expression without an operator between them (nanomuckd/operator_hint.py).

Every message and column here is what Verilator 5.020 printed for this text."""

from __future__ import annotations

from pathlib import Path

import pytest
from nanomuckd.failures import SYNTAX_HINT, first_error, with_syntax_hint

HEAD = "module t (input logic a, input logic b, output logic y); "


def hint(tmp_path: Path, text: str, said: str, place: str) -> str | None:
    (tmp_path / "t.sv").write_text(text, encoding="utf-8")
    line = f"%Error: t.sv:{place}: syntax error, unexpected {said}"
    found = with_syntax_hint(tmp_path, first_error([line], ("t.sv",)))
    return found and found.hint


@pytest.mark.parametrize(("text", "said", "place", "left", "right"), [
    # A line of a first own design, in the two forms that were tried one after the other.
    ("\n none =   ( ~(|mem[op[26:22]]) ~(|high[15:0]) );", "'~'", "2:32",
     "~(|mem[op[26:22]])", "~(|high[15:0])"),
    ("\n none =   ( (|mem[op[26:22]]) (|high[15:0]) );", "'('", "2:31",
     "(|mem[op[26:22]])", "(|high[15:0])"),
    (HEAD + "assign y = a ~b; endmodule", "'~', expecting ',' or ';'", "1:71", "a", "~b"),
    (HEAD + "assign y = (a) !(b); endmodule", "'!', expecting ',' or ';'", "1:73", "(a)", "!(b)"),
    ("module t (input logic [3:0] a, input logic [3:0] b, output logic y); "
     "assign y = a[0] (b[1]); endmodule", "'(', expecting ',' or ';'", "1:86", "a[0]", "(b[1])"),
    (HEAD + "always_comb if ((a) (b)) y = 1; else y = 0; endmodule", "'('", "1:78", "(a)", "(b)"),
    ("module t (input logic a, input logic b, input logic c, output logic y); "
     "always_ff @(posedge c) y <= (a) (b); endmodule", "'('", "1:105", "(a)", "(b)"),
    ("module t #(parameter W = (4) (3)) (input logic a); endmodule", "'('", "1:30", "(4)", "(3)"),
    # No statement begins with ~, so no ; is missing at the end of the line before.
    (HEAD + "assign y = (a)\n  ~(b); endmodule", "'~', expecting ',' or ';'", "2:3",
     "(a)", "~(b)"),
    ("module t (input logic a, input logic b, output logic y);\n\tassign\ty = ( ~(|a)\t~(|b) );",
     "'~'", "2:21", "~(|a)", "~(|b)"),
])
def test_the_two_parts_are_named(
        tmp_path: Path, text: str, said: str, place: str, left: str, right: str) -> None:
    assert hint(tmp_path, text, said, place) == (
        f"Between {left} and {right} an operator is missing, such as & or |.")


@pytest.mark.parametrize(("text", "said", "place"), [
    # The name of the instance is missing.
    ("module t (input logic clk); m #(.W(8)) (.clk(clk)); endmodule",
     "'(', expecting IDENTIFIER or randomize", "1:40"),
    ("module t (input logic a, output logic y); wire b; and g1 (y, a, b) (y, a); endmodule",
     "'(', expecting ',' or ';'", "1:68"),
    # Behind a ? it may be the colon.
    (HEAD + "assign y = a ? (a) (b); endmodule", "'('", "1:77"),
    # In a list a comma can be missing as well.
    (HEAD + "assign y = {(a) (b)}; endmodule", "'(', expecting ',' or '}'", "1:75"),
    (HEAD + "assign y = {a[0] ~b}; endmodule", "'~', expecting ',' or '}'", "1:75"),
    (HEAD + "assign y = f((a) (b)); endmodule", "'(', expecting ')'", "1:75"),
    ('module t (input logic a); initial $display("%d", (a) (a)); endmodule',
     "'(', expecting ')' or ','", "1:54"),
    ("module t #(parameter W = (4)) (input logic a) (input logic b); endmodule",
     "'(', expecting ';'", "1:47"),
    # Here the ; of the line before is missing.
    (HEAD + "always_comb begin y = (a)\n  (y) = 1; end endmodule", "'(', expecting ';'", "2:3"),
    # A word of the language is no value, and other tokens say something else.
    (HEAD + "always_comb begin ~a; end endmodule", "'~'", "1:76"),
    (HEAD + "assign y = a b; endmodule", "IDENTIFIER, expecting ',' or ';'", "1:71"),
])
def test_it_says_nothing_where_something_else_can_be_missing(
        tmp_path: Path, text: str, said: str, place: str) -> None:
    assert "operator" not in (hint(tmp_path, text, said, place) or "")


def test_without_a_column_only_one_place_of_the_line_may_fit(tmp_path: Path) -> None:
    """Yosys names the line only."""
    from nanomuckd.failures import Reason

    def said(line: str) -> str | None:
        (tmp_path / "t.v").write_text(line, encoding="utf-8")
        found = with_syntax_hint(tmp_path, Reason("syntax error, unexpected '~'", "t.v", 1))
        return found and found.hint

    assert said("assign y = ( ~(a) ~(b) );") == (
        "Between ~(a) and ~(b) an operator is missing, such as & or |.")
    assert said("assign y = a ~b; assign z = c ~d;") == SYNTAX_HINT
    assert said('assign y = "a ~ b)" == a;') == SYNTAX_HINT


def test_long_parts_are_not_repeated(tmp_path: Path) -> None:
    long = f"({' + '.join(['value'] * 12)})"
    assert hint(tmp_path, f"assign y = {long} ~b;", "'~'", f"1:{13 + len(long)}") == (
        "In front of ~b an operator is missing, such as & or |.")
