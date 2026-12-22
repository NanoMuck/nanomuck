import { describe, expect, it } from "vitest";
import type { BusRowDraw } from "../render/contract";
import { WAVE_BUDGETS } from "../render/contract";
import { LabelCache, drawDigitalRows, fitLabel, type LabelSurface } from "../render/digital";
import { GESTURE_QUIET_MS, SLOW_FRAME_MS, createGestureGovernor, type GestureGovernorEnv } from "../render/frame";
import { MIN_LABEL_PX } from "../view/layout";
import { FONT, RecordingContext, digitalInput } from "./render-support";

// W3a-A3: no text under 24 px; at most 1,500 labels per frame; repeated values hit the bitmap cache; no new labels during a
// gesture when the previous frame took over 12 ms, and they return 100 ms after it stops.

const busRow = (y: number, labels: string[], width = 40, color = 1): BusRowDraw => ({
  type: "bus", y, h: 32, selected: false, color, gaps: [], glitches: [], many: [],
  segments: labels.map((label, i) => ({ x0: i * width, x1: (i + 1) * width, label, unknown: false, z: false })),
});

const measure = (text: string) => text.length * 7;

/** Surfaces that record what was drawn into them; `made` counts the bitmaps. */
function fakeSurfaces(): { create: (w: number, h: number) => LabelSurface; made: RecordingContext[] } {
  const made: RecordingContext[] = [];
  return { made, create: () => { const ctx = new RecordingContext(); made.push(ctx); return { image: {} as CanvasImageSource, ctx }; } };
}

describe("W3a-A3 label fitting", () => {
  it("W3a-A3: text that fits is drawn as it is; text that does not is cut with an ellipsis of at least two glyphs; nothing when not even that fits", () => {
    expect(fitLabel("0x1", 30, measure)).toBe("0x1");
    expect(fitLabel("0x1234ABCD", 50, measure)).toBe("0x1234…");
    expect(measure(fitLabel("0x1234ABCD", 50, measure))).toBeLessThanOrEqual(50);
    expect(fitLabel("0x1234ABCD", 20, measure)).toBe("");   // "0x" + ellipsis needs 21
    expect(fitLabel("0x1234ABCD", 21, measure)).toBe("0x…");
    expect(fitLabel("", 100, measure)).toBe("");
    expect(fitLabel("abc", 0, measure)).toBe("");
    expect(fitLabel("abc", Number.NaN, measure)).toBe("");
  });

  it("W3a-A3: the width cache measures a (font, string) pair of a proportional font once", () => {
    const cache = new LabelCache({ create: null });
    let measured = 0;
    const ctx = new RecordingContext();
    // A proportional face: an "i" is narrow, a "W" is wide.
    ctx.measureText = (text: string) => { measured++; return { width: [...text].reduce((w, c) => w + (c === "i" ? 3 : c === "W" ? 11 : 7), 0) }; };
    for (let i = 0; i < 100; i++) cache.measure(ctx, "13px Sans", "0xFF");
    cache.measure(ctx, "13px Sans", "0xFE");
    cache.measure(ctx, "14px Sans", "0xFF");
    expect(measured).toBe(3 * 2 + 3);   // three probes per font to see it is proportional, then one measurement per pair
    expect(cache.widthCount).toBe(3);
    expect(cache.monospaceFonts).toBe(0);
  });

  it("W3a-A3: a monospaced font is measured three times in all: the width of ASCII text is its length times the advance", () => {
    const cache = new LabelCache({ create: null });
    let measured = 0;
    const ctx = new RecordingContext();
    const real = ctx.measureText.bind(ctx);
    ctx.measureText = (text: string) => { measured++; return real(text); };
    for (let i = 0; i < 1000; i++) expect(cache.measure(ctx, "13px Mono", `0x${i.toString(16)}`)).toBe(7 * `0x${i.toString(16)}`.length);
    expect(measured).toBe(3);
    expect(cache.monospaceFonts).toBe(1);
    // Text outside printable ASCII (the ellipsis) is measured as itself, once.
    expect(cache.measure(ctx, "13px Mono", "\u2026")).toBe(7);
    cache.measure(ctx, "13px Mono", "\u2026");
    expect(measured).toBe(4);
    cache.clear();
    expect(cache.monospaceFonts).toBe(0);
  });
});

