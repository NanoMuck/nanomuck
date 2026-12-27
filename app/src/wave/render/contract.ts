/**
 * Waveform viewer v2: the draw contract, the palette keys and the stats channel.
 *
 * FROZEN by milestone W0 (docs/WAVEFORM_V2.md 5.6, 5.8, 4.3); owned afterwards by W3a, with W3b-1's written agreement
 * in the pull request for every change. Draw functions are pure in `(ctx, DrawInput)`: `ctx` is the minimal
 * `CanvasLike`, so component tests pass a recording context and assert semantic output; only Playwright checks pixels.
 * Canvas code never names a colour: it reads the palette from the `--wave-*` variables once per frame batch.
 *
 * The stats part (PRF-04) is the only channel e2e and perf tests read: the root element carries `data-wave-stats`, a
 * JSON object with exactly `WAVE_STATS_KEYS`, updated at most four times a second. Nothing is exposed on `window`.
 */

import type { StateCode } from "../model/types";

// ---------------------------------------------------------------------------------------------------------------------
// Palette

/** Palette key to the CSS variable it is read from. The order is the order of the theme blocks. */
export const PALETTE_VARIABLES = {
  bg: "--wave-bg",
  rowAlt: "--wave-row-alt",
  grid: "--wave-grid",
  ruler: "--wave-ruler",
  text: "--wave-text",
  textMuted: "--wave-text-muted",
  laneSep: "--wave-lane-sep",
  cursor: "--wave-cursor",
  cursorB: "--wave-cursor-b",
  marker: "--wave-marker",
  flag: "--wave-flag",
  x: "--wave-x",
  z: "--wave-z",
  density: "--wave-density",
  select: "--wave-select",
  focus: "--wave-focus",
  trace1: "--wave-trace-1",
  trace2: "--wave-trace-2",
  trace3: "--wave-trace-3",
  trace4: "--wave-trace-4",
  trace5: "--wave-trace-5",
  trace6: "--wave-trace-6",
  trace7: "--wave-trace-7",
  trace8: "--wave-trace-8",
} as const;

export type PaletteKey = keyof typeof PALETTE_VARIABLES;
export const PALETTE_KEYS = Object.keys(PALETTE_VARIABLES) as PaletteKey[];
/** Resolved colours, as the browser reports them (`getComputedStyle`), one per key. */
export type Palette = { readonly [K in PaletteKey]: string };
/** The eight trace colours in order; `ViewSignalRow.color` 1 to 8 indexes it. */
export const TRACE_KEYS = ["trace1", "trace2", "trace3", "trace4", "trace5", "trace6", "trace7", "trace8"] as const;

/** What `readPalette` (render/palette.ts, W3a) needs from a computed style. */
export interface StyleReader {
  getPropertyValue(name: string): string;
}

// ---------------------------------------------------------------------------------------------------------------------
// Invalidation

/** What can make a frame necessary; `render/frame.ts` coalesces them into one `requestAnimationFrame`. */
export const INVALIDATION_KINDS = ["rows", "time", "cursor", "theme", "size"] as const;
export type InvalidationKind = (typeof INVALIDATION_KINDS)[number];

// ---------------------------------------------------------------------------------------------------------------------
// The canvas the draw functions see

export type PaintStyle = string | CanvasGradient | CanvasPattern;

export interface TextMetricsLike {
  width: number;
}

/** The subset of `CanvasRenderingContext2D` the draw functions use. A real 2D context satisfies it. */
export interface CanvasLike {
  fillStyle: PaintStyle;
  strokeStyle: PaintStyle;
  lineWidth: number;
  font: string;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;
  globalAlpha: number;
  save(): void;
  restore(): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  rect(x: number, y: number, width: number, height: number): void;
  arc(x: number, y: number, radius: number, start: number, end: number, counterclockwise?: boolean): void;
  fill(): void;
  stroke(): void;
  clip(): void;
  fillRect(x: number, y: number, width: number, height: number): void;
  strokeRect(x: number, y: number, width: number, height: number): void;
  clearRect(x: number, y: number, width: number, height: number): void;
  fillText(text: string, x: number, y: number, maxWidth?: number): void;
  measureText(text: string): TextMetricsLike;
  setLineDash(segments: number[]): void;
  translate(x: number, y: number): void;
  scale(x: number, y: number): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  /**
   * W3a, optional (a context without it draws labels with `fillText` only): the label-bitmap cache of FMT-03 blits a
   * pre-rendered label of repeated values. A real 2D context has it.
   */
  drawImage?(image: CanvasImageSource, dx: number, dy: number, dw: number, dh: number): void;
}

