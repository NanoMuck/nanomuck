// W5a-A6 (AXS-10): the pyramid, built because one pass over 1 M x 6 samples does not fit a frame, equals the brute force.
import { describe, expect, it } from "vitest";
import { envelope } from "../query/decimate";
import { FAN, buildPyramid, envelopePyramid } from "../ui/analog/pyramid";

/** A small seeded generator (mulberry32). */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t = (t + Math.imul(t ^ (t >>> 7), t | 61)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("W5a-A6 min-max pyramid", () => {
  it("W5a-A6 the pyramid envelope equals the brute-force envelope for random traces, windows and widths", () => {
    const next = random(7);
    for (const n of [1, FAN - 1, FAN * FAN + 3, 70_001]) {
      let t = 0;
      // Uneven steps, duplicated x (vertical steps), gaps and long runs of gaps.
      const x = Float64Array.from({ length: n }, () => (t += next() < 0.05 ? 0 : next()));
      const y = Float64Array.from({ length: n }, (_, i) => (next() < 0.03 || (i > n / 2 && i < n / 2 + 700) ? NaN : (next() - 0.5) * 100));
      const pyramid = buildPyramid(y);
      for (let k = 0; k < 60; k++) {
        const a = k === 0 ? x[0]! : x[0]! + next() * (t - x[0]!);
        const b = k === 0 ? x[n - 1]! : a + next() * (t - a) + 1e-9;
        const columns = 1 + Math.floor(next() * 900);
        const brute = envelope(x, y, a, b, columns);
        const fast = envelopePyramid(x, y, pyramid, a, b, columns);
        expect([fast.lo, fast.hi]).toEqual([brute.lo, brute.hi]);
        expect(fast.count).toEqual(brute.count);
        expect(fast.min).toEqual(brute.min);
        expect(fast.max).toEqual(brute.max);
      }
    }
  });

  it("W5a-A6 a one-sample spike survives 1 M samples in 1,200 columns; the times of both ways are logged", () => {
    const n = 1_000_000;
    const x = Float64Array.from({ length: n }, (_, i) => i);
    const traces = Array.from({ length: 6 }, (_, c) => Float64Array.from({ length: n }, (_v, i) => (i === 612_345 && c === 0 ? 1000 : Math.sin(i / 997 + c))));
    const pyramids = traces.map((y) => buildPyramid(y));
    const time = (run: () => void) => { const t0 = performance.now(); for (let i = 0; i < 5; i++) run(); return (performance.now() - t0) / 5; };
    const brute = time(() => { for (const y of traces) envelope(x, y, 0, n - 1, 1200, undefined, false); });
    const fast = time(() => { traces.forEach((y, c) => envelopePyramid(x, y, pyramids[c]!, 0, n - 1, 1200)); });
    console.log(`W5a-A6: 1 M x 6 envelope per frame: brute force ${brute.toFixed(1)} ms, pyramid ${fast.toFixed(2)} ms\n`);
    const env = envelopePyramid(x, traces[0]!, pyramids[0]!, 0, n - 1, 1200);
    expect(Math.max(...env.max)).toBe(1000);
    expect(env.max[Math.floor((612_345 * 1200) / (n - 1))]).toBe(1000);
  });
});
