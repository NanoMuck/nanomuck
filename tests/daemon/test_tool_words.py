"""What a message of Verilator or Icarus Verilog means (nanomuckd/tool_words.py), and one entry for
one mistake that they report many times. The fixtures are the words of Verilator 5.020 and of
Icarus Verilog 12, from real runs."""

from __future__ import annotations

import re
from pathlib import Path

import pytest
from nanomuckd import tool_words
from nanomuckd.failures import (
    SYNTAX_HINT,
    Reason,
    _reported,
    diagnostics,
    first_error,
    with_syntax_hint,
)
from nanomuckd.problem_rows import (
    at_declaration,
    declared,
    look_first,
    of_lint,
    one_per_problem,
)
from nanomuckd.run_verdict import Finding, _lint

MESSAGES = Path(__file__).parent / "fixtures" / "verilator-messages"


def printed(name: str) -> list[str]:
    return (MESSAGES / f"{name}.txt").read_text(encoding="utf-8").splitlines()


def test_a_signal_that_is_too_short_is_one_entry_for_all_its_places() -> None:
    [found] = diagnostics(printed("wrong-width"), ())
    assert (found.message, found.hint) == (
        "x has 9 bits, and 7 places use it with 10 bits: lines 13, 15, 16, 22, 32 and 37.",
        "If x has to hold 10 bits, correct the width once, where it is declared: [9:0]. If its 9 "
        "bits are right, these lines can stay: upper bits that it gets are cut off, and missing "
        "ones are filled up where it is used. But x can never reach a value that needs more bits "
        "than it has.")
    assert (found.file, found.line, found.severity, found.code) == (
        "src/vga_timing.v", 13, "warning", "WIDTHTRUNC")
    assert found.places == 7 and len(found.said) == 7
    assert found.said[0] == (
        "line 13: WIDTHTRUNC: Operator ASSIGNDLY expects 9 bits on the Assign RHS, but Assign "
        "RHS's CONST '10'h0' generates 10 bits.")


def test_the_entry_opens_the_line_that_declares_the_signal(tmp_path: Path) -> None:
    [found] = diagnostics(printed("wrong-width"), ())
    (tmp_path / "src").mkdir()
    (tmp_path / "src/vga_timing.v").write_text(
        "module vga_timing (\n    input clk, // reg x\n    output reg [8:0] x,\n    output y\n);\n"
        "always @(posedge clk) x <= 10'd0;\nendmodule\n", encoding="utf-8")
    assert at_declaration(tmp_path, found).line == 3
    assert at_declaration(tmp_path / "gone", found).line == 13
    other = Reason("Signal unoptimizable", "src/vga_timing.v", 6)
    assert at_declaration(tmp_path, other) is other


def test_a_missing_module_and_the_warnings_before_it() -> None:
    lines = printed("missing-module")
    names = ("src/vga_top.v", "src/vga_timing.v")
    width, pin, missing = diagnostics(lines, names)
    assert width.places == 7
    assert pin.message == "The pin x has 9 bits, and x, which is connected to it, has 10."
    assert (missing.message, missing.file, missing.line) == (
        "No file on the list has the module vga_patern.", "src/vga_top.v", 22)
    assert "add it in Project settings" in missing.hint
    assert first_error(lines, names) == missing


def test_both_signs_for_one_signal_open_the_assignment_and_not_the_declaration() -> None:
    [found] = diagnostics(printed("both-signs"), ("src/vga_pattern.v",))
    assert (found.message, found.file, found.line) == (
        "box_x gets its value with = here, and with <= in line 20.", "src/vga_pattern.v", 18)
    assert found.hint.startswith("Use one of them only: <= in a block with @(posedge clk)")


def test_a_wrong_name_is_answered_with_the_one_that_was_meant() -> None:
    double, name = diagnostics(printed("wrong-parameter"), ())
    assert double.message == (
        "The module alu stands here and in src/alu.v, line 2. Verilator takes the first one.")
    assert (name.message, name.hint) == (
        "The parameter WITDH is not in this module.", "Did you mean WIDTH?")


def test_copies_of_a_module_are_one_entry() -> None:
    loop, tile = (diagnostics(printed("endless-loop"), ())[at] for at in (1, 2))
    assert loop.message == (
        "This loop probably does not end: Verilator stopped after very many rounds.")
    assert "i = i + 1" in loop.hint
    assert tile.message == (
        "TILE_ID has 8 bits, and the number that it gets has 32: the upper 24 bits are cut off "
        "(3 copies of the module).")
    assert tile.places == 1 and len(tile.said) == 3


def test_one_place_that_is_met_often_in_one_module_is_no_copy() -> None:
    def rows(*copies: str) -> list[str]:
        return [row for at, copy in enumerate(copies, 8) for row in (
            f"%Warning-SELRANGE: a.v:4:3: Selection index out of range: {at}:{at} outside 7:0",
            f"{' ' * 20}: ... note: In instance '{copy}'")]

    said = "Selection index out of range: 8:8 outside 7:0"
    for copies, many in ((["tb.dut"], ""), (["tb.dut"] * 3, " (3 times, for example in a loop)."),
                         (["tb.a", "tb.b", "tb.b"], " (2 copies of the module).")):
        [found] = diagnostics(rows(*copies), ("a.v",))
        assert found.message == said + many
        assert len(found.said) == (0 if len(copies) == 1 else 3)   # each place, for "Details"
        assert tool_words.SEVERAL.sub("", found.message).rstrip(".") == said


def test_time_that_stands_still_names_the_clock_first() -> None:
    found = diagnostics(printed("no-rest"), ())
    assert [one.message for one in found if one.severity == "error"] == [
        "The signals never come to rest, so the time in the simulation stands still."]
    assert "always #5 clk = ~clk" in found[-1].hint


def test_a_failed_test_is_told_in_its_own_words_and_with_its_width_warnings() -> None:
    lines, names = printed("failed-test"), ("src/tile.v", "src/core.v", "tb/tb_manycore.v")
    found = diagnostics(lines, names)
    [failed] = [one for one in found if one.severity == "error"]
    assert (failed.message, failed.file, failed.line, failed.by_test) == (
        "FAIL: no answer in time", "tb/tb_manycore.v", 24, True)
    assert first_error(lines, names, running=True).message == "FAIL: no answer in time"
    assert look_first(found, ("tb/tb_manycore.v",)) == (
        "This run also has 3 warnings about widths and pins, the first in src/tile.v, line 3. "
        "Look there first: they are often the cause.")
    # A warning in the test comes after those of the design, and other warnings are no cause.
    assert look_first(found, ("tb/tb_manycore.v", "src/tile.v")).count("src/core.v, line 40") == 1
    assert look_first([one for one in found if one.code == "INITIALDLY"], ()) is None
    assert look_first([one for one in found if one.file == "src/tile.v"], ()) == (
        "This run also has a warning about widths and pins: src/tile.v, line 3. "
        "Look there first: it is often the cause.")


