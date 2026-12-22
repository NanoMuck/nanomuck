/**
 * FFT and spectrum (MTH-03; docs/WAVEFORM_V2.md 3.2): the span [A, B] of an adaptive SPICE time base is resampled to a
 * uniform grid (N the next power of two at or above twice the sample count, at most 2^20), windowed (Hann by default,
 * rectangular selectable) and transformed with first-party radix-2 code. The resolution is 1/T for a span of T seconds.
 * The fundamental and the THD of the first ten harmonics are read from the amplitude spectrum.
 *
 * The DC level (the mean of the span) is taken out before the window and reported on its own, in bin 0: left in, a window
 * spreads it into the next bin, where an offset as large as the signal would be read as the fundamental.
 *
 * Amplitudes are single-sided and window-corrected (a sine of amplitude 1 on a bin reads 1, whatever the window); a peak
 * between bins is refined by a parabola through the logarithm of three bins, which restores the scalloping loss of the
 * window. THD is sqrt(sum of the squared harmonic amplitudes) / fundamental, a fraction (0.05 is 5 %).
 *
 * In a span of few periods (the peak below bin 8) the window is about as wide as the distance between the harmonics, and
 * the mean of a part period is not the signal's offset: peaks move, and leakage reads as distortion. There the
 * fundamental is the sine, with its own offset, that fits the samples best, and the harmonics are read from the windowed
 * samples with that sine taken out.
 */
import { DB_FLOOR } from "../model/analog";
import { ascending, indexRange } from "./analog";

export type FftWindow = "hann" | "rect";

export const MAX_FFT = 1 << 20;
/** With the peak below this bin the fundamental is fitted to the samples (see above). */
const SHORT_SPAN = 8;
/** About the most points a fit reads, and its coarse search: a span of few periods needs no more to place a sine. */
const FIT_POINTS = 8192;
const SEARCH_POINTS = 2048;

/** In-place iterative radix-2 FFT of `re` and `im` (length a power of two). Throws a RangeError for any other length. */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  if (n !== im.length || n < 1 || (n & (n - 1)) !== 0) throw new RangeError("fft needs two arrays of one power-of-two length");
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { const tr = re[i]!; re[i] = re[j]!; re[j] = tr; const ti = im[i]!; im[i] = im[j]!; im[j] = ti; }
  }
  const cos = new Float64Array(n >> 1);
  const sin = new Float64Array(n >> 1);
  for (let k = 0; k < n >> 1; k++) { cos[k] = Math.cos((2 * Math.PI * k) / n); sin[k] = -Math.sin((2 * Math.PI * k) / n); }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const stride = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0, t = 0; k < half; k++, t += stride) {
        const a = start + k;
        const b = a + half;
        const xr = re[b]! * cos[t]! - im[b]! * sin[t]!;
        const xi = re[b]! * sin[t]! + im[b]! * cos[t]!;
        re[b] = re[a]! - xr;
        im[b] = im[a]! - xi;
        re[a] = re[a]! + xr;
        im[a] = im[a]! + xi;
      }
    }
  }
}

/** The periodic window of length n (the form that keeps a whole-period sine on its bin). */
export function windowOf(kind: FftWindow, n: number): Float64Array {
  const w = new Float64Array(n);
  for (let k = 0; k < n; k++) w[k] = kind === "hann" ? 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / n) : 1;
  return w;
}

export interface SpectrumOptions {
  window?: FftWindow;
  /** The largest transform, default 2^20. */
  maxN?: number;
  /** Harmonics counted in the THD, default 10 (the fundamental is the first). */
  harmonics?: number;
}

/** A flat trace; no sine fits a short span; fewer periods than the window is wide; no harmonic below the grid's limit. */
export type NoThd = "flat" | "no-sine" | "short" | "no-harmonic";

export interface Spectrum {
  /** Transform length, a power of two. */
  n: number;
  /** The span, in x units, and the resolution 1/T. */
  span: number;
  resolution: number;
  /** Bins 0 to n/2: frequency, linear amplitude (single-sided, window corrected) and dB (clipped at -200). */
  freq: Float64Array;
  amplitude: Float64Array;
  db: Float64Array;
  /** The mean of the span, taken out before the window; `amplitude[0]` is its size. */
  dc: number;
  /** The largest peak above DC, refined between bins; in a span of few periods, the sine fitted near it. */
  fundamental: { freq: number; amplitude: number; bin: number };
  /** Harmonics 2 up to the count that fit below the highest frequency of the grid. */
  harmonics: { order: number; freq: number; amplitude: number }[];
  /** A fraction of the fundamental; null when none can be read, and `noThd` then says why. */
  thd: number | null;
  noThd: NoThd | null;
  window: FftWindow;
  /** Samples of the span before resampling. */
  samples: number;
}

