"""The fixed lines of the chip tools: known by their exact text, step and tool version only.

``fixtures/known_tool_messages.json`` holds one real line for each text of the list, copied from
the logs of recorded runs, with the lines around it where the entry needs them.
"""

import json
import re
from pathlib import Path

import pytest
from nanomuckd import run_findings
from nanomuckd.adapters.known_messages import KNOWN, find
from nanomuckd.models import BuildCheck, BuildEvidence, Job
from nanomuckd.run_findings import WARNING, review_run

RECORDED = json.loads(
    (Path(__file__).parent / "fixtures/known_tool_messages.json").read_text(encoding="utf-8")
)
NO_BLOCKS = {"design__instance__count__macros": 0, "design__instance__count__padcells": 0}
WIRED = {"design__lvs_error__count": 0, "design__disconnected_pin__count": 0,
         "timing__unannotated_net_filtered__count": 0, "route__drc_errors": 0}
CHECKED = NO_BLOCKS | WIRED | {"design__xor_difference__count": 0, "klayout__drc_error__count": 0}
NETLIST = "module counter(clk); sky130_fd_sc_hd__buf_1 _01_ (.A(clk)); endmodule"
TILE = """module tile (clk, ena, rst_n, ui_in, uio_in);
 input clk;
 input ena;
 input rst_n;
 input [7:0] ui_in;
 input [7:0] uio_in;
 sg13cmos5l_buf_1 input1 (.A(ui_in[3]), .X(net1));
 sg13cmos5l_dfrbpq_1 _2_ (.RESET_B(rst_n), .CLK(clk), .D(net1));
endmodule
"""
# The supplies of a chip have a pad on each side, and each pad is a "PORT" of one pin.
PINS = """DESIGN chip_top ;
PINS 2 ;
    - VDD + NET VDD + SPECIAL + DIRECTION INPUT + USE POWER
      + PORT
        + LAYER Metal5 ( -60000 -60000 ) ( 60000 60000 )
      + PORT
        + LAYER Metal5 ( -60000 -60000 ) ( 60000 60000 ) ;
    - clk_PAD + NET clk_PAD + DIRECTION INOUT + USE SIGNAL
      + PORT
        + LAYER Metal5 ( -60000 -60000 ) ( 60000 60000 ) ;
END PINS
"""
# The finished chip: a power pad and a ground pad, and the places of the supply pins on them.
CHIP = """UNITS DISTANCE MICRONS 2000 ;
COMPONENTS 3 ;
    - vdd_pads\\[0\\].pad gf180mcu_fd_io__dvdd + FIXED ( 1445000 52000 ) N ;
    - dvss_pads\\[1\\].pad gf180mcu_fd_io__dvss + FIXED ( 3120000 2456000 ) W ;
    - _1_ gf180mcu_fd_sc_mcu7t5v0__buf_1 + PLACED ( 1500000 900000 ) N ;
END COMPONENTS
PINS 3 ;
    - VDD + NET VDD + SPECIAL + DIRECTION INPUT + USE POWER
      + PORT
        + LAYER Metal5 ( -60000 -60000 ) ( 60000 60000 )
        + FIXED ( 1520000 116000 ) N ;
    - VSS + NET VSS + SPECIAL + DIRECTION INPUT + USE GROUND
      + PORT
        + LAYER Metal5 ( -60000 -60000 ) ( 60000 60000 )
        + FIXED ( 3756000 2531000 ) N ;
    - clk_PAD + NET clk_PAD + DIRECTION INOUT + USE SIGNAL
      + PORT
        + LAYER Metal5 ( -60000 -60000 ) ( 60000 60000 )
        + FIXED ( 116000 900000 ) N ;
END PINS
SPECIALNETS 2 ;
"""
# The pads of the MCU chip that its program does not use: the output of each is tied off.
PADS = "".join(
    f"gf180mcu_fd_io__bi_24t \\bidir[{pad}].pad  (.A(net1),\n    .OE(net{pad}),\n    .PAD(p));\n"
    f"gf180mcu_fd_sc_mcu7t5v0__tiel \\bidir[{pad}].pad_1  (.ZN(net{pad}));\n"
    for pad in (*range(13, 38), 4))
LAYERS = ["comp", "poly2", "contact", *(f"metal{n}" for n in range(1, 6)),
          *(f"via{n}" for n in range(1, 5))]
