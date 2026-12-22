"""MNT milestone 2: mask sets. For every rule kind one good and one bad example; only the bad one is
refused. Exports are read back and must be identical."""

from __future__ import annotations

import copy
import math

import klayout.db as db
import pytest
from nanomuckd.mnt import masks
from nanomuckd.projects import ProjectError


def confirmed(value: float) -> dict:
    return {"value": value, "status": "confirmed", "source": "lab rule sheet rev 1", "note": ""}


def base(devices=None, rules=None, tolerance=None) -> dict:
    doc = masks.blank()
    doc["layers"] = [
        {"id": "a", "name": "A", "gdsLayer": 1, "datatype": 0},
        {"id": "b", "name": "B", "gdsLayer": 2, "datatype": 0},
    ]
    doc["devices"] = devices or []
    doc["rules"] = rules or []
    doc["wafer"] = None
    if tolerance is not None:
        doc["alignmentToleranceUm"] = confirmed(tolerance)
    return doc


def drawn(layer: str, *rects) -> dict:
    return {
        "layer": layer,
        "polygons": [[[x0, y0], [x1, y0], [x1, y1], [x0, y1]] for x0, y0, x1, y1 in rects],
    }


def status(doc: dict) -> list[str]:
    return [item["status"] for item in masks.check(doc)]


@pytest.mark.parametrize(
    "kind, good, bad",
    [
        ("width", [drawn("a", (0, 0, 10, 100))], [drawn("a", (0, 0, 4, 100))]),
        (
            "space",
            [drawn("a", (0, 0, 10, 100), (20, 0, 30, 100))],
            [drawn("a", (0, 0, 10, 100), (13, 0, 23, 100))],
        ),
    ],
)
def test_single_layer_rules(kind, good, bad) -> None:
    rule = {"id": "r", "kind": kind, "layer": "a", "value": confirmed(5)}
    good_doc, bad_doc = base(rules=[rule]), base(rules=[rule])
    good_doc["drawn"], bad_doc["drawn"] = good, bad
    assert status(good_doc) == ["passed"]
    assert status(bad_doc) == ["failed"]


def test_enclosure_with_alignment_tolerance() -> None:
    # contact b inside metal a: 3 µm margin. Rule 2 µm + alignment 0.5 µm = 2.5 µm: passes;
    # with 1.5 µm margin it fails
    rule = {
        "id": "enc",
        "kind": "enclosure",
        "layer": "a",
        "other": "b",
        "value": confirmed(2),
        "includeAlignment": True,
    }
    good, bad = base(rules=[rule], tolerance=0.5), base(rules=[rule], tolerance=0.5)
    good["drawn"] = [drawn("a", (0, 0, 20, 20)), drawn("b", (3, 3, 17, 17))]
    bad["drawn"] = [drawn("a", (0, 0, 20, 20)), drawn("b", (1.5, 3, 17, 17))]
    assert status(good) == ["passed"]
    assert status(bad) == ["failed"]


def test_enclosure_fails_when_the_inner_shape_sticks_out() -> None:
    rule = {"id": "enc", "kind": "enclosure", "layer": "a", "other": "b", "value": confirmed(1)}
    doc = base(rules=[rule])
    doc["drawn"] = [drawn("a", (0, 0, 20, 20)), drawn("b", (15, 5, 25, 15))]
    assert status(doc) == ["failed"]


def test_overlap_and_separation() -> None:
    overlap = {"id": "ov", "kind": "overlap", "layer": "a", "other": "b", "value": confirmed(0)}
    good, bad = base(rules=[overlap]), base(rules=[overlap])
    good["drawn"] = [drawn("a", (0, 0, 20, 20)), drawn("b", (5, 5, 15, 15))]
    bad["drawn"] = [drawn("a", (0, 0, 20, 20)), drawn("b", (15, 5, 25, 15))]
    assert status(good) == ["passed"] and status(bad) == ["failed"]
    sep = {"id": "sep", "kind": "separation", "layer": "a", "other": "b", "value": confirmed(5)}
    good, bad = base(rules=[sep]), base(rules=[sep])
    good["drawn"] = [drawn("a", (0, 0, 10, 10)), drawn("b", (20, 0, 30, 10))]
    bad["drawn"] = [drawn("a", (0, 0, 10, 10)), drawn("b", (12, 0, 22, 10))]
    assert status(good) == ["passed"] and status(bad) == ["failed"]


