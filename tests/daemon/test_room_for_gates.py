"""A build that ends because its gates found no place says how full the chip was, what the last step
added to it, and which size to try.

The numbers and the lines of the tools are those of recorded SKY130 builds, shortened."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from nanomuckd import chip_size
from nanomuckd.adapters import librelane
from nanomuckd.runtime import ProcessResult
from test_flow_jobs import StoppedRuntime, failed_build
from test_start_question import Lab, lab  # noqa: F401 - the fixture

HOLD = """[INFO RSZ-0098] No setup violations found
[INFO RSZ-0046] Found 125 endpoints with hold violations.
Iteration | Resized | Buffers | Cloned Gates |   Area   |   WNS   |   TNS   | Endpoint
--------------------------------------------------------------------------------------
        0 |       0 |       0 |            0 |    +0.0% |  -0.187 | -12.372 | _369_/D
    final |       0 |      98 |            0 |   {} |   0.103 |   0.000 | _352_/D
--------------------------------------------------------------------------------------
[INFO RSZ-0032] Inserted 98 hold buffers.
"""
SETUP = """[INFO RSZ-0094] Found 26 endpoints with setup violations.
   Iter   | Removed | Resized | Inserted | Cloned |  Pin  |   Area   |    WNS   |   TNS
          | Buffers |  Gates  | Buffers  |  Gates | Swaps |          |          |
---------------------------------------------------------------------------------------
    final |       0 |     194 |       31 |      0 |    32 |    +9.5% |   -2.875 |    -40.5
---------------------------------------------------------------------------------------
[INFO RSZ-0040] Inserted 31 buffers.
"""
PORTS = """[INFO RSZ-0027] Inserted 10 sky130_fd_sc_hd__clkdlybuf4s25_1 input buffers.
[INFO RSZ-0028] Inserted 8 sky130_fd_sc_hd__clkdlybuf4s25_1 output buffers.
Iteration |   Area    | Resized | Buffers | Nets repaired | Remaining
---------------------------------------------------------------------
    final |     +0.0% |       0 |       0 |             0 |         0
