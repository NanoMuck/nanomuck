/**
 * Viewport math of the waveform viewer v2: time to pixel, wheel zoom at the pointer, pan, fit, region, history and the
 * limits that keep a view sensible (NAV-01, NAV-02, NAV-03; docs/WAVEFORM_V2.md 3.1, 5.6).
 *
 * Everything here is a pure function of numbers: a `TimeRange` is `[from, to)` in the axis unit (timescale ticks of a
 * digital trace, x units of an analog one), `widthPx` is the width of the wave pane in CSS px and `bounds` is the extent of
 * the trace. A function returns a new range and never mutates its input, so a reducer can call it directly.
 *
 * Rules (the numbers are the specification's):
 *  - Wheel: the span changes by `1.25^(d / 100)` where `d` is `deltaY` in px (`deltaMode` lines and pages converted) and is
 *    clamped to +-300 per event, so a notch of 100 is x1.25 and ten events of 10 equal one of 100. The time under the
 *    pointer stays under it (NAV-01: at most 0.5 px of drift).
 *  - Limits: the span is at least `widthPx / 100` (1 tick = 100 px) and at most 4 times the trace length; the view stays
 *    inside the trace plus a 5 % margin on each side (NAV-02) and is centred on the trace when it is wider than that.
 *  - Fit: the whole trace with 2 % margins (NAV-03). History: 50 views, walked with Backspace and Shift+Backspace.
 */

export interface TimeRange {
  from: number;
  to: number;
}

/** The extent of the trace: `start` is usually 0, `end` the last timestamp (`DigitalModel.endTime`). */
export interface ViewBounds {
  start: number;
  end: number;
}

export const ZOOM_BASE = 1.25;
/** One notch of a mouse wheel is 100 px of `deltaY` and zooms by `ZOOM_BASE`. */
export const ZOOM_UNIT = 100;
export const MAX_WHEEL_DELTA = 300;
/** `deltaMode` 1 (lines) and 2 (pages) to px: the conventions of the wheel-normalising libraries (40 and 800). */
export const LINE_PX = 40;
export const PAGE_PX = 800;
/**
 * A pinch arrives as a wheel event with `ctrlKey` and small fractional `deltaY`; its `d` is multiplied by this so a pinch
 * zooms about as fast as d3-zoom's does (that library uses ten times a wheel's gain for `ctrlKey` events). NOT tuned
 * against a real trackpad stream (W3a had none): the owner checkpoint after W3c judges it, and only this constant moves.
 */
export const PINCH_GAIN = 6;
/** Zoom stops when one tick is this many px wide. */
export const MAX_PX_PER_TICK = 100;
/** Zoom stops when the span is this many times the trace length. */
export const MAX_SPAN_FACTOR = 4;
/** The view may reach this fraction of the trace length beyond each end (NAV-02). */
export const PAN_MARGIN = 0.05;
/** `Fit` leaves this fraction of the trace length on each side (NAV-03). */
export const FIT_MARGIN = 0.02;
export const HISTORY_LIMIT = 50;
/** A drag shorter than this is a click (NAV-02). */
export const CLICK_SLOP_PX = 4;

export function spanOf(range: TimeRange): number {
  return range.to - range.from;
}

export function sameRange(a: TimeRange, b: TimeRange, tolerance = 0): boolean {
  return Math.abs(a.from - b.from) <= tolerance && Math.abs(a.to - b.to) <= tolerance;
}

export function isValidRange(range: TimeRange): boolean {
  return Number.isFinite(range.from) && Number.isFinite(range.to) && range.to > range.from;
}

/** CSS px per tick of a range drawn `widthPx` wide. */
export function pxPerTick(range: TimeRange, widthPx: number): number {
  return widthPx / (range.to - range.from);
}

/** The x of time `t` (CSS px from the left edge of the wave pane). */
export function timeToX(range: TimeRange, widthPx: number, t: number): number {
  return ((t - range.from) / (range.to - range.from)) * widthPx;
}

