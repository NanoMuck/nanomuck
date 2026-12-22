/**
 * The x viewport of the analog plot (AXS-04, AXS-07; docs/WAVEFORM_V2.md 3.2): zoom at a pointer, pan, fit, box zoom and the
 * limits that keep a view sensible. The digital viewport (view/viewport.ts) counts in timescale ticks with a floor of one tick;
 * an analog x axis is in x units (1e-9 s, 1 Hz, 0.5 V), so this module has its own limits: the span cannot drop below
 * 8 sample spacings or 1e-12 of the full span, whichever is larger (AXS-07).
 *
 * A view is `{from, to}` in x units whatever the scale is. On a log axis the arithmetic runs in log10 space (zoom and pan work
 * in log space), so the pointer keeps the same frequency under it; a log view never reaches zero or below.
 */
import type { TimeRange, ViewBounds } from "../../view/viewport";
import type { Scale } from "../../query/analog";

export type { TimeRange, ViewBounds };

/** The pan margin and the fit margin of the digital viewport apply here too (NAV-02, NAV-03). */
export const PAN_MARGIN = 0.05;
export const FIT_MARGIN = 0.02;
export const MAX_SPAN_FACTOR = 4;
/** AXS-07: the smallest span is this many sample spacings. */
export const MIN_SPAN_SAMPLES = 8;
/** AXS-07: or this fraction of the full span. */
export const MIN_SPAN_FRACTION = 1e-12;
/** The smallest span of a log axis, in decades (a ratio of 1.0000023). */
export const MIN_LOG_SPAN = 1e-6;

/** What the limits need to know about the x column. */
export interface XAxis {
  bounds: ViewBounds;
  /** The smallest span in x units. */
  minSpan: number;
  /** The smallest positive x (the left edge of a log axis); 0 when no x is positive. */
  positive: number;
}

/** One pass over the x column: its extent, its smallest positive spacing and its smallest positive value. */
export function axisOf(x: ArrayLike<number>): XAxis {
  const n = x.length;
  if (n === 0) return { bounds: { start: 0, end: 1 }, minSpan: 1e-12, positive: 0 };
  let lo = x[0]!;
  let hi = x[0]!;
  let minDx = Infinity;
  let positive = Infinity;
  for (let i = 0; i < n; i++) {
    const v = x[i]!;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
    if (v > 0 && v < positive) positive = v;
    if (i > 0) { const d = Math.abs(v - x[i - 1]!); if (d > 0 && d < minDx) minDx = d; }
  }
  const full = hi - lo;
  const floor = MIN_SPAN_FRACTION * (full > 0 ? full : 1);
  const minSpan = Math.max(Number.isFinite(minDx) ? MIN_SPAN_SAMPLES * minDx : floor, floor);
  return { bounds: { start: lo, end: hi > lo ? hi : lo + 1 }, minSpan: Math.min(minSpan, full > 0 ? full : minSpan), positive: Number.isFinite(positive) ? positive : 0 };
}

// ---------------------------------------------------------------------------------------------------------------------
// u-space: the coordinate the arithmetic runs in (x itself, or log10 x)

const toU = (scale: Scale, v: number): number => (scale === "log" ? Math.log10(v) : v);
const fromU = (scale: Scale, u: number): number => (scale === "log" ? Math.pow(10, u) : u);

interface Limits {
  lo: number;
  hi: number;
  minSpan: number;
  maxSpan: number;
  length: number;
  start: number;
}

