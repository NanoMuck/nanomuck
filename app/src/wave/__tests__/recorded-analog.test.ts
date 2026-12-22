import { describe, expect, it } from "vitest";
import { analogBytes, ANALOG_DIR, REPO_ROOT } from "../__fixtures__/load";
import { joinPhase } from "../model/analog";
import type { AnalogModel } from "../model/types";
import { parseCsvBytes } from "../parse/csv";
import { buildStatsIndex, crossings, edgeMetrics, pulseMetrics, responseMetrics, toResponseInput, windowStats, type Result } from "../query/measure-analog";

// W1b-A10: MEA-01 to MEA-05 on the recorded runs agree with the results recorded for them.
//
// WHAT "RECORDED" MEANS HERE, stated plainly (the plan asked for `.meas` results where they exist):
//  - No `.meas` result exists anywhere in the repository or in the fixtures.
//  - The one REAL ngspice run with recorded results is examples/pwm-analog-chip/layout/combined/fullchip-rc.csv (tt, 27 C,
//    1.8 V, 3,103 samples) with fullchip-rc-performance.json. Those numbers were computed by the product's own Python
//    scripts (scripts/verify-fullchip-rc.py and review-fullchip-rc.py) from the same CSV, independently of this code, so
//    they are the reference for MEA-01, MEA-02 and MEA-03 below.
//  - The RC, RLC, two-pole and PWM files of app/e2e/fixtures/wave/analog are ANALYTIC STAND-INS (the manifest says so: a
//    run needs the managed WSL distribution, which the milestone may not write to). Their `expect` blocks are closed-form
//    values, and MEA-04 and MEA-05 are checked against those. Nothing here claims agreement with a real ngspice `.meas`.

// Node built-ins have no types in this app's tsconfig (see ui/ui.tokens.test.ts); the test itself runs in Node.
// @ts-ignore
const { readFileSync } = await import("node:fs");

const COMBINED = `${REPO_ROOT}examples/pwm-analog-chip/layout/combined/`;

function must<T>(result: Result<T>): T & { ok: true } {
  if (!result.ok) throw new Error(`measurement failed: ${result.reason}`);
  return result;
}

function load(bytes: Uint8Array): AnalogModel {
  const outcome = parseCsvBytes(bytes);
  if (!outcome.ok) throw new Error(outcome.error.message);
  return outcome.model;
}

const manifest = JSON.parse(readFileSync(`${ANALOG_DIR}manifest.json`, "utf8")) as { fixtures: { file: string; expect: Record<string, any> }[] };
const expectOf = (file: string): Record<string, any> => manifest.fixtures.find((f) => f.file === file)!.expect;

