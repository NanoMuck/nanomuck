/**
 * What the analog plot draws (AXS-02, AXS-04, AXS-06, AXS-10, MRK-08), computed from the model and the analog state without
 * touching the DOM: the display values of each trace (with caches), the lane boxes, the y ranges (zoomed, typed or autoscaled
 * on the visible window), the per-column envelopes or samples in CSS px, the ticks, and the values under the cursors.
 */
import { dbUnit } from "../../model/analog";
import type { AnalogModel, Stimulus, TraceRole } from "../../model/types";
import { indexRange, interpolate, isDescending, nearestIndex, type Scale } from "../../query/analog";
import { envelope, type Envelope } from "../../query/decimate";
import { shownValues } from "../../query/measure-analog";
import type { AnalogLaneDraw, AnalogTraceDraw, TickMark } from "../../render/contract";
import { buildRuler } from "../../render/ruler";
import { niceTicks } from "../../view/ticks";
import { formatSI } from "../../view/units";
import type { AnalogSliceState } from "../../state/slices/analog";
import type { ViewLane } from "../../model/types";
import { MIN_LANE_PX, visibleLanes } from "./lanes";
import { buildPyramid, envelopePyramid, PYRAMID_FROM, type Pyramid } from "./pyramid";
import { paddedRange, rangeToDisplay, toDisplay, type YScale } from "./scale";
import type { TimeRange } from "./viewport";

/** The y axis column left of the plot (CSS px). */
export const GUTTER = 72;
/** A logic row (AXS-12). */
export const LOGIC_ROW = 32;
/** Space above and below the data inside a lane. */
export const LANE_PAD = 6;
/** Samples are marked when they are this far apart or more (ACC-01, AXS-10). */
export const MARKER_SPACING = 12;
/** A direct label at the right end of each trace while a lane has at most this many. */
export const DIRECT_LABELS_MAX = 6;
export const COLORS = 8;
export const DASH_COUNT = 6;
export const MARKER_COUNT = 5;

export interface PlotTrace {
  name: string;
  unit: string;
  role: TraceRole;
  /** 1 to 8, in file order. */
  color: number;
  dash: number;
  marker: number;
  /** The values as drawn: the phase of an AC run is unwrapped from the lowest frequency (AXS-05). */
  y: Float64Array;
}

/** The derived arrays of one model, made once and kept (display transforms, log x, logic levels, pyramids). */
export class PlotData {
  readonly x: Float64Array;
  readonly descending: boolean;
  readonly traces: readonly PlotTrace[];
  private readonly byName = new Map<string, PlotTrace>();
  private logX: Float64Array | null = null;
  private readonly cache = new Map<string, Float64Array>();
  private readonly pyramids = new WeakMap<Float64Array, WeakMap<Float64Array, Pyramid>>();
  private readonly scratch = new Map<string, Envelope>();
  private readonly counts = new Map<string, number>();

  constructor(readonly model: AnalogModel) {
    this.x = model.x;
    this.descending = isDescending(model.x);
    this.traces = model.traces.map((trace, i) => ({
      name: trace.name, unit: trace.unit, role: trace.role, color: (i % COLORS) + 1, dash: i % DASH_COUNT, marker: i % MARKER_COUNT,
      y: shownValues(model.analysis, trace),
    }));
    for (const trace of this.traces) this.byName.set(trace.name, trace);
  }

  trace(name: string): PlotTrace | undefined {
    return this.byName.get(name);
  }

  /** The x column in plot coordinates: x itself, or log10 x with -Infinity for a value a log axis cannot show. */
  xCoords(scale: Scale): Float64Array {
    if (scale === "lin") return this.x;
    this.logX ??= this.x.map((v) => (v > 0 ? Math.log10(v) : -Infinity));
    return this.logX;
  }

  /** The values of a trace in a lane's display domain. */
  values(name: string, scale: YScale): Float64Array {
    const trace = this.byName.get(name)!;
    if (scale.mode === "lin" && !scale.abs) return trace.y;
    const key = `${scale.mode}|${scale.abs}|${name}`;
    let out = this.cache.get(key);
    if (!out) { out = trace.y.map((v) => toDisplay(scale, v)); this.cache.set(key, out); }
    return out;
  }

