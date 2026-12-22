"""The judge of the comparison of a drawing with its circuit (Netgen LVS).

fixtures/lvs/ holds reports of real runs: the two SKY130 hand layouts (19 Dec 2026) and a chip
part built by LibreLane. No real run with a fault was recorded yet, so each fault below is
written into a real report. How Netgen writes it: ``netgen::convert_to_json`` in its
tcltk/netgen.tcl.in, and the sentences of tcltk/tclnetgen.c.
"""

from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest
from nanomuckd.adapters import lvs_judge

FIXTURES = Path(__file__).parent / "fixtures" / "lvs"
INVERTER = (FIXTURES / "sky130-inverter.json").read_text(encoding="utf-8")
CELLS = ("sky130_inv", "sky130_fd_sc_hd__inv_1")
# The last lines of the recorded log.
GOOD_LOG = ["Circuit 1 contains 6 nets,    Circuit 2 contains 6 nets.", "Final result:",
            "Circuits match uniquely.", ".", 'Logging to file "lvs.json" disabled', "LVS Done."]
FAULTY_LOG = [*GOOD_LOG[:2], "Netlists do not match.", *GOOD_LOG[4:]]


def judge(change=None, log=GOOD_LOG) -> list[str]:
    records = json.loads(INVERTER)
    if change:
        change(records[-1])
    return lvs_judge.problems(json.dumps(records), *CELLS, log)


@pytest.mark.parametrize(("name", "cells", "compared"), [
    ("sky130-inverter", CELLS, "2 devices, 6 nets and 6 pins"),
    ("sky130-ota", ("sky130_ota", "sky130_ota"), "6 devices, 8 nets and 6 pins"),
    ("sky130-counter", ("counter", "counter"), "57 devices, 58 nets and 13 pins"),
])
def test_the_recorded_real_matches_pass(name: str, cells: tuple[str, str], compared: str) -> None:
    report = (FIXTURES / f"{name}.json").read_text(encoding="utf-8")
    assert lvs_judge.problems(report, *cells, GOOD_LOG) == []
    assert lvs_judge.summary(report) == compared


def missing_transistor(top: dict) -> None:
    top["devices"][0] = top["devices"][0][:1]


def wrong_count(top: dict) -> None:
    top["devices"][0][0][1] = 2


def no_devices(top: dict) -> None:
    top["devices"] = [[], []]


def black_boxes(top: dict) -> None:
    top["devices"] = [[["some_cell", 0]], [["some_cell", 0]]]


def one_net_less(top: dict) -> None:
    top["nets"] = [5, 6]


def crossed_wires(top: dict) -> None:
    top["badnets"] = [[[["Y", [["sky130_fd_pr__nfet_01v8", "1", 1]]]],
                       [["A", [["sky130_fd_pr__nfet_01v8", "2", 1]]]]]]


def unmatched_device(top: dict) -> None:
    top["badelements"] = [[[["X0", [["1", 2]]]], [["XMN", [["1", 1]]]]]]


def swapped_pins(top: dict) -> None:
    top["pins"][0][4:6] = ["Y", "A"]


def missing_pin(top: dict) -> None:
    top["pins"][0].pop()


def unnamed_pin(top: dict) -> None:
    top["pins"][0][1] = "(no matching pin)"


def wrong_width(top: dict) -> None:
    top["properties"] = [[["X1", "XMP"], [["w", "0.65"], ["w", "1"]]]]


def other_cell(top: dict) -> None:
    top["name"] = ["sky130_fd_pr__nfet_01v8", "sky130_fd_pr__nfet_01v8"]


