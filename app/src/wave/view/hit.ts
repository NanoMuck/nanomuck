/**
 * Hit testing: what is under a pixel of the waveform canvas (docs/WAVEFORM_V2.md 5.6). It reads the same geometry
 * (`view/layout.ts`) and the same time mapping as the drawing, so the pointer handlers, the snap and the tooltip agree with
 * what is on screen.
 *
 * The answer is data, never text: the host turns `density.count` into `142 changes here` (its strings live in
 * `ui/strings.ts`). Regions: `wave` (the rows), `ruler`, `marker` and `cursor` (a line or a name that can be grabbed),
 * `overview` (the strip under the rows) and `gutter` (outside the pane's width).
 */
import type { Store } from "../model/types";
import { columnAt, type RowModel } from "./rows";
import { rowAtY, rowsViewport, type PaneGeometry } from "./layout";
import { nearestMarker, snapToChange, SNAP_PX, type Cursors, type Marker } from "./markers";
import { pxPerTick, xToTime, timeToX, type TimeRange } from "./viewport";

export type HitRegion = "wave" | "ruler" | "marker" | "cursor" | "overview" | "gutter";

export interface Hit {
  region: HitRegion;
  /** The row under the pointer (region `wave`). */
  row?: number;
  /** The time under the pointer in ticks, not snapped. */
  time: number;
  /** The cursor whose line is under the pointer (region `cursor`). */
  cursor?: "a" | "b";
  /** The marker (index into the marker list) under the pointer (region `marker`). */
  marker?: number;
  /** The nearest change within the snap distance: of the selected row, else of the row under the pointer or any visible row. */
  edge?: { time: number; row: number };
  /** PRF-03: the pixel column under the pointer holds two or more changes. */
  density?: { count: number; x0: number; x1: number };
}

export interface HitContext {
  geometry: PaneGeometry;
  view: TimeRange;
  model: RowModel;
  /** The store of every row by row index; null where the row has none (not loaded, a divider). */
  stores: ReadonlyArray<Store | null>;
  selectedRow?: number | null;
  cursors?: Cursors;
  markers?: readonly Marker[];
  /** How close a pointer must be to grab a cursor or a marker (default 4 px). */
  grabPx?: number;
  /** The snap distance (default 6 px). */
  snapPx?: number;
}

const GRAB_PX = 4;

function cursorAt(ctx: HitContext, x: number, grab: number): "a" | "b" | undefined {
  const cursors = ctx.cursors;
  if (!cursors) return undefined;
  let best: "a" | "b" | undefined;
  let bestDistance = grab + 1e-9;
  // The active cursor wins a tie: it is the one drawn solid on top.
  for (const key of cursors.active === "a" ? (["a", "b"] as const) : (["b", "a"] as const)) {
    const t = cursors[key];
    if (t === null) continue;
    const d = Math.abs(timeToX(ctx.view, ctx.geometry.width, t) - x);
    if (d < bestDistance) { best = key; bestDistance = d; }
  }
  return best;
}

export function hitTest(ctx: HitContext, x: number, y: number): Hit {
  const g = ctx.geometry;
  const time = xToTime(ctx.view, g.width, x);
  const grab = ctx.grabPx ?? GRAB_PX;
  if (!(x >= 0) || x > g.width) return { region: "gutter", time };
  if ((g.overviewHeight ?? 0) > 0 && y >= g.height - (g.overviewHeight ?? 0)) return { region: "overview", time };

  const ticksPerPx = 1 / pxPerTick(ctx.view, g.width);
  const marker = ctx.markers ? nearestMarker(ctx.markers, time, grab * ticksPerPx) : -1;
  if (y < g.rulerHeight) {
    const cursor = cursorAt(ctx, x, grab);
    if (cursor) return { region: "cursor", cursor, time };
    return marker >= 0 ? { region: "marker", marker, time } : { region: "ruler", time };
  }
  const cursor = cursorAt(ctx, x, grab);
  if (cursor) return { region: "cursor", cursor, time };
  if (marker >= 0) return { region: "marker", marker, time };

  const view = rowsViewport(g);
  if (y >= view.bottom) return { region: "wave", time };
  const row = rowAtY(g, y);
  const hit: Hit = { region: "wave", time };
  if (row < 0) return hit;
  hit.row = row;
  const store = ctx.stores[row] ?? null;
  if (store) {
    const column = columnAt(ctx.model, store, ctx.view, g.width, x);
    if (column && column.count >= 2) hit.density = { count: column.count, x0: column.column, x1: column.column + 1 };
  }
  // Snap candidates: the selected row alone, else every visible row (MRK-01).
  const selected = ctx.selectedRow ?? null;
  let candidates: Store[] = [];
  if (selected !== null && selected >= 0) {
    const s = ctx.stores[selected];
    if (s) candidates = [s];
  } else {
    const first = Math.max(0, Math.floor((g.scrollTop) / g.rowHeight));
    const last = Math.min(g.rowCount, Math.ceil((g.scrollTop + view.height) / g.rowHeight));
    for (let r = first; r < last; r++) { const s = ctx.stores[r]; if (s) candidates.push(s); }
  }
  if (candidates.length > 0) {
    const at = snapToChange(ctx.model.times, candidates, time, pxPerTick(ctx.view, g.width), ctx.snapPx ?? SNAP_PX);
    if (at !== null) hit.edge = { time: at, row: selected !== null && selected >= 0 ? selected : row };
  }
  return hit;
}
