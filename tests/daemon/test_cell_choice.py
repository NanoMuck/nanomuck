"""Cells to leave out, chosen from a list: the library listing, the slow steps and the counts."""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import time
from pathlib import Path

import pytest
from nanomuckd.cell_choice import (
    CellChoice,
    build_facts,
    cell_counts,
    describe,
    in_row,
    parse_listing,
    short_name,
    slow_steps,
    weak,
)
from nanomuckd.runtime import ProcessResult

LIBERTY = '''library (gf180mcu_fd_sc_mcu7t5v0__tt_025C_5v00) {
  cell ("gf180mcu_fd_sc_mcu7t5v0__nor4_1") {
    area : 26.4256;
    pin ("ZN") { direction : output; function : "(!(((A1 | A2) | A3) | A4))"; }
  }
  cell (gf180mcu_fd_sc_mcu7t5v0__dlyb_2) {
    area : 23.7;
    pin ("Z") { function : "I"; }
  }
}
'''
# Two lines of an OpenSTA path: the input pin (wire delay) and the output pin (the cell's own step).
REPORT = '''
                0.163867  0.004491  1.680573 ^ _4266_/A1 (gf180mcu_fd_sc_mcu7t5v0__nor4_1)
     1  0.027252  0.121255  0.723844  2.404417 v _4266_/ZN (gf180mcu_fd_sc_mcu7t5v0__nor4_1)
     8  0.038701  0.163702  0.217755  1.676083 ^ fanout567/X (gf180mcu_fd_sc_mcu7t5v0__buf_1)
                                                         net567 (net)
'''
COUNTS = '''┃ Cell                                   ┃ Count ┃
│ gf180mcu_fd_sc_mcu7t5v0__nor4_1          │ 7     │
│ gf180mcu_fd_sc_mcu7t5v0__buf_1           │ 31    │
'''


def awk_listing(text: str) -> str:
    """What the awk program prints for LIBERTY: name, area, functions."""
    return ("gf180mcu_fd_sc_mcu7t5v0__nor4_1\t26.4256\t(!(((A1 | A2) | A3) | A4))\n"
            "gf180mcu_fd_sc_mcu7t5v0__dlyb_2\t23.7\tI\n")


def test_the_listing_names_each_cell_once_with_its_area_and_a_sentence() -> None:
    cells = parse_listing(awk_listing(LIBERTY) + "garbage line\n", "gf180mcu_fd_sc_mcu7t5v0")
    assert [cell["short"] for cell in cells] == ["dlyb_2", "nor4_1"]
    nor = cells[1]
    assert nor["area"] == 26.4256
    assert nor["about"] == ("A NOR gate with 4 inputs, size 1 (the weakest): "
                            "4 transistors stand in a row in it.")
    assert (nor["inRow"], nor["weak"], cells[0]["weak"]) == (4, True, False)
    assert cells[0]["about"] == "A delay cell, size 2: it is slow on purpose, to fix hold times."


def test_short_names_of_the_three_naming_schemes() -> None:
    assert short_name("gf180mcu_fd_sc_mcu7t5v0__oai32_1", "gf180mcu_fd_sc_mcu7t5v0") == "oai32_1"
    assert short_name("sky130_fd_sc_hd__a21oi_2", "sky130_fd_sc_hd") == "a21oi_2"
    assert short_name("sg13g2_a21oi_1", "sg13g2_stdcell") == "a21oi_1"
    assert short_name("sg13cmos5l_nor2b_1", "sg13cmos5l_stdcell") == "nor2b_1"
    assert describe("a21oi_1", "") == "An AND-OR-invert gate, size 1 (the weakest)."
    assert describe("mux4_2", "") == (
        "A multiplexer with 4 inputs, size 2: it passes one of its inputs.")
    assert describe("xyz", "A & B") == "A cell whose output is A & B."


