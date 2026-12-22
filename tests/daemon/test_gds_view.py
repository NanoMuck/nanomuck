"""The GDS window the IDE's layout viewer reads (daemon/nanomuckd/gds_view.py)."""

from __future__ import annotations

import asyncio
import math
import threading
import time
from pathlib import Path

import klayout.db as db
import pytest
from nanomuckd import gds_view

LYP = """<?xml version="1.0" encoding="utf-8"?>
<layer-properties>
 <properties>
  <frame-color>#0000ff</frame-color><fill-color>#0000ff</fill-color><visible>true</visible>
  <name>met1.drawing - 68/20@1</name><source>68/20@1</source>
 </properties>
 <properties>
  <fill-color>#ffe6bf</fill-color><name>li1.drawing</name><source>67/20</source>
 </properties>
 <properties>
  <fill-color>not-a-colour</fill-color><name>weird</name><source>70/0@2</source>
 </properties>
 <properties>
  <name>group</name><source>*/*@*</source>
 </properties>
</layer-properties>
"""


def make_gds(path: Path) -> Path:
    layout = db.Layout()
    layout.dbu = 0.001
    top = layout.create_cell("TOP")
    leaf = layout.create_cell("LEAF")
    met1 = layout.layer(68, 20)
    li1 = layout.layer(67, 20)
    um = lambda value: round(value / layout.dbu)  # noqa: E731
    leaf.shapes(met1).insert(db.Box(um(0), um(0), um(4), um(1)))
    leaf.shapes(met1).insert(db.Box(um(0), um(2), um(0.05), um(2.05)))  # a tiny 0.05 um shape
    ring = db.Polygon(db.Box(um(0), um(0), um(6), um(6)))
    ring.insert_hole(db.Box(um(2), um(2), um(4), um(4)))
    leaf.shapes(li1).insert(ring)
    leaf.shapes(li1).insert(db.Polygon([db.Point(um(7), um(0)), db.Point(um(9), um(0)),
                                        db.Point(um(8), um(2))]))
    for index in range(3):
        top.insert(db.CellInstArray(leaf.cell_index(), db.Trans(um(index * 20), 0)))
    layout.write(str(path))
    return path


def test_info_reports_cells_bbox_layers_and_counts(tmp_path: Path) -> None:
    gds = make_gds(tmp_path / "a.gds")
    info = gds_view.info(gds)
    assert info["top"] == "TOP" and info["topCells"] == ["TOP"]
    assert info["dbuUm"] == pytest.approx(0.001)
    assert info["bboxUm"] == [0.0, 0.0, 49.0, 6.0]
    by_key = {layer["key"]: layer for layer in info["layers"]}
    assert set(by_key) == {"67/20", "68/20"}
    assert by_key["68/20"]["shapes"] == 6 and by_key["67/20"]["shapes"] == 6
    assert info["palette"] == "generated"
    assert all(layer["color"].startswith("#") and len(layer["color"]) == 7
               for layer in info["layers"])


def test_pdk_palette_names_and_colours_layers(tmp_path: Path) -> None:
    palette = gds_view.parse_lyp(LYP)
    assert palette["68/20"] == {"name": "met1.drawing", "color": "#0000ff", "visible": True}
    assert palette["67/20"]["name"] == "li1.drawing"
    assert palette["70/0"]["color"].startswith("#") and palette["70/0"]["color"] != "not-a-colour"
    assert "*/*" not in palette and len(palette) == 3  # group entries are skipped
    info = gds_view.info(make_gds(tmp_path / "a.gds"), palette=palette)
    assert info["palette"] == "pdk"
    names = {layer["key"]: layer["name"] for layer in info["layers"]}
    assert names == {"68/20": "met1.drawing", "67/20": "li1.drawing"}
    with pytest.raises(gds_view.GdsError, match="not valid XML"):
        gds_view.parse_lyp("<not xml")


@pytest.mark.parametrize(("name", "source", "shown"), [
    ("", "Metal1 34/0@1", "Metal1"), ("", "Metal1_Label 34/0", "Metal1_Label"),
    ("Metal1 34/0", "34/0@1", "Metal1"), ("My metal", "Metal1 34/0@1", "My metal"),
    ("", "34/0@1", "34/0"), ("34/0", "34/0", "34/0"),
])
def test_a_layer_file_can_write_the_name_before_the_numbers(
        name: str, source: str, shown: str) -> None:
    palette = gds_view.parse_lyp(
        f"<layer-properties><properties><name>{name}</name><source>{source}</source></properties>"
        "<properties><name>all</name><source>Metals */*@*</source></properties>"
        "</layer-properties>")
    assert {key: layer["name"] for key, layer in palette.items()} == {"34/0": shown}