// ---------------------------------------------------------------------------------------------------------------------
// Draw input: plain data prepared by view/ and query/, so the draw functions stay pure

export interface FontSpec {
  /** `--font-ui` and `--font-mono`, read at draw time, with the `--fs-body` size in CSS px. */
  ui: string;
  mono: string;
  size: number;
}

/** Fields every layer shares. Sizes are CSS px; the context is already scaled by `dpr`. */
export interface FrameBase {
  width: number;
  height: number;
  dpr: number;
  palette: Palette;
  font: FontSpec;
  /** `forced-colors: active`: the palette holds system colours and the non-colour channel must carry the meaning. */
  forcedColors: boolean;
}

export interface TickMark {
  x: number;
  label?: string;
  major: boolean;
}

export interface RulerDrawInput extends FrameBase {
  layer: "ruler";
  ticks: TickMark[];
  /** One unit per ruler (`ns`); never mixed. */
  unit: string;
}

/** A level held over [x0, x1) (scalar rows). `StateCode` 2 and 3 are drawn hatched (x) and dashed (z). */
export interface ScalarSegment {
  x0: number;
  x1: number;
  state: StateCode;
}

/** A single change at its sub-pixel position. */
export interface ScalarEdge {
  x: number;
  from: StateCode;
  to: StateCode;
}

/** A pixel column with two or more changes: a density block carrying its count (PRF-03). */
export interface DensityBlock {
  x0: number;
  x1: number;
  count: number;
}

export interface BusSegment {
  x0: number;
  x1: number;
  /** Already formatted in the row's radix. */
  label: string;
  /** Any bit is x (drawn hatched) or z (drawn dashed). */
  unknown: boolean;
  z: boolean;
}

interface RowBase {
  /** Top and height in CSS px. */
  y: number;
  h: number;
  selected: boolean;
  /** 1 to 8, an index into the trace palette. */
  color: number;
  /** Time spans "not dumped" ($dumpoff), drawn as such, not x. */
  gaps: { x0: number; x1: number }[];
  /** Glitch stops (several changes at one time), drawn as a tick. */
  glitches: number[];
  /** W3a, optional: an odd row (by absolute row index, so the bands do not flicker while scrolling) gets `palette.rowAlt`. */
  alt?: boolean;
}

export interface ScalarRowDraw extends RowBase {
  type: "scalar";
  segments: ScalarSegment[];
  edges: ScalarEdge[];
  density: DensityBlock[];
}

export interface BusRowDraw extends RowBase {
  type: "bus";
  segments: BusSegment[];
  /** A column with several values: the "many values" hatch with its count. */
  many: DensityBlock[];
}

export interface UnknownSpan { x0: number; x1: number; z: boolean }

export interface RealRowDraw extends RowBase {
  type: "real";
  /** Polyline of [x, y] in CSS px, y already inside the row. A NaN y (a nan or inf value) lifts the pen: no line to or from it. */
  points: number[];
  labels: { x: number; text: string }[];
  /** A bus drawn as a curve: where its value is x or z. */
  unknown?: UnknownSpan[];
}

export interface EventRowDraw extends RowBase {
  type: "event";
  /** Events are times only: drawn as a pulse, not a held level. */
  pulses: number[];
}

export type DigitalRowDraw = ScalarRowDraw | BusRowDraw | RealRowDraw | EventRowDraw;

export interface DigitalDrawInput extends FrameBase {
  layer: "digital";
  rows: DigitalRowDraw[];
  /** x positions of the vertical grid lines. */
  grid: number[];
}