describe("W3a-A3 the label rules of a frame", () => {
  it("W3a-A3: a bus segment under 24 px is a sliver without text; at 24 px and over the text is drawn", () => {
    // The floor is 24 px: nothing narrower is ever given text, however short the label is.
    expect(MIN_LABEL_PX).toBe(24);
    for (const [width, drawn] of [[10, 0], [23.5, 0], [23.9, 0], [24, 1], [40, 1]] as const) {
      const ctx = new RecordingContext();
      const row: BusRowDraw = { ...busRow(0, ["1"]), segments: [{ x0: 0, x1: width, label: "1", unknown: false, z: false }] };
      drawDigitalRows(ctx, digitalInput([row], 200, 40));
      expect(ctx.texts().length, `${width} px`).toBe(drawn);
    }
    // From 24 px the label is cut to what fits (7 px glyphs here): "0x1" needs 27 px, narrower gives an ellipsis or nothing.
    for (const [width, text] of [[24, ""], [27, "0x1"], [60, "0x1"]] as const) {
      const ctx = new RecordingContext();
      const row: BusRowDraw = { ...busRow(0, ["0x1"]), segments: [{ x0: 0, x1: width, label: "0x1", unknown: false, z: false }] };
      drawDigitalRows(ctx, digitalInput([row], 200, 40));
      expect(ctx.texts().join(""), `${width} px`).toBe(text);
    }
  });

  it("W3a-A3: at most 1,500 labels are drawn in a frame, the rest of the segments draw without text", () => {
    const rows: BusRowDraw[] = [];
    for (let r = 0; r < 30; r++) rows.push(busRow(r * 32, Array.from({ length: 100 }, (_, i) => `0x${(r * 100 + i).toString(16).toUpperCase()}`), 40));
    const ctx = new RecordingContext();
    const stats = drawDigitalRows(ctx, digitalInput(rows, 4000, 30 * 32));
    expect(WAVE_BUDGETS.maxLabelsPerFrame).toBe(1500);
    expect(stats.labels).toBe(1500);
    expect(ctx.ops("fillText")).toHaveLength(1500);
    expect(stats.labelsSkipped).toBe(1500);
    expect(stats.rowsDrawn).toBe(30);
    // A row that comes after the budget is spent still draws its shapes.
    expect(ctx.ops("stroke").length).toBeGreaterThan(30);
    const small = new RecordingContext();
    expect(drawDigitalRows(small, digitalInput(rows.slice(0, 2), 4000, 64), { labelBudget: 10 }).labels).toBe(10);
  });

  it("W3a-A3: repeated values hit the bitmap cache: the first sighting is drawn as text, the second makes the bitmap, the rest blit it", () => {
    const surfaces = fakeSurfaces();
    const labels = new LabelCache({ create: surfaces.create });
    const row = busRow(0, Array.from({ length: 200 }, () => "0x1"), 40);
    const ctx = new RecordingContext({ images: true });
    const first = drawDigitalRows(ctx, digitalInput([row], 8000, 40), { labels });
    expect(first.labels).toBe(200);
    expect(labels.stats).toEqual({ hits: 198, created: 1, plain: 1, suppressed: 0 });
    expect(ctx.ops("fillText")).toHaveLength(1);
    expect(ctx.ops("drawImage")).toHaveLength(199);
    expect(surfaces.made).toHaveLength(1);
    expect(surfaces.made[0]!.texts()).toEqual(["0x1"]);
    // The bitmap is blitted centred in the segment, at the size it was made.
    const blit = ctx.ops("drawImage")[0]!;   // the second segment, 40 to 80 px, is where the bitmap is made
    expect(Math.abs((blit.args[1] as number) + (blit.args[3] as number) / 2 - 60)).toBeLessThanOrEqual(1);
    labels.resetStats();
    drawDigitalRows(new RecordingContext({ images: true }), digitalInput([row], 8000, 40), { labels });
    expect(labels.stats).toEqual({ hits: 200, created: 0, plain: 0, suppressed: 0 });
  });

  it("W3a-A3: values that never repeat cost no bitmap, and a context without drawImage draws text", () => {
    const surfaces = fakeSurfaces();
    const labels = new LabelCache({ create: surfaces.create });
    const row = busRow(0, Array.from({ length: 100 }, (_, i) => `0x${i.toString(16).padStart(3, "0")}`), 60);
    drawDigitalRows(new RecordingContext({ images: true }), digitalInput([row], 6000, 40), { labels });
    expect(labels.stats.created).toBe(0);
    expect(labels.stats.plain).toBe(100);
    const same = busRow(0, Array.from({ length: 10 }, () => "0x1"), 40);
    const noImages = new RecordingContext();
    const other = new LabelCache({ create: surfaces.create });
    drawDigitalRows(noImages, digitalInput([same], 400, 40), { labels: other });
    expect(noImages.texts()).toHaveLength(10);
    expect(other.stats.created).toBe(0);
  });

  it("W3a-A3: the bitmap cache is keyed by font, colour and ratio, so a theme change draws fresh labels, and it evicts the least recently used", () => {
    const surfaces = fakeSurfaces();
    const labels = new LabelCache({ create: surfaces.create, maxBitmaps: 2 });
    const row = busRow(0, ["0x1", "0x1", "0x2", "0x2", "0x3", "0x3"], 40);
    drawDigitalRows(new RecordingContext({ images: true }), digitalInput([row], 400, 40), { labels });
    expect(labels.stats.created).toBe(3);
    expect(labels.bitmapCount).toBe(2);
    labels.resetStats();
    drawDigitalRows(new RecordingContext({ images: true }), digitalInput([row], 400, 40, "light"), { labels });
    expect(labels.stats.hits).toBe(0);
    expect(labels.stats.created).toBe(3);
  });
});

