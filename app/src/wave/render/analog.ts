/**
 * The analog layer (AXS-02, AXS-10, ACC-01; docs/WAVEFORM_V2.md 5.6): lanes with their grid, y labels and captions, traces as
 * samples or as a min-max envelope per pixel column, line styles and sample markers as the non-colour channel, direct labels
 * stacked so that none covers another (each on its own patch of lane background, over every trace of the lane),
 * and the cursor dots (filled on a sample, hollow when interpolated, MRK-08). Pure in `(ctx, input)`.
 */
import { TRACE_KEYS, type AnalogDrawInput, type AnalogTraceDraw, type CanvasLike, type Palette } from "./contract";

/** Solid, dashed, dotted, dash-dot, long dash, dot-dot-dash. */
export const DASHES: readonly (readonly number[])[] = [[], [6, 4], [2, 3], [8, 3, 2, 3], [12, 5], [8, 3, 2, 3, 2, 3]];
/** The height of the caption line at the top left of a lane. */
const CAPTION_PX = 16;

export const traceColor = (palette: Palette, color: number, forced: boolean): string =>
  forced ? palette.text : palette[TRACE_KEYS[(color - 1) % TRACE_KEYS.length]!];

function line(ctx: CanvasLike, x0: number, y0: number, x1: number, y1: number): void {
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

/** Circle, square, triangle, diamond, cross. */
export function drawMarker(ctx: CanvasLike, kind: number, x: number, y: number): void {
  const r = 3;
  if (kind === 1) { ctx.strokeRect(x - r + 0.5, y - r + 0.5, 2 * r - 1, 2 * r - 1); return; }
  ctx.beginPath();
  if (kind === 0) ctx.arc(x, y, r - 0.5, 0, 2 * Math.PI);
  else if (kind === 2) { ctx.moveTo(x, y - r); ctx.lineTo(x + r, y + r); ctx.lineTo(x - r, y + r); ctx.closePath(); }
  else if (kind === 3) { ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); ctx.closePath(); }
  else { ctx.moveTo(x - r, y - r); ctx.lineTo(x + r, y + r); ctx.moveTo(x + r, y - r); ctx.lineTo(x - r, y + r); }
  ctx.stroke();
}

/** Draws the polyline (a NaN lifts the pen) or the envelope zigzag; returns the number of points. */
function drawTrace(ctx: CanvasLike, trace: AnalogTraceDraw): number {
  const p = trace.points;
  ctx.beginPath();
  if (trace.line) {
    let down = false;
    for (let i = 0; i < p.length; i += 2) {
      if (p[i + 1] !== p[i + 1]) { down = false; continue; }
      if (down) ctx.lineTo(p[i]!, p[i + 1]!); else ctx.moveTo(p[i]!, p[i + 1]!);
      down = true;
    }
  } else {
    for (let i = 0; i < p.length; i += 3) {
      if (i === 0) ctx.moveTo(p[i]!, p[i + 1]!); else ctx.lineTo(p[i]!, p[i + 1]!);
      ctx.lineTo(p[i]!, p[i + 2]!);
    }
  }
  ctx.stroke();
  return p.length / (trace.line ? 2 : 3);
}

export interface AnalogDrawStats { lanes: number; traces: number; points: number }

/** The width of a trace line in CSS px: the selected trace is thicker. */
export const LINE_WIDTH = 1.5;
export const SELECTED_LINE_WIDTH = 2.25;

/** Where a direct label wants to stand: its horizontal extent and its bottom edge. */
export interface LabelWant { left: number; right: number; bottom: number }

/**
 * The bottom edge of every label, so that no two cover one another: each stays where it wants to be while that place is free,
 * else it moves down below the one above it, and the labels that then run over the bottom move up again. A label that finds
 * no room under `top` is left out (`null`).
 */
export function stackLabels(wants: readonly LabelWant[], top: number, bottom: number, height: number): (number | null)[] {
  const order = wants.map((_, i) => i).sort((a, b) => wants[a]!.bottom - wants[b]!.bottom || a - b);
  const beside = (a: number, b: number): boolean => wants[a]!.left < wants[b]!.right + 2 && wants[b]!.left < wants[a]!.right + 2;
  const at: (number | null)[] = wants.map(() => null);
  order.forEach((i, k) => {
    let y = Math.max(top + height, wants[i]!.bottom);
    for (const j of order.slice(0, k)) if (beside(i, j) && Math.abs(y - at[j]!) < height) y = at[j]! + height;
    at[i] = y;
  });
  for (let k = order.length - 1; k >= 0; k--) {
    const i = order[k]!;
    let y = Math.min(at[i]!, bottom);
    for (const j of order.slice(k + 1).reverse()) {
      const other = at[j];
      if (other !== null && other !== undefined && beside(i, j) && Math.abs(other - y) < height) y = other - height;
    }
    at[i] = y < top + height ? null : y;
  }
  return at;
}

/** The min-max band across overlaid runs: along the first y of each triple, back along the second. */
function drawBand(ctx: CanvasLike, points: readonly number[], color: string): number {
  if (points.length < 6) return 0;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(points[0]!, points[1]!);
  for (let i = 3; i < points.length; i += 3) ctx.lineTo(points[i]!, points[i + 1]!);
  for (let i = points.length - 3; i >= 0; i -= 3) ctx.lineTo(points[i]!, points[i + 2]!);
  ctx.closePath();
  ctx.fill();
  return points.length / 3;
}