QUICK = {"layout_verification", "rc_transient", "analog_simulation", "monte_carlo",
         "post_layout_simulation"}


def row(id: str, **change) -> dict:
    """The recorded line of an entry, with a change."""
    return next(item for item in RECORDED if item["id"] == id) | change


def chip(id: str, **change) -> dict:
    """The same for the recorded chip with pads, for wafer.space."""
    return next(item for item in RECORDED
                if item["id"] == id and item["job"] == "asic-4f5de5e0131f") | change


def reviewed(root: Path, item: dict, metrics=CHECKED, netlist=NETLIST, deck="", pins=PINS,
             layers=LAYERS, finished=CHIP, settings=None, pads=PADS) -> dict:
    """The review of a run whose log holds this line. The job was not accepted: LVS failed."""
    kind = item["step"] if item["step"] in QUICK else "asic_flow"
    run = root / ".wafersmith/runs" / item["job"]
    flow = run / "design/runs" / item["job"]
    lines = [item["before"], item["line"], *item["after"]]
    if item["step"] not in QUICK | {"asic_flow"}:
        log = flow / f"42-{item['step']}" / "tool.log"
    else:
        log = flow / "flow.log"
    if item["step"] == "netgen-lvs":
        log = log.with_name("netgen-lvs.log")
        read = f"/tmp/nanomuck-flow-x/runs/{item['job']}/41-fill/counter.pnl.v"
        lines = [f"Reading Verilog netlist file '{read}'...", *lines]
        if netlist is not None:
            (flow / "41-fill").mkdir(parents=True)
            (flow / "41-fill/counter.pnl.v").write_text(netlist, encoding="utf-8")
    if item["id"] == "magic-pin-count":
        log = log.with_name(f"{item['step']}.log")
        read = f"/tmp/nanomuck-flow-x/runs/{item['job']}/53-odb/chip_top.def"
        counted = [] if "(Warning)" in item["line"] else [row("magic-pin-count")["line"]]
        lines = [f"Reading DEF data from file {read}.",
                 *(line.replace("(56)", "(3)").replace("(50)", "(2)") for line in counted + lines)]
        if pins is not None:
            (flow / "53-odb").mkdir(parents=True)
            (flow / "53-odb/chip_top.def").write_text(pins, encoding="utf-8")
    if item["id"] == "magic-kit-cell-grid" and layers:
        (flow / "69-klayout-drc").mkdir(parents=True)
        (flow / "69-klayout-drc/klayout-drc.log").write_text(
            "".join(f"Executing rule {layer}_OFFGRID\n" for layer in layers), encoding="utf-8")
    if item["id"] == "librelane-supply-at-the-pads" and finished is not None:
        (flow / "final/def").mkdir(parents=True)
        (flow / "final/def/chip_top.def").write_text(finished, encoding="utf-8")
    if item["id"] == "sta-unused-pads-without-time" and pads is not None:
        (flow / "final/nl").mkdir(parents=True)
        (flow / "final/nl/chip_top.nl.v").write_text(pads, encoding="utf-8")
    if item["id"] == "openroad-short-clock-wires":
        (run / "design").mkdir(parents=True, exist_ok=True)
        (run / "design/config.json").write_text(json.dumps(
            {"CTS_CLK_MAX_WIRE_LENGTH": 300} if settings is None else settings), encoding="utf-8")
    if item["id"] == "unused-inputs":  # a tile with two inputs in use
        (flow / "final/nl").mkdir(parents=True)
        (flow / "final/nl/top.nl.v").write_text(item.get("netlist", TILE), encoding="utf-8")
        (run / "design/src").mkdir(parents=True, exist_ok=True)
        (run / "design/src/top.v").write_text(
            f"// wire _unused = &{{ui_in[7:3]}};\nmodule {item['line'].split(chr(39))[1]}(a);\n"
            f"  wire _unused = &{{{item.get('unused', 'ena, ui_in[7:4], ui_in[2:0], uio_in')}, "
            "1'b0};\nendmodule\n", encoding="utf-8")
    log.parent.mkdir(parents=True, exist_ok=True)
    (run / "simulation.cir").write_text("* deck\n" + deck, encoding="utf-8")
    if item["step"] not in QUICK:
        log.write_text("\n".join(lines) + "\n", encoding="utf-8")
        (flow / "01-floorplan").mkdir()
        (flow / "01-floorplan/state_out.json").write_text(json.dumps({"metrics": metrics}))
    return review_run(
        Job(
            id=item["job"],
            kind=kind,
            projectRoot=str(root),
            projectName="Any design",
            status="succeeded",
            toolVersions={"tool": item["version"]},
            logs=lines if item["step"] in QUICK else [],
            buildEvidence=BuildEvidence(
                accepted=False,
                policy="test",
                checks=[BuildCheck(id="lvs", label="LVS", status="failed", value=1)],
            ),
        )
    )


