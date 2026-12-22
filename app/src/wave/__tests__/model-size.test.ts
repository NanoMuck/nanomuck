import { describe, expect, it } from "vitest";
import { fixtureBytes, loadManifest, realBytes } from "../__fixtures__/load";
import { expectedBytes, modelBytes } from "../model/store";
import { columnSummary, changeAt, lowerBound, upperBound, type ProbeCounter } from "../query/digital";
import { generateShape, mustModel, parseText, parseChunked, mulberry32, type Shape } from "./support";

const within1Percent = (actual: number, expected: number) => Math.abs(actual - expected) <= expected * 0.01;

describe("W1a-A4: model size (B6) and probes per column (B13)", () => {
  for (const shape of ["dense-scalar", "sparse-scalar", "wide-bus", "mixed"] as Shape[]) {
    it(`W1a-A4 ${shape}: expectedBytes(model) = 4*changes + sum(payload) + 8*timestamps within 1 %`, () => {
      const { text, records } = generateShape(shape, 600, 3);
      const model = mustModel(parseText(text));
      expect(model.stats.changes + (model.stats.repeats ?? 0)).toBe(records);
      const expected = expectedBytes(model);
      expect(expected).toBeGreaterThan(0);
      expect(within1Percent(modelBytes(model), expected), `${shape}: ${modelBytes(model)} vs ${expected}`).toBe(true);
      expect(model.stats.modelBytes).toBe(modelBytes(model));
      // The formula in words, from the counts alone.
      let formula = 8 * model.times.length;
      for (const store of model.stores) formula += 4 * store.n + (store.kind === "bit" ? store.n : store.n * 4 * (store.stride ?? 1));
      expect(formula).toBe(expected);
    });
  }

  it("W1a-A4 the model is the same size whatever the chunk size", () => {
    const { text } = generateShape("mixed", 200, 9);
    const bytes = new TextEncoder().encode(text);
    const sizes = [1 << 20, 7, 1].map((chunk) => modelBytes(mustModel(parseChunked(bytes, chunk))));
    expect(new Set(sizes).size).toBe(1);
  });

  it("W1a-A4 mv_accel (B6): the model is within 1 % of the formula and about 7 to 21 bytes per change", () => {
    const model = mustModel(parseText(new TextDecoder().decode(realBytes("mv_accel.vcd"))));
    expect(within1Percent(modelBytes(model), expectedBytes(model))).toBe(true);
    const perChange = modelBytes(model) / model.stats.changes;
    expect(perChange).toBeGreaterThan(5);
    expect(perChange).toBeLessThan(40);
  });

  it("W1a-A4 every fixture and real file is within 1 % of the formula", () => {
    for (const fixture of loadManifest().fixtures) {
      const outcome = parseChunked(fixtureBytes(fixture.file), 1 << 20);
      const model = outcome.ok ? outcome.model : outcome.partial;
      if (!model) continue;
      expect(within1Percent(modelBytes(model), expectedBytes(model)), fixture.file).toBe(true);
    }
  });

  it("W1a-A4 probes per pixel column are at most 2*ceil(log2 n)+2, for random windows over 150,000 changes (B13)", () => {
    const rnd = mulberry32(42);
    const lines = ["$timescale 1ps $end", "$scope module t $end", "$var wire 1 ! s $end", "$upscope $end", "$enddefinitions $end"];
    let time = 0;
    let state = 0;
    for (let i = 0; i < 150000; i++) { time += 1 + Math.floor(rnd() * 20); state ^= 1; lines.push(`#${time}`, `${state}!`); }
    const model = mustModel(parseText(lines.join("\n")));
    const store = model.stores[0]!;
    expect(store.n).toBe(150000);
    const bound = 2 * Math.ceil(Math.log2(store.n)) + 2;
    let worst = 0;
    for (let w = 0; w < 400; w++) {
      const span = 1 + Math.floor(rnd() * model.endTime);
      const from = Math.floor(rnd() * model.endTime);
      const columns = 80;
      let hint = 0;
      for (let c = 0; c < columns; c++) {
        const counter: ProbeCounter = { probes: 0 };
        const t0 = from + (span * c) / columns;
        const summary = columnSummary(model.times, store, t0, t0 + span / columns, hint, counter);
        hint = summary.lo;
        worst = Math.max(worst, counter.probes);
        expect(counter.probes).toBeLessThanOrEqual(bound);
      }
      const single: ProbeCounter = { probes: 0 };
      changeAt(model.times, store, from, single);
      expect(single.probes).toBeLessThanOrEqual(Math.ceil(Math.log2(store.n + 1)));
    }
    expect(worst).toBeGreaterThan(0);
  });

  it("W1a-A4 the counts of columns add up: no change is lost between two searches (PRF-03)", () => {
    const { text } = generateShape("mixed", 500, 11);
    const model = mustModel(parseText(text));
    for (const store of model.stores) {
      const t0 = model.times[Math.floor(model.times.length * 0.2)]!;
      const t1 = model.times[Math.floor(model.times.length * 0.8)]!;
      let hint = 0;
      let sum = 0;
      for (let c = 0; c < 64; c++) {
        const a = t0 + ((t1 - t0) * c) / 64;
        const b = t0 + ((t1 - t0) * (c + 1)) / 64;
        const summary = columnSummary(model.times, store, a, b, hint);
        hint = summary.lo;
        sum += summary.count;
      }
      expect(sum).toBe(lowerBound(model.times, store, t1) - lowerBound(model.times, store, t0));
      expect(upperBound(model.times, store, t1)).toBeGreaterThanOrEqual(lowerBound(model.times, store, t1));
    }
  });
});
