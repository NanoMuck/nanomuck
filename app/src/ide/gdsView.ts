// Pure helpers for the in-IDE GDS layout viewer (components/GdsViewer.tsx).
//
// World coordinates are micrometres with y pointing up, as in every layout tool; canvas
// coordinates are CSS pixels with y pointing down. A View is the whole mapping: the world
// point at the centre of the canvas, the scale in pixels per micrometre, and the canvas size.
// Nothing here touches the DOM, so each rule is unit-tested (gdsView.test.ts) with a
// recording 2D context instead of a browser.

import type { GdsInfo, GdsLayerInfo, GdsWindow, GdsWindowLayer } from "./pipeline";

/** [x0, y0, x1, y1] in micrometres. */
export type Bbox = [number, number, number, number];

export interface View {
  /** Layout x (um) at the horizontal centre of the canvas. */
  cx: number;
  /** Layout y (um) at the vertical centre of the canvas. */
  cy: number;
  /** Pixels per micrometre. */
  scale: number;
  /** Canvas size in CSS pixels. */
  width: number;
  height: number;
}

export interface ScaleLimits { min: number; max: number }

/**
 * Options of the daemon's window request (the same shape api.gdsWindow takes). `cells` asks for the cell
 * outlines (the daemon scans no instance otherwise); `signal` aborts the request: a view nobody is looking
 * at any more must not keep a daemon thread busy (UI-09, UI-10).
 */
export interface GdsWindowOptions {
  minSize?: number; maxShapes?: number; layers?: string[]; top?: string; cells?: boolean; signal?: AbortSignal;
}

export const UM = "µm";
/** The most shapes one window request may return before the daemon marks it truncated. */
export const SHAPE_BUDGET = 120_000;
/** Above this many shapes in the whole file the viewer asks only for the visible layers. */
export const UNFILTERED_SHAPE_LIMIT = 400_000;
export const DEBOUNCE_MS = 120;
/** A feature smaller than this many pixels (in both directions) is not worth requesting. */
export const MIN_FEATURE_PX = 0.8;
export const FIT_MARGIN_PX = 24;
/** The requested window extends this fraction of the view beyond each edge, so small pans need no new request. */
export const WINDOW_PAD = 0.25;
export const MAX_SCALE = 4000;
/** How far past "fit" the user may zoom out, as a fraction of the fit scale. */
export const MIN_ZOOM_OUT = 0.2;
export const KEY_ZOOM = 1.5;
export const KEY_PAN_PX = 80;
export const FILL_ALPHA = 0.55;
/** Shapes at least this many pixels wide and tall get a thin frame. */
export const FRAME_MIN_PX = 3;
/** A layer covering at least this share of what is drawn is backdrop: painted first. */
export const BACKDROP_COVERAGE = 0.3;
/** Opacity falls linearly from the full value at BACKDROP_FROM to (1 - BACKDROP_FADE) of it at BACKDROP_TO coverage. */
export const BACKDROP_FROM = 0.15;
export const BACKDROP_TO = 0.6;
export const BACKDROP_FADE = 0.7;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

// --- view transform ------------------------------------------------------------------------

export function worldToCanvas(view: View, x: number, y: number): [number, number] {
  return [(x - view.cx) * view.scale + view.width / 2, view.height / 2 - (y - view.cy) * view.scale];
}

export function canvasToWorld(view: View, px: number, py: number): [number, number] {
  return [(px - view.width / 2) / view.scale + view.cx, (view.height / 2 - py) / view.scale + view.cy];
}

/** The bbox as a usable rectangle, or null for an empty or non-finite one (an empty cell). */
export function normalizeBbox(bbox: readonly number[] | null | undefined): Bbox | null {
  if (!bbox || bbox.length < 4 || !bbox.slice(0, 4).every(Number.isFinite)) return null;
  const [x0, y0, x1, y1] = bbox;
  return x1 > x0 && y1 > y0 ? [x0, y0, x1, y1] : null;
}

/** The view that shows the whole bbox, centred, with a margin (CSS pixels) on every side. */
export function fitView(bbox: Bbox, width: number, height: number, margin: number = FIT_MARGIN_PX): View {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const m = Math.min(margin, Math.min(w, h) / 6);
  const bw = Math.max(bbox[2] - bbox[0], 1e-6);
  const bh = Math.max(bbox[3] - bbox[1], 1e-6);
  const scale = Math.min((w - 2 * m) / bw, (h - 2 * m) / bh, MAX_SCALE);
  return { cx: (bbox[0] + bbox[2]) / 2, cy: (bbox[1] + bbox[3]) / 2, scale, width: w, height: h };
}

