"""A vector window onto a real GDSII file, for the IDE's layout viewer.

The viewer shows the polygons the file contains, read with the ``klayout`` Python package
(the same geometry engine the microfabrication workspace uses). It is not a second layout
editor and not a rendering of a different file: every shape returned comes from the GDS the
build wrote. A request names a window in micrometres and the smallest feature worth drawing
at the viewer's zoom; the answer is the flattened shapes touching that window, boxes kept
apart from general polygons so the common case stays small, capped so a huge chip cannot
produce an unbounded response. When the cap is hit the answer says so, and the viewer asks
the user to zoom in.

Layer names and colours come from the selected PDK's own KLayout layer-properties file
when the caller supplies its text, so a layer is called what the foundry calls it.
"""

from __future__ import annotations

import asyncio
import colorsys
import contextlib
import math
import re
import time
import xml.etree.ElementTree as ET
from collections.abc import Awaitable, Callable
from pathlib import Path
from threading import Event, Lock
from typing import Any

import klayout.db as db

MAX_SHAPES = 250_000
DEFAULT_SHAPES = 120_000
# Polygon corners one answer may carry. The shape cap counts shapes, and a GDSII polygon may have
# 8,191 corners: a tiny file of one such polygon arrayed 50 by 50 made a 0.2 s request that built
# 17 MB of JSON, and 120,000 of them would be gigabytes.
MAX_VERTICES = 2_000_000
# The work one answer may do, which the caps above (on what is returned) do not bound: a shape
# skipped as too small to draw is still visited. A 2 KB file whose hierarchy flattens to 16.7
# million tiny shapes kept one worker thread busy for 28 s at a zoomed-out view, and a file can
# say 2**40. Past either limit the scan stops and the answer says so (``limit`` is "work").
MAX_VISITED = 8_000_000
WINDOW_SECONDS = 8.0
CHECK_EVERY = 8192  # shapes between looks at the clock and at the "client has gone" flag
# A whole chip seen at once holds more shapes than one answer may carry, and the layer that comes
# first would use up the cap alone: half of the pads were missing in the picture. The scan then
# starts again and leaves out the smaller shapes, up to this many times the size that was asked for.
COARSEST = 64
# A finished chip has tens of millions of shapes, and one view of it shows the 120,000 largest at
# most. Above FAR_FROM shapes the larger ones are looked for once and kept by size (``_Far``), so
# that a turn of the mouse wheel does not walk through the whole chip again. FAR_VISITED shapes at
# most are looked at for that, and FAR_SHAPES at most are kept (some 100 MB). The smallest that is
# kept is one part in FAR_PART of the longer side of the chip: about a pixel of the whole picture.
# A view of the whole chip is content with the first part, which is found in half of the time.
FAR_FROM = 400_000
FAR_VISITED = 6_000_000
FAR_SHAPES = 1_000_000
FAR_PART = (250, 1000)
FAR_BANDS = 11
# What a view may spend on the shapes that are smaller than those before it shows it without them.
FINE_VISITED = 2_000_000
FINE_SECONDS = 3.0
SMALL_COUNTED = 2_000_000  # the count of what is too small is a note: it ends there, in a second
SMALL_EACH = 20_000  # but every layer is counted this far, so that none only says "at least 1"
WATCH_SECONDS = 0.25  # how often a running window asks whether its client is still there
MAX_INSTANCES = 4_000
COUNT_LIMIT_BYTES = 150 * 1024 * 1024  # above this, per-layer shape counts are skipped
# KLayout holds the whole layout in memory, several times the size of the file. A layout this
# large is opened in native KLayout, which is built for it, not read into the daemon.
MAX_FILE_BYTES = 512 * 1024 * 1024
CACHE_SIZE = 2


class GdsError(ValueError):
    pass


class GdsAbandoned(GdsError):
    """The client that asked for a window went away before it was computed."""


# The stamp of a file, its layout, and what was found out about it (``_known``).
_cache: dict[str, tuple[tuple[int, int], db.Layout, dict[Any, Any]]] = {}
_order: list[str] = []
_lock = Lock()


