/**
 * Drawing of the digital rows (PRF-02, PRF-03, FMT-02, FMT-03, FMT-04; docs/WAVEFORM_V2.md 3.1, 4.3, 5.6).
 *
 * `drawDigitalRows(ctx, input)` is pure in `(ctx, DrawInput)`: it reads only the plain data `view/rows.ts` prepared and the
 * palette in the input, never the model or the page, so component tests pass a recording context and assert semantic output
 * and only Playwright looks at pixels. Colours come from `input.palette` (the `--wave-*` variables read at draw time).
 *
 * What a row looks like (the non-colour channel always carries the meaning, which is what `forced-colors` relies on):
 *  - scalar: 0 and 1 are lines at the bottom and top of the wave band joined by vertical edges at their sub-pixel positions;
 *    x is a hatched band with a border, z a dashed mid-level line; the VHDL states keep their own patterns (u: backward hatch
 *    with dashed borders, w: sparse hatch with dotted borders, l and h: dashed levels, `-`: dotted mid line); a pixel column
 *    with two or more changes is a density block; a glitch is a tick through the band; an edge that involves x or z gets a
 *    small triangle above the band;
 *  - bus: hexagons with a 3 px bevel, a label inside when the segment is 24 px or wider (cut with an ellipsis), x hatched, z
 *    dashed, a column with several values the "many values" hatch;
 *  - real: a stepped line scaled to the visible minimum and maximum (a NaN y lifts the pen); event: a pulse per event;
 *  - `$dumpoff` spans are erased and dotted ("not dumped", not x).
 * Paths are batched by style: a row issues a handful of strokes and fills however many segments it has, plus one `fillRect`
 * per run of adjacent density columns, so a row never costs more than about two paint commands per pixel column (PRF-03).
 */
import { TRACE_KEYS, WAVE_BUDGETS, type BusRowDraw, type CanvasLike, type DensityBlock, type DigitalDrawInput, type DigitalRowDraw, type EventRowDraw, type Palette, type RealRowDraw, type ScalarRowDraw, type UnknownSpan } from "./contract";
import { BEVEL_PX, MIN_LABEL_PX, crisp, lineWidthFor, shapeBand } from "../view/layout";
import { onHighlight } from "./palette";

const ELLIPSIS = "…";
const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;

// ---------------------------------------------------------------------------------------------------------------------
// Labels: width cache, fitting and the bitmap cache of repeated values (FMT-03)

export interface LabelSurface {
  image: CanvasImageSource;
  ctx: CanvasLike;
}

/** Makes an offscreen surface of the given size in device px; null when the page cannot (the label is drawn with `fillText`). */
export type LabelSurfaceFactory = (widthPx: number, heightPx: number) => LabelSurface | null;

/** An `OffscreenCanvas`, or a detached `<canvas>`, as a label surface; undefined where neither exists (jsdom, node). */
export function browserLabelSurfaces(): LabelSurfaceFactory | undefined {
  if (typeof OffscreenCanvas !== "undefined") {
    return (w, h) => {
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext("2d");
      return ctx ? { image: canvas, ctx: ctx as unknown as CanvasLike } : null;
    };
  }
  if (typeof document !== "undefined") {
    return (w, h) => {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      return ctx ? { image: canvas, ctx: ctx as unknown as CanvasLike } : null;
    };
  }
  return undefined;
}

export interface LabelStats {
  /** Labels blitted from a cached bitmap. */
  hits: number;
  /** Bitmaps made (the second sighting of a value). */
  created: number;
  /** Labels drawn with `fillText`. */
  plain: number;
  /** Labels not drawn because a gesture was running (FMT-03). */
  suppressed: number;
}

interface Bitmap {
  surface: LabelSurface;
  /** Size in CSS px. */
  w: number;
  h: number;
}

export interface LabelCacheOptions {
  create?: LabelSurfaceFactory | null;
  maxBitmaps?: number;
  maxWidths?: number;
  maxSeen?: number;
  /** A value gets a bitmap on this sighting (the first draws with `fillText`: a value that never repeats costs nothing extra). */
  bitmapAt?: number;
  /**
   * At most this many bitmaps are made in one frame (default 64): a pan over distinct values sees every label a second time on
   * the next frame, and making 1,500 bitmaps at once is a 40 ms frame. The rest are drawn with `fillText` and wait their turn.
   */
  maxCreatesPerFrame?: number;
}