/** The time under pixel `x`. */
export function xToTime(range: TimeRange, widthPx: number, x: number): number {
  return range.from + (x / widthPx) * (range.to - range.from);
}

// ---------------------------------------------------------------------------------------------------------------------
// Limits

export interface RangeLimits {
  /** The shortest and longest span allowed. */
  minSpan: number;
  maxSpan: number;
  /** The trace length used by the limits (at least 1 tick, so a one-timestamp trace still has a view). */
  length: number;
  /** The extent the view may cover: the trace plus the pan margin on both sides. */
  lo: number;
  hi: number;
}

export function limitsFor(bounds: ViewBounds, widthPx: number): RangeLimits {
  const length = Math.max(bounds.end - bounds.start, 1);
  const minSpan = Math.max(widthPx, 1) / MAX_PX_PER_TICK;
  const maxSpan = Math.max(MAX_SPAN_FACTOR * length, minSpan);
  return { minSpan, maxSpan, length, lo: bounds.start - PAN_MARGIN * length, hi: bounds.start + length + PAN_MARGIN * length };
}

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

/** Moves a window of `span` so that it lies inside the allowed extent; a window wider than the extent is centred on the trace. */
function place(from: number, span: number, bounds: ViewBounds, limits: RangeLimits): TimeRange {
  const room = limits.hi - limits.lo;
  if (span >= room) {
    const start = bounds.start + limits.length / 2 - span / 2;
    return { from: start, to: start + span };
  }
  const start = clamp(from, limits.lo, limits.hi - span);
  return { from: start, to: start + span };
}

/** The range with its span forced into the limits (keeping its centre) and its position inside the extent. */
export function clampRange(range: TimeRange, bounds: ViewBounds, widthPx: number): TimeRange {
  const limits = limitsFor(bounds, widthPx);
  const span = clamp(range.to - range.from, limits.minSpan, limits.maxSpan);
  const centre = (range.from + range.to) / 2;
  return place(centre - span / 2, span, bounds, limits);
}

// ---------------------------------------------------------------------------------------------------------------------
// Wheel

/** What the mapping reads of a `WheelEvent`, so tests do not need one. */
export interface WheelLike {
  deltaX?: number;
  deltaY: number;
  /** 0 pixels, 1 lines, 2 pages. */
  deltaMode?: number;
  ctrlKey?: boolean;
}

function unitOf(event: WheelLike, pagePx: number): number {
  return event.deltaMode === 1 ? LINE_PX : event.deltaMode === 2 ? pagePx : 1;
}

/** `deltaY` in CSS px: lines and pages converted (a page is `pagePx`, the pane's height when the host knows it). */
export function wheelDeltaPx(event: WheelLike, pagePx = PAGE_PX): number {
  return event.deltaY * unitOf(event, pagePx);
}

/**
 * A pinch gesture as Chromium reports it: a wheel event with `ctrlKey` and a fractional `deltaY` in px (a mouse wheel and a
 * trackpad scroll give whole numbers). A heuristic: the host may pass `pinch` explicitly instead.
 */
export function looksLikePinch(event: WheelLike): boolean {
  return event.ctrlKey === true && (event.deltaMode ?? 0) === 0 && !Number.isInteger(event.deltaY);
}

/** The factor the span is multiplied by for a wheel distance `d` in px: `1.25^(clamp(d, +-300) / 100)`. Below 1 zooms in. */
export function spanFactor(d: number): number {
  if (!Number.isFinite(d)) return 1;
  return Math.pow(ZOOM_BASE, clamp(d, -MAX_WHEEL_DELTA, MAX_WHEEL_DELTA) / ZOOM_UNIT);
}

/** The span factor of one wheel or pinch event (NAV-01); `pinch` overrides the heuristic. */
export function wheelSpanFactor(event: WheelLike, options: { pinch?: boolean; pagePx?: number } = {}): number {
  const pinch = options.pinch ?? looksLikePinch(event);
  const d = wheelDeltaPx(event, options.pagePx) * (pinch ? PINCH_GAIN : 1);
  return spanFactor(d);
}

