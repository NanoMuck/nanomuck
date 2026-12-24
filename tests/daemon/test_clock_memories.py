"""Memories, latches and foreign modules in both clock analyses, on real netlists of Yosys 0.62
(fixtures/cdc/memories.txt, regenerate with memories.sh)."""

from __future__ import annotations

import copy
import importlib.util
import re
from pathlib import Path

import pytest
from nanomuckd.cdc import analyze_netlist, start_verdict, verdict
from nanomuckd.digital import structural_review
from nanomuckd.overview import check_hint
from nanomuckd.run_verdict import _crossings, report_items

FIXTURES = Path(__file__).parent / "fixtures" / "cdc"
_spec = importlib.util.spec_from_file_location("short_netlists", FIXTURES / "shorten.py")
_short = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_short)
DESIGNS = _short.designs((FIXTURES / "memories.txt").read_text(encoding="utf-8"))


def module(name: str, kind: str) -> dict:
    return copy.deepcopy(DESIGNS[f"{name} {kind}"])


def build(body: dict | str) -> dict:
    """The report of the check that belongs to a chip build."""
    body = module(body, "build") if isinstance(body, str) else body
    return analyze_netlist({"modules": {"top": body}}, "top")


def review(body: dict | str, config: dict | None = None) -> dict:
    """The report of the check that a person starts, with its sentences."""
    body = module(body, "review") if isinstance(body, str) else body
    report = structural_review(body, config)
    return {**report, "items": report_items("cdc", report)}


def said(report: dict, code: str) -> list[dict]:
    return [item for item in report["items"] if item["code"] == code]


def test_memories_of_one_clock_are_no_finding_and_both_checks_say_that_they_looked() -> None:
    """Registers with a reset loop, a RAM and a program that is only read, as in a small CPU."""
    report = build("one_clock")
    assert verdict(report) == ("passed", (
        "2 register(s) in 1 clock domain(s) (clk); 3 memories were looked at: regs and ram work "
        "with one clock; program_rom is a table that is never written."))
    assert [(item["name"], item["file"], item["line"], item["table"])
            for item in report["memories"]] == [
        ("regs", "one_clock.v", 4, False), ("ram", "one_clock.v", 5, False),
        ("program_rom", "one_clock.v", 6, True)]
    looked = review("one_clock", {"inputDomains": dict.fromkeys(("rst", "we", "at", "d"), "clk")})
    assert (looked["unsupportedCells"], looked["memoryCrossings"], looked["crossings"]) == (
        [], [], [])
    (remark,) = looked["items"]
    assert remark["severity"] == "info" and remark["todo"] is None
    assert remark["text"].startswith("3 memories were looked at: ")
    said_by = _crossings(looked)
    assert said_by.state == "passed" and "program_rom is a table" in said_by.detail


def test_a_memory_between_two_clocks_is_never_passed() -> None:
    """Before, the check of a build saw one clock (clk_b) here and said "passed"."""
    report = build("dual_ram")
    assert report["clocks"] == ["clk_a", "clk_b"]
    (item,) = report["memoryCrossings"]
    assert item == {"memory": "store", "file": "dual_ram.v", "line": 4, "writeClocks": ["clk_a"],
                    "readClock": "clk_b", "readers": ["odd", "q"], "synchronised": []}
    status, detail = verdict(report)
    assert status == "review"
    assert ("memory store (dual_ram.v, line 4) is written by clk_a and read by clk_b. A person "
            "must judge it") in detail
    assert "no signal goes from one of its clocks to the other" in detail

    looked = review("dual_ram")
    assert looked["memoryCrossings"] == report["memoryCrossings"]
    (point,) = said(looked, "memory")
    assert (point["severity"], point["file"], point["line"]) == ("warning", "dual_ram.v", 4)
    assert point["text"].startswith(
        "The memory store is written with the clock clk_a and read with the clock clk_b. No signal")
    assert "stands still" in point["todo"]
    assert _crossings(looked).detail == (
        "Clock and reset review: 1 memory between two clocks to look at.")