@pytest.mark.parametrize(("fault", "words"), [
    (missing_transistor, "the layout has 0 x (none), the reference has 1 x "
                         "sky130_fd_pr__pfet_01v8_hvt"),
    (wrong_count, "the layout has 2 x sky130_fd_pr__nfet_01v8, the reference has 1 x"),
    (no_devices, "without any device"),
    (black_boxes, "without any device"),
    (one_net_less, "the layout has 5 nets, the reference has 6"),
    (crossed_wires, "1 group(s) of nets do not match (Y, A)"),
    (unmatched_device, "1 group(s) of devices do not match (X0, XMN)"),
    (swapped_pins, "pins do not match (layout / reference): Y / A, A / Y"),
    (missing_pin, "5 pins / 6 pins"),
    (unnamed_pin, "(no matching pin) / VNB"),
    (wrong_width, 'other parameters than in the reference: [["X1", "XMP"], [["w", "0.65"], ["w",'),
    (other_cell, "not sky130_inv with sky130_fd_sc_hd__inv_1"),
])
def test_each_kind_of_fault_is_a_mismatch_by_itself(fault, words: str) -> None:
    # Even when the log says that all is well: the report alone is enough to fail.
    found = judge(fault)
    assert len(found) == 1 and words in found[0]


def test_a_wrong_parameter_below_the_top_cell_counts_too() -> None:
    records = json.loads(INVERTER)
    below = copy.deepcopy(records[-1])
    wrong_width(below)
    records.insert(0, below)
    found = lvs_judge.problems(json.dumps(records), *CELLS, GOOD_LOG)
    assert len(found) == 1 and '["w", "0.65"]' in found[0]


def test_a_parameter_is_named_in_words() -> None:
    def width(top: dict) -> None:  # as Netgen 1.5.316 wrote it for an inverter on two processes
        top["properties"] = [[["nfet_03v3:0", [["w", "5e-7"]]], ["nfet_03v3:MN", [["W", "6e-7"]]]]]

    assert judge(width) == [
        "a device has other parameters than in the reference: w is 5e-7 in the layout and 6e-7 in "
        "the reference (nfet_03v3:0 / nfet_03v3:MN)"]

    def one_side(top: dict) -> None:
        top["properties"] = [[["r:0", [["l", "1"], ["m", "2"]]], ["r:R1", [["l", "1"]]]]]

    assert judge(one_side) == [
        "a device has other parameters than in the reference: m is 2 in the layout and not there "
        "in the reference (r:0 / r:R1)"]


@pytest.mark.parametrize("sentence", [
    "Netlists do not match.",
    "Circuits match uniquely with port errors.",
    "Circuits match uniquely.\nProperty errors were found.",
    "Subcell(s) failed matching.",
    "Top level cell failed pin matching.",
    "Circuits match uniquely.\n.\nThe following cells had property errors: sky130_inv",
])
def test_the_last_line_of_netgen_can_fail_a_clean_report(sentence: str) -> None:
    found = judge(log=["Final result:", *sentence.splitlines(), "LVS Done."])
    assert len(found) == 1 and found[0].startswith("Netgen ends with: ")


def test_only_the_last_final_result_counts() -> None:
    assert judge(log=[*FAULTY_LOG, *GOOD_LOG]) == []
    assert judge(log=[*GOOD_LOG, *FAULTY_LOG]) == ["Netgen ends with: Netlists do not match."]
    assert judge(log=["Final result: Circuits match with 2 symmetries.", "."]) == []
    assert judge(log=["Final result: Circuits match with 1 symmetry.", "."]) == []


@pytest.mark.parametrize("log", [
    [], ["LVS Done."], ["Final result:"], ["Circuits match uniquely."],
])
def test_a_report_without_netgens_last_word_is_no_match(log: list[str]) -> None:
    assert judge(log=log) == ["Netgen did not say at its end that the circuits match"]


def test_global_names_are_the_same_pin_as_in_librelane() -> None:
    def global_supply(top: dict) -> None:
        top["pins"][1][:2] = ["vgnd!", "vnb"]

    assert judge(global_supply) == []


@pytest.mark.parametrize("report", [
    "", "[]", "{}", "null", "[null]", "[{}]", "not json", '[{"pins": [["1"], ["1"]]}]',
    '[{"name": ["a", "b"], "badnets": [], "badelements": []}]',
    '[{"name": ["a", "b"], "badnets": [], "badelements": [], "devices": [], "nets": [],'
    ' "pins": []}]',
])
def test_an_incomplete_report_is_never_a_match(report: str) -> None:
    with pytest.raises(ValueError, match="unreadable or incomplete"):
        lvs_judge.problems(report, *CELLS, GOOD_LOG)