def test_assumed_rules_give_review_and_unknown_rules_are_not_run() -> None:
    doc = base(
        rules=[
            {
                "id": "w",
                "kind": "width",
                "layer": "a",
                "value": {"value": 5, "status": "assumed", "source": None},
            },
            {
                "id": "u",
                "kind": "width",
                "layer": "a",
                "value": {"value": None, "status": "unknown", "source": None},
            },
        ]
    )
    doc["drawn"] = [drawn("a", (0, 0, 10, 100))]
    assert status(doc) == ["review", "not_run"]


def test_alignment_rule_is_not_run_when_the_tolerance_is_unknown() -> None:
    rule = {
        "id": "enc",
        "kind": "enclosure",
        "layer": "a",
        "other": "b",
        "value": confirmed(2),
        "includeAlignment": True,
    }
    doc = base(rules=[rule])
    doc["drawn"] = [drawn("a", (0, 0, 20, 20)), drawn("b", (5, 5, 15, 15))]
    assert status(doc) == ["not_run"]


def test_every_library_device_builds_with_its_defaults() -> None:
    lib = masks.library()["devices"]
    doc = base()
    doc["layers"] = [
        {"id": f"l{k}", "name": f"L{k}", "gdsLayer": k + 1, "datatype": 0} for k in range(3)
    ]
    for number, spec in enumerate(lib):
        device = {
            "id": f"d{number}",
            "type": spec["type"],
            "x": number * 3000.0,
            "y": 0.0,
            "params": {p["name"]: p["default"] for p in spec["params"]},
            "layers": {role: f"l{k % 4}" for k, role in enumerate(spec["roles"])},
        }
        doc["devices"].append(device)
    result = masks.preview(doc)
    assert all(layer["polygonCount"] > 0 for layer in result["layers"])
    assert len(result["devices"]) == len(lib)


def test_membrane_opening_follows_the_koh_angle() -> None:
    made = masks.LIBRARY["membrane"]["make"](
        {"membraneUm": 1000, "waferUm": 525, "membraneThicknessUm": 20}
    )
    # opening = 1000 + 2 * 505 / sqrt(2) = 1714.16 µm
    assert made["info"]["backsideOpeningUm"] == pytest.approx(1000 + 2 * 505 / math.sqrt(2))


def test_vernier_resolution_is_the_pitch_difference() -> None:
    made = masks.LIBRARY["vernier"]["make"](
        {"lines": 11, "pitchUm": 10, "vernierStepUm": 0.5, "lineLengthUm": 40, "lineWidthUm": 4}
    )
    assert made["info"]["resolutionUm"] == 0.5 and made["info"]["rangeUm"] == 2.5


def test_bias_scale_and_polarity_change_only_the_written_geometry() -> None:
    doc = base()
    doc["field"] = {"widthUm": 100, "heightUm": 100}
    doc["drawn"] = [drawn("a", (10, 10, 20, 20))]
    doc["layers"][0].update(biasUm=1.0)
    doc["layers"][1].update(polarity="inverted")
    drawn_regions = masks.layer_regions(doc)
    written = masks.layer_regions(doc, corrected=True)
    assert drawn_regions["a"].area() == 100 / masks.DBU**2 * 1.0
    assert written["a"].area() * masks.DBU**2 == pytest.approx(144.0)  # 12 x 12 µm
    assert written["b"].area() * masks.DBU**2 == pytest.approx(
        100 * 100
    )  # empty layer inverted = field


def test_wafer_map_counts_whole_dies_inside_the_usable_circle() -> None:
    # 30 mm wafer, 5 mm dies, no street, no exclusion, no flat: (|i|+.5)²+(|j|+.5)² <= 9 gives 21
    # dies
    result = masks.wafer_map(
        {
            "diameterMm": 30,
            "edgeExclusionMm": 0,
            "dieWidthUm": 5000,
            "dieHeightUm": 5000,
            "streetUm": 0,
            "flatLengthMm": None,
        }
    )
    assert result["count"] == 21


def test_layout_written_and_read_back_is_identical(tmp_path) -> None:
    doc = base()
    doc["devices"] = [
        {
            "id": "r",
            "type": "resistor",
            "x": 0,
            "y": 0,
            "params": {"widthUm": 10, "lengthUm": 500, "padUm": 100},
            "layers": {"film": "a"},
        },
        {
            "id": "m",
            "type": "alignment-cross",
            "x": 2000,
            "y": 0,
            "params": {"sizeUm": 200, "barUm": 10, "gapUm": 2},
            "layers": {"mark-a": "a", "mark-b": "b"},
        },
    ]
    layout = masks.layout_for(doc)
    path = tmp_path / "m.gds"
    from nanomuckd import microfabrication_device

    microfabrication_device.write_gds(layout, path)
    first = path.read_bytes()
    readback = db.Layout()
    readback.read(str(path))
    assert masks.compare_layouts(layout, readback) == []
    microfabrication_device.write_gds(masks.layout_for(copy.deepcopy(doc)), path)
    assert path.read_bytes() == first  # byte-identical for identical input