def count(review: dict) -> tuple[int, int]:
    return len(review["events"]), len(review["knownMessages"])


def test_each_text_of_the_list_has_a_recorded_line():
    covered = {
        (found.id, found.versions, item["line"])
        for item in RECORDED
        if (found := find(around(item), bool(item["before"]), item["step"], versions(item),
                          item["job"]))
    }
    assert len(covered) == len(RECORDED) == sum(len(entry.texts) for entry in KNOWN)


def around(item: dict) -> list[str]:
    return [*([item["before"]] if item["before"] else []), item["line"], *item["after"]]


def versions(item: dict) -> dict[str, str]:
    return {"tool": f"Tool {item['version']} (built somewhere)"}


@pytest.mark.parametrize("item", RECORDED, ids=lambda item: f"{item['id']}-{item['step']}")
def test_a_recorded_line_goes_into_its_own_group(tmp_path, item):
    review = reviewed(tmp_path, item)
    assert review["events"] == []
    known = review["knownMessages"][-1]  # the line above it can be a known message too
    assert len(review["knownMessages"]) == 1 + bool(
        WARNING.search(item["before"]) or "DEF Read" in item["line"])
    assert known["id"] == item["id"]
    said = item["line"].replace("(56)", "(3)").replace("(50)", "(2)")
    assert known["message"] == said.strip() and known["occurrences"] == 1
    assert known["explanation"] and "severity" not in known
    if known["path"]:  # the person can still open the line in the tool's own log
        log = (tmp_path / known["path"]).read_text(encoding="utf-8").splitlines()
        assert log[known["line"] - 1].strip() == known["message"]
    # What the build check found is untouched.
    assert [check["status"] for check in review["checks"]] == ["failed"]


@pytest.mark.parametrize("item", RECORDED, ids=lambda item: f"{item['id']}-{item['step']}")
def test_one_letter_the_step_or_the_version_makes_it_a_normal_warning(item):
    lines, at = around(item), bool(item["before"])

    def known(text=item["line"], step=item["step"], recorded=None) -> bool:
        changed = [*lines[:at], text, *lines[at + 1 :]]
        recorded = versions(item) if recorded is None else recorded
        return find(changed, at, step, recorded, item["job"]) is not None

    assert known()
    for index, letter in enumerate(item["line"]):
        other = "#" if letter != "#" else "x"
        assert not known(item["line"][:index] + other + item["line"][index + 1 :]), index
    assert not known(item["line"] + " x") and not known("x" + item["line"])
    assert not known(step="magic-gdsdiff") and not known(step="")
    assert not known(recorded={}) and not known(recorded={"tool": "0.1"})
    assert not known(recorded={"tool": item["version"] + "7"})
    assert not known(recorded={"tool": "1" + item["version"]})
    for index in range(len(lines)):  # also the lines around it, where the entry names them
        if index != at:
            changed = [*lines[:index], lines[index] + "x", *lines[index + 1 :]]
            assert not find(changed, at, item["step"], versions(item), item["job"])


def test_a_changed_number_stays_known_only_where_the_list_says_so(tmp_path):
    item = row("magic-open-files")
    changed = item | {"line": item["line"].replace("1048576", "524288")}
    assert count(reviewed(tmp_path, changed)) == (0, 1)
    item = row("openroad-supply-nets")
    changed = item | {"line": item["line"].replace("2 floating", "3 floating")}
    assert count(reviewed(tmp_path, changed)) == (1, 0)


FILLER = row("sta-filler-cells")["line"]
GRID = row("magic-kit-cell-grid")
CORNER = chip("magic-kit-cell-grid")
COPY = row("magic-same-place")
INPUTS, OUTPUTS = row("sta-inputs-without-time"), row("sta-outputs-without-time")
UNUSED = row("sta-unused-pads-without-time")
COUNT = row("magic-pin-count")
SUPPLY = row("librelane-supply-at-the-pads")
ROUTE = row("openroad-route-not-there-yet")
CLOCK = row("openroad-short-clock-wires")
OWN = ".subckt switch a b\n+ w=1 m=2\n.ends\n"


