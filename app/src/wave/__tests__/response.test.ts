import { describe, expect, it } from "vitest";
import { analogBytes } from "../__fixtures__/load";
import { joinPhase } from "../model/analog";
import type { AnalogModel } from "../model/types";
import { parseCsvBytes } from "../parse/csv";
import { responseMetrics, toResponseInput, unwrapPhase, type ResponseInput, type ResponseMetrics, type Result } from "../query/measure-analog";
import { bode, db, degrees, logGrid, wrapDeg } from "./analog-support";

// W1b-A5: frequency-response readouts (MEA-05): -3 dB, 0 dB crossings, peak, phase and gain margin.

function must(result: Result<ResponseMetrics>): ResponseMetrics {
  if (!result.ok) throw new Error(`response failed: ${result.reason}`);
  return result;
}

function load(file: string): AnalogModel {
  const outcome = parseCsvBytes(analogBytes(file));
  if (!outcome.ok) throw new Error(outcome.error.message);
  return outcome.model;
}

/** The input of a bode data set. */
const input = (b: { f: Float64Array; gainDb: Float64Array; phaseDeg: Float64Array }, phase = true): ResponseInput =>
  (phase ? { freq: b.f, gainDb: b.gainDb, phaseDeg: b.phaseDeg } : { freq: b.f, gainDb: b.gainDb });

const FP = 1 / (2 * Math.PI * 1e3 * 1e-6);
const onePole = (fp: number) => (hz: number): [number, number] => [-10 * Math.log10(1 + (hz / fp) ** 2), -degrees(Math.atan(hz / fp))];
const reading = (r: { ok: boolean; value?: number }): number => { if (!r.ok) throw new Error("not reached"); return r.value!; };

describe("W1b-A5 one pole", () => {
  it("W1b-A5: the -3 dB frequency is 1/(2 pi RC) within 0.5 % at 20 points per decade or more, whatever the start of the sweep", () => {
    let worst = 0;
    for (const start of [1, 3.7, 10]) {
      for (const perDecade of [20, 40, 100]) {
        const r = must(responseMetrics(input(bode(logGrid(start, 1e5, perDecade), onePole(FP)))));
        const error = Math.abs(reading(r.bandwidth) / FP - 1);
        worst = Math.max(worst, error);
        expect(error, `start ${start} Hz, ${perDecade} per decade`).toBeLessThan(0.005);
      }
    }
    console.log(`W1b-A5: -3 dB frequency, worst error over starts 1, 3.7, 10 Hz and 20, 40, 100 points per decade: ${(worst * 100).toFixed(3)} %`);
  });

  it("W1b-A5: the recorded one-pole shape (rc-ac.csv with phase.csv) reads -3.01 dB and -45 degrees at 1/(2 pi RC)", () => {
    const joined = joinPhase(load("rc-ac.csv"), load("phase.csv"));
    expect(joined.joined).toBe(true);
    const m = joined.model;
    const r = must(responseMetrics(toResponseInput(m.x, m.traces[0]!, m.traces[1]!), { at: FP }));
    expect(Math.abs(r.gainAt! + 3.0103)).toBeLessThan(0.05);
    expect(Math.abs(r.phase!.phaseAt! + 45)).toBeLessThan(0.5);
    expect(Math.abs(reading(r.bandwidth) / 159.15494309189535 - 1)).toBeLessThan(0.005);
    expect(r.dcGainDb).toBeCloseTo(-0.0171, 3);
    expect(r.zeroDb).toEqual([]);
    expect(r.unityGain).toEqual({ ok: false, reason: "not-reached" });
  });

  it("W1b-A5: a sweep that starts above the pole, or ends before the -3 dB point, prints not-reached and extrapolates nothing", () => {
    const above = must(responseMetrics(input(bode(logGrid(1e4, 1e7, 20), onePole(1e3)))));
    expect(above.bandwidth).toEqual({ ok: false, reason: "not-reached" });
    const short = must(responseMetrics(input(bode(logGrid(1, 100, 20), onePole(1e3)))));
    expect(short.bandwidth).toEqual({ ok: false, reason: "not-reached" });
    expect(short.unityGain).toEqual({ ok: false, reason: "not-reached" });
    expect(short.gainAt).toBeNull();
    expect(must(responseMetrics(input(bode(logGrid(1, 100, 20), onePole(1e3))), { at: 1e6 })).gainAt).toBeNull();
    expect(must(responseMetrics(input(bode(logGrid(1, 100, 20), onePole(1e3))), { at: 10 })).gainAt).toBeCloseTo(-4.3e-4, 4);
  });
});