def test_validation_names_the_problem() -> None:
    doc = base()
    doc["layers"][1]["gdsLayer"] = 1
    with pytest.raises(ProjectError, match="used by another layer"):
        masks.validate(doc)
    doc = base(devices=[{"id": "x", "type": "resistor", "params": {"widthUm": 10}, "layers": {}}])
    with pytest.raises(ProjectError, match="missing"):
        masks.validate(doc)


# --- From the review of December 2026: these failed on the first version --------------------------
def device(kind: str, changes: dict | None = None, **layers) -> dict:
    params = {name: spec[2] for name, spec in masks.LIBRARY[kind]["params"].items()}
    return {
        "id": "x",
        "type": kind,
        "x": 0,
        "y": 0,
        "params": {**params, **(changes or {})},
        "layers": layers,
    }


def regions(kind: str, **changes) -> dict[str, db.Region]:
    return masks.device_regions(device(kind, changes))


def um2(region: db.Region) -> float:
    return region.area() * masks.DBU**2


def test_the_cantilever_and_bridge_plates_cover_their_anchor_openings() -> None:
    for kind in ("cantilever", "bridge"):
        made = regions(kind)
        assert (made["anchor"] - made["structure"]).is_empty(), kind
        # and by at least 2 µm, so that a small shift of the second mask does no harm
        free = made["structure"].enclosing_check(made["anchor"], 2000)
        assert all(pair.first.length() == 0 for pair in free.each()), kind
    beam = regions("bridge", widthUm=20)["structure"] & db.Region(
        db.Box(100000, -9999, 100001, 99999)
    )
    assert beam.bbox().height() * masks.DBU == 20  # it was 24 µm wide
    tip = regions("cantilever", lengthUm=100, anchorUm=20)["structure"].bbox()
    assert tip.right * masks.DBU == 120  # free length 100 µm from the plate edge


def test_the_programs_own_beams_pass_a_margin_rule() -> None:
    fact = {"value": 2, "status": "confirmed", "source": "lab rule sheet"}
    rule = {"id": "e", "kind": "enclosure", "layer": "b", "other": "a", "value": fact}
    for kind in ("cantilever", "bridge"):
        beam = device(kind, anchor="a", structure="b")
        assert status(base(devices=[beam], rules=[rule])) == ["passed"], kind
    # the smallest anchor of an older file is still drawn, with a hole that lies inside the plate
    for kind in ("cantilever", "bridge"):
        made = regions(kind, anchorUm=2)
        assert not made["anchor"].is_empty()
        assert made["structure"].enclosing_check(made["anchor"], 400).is_empty(), kind
    said = masks.LIBRARY["cantilever"]["make"]({"lengthUm": 100, "widthUm": 20, "anchorUm": 20})
    assert (said["info"]["freeLengthUm"], said["info"]["lengthFromOpeningUm"]) == (100, 105)


def test_a_row_of_wires_shares_two_pads() -> None:
    made = regions("nanowire-contacts", wireCount=24, pitchUm=0.2, padUm=1)
    assert (made["wire"].count(), made["metal"].count()) == (24, 2)
    ends = made["wire"] & made["metal"]
    assert ends.count() == 48  # both ends of every wire lie under a pad
    assert all(end.bbox().width() * masks.DBU == 0.5 for end in ends.each())
    middles = sorted(wire.bbox().center().y * masks.DBU for wire in made["wire"].each())
    gaps = [high - low for low, high in zip(middles, middles[1:], strict=False)]
    assert gaps == pytest.approx([0.2] * 23) and sum(middles) == pytest.approx(0)
    doc = base(devices=[device("nanowire-contacts", {"wireCount": 24}, wire="a", metal="b")])
    assert masks.preview(doc)["devices"][0]["info"]["wires"] == 24


def wire_row(name: str, pitch: float, y: float = 0) -> dict:
    row = device("nanowire-contacts", {"wireCount": 10000, "pitchUm": pitch}, wire="a", metal="b")
    return {**row, "id": name, "y": y}