@pytest.mark.parametrize("name", ["fifo", "fifo_shown"])
def test_a_right_fifo_is_for_a_person_and_not_failed(name: str) -> None:
    """``fifo_shown`` gives the word straight to an output: no register takes it over, and the
    pointer that chooses it belongs to the clock that reads."""
    report = build(name)
    (item,) = report["memoryCrossings"]
    assert (item["writeClocks"], item["readClock"]) == (["wclk"], "rclk")
    assert [(link["signal"], link["to"], link["bits"], link["gray"])
            for link in item["synchronised"]] == [("wptr", "rclk", 3, True),
                                                  ("rptr", "wclk", 3, True)]
    status, detail = verdict(report)
    assert status == "review" and "rptr and wptr cross in Gray code" in detail
    assert ("through two registers in a row wptr goes to rclk and rptr goes to wclk, as the "
            "pointers of a FIFO do") in detail
    looked = review(name)
    assert looked["memoryCrossings"] == report["memoryCrossings"]
    assert [item["todo"].count("they are in Gray code") for item in said(looked, "crossing")] == [
        1, 1]
    assert said(looked, "memory")[0]["todo"].startswith("You have to judge this one.")


def test_a_fifo_with_binary_pointers_is_told_from_a_right_one() -> None:
    report = build("fifo_binary")
    assert [item["gray"] for item in report["crossings"]] == [False, False]
    status, detail = verdict(report)
    assert status == "review" and "no Gray code was found in rptr and wptr" in detail
    looked = review("fifo_binary")
    assert all("no Gray code was found" in item["todo"] for item in said(looked, "crossing"))
    assert said(looked, "memory")[0]["todo"].startswith("Send wptr and rptr over in Gray code.")


def test_a_fifo_whose_pointers_cross_without_registers_fails_and_names_its_memory() -> None:
    status, detail = verdict(build("fifo_bare"))
    assert status == "failed" and "6 unsynchronised crossing(s)" in detail
    assert "Memory store (fifo.v, line 11) is written by wclk and read by rclk." in detail
    looked = review("fifo_bare")
    assert not looked["synchronizerCandidates"]
    # The write port of the memory is one of the receivers.
    (port,) = [item for item in said(looked, "crossing") if "store" in item["text"]]
    assert port["text"] == ("The memory store works with the clock wclk and takes a value from the "
                            "clock rclk.")


def test_two_registers_in_a_row_are_seen_in_every_way_to_write_them() -> None:
    """A shift register, a reset and two bits side by side are right. Logic in front, a reset from
    the other clock, a second reader and an output that shows the first register are not."""
    found = {item["to"]: item["synchronised"] for item in build("sync_styles")["crossings"]}
    right, wrong = {"shift", "s1", "pair1"}, {"l1", "r1", "f1", "o1"}
    assert found == {**dict.fromkeys(right, True), **dict.fromkeys(wrong, False)}
    looked = review("sync_styles")
    names = {item["cell"]: item["signal"] for item in looked["crossings"]}
    assert {names[item["firstStage"]] for item in looked["synchronizerCandidates"]} == right


def test_several_bits_in_one_crossing_are_never_just_passed() -> None:
    """One crossing of a bus counted as one crossing, and that passed."""
    report = build("fifo_binary")
    report.update(crossings=report["crossings"][:1], memoryCrossings=[], resets=[])
    assert verdict(report)[0] == "review"


def test_what_cannot_be_read_is_named_and_makes_a_review() -> None:
    """Before, the check of a build said "passed" and named none of them."""
    report = build("cannot_read")
    status, detail = verdict(report)
    assert status == "review"
    assert detail.endswith(
        "not read, so nothing is known about the clocks of latch store (cannot_read.v, line 11), "
        "latch held (cannot_read.v, line 10) and u_macro of the type bought_macro "
        "(cannot_read.v, line 12).")
    looked = review("cannot_read")
    assert [(item["text"].split(". ")[0], item["line"]) for item in said(looked, "cell")] == [
        ("store is a latch", 11), ("held is a latch", 10),
        ("The review cannot read u_macro, so nothing is known about the clocks in it.", 12)]
    answer = _crossings(looked)
    assert answer.state == "review" and answer.counts["unknownCells"] == 3


def test_an_own_block_is_said_and_does_not_count() -> None:
    report = review("cannot_read")
    report["ownBlocks"], report["ownBlockInstances"] = ["bought_macro"], ["u_macro"]
    items = report_items("cdc", report)
    assert ("info", "The review did not look inside bought_macro: only the pins are known.") in [
        (item["severity"], item["text"]) for item in items]
    assert not any("u_macro" in item["text"] for item in items)
    body = analyze_netlist({"modules": {"top": module("cannot_read", "build")}}, "top",
                           ["bought_macro"])
    assert {item["kind"] for item in body["notRead"]} == {"latch"}