def test_only_a_line_that_says_so_is_taken_for_the_reason_of_a_stop() -> None:
    end = ["[20] %Fatal: tb.v:9: Assertion failed in TOP.tb", "%Error: tb.v:9: Verilog $stop"]
    run = ["$ verilator", "ERROR: of the compiler", "$ obj_dir/sim", "step 3 done"]
    [found] = diagnostics([*run, *end], ())
    assert found.message == "$fatal called"
    [found] = diagnostics([*run, "ERROR at 10: read 7, expected 9", "FAIL: 1 error", *end], ())
    assert found.message == "ERROR at 10: read 7, expected 9"
    icarus = "FATAL: tb.v:9: \n       Time: 20  Scope: tb"
    [found] = diagnostics([*run, "FAIL: q is 3", *icarus.splitlines()], ())
    assert (found.message, found.line) == ("FAIL: q is 3", 9)


def test_each_report_of_a_test_has_its_own_line() -> None:
    rows = ["$ obj_dir/sim", "FAIL: sum is 3, expected 4", "at the end of the addition", "{}:12{}",
            "FAIL: carry is 1, expected 0", "{}:19{}", "{}:25{}"]
    for start, end in (("[20] %Error: tb.v", ": Assertion failed in TOP.tb"),
                       ("ERROR: tb.v", ": ")):
        found = diagnostics([row.format(start, end) for row in rows], ())
        assert [(one.line, one.message) for one in found] == [
            (12, "FAIL: sum is 3, expected 4"), (19, "FAIL: carry is 1, expected 0"),
            (25, "$error called")]


# ---- a wrong width: what the hint says in each form of the message


def width(line: int, want: int | str, got: int | str, kind: str = "VARREF 'i'",
          operator: str = "ASSIGNDLY", module: str = "", text: str = "") -> list[str]:
    """``text``: the line of the source, when the tool prints it below."""
    assigns = operator.startswith("ASSIGN")
    # In the kept rows a number, and some bits that are added, stand on the right of the operator.
    right = kind.startswith("CONST") or (kind, operator) == ("SEL", "ADD")
    below = "Assign RHS" if assigns else "Initial value" if operator[:3] == "VAR" else (
        "RHS" if right else "LHS")
    code = "EXPAND" if int(str(want).split()[-1]) > int(str(got).split()[-1]) else "TRUNC"
    # Of the first value in a declaration the tool names the place, not that of the =.
    column = (text.index("<=") if "<=" in text else text.rindex("= ") + 2) + 1 if text else 9
    return [f"%Warning-WIDTH{code}: a.v:{line}:{column}: Operator {operator} expects {want} bits "
            f"on the {below}, but {below}'s {kind} generates {got} bits.",
            *([f"{' ' * 20}: ... note: In instance '{module}'"] if module else []),
            *([f"{line:5} | {text}"] if text else [])]


def on_purpose(text: str) -> str:
    return f"To write that on purpose: {text}."


NEVER = "It can never reach a value that needs more bits than it has."
REACH = ("i can never reach a value that needs {}. If it has to, correct the width once, where it "
         "is declared: {}.")
STAY = (" If not, these lines can stay. A number or a parameter that fits into {0} bits can have "
        "its width, for example {0}'d1, when i is not signed.")
UPPER = "The upper bits are cut off in each place. If they are needed, the left sides are too " \
        "short. If not, choose the lower ones yourself"
ONCE = "If i has to hold {} bits, correct the width once, where it is declared: {}. "
FILLED = ("The missing upper bits are filled up first. If i has to hold {} bits, declare it with "
          "{}. ")
