/**
 * From the model to what one row draws: the level of detail of the digital rows (PRF-03, FMT-02, FMT-03, FMT-04;
 * docs/WAVEFORM_V2.md 5.5). Pure: a row's changes, the viewport and the pane width go in, a `DigitalRowDraw` (render/contract.ts)
 * comes out, and `render/digital.ts` draws it without touching the model.
 *
 * A pixel column is `[from + c * span / width, from + (c + 1) * span / width)` in ticks, c = 0 .. ceil(width) - 1. Its content
 * comes from the same two searches `columnSummary` makes (the first change at or after each edge), found here by walking the
 * row once: the walk gallops from the previous column's end, so empty stretches cost nothing and a dense row costs about
 * `2 log2(changes per column)` probes per column, never more than the bound of B13, `2 * ceil(log2 n) + 2`.
 *  - a column with one change: that change at its sub-pixel position (an edge for a scalar, the end of a bus segment);
 *  - a column with two or more: a density block that carries the count (scalar) or the "many values" block (bus);
 *  - a column with none: the value held from the left continues.
 * Text is only computed for bus segments of at least 24 px (FMT-03): below that a segment is a sliver without a label.
 */
import type { DensityBlock, BusSegment, BusRowDraw, DigitalRowDraw, EventRowDraw, RealRowDraw, ScalarEdge, ScalarRowDraw, ScalarSegment, UnknownSpan } from "../render/contract";
import type { DigitalModel, Radix, Store } from "../model/types";
import { curveAt, curveBlocks, curveRange, curveSpan, numberAt, type CurveStyle } from "../query/curve";
import { gallopLower, lowerBound, type ProbeCounter } from "../query/digital";
import { formatReal, formatValue, hasUnknownBits, unknownKind } from "../query/radix";
import { MIN_LABEL_PX, shapeBand, type RowBox } from "./layout";
import type { TimeRange } from "./viewport";

/** What the builders read of the model. */
export type RowModel = Pick<DigitalModel, "times" | "endTime" | "gaps">;

/** Counters of one frame: probes of the binary searches and the pixel columns that were looked at (B13, `data-wave-stats`). */
export interface RowBuildStats extends ProbeCounter {
  columns: number;
}

export function newBuildStats(): RowBuildStats {
  return { probes: 0, columns: 0 };
}

export interface RowInput {
  /** The row's changes; null when they were not loaded (a subset load): the row draws nothing. */
  store: Store | null;
  /** Declared width in bits (1 for a scalar). */
  width: number;
  radix?: Radix;
  names?: Record<string, string> | null;
  /** A bus drawn as a curve instead of numbers. */
  curve?: CurveStyle;
  selected: boolean;
  /** 1 to 8, an index into the trace palette. */
  color: number;
  box: RowBox;
  /** Odd rows get the alternating band. */
  alt?: boolean;
}

const MAX_GLITCH_SCAN = 8;
const REAL_SCAN_LIMIT = 400000;
const REAL_LABEL_PX = 48;

export function columnCount(widthPx: number): number {
  return Math.max(0, Math.ceil(widthPx - 1e-9));
}

/** The time at the left edge of column `c` (`c` = `columnCount` is the right edge of the last one). */
export function columnStart(view: TimeRange, widthPx: number, c: number): number {
  return view.from + c * ((view.to - view.from) / widthPx);
}

/**
 * Calls `visit(c, lo, hi)` for every pixel column that holds at least one change, in order, with `[lo, hi)` the changes in
 * it. `first` is the first change at or after `view.from` (the caller found it, so it can count that search too).
 */
export function walkColumns(
  times: Float64Array, store: Store, view: TimeRange, widthPx: number, first: number,
  visit: (c: number, lo: number, hi: number) => void, stats?: RowBuildStats,
): void {
  const columns = columnCount(widthPx);
  const ppt = widthPx / (view.to - view.from);
  const limit = columnStart(view, widthPx, columns);
  const n = store.n;
  let i = first;
  while (i < n) {
    const t = times[store.ts[i]!]!;
    if (t >= limit) break;
    let c = Math.floor((t - view.from) * ppt);
    if (c < 0) c = 0;
    else if (c > columns - 1) c = columns - 1;
    // The boundaries are the ones `columnSummary` uses, so the float error of the division never moves a change.
    while (c > 0 && t < columnStart(view, widthPx, c)) c--;
    while (c < columns - 1 && t >= columnStart(view, widthPx, c + 1)) c++;
    const hi = gallopLower(times, store, columnStart(view, widthPx, c + 1), i, stats);
    if (stats) stats.columns++;
    visit(c, i, hi);
    i = hi;
  }
}