def packed(name: str = "store") -> dict:
    """A memory cell with a clocked read port, and nothing else. Yosys 0.62 writes one here when
    ``memory_dff`` can join the register to the memory; the designs above do not make it do so."""
    ports = {"RD_CLK": [3], "RD_ADDR": [10], "RD_EN": ["1"], "RD_ARST": [5], "RD_SRST": ["0"],
             "WR_CLK": [2], "WR_ADDR": [11], "WR_EN": [12], "WR_DATA": [13]}
    pins = {"clk_a": 2, "clk_b": 3, "rst_n": 5, "ra": 10, "wa": 11, "we": 12, "d": 13, "q": 20}
    return {
        "ports": {pin: {"direction": "output" if pin == "q" else "input", "bits": [bit]}
                  for pin, bit in pins.items()},
        "netnames": {pin: {"hide_name": 0, "bits": [bit], "attributes": {}}
                     for pin, bit in pins.items()},
        "cells": {name: {
            "type": "$mem_v2", "attributes": {"src": "ram.v:3.1-3.9"},
            "parameters": {"MEMID": f"\\{name}", "WIDTH": "1", "ABITS": "1", "RD_PORTS": "1",
                           "WR_PORTS": "1", "RD_CLK_ENABLE": "1", "WR_CLK_ENABLE": "1",
                           "INIT": "xx"},
            "port_directions": {**dict.fromkeys(ports, "input"), "RD_DATA": "output"},
            "connections": {**ports, "RD_DATA": [20]}}}}


def test_a_read_port_with_a_clock_is_a_register_of_that_clock() -> None:
    body = packed()
    for report in (build(body), review(body)):
        assert report["clocks"] == ["clk_a", "clk_b"]
        (item,) = report["memoryCrossings"]
        assert (item["memory"], item["writeClocks"], item["readClock"]) == (
            "store", ["clk_a"], "clk_b")
    # The clocks of a memory are clocks, and its reset is one like that of a register.
    looked = review(body)
    assert looked["unclassifiedInputs"] == ["rst_n", "ra", "wa", "we", "d"]
    assert [item["text"] for item in said(looked, "reset")] == [
        "The reset rst_n ends at any time, not in step with the clock."]
    # Its address comes from another clock too when the settings say so.
    foreign = review(body, {"inputDomains": {"ra": "clk_a", "d": "async"}})
    assert sorted(item["text"] for item in said(foreign, "crossing")) == [
        "The memory store works with the clock clk_a and takes a value from the input d, which "
        "belongs to no clock.",
        "q works with the clock clk_b and takes a value from the clock clk_a."]
    one = packed()
    one["cells"]["store"]["connections"]["RD_CLK"] = [2]
    assert build(one)["memoryCrossings"] == review(one)["memoryCrossings"] == []


def test_two_clocks_that_write_one_memory_are_named_also_without_a_reader() -> None:
    body = packed()
    cell = body["cells"]["store"]
    cell["parameters"].update(WR_PORTS="10", WR_CLK_ENABLE="11", RD_PORTS="0")
    for port in ("WR_ADDR", "WR_EN", "WR_DATA"):
        cell["connections"][port] *= 2
    cell["connections"].update(WR_CLK=[2, 3], RD_DATA=[])
    assert verdict(build(body))[0] == "review"
    (point,) = said(review(body), "memory")
    assert point["text"].startswith(
        "The memory store is written with the clocks clk_a and clk_b. No signal")


def test_a_memory_that_is_written_without_a_clock_is_not_read() -> None:
    body = packed()
    body["cells"]["store"]["parameters"]["WR_CLK_ENABLE"] = "0"
    status, detail = verdict(build(body))
    assert status == "review" and "memory store, which is written without a clock" in detail
    looked = review(body)
    assert looked["unsupportedCells"] == ["store"] and looked["memories"] == []
    (point,) = said(looked, "cell")
    assert (point["text"].startswith("The memory store is written without a clock")
            and point["line"] == 3)


def test_start_contents_of_a_written_memory_are_named_in_the_review_too() -> None:
    """There Yosys has joined ``$meminit`` to the memory: its contents are a parameter."""
    body = packed()
    assert review(body)["startValues"] == []
    body["cells"]["store"]["parameters"]["INIT"] = "01"
    assert [item["register"] for item in review(body)["startValues"]] == ["memory store"]
    assert start_verdict(build(body))[0] == "review"
    body["cells"]["store"]["parameters"]["WR_PORTS"] = "0"
    body["cells"]["store"]["connections"]["WR_DATA"] = []
    assert review(body)["startValues"] == []  # a table


