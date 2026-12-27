/**
 * A bus read as a number, for a row that is drawn as a curve: the value of a change with or without its sign, and the lowest and highest value
 * of a run of changes. A pixel column of a long recording holds thousands of changes, so the runs are answered from blocks of 16, 256, 4,096
 * ... changes that are read once, when a view first needs them (about +13 % memory for that signal). Unknown values (x, z) are never a number.
 */
import type { Store } from "../model/types";
import { lowerBound, type ProbeCounter } from "./digital";
import { decimalAllowed, hasUnknownBits } from "./radix";

/** How the changes are joined (a straight line, or steps: a signal holds its value) and whether the highest bit is a sign. */
export interface CurveStyle { line: boolean; signed: boolean }

/** A bus of 2 to 256 bits has a value to draw; a single bit, a real number and a text do not need or have one. */
export const curveAllowed = (store: Store | null, width: number): boolean => width > 1 && decimalAllowed(width) && (store === null || store.kind === "vec");

/** Change `i` as a number (two's complement with `signed`); exact up to 53 bits. The caller asks `hasUnknownBits` first. */
export function numberAt(store: Store, width: number, i: number, signed: boolean): number {
  const stride = store.stride ?? 1, words = store.words!, base = i * stride;
  let value = words[base + stride - 1]!;
  if (signed) { const shift = (32 - (width % 32)) % 32; value = (value << shift) >> shift; }
  for (let k = stride - 2; k >= 0; k--) value = value * 4294967296 + words[base + k]!;
  return value;
}

/** What a run of changes holds; `min > max` when no value in it is known. */
export interface Spread { min: number; max: number; unknown: boolean }

const FAN = 16;
interface Level { min: Float64Array; max: Float64Array; /** 0 not read yet, 1 read, 2 read and it holds x or z. */ state: Uint8Array }

export class CurveBlocks {
  /** Values and blocks looked at so far: the work the tests bound. */
  reads = 0;
  private readonly levels: Level[] = [];

  constructor(private readonly store: Store, private readonly width: number, private readonly signed: boolean) {
    for (let size = Math.ceil(store.n / FAN); size > 1; size = Math.ceil(size / FAN)) {
      this.levels.push({ min: new Float64Array(size), max: new Float64Array(size), state: new Uint8Array(size) });
    }
  }

  /** The lowest and highest known value of the changes `[lo, hi)`. */
  spread(lo: number, hi: number): Spread {
    const out: Spread = { min: Infinity, max: -Infinity, unknown: false };
    for (let i = lo; i < hi;) {
      let level = -1, size = 1;
      while (level + 1 < this.levels.length && i % (size * FAN) === 0 && i + size * FAN <= hi) { level++; size *= FAN; }
      this.add(level, i / size, out);
      i += size;
    }
    return out;
  }

  private add(level: number, at: number, out: Spread): void {
    this.reads++;
    if (level < 0) {
      if (hasUnknownBits(this.store, at)) { out.unknown = true; return; }
      const value = numberAt(this.store, this.width, at, this.signed);
      if (value < out.min) out.min = value;
      if (value > out.max) out.max = value;
      return;
    }
    const blocks = this.levels[level]!;
    if (blocks.state[at] === 0) {
      const own: Spread = { min: Infinity, max: -Infinity, unknown: false };
      const below = level === 0 ? this.store.n : this.levels[level - 1]!.state.length;
      for (let k = at * FAN, end = Math.min(below, k + FAN); k < end; k++) this.add(level - 1, k, own);
      blocks.min[at] = own.min;
      blocks.max[at] = own.max;
      blocks.state[at] = own.unknown ? 2 : 1;
    }
    if (blocks.min[at]! < out.min) out.min = blocks.min[at]!;
    if (blocks.max[at]! > out.max) out.max = blocks.max[at]!;
    if (blocks.state[at] === 2) out.unknown = true;
  }
}

const known = [new WeakMap<Store, CurveBlocks>(), new WeakMap<Store, CurveBlocks>()];

/** The blocks of a store, made at the first use and kept as long as the store. */
export function curveBlocks(store: Store, width: number, signed: boolean): CurveBlocks {
  const cache = known[signed ? 1 : 0]!;
  let blocks = cache.get(store);
  if (!blocks) { blocks = new CurveBlocks(store, width, signed); cache.set(store, blocks); }
  return blocks;
}

/** The changes a curve draws in `view`: `[first, last)` lie in it; `held` says that the one before them reaches into it from the left. */
export function curveSpan(times: Float64Array, store: Store, view: { from: number; to: number }, stats?: ProbeCounter): { first: number; last: number; held: boolean } {
  const first = lowerBound(times, store, view.from, 0, store.n, stats);
  const last = lowerBound(times, store, view.to, first, store.n, stats);
  return { first, last, held: first > 0 && !(first < last && times[store.ts[first]!] === view.from) };
}

/** What a curve shows at time `t`, with `i` the last change before it: the value held, or the place on the line to the next change (beside an unknown value a line holds too). NaN for x and z. */
export function curveAt(times: Float64Array, store: Store, width: number, style: CurveStyle, i: number, t: number): number {
  if (hasUnknownBits(store, i)) return NaN;
  const value = numberAt(store, width, i, style.signed);
  if (!style.line || i + 1 >= store.n || hasUnknownBits(store, i + 1)) return value;
  const t0 = times[store.ts[i]!]!, t1 = times[store.ts[i + 1]!]!;
  return t1 > t0 ? value + (numberAt(store, width, i + 1, style.signed) - value) * ((t - t0) / (t1 - t0)) : value;
}

/** The lowest and highest value the curve shows in `view`, the scale of the row; null when no known value is there. A line has them at an edge too, between two changes. */
export function curveRange(times: Float64Array, store: Store, width: number, style: CurveStyle, view: { from: number; to: number }): { min: number; max: number } | null {
  const { first, last, held } = curveSpan(times, store, view);
  let { min, max } = curveBlocks(store, width, style.signed).spread(first, last);
  const edge = (i: number, t: number): void => { const value = curveAt(times, store, width, style, i, t); if (value < min) min = value; if (value > max) max = value; };
  if (held) edge(first - 1, view.from);
  if (last > 0) edge(last - 1, view.to);
  return min <= max ? { min, max } : null;
}

/**
 * An end of the range as text: every digit when they are exact and fit in `room` characters, else six digits and the power of ten. A value
 * between two whole ones, where a line crosses the edge of the view, has six digits, or as many of them as fit.
 */
export function curveNumber(value: number, room = 12): string {
  if (Math.abs(value) <= Number.MAX_SAFE_INTEGER) {
    for (let places = Number.isInteger(value) ? 0 : Math.max(0, 6 - String(Math.trunc(Math.abs(value))).length); places >= 0; places--) {
      const text = String(Number(value.toFixed(places)));
      if (text.length <= room) return text;
    }
  }
  return value.toExponential(5).replace(/\.?0*e\+?/, "e");
}

/** Both ends of a range as text. Two ends that differ never read the same as long as there is room for the digits: a line in a large counter climbs by less than one between two changes. */
export function curveEnds(range: { min: number; max: number }, room?: number): { min: string; max: string } {
  const ends = { min: curveNumber(range.min, room), max: curveNumber(range.max, room) };
  for (let places = 1; places <= 6 && range.min < range.max && ends.min === ends.max; places++) {
    const min = String(Number(range.min.toFixed(places))), max = String(Number(range.max.toFixed(places)));
    if (Math.max(min.length, max.length) > (room ?? 24)) break;
    Object.assign(ends, { min, max });
  }
  return ends;
}