export interface OverlayCursor {
  x: number;
  label: string;
  active: boolean;
  /** The second cursor is drawn dashed. */
  second: boolean;
}

export interface OverlayDrawInput extends FrameBase {
  layer: "overlay";
  cursors: OverlayCursor[];
  /** Marker names sit on the ruler; the failure flag has a triangle head. */
  markers: { x: number; name: string; flag: boolean }[];
  hover?: { x: number; y: number };
  /** Box zoom or selection rectangle. */
  selection?: { x0: number; y0: number; x1: number; y1: number };
}

export interface AnalogTraceDraw {
  /** Polyline envelope per pixel column: [x, min, max] triples in CSS px, or [x, y] pairs when `line`. */
  points: number[];
  line: boolean;
  color: number;
  /** Index into the dash table (solid, dashed, dotted, dash-dot, long dash, dot-dot-dash): the non-colour channel. */
  dash: number;
  /** Sample markers (circle, square, triangle, diamond, cross) when samples are 12 px or more apart; -1 for none. */
  marker: number;
  /** Direct label at the right end of the trace when a lane has at most six traces. */
  label?: string;
  /** The selected trace is drawn thicker (W5a). */
  selected?: boolean;
  /** W5b (run overlay): the line width and opacity; `fill` draws `[x, y, y]` triples as a band. */
  width?: number;
  alpha?: number;
  fill?: boolean;
}

export interface AnalogLaneDraw {
  y: number;
  h: number;
  /** Y ticks in CSS px with their labels. */
  ticks: TickMark[];
  traces: AnalogTraceDraw[];
  /** W5a: the unit above the axis labels (`logic` for a logic lane, whose traces get rows), shading and the focus bar. */
  caption?: string;
  alt?: boolean;
  selected?: boolean;
}

export interface AnalogDrawInput extends FrameBase {
  layer: "analog";
  lanes: AnalogLaneDraw[];
  grid: number[];
  /** W5a: the width of the y axis column left of the plot. */
  gutter?: number;
}

export type DrawInput = RulerDrawInput | DigitalDrawInput | OverlayDrawInput | AnalogDrawInput;

/** Every draw function has this shape; `I` narrows the layer. */
export type DrawFunction<I extends DrawInput = DrawInput> = (ctx: CanvasLike, input: I) => void;

// ---------------------------------------------------------------------------------------------------------------------
// Stats channel (PRF-04, 5.6)

/** The one attribute tests read. */
export const WAVE_STATS_ATTRIBUTE = "data-wave-stats";
/** Updated at most this many times a second. */
export const WAVE_STATS_MAX_HZ = 4;

/**
 * The keys of `data-wave-stats`, in output order:
 * - `frames`: frames drawn since the document opened (cumulative).
 * - `lastDrawMs`: duration of the last frame's draw calls.
 * - `rowsDrawn`, `columnsQueried`, `probes`, `labels`: figures of the last frame (B9, B9b, B13: probes per column at
 *   most `2·ceil(log2 n) + 2`, labels at most 1,500).
 * - `changes`, `modelBytes`, `loadMs`: the model's (B3, B6).
 * - `inflightBytes`: bytes posted to the worker and not yet acknowledged (never above the credit window).
 */
export const WAVE_STATS_KEYS = [
  "frames", "lastDrawMs", "rowsDrawn", "columnsQueried", "probes", "labels", "changes", "modelBytes", "loadMs",
  "inflightBytes",
] as const;
export type WaveStatsKey = (typeof WAVE_STATS_KEYS)[number];
export type WaveStats = Record<WaveStatsKey, number>;

export function emptyWaveStats(): WaveStats {
  const stats = {} as WaveStats;
  for (const key of WAVE_STATS_KEYS) stats[key] = 0;
  return stats;
}

/** Stable JSON: the keys in `WAVE_STATS_KEYS` order, finite numbers only (anything else is written as 0). */
export function serializeWaveStats(stats: WaveStats): string {
  const out: Record<string, number> = {};
  for (const key of WAVE_STATS_KEYS) {
    const value = stats[key];
    out[key] = Number.isFinite(value) ? Math.round(value * 1000) / 1000 : 0;
  }
  return JSON.stringify(out);
}