  /** 0 or 1 against the threshold half way between the trace's minimum and maximum (AXS-12). */
  logicValues(name: string): Float64Array {
    const key = `logic|${name}`;
    let out = this.cache.get(key);
    if (!out) {
      const y = this.byName.get(name)!.y;
      let lo = Infinity, hi = -Infinity;
      for (const v of y) { if (v < lo) lo = v; if (v > hi) hi = v; }
      const threshold = (lo + hi) / 2;
      out = y.map((v) => (v !== v ? NaN : v > threshold ? 1 : 0));
      this.cache.set(key, out);
    }
    return out;
  }

  /** The envelope per pixel column: one pass for a small window, the pyramid (built on first use) for a large one. */
  envelope(xc: Float64Array, d: Float64Array, x0: number, x1: number, columns: number, visible: number, key: string): Envelope {
    let env: Envelope;
    const out = this.scratch.get(key);
    if (visible >= PYRAMID_FROM && !this.descending) {
      let byX = this.pyramids.get(d);
      if (!byX) { byX = new WeakMap(); this.pyramids.set(d, byX); }
      let pyramid = byX.get(this.x);
      if (!pyramid) { pyramid = buildPyramid(d); byX.set(this.x, pyramid); }
      env = envelopePyramid(xc, d, pyramid, x0, x1, columns, out);
    } else env = envelope(xc, d, x0, x1, columns, out, this.descending);
    this.scratch.set(key, env);
    return env;
  }