def test_window_returns_boxes_polygons_and_holes_in_micrometres(tmp_path: Path) -> None:
    gds = make_gds(tmp_path / "a.gds")
    result = gds_view.window(gds, (0.0, 0.0, 10.0, 10.0))
    layers = {layer["key"]: layer for layer in result["layers"]}
    assert result["truncated"] is False and result["windowUm"] == [0.0, 0.0, 10.0, 10.0]
    assert [0.0, 0.0, 4.0, 1.0] in layers["68/20"]["boxes"]
    # li1: the holed square and the triangle are polygons (not boxes).
    polygons = layers["67/20"]["polygons"]
    assert len(polygons) == 2
    # GDSII stores the holed square as a keyhole hull (more than the 4 corners of a box):
    # one ring of flat x, y pairs in micrometres.
    holed = max(polygons, key=lambda p: len(p[0]))
    assert len(holed) == 1 and len(holed[0]) >= 16
    assert all(isinstance(value, float) for value in holed[0])
    assert {0.0, 6.0} <= set(holed[0])
    # Nothing outside the window leaks in (the other two instances start at x = 20 and 40).
    assert all(box[0] < 10 for box in layers["68/20"]["boxes"])


def test_window_filters_small_shapes_by_zoom_and_layers(tmp_path: Path) -> None:
    gds = make_gds(tmp_path / "a.gds")
    everything = gds_view.window(gds, (0, 0, 10, 10), min_size_um=0.0)
    coarse = gds_view.window(gds, (0, 0, 10, 10), min_size_um=0.5)
    assert coarse["shapes"] < everything["shapes"]
    met1 = next(layer for layer in coarse["layers"] if layer["key"] == "68/20")
    assert met1["skippedSmall"] >= 1 and [0.0, 2.0, 0.05, 2.05] not in met1["boxes"]
    only = gds_view.window(gds, (0, 0, 10, 10), layers={"68/20"})
    assert [layer["key"] for layer in only["layers"]] == ["68/20"]


def test_a_layer_with_nothing_big_enough_to_draw_still_reports_what_it_skipped(
        tmp_path: Path) -> None:
    layout = db.Layout()
    layout.dbu = 0.001
    top = layout.create_cell("TOP")
    contacts, metal = layout.layer(66, 44), layout.layer(68, 20)
    for index in range(5):  # contacts: every shape is far under the smallest size drawn
        top.shapes(contacts).insert(db.Box(index * 1000, 0, index * 1000 + 170, 170))
    top.shapes(metal).insert(db.Box(0, 0, 5000, 1000))
    top.shapes(metal).insert(db.Box(0, 2000, 100, 2100))
    gds = tmp_path / "small.gds"
    layout.write(str(gds))
    result = gds_view.window(gds, (0.0, 0.0, 10.0, 10.0), min_size_um=0.26)
    layers = {layer["key"]: layer for layer in result["layers"]}
    assert layers["66/44"] == {"key": "66/44", "layer": 66, "datatype": 44, "boxes": [],
                               "polygons": [], "skippedSmall": 5}
    assert sum(layer["skippedSmall"] for layer in result["layers"]) == 6
    assert result["shapes"] == 1 and result["truncated"] is False
    # Shown alone it must not look like an empty layer.
    alone = gds_view.window(gds, (0.0, 0.0, 10.0, 10.0), min_size_um=0.26, layers={"66/44"})
    assert [(layer["key"], layer["skippedSmall"]) for layer in alone["layers"]] == [("66/44", 5)]
    # A layer with nothing in the window at all is still left out of the answer.
    assert gds_view.window(gds, (100.0, 100.0, 110.0, 110.0), min_size_um=0.26)["layers"] == []


def test_window_is_capped_and_says_so(tmp_path: Path) -> None:
    gds = make_gds(tmp_path / "a.gds")
    capped = gds_view.window(gds, (0, 0, 49, 6), max_shapes=3)
    assert capped["truncated"] is True and capped["shapes"] == 3


def test_window_lists_instances_touching_the_window_only_when_asked(tmp_path: Path) -> None:
    """UI-10: the outlines are computed on request (the scan used to run on every pan, for nobody
    when the outlines were off) and the answer says when it holds fewer than there are."""
    gds = make_gds(tmp_path / "a.gds")
    assert gds_view.window(gds, (0, 0, 49, 6))["instances"] == []  # outlines off: no scan at all
    near = gds_view.window(gds, (0, 0, 10, 10), cells=True)
    assert [i["cell"] for i in near["instances"]] == ["LEAF"]
    assert near["instancesTruncated"] is False
    wide = gds_view.window(gds, (0, 0, 49, 6), cells=True)
    assert len(wide["instances"]) == 3 and wide["instancesTruncated"] is False


