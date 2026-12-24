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


def test_the_sentence_of_the_tool_is_said_in_plain_words() -> None:
    for line in ("[ERROR] -core_area '-0.8800000000000008' is not a positive float.",
                 "ERROR: -core_area '-0.8800000000000008' is not a positive float."):
        reason, _ = flow_reason([line, "Error: floorplan.tcl, 60 STA-0452"], [])
        assert reason.message == "The chip is too small: its edge leaves no room for gates."
        assert reason.hint == MORE_ROOM