export function zoomLimits(fit: View): ScaleLimits {
  return { min: fit.scale * MIN_ZOOM_OUT, max: Math.max(MAX_SCALE, fit.scale * 4) };
}

/** The view of one place, with as much room on every side as it is large; a point gets a thousandth of the layout. */
export function placeView(place: Bbox, whole: Bbox, width: number, height: number): View | null {
  if (!place.every(Number.isFinite)) return null;
  const [x0, x1] = place[0] < place[2] ? [place[0], place[2]] : [place[2], place[0]];
  const [y0, y1] = place[1] < place[3] ? [place[1], place[3]] : [place[3], place[1]];
  const room = Math.max(x1 - x0, y1 - y0) || Math.max(whole[2] - whole[0], whole[3] - whole[1]) / 1000;
  return fitView([x0 - room, y0 - room, x1 + room, y1 + room], width, height);
}

/** The part of KLayout's picture of a whole layout that is the layout, and where a view has it. KLayout fits it into the middle with
 * a margin of 2.5 % on each side; the texts that run over the edge of the layout are left out. The numbers are those of `drawImage`. */
export function pictureRects(picture: { width: number; height: number }, bbox: Bbox, view: View): number[] {
  const w = bbox[2] - bbox[0];
  const h = bbox[3] - bbox[1];
  const scale = Math.min(picture.width / w, picture.height / h) / 1.05;
  return [(picture.width - w * scale) / 2, (picture.height - h * scale) / 2, w * scale, h * scale,
    view.width / 2 + (bbox[0] - view.cx) * view.scale, view.height / 2 - (bbox[3] - view.cy) * view.scale, w * view.scale, h * view.scale];
}

/** Zoom by `factor` keeping the layout point under canvas pixel (px, py) where it is. */
export function zoomAt(view: View, px: number, py: number, factor: number, limits?: ScaleLimits): View {
  if (!(factor > 0) || !Number.isFinite(factor)) return view;
  let target = view.scale * factor;
  // The limits only stop travel in their own direction: a view already past one (after the
  // canvas was resized) can still move back towards the allowed range.
  if (limits) target = factor < 1 ? Math.max(target, Math.min(limits.min, view.scale)) : Math.min(target, Math.max(limits.max, view.scale));
  if (!(target > 0) || target === view.scale) return view;
  const [wx, wy] = canvasToWorld(view, px, py);
  return { ...view, scale: target, cx: wx - (px - view.width / 2) / target, cy: wy - (view.height / 2 - py) / target };
}

/** Move the drawing by (dx, dy) canvas pixels (dragging right moves the layout right). */
export function panBy(view: View, dx: number, dy: number): View {
  return { ...view, cx: view.cx - dx / view.scale, cy: view.cy + dy / view.scale };
}

/** The same centre and scale on a canvas of another size. */
export function resizeView(view: View, width: number, height: number): View {
  return { ...view, width: Math.max(1, width), height: Math.max(1, height) };
}

/** The part of the layout the canvas shows. */
export function visibleBbox(view: View): Bbox {
  const hw = view.width / 2 / view.scale;
  const hh = view.height / 2 / view.scale;
  return [view.cx - hw, view.cy - hh, view.cx + hw, view.cy + hh];
}

export function padBbox(bbox: Bbox, fraction: number = WINDOW_PAD): Bbox {
  const dx = (bbox[2] - bbox[0]) * fraction;
  const dy = (bbox[3] - bbox[1]) * fraction;
  return [bbox[0] - dx, bbox[1] - dy, bbox[2] + dx, bbox[3] + dy];
}

/** Coordinates rounded to 0.1 nm: the request URL stays short and a repeated view repeats exactly. */
export function roundBbox(bbox: Bbox, digits = 4): Bbox {
  const factor = 10 ** digits;
  const round = (value: number) => Math.round(value * factor) / factor;
  return [round(bbox[0]), round(bbox[1]), round(bbox[2]), round(bbox[3])];
}

/** The window to ask the daemon for: the visible area plus a margin. */
export function requestBbox(view: View, pad: number = WINDOW_PAD): Bbox {
  return roundBbox(padBbox(visibleBbox(view), pad));
}