def test_the_instance_list_says_when_it_stops_at_its_cap(tmp_path: Path, monkeypatch) -> None:
    """UI-10: 12,000 placed cells in view and 4,000 outlines used to come back with no flag, and the
    toggle read 'outline every cell instance'."""
    gds = make_gds(tmp_path / "a.gds")
    monkeypatch.setattr(gds_view, "MAX_INSTANCES", 2)
    capped = gds_view.window(gds, (0, 0, 49, 6), cells=True)
    assert len(capped["instances"]) == 2 and capped["instancesTruncated"] is True
    assert gds_view.window(gds, (0, 0, 49, 6), cells=False)["instancesTruncated"] is False


def test_the_answer_names_what_cut_it_short(tmp_path: Path) -> None:
    gds = make_gds(tmp_path / "a.gds")
    whole = gds_view.window(gds, (0, 0, 49, 6))
    assert whole["truncated"] is False and whole["limit"] is None
    capped = gds_view.window(gds, (0, 0, 49, 6), max_shapes=3)
    assert capped["truncated"] is True and capped["limit"] == "shapes"


def test_no_layer_at_all_still_answers_the_cells(tmp_path: Path) -> None:
    gds = make_gds(tmp_path / "a.gds")
    cells = gds_view.window(gds, (0, 0, 49, 6), layers=set(), cells=True)
    assert cells["layers"] == [] and len(cells["instances"]) == 3


def make_chip(path: Path) -> Path:
    """A small picture of a whole chip: two pads with large shapes on the last layer, and between
    them a core whose many small shapes are on the first layers."""
    layout = db.Layout()
    layout.dbu = 0.001
    um = lambda value: round(value / layout.dbu)  # noqa: E731
    top, core, pad = (layout.create_cell(name) for name in ("CHIP", "core", "pad"))
    first, second, third, metal = (layout.layer(n, 0) for n in (1, 2, 3, 80))
    for row in range(20):
        for column in range(20):
            x, y = um(column * 4), um(row * 4)
            core.shapes(first).insert(db.Box(x, y, x + um(1), y + um(1)))
            core.shapes(second).insert(db.Box(x, y, x + um(0.2), y + um(0.2)))
    core.shapes(third).insert(db.Box(0, 0, um(1), um(1)))
    for y in range(3):
        pad.shapes(first).insert(db.Box(0, um(y * 30), um(50), um(y * 30 + 10)))
    pad.shapes(metal).insert(db.Box(0, 0, um(60), um(70)))
    top.insert(db.CellInstArray(core.cell_index(), db.Trans(um(100), 0)))
    for x in (0, 200):
        top.insert(db.CellInstArray(pad.cell_index(), db.Trans(um(x), 0)))
    layout.write(str(path))
    return path


def test_a_view_with_too_many_shapes_loses_the_small_ones_and_no_layer(tmp_path: Path) -> None:
    """The first picture of a whole chip showed about half of its pads: the layers that come first
    had used up the shape cap. Now the small shapes are left out, in every layer alike."""
    chip = make_chip(tmp_path / "chip.gds")
    box = (-10, -10, 280, 90)
    whole = gds_view.window(chip, box, min_size_um=0.5)
    assert whole["drawnSizeUm"] is None and whole["truncated"] is False  # 409 shapes: all fit
    view = gds_view.window(chip, box, min_size_um=0.5, max_shapes=50)
    assert view["truncated"] is False and view["limit"] is None
    assert view["minSizeUm"] == 0.5 and view["drawnSizeUm"] == 2.0  # 0.5, 1.0 and then 2.0
    layers = {layer["key"]: layer for layer in view["layers"]}
    assert list(layers) == [layer["key"] for layer in whole["layers"]]  # none is missing
    assert set(layers) == {"1/0", "2/0", "3/0", "80/0"}
    assert len(layers["1/0"]["boxes"]) == 6 and len(layers["80/0"]["boxes"]) == 2  # both pads
    assert sorted(box[0] for box in layers["80/0"]["boxes"]) == [0.0, 200.0]
    # A layer with nothing that large is still named, and says that it has something to show.
    assert layers["2/0"]["boxes"] == [] and layers["2/0"]["skippedSmall"] > 0
    assert view["shapes"] == 8
    only = gds_view.window(chip, box, min_size_um=0.5, max_shapes=50, layers={"1/0"})
    assert [layer["key"] for layer in only["layers"]] == ["1/0"] and only["shapes"] == 6