def _load(path: Path) -> db.Layout:
    """The layout of a GDS file, kept in memory while the viewer pans and zooms."""
    try:
        stat = path.stat()
    except OSError as error:
        raise GdsError(f"Cannot read {path.name}: {error}") from error
    if stat.st_size > MAX_FILE_BYTES:
        raise GdsError(
            f"{path.name} is {stat.st_size / (1024 * 1024):.0f} MB, larger than the "
            f"{MAX_FILE_BYTES // (1024 * 1024)} MB the in-IDE viewer reads. Open it in native "
            "KLayout.")
    key = str(path)
    stamp = (stat.st_mtime_ns, stat.st_size)
    with _lock:
        cached = _cache.get(key)
        if cached and cached[0] == stamp:
            return cached[1]
        layout = db.Layout()
        try:
            layout.read(str(path))
        except RuntimeError as error:  # klayout raises RuntimeError for malformed streams
            raise GdsError(f"{path.name} is not a readable GDSII file: {error}") from error
        _cache[key] = (stamp, layout, {})
        if key in _order:
            _order.remove(key)
        _order.append(key)
        while len(_order) > CACHE_SIZE:
            _cache.pop(_order.pop(0), None)
        return layout


def _known(layout: db.Layout) -> dict[Any, Any]:
    """Room for what was found out about a layout. It goes when the file changes."""
    with _lock:
        return next((known for _, held, known in _cache.values() if held is layout), {})


def _top(layout: db.Layout, name: str | None) -> db.Cell:
    tops = list(layout.top_cells())
    if not tops:
        raise GdsError("The file has no cells")
    if name:
        match = next((cell for cell in tops if cell.name == name), None)
        if match is None:
            raise GdsError(f"The file has no top cell named {name}")
        return match
    return max(tops, key=lambda cell: cell.bbox().area())


def parse_lyp(text: str) -> dict[str, dict[str, Any]]:
    """KLayout layer-properties XML -> {"layer/datatype": {name, color, visible}}. Entries
    without a plain ``layer/datatype`` source (groups, expressions) are skipped. A name can stand
    in the source, before the numbers: the style of the GF180MCU kit has all its names there."""
    try:
        root = ET.fromstring(text)
    except ET.ParseError as error:
        raise GdsError(f"Layer properties are not valid XML: {error}") from error
    result: dict[str, dict[str, Any]] = {}
    for props in root.iter("properties"):
        source = (props.findtext("source") or "").strip()
        match = re.fullmatch(r"(?:(.*)\s)?(\d+)/(\d+)(?:@\d+)?", source)
        if not match:
            continue
        key = f"{match[2]}/{match[3]}"
        if key in result:
            continue
        name = (props.findtext("name") or "").strip()
        name = re.sub(r"(?:^|\s*-\s*|\s+)\d+/\d+(?:@\d+)?$", "", name)
        name = name or (match[1] or "").strip() or key
        color = (props.findtext("fill-color") or props.findtext("frame-color") or "").strip()
        result[key] = {"name": name, "color": color if re.fullmatch(r"#[0-9a-fA-F]{6}", color)
                       else fallback_color(int(match[2]), int(match[3])),
                       "visible": (props.findtext("visible") or "true").strip() != "false"}
    return result


def fallback_color(layer: int, datatype: int) -> str:
    """A stable, distinguishable colour for a layer the palette does not name."""
    hue = ((layer * 47 + datatype * 13) % 360) / 360
    red, green, blue = colorsys.hls_to_rgb(hue, 0.55, 0.65)
    return f"#{int(red * 255):02x}{int(green * 255):02x}{int(blue * 255):02x}"


