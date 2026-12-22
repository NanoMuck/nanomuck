/**
 * Tick generation for the analog axes and the shared ruler (NAV-05, AXS-04, AXS-06; docs/WAVEFORM_V2.md 3.1, 3.2).
 *
 *  - Linear: ticks sit at 1, 2 or 5 times a power of ten, at least `minSpacingPx` apart (80 on x, 40 on y) and far enough
 *    apart that no two labels overlap. One SI prefix serves the whole ruler (`rulerPrefix`). Labels carry at most 6
 *    significant digits, or as many as two neighbours need to read differently.
 *  - Log: a major tick at every decade (`1 Hz`, `10 Hz`, `100 Hz`, `1 kHz`: each label has its own prefix) and minor
 *    ticks at 2 to 9. Decade labels thin out (every second, third ... decade) when the decades are close; when fewer than
 *    two decades are in view the minor ticks 5, 2, 3 ... carry labels too, so a zoomed log axis is never unlabelled.
 *
 * Pure: the label width comes from the optional `measure` (the renderer passes its canvas text metrics).
 */
import { formatNumber } from "../model/time";
import type { Scale } from "../query/analog";
import { formatWithPrefix, rulerPrefix, siPrefix } from "./units";

export interface Tick {
  value: number;
  /** Position in CSS px from the left (or bottom) edge of the axis: 0 at `min`, `widthPx` at `max`. */
  px: number;
  /** The label with its unit (`200 ns`); empty for a tick that carries no label (the log minors). */
  text: string;
  /** The label without the unit (`200`). */
  bare: string;
  major: boolean;
}

export interface TickSet {
  ticks: Tick[];
  /** The ruler's unit with its prefix (`ns`) for a linear axis; empty for a log axis, whose labels each carry theirs. */
  unit: string;
  /** The distance between linear ticks in axis units; null for a log axis. */
  step: number | null;
  scale: Scale;
}

export interface TickOptions {
  min: number;
  max: number;
  widthPx: number;
  /** The base unit of the axis (`s`, `V`, `Hz`, ``). */
  unit?: string;
  scale?: Scale;
  /** 80 for an x axis (default), 40 for a y axis. */
  minSpacingPx?: number;
  /** Width in px of a label's text; default 7 px per character. */
  measure?: (text: string) => number;
  /** Significant digits of a label, at most 6 (default); a small step far from zero takes more. */
  significant?: number;
}

const GAP = 8;
const defaultMeasure = (text: string): number => text.length * 7;

/** The smallest 1, 2 or 5 times a power of ten that is at least `raw`. */
export function niceStep(raw: number): number {
  if (!(raw > 0) || !Number.isFinite(raw)) return 1;
  const exponent = Math.floor(Math.log10(raw));
  const base = Math.pow(10, exponent);
  const mantissa = raw / base;
  for (const k of [1, 2, 5]) if (mantissa <= k * (1 + 1e-9)) return k * base;
  return 10 * base;
}

/** The nice step just below `step`: 10 -> 5 -> 2 -> 1 -> 0.5 ... */
function smallerStep(step: number): number {
  const exponent = Math.floor(Math.log10(step) + 1e-9);
  const base = Math.pow(10, exponent);
  const mantissa = Math.round(step / base);
  return mantissa === 5 ? 2 * base : mantissa === 2 ? base : 5 * base / 10;
}

function clean(value: number): number {
  return Number(value.toPrecision(15));
}

export function niceTicks(options: TickOptions): TickSet {
  const scale = options.scale ?? "lin";
  let min = options.min;
  let max = options.max;
  if (min > max) [min, max] = [max, min];
  const empty: TickSet = { ticks: [], unit: options.unit ?? "", step: null, scale };
  if (!Number.isFinite(min) || !Number.isFinite(max)) return empty;
  const width = Math.max(1, options.widthPx);
  return scale === "log" ? logTicks(min, max, width, options) : linearTicks(min, max, width, options);
}