function emptyBase(input: RowInput, gaps: { x0: number; x1: number }[]) {
  return { y: input.box.y, h: input.box.h, selected: input.selected, color: input.color, gaps, glitches: [] as number[], alt: input.alt };
}

/** `$dumpoff` regions inside the view as pixel spans. */
export function buildGaps(gaps: Float64Array, view: TimeRange, widthPx: number): { x0: number; x1: number }[] {
  const out: { x0: number; x1: number }[] = [];
  const ppt = widthPx / (view.to - view.from);
  for (let k = 0; k + 1 < gaps.length; k += 2) {
    const start = gaps[k]!;
    const end = gaps[k + 1]!;
    if (end <= view.from || start >= view.to) continue;
    out.push({ x0: Math.max(0, (start - view.from) * ppt), x1: Math.min(widthPx, (end - view.from) * ppt) });
  }
  return out;
}

function markGlitches(store: Store, times: Float64Array, view: TimeRange, ppt: number, lo: number, hi: number, glitches: number[]): void {
  if (hi - lo > MAX_GLITCH_SCAN) return;
  for (let k = lo; k + 1 < hi; k++) {
    if (store.ts[k] !== store.ts[k + 1]) continue;
    const x = (times[store.ts[k]!]! - view.from) * ppt;
    if (glitches.length === 0 || glitches[glitches.length - 1] !== x) glitches.push(x);
  }
}

function buildScalar(model: RowModel, input: RowInput, store: Store, view: TimeRange, widthPx: number, stats: RowBuildStats): ScalarRowDraw {
  const { times } = model;
  const state = store.state!;
  const ppt = widthPx / (view.to - view.from);
  const segments: ScalarSegment[] = [];
  const edges: ScalarEdge[] = [];
  const density: DensityBlock[] = [];
  const glitches: number[] = [];
  const first = lowerBound(times, store, view.from, 0, store.n, stats);
  stats.columns++;
  let cur = first > 0 ? state[first - 1]! : -1;
  let start = 0;
  walkColumns(times, store, view, widthPx, first, (c, lo, hi) => {
    if (hi - lo === 1) {
      const x = (times[store.ts[lo]!]! - view.from) * ppt;
      const next = state[lo]!;
      if (cur >= 0) {
        if (x > start) segments.push({ x0: start, x1: x, state: cur as ScalarSegment["state"] });
        edges.push({ x, from: cur as ScalarEdge["from"], to: next as ScalarEdge["to"] });
      }
      cur = next;
      start = x;
      return;
    }
    if (cur >= 0 && c > start) segments.push({ x0: start, x1: c, state: cur as ScalarSegment["state"] });
    density.push({ x0: c, x1: c + 1, count: hi - lo });
    markGlitches(store, times, view, ppt, lo, hi, glitches);
    cur = state[hi - 1]!;
    start = c + 1;
  }, stats);
  const end = Math.min(widthPx, (model.endTime - view.from) * ppt);
  if (cur >= 0 && end > start) segments.push({ x0: start, x1: end, state: cur as ScalarSegment["state"] });
  return { type: "scalar", ...emptyBase(input, buildGaps(model.gaps, view, widthPx)), glitches, segments, edges, density };
}