# The line of the source, the bits that are expected, the bits that are there, the kind and the
# operator of the message, the hint for one place, and the one for two and for three of them. None:
# such places stay entries of their own. "real": Verilator 5.020 has printed a row of this form; the
# others are written by hand after it.
FORMS = {
    # an assignment: what stands on the right is longer
    "a signal, longer (real)": ("n <= i;", 4, 16, "VARREF 'i'", "ASSIGNDLY",
        "If the upper bits are needed, declare n with [15:0]. If not, choose the lower ones "
        "yourself, for example i[3:0].",
        "If n has to hold 16 bits, correct the width once, where it is declared: [15:0]. If 4 bits "
        "are enough, give it only the lower 4 in each place."),
    "the same without the text of the line": ("", 4, 16, "VARREF 'i'", "ASSIGNDLY",
        "If the upper bits are needed, the left side is too short. If not, choose the lower ones "
        "yourself, for example i[3:0].",
        UPPER + ", for example i[3:0]."),
    "one bit of it (real)": ("n <= i;", 1, 8, "VARREF 'i'", "ASSIGNDLY",
        "If the upper bits are needed, declare n with [7:0]. If not, choose the lower ones "
        "yourself, for example i[0].",
        UPPER + ", for example i[0]."),
    "something worked out, longer (real)": ("q <= a + 8'd1;", 4, 8, "ADD", "ASSIGNDLY",
        "If the upper bits are needed, declare q with [7:0]. If not, a number or a signal in this "
        "line has more bits than it needs.",
        "If q has to hold 8 bits, correct the width once, where it is declared: [7:0]. If 4 bits "
        "are enough, give it only the lower 4 in each place."),
    "a number, longer (real)": ("", 9, 10, "CONST '10'h0'", "ASSIGNDLY",
        "If the upper bits are needed, the left side is too short. If the number fits into 9 bits, "
        "write it with 9.", None),
    "a number without a width that does not fit (real)": ("n <= 300;", 8, "32 or 9",
        "CONST '?32?sh12c'", "ASSIGNDLY",
        "If the upper bits are needed, declare n with [8:0], or [9:0] when n is signed. The number "
        "does not fit into 8 bits.",
        "n is too short for these numbers. If it has to hold them, correct the width once, where "
        "it is declared: [8:0], or [9:0] when n is signed."),
    "a parameter without a width that does not fit (real)": ("n <= i;", 4, "32 or 9",
        "VARREF 'i'", "ASSIGNDLY",
        "If the upper bits are needed, declare n with [8:0], or [9:0] when n is signed. If not, "
        "choose the lower ones yourself, for example i[3:0].",
        "n is too short for these numbers. If it has to hold them, correct the width once, where "
        "it is declared: [8:0], or [9:0] when n is signed."),
    "a first value that does not fit (real)": ("  reg [7:0] n = 300;", 8, "32 or 9",
        "CONST '?32?sh12c'", "ASSIGN",
        "If the upper bits are needed, declare n with [8:0], or [9:0] when n is signed. The number "
        "does not fit into 8 bits.",
        "n is too short for these numbers. If it has to hold them, correct the width once, where "
        "it is declared: [8:0], or [9:0] when n is signed."),
    "a parameter or a genvar of 32 bits (real)": ("", 8, 32, "CONST '32'h4'", "VAR 'n'",
        "A number without a width has 32 bits, and what is worked out with it, too. If it fits "
        "into 8 bits, write it with its width, for example 8'd1.", None),
    # an assignment: what stands on the right is shorter
    "a signal, shorter (real)": ("", 10, 8, "VARREF 'i'", "ASSIGNDLY",
        "If i has to hold 10 bits, declare it with [9:0]. If not, nothing is lost. "
        + on_purpose("{2'd0, i}, when i is not signed"),
        ONCE.format(10, "[9:0]") + "If its 8 bits are right, the missing upper bits are filled up, "
        "and nothing is lost."),
    "a signal, one bit too short in a design of 32 bits (real)": ("", 32, 31, "VARREF 'i'",
        "ASSIGNW", "If i has to hold 32 bits, declare it with [31:0]. If not, nothing is lost. "
        + on_purpose("{1'd0, i}, when i is not signed"),
        ONCE.format(32, "[31:0]") + "If its 31 bits are right, the missing upper bits are filled "
        "up, and nothing is lost."),
    "a longer left side with a name (real)": ("n <= i;", 10, 8, "VARREF 'i'", "ASSIGNDLY",
        "If i has to hold 10 bits, declare it with [9:0]. If not, nothing is lost. "
        + on_purpose("{2'd0, i}, when i is not signed"),
        "The missing upper bits are filled up. If you expected values with all 10 bits, the right "
        "sides are too short. If not, these lines can stay."),
    "with a sign, shorter (the message does not say so)": ("", 16, 8, "VARREF 'i'", "ASSIGNDLY",
        "If i has to hold 16 bits, declare it with [15:0]. If not, nothing is lost. "
        + on_purpose("{8'd0, i}, when i is not signed"),
        ONCE.format(16, "[15:0]") + "If its 8 bits are right, the missing upper bits are filled "
        "up, and nothing is lost."),
    "a number, shorter (real)": ("n <= 8'd5;", 10, 8, "CONST '8'h5'", "ASSIGNDLY",
        "Write the number with 10 bits, for example 10'h5 for 8'h5.",
        "The missing upper bits are filled up. If you expected values with all 10 bits, the right "
        "sides are too short. If not, these lines can stay."),
    "a first value, shorter (real)": ("  reg [8:0] n = 8'd5;", 9, 8, "CONST '8'h5'", "ASSIGN",
        "Write the number with 9 bits, for example 9'h5 for 8'h5.",
        "The missing upper bits are filled up. If you expected values with all 9 bits, the right "
        "sides are too short. If not, these lines can stay."),
    "a number with a sign, shorter (real)": ("", 10, 8, "CONST '8'shf0'", "ASSIGNDLY", None, None),
    "two signals side by side, shorter (real)": ("", 10, 8, "REPLICATE", "ASSIGNDLY",
        "If you expected a value with all 10 bits, the right side is too short. If not, this line "
        "can stay.", None),
    # a comparison: the shorter side is named
    "compared with a number (real)": ("", 10, 9, "VARREF 'i'", "GTE",
        f"{NEVER} If it has to, declare it with [9:0]. If the other side is a number or a "
        "parameter that fits into 9 bits, write it with its width, for example 9'd1, when i is not "
        "signed.", REACH.format("more bits than it has", "[9:0]") + STAY.format(9)),
    "compared with a number without a width (real)": ("", "32 or 9", 8, "VARREF 'i'", "LT",
        f"{NEVER} If it has to, declare it with [8:0].", REACH.format("9 bits", "[8:0]")),
    "the same, when nothing says whether there is a sign (real)": ("", "32 or 9", 8, "VARREF 'i'",
        "EQ", f"{NEVER} If it has to, declare it with [8:0], or [9:0] when it is signed.",
        REACH.format("9 bits", "[8:0], or [9:0] when i is signed")),
    "the same with a sign": ("", "32 or 9", 8, "VARREF 'i'", "LTS",
        f"{NEVER} If it has to, declare it with [9:0], which has one bit for the sign.",
        REACH.format("9 bits", "[9:0], which has one bit for the sign")),
    "compared with a signal or a parameter of 32 bits (real)": ("", 32, 8, "VARREF 'i'", "EQ",
        f"{NEVER} If it has to, declare it with [31:0]. If the other side is a number or a "
        "parameter that fits into 8 bits, write it with its width, for example 8'd1, when i is not "
        "signed.", REACH.format("more bits than it has", "[31:0]") + STAY.format(8)),
    "with a sign, compared (LTS, LTES, GTS, GTES) (real)": ("", 10, 8, "VARREF 'i'", "LTS",
        f"{NEVER} If it has to, declare it with [9:0].",
        REACH.format("more bits than it has", "[9:0]") + " If not, these lines can stay."),
    "a number, compared with a longer signal (real)": ("", 10, 8, "CONST '8'h5'", "EQ",
        "Write the number with 10 bits, for example 10'h5 for 8'h5.", None),
    "some bits of a signal, compared (real)": ("", 5, 4, "SEL", "EQ", NEVER, None),
    # an operator that works something out
    "added to a longer number (real)": ("", 8, 4, "VARREF 'i'", "ADD",
        FILLED.format(8, "[7:0]") + on_purpose("{4'd0, i}, when i is not signed"),
        ONCE.format(8, "[7:0]") + "If its 4 bits are right, the missing upper bits are filled up "
        "first."),
    "added to something of 32 bits (real)": ("", 32, 4, "VARREF 'i'", "ADD",
        FILLED.format(32, "[31:0]") + on_purpose("{28'd0, i}, when i is not signed"),
        ONCE.format(32, "[31:0]") + "If its 4 bits are right, the missing upper bits are filled up "
        "first."),
    "added to a number without a width (real)": ("", "32 or 16", 4, "VARREF 'i'", "ADD",
        FILLED.format(16, "[15:0]") + on_purpose("{12'd0, i}, when i is not signed"),
        ONCE.format(16, "[15:0]") + "If its 4 bits are right, the missing upper bits are filled up "
        "first."),
    "turned around bit by bit (real)": ("", 16, 8, "VARREF 'i'", "NOT",
        "The missing upper bits are filled up before the ~, so they can become 1. If they have to "
        "be 0, write {8'd0, ~i}. If i has to hold 16 bits, declare it with [15:0].",
        ONCE.format(16, "[15:0]") + "If its 8 bits are right, look at each ~: the missing upper "
        "bits are filled up before it, so they can become 1."),
    "a number, added to a longer signal (real)": ("", 8, 4, "CONST '4'h1'", "ADD",
        "Write the number with 8 bits, for example 8'h1 for 4'h1.", None),
    "some bits of a signal, in a longer line (real)": ("", 8, 4, "SEL", "ADD", None, None),
}