/** The smallest feature (um) worth requesting at this zoom: about 0.8 px worth. */
export function minSizeUm(scale: number, pixels: number = MIN_FEATURE_PX): number {
  if (!(scale > 0) || !Number.isFinite(scale)) return 0;
  return Number((pixels / scale).toPrecision(3));
}

/** What the viewer remembers about the last window it received. */
export interface FetchedWindow {
  windowUm: readonly number[];
  minSizeUm: number;
  truncated: boolean;
}

/**
 * True when a window already received still describes this view: nothing was dropped, the
 * visible area lies inside it, and it holds every feature the new zoom could show. Pans
 * inside the padded window and small zoom steps therefore need no request.
 */
export function windowCovers(fetched: FetchedWindow | null, view: View): boolean {
  if (!fetched || fetched.truncated || fetched.windowUm.length < 4) return false;
  const [vx0, vy0, vx1, vy1] = visibleBbox(view);
  const [wx0, wy0, wx1, wy1] = fetched.windowUm;
  const eps = 1e-9;
  const inside = vx0 >= wx0 - eps && vy0 >= wy0 - eps && vx1 <= wx1 + eps && vy1 <= wy1 + eps;
  return inside && minSizeUm(view.scale) >= fetched.minSizeUm * 0.7 - eps;
}

/** A window response with every field present, whatever a partial response left out. */
export function normalizeWindow(raw: Partial<GdsWindow>): GdsWindow {
  const layers = (raw.layers ?? []).map((layer): GdsWindowLayer => ({
    ...layer,
    key: layer.key ?? `${layer.layer}/${layer.datatype}`,
    boxes: layer.boxes ?? [],
    polygons: layer.polygons ?? [],
    skippedSmall: layer.skippedSmall ?? 0,
  }));
  return {
    windowUm: raw.windowUm ?? [0, 0, 0, 0],
    minSizeUm: raw.minSizeUm ?? 0,
    layers,
    shapes: raw.shapes ?? layers.reduce((total, layer) => total + layer.boxes.length + layer.polygons.length, 0),
    truncated: raw.truncated === true,
    limit: raw.limit === "shapes" || raw.limit === "vertices" || raw.limit === "work" ? raw.limit : null,
    drawnSizeUm: typeof raw.drawnSizeUm === "number" && raw.drawnSizeUm > 0 ? raw.drawnSizeUm : null,
    instances: raw.instances ?? [],
    instancesTruncated: raw.instancesTruncated === true,
  };
}

/**
 * The sentence for a window that does not hold everything: the small shapes were left out in every layer because
 * the view held too much, or the daemon cut it short, by what stopped it: the shape budget (the common case), too
 * many polygon corners, or too many shapes to examine in time (a huge or deliberately nested layout). Each one
 * says what was lost and what helps, and none claims more than the daemon reported.
 */
export function truncationNotice(window: Pick<GdsWindow, "truncated" | "limit" | "drawnSizeUm">, shapeBudget: number = SHAPE_BUDGET): string | null {
  if (window.drawnSizeUm) {
    const size = window.drawnSizeUm < 10 ? Number(window.drawnSizeUm.toPrecision(2)) : Math.round(window.drawnSizeUm);
    return `This view holds too many shapes for one picture, so only those of ${size} µm and more are drawn. Zoom in or hide layers to see the others.`;
  }
  if (!window.truncated) return null;
  if (window.limit === "work") {
    return "Drawing stopped early: this view holds too many shapes to scan in time, so part of it is missing. Zoom in to see it.";
  }
  if (window.limit === "vertices") {
    return "Shapes were dropped: this view holds too much polygon detail. Zoom in or hide layers to see them.";
  }
  return `Shapes were dropped: this view holds more than ${formatCount(shapeBudget)} shapes. Zoom in or hide layers to see them.`;
}

/** The sentence for shapes left out as too small, or null when there are none. */
export function skippedNotice({ skippedSmall, skippedMore, skippedLayers }: Pick<DrawStats, "skippedSmall" | "skippedMore" | "skippedLayers">): string | null {
  if (!skippedSmall) return null;
  const one = skippedSmall === 1;
  const blank = !skippedLayers ? ""
    : `; ${formatCount(skippedLayers)} shown ${skippedLayers === 1 ? "layer has nothing larger and is" : "layers have nothing larger and are"} blank`;
  return `${skippedMore ? "At least " : ""}${formatCount(skippedSmall)} ${one ? "shape under a pixel is" : "shapes under a pixel are"} skipped at this zoom${blank}. Zoom in to see ${one ? "it" : "them"}.`;
}