def info(path: Path, *, top: str | None = None, palette: dict[str, dict[str, Any]] | None = None,
         note: str | None = None) -> dict[str, Any]:
    """``note``: where the layer names come from, or why there are none (``gds_palette``)."""
    layout = _load(path)
    cell = _top(layout, top)
    bbox = cell.dbbox()
    count_shapes = path.stat().st_size <= COUNT_LIMIT_BYTES
    layers = []
    for index in layout.layer_indexes():
        layer = layout.get_info(index)
        key = f"{layer.layer}/{layer.datatype}"
        count = (db.Region(cell.begin_shapes_rec(index)).count() if count_shapes
                 else None)
        if count == 0:
            continue
        meta = (palette or {}).get(key) or {}
        layers.append({"layer": layer.layer, "datatype": layer.datatype, "key": key,
                       "name": meta.get("name") or layer.name or key,
                       "color": meta.get("color") or fallback_color(layer.layer,
                                                                    layer.datatype),
                       "shapes": count})
    layers.sort(key=lambda item: (item["layer"], item["datatype"]))
    return {"file": path.name, "bytes": path.stat().st_size, "top": cell.name,
            "topCells": [c.name for c in layout.top_cells()], "dbuUm": layout.dbu,
            "cells": layout.cells(), "bboxUm": [bbox.left, bbox.bottom, bbox.right, bbox.top],
            "layers": layers, "palette": "pdk" if palette else "generated",
            **({"paletteNote": note} if note else {})}


