import { describe, expect, it } from "vitest";
import type { BusRowDraw, RealRowDraw, ScalarRowDraw } from "../render/contract";
import { probeBound } from "../render/contract";
import { drawDigitalRows } from "../render/digital";
import type { Store } from "../model/types";
import { changeAt, columnSummary, lowerBound } from "../query/digital";
import { formatValue } from "../query/radix";
import { RowCache, buildDigitalRow, buildGaps, columnAt, columnCount, columnStart, newBuildStats, walkColumns, type RowModel } from "../view/rows";
import { MIN_LABEL_PX } from "../view/layout";
import { RecordingContext, digitalInput, paintCalls, scalarStore } from "./render-support";
import { mulberry32 } from "./support";

// W3a-A2: per-column counts equal two binary searches on random windows; a row issues at most twice as many draw calls as
// columns (PRF-03: a column with two or more changes is a density block, a column with one change draws that edge).

interface Data { times: Float64Array; store: Store; endTime: number }

function randomScalar(random: () => number, n: number, glitch = 0.1): Data {
  const distinct = Math.max(2, Math.ceil(n * 0.9));
  const times = new Float64Array(distinct);
  let t = 0;
  for (let i = 0; i < distinct; i++) { t += 1 + Math.floor(random() * 40); times[i] = t; }
  const ts = new Uint32Array(n);
  const state = new Uint8Array(n);
  let index = 0;
  for (let i = 0; i < n; i++) {
    ts[i] = Math.min(index, distinct - 1);
    if (random() > glitch) index++;
    const r = random();
    state[i] = r < 0.04 ? 2 : r < 0.06 ? 3 : r < 0.53 ? 0 : 1;
  }
  return { times, store: { kind: "bit", n, ts, state }, endTime: times[distinct - 1]! + 10 };
}