// --- keyboard ------------------------------------------------------------------------------

export type ViewAction =
  | { kind: "zoom"; factor: number }
  /** How far the drawing moves on screen, in pixels. */
  | { kind: "pan"; dx: number; dy: number }
  | { kind: "fit" };

/** + / - zoom, arrows pan the view in their direction, 0 or Home fits. Anything else is not ours. */
export function keyAction(key: string, step: number = KEY_PAN_PX): ViewAction | null {
  switch (key) {
    case "+": case "=": case "Add": return { kind: "zoom", factor: KEY_ZOOM };
    case "-": case "_": case "Subtract": return { kind: "zoom", factor: 1 / KEY_ZOOM };
    case "ArrowLeft": return { kind: "pan", dx: step, dy: 0 };
    case "ArrowRight": return { kind: "pan", dx: -step, dy: 0 };
    case "ArrowUp": return { kind: "pan", dx: 0, dy: step };
    case "ArrowDown": return { kind: "pan", dx: 0, dy: -step };
    case "0": case "Home": return { kind: "fit" };
    default: return null;
  }
}

// --- layers: visibility, presets, filter ---------------------------------------------------

export type LayerLike = Pick<GdsLayerInfo, "key" | "name">;
export type LayerPreset = "all" | "none" | "metals";

/** Routing metal, by the names PDK layer files use: li1, met1..met5, Metal1, TopMetal1, M1. */
const METAL_NAME = /^(?:li\d*|met(?:al)?\d*|m\d+|mt\d*|top[_ ]?metal\d*|tm\d+)(?=$|[^a-z0-9])/i;

export function isMetalLayer(layer: LayerLike): boolean {
  return METAL_NAME.test(layer.name.trim());
}

export function allLayers(layers: readonly LayerLike[]): Set<string> {
  return new Set(layers.map((layer) => layer.key));
}

export function noLayers(): Set<string> {
  return new Set();
}

export function metalLayers(layers: readonly LayerLike[]): Set<string> {
  return new Set(layers.filter(isMetalLayer).map((layer) => layer.key));
}

export function applyPreset(preset: LayerPreset, layers: readonly LayerLike[]): Set<string> {
  return preset === "all" ? allLayers(layers) : preset === "metals" ? metalLayers(layers) : noLayers();
}

export function toggleLayer(current: ReadonlySet<string>, key: string, on: boolean): Set<string> {
  const next = new Set(current);
  if (on) next.add(key); else next.delete(key);
  return next;
}

