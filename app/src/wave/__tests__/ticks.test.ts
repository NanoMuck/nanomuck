import { describe, expect, it } from "vitest";
import { columnOf, emptyEnvelope, envelope, samplesPerColumn } from "../query/decimate";
import { niceStep, niceTicks, type Tick } from "../view/ticks";
import { formatSI, formatWithPrefix, rulerPrefix, siPrefix } from "../view/units";
import { mulberry32 } from "./support";

// W1b-A9: nice ticks for widths 120 to 2,000 px, log decades, SI prefixes, no overlapping labels, one unit per ruler;
// the min/max envelope equals brute force on random windows.

const WIDTHS = [120, 160, 240, 360, 480, 640, 800, 1024, 1280, 1600, 2000];
const RANGES: [min: number, max: number, unit: string][] = [
  [0, 1, ""], [0, 1e-6, "s"], [0, 1.2e-6, "s"], [-1.8, 1.8, "V"], [1.0e-9, 1.8e-9, "A"], [123e-6, 124e-6, "s"], [0, 3.3e5, "Hz"],
  [5e-3, 0.0123, "V"], [-40, 125, "deg"], [0.1, 0.9, "V"], [0, 0.0005, "s"], [1e-15, 3e-15, "A"], [999, 1001, "V"], [0, 5e9, "Hz"],
];

const measure = (text: string): number => text.length * 7;

function isNiceStep(step: number): boolean {
  const mantissa = step / Math.pow(10, Math.floor(Math.log10(step) + 1e-12));
  return [1, 2, 5].some((k) => Math.abs(mantissa - k) < 1e-9);
}

function labelled(ticks: Tick[]): Tick[] {
  return ticks.filter((t) => t.text !== "");
}