  /** Samples of a trace that a log scale cannot show (zero or negative). */
  nonPositive(name: string, abs: boolean): number {
    const key = `${abs}|${name}`;
    let n = this.counts.get(key);
    if (n === undefined) {
      n = 0;
      for (const v of this.byName.get(name)!.y) if (abs ? v === 0 : v <= 0) n++;
      this.counts.set(key, n);
    }
    return n;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Lane boxes

export interface LaneBox {
  id: string;
  lane: ViewLane;
  /** 1-based among the drawn lanes (`Lane 2`). */
  number: number;
  /** Offset from the top of the lane area, before scrolling. */
  top: number;
  height: number;
  traces: PlotTrace[];
  /** The unit as the lane shows it: `V`, `|A|`, `dB re 1 V/V`, `deg`, `logic`. */
  unit: string;
  scale: YScale;
}

export interface LaneBoxes {
  boxes: LaneBox[];
  content: number;
  maxScroll: number;
}

export function laneUnit(lane: ViewLane, stimulus: Stimulus | undefined): string {
  if (lane.logic) return "logic";
  if (lane.scale === "db") return lane.unit.startsWith("dB") ? lane.unit : dbUnit(stimulus);
  return lane.abs ? `|${lane.unit}|` : lane.unit;
}

/** The drawn lanes (those with a shown trace) split the height equally, at least 96 px each; logic rows are 32 px (AXS-02). */
export function layoutPlot(data: PlotData, state: AnalogSliceState, available: number): LaneBoxes {
  const { lanes, hidden } = state.edits.present;
  const off = new Set(hidden);
  const drawn = visibleLanes(lanes, off);
  const members = drawn.map((lane) => lane.traces.filter((name) => !off.has(name)).flatMap((name) => data.trace(name) ?? []));
  const logicHeight = drawn.reduce((sum, lane, i) => sum + (lane.logic ? members[i]!.length * LOGIC_ROW : 0), 0);
  const analog = drawn.filter((lane) => !lane.logic).length;
  const height = Math.max(MIN_LANE_PX, Math.floor(Math.max(0, available - logicHeight) / Math.max(1, analog)));
  let top = 0;
  const boxes = drawn.map((lane, i): LaneBox => {
    const h = lane.logic ? members[i]!.length * LOGIC_ROW : height;
    const box: LaneBox = {
      id: lane.id, lane, number: i + 1, top, height: h, traces: members[i]!, unit: laneUnit(lane, data.model.stimulus),
      scale: { mode: lane.logic ? "lin" : lane.scale, abs: !lane.logic && lane.abs === true },
    };
    top += h;
    return box;
  });
  return { boxes, content: top, maxScroll: Math.max(0, top - Math.max(0, available)) };
}

// ---------------------------------------------------------------------------------------------------------------------
// A frame

/** What a lane shows of the x axis while a frame is built: the window in drawn coordinates and the pixel columns. */
export interface FrameView {
  xScale: Scale;
  a: number;
  b: number;
  columns: number;
  width: number;
}

type LaneAt = { y: number; height: number; range: readonly [number, number] };

/** What other features add to a lane (W5b: overlaid runs and measurement levels). */
export interface PlotExtension {
  /** Widens the autoscaled y range of a lane. */
  range?(box: LaneBox, view: FrameView, seen: (v: number) => void): void;
  /** Drawn under the lane's own traces. */
  under?(box: LaneBox, view: FrameView, at: LaneAt): AnalogTraceDraw[];
  /** Restyles one of the lane's own traces. */
  style?(trace: PlotTrace, draw: AnalogTraceDraw): AnalogTraceDraw;
  /** Drawn over them. */
  over?(box: LaneBox, view: FrameView, at: LaneAt): AnalogTraceDraw[];
}

export interface FrameOptions {
  extension?: PlotExtension | undefined;
  x: TimeRange;
  xScale: Scale;
  /** Zoomed y ranges by lane id (display domain). */
  zoomY: Readonly<Record<string, readonly [number, number]>>;
  /** The width of the canvas (gutter included). */
  width: number;
  /** The y of the first lane on the canvas, scrolling included. */
  top: number;
  /** The bottom of the visible area: lanes outside are not computed. */
  bottom: number;
  selected: string | null;
  focus?: string | null;
  measure?: (text: string) => number;
}

export interface DrawnLane {
  box: LaneBox;
  y: number;
  /** The y range in the display domain. */
  range: [number, number];
}

export interface PlotFrame {
  lanes: AnalogLaneDraw[];
  drawn: DrawnLane[];
  grid: number[];
  ruler: TickMark[];
  rulerUnit: string;
  /** Pixel columns queried and samples in the window, for the stats. */
  columns: number;
  samples: number;
}

export const coordinate = (scale: Scale, x: number): number => (scale === "log" ? Math.log10(x) : x);
export const plotWidth = (width: number): number => Math.max(1, width - GUTTER);

/** The y of a display value in a lane, and its inverse. */
export function yOf(lane: { y: number; height: number; range: readonly [number, number] }, d: number): number {
  const inner = lane.height - 2 * LANE_PAD;
  const y = lane.y + lane.height - LANE_PAD - ((d - lane.range[0]) / (lane.range[1] - lane.range[0])) * inner;
  return y !== y ? y : Math.max(lane.y - 4000, Math.min(lane.y + lane.height + 4000, y));
}
export function displayAtY(lane: { y: number; height: number; range: readonly [number, number] }, y: number): number {
  const inner = Math.max(1, lane.height - 2 * LANE_PAD);
  return lane.range[0] + ((lane.y + lane.height - LANE_PAD - y) / inner) * (lane.range[1] - lane.range[0]);
}

export function yTicks(range: readonly [number, number], scale: YScale, unit: string, height: number): { value: number; offset: number; label: string; major: boolean }[] {
  const inner = Math.max(1, height - 2 * LANE_PAD);
  const log = scale.mode === "log";
  const base = scale.mode === "db" ? "dB" : unit.replace(/\|/g, "");
  const set = niceTicks({
    min: log ? Math.pow(10, range[0]) : range[0], max: log ? Math.pow(10, range[1]) : range[1], widthPx: inner, unit: base,
    scale: log ? "log" : "lin", minSpacingPx: 40, measure: () => 14,
  });
  // Each y label carries the SI prefix of its own value (`500 mV`, `1.5 V`, AXS-06); a log tick already does.
  return set.ticks.map((tick) => ({ value: tick.value, offset: LANE_PAD + tick.px, label: log || tick.text === "" ? tick.text : formatSI(tick.value, base), major: tick.major }));
}

interface Prepared {
  trace: PlotTrace;
  d: Float64Array;
  lo: number;
  hi: number;
  env: Envelope | null;
}

export function buildPlotFrame(data: PlotData, layout: LaneBoxes, options: FrameOptions): PlotFrame {
  const { xScale, width } = options;
  const xc = data.xCoords(xScale);
  const a = coordinate(xScale, options.x.from);
  const b = coordinate(xScale, options.x.to);
  const pw = plotWidth(width);
  const columns = Math.max(1, Math.floor(pw));
  const px = (c: number) => GUTTER + ((c - a) / (b - a)) * pw;
  const lanes: AnalogLaneDraw[] = [];
  const drawn: DrawnLane[] = [];
  let queried = 0;
  let samples = 0;
  layout.boxes.forEach((box, index) => {
    const y = options.top + box.top;
    if (y + box.height < 0 || y > options.bottom) return;
    let lo = Infinity, hi = -Infinity;
    const seen = (v: number) => { if (v < lo && v !== -Infinity) lo = v; if (v > hi && v !== Infinity) hi = v; };
    const prepared: Prepared[] = box.traces.map((trace) => {
      const d = box.lane.logic ? data.logicValues(trace.name) : data.values(trace.name, box.scale);
      const [from, to] = indexRange(xc, a, b, data.descending);
      const dense = to - from > 2 * columns;
      const env = dense ? data.envelope(xc, d, a, b, columns, to - from, `${box.id}|${trace.name}`) : null;
      if (env) {
        queried += columns;
        for (let c = 0; c < columns; c++) { if (env.count[c]! > 0) { seen(env.min[c]!); seen(env.max[c]!); } }
      } else for (let i = from; i < to; i++) seen(d[i]!);
      for (const edge of [a, b]) seen(interpolate(xc, d, edge, { descending: data.descending }));
      samples += to - from;
      return { trace, d, lo: from, hi: to, env };
    });
    const view: FrameView = { xScale, a, b, columns, width };
    if (!box.lane.logic) options.extension?.range?.(box, view, seen);
    const locked = box.lane.range ? rangeToDisplay(box.scale, box.lane.range) : null;
    const range: [number, number] = box.lane.logic ? [0, 1] : [...(options.zoomY[box.id] ?? locked ?? paddedRange(lo, hi, box.scale))] as [number, number];
    const traces: AnalogTraceDraw[] = prepared.map(({ trace, d, lo: from, hi: to, env }, k) => {
      const at = box.lane.logic ? { y: y + k * LOGIC_ROW, height: LOGIC_ROW, range } : { y, height: box.height, range };
      const points: number[] = [];
      if (env) {
        const step = pw / columns;
        for (let c = 0; c < columns; c++) if (env.count[c]! > 0) points.push(GUTTER + (c + 0.5) * step, yOf(at, env.min[c]!), yOf(at, env.max[c]!));
      } else {
        // One sample beyond each edge keeps the line going out of the window.
        const first = Math.max(0, from - 1), last = Math.min(xc.length, to + 1);
        for (let i = first; i < last; i++) {
          const x = xc[i]!;
          if (x === -Infinity) continue;
          if (box.lane.logic && i > first) points.push(px(x), yOf(at, d[i - 1]!));
          points.push(px(x), yOf(at, d[i]!));
        }
      }
      const spaced = !env && !box.lane.logic && to > from && pw / (to - from) >= MARKER_SPACING;
      const label = box.lane.logic || box.traces.length <= DIRECT_LABELS_MAX ? trace.name : undefined;
      const draw: AnalogTraceDraw = {
        points, line: !env, color: trace.color, dash: box.lane.logic ? 0 : trace.dash, marker: spaced ? trace.marker : -1,
        ...(label !== undefined ? { label } : {}), ...(trace.name === options.selected ? { selected: true } : {}),
      };
      return box.lane.logic ? draw : options.extension?.style?.(trace, draw) ?? draw;
    });
    if (options.extension && !box.lane.logic) {
      const at = { y, height: box.height, range };
      traces.unshift(...(options.extension.under?.(box, view, at) ?? []));
      traces.push(...(options.extension.over?.(box, view, at) ?? []));
    }
    const ticks: TickMark[] = box.lane.logic ? [] : yTicks(range, box.scale, box.unit, box.height).map((t) => ({ x: y + box.height - t.offset, label: t.label === "" ? undefined : t.label, major: t.major }));
    lanes.push({ y, h: box.height, ticks, traces, caption: box.unit, alt: index % 2 === 1, ...(box.id === options.focus ? { selected: true } : {}) });
    drawn.push({ box, y, range });
  });
  const ruler = buildRuler({ range: options.x, widthPx: pw, unit: data.model.xAxis.unit, scale: xScale, ...(options.measure ? { measure: options.measure } : {}) });
  return { lanes, drawn, grid: ruler.grid.map((x) => x + GUTTER), ruler: ruler.ticks.map((t) => ({ ...t, x: t.x + GUTTER })), rulerUnit: ruler.unit, columns: queried, samples };
}

/** Samples hidden because a log axis cannot show them (AXS-04): x at or below zero, and y at or below zero in a log lane. */
export function hiddenOnLog(data: PlotData, boxes: readonly LaneBox[], xScale: Scale): number {
  let n = 0;
  if (xScale === "log" && boxes.length > 0) for (const x of data.x) if (!(x > 0)) n++;
  for (const box of boxes) if (box.scale.mode === "log" && !box.lane.logic) for (const trace of box.traces) n += data.nonPositive(trace.name, box.scale.abs);
  return n;
}

/** True when a trace of the lane goes below zero (the lane offers `Plot |y|`). */
export function hasNegative(data: PlotData, lane: ViewLane): boolean {
  return lane.traces.some((name) => data.trace(name) !== undefined && data.nonPositive(name, false) > data.nonPositive(name, true));
}

// ---------------------------------------------------------------------------------------------------------------------
// Values under the cursors

export interface Reading {
  /** In the unit of the readout (dB on a dB lane, else the signed value); NaN outside the data or in a gap. */
  value: number;
  /** The cursor sits on a sample (a filled dot); otherwise the value is interpolated (a hollow dot). */
  exact: boolean;
  /** The value in the lane's display domain, for the dot. */
  display: number;
}

/** The value of a trace at `x`, interpolated linearly in the displayed coordinates (AXS-04). */
export function readAt(data: PlotData, name: string, scale: YScale, xScale: Scale, x: number): Reading {
  const xc = data.xCoords(xScale);
  const q = coordinate(xScale, x);
  const options = { descending: data.descending };
  const near = nearestIndex(data.x, x, data.descending);
  // On the sample, allowing for the rounding of a typed or computed position.
  const exact = near >= 0 && Math.abs(data.x[near]! - x) <= 4 * Number.EPSILON * Math.abs(x);
  const shown = data.values(name, scale);
  const display = exact ? shown[near]! : interpolate(xc, shown, q, options);
  if (scale.mode === "db") return { value: display, exact, display };
  const y = data.trace(name)!.y;
  let value: number;
  if (exact) value = y[near]!;
  else if (scale.mode === "log") value = Math.pow(10, display) * (y[near]! < 0 ? -1 : 1);
  else value = interpolate(xc, y, q, options);
  return { value, exact, display };
}

export interface Delta {
  dx: number;
  /** 1/dx; null when it is not shown (a log axis whose x is not time) or dx is 0. */
  inverse: number | null;
  /** A log x axis: b/a, decades and octaves. */
  log: { ratio: number; decades: number; octaves: number } | null;
}

export function cursorDelta(a: number, b: number, xScale: Scale, xUnit: string): Delta {
  const dx = b - a;
  const log = xScale === "log" && a > 0 && b > 0 ? { ratio: b / a, decades: Math.log10(b / a), octaves: Math.log2(b / a) } : null;
  const inverse = dx !== 0 && (!log || xUnit === "s") ? 1 / Math.abs(dx) : null;
  return { dx, inverse, log };
}
