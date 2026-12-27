import { describe, expect, it } from "vitest";
import type { Store } from "../model/types";
import { drawDigitalRows } from "../render/digital";
import type { RealRowDraw } from "../render/contract";
import { CurveBlocks, curveBlocks, curveEnds, curveNumber, curveRange, numberAt, type CurveStyle } from "../query/curve";
import { decimalText } from "../query/radix";
import { CURVE_HEIGHTS, gapAt, layoutRows, maxScroll, rowAtY, scrollToRow, visibleRows, type PaneGeometry } from "../view/layout";
import { RowCache, buildDigitalRow, newBuildStats, type RowInput } from "../view/rows";
import { RecordingContext, digitalInput } from "./render-support";
import { mulberry32 } from "./support";

const steps: CurveStyle = { line: false, signed: false }, line: CurveStyle = { line: true, signed: false };

/** A bus from `[time, value]` pairs; `x` and `z` are wholly unknown values, a negative number is written in two's complement. */
function bus(width: number, changes: [number, bigint | number | "x" | "z"][], endTime = changes[changes.length - 1]![0]) {
  const stride = Math.ceil(width / 32), n = changes.length;
  const words = new Uint32Array(n * stride), unknown = new Uint32Array(n * stride), zplane = new Uint32Array(n * stride);
  const mask = (BigInt(1) << BigInt(width)) - BigInt(1);
  changes.forEach(([, value], i) => {
    for (let k = 0; k < stride; k++) {
      const all = Number((mask >> BigInt(32 * k)) & BigInt(0xffffffff));
      if (value === "x" || value === "z") { unknown[i * stride + k] = all; if (value === "z") zplane[i * stride + k] = all; }
      else words[i * stride + k] = Number(((BigInt(value) & mask) >> BigInt(32 * k)) & BigInt(0xffffffff));
    }
  });
  const store: Store = { kind: "vec", n, ts: Uint32Array.from(changes, (_, i) => i), words, stride, unknown, zplane };
  return { model: { times: Float64Array.from(changes, ([t]) => t), endTime, gaps: new Float64Array(0) }, store };
}
const input = (store: Store, width: number, curve: CurveStyle, h = 100): RowInput => ({ store, width, curve, selected: false, color: 3, box: { index: 0, y: 0, h } });
/** The row of 100 px from y 0: its band is 80 %, less one px at each end, so the lowest value is at 89 and the highest at 11. */
const LOW = 89, HIGH = 11;
const pairs = (row: RealRowDraw) => Array.from({ length: row.points.length / 2 }, (_, i) => [row.points[2 * i]!, row.points[2 * i + 1]!]);