/** Layers whose name or "layer/datatype" contains every word of the query (case-insensitive). */
export function filterLayers<T extends LayerLike>(layers: readonly T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...layers];
  return layers.filter((layer) => {
    const haystack = `${layer.name} ${layer.key}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

/** Files this large (or whose shape counts are unknown) are requested one visible layer set at a time. */
export function needsLayerFilter(info: Pick<GdsInfo, "layers">): boolean {
  if (info.layers.some((layer) => layer.shapes === null)) return true;
  return info.layers.reduce((total, layer) => total + (layer.shapes ?? 0), 0) > UNFILTERED_SHAPE_LIMIT;
}

// --- colours -------------------------------------------------------------------------------

export type Palette = Readonly<Record<string, string>>;

const HEX_COLOUR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

export function paletteOf(layers: readonly Pick<GdsLayerInfo, "key" | "color">[]): Palette {
  const palette: Record<string, string> = {};
  for (const layer of layers) palette[layer.key] = layer.color;
  return palette;
}

function hueChannel(m1: number, m2: number, hue: number): number {
  const h = ((hue % 1) + 1) % 1;
  if (h < 1 / 6) return m1 + (m2 - m1) * h * 6;
  if (h < 0.5) return m2;
  if (h < 2 / 3) return m1 + (m2 - m1) * (2 / 3 - h) * 6;
  return m1;
}

/** A stable colour for a layer the palette does not name (the daemon's formula, so both agree). */
export function fallbackColor(layer: number, datatype: number): string {
  const hue = ((layer * 47 + datatype * 13) % 360) / 360;
  const lightness = 0.55;
  const saturation = 0.65;
  const m2 = lightness + saturation - lightness * saturation;
  const m1 = 2 * lightness - m2;
  const hex = (value: number) => Math.floor(value * 255).toString(16).padStart(2, "0");
  return `#${hex(hueChannel(m1, m2, hue + 1 / 3))}${hex(hueChannel(m1, m2, hue))}${hex(hueChannel(m1, m2, hue - 1 / 3))}`;
}

/** The palette colour of a layer key ("68/20"), or the generated one when it is missing or not a hex colour. */
export function layerColor(palette: Palette, key: string, layer?: number, datatype?: number): string {
  const named = palette[key];
  if (named && HEX_COLOUR.test(named)) return named;
  const [l, d] = key.split("/").map(Number);
  return fallbackColor(layer ?? (Number.isFinite(l) ? l : 0), datatype ?? (Number.isFinite(d) ? d : 0));
}

// --- drawing -------------------------------------------------------------------------------

/** The slice of the canvas 2D context the viewer uses, so tests can pass a recording fake. */
export type GdsDrawContext = Pick<CanvasRenderingContext2D,
  | "fillStyle" | "strokeStyle" | "globalAlpha" | "lineWidth" | "font" | "textBaseline"
  | "save" | "restore" | "clearRect" | "fillRect" | "strokeRect"
  | "beginPath" | "moveTo" | "lineTo" | "closePath" | "fill" | "stroke" | "setLineDash" | "fillText">;

export interface DrawOptions {
  /** Fill opacity of an ordinary layer, 0..1 (default 0.55); layers covering most of the picture are fainter. */
  alpha?: number;
  /** Thin frame around shapes big enough to show one (default true). */
  frame?: boolean;
  /** Thinnest a box is drawn, in CSS pixels, so long thin wires stay visible (default 1). */
  minPixels?: number;
  /** Draw the outline of every cell instance in the window. */
  cellOutlines?: boolean;
  /** Write the cell name inside outlines large enough to hold it (default true). */
  cellLabels?: boolean;
  /** Colour of the cell outlines and labels. Pass the canvas element's computed CSS colour: a browser may paint "currentColor" black. */
  outlineColor?: string;
  /** Clear the canvas first (default true). */
  clear?: boolean;
}

export interface DrawStats {
  /** Shapes painted inside the canvas, on visible layers only. */
  shapes: number;
  boxes: number;
  polygons: number;
  /** Visible layers that painted at least one shape. */
  layers: number;
  /** Cell outlines painted. */
  instances: number;
  /** Shapes the daemon left out of the visible layers because they are smaller than a pixel. */
  skippedSmall: number;
  /** There are more of them than the daemon counted. */
  skippedMore?: boolean;
  /** Visible layers that are blank because every shape of theirs in the window is that small. */
  skippedLayers: number;
}

const LABEL_FONT = "10px ui-monospace, Consolas, monospace";

/** Lowest layer number first (the daemon lists layers in file order, not sorted). */
export function orderedLayers(layers: readonly GdsWindowLayer[]): GdsWindowLayer[] {
  return [...layers].sort((a, b) => a.layer - b.layer || a.datatype - b.datatype);
}

/** One visible layer's place in the paint order and the opacity it is painted with. */
export interface LayerPlan {
  layer: GdsWindowLayer;
  /** Share (0..1) of the area the drawn shapes span that this layer covers. */
  coverage: number;
  /** Covers most of what is drawn (wells, implants, cell boundaries): painted first and fainter. */
  backdrop: boolean;
  alpha: number;
}

function ringArea(ring: readonly number[]): number {
  let twice = 0;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) twice += ring[j] * ring[i + 1] - ring[i] * ring[j + 1];
  return Math.abs(twice) / 2;
}

/**
 * The visible layers in paint order, each with its opacity. Layers are painted lowest layer
 * number first, except that a layer covering a large share of what is drawn goes first and
 * fainter: wells, implants and cell boundaries have high layer numbers in SKY130, and painted
 * last they would wash out every metal under them. A lone layer is never faded.
 */