describe("W1b-A5 phase and gain margin", () => {
  it("W1b-A5: an integrator gives a phase margin of 90 degrees +-1 and the unity-gain frequency within 0.5 %", () => {
    for (const start of [10, 13.3]) {
      const b = bode(logGrid(start, 1e6, 20), (hz) => [-db(hz / 1e3), -90]);
      const r = must(responseMetrics(input(b)));
      expect(Math.abs(reading(r.unityGain) / 1e3 - 1)).toBeLessThan(0.005);
      expect(Math.abs(reading(r.phase!.phaseMargin) - 90)).toBeLessThan(1);
      expect(r.phase!.phi0).toBe(0);
      expect(r.phase!.gainMargin).toEqual({ ok: false, reason: "not-reached" });
    }
  });

  it("W1b-A5: an inverting two-pole stage (A0 = 1000, poles at 1 kHz and 1 MHz) gives 52 degrees +-1, from the recorded shape and from data", () => {
    const joined = joinPhase(load("two-pole/ac.csv"), load("two-pole/phase.csv"));
    expect(joined.joined).toBe(true);
    const m = joined.model;
    const r = must(responseMetrics(toResponseInput(m.x, m.traces[0]!, m.traces[1]!)));
    expect(r.phase!.phi0Auto).toBe(180);
    expect(Math.abs(reading(r.phase!.phaseMargin) - 52)).toBeLessThan(1);
    expect(Math.abs(reading(r.phase!.phaseMargin) - 51.9002)).toBeLessThan(0.05);
    expect(Math.abs(reading(r.unityGain) / 786150.918 - 1)).toBeLessThan(0.005);
    // The first draft printed 180 + phase = 231.9 for this stage: the same readout with the loop sign forced to non-inverting.
    const flat = must(responseMetrics(toResponseInput(m.x, m.traces[0]!, m.traces[1]!), { loop: "noninverting" }));
    expect(flat.phase!.phi0).toBe(0);
    expect(Math.abs(reading(flat.phase!.phaseMargin) - 231.9)).toBeLessThan(0.1);
    expect(must(responseMetrics(toResponseInput(m.x, m.traces[0]!, m.traces[1]!), { loop: "inverting" })).phase!.phi0).toBe(180);
    expect(r.phase!.f180).toEqual({ ok: false, reason: "not-reached" });
  });

  it("W1b-A5: a phase that starts at -180 degrees gives the same margin as one that starts at +180", () => {
    const h = (sign: 1 | -1) => (hz: number): [number, number] => [db(1000 / Math.sqrt((1 + (hz / 1e3) ** 2) * (1 + (hz / 1e6) ** 2))), sign * 180 - degrees(Math.atan(hz / 1e3)) - degrees(Math.atan(hz / 1e6))];
    const f = logGrid(1, 1e8, 20);
    const plus = bode(f, h(1));
    const minus = bode(f, h(-1));
    minus.phaseDeg[0] = -180; // exactly -180, the next sample wraps to +179.94
    expect(minus.phaseDeg[1]!).toBeGreaterThan(179);
    const a = must(responseMetrics(input(plus)));
    const b = must(responseMetrics(input(minus)));
    expect(a.phase!.phi0).toBe(180);
    expect(b.phase!.phi0).toBe(-180);
    expect(Math.abs(reading(b.phase!.phaseMargin) - 52)).toBeLessThan(1);
    expect(reading(b.phase!.phaseMargin)).toBeCloseTo(reading(a.phase!.phaseMargin), 6);
  });

  it("W1b-A5: three equal poles (A0 = 4): phase margin 27.2 degrees, 180 degrees of lag at 1.732 p and a gain margin of 6.02 dB", () => {
    const p = 1000;
    const b = bode(logGrid(1, 1e5, 40), (hz) => [db(4) - 30 * Math.log10(1 + (hz / p) ** 2), -3 * degrees(Math.atan(hz / p))]);
    const r = must(responseMetrics(input(b)));
    expect(Math.abs(reading(r.phase!.phaseMargin) - 27.2)).toBeLessThan(0.3);
    expect(Math.abs(reading(r.phase!.f180) / (Math.sqrt(3) * p) - 1)).toBeLessThan(0.005);
    expect(Math.abs(reading(r.phase!.gainMargin) - 6.02)).toBeLessThan(0.1);
    expect(Math.abs(reading(r.unityGain) / (1.2328 * p) - 1)).toBeLessThan(0.005);
  });

  it("W1b-A5: unwrapPhase follows a wrap from +170 to -170 as +20 degrees, and leaves a smooth curve alone", () => {
    expect(Array.from(unwrapPhase([170, -170, -150, 170, -170]))).toEqual([170, 190, 210, 170, 190]);
    expect(Array.from(unwrapPhase([0, -10, -20]))).toEqual([0, -10, -20]);
    expect(Array.from(unwrapPhase([-179, 179, 178]))).toEqual([-179, -181, -182]);
    expect(unwrapPhase([1, NaN, 3])[1]).toBeNaN();
    expect(wrapDeg(190)).toBe(-170);
  });
});