def test_a_view_that_never_fits_is_still_cut_and_says_so(tmp_path: Path) -> None:
    chip = make_chip(tmp_path / "chip.gds")
    view = gds_view.window(chip, (-10, -10, 280, 90), min_size_um=0.5, max_shapes=5)
    # Eight shapes are as large as the pads: they are more than five at every size that is tried.
    assert view["truncated"] is True and view["limit"] == "shapes" and view["shapes"] == 5
    assert view["drawnSizeUm"] is None


def test_the_second_scan_of_a_full_view_also_ends_when_nobody_waits(
    tmp_path: Path, monkeypatch
) -> None:
    chip = make_chip(tmp_path / "chip.gds")
    monkeypatch.setattr(gds_view, "CHECK_EVERY", 1)
    stop = threading.Event()
    scan = gds_view._coarse

    def leave(*args):
        stop.set()
        return scan(*args)

    monkeypatch.setattr(gds_view, "_coarse", leave)
    with pytest.raises(gds_view.GdsAbandoned):
        gds_view.window(chip, (-10, -10, 280, 90), min_size_um=0.5, max_shapes=50, stop=stop)


def test_a_polygon_with_thousands_of_corners_is_cut_by_the_corner_budget(
        tmp_path: Path, monkeypatch) -> None:
    """The shape cap counts shapes and a GDSII polygon may have 8,191 corners: a tiny file of one
    such polygon arrayed 50 by 50 made 17 MB of JSON, and 120,000 of them would be gigabytes."""
    layout = db.Layout()
    layout.dbu = 0.001
    top, leaf = layout.create_cell("TOP"), layout.create_cell("LEAF")
    layer = layout.layer(68, 20)
    corners = 400  # a many-sided polygon (a circle of 400 corners)
    points = [db.Point(round(1000 * math.cos(2 * math.pi * i / corners)),
                       round(1000 * math.sin(2 * math.pi * i / corners))) for i in range(corners)]
    leaf.shapes(layer).insert(db.Polygon(points))
    for column in range(20):
        for row in range(20):
            top.insert(db.CellInstArray(leaf.cell_index(), db.Trans(column * 3000, row * 3000)))
    path = tmp_path / "round.gds"
    layout.write(str(path))
    monkeypatch.setattr(gds_view, "MAX_VERTICES", 100 * corners)
    answer = gds_view.window(path, (-5, -5, 70, 70))
    drawn = sum(len(ring) // 2 for item in answer["layers"] for polygon in item["polygons"]
                for ring in polygon)
    assert answer["truncated"] is True and answer["limit"] == "vertices"
    # 400 polygons were in view; the answer stops once its corner budget is spent
    assert 0 < answer["shapes"] < 400 and drawn <= 100 * corners


