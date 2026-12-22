// The browser side of the W3a end-to-end tests (e2e/wave-theme.spec.ts): the real renderer (render/*, view/*) on two stacked
// canvases inside the app's own stylesheet, with no viewer UI around it (that is W3b's). It exposes `window.waveRender`; every
// function answers plain data. Built by the spec itself with Vite, so nothing here ships in app/dist.
import "../../src/styles.css";
import "../../src/wave/wave.css";
import type { DigitalRowDraw, Palette } from "../../src/wave/render/contract";
import { LabelCache, drawDigitalRows } from "../../src/wave/render/digital";
import { backingSizeFor, createCanvasLayer, createGestureGovernor, observeSize, scheduleFrame, type BackingSize } from "../../src/wave/render/frame";
import { drawOverlay } from "../../src/wave/render/overlay";
import { isForcedColors, observeTheme, readFont, readPalette } from "../../src/wave/render/palette";
import { buildRuler, drawRuler } from "../../src/wave/render/ruler";
import type { Store } from "../../src/wave/model/types";
import { DEFAULT_ROW_HEIGHT, RULER_HEIGHT } from "../../src/wave/view/layout";
import { overlayInput } from "../../src/wave/view/markers";
import { RowCache, buildDigitalRow, newBuildStats, type RowModel } from "../../src/wave/view/rows";

const stage = document.getElementById("stage") as HTMLDivElement;
const timescale = { count: 1, unit: "ps" } as const;

function canvas(): HTMLCanvasElement {
  const element = document.createElement("canvas");
  stage.appendChild(element);
  return element;
}
const waveCanvas = canvas();
const overlayCanvas = canvas();
const wave = createCanvasLayer(waveCanvas as never, { getContext: (c) => (c as unknown as HTMLCanvasElement).getContext("2d") as never, onContextRestored: () => scheduler.invalidate("size") });
const over = createCanvasLayer(overlayCanvas as never, { getContext: (c) => (c as unknown as HTMLCanvasElement).getContext("2d") as never });

// A small synthetic model: a clock, a reset, a counter bus, an x band and a z stretch, 4,000 ticks of 1 ps.
const times = Float64Array.from({ length: 400 }, (_, i) => i * 10);
const clk: Store = { kind: "bit", n: 400, ts: Uint32Array.from({ length: 400 }, (_, i) => i), state: Uint8Array.from({ length: 400 }, (_, i) => i & 1) };
const rst: Store = { kind: "bit", n: 2, ts: Uint32Array.from([0, 3]), state: Uint8Array.from([0, 1]) };
const xz: Store = { kind: "bit", n: 6, ts: Uint32Array.from([0, 60, 120, 180, 240, 300]), state: Uint8Array.from([0, 1, 2, 1, 3, 0]) };
const count: Store = { kind: "vec", n: 100, ts: Uint32Array.from({ length: 100 }, (_, i) => i * 4), words: Uint32Array.from({ length: 100 }, (_, i) => i & 0xff), stride: 1 };
const model: RowModel = { times, endTime: 3990, gaps: new Float64Array(0) };
const stores = [clk, rst, count, xz];
const widths = [1, 1, 8, 1];

const labels = new LabelCache();
const cache = new RowCache();
let size: BackingSize | null = null;
let overlaySize: BackingSize | null = null;
const view = { from: 0, to: 4000 };
const cursorTime = 200;
const state = { frames: 0, lastTheme: "", lastDrawMs: 0, drawnAt: 0, palette: null as Palette | null, forced: false, labels: 0, rowsDrawn: 0, probes: 0, columns: 0, resumed: 0 };

const governor = createGestureGovernor(() => { state.resumed++; scheduler.invalidate("rows"); });