function randomBus(random: () => number, n: number): Data {
  const base = randomScalar(random, n);
  const words = new Uint32Array(n);
  for (let i = 0; i < n; i++) words[i] = Math.floor(random() * 256);
  return { times: base.times, endTime: base.endTime, store: { kind: "vec", n, ts: base.store.ts, words, stride: 1 } };
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const modelOf = (data: Data): RowModel => ({ times: data.times, endTime: data.endTime, gaps: new Float64Array(0) });
const input = (store: Store, width = 1) => ({ store, width, selected: false, color: 1, box: { index: 0, y: 0, h: 32 } });

function window(random: () => number, data: Data): { from: number; to: number } {
  const first = data.times[0]!;
  const last = data.times[data.times.length - 1]!;
  const from = first + 1 + random() * (last - first) * 0.6;
  return { from, to: from + 30 + random() * (last - first) * 0.6 };
}

describe("W3a-A2 level of detail: per-column counts equal two binary searches", () => {
  it("W3a-A2: on 150 random windows every column's changes are the edge, the density block or nothing that two binary searches find", () => {
    const random = mulberry32(21);
    const widths = [100, 321, 800, 1000.5, 1500];
    for (let trial = 0; trial < 150; trial++) {
      const data = randomScalar(random, 50 + Math.floor(random() * 3000), random() * 0.3);
      const view = window(random, data);
      const widthPx = widths[trial % widths.length]!;
      const stats = newBuildStats();
      const row = buildDigitalRow(modelOf(data), input(data.store), view, widthPx, stats) as ScalarRowDraw;
      const columns = columnCount(widthPx);
      const counts: number[] = [];
      for (let c = 0; c < columns; c++) counts.push(columnSummary(data.times, data.store, columnStart(view, widthPx, c), columnStart(view, widthPx, c + 1)).count);
      const total = lowerBound(data.times, data.store, columnStart(view, widthPx, columns)) - lowerBound(data.times, data.store, view.from);
      expect(sum(counts), `trial ${trial}: no change lost`).toBe(total);
      const expectedDensity = counts.flatMap((count, c) => (count >= 2 ? [{ x0: c, x1: c + 1, count }] : []));
      expect(row.density, `trial ${trial}`).toEqual(expectedDensity);
      expect(sum(row.density.map((d) => d.count)) + row.edges.length, `trial ${trial}: density counts plus edges are the changes`).toBe(total);
      const single = counts.flatMap((count, c) => (count === 1 ? [c] : []));
      expect(row.edges.length, `trial ${trial}`).toBe(single.length);
      const ppt = widthPx / (view.to - view.from);
      single.forEach((c, k) => {
        const lo = lowerBound(data.times, data.store, columnStart(view, widthPx, c));
        const edge = row.edges[k]!;
        expect(edge.x, `trial ${trial} column ${c}`).toBeCloseTo((data.times[data.store.ts[lo]!]! - view.from) * ppt, 9);
        expect(edge.x).toBeGreaterThanOrEqual(c - 1e-6);
        expect(edge.x).toBeLessThan(c + 1 + 1e-6);
        expect(edge.to).toBe(data.store.state![lo]);
        expect(edge.from).toBe(data.store.state![lo - 1]);
      });
      expect(stats.probes, `trial ${trial}: probes per column within B13`).toBeLessThanOrEqual(stats.columns * probeBound(data.store.n));
      expect(stats.columns).toBeLessThanOrEqual(columns + 1);
      // Segments are held levels: ordered, inside the pane, and each equals the value two binary searches find at its middle.
      let previous = 0;
      for (const s of row.segments) {
        expect(s.x0).toBeGreaterThanOrEqual(previous - 1e-9);
        expect(s.x1).toBeGreaterThan(s.x0);
        expect(s.x1).toBeLessThanOrEqual(columns + 1e-9);   // the last, partly visible column belongs to the row
        previous = s.x1;
        const middle = view.from + ((s.x0 + s.x1) / 2) / ppt;
        expect(data.store.state![changeAt(data.times, data.store, middle)], `trial ${trial} segment ${s.x0}`).toBe(s.state);
      }
      // PRF-03: a row issues at most twice as many paint commands as it has columns.
      const ctx = new RecordingContext();
      drawDigitalRows(ctx, digitalInput([row], widthPx, 40));
      expect(paintCalls(ctx), `trial ${trial}: ${columns} columns`).toBeLessThanOrEqual(2 * columns);
    }
  });

  it("W3a-A2: 600,000 changes in 1,000 px are 1,000 density blocks of 600, drawn with a handful of commands", () => {
    const n = 600000;
    const times = new Float64Array(n);
    const ts = new Uint32Array(n);
    const state = new Uint8Array(n);
    for (let i = 0; i < n; i++) { times[i] = i; ts[i] = i; state[i] = i & 1; }
    const store: Store = { kind: "bit", n, ts, state };
    const stats = newBuildStats();
    const row = buildDigitalRow({ times, endTime: n, gaps: new Float64Array(0) }, input(store), { from: 0, to: n }, 1000, stats) as ScalarRowDraw;
    expect(row.density).toHaveLength(1000);
    expect(row.density.every((d, c) => d.x0 === c && d.count === 600)).toBe(true);
    expect(row.edges).toEqual([]);
    expect(stats.columns).toBe(1001);
    expect(stats.probes).toBeLessThanOrEqual(stats.columns * probeBound(n));
    const ctx = new RecordingContext();
    drawDigitalRows(ctx, digitalInput([row], 1000, 40));
    expect(paintCalls(ctx)).toBeLessThanOrEqual(2 * 1000);
    expect(paintCalls(ctx)).toBeLessThan(30);   // one run of adjacent blocks, one fillRect
    expect(ctx.ops("fillRect").filter((c) => c.args[2] === 1000 && c.globalAlpha === 0.5)).toHaveLength(1);
  });

  it("W3a-A2: an empty stretch costs nothing: 10 changes in a window of a million ticks need a few probes per change", () => {
    const changes: [number, number][] = [];
    for (let k = 0; k < 10; k++) changes.push([k * 100000 + 7, k & 1]);
    const { times, store, endTime } = scalarStore(changes);
    const stats = newBuildStats();
    const row = buildDigitalRow({ times, endTime, gaps: new Float64Array(0) }, input(store), { from: 0, to: 1000000 }, 1000, stats) as ScalarRowDraw;
    expect(row.edges).toHaveLength(9);
    expect(stats.columns).toBeLessThanOrEqual(11);
    expect(stats.probes).toBeLessThan(11 * probeBound(10));
  });

  it("W3a-A2: walkColumns visits exactly the non-empty columns that columnSummary finds, in order", () => {
    const random = mulberry32(5);
    for (let trial = 0; trial < 40; trial++) {
      const data = randomScalar(random, 500, 0.2);
      const view = window(random, data);
      const widthPx = 400.7;
      const seen: [number, number, number][] = [];
      walkColumns(data.times, data.store, view, widthPx, lowerBound(data.times, data.store, view.from), (c, lo, hi) => seen.push([c, lo, hi]));
      const expected: [number, number, number][] = [];
      for (let c = 0; c < columnCount(widthPx); c++) {
        const s = columnSummary(data.times, data.store, columnStart(view, widthPx, c), columnStart(view, widthPx, c + 1));
        if (s.count > 0) expected.push([c, s.lo, s.hi]);
      }
      expect(seen, `trial ${trial}`).toEqual(expected);
    }
  });

  it("W3a-A2: columnAt gives the count under a pixel, the one a tooltip reports", () => {
    const { times, store, endTime } = scalarStore([[0, 0], [10, 1], [10.1, 0], [10.2, 1], [500, 0]]);
    const model = { times, endTime, gaps: new Float64Array(0) };
    const view = { from: 0, to: 1000 };
    expect(columnAt(model, store, view, 1000, 10.4)?.count).toBe(3);
    expect(columnAt(model, store, view, 1000, 500.4)?.count).toBe(1);
    expect(columnAt(model, store, view, 1000, 700.4)?.count).toBe(0);
    expect(columnAt(model, store, view, 1000, -1)).toBeNull();
    expect(columnAt(model, store, view, 1000, 1000)).toBeNull();
  });

  it("W3a-A2: glitches (several changes at one time) get a tick in sparse columns and a block always", () => {
    const times = Float64Array.from([0, 100, 200, 300]);
    const store: Store = { kind: "bit", n: 6, ts: Uint32Array.from([0, 1, 2, 2, 2, 3]), state: Uint8Array.from([0, 1, 0, 1, 0, 1]) };
    const row = buildDigitalRow({ times, endTime: 400, gaps: new Float64Array(0) }, input(store), { from: 50, to: 450 }, 400, newBuildStats()) as ScalarRowDraw;
    expect(row.glitches).toEqual([150]);
    expect(row.density).toEqual([{ x0: 150, x1: 151, count: 3 }]);
    expect(row.edges.map((e) => e.x)).toEqual([50, 250]);
  });
});

describe("W3a-A2 buses, reals, events, gaps and the cache", () => {
  it("W3a-A2: a bus row's many-values blocks are the columns with two or more changes, and its labels only exist from 24 px", () => {
    const random = mulberry32(9);
    for (let trial = 0; trial < 40; trial++) {
      const data = randomBus(random, 100 + Math.floor(random() * 2000));
      const view = window(random, data);
      const widthPx = [300, 640, 1000][trial % 3]!;
      const row = buildDigitalRow(modelOf(data), input(data.store, 8), view, widthPx, newBuildStats()) as BusRowDraw;
      const columns = columnCount(widthPx);
      const many = [];
      for (let c = 0; c < columns; c++) {
        const count = columnSummary(data.times, data.store, columnStart(view, widthPx, c), columnStart(view, widthPx, c + 1)).count;
        if (count >= 2) many.push({ x0: c, x1: c + 1, count });
      }
      expect(row.many, `trial ${trial}`).toEqual(many);
      const ppt = widthPx / (view.to - view.from);
      for (const s of row.segments) {
        const wide = s.x1 - s.x0 >= MIN_LABEL_PX;
        expect(s.label === "", `trial ${trial}: ${s.x1 - s.x0}`).toBe(!wide);
        if (wide) {
          const i = changeAt(data.times, data.store, view.from + ((s.x0 + s.x1) / 2) / ppt);
          expect(s.label).toBe(formatValue(data.store, 8, i, undefined));
        }
        expect(s.unknown).toBe(false);
      }
    }
  });

  it("W3a-A2: x and z bits of a bus are carried as unknown and z segments", () => {
    const times = Float64Array.from([0, 100, 200]);
    const store: Store = {
      kind: "vec", n: 3, ts: Uint32Array.from([0, 1, 2]), words: Uint32Array.from([1, 0, 0]), stride: 1,
      unknown: Uint32Array.from([0, 0b10, 0xff]), zplane: Uint32Array.from([0, 0, 0xff]),
    };
    const row = buildDigitalRow({ times, endTime: 300, gaps: new Float64Array(0) }, input(store, 8), { from: 0, to: 300 }, 300, newBuildStats()) as BusRowDraw;
    expect(row.segments.map((s) => [s.label, s.unknown, s.z])).toEqual([["0x01", false, false], ["0x0X", true, false], ["0xzz", true, true]]);
  });

  it("W3a-A2: a real row is a stepped line scaled to the visible minimum and maximum; nan lifts the pen", () => {
    const times = Float64Array.from([0, 100, 200, 300]);
    const store: Store = { kind: "real", n: 4, ts: Uint32Array.from([0, 1, 2, 3]), f64: Float64Array.from([1, 3, Number.NaN, 2]) };
    const row = buildDigitalRow({ times, endTime: 400, gaps: new Float64Array(0) }, { ...input(store), box: { index: 0, y: 0, h: 40 } }, { from: 0, to: 400 }, 400, newBuildStats()) as RealRowDraw;
    expect(row.type).toBe("real");
    const ys = row.points.filter((_, i) => i % 2 === 1);
    expect(ys.some((y) => Number.isNaN(y))).toBe(true);
    const finite = ys.filter((y) => Number.isFinite(y));
    const band = { top: 4, bottom: 36 };
    expect(Math.max(...finite)).toBeCloseTo(band.bottom - 1, 9);   // the minimum 1 sits at the bottom of the band
    expect(Math.min(...finite)).toBeCloseTo(band.top + 1, 9);      // the maximum 3 at the top
    expect(row.labels.map((l) => l.text)).toEqual(["1", "3", "nan", "2"]);
    const ctx = new RecordingContext();
    drawDigitalRows(ctx, digitalInput([row], 400, 60));
    const stroke = ctx.calls.findIndex((c) => c.op === "stroke" && c.strokeStyle === "dark:trace1");
    expect(stroke).toBeGreaterThan(0);
  });

  it("W3a-A2: an event row is a pulse per event, at most one per column", () => {
    const times = Float64Array.from([10, 10.2, 50, 90]);
    const store: Store = { kind: "event", n: 4, ts: Uint32Array.from([0, 1, 2, 3]) };
    const row = buildDigitalRow({ times, endTime: 100, gaps: new Float64Array(0) }, input(store), { from: 0, to: 100 }, 100, newBuildStats());
    expect(row.type).toBe("event");
    expect((row as { pulses: number[] }).pulses).toEqual([10, 50, 90]);
  });

  it("W3a-A2: $dumpoff spans are clipped to the view and drawn erased and dotted, never as x", () => {
    expect(buildGaps(Float64Array.from([100, 200, 900, 1500, 5000, 6000]), { from: 150, to: 1000 }, 850)).toEqual([{ x0: 0, x1: 50 }, { x0: 750, x1: 850 }]);
    const { times, store, endTime } = scalarStore([[0, 1], [500, 0]]);
    const row = buildDigitalRow({ times, endTime, gaps: Float64Array.from([100, 200]) }, input(store), { from: 0, to: 600 }, 600, newBuildStats());
    expect(row.gaps).toEqual([{ x0: 100, x1: 200 }]);
    const ctx = new RecordingContext();
    drawDigitalRows(ctx, digitalInput([row], 600, 40));
    expect(ctx.calls.some((c) => c.op === "stroke" && c.strokeStyle === "dark:textMuted" && c.dash.length === 2 && c.dash[0] === 1)).toBe(true);
    expect(ctx.calls.some((c) => c.op === "fillRect" && c.args[0] === 100 && c.args[2] === 100 && c.fillStyle === "dark:bg")).toBe(true);
  });

  it("W3a-A2: the row cache answers the same view without a search and drops everything when the view changes", () => {
    const data = randomScalar(mulberry32(2), 2000);
    const view = { from: 100, to: 3000 };
    const cache = new RowCache();
    const stats = newBuildStats();
    const first = cache.get(modelOf(data), input(data.store), view, 800, stats);
    const probes = stats.probes;
    expect(probes).toBeGreaterThan(0);
    const selected = cache.get(modelOf(data), { ...input(data.store), selected: true, color: 4, box: { index: 3, y: 90, h: 32 } }, view, 800, stats);
    expect(stats.probes).toBe(probes);
    expect(cache.hits).toBe(1);
    expect(selected.selected).toBe(true);
    expect(selected.color).toBe(4);
    expect(selected.y).toBe(90);
    expect((selected as ScalarRowDraw).edges).toBe((first as ScalarRowDraw).edges);
    cache.get(modelOf(data), input(data.store), { from: 100, to: 3001 }, 800, stats);
    expect(stats.probes).toBeGreaterThan(probes);
    expect(cache.misses).toBe(2);
    cache.get(modelOf(data), input(data.store), view, 800, stats);
    expect(cache.misses).toBe(3);
  });

  it("W3a-A2: a row without a store draws nothing, and a degenerate view gives an empty row", () => {
    const row = buildDigitalRow({ times: new Float64Array(0), endTime: 0, gaps: new Float64Array(0) }, { store: null, width: 1, selected: false, color: 1, box: { index: 0, y: 0, h: 32 } }, { from: 0, to: 10 }, 100);
    expect(row).toMatchObject({ type: "scalar", segments: [], edges: [], density: [] });
    const data = randomScalar(mulberry32(4), 50);
    expect(buildDigitalRow(modelOf(data), input(data.store), { from: 5, to: 5 }, 100)).toMatchObject({ segments: [] });
    expect(buildDigitalRow(modelOf(data), input(data.store), { from: 0, to: 10 }, 0)).toMatchObject({ segments: [] });
  });
});
