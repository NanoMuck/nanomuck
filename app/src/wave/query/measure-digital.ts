/**
 * Digital pulse metrics (docs/WAVEFORM_V2.md 3.1 MEA-01): period, frequency, duty, widths of a single-bit row.
 *
 * Definitions (printed under the numbers by the panel): the period is the time between like-direction edges (rising
 * to rising), duty is the time the row is high over the period, a cycle is one complete period. Between two cursors the
 * rising edges in [A, B] count: the period is (last - first) / (edges - 1), and high, low and duty are taken over the
 * complete periods between the first and the last of them. Edges that involve x or z are not counted; they are reported
 * as unknown transitions. All times are timescale ticks; `frequency` is in hertz and absent when the file has no
 * timescale (raw ticks).
 */
import type { DigitalModel, StateCode, Store } from "../model/types";
import { secondsPerTick } from "../model/time";
import { changeAt, classifyEdge, detectLanguage, lowerBound, upperBound, type EdgeLanguage } from "./digital";

export interface PulseSpec {
  /** Cursor times in ticks, or null when the cursor is not placed. */
  a: number | null;
  b: number | null;
  /** The visible window, used when no cursor is placed. */
  from: number;
  to: number;
}

export interface PulseMetrics {
  /** pair: two cursors; single: the pulse under one cursor; window: statistics of the window; none: nothing to measure. */
  mode: "pair" | "single" | "window" | "none";
  /** Transitions in the measured span that involve x, z or another unknown state (not counted as edges). */
  unknownTransitions: number;
  /** Rising edges counted. */
  edges: number;
  period?: number;
  frequency?: number;
  high?: number;
  low?: number;
  /** High time over the period, 0 to 1. */
  duty?: number;
  /** Complete periods between the first and the last rising edge counted. */
  cycles?: number;
  /** The pulse that contains the cursor (single). `open` when no later change ends it. */
  pulse?: { level: StateCode; start: number; end: number; width: number; open: boolean };
  /** window mode: periods between consecutive rising edges. */
  periods?: number;
  periodMin?: number;
  periodMean?: number;
  periodMax?: number;
}

const isUnknown = (state: number) => state !== 0 && state !== 1 && state !== 6 && state !== 7;

/** Rising edges (known) with their times in `[lo, hi]`, and the unknown transitions in the same span. */
function scan(times: Float64Array, store: Store, lo: number, hi: number, language: EdgeLanguage, inclusiveLow: boolean): { rises: number[]; unknown: number } {
  const rises: number[] = [];
  let unknown = 0;
  const start = inclusiveLow ? lowerBound(times, store, lo) : upperBound(times, store, lo);
  for (let i = Math.max(start, 0); i < store.n; i++) {
    const time = times[store.ts[i]!]!;
    if (time > hi) break;
    if (i === 0) continue;
    const from = store.state![i - 1]!;
    const to = store.state![i]!;
    if (isUnknown(from) || isUnknown(to)) unknown++;
    const edge = classifyEdge(from, to, language);
    if (edge && !edge.unknown && edge.kind === "rise") rises.push(time);
  }
  return { rises, unknown };
}

/** Time spent high, low and unknown over `[lo, hi]`. */
function levelTimes(times: Float64Array, store: Store, lo: number, hi: number): { high: number; low: number; unknown: number } {
  const totals = { high: 0, low: 0, unknown: 0 };
  let at = lo;
  const first = changeAt(times, store, lo);
  let state = first >= 0 ? store.state![first]! : 2;
  const add = (until: number) => {
    const span = Math.max(0, until - at);
    if (state === 1 || state === 7) totals.high += span; else if (state === 0 || state === 6) totals.low += span; else totals.unknown += span;
    at = until;
  };
  for (let i = first + 1; i < store.n; i++) {
    const time = times[store.ts[i]!]!;
    if (time > hi) break;
    add(time);
    state = store.state![i]!;
  }
  add(hi);
  return totals;
}

export function measurePulse(model: DigitalModel, store: Store, spec: PulseSpec, language: EdgeLanguage = detectLanguage(model)): PulseMetrics {
  const none: PulseMetrics = { mode: "none", unknownTransitions: 0, edges: 0 };
  if (store.kind !== "bit" || store.n === 0) return none;
  const times = model.times;
  const seconds = secondsPerTick(model.timescale);
  const hertz = (period: number) => (Number.isFinite(seconds) && period > 0 ? 1 / (period * seconds) : undefined);

  if (spec.a !== null && spec.b !== null && spec.a !== spec.b) {
    // The rising edges in [A, B], both ends included. A period runs between like edges, so the complete periods lie between
    // the first and the last of them, wherever the cursors stand; one edge alone measures nothing.
    const { rises, unknown } = scan(times, store, Math.min(spec.a, spec.b), Math.max(spec.a, spec.b), language, true);
    const result: PulseMetrics = { mode: "pair", unknownTransitions: unknown, edges: rises.length };
    if (rises.length >= 2) {
      const first = rises[0]!;
      const last = rises[rises.length - 1]!;
      const cycles = rises.length - 1;
      const period = (last - first) / cycles;
      const level = levelTimes(times, store, first, last);
      result.cycles = cycles;
      result.period = period;
      result.high = level.high / cycles;
      result.low = level.low / cycles;
      result.duty = level.high / (last - first);
      const f = hertz(period);
      if (f !== undefined) result.frequency = f;
    }
    return result;
  }

  const single = spec.a ?? spec.b;
  if (single !== null) {
    const i = changeAt(times, store, single);
    if (i < 0) return none;
    const start = times[store.ts[i]!]!;
    const open = i + 1 >= store.n;
    const end = open ? Math.max(model.endTime, start) : times[store.ts[i + 1]!]!;
    return { mode: "single", unknownTransitions: 0, edges: 0, pulse: { level: store.state![i]! as StateCode, start, end, width: end - start, open } };
  }

  const { rises, unknown } = scan(times, store, spec.from, spec.to, language, true);
  if (rises.length < 2) return { mode: "window", unknownTransitions: unknown, edges: rises.length };
  let min = Infinity;
  let max = 0;
  for (let k = 1; k < rises.length; k++) { const period = rises[k]! - rises[k - 1]!; if (period < min) min = period; if (period > max) max = period; }
  const mean = (rises[rises.length - 1]! - rises[0]!) / (rises.length - 1);
  const result: PulseMetrics = {
    mode: "window", unknownTransitions: unknown, edges: rises.length, periods: rises.length - 1, cycles: rises.length - 1,
    periodMin: min, periodMean: mean, periodMax: max, period: mean,
  };
  const f = hertz(mean);
  if (f !== undefined) result.frequency = f;
  return result;
}