describe("W1b-A10 the real recorded run (fullchip-rc.csv) against its recorded results", () => {
  const model = load(new Uint8Array(readFileSync(`${COMBINED}characterization/fullchip-rc.csv`)));
  const perf = JSON.parse(readFileSync(`${COMBINED}fullchip-rc-performance.json`, "utf8")) as Record<string, any>;
  const trace = (name: string) => model.traces.find((t) => t.name === name)!;
  const last = model.x.length - 1;

  it("W1b-A10: the CSV and its record belong together (samples, stop time, header)", () => {
    expect(model.x.length).toBe(perf.samples);
    expect(model.x[last]!).toBeGreaterThanOrEqual(perf.stopS * 0.999);
    expect(model.traces.map((t) => t.name)).toEqual(["v(CLK)", "v(RST)", "v(PWM)", "v(FILTER)", "v(PADOUT)", "i(VDD)"]);
    expect(model.issuesCounted).toBe(0);
    expect(perf.waveform).toBe("layout/combined/characterization/fullchip-rc.csv");
  });

  it("W1b-A10: MEA-02 minimum and maximum of v(PWM) equal the recorded pwmMinV and pwmMaxV", () => {
    const s = windowStats(buildStatsIndex(model.x, trace("v(PWM)").y), model.x[0]!, model.x[last]!)!;
    expect(s.min).toBeCloseTo(perf.pwmMinV, 9);
    expect(s.max).toBeCloseTo(perf.pwmMaxV, 9);
  });

  it("W1b-A10: MEA-02 mean, ripple and supply current over the last period equal lastPeriodMeasurements", () => {
    const recorded = perf.lastPeriodMeasurements as Record<string, any>;
    // The window of review-fullchip-rc.py: the rows from stopS - 1.6 us on, ends on samples.
    const first = model.x.findIndex((t) => t >= perf.stopS - 1.6e-6);
    const from = model.x[first]!;
    const to = model.x[last]!;
    const out = windowStats(buildStatsIndex(model.x, trace("v(PADOUT)").y), from, to)!;
    const supply = windowStats(buildStatsIndex(model.x, trace("i(VDD)").y), from, to)!;
    expect(out.duration).toBeCloseTo(recorded.durationS, 15);
    expect(Math.abs(out.mean / recorded.outputMeanV - 1)).toBeLessThan(1e-9);
    expect(out.peakToPeak).toBeCloseTo(recorded.outputRippleV, 9);
    expect(Math.abs(-supply.mean / recorded.supplyMeanA - 1)).toBeLessThan(1e-9);
    expect(-supply.min).toBeCloseTo(recorded.supplyPeakA, 12);
    expect(out.samples).toBe(model.x.length - first);
  });

  it("W1b-A10: MEA-03 the rising crossings of v(PWM) at Vdd/2 end in the recorded pwmRisingTimesS, sample for sample", () => {
    const result = must(crossings(model.x, trace("v(PWM)").y, 0.9, { edge: "rising" }));
    const recorded = perf.pwmRisingTimesS as number[];
    expect(result.crossings.length).toBe(recorded.length);
    // The record keeps the first SAMPLE at or above the level; the crossing is interpolated inside the interval before it.
    result.crossings.forEach((c, k) => {
      expect(model.x[c.index + 1]!, `edge ${k}`).toBe(recorded[k]);
      expect(c.x).toBeGreaterThan(model.x[c.index]!);
      expect(c.x).toBeLessThanOrEqual(recorded[k]!);
    });
  });

  it("W1b-A10: MEA-01 the PWM period is the recorded pwmPeriodsS within one sample interval, and duty is a plausible fraction", () => {
    const recorded = (perf.lastPeriodMeasurements.pwmPeriodsS as number[]).reduce((s, v) => s + v, 0) / perf.lastPeriodMeasurements.pwmPeriodsS.length;
    const p = must(pulseMetrics(model.x, trace("v(PWM)").y, { level: 0.9 }));
    const crossing = must(crossings(model.x, trace("v(PWM)").y, 0.9, { edge: "rising" }));
    const interval = Math.max(...crossing.crossings.map((c) => model.x[c.index + 1]! - model.x[c.index]!));
    expect(Math.abs(p.period! - recorded)).toBeLessThanOrEqual(interval + 1e-12);
    expect(Math.abs(p.period! / 1.6e-6 - 1)).toBeLessThan(0.01);
    expect(p.duty!).toBeGreaterThan(0.05);
    expect(p.duty!).toBeLessThan(0.95);
    expect(p.levelMethod).toBe("typed");
  });
});

describe("W1b-A10 the real 33-column slice", () => {
  it("W1b-A10: every column measures: finite statistics with min <= mean <= max, the unit from the name, no issue", () => {
    const model = load(analogBytes("real-33col-2000rows.csv"));
    expect(model.traces.length).toBe(32);
    const last = model.x.length - 1;
    for (const t of model.traces) {
      const s = windowStats(buildStatsIndex(model.x, t.y), model.x[0]!, model.x[last]!)!;
      expect(Number.isFinite(s.mean) && Number.isFinite(s.rms) && Number.isFinite(s.integral), t.name).toBe(true);
      expect(s.min, t.name).toBeLessThanOrEqual(s.mean + 1e-12);
      expect(s.mean, t.name).toBeLessThanOrEqual(s.max + 1e-12);
      expect(s.rms + 1e-12, t.name).toBeGreaterThanOrEqual(Math.abs(s.mean));
      expect(t.unit, t.name).toBe(t.name.startsWith("i(") ? "A" : "V");
    }
  });
});