describe("W1b-A9 linear ticks", () => {
  for (const spacing of [80, 40]) {
    it(`W1b-A9: nice 1-2-5 ticks, at least ${spacing} px apart, labels never overlap, one unit per ruler, no more digits than the step needs (widths 120 to 2,000 px)`, () => {
      for (const [min, max, unit] of RANGES) {
        for (const widthPx of WIDTHS) {
          const where = `[${min}, ${max}] ${unit} at ${widthPx} px`;
          const set = niceTicks({ min, max, widthPx, unit, minSpacingPx: spacing, measure });
          expect(set.ticks.length, where).toBeGreaterThanOrEqual(1);
          expect(set.ticks.length, where).toBeLessThanOrEqual(Math.floor(widthPx / spacing) + 1);
          expect(set.step !== null && isNiceStep(set.step), `${where}: step ${set.step}`).toBe(true);
          const scale = (value: number) => value / set.step!;
          for (const t of set.ticks) {
            expect(t.value, where).toBeGreaterThanOrEqual(min - 1e-9 * Math.abs(max - min));
            expect(t.value, where).toBeLessThanOrEqual(max + 1e-9 * Math.abs(max - min));
            if (set.ticks.length > 1) expect(Math.abs(scale(t.value) - Math.round(scale(t.value))), where).toBeLessThan(1e-6);
            const digits = Math.max(6, Math.ceil(Math.log10(Math.max(Math.abs(min), Math.abs(max)) / set.step!)) + 1);
            expect(Number(Number(t.bare).toPrecision(digits)), `${where}: ${t.bare}`).toBe(Number(t.bare));
            expect(t.px, where).toBeGreaterThanOrEqual(-1e-6);
            expect(t.px, where).toBeLessThanOrEqual(widthPx + 1e-6);
            // One unit per ruler: every label ends with the ruler's unit and no non-zero label reads below 1.
            if (set.unit !== "") expect(t.text.endsWith(` ${set.unit}`), `${where}: ${t.text}`).toBe(true);
            if (["s", "V", "A", "Hz"].includes(unit) && t.value !== 0) expect(Math.abs(Number(t.bare)), `${where}: ${t.text}`).toBeGreaterThanOrEqual(1 - 1e-9);
          }
          expect(new Set(set.ticks.map((t) => t.text)).size, `${where}: every number is there once`).toBe(set.ticks.length);
          for (let i = 1; i < set.ticks.length; i++) {
            const a = set.ticks[i - 1]!;
            const b = set.ticks[i]!;
            expect(b.px - a.px, where).toBeGreaterThanOrEqual(spacing - 1e-6);
            expect(b.px - a.px, `${where}: ${a.text} | ${b.text}`).toBeGreaterThanOrEqual((measure(a.text) + measure(b.text)) / 2 + 8 - 1e-6);
          }
        }
      }
    });
  }

  it("W1b-A9: a time ruler of 1.2 us at 800 px reads 0, 200 ... 1200 ns in one unit; 123 to 124 us reads in us", () => {
    const ruler = niceTicks({ min: 0, max: 1.2e-6, widthPx: 800, unit: "s", measure });
    expect(ruler.unit).toBe("ns");
    expect(ruler.ticks.map((t) => t.text)).toEqual(["0 ns", "200 ns", "400 ns", "600 ns", "800 ns", "1000 ns", "1200 ns"]);
    const narrow = niceTicks({ min: 123e-6, max: 124e-6, widthPx: 800, unit: "s", measure });
    expect(narrow.unit).toBe("µs");
    expect(narrow.ticks[0]!.text).toBe("123 µs");
    expect(narrow.ticks.every((t) => t.text.endsWith(" µs"))).toBe(true);
  });

  it("one clock step late in a long wave still has a different number at every mark", () => {
    const deep = niceTicks({ min: 4.53051e-3, max: 4.53052e-3, widthPx: 1000, unit: "s", measure });
    expect(deep.unit).toBe("ms");
    expect(deep.ticks.map((t) => t.bare)).toEqual(["4.53051", "4.530511", "4.530512", "4.530513", "4.530514", "4.530515", "4.530516", "4.530517", "4.530518", "4.530519", "4.53052"]);
    const volts = niceTicks({ min: 1.80000001, max: 1.80000005, widthPx: 200, unit: "V", minSpacingPx: 40, measure });
    expect(new Set(volts.ticks.map((t) => t.text)).size).toBe(volts.ticks.length);
    expect(volts.ticks.length).toBeGreaterThan(1);
  });

  it("W1b-A9: odd inputs give ticks or none, never an exception (equal ends, reversed ends, non-finite)", () => {
    expect(niceTicks({ min: 5, max: 5, widthPx: 400, unit: "V" }).ticks.length).toBeGreaterThanOrEqual(1);
    expect(niceTicks({ min: 1, max: 0, widthPx: 400 }).ticks.map((t) => t.value)).toEqual(niceTicks({ min: 0, max: 1, widthPx: 400 }).ticks.map((t) => t.value));
    expect(niceTicks({ min: NaN, max: 1, widthPx: 400 }).ticks).toEqual([]);
    expect(niceTicks({ min: 0, max: Infinity, widthPx: 400 }).ticks).toEqual([]);
    expect(niceStep(0)).toBe(1);
    expect([niceStep(0.12), niceStep(0.7), niceStep(1.01), niceStep(3), niceStep(80)]).toEqual([0.2, 1, 2, 5, 100]);
  });
});