@pytest.mark.parametrize(
    ("item", "setting"),
    [
        # A missing cell of the design, and a filler name on something that is no filler.
        (row("sta-filler-cells", line=re.sub("__(fill|tap)\\w+", "__dfxtp_2", FILLER)), {}),
        (row("sta-filler-cells", line=re.sub("(FILLER|TAP)\\w+", "_0123_", FILLER)), {}),
        # A net without a driver that is not the supply.
        (row("openroad-supply-nets", after=[" VGND", " enable"]), {}),
        (row("openroad-supply-nets", after=[" VGND"]), {}),
        (row("openroad-supply-nets-gf180", after=[" VDD", " enable"]), {}),
        # An input without a gate that the source does not list, and a number that does not fit.
        (row("unused-inputs", unused="ena, ui_in[7:4], uio_in"), {}),
        (row("unused-inputs", netlist=TILE.replace("ui_in[3]", "uio_in[0]")), {}),
        (row("unused-inputs", netlist=TILE.replace(".A(ui_in[3])", ".A(one_)")), {}),
        # Another kit cell, and a block that could be called like this.
        (row("magic-kit-cell-frame", before='Reading "my_block".'), {}),
        (row("magic-empty-kit-cell"), {"metrics": NO_BLOCKS | {
            "design__instance__count__macros": 1}}),
        # Another pin than the two supplies of the tile.
        (row("tile-power-pins", line="[WARNING] Bterm clk is declared as a 'POWER' pin. "
             "It will be ignored."), {}),
        # A design with a block, and a run that counted nothing.
        (row("openroad-no-blocks"), {"metrics": NO_BLOCKS | {
            "design__instance__count__macros": 1}}),
        (row("openroad-no-blocks"), {"metrics": {}}),
        # A whole chip needs the list of its supply points.
        (row("librelane-supply-points"), {"metrics": NO_BLOCKS | {
            "design__instance__count__padcells": 40}}),
        # Two nets that LVS would take for one, and a netlist that is not there any more.
        (row("netgen-letter-case"), {"netlist": NETLIST + " wire Data; wire data;"}),
        (row("netgen-letter-case"), {"netlist": NETLIST + " wire [7:0] count; wire \\Count[0] ;"}),
        (row("netgen-letter-case"), {"netlist": NETLIST + " buf_1 _a_ (.A(x)); buf_1 _A_ ();"}),
        (row("netgen-letter-case"), {"netlist": None}),
        # A layout that somebody drew off the grid, alone or in a design with blocks.
        (GRID | {"before": 'Reading "my_block".'}, {}),
        (GRID, {"metrics": NO_BLOCKS | {"design__instance__count__macros": 2}}),
        # A whole chip: the first shape off the grid is in a block, KLayout found a fault or wrote
        # no number down, or it did not look at one of the layers.
        (CORNER | {"before": 'Reading "my_block".'}, {}),
        (CORNER, {"metrics": CHECKED | {"klayout__drc_error__count": 1}}),
        (CORNER, {"metrics": NO_BLOCKS}),
        (CORNER, {"layers": LAYERS[:-1]}),
        (CORNER, {"layers": []}),
        # A block of the design that lies twice on one spot, or a cell of the kit in another place.
        (COPY | {"line": COPY["line"].replace("Metal1_fill_cell", "my_block")}, {}),
        (COPY | {"line": COPY["line"].replace("METAL1_FILL", "chip_top")}, {}),
        (COPY | {"line": COPY["line"].replace("Metal1_fill_cell", "Metal2_fill_cell")}, {}),
        # A pin that is missing in the file, one too many, a signal with two places, no file.
        (COUNT, {"pins": PINS.replace("- clk_PAD", "+ clk_PAD")}),
        (COUNT, {"pins": PINS.replace("PINS 2", "PINS 1")}),
        (COUNT, {"pins": PINS.replace("+ USE POWER", "+ USE SIGNAL")}),
        (COUNT | {"line": COUNT["line"].replace("(56)", "(4)")}, {}),
        (COUNT, {"pins": None}),
        # A pad of the design without a time, instead of another one or one more.
        (INPUTS | {"after": ["  bidir_PAD[3]", *INPUTS["after"][1:]]}, {}),
        (INPUTS | {"line": INPUTS["line"].replace("5", "6"),
                   "after": [*INPUTS["after"], "  bidir_PAD[3]"]}, {}),
        (OUTPUTS | {"after": [*OUTPUTS["after"][:-1], "  bidir_PAD[3]"]}, {}),
        (OUTPUTS | {"after": OUTPUTS["after"][:-1]}, {}),
        # A pad in that list which can drive, and a chip whose finished netlist is not there.
        (UNUSED, {"pads": PADS.replace("tiel \\bidir[20]", "tieh \\bidir[20]")}),
        (UNUSED, {"pads": PADS.replace("OE(net4)", "OE(n4)")}),
        (UNUSED, {"pads": None}),
        (UNUSED | {"after": [*UNUSED["after"][:4], "  bidir_PAD[3]", *UNUSED["after"][5:]]}, {}),
        # Another net than a supply, a block without pins, a library of the design read twice.
        (row("openroad-supply-terminals", line=row("openroad-supply-terminals")["line"].replace(
            '"VDD"', '"clk"')), {}),
        (row("netgen-label-cells", line="Warning:  Cell my_block has no pins"), {}),
        (row("sta-label-cells-again", line=row("sta-label-cells-again")["line"].replace(
            "gf180mcu_ws_ip__qrcode_id", "my_block")), {}),
        # A second frame on another cell than the top.
        (row("magic-chip-frame", line="CIF file read error: Warning:  Cell my_block boundary was "
             "redefined."), {}),
        (row("magic-chip-frame", after=["Reading \"my_block\"."]), {}),
        # Power enters beside the pad, on the pad of the other supply, twice on one pad, at a pad
        # that has no pin, or there is no finished chip to look at.
        (SUPPLY, {"finished": CHIP.replace("( 1520000 116000 )", "( 1520000 900000 )")}),
        (SUPPLY, {"finished": CHIP.replace("- VDD", "- X").replace("- VSS", "- VDD").replace(
            "- X", "- VSS")}),
        (SUPPLY, {"finished": CHIP.replace("( 1520000 116000 ) N", "( 1520000 116000 ) N\n      "
                                           "+ PORT\n + FIXED ( 1500000 116000 ) N")}),
        (SUPPLY, {"finished": CHIP.replace("    - _1_ gf180mcu_fd_sc_mcu7t5v0__buf_1",
                                           "    - b gf180mcu_fd_io__dvdd")}),
        (SUPPLY, {"finished": CHIP.replace("__dvdd", "__in_s")}),
        (SUPPLY, {"finished": None}),
        # A wire that is missing in the finished chip, or a run that did not get that far.
        *((ROUTE, {"metrics": CHECKED | {name: 1}}) for name in WIRED),
        (ROUTE, {"metrics": NO_BLOCKS}),
        # Nobody asked for short wires in the clock.
        (CLOCK, {"settings": {}}),
        (CLOCK, {"settings": {"CTS_CLK_MAX_WIRE_LENGTH": 0}}),
        # A multiplier in the project's own deck.
        (row("ngspice-kit-multiplier"), {"deck": OWN}),
        (row("ngspice-kit-multiplier"), {"deck": OWN.replace("\n+", "\n* its size\n+")}),
        (row("ngspice-kit-multiplier"), {"deck": '.include "not-there.spice"\n'}),
    ],
)
def test_the_same_kind_of_line_stays_a_warning_when_it_can_mean_a_fault(tmp_path, item, setting):
    assert count(reviewed(tmp_path, item, **setting)) == (1, 0)