function buildBus(model: RowModel, input: RowInput, store: Store, view: TimeRange, widthPx: number, stats: RowBuildStats): BusRowDraw {
  const { times } = model;
  const ppt = widthPx / (view.to - view.from);
  const segments: BusSegment[] = [];
  const many: DensityBlock[] = [];
  const glitches: number[] = [];
  const segment = (x0: number, x1: number, index: number): BusSegment => {
    const kind = unknownKind(store, input.width, index);
    const label = x1 - x0 >= MIN_LABEL_PX ? formatValue(store, input.width, index, input.radix, input.names) : "";
    return { x0, x1, label, unknown: kind !== 0, z: kind === 2 };
  };
  const first = lowerBound(times, store, view.from, 0, store.n, stats);
  stats.columns++;
  let cur = first - 1;
  let start = 0;
  walkColumns(times, store, view, widthPx, first, (c, lo, hi) => {
    if (hi - lo === 1) {
      const x = (times[store.ts[lo]!]! - view.from) * ppt;
      if (cur >= 0 && x > start) segments.push(segment(start, x, cur));
      cur = lo;
      start = x;
      return;
    }
    if (cur >= 0 && c > start) segments.push(segment(start, c, cur));
    many.push({ x0: c, x1: c + 1, count: hi - lo });
    markGlitches(store, times, view, ppt, lo, hi, glitches);
    cur = hi - 1;
    start = c + 1;
  }, stats);
  const end = Math.min(widthPx, (model.endTime - view.from) * ppt);
  if (cur >= 0 && end > start) segments.push(segment(start, end, cur));
  return { type: "bus", ...emptyBase(input, buildGaps(model.gaps, view, widthPx)), glitches, segments, many };
}

function buildReal(model: RowModel, input: RowInput, store: Store, view: TimeRange, widthPx: number, stats: RowBuildStats): RealRowDraw {
  const { times } = model;
  const f64 = store.f64!;
  const ppt = widthPx / (view.to - view.from);
  const first = lowerBound(times, store, view.from, 0, store.n, stats);
  const last = lowerBound(times, store, view.to, first, store.n, stats);
  stats.columns++;
  // The scale is the visible minimum and maximum (FMT-04); a very long window is sampled so the scan stays bounded.
  let min = Infinity;
  let max = -Infinity;
  const stride = Math.max(1, Math.ceil((last - first + 1) / REAL_SCAN_LIMIT));
  for (let k = Math.max(0, first - 1); k < last; k += stride) {
    const v = f64[k]!;
    if (Number.isFinite(v)) { if (v < min) min = v; if (v > max) max = v; }
  }
  const band = shapeBand(input.box, "real");
  const pad = 1;
  const yOf = (v: number): number => {
    if (!Number.isFinite(v)) return NaN;
    if (!(max > min)) return (band.top + band.bottom) / 2;
    return band.bottom - pad - ((v - min) / (max - min)) * (band.height - 2 * pad);
  };
  const points: number[] = [];
  const labels: { x: number; text: string }[] = [];
  let cur = first - 1;
  let start = 0;
  const label = (x0: number, x1: number, index: number) => {
    if (index >= 0 && x1 - x0 >= REAL_LABEL_PX) labels.push({ x: x0 + 3, text: formatReal(f64[index]!) });
  };
  if (cur >= 0) points.push(0, yOf(f64[cur]!));
  walkColumns(times, store, view, widthPx, first, (c, lo, hi) => {
    if (hi - lo === 1) {
      const x = (times[store.ts[lo]!]! - view.from) * ppt;
      label(start, x, cur);
      if (cur >= 0) points.push(x, yOf(f64[cur]!));
      points.push(x, yOf(f64[lo]!));
      cur = lo;
      start = x;
      return;
    }
    label(start, c, cur);
    let lowest = Infinity;
    let highest = -Infinity;
    for (let k = lo; k < hi; k++) { const v = f64[k]!; if (Number.isFinite(v)) { if (v < lowest) lowest = v; if (v > highest) highest = v; } }
    if (cur >= 0) points.push(c, yOf(f64[cur]!));
    if (lowest <= highest) points.push(c, yOf(lowest), c, yOf(highest));
    points.push(c + 1, yOf(f64[hi - 1]!));
    cur = hi - 1;
    start = c + 1;
  }, stats);
  const end = Math.min(widthPx, (model.endTime - view.from) * ppt);
  label(start, end, cur);
  if (cur >= 0 && end > start) points.push(end, yOf(f64[cur]!));
  return { type: "real", ...emptyBase(input, buildGaps(model.gaps, view, widthPx)), points, labels };
}

