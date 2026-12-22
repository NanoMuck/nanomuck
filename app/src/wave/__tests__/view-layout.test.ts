import { describe, expect, it } from "vitest";
import { hitTest, type HitContext } from "../view/hit";
import {
  BUS_SHAPE, DEFAULT_ROW_HEIGHT, OVERVIEW_HEIGHT, RULER_HEIGHT, SCALAR_SHAPE, clampScroll, contentHeight, layoutRows, maxScroll, rowAtY, rowBox,
  rowsViewport, scrollToRow, shapeBand, visibleRows, type PaneGeometry,
} from "../view/layout";
import {
  SNAP_PX, addMarker, cursorsFromView, cursorsToView, markersFromView, markersToView, moveMarker, nearestMarker, nearestTick, removeMarker,
  renameMarker, snapToChange,
} from "../view/markers";
import { LIMITS } from "../parse/limits";
import type { Store } from "../model/types";
import { probeBound } from "../render/contract";
import { scalarStore } from "./render-support";

// W3a: the geometry the drawing and the hit test share, hit testing by region, snapping and the marker set (MRK-01, 5.6).

const geometry = (patch: Partial<PaneGeometry> = {}): PaneGeometry => ({
  width: 1000, height: 300, rulerHeight: RULER_HEIGHT, rowHeight: DEFAULT_ROW_HEIGHT, rowCount: 20, scrollTop: 0, ...patch,
});

describe("W3a layout", () => {
  it("W3a: the rows viewport is under the ruler and above the overview strip, and the content scrolls under the ruler", () => {
    const g = geometry({ overviewHeight: OVERVIEW_HEIGHT });
    expect(rowsViewport(g)).toEqual({ top: 28, bottom: 272, height: 244 });
    expect(contentHeight(g)).toBe(20 * 32);
    expect(maxScroll(g)).toBe(640 - 244);
    expect(visibleRows(g)).toEqual({ first: 0, last: 8 });
    expect(layoutRows(g).map((b) => [b.index, b.y, b.h])).toEqual([[0, 28, 32], [1, 60, 32], [2, 92, 32], [3, 124, 32], [4, 156, 32], [5, 188, 32], [6, 220, 32], [7, 252, 32]]);
    const scrolled = geometry({ scrollTop: 50 });
    expect(visibleRows(scrolled)).toEqual({ first: 1, last: 11 });
    expect(rowBox(scrolled, 1).y).toBe(28 + 32 - 50);
    expect(clampScroll(geometry({ scrollTop: 1e9 }))).toBe(maxScroll(geometry()));
    expect(clampScroll(geometry({ scrollTop: -5 }))).toBe(0);
    expect(visibleRows(geometry({ rowCount: 0 }))).toEqual({ first: 0, last: 0 });
    expect(visibleRows(geometry({ rowCount: 3 }))).toEqual({ first: 0, last: 3 });
  });

  it("W3a: a pixel row finds its row, and nothing over the ruler, the overview strip or the empty space below the last row", () => {
    const g = geometry({ rowCount: 3, overviewHeight: OVERVIEW_HEIGHT, scrollTop: 0 });
    expect(rowAtY(g, 10)).toBe(-1);
    expect(rowAtY(g, 28)).toBe(0);
    expect(rowAtY(g, 59.9)).toBe(0);
    expect(rowAtY(g, 60)).toBe(1);
    expect(rowAtY(g, 123.9)).toBe(2);
    expect(rowAtY(g, 124)).toBe(-1);
    expect(rowAtY(g, 280)).toBe(-1);
    expect(rowAtY(geometry({ scrollTop: 100 }), 30)).toBe(3);
  });

  it("W3a: scrolling to a row moves as little as it must", () => {
    const g = geometry({ scrollTop: 100 });
    expect(scrollToRow(g, 5)).toBe(100);                                  // row 5 spans 160..192 and is in view (100..372)
    expect(scrollToRow(g, 1)).toBe(32);                                   // above: its top
    expect(scrollToRow(g, 15)).toBe(15 * 32 + 32 - rowsViewport(g).height);
    expect(scrollToRow(geometry({ rowCount: 2 }), 1)).toBe(0);
  });

  it("W3a: a scalar wave fills 60 % of its row and a bus 80 %, centred", () => {
    const box = { index: 0, y: 100, h: 40 };
    const scalar = shapeBand(box, "scalar");
    expect(scalar.height).toBeCloseTo(40 * SCALAR_SHAPE, 12);
    expect(scalar.mid).toBeCloseTo(120, 12);
    expect(scalar.top).toBeCloseTo(108, 12);
    const bus = shapeBand(box, "bus");
    expect(bus.height).toBeCloseTo(40 * BUS_SHAPE, 12);
    expect(bus.top).toBeCloseTo(104, 12);
    expect(shapeBand(box, "real").height).toBeCloseTo(32, 12);
    expect(shapeBand(box, "event").height).toBeCloseTo(24, 12);
  });
});

