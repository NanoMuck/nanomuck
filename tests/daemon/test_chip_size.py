"""A chip size without room for a gate is refused before the build, in words that name a size.

The numbers are those of recorded SKY130 builds of a small picture generator (1,129 µm² of gates):
10 x 10 µm stopped after 85 seconds with a sentence of the tool, 55 x 55 µm was too full, 90 x 90 µm
was accepted."""

from __future__ import annotations

from pathlib import Path

import pytest
from nanomuckd import chip_size
from nanomuckd.failures import MORE_ROOM, flow_reason
from nanomuckd.projects import ProjectService
from nanomuckd.start_checks import before_build, open_points

GATES = 1129.0


def project(folder: Path, width: float, height: float, template: str = "counter", **asic):  # noqa: ANN201
    projects = ProjectService()
    folder.mkdir(exist_ok=True)
    made = projects.create(str(folder), "Size", template)
    made.descriptor["asic"] = {**made.descriptor["asic"], "dieArea": [0, 0, width, height], **asic}
    return made, projects


@pytest.mark.parametrize(("size", "room"), [
    ((10, 10), None), ((22, 22), None), ((30, 100), 18.96 * 78.24), ((90, 90), 78.96 * 68.24)])
def test_the_room_is_what_the_edge_leaves(tmp_path: Path, size, room) -> None:
    made, _ = project(tmp_path, *size)
    inside = chip_size.inside(made.descriptor)
    assert inside is not None
    width, height = inside
    assert (chip_size.no_room(made.descriptor) is None) == bool(room)
    assert room is None or width * height == pytest.approx(room)


def test_a_size_without_room_is_refused_and_says_a_size_that_works(tmp_path: Path) -> None:
    made, projects = project(tmp_path, 10, 10)
    said = before_build(made, projects)
    assert said == (
        "The chip is too small: 10 x 10 µm. Its edge alone needs 12 x 22 µm, so there is no room "
        "for gates. Make it larger: Size of the chip, under Digital ASIC build in Project "
        "settings. A small design fits on 100 x 100 µm.")
    [point] = [one for one in open_points(made, projects) if one.get("useSize")]
    assert (point["severity"], point["useSize"]) == ("error", [100, 100])
    assert point["action"] == "settings.asic"
    for size in ((40, 40), (100, 100)):
        fine, projects = project(tmp_path / str(size[0]), *size)
        assert before_build(fine, projects) is None and open_points(fine, projects) == []


def test_it_speaks_only_of_a_size_that_the_build_takes(tmp_path: Path) -> None:
    made, projects = project(tmp_path, 10, 10)
    for other in ({"chip": {"pins": []}}, {"target": {"profile": "ttsky26d"}}):
        assert chip_size.no_room({**made.descriptor, **other}) is None
    asic = made.descriptor["asic"]
    assert chip_size.no_room({**made.descriptor, "asic": {**asic, "flow": "orfs"}}) is None
    # The numbers of this process are not known here: nothing is said about it.
    assert chip_size.no_room({**made.descriptor, "asic": {**asic, "pdk": "gf180mcuC"}}) is None
    del asic["dieArea"]
    assert chip_size.no_room(made.descriptor) is None and before_build(made, projects) is None


def test_the_edge_of_the_settings_counts(tmp_path: Path) -> None:
    none = {f"{side}_MARGIN_MULT": 0 for side in ("LEFT", "RIGHT", "TOP", "BOTTOM")}
    made, _ = project(tmp_path, 10, 10, overrides=none)
    assert chip_size.inside(made.descriptor) == (10, 10)
    assert chip_size.no_room(made.descriptor) is None
    made, _ = project(tmp_path / "own", 60, 60, overrides={"CORE_AREA": [10, 10, 50, 40]})
    assert chip_size.inside(made.descriptor) == (40, 30)