/**
 * A bus as a curve: the same polyline a real value has, scaled to the lowest and highest value in view (`curveRange`, which stands beside it).
 * A pixel column with several changes draws a line from its lowest to its highest value, so no spike is lost; the blocks of `query/curve.ts`
 * keep that cheap however many changes a column has. An unknown value lifts the pen and marks its span: it is not 0.
 */
function buildCurve(model: RowModel, input: RowInput, store: Store, curve: CurveStyle, view: TimeRange, widthPx: number, stats: RowBuildStats): RealRowDraw {
  const { times } = model;
  const { width } = input;
  const ppt = widthPx / (view.to - view.from);
  const { first, last, held } = curveSpan(times, store, view, stats);
  stats.columns++;
  const blocks = curveBlocks(store, width, curve.signed);
  const range = curveRange(times, store, width, curve, view) ?? { min: 0, max: 0 };
  const band = shapeBand(input.box, "real");
  const pad = 1;
  const yOf = (v: number): number =>
    v !== v ? NaN : range.max > range.min ? band.bottom - pad - ((v - range.min) / (range.max - range.min)) * (band.height - 2 * pad) : (band.top + band.bottom) / 2;
  const points: number[] = [];
  const unknown: UnknownSpan[] = [];
  const mark = (x0: number, x1: number, z: boolean): void => {
    const before = unknown[unknown.length - 1];
    if (before && before.z === z && before.x1 >= x0) before.x1 = Math.max(before.x1, x1);
    else if (x1 > x0) unknown.push({ x0, x1, z });
  };
  const known = (i: number): boolean => !hasUnknownBits(store, i);
  const valueOf = (i: number): number => numberAt(store, width, i, curve.signed);
  /** The curve at an edge of the view, the same value the range has there. */
  const edge = (i: number, t: number): number => yOf(curveAt(times, store, width, curve, i, t));
  let cur = held ? first - 1 : -1;
  let start = 0;
  // The value `cur` ends at `x`: a held one goes on up to there, a line runs on to the next point by itself.
  const leave = (x: number, next: number): void => {
    if (cur < 0) return;
    if (!known(cur)) mark(start, x, unknownKind(store, width, cur) === 2);
    else if (!curve.line || !known(next)) points.push(x, yOf(valueOf(cur)));
  };
  const enter = (x: number, i: number): void => { points.push(x, known(i) ? yOf(valueOf(i)) : NaN); };
  if (cur >= 0) points.push(0, edge(cur, view.from));
  walkColumns(times, store, view, widthPx, first, (c, lo, end) => {
    // The columns can add up to a hair more than the view: a change at its very end is not in the range, so it is not drawn.
    const hi = Math.min(end, last);
    if (lo >= hi) return;
    if (hi - lo === 1) {
      const x = (times[store.ts[lo]!]! - view.from) * ppt;
      leave(x, lo);
      enter(x, lo);
      cur = lo;
      start = x;
      return;
    }
    leave(c, lo);
    const spread = blocks.spread(lo, hi);
    if (spread.unknown) mark(c, c + 1, false);
    if (spread.min <= spread.max) points.push(c, yOf(spread.min), c, yOf(spread.max)); else points.push(c, NaN);
    // The last column of a pane whose width is no whole number is narrower than a pixel.
    start = Math.min(c + 1, widthPx);
    enter(start, hi - 1);
    cur = hi - 1;
  }, stats);
  const end = Math.min(widthPx, (model.endTime - view.from) * ppt);
  // A line goes on after the last change, also where that lies in the last pixel column.
  if (cur >= 0 && (end > start || (curve.line && end === start))) {
    if (!known(cur)) mark(start, end, unknownKind(store, width, cur) === 2);
    else points.push(end, edge(cur, view.to));
  }
  return { type: "real", ...emptyBase(input, buildGaps(model.gaps, view, widthPx)), points, labels: [], unknown };
}

