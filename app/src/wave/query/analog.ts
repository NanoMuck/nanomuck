/**
 * Queries on an analog trace (docs/WAVEFORM_V2.md 5.5): the sample range of a window, the value at an x (linear in the
 * DISPLAYED coordinates, so on a log axis the interpolation is linear in log x), the nearest sample, finite ranges.
 *
 * Conventions every other analog module relies on:
 *  - x is monotone: ascending, or descending as a whole (a sweep run downwards, `AnalogModel.xDescending`). Repeated x
 *    values are allowed (a vertical step); a query AT a repeated x answers with the LAST sample there (the step has
 *    taken effect), and the interpolation guard never divides by a zero `dx`.
 *  - NaN in `y` is a gap. A value is never interpolated across a gap, nor extrapolated beyond the first or last sample:
 *    the answer is NaN.
 */
export type Scale = "lin" | "log";

export interface Series {
  x: Float64Array;
  y: Float64Array;
}

/** True when x runs downwards as a whole (first and last sample; the model's majority flag gives the same answer). */
export function isDescending(x: ArrayLike<number>): boolean {
  return x.length > 1 && x[x.length - 1]! < x[0]!;
}

/** The index of the last sample at or before `q` in sweep order (x <= q ascending, x >= q descending); -1 before the first. */
export function lastAtOrBefore(x: ArrayLike<number>, q: number, descending = false): number {
  let lo = 0;
  let hi = x.length;
  if (descending) {
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (x[mid]! >= q) lo = mid + 1; else hi = mid; }
  } else {
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (x[mid]! <= q) lo = mid + 1; else hi = mid; }
  }
  return lo - 1;
}

/** First index with x >= q (ascending) or x <= q (descending). */
export function lowerBound(x: ArrayLike<number>, q: number, descending = false): number {
  let lo = 0;
  let hi = x.length;
  if (descending) {
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (x[mid]! > q) lo = mid + 1; else hi = mid; }
  } else {
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (x[mid]! < q) lo = mid + 1; else hi = mid; }
  }
  return lo;
}

/** First index with x > q (ascending) or x < q (descending). */
export function upperBound(x: ArrayLike<number>, q: number, descending = false): number {
  return lastAtOrBefore(x, q, descending) + 1;
}

/** The samples whose x lies in [a, b] (a <= b, values, not sweep order) as the index range [lo, hi). */
export function indexRange(x: ArrayLike<number>, a: number, b: number, descending = false): [lo: number, hi: number] {
  if (descending) return [lowerBound(x, b, true), upperBound(x, a, true)];
  return [lowerBound(x, a), upperBound(x, b)];
}

export interface InterpolateOptions {
  /** Interpolate linearly in log10(x) (a log x axis). Falls back to linear when a coordinate is not positive. */
  xScale?: Scale;
  /** Interpolate linearly in log10(y) (a log y axis). Falls back to linear when a value is not positive. */
  yScale?: Scale;
  descending?: boolean;
}

/** The value of the trace at `q`: a sample's own value on a sample, else the line between its neighbours; NaN outside or in a gap. */
export function interpolate(x: ArrayLike<number>, y: ArrayLike<number>, q: number, options: InterpolateOptions = {}): number {
  const n = x.length;
  if (n === 0 || q !== q) return NaN;
  const descending = options.descending ?? isDescending(x);
  const i = lastAtOrBefore(x, q, descending);
  if (i < 0) return NaN;
  const x0 = x[i]!;
  const y0 = y[i]!;
  if (x0 === q) return y0;
  if (i === n - 1) return NaN;
  const x1 = x[i + 1]!;
  const y1 = y[i + 1]!;
  if (y0 !== y0 || y1 !== y1) return NaN;
  let t: number;
  if (options.xScale === "log" && x0 > 0 && x1 > 0 && q > 0) {
    const l0 = Math.log10(x0);
    t = (Math.log10(q) - l0) / (Math.log10(x1) - l0);
  } else t = (q - x0) / (x1 - x0);
  if (options.yScale === "log" && y0 > 0 && y1 > 0) return Math.pow(10, Math.log10(y0) + t * (Math.log10(y1) - Math.log10(y0)));
  return y0 + t * (y1 - y0);
}

/** The sample nearest to `q` (the first of two equally near); -1 for no samples. Cursor snapping and the arrow keys. */
export function nearestIndex(x: ArrayLike<number>, q: number, descending = isDescending(x)): number {
  const n = x.length;
  if (n === 0) return -1;
  const i = lastAtOrBefore(x, q, descending);
  if (i < 0) return 0;
  if (i >= n - 1) return n - 1;
  return Math.abs(q - x[i]!) <= Math.abs(x[i + 1]! - q) ? i : i + 1;
}

/** Minimum and maximum of the finite samples in [lo, hi), or null when there is none. */
export function finiteRange(y: ArrayLike<number>, lo = 0, hi = y.length): [min: number, max: number] | null {
  let min = Infinity;
  let max = -Infinity;
  for (let i = lo; i < hi; i++) {
    const v = y[i]!;
    if (v !== v) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return min <= max ? [min, max] : null;
}

/** The series in ascending x order. A descending sweep is read backwards (copies only then); the rest is returned as it is. */
export function ascending(x: Float64Array, y: Float64Array): Series {
  if (!isDescending(x)) return { x, y };
  const n = x.length;
  const rx = new Float64Array(n);
  const ry = new Float64Array(n);
  for (let i = 0; i < n; i++) { rx[i] = x[n - 1 - i]!; ry[i] = y[n - 1 - i]!; }
  return { x: rx, y: ry };
}