/**
 * Text widths per (font, string) and a bitmap per (font, colour, ratio, string) for values that repeat: the same `0x1` or
 * `0xFF` on hundreds of segments is rendered once and blitted. Least recently used entries go first.
 */
export class LabelCache {
  readonly stats: LabelStats = { hits: 0, created: 0, plain: 0, suppressed: 0 };
  private readonly widths = new Map<string, number>();
  private readonly advances = new Map<string, number | null>();
  private readonly bitmaps = new Map<string, Bitmap>();
  private readonly seen = new Map<string, number>();
  private readonly create: LabelSurfaceFactory | null;
  private readonly maxBitmaps: number;
  private readonly maxWidths: number;
  private readonly maxSeen: number;
  private readonly bitmapAt: number;
  private readonly maxCreates: number;
  private createdThisFrame = 0;

  constructor(options: LabelCacheOptions = {}) {
    this.maxCreates = options.maxCreatesPerFrame ?? 64;
    this.create = options.create === undefined ? browserLabelSurfaces() ?? null : options.create;
    this.maxBitmaps = options.maxBitmaps ?? 512;
    this.maxWidths = options.maxWidths ?? 8192;
    this.maxSeen = options.maxSeen ?? 4096;
    this.bitmapAt = options.bitmapAt ?? 2;
  }

  get bitmapCount(): number { return this.bitmaps.size; }
  get widthCount(): number { return this.widths.size; }
  get monospaceFonts(): number { return [...this.advances.values()].filter((a) => a !== null).length; }

  /** `drawDigitalRows` calls this first: the per-frame allowance of bitmaps starts again. */
  beginFrame(): void {
    this.createdThisFrame = 0;
  }

  resetStats(): void {
    this.stats.hits = 0;
    this.stats.created = 0;
    this.stats.plain = 0;
    this.stats.suppressed = 0;
  }

  clear(): void {
    this.widths.clear();
    this.advances.clear();
    this.bitmaps.clear();
    this.seen.clear();
    this.resetStats();
  }

  /**
   * The advance of every glyph of a monospaced font, or null for a proportional one. Found with three measurements per font:
   * after that the width of printable ASCII text (hex values, which is nearly every label) is its length times the advance,
   * and a frame that meets thousands of new values makes no `measureText` call for them.
   */
  private advance(ctx: CanvasLike, font: string): number | null {
    let advance = this.advances.get(font);
    if (advance === undefined) {
      ctx.font = font;
      const zeros = ctx.measureText("0000000000").width;
      const thin = ctx.measureText("iiiiiiiiii").width;
      const wide = ctx.measureText("WWWWWWWWWW").width;
      advance = Math.abs(zeros - thin) < 0.05 && Math.abs(zeros - wide) < 0.05 && zeros > 0 ? zeros / 10 : null;
      this.advances.set(font, advance);
    }
    return advance;
  }

  /** The width of `text` in `font`: measured once per (font, string), or computed from the advance of a monospaced font. */
  measure(ctx: CanvasLike, font: string, text: string): number {
    const advance = PRINTABLE_ASCII.test(text) ? this.advance(ctx, font) : null;
    if (advance !== null) return text.length * advance;
    const key = `${font}\n${text}`;
    let width = this.widths.get(key);
    if (width === undefined) {
      if (ctx.font !== font) ctx.font = font;
      width = ctx.measureText(text).width;
      if (this.widths.size >= this.maxWidths) this.widths.clear();
      this.widths.set(key, width);
    }
    return width;
  }