@pytest.mark.parametrize("places", [1, 2, 3])
@pytest.mark.parametrize("form", FORMS)
def test_the_hint_for_a_wrong_width(form: str, places: int) -> None:
    text, want, got, kind, operator, one, several = FORMS[form]
    found = diagnostics([row for at in range(places) for row in width(
        8 + at, want, got, kind, operator, "tb.dut", text)], ())
    if places == 1 or several is None:
        assert [item.hint for item in found] == [one] * places
    else:
        [entry] = found
        assert (entry.hint, entry.places) == (several, places)


@pytest.mark.parametrize("operator", ["LTS", "LTES", "GTS", "GTES"])
def test_a_comparison_with_a_sign_gets_no_number_without_one(operator: str) -> None:
    for want in (10, 32, "32 or 10"):
        for others in ([], ["EQ"], ["LT"]):   # one line of several is enough
            [found] = diagnostics([row for at, one in enumerate([operator, *others])
                                   for row in width(8 + at, want, 8, operator=one)], ())
            assert "'d" not in found.hint, others
    # Where nothing says whether there is a sign, the number is only for a signal without one.
    for places in (1, 2):
        [found] = diagnostics([row for at in range(places)
                               for row in width(8 + at, 10, 8, operator="EQ")], ())
        assert re.search(r"8'd1, when i is not signed\.$", found.hint)


def test_a_number_that_does_not_fit_is_never_called_too_long() -> None:
    """300 is what the person meant: another range is right for it, and no shorter number is."""
    kinds = {"EQ": "VARREF 'i'", "LT": "VARREF 'i'", "LTS": "VARREF 'i'"}
    for operator, kind in kinds.items():
        for places in (1, 2, 3):
            [found] = diagnostics([row for at in range(places) for row in width(
                8 + at, "32 or 9", 8, kind, operator)], ())
            assert "can stay" not in found.hint and "enough" not in found.hint
            assert "more bits than it needs" not in found.hint
            assert ("[9:0]" in found.hint) == (operator != "LT")   # with a sign it needs one more


def test_no_hint_asks_for_another_value() -> None:
    """A hint does not know which side is wrong. It names a new width only under a condition, and
    what it writes itself has the bits that the message asks for, and the same value."""
    for _text, want, got, _, _operator, one, several in FORMS.values():
        want, got = (int(str(count).rpartition(" ")[2]) for count in (want, got))
        for sentence in ". ".join(filter(None, (one, several))).split(". "):
            if re.search(r"\[\d+:0\]|declare|correct|choose|give|write it", sentence, re.I):
                assert re.match(r"(?:If|To write that on purpose)\b", sentence), sentence
            assert "more bits than it needs" not in sentence or "ASSIGNDLY" == _operator
            for missing in re.findall(r"\{(\d+)'d0, i\}", sentence):
                assert int(missing) + got == want
            for high in re.findall(r"i\[(\d+):0\]", sentence):   # the bits that stay today, too
                assert int(high) + 1 == want
            for new, digits, old in re.findall(r"(\d+)'h(\w+) for \d+'h(\w+)", sentence):
                assert int(new) == want and digits == old


@pytest.mark.parametrize("uses,hint", [
    # A signal that is one bit too short in a processor: two lines read it, and one compares it.
    ([(32, 31, "ASSIGNW"), (32, 31, "ASSIGNW"), (32, 31, "EQ")],
     ONCE.format(32, "[31:0]") + "If its 31 bits are right, these lines can stay: missing upper "
     "bits are filled up where it is used. But i can never reach a value that needs more bits than "
     "it has."),
    ([(8, 9, "ASSIGNDLY"), (16, 9, "ASSIGNDLY")], tool_words.LOOK),
    # The range of the longest one is not right for each place.
    ([(10, 9, "EQ"), (12, 9, "EQ")], "i can never reach a value that needs more bits than it has. "
     "If it has to, correct the width once, where it is declared. If not, these lines can stay. A "
     "number or a parameter that fits into 9 bits can have its width, for example 9'd1, when i is "
     "not signed."),
    ([(32, 4, "ADD"), ("32 or 16", 4, "ADD")], "If i has to hold more than 4 bits, correct the "
     "width once, where it is declared. If its 4 bits are right, the missing upper bits are filled "
     "up first."),
    ([(4, 32, "ASSIGNDLY"), (8, 32, "ASSIGNDLY")], UPPER + "."),
    # A number that does not fit is never right as it is, whatever the other lines do.
    ([("32 or 9", 8, "EQ"), (9, 8, "ASSIGNDLY")], "If i has to hold 9 bits, correct the width "
     "once, where it is declared: [8:0], or [9:0] when i is signed. A number in these lines "
     "does not fit into 8 bits."),
    ([("32 or 9", 8, "EQ"), (10, 8, "EQ")], "i can never reach a value that needs more bits "
     "than it has. If it has to, correct the width once, where it is declared."),
    ([("32 or 9", 8, "EQ"), (4, 8, "ASSIGNDLY")],
     tool_words.LOOK + " A number in these lines does not fit into 8 bits."),
    ([(16, 8, "NOT"), (16, 8, "ASSIGNDLY")], ONCE.format(16, "[15:0]") + "If its 8 bits are right, "
     "look at each ~: the missing upper bits are filled up before it, so they can become 1."),
])
def test_places_that_use_a_signal_in_different_ways(uses, hint, tmp_path: Path) -> None:
    [found] = diagnostics([row for at, (want, got, operator) in enumerate(uses)
                           for row in width(8 + at, want, got, operator=operator)], ())
    assert found.hint == hint
    # The declaration opens in place of the first line when it is the one to look at.
    (tmp_path / "a.v").write_text("module a;\n  reg [8:0] i;\n", encoding="utf-8")
    assert at_declaration(tmp_path, found).line == (2 if "where it is declared" in hint else 8)


