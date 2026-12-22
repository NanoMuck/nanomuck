/**
 * The y scale of an analog lane (AXS-04, AXS-05, AXS-06; docs/WAVEFORM_V2.md 3.2): linear, log10 or dB, optionally of |y|
 * (`Plot |y|`, for a lane whose data is negative), and the autoscale rule.
 *
 * The DISPLAY domain of a lane is what the axis shows: volts for a linear lane, log10(volts) for a log lane (its ticks are
 * read back as volts) and 20 log10 |y| for a dB lane, clipped at -200 dB like the adapter's own conversion (`magToDb`).
 * A value that cannot be drawn in the lane's domain (zero or negative on a log axis) maps to NaN and is counted by the caller.
 */
import { DB_FLOOR } from "../../model/analog";

export type YMode = "lin" | "log" | "db";

export interface YScale {
  mode: YMode;
  /** `Plot |y|`: the lane draws the magnitude of its values. */
  abs: boolean;
}

/** The display value of `v`, or NaN when the lane cannot draw it. */
export function toDisplay(scale: YScale, v: number): number {
  if (v !== v) return NaN;
  const value = scale.abs || scale.mode === "db" ? Math.abs(v) : v;
  if (scale.mode === "lin") return value;
  if (scale.mode === "log") return value > 0 ? Math.log10(value) : NaN;
  const db = value > 0 ? 20 * Math.log10(value) : DB_FLOOR;
  return db < DB_FLOOR ? DB_FLOOR : db;
}

/** True when `toDisplay` clipped the value to the dB floor (zero magnitude: flagged, AXS-05). */
export function clippedToFloor(scale: YScale, v: number): boolean {
  return scale.mode === "db" && v === v && Math.abs(v) === 0;
}

/** The value a display coordinate stands for (the inverse of `toDisplay` for a positive value). */
export function fromDisplay(scale: YScale, d: number): number {
  if (scale.mode === "lin") return d;
  if (scale.mode === "log") return Math.pow(10, d);
  return d;
}

/**
 * The autoscale range in the display domain (AXS-06): the data range with 5 % of its span on each side, never forced to
 * include 0 or 1; a constant trace gets +-5 % of its value (+-1 unit when it is 0). A log lane pads in log10 space.
 */
export function paddedRange(lo: number, hi: number, scale: YScale): [number, number] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return scale.mode === "log" ? [0, 1] : [-1, 1];
  if (hi < lo) [lo, hi] = [hi, lo];
  if (hi - lo > 1e-300 && (hi - lo) > Math.abs(hi) * 1e-12) {
    const pad = 0.05 * (hi - lo);
    return [lo - pad, hi + pad];
  }
  if (scale.mode === "log") { const pad = Math.log10(1.05); return [lo - pad, hi + pad]; }
  if (lo === 0) return [-1, 1];
  const pad = 0.05 * Math.abs(lo);
  return [lo - pad, hi + pad];
}

/** A typed range is in the units the user reads (volts on a log lane too): the display domain of it. */
export function rangeToDisplay(scale: YScale, range: readonly [number, number]): [number, number] | null {
  if (scale.mode === "log") {
    if (!(range[0] > 0) || !(range[1] > 0)) return null;
    return [Math.log10(range[0]), Math.log10(range[1])];
  }
  return [range[0], range[1]];
}

export function rangeFromDisplay(scale: YScale, range: readonly [number, number]): [number, number] {
  return scale.mode === "log" ? [Math.pow(10, range[0]), Math.pow(10, range[1])] : [range[0], range[1]];
}

/** The y wheel zoom of a lane (AXS-07): the range scaled by `factor` about the display value under the pointer. */
export function zoomRange(range: readonly [number, number], factor: number, anchor: number): [number, number] {
  if (!(factor > 0) || !Number.isFinite(factor)) return [range[0], range[1]];
  return [anchor - (anchor - range[0]) * factor, anchor + (range[1] - anchor) * factor];
}

/** The y pan of a lane by `fraction` of its span. */
export function shiftRange(range: readonly [number, number], fraction: number): [number, number] {
  const d = (range[1] - range[0]) * fraction;
  return [range[0] + d, range[1] + d];
}