def nested_bomb(path: Path, depth: int) -> Path:
    """A tiny file whose hierarchy flattens to 2**depth shapes (each cell holds two of the one
    below): the stream is a few kilobytes whatever the depth."""
    layout = db.Layout()
    layout.dbu = 0.001
    layer = layout.layer(68, 20)
    cells = [layout.create_cell("C0")]
    cells[0].shapes(layer).insert(db.Box(0, 0, 400, 400))
    for level in range(1, depth + 1):
        cell = layout.create_cell(f"C{level}")
        cell.insert(db.CellInstArray(cells[-1].cell_index(), db.Trans(0, 0)))
        cell.insert(db.CellInstArray(cells[-1].cell_index(), db.Trans(1000 * 2 ** (level // 2), 0)))
        cells.append(cell)
    layout.write(str(path))
    return path


def test_a_nested_layout_cannot_keep_the_scan_busy_for_ever(tmp_path: Path) -> None:
    """Every shape is visited even when it is too small to draw, so the shape budget bounded the
    answer and not the work: a 2 KB file of 16.7 million tiny shapes kept a worker thread busy for
    28 s at a zoomed-out view (and 2**40 shapes would have taken days). The scan now stops at a
    bound of its own and says so."""
    path = nested_bomb(tmp_path / "nested.gds", 21)  # 2,097,152 shapes, about 2 KB
    assert path.stat().st_size < 8_000
    started = time.monotonic()
    answer = gds_view.window(path, (0, 0, 20_000, 1), max_visited=50_000)
    assert time.monotonic() - started < 5
    assert answer["truncated"] is True and answer["limit"] == "work"
    assert 0 < answer["shapes"] <= 50_000 + gds_view.CHECK_EVERY

    # Every shape is smaller than a pixel: the second scan enters no cell, because none holds a
    # shape that large, and the empty picture is the whole truth. The layer is still named.
    started = time.monotonic()
    answer = gds_view.window(path, (0, 0, 20_000, 1), min_size_um=100.0, max_visited=50_000)
    assert time.monotonic() - started < 5
    assert answer["truncated"] is False and answer["drawnSizeUm"] == 200.0
    (layer,) = answer["layers"]
    assert layer["boxes"] == [] and layer["polygons"] == [] and answer["shapes"] == 0
    assert layer["skippedSmall"] > 0

    # Every shape is large enough: the second scan has the same bound as the first one.
    started = time.monotonic()
    answer = gds_view.window(path, (0, 0, 20_000, 1), min_size_um=0.1, max_visited=50_000)
    assert time.monotonic() - started < 5
    assert answer["truncated"] is True and answer["limit"] == "work"
    assert answer["drawnSizeUm"] is None


def test_the_scan_also_stops_at_its_time_limit(tmp_path: Path, monkeypatch) -> None:
    path = nested_bomb(tmp_path / "nested.gds", 21)
    monkeypatch.setattr(gds_view, "CHECK_EVERY", 64)
    started = time.monotonic()
    answer = gds_view.window(path, (0, 0, 20_000, 1), min_size_um=0.1, seconds=0.05)
    assert time.monotonic() - started < 5
    assert answer["truncated"] is True and answer["limit"] == "work"


def test_a_scan_whose_client_has_gone_ends_with_abandoned(tmp_path: Path, monkeypatch) -> None:
    path = nested_bomb(tmp_path / "nested.gds", 21)
    monkeypatch.setattr(gds_view, "CHECK_EVERY", 64)
    gone = threading.Event()
    gone.set()
    with pytest.raises(gds_view.GdsAbandoned):
        gds_view.window(path, (0, 0, 20_000, 1), min_size_um=100.0, stop=gone)


def test_a_layout_of_a_normal_size_is_not_cut_by_the_work_limit(tmp_path: Path) -> None:
    gds = make_gds(tmp_path / "a.gds")
    answer = gds_view.window(gds, (0, 0, 49, 6), min_size_um=0.5)
    assert answer["truncated"] is False and answer["limit"] is None and answer["shapes"] > 0


async def test_windows_are_computed_one_at_a_time(tmp_path: Path, monkeypatch) -> None:
    """UI-09 (daemon half): six stacked windows used to run on six threads at once, each finishing
    at about six times the time of one, so the answer the user waited for came last."""
    gds = make_gds(tmp_path / "a.gds")
    running, peak, order = 0, 0, []
    real = gds_view.window

    def slow(path, bbox, **options):
        nonlocal running, peak
        running += 1
        peak = max(peak, running)
        order.append(bbox[0])
        time.sleep(0.05)
        running -= 1
        return real(path, bbox, **options)

    monkeypatch.setattr(gds_view, "window", slow)
    answers = await asyncio.gather(*(
        gds_view.window_async(gds, (float(index), 0, 10.0 + index, 10.0)) for index in range(6)))
    assert peak == 1 and len(answers) == 6
    assert [answer["windowUm"][0] for answer in answers] == [0.0, 1.0, 2.0, 3.0, 4.0, 5.0]


async def test_a_window_whose_client_left_before_its_turn_is_never_computed(
        tmp_path: Path, monkeypatch) -> None:
    gds = make_gds(tmp_path / "a.gds")
    computed = []
    real = gds_view.window

    def counting(path, bbox, **options):
        computed.append(bbox)
        return real(path, bbox, **options)

    monkeypatch.setattr(gds_view, "window", counting)

    async def gone() -> bool:
        return True

    with pytest.raises(gds_view.GdsAbandoned):
        await gds_view.window_async(gds, (0, 0, 10, 10), disconnected=gone)
    assert computed == []

    async def here() -> bool:
        return False

    answer = await gds_view.window_async(gds, (0, 0, 10, 10), disconnected=here)
    assert answer["shapes"] > 0 and len(computed) == 1


async def test_a_window_being_computed_stops_when_its_client_leaves(
        tmp_path: Path, monkeypatch) -> None:
    """The answer for a view nobody looks at any more must not occupy the only worker: the one the
    next view is waiting behind."""
    path = nested_bomb(tmp_path / "nested.gds", 21)
    monkeypatch.setattr(gds_view, "CHECK_EVERY", 64)
    monkeypatch.setattr(gds_view, "WATCH_SECONDS", 0.02)
    calls = 0

    async def leaves_after_a_moment() -> bool:
        nonlocal calls
        calls += 1
        return calls > 2  # here for the first look (the gate) and one more, then gone

    started = time.monotonic()
    with pytest.raises(gds_view.GdsAbandoned):
        await gds_view.window_async(path, (0, 0, 20_000, 1), disconnected=leaves_after_a_moment,
                                    min_size_um=100.0, seconds=60, max_visited=10**12)
    assert time.monotonic() - started < 10  # not the minute it was allowed


async def test_a_failing_disconnect_probe_does_not_fail_the_window(tmp_path: Path, monkeypatch):
    gds = make_gds(tmp_path / "a.gds")
    monkeypatch.setattr(gds_view, "WATCH_SECONDS", 0.01)
    probes = 0

    async def broken() -> bool:
        nonlocal probes
        probes += 1
        if probes > 1:
            raise RuntimeError("the receive channel is gone")
        return False

    real = gds_view.window

    def slow(path, bbox, **options):
        time.sleep(0.1)  # long enough for the watcher to ask and fail
        return real(path, bbox, **options)

    monkeypatch.setattr(gds_view, "window", slow)
    answer = await gds_view.window_async(gds, (0, 0, 10, 10), disconnected=broken)
    assert answer["shapes"] > 0 and probes >= 2


def test_a_file_larger_than_the_viewer_reads_is_refused_and_not_opened(
        tmp_path: Path, monkeypatch) -> None:
    gds = make_gds(tmp_path / "a.gds")
    monkeypatch.setattr(gds_view, "MAX_FILE_BYTES", 100)
    with pytest.raises(gds_view.GdsError, match="Open it in native KLayout"):
        gds_view.info(gds)
    with pytest.raises(gds_view.GdsError, match="larger than"):
        gds_view.window(gds, (0, 0, 10, 10))


def test_non_finite_and_oversized_windows_are_refused_or_clamped(tmp_path: Path) -> None:
    gds = make_gds(tmp_path / "a.gds")
    for bad in ((0, 0, float("inf"), 10), (float("nan"), 0, 10, 10), (0, 0, 10, True)):
        with pytest.raises(gds_view.GdsError, match="finite"):
            gds_view.window(gds, bad)  # type: ignore[arg-type]
    with pytest.raises(gds_view.GdsError, match="finite"):
        gds_view.window(gds, (0, 0, 10, 10), min_size_um=float("nan"))
    huge = gds_view.window(gds, (-1e30, -1e30, 1e30, 1e30))  # clamped to the stream's own range
    assert huge["shapes"] > 0


def test_bad_requests_and_files_are_refused_clearly(tmp_path: Path) -> None:
    gds = make_gds(tmp_path / "a.gds")
    with pytest.raises(gds_view.GdsError, match="no area"):
        gds_view.window(gds, (5, 5, 5, 9))
    with pytest.raises(gds_view.GdsError, match="no top cell named NOPE"):
        gds_view.info(gds, top="NOPE")
    broken = tmp_path / "broken.gds"
    broken.write_bytes(b"this is not a gds stream at all" * 10)
    with pytest.raises(gds_view.GdsError, match="not a readable GDSII"):
        gds_view.info(broken)
    with pytest.raises(gds_view.GdsError, match="Cannot read"):
        gds_view.info(tmp_path / "missing.gds")


def test_layout_is_cached_until_the_file_changes(tmp_path: Path) -> None:
    gds = make_gds(tmp_path / "a.gds")
    first = gds_view._load(gds)  # noqa: SLF001
    assert gds_view._load(gds) is first  # noqa: SLF001
    make_gds(gds)
    gds.write_bytes(gds.read_bytes() + b"\0\0")  # a different size: not the cached layout
    assert gds_view._load(gds) is not first  # noqa: SLF001


def make_big_chip(path: Path) -> Path:
    """Shapes of every size in cells that are placed very often: 250,000 small ones on the first
    layer, a texted second one, and a third with the large metal. Too many to scan for each view."""
    layout = db.Layout()
    layout.dbu = 0.001
    um = lambda value: round(value / layout.dbu)  # noqa: E731
    top, tile, strap = (layout.create_cell(name) for name in ("CHIP", "tile", "strap"))
    small, label, metal = (layout.layer(n, 0) for n in (1, 2, 80))
    for n in range(5):
        tile.shapes(small).insert(db.Box(um(n), 0, um(n + 0.4), um(0.4)))
    tile.shapes(label).insert(db.Text("a", db.Trans(0, 0)))
    top.insert(db.CellInstArray(tile.cell_index(), db.Trans(), db.Vector(um(10), 0),
                                db.Vector(0, um(10)), 100, 100))
    for n in range(8):
        strap.shapes(metal).insert(db.Box(0, um(n * 10), um(2 ** n), um(n * 10 + 1)))
    strap.shapes(metal).insert(db.Polygon([db.Point(0, um(90)), db.Point(um(20), um(90)),
                                           db.Point(0, um(99))]))
    top.insert(db.CellInstArray(strap.cell_index(), db.Trans(), db.Vector(um(200), 0),
                                db.Vector(0, um(100)), 5, 10))
    layout.write(str(path))
    return path


def stores(chip: Path) -> list:
    known = gds_view._known(gds_view._load(chip))  # noqa: SLF001
    return [value for key, value in known.items() if key[0] == "far"]


def shown(answer: dict) -> dict:
    return {layer["key"]: (sorted(layer["boxes"]), sorted(layer["polygons"]))
            for layer in answer["layers"] if layer["boxes"] or layer["polygons"]}


@pytest.mark.parametrize(("box", "small", "most"), [
    ((-10, -10, 1010, 1010), 1.3, 500), ((-10, -10, 1010, 1010), 1.3, 90),
    ((100, 100, 480, 420), 0.7, 120), ((100, 100, 480, 420), 0.1, 200),
    ((100, 100, 300, 300), 0.1, 3000), ((2, 2, 30, 30), 0.05, 5000),
    ((-10, -10, 1010, 1010), 200.0, 50)])
def test_the_larger_shapes_kept_by_size_give_the_same_picture(
        tmp_path: Path, monkeypatch, box: tuple, small: float, most: int) -> None:
    chip = make_big_chip(tmp_path / "chip.gds")
    scanned = gds_view.window(chip, box, min_size_um=small, max_shapes=most)
    monkeypatch.setattr(gds_view, "FAR_FROM", 1000)
    gds_view._cache.clear()  # noqa: SLF001
    kept = gds_view.window(chip, box, min_size_um=small, max_shapes=most)
    assert any(far.visited for far in stores(chip))
    assert shown(kept) == shown(scanned)
    for name in ("shapes", "truncated", "limit", "drawnSizeUm", "minSizeUm"):
        assert kept[name] == scanned[name], name
    if kept["drawnSizeUm"] is None:  # nothing else is missing: the small ones are counted
        assert ({layer["key"]: layer["skippedSmall"] for layer in kept["layers"]}
                == {layer["key"]: layer["skippedSmall"] for layer in scanned["layers"]})


def test_a_view_of_a_big_chip_does_not_look_for_its_large_shapes_again(
        tmp_path: Path, monkeypatch) -> None:
    """Every turn of the mouse wheel looked through the whole chip: 4.6 s each time for a chip of
    19 million shapes."""
    monkeypatch.setattr(gds_view, "FAR_FROM", 1000)
    chip = make_big_chip(tmp_path / "chip.gds")
    first = gds_view.window(chip, (-10, -10, 1010, 1010), min_size_um=1.3, max_shapes=90)
    monkeypatch.setattr(gds_view, "_coarse", None)  # neither a scan of the cells
    monkeypatch.setattr(gds_view._Far, "add", None)  # nor another search  # noqa: SLF001
    again = gds_view.window(chip, (-10, -10, 1010, 1010), min_size_um=1.3, max_shapes=90)
    assert shown(again) == shown(first) and again["drawnSizeUm"] == first["drawnSizeUm"] is not None
    nearer = gds_view.window(chip, (0, 0, 700, 700), min_size_um=1.3, max_shapes=90)
    assert 0 < nearer["shapes"] <= 90 and len(stores(chip)) == 1  # the smaller ones are not needed


def test_a_changed_file_is_sorted_again(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(gds_view, "FAR_FROM", 1000)
    chip = make_big_chip(tmp_path / "chip.gds")
    assert gds_view.window(chip, (-10, -10, 1010, 1010), min_size_um=1.3)["shapes"] > 5
    layout = db.Layout()
    top = layout.create_cell("NEW")
    top.shapes(layout.layer(80, 0)).insert(db.Box(0, 0, 500_000, 1000))
    layout.write(str(chip))
    answer = gds_view.window(chip, (-10, -10, 1010, 1010), min_size_um=1.3)
    assert shown(answer) == {"80/0": ([[0.0, 0.0, 500.0, 1.0]], [])}


@pytest.mark.parametrize("name", ["FAR_VISITED", "FAR_SHAPES"])
def test_the_search_for_large_shapes_is_bounded_before_it_begins(
        tmp_path: Path, monkeypatch, name: str) -> None:
    """A small file can say 2**40 shapes, so what the search will look at is counted first. With
    less room only larger shapes are kept, and the picture is the same."""
    chip = make_big_chip(tmp_path / "chip.gds")
    box, asked = (-10, -10, 1010, 1010), {"min_size_um": 1.3, "max_shapes": 90}
    scanned = gds_view.window(chip, box, **asked)
    monkeypatch.setattr(gds_view, "FAR_FROM", 1000)
    monkeypatch.setattr(gds_view, name, 460)
    gds_view._cache.clear()  # noqa: SLF001
    assert shown(gds_view.window(chip, box, **asked)) == shown(scanned)
    assert stores(chip) and all(far.visited <= gds_view.FAR_VISITED
                                and sum(far.kept) <= gds_view.FAR_SHAPES for far in stores(chip))
    monkeypatch.setattr(gds_view, name, 1)  # no room at all: the cells are scanned as before
    gds_view._cache.clear()  # noqa: SLF001
    assert shown(gds_view.window(chip, box, **asked)) == shown(scanned)


def test_the_search_for_large_shapes_ends_when_nobody_waits(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(gds_view, "FAR_FROM", 1000)
    monkeypatch.setattr(gds_view, "CHECK_EVERY", 8)
    chip = make_big_chip(tmp_path / "chip.gds")
    box, asked = (-10, -10, 1010, 1010), {"min_size_um": 1.3, "max_shapes": 500}

    class Leaves(threading.Event):
        asked = 0

        def is_set(self) -> bool:
            self.asked += 1
            return self.asked > 5

    with pytest.raises(gds_view.GdsAbandoned):
        gds_view.window(chip, box, stop=Leaves(), **asked)
    again = gds_view.window(chip, box, **asked)  # nothing half done is left behind
    gds_view._cache.clear()  # noqa: SLF001
    assert shown(gds_view.window(chip, box, **asked)) == shown(again) and again["shapes"] > 100


def test_the_count_of_the_smaller_shapes_ends_when_nobody_waits_and_at_a_limit(
        tmp_path: Path, monkeypatch) -> None:
    """The number is a note beside the picture. In a large array it took two minutes, also for a
    window that had been closed."""
    monkeypatch.setattr(gds_view, "FAR_FROM", 1000)
    monkeypatch.setattr(gds_view, "CHECK_EVERY", 8)
    chip = make_big_chip(tmp_path / "chip.gds")
    box, asked = (100, 100, 900, 900), {"min_size_um": 1.0, "max_shapes": 20_000}
    gds_view.window(chip, box, **asked)
    stop, searches, last = threading.Event(), [], None

    def watched(search):
        def one(*args, **options):
            found = search(*args, **options)
            searches.append(search)
            if len(searches) == last:
                stop.set()
            return found
        return one

    monkeypatch.setattr(gds_view._Far, "view", watched(gds_view._Far.view))  # noqa: SLF001
    monkeypatch.setattr(gds_view, "_coarse", watched(gds_view._coarse))  # noqa: SLF001
    whole = gds_view.window(chip, box, **asked)
    small = {layer["key"]: layer["skippedSmall"] for layer in whole["layers"]}
    assert whole["drawnSizeUm"] is None and small["1/0"] > 30_000
    assert not any("skippedMore" in layer for layer in whole["layers"])
    last = len(searches)
    searches.clear()  # the window leaves when only the count is left
    with pytest.raises(gds_view.GdsAbandoned):
        gds_view.window(chip, box, stop=stop, **asked)
    monkeypatch.setattr(gds_view, "SMALL_EACH", 700)
    monkeypatch.setattr(gds_view, "SMALL_COUNTED", 1000)
    some = gds_view.window(chip, box, **asked)
    assert shown(some) == shown(whole) and some["truncated"] is False
    [first] = [layer for layer in some["layers"] if layer["key"] == "1/0"]
    assert (first["skippedSmall"], first["skippedMore"]) == (1000, True)
    # The layers after it have a share of their own: none of them only says "at least 1".
    assert all(layer["skippedSmall"] in (700, small[layer["key"]]) for layer in some["layers"]
               if layer is not first)


async def test_the_nearer_views_of_a_big_chip_are_prepared_while_the_first_is_looked_at(
        tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(gds_view, "FAR_FROM", 1000)
    chip = make_big_chip(tmp_path / "chip.gds")
    box, asked = (-10, -10, 1010, 1010), {"min_size_um": 1.3, "max_shapes": 90}
    await gds_view.window_async(chip, box, **asked)
    assert len(stores(chip)) == 1
    await gds_view._preparing[chip]  # noqa: SLF001
    assert not gds_view._preparing and len(stores(chip)) == 2  # noqa: SLF001
    monkeypatch.setattr(gds_view._Far, "add", None)  # noqa: SLF001
    near = await gds_view.window_async(
        chip, (100, 100, 480, 420), min_size_um=0.7, max_shapes=120)
    assert near["shapes"] > 0
    await gds_view._preparing[chip]  # nothing is left to do  # noqa: SLF001


async def test_preparing_ends_quietly_when_the_file_is_gone(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(gds_view, "FAR_FROM", 1000)
    chip = make_big_chip(tmp_path / "chip.gds")
    await gds_view.window_async(chip, (-10, -10, 1010, 1010), min_size_um=1.3, max_shapes=90)
    chip.unlink()
    await gds_view._preparing[chip]  # noqa: SLF001
    assert not gds_view._preparing  # noqa: SLF001
