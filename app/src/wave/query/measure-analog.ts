/**
 * Analog measurements (MEA-01 to MEA-05, docs/WAVEFORM_V2.md 3.2): window statistics on prefix sums, levels, level
 * crossings, edge metrics, delay, settling, slew, pulse metrics and the frequency-response readouts. Pure functions on
 * typed arrays, no DOM; the worker or the panel calls them for the span the user chose.
 *
 * CONVENTIONS, stated once because the numbers depend on them:
 *  - The signal is the piecewise-linear line through the samples. A duplicate x is a vertical step (never a division by
 *    zero). NaN is a gap: statistics skip it (and say how much time they covered), crossings never span it, nothing is
 *    interpolated across it. A descending x column is read backwards (`ascending`), so every x here is rising.
 *  - Statistics: mean = trapezoid of y over the span / covered duration; RMS = sqrt(trapezoid of y^2 / duration). The
 *    squares are integrated as samples of their own (`(y0^2 + y1^2) / 2 * dx`), which is the named quadrature of the
 *    spec: exact for a ramp and within 0.2 % for a sine at 12 points per period. At a cut inside an interval the
 *    interpolated y is used, so a window need not start on a sample.
 *  - The settled level ("top") is the time-weighted median of the last 20 % of the span; the tail must be flat or the
 *    result is `no-settled-level`. For the edge metrics flat means that the whole tail stays within top +- the settling
 *    band (the same band the settling time is read with), so a trace that has settled for the one has a top for the
 *    other; for the other levels it means a range of at most 1 % of the amplitude. "Base" is the value at the span start.
 *    Base to top must also be at least 40 % of the span's whole range (a step that overshoots by 150 % still is), else the
 *    result is `no-edge`: pulses that start at 0 V and end flat at 2 mV have no step of 2 mV to measure.
 *    A histogram mode (256 bins, time weighted) is the option for traces without a clean tail.
 *  - Crossings are linear interpolations; "high" means y >= level. A touch (the trace reaches the level and turns
 *    back, exactly on a sample) is no crossing.
 *  - Nothing is extrapolated: a level or frequency the data does not reach is a `not-reached` / `level-not-reached`
 *    result, never a number. Results carry reason CODES; the words the user sees live in ui/strings.ts.
 */
import type { AnalogTrace } from "../model/types";
import { magToDb } from "../model/analog";
import { ascending, interpolate, lastAtOrBefore, type Series } from "./analog";

export type Reason = "no-settled-level" | "level-not-reached" | "not-reached" | "no-edge" | "no-span" | "no-data";
export interface Fail { ok: false; reason: Reason; detail?: Record<string, number> }
export type Result<T> = ({ ok: true } & T) | Fail;
export type Reading<T> = { ok: true; value: T } | { ok: false; reason: "not-reached" };

const fail = (reason: Reason, detail?: Record<string, number>): Fail => (detail ? { ok: false, reason, detail } : { ok: false, reason });
const reached = <T>(value: T): Reading<T> => ({ ok: true, value });
const NOT_REACHED: Reading<never> = { ok: false, reason: "not-reached" };

// ---------------------------------------------------------------------------------------------------------------------
// Window statistics (MEA-02, B21)

export interface StatsIndex {
  /** Ascending copies are kept only when the sweep runs downwards. */
  x: Float64Array;
  y: Float64Array;
  /** Cumulative trapezoid of y and of y^2 at each sample (Neumaier summation). */
  area: Float64Array;
  square: Float64Array;
  /** Cumulative duration with data (gaps excluded); null when the trace has no gap (then it is `x - x[0]`). */
  cover: Float64Array | null;
}

/** What a query touched: prefix entries read and samples scanned (the unit test of B21 counts them). */
export interface StatsCounters { prefix: number; scanned: number }

/** Builds the prefix sums of one trace once; every [A, B] statistic after that reads a handful of entries. */
export function buildStatsIndex(xIn: Float64Array, yIn: Float64Array): StatsIndex {
  const { x, y } = ascending(xIn, yIn);
  const n = x.length;
  const area = new Float64Array(n);
  const square = new Float64Array(n);
  let cover: Float64Array | null = null;
  let sumA = 0, compA = 0, sumS = 0, compS = 0, sumC = 0;
  for (let k = 0; k + 1 < n; k++) {
    const y0 = y[k]!;
    const y1 = y[k + 1]!;
    const dx = x[k + 1]! - x[k]!;
    if (y0 !== y0 || y1 !== y1) {
      if (cover === null) {
        cover = new Float64Array(n);
        for (let j = 1; j <= k; j++) cover[j] = x[j]! - x[0]!;
      }
    } else {
      const a = (y0 + y1) * 0.5 * dx;
      const s = (y0 * y0 + y1 * y1) * 0.5 * dx;
      let t = sumA + a;
      compA += Math.abs(sumA) >= Math.abs(a) ? (sumA - t) + a : (a - t) + sumA;
      sumA = t;
      t = sumS + s;
      compS += Math.abs(sumS) >= Math.abs(s) ? (sumS - t) + s : (s - t) + sumS;
      sumS = t;
      sumC += dx;
    }
    area[k + 1] = sumA + compA;
    square[k + 1] = sumS + compS;
    if (cover) cover[k + 1] = sumC;
  }
  return { x, y, area, square, cover };
}