def test_the_words_for_a_number_that_does_not_fit() -> None:
    [found] = diagnostics(width(9, 8, "32 or 9", "CONST '?32?sh12c'", text="  n <= 300;"), ())
    assert found.message == (
        "n has 8 bits, and the number that it gets needs 9: the upper bit is cut off.")
    [found] = diagnostics(width(9, "32 or 9", 8, operator="LT"), ())
    assert found.message == "i has 8 bits and is compared with 9 bits."
    [found] = diagnostics(width(9, 4, "32 or 9", text="  n <= i;"), ())   # i is a parameter
    assert found.message == (
        "n has 4 bits, and i, which it gets, needs 9: the upper 5 bits are cut off.")


@pytest.mark.parametrize("text,name", [
    ("  reg [7:0] cnt = 300;", "cnt"), ("  reg [7:0] a = 8'd1, cnt = 300;", "cnt"),
    ("  if (a == b) begin : c 300;", None),
    ("  reg [7:0] cnt = a <= 300;", None), ("  300;", None)])
def test_a_first_value_has_the_name_that_is_declared(text: str, name: str | None) -> None:
    column = text.index("300") + 1
    [found] = diagnostics([
        f"%Warning-WIDTHTRUNC: a.v:3:{column}: Operator ASSIGN expects 8 bits on the Assign RHS, "
        "but Assign RHS's CONST '?32?sh12c' generates 32 or 9 bits.", f"    3 | {text}"], ())
    assert found.message == (f"{name or 'The left side'} has 8 bits, and the number that it gets "
                             "needs 9: the upper bit is cut off.")


@pytest.mark.parametrize("number,got,message,hint", [
    ("?32?sh12c", "32 or 9", "the number that is connected to it needs 9: the upper bit is cut "
     "off.", "The number does not fit into 8 bits. Is it the right pin? Without names the order "
     "counts, so write the pins with their names, .pin(signal). If it is, take a smaller number, "
     "or correct the width of the pin in its module: [8:0], or [9:0] when the pin is signed."),
    ("4'h3", "4", "the number 4'h3 that is connected to it has 4.",
     "Write the number with 8 bits, for example 8'h3 for 4'h3."),
    ("10'h3", "10", "the number 10'h3 that is connected to it has 10: the upper 2 bits are cut "
     "off.", "If the number fits into 8 bits, write it with 8."),
])
def test_a_number_at_a_pin_is_no_signal_with_a_declaration(number, got, message, hint) -> None:
    [found] = diagnostics([
        "%Warning-WIDTHTRUNC: a.v:2:22: Input port connection 'x' expects 8 bits on the pin "
        f"connection, but pin connection's CONST '{number}' generates {got} bits."], ())
    assert (found.message, found.hint) == (f"The pin x has 8 bits, and {message}", hint)


def test_icarus_does_not_say_that_the_pin_has_a_number() -> None:
    [found] = diagnostics(["a.v:2: warning: Port 2 (x) of sub expects 8 bits, got 32.",
                           "a.v:2:        : Pruning (signed) 24 high bits of the expression."], ())
    assert found.message == "The pin x of sub has 8 bits, and 32 are connected."
    assert found.hint == ("If it is a number that fits into 8 bits, write it with its width, for "
                          f"example 8'd1. {tool_words.PINS}")
    # Two pins of one line: the same is said for both.
    [found] = diagnostics(["a.v:2: warning: Port 2 (en) of sub expects 1 bits, got 32.",
                           "a.v:2:        : Pruning (signed) 31 high bits of the expression.",
                           "a.v:2: warning: Port 3 (x) of sub expects 8 bits, got 32.",
                           "a.v:2:        : Pruning (signed) 24 high bits of the expression."], ())
    assert found.message == (
        "The width of 2 pins in this line does not fit: en and x. The pin en of sub has 1 bit, and "
        "32 are connected.")
    assert found.hint == IT_FITS + tool_words.PINS


IT_FITS = ("If a number is connected and it fits into its pin, write it with the width of the pin, "
           "for example 8'd1 for 8 bits. ")
TOO_LARGE = ("For a number that does not fit into its pin, take a smaller one, or correct the "
             "width of the pin in its module. ")


@pytest.mark.parametrize("pins,said", [
    (["CONST '32'sh1' generates 32", "VARREF 'q' generates 4"], IT_FITS),
    (["VARREF 'q' generates 4", "CONST '4'h3' generates 4"], IT_FITS),
    # For 300 at 8 bits no way to write it helps.
    (["CONST '?32?sh12c' generates 32 or 9", "VARREF 'q' generates 4"], TOO_LARGE),
    (["VARREF 'q' generates 4", "CONST '4'h3' generates 4", "CONST '?32?sh12c' generates 32 or 9"],
     IT_FITS + TOO_LARGE),
    # A signal of 32 bits, or a parameter, is no number in this line.
    (["VARREF 'count' generates 32", "VARREF 'q' generates 4"], ""),
    (["VARREF 'LIMIT' generates 32 or 9", "VARREF 'q' generates 4"], "")])
def test_several_pins_of_which_some_have_a_number(pins: list[str], said: str) -> None:
    [found] = diagnostics([
        f"%Warning-WIDTH: a.v:2:{at * 9}: Input port connection 'p{at}' expects 8 bits on the pin "
        f"connection, but pin connection's {one} bits." for at, one in enumerate(pins, 1)], ())
    assert found.hint == said + tool_words.PINS


def test_several_pins_that_all_have_a_number_keep_the_hint_for_the_first_one() -> None:
    [found] = diagnostics([
        f"%Warning-WIDTH: a.v:2:{at * 9}: Input port connection 'p{at}' expects 8 bits on the pin "
        f"connection, but pin connection's CONST '{one} bits." for at, one in enumerate(
            ["10'h3' generates 10", "4'h3' generates 4"], 1)], ())
    assert found.hint == "If the number fits into 8 bits, write it with 8."


@pytest.mark.parametrize("row", [
    "%Warning-WIDTH: a.v:4:3: {} port connection 'p' expects 9 bits on the pin connection, but pin "
    "connection's VARREF 'x' generates 10 bits.", "a.v:4: warning: Port 2 (p) of sub expects 9 "
    "bits, got 10."])
def test_a_pin_and_its_signal_are_both_looked_at(row: str) -> None:
    for direction in ("Input", "Output"):
        [found] = diagnostics([row.format(direction)], ())
        assert found.hint == tool_words.PINS
    assert "one of the two can have the wrong width" in tool_words.PINS