export function drawAnalog(ctx: CanvasLike, input: AnalogDrawInput): AnalogDrawStats {
  const { width, height, palette, font, forcedColors } = input;
  const gutter = input.gutter ?? 0;
  const stats: AnalogDrawStats = { lanes: 0, traces: 0, points: 0 };
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, width, height);
  ctx.font = `${font.size - 1}px ${font.mono}`;
  for (const lane of input.lanes) {
    stats.lanes++;
    const bottom = lane.y + lane.h;
    if (lane.alt) { ctx.fillStyle = palette.rowAlt; ctx.fillRect(0, lane.y, width, lane.h); }
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    ctx.strokeStyle = palette.grid;
    for (const x of input.grid) line(ctx, x, lane.y, x, bottom);
    for (const tick of lane.ticks) if (tick.major) line(ctx, gutter, tick.x, width, tick.x);
    ctx.strokeStyle = palette.laneSep;
    line(ctx, 0, bottom - 0.5, width, bottom - 0.5);
    ctx.fillStyle = palette.textMuted;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    // A label that would run into the caption at the top left is left out.
    const captionRight = lane.caption === undefined || lane.caption === "logic" ? 0 : 10 + ctx.measureText(lane.caption).width;
    for (const tick of lane.ticks) {
      if (tick.label === undefined || (tick.x - lane.y < CAPTION_PX && gutter - 6 - ctx.measureText(tick.label).width < captionRight)) continue;
      ctx.fillText(tick.label, gutter - 6, Math.max(lane.y + 7, Math.min(tick.x, bottom - 7)), gutter - 8);
    }
    ctx.fillStyle = palette.text;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    if (lane.caption !== undefined && lane.caption !== "logic") ctx.fillText(lane.caption, 6, lane.y + 2, gutter - 8);
    if (lane.selected) { ctx.fillStyle = palette.focus; ctx.fillRect(0, lane.y, 3, lane.h - 1); }
    ctx.save();
    ctx.beginPath();
    ctx.rect(gutter, lane.y, width - gutter, lane.h);
    ctx.clip();
    const labels: (LabelWant & { text: string; color: string })[] = [];
    lane.traces.forEach((trace, k) => {
      stats.traces++;
      const color = traceColor(palette, trace.color, forcedColors);
      ctx.strokeStyle = color;
      ctx.lineWidth = trace.width ?? (trace.selected ? SELECTED_LINE_WIDTH : LINE_WIDTH);
      ctx.globalAlpha = trace.alpha ?? 1;
      if (trace.fill) { stats.points += drawBand(ctx, trace.points, color); ctx.globalAlpha = 1; return; }
      ctx.setLineDash([...DASHES[trace.dash % DASHES.length]!]);
      stats.points += drawTrace(ctx, trace);
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      if (trace.line && trace.marker >= 0) {
        ctx.lineWidth = 1;
        for (let i = 0; i < trace.points.length; i += 2) if (trace.points[i + 1] === trace.points[i + 1]) drawMarker(ctx, trace.marker, trace.points[i]!, trace.points[i + 1]!);
      }
      if (trace.label === undefined) return;
      if (lane.caption === "logic") {
        ctx.fillStyle = palette.textMuted;
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        ctx.fillText(trace.label, gutter + 4, lane.y + k * (lane.h / lane.traces.length) + 2);
        return;
      }
      // The label sits just above the last point of the trace, kept inside the lane.
      const step = trace.line ? 2 : 3;
      for (let i = trace.points.length - step; i >= 0; i -= step) {
        const x = trace.points[i]!, y = trace.points[i + step - 1]!;
        if (y !== y || x > width + 1) continue;
        const right = Math.min(x, width - 4);
        labels.push({ text: trace.label, color, left: right - ctx.measureText(trace.label).width, right, bottom: Math.min(y - 3, bottom - 3) });
        break;
      }
    });
    // The labels go over every trace of the lane, stacked so that each can be read.
    const places = stackLabels(labels, lane.y + 2, bottom - 3, font.size);
    labels.forEach((label, i) => {
      const y = places[i];
      if (y === null || y === undefined) return;
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = lane.alt ? palette.rowAlt : palette.bg;
      ctx.fillRect(label.left - 2, y - font.size, label.right - label.left + 4, font.size);
      ctx.globalAlpha = 1;
      ctx.fillStyle = label.color;
      ctx.textAlign = "right";
      ctx.textBaseline = "bottom";
      ctx.fillText(label.text, label.right, y);
    });
    ctx.restore();
  }
  return stats;
}

export interface CursorDot { x: number; y: number; hollow: boolean; color: number }

export function drawCursorDots(ctx: CanvasLike, dots: readonly CursorDot[], palette: Palette, forced = false): void {
  for (const dot of dots) {
    const color = traceColor(palette, dot.color, forced);
    ctx.beginPath();
    ctx.arc(dot.x, dot.y, 3.5, 0, 2 * Math.PI);
    ctx.fillStyle = dot.hollow ? palette.bg : color;
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
}
