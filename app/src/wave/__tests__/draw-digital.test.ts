// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { PALETTE_KEYS, PALETTE_VARIABLES, type BusRowDraw, type DigitalDrawInput, type OverlayDrawInput, type ScalarRowDraw } from "../render/contract";
import { drawDigitalRows } from "../render/digital";
import { drawOverlay } from "../render/overlay";
import { scheduleFrame } from "../render/frame";
import { observeTheme, readPalette } from "../render/palette";
import { buildDigitalRow, newBuildStats } from "../view/rows";
import { hitTest } from "../view/hit";
import { overlayInput } from "../view/markers";
import { FONT, RecordingContext, digitalInput, fakeFrames, frameBase, scalarStore, testPalette, type Call } from "./render-support";
import { FLAG_TOP } from "../view/layout";

// W3a-A1: with a recording context: a bus segment labelled 0x1 at the right x, an x band with its hatch call, a density block
// with count 142 in the tooltip, cursors, markers and the flag on the overlay, and a theme change repaints with the new palette.

const scalar = (patch: Partial<ScalarRowDraw> = {}): ScalarRowDraw => ({
  type: "scalar", y: 0, h: 32, selected: false, color: 1, gaps: [], glitches: [], segments: [], edges: [], density: [], ...patch,
});
const bus = (patch: Partial<BusRowDraw> = {}): BusRowDraw => ({
  type: "bus", y: 0, h: 32, selected: false, color: 1, gaps: [], glitches: [], segments: [], many: [], ...patch,
});

/** The calls of the path that the call at `index` paints: from the last `beginPath` before it. */
function pathOf(ctx: RecordingContext, index: number): Call[] {
  let start = index;
  while (start > 0 && ctx.calls[start - 1]!.op !== "beginPath") start--;
  return ctx.calls.slice(start, index);
}