describe("W1b-A9 log ticks", () => {
  it("W1b-A9: decades at 1 Hz, 10 Hz ... with minor ticks at 2 to 9", () => {
    const set = niceTicks({ min: 1, max: 1e6, widthPx: 800, unit: "Hz", scale: "log", measure });
    const majors = set.ticks.filter((t) => t.major);
    expect(majors.map((t) => t.text)).toEqual(["1 Hz", "10 Hz", "100 Hz", "1 kHz", "10 kHz", "100 kHz", "1 MHz"]);
    const minors = set.ticks.filter((t) => !t.major);
    expect(minors.length).toBe(6 * 8);
    expect(minors.every((t) => t.text === "")).toBe(true);
    expect(set.ticks[0]!.px).toBeCloseTo(0, 6);
    expect(set.ticks.at(-1)!.px).toBeCloseTo(800, 6);
    expect(majors[1]!.px - majors[0]!.px).toBeCloseTo(800 / 6, 6);
    expect(set.unit).toBe("");
  });

  it("W1b-A9: close decades are labelled every second, third ... decade, never overlapping", () => {
    for (const widthPx of WIDTHS) {
      for (const [min, max] of [[1, 1e6], [0.01, 1e9], [10, 1e5], [3, 40], [100, 450], [1e-9, 1e-3]] as const) {
        const where = `[${min}, ${max}] Hz at ${widthPx} px`;
        const set = niceTicks({ min, max, widthPx, unit: "Hz", scale: "log", measure });
        const labels = labelled(set.ticks);
        expect(labels.length, where).toBeGreaterThanOrEqual(1);
        for (let i = 1; i < labels.length; i++) {
          const a = labels[i - 1]!;
          const b = labels[i]!;
          expect(b.px - a.px, `${where}: ${a.text} | ${b.text}`).toBeGreaterThanOrEqual(80 - 1e-6);
          expect(b.px - a.px, where).toBeGreaterThanOrEqual((measure(a.text) + measure(b.text)) / 2 + 8 - 1e-6);
        }
        for (const t of set.ticks) { expect(t.value, where).toBeGreaterThanOrEqual(min * (1 - 1e-9)); expect(t.value, where).toBeLessThanOrEqual(max * (1 + 1e-9)); }
      }
    }
  });

  it("W1b-A9: a log axis zoomed inside one decade labels the minor ticks; a non-positive minimum is clamped, not an error", () => {
    const zoomed = niceTicks({ min: 3, max: 40, widthPx: 600, unit: "Hz", scale: "log", measure });
    expect(labelled(zoomed.ticks).length).toBeGreaterThanOrEqual(3);
    const clamped = niceTicks({ min: 0, max: 1000, widthPx: 600, unit: "Hz", scale: "log", measure });
    expect(clamped.ticks.length).toBeGreaterThan(3);
    expect(clamped.ticks.every((t) => t.value > 0)).toBe(true);
    expect(niceTicks({ min: -5, max: -1, widthPx: 600, scale: "log" }).ticks).toEqual([]);
  });
});

describe("W1b-A9 SI prefixes", () => {
  it("W1b-A9: values read between 1 and 999 in the prefix of their own size, 6 significant digits at most", () => {
    const table: [number, string, string][] = [
      [0.5, "V", "500 mV"], [10e-6, "s", "10 µs"], [1.8e-9, "A", "1.8 nA"], [1500, "Hz", "1.5 kHz"], [0, "V", "0 V"], [-0.0025, "A", "-2.5 mA"],
      [1e-15, "A", "1 fA"], [999.9999, "V", "1 kV"], [1234.5678, "V", "1.23457 kV"], [1500, "s", "1500 s"], [0.001, "deg", "0.001 deg"],
      [-3.01, "dB re 1 V/V", "-3.01 dB re 1 V/V"], [1800, "", "1800"], [2.2e-7, "", "2.2e-7"], [2.2e-6, "", "0.0000022"], [3.3e9, "Hz", "3.3 GHz"], [1, "V", "1 V"],
      [999.4, "mV", "999.4 mV"], [47e-12, "F", "47 pF"],
    ];
    for (const [value, unit, text] of table) expect(formatSI(value, unit), `${value} ${unit}`).toBe(text);
    expect(formatSI(NaN, "V")).toBe("nan V");
  });

  it("W1b-A9: a ruler uses one prefix, the largest in which no non-zero label reads below 1", () => {
    expect(rulerPrefix([0, 2e-7, 4e-7, 6e-7], "s").symbol).toBe("n");
    expect(rulerPrefix([1.23e-4, 1.231e-4], "s").symbol).toBe("µ");
    expect(rulerPrefix([0, 0.5, 1], "V").symbol).toBe("m");
    expect(rulerPrefix([0, 0], "V").symbol).toBe("");
    expect(rulerPrefix([5, 10], "deg").symbol).toBe("");
    expect(siPrefix(2.5e-3, "A").scale).toBe(1e-3);
    expect(formatWithPrefix(0.0025, siPrefix(0.0025, "A"), "A")).toBe("2.5 mA");
  });
});

// ---------------------------------------------------------------------------------------------------------------------

interface Brute { min: Float64Array; max: Float64Array; count: Uint32Array }

