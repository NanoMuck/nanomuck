import { describe, expect, it } from "vitest";
import { buildStatsIndex, windowStats, type StatsCounters } from "../query/measure-analog";
import { jittered, sample, uniform } from "./analog-support";
import { mulberry32 } from "./support";

// W1b-A2: window statistics on prefix sums (MEA-02, B21). The plan names `stats.test.ts` for this entry, but that file is
// W0-A6's (the data-wave-stats harness test), so the W1b-A2 tests live here.

function stats(x: Float64Array, y: Float64Array, a = x[0]!, b = x[x.length - 1]!, counters?: StatsCounters) {
  return windowStats(buildStatsIndex(x, y), a, b, counters);
}

/** Brute force over a window: trapezoid with interpolated ends, minimum and maximum by scan. */
function brute(x: Float64Array, y: Float64Array, a: number, b: number) {
  const at = (q: number): number => {
    let i = x.length - 1;
    while (i > 0 && x[i]! > q) i--;
    if (x[i] === q || i === x.length - 1) return y[i]!;
    return y[i]! + ((y[i + 1]! - y[i]!) * (q - x[i]!)) / (x[i + 1]! - x[i]!);
  };
  const px: number[] = [a];
  const py: number[] = [at(a)];
  for (let i = 0; i < x.length; i++) if (x[i]! > a && x[i]! < b) { px.push(x[i]!); py.push(y[i]!); }
  px.push(b);
  py.push(at(b));
  let integral = 0, square = 0;
  for (let i = 0; i + 1 < px.length; i++) {
    const dx = px[i + 1]! - px[i]!;
    integral += ((py[i]! + py[i + 1]!) / 2) * dx;
    square += ((py[i]! ** 2 + py[i + 1]! ** 2) / 2) * dx;
  }
  const duration = b - a;
  let iMin = 0, iMax = 0;
  for (let i = 1; i < py.length; i++) { if (py[i]! < py[iMin]!) iMin = i; if (py[i]! > py[iMax]!) iMax = i; }
  return { integral, mean: integral / duration, rms: Math.sqrt(square / duration), min: py[iMin]!, max: py[iMax]!, tMin: px[iMin]!, tMax: px[iMax]! };
}