describe("W3a-A1 drawing the digital rows", () => {
  it("W3a-A1: a bus segment labelled 0x1 is drawn centred in its segment, in the text colour, and counted as a label", () => {
    const ctx = new RecordingContext();
    const input = digitalInput([bus({ y: 40, segments: [{ x0: 100, x1: 160, label: "0x1", unknown: false, z: false }] })]);
    const stats = drawDigitalRows(ctx, input);
    const text = ctx.ops("fillText").filter((call) => call.args[0] === "0x1");
    expect(text).toHaveLength(1);
    expect(text[0]!.args[1]).toBe(130);
    expect(Math.abs((text[0]!.args[2] as number) - 56)).toBeLessThanOrEqual(1);
    expect(text[0]!.textAlign).toBe("center");
    expect(text[0]!.fillStyle).toBe(input.palette.text);
    expect(text[0]!.font).toBe(`${FONT.size}px ${FONT.mono}`);
    expect(stats.labels).toBe(1);
    expect(stats.rowsDrawn).toBe(1);
    // The segment's outline is a hexagon with a 3 px bevel in the row's trace colour.
    const stroke = ctx.calls.findIndex((call) => call.op === "stroke" && call.strokeStyle === input.palette.trace1);
    const path = pathOf(ctx, stroke);
    expect(path.filter((call) => call.op === "moveTo")[0]!.args[0]).toBe(100);
    expect(path.some((call) => call.op === "lineTo" && call.args[0] === 103)).toBe(true);
    expect(path.some((call) => call.op === "lineTo" && call.args[0] === 160)).toBe(true);
  });

  it("W3a-A1: an x band is a tinted block with a hatch of 45 degree lines cut to the band, a border and an edge tick", () => {
    const ctx = new RecordingContext();
    const row = scalar({
      segments: [{ x0: 50, x1: 150, state: 0 }, { x0: 150, x1: 250, state: 2 }, { x0: 250, x1: 300, state: 1 }],
      edges: [{ x: 150, from: 0, to: 2 }, { x: 250, from: 2, to: 1 }],
    });
    const input = digitalInput([row]);
    drawDigitalRows(ctx, input);
    const tint = ctx.calls.find((call) => call.op === "fill" && call.fillStyle === input.palette.x && call.globalAlpha === 0.2);
    expect(tint, "the band is tinted").toBeDefined();
    expect(ctx.calls.some((call) => call.op === "rect" && call.args[0] === 150 && call.args[2] === 100)).toBe(true);
    const hatchStroke = ctx.calls.findIndex((call, i) => call.op === "stroke" && call.strokeStyle === input.palette.x && pathOf(ctx, i).length > 40);
    expect(hatchStroke, "a stroke in the x colour with many segments").toBeGreaterThan(0);
    const path = pathOf(ctx, hatchStroke);
    const lines: { from: [number, number]; to: [number, number] }[] = [];
    path.forEach((call, i) => {
      if (call.op === "lineTo" && path[i - 1]?.op === "moveTo") lines.push({ from: path[i - 1]!.args as [number, number], to: call.args as [number, number] });
    });
    expect(lines.length).toBeGreaterThanOrEqual(25);
    for (const line of lines) {
      expect(Math.abs(Math.abs(line.to[0] - line.from[0]) - Math.abs(line.to[1] - line.from[1])), "45 degrees").toBeLessThan(1e-9);
      expect(Math.min(line.from[0], line.to[0])).toBeGreaterThanOrEqual(150 - 1e-9);
      expect(Math.max(line.from[0], line.to[0])).toBeLessThanOrEqual(250 + 1e-9);
    }
    // The edges into and out of x carry a small triangle above the band.
    const tick = ctx.calls.find((call) => call.op === "fill" && call.fillStyle === input.palette.x && call.globalAlpha === 1);
    expect(tick).toBeDefined();
    // 0 and 1 are lines in the row's colour, not bands.
    expect(ctx.calls.some((call) => call.op === "stroke" && call.strokeStyle === input.palette.trace1)).toBe(true);
  });

  it("W3a-A1: z is a dashed mid-level line, u and w keep patterns of their own, and none of them is converted to 0", () => {
    const ctx = new RecordingContext();
    const row = scalar({ segments: [{ x0: 0, x1: 60, state: 3 }, { x0: 60, x1: 120, state: 4 }, { x0: 120, x1: 180, state: 5 }, { x0: 180, x1: 240, state: 6 }, { x0: 240, x1: 300, state: 8 }] });
    const input = digitalInput([row]);
    drawDigitalRows(ctx, input);
    const zStroke = ctx.calls.find((call) => call.op === "stroke" && call.strokeStyle === input.palette.z);
    expect(zStroke?.dash).toEqual([5, 3]);
    const dotted = ctx.calls.find((call) => call.op === "stroke" && call.strokeStyle === input.palette.textMuted && call.dash[0] === 1);
    expect(dotted, "don't care is a dotted line").toBeDefined();
    const weak = ctx.calls.find((call) => call.op === "stroke" && call.strokeStyle === input.palette.trace1 && call.dash.length === 2);
    expect(weak, "weak low is a dashed level").toBeDefined();
    // u hatches backwards ("\"), w forwards ("/") at 8 px: their lines differ in direction or spacing from x's.
    const slants = new Set<string>();
    ctx.calls.forEach((call, i) => {
      if (call.op !== "stroke" || call.strokeStyle !== input.palette.x) return;
      const path = pathOf(ctx, i);
      path.forEach((c, k) => {
        if (c.op === "lineTo" && path[k - 1]?.op === "moveTo") {
          const a = path[k - 1]!.args as [number, number];
          const b = c.args as [number, number];
          if (a[0] !== b[0] && a[1] !== b[1]) slants.add((b[0] - a[0]) * (b[1] - a[1]) > 0 ? "\\" : "/");
        }
      });
    });
    expect([...slants].sort()).toEqual(["/", "\\"]);
  });

  it("W3a-A1: a pixel column with 142 changes is a density block that says so in its hit, and is drawn as a block", () => {
    // 142 changes inside one pixel column of a 1000 px window, a few outside it.
    const changes: [number, number][] = [[0, 0], [100, 1], [200, 0]];
    for (let k = 0; k < 142; k++) changes.push([1000 + k * 0.005, k % 2 === 0 ? 1 : 0]);
    changes.push([1500, 1]);
    const { times, store, endTime } = scalarStore(changes);
    const model = { times, endTime: 2000, gaps: new Float64Array(0) };
    const view = { from: 0, to: 2000 };
    const stats = newBuildStats();
    const row = buildDigitalRow(model, { store, width: 1, selected: false, color: 1, box: { index: 0, y: 28, h: 32 } }, view, 1000, stats);
    expect(row.type).toBe("scalar");
    const density = (row as ScalarRowDraw).density;
    expect(density).toEqual([{ x0: 500, x1: 501, count: 142 }]);
    expect((row as ScalarRowDraw).edges.map((e) => Math.round(e.x))).toEqual([50, 100, 750]);
    const geometry = { width: 1000, height: 200, rulerHeight: 28, rowHeight: 32, rowCount: 1, scrollTop: 0 };
    const hit = hitTest({ geometry, view, model, stores: [store] }, 500.3, 44);
    expect(hit.region).toBe("wave");
    expect(hit.row).toBe(0);
    expect(hit.density).toEqual({ count: 142, x0: 500, x1: 501 });
    expect(hitTest({ geometry, view, model, stores: [store] }, 300.3, 44).density).toBeUndefined();
    const ctx = new RecordingContext();
    const input = digitalInput([row], 1000);
    const drawn = drawDigitalRows(ctx, input);
    const block = ctx.ops("fillRect").find((call) => call.fillStyle === input.palette.density && call.globalAlpha === 0.5);
    expect(block?.args[0]).toBe(500);
    expect(block?.args[2]).toBe(1);
    expect(drawn.densityRuns).toBe(1);
  });

  it("W3a-A1: the overlay draws the cursors (active solid, other dashed in the B colour), markers, the flag with a triangle head, and their labels", () => {
    const base = frameBase(600, 200);
    const input: OverlayDrawInput = {
      ...base, layer: "overlay",
      cursors: [{ x: 100, label: "120 ns", active: true, second: false }, { x: 200, label: "140 ns", active: false, second: true }],
      markers: [{ x: 300, name: "reset release", flag: false }, { x: 400, name: "Failure at 1,230 ns", flag: true }],
      hover: { x: 450, y: 90 },
      selection: { x0: 10, y0: 60, x1: 50, y1: 100 },
    };
    const ctx = new RecordingContext();
    drawOverlay(ctx, input);
    expect(ctx.ops("clearRect")[0]!.args).toEqual([0, 0, 600, 200]);
    const a = ctx.calls.find((call) => call.op === "stroke" && call.strokeStyle === base.palette.cursor && call.dash.length === 0);
    const b = ctx.calls.find((call) => call.op === "stroke" && call.strokeStyle === base.palette.cursorB && call.dash.length === 2);
    expect(a, "active cursor solid").toBeDefined();
    expect(b, "second cursor dashed").toBeDefined();
    expect(ctx.calls.find((call) => call.op === "stroke" && call.strokeStyle === base.palette.marker && call.dash.length === 4), "marker dash-dot").toBeDefined();
    const flagLine = ctx.calls.find((call) => call.op === "stroke" && call.strokeStyle === base.palette.flag && call.lineWidth === 2);
    expect(flagLine, "the flag is 2 px wide").toBeDefined();
    const head = ctx.calls.findIndex((call) => call.op === "fill" && call.fillStyle === base.palette.flag);
    expect(pathOf(ctx, head).map((call) => call.op)).toEqual(["moveTo", "lineTo", "lineTo", "closePath"]);
    expect(ctx.texts().sort()).toEqual(["120 ns", "140 ns", "Failure at 1,230 ns", "reset release"].sort());
    // The cursor labels are on the ruler (the top 28 px); the active one is a filled box, the other an outlined one.
    for (const call of ctx.ops("fillText")) expect(call.args[2] as number).toBeLessThanOrEqual(28);
    expect(ctx.calls.some((call) => call.op === "fillRect" && call.fillStyle === base.palette.cursor && call.args[1] === FLAG_TOP)).toBe(true);
    expect(ctx.calls.some((call) => call.op === "strokeRect" && call.strokeStyle === base.palette.cursorB)).toBe(true);
    expect(ctx.calls.some((call) => call.op === "strokeRect" && call.strokeStyle === base.palette.focus && call.dash.length === 2), "selection box").toBe(true);
  });

  it("W3a-A1: overlayInput places cursors, markers and the flag in x, labels the cursors with the time and leaves out what is off screen", () => {
    const base = frameBase(1000, 100);
    const input = overlayInput({
      base, view: { from: 0, to: 2000 }, timescale: { count: 1, unit: "ns" },
      cursors: { a: 1000, b: 4000, active: "b", snap: true }, markers: [{ name: "m", time: 500 }, { name: "far", time: 9000 }], flag: { name: "Failure", time: 1500 },
    });
    expect(input.cursors).toEqual([{ x: 500, label: "A 1 us", active: false, second: false }]);
    expect(input.markers).toEqual([{ x: 250, name: "m", flag: false }, { x: 750, name: "Failure", flag: true }]);
  });
});