  /**
   * Draws `text` centred on (`cx`, `cy`). Returns false when nothing was drawn: `allowNew` is false (a gesture is running
   * and the last frame was slow) and the label has no bitmap yet.
   */
  draw(ctx: CanvasLike, text: string, cx: number, cy: number, style: { font: string; color: string; dpr: number; size: number }, allowNew: boolean): boolean {
    const key = `${style.font}\n${style.color}\n${style.dpr}\n${text}`;
    const cached = this.bitmaps.get(key);
    if (cached && ctx.drawImage) {
      this.bitmaps.delete(key);
      this.bitmaps.set(key, cached);
      ctx.drawImage(cached.surface.image, Math.round((cx - cached.w / 2) * style.dpr) / style.dpr, Math.round((cy - cached.h / 2) * style.dpr) / style.dpr, cached.w, cached.h);
      this.stats.hits++;
      return true;
    }
    if (!allowNew) { this.stats.suppressed++; return false; }
    const sightings = (this.seen.get(key) ?? 0) + 1;
    if (this.seen.size >= this.maxSeen) this.seen.clear();
    this.seen.set(key, sightings);
    if (sightings >= this.bitmapAt && this.create && ctx.drawImage && this.createdThisFrame < this.maxCreates) {
      const made = this.render(text, style);
      if (made) {
        this.createdThisFrame++;
        if (this.bitmaps.size >= this.maxBitmaps) this.bitmaps.delete(this.bitmaps.keys().next().value as string);
        this.bitmaps.set(key, made);
        ctx.drawImage(made.surface.image, Math.round((cx - made.w / 2) * style.dpr) / style.dpr, Math.round((cy - made.h / 2) * style.dpr) / style.dpr, made.w, made.h);
        this.stats.created++;
        return true;
      }
    }
    ctx.fillText(text, cx, cy);
    this.stats.plain++;
    return true;
  }

  private render(text: string, style: { font: string; color: string; dpr: number; size: number }): Bitmap | null {
    const w = Math.ceil(this.widths.get(`${style.font}\n${text}`) ?? text.length * style.size) + 2;
    const h = Math.ceil(style.size * 1.5);
    const surface = this.create?.(Math.max(1, Math.round(w * style.dpr)), Math.max(1, Math.round(h * style.dpr)));
    if (!surface) return null;
    const bctx = surface.ctx;
    bctx.setTransform(style.dpr, 0, 0, style.dpr, 0, 0);
    bctx.font = style.font;
    bctx.fillStyle = style.color;
    bctx.textAlign = "center";
    bctx.textBaseline = "middle";
    bctx.fillText(text, w / 2, h / 2);
    return { surface, w, h };
  }
}

/**
 * `text` cut to fit `maxWidth` with an ellipsis: the longest prefix of at least two glyphs plus the ellipsis that fits;
 * the text itself when it fits; an empty string when not even two glyphs and the ellipsis do (FMT-03).
 */
export function fitLabel(text: string, maxWidth: number, measure: (text: string) => number): string {
  if (!(maxWidth > 0) || text === "") return "";
  if (measure(text) <= maxWidth) return text;
  const ellipsis = measure(ELLIPSIS);
  let lo = 0;
  let hi = text.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (measure(text.slice(0, mid)) + ellipsis <= maxWidth) lo = mid; else hi = mid - 1;
  }
  return lo >= 2 ? text.slice(0, lo) + ELLIPSIS : "";
}

// ---------------------------------------------------------------------------------------------------------------------
// Shapes

/** Which side of a hatch line the strokes lean: "/" lines have x + y constant, "\" lines x - y constant. */
export type HatchDirection = "/" | "\\";

/**
 * Adds the hatch lines of the rectangle to the current path, cut to the rectangle exactly (no clip needed, so one stroke can
 * serve many bands), on a grid of absolute coordinates so the pattern does not shift between bands. Returns the line count.
 */
export function hatchLines(ctx: CanvasLike, x0: number, x1: number, top: number, bottom: number, spacing: number, direction: HatchDirection): number {
  let lines = 0;
  if (!(x1 > x0) || !(bottom > top) || !(spacing > 0)) return 0;
  if (direction === "/") {
    for (let c = Math.ceil((x0 + top) / spacing) * spacing; c <= x1 + bottom; c += spacing) {
      const yMax = Math.min(bottom, c - x0);
      const yMin = Math.max(top, c - x1);
      if (yMin >= yMax) continue;
      ctx.moveTo(c - yMax, yMax);
      ctx.lineTo(c - yMin, yMin);
      lines++;
    }
  } else {
    for (let c = Math.floor((x0 - bottom) / spacing) * spacing; c <= x1 - top; c += spacing) {
      const yMin = Math.max(top, x0 - c);
      const yMax = Math.min(bottom, x1 - c);
      if (yMin >= yMax) continue;
      ctx.moveTo(c + yMin, yMin);
      ctx.lineTo(c + yMax, yMax);
      lines++;
    }
  }
  return lines;
}