describe("W1b-A2 window statistics", () => {
  it("W1b-A2: a sine of amplitude 1 over whole periods gives RMS 0.7071 within 0.2 % and mean 0 within 0.01", () => {
    const x = uniform(1001, 0, 10e-3);
    const y = sample(x, (t) => Math.sin(2 * Math.PI * 1000 * t));
    const s = stats(x, y)!;
    expect(Math.abs(s.rms / Math.SQRT1_2 - 1)).toBeLessThan(0.002);
    expect(Math.abs(s.mean)).toBeLessThan(0.01);
    expect(s.min).toBeCloseTo(-1, 6);
    expect(s.max).toBeCloseTo(1, 6);
    expect(s.peakToPeak).toBeCloseTo(2, 6);
    expect(s.duration).toBeCloseTo(10e-3, 12);
    expect(Math.abs(s.integral)).toBeLessThan(1e-6);
  });

  it("W1b-A2: the integral of a ramp is exact, on a window that cuts through intervals too", () => {
    const rnd = mulberry32(3);
    const x = jittered(400, 0, 0.025, 0.6, rnd);
    const y = sample(x, (t) => 3 * t + 2);
    const whole = stats(x, y)!;
    const b = x[x.length - 1]!;
    expect(whole.integral).toBeCloseTo(1.5 * b * b + 2 * b, 9);
    expect(whole.mean).toBeCloseTo(1.5 * b + 2, 9);
    for (const [from, to] of [[0.3333, 5.7777], [1.01, 1.02], [2.5, 9.9]] as const) {
      const s = stats(x, y, from, to)!;
      expect(s.integral).toBeCloseTo(1.5 * (to * to - from * from) + 2 * (to - from), 9);
      expect(s.min).toBeCloseTo(3 * from + 2, 9);
      expect(s.max).toBeCloseTo(3 * to + 2, 9);
      expect([s.tMin, s.tMax]).toEqual([from, to]);
    }
  });

  it("W1b-A2: a jittered grid of 12 points per period holds the same 0.2 % (the trapezoid of the squares)", () => {
    // 10 periods of 1 kHz, 12 points per period, every step off by up to +-20 % of the nominal one; 300 seeds.
    let worst = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const x = jittered(121, 0, 1e-3 / 12, 0.2, mulberry32(seed));
      const y = sample(x, (t) => Math.sin(2 * Math.PI * 1000 * t));
      const periods = x[x.length - 1]! * 1000;
      // A whole number of periods: cut the window at the last sample at or before 10 periods.
      const end = Math.floor(periods) / 1000;
      const s = stats(x, y, 0, end)!;
      worst = Math.max(worst, Math.abs(s.rms / Math.SQRT1_2 - 1));
    }
    console.log(`W1b-A2: worst RMS error over 300 jittered grids at 12 points per period: ${(worst * 100).toFixed(3)} %`);
    expect(worst).toBeLessThan(0.002);
  });

  it("W1b-A2: statistics over [A, B] at 1 M samples read O(1) prefix entries and scan only the window (B21)", () => {
    const n = 1_000_000;
    const x = uniform(n, 0, 1);
    const y = sample(x, (t, i) => Math.sin(2 * Math.PI * 50 * t) + 0.1 * Math.sin(i * 0.01));
    const built = performance.now();
    const index = buildStatsIndex(x, y);
    const buildMs = performance.now() - built;
    const rnd = mulberry32(21);
    let worstMs = 0, worstPrefix = 0;
    for (let k = 0; k < 12; k++) {
      const a = rnd() * 0.8;
      const b = a + 0.001 + rnd() * (0.95 - a);
      const counters: StatsCounters = { prefix: 0, scanned: 0 };
      const t0 = performance.now();
      const s = windowStats(index, a, b, counters)!;
      worstMs = Math.max(worstMs, performance.now() - t0);
      worstPrefix = Math.max(worstPrefix, counters.prefix);
      // O(1) prefix reads, one scan of the window, never more.
      expect(counters.prefix).toBeLessThanOrEqual(6);
      expect(counters.scanned).toBe(s.samples);
      expect(s.samples).toBeLessThanOrEqual(Math.ceil((b - a) * (n - 1)) + 2);
      if (k < 3) {
        const want = brute(x, y, a, b);
        expect(s.integral).toBeCloseTo(want.integral, 8);
        expect(s.mean).toBeCloseTo(want.mean, 9);
        expect(s.rms).toBeCloseTo(want.rms, 9);
        expect([s.min, s.max, s.tMin, s.tMax]).toEqual([want.min, want.max, want.tMin, want.tMax]);
      }
    }
    console.log(`W1b-A2 B21: prefix sums of 1 M samples built in ${buildMs.toFixed(1)} ms; worst query ${worstMs.toFixed(2)} ms (limit 16 ms, recorded not gated); at most ${worstPrefix} prefix reads`);
    expect(index.area.length + index.square.length).toBe(2 * n);
  });

  it("W1b-A2: a gap is skipped and the duration counts only the time that holds data", () => {
    const x = uniform(11, 0, 10);
    const y = sample(x, () => 2);
    y[4] = NaN;
    y[5] = NaN;
    const s = stats(x, y)!;
    expect(s.duration).toBe(10 - 3);
    expect(s.mean).toBeCloseTo(2, 12);
    expect(s.rms).toBeCloseTo(2, 12);
    expect(s.integral).toBeCloseTo(14, 12);
    expect(s.samples).toBe(11);
    expect(stats(x, Float64Array.from(y, () => NaN))).toBeNull();
  });

  it("W1b-A2: reversed, clipped, outside, point and constant windows; a repeated x is a vertical step", () => {
    const x = uniform(101, 0, 1);
    const y = sample(x, (t) => t);
    const swapped = windowStats(buildStatsIndex(x, y), 0.8, 0.2)!;
    expect([swapped.from, swapped.to]).toEqual([0.2, 0.8]);
    const clipped = stats(x, y, -5, 5)!;
    expect([clipped.from, clipped.to]).toEqual([0, 1]);
    expect(stats(x, y, 2, 3)).toBeNull();
    expect(stats(x, y, NaN, 1)).toBeNull();
    const point = stats(x, y, 0.5, 0.5)!;
    expect([point.min, point.max, point.mean, point.rms, point.integral, point.duration]).toEqual([0.5, 0.5, 0.5, 0.5, 0, 0]);
    const flat = stats(x, sample(x, () => -3))!;
    expect([flat.min, flat.max, flat.mean, flat.rms]).toEqual([-3, -3, -3, 3]);
    // 0 for x < 1, a step to 1 at x = 1 (repeated x), 1 after: the integral over [0, 2] is 1.
    const step = stats(Float64Array.of(0, 1, 1, 2), Float64Array.of(0, 0, 1, 1))!;
    expect(step.integral).toBeCloseTo(1, 12);
    expect(step.mean).toBeCloseTo(0.5, 12);
    expect(step.rms).toBeCloseTo(Math.SQRT1_2, 12);
  });

  it("W1b-A2: a sweep that runs downwards gives the statistics of the same data read upwards", () => {
    const up = uniform(201, 0, 2);
    const yUp = sample(up, (t) => t * t);
    const down = Float64Array.from(up).reverse();
    const yDown = Float64Array.from(yUp).reverse();
    const a = stats(up, yUp, 0.3, 1.7)!;
    const b = stats(down, yDown, 0.3, 1.7)!;
    for (const key of ["mean", "rms", "integral", "min", "max", "tMin", "tMax", "duration"] as const) expect(b[key], key).toBeCloseTo(a[key], 12);
  });
});