function brute(x: Float64Array, y: Float64Array, x0: number, x1: number, columns: number): Brute {
  const inv = columns / (x1 - x0);
  const out = { min: new Float64Array(columns).fill(NaN), max: new Float64Array(columns).fill(NaN), count: new Uint32Array(columns) };
  for (let i = 0; i < x.length; i++) {
    if (x[i]! < x0 || x[i]! > x1) continue;
    const v = y[i]!;
    if (v !== v) continue;
    const c = columnOf(x[i]!, x0, inv, columns);
    if (out.count[c] === 0 || v < out.min[c]!) out.min[c] = v;
    if (out.count[c] === 0 || v > out.max[c]!) out.max[c] = v;
    out.count[c]!++;
  }
  return out;
}

function randomTrace(rnd: () => number, n: number, flavour: "up" | "down" | "steps"): { x: Float64Array; y: Float64Array } {
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  let t = rnd() * 10 - 5;
  for (let i = 0; i < n; i++) {
    t += flavour === "steps" && rnd() < 0.2 ? 0 : rnd() * 3 + 0.01;
    x[i] = t;
    y[i] = rnd() < 0.04 ? NaN : (rnd() - 0.5) * 4 + (rnd() < 0.01 ? 1000 : 0);
  }
  if (flavour === "down") { x.reverse(); y.reverse(); }
  return { x, y };
}

describe("W1b-A9 envelope", () => {
  it("W1b-A9: the envelope equals brute-force min, max and count on random windows and traces (rising, falling, duplicate x, gaps)", () => {
    const rnd = mulberry32(99);
    let compared = 0;
    for (const flavour of ["up", "down", "steps"] as const) {
      for (let trace = 0; trace < 40; trace++) {
        const n = 1 + Math.floor(rnd() * 2500);
        const { x, y } = randomTrace(rnd, n, flavour);
        const lo = Math.min(x[0]!, x[n - 1]!);
        const hi = Math.max(x[0]!, x[n - 1]!);
        const reuse = emptyEnvelope(7);
        for (let w = 0; w < 8; w++) {
          const a = lo + (rnd() * 1.4 - 0.2) * (hi - lo);
          const b = a + rnd() * (hi - lo) * 0.9 + 1e-9;
          const columns = 1 + Math.floor(rnd() * 400);
          const got = envelope(x, y, a, b, columns, w === 0 ? reuse : undefined);
          const want = brute(x, y, a, b, columns);
          expect(Array.from(got.min)).toEqual(Array.from(want.min));
          expect(Array.from(got.max)).toEqual(Array.from(want.max));
          expect(Array.from(got.count)).toEqual(Array.from(want.count));
          compared++;
        }
      }
    }
    expect(compared).toBe(960);
  });

  it("W1b-A9: a one-sample spike of 1000 times the signal stays visible fully zoomed out, and the buffers are reused", () => {
    const n = 200_000;
    const x = new Float64Array(n);
    const y = new Float64Array(n);
    for (let i = 0; i < n; i++) { x[i] = i * 1e-9; y[i] = Math.sin(i / 5000); }
    y[123_456] = 1000;
    const env = envelope(x, y, 0, x[n - 1]!, 100);
    const high = Array.from(env.max).filter((v) => v > 2);
    expect(high).toEqual([1000]);
    expect(env.max[Math.floor((123_456 / n) * 100)]).toBe(1000);
    expect(Math.min(...env.min)).toBeGreaterThanOrEqual(-1);
    expect(samplesPerColumn(env)).toBeCloseTo(2000, 0);
    const again = envelope(x, y, 0, x[n - 1]! / 2, 100, env);
    expect(again).toBe(env);
    expect(Math.max(...env.max)).toBeLessThan(2);
  });

  it("W1b-A9: an empty window, a reversed window and no samples give NaN columns and a count of zero", () => {
    const x = Float64Array.of(0, 1, 2);
    const y = Float64Array.of(1, 2, 3);
    for (const [a, b] of [[5, 6], [2, 2], [3, 1]] as const) {
      const env = envelope(x, y, a, b, 4);
      expect(Array.from(env.count)).toEqual([0, 0, 0, 0].map((v, i) => (a === 2 && b === 2 && i === 0 ? 0 : v)));
    }
    expect(envelope(new Float64Array(0), new Float64Array(0), 0, 1, 3).max.every((v) => Number.isNaN(v))).toBe(true);
    const only = envelope(x, y, 0, 2, 4);
    expect(Array.from(only.count)).toEqual([1, 0, 1, 1]);
  });
});