/**
 * Shift+wheel and a horizontal wheel pan (NAV-02): the shift in px to hand to `panByPixels`. A wheel turned towards the
 * user (positive) shows later times, so the content moves left (negative). A horizontal delta wins when it is larger.
 */
export function wheelPanPixels(event: WheelLike, pagePx = PAGE_PX): number {
  const unit = unitOf(event, pagePx);
  const x = (event.deltaX ?? 0) * unit;
  const y = event.deltaY * unit;
  return -(Math.abs(x) > Math.abs(y) ? x : y);
}

// ---------------------------------------------------------------------------------------------------------------------
// Zoom and pan

/**
 * Multiplies the span by `factor` while the time under pixel `anchorPx` stays under it (up to the limits: a span at its
 * minimum or maximum stays there, and a window pushed over the pan margin is moved back inside, which shifts the anchor).
 */
export function zoomAt(range: TimeRange, factor: number, anchorPx: number, widthPx: number, bounds: ViewBounds): TimeRange {
  if (!(widthPx > 0) || !isValidRange(range) || !(factor > 0) || !Number.isFinite(factor)) return range;
  const limits = limitsFor(bounds, widthPx);
  const oldSpan = range.to - range.from;
  const span = clamp(oldSpan * factor, limits.minSpan, limits.maxSpan);
  const fraction = clamp(anchorPx / widthPx, 0, 1);
  const anchor = range.from + fraction * oldSpan;
  return place(anchor - fraction * span, span, bounds, limits);
}

/** `zoomAt` with the anchor given as a time (a cursor): the pixel is where that time is now. */
export function zoomAtTime(range: TimeRange, factor: number, time: number, widthPx: number, bounds: ViewBounds): TimeRange {
  return zoomAt(range, factor, timeToX(range, widthPx, time), widthPx, bounds);
}

/** The Zoom buttons and `+` `-`: about the cursor when it is in view, else the view centre (NAV-01). */
export function zoomAboutCursor(range: TimeRange, factor: number, cursor: number | null, widthPx: number, bounds: ViewBounds): TimeRange {
  const inView = cursor !== null && cursor >= range.from && cursor <= range.to;
  return zoomAt(range, factor, inView ? timeToX(range, widthPx, cursor) : widthPx / 2, widthPx, bounds);
}

/** Drag by `dxPx`: the content follows the pointer, so the time under it at the start stays under it (NAV-02). */
export function panByPixels(range: TimeRange, dxPx: number, widthPx: number, bounds: ViewBounds): TimeRange {
  if (!(widthPx > 0) || !isValidRange(range) || !Number.isFinite(dxPx)) return range;
  const span = range.to - range.from;
  return place(range.from - (dxPx / widthPx) * span, span, bounds, limitsFor(bounds, widthPx));
}

/** PageUp and PageDown move by 90 % of the window (`fraction` +-0.9), the arrows by less. Positive shows later times. */
export function panByFraction(range: TimeRange, fraction: number, widthPx: number, bounds: ViewBounds): TimeRange {
  if (!isValidRange(range) || !Number.isFinite(fraction)) return range;
  const span = range.to - range.from;
  return place(range.from + fraction * span, span, bounds, limitsFor(bounds, widthPx));
}

/** Home and End: the first or last part of the trace at the current zoom. */
export function panToEdge(range: TimeRange, edge: "start" | "end", widthPx: number, bounds: ViewBounds): TimeRange {
  const span = range.to - range.from;
  const limits = limitsFor(bounds, widthPx);
  return place(edge === "start" ? bounds.start : bounds.start + limits.length - span, span, bounds, limits);
}

/** The whole trace with 2 % margins (`F`, Fit). */
export function fit(bounds: ViewBounds, widthPx: number): TimeRange {
  const length = Math.max(bounds.end - bounds.start, 1);
  return clampRange({ from: bounds.start - FIT_MARGIN * length, to: bounds.start + length + FIT_MARGIN * length }, bounds, widthPx);
}