export interface WindowStats {
  /** The window after clipping to the data. */
  from: number;
  to: number;
  /** Duration that holds data (gaps excluded); the divisor of the mean and the RMS. */
  duration: number;
  min: number;
  max: number;
  peakToPeak: number;
  /** x of the first minimum and maximum (a cut end counts). */
  tMin: number;
  tMax: number;
  mean: number;
  rms: number;
  /** The trapezoid of y over the window. */
  integral: number;
  /** Samples inside [from, to]. */
  samples: number;
}

interface Cumulative { area: number; square: number; cover: number; y: number }

function cumulative(ix: StatsIndex, q: number, counters?: StatsCounters): Cumulative {
  const { x, y, area, square, cover } = ix;
  const n = x.length;
  const i = Math.max(0, lastAtOrBefore(x, q));
  if (counters) counters.prefix += 3;
  const base: Cumulative = { area: area[i]!, square: square[i]!, cover: cover ? cover[i]! : x[i]! - x[0]!, y: y[i]! };
  if (i >= n - 1 || x[i] === q) return base;
  const y0 = y[i]!;
  const y1 = y[i + 1]!;
  if (y0 !== y0 || y1 !== y1) return { ...base, y: NaN };
  const dq = q - x[i]!;
  const yq = y0 + (y1 - y0) * (dq / (x[i + 1]! - x[i]!));
  return { area: base.area + (y0 + yq) * 0.5 * dq, square: base.square + (y0 * y0 + yq * yq) * 0.5 * dq, cover: base.cover + dq, y: yq };
}

