import { describe, expect, it } from "vitest";
import type { TimeScale } from "../model/types";
import type { RulerDrawInput } from "../render/contract";
import { LABEL_GAP, buildRuler, drawRuler, layoutRuler } from "../render/ruler";
import { RecordingContext, frameBase } from "./render-support";

// W3a-A5: ruler labels never overlap and use one unit; log decades.

const measure = (text: string): number => text.length * 7;
const WIDTHS = [120, 240, 360, 480, 800, 1024, 1600, 2000];
const SCALES: [string, TimeScale, number, number][] = [
  // name, timescale, range in ticks
  ["ps ticks, 120 ns", { count: 1, unit: "ps" }, 0, 120000],
  ["ns ticks, 12 us", { count: 1, unit: "ns" }, 0, 12000],
  ["multi-line 100 fs, 500 ps", { count: 100, unit: "fs" }, 0, 5000],
  ["5 ns odd multiplier, 1 ms", { count: 5, unit: "ns" }, 0, 200000],
  ["1 s ticks, 90 s", { count: 1, unit: "s" }, 0, 90],
  ["10 ps, 3 ns zoomed in deep", { count: 10, unit: "ps" }, 41230, 41290],
  ["1 ns, 40 ps window", { count: 1, unit: "ns" }, 1234.5, 1234.54],
];

const BARE = /^-?\d+(\.\d+)?$/;

function significant(text: string): number {
  return text.replace("-", "").replace(".", "").replace(/^0+/, "").length;
}