/** The box zoom (Ctrl+drag, region mode): exactly `[t0, t1]` unless that is below the zoom limit, then centred and widened. */
export function regionRange(t0: number, t1: number, widthPx: number, bounds: ViewBounds): TimeRange {
  const from = Math.min(t0, t1);
  const to = Math.max(t0, t1);
  return clampRange({ from, to }, bounds, widthPx);
}

/**
 * `Z` (NAV-03): the span between two cursors with a 2 % margin each side, or 10 % of the current span around a single
 * cursor (also when both cursors are on the same time).
 */
export function zoomToCursors(range: TimeRange, a: number | null, b: number | null, widthPx: number, bounds: ViewBounds): TimeRange {
  if (a === null && b === null) return range;
  if (a !== null && b !== null && a !== b) {
    const from = Math.min(a, b);
    const to = Math.max(a, b);
    const pad = FIT_MARGIN * (to - from);
    return clampRange({ from: from - pad, to: to + pad }, bounds, widthPx);
  }
  const at = (a ?? b)!;
  const half = 0.05 * (range.to - range.from);
  return clampRange({ from: at - half, to: at + half }, bounds, widthPx);
}

/**
 * Scrolls the view, without zooming, until `t` lies at least `margin` (a fraction of the span, 10 % for stepping through
 * changes, NAV-07) inside its edges; a time already inside is left alone.
 */
export function ensureVisible(range: TimeRange, t: number, widthPx: number, bounds: ViewBounds, margin = 0.1): TimeRange {
  if (!isValidRange(range) || !Number.isFinite(t)) return range;
  const span = range.to - range.from;
  const inner = Math.min(margin, 0.49) * span;
  if (t >= range.from + inner && t <= range.to - inner) return range;
  const from = t < range.from + inner ? t - inner : t + inner - span;
  return place(from, span, bounds, limitsFor(bounds, widthPx));
}

/** Centres the view on `t` at the current zoom (`G`, go to time). */
export function centreOn(range: TimeRange, t: number, widthPx: number, bounds: ViewBounds): TimeRange {
  if (!isValidRange(range) || !Number.isFinite(t)) return range;
  const span = range.to - range.from;
  return place(t - span / 2, span, bounds, limitsFor(bounds, widthPx));
}

// ---------------------------------------------------------------------------------------------------------------------
// History (Backspace and Shift+Backspace walk 50 views)

export interface ViewHistory {
  /** Oldest first; the last entry is the view to go back to. */
  past: readonly TimeRange[];
  future: readonly TimeRange[];
}

export function emptyHistory(): ViewHistory {
  return { past: [], future: [] };
}

/** Remembers `previous` (the view that is about to be replaced); a new branch drops the redo stack; the oldest entry beyond 50 goes. */
export function pushView(history: ViewHistory, previous: TimeRange, limit = HISTORY_LIMIT): ViewHistory {
  const last = history.past[history.past.length - 1];
  if (last && sameRange(last, previous, 1e-9 * Math.max(1, spanOf(previous)))) return { past: history.past, future: [] };
  const past = history.past.length >= limit ? history.past.slice(history.past.length - limit + 1) : history.past;
  return { past: [...past, { from: previous.from, to: previous.to }], future: [] };
}

/** One step back: the earlier view and the history with `current` on the redo stack, or null at the beginning. */
export function backView(history: ViewHistory, current: TimeRange): { history: ViewHistory; view: TimeRange } | null {
  const view = history.past[history.past.length - 1];
  if (!view) return null;
  return { view, history: { past: history.past.slice(0, -1), future: [...history.future, { from: current.from, to: current.to }] } };
}

/** One step forward (Shift+Backspace), or null when nothing was undone. */
export function forwardView(history: ViewHistory, current: TimeRange): { history: ViewHistory; view: TimeRange } | null {
  const view = history.future[history.future.length - 1];
  if (!view) return null;
  return { view, history: { past: [...history.past, { from: current.from, to: current.to }], future: history.future.slice(0, -1) } };
}