describe("a bus as a number", () => {
  it("reads every width as the decimal text does, with sign and without", () => {
    const rnd = mulberry32(7);
    for (const width of [2, 8, 31, 32, 33, 53, 64, 96, 100, 256]) {
      const big = (): bigint => { let value = BigInt(0); for (let k = 0; k < width; k++) value = (value << BigInt(1)) | BigInt(rnd() < 0.5 ? 0 : 1); return value; };
      const { store } = bus(width, [[0, 0], [1, -1], [2, BigInt(1) << BigInt(width - 1)], [3, (BigInt(1) << BigInt(width - 1)) - BigInt(1)], ...Array.from({ length: 20 }, (_, i): [number, bigint] => [i + 4, big()])]);
      for (let i = 0; i < store.n; i++) for (const signed of [false, true]) expect(numberAt(store, width, i, signed), `${width} bits, change ${i}, signed ${signed}`).toBe(Number(decimalText(store, width, i, signed)));
    }
    expect(numberAt(bus(64, [[0, -1]]).store, 64, 0, true)).toBe(-1);
  });

  it("the blocks answer what a look at every change answers", () => {
    const rnd = mulberry32(11);
    const { store } = bus(12, Array.from({ length: 5000 }, (_, i): [number, number | "x"] => [i, rnd() < 0.002 ? "x" : Math.floor(rnd() * 4096)]));
    for (const signed of [false, true]) {
      const blocks = new CurveBlocks(store, 12, signed);
      for (let round = 0; round < 300; round++) {
        const lo = Math.floor(rnd() * 5001), hi = lo + Math.floor(rnd() * (5001 - lo));
        const want = { min: Infinity, max: -Infinity, unknown: false };
        for (let i = lo; i < hi; i++) {
          if (store.unknown![i] !== 0) { want.unknown = true; continue; }
          const value = numberAt(store, 12, i, signed);
          want.min = Math.min(want.min, value); want.max = Math.max(want.max, value);
        }
        expect(blocks.spread(lo, hi), `${lo} to ${hi}`).toEqual(want);
      }
    }
  });

  it("writes an end of the range whole when it fits, else with six digits", () => {
    expect([curveNumber(0), curveNumber(-56), curveNumber(4095), curveNumber(1234567, 7)]).toEqual(["0", "-56", "4095", "1234567"]);
    expect([curveNumber(1234567, 6), curveNumber(2 ** 64), curveNumber(-(2 ** 80)), curveNumber(1e30)]).toEqual(["1.23457e6", "1.84467e19", "-1.20893e24", "1e30"]);
  });
  it("writes a value between two whole ones with six digits, fewer where they have no room", () => {
    expect([curveNumber(79.583333), curveNumber(1 / 3), curveNumber(-1834.5678), curveNumber(149.99999999999997), curveNumber(-1e-9), curveNumber(1234567.8)]).toEqual(["79.5833", "0.33333", "-1834.57", "150", "0", "1234568"]);
    expect([curveNumber(-1834.5678, 7), curveNumber(99999.96, 7), curveNumber(1234567.8, 6)]).toEqual(["-1834.6", "100000", "1.23457e6"]);
  });
  it("two ends that differ never read the same as long as the digits have room", () => {
    expect(curveEnds({ min: 1048578.6, max: 1048578.9 })).toEqual({ min: "1048578.6", max: "1048578.9" });
    expect(curveEnds({ min: 1048578.6, max: 1048578.9 }, 10)).toEqual({ min: "1048578.6", max: "1048578.9" });
    expect(curveEnds({ min: 30000.61, max: 30000.64 })).toEqual({ min: "30000.61", max: "30000.64" });
    expect(curveEnds({ min: 1048578.6, max: 1048578.9 }, 7)).toEqual({ min: "1048579", max: "1048579" });
    expect(curveEnds({ min: 5, max: 5 })).toEqual({ min: "5", max: "5" });
  });
});