export function planLayers(layers: readonly GdsWindowLayer[], visibleLayers: ReadonlySet<string>, view: View,
  baseAlpha: number = FILL_ALPHA): LayerPlan[] {
  const s = view.scale;
  const ox = view.width / 2 - view.cx * s;
  const oy = view.height / 2 + view.cy * s;
  let ex0 = Infinity; let ey0 = Infinity; let ex1 = -Infinity; let ey1 = -Infinity;
  const spans = (x0: number, y0: number, x1: number, y1: number) => {
    if (x0 < ex0) ex0 = x0;
    if (y0 < ey0) ey0 = y0;
    if (x1 > ex1) ex1 = x1;
    if (y1 > ey1) ey1 = y1;
  };
  const entries: { layer: GdsWindowLayer; area: number }[] = [];
  for (const layer of layers) {
    if (!visibleLayers.has(layer.key)) continue;
    let area = 0;
    for (let i = 0; i < layer.boxes.length; i++) {
      const box = layer.boxes[i];
      const x0 = Math.max(0, box[0] * s + ox); const x1 = Math.min(view.width, box[2] * s + ox);
      const y0 = Math.max(0, oy - box[3] * s); const y1 = Math.min(view.height, oy - box[1] * s);
      if (x1 <= x0 || y1 <= y0) continue;
      area += (x1 - x0) * (y1 - y0);
      spans(x0, y0, x1, y1);
    }
    for (let i = 0; i < layer.polygons.length; i++) {
      const rings = layer.polygons[i];
      const hull = rings[0];
      if (!hull || hull.length < 6) continue;
      let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity;
      for (let k = 0; k < hull.length; k += 2) {
        const px = hull[k] * s + ox;
        const py = oy - hull[k + 1] * s;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
      const x0 = Math.max(0, minX); const x1 = Math.min(view.width, maxX);
      const y0 = Math.max(0, minY); const y1 = Math.min(view.height, maxY);
      if (x1 <= x0 || y1 <= y0) continue;
      let shape = ringArea(hull);
      for (let r = 1; r < rings.length; r++) shape -= ringArea(rings[r]);
      area += Math.min(Math.max(shape, 0) * s * s, (x1 - x0) * (y1 - y0));
      spans(x0, y0, x1, y1);
    }
    entries.push({ layer, area });
  }
  const drawn = entries.filter((entry) => entry.area > 0).length;
  const extent = drawn ? Math.max(1, (ex1 - ex0) * (ey1 - ey0)) : 1;
  const plans = entries.map(({ layer, area }): LayerPlan => {
    const coverage = Math.min(1, area / extent);
    const faint = drawn > 1 ? clamp((coverage - BACKDROP_FROM) / (BACKDROP_TO - BACKDROP_FROM), 0, 1) : 0;
    return { layer, coverage, backdrop: drawn > 1 && coverage >= BACKDROP_COVERAGE, alpha: baseAlpha * (1 - BACKDROP_FADE * faint) };
  });
  return plans.sort((a, b) => Number(b.backdrop) - Number(a.backdrop) || a.layer.layer - b.layer.layer || a.layer.datatype - b.layer.datatype);
}

function drawBoxes(ctx: GdsDrawContext, boxes: GdsWindowLayer["boxes"], view: View, ox: number, oy: number,
  minPx: number, frame: boolean, stats: DrawStats): void {
  const s = view.scale;
  for (let i = 0; i < boxes.length; i++) {
    const box = boxes[i];
    let x = box[0] * s + ox;
    let y = oy - box[3] * s;
    if (box[2] * s + ox < 0 || x > view.width || oy - box[1] * s < 0 || y > view.height) continue;
    let w = (box[2] - box[0]) * s;
    let h = (box[3] - box[1]) * s;
    if (w < minPx) { x -= (minPx - w) / 2; w = minPx; }
    if (h < minPx) { y -= (minPx - h) / 2; h = minPx; }
    ctx.fillRect(x, y, w, h);
    if (frame && w >= FRAME_MIN_PX && h >= FRAME_MIN_PX) ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    stats.boxes++;
    stats.shapes++;
  }
}

function drawPolygons(ctx: GdsDrawContext, polygons: GdsWindowLayer["polygons"], view: View, ox: number, oy: number,
  frame: boolean, stats: DrawStats): void {
  const s = view.scale;
  for (let i = 0; i < polygons.length; i++) {
    const rings = polygons[i];
    const hull = rings[0];
    if (!hull || hull.length < 6) continue;
    let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity;
    for (let k = 0; k < hull.length; k += 2) {
      const px = hull[k] * s + ox;
      const py = oy - hull[k + 1] * s;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    if (maxX < 0 || minX > view.width || maxY < 0 || minY > view.height) continue;
    ctx.beginPath();
    for (const ring of rings) {
      if (ring.length < 6) continue;
      ctx.moveTo(ring[0] * s + ox, oy - ring[1] * s);
      for (let k = 2; k < ring.length; k += 2) ctx.lineTo(ring[k] * s + ox, oy - ring[k + 1] * s);
      ctx.closePath();
    }
    // One path per polygon so a hole (a later ring) is cut out instead of filled.
    ctx.fill("evenodd");
    if (frame && maxX - minX >= FRAME_MIN_PX && maxY - minY >= FRAME_MIN_PX) ctx.stroke();
    stats.polygons++;
    stats.shapes++;
  }
}

function drawInstances(ctx: GdsDrawContext, instances: GdsWindow["instances"], view: View, ox: number, oy: number,
  opts: DrawOptions, stats: DrawStats): void {
  const s = view.scale;
  const colour = opts.outlineColor ?? "currentColor";
  const labels = opts.cellLabels ?? true;
  ctx.globalAlpha = 0.9;
  ctx.strokeStyle = colour;
  ctx.fillStyle = colour;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 3]);
  if (labels) { ctx.font = LABEL_FONT; ctx.textBaseline = "top"; }
  for (let i = 0; i < instances.length; i++) {
    const box = instances[i].bbox;
    const x = box[0] * s + ox;
    const y = oy - box[3] * s;
    const w = (box[2] - box[0]) * s;
    const h = (box[3] - box[1]) * s;
    if (x + w < 0 || x > view.width || y + h < 0 || y > view.height) continue;
    if (w < 3 && h < 3) continue; // a dot: nothing to outline
    ctx.strokeRect(x + 0.5, y + 0.5, Math.max(0, w - 1), Math.max(0, h - 1));
    stats.instances++;
    if (labels && w >= 64 && h >= 16) ctx.fillText(instances[i].cell, x + 4, y + 3, w - 8);
  }
  ctx.setLineDash([]);
}