def test_a_signal_that_is_asked_like_a_yes_or_no() -> None:
    row = "%Warning-WIDTH: a.v:{}:3: Logical operator {} expects 1 bit on the {}, but {}'s VARREF" \
          " 'cnt' generates 8 bits."
    [found] = diagnostics([row.format(4, "IF", "If", "If"),
                           row.format(5, "LOGNOT", "LHS", "LHS")], ())
    # In "if (!cnt)" the other comparison is the same thing.
    assert found.hint == (
        "It counts as yes when any of its bits is 1. If that is meant, write it out: cnt != 0, and "
        "cnt == 0 in place of !cnt. If one bit is meant, name it, for example cnt[0].")


@pytest.mark.parametrize("ends,need,got,hint", [
    ("15:0", 4, "16", "If the number never goes above 15, choose the lower bits yourself, for "
     "example address[3:0]."),
    ("1:0", 1, "32 or 2", "If the number never goes above 1, choose the lower bits yourself, for "
     "example address[0]."),
    ("15:0", 4, "3", "With so few bits the upper entries are never chosen."),
    ("31:16", 4, "5", None),   # the first entry is not number 0
    ("31:16", 4, "3", None),
])
def test_the_number_in_the_brackets(ends: str, need: int, got: str, hint: str | None) -> None:
    [found] = diagnostics([f"%Warning-WIDTH: a.v:4:3: Bit extraction of array[{ends}] requires "
                           f"{need} bit index, not {got} bits."], ())
    assert found.hint == hint


def test_two_modules_of_one_file_have_two_signals(tmp_path: Path) -> None:
    """The same name and the same width, and still two declarations to correct."""
    rows = [*width(5, 5, 4, "VARREF 'cnt'", "ADD", "tb.dut.u_tx"),
            *width(6, 5, 4, "VARREF 'cnt'", "ADD", "tb.dut.u_tx"),
            *width(12, 5, 4, "VARREF 'cnt'", "ADD", "tb.dut.u_rx"),
            *width(13, 5, 4, "VARREF 'cnt'", "ADD", "tb.dut.u_rx2")]
    # A line that two copies report shows that both are one module.
    rows += width(12, 5, 4, "VARREF 'cnt'", "ADD", "tb.dut.u_rx2")
    first, second = diagnostics(rows, ())
    assert (first.message, second.message) == (
        "cnt has 4 bits, and 2 places use it with 5 bits: lines 5 and 6.",
        "cnt has 4 bits, and 2 places use it with 5 bits: lines 12 and 13.")
    (tmp_path / "a.v").write_text(
        "module tx;\n  reg [3:0] cnt;\n\n\n\n\nendmodule\nmodule rx;\n  reg [3:0] cnt;\n", "utf-8")
    assert [at_declaration(tmp_path, one).line for one in (first, second)] == [2, 9]
    row = {"source": "simulation", "severity": "warning", "scope": "current", "file": "a.v",
           "code": "WIDTH"}
    kept = one_per_problem([{**row, "message": one.message, "line": declared(tmp_path, one),
                             "declared": declared(tmp_path, one), "job": job}
                            for one in (first, second) for job in ("sim-1", "lint-1")],
                           {"sim-1": (1.0, "RTL simulation"), "lint-1": (2.0, "RTL lint")})
    assert [(one["line"], len(one["seen"]), "declared" in one) for one in kept] == [
        (2, 2, False), (9, 2, False)]


def test_some_bits_of_a_signal_have_no_declaration() -> None:
    rows = ["%Warning-WIDTHTRUNC: a.v:4:20: Operator ASSIGNW expects 4 bits on the Assign RHS, but "
            "Assign RHS's {} generates 8 bits.", "    4 |   assign leds[3:0] = value;"]
    [found] = diagnostics([row.format("VARREF 'value'") for row in rows], ())
    assert found.message.startswith("leds[3:0] has 4 bits, and value, which it gets, has 8")
    assert found.hint == (
        "If the upper bits are needed, the left side is too short. If not, choose the lower ones "
        "yourself, for example value[3:0].")
    [found] = diagnostics([row.format("ADD") for row in rows], ())
    assert found.hint == (
        "If the upper bits are needed, the left side is too short. If not, a number or a signal in "
        "this line has more bits than it needs.")


# ---- the rows of a real run that had no plain words, or a wrong hint


def test_the_same_module_twice_in_one_file_leaves_no_file_to_take_out() -> None:
    said = "The module m stands twice in this file: here and in line 1. {}"
    hint = "Remove one of the two, or give it another name."
    double = diagnostics(printed("double-in-one-file"), ())[0]
    assert (double.message, double.hint, double.line) == (
        said.format("Verilator takes the first one."), hint, 4)
    [double] = diagnostics(printed("double-in-one-file-icarus"), ())   # it says so twice
    assert (double.message, double.hint, double.line, len(double.said)) == (
        said.format("Icarus Verilog stops at this."), hint, 4, 2)
    assert first_error(printed("double-in-one-file-icarus"), ("rtl/m.v",)) == double
    [two] = diagnostics([row.replace("rtl/m.v:1:", "rtl/a.v:1:") for row in printed(
        "double-in-one-file-icarus")[:2]], ())
    assert two.message == (
        "The module m stands here and in rtl/a.v, line 1. Icarus Verilog stops at this.")
    twice = "{}:4: error: 'q' has already been declared in this scope."
    [signal] = diagnostics([twice.format("a.v"), "a.v:1:      : It was declared here as a "
                            "variable."], ())
    assert (signal.message, signal.hint) == (
        "q is declared twice: here and in line 1.", hint)
    [signal] = diagnostics([twice.format("a.v")], ())   # without the row below it
    assert (signal.message, signal.hint) == ("q is declared twice.", hint)


@pytest.mark.parametrize("what", ["package", "interface"])
def test_a_package_or_an_interface_in_two_files(what: str) -> None:
    rows = ["b.sv:1: error: 'part' has already been declared in this scope.",
            f"{{}}:7:      : It was declared here as a{'n' * (what[0] == 'i')} {what}."]
    [found] = diagnostics([row.format("a.sv") for row in rows], ())
    assert (found.file, found.message) == (
        "b.sv", f"The {what} part stands here and in a.sv, line 7. Icarus Verilog stops at this.")
    assert found.hint.startswith("Take one of the two files out of the list")
    [found] = diagnostics([row.format("b.sv") for row in rows], ())
    assert found.message.startswith(f"The {what} part stands twice in this file: here and in line")


