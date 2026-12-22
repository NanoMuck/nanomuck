/**
 * FIX2, the analog plot (item 1 of the second independent look, at 1184264): the labels at the right end of the traces and
 * of the measurement levels were drawn over one another, a level lay on top of the trace it marks, thin traces were hard to
 * see and the cursor flags touched the ruler labels. Each test fails on that commit. e2e/wave-fix2.spec.ts looks at the
 * result in a browser.
 */
import { describe, expect, it } from "vitest";
import { LINE_WIDTH, SELECTED_LINE_WIDTH, drawAnalog, stackLabels } from "../render/analog";
import type { AnalogDrawInput, AnalogTraceDraw } from "../render/contract";
import { drawOverlay } from "../render/overlay";
import { drawRuler } from "../render/ruler";
import { guideExtension } from "../ui/analog/measure/guides";
import type { FrameView, LaneBox } from "../ui/analog/plot";
import { FLAG_TOP, RULER_HEIGHT, rulerFontSize } from "../view/layout";
import { overlayInput } from "../view/markers";
import { RecordingContext, frameBase } from "./render-support";

const trace = (label: string, color: number, y: number, more: Partial<AnalogTraceDraw> = {}): AnalogTraceDraw =>
  ({ points: [72, 200, 400, y], line: true, color, dash: 0, marker: -1, label, ...more });

/** One lane from y 28 to 228 whose traces and level all end at the same height, as v(in), v(out) and "top" do. */
function drawLane(traces: AnalogTraceDraw[]) {
  const ctx = new RecordingContext();
  const base = frameBase(404, 260);
  const input = { ...base, layer: "analog", gutter: 72, grid: [], lanes: [{ y: 28, h: 200, ticks: [], traces, caption: "V", alt: false }] } as AnalogDrawInput;
  drawAnalog(ctx, input);
  return { ctx, base };
}

describe("FIX2-1 the analog plot can be read", () => {
  it("FIX2-1 the labels at the right end never cover one another and stay in their lane", () => {
    const { ctx, base } = drawLane([trace("top", 2, 100, { dash: 2 }), trace("v(in)", 1, 100), trace("v(out)", 2, 101), trace("90 %", 2, 108, { dash: 2 })]);
    const at = new Map(ctx.ops("fillText").map((call) => [String(call.args[0]), call.args[2] as number]));
    const bottoms = ["top", "v(in)", "v(out)", "90 %"].map((name) => at.get(name)!);
    bottoms.forEach((bottom) => {
      expect(bottom).toBeLessThanOrEqual(228);
      expect(bottom - base.font.size).toBeGreaterThanOrEqual(28);
    });
    const sorted = [...bottoms].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i++) expect(sorted[i]! - sorted[i - 1]!).toBeGreaterThanOrEqual(base.font.size);
  });

  it("FIX2-1 every label stands on its own patch of lane background, drawn after all the lines", () => {
    const { ctx, base } = drawLane([trace("v(in)", 1, 100), trace("v(out)", 2, 100)]);
    const firstText = ctx.calls.findIndex((call) => call.op === "fillText" && call.args[0] === "v(in)");
    const lastStroke = ctx.calls.map((call) => call.op).lastIndexOf("stroke");
    expect(firstText).toBeGreaterThan(lastStroke);
    const patches = ctx.calls.filter((call) => call.op === "fillRect" && call.fillStyle === base.palette.bg && (call.args[3] as number) === base.font.size);
    expect(patches).toHaveLength(2);
  });

  it("FIX2-1 stackLabels keeps a free label where it wants to be, moves colliding ones apart and drops what cannot fit", () => {
    const want = (bottom: number, left = 100) => ({ left, right: left + 40, bottom });
    expect(stackLabels([want(50), want(120)], 0, 200, 13)).toEqual([50, 120]);
    expect(stackLabels([want(50), want(50, 300)], 0, 200, 13)).toEqual([50, 50]);
    expect(stackLabels([want(50), want(52), want(51)], 0, 200, 13)).toEqual([50, 76, 63]);
    // At the bottom edge the stack grows upwards.
    expect(stackLabels([want(199), want(199)], 0, 200, 13)).toEqual([187, 200]);
    // Three labels in room for two: one is left out rather than printed over another.
    const tight = stackLabels([want(20), want(20), want(20)], 0, 26, 13);
    expect(tight.filter((y) => y === null)).toHaveLength(1);
    expect(tight.filter((y) => y !== null).sort((a, b) => a! - b!)).toEqual([13, 26]);
  });

  it("FIX2-1 a trace line is at least 1.5 px wide, the selected one wider", () => {
    const { ctx, base } = drawLane([trace("v(in)", 1, 100), trace("v(out)", 2, 150, { selected: true })]);
    const widths = ctx.ops("stroke").filter((call) => call.strokeStyle === base.palette.trace1 || call.strokeStyle === base.palette.trace2).map((call) => call.lineWidth);
    expect(widths).toEqual([LINE_WIDTH, SELECTED_LINE_WIDTH]);
    expect(LINE_WIDTH).toBeGreaterThanOrEqual(1.5);
    expect(SELECTED_LINE_WIDTH).toBeGreaterThan(LINE_WIDTH);
  });

  it("FIX2-1 a measurement level is a thin line under the traces, so it cannot hide the trace that lies on it", () => {
    const guides = guideExtension([{ trace: "v(out)", value: 1, label: "top" }])!;
    expect(guides.over).toBeUndefined();
    const box = { scale: { mode: "lin", abs: false }, traces: [{ name: "v(out)", role: "v", color: 2 }] } as unknown as LaneBox;
    const [line] = guides.under!(box, { width: 404 } as FrameView, { y: 28, height: 200, range: [0, 2] });
    expect(line).toMatchObject({ label: "top", width: 1, color: 2 });
  });

  it("FIX2-1 the ruler labels and the cursor flags keep bands of their own with a gap between them", () => {
    const base = frameBase(800, 200);
    const size = rulerFontSize(base.font.size);
    const ruler = new RecordingContext();
    drawRuler(ruler, { ...base, height: RULER_HEIGHT, layer: "ruler", ticks: [{ x: 780, label: "450", major: true }], unit: "µs" });
    expect(ruler.ops("fillText").length).toBeGreaterThan(0);
    // Half the font below the middle, and a pixel and a half for what hangs below it (the leg of the micro sign).
    for (const call of ruler.ops("fillText")) expect((call.args[2] as number) + size / 2 + 1.5).toBeLessThanOrEqual(FLAG_TOP);
    const flags = new RecordingContext();
    drawOverlay(flags, overlayInput({ base, view: { from: 0, to: 500 }, timescale: { count: 1, unit: "us" }, cursors: { a: 1, b: 499, active: "b", snap: false }, markers: [] }));
    for (const call of flags.ops("fillRect")) expect(call.args[1] as number).toBeGreaterThanOrEqual(FLAG_TOP);
    for (const call of flags.ops("fillText")) {
      expect(call.font.startsWith(`${size}px`)).toBe(true);
      expect(size).toBeLessThanOrEqual(RULER_HEIGHT - FLAG_TOP - 1);
    }
  });
});