/**
 * Paint one window of shapes in the order planLayers gives (lowest layer number first, layers
 * covering most of the picture underneath and fainter). A layer outside `visibleLayers` draws
 * nothing; boxes use fillRect and polygons one evenodd fill each (holes are later rings of the
 * same polygon). Shapes wholly outside the canvas are skipped.
 */
export function drawWindow(ctx: GdsDrawContext, win: GdsWindow | null, view: View, palette: Palette,
  visibleLayers: ReadonlySet<string>, opts: DrawOptions = {}): DrawStats {
  const stats: DrawStats = { shapes: 0, boxes: 0, polygons: 0, layers: 0, instances: 0, skippedSmall: 0, skippedLayers: 0 };
  if (opts.clear !== false) ctx.clearRect(0, 0, view.width, view.height);
  if (!win || !(view.scale > 0)) return stats;
  const minPx = Math.max(0, opts.minPixels ?? 1);
  const frame = opts.frame ?? true;
  const ox = view.width / 2 - view.cx * view.scale;
  const oy = view.height / 2 + view.cy * view.scale;
  ctx.save();
  ctx.lineWidth = 1;
  for (const { layer, alpha } of planLayers(win.layers, visibleLayers, view, clamp(opts.alpha ?? FILL_ALPHA, 0, 1))) {
    stats.skippedSmall += layer.skippedSmall;
    if (layer.skippedMore) stats.skippedMore = true;
    // A scan cut short may have left a layer empty before reaching its larger shapes: not claimed then.
    if (!win.truncated && layer.skippedSmall > 0 && !layer.boxes.length && !layer.polygons.length) stats.skippedLayers++;
    const colour = layerColor(palette, layer.key, layer.layer, layer.datatype);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = colour;
    ctx.strokeStyle = colour;
    const before = stats.shapes;
    drawBoxes(ctx, layer.boxes, view, ox, oy, minPx, frame, stats);
    drawPolygons(ctx, layer.polygons, view, ox, oy, frame, stats);
    if (stats.shapes > before) stats.layers++;
  }
  if (opts.cellOutlines && win.instances.length) drawInstances(ctx, win.instances, view, ox, oy, opts, stats);
  ctx.restore();
  return stats;
}

// --- hit testing ---------------------------------------------------------------------------

export interface Hit {
  /** Layout coordinate (um) under the pointer. */
  x: number;
  y: number;
  /** Keys of the visible layers with a shape under the pointer, highest layer first. */
  layers: string[];
}

