"""Designs that a simulation and the gates of Yosys do not read in the same way
(proof_tree.py, proof_blocks.py, proof_cells.py), with recorded runs of Yosys 0.62.

``fixtures/proof/doubts.json`` holds what the real tool wrote while it read the small designs of
``test_formal_native.py`` with the same names. The solver here finds nothing wrong, whatever it is
asked: so only the look at the design keeps a proof from being called right.
"""

import json

import pytest
from nanomuckd import proof_tree
from test_formal import HERE, NO_MODEL, Yosys, prove
from test_formal_native import NEVER_PROVEN, RIGHT

NEVER_BROKEN = {**NO_MODEL, "lines": ["Solving problem with 9 variables and 9 clauses..",
                                      *NO_MODEL["lines"]]}
RUNS = json.loads((HERE / "doubts.json").read_text(encoding="utf-8"))


def answer(folder, name, body, **files):
    run = {**RUNS[name], "files": {**RUNS[name]["files"], **files}}
    text = f"module m (input clk, {body}\nendmodule\n"
    return prove(folder, Yosys(run, other=NEVER_BROKEN), text=text, top="m", depth=2)


@pytest.mark.parametrize("name", [name for name in RUNS if name in NEVER_PROVEN])
def test_a_design_that_a_simulation_reads_in_another_way_is_never_proven(tmp_path, name):
    body, expected = NEVER_PROVEN[name][:2]
    _, _, error, _, report = answer(tmp_path, name, body)
    assert expected in error.reason.message and error.reason.line and error.reason.hint
    assert error.reason.category == report["ending"] == "not_checked"
    assert (report["passed"], report["holdsForSteps"]) == (False, 0)
    assert {rule["result"] for rule in report["rules"]} == {"not_checked"}


@pytest.mark.parametrize("name", [name for name in RUNS if name in RIGHT])
def test_a_right_design_beside_them_is_proven(tmp_path, name):
    body, others = RIGHT[name] if isinstance(RIGHT[name], tuple) else (RIGHT[name], {})
    _, _, error, _, report = answer(tmp_path, name, body)
    assert error is None and report["passed"] is True
    assert len(report["notes"]) == len(others) and others.get("notes", "") in str(report["notes"])


def test_a_text_that_cannot_be_read_back_is_a_doubt(tmp_path):
    """Without the tree nobody knows what the lines are, so nothing is known to be safe."""
    tree = RUNS["set_then_used"]["files"]["source.txt"]
    without = tree[:tree.index("Dumping AST")]
    _, _, error, _, _ = answer(tmp_path, "set_then_used", RIGHT["set_then_used"],
                               **{"source.txt": without})
    assert "could not read back what the tool made of the text" in error.reason.message


@pytest.mark.parametrize(("old", "new", "said"), [
    ("AST_LOGIC_NOT", "AST_SOMETHING", "what the tool makes of this line (something)"),
    ("AST_ALWAYS", "AST_LIVE", "this rule waits without an end")])
def test_a_line_that_nobody_has_looked_at_yet_is_a_doubt(old, new, said):
    """A new version of the tool can bring lines that are not in the list of known ones."""
    tree = RUNS["set_then_used"]["files"]["source.txt"]
    assert proof_tree.look(tree).doubts == [] and old in tree
    assert said in proof_tree.look(tree.replace(old, new)).doubts[0].message


def test_rules_that_are_not_in_the_design_are_named():
    tree = proof_tree.look(RUNS["set_then_used"]["files"]["source.txt"])
    rule, = tree.rules
    assert proof_tree.left_out(tree, [rule.place]) is None
    assert proof_tree.left_out(tree, []) == (
        f"This rule is not part of the proof: lamps.sv, line {rule.line}. This rule stands in a "
        "module that your design does not use, or a generate line leaves it out.")


def test_an_error_of_the_second_look_is_not_shown_as_one_of_the_design(tmp_path):
    """Yosys has read the design; only its other way of reading knows no array of wires."""
    run = RUNS["wires_in_a_row"]
    assert run["wide.ys"]["exit"] == 1 and "ERROR" in run["wide.ys"]["lines"][0]
    _, _, error, log, _ = answer(tmp_path, "wires_in_a_row", RIGHT["wires_in_a_row"])
    assert error is None and "ERROR" not in str(log)