function buildEvent(model: RowModel, input: RowInput, store: Store, view: TimeRange, widthPx: number, stats: RowBuildStats): EventRowDraw {
  const { times } = model;
  const ppt = widthPx / (view.to - view.from);
  const pulses: number[] = [];
  const first = lowerBound(times, store, view.from, 0, store.n, stats);
  stats.columns++;
  walkColumns(times, store, view, widthPx, first, (_c, lo) => { pulses.push((times[store.ts[lo]!]! - view.from) * ppt); }, stats);
  return { type: "event", ...emptyBase(input, buildGaps(model.gaps, view, widthPx)), pulses };
}

/** What one row draws in `view` at `widthPx` (a not-loaded row draws as an empty scalar). */
export function buildDigitalRow(model: RowModel, input: RowInput, view: TimeRange, widthPx: number, stats: RowBuildStats = newBuildStats()): DigitalRowDraw {
  const store = input.store;
  if (!store || !(widthPx > 0) || !(view.to > view.from)) {
    return { type: "scalar", ...emptyBase(input, []), segments: [], edges: [], density: [] };
  }
  switch (store.kind) {
    case "bit": return buildScalar(model, input, store, view, widthPx, stats);
    case "real": return buildReal(model, input, store, view, widthPx, stats);
    case "event": return buildEvent(model, input, store, view, widthPx, stats);
    default: if (input.curve && store.kind === "vec") return buildCurve(model, input, store, input.curve, view, widthPx, stats);
      return buildBus(model, input, store, view, widthPx, stats);
  }
}

/** The changes in the pixel column under `x`, for the tooltip of a density block (`142 changes here`). */
export function columnAt(model: RowModel, store: Store, view: TimeRange, widthPx: number, x: number, stats?: ProbeCounter): { column: number; count: number; lo: number; hi: number } | null {
  const columns = columnCount(widthPx);
  const column = Math.floor(x);
  if (!(widthPx > 0) || column < 0 || column >= columns) return null;
  const lo = lowerBound(model.times, store, columnStart(view, widthPx, column), 0, store.n, stats);
  const hi = lowerBound(model.times, store, columnStart(view, widthPx, column + 1), lo, store.n, stats);
  return { column, count: hi - lo, lo, hi };
}

// ---------------------------------------------------------------------------------------------------------------------
// Cache: results per (row, viewport, width); a view change drops them all

const storeIds = new WeakMap<object, number>();
let nextStoreId = 1;
function idOf(value: object | null | undefined): number {
  if (!value) return 0;
  let id = storeIds.get(value);
  if (id === undefined) { id = nextStoreId++; storeIds.set(value, id); }
  return id;
}

/**
 * Remembers the built content of rows while the view stays the same, so a selection change, a theme change or a cursor move
 * costs no search at all. `rows` hands out the cached content with the row's own position, selection and colour applied.
 */
export class RowCache {
  private entries = new Map<string, DigitalRowDraw>();
  private viewKey = "";
  hits = 0;
  misses = 0;

  constructor(private readonly limit = 512) {}

  clear(): void {
    this.entries.clear();
    this.viewKey = "";
  }

  get(model: RowModel, input: RowInput, view: TimeRange, widthPx: number, stats?: RowBuildStats): DigitalRowDraw {
    const viewKey = `${view.from}|${view.to}|${widthPx}`;
    if (viewKey !== this.viewKey) { this.entries.clear(); this.viewKey = viewKey; }
    // The points of a real value and of a curve carry canvas y, so the position is part of the key; the others are position independent.
    const curve = input.curve ? `${input.curve.line ? "line" : "steps"}${input.curve.signed ? "-" : ""}` : "";
    const where = input.store?.kind === "real" || curve ? Math.round(input.box.y * 4) : 0;
    const key = `${idOf(input.store)}|${input.width}|${input.radix ?? ""}|${idOf(input.names)}|${Math.round(input.box.h * 4)}|${where}|${curve}`;
    let row = this.entries.get(key);
    if (row) this.hits++;
    else {
      this.misses++;
      row = buildDigitalRow(model, input, view, widthPx, stats);
      if (this.entries.size >= this.limit) this.entries.delete(this.entries.keys().next().value as string);
      this.entries.set(key, row);
    }
    // The content is shared; position, selection and colour belong to the row, so they are applied to a copy.
    return { ...row, y: input.box.y, h: input.box.h, selected: input.selected, color: input.color, alt: input.alt } as DigitalRowDraw;
  }
}