def test_the_cells_left_out_in_the_chip_video_are_the_weak_ones() -> None:
    by_hand = ["nor4_1", "nor3_1", "oai31_1", "oai32_1", "oai33_1", "oai221_1", "oai222_1",
               "oai211_1", "aoi221_1", "aoi222_1", "aoi211_1"]
    assert all(weak(cell) for cell in by_hand)
    strong = ["nor2_1", "aoi21_1", "aoi22_1", "oai21_1", "oai22_1", "nor4_2", "nand3_1", "nand4_1",
              "and4_1", "or4_1", "a21o_1", "dffrnq_1", "buf_1", "inv_1", "mux4_1", "bi_24t"]
    assert not any(weak(cell) for cell in strong)
    assert weak("a2111oi_0") and weak("o2111ai_1") and weak("a221oi_1")
    rows = [in_row(cell) for cell in ("a21oi_1", "o2111ai_1", "nand4b_1", "and3_1", "nor3b_2")]
    assert rows == [2, 4, 4, 0, 3]


def test_a_step_is_the_delay_of_the_cell_and_the_largest_one_wins() -> None:
    assert slow_steps(REPORT) == {"gf180mcu_fd_sc_mcu7t5v0__nor4_1": 0.723844,
                                  "gf180mcu_fd_sc_mcu7t5v0__buf_1": 0.217755}
    assert cell_counts(COUNTS) == {"gf180mcu_fd_sc_mcu7t5v0__nor4_1": 7,
                                   "gf180mcu_fd_sc_mcu7t5v0__buf_1": 31}


def _build(root: Path, job: str, age: float) -> Path:
    run = root / ".wafersmith" / "runs" / job / "design" / "runs" / job
    for corner in ("max_ss_125C_4v50", "max_tt_025C_5v00"):
        folder = run / "55-openroad-stapostpnr" / corner
        folder.mkdir(parents=True)
        (folder / "max.rpt").write_text(REPORT, encoding="utf-8")
    (run / "55-openroad-stapostpnr" / "state_out.json").write_text("{}", encoding="utf-8")
    (run / "31-openroad-stamidpnr" / "x").mkdir(parents=True)
    (run / "53-odb-cellfrequencytables").mkdir()
    (run / "53-odb-cellfrequencytables" / "cell.rpt").write_text(COUNTS, encoding="utf-8")
    stamp = time.time() - age
    os.utime(run, (stamp, stamp))
    return run


def test_the_newest_build_gives_the_slow_steps_and_the_counts(tmp_path: Path) -> None:
    assert build_facts(tmp_path, "gf180mcu_fd_sc_mcu7t5v0") is None
    _build(tmp_path, "asic-old", 3600)
    _build(tmp_path, "asic-new", 0)
    facts = build_facts(tmp_path, "gf180mcu_fd_sc_mcu7t5v0")
    assert facts is not None
    assert (facts["run"], facts["step"]) == ("asic-new", "55-openroad-stapostpnr")
    assert facts["final"] is True
    assert facts["corners"] == ["max_ss_125C_4v50", "max_tt_025C_5v00"]
    assert facts["slowest"] == [
        {"name": "gf180mcu_fd_sc_mcu7t5v0__nor4_1", "short": "nor4_1", "delayNs": 0.724,
         "count": 7},
        {"name": "gf180mcu_fd_sc_mcu7t5v0__buf_1", "short": "buf_1", "delayNs": 0.218,
         "count": 31}]


def _stopped(root: Path, job: str, step: str, delay: str, ended: bool) -> Path:
    """A build that was stopped in or soon after this timing step; it is newer than the others."""
    run = root / ".wafersmith" / "runs" / job / "design" / "runs" / job
    folder = run / step / "nom_tt_025C_5v00"
    folder.mkdir(parents=True)
    (folder / "max.rpt").write_text(REPORT.replace("0.723844", delay), encoding="utf-8")
    if ended:
        (run / step / "state_out.json").write_text("{}", encoding="utf-8")
    stamp = time.time() + 60
    os.utime(run, (stamp, stamp))
    return run


@pytest.mark.parametrize(("step", "ended"), [
    ("12-openroad-staprepnr", True), ("55-openroad-stapostpnr", False)],
    ids=["before placement", "in the middle of the last timing"])