def test_a_wire_and_a_cell_may_have_names_that_differ_only_in_capital_letters(tmp_path):
    """The template of wafer.space has a wire clk_PAD at a pad cell clk_pad."""
    item = row("netgen-letter-case")
    chip = ("module chip_top (clk_PAD); inout clk_PAD; in_s clk_pad (.PAD(clk_PAD)); "
            "logo \\LOGO (); endmodule")
    assert count(reviewed(tmp_path / "a", item, netlist=chip)) == (0, 1)
    # The same name is a wire here too, so there are two wires.
    two = chip.replace("inout", "wire clk_pad; inout")
    assert count(reviewed(tmp_path / "b", item, netlist=two)) == (1, 0)


def test_the_limit_of_magic_is_known_only_when_both_layouts_agree(tmp_path):
    """The lines that Magic keeps to itself must not have changed anything."""
    item = row("magic-message-limit")
    assert count(reviewed(tmp_path / "a", item)) == (0, 2)
    for name, metrics in (("b", NO_BLOCKS), ("c", CHECKED | {"design__xor_difference__count": 3})):
        review = reviewed(tmp_path / name, item, metrics=metrics)
        assert count(review) == (1, 1)
        assert review["events"][0]["message"] == item["line"]
    other = item | {"before": item["before"].replace("moscap_routing", "my_block")}
    assert count(reviewed(tmp_path / "d", other)) == (2, 0)


