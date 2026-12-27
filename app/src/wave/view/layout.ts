/**
 * Geometry of the wave pane: where the ruler, the rows and the overview strip are, which rows a scroll position shows and
 * how much of a row its wave fills (docs/WAVEFORM_V2.md 4.3, 5.6). The drawing code and the hit test read the same
 * numbers from here, so a pixel means the same thing to both.
 *
 * All values are CSS px in the coordinates of the waveform canvas: x from the left edge of the wave pane (the name and
 * value columns are DOM and lie outside it), y from the top of the canvas, where the ruler sits. Rows scroll under the
 * ruler; the optional overview strip stays at the bottom.
 */

/** The ruler band at the top of the canvas. */
export const RULER_HEIGHT = 28;
/** Cursor and marker flags sit in the ruler from here down; the tick labels have the band above, so no flag covers one. */
export const FLAG_TOP = 15;
/** Ruler labels and flags are one pixel smaller than body text, so that a gap stays between the two bands (descenders too). */
export const rulerFontSize = (body: number): number => Math.max(10, body - 1);
/** `--row-list` (32 px): one row's height. The name and value columns use the same figure, so the three stay aligned. */
export const DEFAULT_ROW_HEIGHT = 32;
/** The overview strip (NAV-08) under the rows. */
export const OVERVIEW_HEIGHT = 28;
/** The share of a row a scalar wave and a bus fill (4.3). */
export const SCALAR_SHAPE = 0.6;
export const BUS_SHAPE = 0.8;
/** FMT-03: a bus segment narrower than this is a filled sliver without text. */
export const MIN_LABEL_PX = 24;
/** Segment ends of a bus are drawn with this bevel. */
export const BEVEL_PX = 3;

/** The heights of a row that shows a curve; its range stands beside it on two lines of its own, so the lowest has room for three. */
export const CURVE_HEIGHTS = [48, 64, 96, 128, 192, 256] as const;
export const CURVE_HEIGHT = 64;

export interface PaneGeometry {
  width: number;
  height: number;
  rulerHeight: number;
  rowHeight: number;
  rowCount: number;
  /** How far the rows are scrolled (0 shows the first row under the ruler). */
  scrollTop: number;
  /** Height of the overview strip at the bottom; 0 or absent when it is hidden (below 300 px of height). */
  overviewHeight?: number;
  /** When some rows are higher than the rest: where each starts, and where the last ends (`rowCount + 1` figures from 0). */
  rowTops?: ArrayLike<number>;
}

export interface RowBox {
  index: number;
  /** Top in canvas coordinates; may be negative or beyond the canvas for a partly visible row. */
  y: number;
  h: number;
}

export type ShapeKind = "scalar" | "bus" | "real" | "event";

/** The vertical extent the rows may use: under the ruler, above the overview strip. */
export function rowsViewport(g: PaneGeometry): { top: number; bottom: number; height: number } {
  const top = g.rulerHeight;
  const bottom = Math.max(top, g.height - (g.overviewHeight ?? 0));
  return { top, bottom, height: bottom - top };
}

/** The top of row `index` in the list of rows (0 is the top of the first); `rowCount` gives the end of the last. */
export function rowTop(g: PaneGeometry, index: number): number {
  return g.rowTops ? g.rowTops[Math.min(Math.max(0, index), g.rowTops.length - 1)] ?? 0 : index * g.rowHeight;
}

export const rowSize = (g: PaneGeometry, index: number): number => rowTop(g, index + 1) - rowTop(g, index);

/** The row at `y` px of the list; past the end it is `rowCount` or more, above the start below 0. */
function rowAt(g: PaneGeometry, y: number): number {
  if (!g.rowTops) return Math.floor(y / g.rowHeight);
  if (y < 0) return -1;
  let lo = 0;
  let hi = g.rowCount;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (rowTop(g, mid + 1) <= y) lo = mid + 1; else hi = mid; }
  return lo;
}

/** The gap between two rows that is nearest to `y` px of the list: 0 before the first, `rowCount` after the last. */
export function gapAt(g: PaneGeometry, y: number): number {
  const row = Math.max(0, rowAt(g, y));
  return Math.min(g.rowCount, y - rowTop(g, row) >= rowSize(g, row) / 2 ? row + 1 : row);
}

export function contentHeight(g: PaneGeometry): number {
  return rowTop(g, g.rowCount);
}

export function maxScroll(g: PaneGeometry): number {
  return Math.max(0, contentHeight(g) - rowsViewport(g).height);
}