def test_a_row_that_is_larger_than_the_file_is_refused_in_words() -> None:
    # Each corner is less than 2 m from the origin, but the pads are 4 m long.
    with pytest.raises(ProjectError, match="^Device 'row' would be larger than a mask file can"):
        masks.preview(base([wire_row("row", 399)]))
    # So are two devices that fit alone, when the layer they share does not.
    low, high = wire_row("low", 198, -300_000), wire_row("high", 198, 300_000)
    with pytest.raises(ProjectError, match="^Layer a would be larger than a mask file can hold"):
        masks.preview(base([low, high]))
    layer = masks.preview(base([low]))["layers"][0]  # 1.98 m
    assert layer["polygonCount"] == 10000


def test_the_preview_gives_the_outline_of_each_device_with_its_own_sizes() -> None:
    long = {**device("resistor", {"lengthUm": 900}, film="a"), "x": 70, "y": -30}
    (outline,) = [item["boundsUm"] for item in masks.preview(base(devices=[long]))["devices"]]
    drawn = regions("resistor", lengthUm=900)["film"].bbox()
    assert outline == [drawn.left / 1000, drawn.bottom / 1000, drawn.right / 1000, drawn.top / 1000]
    default = next(item for item in masks.library()["devices"] if item["type"] == "resistor")
    assert outline[2] - outline[0] == default["boundsUm"][2] - default["boundsUm"][0] + 400


def test_an_old_wire_device_still_opens() -> None:
    now = {**device("nanowire-contacts", wire="a", metal="b"), "x": 100, "y": 100}
    old = {**now, "params": {"wireWidthUm": 0.1, "wireLengthUm": 5, "padUm": 50, "overlapUm": 0.5}}
    shown = masks.preview(base(devices=[old]))
    assert shown["warnings"] == [] and shown["devices"][0]["info"]["wires"] == 1
    assert shown["layers"] == masks.preview(base(devices=[now]))["layers"]
    boxes = {role: region.moved(-100000, -100000).bbox()
             for role, region in masks.device_regions(old).items()}
    assert str(boxes["wire"]) == "(0,-50;5000,50)"  # what the four sizes drew before
    assert str(boxes["metal"]) == "(-49500,-25000;54500,25000)"
    del old["params"]["padUm"]
    with pytest.raises(ProjectError, match="Pad size"):
        masks.validate(base(devices=[old]))


def test_the_piezoresistor_bridge_has_two_pairs_and_covered_contacts() -> None:
    made = regions("piezoresistor-bridge", membraneUm=1000, resistorLengthUm=60)
    assert (made["contact"] - made["film"]).is_empty()
    assert (made["contact"] - made["metal"]).is_empty()
    assert made["film"].count() == 4 and made["metal"].count() == 8
    # All four run along x. Two sit at the left and right edges (current along the stress), two at
    # the bottom and top edges (current across it): only then does the bridge give a signal.
    boxes = [poly.bbox() for poly in made["film"].each()]
    assert all(box.width() > box.height() for box in boxes)
    middles = sorted(
        (round(box.center().x * masks.DBU), round(box.center().y * masks.DBU)) for box in boxes
    )
    assert middles == [(30, 500), (500, 10), (500, 990), (970, 500)]


def test_the_heater_pads_touch_only_the_ends_of_the_track() -> None:
    # Numbers of squares from an own finite-difference solution of Laplace's equation on the drawn
    # shape (1.25 µm grid): 11.20 with two legs and 17.35 with three.
    for legs, solved in ((2, 11.20), (3, 17.35)):
        sizes = {"widthUm": 10, "gapUm": 10, "legs": legs, "legLengthUm": 60, "padUm": 40}
        made = masks.LIBRARY["heater-meander"]["make"](sizes)
        assert made["info"]["approximateSquares"] == pytest.approx(solved, rel=0.01)
        # two pads of 40 µm, the legs, and the short pieces between them; nothing overlaps
        area = 2 * 40 * 40 + legs * 60 * 10 + (legs - 1) * 10 * 10
        assert um2(regions("heater-meander", **sizes)["film"]) == pytest.approx(area)


