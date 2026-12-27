"""Whether the gates fit on the chip has one answer: on the card of the timing check, in Problems
and in the question before a build. All three look at the same runs."""

from __future__ import annotations

import json

import pytest
from nanomuckd import chip_size
from nanomuckd.pipeline import build_pipeline
from nanomuckd.start_checks import start_question
from test_room_for_gates import FIFO, HOLD, stopped
from test_timing_check import (  # noqa: F401
    ACCEPTED,
    AFTER,
    ASIC,
    BEFORE,
    RTL,
    Lab,
    lab,
    ready,
    sized,
)

FITS = {"nom_tt_025C_1v80": 4.0, "nom_ss_100C_1v60": 0.2}
MADE = {"DESIGN_NAME": "cpu", "PDK": "sky130A", "STD_CELL_LIBRARY": "sky130_fd_sc_hd"}


def answers(ready: Lab, source: str | None = None) -> tuple:  # noqa: F811
    """What the card, Problems and the question say: the size to try, or None. ``source``: only the
    rows of Problems that come from there."""
    said, (width, height) = ready.overview(), chip_size.size(ready.project.descriptor)
    card = (said["timingCheck"] or {}).get("size")
    assert not card or f"a chip of {width:g} x {height:g} µm has" in card["text"]
    rows = [one for one in said["problems"]
            if one.get("useSize") and source in (None, one["source"])]
    assert len(rows) <= 1, rows
    asked = [one for one in start_question(ready.project, ready.service, "asic_flow")
             if one["id"] == "size"]
    return (bool(card and card["small"]), rows[0]["useSize"] if rows else None,
            asked[0]["useSize"] if asked else None)


def built(ready: Lab, gates: float, size: float, status: str = "succeeded", **more) -> str:  # noqa: F811
    """A whole build of this design with so many µm² of gates and this size."""
    ready.set(asic=ASIC | {"dieArea": [0, 0, size, size]})
    name = ready.build(status=status, **more)
    steps = ready.steps(name)
    config = ready.root / f".wafersmith/runs/{name}/design/config.json"
    config.write_text(json.dumps(json.loads(config.read_text()) | {"DIE_AREA": [0, 0, size, size]}))
    ready.file(f"{steps}/resolved.json", json.dumps(MADE | {"DIE_AREA": [0, 0, size, size]}))
    ready.file(f"{steps}/06-yosys-synthesis/state_out.json",
               json.dumps({"metrics": {"design__instance__area": gates}}))
    return name


def asked_for(ready: Lab, name: str, **more) -> None:  # noqa: F811
    path = ready.root / f".wafersmith/runs/{name}/job.json"
    path.write_text(json.dumps(json.loads(path.read_text(encoding="utf-8")) | more),
                    encoding="utf-8")


def folder(name: str) -> str:
    """The steps of a run. ``Lab.steps`` writes its inputs anew as well, without the size."""
    return f".wafersmith/runs/{name}/design/runs/{name}"


def resize(ready: Lab, size: float, **asic) -> None:  # noqa: F811
    ready.set(asic=ASIC | {"dieArea": [0, 0, size, size]} | asic)


def test_a_size_that_a_build_was_accepted_with_is_not_called_too_small(ready: Lab) -> None:  # noqa: F811
    built(ready, 5_500, 100)        # 0.79 of the room
    assert answers(ready) == (False, None, None)
    sized(ready, 5_500, 100)        # after a new check the card said "this may not fit"
    assert answers(ready) == (False, None, None)
    resize(ready, 90)               # this one was not built
    assert answers(ready) == (True, [130, 130], [130, 130])
    built(ready, 5_500, 500)        # a build with another size says nothing about 100 x 100
    resize(ready, 100)
    assert answers(ready) == (False, None, None)
    sized(ready, 6_100, 100)        # more gates than it was built with
    assert answers(ready) == (True, [140, 140], [140, 140])