/** The reader tests use: null unless the text is a JSON object with exactly the keys and finite numbers. */
export function parseWaveStats(text: string | null | undefined): WaveStats | null {
  if (typeof text !== "string" || text.length === 0 || text.length > 4096) return null;
  let value: unknown;
  try { value = JSON.parse(text); } catch { return null; }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== WAVE_STATS_KEYS.length) return null;
  const stats = emptyWaveStats();
  for (const key of WAVE_STATS_KEYS) {
    const entry = record[key];
    if (typeof entry !== "number" || !Number.isFinite(entry)) return null;
    stats[key] = entry;
  }
  return stats;
}

/** What a stats publisher writes to: an element (`setAttribute`). */
export interface StatsHost {
  setAttribute(name: string, value: string): void;
}

/** Injectable time, so the throttle is tested without real timers. */
export interface StatsClock {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface StatsPublisher {
  /** The live counters (read-only for callers; use `set` and `add`). */
  readonly stats: Readonly<WaveStats>;
  set(key: WaveStatsKey, value: number): void;
  add(key: WaveStatsKey, delta?: number): void;
  /** Writes the attribute now (tests, dispose); the throttle does not apply. */
  flush(): void;
  /** Cancels a pending write. */
  dispose(): void;
}

const realClock: StatsClock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Publishes `stats` to `host` as `data-wave-stats`, at most `WAVE_STATS_MAX_HZ` times a second: the first change writes
 * at once, later ones are folded into one trailing write, so the final value always arrives.
 */
export function createStatsPublisher(host: StatsHost, clock: StatsClock = realClock): StatsPublisher {
  const stats = emptyWaveStats();
  const interval = 1000 / WAVE_STATS_MAX_HZ;
  let lastWrite = Number.NEGATIVE_INFINITY;
  let pending: unknown = null;
  let dirty = false;

  const write = () => {
    pending = null;
    dirty = false;
    lastWrite = clock.now();
    host.setAttribute(WAVE_STATS_ATTRIBUTE, serializeWaveStats(stats));
  };
  const touch = () => {
    dirty = true;
    if (pending !== null) return;
    const wait = lastWrite + interval - clock.now();
    if (wait <= 0) write();
    else pending = clock.setTimeout(write, wait);
  };
  return {
    stats,
    set(key, value) { stats[key] = value; touch(); },
    add(key, delta = 1) { stats[key] += delta; touch(); },
    flush() {
      if (pending !== null) { clock.clearTimeout(pending); pending = null; }
      if (dirty || lastWrite === Number.NEGATIVE_INFINITY) write();
    },
    dispose() {
      if (pending !== null) clock.clearTimeout(pending);
      pending = null;
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Budgets that gate in `npm test` as counters and sizes (PRF-04, section 6); timings gate in e2e with a 3x margin.

export const WAVE_BUDGETS = {
  /** B10: DOM elements in the default document (tables closed); an open table adds at most `maxTableRows`. */
  maxDomElements: 600,
  maxTableRows: 100,
  /** B9b: text labels drawn in one frame. */
  maxLabelsPerFrame: 1500,
  /** B6: the model's typed arrays within this percentage of `expectedModelBytes`. */
  modelBytesTolerancePercent: 1,
  /** B7 and PRF-01: bytes in flight never exceed the credit window. */
  creditWindowBytes: 8 * 1024 * 1024,
  /** B8: a user cancel reaches the stopped state within this many milliseconds. */
  cancelMs: 100,
} as const;

/** B13: probes per pixel column are at most `2·ceil(log2 n) + 2` for a row of n changes. */
export function probeBound(changes: number): number {
  return 2 * Math.ceil(Math.log2(Math.max(2, changes))) + 2;
}

/** B6: `4·changes + Σ payload + 8·timestamps` bytes (payload: 1 B per scalar change, 4·ceil(width / 32) per vector change). */
export function expectedModelBytes(shape: { changes: number; payloadBytes: number; timestamps: number }): number {
  return 4 * shape.changes + shape.payloadBytes + 8 * shape.timestamps;
}
