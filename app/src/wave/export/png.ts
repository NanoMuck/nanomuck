/**
 * PNG export (docs/WAVEFORM_V2.md EXP-01): names, values, waves, ruler, cursors, markers and the flag, in the theme's
 * colours resolved at export time, at device ratio 2 and at most 8,192 px a side, with an optional caption line. The waves
 * are drawn by the viewer's own renderer into canvases of the export's size; names and values are laid out here (they are
 * DOM text on screen, and nothing is screenshotted). Signal names are drawn with `fillText` only.
 */
import type { DigitalModel } from "../model/types";
import { curveEnds, curveRange } from "../query/curve";
import { formatTime } from "../model/time";
import type { CanvasLike, DigitalRowDraw, FontSpec, Palette } from "../render/contract";
import { LabelCache, drawDigitalRows } from "../render/digital";
import { drawAnalog, drawCursorDots, traceColor, type CursorDot } from "../render/analog";
import { drawOverlay } from "../render/overlay";
import { buildRuler, drawRuler } from "../render/ruler";
import type { AnalogSliceState } from "../state/slices/analog";
import { rowValue, viewsGeometry, type RowView } from "../state/selectors";
import { GUTTER, buildPlotFrame, coordinate, layoutPlot, plotWidth, readAt, yOf, type PlotData } from "../ui/analog/plot";
import { formatSI } from "../view/units";
import { DEFAULT_ROW_HEIGHT, RULER_HEIGHT, contentHeight, layoutRows } from "../view/layout";
import { overlayInput, type Cursors, type Marker } from "../view/markers";
import { RowCache, newBuildStats } from "../view/rows";
import type { TimeRange } from "../view/viewport";

export const PNG_RATIO = 2;
export const PNG_MAX_SIDE = 8192;
export const CAPTION_HEIGHT = 22;

export interface PngSize { width: number; height: number; cut: boolean }

/** The size in device pixels of an export of `width` x `height` CSS px; what is beyond 8,192 px is cut off. */
export function pngSize(width: number, height: number): PngSize {
  const w = Math.max(1, Math.round(width * PNG_RATIO)), h = Math.max(1, Math.round(height * PNG_RATIO));
  return { width: Math.min(w, PNG_MAX_SIDE), height: Math.min(h, PNG_MAX_SIDE), cut: w > PNG_MAX_SIDE || h > PNG_MAX_SIDE };
}

export interface ExportCanvas {
  width: number;
  height: number;
  getContext(kind: "2d"): unknown;
  toBlob(callback: (blob: Blob | null) => void, type?: string): void;
}
export type CanvasFactory = (width: number, height: number) => ExportCanvas;

export const domCanvas: CanvasFactory = (width, height) => Object.assign(document.createElement("canvas"), { width, height });

type Ctx = CanvasLike & { drawImage(image: unknown, dx: number, dy: number): void };

export interface PngStyle {
  palette: Palette;
  font: FontSpec;
  forcedColors: boolean;
  /** The caption line (file, time range, timescale); null switches it off. */
  caption: string | null;
  createCanvas?: CanvasFactory;
}

export interface PngResult extends PngSize { blob: Blob }

function surface(factory: CanvasFactory, width: number, height: number): { canvas: ExportCanvas; ctx: Ctx } {
  const canvas = factory(width, height);
  const ctx = canvas.getContext("2d") as Ctx | null;
  if (!ctx) throw new Error("no 2d canvas");
  ctx.setTransform(PNG_RATIO, 0, 0, PNG_RATIO, 0, 0);
  return { canvas, ctx };
}

const finish = (canvas: ExportCanvas, size: PngSize): Promise<PngResult> => new Promise((resolve, reject) => {
  canvas.toBlob((blob) => (blob ? resolve({ ...size, blob }) : reject(new Error("the canvas gave no image"))), "image/png");
});

/** Text that does not fit ends with an ellipsis. */
function fitted(ctx: Ctx, text: string, width: number): string {
  if (ctx.measureText(text).width <= width) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) { const mid = (lo + hi + 1) >>> 1; if (ctx.measureText(`${text.slice(0, mid)}…`).width <= width) lo = mid; else hi = mid - 1; }
  return `${text.slice(0, lo)}…`;
}

function write(ctx: Ctx, text: string, x: number, y: number, width: number, color: string): void {
  if (width <= 0 || !text) return;
  ctx.fillStyle = color;
  ctx.fillText(fitted(ctx, text, width), x, y);
}

/** Name and value of a curve. Where both have no room the name is cut in its middle: its end tells the curves apart, and the value is what is read. */
function named(ctx: Ctx, name: string, value: string, width: number): string {
  let text = `${name}${value}`;
  for (let keep = name.length - 1; keep >= 4 && ctx.measureText(text).width > width; keep--) text = `${name.slice(0, Math.ceil(keep / 2))}…${name.slice(name.length - Math.floor(keep / 2))}${value}`;
  return text;
}