const scheduler = scheduleFrame((_kinds) => {
  const t0 = performance.now();
  const style = getComputedStyle(stage);
  const palette = readPalette(style);
  const font = readFont(style);
  const forcedColors = isForcedColors();
  const context = wave.context();
  const overlay = over.context();
  if (!context || !overlay || !size || !overlaySize) return;
  const widthPx = size.cssWidth;
  const stats = newBuildStats();
  const rows: DigitalRowDraw[] = stores.map((store, i) => cache.get(model, {
    store, width: widths[i]!, selected: i === 0, color: i + 1, alt: i % 2 === 1, box: { index: i, y: RULER_HEIGHT + i * DEFAULT_ROW_HEIGHT, h: DEFAULT_ROW_HEIGHT },
  }, view, widthPx, stats));
  const mono = `${font.size}px ${font.mono}`;
  const ruler = buildRuler({ range: view, widthPx, timescale, measure: (text) => labels.measure(context, mono, text) });
  const base = { width: widthPx, height: size.cssHeight, dpr: size.scaleX, palette, font, forcedColors };
  const drawn = drawDigitalRows(context, { ...base, layer: "digital", rows, grid: ruler.grid }, { labels, newLabels: governor.allowNewLabels() });
  drawRuler(context, { ...base, height: RULER_HEIGHT, layer: "ruler", ticks: ruler.ticks, unit: ruler.unit });
  drawOverlay(overlay, overlayInput({
    base: { ...base, width: overlaySize.cssWidth, height: overlaySize.cssHeight, dpr: overlaySize.scaleX }, view, timescale,
    cursors: { a: cursorTime, b: null, active: "a", snap: true }, markers: [], flag: null,
  }));
  state.frames++;
  state.lastTheme = document.documentElement.dataset.theme ?? "";
  state.palette = palette;
  state.forced = forcedColors;
  state.labels = drawn.labels;
  state.rowsDrawn = drawn.rowsDrawn;
  state.probes = stats.probes;
  state.columns = stats.columns;
  state.drawnAt = performance.now();
  state.lastDrawMs = state.drawnAt - t0;
  governor.frameDone(state.lastDrawMs);
});

// One observer serves both canvases: the stage's size.
observeSize(stage, (next) => {
  size = next;
  overlaySize = next;
  wave.resize(next);
  over.resize(next);
  scheduler.invalidate("size");
});
observeTheme(() => scheduler.invalidate("theme"));
scheduler.invalidate("rows", "size", "theme");

function rgba(css: string): [number, number, number, number] {
  const probe = document.createElement("canvas");
  probe.width = probe.height = 1;
  const ctx = probe.getContext("2d", { willReadFrequently: true })!;
  ctx.fillStyle = css;
  ctx.fillRect(0, 0, 1, 1);
  const d = ctx.getImageData(0, 0, 1, 1).data;
  return [d[0]!, d[1]!, d[2]!, d[3]!];
}

function pixels(layer: "wave" | "overlay", x: number, y: number, count: number): number[][] {
  const target = layer === "wave" ? waveCanvas : overlayCanvas;
  const d = target.getContext("2d", { willReadFrequently: true })!.getImageData(x, y, count, 1).data;
  const out: number[][] = [];
  for (let i = 0; i < count; i++) out.push([d[4 * i]!, d[4 * i + 1]!, d[4 * i + 2]!, d[4 * i + 3]!]);
  return out;
}

const nextFrame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));