describe("W3a-A5 ruler labels never overlap and use one unit", () => {
  for (const [name, timescale, from, to] of SCALES) {
    it(`W3a-A5: ${name}: at widths 120 to 2,000 px labels are bare numbers in one unit, all different, and never touch`, () => {
      for (const widthPx of WIDTHS) {
        const where = `${name} at ${widthPx} px`;
        const ruler = buildRuler({ range: { from, to }, widthPx, timescale, measure });
        expect(ruler.ticks.length, where).toBeGreaterThanOrEqual(1);
        const layout = layoutRuler(ruler.ticks, ruler.unit, widthPx, measure);
        expect(layout.labels.length, where).toBeGreaterThanOrEqual(1);
        // One unit: the ruler has one, every label is the bare number, and the number reads between 1 and 999 (0 aside).
        expect(ruler.unit, where).toMatch(/^(s|ms|µs|ns|ps|fs)$/);
        for (const label of layout.labels) {
          const bare = layout.unit === null && label === layout.labels[layout.labels.length - 1] ? label.text.replace(` ${ruler.unit}`, "") : label.text;
          expect(bare, where).toMatch(BARE);
          expect(significant(bare), `${where}: ${bare}`).toBeLessThanOrEqual(8);
          if (Number(bare) !== 0) expect(Math.abs(Number(bare)), `${where}: ${bare} ${ruler.unit}`).toBeGreaterThanOrEqual(1);
          expect(label.left, where).toBeGreaterThanOrEqual(0);
          expect(label.right, where).toBeLessThanOrEqual(widthPx);
        }
        expect(new Set(layout.labels.map((l) => l.text)).size, where).toBe(layout.labels.length);
        // Never overlap: ordered boxes with the gap between them, and clear of the unit tag.
        for (let i = 1; i < layout.labels.length; i++) {
          expect(layout.labels[i]!.left - layout.labels[i - 1]!.right, `${where}: ${layout.labels[i - 1]!.text} | ${layout.labels[i]!.text}`).toBeGreaterThanOrEqual(LABEL_GAP);
        }
        const last = layout.labels[layout.labels.length - 1]!;
        // The unit is there once: at the right end, or in the last label when that one stands there.
        if (layout.unit) {
          expect(layout.unit.left - last.right, where).toBeGreaterThanOrEqual(LABEL_GAP);
          expect(layout.unit.text).toBe(ruler.unit);
        } else expect(last.text.endsWith(` ${ruler.unit}`), `${where}: ${last.text}`).toBe(true);
        // Major ticks are at least 80 px apart, and the grid is the major ticks.
        const majors = ruler.ticks.filter((t) => t.major);
        for (let i = 1; i < majors.length; i++) expect(majors[i]!.x - majors[i - 1]!.x, where).toBeGreaterThanOrEqual(80 - 1e-6);
        expect(ruler.grid).toEqual(majors.map((t) => t.x));
      }
    });
  }

  it("W3a-A5: a 1.2 us trace at 800 px reads 0 ... 1200 in ns, and the whole ruler is in that one unit", () => {
    const ruler = buildRuler({ range: { from: 0, to: 1200000 }, widthPx: 800, timescale: { count: 1, unit: "ps" }, measure });
    expect(ruler.unit).toBe("ns");
    const labels = layoutRuler(ruler.ticks, ruler.unit, 800, measure).labels.map((l) => l.text);
    expect(labels[0]).toBe("0");
    expect(labels).toContain("200");
    expect(labels).toContain("1000");
    expect(labels.pop()).toBe("1200 ns");
    expect(labels.every((text) => BARE.test(text))).toBe(true);
  });

  it("the first and the last number of an axis are written, the last one with the unit where the unit would hide it", () => {
    const shown = (from: number, to: number, unit: string, scale: "lin" | "log" = "lin", widthPx = 800) => {
      const ruler = buildRuler({ range: { from, to }, widthPx, unit, scale, measure });
      const layout = layoutRuler(ruler.ticks, ruler.unit, widthPx, measure);
      return [layout.labels[0]!.text, layout.labels[layout.labels.length - 1]!.text, layout.unit?.text ?? null];
    };
    expect(shown(0, 0.03, "s")).toEqual(["0", "30 ms", null]);
    expect(shown(0, 0.01, "s")).toEqual(["0", "10 ms", null]);
    expect(shown(-1, 1, "V")).toEqual(["-1000", "1000 mV", null]);
    expect(shown(1, 1e5, "Hz", "log")).toEqual(["1 Hz", "100 kHz", null]);
    // A last number that leaves room keeps the unit apart.
    expect(shown(0, 0.0325, "s")).toEqual(["0", "30", "ms"]);
    // A label with the unit that does not fit beside its neighbour is left out, as before.
    const tight = layoutRuler([{ x: 60, label: "1000", major: true }, { x: 100, label: "2000", major: true }], "ticks", 120, measure);
    expect(tight.labels.map((l) => l.text)).toEqual(["1000"]);
    expect(tight.unit!.left - tight.labels[0]!.right).toBeGreaterThanOrEqual(0);
  });

  it("W3a-A5: a file without a timescale reads in ticks, and a multi-line 100 fs timescale reads in real units", () => {
    const raw = buildRuler({ range: { from: 0, to: 1000 }, widthPx: 800, timescale: { count: 1, unit: "ticks" }, measure });
    expect(raw.unit).toBe("ticks");
    expect(raw.ticks.every((t) => t.label === undefined || /^\d+$/.test(t.label))).toBe(true);
    const fs = buildRuler({ range: { from: 0, to: 5000 }, widthPx: 800, timescale: { count: 100, unit: "fs" }, measure });
    expect(fs.unit).toBe("ps");
  });

  it("W3a-A5: a drawn ruler writes each label once, the unit once, ticks that are taller when major, and a band in the ruler colour", () => {
    const widthPx = 800;
    const ruler = buildRuler({ range: { from: 0, to: 130000 }, widthPx, timescale: { count: 1, unit: "ps" }, measure });
    const base = frameBase(widthPx, 28);
    const input: RulerDrawInput = { ...base, layer: "ruler", ticks: ruler.ticks, unit: ruler.unit };
    const ctx = new RecordingContext();
    const layout = drawRuler(ctx, input);
    expect(ctx.ops("fillRect")[0]).toMatchObject({ args: [0, 0, 800, 28], fillStyle: base.palette.ruler });
    const texts = ctx.texts();
    expect(texts.filter((t) => t === ruler.unit)).toHaveLength(1);
    expect(texts.filter((t) => t !== ruler.unit)).toEqual(layout.labels.map((l) => l.text));
    expect(new Set(texts.filter((t) => t !== ruler.unit)).size).toBe(layout.labels.length);
    expect(ctx.ops("fillText").find((call) => call.args[0] === ruler.unit)!.textAlign).toBe("right");
    expect(ctx.ops("fillText").find((call) => call.args[0] !== ruler.unit)!.fillStyle).toBe(base.palette.text);
    const tickStroke = ctx.calls.findIndex((call) => call.op === "stroke" && call.strokeStyle === base.palette.textMuted);
    expect(tickStroke).toBeGreaterThan(0);
  });

  it("W3a-A5: a label that would touch its neighbour or the unit tag is left out and its tick stays, only the last one takes the unit", () => {
    const ticks = [{ x: 10, label: "0", major: true }, { x: 20, label: "5", major: false }, { x: 95, label: "100", major: true }, { x: 100, label: "1000000", major: true }];
    const layout = layoutRuler(ticks, "ns", 120, measure);
    expect(layout.labels.map((l) => l.text)).toEqual(["0", "1000000 ns"]);
    for (let i = 1; i < layout.labels.length; i++) expect(layout.labels[i]!.left - layout.labels[i - 1]!.right).toBeGreaterThanOrEqual(LABEL_GAP);
  });
});