function mergeRuns(blocks: DensityBlock[]): { x0: number; x1: number }[] {
  const runs: { x0: number; x1: number }[] = [];
  for (const block of blocks) {
    const last = runs[runs.length - 1];
    if (last && block.x0 <= last.x1 + 1e-9) last.x1 = Math.max(last.x1, block.x1);
    else runs.push({ x0: block.x0, x1: block.x1 });
  }
  return runs;
}

/** The six-sided shape of a bus segment: the two ends come to a point at mid height, `bevel` px in. */
function hexagon(ctx: CanvasLike, x0: number, x1: number, top: number, bottom: number, mid: number): void {
  const bevel = Math.min(BEVEL_PX, (x1 - x0) / 2);
  ctx.moveTo(x0, mid);
  ctx.lineTo(x0 + bevel, top);
  ctx.lineTo(x1 - bevel, top);
  ctx.lineTo(x1, mid);
  ctx.lineTo(x1 - bevel, bottom);
  ctx.lineTo(x0 + bevel, bottom);
  ctx.closePath();
}

/** States drawn as a band: x, u, w (unknown, uninitialised, weak unknown). */
const isBand = (state: number): boolean => state === 2 || state === 4 || state === 5;
/** Edges to or from these get a tick above the band: x, z, u, w, don't care. */
const isUnknownLike = (state: number): boolean => state === 2 || state === 3 || state === 4 || state === 5 || state === 8;

export interface DigitalDrawOptions {
  /** The label cache of this canvas; without one labels are drawn with `fillText` and nothing is remembered. */
  labels?: LabelCache;
  /** Labels per frame (default `WAVE_BUDGETS.maxLabelsPerFrame`, 1,500): the rest draw without text. */
  labelBudget?: number;
  /** False while a gesture runs and the last frame was slow: only labels that already have a bitmap are drawn (FMT-03). */
  newLabels?: boolean;
}

export interface DigitalDrawStats {
  rowsDrawn: number;
  /** Text labels drawn this frame, `fillText` and bitmap blits alike (the `labels` of `data-wave-stats`, B9b). */
  labels: number;
  /** Segments that wanted a label and got none (budget, gesture, or too narrow once cut). */
  labelsSkipped: number;
  densityRuns: number;
}

interface Pen {
  ctx: CanvasLike;
  palette: Palette;
  dpr: number;
  hair: number;
  forced: boolean;
  width: number;
  size: number;
  mono: string;
  options: DigitalDrawOptions;
  budget: number;
  stats: DigitalDrawStats;
}

const traceColor = (palette: Palette, index: number): string => palette[TRACE_KEYS[(Math.max(1, Math.round(index)) - 1) % TRACE_KEYS.length]!];

function rowBackground(row: DigitalRowDraw, palette: Palette): string {
  return row.selected ? palette.select : row.alt ? palette.rowAlt : palette.bg;
}

function drawLabel(pen: Pen, text: string, cx: number, cy: number): void {
  if (text === "") return;
  if (pen.stats.labels >= pen.budget) { pen.stats.labelsSkipped++; return; }
  const style = { font: `${pen.size}px ${pen.mono}`, color: pen.palette.text, dpr: pen.dpr, size: pen.size };
  const { ctx } = pen;
  ctx.fillStyle = style.color;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const drawn = pen.options.labels
    ? pen.options.labels.draw(ctx, text, cx, cy, style, pen.options.newLabels !== false)
    : (ctx.fillText(text, cx, cy), true);
  if (drawn) pen.stats.labels++; else pen.stats.labelsSkipped++;
}

function measureFor(pen: Pen): (text: string) => number {
  const font = `${pen.size}px ${pen.mono}`;
  return pen.options.labels ? (text) => pen.options.labels!.measure(pen.ctx, font, text) : (text) => { pen.ctx.font = font; return pen.ctx.measureText(text).width; };
}

// ---------------------------------------------------------------------------------------------------------------------
// Scalar rows