export function clampScroll(g: PaneGeometry, scrollTop = g.scrollTop): number {
  const value = Number.isFinite(scrollTop) ? scrollTop : 0;
  return Math.min(Math.max(value, 0), maxScroll(g));
}

/** The rows `[first, last)` that intersect the rows viewport at the scroll position (partly visible rows included). */
export function visibleRows(g: PaneGeometry): { first: number; last: number } {
  if (g.rowCount <= 0 || g.rowHeight <= 0) return { first: 0, last: 0 };
  const view = rowsViewport(g);
  const scroll = clampScroll(g);
  const first = Math.min(g.rowCount, Math.max(0, rowAt(g, scroll)));
  const edge = rowAt(g, scroll + view.height);
  const last = Math.min(g.rowCount, Math.max(first, rowTop(g, edge) < scroll + view.height ? edge + 1 : edge));
  return { first, last };
}

export function rowBox(g: PaneGeometry, index: number): RowBox {
  return { index, y: g.rulerHeight + rowTop(g, index) - clampScroll(g), h: rowSize(g, index) };
}

/** The boxes of the visible rows, in order. */
export function layoutRows(g: PaneGeometry): RowBox[] {
  const { first, last } = visibleRows(g);
  const boxes: RowBox[] = [];
  for (let index = first; index < last; index++) boxes.push(rowBox(g, index));
  return boxes;
}

/** The row under canvas y, or -1 over the ruler, the overview strip or empty space below the last row. */
export function rowAtY(g: PaneGeometry, y: number): number {
  const view = rowsViewport(g);
  if (!(y >= view.top) || y >= view.bottom || g.rowHeight <= 0) return -1;
  const index = rowAt(g, y - g.rulerHeight + clampScroll(g));
  return index >= 0 && index < g.rowCount ? index : -1;
}

/** The scroll position that brings row `index` fully into view with the least movement (a partly visible row scrolls into view too). */
export function scrollToRow(g: PaneGeometry, index: number): number {
  const view = rowsViewport(g);
  const top = rowTop(g, index), size = rowSize(g, index);
  const scroll = clampScroll(g);
  // A row higher than the pane shows its top.
  if (top < scroll || size > view.height) return clampScroll(g, top);
  if (top + size > scroll + view.height) return clampScroll(g, top + size - view.height);
  return scroll;
}

// ---------------------------------------------------------------------------------------------------------------------
// Device pixels (PRF-02): a one-pixel line is one DEVICE pixel at 125 % and 150 % too

/**
 * A line width in CSS px that is a whole number of device px: the hairline (`css` 1 or less) is exactly ONE device pixel at
 * every ratio (0.8 CSS px at 125 %, 0.667 at 150 %, 0.5 at 200 %); a wider line (1.5 for the selected row, 2 for the flag)
 * is `css * ratio` rounded to whole device pixels.
 */
export function lineWidthFor(dpr: number, css = 1): number {
  const ratio = dpr > 0 && Number.isFinite(dpr) ? dpr : 1;
  return (css <= 1 ? 1 : Math.max(1, Math.round(css * ratio))) / ratio;
}

/** A CSS length rounded to whole device pixels. */
export function snapToDevice(css: number, dpr: number): number {
  const ratio = dpr > 0 && Number.isFinite(dpr) ? dpr : 1;
  return Math.round(css * ratio) / ratio;
}

/**
 * The CSS coordinate to stroke a line of `lineWidth` CSS px at, so that it covers whole device pixels: an odd number of
 * device pixels is centred on the pixel that contains `coord`, an even one on the pixel boundary.
 */
export function crisp(coord: number, dpr: number, lineWidth: number): number {
  const ratio = dpr > 0 && Number.isFinite(dpr) ? dpr : 1;
  const odd = Math.round(lineWidth * ratio) % 2 === 1;
  return (odd ? Math.floor(coord * ratio) + 0.5 : Math.round(coord * ratio)) / ratio;
}

/** The band a row's wave fills inside its box: a scalar 60 % of the row height, a bus (and a real value) 80 %. */
export function shapeBand(box: RowBox, kind: ShapeKind): { top: number; bottom: number; mid: number; height: number } {
  const share = kind === "bus" || kind === "real" ? BUS_SHAPE : SCALAR_SHAPE;
  const height = box.h * share;
  const top = box.y + (box.h - height) / 2;
  return { top, bottom: top + height, mid: top + height / 2, height };
}