def test_gates_that_do_not_fit_are_told_with_a_size_that_fits(tmp_path: Path) -> None:
    small, _ = project(tmp_path, 55, 55)
    assert chip_size.too_full(small.descriptor, GATES) == (
        "The gates need about 1,130 µm², and a chip of 55 x 55 µm has room for 1,460 µm² inside "
        "its edge. The wires need room, too, so this may not fit.")
    assert chip_size.fitting(small.descriptor, GATES) == [100, 100]
    for size in (90, 100):   # the first of them was built and accepted
        fine, _ = project(tmp_path / str(size), size, size)
        assert chip_size.too_full(fine.descriptor, GATES) is None
    # A larger design: half of the room for the gates, and a round number.
    wide, _ = project(tmp_path / "wide", 200, 200)
    width, height = chip_size.fitting(wide.descriptor, 40_000)
    assert width == height == 310
    assert 0.45 < 40_000 / ((width - 11.04) * (height - 21.76)) <= 0.5


def test_a_size_that_a_setting_fixes_gets_no_number_to_try(tmp_path: Path) -> None:
    made, _ = project(tmp_path, 60, 60, overrides={"CORE_AREA": [10, 10, 50, 40]})
    said = chip_size.advice(made.descriptor, tmp_path, GATES)
    assert said is not None and "useSize" not in said
    assert said["hint"].startswith("The setting CORE_AREA fixes the room, so another width")
    made, _ = project(tmp_path / "file", 60, 60, overrides={"FP_DEF_TEMPLATE": "dir::frame.def"})
    assert chip_size.advice(made.descriptor, tmp_path, 9 * GATES) is None


def test_a_library_whose_edge_is_not_known_is_compared_with_the_whole_chip(tmp_path: Path) -> None:
    made, _ = project(tmp_path, 60, 60, pdk="gf180mcuD", scl="gf180mcu_fd_sc_mcu7t5v0")
    said = chip_size.advice(made.descriptor, tmp_path, 9_000)
    assert said is not None and said["useSize"] == [150, 150]
    assert said["message"].startswith(
        "The gates need about 9,000 µm², and a chip of 60 x 60 µm has 3,600 µm² with its edge.")
    assert "150 x 150 µm should be enough for the gates" in said["hint"]


def test_nothing_is_called_too_large_when_the_pins_are_not_known(tmp_path: Path) -> None:
    made, _ = project(tmp_path, 1000, 1000)
    assert chip_size.advice(made.descriptor, tmp_path, GATES) is None
    header = tmp_path / "05-yosys-jsonheader" / "top.h.json"
    header.parent.mkdir()
    header.write_text('{"modules": {"top": {"attributes": {"top": "1"}, '
                      '"ports": {"d": {"bits": [2, 3]}}}}}', encoding="utf-8")
    said = chip_size.advice(made.descriptor, tmp_path, GATES)
    assert said is not None and not said["small"] and said["useSize"] == [100, 100]
    beside = {**made.descriptor, "blocks": {"store": {}}}
    assert chip_size.advice(beside, tmp_path, GATES) is None


def test_the_room_that_a_hard_block_takes_is_not_offered_to_the_gates(tmp_path: Path) -> None:
    """590 x 590 µm was called enough: beside the block the gates would have taken 95 % of it."""
    made, _ = project(tmp_path, 450, 450)
    block = {"blocks": {"store": {"dieArea": [0, 0, 400, 400]}}}
    placed = {"macros": {"u_store": {"block": "store", "location": [20, 20]}}}
    descriptor = {**made.descriptor, **block, "asic": {**made.descriptor["asic"], **placed}}
    said = chip_size.advice(descriptor, tmp_path, 160_000)
    # 438.96 x 428.24 µm inside the edge, without the block and the 10 µm that stay free around it.
    assert said is not None and said["small"] and said["message"].startswith(
        "The gates need about 160,000 µm², and a chip of 450 x 450 µm has room for 11,600 µm² "
        "inside its edge beside its hard blocks. ")
    assert said["useSize"] == [730, 730] and said["hint"].endswith(
        "730 x 730 µm should be enough for the gates of this design.")
    # The block keeps its place: no side becomes shorter.
    long = {**descriptor, "asic": {**descriptor["asic"], "dieArea": [0, 0, 1000, 430]}}
    said = chip_size.advice(long, tmp_path, 200_000)
    assert said is not None and said["useSize"] == [1000, 790]
    # Without the block there is room enough, and a block that is not placed takes none.
    for one in (made.descriptor, {**made.descriptor, **block}):
        assert chip_size.advice(one, tmp_path, 100_000) is None
    # The size of a block that a setting brings is not known here, so no number is offered.
    own = {**made.descriptor["asic"], "overrides": {"MACROS": {"ram": {"instances": {}}}}}
    said = chip_size.advice({**made.descriptor, "asic": own}, tmp_path, 160_000)
    assert said is not None and said["small"] and "useSize" not in said and said["hint"] == (
        "Make it larger: Size of the chip, under Digital ASIC build in Project settings. Its hard "
        "blocks need room as well.")
    # And no chip that is nearly empty is told to become larger.
    large = {**own, "dieArea": [0, 0, 2000, 2000]}
    assert chip_size.advice({**made.descriptor, "asic": large}, tmp_path, 10_000) is None


