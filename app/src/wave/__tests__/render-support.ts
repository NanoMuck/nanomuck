/**
 * Helpers shared by the W3a render tests: a recording canvas context, palettes, frame inputs and a fake animation-frame
 * clock. Not a test file.
 */
import type { CanvasLike, DigitalDrawInput, DigitalRowDraw, FontSpec, FrameBase, Palette, PaintStyle } from "../render/contract";
import { PALETTE_KEYS } from "../render/contract";
import type { FrameEnv } from "../render/frame";
import type { Store } from "../model/types";

export interface Call {
  op: string;
  args: unknown[];
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  font: string;
  globalAlpha: number;
  textAlign: string;
  dash: number[];
}

/** Every method call, with the paint state at that moment, so a test can say "this stroke used the cursor colour and a dash". */
export class RecordingContext implements CanvasLike {
  calls: Call[] = [];
  fillStyle: PaintStyle = "";
  strokeStyle: PaintStyle = "";
  lineWidth = 1;
  font = "10px sans-serif";
  textAlign: CanvasTextAlign = "start";
  textBaseline: CanvasTextBaseline = "alphabetic";
  globalAlpha = 1;
  drawImage?: CanvasLike["drawImage"];
  private dash: number[] = [];
  private stack: { fillStyle: PaintStyle; strokeStyle: PaintStyle; lineWidth: number; font: string; globalAlpha: number; textAlign: CanvasTextAlign; dash: number[] }[] = [];

  constructor(options: { images?: boolean; glyph?: number } = {}) {
    this.glyph = options.glyph ?? 7;
    if (options.images) this.drawImage = (...args) => this.record("drawImage", [args[0] === undefined ? null : "image", ...args.slice(1)]);
  }

  readonly glyph: number;

  private record(op: string, args: unknown[]): void {
    this.calls.push({
      op, args, fillStyle: String(this.fillStyle), strokeStyle: String(this.strokeStyle), lineWidth: this.lineWidth, font: this.font,
      globalAlpha: this.globalAlpha, textAlign: this.textAlign, dash: this.dash.slice(),
    });
  }

  save(): void {
    this.stack.push({ fillStyle: this.fillStyle, strokeStyle: this.strokeStyle, lineWidth: this.lineWidth, font: this.font, globalAlpha: this.globalAlpha, textAlign: this.textAlign, dash: this.dash.slice() });
    this.record("save", []);
  }
  restore(): void {
    const top = this.stack.pop();
    if (top) { this.fillStyle = top.fillStyle; this.strokeStyle = top.strokeStyle; this.lineWidth = top.lineWidth; this.font = top.font; this.globalAlpha = top.globalAlpha; this.textAlign = top.textAlign; this.dash = top.dash; }
    this.record("restore", []);
  }
  beginPath(): void { this.record("beginPath", []); }
  closePath(): void { this.record("closePath", []); }
  moveTo(x: number, y: number): void { this.record("moveTo", [x, y]); }
  lineTo(x: number, y: number): void { this.record("lineTo", [x, y]); }
  rect(x: number, y: number, w: number, h: number): void { this.record("rect", [x, y, w, h]); }
  arc(x: number, y: number, r: number, a: number, b: number, ccw?: boolean): void { this.record("arc", [x, y, r, a, b, ccw]); }
  fill(): void { this.record("fill", []); }
  stroke(): void { this.record("stroke", []); }
  clip(): void { this.record("clip", []); }
  fillRect(x: number, y: number, w: number, h: number): void { this.record("fillRect", [x, y, w, h]); }
  strokeRect(x: number, y: number, w: number, h: number): void { this.record("strokeRect", [x, y, w, h]); }
  clearRect(x: number, y: number, w: number, h: number): void { this.record("clearRect", [x, y, w, h]); }
  fillText(text: string, x: number, y: number, maxWidth?: number): void { this.record("fillText", [text, x, y, maxWidth]); }
  measureText(text: string): { width: number } { return { width: text.length * this.glyph }; }
  setLineDash(segments: number[]): void { this.dash = segments.slice(); this.record("setLineDash", [segments.slice()]); }
  translate(x: number, y: number): void { this.record("translate", [x, y]); }
  scale(x: number, y: number): void { this.record("scale", [x, y]); }
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void { this.record("setTransform", [a, b, c, d, e, f]); }

  ops(op: string): Call[] { return this.calls.filter((call) => call.op === op); }
  texts(): string[] { return this.ops("fillText").map((call) => String(call.args[0])); }
}

/** What the browser rasterises: path construction is not counted, a fill or stroke of it is. */
export const PAINT_OPS = ["fill", "stroke", "fillRect", "strokeRect", "fillText", "drawImage"] as const;

export function paintCalls(ctx: RecordingContext): number {
  return ctx.calls.filter((call) => (PAINT_OPS as readonly string[]).includes(call.op)).length;
}

export function testPalette(tag: string): Palette {
  const palette = {} as { -readonly [K in keyof Palette]: string };
  for (const key of PALETTE_KEYS) palette[key] = `${tag}:${key}`;
  return palette;
}

export const FONT: FontSpec = { ui: "UiFace", mono: "MonoFace", size: 13 };

export function frameBase(width: number, height: number, tag = "dark", dpr = 1, forcedColors = false): FrameBase {
  return { width, height, dpr, palette: testPalette(tag), font: FONT, forcedColors };
}

export function digitalInput(rows: DigitalRowDraw[], width = 400, height = 200, tag = "dark", grid: number[] = []): DigitalDrawInput {
  return { ...frameBase(width, height, tag), layer: "digital", rows, grid };
}

/** A manually driven `requestAnimationFrame`. */
export function fakeFrames(): { env: FrameEnv; flush(time?: number): number; readonly queued: number; cancelled: number } {
  let next = 1;
  let queue = new Map<number, (time: number) => void>();
  const state = { cancelled: 0 };
  return {
    env: {
      requestFrame(callback) { const id = next++; queue.set(id, callback); return id; },
      cancelFrame(id) { if (queue.delete(id)) state.cancelled++; },
      now: () => 0,
    },
    flush(time = 16) {
      const batch = queue;
      queue = new Map();
      for (const callback of batch.values()) callback(time);
      return batch.size;
    },
    get queued() { return queue.size; },
    get cancelled() { return state.cancelled; },
  };
}

/** A scalar change list from `(time, state)` pairs: one timestamp per change, in order. */
export function scalarStore(changes: [time: number, state: number][]): { times: Float64Array; store: Store; endTime: number } {
  const times = Float64Array.from(changes.map(([t]) => t));
  const ts = Uint32Array.from(changes.map((_, i) => i));
  const state = Uint8Array.from(changes.map(([, s]) => s));
  return { times, store: { kind: "bit", n: changes.length, ts, state }, endTime: times[times.length - 1] ?? 0 };
}