describe("W1b-A5 crossings and peaks", () => {
  it("W1b-A5: a peaked response with three 0 dB crossings reports the last downward one and lists all three", () => {
    const g = (u: number): number => 20 - 10 * (u - 1) + 18 * Math.exp(-(((u - 4) / 0.3) ** 2));
    const f = logGrid(10, 1e7, 40);
    const r = must(responseMetrics({ freq: f, gainDb: Float64Array.from(f, (hz) => g(Math.log10(hz))) }));
    // Reference: scan the analytic curve on a very fine grid for sign changes (>= 0 is "above", as in the code).
    const truth: { freq: number; falling: boolean }[] = [];
    let prev = g(1);
    for (let k = 1; k <= 600000; k++) {
      const u = 1 + (6 * k) / 600000;
      const now = g(u);
      if (prev >= 0 && now < 0) truth.push({ freq: Math.pow(10, u), falling: true });
      else if (prev < 0 && now >= 0) truth.push({ freq: Math.pow(10, u), falling: false });
      prev = now;
    }
    expect(truth.map((c) => c.falling)).toEqual([true, false, true]);
    expect(r.zeroDb.length).toBe(3);
    expect(r.zeroDb.map((c) => c.falling)).toEqual([true, false, true]);
    r.zeroDb.forEach((c, i) => expect(Math.abs(c.freq / truth[i]!.freq - 1), `crossing ${i}`).toBeLessThan(0.01));
    expect(reading(r.unityGain)).toBe(r.zeroDb[2]!.freq);
    expect(r.zeroDb[2]!.falling).toBe(true);
  });

  it("W1b-A5: a Q = 10 resonance peak is within 0.5 dB at 80 points per decade (parabola over log f; 0.69 dB worst case at 40); an edge-of-sweep peak is labelled sampled", () => {
    const Q = 10;
    const f0 = 1000;
    const h = (hz: number): [number, number] => { const r = hz / f0; return [-10 * Math.log10((1 - r * r) ** 2 + (r / Q) ** 2), 0]; };
    const truth = 20 * Math.log10(Q / Math.sqrt(1 - 1 / (4 * Q * Q)));
    const worst: Record<number, number> = {};
    for (const perDecade of [40, 80]) {
      for (let offset = 0; offset < 20; offset++) {
        const start = 1 * Math.pow(10, offset / (20 * perDecade));
        const r = must(responseMetrics({ freq: logGrid(start, 1e5, perDecade), gainDb: Float64Array.from(logGrid(start, 1e5, perDecade), (hz) => h(hz)[0]) }));
        expect(r.peak.refined).toBe(true);
        worst[perDecade] = Math.max(worst[perDecade] ?? 0, Math.abs(r.peak.gainDb - truth));
      }
    }
    console.log(`W1b-A5: Q = 10 peak, worst error over 20 grid offsets: ${worst[40]!.toFixed(3)} dB at 40 points per decade, ${worst[80]!.toFixed(3)} dB at 80`);
    // The parabola in dB over log f is within 0.5 dB from about 60 points per decade on; at the workbench default of 40 the
    // worst grid offset reads 0.69 dB low (the samples are 0.025 decade apart, a Q = 10 peak is 0.043 decade wide at -3 dB).
    expect(worst[80]!).toBeLessThan(0.5);
    expect(worst[40]!).toBeLessThan(1);
    const mono = must(responseMetrics({ freq: logGrid(1, 1e4, 20), gainDb: Float64Array.from(logGrid(1, 1e4, 20), (hz) => -hz) }));
    expect(mono.peak).toMatchObject({ freq: 1, refined: false });
  });

  it("W1b-A5: odd input is tolerated: non-positive frequencies and gaps dropped, a descending sweep read upwards, too little data a typed failure", () => {
    const f = logGrid(1, 1e5, 20);
    const gain = Float64Array.from(f, (hz) => onePole(FP)(hz)[0]);
    const dirty = { freq: Float64Array.from([0, -5, ...f]), gainDb: Float64Array.from([0, 0, ...gain]) };
    gain[10] = NaN;
    const reference = must(responseMetrics({ freq: f, gainDb: Float64Array.from(f, (hz) => onePole(FP)(hz)[0]) }));
    expect(reading(must(responseMetrics(dirty)).bandwidth)).toBeCloseTo(reading(reference.bandwidth), 9);
    const reversed = { freq: Float64Array.from(f).reverse(), gainDb: Float64Array.from(f, (hz) => onePole(FP)(hz)[0]).reverse() };
    expect(reading(must(responseMetrics(reversed)).bandwidth)).toBeCloseTo(reading(reference.bandwidth), 9);
    expect(responseMetrics({ freq: Float64Array.of(1), gainDb: Float64Array.of(0) })).toEqual({ ok: false, reason: "no-data" });
  });

  it("W1b-A5: toResponseInput takes a magnitude trace as linear volts and a db trace as it is", () => {
    const f = Float64Array.of(1, 10, 100);
    const fromMag = toResponseInput(f, { role: "mag", y: Float64Array.of(1, 0.5, 0) });
    expect(fromMag.gainDb[0]).toBe(0);
    expect(fromMag.gainDb[1]).toBeCloseTo(-6.0206, 4);
    expect(fromMag.gainDb[2]).toBe(-200);
    const db = Float64Array.of(3, 2, 1);
    expect(toResponseInput(f, { role: "db", y: db }).gainDb).toBe(db);
    expect(toResponseInput(f, { role: "db", y: db }).phaseDeg).toBeUndefined();
  });
});