def window(path: Path, bbox_um: tuple[float, float, float, float], *,
           top: str | None = None, min_size_um: float = 0.0,
           max_shapes: int = DEFAULT_SHAPES, layers: set[str] | None = None,
           cells: bool = False, stop: Event | None = None,
           seconds: float | None = None, max_visited: int | None = None) -> dict[str, Any]:
    """Flattened shapes touching ``bbox_um`` (x0, y0, x1, y1 in µm).

    ``cells`` also lists the instances of the top cell that touch the window (at most
    ``MAX_INSTANCES``; ``instancesTruncated`` says when there were more). They are only found
    when asked for: the viewer draws outlines on request, and walking every instance of a
    design of 100,000 cells took 70 ms of every pan.

    The answer is bounded in what it returns (``max_shapes``, ``MAX_VERTICES``) and in the work it
    does (``max_visited`` shapes examined, ``seconds`` of the clock): when a bound is reached the
    scan stops, ``truncated`` is true and ``limit`` says which one ("shapes", "vertices" or "work").
    Before that it tries to leave out small shapes instead of whole layers: when ``min_size_um``
    is given and a bound is reached, the view is scanned again for larger shapes only, and
    ``drawnSizeUm`` says from which size on (None when nothing more was left out). A big chip has
    its larger shapes ready (``_Far``) and is not scanned for them.
    ``stop`` is set by the caller when nobody waits for the answer any more; the scan then ends
    with ``GdsAbandoned``."""
    for value in (*bbox_um, min_size_um):
        if (isinstance(value, bool) or not isinstance(value, int | float)
                or not math.isfinite(value)):
            raise GdsError("The window is not a finite rectangle")
    if not (bbox_um[2] > bbox_um[0] and bbox_um[3] > bbox_um[1]):
        raise GdsError("The window has no area")
    max_shapes = max(1, min(max_shapes, MAX_SHAPES))
    seconds = WINDOW_SECONDS if seconds is None else seconds
    max_visited = MAX_VISITED if max_visited is None else max_visited
    layout = _load(path)
    cell = _top(layout, top)
    dbu = layout.dbu
    scale = 1 / dbu
    reach = (2 ** 31 - 2) * dbu  # the stream's own coordinate range: a window beyond it is clamped
    x0, y0, x1, y1 = (max(-reach, min(reach, value)) for value in bbox_um)
    box = db.Box(int(x0 * scale), int(y0 * scale), int(x1 * scale) + 1, int(y1 * scale) + 1)
    min_dbu = int(min_size_um * scale)
    budget = max_shapes
    vertices = MAX_VERTICES
    truncated = False
    limit: str | None = None
    drawn_dbu: int | None = None
    visited = 0
    started = time.monotonic()
    result_layers = []

    def um(value: int) -> float:
        return round(value * dbu, 4)

    def entry(info_: db.LayerInfo, skipped_small: int) -> dict[str, Any]:
        return {"key": f"{info_.layer}/{info_.datatype}", "layer": info_.layer,
                "datatype": info_.datatype, "boxes": [], "polygons": [],
                "skippedSmall": skipped_small}

    wanted = [index for index, one in ((i, layout.get_info(i)) for i in layout.layer_indexes())
              if layers is None or f"{one.layer}/{one.datatype}" in layers]
    chosen = (_far_view(layout, cell, box, layers, wanted, min_dbu, max_shapes, stop)
              if min_dbu else None)
    for index in layout.layer_indexes() if chosen is None else ():
        info_ = layout.get_info(index)
        key = f"{info_.layer}/{info_.datatype}"
        if layers is not None and key not in layers:
            continue
        boxes: list[list[float]] = []
        polygons: list[list[list[float]]] = []
        skipped_small = 0
        for polygon in db.Region(cell.begin_shapes_rec_touching(index, box)).each():
            visited += 1
            if visited % CHECK_EVERY == 0:
                if stop is not None and stop.is_set():
                    raise GdsAbandoned("Nobody is waiting for this window any more")
                if visited > max_visited or time.monotonic() - started > seconds:
                    truncated, limit = True, "work"
                    break
            shape_box = polygon.bbox()
            if min_dbu and max(shape_box.width(), shape_box.height()) < min_dbu:
                skipped_small += 1
                continue
            if budget <= 0:
                truncated, limit = True, "shapes"
                break
            if polygon.is_box():
                budget -= 1
                boxes.append([um(shape_box.left), um(shape_box.bottom), um(shape_box.right),
                              um(shape_box.top)])
            else:
                corners = polygon.num_points_hull()
                if corners > vertices:
                    truncated, limit = True, "vertices"
                    break
                budget -= 1
                vertices -= corners
                # GDSII has no holes: a polygon with one is stored as a "keyhole" hull, which
                # the viewer's even-odd fill leaves empty, so the hull ring is the whole shape.
                polygons.append([[c for point in polygon.each_point_hull()
                                  for c in (um(point.x), um(point.y))]])
        # A layer whose shapes were all too small is returned with empty lists: leaving it out
        # would drop its count, and shown alone it would look like an empty layer.
        if boxes or polygons or skipped_small:
            result_layers.append(entry(info_, skipped_small) | {"boxes": boxes,
                                                                "polygons": polygons})
        if truncated:
            break
    if truncated and min_dbu:
        chosen = _coarse(layout, cell, box, layers, min_dbu, max_shapes, stop, seconds,
                         max_visited)
    if chosen is not None:
        found, size_dbu, more_small = chosen
        # An answer holds up to four million numbers. In a grid of whole parts of a micrometre a
        # division gives the same as ``um`` in a third of the time.
        parts = round(scale)
        plain = parts <= 10_000 and math.isclose(parts * dbu, 1, rel_tol=1e-9)
        drawn_dbu = None if size_dbu == min_dbu else size_dbu
        truncated, limit, result_layers = False, None, []
        for index, shapes, skipped_small in found:
            one = entry(layout.get_info(index), skipped_small)
            if index in more_small:
                one["skippedMore"] = True  # there are at least that many
            for _, shape in shapes:
                box_ = isinstance(shape, db.Box)
                ring = ((shape.left, shape.bottom, shape.right, shape.top) if box_ else
                        [c for point in shape.each_point_hull() for c in (point.x, point.y)])
                ring = [c / parts for c in ring] if plain else [um(c) for c in ring]
                one["boxes" if box_ else "polygons"].append(ring if box_ else [ring])
            result_layers.append(one)
        budget = max_shapes - sum(len(shapes) for _, shapes, _ in found)
    instances: list[dict[str, Any]] = []
    instances_truncated = False
    if cells:
        # The layout's own spatial index finds the instances in the window: it does not walk the
        # others. (An arrayed instance is one entry whose box covers the array.)
        for instance in cell.each_touching_inst(box):
            if len(instances) >= MAX_INSTANCES:
                instances_truncated = True
                break
            shape_box = instance.dbbox()
            instances.append({"cell": instance.cell.name,
                              "bbox": [round(shape_box.left, 4), round(shape_box.bottom, 4),
                                       round(shape_box.right, 4), round(shape_box.top, 4)]})
    return {"windowUm": list(bbox_um), "minSizeUm": min_size_um, "layers": result_layers,
            "shapes": max_shapes - budget, "truncated": truncated,
            # Larger than minSizeUm: the view held too much, and it has shapes from this size on.
            "drawnSizeUm": None if drawn_dbu is None else round(drawn_dbu * dbu, 4),
            # Why the scan stopped early: "shapes" (the shape budget), "vertices" (the corner
            # budget) or "work" (too many shapes to examine in time); None when it did not.
            "limit": limit, "instances": instances, "instancesTruncated": instances_truncated}