export type SpectrumResult = ({ ok: true } & Spectrum) | { ok: false; reason: "no-span" | "no-data" };

/** The amplitude and bin position of the peak near `bin`, refined by a parabola through the log amplitude of 3 bins. */
function refine(amp: Float64Array, bin: number): { at: number; amplitude: number } {
  const last = amp.length - 1;
  // Next to DC there is no parabola: bin 0 holds the level taken out, not the window's side of the peak.
  if (bin <= 1 || bin >= last) return { at: bin, amplitude: amp[bin]! };
  const a = Math.log(Math.max(amp[bin - 1]!, 1e-300));
  const b = Math.log(Math.max(amp[bin]!, 1e-300));
  const c = Math.log(Math.max(amp[bin + 1]!, 1e-300));
  const den = a - 2 * b + c;
  if (den >= 0) return { at: bin, amplitude: amp[bin]! };
  const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den));
  return { at: bin + delta, amplitude: Math.exp(b - 0.25 * (a - c) * delta) };
}

/** Solves `m` x = `v` (both overwritten) by Gaussian elimination with partial pivoting; null when `m` is singular. */
function solve(m: number[][], v: number[]): number[] | null {
  const size = v.length;
  for (let col = 0; col < size; col++) {
    let pivot = col;
    for (let row = col + 1; row < size; row++) if (Math.abs(m[row]![col]!) > Math.abs(m[pivot]![col]!)) pivot = row;
    if (!(Math.abs(m[pivot]![col]!) > 0)) return null;
    [m[col], m[pivot]] = [m[pivot]!, m[col]!];
    [v[col], v[pivot]] = [v[pivot]!, v[col]!];
    for (let row = col + 1; row < size; row++) {
      const factor = m[row]![col]! / m[col]![col]!;
      for (let k = col; k < size; k++) m[row]![k]! -= factor * m[col]![k]!;
      v[row]! -= factor * v[col]!;
    }
  }
  for (let col = size - 1; col >= 0; col--) {
    for (let k = col + 1; k < size; k++) v[col]! -= m[col]![k]! * v[k]!;
    v[col]! /= m[col]![col]!;
  }
  return v;
}

/**
 * What a fit reads: each point is the mean of `block` neighbouring points of the resampled span, standing at their middle,
 * with their mean window weight. Picking every `block`-th point instead would fold a ripple near a multiple of the point
 * count (in periods per span) onto the fundamental; a mean all but removes it. A sine stays a sine, only smaller (`gainOf`).
 */
interface FitGrid { y: Float64Array; w: Float64Array; block: number; n: number }

function fitGrid(values: Float64Array, w: Float64Array, points: number): FitGrid {
  const n = values.length;
  const block = Math.max(1, Math.ceil(n / points));
  const count = Math.floor(n / block);
  const y = new Float64Array(count);
  const weight = new Float64Array(count);
  for (let m = 0; m < count; m++) {
    let value = 0, sum = 0;
    for (let k = m * block; k < (m + 1) * block; k++) { value += values[k]!; sum += w[k]!; }
    y[m] = value / block;
    weight[m] = sum / block;
  }
  return { y, w: weight, block, n };
}

/** The share of a sine's amplitude, at `at` periods per span, that the means over the blocks keep. */
function gainOf({ block, n }: FitGrid, at: number): number {
  return block === 1 ? 1 : Math.sin((Math.PI * at * block) / n) / (block * Math.sin((Math.PI * at) / n));
}

/**
 * Weighted least squares at `at` periods per span: offset, cosine and sine. With `near` (a cosine and sine found there)
 * a fourth unknown follows, the step of `at` times the amplitude of `near` (the four-parameter sine fit of IEEE 1057).
 * `left` is the weighted sum of squares that the fit leaves over.
 */