def test_a_nearly_empty_chip_with_an_unknown_block_is_not_told_to_grow(tmp_path: Path) -> None:
    """The project has the block no more, and the settings still place it. "Most of it stays empty,
    and a large chip costs more. Make it larger", said the card."""
    header = tmp_path / "05-yosys-jsonheader" / "top.h.json"
    header.parent.mkdir()
    header.write_text('{"modules": {"top": {"attributes": {"top": "1"}, '
                      '"ports": {"d": {"bits": [2, 3]}}}}}', encoding="utf-8")
    placed = {"macros": {"u_store": {"block": "gone", "location": [10, 10]}}}
    made, _ = project(tmp_path / "large", 2000, 2000, **placed)
    assert chip_size.placed_blocks(made.descriptor) is None
    assert chip_size.advice(made.descriptor, tmp_path, 200) is None
    said = chip_size.advice(made.descriptor, tmp_path, 9_000_000)   # and gates that hardly fit are
    assert said is not None and said["small"] and "useSize" not in said
    del made.descriptor["asic"]["macros"]
    said = chip_size.advice(made.descriptor, tmp_path, 200)
    assert said is not None and not said["small"] and said["useSize"] == [100, 100]


@pytest.mark.parametrize(("own", "made", "same"), [
    ({}, {}, True),
    ({"LEFT_MARGIN_MULT": "12", "TOP_MARGIN_MULT": 4.0}, {}, True),   # written as text or as 4.0
    ({"CORE_AREA": "20 20 400 400"}, {"CORE_AREA": [20, 20, 400, 400]}, True),
    ({"CORE_AREA": [20, 20, 400, 400]}, {}, False),
    ({"LEFT_MARGIN_MULT": 20}, {}, False),
    ({}, {"DIE_AREA": [0, 0, 460, 450]}, False), ({}, {"DIE_AREA": None}, False)])
def test_a_build_had_the_size_that_the_project_asks_for(tmp_path: Path, own, made, same) -> None:
    asked = project(tmp_path, 450, 450)[0].descriptor
    asked = {**asked, "asic": {**asked["asic"], "overrides": own}}
    # What LibreLane writes when nobody sets these.
    usual = {"DIE_AREA": [0, 0, 450, 450], "CORE_AREA": None, "FP_DEF_TEMPLATE": None,
             "LEFT_MARGIN_MULT": 12, "RIGHT_MARGIN_MULT": 12, "BOTTOM_MARGIN_MULT": 4,
             "TOP_MARGIN_MULT": 4}
    assert chip_size.same_size(asked, usual | made) is same


def test_the_sentence_of_the_tool_is_said_in_plain_words() -> None:
    for line in ("[ERROR] -core_area '-0.8800000000000008' is not a positive float.",
                 "ERROR: -core_area '-0.8800000000000008' is not a positive float."):
        reason, _ = flow_reason([line, "Error: floorplan.tcl, 60 STA-0452"], [])
        assert reason.message == "The chip is too small: its edge leaves no room for gates."
        assert reason.hint == MORE_ROOM