# (layer, [(size, shape)], how many smaller ones) for each layer, the size from which on, and the
# layers that have more smaller ones than were counted.
_Chosen = tuple[list[tuple[int, list[tuple[int, Any]], int]], int, set[int]]


def prepare(path: Path, *, top: str | None = None, layers: set[str] | None = None) -> bool:
    """Sorts one layer more of a big layout that is being looked at, for the nearer views to come.
    False: nothing is left to do."""
    layout = _load(path)
    cell, known = _top(layout, top), _known(layout)
    key = ("far", cell.cell_index(), FAR_PART[-1])
    if ("far", cell.cell_index(), FAR_PART[0]) not in known:
        return False
    far = known[key] = known.get(key) or _Far(layout, cell, FAR_PART[-1])
    for index in layout.layer_indexes():
        one = layout.get_info(index)
        if index not in far.layers and (layers is None or f"{one.layer}/{one.datatype}" in layers):
            return far.add(index)
    return False


def _coarse(layout: db.Layout, cell: db.Cell, box: db.Box, layers: set[str] | None, min_dbu: int,
            max_shapes: int, stop: Event | None, seconds: float, max_visited: int,
            first: int | None = None, last: int | None = None) -> _Chosen | None:
    """The shapes of a window that holds too many: the largest ones of every layer.

    Whenever the shapes found so far pass a bound, the size from which a shape counts doubles and
    the smaller ones are dropped again, in all layers alike. A cell with nothing that large on a
    layer is not entered, which is what makes a chip with twenty million shapes bearable. Returns
    (layer, [(size, shape)], skipped) per layer and that size, or None when a bound holds even at
    COARSEST times the size that was asked for. ``first`` and ``last`` are other sizes to begin and
    to end with."""
    size, started, visited = first or min_dbu * 2, time.monotonic(), 0
    last = last or min_dbu * COARSEST
    found: list[tuple[int, list[tuple[int, Any]], int]] = []
    count = corners = 0
    for index in layout.layer_indexes():
        info_ = layout.get_info(index)
        if layers is not None and f"{info_.layer}/{info_.datatype}" not in layers:
            continue
        largest = _largest_shapes(layout, index)
        shapes: list[tuple[int, Any]] = []
        skipped_small = 0
        scan = cell.begin_shapes_rec_touching(index, box)
        scan.unselect_cells([inner for inner, most in largest.items()
                             if most < size and inner != cell.cell_index()])
        for polygon in db.Region(scan).each():
            visited += 1
            if visited % CHECK_EVERY == 0:
                if stop is not None and stop.is_set():
                    raise GdsAbandoned("Nobody is waiting for this window any more")
                if visited > max_visited or time.monotonic() - started > seconds:
                    return None
            shape_box = polygon.bbox()
            across = max(shape_box.width(), shape_box.height())
            if across < size:
                skipped_small += 1
                continue
            is_box = polygon.is_box()
            shapes.append((across, shape_box if is_box else polygon))
            count += 1
            corners += 0 if is_box else polygon.num_points_hull()
            while count > max_shapes or corners > MAX_VERTICES:
                size *= 2
                if size > last:
                    return None
                found = [(i, [one for one in kept if one[0] >= size],
                          skipped + sum(one[0] < size for one in kept))
                         for i, kept, skipped in found]
                skipped_small += sum(one[0] < size for one in shapes)
                shapes = [one for one in shapes if one[0] >= size]
                everything = [one for _, kept, _ in found for one in kept] + shapes
                count = len(everything)
                corners = sum(0 if isinstance(one, db.Box) else one.num_points_hull()
                              for _, one in everything)
        if shapes or skipped_small or largest[cell.cell_index()] > 0:
            found.append((index, shapes, max(1, skipped_small) if not shapes else skipped_small))
    return found, size, set()