def test_a_run_that_was_routed_with_this_size_has_room(ready: Lab) -> None:  # noqa: F811
    name = sized(ready, 5_500, 100)
    assert answers(ready) == (True, [130, 130], [130, 130])
    asked_for(ready, name, runOptions={"toStep": "OpenROAD.STAPostPNR"})
    step = f"{ready.steps(name)}/55-openroad-stapostpnr"
    ready.timed(step, FITS)         # without the number of the wires nothing is proven
    assert answers(ready) == (True, [130, 130], [130, 130])
    ready.file(f"{step}/state_out.json", json.dumps({"metrics": {
        "route__drc_errors": 0, "timing__setup__ws__corner:nom_tt_025C_1v80": 4.0}}))
    assert answers(ready) == (False, None, None)
    # Wires that lie on each other are no proof that there was room.
    ready.file(f"{step}/state_out.json", json.dumps({"metrics": {
        "route__drc_errors": 12, "timing__setup__ws__corner:nom_tt_025C_1v80": 4.0}}))
    assert answers(ready) == (True, [130, 130], [130, 130])
    # A build that was not accepted for another reason was routed as well.
    name = built(ready, 5_500, 100, buildEvidence=ACCEPTED | {"accepted": False})
    routed(ready, name, {"route__drc_errors": 0})
    assert answers(ready) == (False, None, None)


def routed(ready: Lab, name: str, metrics: dict) -> str:  # noqa: F811
    """The end of the routing, with a folder and a number as a recorded build has them."""
    state = f"{folder(name)}/46-openroad-detailedrouting/state_out.json"
    ready.file(state, json.dumps({"metrics": metrics}))
    return state


def test_a_run_that_ended_with_the_routing_has_room(ready: Lab) -> None:  # noqa: F811
    """"Stop after" offers this end, and "this may not fit" stood there all the same."""
    name = sized(ready, 5_500, 100)
    asked_for(ready, name, runOptions={"toStep": "OpenROAD.DetailedRouting"})
    state = routed(ready, name, {"route__drc_errors": 0})
    assert answers(ready) == (False, None, None)
    for metrics in ({"route__drc_errors": 3}, {}):
        routed(ready, name, metrics)
        assert answers(ready) == (True, [130, 130], [130, 130])
    ready.file(state, "{")          # a file that cannot be read proves nothing
    assert answers(ready) == (True, [130, 130], [130, 130])


@pytest.mark.parametrize("more", [
    {"status": "cancelled"}, {"experiment": {"study": "a", "label": "b"}},
    {"runOptions": {"block": "store"}}], ids=["cancelled", "experiment", "block"])
def test_a_run_that_says_nothing_about_this_chip_hides_nothing(ready: Lab, more) -> None:  # noqa: F811
    """The top bar said "The gates may not fit on this chip. See Problems." Nothing was there."""
    sized(ready, 110_490, 100)
    built(ready, 200, 100, **{"buildEvidence": ACCEPTED} | more)
    assert answers(ready) == (True, [500, 500], [500, 500])


def test_a_build_with_another_size_hides_nothing(ready: Lab) -> None:  # noqa: F811
    built(ready, 110_490, 500)
    resize(ready, 100)              # nobody has checked the timing yet
    assert answers(ready) == (False, [500, 500], [500, 500])
    sized(ready, 110_490, 500)
    built(ready, 110_490, 500)
    assert answers(ready) == (False, None, None)
    resize(ready, 100)
    assert answers(ready) == (True, [500, 500], [500, 500])


def failed(ready: Lab, size: float = 100) -> str:  # noqa: F811
    """A build that found no place for its gates, with what its last step added."""
    said = "The design is too full."
    name = built(ready, 4277.85, size, "failed", buildEvidence=None, error=said,
                 errorDetails={"message": said, "action": "settings.asic"})
    steps = ready.root / ready.steps(name)
    for old in sorted(steps.rglob("*"), reverse=True):
        old.unlink() if old.is_file() else old.rmdir()
    stopped(steps, "37-openroad-resizertimingpostcts", FIFO, HOLD.format("+19.2%"))
    ready.file(f"{ready.steps(name)}/resolved.json",
               json.dumps(MADE | {"DIE_AREA": [0, 0, size, size]}))
    return name


