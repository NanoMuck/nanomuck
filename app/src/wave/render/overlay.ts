/**
 * The overlay layer: cursors, named markers, the failure flag, the hover guide and the selection box (MRK-01, MRK-02, MRK-03;
 * docs/WAVEFORM_V2.md 4.3, 5.6). It is its own transparent canvas stacked over the waveform, so a pointer move redraws this
 * and nothing else.
 *
 *  - The active cursor is a solid line, the other cursor dashed; the second cursor (B) has its own colour. Their flags carry
 *    the letter and the time: filled for the active cursor, outlined for the other, so the difference is not colour alone.
 *  - A marker is a dash-dot line with its name in a tag.
 *  - The failure flag is a 2 px line with a triangle head and its name.
 *  - All flags sit in the lower band of the ruler (below `FLAG_TOP`), under the tick labels, and move aside rather than
 *    cover one another; the cursor flags are placed first.
 * Colours come from `input.palette`; nothing here names one.
 */
import type { CanvasLike, OverlayDrawInput } from "./contract";
import { FLAG_TOP, RULER_HEIGHT, crisp, lineWidthFor, rulerFontSize } from "../view/layout";

const TAG_PAD = 4;
const FLAG_HEIGHT = RULER_HEIGHT - FLAG_TOP - 1;

interface Span { left: number; right: number }

function clampBox(left: number, width: number, total: number): number {
  return Math.max(0, Math.min(left, total - width));
}

/**
 * The left edge for a flag of `width` that wants to stand at `want`: there when it is free, else the nearest free place
 * beside a flag already placed; with no free place it stays where it wanted to be. The place is added to `taken`.
 */
export function placeFlag(want: number, width: number, total: number, taken: Span[]): number {
  const free = (left: number): boolean => taken.every((span) => left >= span.right + 1 || left + width <= span.left - 1);
  let left = clampBox(want, width, total);
  if (!free(left)) {
    const beside = taken.flatMap((span) => [span.right + 2, span.left - width - 2]).filter((at) => at >= 0 && at + width <= total && free(at));
    beside.sort((a, b) => Math.abs(a - want) - Math.abs(b - want));
    left = beside[0] ?? left;
  }
  taken.push({ left, right: left + width });
  return left;
}