describe("what the row of a curve draws", () => {
  const four = bus(8, [[0, 0], [10, 100], [20, 200], [30, 50]], 40);
  const row = (curve: CurveStyle, from: number, to: number, px: number, data = four, width = 8) => buildDigitalRow(data.model, input(data.store, width, curve), { from, to }, px) as RealRowDraw;
  it("a line reaches the edge also in a pane whose width is no whole number", () => {
    const late = bus(8, [[0, 50], [398, 60], [399, 70], [403, 255]], 500);
    for (const px of [41, 40.5, 40.2]) {
      const points = row({ signed: false, line: true } as CurveStyle, 0, 402, px, late).points, ys = points.filter((_, i) => i % 2 === 1);
      expect(points.at(-2), `${px} px`).toBe(px);
      expect(points.at(-1), `${px} px`).toBe(Math.min(...ys));
      expect(points.filter((_, i) => i % 2 === 0).every(x => x <= px), `${px} px`).toBe(true);
    }
  });

  it("steps hold every value up to the next change", () => {
    expect(pairs(row(steps, 0, 40, 400))).toEqual([[0, LOW], [100, LOW], [100, 50], [200, 50], [200, HIGH], [300, HIGH], [300, 69.5], [400, 69.5]]);
  });
  it("lines go straight from change to change, and the last value is held to the end", () => {
    expect(pairs(row(line, 0, 40, 400))).toEqual([[0, LOW], [100, 50], [200, HIGH], [300, 69.5], [400, 69.5]]);
  });
  it("a line that crosses the edge of the view is cut there, on its slope", () => {
    // 5 to 15 of 0 .. 100 .. 200: it starts at 50 and ends at 150, and that is what the row and its range show.
    expect(pairs(row(line, 5, 15, 100))).toEqual([[0, LOW], [50, 50], [100, HIGH]]);
    expect(curveRange(four.model.times, four.store, 8, line, { from: 5, to: 15 })).toEqual({ min: 50, max: 150 });
    expect(curveRange(four.model.times, four.store, 8, steps, { from: 5, to: 15 })).toEqual({ min: 0, max: 100 });
    // The value before a change at the very edge is not in view.
    expect(curveRange(four.model.times, four.store, 8, steps, { from: 10, to: 15 })).toEqual({ min: 100, max: 100 });
  });
  it("between two changes a line shows only the part of it that is in view, a step the value it holds", () => {
    const two = bus(8, [[0, 0], [100, 200]], 200);
    const range = (curve: CurveStyle, from: number, to: number, data = two) => curveRange(data.model.times, data.store, 8, curve, { from, to });
    expect(range(line, 40, 60)).toEqual({ min: 80, max: 120 });
    expect(pairs(row(line, 40, 60, 100, two))).toEqual([[0, LOW], [100, HIGH]]);
    expect(range(steps, 40, 60)).toEqual({ min: 0, max: 0 });
    // After the last change, and beside an unknown value, there is no slope.
    expect(range(line, 120, 180)).toEqual({ min: 200, max: 200 });
    const gap = bus(8, [[0, 40], [100, "x"], [200, 90]], 300);
    expect([range(line, 10, 90, gap), range(line, 110, 190, gap), range(line, 50, 250, gap)]).toEqual([{ min: 40, max: 40 }, null, { min: 40, max: 90 }]);
  });
  it("a view that starts on a change does not draw the value from before it", () => {
    const data = bus(8, [[0, 255], [10, 0], [20, 3], [30, 1]], 40);
    expect(pairs(row(steps, 10, 40, 300, data))).toEqual([[0, LOW], [100, LOW], [100, HIGH], [200, HIGH], [200, 63], [300, 63]]);
    expect(pairs(row(line, 10, 40, 300, data))).toEqual([[0, LOW], [100, HIGH], [200, 63], [300, 63]]);
    const gap = bus(8, [[0, 255], [10, "x"], [20, 3], [30, 1]], 40);
    for (const curve of [steps, line]) {
      const drawn = row(curve, 10, 40, 300, gap);
      expect(drawn.unknown).toEqual([{ x0: 0, x1: 100, z: false }]);
      expect(pairs(drawn).filter(([, y]) => Number.isFinite(y))[0]).toEqual([100, HIGH]);
    }
  });
  it("a change at the very end of the view is not drawn: its value is not in the range", () => {
    // 281 columns of 40 / 281 add up to a hair more than 40.
    const data = bus(8, [[0, 0], [10, 10], [40, 200]], 80);
    expect(281 * (40 / 281)).toBeGreaterThan(40);
    expect(Math.min(...pairs(row(steps, 0, 40, 281, data)).map(([, y]) => y!))).toBe(HIGH);
  });
  it("whatever the view, the curve fills its row from the lowest to the highest value and never leaves it", () => {
    const rnd = mulberry32(23), pick = (n: number) => Math.floor(rnd() * n);
    for (let round = 0; round < 600; round++) {
      let t = 0;
      const changes = Array.from({ length: 2 + pick(40) }, (_, i): [number, number | "x" | "z"] => [t += i === 0 ? pick(3) : pick(9), rnd() < 0.08 ? "x" : rnd() < 0.04 ? "z" : pick(256)]);
      const end = t + 1 + pick(9), data = bus(8, changes, end);
      // Half of the edges lie on a change, the others beside one.
      const edge = () => changes[pick(changes.length)]![0] + (rnd() < 0.5 ? 0 : rnd());
      const from = Math.min(edge(), end - 1), to = Math.max(from + 0.5, edge());
      for (const curve of [steps, line, { line: false, signed: true }, { line: true, signed: true }]) {
        const name = `round ${round}, ${from} to ${to}, ${JSON.stringify(curve)}`;
        const ys = pairs(row(curve, from, to, [40, 281, 700][round % 3]!, data)).map(([, y]) => y!).filter((y) => Number.isFinite(y));
        const range = curveRange(data.model.times, data.store, 8, curve, { from, to });
        if (!range || range.min === range.max) { expect(ys.every((y) => y === 50), name).toBe(true); continue; }
        expect(Math.max(...ys), name).toBeCloseTo(LOW, 9);
        expect(Math.min(...ys), name).toBeCloseTo(HIGH, 9);
      }
    }
  });
  it("with a sign the highest bit counts down from zero", () => {
    expect(curveRange(four.model.times, four.store, 8, { line: false, signed: true }, { from: 0, to: 40 })).toEqual({ min: -56, max: 100 });
  });

  it("x and z are no number: they lift the pen and are marked, never drawn as 0", () => {
    const data = bus(8, [[0, 100], [10, "x"], [20, 200], [30, "z"]], 40);
    for (const curve of [steps, line]) {
      const drawn = row(curve, 0, 40, 400, data);
      expect(drawn.unknown).toEqual([{ x0: 100, x1: 200, z: false }, { x0: 300, x1: 400, z: true }]);
      expect(pairs(drawn).filter(([, y]) => Number.isFinite(y))).toEqual([[0, LOW], [100, LOW], [200, HIGH], [300, HIGH]]);
      expect(curveRange(data.model.times, data.store, 8, curve, { from: 0, to: 40 })).toEqual({ min: 100, max: 200 });
    }
    expect(curveRange(data.model.times, data.store, 8, steps, { from: 12, to: 18 })).toBeNull();
    expect(row(steps, 12, 18, 100, data)).toMatchObject({ unknown: [{ x0: 0, x1: 100, z: false }] });
  });

  it("a pixel column with many changes reaches from its lowest to its highest value, and one spike among a million is not lost", () => {
    const n = 1 << 20;
    const words = new Uint32Array(n);
    for (let i = 0; i < n; i++) words[i] = 1000 + (i % 7);
    words[777_777] = 4000;
    const store: Store = { kind: "vec", n, ts: Uint32Array.from({ length: n }, (_, i) => i), words, stride: 1 };
    const model = { times: Float64Array.from({ length: n }, (_, i) => i), endTime: n, gaps: new Float64Array(0) };
    const blocks = curveBlocks(store, 12, false), px = 1024, column = Math.floor(777_777 / 1024);
    const cost = (view: { from: number; to: number }) => { const before = blocks.reads; const drawn = buildDigitalRow(model, input(store, 12, steps), view, px) as RealRowDraw; return { drawn, reads: blocks.reads - before }; };

    // A small part of a long recording is not paid for with the whole of it.
    expect(cost({ from: 500_000, to: 501_000 }).reads).toBeLessThan(3000);
    const all = cost({ from: 0, to: n });
    expect(Math.min(...pairs(all.drawn).filter(([x]) => x! >= column && x! <= column + 1).map(([, y]) => y!))).toBe(HIGH);
    expect(all.drawn.points.length).toBeLessThanOrEqual(2 * 5 * (px + 1));
    expect(curveRange(model.times, store, 12, steps, { from: 0, to: n })).toEqual({ min: 1000, max: 4000 });
    // Once read, a frame costs a few looks per pixel column, not one per change (1,024 a column here).
    for (const view of [{ from: 0, to: n }, { from: 1234, to: n - 4321 }, { from: 300_001, to: 900_007 }]) {
      const again = cost(view);
      expect(again.reads / px, `${view.from} to ${view.to}`).toBeLessThan(100);
    }
  });

  it("the cache keeps kinds, signs and places apart", () => {
    const cache = new RowCache(), view = { from: 0, to: 40 };
    const get = (curve: CurveStyle | undefined, y = 0) => cache.get(four.model, { ...input(four.store, 8, steps), box: { index: 0, y, h: 100 }, ...(curve ? { curve } : { curve: undefined as never }) }, view, 400);
    expect(get(undefined).type).toBe("bus");
    const first = get(steps) as RealRowDraw;
    expect((get(line) as RealRowDraw).points).not.toEqual(first.points);
    expect((get({ line: false, signed: true }) as RealRowDraw).points).not.toEqual(first.points);
    expect((get(steps, 32) as RealRowDraw).points[1]).toBe(first.points[1]! + 32);
    const misses = cache.misses;
    expect((get(steps) as RealRowDraw).points).toEqual(first.points);
    expect(cache.misses).toBe(misses);
  });

  it("draws one line in the colour of the row, x hatched and z dashed as in a bus, and nothing round", () => {
    const data = bus(8, [[0, 100], [10, "x"], [20, 200], [30, "z"]], 40);
    for (const forcedColors of [false, true]) {
      const ctx = new RecordingContext();
      drawDigitalRows(ctx, { ...digitalInput([row(steps, 0, 40, 400, data)]), forcedColors });
      const strokes = ctx.ops("stroke").map((call) => call.strokeStyle);
      expect(strokes.filter((style) => style === "dark:trace3")).toHaveLength(1);
      expect(strokes).toContain("dark:x");
      expect(ctx.ops("stroke").find((call) => call.strokeStyle === "dark:z")!.dash).toEqual([5, 3]);
      expect(ctx.ops("arc")).toEqual([]);
      expect(ctx.texts()).toEqual([]);
      expect(ctx.ops("fill").length).toBe(forcedColors ? 0 : 1);
    }
  });

  it("a selected row stands out from its band under forced colours, whatever colour it has", () => {
    const data = bus(8, [[0, 100], [10, "x"], [20, 200], [30, "z"]], 40);
    const used = (forcedColors: boolean): string[] => {
      const ctx = new RecordingContext();
      drawDigitalRows(ctx, { ...digitalInput([{ ...row(steps, 0, 40, 400, data), selected: true }]), forcedColors });
      return ctx.ops("stroke").map((call) => String(call.strokeStyle)).filter((style) => !/grid|laneSep/.test(style));
    };
    expect(new Set(used(true))).toEqual(new Set(["HighlightText"]));
    expect(used(false)).toEqual(expect.arrayContaining(["dark:trace3", "dark:x", "dark:z"]));
  });

  it("counts its searches like the other rows", () => {
    const stats = newBuildStats();
    buildDigitalRow(four.model, input(four.store, 8, steps), { from: 0, to: 40 }, 400, stats);
    expect(stats.columns).toBeGreaterThan(0);
    expect(stats.probes).toBeLessThan(40);
  });
});