@pytest.mark.parametrize(
    "kind, changes, message",
    [
        ("kelvin-resistor", {"lengthUm": 150}, "touch"),
        ("van-der-pauw", {"armUm": 40}, "touch"),
        ("contact-pad", {"openingInsetUm": 50}, "inset"),
        ("capacitor", {"topInsetUm": 100}, "inset"),
        ("nanowire-contacts", {"overlapUm": 3}, "touch"),
        ("nanowire-contacts", {"wireCount": 3, "pitchUm": 0.1}, "larger than the wire width"),
        ("nanowire-contacts", {"wireCount": 2.5}, "whole number"),
        ("nanowire-contacts", {"wireCount": 10**6}, "at most"),
        ("comb-drive", {"overlapUm": 60}, "touch"),
        ("vernier", {"lineWidthUm": 10}, "touch"),
        ("vernier", {"lines": 10}, "odd"),
        ("vernier", {"lines": 11.5}, "whole number"),
        ("membrane", {"membraneThicknessUm": 525}, "thinner"),
        ("heater-meander", {"legLengthUm": 20}, "longer"),
        ("heater-meander", {"legs": 10**9}, "at most"),
        ("piezoresistor-bridge", {"membraneUm": 200}, "fit"),
        ("resistor", {"widthUm": float("nan")}, "must be a number"),
        ("resistor", {"widthUm": [10]}, "must be a number"),
        ("resistor", {"widthUm": True}, "must be a number"),
        ("resistor", {"lengthUm": 1e300}, "at most"),
        ("resistor", {"lengthUm": 10**400}, "must be a number"),
        ("tlm", {"spacingsUm": 5}, "list"),
        ("tlm", {"spacingsUm": []}, "list"),
        ("label", {"text": ""}, "1 to 64"),
        ("label", {"text": "5 µm"}, "font"),
    ],
)
def test_sizes_that_would_draw_nonsense_are_refused(kind, changes, message) -> None:
    doc = base(devices=[device(kind, changes)])
    with pytest.raises(ProjectError, match=message):
        masks.preview(doc)


@pytest.mark.parametrize(
    "change",
    [
        lambda d: d.update(devices=[5]),
        lambda d: d.update(devices="r1"),
        lambda d: d.update(layers=[5]),
        lambda d: d.update(layers={}),
        lambda d: d.update(rules=[None]),
        lambda d: d.update(drawn=[{"layer": "a", "polygons": [5]}]),
        lambda d: d.update(drawn=[{"layer": "a", "polygons": [[[0, 0], [1, 0], [1, math.inf]]]}]),
        lambda d: d.update(field=[]),
        lambda d: d.update(field={"widthUm": "wide", "heightUm": 5}),
        lambda d: d.update(wafer=5),
        lambda d: d["layers"][0].update(scale=float("nan")),
        lambda d: d["layers"][0].update(gdsLayer=True),
        lambda d: d["devices"][0].update(params=[]),
        lambda d: d["devices"][0].update(layers=[]),
        lambda d: d["devices"][0].update(x=3e6),
        lambda d: d["devices"][0].update(type=["resistor"]),
        lambda d: d["rules"][0].update(value={"value": "abc", "status": "assumed"}),
        lambda d: d["rules"][0].update(value={"value": 0, "status": "assumed"}),
        lambda d: d["rules"][0].update(value={"value": 5, "status": "sure"}),
        lambda d: d["rules"][0].update(value={"value": 5, "status": "confirmed", "source": " "}),
        lambda d: d["rules"][0].update(includeAlignment=True),
    ],
)
def test_a_mask_set_of_the_wrong_shape_is_refused_with_a_message(change) -> None:
    rule = {"id": "w", "kind": "width", "layer": "a", "value": confirmed(5)}
    doc = base(devices=[device("resistor", film="a")], rules=[rule])
    masks.preview(doc)
    change(doc)
    with pytest.raises(ProjectError):
        masks.preview(doc)


def test_a_rule_without_anything_to_check_is_not_passed() -> None:
    doc = base(rules=[{"id": "w", "kind": "width", "layer": "a", "value": confirmed(5)}])
    result = masks.check(doc)[0]
    assert result["status"] == "not_run" and "Nothing is drawn" in result["detail"]


def test_the_overlap_rule_uses_its_value() -> None:
    rule = {"id": "ov", "kind": "overlap", "layer": "a", "other": "b", "value": confirmed(5)}
    doc = base(rules=[rule])
    doc["drawn"] = [drawn("a", (0, 0, 20, 20)), drawn("b", (5, 5, 6, 15))]  # shared: 1 µm wide
    assert status(doc) == ["failed"]
    doc["drawn"] = [drawn("a", (0, 0, 20, 20)), drawn("b", (5, 5, 11, 15))]
    assert status(doc) == ["passed"]


def test_an_inverted_layer_is_scaled_together_with_its_field() -> None:
    doc = base()
    doc["field"] = {"widthUm": 100, "heightUm": 100}
    doc["drawn"] = [drawn("a", (10, 10, 20, 20))]
    doc["layers"][0].update(polarity="inverted", scale=5.0)
    written = masks.layer_regions(doc, corrected=True)["a"]
    assert um2(written) == pytest.approx(25 * (100 * 100 - 100))
    assert um2(masks.layer_regions(doc)["a"]) == pytest.approx(100)  # the drawing stays