"""
NO_PLACE = ("[ERROR DPL-0036] Detailed placement failed.\n"
            "Error: rsz_timing_postcts.tcl, 61 DPL-0036\n")
HERE = "Size of the chip, under Digital ASIC build in Project settings, width and height."
WHY = ("Detailed placement found no place for some of the gates. Two usual reasons: the chip is "
       "too small for its gates and the ones that the build adds, or too many gates stand in one "
       "spot, because of a hard block or a high placement density.")


SITE, AREA = 1.2512, "design__instance__area__"


def used(gates: float, core: str, die: str, taps: float = 0, ends: float = 0,
         **classes: float) -> dict:
    """The numbers before the last step. ``ends``: the cells at the ends of the rows, which SKY130
    counts as fill cells."""
    left, bottom, right, top = map(float, core.split())
    size = (right - left) * (top - bottom)
    return {f"{AREA}stdcell": gates, "design__core__area": size, "design__core__bbox": core,
            "design__die__bbox": die, "design__sites": round(size / SITE),
            f"{AREA}class:tap_cell": taps, f"{AREA}class:fill_cell": ends,
            **{AREA + name.replace("__", ":"): area for name, area in classes.items()}}


FIFO = used(5218.76, "5.52 10.88 94.3 87.04", "0.0 0.0 100.0 100.0", 112.608, 210.202)
RAMP = used(999.709, "5.52 10.88 43.24 46.24", "0.0 0.0 49.105 59.825", 18.768, 97.5936)
LAMPS = used(350.336, "5.52 10.88 28.06 32.64", "0.0 0.0 33.58 44.3", 6.256, 60.0576)
PINS = used(326.563, "5.52 10.88 30.82 35.36", "0.0 0.0 36.35 47.07", 6.256, 67.5648)
AFTER_CLOCK = {key: value for key, value in used(432.915, "5.52 10.88 28.06 32.64", "").items()
               if not key.endswith("bbox")}
# A slot of wafer.space (GF180): four corners of the pad ring, 504,100 µm², are among the gates, and
# most of the hard blocks stand outside the room.
SLOT = used(565_660, "442.4 442.96 1493.52 2085.44", "0.0 0.0 1936.0 2531.0", 48_917.8,
            macros=130_771, class__endcap_cell=508_043) | {"design__sites": 781_693}
SLOT_RING = {"sites": 786_463, "corners": 504_100}
# A SKY130 chip with pads: the corners are 163,200 µm².
PADS = used(227_598, "247.02 247.52 1152.76 1150.56", "0.0 0.0 1400.0 1400.0", 14_626.5, 2492.39,
            class__endcap_cell=163_200)
# A hard block of 8,000 µm², with the strips beside it 9,000. No recorded build has these numbers.
BLOCK = used(3_800, "10.0 10.0 290.0 60.0", "0.0 0.0 300.0 70.0", 100, 140, macros=8_000)
BLOCK_ROWS = {"sites": BLOCK["design__sites"]}
BLOCK = BLOCK | {"design__sites": BLOCK["design__sites"] * 5 / 14}


def stopped(run: Path, step: str, before: dict, log: str = "", own: dict | None = None,
            made: float = 4277.85, error: str = "[DPL-0036] Detailed placement failed.",
            sites: float | None = None, corners: float = 0) -> Path:
    """The files of a LibreLane run that ended in ``step``. ``sites``: the places for gates before
    the hard blocks took theirs."""
    number = int(step.partition("-")[0])
    first = {f"{AREA}stdcell": made + corners, f"{AREA}class:endcap_cell": corners,
             "design__sites": sites or before.get("design__sites", 1)}
    for name, metrics in (("06-yosys-synthesis", {"design__instance__area": made}),
                          ("13-openroad-floorplan", first),
                          ("19-openroad-tapendcapinsertion", first | {
                              key: value for key, value in before.items() if "class:" in key}),
                          (f"{number - 1:02}-openroad-stamidpnr", before)):
        (run / name).mkdir(parents=True)
        (run / name / "state_out.json").write_text(json.dumps({"metrics": metrics}))
    (run / step).mkdir()
    (run / step / "or_metrics_out.json").write_text(json.dumps(own or {}))
    (run / step / f"{step[3:]}.log").write_text(
        log + (NO_PLACE if chip_size.NO_PLACE in error else error), encoding="utf-8")
    (run / "error.log").write_text(error + "\n", encoding="utf-8")
    return run


class NoPlaceRuntime(StoppedRuntime):
    def __init__(self, *files, **more) -> None:
        self.files, self.more = files, more

    async def run(self, command, cwd, on_output, cancel):
        if command[0] != "librelane":
            return await super().run(command, cwd, on_output, cancel)
        stopped(cwd / "runs" / command[command.index("--run-tag") + 1], *self.files, **self.more)
        return ProcessResult(returncode=2)


async def test_gates_of_the_timing_repair_that_find_no_place(tmp_path: Path, monkeypatch) -> None:
    """The first placement used 72 %, so nothing was said and there was no button."""
    from nanomuckd.overview import overview

    runtime = NoPlaceRuntime("37-openroad-resizertimingpostcts", FIFO, HOLD.format("+19.2%"))
    job, project, manager = await failed_build(tmp_path, monkeypatch, runtime,
                                               dieArea=[0, 0, 100, 100])
    assert job.error == (
        "The design is too full for the chip area: not all gates could be placed. They took 80 % "
        "of the room, then the timing repair added 980 µm², so they need about 95 % of it (6,200 "
        "of 6,550 µm²). Give it more area, or make the design smaller.")
    assert (job.errorDetails.message, job.errorDetails.action) == (job.error, "settings.asic")
    assert job.errorDetails.hint == (f"Give the chip more area: {HERE} Try 140 x 140 µm: these "
                                     "gates take about 42 % of the room there.")
    problem = next(item for item in overview(project, manager.projects)["problems"]
                   if item.get("job") == job.id)
    assert problem["action"] == "settings.asic" and "140 x 140 µm" in problem["hint"]
    assert "added 980 µm²" in problem["message"]
    assert problem["useSize"] == [140, 140]  # one press writes it into the settings
    project.descriptor["asic"]["dieArea"] = [0, 0, 140, 140]
    assert "useSize" not in next(item for item in overview(project, manager.projects)["problems"]
                                 if item.get("job") == job.id)


async def test_a_size_that_librelane_chose_itself(tmp_path: Path, monkeypatch) -> None:
    runtime = NoPlaceRuntime("37-openroad-resizertimingpostcts", RAMP, HOLD.format("+16.3%"),
                             made=724.4448)
    job, project, _ = await failed_build(tmp_path, monkeypatch, runtime, dieArea=None)
    assert "They took 81 % of the room, then the timing repair added 160 µm²" in job.error
    assert "about 94 % of it (1,160 of 1,240 µm²)" in job.error
    assert job.errorDetails.hint == (
        f"LibreLane chose the size of this chip itself, 49 x 60 µm. Set a larger one: {HERE} Try "
        "100 x 100 µm: these gates take about 18 % of the room there.")
    assert project.descriptor["asic"]["dieArea"] is None


SKY = {"asic": {"flow": "librelane", "pdk": "sky130A", "scl": "sky130_fd_sc_hd",
                "dieArea": [0, 0, 100, 100]}}


def test_the_clock_tree_can_be_what_was_too_much(tmp_path: Path) -> None:
    """This step writes how full the chip is before it looks for the places. The cells at the ends
    of the rows fill 60 of the 490 µm² inside the edge, so the gates had no chance."""
    run = stopped(tmp_path / "run", "35-openroad-cts", LAMPS, own=AFTER_CLOCK, made=253.99)
    why = librelane.no_place(run, SKY)
    assert why is not None
    assert ("They took 81 % of the room, then the clock tree added 83 µm², so they need about "
            "101 % of it (433 of 430 µm²).") in why.message


def test_two_repairs_in_one_step_count_together(tmp_path: Path) -> None:
    """Recorded: 5,044.84 µm² before, 6,034.54 after."""
    before = used(5044.84, "5.52 10.88 96.14 100.64", "0.0 0.0 101.79 112.51", 131.376, 247.738)
    run = stopped(tmp_path / "run", "37-openroad-resizertimingpostcts", before,
                  SETUP + HOLD.format(" +9.7%"))
    fill = chip_size.fill_of(run)
    assert fill is not None and fill.gates == pytest.approx(6034.54, rel=0.001)


@pytest.mark.parametrize(("before", "ring", "log", "added", "room"), [
    (SLOT, SLOT_RING, "+0.1%", 145, 1726440 * 781_693 / 786_463 - 3943),
    (PADS, {"corners": 163_200}, "+2.6%", 1281, 817_919 - 2492.39)], ids=["GF180", "SKY130"])
def test_the_table_and_the_room_of_a_chip_with_pads(tmp_path: Path, before, ring, log, added, room
                                                    ) -> None:
    """Recorded: what the repair really added to these chips. The table counts the hard blocks; the
    corners, the taps and the ends of the rows are not in it. The corners are not in the room."""
    fill = chip_size.fill_of(stopped(tmp_path / "run", "36-openroad-resizertimingpostcts", before,
                                     HOLD.format(log), **ring))
    assert fill is not None
    base = added / (float(log[1:-1]) / 100)
    assert fill.gates - fill.before == pytest.approx(added, abs=base * 0.0005 + 1)
    assert fill.before == pytest.approx(before[f"{AREA}stdcell"] - before[
        f"{AREA}class:endcap_cell"])
    assert fill.room == pytest.approx(room, rel=1e-4) and not fill.full


@pytest.mark.parametrize(("step", "before", "log", "size"), [
    # The buffers at the pins stand outside the table: how much the step added is not known.
    ("32-openroad-repairdesignpostgpl", PINS, PORTS, None),
    ("37-openroad-resizertimingpostcts", {}, HOLD.format("+19.2%"), None),
    # The gates before the step are known, and there were more than the synthesis made.
    ("37-openroad-resizertimingpostcts", FIFO, "", 130),
    ("37-openroad-resizertimingpostcts", FIFO, HOLD.format("    ??"), 130),
    ("38-odb-heuristicdiodeinsertion", FIFO, "", 130),
], ids=["pins", "nothing before", "no table", "no number", "another step"])
def test_numbers_that_are_not_there_are_not_made_up(tmp_path: Path, step, before, log, size
                                                    ) -> None:
    why = librelane.no_place(stopped(tmp_path / "run", step, before, log, made=320.3), SKY)
    assert why is not None and why.message == WHY
    more = f" {size} x {size} µm is enough for the gates of this design." if size else ""
    assert (why.action, why.hint) == ("settings.asic", f"Give the chip more area: {HERE}{more}")


def test_how_much_the_last_step_added_is_not_known(lab: Lab) -> None:  # noqa: F811
    """Recorded: a picture for a screen on 55 x 55 µm. The placer says 100 %, because it keeps more
    room around gates with many pins. The build and the question before the next say the same."""
    before = used(1154.86 + 21.27, "5.52 10.88 49.22 43.52", "0.0 0.0 55.0 55.0", 21.27, 90.0)
    run = stopped(failed_in(lab, dieArea=[0, 0, 55, 55]), "32-openroad-repairdesignpostgpl", before,
                  PORTS, made=1128.58)
    (run / "27-openroad-globalplacement").mkdir()
    (run / "27-openroad-globalplacement" / "place.log").write_text(
        "[INFO GPL-0019] Utilization:                     99.915 %\n")
    why = librelane.no_place(run, {"asic": {**SKY["asic"], "dieArea": [0, 0, 55, 55]}})
    assert why is not None and why.message == (
        "The design is too full for the chip area: not all gates could be placed. They took 88 % "
        "of the room (1,180 of 1,340 µm²) before the repair of slow signals, which can add more. "
        "Give it more area, or make the design smaller.")
    assert "100 x 100 µm is enough" in (why.hint or "")
    assert lab.point("size")["message"].startswith(
        "The gates need about 1,180 µm², and a chip of 55 x 55 µm has room for 1,340 µm²")


def test_without_the_numbers_the_size_comes_from_the_synthesis(tmp_path: Path) -> None:
    run = stopped(tmp_path / "run", "32-openroad-repairdesignpostgpl", PINS, PORTS, made=320.3)
    why = librelane.no_place(run, {"asic": {**SKY["asic"], "dieArea": None}})
    assert why is not None and why.message == WHY and why.hint == (
        f"LibreLane chose the size of this chip itself, 36 x 47 µm. Set a larger one: {HERE} 100 x "
        "100 µm is enough for the gates of this design.")


def test_a_chip_with_room_is_not_called_too_full(tmp_path: Path) -> None:
    before = {**FIFO, "design__instance__area__stdcell": 2772.2}
    run = stopped(tmp_path / "run", "34-openroad-detailedplacement", before)
    why = librelane.no_place(run, SKY)
    assert why is not None and "too full" not in why.message
    assert "of the gates. They take about 42 % of the room. Two usual reasons:" in why.message
    assert why.hint is not None and why.hint.startswith(
        "Lower the placement density first, under Key parameters in the ASIC flow panel. If that "
        f"is not enough: Give the chip more area: {HERE}")


def test_another_failure_and_a_run_without_files_say_nothing(tmp_path: Path) -> None:
    run = stopped(tmp_path / "run", "39-openroad-globalrouting", FIFO,
                  error="[GRT-0118] Routing congestion too high.")
    for one in (run, tmp_path / "none"):
        assert librelane.no_place(one, SKY) is None and chip_size.fill_of(one) is None


def tile(name: str) -> dict:
    return {**SKY, "target": {"profile": "tinytapeout-sky130-ttsky26d", "tiles": name}}


def test_a_tile_has_a_fixed_size(tmp_path: Path) -> None:
    """No width and height are named: a larger tile, or a smaller design."""
    before = used(12_800, "2.76 2.72 158.24 108.8", "0.0 0.0 161.0 111.52", 200, 293)
    run = stopped(tmp_path / "run", "37-openroad-resizertimingpostcts", before,
                  HOLD.format("+10.0%"))
    why = librelane.no_place(run, tile("1x1"))
    assert why is not None and why.action == "tools.tinytapeout"
    assert why.message.startswith("The design is too full for its 1x1 tile: not all gates could be "
                                  "placed. They took 79 % of the room, then")
    assert why.message.endswith("Choose a larger tile, or make the design smaller.")
    assert why.hint == ("A tile has a fixed size. Choose 1x2 as Tile size in Tiny Tapeout and "
                        "build again: these gates take about 42 % of the room there. Or make the "
                        "design smaller.")
    why = librelane.no_place(run, tile("8x2"))
    assert why is not None and why.message.endswith("of 16,200 µm²). Make the design smaller.")
    assert why.hint == ("A tile has a fixed size, and there is no larger one with room for these "
                        "gates. Make the design smaller.")
    unknown = stopped(tmp_path / "unknown", "32-openroad-repairdesignpostgpl", before, PORTS)
    why = librelane.no_place(unknown, tile("1x1"))
    assert why is not None and "the tile is too small for its gates" in why.message
    assert why.hint == ("A tile has a fixed size. Choose a larger Tile size in Tiny Tapeout and "
                        "build again, or make the design smaller.")


WAFER = {"asic": {"flow": "librelane", "pdk": "gf180mcuD"},
         "target": {"profile": "wafer-space-gf180-run3", "slot": "0p5x0p5"}}


def test_a_slot_of_wafer_space_has_a_fixed_size(tmp_path: Path) -> None:
    before = SLOT | {f"{AREA}stdcell": 508_043 + 1_350_000}
    run = stopped(tmp_path / "run", "36-openroad-resizertimingpostcts", before,
                  HOLD.format("+10.0%"), **SLOT_RING)
    why = librelane.no_place(run, WAFER)
    assert why is not None and why.action == "tools.waferspace"
    assert why.message.startswith("The design is too full for its 0p5x0p5 slot: ")
    assert ("They took 79 % of the room, then the timing repair added 143,000 µm², so they need "
            "about 87 % of it (1,490,000 of 1,710,000 µm²).") in why.message
    assert why.hint is not None and why.hint.startswith("A slot has a fixed size. Choose ")
    assert "as Slot in wafer.space and build again: these gates take about " in why.hint


def test_the_corners_of_a_pad_ring_do_not_make_a_slot_full(tmp_path: Path) -> None:
    """They and the hard blocks beside the room are a third of it."""
    before = SLOT | {f"{AREA}stdcell": 508_043 + 900_000}
    run = stopped(tmp_path / "run", "33-openroad-detailedplacement", before, **SLOT_RING)
    why = librelane.no_place(run, WAFER)
    assert why is not None and "They take about 53 % of the room." in why.message


def test_a_chip_with_pads_and_a_block_are_sent_to_their_own_size(tmp_path: Path) -> None:
    before = PADS | {f"{AREA}stdcell": 163_200 + 620_000}
    run = stopped(tmp_path / "pads", "37-openroad-resizertimingpostcts", before,
                  HOLD.format("+10.0%"), corners=163_200)
    chip = {**SKY, "chip": {"dieArea": [0, 0, 1400, 1400]}}
    why = librelane.no_place(run, chip)
    assert why is not None and "about 83 % of it (681,000 of 815,000 µm²)" in why.message
    assert why.action == "tools.chip" and why.hint == (
        "Give the chip more area: its size is in Chip & pads. Try 1670 x 1670 µm: these gates take "
        "about 49 % of the room there.")
    # The pads keep their places: no side is smaller than now.
    wide = {**before, "design__die__bbox": "0.0 0.0 1900.0 1076.0",
            "design__core__bbox": "247.02 247.52 1652.76 829.37"}
    run = stopped(tmp_path / "wide", "37-openroad-resizertimingpostcts", wide,
                  HOLD.format("+10.0%"), corners=163_200)
    why = librelane.no_place(run, chip)
    assert why is not None and why.hint is not None and "Try 1900 x 1670 µm" in why.hint
    why = librelane.no_place(stopped(tmp_path / "block", "37-openroad-resizertimingpostcts", FIFO,
                           HOLD.format("+19.2%")), {**SKY, "block": "store"})
    assert why is not None and why.hint == (
        "Give the block more area. Its size is dieArea of this block in the project file. Try 140 "
        "x 140 µm: these gates take about 42 % of the room there.")
    assert why.action is None   # no window has this field


def blocked(run: Path) -> Path:
    return stopped(run, "37-openroad-resizertimingpostcts", BLOCK, HOLD.format("+10.0%"),
                   **BLOCK_ROWS)


def test_a_hard_block_keeps_its_place_and_its_room(tmp_path: Path) -> None:
    """The room of the gates is what the hard block and the strips beside it leave, the table counts
    its area, and no side becomes shorter."""
    why = librelane.no_place(blocked(tmp_path / "run"), SKY)
    assert why is not None and (
        "They took 78 % of the room, then the timing repair added 1,170 µm², so they need about "
        "102 % of it (4,970 of 4,860 µm²).") in why.message
    assert why.hint is not None and "Try 300 x 170 µm" in why.hint


@pytest.mark.parametrize("own", ["CORE_AREA", "FP_DEF_TEMPLATE"])
def test_a_frame_of_the_settings_is_named(tmp_path: Path, own: str) -> None:
    run = stopped(tmp_path / "run", "37-openroad-resizertimingpostcts", FIFO, HOLD.format("+19.2%"))
    why = librelane.no_place(run, {"asic": {**SKY["asic"], "overrides": {own: "dir::frame.def"}}})
    assert why is not None and why.hint == (
        f"The setting {own} of this build fixes the room, so another width and height change "
        "nothing. Correct it, or make the design smaller.")


@pytest.mark.parametrize(("own", "fixed"), [("CORE_AREA", False), ("FP_DEF_TEMPLATE", True)])
def test_pins_that_do_not_fit_need_a_longer_edge(tmp_path: Path, own: str, fixed: bool) -> None:
    """The pins stand on the edges of the chip. A frame for the gates changes nothing for them."""
    run = stopped(tmp_path / "run", "20-openroad-ioplacement", FIFO)
    asic = {**SKY["asic"], "overrides": {own: "dir::frame.def"}}
    todo = librelane._more_room({"asic": asic}, run, pins=True)  # noqa: SLF001
    assert todo["action"] == "settings.asic" and todo["hint"] is not None
    assert ("fixes the room" in todo["hint"]) == fixed
    assert fixed or todo["hint"] == f"Give the chip more area: {HERE}"  # no size for the gates


async def test_a_build_whose_pins_do_not_fit_says_so(tmp_path: Path, monkeypatch) -> None:
    runtime = NoPlaceRuntime("20-openroad-ioplacement", FIFO, error=(
        "[ERROR PPL-0024] Number of IO pins (300) exceeds maximum number of available positions "
        "(180). Increase the die perimeter."))
    job, _, _ = await failed_build(tmp_path, monkeypatch, runtime, dieArea=[0, 0, 50, 50])
    assert job.error.startswith("The pins do not fit: the design has 300")
    assert job.errorDetails.hint == f"Give the chip more area: {HERE}"


def test_a_variable_of_a_chip_with_pads_is_not_in_chip_and_pads(tmp_path: Path) -> None:
    chip = {**SKY, "chip": {"dieArea": [0, 0, 1400, 1400]}}
    for own, action in ({}, "tools.chip"), ({"CORE_AREA": [6, 11, 94, 87]}, "settings.asic"):
        asic = {**SKY["asic"], "overrides": own}
        todo = librelane._more_room({**chip, "asic": asic}, tmp_path)  # noqa: SLF001
        assert todo["action"] == action


def test_a_size_is_named_only_when_it_has_more_room(tmp_path: Path) -> None:
    """The gates of the synthesis would fit on 120 x 120 µm, which has less room than 300 x 60."""
    wide = used(5_000, "5.52 10.88 294.4 48.96", "0.0 0.0 300.0 60.0", 100, 105)
    run = stopped(tmp_path / "run", "37-openroad-resizertimingpostcts", wide,
                  HOLD.format("+0.0%"))
    asic = {**SKY["asic"], "dieArea": [0, 0, 300, 60]}
    assert chip_size.larger({"asic": asic}, run) == f"Give the chip more area: {HERE}"
    asic["dieArea"] = [0, 0, 150, 60]
    assert chip_size.larger({"asic": asic}, run).endswith(
        "120 x 120 µm is enough for the gates of this design.")
    # The same for another reason to want more area, on a size that LibreLane chose.
    (run / "error.log").write_text("[ERROR PDN-0185] Insufficient width (3.0) to add straps")
    asic["dieArea"] = None
    assert chip_size.fill_of(run) is None
    assert chip_size.larger({"asic": asic}, run) == f"Give the chip more area: {HERE}"


def test_the_size_for_a_button_is_the_one_of_the_advice(tmp_path: Path) -> None:
    run = stopped(tmp_path / "run", "37-openroad-resizertimingpostcts", FIFO, HOLD.format("+19.2%"))
    assert "Try 140 x 140 µm" in chip_size.larger(SKY, run)
    assert chip_size.offered(SKY, run) == [140, 140]
    assert chip_size.offered({"asic": {**SKY["asic"], "dieArea": None}}, run) == [140, 140]
    # The settings have it by now, or more.
    for side in (140, 150):
        now = {"asic": {**SKY["asic"], "dieArea": [0, 0, side, side]}}
        assert chip_size.offered(now, run) is None
    # The width and height of the settings are not the size of these.
    for other in ({"chip": {}}, {"block": "store"}, {"target": {"profile": "x"}},
                  {"asic": {**SKY["asic"], "overrides": {"CORE_AREA": [6, 11, 94, 87]}}}):
        assert chip_size.offered({**SKY, **other}, run) is None
    assert chip_size.offered(SKY, blocked(tmp_path / "block")) == [300, 170]
    assert chip_size.offered(SKY, tmp_path / "none") is None


def failed_in(lab: Lab, **settings) -> Path:  # noqa: F811
    """The folder for the steps of a saved build that found no place for its gates."""
    lab.descriptor["asic"] |= settings
    lab.save()
    name = lab.run("asic_flow", "failed", error="too full")
    steps = lab.root / ".wafersmith" / "runs" / name / "design" / "runs" / name
    steps.mkdir(parents=True)
    (steps / "resolved.json").write_text(json.dumps(
        {"DESIGN_NAME": "core", "PDK": "sky130A", "STD_CELL_LIBRARY": "sky130_fd_sc_hd"}))
    return steps


def test_the_next_build_with_this_size_is_asked(lab: Lab) -> None:  # noqa: F811
    """With the numbers of the failed build, and a button that takes the size of its advice."""
    stopped(failed_in(lab, dieArea=[0, 0, 100, 100]), "37-openroad-resizertimingpostcts", FIFO,
            HOLD.format("+19.2%"))
    point = lab.point("size")
    assert point["message"].startswith(
        "The gates need about 6,200 µm², and a chip of 100 x 100 µm has room for 6,550 µm² inside "
        "its edge. ") and point["useSize"] == [140, 140]
    # The edge of the settings counts when it is not the one of that build.
    lab.descriptor["asic"]["overrides"] = {f"{side}_MARGIN_MULT": 0 for side in chip_size.SIDES}
    lab.save()
    assert lab.asked() == []
    del lab.descriptor["asic"]["overrides"]
    lab.descriptor["asic"]["dieArea"] = [0, 0, 140, 140]
    lab.save()
    assert lab.asked() == []


def test_a_timing_check_does_not_hide_what_the_failed_build_knew(lab: Lab) -> None:  # noqa: F811
    """The synthesis has fewer gates than the build, so after a new check the chip seemed to fit."""
    steps = failed_in(lab, dieArea=[0, 0, 100, 100])
    stopped(steps, "37-openroad-resizertimingpostcts", FIFO, HOLD.format("+19.2%"))
    runs = lab.root / ".wafersmith" / "runs"
    made = runs / "asic-2" / "design" / "runs" / "asic-2"
    (made / "06-yosys-synthesis").mkdir(parents=True)
    (made / "resolved.json").write_text((steps / "resolved.json").read_text())

    def check(gates: float) -> None:
        job = json.loads((runs / "asic-1" / "job.json").read_text(encoding="utf-8"))
        (runs / "asic-2" / "job.json").write_text(json.dumps(job | {
            "id": "asic-2", "status": "succeeded", "stage": "partial", "error": None,
            "createdAt": "2099-01-01T00:00:00Z",
            "runOptions": {"toStep": "OpenROAD.STAPrePNR"}}))
        (made / "06-yosys-synthesis" / "state_out.json").write_text(
            json.dumps({"metrics": {"design__instance__area": gates}}))

    check(plain := chip_size.gates_of(steps))
    assert lab.point("size")["useSize"] == [140, 140]
    check(0.8 * plain)   # another design by now, or other settings
    assert lab.asked() == []


def test_the_next_build_beside_a_hard_block_is_asked(lab: Lab) -> None:  # noqa: F811
    """Without the hard block the chip has room enough for these gates."""
    blocked(failed_in(lab, dieArea=[0, 0, 300, 70]))
    point = lab.point("size")
    assert ("The gates need about 4,970 µm², and a chip of 300 x 70 µm has room for 4,860 µm² "
            "inside its edge beside its hard blocks.") in point["message"]
    assert point["useSize"] == [300, 170]
    lab.descriptor["asic"]["dieArea"] = [0, 0, 300, 170]
    lab.save()
    assert lab.asked() == []