def test_one_clock_is_proposed_for_the_inputs_without_an_answer() -> None:
    report = review("one_clock", {"inputDomains": {"d": "async"}})
    assert report["clocks"] == ["clk"] and report["unclassifiedInputs"] == ["rst", "we", "at"]
    assert report["proposedInputDomains"] == {"rst": "clk", "we": "clk", "at": "clk"}
    (point,) = said(report, "input")
    assert point["severity"] == "info" and "Choose clk for each input" in point["todo"]
    # Two clocks: nobody but the person knows which one. An asynchronous reset is asked elsewhere.
    assert review("dual_ram")["proposedInputDomains"] == {}
    one = packed()
    one["cells"]["store"]["connections"]["RD_CLK"] = [2]
    del one["ports"]["clk_b"]
    assert set(review(one)["proposedInputDomains"]) == {"ra", "wa", "we", "d"}


def test_a_review_of_an_earlier_version_asks_for_a_new_run() -> None:
    """It could read no memory at all, and named each one."""
    report = {"crossings": [], "unsupportedCells": ["GPR"], "items": []}
    (point,) = _crossings(report).findings
    assert point.message.startswith("The review cannot read GPR")
    assert point.hint == ("This run is from an earlier version. Run it again: the review reads "
                          "memories now.")


def test_a_case_that_yosys_made_a_table_is_named_by_its_place() -> None:
    """Its own name is ``$auto$proc_rom.cc:155:do_switch$11``; nobody can look for that."""
    body = module("one_clock", "build")
    made = "$auto$proc_rom.cc:155:do_switch$11"
    body["memories"][made] = {"attributes": {"src": "src/shape.sv:8.5-20.12"}}
    for cell in body["cells"].values():
        if cell["parameters"].get("MEMID") == "\\program_rom":
            cell["parameters"]["MEMID"] = f"\\{made}"
    assert verdict(build(body))[1].endswith(
        "regs and ram work with one clock; the case in src/shape.sv, line 8 is a table that is "
        "never written.")


def test_a_first_register_that_an_output_shows_is_for_a_person_and_says_so() -> None:
    """0.5.0-rc.8 accepted such a build. It said "failed ... Add a two-flop synchroniser" for a
    while, and the two registers are there."""
    report = build("first_shown")
    (item,) = report["crossings"]
    assert (item["to"], item["synchronised"], item["shownBy"]) == ("s1", False, ["first"])
    status, detail = verdict(report)
    assert status == "review" and "unsynchronised" not in detail and "Add a" not in detail
    assert ("s1 (cb) takes a (ca) over and is the first of two registers, and it also drives the "
            "output first, which can show a value that is not settled yet. Take the output from "
            "the second register, q") in detail
    assert "through a two-flop synchroniser" not in detail
    looked = review("first_shown")
    (point,) = said(looked, "crossing")
    assert point["text"] == ("s1 works with the clock cb and takes a value from the clock ca.")
    assert point["todo"] == (
        "s1 is the first of two registers, and it also drives the output first, which can show a "
        "value that is not settled yet. Take the output from the second register, q.")
    assert not looked["synchronizerCandidates"]


def test_a_shown_register_does_not_hide_a_crossing_that_fails() -> None:
    status, detail = verdict(build("first_shown_worse"))
    assert status == "failed"
    assert ("1 unsynchronised crossing(s): one (cb) from a (ca), with no second register behind "
            "it.") in detail
    assert "Take the output from the second register, q" in detail


def test_a_crossing_that_fails_says_what_is_wrong() -> None:
    why = {item["to"]: item["why"] for item in build("sync_styles")["crossings"]}
    assert why == {"shift": None, "s1": None, "pair1": None, "l1": "logic", "r1": "logic",
                   "f1": "read", "o1": "shown"}
    detail = verdict(build("sync_styles"))[1]
    assert "f1 (clk_b) from two (clk_a), but something else reads it too" in detail
    looked = {item["signal"]: item["why"] for item in review("sync_styles")["crossings"]}
    assert looked == why
    hints = {item["text"].split()[0]: item["todo"] for item in said(review("sync_styles"),
                                                                    "crossing")}
    assert hints["l1"].startswith("Logic stands in front of l1. Take one bit over with two")
    assert hints["f1"].startswith("Something else than a second register reads f1. Take one bit")
    assert {item["to"]: item["why"] for item in build("fifo_bare")["crossings"]
            if item["to"].startswith("memory")} == {"memory store": "memory"}