/** A clock and timers the test advances by hand. */
function fakeClock(): { env: GestureGovernorEnv; advance(ms: number): void; time: () => number } {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; callback: () => void }>();
  return {
    time: () => now,
    env: {
      now: () => now,
      setTimeout(callback, ms) { const id = next++; timers.set(id, { at: now + ms, callback }); return id; },
      clearTimeout(handle) { timers.delete(handle as number); },
    },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        now = due[1].at;
        timers.delete(due[0]);
        due[1].callback();
      }
      now = target;
    },
  };
}

describe("W3a-A3 no new labels during a slow gesture", () => {
  it("W3a-A3: while a gesture runs and the last frame took over 12 ms, new labels wait; they return 100 ms after the gesture stops", () => {
    const clock = fakeClock();
    let resumed = 0;
    const governor = createGestureGovernor(() => { resumed++; }, clock.env);
    expect(governor.allowNewLabels()).toBe(true);
    governor.gesture();
    governor.frameDone(SLOW_FRAME_MS + 1);
    expect(governor.allowNewLabels()).toBe(false);
    clock.advance(60);
    governor.gesture();                      // the wheel keeps turning
    clock.advance(GESTURE_QUIET_MS - 1);
    expect(governor.allowNewLabels()).toBe(false);
    expect(resumed).toBe(0);
    clock.advance(1);
    expect(governor.allowNewLabels()).toBe(true);
    expect(resumed).toBe(1);
    governor.dispose();
  });

  it("W3a-A3: a gesture whose frames are fast (12 ms or less) keeps drawing labels", () => {
    const clock = fakeClock();
    let resumed = 0;
    const governor = createGestureGovernor(() => { resumed++; }, clock.env);
    governor.gesture();
    governor.frameDone(SLOW_FRAME_MS);
    expect(governor.allowNewLabels()).toBe(true);
    clock.advance(GESTURE_QUIET_MS);
    expect(resumed).toBe(0);
    governor.dispose();
  });

  it("W3a-A3: with new labels off a frame draws only labels that already have a bitmap, then draws the rest once they are allowed", () => {
    const surfaces = fakeSurfaces();
    const labels = new LabelCache({ create: surfaces.create });
    const row = busRow(0, ["0x1", "0x1", "0x2", "0x3"], 40);
    drawDigitalRows(new RecordingContext({ images: true }), digitalInput([row], 400, 40), { labels });   // 0x1 gets a bitmap
    labels.resetStats();
    const slow = new RecordingContext({ images: true });
    const stats = drawDigitalRows(slow, digitalInput([row], 400, 40), { labels, newLabels: false });
    expect(slow.ops("fillText")).toHaveLength(0);
    expect(slow.ops("drawImage")).toHaveLength(2);
    expect(stats.labels).toBe(2);
    expect(stats.labelsSkipped).toBe(2);
    expect(labels.stats.suppressed).toBe(2);
    const later = new RecordingContext({ images: true });
    expect(drawDigitalRows(later, digitalInput([row], 400, 40), { labels, newLabels: true }).labels).toBe(4);
    expect(later.ops("drawImage")).toHaveLength(4);   // the suppressed sightings were not counted, so these values now repeat
    expect(labels.stats.suppressed).toBe(2);
  });
});

describe("W3a-A3 fonts", () => {
  it("W3a-A3: labels use the mono face at the body size and the text colour", () => {
    const ctx = new RecordingContext();
    const input = digitalInput([busRow(0, ["0x1"], 60)], 100, 40);
    drawDigitalRows(ctx, input);
    const text = ctx.ops("fillText")[0]!;
    expect(text.font).toBe(`${FONT.size}px ${FONT.mono}`);
    expect(text.fillStyle).toBe(input.palette.text);
  });
});

describe("W3a-A3 bitmaps are made a few at a time", () => {
  it("W3a-A3: at most maxCreatesPerFrame bitmaps are made in a frame, the rest are drawn as text and get theirs on the next frames", () => {
    const surfaces = fakeSurfaces();
    const labels = new LabelCache({ create: surfaces.create, maxCreatesPerFrame: 3 });
    // Ten distinct values, each seen once already (the previous frame), now on screen again.
    const row = busRow(0, Array.from({ length: 10 }, (_, i) => `0x${i}`), 40);
    drawDigitalRows(new RecordingContext({ images: true }), digitalInput([row], 400, 40), { labels });
    expect(labels.stats.created).toBe(0);
    const made: number[] = [];
    for (let frame = 0; frame < 5; frame++) {
      const before = labels.stats.created;
      const ctx = new RecordingContext({ images: true });
      const stats = drawDigitalRows(ctx, digitalInput([row], 400, 40), { labels });
      made.push(labels.stats.created - before);
      expect(stats.labels, `frame ${frame}: every label is drawn`).toBe(10);
    }
    expect(made).toEqual([3, 3, 3, 1, 0]);
    expect(labels.bitmapCount).toBe(10);
    expect(surfaces.made).toHaveLength(10);
  });
});
