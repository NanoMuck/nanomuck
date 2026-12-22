import { describe, expect, it } from "vitest";
import { crossings, stepCrossing } from "../query/measure-analog";
import { jittered, sample, uniform } from "./analog-support";
import { mulberry32 } from "./support";

// W1b-A4: level crossings (MEA-03).

describe("W1b-A4 level crossings", () => {
  const F = 1000;
  const PHASE = 0.3;

  it("W1b-A4: a 1 kHz sine crosses 0 every 0.5 ms within 1 us (uniform and irregular grids)", () => {
    const grids = [uniform(251, 0, 5e-3), jittered(300, 0, 5e-3 / 250, 0.5, mulberry32(8)), uniform(60, 0, 5e-3)];
    for (const x of grids) {
      const y = sample(x, (t) => Math.sin(2 * Math.PI * F * t + PHASE));
      const result = crossings(x, y, 0);
      if (!result.ok) throw new Error(result.reason);
      const end = x[x.length - 1]!;
      // The true crossings: 2 pi F t + PHASE = k pi.
      const want: number[] = [];
      for (let k = 1; (k * Math.PI - PHASE) / (2 * Math.PI * F) <= end; k++) want.push((k * Math.PI - PHASE) / (2 * Math.PI * F));
      expect(result.crossings.length).toBe(want.length);
      const tolerance = x.length >= 250 ? 1e-6 : 20e-6;
      result.crossings.forEach((c, i) => expect(Math.abs(c.x - want[i]!), `crossing ${i}`).toBeLessThan(tolerance));
      for (let i = 1; i < result.crossings.length; i++) {
        expect(Math.abs(result.crossings[i]!.x - result.crossings[i - 1]!.x - 0.5e-3)).toBeLessThan(2 * tolerance);
        expect(result.crossings[i]!.rising).toBe(!result.crossings[i - 1]!.rising);
      }
    }
  });

  it("W1b-A4: a level the trace never reaches is reported, not an empty list", () => {
    const x = uniform(251, 0, 5e-3);
    const y = sample(x, (t) => Math.sin(2 * Math.PI * F * t));
    expect(crossings(x, y, 2)).toEqual({ ok: false, reason: "level-not-reached", detail: { level: 2 } });
    expect(crossings(x, y, 0, { from: 1, to: 1 })).toMatchObject({ ok: false, reason: "no-span" });
    expect(crossings(x, y, 0, { edge: "rising", from: 1.1e-3, to: 1.4e-3 })).toMatchObject({ ok: false, reason: "level-not-reached" });
  });

  it("W1b-A4: edge filter and span: rising and falling alternate, and a span keeps only the crossings inside it", () => {
    const x = uniform(1001, 0, 5e-3);
    const y = sample(x, (t) => Math.sin(2 * Math.PI * F * t + PHASE));
    const all = crossings(x, y, 0);
    const up = crossings(x, y, 0, { edge: "rising" });
    const down = crossings(x, y, 0, { edge: "falling" });
    if (!all.ok || !up.ok || !down.ok) throw new Error("no crossings");
    expect(up.crossings.every((c) => c.rising)).toBe(true);
    expect(down.crossings.every((c) => !c.rising)).toBe(true);
    expect(up.crossings.length + down.crossings.length).toBe(all.crossings.length);
    const inside = crossings(x, y, 0, { from: 1e-3, to: 3e-3 });
    if (!inside.ok) throw new Error("none inside");
    expect(inside.crossings.every((c) => c.x >= 1e-3 && c.x <= 3e-3)).toBe(true);
    expect(inside.crossings.length).toBe(4);
  });

  it("W1b-A4: N and Shift+N step to the next and the previous crossing", () => {
    const x = uniform(1001, 0, 5e-3);
    const y = sample(x, (t) => Math.sin(2 * Math.PI * F * t + PHASE));
    const found = crossings(x, y, 0);
    if (!found.ok) throw new Error("no crossings");
    const list = found.crossings;
    const first = stepCrossing(list, 0, 1)!;
    const second = stepCrossing(list, first.x, 1)!;
    expect(second.x).toBeGreaterThan(first.x);
    expect(stepCrossing(list, second.x, -1)).toBe(first);
    expect(stepCrossing(list, 0, -1)).toBeNull();
    expect(stepCrossing(list, 1, 1)).toBeNull();
  });

  it("W1b-A4: a touch is no crossing; a sample exactly on the level is one; a repeated x is a vertical step; a gap is never crossed", () => {
    const t = Float64Array.of(0, 1, 2);
    expect(crossings(t, Float64Array.of(-1, 0, -1), 0)).toMatchObject({ ok: false, reason: "level-not-reached" });
    expect(crossings(t, Float64Array.of(1, 0, 1), 0)).toMatchObject({ ok: false, reason: "level-not-reached" });
    const rise = crossings(t, Float64Array.of(-1, 0, 1), 0);
    expect(rise).toMatchObject({ ok: true, crossings: [{ x: 1, rising: true }] });
    expect(crossings(t, Float64Array.of(1, 0, -1), 0)).toMatchObject({ ok: true, crossings: [{ x: 1, rising: false }] });
    expect(crossings(Float64Array.of(0, 1, 1, 2), Float64Array.of(-1, -1, 1, 1), 0)).toMatchObject({ ok: true, crossings: [{ x: 1, rising: true }] });
    expect(crossings(t, Float64Array.of(-1, NaN, 1), 0)).toMatchObject({ ok: false, reason: "level-not-reached" });
    expect(crossings(Float64Array.of(0, 4), Float64Array.of(-1, 3), 0)).toMatchObject({ ok: true, crossings: [{ x: 1, rising: true }] });
  });

  it("W1b-A4: a sweep that runs downwards reports the crossing in its own x", () => {
    const sweep = Float64Array.of(1.8, 1.2, 0.6, 0);
    const current = Float64Array.of(3, 2, 1, 0);
    const swept = crossings(sweep, current, 1.5);
    if (!swept.ok) throw new Error("no crossing");
    expect(swept.crossings.length).toBe(1);
    expect(swept.crossings[0]!.x).toBeCloseTo(0.9, 12);
  });
});