/** Statistics of one trace over [from, to] (swapped when reversed, clipped to the data); null when the window is outside the data. */
export function windowStats(ix: StatsIndex, fromIn: number, toIn: number, counters?: StatsCounters): WindowStats | null {
  const { x, y } = ix;
  const n = x.length;
  if (n === 0 || fromIn !== fromIn || toIn !== toIn) return null;
  let a = Math.min(fromIn, toIn);
  let b = Math.max(fromIn, toIn);
  if (b < x[0]! || a > x[n - 1]!) return null;
  a = Math.max(a, x[0]!);
  b = Math.min(b, x[n - 1]!);
  const ca = cumulative(ix, a, counters);
  const cb = cumulative(ix, b, counters);
  // Minimum and maximum by scan: the interpolated ends and every sample inside.
  let min = Infinity, max = -Infinity, tMin = a, tMax = a, samples = 0;
  const take = (v: number, t: number) => {
    if (v !== v) return;
    if (v < min) { min = v; tMin = t; }
    if (v > max) { max = v; tMax = t; }
  };
  take(ca.y, a);
  let lo = Math.max(0, lastAtOrBefore(x, a));
  if (x[lo]! < a) lo++;
  for (let i = lo; i < n && x[i]! <= b; i++) {
    take(y[i]!, x[i]!);
    samples++;
  }
  if (counters) counters.scanned += samples;
  take(cb.y, b);
  if (!(min <= max)) return null;
  const duration = cb.cover - ca.cover;
  const integral = cb.area - ca.area;
  const squares = cb.square - ca.square;
  const point = !(b > a);
  return {
    from: a, to: b, duration: point ? 0 : duration, min, max, peakToPeak: max - min, tMin, tMax,
    mean: point ? ca.y : duration > 0 ? integral / duration : NaN,
    rms: point ? Math.abs(ca.y) : duration > 0 ? Math.sqrt(Math.max(0, squares) / duration) : NaN,
    integral: point ? 0 : integral,
    samples,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Spans, segments and crossings (MEA-03)

interface Span { s: Series; a: number; b: number }

function spanOf(xIn: Float64Array, yIn: Float64Array, from?: number, to?: number): Span | null {
  const s = ascending(xIn, yIn);
  const n = s.x.length;
  if (n < 2) return null;
  const a = Math.max(from ?? s.x[0]!, s.x[0]!);
  const b = Math.min(to ?? s.x[n - 1]!, s.x[n - 1]!);
  return b > a ? { s, a, b } : null;
}

/** Calls `cb(xa, ya, xb, yb)` for each line segment of the signal inside [a, b], clipped; gap segments are skipped. */
function eachSegment(s: Series, a: number, b: number, cb: (xa: number, ya: number, xb: number, yb: number) => void): void {
  const { x, y } = s;
  const n = x.length;
  for (let i = Math.max(0, lastAtOrBefore(x, a)); i < n - 1 && x[i]! < b; i++) {
    const x0 = x[i]!, x1 = x[i + 1]!, y0 = y[i]!, y1 = y[i + 1]!;
    if (x1 <= x0 || y0 !== y0 || y1 !== y1 || x1 <= a) continue;
    const xa = Math.max(x0, a), xb = Math.min(x1, b);
    const slope = (y1 - y0) / (x1 - x0);
    cb(xa, xa === x0 ? y0 : y0 + slope * (xa - x0), xb, xb === x1 ? y1 : y0 + slope * (xb - x0));
  }
}

export interface Crossing {
  x: number;
  rising: boolean;
  /** The sample before the crossing, in the ascending reading of the series (a downward sweep is read backwards). */
  index: number;
}

function crossingsIn(s: Series, level: number, a: number, b: number): Crossing[] {
  const { x, y } = s;
  const n = x.length;
  const out: Crossing[] = [];
  for (let i = Math.max(0, lastAtOrBefore(x, a)); i < n - 1 && x[i]! <= b; i++) {
    const y0 = y[i]! - level;
    const y1 = y[i + 1]! - level;
    if (y0 !== y0 || y1 !== y1) continue;
    let t: number;
    let rising: boolean;
    if (y0 < 0 && y1 >= 0) { rising = true; t = x[i]! + (-y0 / (y1 - y0)) * (x[i + 1]! - x[i]!); }
    else if (y0 >= 0 && y1 < 0) { rising = false; t = x[i]! + (y0 / (y0 - y1)) * (x[i + 1]! - x[i]!); }
    else continue;
    if (t < a || t > b) continue;
    out.push({ x: t, rising, index: i });
  }
  // A touch is no crossing: a rise and a fall at one and the same sample.
  for (let k = 0; k + 1 < out.length; k++) {
    if (out[k]!.x === out[k + 1]!.x && out[k]!.rising !== out[k + 1]!.rising) { out.splice(k, 2); k--; }
  }
  return out;
}

export interface CrossingOptions {
  edge?: "rising" | "falling" | "either";
  from?: number;
  to?: number;
}

/** The crossings of `level` inside the span, linearly interpolated, in x order. None at all is `level-not-reached`. */
export function crossings(x: Float64Array, y: Float64Array, level: number, options: CrossingOptions = {}): Result<{ crossings: Crossing[]; level: number }> {
  const span = spanOf(x, y, options.from, options.to);
  if (!span) return fail("no-span");
  const edge = options.edge ?? "either";
  const list = crossingsIn(span.s, level, span.a, span.b).filter((c) => edge === "either" || c.rising === (edge === "rising"));
  return list.length > 0 ? { ok: true, crossings: list, level } : fail("level-not-reached", { level });
}

/** The next (direction 1) or previous (-1) crossing strictly after or before `from`: what `N` and `Shift+N` jump to. */
export function stepCrossing(list: readonly Crossing[], from: number, direction: 1 | -1): Crossing | null {
  if (direction === 1) { for (const c of list) if (c.x > from) return c; return null; }
  for (let i = list.length - 1; i >= 0; i--) if (list[i]!.x < from) return list[i]!;
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Levels (MEA-04)

export interface Levels {
  base: number;
  top: number;
  /** top - base (signed). */
  amplitude: number;
  direction: 1 | -1;
  method: "tail" | "histogram" | "explicit";
  /** Range of the tail the top was taken from (tail method only). */
  tailRange?: number;
}

export interface LevelOptions {
  from?: number;
  to?: number;
  method?: "tail" | "histogram";
  /** Fraction of the span the settled tail covers, default 0.2. */
  tail?: number;
  /** The tail may move by at most this fraction of the amplitude, default 0.01. */
  flatness?: number;
  /** Instead of `flatness`: the whole tail lies within top +- this fraction of the amplitude (the settling band). */
  band?: number;
  bins?: number;
  /** Explicit levels (the user typed them): nothing is measured. */
  explicit?: { base: number; top: number };
}

function valueAt(s: Series, q: number): number {
  const v = interpolate(s.x, s.y, q, { descending: false });
  if (v === v) return v;
  const { x, y } = s;
  for (let i = Math.max(0, lastAtOrBefore(x, q)); i < x.length; i++) if (y[i]! === y[i]!) return y[i]!;
  return NaN;
}

interface Segments { n: number; len: Float64Array; ya: Float64Array; yb: Float64Array; total: number; min: number; max: number }

function collect(s: Series, a: number, b: number): Segments {
  const cap = Math.max(2, s.x.length);
  const seg: Segments = { n: 0, len: new Float64Array(Math.min(cap, 1 << 20)), ya: new Float64Array(Math.min(cap, 1 << 20)), yb: new Float64Array(Math.min(cap, 1 << 20)), total: 0, min: Infinity, max: -Infinity };
  eachSegment(s, a, b, (xa, ya, xb, yb) => {
    if (seg.n === seg.len.length) {
      for (const key of ["len", "ya", "yb"] as const) { const bigger = new Float64Array(seg.n * 2); bigger.set(seg[key]); seg[key] = bigger; }
    }
    seg.len[seg.n] = xb - xa;
    seg.ya[seg.n] = ya;
    seg.yb[seg.n] = yb;
    seg.n++;
    seg.total += xb - xa;
    if (ya < seg.min) seg.min = ya;
    if (yb < seg.min) seg.min = yb;
    if (ya > seg.max) seg.max = ya;
    if (yb > seg.max) seg.max = yb;
  });
  return seg;
}

/** The time-weighted median of the piecewise-linear signal of `seg`: the level below which it spends half its time. */
function timeMedian(seg: Segments): number {
  if (seg.n === 0) return NaN;
  const half = seg.total / 2;
  let lo = seg.min;
  let hi = seg.max;
  for (let it = 0; it < 64 && hi > lo && hi - lo > 1e-13 * Math.max(Math.abs(lo), Math.abs(hi)); it++) {
    const mid = 0.5 * (lo + hi);
    let below = 0;
    for (let k = 0; k < seg.n; k++) {
      const p = seg.ya[k]!, q = seg.yb[k]!;
      if (p <= mid && q <= mid) below += seg.len[k]!;
      else if (p > mid && q > mid) continue;
      else { const low = p < q ? p : q, high = p < q ? q : p; below += seg.len[k]! * ((mid - low) / (high - low)); }
    }
    if (below >= half) hi = mid; else lo = mid;
  }
  return 0.5 * (lo + hi);
}

/** Levels by histogram: the modes of the lower and the upper half of a time-weighted histogram (256 bins by default). */
function histogramLevels(s: Series, a: number, b: number, bins: number): { low: number; high: number } | null {
  let ymin = Infinity, ymax = -Infinity;
  eachSegment(s, a, b, (_xa, ya, _xb, yb) => { ymin = Math.min(ymin, ya, yb); ymax = Math.max(ymax, ya, yb); });
  if (!(ymax > ymin)) return null;
  const w = new Float64Array(bins);
  const binW = (ymax - ymin) / bins;
  const bin = (v: number) => Math.min(bins - 1, Math.max(0, Math.floor((v - ymin) / binW)));
  eachSegment(s, a, b, (xa, ya, xb, yb) => {
    const len = xb - xa;
    if (ya === yb) { w[bin(ya)]! += len; return; }
    const lo = Math.min(ya, yb), hi = Math.max(ya, yb);
    const first = bin(lo), last = bin(hi);
    if (first === last) { w[first]! += len; return; }
    for (let k = first; k <= last; k++) {
      const from = Math.max(lo, ymin + k * binW), to = Math.min(hi, ymin + (k + 1) * binW);
      if (to > from) w[k]! += len * ((to - from) / (hi - lo));
    }
  });
  const mid = bin((ymin + ymax) / 2);
  const mode = (from: number, to: number): number => {
    let best = from;
    for (let k = from; k <= to; k++) if (w[k]! > w[best]!) best = k;
    let sum = 0, weight = 0;
    for (let k = Math.max(from, best - 1); k <= Math.min(to, best + 1); k++) { sum += w[k]! * (ymin + (k + 0.5) * binW); weight += w[k]!; }
    return weight > 0 ? sum / weight : ymin + (best + 0.5) * binW;
  };
  return { low: mode(0, mid), high: mode(mid + 1 <= bins - 1 ? mid + 1 : mid, bins - 1) };
}

/** The least part of the span's range that the step from base to a settled top must cover. */
const STEP_SHARE = 0.4;

/** Base and top of the trace over the span (see the header for the definitions). */
export function levels(x: Float64Array, y: Float64Array, options: LevelOptions = {}): Result<Levels> {
  if (options.explicit) {
    const { base, top } = options.explicit;
    return top === base ? fail("no-edge") : { ok: true, base, top, amplitude: top - base, direction: top > base ? 1 : -1, method: "explicit" };
  }
  const span = spanOf(x, y, options.from, options.to);
  if (!span) return fail("no-span");
  const { s, a, b } = span;
  const base = valueAt(s, a);
  if (options.method === "histogram") {
    const h = histogramLevels(s, a, b, options.bins ?? 256);
    if (!h) return fail("no-edge");
    // The trace starts at its base: the mode nearer to the value at the span start is the base.
    const lowFirst = Math.abs(base - h.low) <= Math.abs(base - h.high);
    const bv = lowFirst ? h.low : h.high;
    const tv = lowFirst ? h.high : h.low;
    return { ok: true, base: bv, top: tv, amplitude: tv - bv, direction: tv > bv ? 1 : -1, method: "histogram" };
  }
  const tailFraction = options.tail ?? 0.2;
  const seg = collect(s, a + (1 - tailFraction) * (b - a), b);
  if (seg.n === 0 || !(base === base)) return fail("no-data");
  const top = timeMedian(seg);
  const amplitude = top - base;
  const tailRange = seg.max - seg.min;
  const within = options.band === undefined ? tailRange <= (options.flatness ?? 0.01) * Math.abs(amplitude)
    : Math.max(seg.max - top, top - seg.min) <= options.band * Math.abs(amplitude);
  const flat = amplitude === 0 ? tailRange === 0 : within;
  if (!flat) return fail("no-settled-level", { base, top, tailRange });
  let low = Infinity, high = -Infinity;
  eachSegment(s, a, b, (_xa, ya, _xb, yb) => { low = Math.min(low, ya, yb); high = Math.max(high, ya, yb); });
  if (amplitude === 0 || Math.abs(amplitude) < STEP_SHARE * (high - low)) return fail("no-edge", { base, top });
  return { ok: true, base, top, amplitude, direction: amplitude > 0 ? 1 : -1, method: "tail", tailRange };
}

/** The default threshold of MEA-01 and MEA-03: halfway between base and top; the histogram, then the extremes, when there is no settled tail. */
export function defaultLevel(x: Float64Array, y: Float64Array, from?: number, to?: number): { level: number; method: "tail" | "histogram" | "range" } | null {
  const tail = levels(x, y, { from, to });
  if (tail.ok) return { level: (tail.base + tail.top) / 2, method: "tail" };
  const hist = levels(x, y, { from, to, method: "histogram" });
  if (hist.ok) return { level: (hist.base + hist.top) / 2, method: "histogram" };
  const span = spanOf(x, y, from, to);
  if (!span) return null;
  let min = Infinity, max = -Infinity;
  eachSegment(span.s, span.a, span.b, (_xa, ya, _xb, yb) => { min = Math.min(min, ya, yb); max = Math.max(max, ya, yb); });
  return max > min ? { level: (min + max) / 2, method: "range" } : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Edge metrics (MEA-04)

export interface EdgeOptions extends LevelOptions {
  /** The rise and fall fractions of the amplitude, default 0.1 and 0.9 (0.2 and 0.8 selectable). */
  low?: number;
  high?: number;
  /** The settling band as a percentage of the amplitude, default 2. */
  settlePercent?: number;
}

export interface EdgeMetrics extends Levels {
  /** The levels the transition time was measured between. */
  lowLevel: number;
  highLevel: number;
  /** x where the trace crosses the low and the high level on its edge. */
  start: number;
  end: number;
  riseTime: number | null;
  fallTime: number | null;
  /** x of the 50 % crossing of the edge (the delay reference). */
  mid: number;
  /** (extreme - top) / |amplitude| beyond the top, and beyond the base on the other side; never negative. */
  overshoot: number;
  undershoot: number;
  /** Absolute x of the last time the trace is outside top +- band; null when it is still outside at the end of the span. */
  settleAt: number | null;
  /** `settleAt` minus the span start. */
  settling: number | null;
  /** The span the metrics were measured over. */
  from: number;
  to: number;
  slew: { max: number; at: number } | null;
}

function edgeCrossings(s: Series, level: number, dir: 1 | -1, a: number, b: number): Crossing[] {
  return crossingsIn(s, level, a, b).filter((c) => c.rising === (dir === 1));
}

/** Base, top, rise or fall time, overshoot, undershoot, settling and slew of the first edge of the trace in the span. */
export function edgeMetrics(x: Float64Array, y: Float64Array, options: EdgeOptions = {}): Result<EdgeMetrics> {
  const span = spanOf(x, y, options.from, options.to);
  if (!span) return fail("no-span");
  const { s, a, b } = span;
  const settleFraction = (options.settlePercent ?? 2) / 100;
  // One band for both questions: the tail that gives the top is settled when it stays inside the settling band.
  const lv = levels(x, y, { band: settleFraction, ...options });
  if (!lv.ok) return lv;
  const lowFraction = options.low ?? 0.1;
  const highFraction = options.high ?? 0.9;
  const { base, top, amplitude, direction } = lv;
  const lowLevel = base + lowFraction * amplitude;
  const highLevel = base + highFraction * amplitude;
  const highs = edgeCrossings(s, highLevel, direction, a, b);
  if (highs.length === 0) return fail("level-not-reached", { level: highLevel });
  const end = highs[0]!.x;
  const lows = edgeCrossings(s, lowLevel, direction, a, end);
  if (lows.length === 0) return fail("level-not-reached", { level: lowLevel });
  const start = lows[lows.length - 1]!.x;
  const mids = edgeCrossings(s, base + 0.5 * amplitude, direction, a, b);
  // Extremes over the span from the start of the edge (overshoot) and over the whole span (undershoot).
  let ext = direction > 0 ? -Infinity : Infinity;
  let opp = direction > 0 ? Infinity : -Infinity;
  eachSegment(s, a, b, (_xa, ya, xb, yb) => {
    const hi = Math.max(ya, yb), lo = Math.min(ya, yb);
    if (direction > 0) { if (xb > start) ext = Math.max(ext, hi); opp = Math.min(opp, lo); }
    else { if (xb > start) ext = Math.min(ext, lo); opp = Math.max(opp, hi); }
  });
  const size = Math.abs(amplitude);
  const overshoot = Math.max(0, direction * (ext - top)) / size;
  const undershoot = Math.max(0, direction * (base - opp)) / size;
  // Settling: walk the segments in order; the last one that leaves the band for good gives the time. A segment that ends
  // outside the band means "not settled yet" until a later segment re-enters it.
  const band = settleFraction * size;
  let settleAt: number | null = a;
  eachSegment(s, a, b, (xa, ya, xb, yb) => {
    const outA = Math.abs(ya - top) > band;
    const outB = Math.abs(yb - top) > band;
    if (outB) settleAt = null;
    else if (outA) {
      const boundary = ya > top ? top + band : top - band;
      settleAt = xa + ((boundary - ya) / (yb - ya)) * (xb - xa);
    }
  });
  // Maximum slew over the span: the steepest line segment (a vertical step has no finite slope and is skipped).
  let slew: { max: number; at: number } | null = null;
  eachSegment(s, a, b, (xa, ya, xb, yb) => {
    if (xb <= xa) return;
    const rate = (yb - ya) / (xb - xa);
    if (slew === null || Math.abs(rate) > Math.abs(slew.max)) slew = { max: rate, at: (xa + xb) / 2 };
  });
  const transition = end - start;
  return {
    ok: true, base, top, amplitude, direction, method: lv.method, ...(lv.tailRange !== undefined ? { tailRange: lv.tailRange } : {}),
    lowLevel, highLevel, start, end, riseTime: direction > 0 ? transition : null, fallTime: direction < 0 ? transition : null,
    mid: mids.length > 0 ? mids[0]!.x : (start + end) / 2, overshoot, undershoot,
    settleAt, settling: settleAt === null ? null : (settleAt as number) - a, from: a, to: b, slew,
  };
}

export interface DelayOptions {
  from?: number;
  to?: number;
  /** Levels per trace: by default each trace's own 50 % between its base and top. */
  levelA?: LevelOptions["method"] | { level: number; edge: "rising" | "falling" };
  levelB?: LevelOptions["method"] | { level: number; edge: "rising" | "falling" };
}

function edgeTime(x: Float64Array, y: Float64Array, spec: DelayOptions["levelA"], from?: number, to?: number): Result<{ t: number; level: number }> {
  const span = spanOf(x, y, from, to);
  if (!span) return fail("no-span");
  let level: number;
  let dir: 1 | -1;
  if (spec && typeof spec === "object") { level = spec.level; dir = spec.edge === "rising" ? 1 : -1; }
  else {
    const lv = levels(x, y, { from, to, ...(spec ? { method: spec } : {}) });
    if (!lv.ok) return lv;
    level = lv.base + 0.5 * lv.amplitude;
    dir = lv.direction;
  }
  const hits = edgeCrossings(span.s, level, dir, span.a, span.b);
  return hits.length > 0 ? { ok: true, t: hits[0]!.x, level } : fail("level-not-reached", { level });
}

/** The delay from the first edge of trace A to the first edge of trace B at 50 % of each amplitude (or at typed levels). */
export function delay(xa: Float64Array, ya: Float64Array, xb: Float64Array, yb: Float64Array, options: DelayOptions = {}): Result<{ delay: number; tA: number; tB: number; levelA: number; levelB: number }> {
  const a = edgeTime(xa, ya, options.levelA, options.from, options.to);
  if (!a.ok) return a;
  const b = edgeTime(xb, yb, options.levelB, options.from, options.to);
  if (!b.ok) return b;
  return { ok: true, delay: b.t - a.t, tA: a.t, tB: b.t, levelA: a.level, levelB: b.level };
}

// ---------------------------------------------------------------------------------------------------------------------
// Pulse metrics on an analog trace (MEA-01)

export interface PulseMetrics {
  level: number;
  levelMethod: "typed" | "tail" | "histogram" | "range";
  rising: number[];
  falling: number[];
  /** Mean over the cycles, seconds (x units); null with fewer than two edges of one kind. */
  period: number | null;
  frequency: number | null;
  /** Mean high width and duty over the full cycles (a rising edge, then a fall, then the next rising edge). */
  pulseWidth: number | null;
  duty: number | null;
  cycles: number;
}

/** Period, frequency, duty and pulse width from the crossings of a threshold (default 50 % between base and top). */
export function pulseMetrics(x: Float64Array, y: Float64Array, options: { level?: number; from?: number; to?: number } = {}): Result<PulseMetrics> {
  const span = spanOf(x, y, options.from, options.to);
  if (!span) return fail("no-span");
  let level = options.level;
  let method: PulseMetrics["levelMethod"] = "typed";
  if (level === undefined) {
    const d = defaultLevel(x, y, options.from, options.to);
    if (!d) return fail("level-not-reached");
    level = d.level;
    method = d.method;
  }
  const all = crossingsIn(span.s, level, span.a, span.b);
  if (all.length === 0) return fail("level-not-reached", { level });
  const rising = all.filter((c) => c.rising).map((c) => c.x);
  const falling = all.filter((c) => !c.rising).map((c) => c.x);
  const spacing = (list: number[]) => (list.length >= 2 ? (list[list.length - 1]! - list[0]!) / (list.length - 1) : null);
  const period = spacing(rising) ?? spacing(falling);
  let widths = 0;
  let duties = 0;
  let cycles = 0;
  for (let k = 0; k + 1 < rising.length; k++) {
    const fall = falling.find((f) => f > rising[k]! && f < rising[k + 1]!);
    if (fall === undefined) continue;
    widths += fall - rising[k]!;
    duties += (fall - rising[k]!) / (rising[k + 1]! - rising[k]!);
    cycles++;
  }
  return {
    ok: true, level, levelMethod: method, rising, falling, period, frequency: period ? 1 / period : null,
    pulseWidth: cycles > 0 ? widths / cycles : null, duty: cycles > 0 ? duties / cycles : null, cycles,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Frequency response (MEA-05)

export interface ResponseInput {
  /** Hz, ascending. */
  freq: Float64Array;
  gainDb: Float64Array;
  /** Degrees, principal values as ngspice writes them (no unwrap). */
  phaseDeg?: Float64Array;
}

/** Builds the input from a model's magnitude (or dB) trace and its phase trace; the frequencies are the model's x. */
export function toResponseInput(freq: Float64Array, gain: Pick<AnalogTrace, "role" | "y">, phase?: Pick<AnalogTrace, "y">): ResponseInput {
  const gainDb = gain.role === "db" ? gain.y : magToDb(gain.y).db;
  return phase ? { freq, gainDb, phaseDeg: phase.y } : { freq, gainDb };
}

export interface ResponseOptions {
  /** A cursor frequency: the gain (and phase) there are read. */
  at?: number;
  /** `auto` takes the DC phase rule; `inverting` forces phi0 = +-180, `noninverting` forces 0 (the panel's `Loop sign` toggle). */
  loop?: "auto" | "inverting" | "noninverting";
  /** The response is flat at the low end when it moves by at most this many dB per decade over the first 0.05 decade. */
  flatDbPerDecade?: number;
}

export interface ResponseMetrics {
  /** The lowest-frequency sample, the reference of the -3 dB bandwidth. */
  dcGainDb: number;
  gainAt: number | null;
  /** First frequency 3.01 dB under the DC gain; `not-reached` when the sweep does not hold it or starts above the pole. */
  bandwidth: Reading<number>;
  /** Every 0 dB crossing in sweep order. */
  zeroDb: { freq: number; falling: boolean }[];
  /** The last downward 0 dB crossing. */
  unityGain: Reading<number>;
  /** The maximum: refined by a parabola through three samples (dB over log f), or the sampled value. */
  peak: { freq: number; gainDb: number; refined: boolean };
  phase?: {
    unwrapped: Float64Array;
    /** The DC phase rule result, and the value used. */
    phi0Auto: number;
    phi0: number;
    phaseAt: number | null;
    phaseAtUnity: Reading<number>;
    phaseMargin: Reading<number>;
    /** The first frequency where the phase has fallen 180 degrees below phi0. */
    f180: Reading<number>;
    /** Gain margin in dB (a positive number: the gain is that far below 0 dB at f180). */
    gainMargin: Reading<number>;
  };
}

/** Unwraps a principal-value phase: a jump of more than 180 degrees between neighbours is a wrap. */
export function unwrapPhase(phase: ArrayLike<number>): Float64Array {
  const out = new Float64Array(phase.length);
  let offset = 0;
  let previous = NaN;
  for (let i = 0; i < phase.length; i++) {
    const p = phase[i]!;
    if (p !== p) { out[i] = NaN; continue; }
    if (previous === previous) {
      let d = p - previous;
      while (d > 180) { offset -= 360; d -= 360; }
      while (d < -180) { offset += 360; d += 360; }
    }
    previous = p;
    out[i] = p + offset;
  }
  return out;
}

const shownPhase = new WeakMap<object, Float64Array>();

/**
 * A trace's values as the plot, the measurements and the expressions read them: the phase of an AC run is unwrapped from the
 * lowest frequency (AXS-05); every other trace is itself. The model keeps the file's values.
 */
export function shownValues(analysis: string | undefined, trace: { role: string; y: Float64Array }): Float64Array {
  if (analysis !== "ac" || trace.role !== "phase") return trace.y;
  let out = shownPhase.get(trace.y);
  if (!out) { out = unwrapPhase(trace.y); shownPhase.set(trace.y, out); }
  return out;
}

const THREE_DB = 10 * Math.log10(2);

/** Linear interpolation of `v` at frequency `f` on a log-f axis (never extrapolated). */
function atFreq(f: Float64Array, v: Float64Array, q: number): number {
  return interpolate(f, v, q, { xScale: "log", descending: false });
}

/** Where `v` crosses `level` between samples i and i+1, interpolated on log f. */
function crossLog(f: Float64Array, v: Float64Array, i: number, level: number): number {
  const u0 = Math.log10(f[i]!), u1 = Math.log10(f[i + 1]!);
  return Math.pow(10, u0 + ((level - v[i]!) / (v[i + 1]! - v[i]!)) * (u1 - u0));
}

/** Gain at the cursor, DC gain, -3 dB bandwidth, 0 dB crossings, unity-gain frequency, peak, and with a phase the margins. */
export function responseMetrics(input: ResponseInput, options: ResponseOptions = {}): Result<ResponseMetrics> {
  // Keep the samples with a positive frequency and a finite gain, in ascending order.
  const keep: number[] = [];
  for (let i = 0; i < input.freq.length; i++) {
    const f = input.freq[i]!, g = input.gainDb[i]!;
    if (f > 0 && Number.isFinite(f) && g === g) keep.push(i);
  }
  if (keep.length < 2) return fail("no-data");
  if (input.freq[keep[0]!]! > input.freq[keep[keep.length - 1]!]!) keep.reverse();
  const f = Float64Array.from(keep, (i) => input.freq[i]!);
  const g = Float64Array.from(keep, (i) => input.gainDb[i]!);
  const p = input.phaseDeg ? Float64Array.from(keep, (i) => input.phaseDeg![i]!) : null;
  const n = f.length;
  const u = Float64Array.from(f, (v) => Math.log10(v));

  // Bandwidth: only when the response is flat at its low end, else the DC reference is not in the sweep.
  let bandwidth: Reading<number> = NOT_REACHED;
  let j = 1;
  while (j < n && u[j]! - u[0]! < 0.05 - 1e-9) j++;
  if (j < n && Math.abs(g[j]! - g[0]!) / (u[j]! - u[0]!) <= (options.flatDbPerDecade ?? 1)) {
    for (let i = 1; i < n; i++) {
      if (g[i]! <= g[0]! - THREE_DB) { bandwidth = reached(crossLog(f, g, i - 1, g[0]! - THREE_DB)); break; }
    }
  }

  const zeroDb: { freq: number; falling: boolean }[] = [];
  for (let i = 0; i + 1 < n; i++) {
    const a = g[i]!, b = g[i + 1]!;
    if (a >= 0 && b < 0) zeroDb.push({ freq: crossLog(f, g, i, 0), falling: true });
    else if (a < 0 && b >= 0) zeroDb.push({ freq: crossLog(f, g, i, 0), falling: false });
  }
  const downward = zeroDb.filter((c) => c.falling);
  const unityGain: Reading<number> = downward.length > 0 ? reached(downward[downward.length - 1]!.freq) : NOT_REACHED;

  // Peak: a parabola through the three samples around the maximum (dB over log f).
  let m = 0;
  for (let i = 1; i < n; i++) if (g[i]! > g[m]!) m = i;
  let peak = { freq: f[m]!, gainDb: g[m]!, refined: false };
  if (m > 0 && m < n - 1) {
    const x0 = u[m - 1]!, x1 = u[m]!, x2 = u[m + 1]!, y0 = g[m - 1]!, y1 = g[m]!, y2 = g[m + 1]!;
    const den = (x1 - x0) * (y1 - y2) - (x1 - x2) * (y1 - y0);
    if (den !== 0) {
      const xv = x1 - 0.5 * (((x1 - x0) ** 2) * (y1 - y2) - ((x1 - x2) ** 2) * (y1 - y0)) / den;
      if (xv >= x0 && xv <= x2) {
        // The parabola through the three points, evaluated at its vertex (Lagrange form).
        const yv = y0 * ((xv - x1) * (xv - x2)) / ((x0 - x1) * (x0 - x2)) + y1 * ((xv - x0) * (xv - x2)) / ((x1 - x0) * (x1 - x2)) + y2 * ((xv - x0) * (xv - x1)) / ((x2 - x0) * (x2 - x1));
        peak = { freq: Math.pow(10, xv), gainDb: yv, refined: true };
      }
    }
  }

  const metrics: ResponseMetrics = {
    dcGainDb: g[0]!,
    gainAt: options.at !== undefined && options.at > 0 ? (() => { const v = atFreq(f, g, options.at!); return v === v ? v : null; })() : null,
    bandwidth, zeroDb, unityGain, peak,
  };
  if (p) {
    const unwrapped = unwrapPhase(p);
    const first = unwrapped[0]!;
    const phi0Auto = first > 135 ? 180 : first < -135 ? -180 : 0;
    const phi0 = options.loop === "noninverting" ? 0 : options.loop === "inverting" ? (first >= 0 ? 180 : -180) : phi0Auto;
    const phaseAt = options.at !== undefined && options.at > 0 ? atFreq(f, unwrapped, options.at) : NaN;
    let phaseAtUnity: Reading<number> = NOT_REACHED;
    let phaseMargin: Reading<number> = NOT_REACHED;
    if (unityGain.ok) {
      const phase = atFreq(f, unwrapped, unityGain.value);
      if (phase === phase) { phaseAtUnity = reached(phase); phaseMargin = reached(180 + phase - phi0); }
    }
    let f180: Reading<number> = NOT_REACHED;
    let gainMargin: Reading<number> = NOT_REACHED;
    const target = phi0 - 180;
    for (let i = 0; i + 1 < n; i++) {
      const a = unwrapped[i]!, b = unwrapped[i + 1]!;
      if (a === a && b === b && a > target && b <= target) {
        const freq = crossLog(f, unwrapped, i, target);
        f180 = reached(freq);
        gainMargin = reached(-atFreq(f, g, freq));
        break;
      }
    }
    metrics.phase = { unwrapped, phi0Auto, phi0, phaseAt: phaseAt === phaseAt ? phaseAt : null, phaseAtUnity, phaseMargin, f180, gainMargin };
  }
  return { ok: true, ...metrics };
}
