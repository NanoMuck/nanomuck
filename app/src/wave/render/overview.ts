/**
 * The overview strip (NAV-08, docs/WAVEFORM_V2.md 3.1, 4.3): the whole trace in 28 px, one bar per bucket of time that says how
 * many changes the displayed rows have in it (relative to the other buckets), the visible window as a rectangle with a handle at each end, and the cursors,
 * markers and failure flag as ticks. A draw function of `(ctx, input)` like the others: colours come from `input.palette`
 * (theme tokens read at draw time), the window and the ticks are positions in CSS px that the caller computed from the view.
 * Under forced colours the window is outlined and not filled, and the handles keep it readable without colour.
 */
import { crisp, lineWidthFor } from "../view/layout";
import type { CanvasLike, FrameBase } from "./contract";

export interface OverviewDrawInput extends FrameBase {
  layer: "overview";
  /** Changes per bucket of time, left to right; see `barHeight`. */
  buckets: ArrayLike<number>;
  /** The visible window, x in CSS px. */
  window: { x0: number; x1: number };
  cursors: { x: number; second: boolean }[];
  markers: number[];
  flag?: number | null;
}

/** The handle at each end of the window: grabbing it zooms. */
export const HANDLE_PX = 6;
/** The height of the quietest bucket that has a change. */
export const BAR_FLOOR_PX = 3;

/**
 * The height of a bucket's bar: from the floor at the quietest bucket to the full room at the busiest, so a clock that
 * changes everywhere does not flatten the strip into a solid band. Buckets that all hold about the same are drawn at
 * half height.
 */
export function barHeight(count: number, least: number, most: number, room: number): number {
  const spread = most - least;
  const share = spread <= most * 0.02 ? 0.5 : (count - least) / spread;
  return Math.round(BAR_FLOOR_PX + (room - BAR_FLOOR_PX) * share);
}

export function drawOverview(ctx: CanvasLike, input: OverviewDrawInput): void {
  const { width, height, dpr, palette } = input;
  const hair = lineWidthFor(dpr);
  ctx.clearRect(0, 0, width, height);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, height);
  ctx.clip();
  ctx.fillStyle = palette.ruler;
  ctx.fillRect(0, 0, width, height);

  // One bar per bucket, from the bottom, in the activity colour with a gap between bars where there is room.
  const n = input.buckets.length;
  let most = 0;
  let least = Infinity;
  for (let i = 0; i < n; i++) {
    const count = input.buckets[i] ?? 0;
    if (count <= 0) continue;
    most = Math.max(most, count);
    least = Math.min(least, count);
  }
  if (most > 0) {
    const barWidth = width / n;
    const gap = barWidth >= 3 ? 1 : 0;
    const room = height - 6;
    ctx.fillStyle = palette.density;
    for (let i = 0; i < n; i++) {
      const count = input.buckets[i] ?? 0;
      if (count <= 0) continue;
      const x = Math.floor(i * barWidth);
      const h = barHeight(count, least, most, room);
      ctx.fillRect(x, height - 3 - h, Math.max(1, Math.floor((i + 1) * barWidth) - x - gap), h);
    }
  }

  // The visible window.
  const x0 = Math.max(0, Math.min(width, input.window.x0));
  const x1 = Math.max(x0, Math.min(width, input.window.x1));
  const w = Math.max(2, x1 - x0);
  if (!input.forcedColors) {
    ctx.fillStyle = palette.select;
    ctx.globalAlpha = 0.45;
    ctx.fillRect(x0, 0, w, height);
    ctx.globalAlpha = 1;
  }
  ctx.strokeStyle = palette.focus;
  ctx.lineWidth = hair;
  ctx.strokeRect(crisp(x0, dpr, hair), crisp(1, dpr, hair), Math.max(1, w - 1), height - 2);
  ctx.fillStyle = palette.focus;
  ctx.fillRect(x0, 3, 2, height - 6);
  ctx.fillRect(Math.max(x0, x0 + w - 2), 3, 2, height - 6);

  // Markers, then cursors, then the flag, as ticks across the strip.
  const tick = (x: number, color: string, dashed: boolean): void => {
    ctx.strokeStyle = color;
    ctx.setLineDash(dashed ? [3, 2] : []);
    ctx.beginPath();
    const at = crisp(x, dpr, hair);
    ctx.moveTo(at, 0);
    ctx.lineTo(at, height);
    ctx.stroke();
  };
  ctx.lineWidth = hair;
  for (const x of input.markers) tick(x, palette.marker, true);
  for (const cursor of input.cursors) tick(cursor.x, cursor.second ? palette.cursorB : palette.cursor, cursor.second);
  ctx.setLineDash([]);
  if (input.flag !== undefined && input.flag !== null) {
    const flagWidth = lineWidthFor(dpr, 2);
    ctx.strokeStyle = palette.flag;
    ctx.lineWidth = flagWidth;
    ctx.beginPath();
    const at = crisp(input.flag, dpr, flagWidth);
    ctx.moveTo(at, 0);
    ctx.lineTo(at, height);
    ctx.stroke();
  }
  ctx.restore();
}