describe("W3a-A5 log decades", () => {
  it("W3a-A5: a frequency axis of 1 Hz to 1 MHz at 900 px has a labelled major tick at every decade, each with its own prefix, and no common unit", () => {
    const ruler = buildRuler({ range: { from: 1, to: 1e6 }, widthPx: 900, unit: "Hz", scale: "log", measure });
    expect(ruler.unit).toBe("");
    const majors = ruler.ticks.filter((t) => t.major);
    expect(majors.map((t) => t.label)).toEqual(["1 Hz", "10 Hz", "100 Hz", "1 kHz", "10 kHz", "100 kHz", "1 MHz"]);
    majors.forEach((tick, decade) => expect(tick.x).toBeCloseTo((decade / 6) * 900, 6));
    expect(ruler.grid).toEqual(majors.map((t) => t.x));
    expect(ruler.ticks.some((t) => !t.major), "minor ticks at 2 to 9").toBe(true);
    const layout = layoutRuler(ruler.ticks, ruler.unit, 900, measure);
    expect(layout.unit).toBeNull();
    for (let i = 1; i < layout.labels.length; i++) expect(layout.labels[i]!.left - layout.labels[i - 1]!.right).toBeGreaterThanOrEqual(LABEL_GAP);
  });

  it("W3a-A5: when decades are close the labels thin out instead of overlapping, at every width", () => {
    for (const widthPx of [120, 240, 360, 600, 900]) {
      const ruler = buildRuler({ range: { from: 1, to: 1e9 }, widthPx, unit: "Hz", scale: "log", measure });
      const layout = layoutRuler(ruler.ticks, ruler.unit, widthPx, measure);
      expect(layout.labels.length, `${widthPx}`).toBeGreaterThanOrEqual(1);
      for (let i = 1; i < layout.labels.length; i++) expect(layout.labels[i]!.left - layout.labels[i - 1]!.right, `${widthPx}`).toBeGreaterThanOrEqual(LABEL_GAP);
    }
  });

  it("W3a-A5: a zoomed log axis of less than a decade still labels its ticks", () => {
    const ruler = buildRuler({ range: { from: 1500, to: 6500 }, widthPx: 800, unit: "Hz", scale: "log", measure });
    expect(ruler.ticks.some((t) => t.label !== undefined)).toBe(true);
  });
});