def test_a_word_of_a_memory_that_resets_a_register_goes_from_clock_to_clock() -> None:
    """Both checks said "words works with one clock", and the build passed."""
    report = build("word_resets")
    (item,) = report["memoryCrossings"]
    assert (item["memory"], item["writeClocks"], item["readClock"], item["readers"]) == (
        "words", ["ca"], "cb", ["flag"])
    status, detail = verdict(report)
    assert status == "review" and "works with one clock" not in detail
    assert "memory words (word_resets.v, line 5) is written by ca and read by cb" in detail
    assert "reset asynchronously by another clock: flag (cb) from ra and words (ca)" in detail
    looked = review("word_resets")
    assert looked["memoryCrossings"] == report["memoryCrossings"]
    assert not any("one clock" in item["text"] for item in looked["items"])


def test_single_bits_that_cross_beside_a_bus_are_named() -> None:
    status, detail = verdict(build("loose_bits"))
    assert status == "review" and "g crosses in Gray code" in detail
    assert "2 single bits cross on their own (from num)" in detail


RIGHT = {"pair1", "pair2", "shift", "long", "high1", "high2", "used"}
FROM_THE_PIN = {"plain", "alone", "bare1", "edge1", "edge2", "late1", "late2", "seen1", "seen2",
                "show1", "show2", "mixed1", "mixed2", "turn1", "turn2", "stuck1", "stuck2",
                "loaded"}


def test_the_hint_names_accept_only_where_a_person_can_press_it() -> None:
    """A failed crossing cannot be accepted: it has no such button."""
    failed, review = (check_hint({"id": "cdc", "status": now}) for now in ("failed", "review"))
    assert failed and "build again" in failed and "Accept" not in failed
    assert review == f"{failed} When your design makes sure of it in another way, press Accept " \
                     "with reason."


def test_a_right_reset_synchroniser_is_no_finding_and_every_other_register_is() -> None:
    """The build blamed the two registers of a right one, and the review knew them. The review
    did not know the shift register, one that is active high, and a reset that only another clock
    has brought into step."""
    report = build("resets")
    assert {item["register"]: item["kind"] for item in report["resets"]} == {
        **dict.fromkeys(FROM_THE_PIN, "pin"), "gated": "gate", "set": "gate", "away": "clock",
        "crossed": "clock", "pulsed": "logic"}
    body = module("resets", "review")
    name = {cell: next(net for net, info in body["netnames"].items()
                       if info["bits"] == item["connections"]["Q"] and net not in body["ports"])
            for cell, item in body["cells"].items() if "dff" in item["type"]}
    looked = review(body)
    open_, calm = ({name[item["cell"]] for item in looked["resets"] if item["inStep"] is inside}
                   for inside in (False, True))
    assert calm == RIGHT and open_ == FROM_THE_PIN | {"gated", "set", "away", "crossed", "pulsed"}
    text = {re.match(r"The reset (?:of the register )?(\w+)", item["text"])[1]: item["text"]
            for item in said(looked, "reset")}
    assert len(text) == len(said(looked, "reset"))
    assert set(text) == {"full", "gate", "other_n", "pair2", "rst_n", "some_n", "set"}
    assert text["rst_n"] == "The reset rst_n ends at any time, not in step with the clock."
    assert text["pair2"] == ("The reset pair2 comes from another clock and works on a register of "
                             "the clock clk_b.")
    assert text["full"].startswith("The reset full is made by logic, and logic can switch")


def test_right_reset_synchronisers_alone_pass_in_both_checks() -> None:
    status, detail = verdict(build("resets_right"))
    assert status == "passed" and "reset" not in detail
    looked = review("resets_right", {
        "inputDomains": dict.fromkeys(("d", "clk_b", "other_n"), "clk")})
    assert looked["items"] == [] and _crossings(looked).state == "passed"
    assert [len(item["releaseBits"]) for item in looked["resetSynchronizerCandidates"]] == [
        1, 2, 1, 1]