def test_letters_have_the_height_that_was_asked_for() -> None:
    box = regions("label", text="CHIP-1", heightUm=50)["text"].bbox()
    assert box.height() * masks.DBU == pytest.approx(50, abs=0.002)  # it was 43.75 µm


def test_the_preview_warns_about_lost_geometry() -> None:
    doc = base()
    doc["field"] = {"widthUm": 100, "heightUm": 100}
    doc["drawn"] = [drawn("a", (10, 10, 30, 30), (50, 50, 51, 60), (90, 90, 120, 95))]
    assert masks.preview(doc)["warnings"] == [
        "A: a part of the drawing is outside the mask field (0 to 100 µm across, 0 to 100 µm up)."
    ]
    doc["layers"][0].update(biasUm=-1.0)
    assert any("removes 1 shape" in text for text in masks.preview(doc)["warnings"])
    doc = base(devices=[device("cantilever", anchor="a", structure="a")])
    assert any("melt into one" in text for text in masks.preview(doc)["warnings"])


def wires(count: int, width: float) -> dict:
    return drawn("a", *((10 * k, 40, 10 * k + width, 60) for k in range(12, 12 + count)))


def test_a_shape_below_the_grid_is_named() -> None:
    doc = base()
    doc["drawn"] = [drawn("a", (0, 0, 5, 5)), wires(24, 0.0004)]
    assert masks.preview(doc)["layers"][0]["polygonCount"] == 1
    assert masks.preview(doc)["warnings"] == [
        "A: 24 shapes are smaller than the grid of the file (0.001 µm) and are gone. The first is "
        "at 120, 50 µm."
    ]
    assert masks.lost_shapes(doc) == [
        {"layer": "a", "reason": "grid", "count": 24, "at": [pytest.approx(120.0002), 50.0],
         "device": None}
    ]
    # A device is named; a part that was given no size at all is not missed.
    doc = base(devices=[device("resistor", {"widthUm": 0.0004}, film="a")])
    lost = masks.lost_shapes(doc)
    assert (lost[0]["reason"], lost[0]["device"]) == ("grid", "x")


def test_a_shape_that_the_grid_makes_wider_is_named() -> None:
    doc = base()
    doc["drawn"] = [wires(2, 0.0006), drawn("a", (0, 0, 0.08, 20))]
    assert masks.preview(doc)["warnings"] == [
        "A: 2 shapes change their size by more than a tenth on the grid of the file (0.001 µm). "
        "The first is at 120, 50 µm: it is drawn 0.001 µm wide, 0.0006 µm was asked for."
    ]


def test_a_size_correction_that_eats_a_line_is_named() -> None:
    doc = base()
    doc["drawn"] = [drawn("a", (10, 10, 30, 30), (120, 0, 121, 80))]
    doc["layers"][0].update(biasUm=-1.0)
    assert masks.preview(doc)["warnings"] == [
        "A: the size correction of -1 µm per edge removes 1 shape completely, at 120.5, 40 µm."
    ]
    # The scale of a layer can do the same.
    doc["layers"][0].update(biasUm=0.0, scale=0.1)
    doc["drawn"] = [drawn("a", (10, 10, 30, 30), (120, 0, 120.004, 80))]
    assert "the scale of 0.1 removes 1 shape completely" in masks.preview(doc)["warnings"][0]


def test_a_finger_or_a_lead_that_a_correction_eats_is_named() -> None:
    sizes = {"fingers": 10, "fingerWidthUm": 2, "gapUm": 2}
    doc = base(devices=[device("interdigitated", sizes, metal="a")])
    assert masks.lost_shapes(doc) == []
    doc["layers"][0].update(biasUm=-1.0)  # half the width of a finger; the two bars stay
    [lost] = masks.lost_shapes(doc)
    assert (lost["reason"], lost["count"], lost["part"]) == ("correction", 20, True)
    [text] = masks.preview(doc)["warnings"]
    assert text.startswith(
        "A: the size correction of -1 µm per edge removes 20 narrow parts of shapes, such as "
        "fingers or leads, the first at "
    )
    doc["layers"][0].update(biasUm=-0.9)
    assert masks.preview(doc)["warnings"] == []

    track = masks.LIBRARY["heater-meander"]["params"]["widthUm"][2]
    doc = base(devices=[device("heater-meander", film="a")])
    doc["layers"][0].update(biasUm=-track / 2)
    assert "removes 1 narrow part of a shape, such as a finger or a lead, at " in (
        masks.preview(doc)["warnings"][0]
    )
    # A lone line and a finger of a bar on one layer are two different findings.
    doc = base()
    doc["drawn"] = [drawn("a", (0, 0, 50, 20), (10, 20, 11, 60), (80, 0, 81, 60))]
    doc["layers"][0].update(biasUm=-1.0)
    assert [(item["count"], item.get("part"), item["at"]) for item in masks.lost_shapes(doc)] == [
        (1, None, [80.5, 30.0]),
        (1, True, [10.5, 40.0]),
    ]
    # The scale of a layer can do the same to a finger that is narrower than the scaled grid.
    doc["drawn"] = [drawn("a", (0, 0, 50, 20), (10, 20, 10.004, 60))]
    doc["layers"][0].update(biasUm=0.0, scale=0.1)
    [lost] = masks.lost_shapes(doc)
    assert (lost["reason"], lost["count"], lost["part"]) == ("scale", 1, True)


