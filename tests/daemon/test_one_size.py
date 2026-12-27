"""Problems names one size for the chip: in its buttons and in its words."""

from __future__ import annotations

import re

import pytest
from nanomuckd import chip_size
from test_size_answers import failed, folder, resize, sized
from test_timing_check import RTL, Lab, lab, ready  # noqa: F401 - the fixtures

SEE = "Give the chip more area. {0} x {0} µm is enough for the gates of this design."


def told(ready: Lab) -> tuple[list[list[int]], set[str], list[str]]:  # noqa: F811
    """The sizes on the buttons, the sizes that the next steps name, and those of a build."""
    rows = [one for one in ready.overview()["problems"] if one.get("action") == "settings.asic"]
    words = {size for one in rows for size in re.findall(r"\d+ x \d+ µm", one.get("hint", ""))}
    return ([one["useSize"] for one in rows if one.get("useSize")], words,
            [one.get("hint", "") for one in rows if one["source"] == "build"])


def recorded(ready: Lab, **more) -> str:  # noqa: F811
    """A failed build with the words that the program itself records for it."""
    from test_size_answers import asked_for

    name = failed(ready)
    hint = chip_size.larger(ready.project.descriptor, ready.root / folder(name))
    assert "Try 140 x 140 µm" in hint
    asked_for(ready, name, errorDetails={
        "message": "The design is too full.", "action": "settings.asic", "hint": hint}, **more)
    return hint


def test_a_failed_build_of_a_smaller_design_leaves_the_size_to_the_design(ready: Lab) -> None:  # noqa: F811
    """The build said "Try 140 x 140 µm", also on a chip that had this size, beside a line of the
    design with 500 x 500 µm."""
    hint = recorded(ready)
    assert told(ready) == ([[140, 140]], {"140 x 140 µm"}, [hint])  # its own row is the only one
    ready.file("rtl/cpu.v", RTL.replace("q <= d", "q <= !d"))
    sized(ready, 110_490, 100)
    for size in (100, 105, 140):
        resize(ready, size)
        assert told(ready) == ([[500, 500]], {"500 x 500 µm"}, [SEE.format(500)])
    resize(ready, 500)              # nothing offers a size any more: the build says what it knew
    assert told(ready)[0] == []


@pytest.mark.parametrize("more,said", [
    ({"experiment": {"study": "a", "label": "b"}}, SEE.format(500)),
    ({"runOptions": {"block": "store"}}, None)])
def test_a_failed_run_of_an_experiment_or_a_block_names_no_other_size(
        ready: Lab, more: dict, said: str | None) -> None:  # noqa: F811
    hint = recorded(ready, **more)  # the room of a block is another matter
    sized(ready, 110_490, 100)
    sizes, _, builds = told(ready)
    assert sizes == [[500, 500]] and builds == [said or hint]


def test_a_chip_without_room_for_a_gate_names_one_size(ready: Lab) -> None:  # noqa: F811
    recorded(ready)
    resize(ready, 10)
    assert told(ready) == ([[100, 100]], {"100 x 100 µm"}, [
        "Give the chip more area. A small design fits on 100 x 100 µm."])