function limitsOf(axis: XAxis, scale: Scale): Limits {
  if (scale === "log") {
    const start = toU("log", axis.positive > 0 ? axis.positive : 1);
    const end = toU("log", axis.bounds.end > axis.positive && axis.bounds.end > 0 ? axis.bounds.end : (axis.positive > 0 ? axis.positive : 1) * 10);
    const length = Math.max(end - start, MIN_LOG_SPAN * 10);
    return { start, length, lo: start - PAN_MARGIN * length, hi: start + length + PAN_MARGIN * length, minSpan: MIN_LOG_SPAN, maxSpan: MAX_SPAN_FACTOR * length };
  }
  const length = Math.max(axis.bounds.end - axis.bounds.start, axis.minSpan);
  return {
    start: axis.bounds.start, length, lo: axis.bounds.start - PAN_MARGIN * length, hi: axis.bounds.start + length + PAN_MARGIN * length,
    minSpan: axis.minSpan, maxSpan: Math.max(MAX_SPAN_FACTOR * length, axis.minSpan),
  };
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

function place(from: number, span: number, limits: Limits): [number, number] {
  const room = limits.hi - limits.lo;
  if (span >= room) { const start = limits.start + limits.length / 2 - span / 2; return [start, start + span]; }
  const start = clamp(from, limits.lo, limits.hi - span);
  return [start, start + span];
}

function ranged(u0: number, u1: number, scale: Scale, limits: Limits): TimeRange {
  const span = clamp(u1 - u0, limits.minSpan, limits.maxSpan);
  const centre = (u0 + u1) / 2;
  const [a, b] = place(centre - span / 2, span, limits);
  return { from: fromU(scale, a), to: fromU(scale, b) };
}

/** The view with its span forced into the limits (keeping its centre) and its position inside the extent. */
export function clampView(range: TimeRange, axis: XAxis, scale: Scale): TimeRange {
  const limits = limitsOf(axis, scale);
  const from = scale === "log" ? Math.max(range.from, axis.positive > 0 ? axis.positive * 1e-300 : 1e-300) : range.from;
  const to = scale === "log" ? Math.max(range.to, from * (1 + 1e-9)) : range.to;
  if (!Number.isFinite(from) || !Number.isFinite(to)) return fitView(axis, scale);
  return ranged(toU(scale, from), toU(scale, to), scale, limits);
}

/** The whole trace with 2 % margins (`F`; a log axis fits the positive part). */
export function fitView(axis: XAxis, scale: Scale): TimeRange {
  const limits = limitsOf(axis, scale);
  return ranged(limits.start - FIT_MARGIN * limits.length, limits.start + limits.length + FIT_MARGIN * limits.length, scale, limits);
}

/** The x under a fraction (0 to 1) of the plot width. */
export function valueAtFraction(range: TimeRange, fraction: number, scale: Scale): number {
  const u0 = toU(scale, range.from);
  return fromU(scale, u0 + fraction * (toU(scale, range.to) - u0));
}

/** The fraction of the plot width an x value sits at (may be outside 0..1). */
export function fractionOf(range: TimeRange, x: number, scale: Scale): number {
  const u0 = toU(scale, range.from);
  return (toU(scale, x) - u0) / (toU(scale, range.to) - u0);
}

/** Multiplies the span by `factor` while the x under `fraction` of the width stays under it (NAV-01, AXS-07). */
export function zoomAt(range: TimeRange, factor: number, fraction: number, axis: XAxis, scale: Scale): TimeRange {
  if (!(factor > 0) || !Number.isFinite(factor) || !(range.to > range.from)) return range;
  const limits = limitsOf(axis, scale);
  const u0 = toU(scale, range.from);
  const u1 = toU(scale, range.to);
  const f = clamp(fraction, 0, 1);
  const span = clamp((u1 - u0) * factor, limits.minSpan, limits.maxSpan);
  const anchor = u0 + f * (u1 - u0);
  const [a, b] = place(anchor - f * span, span, limits);
  return { from: fromU(scale, a), to: fromU(scale, b) };
}

/** Drag by `dxPx`: the content follows the pointer. */
export function panPixels(range: TimeRange, dxPx: number, widthPx: number, axis: XAxis, scale: Scale): TimeRange {
  if (!(widthPx > 0) || !Number.isFinite(dxPx) || !(range.to > range.from)) return range;
  const limits = limitsOf(axis, scale);
  const u0 = toU(scale, range.from);
  const span = toU(scale, range.to) - u0;
  const [a, b] = place(u0 - (dxPx / widthPx) * span, span, limits);
  return { from: fromU(scale, a), to: fromU(scale, b) };
}

/** PageUp and PageDown: `fraction` of the window (positive shows larger x). */
export function panFraction(range: TimeRange, fraction: number, axis: XAxis, scale: Scale): TimeRange {
  if (!Number.isFinite(fraction) || !(range.to > range.from)) return range;
  const limits = limitsOf(axis, scale);
  const u0 = toU(scale, range.from);
  const span = toU(scale, range.to) - u0;
  const [a, b] = place(u0 + fraction * span, span, limits);
  return { from: fromU(scale, a), to: fromU(scale, b) };
}

/** Home and End: the first or last part of the trace at the current zoom. */
export function edgeView(range: TimeRange, edge: "start" | "end", axis: XAxis, scale: Scale): TimeRange {
  const limits = limitsOf(axis, scale);
  const span = toU(scale, range.to) - toU(scale, range.from);
  const [a, b] = place(edge === "start" ? limits.start : limits.start + limits.length - span, span, limits);
  return { from: fromU(scale, a), to: fromU(scale, b) };
}

/** The box zoom: exactly [x0, x1] unless that is below the limit, then centred and widened. */
export function regionView(x0: number, x1: number, axis: XAxis, scale: Scale): TimeRange {
  const a = Math.min(x0, x1);
  const b = Math.max(x0, x1);
  if (scale === "log" && !(a > 0)) return fitView(axis, scale);
  return clampView({ from: a, to: b }, axis, scale);
}

/** `Z`: the span between two cursors with a 2 % margin, or 10 % of the span around one. */
export function cursorsView(range: TimeRange, a: number | null, b: number | null, axis: XAxis, scale: Scale): TimeRange {
  if (a === null && b === null) return range;
  if (a !== null && b !== null && a !== b) {
    const u0 = toU(scale, Math.min(a, b));
    const u1 = toU(scale, Math.max(a, b));
    const pad = FIT_MARGIN * (u1 - u0);
    return ranged(u0 - pad, u1 + pad, scale, limitsOf(axis, scale));
  }
  const at = toU(scale, (a ?? b)!);
  const half = 0.05 * (toU(scale, range.to) - toU(scale, range.from));
  return ranged(at - half, at + half, scale, limitsOf(axis, scale));
}

/** Scrolls the view, without zooming, until `x` lies inside it with a margin (stepping the cursor with the arrows). */
export function revealView(range: TimeRange, x: number, axis: XAxis, scale: Scale, margin = 0.1): TimeRange {
  if (!(range.to > range.from) || !Number.isFinite(x) || (scale === "log" && !(x > 0))) return range;
  const u0 = toU(scale, range.from);
  const u1 = toU(scale, range.to);
  const span = u1 - u0;
  const inner = Math.min(margin, 0.49) * span;
  const u = toU(scale, x);
  if (u >= u0 + inner && u <= u1 - inner) return range;
  const from = u < u0 + inner ? u - inner : u + inner - span;
  const [a, b] = place(from, span, limitsOf(axis, scale));
  return { from: fromU(scale, a), to: fromU(scale, b) };
}

/** Switches the scale of a view: the same window when it can be shown, else the fit (a window that touches 0 or below). */
export function rescaleView(range: TimeRange, axis: XAxis, scale: Scale): TimeRange {
  if (scale === "log") {
    if (!(axis.positive > 0)) return range;
    const from = range.from > 0 ? range.from : axis.positive;
    return range.to > from ? clampView({ from, to: range.to }, axis, "log") : fitView(axis, "log");
  }
  return clampView(range, axis, "lin");
}