def test_a_correction_that_keeps_every_line_is_quiet() -> None:
    doc = base()
    doc["layers"][0].update(biasUm=-1.0)
    pointed = {"layer": "a", "polygons": [[[0, 0], [40, 0], [20, 34]], [[60, 0], [90, 0], [90, 9]]]}
    ring = [[100 + r * math.cos(k / 50 * math.pi), 50 + r * math.sin(k / 50 * math.pi)]
            for r, turn in ((40, range(101)), (37, range(100, -1, -1))) for k in turn]
    for shape in (pointed, {"layer": "a", "polygons": [ring]}):
        doc["drawn"] = [shape]
        assert masks.lost_shapes(doc) == []
    for kind, spec in masks.LIBRARY.items():
        layers = {role: role for role in spec["roles"]}
        for change in ({"biasUm": -0.037}, {"scale": 0.137}, {"biasUm": -0.02, "scale": 0.5}):
            doc = base(devices=[{**device(kind, **layers), "x": 100.137, "y": 50.0004}])
            doc["layers"] = [
                {"id": role, "gdsLayer": k + 1, **change} for k, role in enumerate(layers)
            ]
            assert masks.lost_shapes(doc) == [], (kind, change)


def two_pads(gap: float) -> dict:
    pads = [device("contact-pad", metal="a"), device("contact-pad", metal="a")]
    width = masks.device_regions(pads[0])["metal"].bbox().width() * masks.DBU
    pads[0]["id"], pads[1]["id"], pads[1]["x"] = "finger1", "pad2", width + gap
    pads[0]["x"], pads[1]["x"] = 500, pads[1]["x"] + 500
    return base(devices=pads)


def test_two_touching_devices_are_named() -> None:
    assert masks.preview(two_pads(1))["warnings"] == []
    for gap in (0, -4):
        [text] = masks.preview(two_pads(gap))["warnings"]
        assert "finger1 and pad2 touch at " in text and "become one shape" in text
        assert '"joined": [["finger1", "pad2"]]' in text
    [pair] = masks.touching_devices(two_pads(-4))
    assert (pair["layer"], pair["a"], pair["b"]) == ("a", "finger1", "pad2")
    apart = two_pads(-4)
    apart["devices"][1]["layers"] = {"metal": "b"}  # on another mask they are two shapes
    assert masks.touching_devices(apart) == []


def test_two_devices_that_the_size_correction_joins_are_named() -> None:
    doc = two_pads(0.8)
    doc["layers"][0].update(biasUm=0.3)
    assert masks.preview(doc)["warnings"] == []
    doc["layers"][0].update(biasUm=0.5)
    assert masks.layer_regions(doc, corrected=True)["a"].count() == 1
    [text] = masks.preview(doc)["warnings"]
    assert text.startswith(
        "A: the size correction of 0.5 µm per edge joins finger1 and pad2 to one shape, at "
    )
    assert '"joined": [["finger1", "pad2"]]' in text
    doc["joined"] = [["finger1", "pad2"]]
    assert masks.preview(doc)["warnings"] == []


def test_a_wanted_pair_is_quiet() -> None:
    doc = two_pads(-4)
    doc["joined"] = [["pad2", "finger1"], ["finger1", "a device that is gone"]]
    assert masks.preview(doc)["warnings"] == []
    for wrong in ({}, [["finger1"]], [["finger1", 2]], ["finger1"]):
        doc["joined"] = wrong
        with pytest.raises(ProjectError, match="joined"):
            masks.validate(doc)