def test_a_signal_with_two_blocks_opens_the_second_one() -> None:
    [_, found] = diagnostics(printed("two-blocks"), ())
    assert (found.message, found.file, found.line) == (
        "q is set in more than one block: here and in line 2.", "rtl/m.v", 3)


@pytest.mark.parametrize("name,message,hint", [
    ("parameter-icarus", "The parameter N is not in the module of u.", "Compare it with"),
    ("open-pin-icarus", "The pin x is not connected here.", "An input without a signal"),
    ("undeclared-icarus", "n is not declared, so it is taken as a wire of 1 bit.", "Declare it"),
])
def test_icarus_says_the_same_in_the_same_words(name: str, message: str, hint: str) -> None:
    [found] = diagnostics(printed(name), ())
    assert found.message == message and found.hint.startswith(hint)


def test_what_follows_from_a_syntax_error_is_no_entry_of_its_own() -> None:
    said = "The Verilog text has a mistake here or just before: syntax error."
    [found] = diagnostics(printed("no-semicolon-icarus"), ())
    assert (found.message, found.line, found.places) == (said, 3, 1)
    assert found.said == ("line 3: syntax error", "line 3: Invalid module item.")
    found = diagnostics(printed("no-end-icarus"), ())
    assert [(one.file, one.line, one.message) for one in found] == [
        ("rtl/m.v", 4, said), ("tb.v", 3, said), ("tb.v", 4, said), ("tb.v", 5, said)]
    assert found[0].said == ("line 4: syntax error", "tb.v, line 2: Malformed statement")
    [alone] = diagnostics(["a.v:4: error: Malformed statement"], ())
    assert alone.message == (
        "The Verilog text has a mistake here or just before: Malformed statement.")


def test_a_file_with_two_modules_is_no_fault_and_comes_last() -> None:
    found = diagnostics(printed("open-pin"), ())
    assert [one.code for one in found] == [
        "PINMISSING", "UNUSEDSIGNAL", "UNUSEDSIGNAL", "DECLFILENAME"]
    assert (found[-1].message, found[-1].hint) == (
        "The module sub stands in a file with another name. Nothing is wrong.",
        "One module for each file, with its name, is easier to find: sub.v.")
    row = "%Warning-DECLFILENAME: rtl/a.sv:1:9: Filename 'a' does not match {} name: '{}'"
    found = diagnostics([row.format("PACKAGE", "my_pkg"), row.format("IFACE", "bus")], ())
    assert [one.message.partition(" stands")[0] for one in found] == [
        "The package my_pkg", "The interface bus"]
    assert found[1].hint == "One interface for each file, with its name, is easier to find: bus.sv."
    [other] = diagnostics([row.format("NOTFOUNDMODULE", "gone")], ())   # that one is missing
    assert "Nothing is wrong" not in other.message


# ---- the messages that were not met in the kept runs, in the words of the tools


@pytest.mark.parametrize("row,message,hint", [
    ("%Warning-LATCH: a.v:4:3: Latch inferred for signal 'top.q' (not all control paths of "
     "combinational always assign a value)", "q keeps its old value in some cases, because this "
     "block does not set it in every case. That makes a latch.", "Set q at the start of the block"),
    ("%Warning-BLKSEQ: a.v:4:3: Blocking assignment '=' in sequential logic process",
     "This line stands in a block with a clock and uses =.", "Write <= here."),
    ("%Warning-COMBDLY: a.v:4:3: Non-blocking assignment '<=' in combinational logic process",
     "This line stands in a block without a clock and uses <=.", "Write = here."),
    ("%Warning-MULTIDRIVEN: a.v:4:3: Signal has multiple driving blocks with different clocking: "
     "'top.q'", "q is set in more than one block.", "Set it in one place only."),
    ("%Warning-UNUSEDSIGNAL: a.v:4:3: Signal is not used: 'spare'",
     "spare is not used: nothing reads it.", "Remove it, or connect it."),
    ("%Warning-UNUSEDSIGNAL: a.v:4:3: Bits of signal are not used: 'sum'[8:4]",
     "The bits 8:4 of sum are not used.",
     "Are the right bits connected? If these are not needed, this can stay."),
    ("%Warning-UNDRIVEN: a.v:4:3: Signal is not driven: 'ready'", "ready never gets a value.",
     "Set it with an assign"),
    ("%Warning-CASEINCOMPLETE: a.v:4:3: Case values incompletely covered (example pattern 0x3)",
     "This case leaves out a value, for example 0x3.", "Add a line default:"),
    ("%Error-PROCASSWIRE: a.v:4:3: Procedural assignment to wire, perhaps intended var (IEEE "
     "1800-2017 6.5): 'q'", "q is a wire, and a block (always or initial) sets it.",
     "Declare it as reg"),
    ("%Warning-IMPLICIT: a.v:4:3: Signal definition not found, creating implicitly: 'redy'",
     "redy is not declared, so it is taken as a wire of 1 bit.", "Declare it, for example wire"),
    ("%Error: a.v:4:3: Can't find definition of variable: 'cnt'", "cnt is not known here.",
     "Declare it, for example wire cnt; or correct it."),
    ("%Error: a.v:4:3: Can't find definition of task/function: 'foo'",
     "The function or task foo is not known here.",
     "Write the function or task, or correct its name. Capital letters count, too."),
    ("%Error-PINNOTFOUND: a.v:4:3: Pin not found: 'clock'", "The pin clock is not in this module.",
     "Compare it with the module"),
    ("a.v:4: error: Unable to bind wire/reg/memory `cnt' in `tb.dut'", "cnt is not known here.",
     "Declare it"),
    ("a.v:4: error: q is not a valid l-value in tb.dut.",
     "q cannot be set here: it is a wire, and a block (always or initial) sets it.",
     "Declare it as reg"),
    ("a.v:4: error: port ``clock'' is not a port of dut.",
     "The pin clock is not in the module of dut.", "Compare it with the module"),
    ("a.v:4: error: Unknown module type: debounce",
     "No file on the list has the module debounce.", "Compare the name"),
    ("a.v:4: syntax error", "The Verilog text has a mistake here or just before: syntax error.",
     None),
    ("%Error: a.v:4:3: syntax error, unexpected end",
     "The Verilog text has a mistake here or just before: syntax error, unexpected end.", None),
])
def test_the_messages_that_a_beginner_meets(row: str, message: str, hint: str | None) -> None:
    [found] = diagnostics([row], ("a.v",))
    assert (found.message, found.file, found.line) == (message, "a.v", 4)
    assert found.hint is None if hint is None else hint in found.hint
    assert found.said and found.said[0].startswith("line 4: ")   # for "Details"