/** Even-odd containment over all rings of a polygon, so a point inside a hole is outside. */
function insideRings(rings: readonly number[][], x: number, y: number): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
      const xi = ring[i]; const yi = ring[i + 1]; const xj = ring[j]; const yj = ring[j + 1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

/** Keys of the layers (restricted to `visibleLayers` when given) with a shape at layout point (x, y). `slop` widens boxes so thin wires can be hit. */
export function layersAt(win: GdsWindow | null, x: number, y: number, visibleLayers?: ReadonlySet<string>, slop = 0): string[] {
  if (!win) return [];
  const found: string[] = [];
  for (const layer of orderedLayers(win.layers).reverse()) {
    if (visibleLayers && !visibleLayers.has(layer.key)) continue;
    let hit = false;
    for (let i = 0; i < layer.boxes.length && !hit; i++) {
      const box = layer.boxes[i];
      hit = x >= box[0] - slop && x <= box[2] + slop && y >= box[1] - slop && y <= box[3] + slop;
    }
    for (let i = 0; i < layer.polygons.length && !hit; i++) hit = insideRings(layer.polygons[i], x, y);
    if (hit) found.push(layer.key);
  }
  return found;
}

/** The layout coordinate under canvas pixel (px, py) and what is drawn there (within `slopPx` pixels). */
export function hitTest(view: View, win: GdsWindow | null, px: number, py: number,
  visibleLayers?: ReadonlySet<string>, slopPx = 2): Hit {
  const [x, y] = canvasToWorld(view, px, py);
  return { x, y, layers: layersAt(win, x, y, visibleLayers, slopPx / view.scale) };
}

// --- text ----------------------------------------------------------------------------------

const COUNT_FORMAT = new Intl.NumberFormat("en-US");
const SIZE_FORMAT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });

/** A shape count with thousands separators; "-" when the file was too large to count. */
export function formatCount(count: number | null | undefined): string {
  return count === null || count === undefined ? "-" : COUNT_FORMAT.format(count);
}

/** Decimals to show a pointer coordinate at this zoom: a digit finer than a pixel, never finer than the grid. */
export function coordinateDigits(scale: number, dbuUm = 0.001): number {
  const grid = Math.max(1, Math.min(4, Math.round(-Math.log10(dbuUm))));
  if (!(scale > 0)) return Math.min(2, grid);
  return clamp(Math.ceil(Math.log10(scale)) + 1, 1, grid);
}

export function formatUm(value: number, digits: number): string {
  const text = value.toFixed(digits);
  return /^-0(?:\.0+)?$/.test(text) ? text.slice(1) : text;
}

/** "100 × 100 µm" */
export function formatDie(bbox: readonly number[]): string {
  return `${SIZE_FORMAT.format(bbox[2] - bbox[0])} × ${SIZE_FORMAT.format(bbox[3] - bbox[1])} ${UM}`;
}

/** Micrometres per pixel at this scale, without the unit: "0.25", "0.0021", "12". */
export function formatUmPerPixel(scale: number): string {
  if (!(scale > 0)) return "-";
  const value = 1 / scale;
  if (value >= 100) return value.toFixed(0);
  if (value >= 10) return value.toFixed(1);
  if (value >= 1) return value.toFixed(2);
  return Number(value.toPrecision(2)).toString();
}

/** The length of the scale bar never exceeds this many pixels; a step of 1, 2 or 5 then leaves at least 60. */
const SCALE_BAR_PX = 150;

/** The longest length of 1, 2 or 5 times a power of ten that fits into the scale bar, as text and in pixels; null before there is a view. */
export function scaleBar(scale: number): { um: number; px: number; text: string } | null {
  if (!(scale > 0) || !Number.isFinite(scale)) return null;
  const most = (SCALE_BAR_PX / scale) * (1 + 1e-9);
  // Written as text: 1e-3 is exact there, while a power of ten that was calculated may be just beside it. The logarithm may be one too low.
  const tens = Math.floor(Math.log10(most));
  for (const power of [tens + 1, tens, tens - 1]) for (const step of [5, 2, 1]) {
    const um = Number(`${step}e${power}`);
    if (um > most) continue;
    const [unit, shift] = power >= 3 ? ["mm", -3] : power >= 0 ? [UM, 0] : ["nm", 3];
    return { um, px: um * scale, text: `${Number(`${step}e${power + Number(shift)}`)} ${unit}` };
  }
  return null;
}

/** The PDK's display name for the palette provenance line, when the caller knows the project's PDK. */
export function pdkTitle(pdk: string | undefined): string | null {
  if (!pdk) return null;
  const known: Record<string, string> = { sky130a: "SKY130A", gf180mcud: "GF180MCU", "ihp-sg13g2": "IHP SG13G2", "ihp-sg13cmos5l": "IHP SG13CMOS5L" };
  return known[pdk.toLowerCase()] ?? pdk;
}