def _largest_shapes(layout: db.Layout, index: int) -> dict[int, int]:
    """For every cell the size of the largest shape on this layer in it and in the cells below.
    It is looked for once in a file: it took a second of every view of a whole chip."""
    known = _known(layout)
    if ("largest", index) in known:
        return known["largest", index]
    largest: dict[int, int] = {}
    for cell_index in layout.each_cell_bottom_up():
        cell = layout.cell(cell_index)
        most = max((largest[child] for child in cell.each_child_cell()), default=0)
        around = cell.bbox(index)
        if not around.empty() and max(around.width(), around.height()) > most:
            for shape in cell.shapes(index).each():
                shape_box = shape.bbox()
                most = max(most, shape_box.width(), shape_box.height())
        largest[cell_index] = most
    known["largest", index] = largest
    return largest


def _placed(layout: db.Layout, cell: db.Cell) -> dict[int, int]:
    """How often each cell stands in this one, counted through all the cells between."""
    known, key = _known(layout), ("placed", cell.cell_index())
    if key not in known:
        placed = {cell.cell_index(): 1}
        for index in layout.each_cell_top_down():
            times = placed.get(index, 0)
            for one in layout.cell(index).each_inst() if times else ():
                placed[one.cell_index] = (placed.get(one.cell_index, 0)
                                          + times * max(1, one.na) * max(1, one.nb))
        known[key] = placed
    return known[key]