def test_a_register_that_is_reset_from_the_pin_is_named() -> None:
    report = build("resets_right")
    report["resets"] = [item for item in build("resets")["resets"]
                        if item["register"] in {"plain", "gated", "away"}]
    status, detail = verdict(report)
    assert status == "review"
    assert "2 register(s) reset asynchronously from input rst_n: gated and plain. " in detail
    assert "1 register(s) reset asynchronously by another clock: away (clk_b) from gate (clk)" in (
        detail)
    report["resets"] = report["resets"][:1]
    assert "1 register(s) reset asynchronously straight from input rst_n: plain. " in (
        verdict(report)[1])


@pytest.mark.parametrize("name", ["into_memory", "own_moment"])
def test_a_memory_that_takes_a_value_while_it_changes_fails(name: str) -> None:
    """0.5.0-rc.8 did not look at it and accepted the build. Nothing goes from one clock to the
    other here, so nothing can keep the value still while the memory takes it."""
    status, detail = verdict(build(name))
    assert status == "failed"
    assert ("memory store (cb) from a (ca), which goes straight into a memory. Take one bit over "
            "with two registers in a row and nothing between them, several bits with a handshake "
            "or a FIFO.") in detail


def test_a_memory_that_takes_a_value_after_a_handshake_is_for_a_person() -> None:
    """0.5.0-rc.8 accepted it, and it is right: the value stands still while the memory takes it.
    The structure shows the two signals, not that they do their work."""
    report = build("handshake")
    status, detail = verdict(report)
    assert status == "review"
    assert ("memory store (cb) takes a (ca) over with no register between them. Confirm that the "
            "value stands still at that moment, as after a handshake: ready goes to cb and seen "
            "goes to ca, through two registers in a row") in detail
    assert "2 crossing(s), each through" in detail and "no Gray code was found" not in detail
    # A straight way beside it is no better for that.
    report["crossings"].append({**report["crossings"][0], "synchronised": False, "why": "logic",
                                "held": None, "to": "other"})
    status, detail = verdict(report)
    assert status == "failed" and "1 unsynchronised crossing(s): other" in detail
    assert "Confirm that the value stands still" in detail


def test_a_memory_whose_clock_is_made_from_the_other_one_is_for_a_person() -> None:
    """0.5.0-rc.8 accepted it. A gated clock is a usual way to write a memory, and right."""
    status, detail = verdict(build("made_clocks"))
    assert status == "review"
    for memory, clock in (("store", "gated"), ("other", "half")):
        assert (f"memory {memory} ({clock}) takes a (ca) over with no register between them. "
                "Confirm that the value stands still at that moment: the two clocks are made from "
                "ca, so the time between them is fixed") in detail


def test_an_enable_makes_no_two_clocks_into_one() -> None:
    """The gate stands behind another clock, and only its enable comes from the first one."""
    for name, clock in (("gate_apart", "gated"), ("one_enable", "gb")):
        status, detail = verdict(build(name))
        assert status == "failed" and f"memory store ({clock}) takes" not in detail, name


def test_a_gate_whose_clock_is_not_known_is_for_a_person() -> None:
    """Nothing shows which input of the gate is the clock, so the sentence does not say it."""
    status, detail = verdict(build("gate_not_known"))
    assert status == "review"
    assert ("memory store (gated) takes a (ca) over with no register between them. Confirm that "
            "the value stands still at that moment: both clocks depend on ca, and the time between "
            "them is fixed only when ca is the clock of both") in detail


def test_a_register_without_a_reset_that_nothing_sets_is_one_point() -> None:
    """Where other registers have a reset. Data, a counter that starts again and a start value are
    no part of it: 65 of the 107 registers of a common RISC-V core have no reset, and are right."""
    looked = review("no_reset")
    assert looked["withoutReset"] == [{"register": "ticks", "file": "no_reset.v", "line": 14},
                                      {"register": "later", "file": "no_reset.v", "line": 15}]
    (point,) = said(looked, "no-reset")
    assert (point["severity"], point["file"], point["line"]) == ("warning", "no_reset.v", 14)
    assert point["text"] == ("ticks and later have no reset, and other registers have one. After "
                             "power-up they can have any value, and nothing sets them.")
    assert point["todo"].startswith("Give them a value in the reset.")
    assert "2 registers without a reset" in _crossings(looked).detail


@pytest.mark.parametrize("name", ["no_reset_at_all", "fifo", "one_clock", "handshake"])
def test_a_design_without_any_reset_and_a_right_one_have_no_such_point(name: str) -> None:
    looked = review(name)
    assert looked["withoutReset"] == [] and not said(looked, "no-reset")
