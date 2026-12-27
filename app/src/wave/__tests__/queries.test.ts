import { describe, expect, it } from "vitest";
import { fixtureBytes, realBytes } from "../__fixtures__/load";
import type { Store } from "../model/types";
import { NO_STORE, declCount } from "../model/packed";
import { activityCounts, changeAt, columnSummary, gallopLower, lowerBound, nextChange, prevChange, storeOf, upperBound, type ProbeCounter } from "../query/digital";
import { parseVcd } from "../compat-digital";
import { parseVcd as legacyParse } from "./legacy/legacyVcd";
import { generateShape, mulberry32, mustModel, parseChunked, parseText } from "./support";

function randomStore(n: number, seed: number): { store: Store; times: Float64Array } {
  const rnd = mulberry32(seed);
  const times = new Float64Array(n);
  let t = 0;
  for (let i = 0; i < n; i++) { t += 1 + Math.floor(rnd() * 5); times[i] = t; }
  const ts = new Uint32Array(n);
  // Glitches: some changes share a timestamp.
  let at = 0;
  for (let i = 0; i < n; i++) { if (i > 0 && rnd() < 0.2) ts[i] = ts[i - 1]!; else ts[i] = at++; }
  return { store: { kind: "bit", n, ts, state: new Uint8Array(n) }, times };
}

describe("digital queries: search primitives, columns, activity", () => {
  it("lowerBound, upperBound and gallopLower agree with a linear scan on random stores, with glitches", () => {
    for (const n of [0, 1, 2, 3, 17, 300, 2048]) {
      const { store, times } = randomStore(n, n + 1);
      const rnd = mulberry32(n + 99);
      const probes: number[] = [-5, 0, 0.5, times[times.length - 1] ?? 0, (times[times.length - 1] ?? 0) + 3];
      for (let k = 0; k < 60; k++) probes.push(Math.floor(rnd() * ((times[times.length - 1] ?? 10) + 5)) + (k % 2 ? 0.5 : 0));
      for (const t of probes) {
        const lower = Array.from({ length: n }, (_, i) => i).findIndex((i) => times[store.ts[i]!]! >= t);
        const upper = Array.from({ length: n }, (_, i) => i).findIndex((i) => times[store.ts[i]!]! > t);
        expect(lowerBound(times, store, t), `n=${n} t=${t}`).toBe(lower < 0 ? n : lower);
        expect(upperBound(times, store, t)).toBe(upper < 0 ? n : upper);
        for (const hint of [0, Math.floor(n / 3), n - 1, n + 5, -3]) {
          const counter: ProbeCounter = { probes: 0 };
          const got = gallopLower(times, store, t, hint, counter);
          const expected = Math.max(lowerBound(times, store, t), Math.min(Math.max(hint, 0), n));
          expect(got, `gallop n=${n} t=${t} hint=${hint}`).toBe(expected);
          expect(counter.probes).toBeLessThanOrEqual(2 * Math.ceil(Math.log2(n + 1)) + 3);
        }
        expect(changeAt(times, store, t)).toBe(upper < 0 ? n - 1 : upper - 1);
        expect(nextChange(times, store, t)).toBe(upper < 0 ? -1 : upper);
        expect(prevChange(times, store, t)).toBe((lower < 0 ? n : lower) - 1);
      }
    }
  });

  it("a column summary walks forward: its hint never changes the result", () => {
    const { store, times } = randomStore(5000, 8);
    let hint = 0;
    for (let c = 0; c < 200; c++) {
      const t0 = c * 50;
      const withHint = columnSummary(times, store, t0, t0 + 50, hint);
      const without = columnSummary(times, store, t0, t0 + 50);
      expect(withHint).toEqual(without);
      expect(withHint.count).toBe(withHint.hi - withHint.lo);
      expect(withHint.before).toBe(withHint.lo - 1);
      hint = withHint.lo;
    }
    expect(columnSummary(times, store, 1e9, 2e9, 0)).toMatchObject({ lo: 5000, hi: 5000, count: 0 });
    expect(columnSummary(times, store, -9, -1, 99999)).toMatchObject({ lo: 5000, count: 0 });
  });

  it("activity is the number of changes after the initial dump (the first timestamp)", () => {
    const model = mustModel(parseChunked(fixtureBytes("19-aliases.vcd"), 1 << 20));
    expect(Array.from(activityCounts(model))).toEqual([2, 1]);
    const tiny = mustModel(parseChunked(realBytes("tiny8_cpu.vcd"), 1 << 20));
    const activity = activityCounts(tiny);
    expect(activity).toHaveLength(tiny.stores.length);
    expect(Array.from(activity).some((count) => count === 0)).toBe(true);
    expect(Array.from(activity).every((count, s) => count <= tiny.stores[s]!.n)).toBe(true);
  });

  it("storeOf is undefined for a signal that was not loaded, and the header keeps every declaration", () => {
    const text = "$timescale 1ns $end\n$scope module t $end\n$var wire 1 ! a $end\n$var wire 1 \" b $end\n$upscope $end\n$enddefinitions $end\n#0\n0!\n0\"\n#4\n1!\n1\"\n";
    const model = mustModel(parseText(text, { subset: ["t.b"] }));
    expect(declCount(model.header)).toBe(2);
    expect(storeOf(model, 0)).toBeUndefined();
    expect(model.header.store[0]).toBe(NO_STORE);
    expect(storeOf(model, 1)!.n).toBe(2);
  });

  it("the parser keeps up: at least 2 times faster than the legacy parseVcd on the same generated file, and at least 25 MB/s", () => {
    // docs/WAVEFORM_V2.md 6.3 step 2. The legacy parser is the oracle kept in __tests__/legacy.
    // Measured so that a busy PC does not decide: a file large enough for steady times (about 27 MB), the two in turn, so that both get the
    // quiet and the busy moments, and the best of five runs of each.
    const { text, records } = generateShape("mixed", 120000, 5);
    const bytes = new TextEncoder().encode(text);
    expect(records).toBeGreaterThan(1500000);
    let mine = Infinity, legacy = Infinity;
    const time = (run: () => void) => { const start = performance.now(); run(); return performance.now() - start; };
    for (let round = 0; round < 5; round++) {
      mine = Math.min(mine, time(() => { const outcome = parseChunked(bytes, 1 << 20); if (!outcome.ok) throw new Error("parse failed"); }));
      legacy = Math.min(legacy, time(() => { void legacyParse(text); }));
    }
    expect(bytes.length / 1048576 / (mine / 1000), `${(bytes.length / 1048576 / (mine / 1000)).toFixed(0)} MB/s`).toBeGreaterThan(25);
    expect(legacy / mine, `legacy ${legacy.toFixed(0)} ms, new ${mine.toFixed(0)} ms`).toBeGreaterThan(2);
    expect(parseVcd("").signals).toEqual([]);
  });
});