class _Far:
    """The larger shapes of a big layout, without its cells and sorted by size.

    Band n holds the shapes from ``unit * 2**n`` on, up to the next band. ``low`` is the lowest band
    that is whole. A layer is added when a view first asks for it. How many shapes that looks at is
    counted beforehand, from the cells and how often each is placed: a small file can say 2**40."""

    def __init__(self, layout: db.Layout, cell: db.Cell, part: int) -> None:
        self.layout, self.cell = layout, cell
        around = cell.bbox()
        self.unit = max(1, max(around.width(), around.height()) // part)
        self.low, self.visited, self.kept = 0, 0, [0] * FAR_BANDS
        self.flat = db.Layout()
        self.bands = [self.flat.create_cell(f"BAND{n}") for n in range(FAR_BANDS)]
        self.layers: dict[int, int] = {}
        self.placed = _placed(layout, cell)

    @property
    def size(self) -> int:
        """Every shape that is at least this large is in the bands."""
        return self.unit << self.low

    def _raise(self) -> None:
        self.bands[self.low].clear_shapes()
        self.kept[self.low] = 0
        self.low += 1

    def add(self, index: int, stop: Event | None = None) -> bool:
        """The shapes of one layer. False: there are too many to look at them all."""
        if self.low >= FAR_BANDS:
            return False
        largest = _largest_shapes(self.layout, index)
        while True:
            if self.low >= FAR_BANDS:
                return False
            visits = sum(times * self.layout.cell(one).shapes(index).size()
                         for one, times in self.placed.items() if largest[one] >= self.size)
            if self.visited + visits <= FAR_VISITED:
                break
            self._raise()
        layer = self.flat.insert_layer(self.layout.get_info(index))
        into = [band.shapes(layer) for band in self.bands]
        scan = self.cell.begin_shapes_rec(index)
        scan.unselect_cells([one for one, most in largest.items()
                             if most < self.size and one != self.cell.cell_index()])
        low, unit, top = self.low, self.unit, FAR_BANDS - 1
        for n, polygon in enumerate(db.Region(scan).each() if visits else ()):
            if n % CHECK_EVERY == 0 and stop is not None and stop.is_set():
                self.flat.delete_layer(layer)
                raise GdsAbandoned("Nobody is waiting for this window any more")
            around = polygon.bbox()
            band = min((max(around.width(), around.height()) // unit).bit_length() - 1, top)
            if band >= low:
                into[band].insert(around if polygon.is_box() else polygon)
        self.visited += visits
        self.layers[index] = layer
        self.kept = [kept + shapes.size() for kept, shapes in zip(self.kept, into, strict=True)]
        while self.low < FAR_BANDS and sum(self.kept) > FAR_SHAPES:
            self._raise()
        return self.low < FAR_BANDS

    def view(self, wanted: list[int], box: db.Box, min_dbu: int, max_shapes: int,
             stop: Event | None) -> tuple[list[tuple[int, int, Any]], int, int] | None:
        """From the largest band down as many shapes as one answer may carry: (layer, size, shape),
        the size from which on they are all there, and the smallest size this can answer. The sizes
        are ``min_dbu`` and its doubles, as in ``_coarse``."""
        floor = min_dbu
        while floor < self.size:
            floor *= 2
        drawn: list[tuple[int, int, Any]] = []
        smaller: list[tuple[int, int, Any]] = []
        reached, corners = None, 0
        for n in range(FAR_BANDS - 1, self.low - 1, -1):
            size = floor
            while size < self.unit << n:
                size *= 2
            if n + 1 < FAR_BANDS and size >= self.unit << n + 1:
                break  # the band holds only what is smaller than the smallest size
            if stop is not None and stop.is_set():
                raise GdsAbandoned("Nobody is waiting for this window any more")
            more, smaller = smaller, []
            for index in wanted:
                for shape in self.bands[n].shapes(self.layers[index]).each_touching(box):
                    around = shape.bbox()
                    across = max(around.width(), around.height())
                    # What the next size would show; when that is too much already, it is not kept.
                    into = more if across >= size else smaller
                    if into is smaller and len(drawn) + len(more) + len(smaller) > max_shapes:
                        continue
                    if not shape.is_box():
                        around = shape.polygon
                        corners += around.num_points_hull()
                    into.append((index, across, around))
                if len(drawn) + len(more) > max_shapes or corners > MAX_VERTICES:
                    return (drawn, reached, floor) if reached else None
            drawn += more
            reached = size
        return (drawn, reached, floor) if reached else None


def _far_view(layout: db.Layout, cell: db.Cell, box: db.Box, layers: set[str] | None,
              wanted: list[int], min_dbu: int, max_shapes: int, stop: Event | None,
              ) -> _Chosen | None:
    """The view of a big layout from the shapes that were sorted by size, as ``_coarse`` gives it;
    the size is ``min_dbu`` when nothing is missing. None: this layout or this view needs the scan
    of its cells."""
    known, top = _known(layout), cell.cell_index()
    if ("many", top) not in known:
        known["many", top] = sum(db.Region(cell.begin_shapes_rec(index)).count()
                                 for index in layout.layer_indexes())
    if known["many", top] <= FAR_FROM:
        return None
    seen = None
    for part in FAR_PART:
        far = known.get(("far", top, part)) or _Far(layout, cell, part)
        known["far", top, part] = far
        for index in wanted:
            if index not in far.layers and not far.add(index, stop):
                return None
        seen = far.view(wanted, box, min_dbu, max_shapes, stop) if any(far.kept) else None
        if seen is None or seen[1] > seen[2] or seen[2] == min_dbu:
            break  # full, or nothing smaller was asked for: the smaller shapes change nothing
    if seen is None or seen[1] > min_dbu * COARSEST:
        return None
    drawn, size, floor = seen
    if size == floor > min_dbu:  # there is room for smaller ones: they are looked for in the cells
        fine = _coarse(layout, cell, box, layers, min_dbu, max_shapes, stop, FINE_SECONDS,
                       FINE_VISITED, first=min_dbu, last=floor // 2)
        if fine is not None and fine[1] > min_dbu:
            return fine
        if fine is not None:
            drawn = [(index, *one) for index, shapes, _ in fine[0] for one in shapes]
            size = min_dbu
    kept: dict[int, list[tuple[int, Any]]] = {index: [] for index in wanted}
    for index, across, shape in drawn:
        kept[index].append((across, shape))
    found, cut, left = [], set(), SMALL_COUNTED
    whole = cell.bbox().inside(box)
    for index, shapes in kept.items():
        if size > min_dbu:
            small = int(not shapes and _largest_shapes(layout, index)[cell.cell_index()] > 0)
        else:  # nothing else is missing: how many are too small to be seen is counted
            scan = (cell.begin_shapes_rec(index) if whole else
                    cell.begin_shapes_rec_touching(index, box))
            scan.shape_flags = db.Shapes.SRegions  # no texts
            if whole:  # KLayout adds up the cells for this
                small = db.Region(scan).count() - len(shapes)
            else:
                most = len(shapes) + max(SMALL_EACH, left)
                small = _count(scan, most, stop) - len(shapes)
                left -= small
                if small + len(shapes) == most:
                    cut.add(index)
        if shapes or small:
            found.append((index, shapes, small))
    return found, size, cut


def _count(scan: db.RecursiveShapeIterator, most: int, stop: Event | None) -> int:
    count = 0
    for count, _ in enumerate(scan.each(), 1):
        if count % CHECK_EVERY == 0 and stop is not None and stop.is_set():
            raise GdsAbandoned("Nobody is waiting for this window any more")
        if count == most:
            break
    return count


# One window is computed at a time (see window_async). The lock belongs to the event loop that
# first used it: tests and the daemon each run their own loop.
_gate_state: tuple[asyncio.AbstractEventLoop, asyncio.Lock] | None = None


def _gate() -> asyncio.Lock:
    global _gate_state
    loop = asyncio.get_running_loop()
    if _gate_state is None or _gate_state[0] is not loop:
        _gate_state = (loop, asyncio.Lock())
    return _gate_state[1]


async def _watch(disconnected: Callable[[], Awaitable[bool]], stop: Event) -> None:
    """Set ``stop`` as soon as the client of a running window has gone."""
    while not stop.is_set():
        await asyncio.sleep(WATCH_SECONDS)
        try:
            gone = await disconnected()
        except Exception:  # noqa: BLE001 - a watcher that fails must never fail the window
            return
        if gone:
            stop.set()


_preparing: dict[Path, asyncio.Task[None]] = {}


async def _prepare(path: Path, options: dict[str, Any]) -> None:
    """The person looks at the first picture for some seconds: that time is used. The gate is free
    after each layer, so a view that is asked for meanwhile waits for one layer at most."""
    try:
        more = True
        while more:
            async with _gate():
                more = await asyncio.to_thread(prepare, path, **options)
    except GdsError:
        pass  # the next view says what is wrong with the file
    finally:
        _preparing.pop(path, None)


async def window_async(path: Path, bbox_um: tuple[float, float, float, float], *,
                       disconnected: Callable[[], Awaitable[bool]] | None = None,
                       **options: Any) -> dict[str, Any]:
    """``window`` on a worker thread, one at a time.

    The viewer asks again at every pause while the user zooms or pans, and every ask used to start
    a thread of its own: six stacked requests on a 46 MB layout finished between 4.1 and 5.7 s
    each (0.9 s alone), so the answer the user waited for came last. Requests now queue behind
    one another; one whose client has already gone (the viewer aborts a request it no longer
    wants) is dropped when its turn comes, and one that is being computed when its client goes is
    stopped within a fraction of a second instead of being finished for nobody."""
    async with _gate():
        if disconnected is not None and await disconnected():
            raise GdsAbandoned("The client closed the request before it was computed")
        stop = Event()
        watcher = asyncio.create_task(_watch(disconnected, stop)) if disconnected else None
        try:
            answer = await asyncio.to_thread(window, path, bbox_um, stop=stop, **options)
            if answer["layers"] and path not in _preparing:
                _preparing[path] = asyncio.create_task(_prepare(
                    path, {name: options[name] for name in ("top", "layers") if name in options}))
            return answer
        finally:
            stop.set()
            if watcher is not None:
                watcher.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await watcher