def test_a_condition_that_cannot_read_its_file_leaves_the_line_open(tmp_path):
    job = CORNER["job"]
    log = f".wafersmith/runs/{job}/design/runs/{job}/70-klayout-drc/klayout-drc.log"
    (tmp_path / log).mkdir(parents=True)  # a folder in the place of the log
    review = reviewed(tmp_path, CORNER | {"after": ["Error: one more"]})
    assert [event["message"] for event in review["events"]] == [CORNER["line"], "Error: one more"]


def test_a_second_complaint_about_the_pins_keeps_the_first_one_open(tmp_path):
    other = "DEF read, Line 52390 (Warning): Cannot find layer Metal9."
    assert count(reviewed(tmp_path, COUNT | {"after": [other]})) == (2, 0)


def test_lines_of_one_known_text_share_one_record(tmp_path):
    """Magic printed 13481 such lines for one chip, and nothing else had room in the list."""
    copies = [COPY["line"].replace("49829950", str(49829950 + 72 * n)) for n in range(1, 40)]
    other = next(item["line"] for item in RECORDED if '"METAL2_FILL"' in item["line"])
    block = COPY["line"].replace("Metal1_fill_cell", "my_block")
    review = reviewed(tmp_path, COPY | {"after": [*copies, other, other, block]})
    assert count(review) == (1, 2)
    assert "my_block" in review["events"][0]["message"]
    first, second = review["knownMessages"]
    assert first["message"] == COPY["line"] and first["occurrences"] == 40 and first["alike"]
    assert second["message"] == other and second["occurrences"] == 2
    assert "alike" not in second  # both lines are the same, letter for letter


@pytest.mark.parametrize("step", [
    "analog_simulation", "post_layout_simulation", "rc_transient", "monte_carlo"])
def test_the_multiplier_of_the_kit_is_known_in_each_analog_run(tmp_path, step):
    """The RC run was missing: the op-amp sample showed an open warning there and nowhere else."""
    item = row("ngspice-kit-multiplier", step=step)
    assert count(reviewed(tmp_path, item)) == (0, 1)
    assert count(reviewed(tmp_path / "own", item, deck=OWN)) == (1, 0)


def test_a_multiplier_in_an_included_file_counts_but_the_kit_does_not(tmp_path):
    item = row("ngspice-kit-multiplier")
    (tmp_path / "cells.spice").write_text(".subckt inv a y\n.ends\n", encoding="utf-8")
    deck = ('.lib "/opt/pdks/sky130A/libs.tech/ngspice/sky130.lib.spice" tt\n'
            '.include "../../../cells.spice"\n')
    assert count(reviewed(tmp_path, item, deck=deck)) == (0, 1)
    (tmp_path / "cells.spice").write_text(OWN, encoding="utf-8")
    assert count(reviewed(tmp_path, item, deck=deck)) == (1, 0)
    assert count(reviewed(tmp_path, item, deck=deck.replace(".include", ".incl"))) == (1, 0)


def test_the_extracted_netlist_of_the_rc_run_is_read_from_the_project_folder(tmp_path):
    """Its deck names the netlist from there, not from the folder of the deck."""
    item = row("ngspice-kit-multiplier", step="rc_transient")
    netlist = f".wafersmith/runs/{item['job']}/rc.spice"
    deck = f'.include "{netlist}"\n'
    assert count(reviewed(tmp_path, item, deck=deck)) == (1, 0)  # it is not there
    (tmp_path / netlist).write_text(".subckt ota vinp vout\n.ends\n", encoding="utf-8")
    assert count(reviewed(tmp_path, item, deck=deck)) == (0, 1)
    (tmp_path / netlist).write_text(OWN, encoding="utf-8")
    assert count(reviewed(tmp_path, item, deck=deck)) == (1, 0)