/** The cost of frames over generated rows (B9, B9b): query, build and issue time per frame, and the rAF cadence while it runs. */
async function bench(spec: { kind: "scalar" | "bus"; rows: number; changes: number; width: number; frames: number; zoom?: number; fixed?: number }): Promise<Record<string, number | number[]>> {
  const total = spec.changes;
  const t = new Float64Array(total);
  for (let i = 0; i < total; i++) t[i] = i * 10;
  const ts = new Uint32Array(total);
  for (let i = 0; i < total; i++) ts[i] = i;
  let seed = 12345;
  const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
  const benchStores: Store[] = [];
  for (let r = 0; r < spec.rows; r++) {
    if (spec.kind === "scalar") {
      const state = new Uint8Array(total);
      for (let i = 0; i < total; i++) state[i] = next() >>> 31;
      benchStores.push({ kind: "bit", n: total, ts, state });
    } else {
      const words = new Uint32Array(total);
      for (let i = 0; i < total; i++) words[i] = next();
      benchStores.push({ kind: "vec", n: total, ts, words, stride: 1 });
    }
  }
  const m: RowModel = { times: t, endTime: (total - 1) * 10, gaps: new Float64Array(0) };
  const height = RULER_HEIGHT + spec.rows * DEFAULT_ROW_HEIGHT;
  const target = document.createElement("canvas");
  target.width = spec.width;
  target.height = height;
  const ctx = target.getContext("2d")!;
  const font = readFont(getComputedStyle(stage));
  const palette = readPalette(getComputedStyle(stage));
  const rowCache = new RowCache(4);
  const benchLabels = new LabelCache();
  const spanFull = (total - 1) * 10;
  const issue: number[] = [];
  const cadence: number[] = [];
  let labelCount = 0;
  let probes = 0;
  let columns = 0;
  let maxProbesPerColumn = 0;
  let last = await nextFrame();
  for (let i = 0; i < spec.frames; i++) {
    // Pan and zoom: the window sweeps over the trace and breathes between full view and a fraction of it.
    const span = spanFull / (spec.fixed ?? 1 + (spec.zoom ?? 1) * (0.5 + 0.5 * Math.sin(i / 7)));
    const from = Math.min(spanFull - span, (i / spec.frames) * spanFull);
    const view2 = { from, to: from + span };
    const t0 = performance.now();
    const stats = newBuildStats();
    const rows = benchStores.map((store, r) => rowCache.get(m, { store, width: spec.kind === "bus" ? 32 : 1, selected: false, color: (r % 8) + 1, alt: r % 2 === 1, box: { index: r, y: RULER_HEIGHT + r * DEFAULT_ROW_HEIGHT, h: DEFAULT_ROW_HEIGHT } }, view2, spec.width, stats));
    const drawn = drawDigitalRows(ctx as never, { layer: "digital", width: spec.width, height, dpr: 1, palette, font, forcedColors: false, rows, grid: [] }, { labels: benchLabels });
    issue.push(performance.now() - t0);
    labelCount = Math.max(labelCount, drawn.labels);
    probes = Math.max(probes, stats.probes);
    columns = Math.max(columns, stats.columns);
    maxProbesPerColumn = Math.max(maxProbesPerColumn, stats.probes / Math.max(1, stats.columns));
    const now = await nextFrame();
    cadence.push(now - last);
    last = now;
  }
  const sorted = (values: number[]) => values.slice().sort((a, b) => a - b);
  const at = (values: number[], q: number) => sorted(values)[Math.min(values.length - 1, Math.floor(q * values.length))]!;
  return {
    issueMedian: at(issue, 0.5), issueP95: at(issue, 0.95), issueMax: Math.max(...issue), cadenceMedian: at(cadence, 0.5), cadenceP95: at(cadence, 0.95), cadenceMax: Math.max(...cadence),
    maxLabels: labelCount, maxProbes: probes, maxColumns: columns, maxProbesPerColumn, frames: issue.length,
  };
}

const api = {
  ready: () => (async () => { while (state.frames < 1 || !size) await nextFrame(); return true; })(),
  state: () => ({ ...state, palette: state.palette, size: size ? { ...size } : null, canvas: { width: waveCanvas.width, height: waveCanvas.height }, dpr: window.devicePixelRatio, overlayCanvas: { width: overlayCanvas.width, height: overlayCanvas.height } }),
  /** The same switch the app makes (`ide/theme.ts` applyTheme): the data-theme attribute of the document element. */
  setTheme: (name: string) => { const t0 = performance.now(); document.documentElement.dataset.theme = name; return t0; },
  /** Waits for a frame that was drawn after `since` with the given theme and returns when it finished drawing. */
  drawnAfter: async (since: number, name: string) => { while (!(state.drawnAt > since && state.lastTheme === name)) await nextFrame(); return state.drawnAt; },
  cssVar: (name: string) => getComputedStyle(stage).getPropertyValue(name).trim(),
  resolve: rgba,
  pixels,
  bench,
  backing: (css: number, dpr: number) => backingSizeFor(css, 1, dpr).width,
  gesture: () => governor.gesture(),
};
(window as unknown as { waveRender: typeof api }).waveRender = api;
export type WaveRenderApi = typeof api;