def test_what_a_failed_build_knew_counts_everywhere(ready: Lab) -> None:  # noqa: F811
    """The synthesis has fewer gates than the build added to them."""
    failed(ready)
    said = answers(ready)           # its own row in Problems says it
    assert said == (False, [140, 140], [140, 140])
    sized(ready, 4277.85, 100)
    said = answers(ready)
    assert said == (True, [140, 140], [140, 140])
    resize(ready, 105)              # another size, and still too small
    assert answers(ready) == (True, [140, 140], [140, 140])
    resize(ready, 140)
    assert answers(ready) == (False, None, None)


@pytest.mark.parametrize(("pins", "size"), [(40, 140), (300, 150), (600, 300)])
def test_a_failed_build_with_many_pins_says_one_size(ready: Lab, pins: int, size: int) -> None:  # noqa: F811
    """The pins stand on the edges. The card and the question counted them and the row of the build
    did not, so Problems had two rows with two sizes for one build."""
    name = failed(ready)
    ready.file(f"{ready.steps(name)}/05-yosys-jsonheader/state_out.json", '{"metrics": {}}')
    ready.file(f"{folder(name)}/05-yosys-jsonheader/cpu.h.json", json.dumps({"modules": {
        "cpu": {"attributes": {"top": "1"}, "ports": {"d": {"bits": list(range(pins))}}}}}))
    resize(ready, 100)
    config = f".wafersmith/runs/{name}/design/config.json"
    ready.file(config, json.dumps(json.loads((ready.root / config).read_text(encoding="utf-8"))
                                  | {"DIE_AREA": [0, 0, 100, 100]}))
    assert answers(ready) == (False, [size, size], [size, size])
    assert answers(ready, "design")[1] is None     # it is the row of the build
    assert f"Try {size} x {size} µm: these gates take about" in chip_size.larger(
        ready.project.descriptor, ready.root / folder(name))
    resize(ready, size)
    assert answers(ready) == (False, None, None)


@pytest.mark.parametrize("larger", ["files", "settings"])
def test_a_failed_build_with_fewer_gates_hides_nothing(ready: Lab, larger: str) -> None:  # noqa: F811
    """Problems had only the size for the old gates. After the press it had none at all, and the
    card and the question still asked for 500 x 500."""
    failed(ready)
    asic = {}
    if larger == "files":
        ready.file("rtl/cpu.v", RTL.replace("q <= d", "q <= !d"))
    else:
        asic = {"tuning": {"SYNTH_STRATEGY": "DELAY 4"}}
    sized(ready, 110_490, 100, **asic)
    for size in (100, 140):
        resize(ready, size, **asic)
        assert answers(ready, "design") == (True, [500, 500], [500, 500])
    assert answers(ready) == (True, [500, 500], [500, 500])   # the row of the build has no size now


def test_a_size_that_a_setting_fixes_is_said_once(ready: Lab) -> None:  # noqa: F811
    """The row of the failed build says it already. A setting that is newer than it is not there."""
    frame = [6, 11, 94, 87]
    name = failed(ready)
    fixed = {"overrides": {"CORE_AREA": frame}}

    def rows() -> list[str]:
        return [one["hint"] for one in ready.overview()["problems"]
                if one["source"] == "design" and one.get("action") == "settings.asic"]

    resize(ready, 100, **fixed)
    assert len(rows()) == 1 and rows()[0].startswith("The setting CORE_AREA fixes the room")
    ready.file(f"{ready.steps(name)}/resolved.json",
               json.dumps(MADE | {"DIE_AREA": [0, 0, 100, 100], "CORE_AREA": frame}))
    assert rows() == []


def test_an_empty_chip_is_said_on_the_card_and_in_the_question_only(ready: Lab) -> None:  # noqa: F811
    sized(ready, 4_278, 1000)
    assert ready.overview()["timingCheck"]["size"]["small"] is False
    assert answers(ready) == (False, None, [120, 120])
    built(ready, 4_278, 1000)       # it was built like this, so nobody asks again
    assert answers(ready) == (False, None, None)