describe("rows of several heights", () => {
  // Rows of 32, 64, 32 and 256 px under a ruler of 28, 100 px to see.
  const g = (scrollTop = 0): PaneGeometry => ({ width: 400, height: 128, rulerHeight: 28, rowHeight: 32, rowCount: 4, scrollTop, rowTops: [0, 32, 96, 128, 384] });
  it("places, finds and scrolls to them", () => {
    expect(layoutRows(g())).toEqual([{ index: 0, y: 28, h: 32 }, { index: 1, y: 60, h: 64 }, { index: 2, y: 124, h: 32 }]);
    expect([28, 59, 60, 123, 124, 127].map((y) => rowAtY(g(), y))).toEqual([0, 0, 1, 1, 2, 2]);
    expect(maxScroll(g())).toBe(284);
    expect(visibleRows(g(96))).toEqual({ first: 2, last: 4 });
    expect(visibleRows(g(28))).toEqual({ first: 0, last: 3 });
    expect([scrollToRow(g(), 1), scrollToRow(g(), 2), scrollToRow(g(), 3), scrollToRow(g(284), 0)]).toEqual([0, 28, 128, 0]);
    expect([-5, 15, 16, 63, 64, 111, 112, 255, 256, 900].map((y) => gapAt(g(), y))).toEqual([0, 0, 1, 1, 2, 2, 3, 3, 4, 4]);
  });
  it("without a height of their own every figure is as before", () => {
    const plain: PaneGeometry = { width: 400, height: 128, rulerHeight: 28, rowHeight: 32, rowCount: 4, scrollTop: 10 };
    const same: PaneGeometry = { ...plain, rowTops: [0, 32, 64, 96, 128] };
    expect(layoutRows(same)).toEqual(layoutRows(plain));
    for (let y = -40; y < 200; y += 3) expect([rowAtY(same, y), gapAt(same, y)], `y ${y}`).toEqual([rowAtY(plain, y), gapAt(plain, y)]);
  });
  it("the lowest height has room for the two ends of the range and the value between them", () => {
    expect(CURVE_HEIGHTS[0]).toBeGreaterThanOrEqual(3 * 15);
  });
});