def test_many_devices_that_touch_do_not_fill_the_page() -> None:
    doc = base(devices=[{**device("contact-pad", metal="a"), "id": f"p{k}"} for k in range(8)])
    found = masks.preview(doc)["warnings"]  # all in one place: 28 pairs
    assert len(found) == masks.MOST_NAMED + 1
    assert "18 more pairs" in found[-1]
    doc["devices"] = [{**doc["devices"][0], "id": f"p{k}"} for k in range(masks.MOST_COMPARED + 1)]
    assert "Too many devices to compare" in masks.preview(doc)["warnings"][0]


def test_no_device_of_the_library_loses_or_changes_a_shape() -> None:
    for kind, spec in masks.LIBRARY.items():
        layers = {role: role for role in spec["roles"]}
        doc = base(devices=[{**device(kind, **layers), "x": 100.137, "y": 50.0004}])
        doc["layers"] = [{"id": role, "gdsLayer": k + 1} for k, role in enumerate(layers)]
        assert [text for text in masks.preview(doc)["warnings"] if "grid" in text] == [], kind


def test_a_wafer_full_of_tiny_dies_is_refused_quickly() -> None:
    doc = base()
    doc["wafer"] = {
        "diameterMm": 300,
        "edgeExclusionMm": 3,
        "dieWidthUm": 1,
        "dieHeightUm": 1,
        "streetUm": 0,
    }
    with pytest.raises(ProjectError, match="die size"):
        masks.preview(doc)


def test_import_keeps_holes_and_refuses_what_it_cannot_take(tmp_path) -> None:
    class Projects:
        @staticmethod
        def _inside_root(root, path):
            return tmp_path / path

    class Project:
        root = str(tmp_path)

    layout = db.Layout()
    layout.dbu = 0.005  # another grid than ours
    frame = db.Region(db.DBox(0, 0, 100, 100).to_itype(layout.dbu))
    frame -= db.Region(db.DBox(20, 20, 80, 80).to_itype(layout.dbu))
    top = layout.create_cell("TOP")
    top.shapes(layout.layer(7, 1)).insert(frame)
    layout.write(str(tmp_path / "frame.gds"))
    doc = base()
    answer = masks.import_layout(Project, Projects, "frame.gds", {"7/1": "a"}, doc)
    doc["drawn"] = [{"layer": "a", "polygons": answer["polygons"]["a"]}]
    masks.validate(doc)
    assert um2(masks.layer_regions(doc)["a"]) == pytest.approx(100 * 100 - 60 * 60)

    with pytest.raises(ProjectError, match="no layer 8/0; it has 7/1"):
        masks.import_layout(Project, Projects, "frame.gds", {"8/0": "a"}, doc)
    layout.create_cell("SECOND")
    layout.write(str(tmp_path / "two.gds"))
    with pytest.raises(ProjectError, match="one top cell; it has 2"):
        masks.import_layout(Project, Projects, "two.gds", {"7/1": "a"}, doc)
    (tmp_path / "broken.gds").write_bytes(b"not a layout")
    with pytest.raises(ProjectError, match="cannot read"):
        masks.import_layout(Project, Projects, "broken.gds", {"7/1": "a"}, doc)
    with pytest.raises(ProjectError, match="does not exist"):
        masks.import_layout(Project, Projects, "missing.gds", {"7/1": "a"}, doc)
    shapes = top.shapes(layout.layer(9, 0))
    for k in range(masks.MAX_POLYGONS + 1):
        shapes.insert(db.Box(k * 10, 0, k * 10 + 5, 5))
    layout.delete_cell(layout.cell("SECOND").cell_index())
    layout.write(str(tmp_path / "many.gds"))
    with pytest.raises(ProjectError, match="at most"):  # it was cut to 4000 without a word
        masks.import_layout(Project, Projects, "many.gds", {"9/0": "a"}, doc)


def test_a_ring_is_written_and_read_back_without_a_difference(tmp_path) -> None:
    # A shape with a hole needs a cut line in GDS; its rounding made every export of a ring fail.
    from nanomuckd import microfabrication_device

    for x in (0, 50.137, 1234.5):
        doc = base(devices=[{**device("waveguide", core="a"), "x": x, "y": 50}])
        layout = masks.layout_for(doc)
        microfabrication_device.write_gds(layout, tmp_path / "ring.gds")
        readback = db.Layout()
        readback.read(str(tmp_path / "ring.gds"))
        assert masks.compare_layouts(layout, readback) == []
        written = db.Region(readback.top_cell().begin_shapes_rec(readback.find_layer(1, 0)))
        drawn_region = masks.layer_regions(doc)["a"]
        assert sum(poly.holes() for poly in written.merged().each()) == 1  # still a ring
        assert (written.merged() ^ drawn_region).sized(-1).is_empty()  # edges within 1 nm