function page(style: PngStyle, width: number, height: number) {
  const factory = style.createCanvas ?? domCanvas;
  const top = style.caption === null ? 0 : CAPTION_HEIGHT;
  const size = pngSize(width, height + top);
  const sheet = surface(factory, size.width, size.height);
  const { ctx } = sheet;
  ctx.fillStyle = style.palette.bg;
  ctx.fillRect(0, 0, width, height + top);
  ctx.font = `${style.font.size}px ${style.font.mono}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  if (style.caption !== null) write(ctx, style.caption, 8, CAPTION_HEIGHT / 2, width - 16, style.palette.textMuted);
  return { factory, size, top, ...sheet };
}

export interface DigitalPngInput extends PngStyle {
  model: DigitalModel;
  views: readonly RowView[];
  /** The names as the signal list shows them, by row. */
  labels: readonly string[];
  view: TimeRange;
  cursors: Cursors;
  markers: readonly Marker[];
  flag?: Marker | null;
  nameWidth: number;
  valueWidth: number;
  waveWidth: number;
}

export function digitalPng(input: DigitalPngInput): Promise<PngResult> {
  const { model, views, nameWidth, valueWidth, palette, font, forcedColors } = input;
  const waveWidth = Math.max(100, Math.round(input.waveWidth));
  const left = nameWidth + valueWidth;
  // Only the rows that can appear are drawn: the image is cut at 8,192 px.
  const rowLimit = Math.ceil(PNG_MAX_SIDE / PNG_RATIO / DEFAULT_ROW_HEIGHT);
  const all = viewsGeometry({ width: waveWidth, height: 0 }, 0, views);
  const height = RULER_HEIGHT + Math.max(DEFAULT_ROW_HEIGHT, contentHeight(all));
  const sheet = page(input, left + waveWidth, height);
  const { ctx, factory, top } = sheet;
  const drawnHeight = Math.min(height, RULER_HEIGHT + rowLimit * DEFAULT_ROW_HEIGHT);
  const geometry = { ...all, height: drawnHeight };
  const waveSize = pngSize(waveWidth, drawnHeight);
  const wave = surface(factory, waveSize.width, waveSize.height), over = surface(factory, waveSize.width, waveSize.height);
  wave.ctx.fillStyle = palette.bg;
  wave.ctx.fillRect(0, 0, waveWidth, drawnHeight);
  const cache = new RowCache(rowLimit), labels = new LabelCache(), stats = newBuildStats();
  const rows: DigitalRowDraw[] = [];
  const active = input.cursors[input.cursors.active] ?? input.cursors.a ?? input.cursors.b;
  for (const box of layoutRows(geometry)) {
    const v = views[box.index];
    if (!v) continue;
    const middle = top + box.y + box.h / 2;
    const indent = 8 + v.depth * 12;
    write(ctx, input.labels[box.index] ?? v.label, indent, middle, nameWidth - indent - 6, v.kind === "signal" && !v.missing ? palette.text : palette.textMuted);
    if (v.kind !== "signal" || v.missing) continue;
    if (active !== null) { const value = rowValue(model, v, active); write(ctx, value.text, nameWidth + 6, middle, valueWidth - 12, value.unknown ? palette.x : palette.text); }
    const scale = v.curve && v.store ? curveRange(model.times, v.store, v.width, v.curve, input.view) : null;
    if (scale) {
      write(ctx, curveEnds(scale).max, nameWidth + 6, top + box.y + 9, valueWidth - 12, palette.textMuted);
      if (scale.min < scale.max) write(ctx, curveEnds(scale).min, nameWidth + 6, top + box.y + box.h - 9, valueWidth - 12, palette.textMuted);
    }
    rows.push(cache.get(model, {
      store: v.store, width: v.width, selected: false, color: v.color, alt: box.index % 2 === 1, box,
      ...(v.radix !== undefined ? { radix: v.radix } : {}), names: v.names, ...(v.curve ? { curve: v.curve } : {}),
    }, input.view, waveWidth, stats));
  }
  const mono = `${font.size}px ${font.mono}`;
  const ruler = buildRuler({ range: input.view, widthPx: waveWidth, timescale: model.timescale, measure: (text) => labels.measure(wave.ctx, mono, text) });
  const base = { width: waveWidth, height: drawnHeight, dpr: PNG_RATIO, palette, font, forcedColors };
  drawDigitalRows(wave.ctx, { ...base, layer: "digital", rows, grid: ruler.grid }, { labels, newLabels: true });
  drawRuler(wave.ctx, { ...base, height: RULER_HEIGHT, layer: "ruler", ticks: ruler.ticks, unit: ruler.unit });
  drawOverlay(over.ctx, overlayInput({ base, view: input.view, timescale: model.timescale, cursors: input.cursors, markers: input.markers, flag: input.flag ?? null }));
  // Composed in device pixels.
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(wave.canvas, left * PNG_RATIO, top * PNG_RATIO);
  ctx.drawImage(over.canvas, left * PNG_RATIO, top * PNG_RATIO);
  ctx.fillStyle = palette.laneSep;
  for (const x of [nameWidth, left]) ctx.fillRect(x * PNG_RATIO - 1, top * PNG_RATIO, 2, drawnHeight * PNG_RATIO);
  return finish(sheet.canvas, sheet.size);
}

export interface AnalogPngInput extends PngStyle {
  data: PlotData;
  state: AnalogSliceState;
  /** The size of the plot on screen. */
  plotWidth: number;
  plotHeight: number;
  /** The legend column on screen; it grows to the longest name and value, up to half of the picture. */
  legendWidth: number;
}

export function analogPng(input: AnalogPngInput): Promise<PngResult> {
  const { data, state, palette, font, forcedColors } = input;
  const width = Math.max(200, Math.round(input.plotWidth)), height = Math.max(120, Math.round(input.plotHeight));
  const view = state.zoom.present.x, xScale = state.edits.present.xScale;
  const factory = input.createCanvas ?? domCanvas;
  const waveSize = pngSize(width, height);
  const wave = surface(factory, waveSize.width, waveSize.height), over = surface(factory, waveSize.width, waveSize.height);
  wave.ctx.fillStyle = palette.bg;
  wave.ctx.fillRect(0, 0, width, height);
  const mono = `${font.size}px ${font.mono}`;
  const layout = layoutPlot(data, state, height - RULER_HEIGHT);
  const active = state.cursors[state.cursors.active] ?? state.cursors.a ?? state.cursors.b;
  const valueOf = (name: string, box: (typeof layout.boxes)[number]): string => {
    const reading = active === null ? null : readAt(data, name, box.scale, xScale, active);
    return reading && reading.display === reading.display ? `  ${formatSI(reading.display, box.unit, 6)}` : "";
  };
  wave.ctx.font = mono;
  const longest = Math.max(0, ...layout.boxes.flatMap((box) => box.traces.map((trace) => wave.ctx.measureText(`${trace.name}${valueOf(trace.name, box)}`).width)));
  const legendWidth = Math.min(width, Math.max(input.legendWidth, Math.ceil(longest) + 36));
  const sheet = page(input, legendWidth + width, height);
  const { ctx, top } = sheet;
  const frame = buildPlotFrame(data, layout, {
    x: view, xScale, zoomY: state.zoom.present.y, width, top: RULER_HEIGHT, bottom: height, selected: null, focus: null,
    measure: (text) => { wave.ctx.font = mono; return wave.ctx.measureText(text).width; },
  });
  const base = { width, height, dpr: PNG_RATIO, palette, font, forcedColors };
  drawAnalog(wave.ctx, { ...base, layer: "analog", lanes: frame.lanes, grid: frame.grid, gutter: GUTTER });
  drawRuler(wave.ctx, { ...base, height: RULER_HEIGHT, layer: "ruler", ticks: frame.ruler, unit: frame.rulerUnit });
  const u0 = coordinate(xScale, view.from), u1 = coordinate(xScale, view.to);
  const px = (x: number): number => GUTTER + ((coordinate(xScale, x) - u0) / (u1 - u0)) * plotWidth(width);
  const cursors = (["a", "b"] as const).flatMap((which) => {
    const at = state.cursors[which];
    if (at === null || px(at) < GUTTER - 0.5 || px(at) > width + 0.5) return [];
    return [{ x: px(at), label: `${which.toUpperCase()} ${formatSI(at, state.xUnit, 6)}`, active: state.cursors.active === which, second: which === "b", at }];
  });
  drawOverlay(over.ctx, { ...base, layer: "overlay", cursors, markers: [] });
  const dots: CursorDot[] = [];
  for (const lane of frame.drawn) {
    let y = top + Math.max(RULER_HEIGHT, lane.y) + 10;
    for (const trace of lane.box.traces) {
      if (y < top + height) {
        ctx.fillStyle = traceColor(palette, trace.color, forcedColors);
        ctx.fillRect(8, y - 2, 14, 4);
        write(ctx, named(ctx, trace.name, valueOf(trace.name, lane.box), legendWidth - 36), 28, y, legendWidth - 36, palette.text);
        y += font.size + 8;
      }
      if (lane.box.lane.logic) continue;
      for (const cursor of cursors) {
        const read = readAt(data, trace.name, lane.box.scale, xScale, cursor.at);
        const dy = yOf({ y: lane.y, height: lane.box.height, range: lane.range }, read.display);
        if (dy === dy && dy >= Math.max(lane.y, RULER_HEIGHT) && dy <= lane.y + lane.box.height) dots.push({ x: cursor.x, y: dy, hollow: !read.exact, color: trace.color });
      }
    }
  }
  drawCursorDots(over.ctx, dots, palette, forcedColors);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(wave.canvas, legendWidth * PNG_RATIO, top * PNG_RATIO);
  ctx.drawImage(over.canvas, legendWidth * PNG_RATIO, top * PNG_RATIO);
  return finish(sheet.canvas, sheet.size);
}

/** The caption of a digital export. */
export const digitalRange = (view: TimeRange, model: Pick<DigitalModel, "timescale" | "endTime">): { from: string; to: string } => ({
  from: formatTime(Math.max(0, view.from), model.timescale), to: formatTime(Math.min(model.endTime, view.to), model.timescale),
});