def test_the_gates_of_other_files_and_settings_are_not_these(ready: Lab) -> None:  # noqa: F811
    sized(ready, 110_490, 100)
    ready.file("rtl/cpu.v", RTL.replace("q <= d", "q <= !d"))
    assert answers(ready) == (False, None, None)
    sized(ready, 200, 100)          # what the design needs now
    assert answers(ready) == (False, None, None)
    # Another way to make the gates needs more of them. Then the person goes back to the first one.
    sized(ready, 110_490, 100, tuning={"SYNTH_STRATEGY": "DELAY 4"})
    assert answers(ready) == (True, [500, 500], [500, 500])
    resize(ready, 100)
    assert answers(ready) == (False, None, None)


@pytest.mark.parametrize("name, text", [
    ("rtl/params.v", '`include "params.v"\n' + RTL),
    ("rtl/rom.hex", RTL.replace("  always", '  reg [7:0] rom [0:3];\n  initial $readmemh("rtl/'
                                'rom.hex", rom);\n  always'))], ids=["included", "data"])
def test_the_gates_come_from_every_file_that_the_sources_read(ready: Lab, name, text) -> None:  # noqa: F811
    """Problems kept the size for the gates of the older file, and the card said "Out of date"."""
    ready.file("rtl/cpu.v", text)
    ready.file(name, "// 64\n")
    sized(ready, 110_490, 100)
    assert name in ready.service.input_fingerprint(ready.project)
    assert answers(ready) == (True, [500, 500], [500, 500])
    ready.file(name, "// 2\n")
    assert ready.overview()["timingCheck"]["state"] == "stale"
    assert answers(ready) == (False, None, None)


def test_no_gates_come_from_the_timing_file_or_from_the_tools(ready: Lab, monkeypatch,  # noqa: F811
                                                              tmp_path) -> None:
    sized(ready, 110_490, 100)
    ready.file("constraints/cpu.sdc", "create_clock -name clk -period 12 [get_ports {clk}]\n")
    assert ready.overview()["timingCheck"]["state"] == "stale"   # its times are other ones
    assert answers(ready) == (False, [500, 500], [500, 500])
    (tmp_path / "settings").mkdir()
    (tmp_path / "settings/runtime-generation.json").write_text("{}", encoding="utf-8")
    monkeypatch.setenv("NANOMUCK_SETTINGS_DIR", str(tmp_path / "settings"))
    ready.file("nanomuck-suite.json", "{}")   # which tools the project asks for
    assert {"runtimeGeneration", "nanomuck-suite.json"} <= set(
        ready.service.input_fingerprint(ready.project))
    assert answers(ready) == (False, [500, 500], [500, 500])


@pytest.mark.parametrize(("until", "steps"), [
    ("OpenROAD.Floorplan", ("13-openroad-floorplan",)),
    ("OpenROAD.CTS", ("13-openroad-floorplan", "30-openroad-stamidpnr", "34-openroad-cts")),
    ("OpenROAD.DetailedRouting", ("13-openroad-floorplan", "30-openroad-stamidpnr",
                                  "46-openroad-detailedrouting"))])
def test_a_run_into_the_layout_is_out_of_date_with_another_size(  # noqa: F811
        ready: Lab, until: str, steps: tuple[str, ...]) -> None:  # noqa: F811
    """The page of the paths showed times from the middle of the layout as those of now. The size
    counts for them, for the places of the gates and for the wires."""
    name = sized(ready, 5_500, 200)
    asked_for(ready, name, runOptions={"toStep": until})
    for step in steps:
        ready.timed(f"{folder(name)}/{step}", {"nom_ss_100C_1v60": -0.7})

    def states() -> tuple:
        card, paths = ready.overview()["timingCheck"], ready.timing()["check"]
        page = build_pipeline(ready.project, ready.service, run_id=name)
        [floor] = [one for one in page["stages"] if one["id"] == "floorplan"]
        assert card["job"] == paths["build"]["id"] == page["jobs"]["build"] == name
        assert paths["build"]["phase"] == ("mid" if "30-openroad-stamidpnr" in steps else "pre")
        assert {one["current"] for one in paths["reports"]} == {paths["build"]["current"]}
        return (card.get("staleReason"), paths["build"]["changed"], page["stale"],
                floor.get("stale"))

    assert states() == (None, None, None, None)
    resize(ready, 500)
    changed = "settings changed since"
    assert states() == (changed, "settings", changed, changed)