describe("W1b-A10 the analytic stand-ins against their manifest expectations", () => {
  it("W1b-A10: MEA-04 RC step: the rise time is the manifest's 2.197 RC (the stand-in ends 6.4 RC after the step: within 2 %)", () => {
    const model = load(analogBytes("rc-tran.csv"));
    const m = must(edgeMetrics(model.x, model.traces.find((t) => t.name === "v(out)")!.y, { from: 0 }));
    expect(Math.abs(m.riseTime! / expectOf("rc-tran.csv").riseTime10to90Seconds - 1)).toBeLessThan(0.02);
  });

  it("W1b-A10: MEA-04 RLC step: the overshoot is the manifest's 52.66 % within 1 point and the peak is at 53.03 us within one sample", () => {
    const expected = expectOf("rlc-step.csv");
    const model = load(analogBytes("rlc-step.csv"));
    const y = model.traces.find((t) => t.name === "v(out)")!.y;
    // With the final value typed (the user knows it is 1 V) the metrics read whatever the tail does ...
    const m = must(edgeMetrics(model.x, y, { from: 0, explicit: { base: 0, top: expected.finalValue } }));
    expect(Math.abs(m.overshoot * 100 - expected.overshootPercent)).toBeLessThan(1);
    // ... and the measured settled level (median of the last 20 %) gives the same overshoot where the tail is flat enough to read.
    const auto = edgeMetrics(model.x, y, { from: 0 });
    if (auto.ok) expect(Math.abs(auto.overshoot * 100 - expected.overshootPercent)).toBeLessThan(1);
    else expect(auto.reason).toBe("no-settled-level");
    const stats = windowStats(buildStatsIndex(model.x, y), 0, model.x[model.x.length - 1]!)!;
    const dt = model.x[1]! - model.x[0]!;
    expect(Math.abs(stats.tMax - expected.peakTimeSeconds)).toBeLessThanOrEqual(dt);
  });

  it("W1b-A10: MEA-01 and MEA-02 PWM into an RC: 50 kHz, duty 0.3, 1.8 V high, average 0.54 V", () => {
    const expected = expectOf("pwm-rc.csv");
    const model = load(analogBytes("pwm-rc.csv"));
    const dt = model.x[1]! - model.x[0]!;
    const pwm = model.traces.find((t) => t.name === "v(pwm)")!.y;
    const p = must(pulseMetrics(model.x, pwm));
    expect(Math.abs(p.period! - 1 / expected.pwmHz)).toBeLessThanOrEqual(dt);
    expect(Math.abs(p.duty! - expected.duty) * (1 / expected.pwmHz)).toBeLessThanOrEqual(dt);
    const whole = windowStats(buildStatsIndex(model.x, pwm), model.x[0]!, model.x[model.x.length - 1]!)!;
    expect(whole.max).toBeCloseTo(expected.highVolts, 9);
    expect(Math.abs(whole.mean / expected.averageVolts - 1)).toBeLessThan(0.02);
    const out = model.traces.find((t) => t.name === "v(out)")!.y;
    const settled = windowStats(buildStatsIndex(model.x, out), 200e-6, model.x[model.x.length - 1]!)!;
    expect(Math.abs(settled.mean / expected.averageVolts - 1)).toBeLessThan(0.03);
  });

  it("W1b-A10: MEA-05 one pole: -3 dB at the manifest's 159.15 Hz within 0.5 %, phase -45 degrees at it", () => {
    const joined = joinPhase(load(analogBytes("rc-ac.csv")), load(analogBytes("phase.csv")));
    const m = joined.model;
    const r = must(responseMetrics(toResponseInput(m.x, m.traces[0]!, m.traces[1]!), { at: expectOf("rc-ac.csv").minus3dBHz }));
    expect(r.bandwidth.ok && Math.abs(r.bandwidth.value / expectOf("rc-ac.csv").minus3dBHz - 1)).toBeLessThan(0.005);
    expect(Math.abs(r.phase!.phaseAt! - expectOf("phase.csv").phaseAtFcDeg)).toBeLessThan(0.5);
  });

  it("W1b-A10: MEA-05 inverting two-pole: the unity-gain frequency and the 51.9 degree phase margin of the manifest", () => {
    const expected = expectOf("two-pole/ac.csv");
    const joined = joinPhase(load(analogBytes("two-pole/ac.csv")), load(analogBytes("two-pole/phase.csv")));
    const m = joined.model;
    const r = must(responseMetrics(toResponseInput(m.x, m.traces[0]!, m.traces[1]!)));
    expect(r.unityGain.ok && Math.abs(r.unityGain.value / expected.unityGainHz - 1)).toBeLessThan(0.005);
    expect(r.phase!.phaseMargin.ok && Math.abs(r.phase!.phaseMargin.value - expected.phaseMarginDeg)).toBeLessThan(0.2);
    expect(r.phase!.phi0).toBe(expected.dcPhaseDeg);
  });
});
