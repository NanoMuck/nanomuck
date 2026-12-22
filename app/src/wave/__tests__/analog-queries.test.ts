import { describe, expect, it } from "vitest";
import { ascending, finiteRange, indexRange, interpolate, isDescending, lastAtOrBefore, lowerBound, nearestIndex, upperBound } from "../query/analog";
import { mulberry32 } from "./support";

// W1b: the search and interpolation primitives every analog measurement stands on.

describe("W1b query/analog primitives", () => {
  const x = Float64Array.of(0, 1, 1, 2, 4);
  const y = Float64Array.of(0, 0, 10, 20, 40);

  it("W1b: a query at a repeated x answers with the last sample there; the step guard never divides by zero", () => {
    expect(interpolate(x, y, 1)).toBe(10);
    expect(interpolate(x, y, 0.5)).toBe(0);
    expect(interpolate(x, y, 1.5)).toBe(15);
    expect(interpolate(x, y, 3)).toBe(30);
    expect(lastAtOrBefore(x, 1)).toBe(2);
    expect(lowerBound(x, 1)).toBe(1);
    expect(upperBound(x, 1)).toBe(3);
  });

  it("W1b: nothing is extrapolated and nothing is interpolated across a gap", () => {
    expect(interpolate(x, y, -0.1)).toBeNaN();
    expect(interpolate(x, y, 4.1)).toBeNaN();
    expect(interpolate(x, y, 4)).toBe(40);
    const gappy = Float64Array.of(0, NaN, 2, 3);
    const t = Float64Array.of(0, 1, 2, 3);
    expect(interpolate(t, gappy, 0.5)).toBeNaN();
    expect(interpolate(t, gappy, 1.5)).toBeNaN();
    expect(interpolate(t, gappy, 2.5)).toBe(2.5);
    expect(interpolate(t, gappy, 2)).toBe(2);
    expect(interpolate(t, gappy, NaN)).toBeNaN();
    expect(interpolate(new Float64Array(0), new Float64Array(0), 1)).toBeNaN();
  });

  it("W1b: interpolation is linear in the displayed coordinates (log x, log y)", () => {
    const f = Float64Array.of(1, 100);
    const g = Float64Array.of(1, 100);
    expect(interpolate(f, g, 10)).toBeCloseTo(10, 9);
    expect(interpolate(f, g, 10, { xScale: "log" })).toBeCloseTo(50.5, 9);
    expect(interpolate(f, Float64Array.of(1, 1e4), 10, { xScale: "log", yScale: "log" })).toBeCloseTo(100, 6);
    expect(interpolate(Float64Array.of(0, 10), Float64Array.of(0, 1), 5, { xScale: "log" })).toBeCloseTo(0.5, 9);
  });

  it("W1b: a descending sweep is searched, interpolated and ranged as it is", () => {
    const sweep = Float64Array.of(1.8, 1.2, 0.6, 0);
    const current = Float64Array.of(3, 2, 1, 0);
    expect(isDescending(sweep)).toBe(true);
    expect(interpolate(sweep, current, 0.9)).toBeCloseTo(1.5, 9);
    expect(interpolate(sweep, current, 2)).toBeNaN();
    expect(indexRange(sweep, 0.5, 1.3, true)).toEqual([1, 3]);
    expect(nearestIndex(sweep, 1.1)).toBe(1);
    const up = ascending(sweep, current);
    expect(Array.from(up.x)).toEqual([0, 0.6, 1.2, 1.8]);
    expect(Array.from(up.y)).toEqual([0, 1, 2, 3]);
    expect(ascending(x, y).x).toBe(x);
  });

  it("W1b: indexRange and nearestIndex agree with a linear scan on random data", () => {
    const rnd = mulberry32(5);
    for (let k = 0; k < 200; k++) {
      const n = 1 + Math.floor(rnd() * 60);
      const t = new Float64Array(n);
      let at = 0;
      for (let i = 0; i < n; i++) { at += rnd() < 0.2 ? 0 : rnd(); t[i] = at; }
      const a = rnd() * (at + 1) - 0.5;
      const b = a + rnd() * (at + 1);
      const [lo, hi] = indexRange(t, a, b);
      const inside = Array.from(t).map((v, i) => (v >= a && v <= b ? i : -1)).filter((i) => i >= 0);
      expect(hi - lo).toBe(inside.length);
      if (inside.length) expect([lo, hi - 1]).toEqual([inside[0], inside.at(-1)]);
      const near = nearestIndex(t, a);
      const best = Math.min(...Array.from(t).map((v) => Math.abs(v - a)));
      expect(Math.abs(t[near]! - a)).toBe(best);
    }
  });

  it("W1b: the finite range skips gaps and says null when there is none", () => {
    expect(finiteRange(Float64Array.of(3, NaN, -1, 7))).toEqual([-1, 7]);
    expect(finiteRange(Float64Array.of(NaN, NaN))).toBeNull();
    expect(finiteRange(Float64Array.of(1, 2, 3, 4), 1, 3)).toEqual([2, 3]);
  });
});