describe("W3a hit testing", () => {
  // Two rows over the one shared time axis of a model: row 0 changes at 0, 100, 200, 205 and 900, row 1 at 0 and 400.
  const times = Float64Array.from([0, 100, 200, 205, 400, 900]);
  const store: Store = { kind: "bit", n: 5, ts: Uint32Array.from([0, 1, 2, 3, 5]), state: Uint8Array.from([0, 1, 0, 1, 0]) };
  const other: Store = { kind: "bit", n: 2, ts: Uint32Array.from([0, 4]), state: Uint8Array.from([0, 1]) };
  const base = (patch: Partial<HitContext> = {}): HitContext => ({
    geometry: geometry({ rowCount: 2, overviewHeight: OVERVIEW_HEIGHT }), view: { from: 0, to: 1000 }, model: { times, endTime: 900, gaps: new Float64Array(0) },
    stores: [store, other], ...patch,
  });

  it("W3a: the regions: ruler, wave rows, overview strip and the gutter outside the pane", () => {
    const ctx = base();
    expect(hitTest(ctx, 500, 10)).toMatchObject({ region: "ruler", time: 500 });
    expect(hitTest(ctx, 250, 40)).toMatchObject({ region: "wave", row: 0, time: 250 });
    expect(hitTest(ctx, 250, 70)).toMatchObject({ region: "wave", row: 1 });
    expect(hitTest(ctx, 250, 200)).toMatchObject({ region: "wave" });
    expect(hitTest(ctx, 250, 200).row).toBeUndefined();
    expect(hitTest(ctx, 250, 290)).toMatchObject({ region: "overview" });
    expect(hitTest(ctx, -3, 40).region).toBe("gutter");
    expect(hitTest(ctx, 1001, 40).region).toBe("gutter");
    expect(hitTest(ctx, Number.NaN, 40).region).toBe("gutter");
  });

  it("W3a: a cursor line is grabbed within 4 px, on the ruler or the rows; the active cursor wins a tie; a marker next", () => {
    const ctx = base({ cursors: { a: 300, b: 304, active: "b", snap: true }, markers: [{ name: "m", time: 600 }] });
    expect(hitTest(ctx, 302, 40)).toMatchObject({ region: "cursor", cursor: "b" });
    expect(hitTest(ctx, 301, 10)).toMatchObject({ region: "cursor", cursor: "a" });
    expect(hitTest(ctx, 296, 40).region).toBe("cursor");
    expect(hitTest(ctx, 290, 40).region).toBe("wave");
    expect(hitTest(ctx, 603, 40)).toMatchObject({ region: "marker", marker: 0 });
    expect(hitTest(ctx, 603, 10)).toMatchObject({ region: "marker", marker: 0 });
    expect(hitTest(ctx, 610, 40).region).toBe("wave");
    const wide = base({ cursors: { a: 300, b: null, active: "a", snap: true }, grabPx: 10 });
    expect(hitTest(wide, 309, 40).region).toBe("cursor");
  });

  it("W3a: the pointer snaps to a change of the selected row within 6 px, else of any visible row, else not at all", () => {
    const ctx = base({ selectedRow: 0 });
    expect(hitTest(ctx, 103, 40).edge).toEqual({ time: 100, row: 0 });
    expect(hitTest(ctx, 94, 40).edge).toEqual({ time: 100, row: 0 });
    expect(hitTest(ctx, 90, 40).edge).toBeUndefined();
    // With row 0 selected a change of row 1 does not attract the pointer; with none selected it does.
    expect(hitTest(ctx, 398, 40).edge).toBeUndefined();
    const none = base({ selectedRow: null });
    expect(hitTest(none, 398, 40).edge).toEqual({ time: 400, row: 0 });
    expect(SNAP_PX).toBe(6);
    expect(nearestTick(120.4)).toBe(120);
    expect(nearestTick(120.5)).toBe(121);
  });

  it("W3a: the density under the pointer is reported with its pixel column", () => {
    const dense = scalarStore([[0, 0], [10, 1], [10.2, 0], [10.4, 1], [10.6, 0]]);
    const ctx: HitContext = { geometry: geometry({ rowCount: 1 }), view: { from: 0, to: 1000 }, model: { times: dense.times, endTime: dense.endTime, gaps: new Float64Array(0) }, stores: [dense.store] };
    expect(hitTest(ctx, 10.5, 40).density).toEqual({ count: 4, x0: 10, x1: 11 });
    expect(hitTest(ctx, 20.5, 40).density).toBeUndefined();
  });

  it("W3a: snapToChange finds the nearest change of several stores within the tolerance and counts its probes", () => {
    const a = scalarStore([[10, 0], [50, 1], [90, 0]]);
    const b = scalarStore([[0, 0], [58, 1], [100, 0]]);
    const probes = { probes: 0 };
    const times = Float64Array.from([0, 10, 50, 58, 90, 100]);
    const stores = [
      { kind: "bit" as const, n: 3, ts: Uint32Array.from([1, 2, 4]), state: a.store.state },
      { kind: "bit" as const, n: 3, ts: Uint32Array.from([0, 3, 5]), state: b.store.state },
    ];
    expect(snapToChange(times, stores, 56, 1, 6, probes)).toBe(58);
    expect(snapToChange(times, stores, 53, 1, 6, probes)).toBe(50);
    expect(snapToChange(times, stores, 70, 1, 6, probes)).toBeNull();
    expect(snapToChange(times, stores, 70, 0.1, 6, probes)).toBe(58);   // 6 px are 60 ticks at 0.1 px per tick
    expect(snapToChange(times, stores, 70, 0, 6)).toBeNull();
    expect(snapToChange(times, [], 56, 1)).toBeNull();
    expect(probes.probes).toBeGreaterThan(0);
    expect(probes.probes).toBeLessThanOrEqual(4 * 2 * probeBound(3) * 2);
  });
});