def test_an_unknown_message_stays_as_the_tool_wrote_it() -> None:
    said = "Some message of a later version: 'top.x' is odd."
    [found] = diagnostics([f"%Warning-NEWCODE: a.v:4:3: {said}"], ("a.v",))
    assert (found.message, found.hint, found.said) == (said, None, ())


@pytest.mark.parametrize("many", [1, 2])
def test_a_line_that_is_written_often_is_one_entry(many: int) -> None:
    rows = [f"%Warning-BLKSEQ: a.v:{4 + at}:3: Blocking assignment '=' in sequential logic process"
            for at in range(many)]
    [found] = diagnostics(rows, ("a.v",))
    assert found.message == "This line stands in a block with a clock and uses =" + (
        "." if many == 1 else " (2 places: lines 4 and 5).")


def test_two_files_and_two_signals_are_not_put_together() -> None:
    row = "%Warning-WIDTHTRUNC: {}:{}:9: Operator ASSIGNDLY expects 4 bits on the Assign RHS, but" \
          " Assign RHS's VARREF '{}' generates 8 bits."
    found = diagnostics([row.format("a.v", 3, "tb.one"), row.format("a.v", 5, "tb.one"),
                         row.format("b.v", 3, "tb.one"), row.format("a.v", 9, "tb.two")], ())
    assert [(one.file, one.line, one.places) for one in found] == [
        ("a.v", 3, 2), ("b.v", 3, 1), ("a.v", 9, 1)]


def test_a_syntax_error_without_a_better_answer_says_where_to_look(tmp_path: Path) -> None:
    (tmp_path / "a.v").write_text("module a;\n  assign y = (b + c;\nendmodule\n", encoding="utf-8")
    [found] = diagnostics(["%Error: a.v:2:20: syntax error, unexpected ';'"], ())
    assert with_syntax_hint(tmp_path, found).hint == SYNTAX_HINT


def test_a_second_package_is_only_a_syntax_error_for_icarus(tmp_path: Path) -> None:
    """Icarus 12 says nothing else at its first line, where nothing is wrong."""
    (tmp_path / "b.sv").write_text("package my_pkg;\n  localparam int N = 4;\nendpackage\n",
                                   encoding="utf-8")
    found = first_error(["b.sv:1: syntax error", "I give up."], ("a.sv", "b.sv"))
    assert with_syntax_hint(tmp_path, found).hint == (
        "Does another file of the list have a package my_pkg, too? Then nothing is wrong in this "
        "line. Take one of the two files out of the list in Project settings, RTL inputs, or give "
        "one of the two packages another name.")
    # What Verilator says about the same line is a mistake in the text.
    [other] = diagnostics(["%Error: b.sv:1:9: syntax error, unexpected ';'"], ())
    assert "another file" not in (with_syntax_hint(tmp_path, other).hint or "")
    (tmp_path / "b.sv").write_text("// package my_pkg;\nassign = 4;\n", encoding="utf-8")
    assert "another file" not in (with_syntax_hint(tmp_path, found).hint or "")


# ---- the lint: the same words, the same count


def lint(name: str) -> tuple[dict, dict]:
    logs = printed(name)
    items = [item for item in _reported(logs) if item["severity"] == "warning"]
    keys = ("severity", "code", "path", "line", "column", "message")
    return {"diagnostics": [{key: item[key] for key in keys} for item in items]}, {"logs": logs}


def test_the_lint_counts_and_lists_what_the_simulation_does() -> None:
    report, run = lint("wrong-width")
    said = _lint(report)
    assert (said.short, said.counts) == ("7 warnings", {"warnings": 7})
    assert of_lint(said.findings, run, {"src/vga_timing.v": "1"}) == diagnostics(run["logs"], ())
    # Without its log only the first row of each message is known: the left side has no name there.
    found = of_lint(said.findings, {}, {"src/vga_timing.v": "1"})
    assert sum(one.places for one in found) == 7 and [one.message[:27] for one in found] == [
        *["The left side has 9 bits, a"] * 3, "x has 9 bits, and 4 places "]
    # A file that is gone has no place to open.
    assert {(one.file, one.line) for one in of_lint(said.findings, run, {})} == {(None, None)}
    report, run = lint("endless-loop")
    assert _lint(report).counts == {"warnings": 2}   # three copies of one module, and two alu
    assert [one.message[:12] for one in of_lint(_lint(report).findings, run, {
        "src/tile.v": "1", "src/alu_new.v": "1"})] == ["The module a", "TILE_ID has "]


def test_a_note_that_there_are_more_stays_the_last_one() -> None:
    more = Finding("info", "RTL lint: and 3 more. Open its report.")
    found = of_lint([Finding("warning", "odd", "a.v", 3, "ODD"), more], {}, {"a.v": "1"})
    assert [(one.message, one.file) for one in found] == [("odd", "a.v"), (more.message, None)]


def test_the_lint_and_the_simulation_report_one_wrong_width_as_one_problem() -> None:
    def row(message: str, line: int, job: str) -> dict:
        return {"source": "simulation", "severity": "warning", "scope": "current", "file": "a.v",
                "message": message, "line": line, "job": job, "code": "WIDTHTRUNC"}

    runs = {"sim-1": (1.0, "RTL simulation"), "lint-1": (2.0, "RTL lint")}
    said = "x has 9 bits, and {} places use it with 10 bits: lines 3 and 4."
    rows = [row(said.format(7), 3, "sim-1"), {**row(said.format(2), 3, "lint-1"), "said": ["a"]},
            row("TILE has 8 bits (15 copies of the module).", 9, "sim-1"),
            row("TILE has 8 bits.", 9, "lint-1")]
    assert [(one["line"], [seen["job"] for seen in one["seen"]]) for one in one_per_problem(
        rows, runs)] == [(3, ["lint-1", "sim-1"]), (9, ["lint-1", "sim-1"])]


@pytest.mark.parametrize("text,name,before,line", [
    ("reg [3:0] q;\nwire q_next = q;", "q", 2, 1), ("input clk, q, r;", "q", 0, 1),
    ("a <= q;\n", "q", 1, None), ("// reg q;\nlogic q;", "q", 9, 2),
    ("module a; reg q; endmodule\nmodule b;\nreg q;\nassign q = 1;", "q", 4, 3),
])
def test_the_line_of_a_declaration(text: str, name: str, before: int, line: int | None) -> None:
    assert tool_words.declaration(text, name, before) == line