def test_the_paths_and_the_card_agree_whether_a_check_is_out_of_date(ready: Lab) -> None:  # noqa: F811
    """After the button "Use 500×500 µm" the card was right and the page of the paths below it asked
    for a new check."""
    name = sized(ready, 110_490, 100)

    def states() -> tuple:
        card, page = ready.overview()["timingCheck"], ready.timing()["check"]["build"]
        assert page["id"] == card["job"] == name
        return card["state"], card.get("staleReason"), page["current"], page["changed"]

    good = ("passed", None, True, None)
    assert states() == good
    resize(ready, 500)
    assert states() == good
    assert all(one["current"] for one in ready.timing()["check"]["reports"])
    resize(ready, 500, tuning={"SYNTH_STRATEGY": "AREA 0"})
    assert states() == ("stale", "settings changed since", False, "settings")
    # The times behind the layout depend on the size.
    asked_for(ready, name, runOptions={"toStep": "OpenROAD.STAPostPNR"})
    resize(ready, 100)
    ready.timed(f"{folder(name)}/55-openroad-stapostpnr", FITS)
    assert states() == good
    resize(ready, 500)
    assert states() == ("stale", "settings changed since", False, "settings")


def test_the_page_of_a_check_and_problems_agree_with_its_card(ready: Lab) -> None:  # noqa: F811
    """With another size only, the card counted the check, its page said "Out of date" and Problems
    had its open point as one of an earlier build."""
    name = sized(ready, 110_490, 100)
    asked_for(ready, name, buildEvidence={"accepted": False, "checks": [
        {"id": "constraints", "label": "Timing constraints", "status": "review",
         "required": True, "detail": "Two ports have no time."}]})

    def states() -> tuple:
        said = ready.overview()
        page = build_pipeline(ready.project, ready.service, run_id=name)
        [row] = [one for one in said["problems"] if one["id"] == f"build-{name}-constraints"]
        assert row["message"].startswith("Earlier build ") is (row["scope"] == "historical")
        return (said["timingCheck"]["state"] == "stale", page["stale"], row["scope"])

    good = (False, None, "current")
    assert states() == good
    resize(ready, 500)
    assert states() == good
    resize(ready, 500, tuning={"SYNTH_STRATEGY": "AREA 0"})
    assert states() == (True, "settings changed since", "historical")
    resize(ready, 500)
    ready.file("rtl/cpu.v", RTL.replace("q <= d", "q <= !d"))
    assert states() == (True, "design files changed since", "historical")


def test_a_failed_check_is_out_of_date_with_another_size(ready: Lab) -> None:  # noqa: F811
    """With the new size it can come further: the card called it old, the paths did not."""
    name = sized(ready, 5_500, 100)
    asked_for(ready, name, status="failed", error="The gates do not fit.")
    assert ready.overview()["timingCheck"]["state"] == "failed"
    assert ready.timing()["check"]["build"]["current"]
    resize(ready, 200)
    assert ready.overview()["timingCheck"]["state"] == "stale"
    assert ready.timing()["check"]["build"]["changed"] == "settings"


def test_a_build_with_another_size_is_out_of_date(ready: Lab) -> None:  # noqa: F811
    built(ready, 5_500, 100)
    assert ready.timing()["build"]["current"]
    resize(ready, 500)
    assert not ready.timing()["build"]["current"] and AFTER != BEFORE