def test_a_warning_beside_a_known_line_is_still_a_warning(tmp_path):
    item = row("magic-chip-frame")
    extra = ['Reading "my_block".', "CIF file read error: Warning:  Cell my_block boundary was "
             "redefined."]
    review = reviewed(tmp_path, item | {"after": [*item["after"], *extra, *extra]})
    assert count(review) == (1, 1)
    assert review["events"][0]["severity"] == "error" and review["events"][0]["occurrences"] == 2
    assert "my_block" in review["events"][0]["message"]


def test_the_precheck_of_a_target_has_its_own_tools(tmp_path):
    item = row("magic-no-undo")
    reviewed(tmp_path, item)
    run = tmp_path / ".wafersmith/runs" / item["job"]
    (run / "design").rename(run / "wafersmith-tt-precheck")
    job = Job(id=item["job"], kind="asic_flow", projectRoot=str(tmp_path), projectName="Tile",
              toolVersions={"magic": item["version"]})
    assert count(review_run(job)) == (1, 0)


def test_the_screen_of_the_precheck_does_not_repeat_what_its_steps_say(tmp_path):
    """precheck.log holds the lines of the step logs once more. A line of its own still counts."""
    folder = tmp_path / ".wafersmith/runs/asic-1/design/runs/asic-1/wafersmith-ws-precheck"
    step = folder / "out/runs/precheck/13-magic-drc"
    step.mkdir(parents=True)
    (step / "magic-drc.log").write_text("Warning: a cell of the step\n", encoding="utf-8")
    (folder / "precheck.log").write_text(
        "Warning: a cell of the step\nError: the precheck stopped\n", encoding="utf-8")
    review = review_run(Job(id="asic-1", kind="asic_flow", projectRoot=str(tmp_path),
                            projectName="Chip", status="succeeded"))
    assert [(event["step"], event["message"], event["occurrences"])
            for event in review["events"]] == [
        ("13-magic-drc", "Warning: a cell of the step", 1),
        ("wafersmith-ws-precheck", "Error: the precheck stopped", 1)]


def test_a_long_log_of_a_precheck_step_is_compared_to_its_end(tmp_path, monkeypatch):
    """Magic writes 2.5 MB about the fill of one chip; the screen of the precheck keeps its end."""
    monkeypatch.setattr(run_findings, "MAX_LOG_BYTES", 400)
    folder = tmp_path / ".wafersmith/runs/asic-1/design/runs/asic-1/wafersmith-ws-precheck"
    step = folder / "out/runs/precheck/12-magic-drc"
    step.mkdir(parents=True)
    lines = [f'Warning: cell "fill" at {number} placed on top of itself.' for number in range(90)]
    (step / "magic-drc.log").write_text("\n".join(lines) + "\n", encoding="utf-8")
    (folder / "precheck.log").write_text("\n".join(lines[-5:]) + "\n", encoding="utf-8")
    review = review_run(Job(id="asic-1", kind="asic_flow", projectRoot=str(tmp_path),
                            projectName="Chip", status="succeeded"))
    assert {event["step"] for event in review["events"]} == {"12-magic-drc"}


UNITS = chip("magic-finer-unit")
BANNER = "Magic 8.3 revision 660 - Compiled on Thu Jan  1 00:00:00 UTC 1970."


@pytest.mark.parametrize("folder", ["design/runs/{job}/68-magic-drc",
                                    "design/runs/{job}/wafersmith-ws-precheck/out/13-magic-drc"])
def test_a_tool_that_names_its_version_is_believed_before_the_record(tmp_path, folder):
    """A chip for wafer.space is built by tools that the record did not ask."""
    log = tmp_path / ".wafersmith/runs" / UNITS["job"] / folder.format(job=UNITS["job"]) / "m.log"
    log.parent.mkdir(parents=True)
    job = Job(id=UNITS["job"], kind="asic_flow", projectRoot=str(tmp_path), projectName="Chip",
              toolVersions={"magic": "8.3.623"})
    for said, expected in ((BANNER, (0, 1)), ("", (1, 0)), (BANNER.replace("660", "661"), (1, 0)),
                           ("> " + BANNER, (1, 0))):
        log.write_text(f"\n{said}\n{UNITS['line']}\n", encoding="utf-8")
        assert count(review_run(job)) == expected, said