function drawScalar(pen: Pen, row: ScalarRowDraw): void {
  const { ctx, palette, dpr } = pen;
  const lw = row.selected ? lineWidthFor(dpr, 1.5) : pen.hair;
  const band = shapeBand({ index: 0, y: row.y, h: row.h }, "scalar");
  const top = crisp(band.top, dpr, lw);
  const bottom = crisp(band.bottom, dpr, lw);
  const mid = crisp(band.mid, dpr, lw);
  const color = traceColor(palette, row.color);
  const levelY = (state: number): number => (state === 1 || state === 7 ? top : bottom);

  // Solid levels 0 and 1, with the vertical edges between them in one continuous path.
  ctx.strokeStyle = color;
  ctx.lineWidth = lw;
  ctx.setLineDash([]);
  ctx.beginPath();
  let penX = Number.NaN;
  for (const s of row.segments) {
    if (s.state !== 0 && s.state !== 1) { penX = Number.NaN; continue; }
    const y = levelY(s.state);
    if (penX === s.x0) ctx.lineTo(s.x0, y); else ctx.moveTo(s.x0, y);
    ctx.lineTo(s.x1, y);
    penX = s.x1;
  }
  // Edges that the continuous path does not draw: between a level and a weak level, a band or z.
  for (const e of row.edges) {
    if ((e.from === 0 || e.from === 1) && (e.to === 0 || e.to === 1)) continue;
    const full = isBand(e.from) || isBand(e.to);
    const ya = full ? top : e.from === 3 || e.from === 8 ? mid : levelY(e.from);
    const yb = full ? bottom : e.to === 3 || e.to === 8 ? mid : levelY(e.to);
    ctx.moveTo(e.x, ya);
    ctx.lineTo(e.x, yb);
  }
  ctx.stroke();

  // Weak levels l and h: dashed lines.
  let weak = false;
  ctx.beginPath();
  for (const s of row.segments) {
    if (s.state !== 6 && s.state !== 7) continue;
    ctx.moveTo(s.x0, levelY(s.state));
    ctx.lineTo(s.x1, levelY(s.state));
    weak = true;
  }
  if (weak) { ctx.setLineDash([4, 3]); ctx.stroke(); ctx.setLineDash([]); }

  // z: a dashed mid-level line in the z colour; don't care: a dotted one in the muted text colour.
  for (const [state, style, dash] of [[3, palette.z, [5, 3]], [8, palette.textMuted, [1, 3]]] as const) {
    let any = false;
    ctx.beginPath();
    for (const s of row.segments) {
      if (s.state !== state) continue;
      ctx.moveTo(s.x0, mid);
      ctx.lineTo(s.x1, mid);
      any = true;
    }
    if (!any) continue;
    ctx.strokeStyle = style;
    ctx.lineWidth = state === 3 ? Math.max(lw, lineWidthFor(dpr, 1.5)) : lw;
    ctx.setLineDash([...dash]);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // x, u, w: a tinted band, a hatch of its own direction and spacing, and borders of its own style.
  const bands = row.segments.filter((s) => isBand(s.state));
  if (bands.length > 0) drawBands(pen, bands, top, bottom, lw);

  // Density blocks: runs of adjacent columns with two or more changes.
  const runs = mergeRuns(row.density);
  if (runs.length > 0) {
    ctx.fillStyle = palette.density;
    ctx.globalAlpha = pen.forced ? 1 : 0.5;
    for (const run of runs) ctx.fillRect(run.x0, top, run.x1 - run.x0, bottom - top);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = palette.density;
    ctx.lineWidth = lw;
    ctx.beginPath();
    for (const run of runs) { ctx.moveTo(run.x0, top); ctx.lineTo(run.x1, top); ctx.moveTo(run.x0, bottom); ctx.lineTo(run.x1, bottom); }
    ctx.stroke();
    pen.stats.densityRuns += runs.length;
  }

  drawGaps(pen, row, mid);

  // Edge ticks of x and z, then glitch ticks.
  let ticks = false;
  ctx.beginPath();
  for (const e of row.edges) {
    if (isUnknownLike(e.from) === isUnknownLike(e.to)) continue;
    ctx.moveTo(e.x - 3, top - 5);
    ctx.lineTo(e.x + 3, top - 5);
    ctx.lineTo(e.x, top - 1);
    ctx.closePath();
    ticks = true;
  }
  if (ticks) { ctx.fillStyle = palette.x; ctx.fill(); }
  drawGlitches(pen, row.glitches, top, bottom);
}

function drawBands(pen: Pen, bands: { x0: number; x1: number; state: number }[], top: number, bottom: number, lw: number): void {
  const { ctx, palette } = pen;
  const height = bottom - top;
  if (!pen.forced) {
    ctx.fillStyle = palette.x;
    ctx.globalAlpha = 0.2;
    ctx.beginPath();
    for (const b of bands) ctx.rect(b.x0, top, Math.max(b.x1 - b.x0, lw), height);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  ctx.strokeStyle = palette.x;
  ctx.lineWidth = lw;
  // Hatch: x leans "/" at 4 px, u leans "\" at 4 px, w leans "/" at 8 px; bands under 3 px are the tinted block alone.
  for (const [state, direction, spacing] of [[2, "/", 4], [4, "\\", 4], [5, "/", 8]] as const) {
    let any = false;
    ctx.beginPath();
    for (const b of bands) {
      if (b.state !== state || b.x1 - b.x0 < 3) continue;
      hatchLines(ctx, b.x0, b.x1, top, bottom, spacing, direction);
      any = true;
    }
    if (any) ctx.stroke();
  }
  // Borders: x solid, u dashed, w dotted.
  for (const [state, dash] of [[2, []], [4, [5, 3]], [5, [1, 3]]] as const) {
    let any = false;
    ctx.beginPath();
    for (const b of bands) {
      if (b.state !== state) continue;
      ctx.moveTo(b.x0, top);
      ctx.lineTo(b.x1, top);
      ctx.moveTo(b.x0, bottom);
      ctx.lineTo(b.x1, bottom);
      any = true;
    }
    if (!any) continue;
    ctx.setLineDash([...dash]);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  // The ends of a band are edges too.
  ctx.beginPath();
  for (const b of bands) {
    ctx.moveTo(b.x0, top);
    ctx.lineTo(b.x0, bottom);
    ctx.moveTo(b.x1, top);
    ctx.lineTo(b.x1, bottom);
  }
  ctx.stroke();
}

/** `$dumpoff`: the held level is erased and a dotted line says "not dumped" (this is not x). */
function drawGaps(pen: Pen, row: DigitalRowDraw, mid: number): void {
  if (row.gaps.length === 0) return;
  const { ctx, palette } = pen;
  ctx.fillStyle = rowBackground(row, palette);
  for (const gap of row.gaps) ctx.fillRect(gap.x0, row.y + 1, Math.max(0, gap.x1 - gap.x0), row.h - 2);
  ctx.strokeStyle = palette.textMuted;
  ctx.lineWidth = pen.hair;
  ctx.setLineDash([1, 3]);
  ctx.beginPath();
  for (const gap of row.gaps) { ctx.moveTo(gap.x0, mid); ctx.lineTo(gap.x1, mid); }
  ctx.stroke();
  ctx.setLineDash([]);
}

/** A glitch stop (several changes at one time) is a tick through the band, a few px taller than it. */
function drawGlitches(pen: Pen, glitches: number[], top: number, bottom: number): void {
  if (glitches.length === 0) return;
  const { ctx, palette, dpr } = pen;
  ctx.strokeStyle = palette.text;
  ctx.lineWidth = pen.hair;
  ctx.beginPath();
  for (const x of glitches) {
    const gx = crisp(x, dpr, pen.hair);
    ctx.moveTo(gx, top - 3);
    ctx.lineTo(gx, bottom + 3);
  }
  ctx.stroke();
}

// ---------------------------------------------------------------------------------------------------------------------
// Bus rows

function drawBus(pen: Pen, row: BusRowDraw): void {
  const { ctx, palette, dpr } = pen;
  const lw = row.selected ? lineWidthFor(dpr, 1.5) : pen.hair;
  const band = shapeBand({ index: 0, y: row.y, h: row.h }, "bus");
  const top = crisp(band.top, dpr, lw);
  const bottom = crisp(band.bottom, dpr, lw);
  const mid = crisp(band.mid, dpr, lw);
  const color = traceColor(palette, row.color);

  const shape = (known: (s: BusRowDraw["segments"][number]) => boolean): boolean => {
    let any = false;
    ctx.beginPath();
    for (const s of row.segments) {
      if (!known(s)) continue;
      if (s.x1 - s.x0 < 2) ctx.rect(s.x0, top, Math.max(s.x1 - s.x0, lw), bottom - top);
      else hexagon(ctx, s.x0, s.x1, top, bottom, mid);
      any = true;
    }
    return any;
  };

  // Known values: a light fill and an outline in the row's colour.
  if (shape((s) => !s.unknown)) {
    if (!pen.forced) { ctx.globalAlpha = 0.14; ctx.fillStyle = color; ctx.fill(); ctx.globalAlpha = 1; }
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.setLineDash([]);
    ctx.stroke();
  }
  // Unknown (x): the x colour, hatched; all-z: a dashed outline in the z colour.
  const hatched = row.segments.filter((s) => s.unknown && !s.z);
  if (shape((s) => s.unknown && !s.z)) {
    if (!pen.forced) { ctx.globalAlpha = 0.2; ctx.fillStyle = palette.x; ctx.fill(); ctx.globalAlpha = 1; }
    ctx.strokeStyle = palette.x;
    ctx.lineWidth = lw;
    ctx.stroke();
    ctx.beginPath();
    for (const s of hatched) if (s.x1 - s.x0 >= 3) hatchLines(ctx, s.x0 + 1, s.x1 - 1, top, bottom, 4, "/");
    ctx.stroke();
  }
  if (shape((s) => s.z)) {
    ctx.strokeStyle = palette.z;
    ctx.lineWidth = Math.max(lw, lineWidthFor(dpr, 1.5));
    ctx.setLineDash([5, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // "Many values": runs of columns with several values, a denser hatch in the density colour.
  const runs = mergeRuns(row.many);
  if (runs.length > 0) {
    if (!pen.forced) {
      ctx.fillStyle = palette.density;
      ctx.globalAlpha = 0.3;
      for (const run of runs) ctx.fillRect(run.x0, top, run.x1 - run.x0, bottom - top);
      ctx.globalAlpha = 1;
    }
    ctx.strokeStyle = palette.density;
    ctx.lineWidth = lw;
    ctx.beginPath();
    for (const run of runs) {
      hatchLines(ctx, run.x0, run.x1, top, bottom, 3, "/");
      ctx.moveTo(run.x0, top); ctx.lineTo(run.x1, top);
      ctx.moveTo(run.x0, bottom); ctx.lineTo(run.x1, bottom);
    }
    ctx.stroke();
    pen.stats.densityRuns += runs.length;
  }

  drawGaps(pen, row, mid);
  drawGlitches(pen, row.glitches, top, bottom);

  // Labels: 24 px or wider, cut with an ellipsis, in segment order, at most the frame's budget.
  ctx.font = `${pen.size}px ${pen.mono}`;
  const measure = measureFor(pen);
  for (const s of row.segments) {
    if (s.label === "" || s.x1 - s.x0 < MIN_LABEL_PX) continue;
    if (pen.stats.labels >= pen.budget) { pen.stats.labelsSkipped++; continue; }
    // The text sits at mid height, where the hexagon is widest: 2 px of air each side and the slant of the bevel.
    const text = fitLabel(s.label, s.x1 - s.x0 - 6, measure);
    if (text === "") { pen.stats.labelsSkipped++; continue; }
    drawLabel(pen, text, (s.x0 + s.x1) / 2, mid);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Real and event rows

/** The unknown spans of a curve look as they do in a bus row: x hatched in its colour, z a dashed outline. */
function drawUnknown(pen: Pen, spans: UnknownSpan[], top: number, bottom: number, lw: number): void {
  const { ctx, palette } = pen;
  const x = spans.filter((span) => !span.z);
  if (x.length > 0) drawBands(pen, x.map((span) => ({ x0: span.x0, x1: span.x1, state: 2 })), top, bottom, lw);
  if (x.length === spans.length) return;
  ctx.strokeStyle = palette.z;
  ctx.lineWidth = Math.max(lw, lineWidthFor(pen.dpr, 1.5));
  ctx.setLineDash([5, 3]);
  ctx.beginPath();
  for (const span of spans) if (span.z) ctx.rect(span.x0, top, span.x1 - span.x0, bottom - top);
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawReal(pen: Pen, row: RealRowDraw): void {
  const { ctx, palette, dpr } = pen;
  const lw = row.selected ? lineWidthFor(dpr, 1.5) : pen.hair;
  const band = shapeBand({ index: 0, y: row.y, h: row.h }, "real");
  if (row.unknown && row.unknown.length > 0) drawUnknown(pen, row.unknown, crisp(band.top, dpr, lw), crisp(band.bottom, dpr, lw), lw);
  ctx.strokeStyle = traceColor(palette, row.color);
  ctx.lineWidth = lw;
  ctx.setLineDash([]);
  ctx.beginPath();
  let down = false;
  const pts = row.points;
  for (let i = 0; i + 1 < pts.length; i += 2) {
    const x = pts[i]!;
    const y = pts[i + 1]!;
    if (!Number.isFinite(y) || !Number.isFinite(x)) { down = false; continue; }
    if (down) ctx.lineTo(x, y); else { ctx.moveTo(x, y); down = true; }
  }
  ctx.stroke();
  drawGaps(pen, row, crisp(row.y + row.h / 2, dpr, lw));
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = palette.text;
  for (const label of row.labels) {
    if (pen.stats.labels >= pen.budget) { pen.stats.labelsSkipped++; continue; }
    if (pen.options.newLabels === false) { pen.stats.labelsSkipped++; continue; }
    ctx.font = `${pen.size}px ${pen.mono}`;
    ctx.fillText(label.text, label.x, band.top + pen.size * 0.6);
    pen.stats.labels++;
  }
}

function drawEvent(pen: Pen, row: EventRowDraw): void {
  const { ctx, palette, dpr } = pen;
  const lw = row.selected ? lineWidthFor(dpr, 2) : lineWidthFor(dpr, 1.5);
  const band = shapeBand({ index: 0, y: row.y, h: row.h }, "event");
  ctx.strokeStyle = traceColor(palette, row.color);
  ctx.lineWidth = lw;
  ctx.setLineDash([]);
  ctx.beginPath();
  for (const x of row.pulses) {
    const px = crisp(x, dpr, lw);
    ctx.moveTo(px, band.bottom);
    ctx.lineTo(px, band.top);
  }
  ctx.stroke();
  drawGaps(pen, row, band.mid);
}

// ---------------------------------------------------------------------------------------------------------------------
// The frame

/**
 * Draws the grid, the row bands and every row of `input` into the whole canvas (the ruler is drawn over its top band
 * afterwards by `drawRuler`). Returns what it drew, for `data-wave-stats` and the tests.
 */
export function drawDigitalRows(ctx: CanvasLike, input: DigitalDrawInput, options: DigitalDrawOptions = {}): DigitalDrawStats {
  const { width, height, dpr, palette, font } = input;
  const stats: DigitalDrawStats = { rowsDrawn: 0, labels: 0, labelsSkipped: 0, densityRuns: 0 };
  const hair = lineWidthFor(dpr);
  const pen: Pen = {
    ctx, palette, dpr, hair, forced: input.forcedColors, width, size: font.size, mono: font.mono, options,
    budget: options.labelBudget ?? WAVE_BUDGETS.maxLabelsPerFrame, stats,
  };
  options.labels?.beginFrame();
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, height);
  ctx.clip();
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, width, height);

  const visible = input.rows.filter((row) => row.y + row.h >= 0 && row.y <= height);
  for (const row of visible) {
    if (row.alt || row.selected) {
      ctx.fillStyle = rowBackground(row, palette);
      ctx.fillRect(0, row.y, width, row.h);
    }
    if (row.selected) {
      // Selection is never colour alone: the band and a 2 px bar at the left edge.
      ctx.fillStyle = palette.focus;
      ctx.fillRect(0, row.y, 2, row.h);
    }
  }
  ctx.lineWidth = hair;
  if (input.grid.length > 0) {
    ctx.strokeStyle = palette.grid;
    ctx.beginPath();
    for (const x of input.grid) { const gx = crisp(x, dpr, hair); ctx.moveTo(gx, 0); ctx.lineTo(gx, height); }
    ctx.stroke();
  }
  if (visible.length > 0) {
    ctx.strokeStyle = palette.laneSep;
    ctx.beginPath();
    for (const row of visible) { const gy = crisp(row.y + row.h, dpr, hair); ctx.moveTo(0, gy); ctx.lineTo(width, gy); }
    ctx.stroke();
  }
  const onBand: Pen = pen.forced ? { ...pen, palette: onHighlight(palette) } : pen;
  for (const row of visible) {
    const own = row.selected ? onBand : pen;
    ctx.save();
    ctx.globalAlpha = 1;
    switch (row.type) {
      case "scalar": drawScalar(own, row); break;
      case "bus": drawBus(own, row); break;
      case "real": drawReal(own, row); break;
      case "event": drawEvent(own, row); break;
    }
    ctx.restore();
    stats.rowsDrawn++;
  }
  ctx.restore();
  return stats;
}
