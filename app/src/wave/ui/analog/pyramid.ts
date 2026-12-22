/**
 * The lazy min/max pyramid of AXS-10, built only because B11 needs it on a 1 M x 6 file (docs/WAVEFORM_V2.md 5.5: brute force
 * is faster up to about 100 k visible samples). Fan-in 16, about +13 % memory per trace. `envelopePyramid` answers exactly what
 * `envelope` of query/decimate.ts answers (the same columns, minima, maxima and counts), by finding each column's sample range
 * with a binary search over the same `columnOf` rule and combining aligned blocks. Ascending x only.
 */
import { indexRange } from "../../query/analog";
import { columnOf, emptyEnvelope, type Envelope } from "../../query/decimate";

export const FAN = 16;
/** Use the pyramid from this many visible samples; below it one pass over the samples is cheaper. */
export const PYRAMID_FROM = 100_000;

interface Level {
  min: Float64Array;
  max: Float64Array;
  count: Uint32Array;
}

export interface Pyramid {
  /** Level k covers blocks of `FAN ** (k + 1)` samples; only whole blocks are stored. */
  levels: Level[];
}

export function buildPyramid(y: Float64Array): Pyramid {
  const levels: Level[] = [];
  let source: Level | null = null;
  for (let size = Math.floor(y.length / FAN); size > 0; size = Math.floor(size / FAN)) {
    const level: Level = { min: new Float64Array(size), max: new Float64Array(size), count: new Uint32Array(size) };
    for (let b = 0; b < size; b++) {
      let lo = Infinity, hi = -Infinity, n = 0;
      for (let i = b * FAN, end = i + FAN; i < end; i++) {
        if (source) {
          if (source.count[i] === 0) continue;
          if (source.min[i]! < lo) lo = source.min[i]!;
          if (source.max[i]! > hi) hi = source.max[i]!;
          n += source.count[i]!;
        } else {
          const v = y[i]!;
          if (v !== v) continue;
          if (v < lo) lo = v;
          if (v > hi) hi = v;
          n++;
        }
      }
      level.min[b] = lo;
      level.max[b] = hi;
      level.count[b] = n;
    }
    levels.push(level);
    source = level;
  }
  return { levels };
}

/** The envelope of `y` over [x0, x1] in `columns` pixel columns, from the pyramid. */
export function envelopePyramid(x: Float64Array, y: Float64Array, pyramid: Pyramid, x0: number, x1: number, columns: number, out?: Envelope): Envelope {
  const env = emptyEnvelope(Math.max(1, Math.floor(columns)), out);
  if (!(x1 > x0) || x.length === 0) return env;
  const [lo, hi] = indexRange(x, x0, x1, false);
  env.lo = lo;
  env.hi = hi;
  const width = env.columns;
  const inv = width / (x1 - x0);
  let start = lo;
  for (let c = 0; c < width && start < hi; c++) {
    // The first sample that belongs to a later column.
    let a = start, b = hi;
    while (a < b) {
      const mid = (a + b) >> 1;
      if (columnOf(x[mid]!, x0, inv, width) <= c) a = mid + 1; else b = mid;
    }
    let min = Infinity, max = -Infinity, n = 0;
    for (let i = start; i < a;) {
      let level = -1, size = 1;
      while (level + 1 < pyramid.levels.length && i % (size * FAN) === 0 && i + size * FAN <= a) { level++; size *= FAN; }
      if (level < 0) {
        const v = y[i]!;
        if (v === v) { if (v < min) min = v; if (v > max) max = v; n++; }
      } else {
        const block = pyramid.levels[level]!;
        const k = i / size;
        if (block.count[k]! > 0) { if (block.min[k]! < min) min = block.min[k]!; if (block.max[k]! > max) max = block.max[k]!; n += block.count[k]!; }
      }
      i += size;
    }
    if (n > 0) { env.min[c] = min; env.max[c] = max; env.count[c] = n; }
    start = a;
  }
  return env;
}