def test_the_record_of_a_wafer_space_chip_names_tools_that_did_not_run(tmp_path):
    line = row("openroad-start-file")["line"]
    recorded = {"openroad": row("openroad-start-file")["version"],
                "librelane": row("openroad-supply-terminals")["version"]}
    for step, target, expected in (
        ("odb-applydeftemplate", "tiny-tapeout", (0, 1)),
        ("odb-applydeftemplate", "wafer-space-gf180-run3", (1, 0)),  # never seen there
        ("odb-manualmacroplacement", "wafer-space-gf180-run3", (0, 1)),
    ):
        log = tmp_path / f"{step}{target}/.wafersmith/runs/asic-1/18-{step}/tool.log"
        log.parent.mkdir(parents=True)
        log.write_text(line + "\n", encoding="utf-8")
        job = Job(id="asic-1", kind="asic_flow", projectRoot=str(tmp_path / f"{step}{target}"),
                  projectName="Chip", toolVersions=recorded | {"target": target})
        assert count(review_run(job)) == expected, (step, target)


def test_a_signal_called_error_is_no_error(tmp_path):
    names = ["    9/9: $0\\error[0:0]", "Creating register for signal `\\uart_rx.\\error' using",
             "Adding EN signal on $auto$426 (D = \\line, Q = \\receiver.error).",
             "Add top/$auto$1573: \\error -> \\uo_out [1]", "      error (net)"]
    said = ["Error: no such file", "[ERROR] 2 errors", "tool.error: stopped", "a fatal error"]
    run = tmp_path / ".wafersmith/runs/asic-1/design/runs/asic-1/06-yosys-synthesis"
    run.mkdir(parents=True)
    (run / "yosys.log").write_text("\n".join(names + said), encoding="utf-8")
    review = review_run(Job(id="asic-1", kind="asic_flow", projectRoot=str(tmp_path),
                            projectName="UART", status="succeeded"))
    assert [event["message"] for event in review["events"]] == said


def test_the_command_line_of_the_service_is_no_message(tmp_path):
    """Each lint run showed one "error" of its own: the option -Wno-fatal in the command."""
    command = ["verilator", "--lint-only", "-Wno-fatal", "src/counter.sv"]
    job = Job(id="lint-1", kind="rtl_lint", projectRoot=str(tmp_path), projectName="Counter",
              commands=[command], logs=["$ " + " ".join(command), "%Error: src/counter.sv:3: no"])
    events = review_run(job)["events"]
    assert [event["message"] for event in events] == ["%Error: src/counter.sv:3: no"]


def test_no_check_reads_the_list():
    """A build is judged by its reports; the list only sorts the messages that a person reads."""
    folder = Path(__file__).parents[2] / "daemon/nanomuckd"
    readers = {path.name for path in folder.rglob("*.py")
               if "known_messages" in path.read_text(encoding="utf-8")}
    assert readers <= {"run_findings.py", "known_messages.py"}


def test_one_id_has_one_explanation_in_a_run():
    """The window shows the lines of one id together, under the first explanation."""
    for first in KNOWN:
        for entry in KNOWN:
            if entry.id == first.id and set(entry.versions) & set(first.versions):
                assert entry.explanation == first.explanation, entry.id


def test_each_explanation_is_short_and_promises_nothing():
    for entry in KNOWN:
        assert 1 <= len(re.findall(r"[.](?:\s|$)", entry.explanation)) <= 3, entry.id
        assert len(entry.explanation) < 260, entry.id
        assert not re.search("approved|guarantee|harmless|LTS", entry.explanation), entry.id
        assert entry.steps and entry.versions and entry.texts


@pytest.mark.parametrize("id", ["sta-filler-cells", "sta-label-cells-again"])
def test_the_line_of_a_wafersmith_build_is_known_too(tmp_path, id):
    item = next(entry for entry in RECORDED if entry["id"] == id)
    line = item["line"].replace("/tmp/nanomuck-flow-", "/tmp/wafersmith-flow-")
    assert line != item["line"]
    review = reviewed(tmp_path, item | {"line": line})
    assert review["events"] == [] and review["knownMessages"][-1]["id"] == id
