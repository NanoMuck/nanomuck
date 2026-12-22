/**
 * Pure queries over a digital model (docs/WAVEFORM_V2.md 5.5, NAV-07, MRK-01, PRF-03; budgets B12, B13, B18).
 *
 * A row's value at `t` is the last change at or before `t`: a binary search of the change times of one store. Every
 * function that searches takes an optional `ProbeCounter`; the tests assert the bound of B13, at most
 * `2 * ceil(log2 n) + 2` probes for a pixel column, and one comparison per change for scans. Nothing here allocates per
 * change, and nothing depends on the DOM, the canvas or the worker.
 *
 * Several changes at one timestamp (glitches) are kept in file order: `stopAt` describes such a group, navigation stops
 * at a group once, and the value at that time is the last change of the group.
 */
import type { DigitalModel, StateCode, Store } from "../model/types";
import { NO_STORE } from "../model/packed";

export interface ProbeCounter {
  probes: number;
}

/** The time of change `i` of `store`. */
export function changeTime(times: Float64Array, store: Store, i: number): number {
  return times[store.ts[i]!]!;
}

/** First change in `[lo, hi)` whose time is at least `t` (`hi` when none). */
export function lowerBound(times: Float64Array, store: Store, t: number, lo = 0, hi = store.n, counter?: ProbeCounter): number {
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (counter) counter.probes++;
    if (times[store.ts[mid]!]! < t) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/** First change in `[lo, hi)` whose time is greater than `t` (`hi` when none). */
export function upperBound(times: Float64Array, store: Store, t: number, lo = 0, hi = store.n, counter?: ProbeCounter): number {
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (counter) counter.probes++;
    if (times[store.ts[mid]!]! <= t) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/**
 * `lowerBound` that starts at `from` and doubles its step before it bisects: the cost grows with the distance from
 * `from`, not with `n`, so a row of pixel columns walks its change list once. At most `2 * ceil(log2 n) + 2` probes.
 */
export function gallopLower(times: Float64Array, store: Store, t: number, from: number, counter?: ProbeCounter): number {
  const n = store.n;
  let lo = Math.min(Math.max(from, 0), n);
  if (lo >= n) return n;
  if (counter) counter.probes++;
  if (times[store.ts[lo]!]! >= t) return lo;
  let step = 1;
  let hi = lo + 1;
  while (hi < n) {
    if (counter) counter.probes++;
    if (times[store.ts[hi]!]! >= t) break;
    lo = hi;
    step *= 2;
    hi = Math.min(n, lo + step);
  }
  return lowerBound(times, store, t, lo + 1, hi, counter);
}

/** The change that holds the value at `t` (the last change at or before it), or -1 before the first change. */
export function changeAt(times: Float64Array, store: Store, t: number, counter?: ProbeCounter): number {
  return upperBound(times, store, t, 0, store.n, counter) - 1;
}

/** The first change after `t`, or -1. */
export function nextChange(times: Float64Array, store: Store, t: number, counter?: ProbeCounter): number {
  const i = upperBound(times, store, t, 0, store.n, counter);
  return i < store.n ? i : -1;
}

/** The last change before `t`, or -1. */
export function prevChange(times: Float64Array, store: Store, t: number, counter?: ProbeCounter): number {
  return lowerBound(times, store, t, 0, store.n, counter) - 1;
}

/** The store of a declaration, or undefined when its changes were not loaded. */
export function storeOf(model: Pick<DigitalModel, "header" | "stores">, decl: number): Store | undefined {
  const index = model.header.store[decl]!;
  return index === NO_STORE ? undefined : model.stores[index];
}

// ---------------------------------------------------------------------------------------------------------------------
// Stops: one per timestamp where the row changes; a glitch is a stop with several changes

export interface Stop {
  /** First and last change of the group (the same index when the row changes once at that time). */
  first: number;
  last: number;
  /** Number of changes at that time; 2 or more is a glitch. */
  count: number;
  time: number;
  timeIndex: number;
}

/** The group of changes that share the timestamp of change `i`. */
export function stopAt(times: Float64Array, store: Store, i: number): Stop {
  const ts = store.ts[i]!;
  let first = i;
  let last = i;
  while (first > 0 && store.ts[first - 1] === ts) first--;
  while (last + 1 < store.n && store.ts[last + 1] === ts) last++;
  return { first, last, count: last - first + 1, time: times[ts]!, timeIndex: ts };
}

/** The next stop after `t` (a binary search, then one group), or null. */
export function nextStop(times: Float64Array, store: Store, t: number, counter?: ProbeCounter): Stop | null {
  const i = nextChange(times, store, t, counter);
  return i < 0 ? null : stopAt(times, store, i);
}

/** The previous stop before `t`, or null. */
export function prevStop(times: Float64Array, store: Store, t: number, counter?: ProbeCounter): Stop | null {
  const i = prevChange(times, store, t, counter);
  return i < 0 ? null : stopAt(times, store, i);
}

/** The groups of two or more changes among changes `[lo, hi)` (extended to whole groups): the glitch ticks of a window. */
export function glitchStops(times: Float64Array, store: Store, lo: number, hi: number, limit = 10000): Stop[] {
  const out: Stop[] = [];
  let i = Math.max(0, lo);
  const end = Math.min(store.n, hi);
  while (i < end && out.length < limit) {
    const stop = stopAt(times, store, i);
    if (stop.count > 1) out.push(stop);
    i = stop.last + 1;
  }
  return out;
}

/** The smallest change time after `t` over several stores (the arrows with no row selected), or null. */
export function nextUnionTime(times: Float64Array, stores: Store[], t: number, counter?: ProbeCounter): number | null {
  let best: number | null = null;
  for (const store of stores) {
    const i = nextChange(times, store, t, counter);
    if (i >= 0) { const time = times[store.ts[i]!]!; if (best === null || time < best) best = time; }
  }
  return best;
}

/** The largest change time before `t` over several stores, or null. */
export function prevUnionTime(times: Float64Array, stores: Store[], t: number, counter?: ProbeCounter): number | null {
  let best: number | null = null;
  for (const store of stores) {
    const i = prevChange(times, store, t, counter);
    if (i >= 0) { const time = times[store.ts[i]!]!; if (best === null || time > best) best = time; }
  }
  return best;
}

// ---------------------------------------------------------------------------------------------------------------------
// Edges (NAV-07)

export type EdgeLanguage = "verilog" | "vhdl";
export type EdgeKind = "rise" | "fall";

export interface EdgeInfo {
  kind: EdgeKind;
  /** The transition involves x or z: it is drawn with a distinct tick and announced (`rising edge from x`). */
  unknown: boolean;
}

/**
 * Is the transition `from` to `to` (state codes 0 to 8) an edge?
 * Verilog (IEEE 1800-2017 9.4.2): rising is 0 to 1, 0 to x or z, x or z to 1; falling is the mirror. VHDL
 * (`rising_edge`): only a change between a low (0, L) and a high (1, H) level; a change from or to x, u, w, z or - is
 * not an edge.
 */
export function classifyEdge(from: number, to: number, language: EdgeLanguage): EdgeInfo | null {
  if (language === "vhdl") {
    const a = from === 0 || from === 6 ? 0 : from === 1 || from === 7 ? 1 : -1;
    const b = to === 0 || to === 6 ? 0 : to === 1 || to === 7 ? 1 : -1;
    if (a === 0 && b === 1) return { kind: "rise", unknown: false };
    if (a === 1 && b === 0) return { kind: "fall", unknown: false };
    return null;
  }
  const a = from === 0 ? 0 : from === 1 ? 1 : 2;
  const b = to === 0 ? 0 : to === 1 ? 1 : 2;
  if (a === b) return null;
  if (a === 0 || b === 1) return { kind: "rise", unknown: a === 2 || b === 2 };
  return { kind: "fall", unknown: a === 2 || b === 2 };
}

const languages = new WeakMap<DigitalModel, EdgeLanguage>();

/** VHDL rules when the file uses the states u w l h - or comes from GHDL, Verilog rules otherwise. */
export function detectLanguage(model: DigitalModel): EdgeLanguage {
  const cached = languages.get(model);
  if (cached) return cached;
  let language: EdgeLanguage = /ghdl/i.test(model.producer ?? "") ? "vhdl" : "verilog";
  for (const store of model.stores) {
    if (language === "vhdl") break;
    if (store.ext && store.ext.size > 0) { language = "vhdl"; break; }
    if (store.kind !== "bit") continue;
    const state = store.state!;
    for (let i = 0; i < store.n; i++) if (state[i]! >= 4) { language = "vhdl"; break; }
  }
  languages.set(model, language);
  return language;
}

export interface EdgeHit {
  /** The change index of the edge. */
  index: number;
  time: number;
  kind: EdgeKind;
  unknown: boolean;
  /** Changes looked at after the binary search. */
  scanned: number;
}

function edgeAt(store: Store, i: number, language: EdgeLanguage): EdgeInfo | null {
  if (i <= 0) return null;
  return classifyEdge(store.state![i - 1]!, store.state![i]!, language);
}

/** The next edge of `kind` after `t` on a single-bit row, or null. Other rows have no edges. */
export function nextEdge(times: Float64Array, store: Store, t: number, kind: EdgeKind, language: EdgeLanguage, counter?: ProbeCounter): EdgeHit | null {
  if (store.kind !== "bit") return null;
  let scanned = 0;
  for (let i = upperBound(times, store, t, 0, store.n, counter); i < store.n; i++) {
    scanned++;
    const edge = edgeAt(store, i, language);
    if (edge && edge.kind === kind) return { index: i, time: times[store.ts[i]!]!, kind, unknown: edge.unknown, scanned };
  }
  return null;
}

/** The previous edge of `kind` before `t`, or null. */
export function prevEdge(times: Float64Array, store: Store, t: number, kind: EdgeKind, language: EdgeLanguage, counter?: ProbeCounter): EdgeHit | null {
  if (store.kind !== "bit") return null;
  let scanned = 0;
  for (let i = lowerBound(times, store, t, 0, store.n, counter) - 1; i >= 1; i--) {
    scanned++;
    const edge = edgeAt(store, i, language);
    if (edge && edge.kind === kind) return { index: i, time: times[store.ts[i]!]!, kind, unknown: edge.unknown, scanned };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Pixel columns and activity

export interface ColumnSummary {
  /** First change at or after the left edge. */
  lo: number;
  /** First change at or after the right edge: the changes inside the column are `[lo, hi)`. */
  hi: number;
  count: number;
  /** The change that holds the value just before the left edge (the last change before `t0`), -1 before the first. */
  before: number;
}

/**
 * The content of one pixel column `[t0, t1)` of a row (PRF-03): the changes inside and the change that holds the value
 * at the left edge. `hint` is a change index at or below `lo` (the previous column's `lo`), which shortens the first
 * search. Two binary searches, so at most `2 * ceil(log2(n + 1))` probes whatever the data (budget B13); `gallopLower`
 * is there for a caller that wants cost proportional to the distance walked instead.
 */
export function columnSummary(times: Float64Array, store: Store, t0: number, t1: number, hint = 0, counter?: ProbeCounter): ColumnSummary {
  const start = Math.min(Math.max(hint, 0), store.n);
  const lo = lowerBound(times, store, t0, start, store.n, counter);
  const hi = lowerBound(times, store, t1, lo, store.n, counter);
  return { lo, hi, count: hi - lo, before: lo - 1 };
}

/** The StateCode of change `i` of a bit store. */
export function stateAt(store: Store, i: number): StateCode {
  return store.state![i]! as StateCode;
}

/**
 * Changes after the initial dump (the records of the first timestamp) for every store: what SIG-13 ranks by. A store
 * with no change after it is a constant; a parameter dumped as `wire` reads 0.
 */
export function activityCounts(model: Pick<DigitalModel, "stores">): Uint32Array {
  const out = new Uint32Array(model.stores.length);
  for (let s = 0; s < model.stores.length; s++) {
    const store = model.stores[s]!;
    // First change whose timestamp index is above 0: a binary search of the sorted `ts`.
    let lo = 0;
    let hi = store.n;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (store.ts[mid]! === 0) lo = mid + 1; else hi = mid; }
    out[s] = store.n - lo;
  }
  return out;
}