function linearTicks(minIn: number, maxIn: number, width: number, options: TickOptions): TickSet {
  let min = minIn;
  let max = maxIn;
  if (!(max > min)) {
    const pad = Math.abs(min) * 0.05 || 1;
    min -= pad;
    max += pad;
  }
  const unit = options.unit ?? "";
  const fewest = Math.min(6, options.significant ?? 6);
  const largest = Math.max(Math.abs(min), Math.abs(max));
  const measure = options.measure ?? defaultMeasure;
  const span = max - min;
  const pxPerUnit = width / span;
  let wanted = options.minSpacingPx ?? 80;
  let step = niceStep(wanted / pxPerUnit);
  let values: number[] = [];
  let labels: { bare: string; text: string }[] = [];
  let ruler = "";
  for (let attempt = 0; attempt < 8; attempt++) {
    step = niceStep(wanted / pxPerUnit);
    values = multiples(min, max, step);
    if (values.length === 0) {
      // Nothing of this step is in view (a narrow range on a narrow axis): take the finer steps until one tick fits.
      let finer = step;
      for (let k = 0; k < 8 && values.length === 0; k++) { finer = smallerStep(finer); values = multiples(min, max, finer); }
      if (values.length > 1) values = [values.reduce((best, v) => (Math.abs(v - (min + max) / 2) < Math.abs(best - (min + max) / 2) ? v : best))];
      step = finer;
    }
    const significant = Math.min(15, Math.max(fewest, Math.ceil(Math.log10(largest / step)) + 1));
    const prefix = rulerPrefix(values, unit, significant);
    ruler = `${prefix.symbol}${unit}`;
    labels = values.map((v) => {
      const bare = formatNumber(v / prefix.scale, significant);
      return { bare, text: ruler === "" ? bare : `${bare} ${ruler}` };
    });
    const widest = labels.reduce((w, l) => Math.max(w, measure(l.text)), 0);
    if (values.length < 2 || widest + GAP <= step * pxPerUnit + 1e-6) break;
    wanted = widest + GAP;
  }
  return {
    ticks: values.map((value, i) => ({ value, px: ((value - min) / span) * width, text: labels[i]!.text, bare: labels[i]!.bare, major: true })),
    unit: ruler,
    step,
    scale: "lin",
  };
}

/** The values k * step inside [min, max], free of floating-point dust. */
function multiples(min: number, max: number, step: number): number[] {
  const first = Math.ceil(min / step - 1e-9);
  const last = Math.floor(max / step + 1e-9);
  const values: number[] = [];
  if (last - first > 10000) return values;
  for (let k = first; k <= last; k++) values.push(clean(k * step));
  return values;
}

function logTicks(minIn: number, maxIn: number, width: number, options: TickOptions): TickSet {
  let min = minIn;
  let max = maxIn;
  if (!(max > 0)) return { ticks: [], unit: "", step: null, scale: "log" };
  if (!(min > 0)) min = max / 1e6;
  if (!(max > min)) max = min * 10;
  const unit = options.unit ?? "";
  const significant = Math.min(6, options.significant ?? 6);
  const measure = options.measure ?? defaultMeasure;
  const spacing = options.minSpacingPx ?? 80;
  const l0 = Math.log10(min);
  const decades = Math.log10(max) - l0;
  const pxPerDecade = width / decades;
  const slack = 1e-9;
  const candidates: { value: number; m: number; px: number; label: string; bare: string }[] = [];
  for (let k = Math.floor(l0) - 1; k <= Math.ceil(Math.log10(max)) + 1; k++) {
    for (let m = 1; m <= 9; m++) {
      const value = clean(k >= 0 ? m * Math.pow(10, k) : m / Math.pow(10, -k));
      if (value < min * (1 - slack) || value > max * (1 + slack)) continue;
      const prefix = siPrefix(value, unit, significant);
      candidates.push({
        value, m, px: ((Math.log10(value) - l0) / decades) * width,
        label: formatWithPrefix(value, prefix, unit, significant), bare: formatNumber(value / prefix.scale, significant),
      });
    }
  }
  const majors = candidates.filter((c) => c.m === 1);
  const order = majors.length >= 2 ? [[1]] : [[1], [5], [2], [3], [4, 6, 7, 8, 9]];
  const labelled = new Set<number>();
  const placed: { px: number; w: number }[] = [];
  for (const group of order) {
    for (const c of candidates) {
      if (!group.includes(c.m)) continue;
      const w = measure(c.label);
      if (placed.every((p) => Math.abs(c.px - p.px) >= Math.max(spacing, (w + p.w) / 2 + GAP))) { labelled.add(c.value); placed.push({ px: c.px, w }); }
    }
  }
  const showMinor = pxPerDecade >= 30;
  const ticks: Tick[] = candidates
    .filter((c) => c.m === 1 || showMinor || labelled.has(c.value))
    .map((c) => ({ value: c.value, px: c.px, text: labelled.has(c.value) ? c.label : "", bare: labelled.has(c.value) ? c.bare : "", major: c.m === 1 }));
  return { ticks, unit: "", step: null, scale: "log" };
}
