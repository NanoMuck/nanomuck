/**
 * The time ruler (NAV-05; docs/WAVEFORM_V2.md 3.1, 5.6): ticks at 1, 2 or 5 times a power of ten at least 80 px apart, labels
 * that never overlap, one unit for the whole ruler (the unit in which the major labels read between 1 and 999) and six
 * significant digits, or as many as the step needs. A file whose `$timescale` is `100 fs` reads in real units; a file with none reads `ticks`.
 *
 * `buildRuler` turns a time range into marks (the tick math is `view/ticks.ts`'s), `layoutRuler` decides which labels fit and
 * where (the same function serves the drawing and the tests, with the canvas's text metrics or a fixed width per glyph), and
 * `drawRuler` paints the band. A log axis (the analog frequency plot) reuses all three: each label carries its own prefix
 * and the ruler has no common unit.
 */
import type { CanvasLike, RulerDrawInput, TickMark } from "./contract";
import { hasRealUnit, secondsPerTick } from "../model/time";
import type { TimeScale } from "../model/types";
import { niceTicks, type TickSet } from "../view/ticks";
import { FLAG_TOP, crisp, lineWidthFor, rulerFontSize } from "../view/layout";
import type { TimeRange } from "../view/viewport";

export interface RulerOptions {
  range: TimeRange;
  widthPx: number;
  /** A digital trace: the range is in ticks of this timescale. Omit for an analog x axis. */
  timescale?: TimeScale;
  /** The base unit of an analog x axis (`s`, `Hz`, `V`, ``); ignored when `timescale` is given. */
  unit?: string;
  scale?: "lin" | "log";
  /** Width of a label in px (the canvas's text metrics); default 7 px per character. */
  measure?: (text: string) => number;
  minSpacingPx?: number;
}

export interface BuiltRuler {
  ticks: TickMark[];
  /** The one unit of the ruler (`ns`, `ticks`); empty for a log axis. */
  unit: string;
  /** x of the vertical grid lines: the major ticks. */
  grid: number[];
  set: TickSet;
}

export function buildRuler(options: RulerOptions): BuiltRuler {
  const { timescale } = options;
  const real = timescale !== undefined && hasRealUnit(timescale);
  const perTick = real ? secondsPerTick(timescale!) : 1;
  const baseUnit = real ? "s" : timescale ? "" : options.unit ?? "";
  const set = niceTicks({
    min: options.range.from * perTick, max: options.range.to * perTick, widthPx: options.widthPx, unit: baseUnit,
    scale: options.scale, minSpacingPx: options.minSpacingPx ?? 80, measure: options.measure,
  });
  const log = set.scale === "log";
  const ticks: TickMark[] = set.ticks.map((tick) => ({ x: tick.px, label: tick.text === "" ? undefined : log ? tick.text : tick.bare, major: tick.major }));
  return {
    ticks,
    unit: log ? "" : timescale && !real ? "ticks" : set.unit,
    grid: ticks.filter((t) => t.major).map((t) => t.x),
    set,
  };
}

export interface RulerLabel {
  text: string;
  /** The label's centre and its box. */
  x: number;
  left: number;
  right: number;
}

export interface RulerLayout {
  labels: RulerLabel[];
  /** The unit drawn once at the right end of the ruler; null when there is none or the last label carries it. */
  unit: { text: string; left: number; right: number } | null;
}

/** Space kept between neighbouring labels, and at the ends of the band. */
export const LABEL_GAP = 6;
const EDGE = 3;

/**
 * Which labels the ruler shows and where: centred on their ticks, moved inside the band at the ends, in tick order, and a
 * label that would touch the one before it or the unit tag is left out (its tick stays). So labels never overlap whatever the
 * zoom or the font. Where the unit tag would hide the last number, that number takes the unit with it (`30 ms`).
 */
export function layoutRuler(ticks: readonly TickMark[], unit: string, width: number, measure: (text: string) => number): RulerLayout {
  const tag = unit === "" ? null : { text: unit, w: measure(unit) };
  const tagLeft = tag ? width - EDGE - tag.w : width;
  const labels: RulerLabel[] = [];
  const box = (tick: TickMark, text: string): RulerLabel => {
    const w = measure(text);
    const x = Math.min(Math.max(tick.x, EDGE + w / 2), width - EDGE - w / 2);
    return { text, x, left: x - w / 2, right: x + w / 2 };
  };
  const named = ticks.filter((tick) => tick.label !== undefined && tick.label !== "");
  let previousRight = Number.NEGATIVE_INFINITY;
  let carried = false;
  named.forEach((tick, i) => {
    let label = box(tick, tick.label!);
    const hidden = tag !== null && label.right > tagLeft - LABEL_GAP;
    if (hidden) label = box(tick, `${tick.label} ${tag.text}`);
    if ((hidden && i < named.length - 1) || label.left < previousRight + LABEL_GAP || label.left < 0 || label.right > width) return;
    labels.push(label);
    previousRight = label.right;
    carried = hidden;
  });
  return { labels, unit: tag && !carried ? { text: tag.text, left: tagLeft, right: width - EDGE } : null };
}

export function drawRuler(ctx: CanvasLike, input: RulerDrawInput): RulerLayout {
  const { width, height, dpr, palette, font } = input;
  const hair = lineWidthFor(dpr);
  const mono = `${rulerFontSize(font.size)}px ${font.mono}`;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, height);
  ctx.clip();
  ctx.fillStyle = palette.ruler;
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = palette.laneSep;
  ctx.lineWidth = hair;
  ctx.setLineDash([]);
  const edge = crisp(height - hair, dpr, hair);
  ctx.beginPath();
  ctx.moveTo(0, edge);
  ctx.lineTo(width, edge);
  ctx.stroke();

  // Tick marks: major ones taller.
  ctx.strokeStyle = palette.textMuted;
  ctx.beginPath();
  for (const tick of input.ticks) {
    const x = crisp(tick.x, dpr, hair);
    ctx.moveTo(x, height - (tick.major ? 8 : 4));
    ctx.lineTo(x, height - hair);
  }
  ctx.stroke();

  ctx.font = mono;
  const measure = (text: string): number => ctx.measureText(text).width;
  const layout = layoutRuler(input.ticks, input.unit, width, measure);
  ctx.fillStyle = palette.text;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const labelY = Math.min((height - 8) / 2, (FLAG_TOP - 1) / 2);
  for (const label of layout.labels) ctx.fillText(label.text, label.x, labelY);
  if (layout.unit) {
    ctx.font = `${rulerFontSize(font.size)}px ${font.ui}`;
    ctx.fillStyle = palette.textMuted;
    ctx.textAlign = "right";
    ctx.fillText(layout.unit.text, layout.unit.right, labelY);
  }
  ctx.restore();
  return layout;
}
