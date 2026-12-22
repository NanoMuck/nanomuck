/**
 * Min/max decimation for the analog plot (AXS-10, docs/WAVEFORM_V2.md 5.5). One pass over the samples of the window:
 * every pixel column keeps the minimum and maximum of its samples, so a one-sample spike a thousand times the signal
 * stays visible at any zoom. This is the BRUTE-FORCE envelope: measured faster than a pyramid up to about 100 k visible
 * samples, and the pyramid (fan-in 16, +13 % memory) is built only if the 1 M x 6 budget B11 fails in the e2e run. It
 * is not built here.
 *
 * Columns are the equal slices of [x0, x1]; a sample belongs to column `floor((x - x0) * columns / (x1 - x0))`, the
 * last column taking x1 itself. A gap (NaN) is skipped; a column with no finite sample answers NaN and count 0 (the
 * renderer then draws the samples as a line instead, or leaves the gap).
 */
import { indexRange, isDescending } from "./analog";

export interface Envelope {
  columns: number;
  /** Per column: minimum and maximum of the finite samples, NaN when the column has none. */
  min: Float64Array;
  max: Float64Array;
  /** Per column: finite samples in it. A column with one or none is drawn as a line segment, not as a bar. */
  count: Uint32Array;
  /** The sample index range [lo, hi) the window covered. */
  lo: number;
  hi: number;
}

/** The column of a sample: the one definition shared by `envelope` and the tests' brute force. */
export function columnOf(x: number, x0: number, inv: number, columns: number): number {
  const c = Math.floor((x - x0) * inv);
  return c < 0 ? 0 : c >= columns ? columns - 1 : c;
}

/** Allocates (or reuses, when `out` has the right width) the arrays of an envelope. */
export function emptyEnvelope(columns: number, out?: Envelope): Envelope {
  if (out && out.columns === columns) {
    out.min.fill(NaN);
    out.max.fill(NaN);
    out.count.fill(0);
    out.lo = 0;
    out.hi = 0;
    return out;
  }
  return { columns, min: new Float64Array(columns).fill(NaN), max: new Float64Array(columns).fill(NaN), count: new Uint32Array(columns), lo: 0, hi: 0 };
}

/**
 * The envelope of `y` over the window [x0, x1] in `columns` pixel columns. `out` is reused when it has the same width
 * (no allocation per frame). Works for an ascending and a descending x.
 */
export function envelope(x: Float64Array, y: Float64Array, x0: number, x1: number, columns: number, out?: Envelope, descending = isDescending(x)): Envelope {
  const env = emptyEnvelope(Math.max(1, Math.floor(columns)), out);
  if (!(x1 > x0) || x.length === 0) return env;
  const [lo, hi] = indexRange(x, x0, x1, descending);
  env.lo = lo;
  env.hi = hi;
  const width = env.columns;
  const inv = width / (x1 - x0);
  const { min, max, count } = env;
  let current = -1;
  let cmin = 0;
  let cmax = 0;
  let n = 0;
  for (let i = lo; i < hi; i++) {
    const v = y[i]!;
    if (v !== v) continue;
    const c = columnOf(x[i]!, x0, inv, width);
    if (c !== current) {
      if (current >= 0) { min[current] = cmin; max[current] = cmax; count[current] = n; }
      current = c;
      cmin = v;
      cmax = v;
      n = 1;
    } else {
      if (v < cmin) cmin = v; else if (v > cmax) cmax = v;
      n++;
    }
  }
  if (current >= 0) { min[current] = cmin; max[current] = cmax; count[current] = n; }
  return env;
}

/** Samples in the window per pixel column: below about 1 the plot draws the samples themselves, with markers from 12 px apart. */
export function samplesPerColumn(env: Envelope): number {
  return env.columns > 0 ? (env.hi - env.lo) / env.columns : 0;
}