function leastSquares({ y: values, w, block, n }: FitGrid, at: number, near?: { cos: number; sin: number }): { x: number[]; left: number } | null {
  const size = near ? 4 : 3;
  const scale = near ? Math.hypot(near.cos, near.sin) : 1;
  const m = Array.from({ length: size }, () => new Array<number>(size).fill(0));
  const v = new Array<number>(size).fill(0);
  const row = new Array<number>(size).fill(1);
  let energy = 0;
  for (let p = 0; p < values.length; p++) {
    const turn = (2 * Math.PI * (p * block + (block - 1) / 2)) / n;
    const c = Math.cos(at * turn), s = Math.sin(at * turn);
    row[1] = c;
    row[2] = s;
    if (near) row[3] = (turn * (near.sin * c - near.cos * s)) / scale;
    const y = values[p]!, weight = w[p]!;
    for (let i = 0; i < size; i++) {
      v[i]! += weight * row[i]! * y;
      for (let j = i; j < size; j++) m[i]![j]! += weight * row[i]! * row[j]!;
    }
    energy += weight * y * y;
  }
  for (let i = 1; i < size; i++) for (let j = 0; j < i; j++) m[i]![j] = m[j]![i]!;
  const rhs = v.slice();
  const x = solve(m, v);
  return x && { x, left: energy - x.reduce((total, value, i) => total + value * rhs[i]!, 0) };
}

interface SineFit { at: number; amplitude: number; offset: number; cos: number; sin: number }

/**
 * The sine with an offset that fits the samples best, within two bins of the spectrum's peak: a coarse search of the
 * frequency, then Gauss-Newton steps. It reads a clean sine exactly, from about one period on. Null when no sine there
 * describes the samples: the best one runs to the edge of the range, or is larger than their whole swing (a step, say).
 */
function fitSine(values: Float64Array, w: Float64Array, peak: number, swing: number): SineFit | null {
  const coarse = fitGrid(values, w, SEARCH_POINTS);
  const fine = fitGrid(values, w, FIT_POINTS);
  const low = Math.max(0.5, peak - 2), high = peak + 2;
  let at = low, left = Infinity;
  for (let f = low; f <= high; f += 0.1) {
    const trial = leastSquares(coarse, f);
    if (trial && trial.left < left) { left = trial.left; at = f; }
  }
  for (let step = 0; step < 12; step++) {
    const here = leastSquares(fine, at);
    if (!here) return null;
    const near = { cos: here.x[1]!, sin: here.x[2]! };
    const scale = Math.hypot(near.cos, near.sin);
    const next = scale > 0 ? leastSquares(fine, at, near) : null;
    if (!next) return null;
    const change = next.x[3]! / scale;
    at += change;
    if (!(at > low && at < high)) return null;
    if (Math.abs(change) < 1e-11) break;
  }
  const fitted = leastSquares(fine, at);
  if (!fitted) return null;
  const gain = gainOf(fine, at);
  const offset = fitted.x[0]!, cos = fitted.x[1]! / gain, sin = fitted.x[2]! / gain;
  const amplitude = Math.hypot(cos, sin);
  return amplitude <= swing ? { at, amplitude, offset, cos, sin } : null;
}

/** The amplitude of the windowed samples at `at` bins: what a bin of the spectrum reads, between the bins too. */
function amplitudeAt(values: Float64Array, w: Float64Array, at: number, sum: number): number {
  const n = values.length;
  // The phasor is turned step by step: a long grid needs no sine and cosine per point and harmonic.
  const stepCos = Math.cos((2 * Math.PI * at) / n), stepSin = Math.sin((2 * Math.PI * at) / n);
  let c = 1, s = 0, re = 0, im = 0;
  for (let k = 0; k < n; k++) {
    const v = values[k]! * w[k]!;
    re += v * c;
    im += v * s;
    const turned = c * stepCos - s * stepSin;
    s = s * stepCos + c * stepSin;
    c = turned;
  }
  return (2 * Math.hypot(re, im)) / sum;
}