describe("W3a markers", () => {
  it("W3a: cursors and markers convert between the saved decimal strings and numbers, exactly", () => {
    const view = { a: "5000", b: null, active: "a" as const, snap: true };
    const cursors = cursorsFromView(view);
    expect(cursors).toEqual({ a: 5000, b: null, active: "a", snap: true });
    expect(cursorsToView(cursors)).toEqual(view);
    expect(cursorsFromView({ a: "x", b: "12", active: "b", snap: false })).toEqual({ a: null, b: 12, active: "b", snap: false });
    expect(markersFromView([{ name: "late", time: "900" }, { name: "early", time: "20" }, { name: "bad", time: "-4" }])).toEqual([{ name: "early", time: 20 }, { name: "late", time: 900 }]);
    expect(markersToView([{ name: "m", time: 2 ** 60 }])).toEqual([{ name: "m", time: "1152921504606846976" }]);
  });

  it("W3a: markers stay in time order, are limited to 200, and can be renamed, moved, removed and found", () => {
    let markers = addMarker([], { name: "b", time: 20 })!;
    markers = addMarker(markers, { name: "a", time: 10 })!;
    markers = addMarker(markers, { name: "c", time: 30 })!;
    expect(markers.map((m) => m.name)).toEqual(["a", "b", "c"]);
    expect(renameMarker(markers, 1, "B")[1]!.name).toBe("B");
    expect(moveMarker(markers, 0, 25).map((m) => m.name)).toEqual(["b", "a", "c"]);
    expect(removeMarker(markers, 1).map((m) => m.name)).toEqual(["a", "c"]);
    expect(nearestMarker(markers, 21, 3)).toBe(1);
    expect(nearestMarker(markers, 24, 3)).toBe(-1);
    let full = [] as typeof markers;
    for (let i = 0; i < LIMITS.maxViewMarkers; i++) full = addMarker(full, { name: `m${i}`, time: i })!;
    expect(addMarker(full, { name: "one more", time: 1e6 })).toBeNull();
  });
});