export function drawOverlay(ctx: CanvasLike, input: OverlayDrawInput): void {
  const { width, height, dpr, palette, font } = input;
  const hair = lineWidthFor(dpr);
  const mono = `${rulerFontSize(font.size)}px ${font.mono}`;
  const ui = `${rulerFontSize(font.size)}px ${font.ui}`;
  ctx.clearRect(0, 0, width, height);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, height);
  ctx.clip();
  ctx.lineWidth = hair;
  ctx.setLineDash([]);
  ctx.textBaseline = "middle";

  if (input.selection) {
    const x = Math.min(input.selection.x0, input.selection.x1);
    const y = Math.min(input.selection.y0, input.selection.y1);
    const w = Math.abs(input.selection.x1 - input.selection.x0);
    const h = Math.abs(input.selection.y1 - input.selection.y0);
    if (!input.forcedColors) {
      ctx.fillStyle = palette.select;
      ctx.globalAlpha = 0.5;
      ctx.fillRect(x, y, w, h);
      ctx.globalAlpha = 1;
    }
    ctx.strokeStyle = palette.focus;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(crisp(x, dpr, hair), crisp(y, dpr, hair), w, h);
    ctx.setLineDash([]);
  }

  if (input.hover) {
    ctx.strokeStyle = palette.textMuted;
    ctx.beginPath();
    const x = crisp(input.hover.x, dpr, hair);
    ctx.moveTo(x, RULER_HEIGHT);
    ctx.lineTo(x, height);
    ctx.stroke();
  }

  // The cursor flags take their places first; the marker and failure tags move aside for them.
  const taken: Span[] = [];
  ctx.font = mono;
  const cursorFlags = input.cursors.map((cursor) => {
    if (cursor.label === "") return null;
    const w = ctx.measureText(cursor.label).width + 2 * TAG_PAD;
    return { w, left: placeFlag(cursor.x - w / 2, w, width, taken) };
  });

  // Markers: dash-dot lines under the ruler, their names in tags on it.
  ctx.strokeStyle = palette.marker;
  ctx.setLineDash([6, 2, 1, 2]);
  ctx.beginPath();
  for (const marker of input.markers) {
    if (marker.flag) continue;
    const x = crisp(marker.x, dpr, hair);
    ctx.moveTo(x, RULER_HEIGHT);
    ctx.lineTo(x, height);
  }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.font = ui;
  ctx.textAlign = "left";
  for (const marker of input.markers) {
    if (marker.flag || marker.name === "") continue;
    const w = ctx.measureText(marker.name).width + 2 * TAG_PAD;
    const left = placeFlag(marker.x + 2, w, width, taken);
    ctx.fillStyle = palette.ruler;
    ctx.fillRect(left, FLAG_TOP, w, FLAG_HEIGHT);
    ctx.strokeStyle = palette.marker;
    ctx.strokeRect(crisp(left, dpr, hair), crisp(FLAG_TOP, dpr, hair), w, FLAG_HEIGHT);
    ctx.fillStyle = palette.marker;
    ctx.fillText(marker.name, left + TAG_PAD, FLAG_TOP + FLAG_HEIGHT / 2);
  }

  // The failure flag: 2 px line, triangle head, name.
  const flagWidth = lineWidthFor(dpr, 2);
  for (const flag of input.markers) {
    if (!flag.flag) continue;
    const x = crisp(flag.x, dpr, flagWidth);
    ctx.strokeStyle = palette.flag;
    ctx.fillStyle = palette.flag;
    ctx.lineWidth = flagWidth;
    ctx.beginPath();
    ctx.moveTo(x, FLAG_TOP);
    ctx.lineTo(x, height);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x, FLAG_TOP);
    ctx.lineTo(x + 11, FLAG_TOP + FLAG_HEIGHT / 2);
    ctx.lineTo(x, FLAG_TOP + FLAG_HEIGHT);
    ctx.closePath();
    ctx.fill();
    if (flag.name !== "") {
      ctx.font = ui;
      ctx.textAlign = "left";
      const w = ctx.measureText(flag.name).width + 2 * TAG_PAD;
      const left = placeFlag(x + 14, w, width, taken);
      ctx.fillStyle = palette.ruler;
      ctx.fillRect(left, FLAG_TOP, w, FLAG_HEIGHT);
      ctx.strokeStyle = palette.flag;
      ctx.lineWidth = hair;
      ctx.strokeRect(crisp(left, dpr, hair), crisp(FLAG_TOP, dpr, hair), w, FLAG_HEIGHT);
      ctx.fillStyle = palette.flag;
      ctx.fillText(flag.name, left + TAG_PAD, FLAG_TOP + FLAG_HEIGHT / 2);
    }
    ctx.lineWidth = hair;
  }

  // Cursors on top: solid when active, dashed otherwise; B has its own colour; the flag says which cursor and when.
  ctx.font = mono;
  for (const [index, cursor] of input.cursors.entries()) {
    const color = cursor.second ? palette.cursorB : palette.cursor;
    const x = crisp(cursor.x, dpr, hair);
    ctx.strokeStyle = color;
    ctx.lineWidth = hair;
    ctx.setLineDash(cursor.active ? [] : [4, 3]);
    ctx.beginPath();
    ctx.moveTo(x, FLAG_TOP);
    ctx.lineTo(x, height);
    ctx.stroke();
    ctx.setLineDash([]);
    const placed = cursorFlags[index];
    if (!placed) continue;
    const { left, w } = placed;
    if (cursor.active) {
      ctx.fillStyle = color;
      ctx.fillRect(left, FLAG_TOP, w, FLAG_HEIGHT);
      ctx.fillStyle = palette.bg;
    } else {
      ctx.fillStyle = palette.ruler;
      ctx.fillRect(left, FLAG_TOP, w, FLAG_HEIGHT);
      ctx.strokeStyle = color;
      ctx.strokeRect(crisp(left, dpr, hair), crisp(FLAG_TOP, dpr, hair), w, FLAG_HEIGHT);
      ctx.fillStyle = palette.text;
    }
    ctx.textAlign = "center";
    ctx.fillText(cursor.label, left + w / 2, FLAG_TOP + FLAG_HEIGHT / 2);
  }
  ctx.restore();
}