/** The spectrum of the trace over [from, to]. A gap inside the span is `no-data`; fewer than 4 samples is `no-span`. */
export function spectrum(xIn: Float64Array, yIn: Float64Array, from: number, to: number, options: SpectrumOptions = {}): SpectrumResult {
  const { x, y } = ascending(xIn, yIn);
  const a = Math.max(Math.min(from, to), x[0] ?? 0);
  const b = Math.min(Math.max(from, to), x[x.length - 1] ?? 0);
  if (!(b > a)) return { ok: false, reason: "no-span" };
  const [lo, hi] = indexRange(x, a, b);
  const samples = hi - lo;
  if (samples < 4) return { ok: false, reason: "no-span" };
  for (let i = Math.max(0, lo - 1); i < Math.min(x.length, hi + 1); i++) if (y[i]! !== y[i]!) return { ok: false, reason: "no-data" };
  const maxN = Math.min(options.maxN ?? MAX_FFT, MAX_FFT);
  let n = 16;
  while (n < 2 * samples && n < maxN) n <<= 1;
  const span = b - a;
  const kind = options.window ?? "hann";
  const w = windowOf(kind, n);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  // Linear resampling onto t_k = a + k span / n (a periodic grid: the end point belongs to the next period).
  let i = Math.max(0, lo - 1);
  let sum = 0;
  let total = 0, low = Infinity, high = -Infinity;
  for (let k = 0; k < n; k++) {
    const t = a + (k * span) / n;
    while (i + 1 < x.length - 1 && x[i + 1]! <= t) i++;
    const x0 = x[i]!, x1 = x[Math.min(x.length - 1, i + 1)]!;
    const v = x1 > x0 ? y[i]! + ((y[i + 1]! - y[i]!) * (t - x0)) / (x1 - x0) : y[i]!;
    re[k] = v;
    total += v;
    if (v < low) low = v;
    if (v > high) high = v;
    sum += w[k]!;
  }
  const dc = total / n;
  // A flat trace has nothing but its level: rounding noise is not a spectrum.
  const flat = high - low <= 1e-12 * Math.max(Math.abs(low), Math.abs(high));
  const level = new Float64Array(n);
  for (let k = 0; k < n; k++) { level[k] = flat ? 0 : re[k]! - dc; re[k] = level[k]! * w[k]!; }
  fft(re, im);
  const bins = n / 2 + 1;
  const amplitude = new Float64Array(bins);
  const dbs = new Float64Array(bins);
  const freq = new Float64Array(bins);
  for (let k = 0; k < bins; k++) {
    const magnitude = Math.hypot(re[k]!, im[k]!);
    amplitude[k] = k === 0 ? Math.abs(dc) : (k === n / 2 ? 1 : 2) * (magnitude / sum);
    freq[k] = k / span;
    dbs[k] = amplitude[k]! > 0 ? Math.max(DB_FLOOR, 20 * Math.log10(amplitude[k]!)) : DB_FLOOR;
  }
  let peak = 1;
  for (let k = 2; k < bins - 1; k++) if (amplitude[k]! > amplitude[peak]!) peak = k;
  const reach = kind === "hann" ? 2 : 1;
  const wanted = options.harmonics ?? 10;
  const short = peak < SHORT_SPAN;
  const fit = short && !flat ? fitSine(level, w, peak, high - low) : null;
  const fundamental = fit ?? refine(amplitude, peak);
  const harmonics: Spectrum["harmonics"] = [];
  // With fewer periods in the span than the window is wide, the harmonics sit under the fundamental: no THD is claimed.
  // A little slack, because distortion pulls the fitted frequency by up to a few percent in so short a span.
  const enough = fit !== null && fit.at >= reach - 0.05;
  if (fit && enough) {
    const rest = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      const angle = (2 * Math.PI * fit.at * k) / n;
      rest[k] = level[k]! - fit.offset - fit.cos * Math.cos(angle) - fit.sin * Math.sin(angle);
    }
    for (let order = 2; order <= wanted && order * fit.at + reach < bins - 1; order++) {
      harmonics.push({ order, freq: (order * fit.at) / span, amplitude: amplitudeAt(rest, w, order * fit.at, sum) });
    }
  } else if (!short) {
    for (let order = 2; order <= wanted; order++) {
      const centre = Math.round(fundamental.at * order);
      if (centre + reach >= bins - 1) break;
      let best = centre;
      for (let k = centre - reach; k <= centre + reach; k++) if (amplitude[k]! > amplitude[best]!) best = k;
      const r = refine(amplitude, best);
      harmonics.push({ order, freq: r.at / span, amplitude: r.amplitude });
    }
  }
  const squares = harmonics.reduce((total, h) => total + h.amplitude * h.amplitude, 0);
  const thd = harmonics.length > 0 && fundamental.amplitude > 0 ? Math.sqrt(squares) / fundamental.amplitude : null;
  const noThd: NoThd | null = thd !== null ? null : flat ? "flat" : short && !fit ? "no-sine" : short && !enough ? "short" : "no-harmonic";
  return {
    ok: true, n, span, resolution: 1 / span, freq, amplitude, db: dbs, dc,
    fundamental: { freq: fundamental.at / span, amplitude: fundamental.amplitude, bin: peak },
    harmonics, thd, noThd, window: kind, samples,
  };
}