def test_a_build_that_was_stopped_early_does_not_replace_the_times_of_a_whole_one(
        tmp_path: Path, step: str, ended: bool) -> None:
    _build(tmp_path, "asic-whole", 0)
    choice = CellChoice(None)  # type: ignore[arg-type]
    library = "gf180mcu_fd_sc_mcu7t5v0"
    before = choice._facts(tmp_path, library)
    stopped = _stopped(tmp_path, "asic-stopped", step, "0.300000", ended)
    after = choice._facts(tmp_path, library)
    assert after == before and after is not None
    assert (after["run"], after["slowest"][0]["delayNs"]) == ("asic-whole", 0.724)
    shutil.rmtree(tmp_path / ".wafersmith/runs/asic-whole")
    alone = choice._facts(tmp_path, library)
    if not ended:
        assert alone is None  # some of its cases only
        return
    assert alone is not None and (alone["run"], alone["final"]) == ("asic-stopped", False)
    assert alone["slowest"][0]["delayNs"] == 0.3 and alone["counts"] == {}
    # Routing began: a timing step of the way has no list of paths.
    (stopped / "31-openroad-stamidpnr").mkdir()
    (stopped / "31-openroad-stamidpnr" / "state_out.json").write_text("{}", encoding="utf-8")
    routed = build_facts(tmp_path, library)
    assert routed is not None and routed["step"] == "12-openroad-staprepnr"


@pytest.mark.parametrize("other", [{"runOptions": {"block": "cpu"}},
                                   {"experiment": {"experimentId": "exp-1", "candidateId": "c1"}}],
                         ids=["block", "candidate"])
def test_the_counts_are_those_of_the_chip_not_of_a_block_or_a_candidate(tmp_path, other) -> None:
    chip, part = _build(tmp_path, "asic-chip", 60), _build(tmp_path, "asic-part", 0)
    for run, more in ((chip, {}), (part, other)):
        (run.parents[2] / "job.json").write_text(json.dumps(
            {"id": run.name, "kind": "asic_flow", "status": "succeeded", **more}), encoding="utf-8")
    facts = build_facts(tmp_path, "gf180mcu_fd_sc_mcu7t5v0")
    assert facts is not None and facts["run"] == "asic-chip"


class Library:
    """A runtime that answers the awk program with the listing, and counts how often it is asked."""

    def __init__(self, code: int = 0) -> None:
        self.asked = 0
        self.code = code

    async def run_read_only(self, command, cwd, on_output, cancel, limit=0) -> ProcessResult:
        self.asked += 1
        assert command[0] == "awk" and command[-1].endswith("__tt_025C_5v00.lib")
        for line in awk_listing(LIBERTY).splitlines():
            await on_output(line)
        return ProcessResult(returncode=self.code)


def test_the_library_is_read_once_and_a_missing_one_still_gives_the_build(
        tmp_path, monkeypatch) -> None:
    async def present(pdk, scl, runtime):
        return f"/pdk/{pdk}/{scl}__tt_025C_5v00.lib"

    monkeypatch.setattr("nanomuckd.cell_choice.tools.cell_library", present)
    runtime = Library()
    choice = CellChoice(runtime)  # type: ignore[arg-type]
    asic = {"pdk": "gf180mcuD", "scl": "gf180mcu_fd_sc_mcu7t5v0"}
    first = asyncio.run(choice.choices(tmp_path, asic))
    asyncio.run(choice.choices(tmp_path, asic))
    assert runtime.asked == 1 and first["error"] is None and len(first["cells"]) == 2
    assert first["build"] is None

    _build(tmp_path, "asic-a", 0)
    broken = asyncio.run(
        CellChoice(Library(code=2)).choices(tmp_path, asic))  # type: ignore[arg-type]
    assert broken["cells"] == [] and "could not be read" in broken["error"]
    assert broken["build"]["slowest"][0]["short"] == "nor4_1"

    class Empty(Library):
        async def run_read_only(self, command, cwd, on_output, cancel, limit=0) -> ProcessResult:
            self.asked += 1
            return ProcessResult(returncode=0)

    empty = Empty()
    nothing = CellChoice(empty)  # type: ignore[arg-type]
    for _ in range(2):
        assert "lists no cells" in asyncio.run(nothing.choices(tmp_path, asic))["error"]
    assert empty.asked == 2