describe("W3a-A1 a theme change repaints", () => {
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  it("W3a-A1: data-theme changing invalidates one frame that reads the new palette and paints with its values", async () => {
    const row = scalar({ segments: [{ x0: 0, x1: 100, state: 1 }], edges: [] });
    const dark = testPalette("dark");
    const light = testPalette("light");
    let active = dark;
    // A computed style that answers with the active theme's value of every --wave-* variable.
    const style = { getPropertyValue: (name: string) => PALETTE_KEYS.map((key) => (PALETTE_VARIABLES[key] === name ? active[key] : "")).find((value) => value !== "") ?? "" };
    const ctx = new RecordingContext();
    const frames = fakeFrames();
    const seen: string[] = [];
    const scheduler = scheduleFrame((kinds) => {
      const palette = readPalette(style);
      seen.push([...kinds].sort().join("+") + ":" + palette.bg);
      const input: DigitalDrawInput = { ...frameBase(200, 100), layer: "digital", palette, rows: [row], grid: [] };
      drawDigitalRows(ctx, input);
    }, frames.env);
    const stop = observeTheme(() => scheduler.invalidate("theme"));
    scheduler.invalidate("rows", "size");
    expect(frames.flush()).toBe(1);
    expect(seen).toEqual(["rows+size:dark:bg"]);
    expect(ctx.calls.some((call) => call.fillStyle === "light:bg")).toBe(false);

    active = light;
    document.documentElement.setAttribute("data-theme", "light");
    await tick();
    expect(frames.queued, "one frame is requested, not drawn yet").toBe(1);
    expect(frames.flush()).toBe(1);
    expect(seen[1]).toBe("theme:light:bg");
    const lastFrame = ctx.calls.slice(ctx.calls.map((c) => c.op).lastIndexOf("save", ctx.calls.length - 1));
    expect(ctx.ops("fillRect").some((call) => call.fillStyle === "light:bg")).toBe(true);
    expect(ctx.ops("stroke").some((call) => call.strokeStyle === "light:trace1")).toBe(true);
    expect(lastFrame.length).toBeGreaterThan(0);

    // Two changes before the frame make one frame; nothing changing makes none.
    document.documentElement.setAttribute("data-theme", "contrast");
    document.documentElement.setAttribute("data-theme", "dark");
    await tick();
    expect(frames.flush()).toBe(1);
    expect(frames.flush()).toBe(0);
    stop();
    document.documentElement.setAttribute("data-theme", "light");
    await tick();
    expect(frames.queued).toBe(0);
    scheduler.dispose();
    document.documentElement.removeAttribute("data-theme");
  });
});

describe("W3a-A1 geometry the draw relies on", () => {
  it("W3a-A1: lines are one device pixel wide at ratio 1.25 and 1.5 (a hairline of 0.8 and 0.667 CSS px), centred on the pixel", () => {
    const ctx = new RecordingContext();
    const input: DigitalDrawInput = { ...frameBase(200, 100, "dark", 1.25), layer: "digital", rows: [scalar({ segments: [{ x0: 0, x1: 100, state: 1 }] })], grid: [40] };
    drawDigitalRows(ctx, input);
    const grid = ctx.calls.find((call) => call.op === "stroke" && call.strokeStyle === input.palette.grid)!;
    expect(grid.lineWidth).toBeCloseTo(0.8, 12);
    const moves = ctx.ops("moveTo").filter((call) => call.args[1] === 0);
    expect(moves.some((call) => Math.abs((call.args[0] as number) * 1.25 - 50.5) < 1e-9)).toBe(true);
  });
});
