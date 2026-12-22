import { describe, expect, it } from "vitest";
import { analogBytes } from "../__fixtures__/load";
import { parseCsvBytes } from "../parse/csv";
import { defaultLevel, delay, edgeMetrics, levels, pulseMetrics, type Result } from "../query/measure-analog";
import { overshootOf, pwm, rcStep, sample, secondOrderStep, uniform } from "./analog-support";

// W1b-A3: levels, edges, overshoot, settling, delay, slew and analog pulse metrics (MEA-01, MEA-04).

function must<T>(result: Result<T>): T & { ok: true } {
  if (!result.ok) throw new Error(`measurement failed: ${result.reason} ${JSON.stringify(result.detail ?? {})}`);
  return result;
}

const TAU = 1e-3;
const STEP_AT = 0.5e-3;

describe("W1b-A3 RC step", () => {
  it("W1b-A3: an RC step of 1 V gives a 10-90 rise time of 2.197 RC within 1 % and 0 % overshoot", () => {
    const x = uniform(1001, 0, 10e-3);
    const y = sample(x, rcStep(TAU, STEP_AT));
    const m = must(edgeMetrics(x, y, { from: 0 }));
    expect(Math.abs(m.riseTime! / (2.197 * TAU) - 1)).toBeLessThan(0.01);
    expect(Math.abs(m.riseTime! - 2.1972e-3)).toBeLessThan(5e-6);
    expect(m.overshoot).toBeLessThan(0.01);
    expect(m.undershoot).toBe(0);
    expect([m.base, m.method, m.direction, m.fallTime]).toEqual([0, "tail", 1, null]);
    expect(m.top).toBeGreaterThan(0.999);
    expect(m.lowLevel).toBeCloseTo(0.1 * m.amplitude, 12);
    expect(m.highLevel).toBeCloseTo(0.9 * m.amplitude, 12);
  });

  it("W1b-A3: the recorded RC shape (rc-tran.csv) gives the manifest's rise time", () => {
    const outcome = parseCsvBytes(analogBytes("rc-tran.csv"));
    if (!outcome.ok) throw new Error(outcome.error.message);
    const out = outcome.model.traces.find((t) => t.name === "v(out)")!;
    const m = must(edgeMetrics(outcome.model.x, out.y, { from: 0 }));
    // The stand-in ends 6.4 RC after the step, where the curve still sits at 0.9983: the settled level (median of the
    // last 20 %) is 0.9966, 0.34 % short of the final value, and the 90 % level moves with it. The rise time is the exact
    // one for THAT level (0.2 %: this checks the interpolation) and within 2 % of the nominal 2.197 RC (the cost of a
    // span that ends before the curve has settled; a settled span gives 0.1 %, see the generated test above).
    const exact = -TAU * Math.log(1 - 0.9 * m.top) + TAU * Math.log(1 - 0.1 * m.top);
    expect(Math.abs(m.riseTime! / exact - 1)).toBeLessThan(0.002);
    expect(Math.abs(m.riseTime! / 0.0021972245773362194 - 1)).toBeLessThan(0.02);
    expect(m.overshoot).toBeLessThan(0.01);
  });

  it("W1b-A3: the 20/80 option reads ln 4 RC; the falling edge of the same curve reads the same time with the direction flipped", () => {
    const x = uniform(2001, 0, 10e-3);
    const y = sample(x, rcStep(TAU, STEP_AT));
    const m = must(edgeMetrics(x, y, { from: 0, low: 0.2, high: 0.8 }));
    expect(Math.abs(m.riseTime! / (Math.log(4) * TAU) - 1)).toBeLessThan(0.01);
    const down = must(edgeMetrics(x, Float64Array.from(y, (v) => 1 - v), { from: 0 }));
    expect([down.direction, down.riseTime]).toEqual([-1, null]);
    expect(Math.abs(down.fallTime! / (2.197 * TAU) - 1)).toBeLessThan(0.01);
    expect(down.overshoot).toBeLessThan(0.01);
    expect(down.base).toBeCloseTo(1, 12);
  });

  it("W1b-A3: delay, settling and slew of the step response are within one sample", () => {
    const x = uniform(2001, 0, 10e-3);
    const dt = x[1]! - x[0]!;
    const yin = sample(x, (t) => (t >= STEP_AT ? 1 : 0));
    const yout = sample(x, rcStep(TAU, STEP_AT));
    // Delay at 50 % of each amplitude: the ideal step is read half a sample early; the RC output is ln 2 RC after it.
    const d = must(delay(x, yin, x, yout, { from: 0 }));
    expect(Math.abs(d.delay - TAU * Math.LN2)).toBeLessThanOrEqual(dt);
    expect(d.levelA).toBeCloseTo(0.5, 12);
    // Settling to 2 %: the last time the curve is outside top +- 2 % of the amplitude, measured from the span start.
    const m = must(edgeMetrics(x, yout, { from: 0 }));
    const boundary = m.top - 0.02 * m.amplitude;
    const expected = STEP_AT - TAU * Math.log(1 - boundary);
    expect(Math.abs(m.settleAt! - expected)).toBeLessThanOrEqual(dt);
    expect(m.settling).toBe(m.settleAt! - 0);
    expect(Math.abs(m.settleAt! - (STEP_AT + 3.912 * TAU))).toBeLessThan(0.02 * TAU);
    // Slew: the steepest segment, equal to a brute-force scan and within 1 % of V/RC.
    let best = 0;
    for (let i = 0; i + 1 < x.length; i++) best = Math.max(best, (yout[i + 1]! - yout[i]!) / (x[i + 1]! - x[i]!));
    expect(m.slew!.max).toBeCloseTo(best, 6);
    expect(Math.abs(m.slew!.max / (1 / TAU) - 1)).toBeLessThan(0.01);
    expect(m.slew!.at).toBeGreaterThan(STEP_AT - dt);
    expect(m.slew!.at).toBeLessThan(STEP_AT + dt);
  });

  it("W1b-A3: a span that ends while the edge is still moving says no-settled-level; the histogram option still reads the levels", () => {
    const x = uniform(1001, 0, 10e-3);
    const y = sample(x, rcStep(TAU, STEP_AT));
    const early = edgeMetrics(x, y, { from: 0, to: 2.5e-3 });
    expect(early).toMatchObject({ ok: false, reason: "no-settled-level" });
    expect((early as { detail?: Record<string, number> }).detail!.tailRange).toBeGreaterThan(0.05);
    expect(levels(x, sample(x, (t) => t), {})).toMatchObject({ ok: false, reason: "no-settled-level" });
    expect(levels(x, sample(x, (t) => Math.sin(t * 5000)), {})).toMatchObject({ ok: false, reason: "no-settled-level" });
    const hist = must(levels(x, y, { from: 0, to: 2.5e-3, method: "histogram" }));
    expect(hist.method).toBe("histogram");
    expect(hist.direction).toBe(1);
    expect(hist.base).toBeLessThan(0.1);
  });

  it("W1b-A3: typed levels, no edge, no span, a level the span never reaches, and a pre-shoot below the base", () => {
    const x = uniform(11, 0, 10);
    const ramp = sample(x, (t) => t / 10);
    expect(levels(x, ramp, { explicit: { base: 0, top: 1 } })).toMatchObject({ ok: true, method: "explicit", direction: 1, amplitude: 1 });
    expect(levels(x, ramp, { explicit: { base: 1, top: 1 } })).toMatchObject({ ok: false, reason: "no-edge" });
    expect(edgeMetrics(x, ramp, { explicit: { base: 0, top: 10 } })).toMatchObject({ ok: false, reason: "level-not-reached" });
    expect(edgeMetrics(x, ramp, { from: 5, to: 5 })).toMatchObject({ ok: false, reason: "no-span" });
    expect(levels(x, sample(x, () => 3), {})).toMatchObject({ ok: false, reason: "no-edge" });
    // 0 -> -0.1 (pre-shoot) -> 1 -> flat: the undershoot is 10 % of the amplitude, the overshoot 0.
    const px = Float64Array.of(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10);
    const py = Float64Array.of(0, -0.1, 0, 0.5, 1, 1, 1, 1, 1, 1, 1);
    const m = must(edgeMetrics(px, py, { from: 0 }));
    expect(m.undershoot).toBeCloseTo(0.1, 12);
    expect(m.overshoot).toBe(0);
  });

  it("W1b-A3: a repeated x is a vertical step and a gap is skipped, neither breaks the edge", () => {
    const x = Float64Array.of(0, 1, 2, 2, 3, 4, 5, 6, 7, 8, 9, 10);
    const y = Float64Array.of(0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1);
    const m = must(edgeMetrics(x, y, { from: 0 }));
    expect(m.riseTime).toBe(0);
    expect(m.mid).toBe(2);
    expect(m.slew).not.toBeNull();
    const gappy = sample(uniform(1001, 0, 10e-3), rcStep(TAU, STEP_AT));
    gappy[700] = NaN;
    const withGap = must(edgeMetrics(uniform(1001, 0, 10e-3), gappy, { from: 0 }));
    expect(Math.abs(withGap.riseTime! / (2.197 * TAU) - 1)).toBeLessThan(0.01);
  });
});

describe("W1b-A3 second-order steps", () => {
  const CYCLES = [1, 2, 5, "settled"] as const;
  const wn = 2 * Math.PI * 1000;

  for (const zeta of [0.1, 0.3, 0.7]) {
    it(`W1b-A3: zeta ${zeta}: the overshoot is exp(-pi zeta / sqrt(1 - zeta^2)) within 1 point where the tail is settled, and no-settled-level where it moves`, () => {
      const td = (2 * Math.PI) / (wn * Math.sqrt(1 - zeta * zeta));
      const analytic = overshootOf(zeta);
      const outcomes: string[] = [];
      for (const span of CYCLES) {
        const cycles = span === "settled" ? 40 : span;
        const x = uniform(400 * cycles + 1, 0, cycles * td);
        const y = sample(x, secondOrderStep(zeta, wn));
        const r = edgeMetrics(x, y, { from: 0 });
        // What the tail does, from the data itself: its range against 1 % of the unit amplitude.
        let lo = Infinity, hi = -Infinity;
        for (let i = 0; i < x.length; i++) if (x[i]! >= 0.8 * cycles * td) { lo = Math.min(lo, y[i]!); hi = Math.max(hi, y[i]!); }
        const range = hi - lo;
        if (r.ok) {
          expect(Math.abs(r.overshoot - analytic), `zeta ${zeta}, ${span} cycles`).toBeLessThan(0.01);
          expect(r.direction).toBe(1);
          expect(range, `zeta ${zeta}, ${span} cycles`).toBeLessThanOrEqual(0.0101);
        } else {
          expect(r.reason, `zeta ${zeta}, ${span} cycles`).toBe("no-settled-level");
          expect(range, `zeta ${zeta}, ${span} cycles`).toBeGreaterThan(0.0099);
        }
        outcomes.push(`${span}:${r.ok ? "settled" : "moving"}`);
      }
      console.log(`W1b-A3 zeta ${zeta} (overshoot ${(analytic * 100).toFixed(1)} %): ${outcomes.join(" ")}`);
      // The settled span always reads; the spans that are clear-cut by the damping are pinned.
      expect(outcomes[3]).toBe("settled:settled");
      if (zeta === 0.7) expect(outcomes).toEqual(["1:settled", "2:settled", "5:settled", "settled:settled"]);
      if (zeta === 0.1) expect(outcomes.slice(0, 3)).toEqual(["1:moving", "2:moving", "5:moving"]);
      if (zeta === 0.3) expect(outcomes.slice(0, 2)).toEqual(["1:moving", "2:moving"]);
      if (zeta === 0.3) expect(outcomes[2]).toBe("5:settled");
    });
  }
});

describe("W1b-A3 pulse metrics on an analog trace", () => {
  it("W1b-A3: a generated PWM gives its period, frequency, duty and pulse width within one sample", () => {
    const T = 20e-6;
    const x = uniform(1001, 0, 100e-6);
    const dt = x[1]! - x[0]!;
    const y = sample(x, pwm(T, 0.3, 1.8, 0.5e-6));
    const p = must(pulseMetrics(x, y));
    expect(p.levelMethod).toBe("histogram");
    expect(p.level).toBeGreaterThan(0.85);
    expect(p.level).toBeLessThan(0.95);
    expect(Math.abs(p.period! - T)).toBeLessThanOrEqual(dt);
    expect(Math.abs(p.frequency! - 1 / T) / (1 / T)).toBeLessThan(0.01);
    expect(Math.abs(p.pulseWidth! - 0.3 * T)).toBeLessThanOrEqual(dt);
    expect(Math.abs(p.duty! * T - 0.3 * T)).toBeLessThanOrEqual(dt);
    expect(p.cycles).toBe(4);
    expect(p.rising.length).toBe(5);
  });

  it("W1b-A3: the pwm-rc.csv stand-in (50 kHz, duty 0.3, 0.5 us samples) reads within one sample; a typed threshold works too", () => {
    const outcome = parseCsvBytes(analogBytes("pwm-rc.csv"));
    if (!outcome.ok) throw new Error(outcome.error.message);
    const { x, traces } = outcome.model;
    const dt = x[1]! - x[0]!;
    const pwmTrace = traces.find((t) => t.name === "v(pwm)")!;
    const p = must(pulseMetrics(x, pwmTrace.y));
    expect(Math.abs(p.period! - 20e-6)).toBeLessThanOrEqual(dt);
    expect(Math.abs(p.duty! * 20e-6 - 6e-6)).toBeLessThanOrEqual(dt);
    const typed = must(pulseMetrics(x, pwmTrace.y, { level: 0.9 }));
    expect(typed.levelMethod).toBe("typed");
    expect(typed.period).toBeCloseTo(p.period!, 12);
    expect(pulseMetrics(x, pwmTrace.y, { level: 5 })).toMatchObject({ ok: false, reason: "level-not-reached" });
  });

  it("W1b-A3: the default threshold is the tail midpoint for a settled step, the histogram midpoint for a pulse train, the range midpoint otherwise", () => {
    const x = uniform(1001, 0, 10e-3);
    expect(defaultLevel(x, sample(x, rcStep(TAU, STEP_AT)))!.method).toBe("tail");
    const t = uniform(1001, 0, 100e-6);
    const train = defaultLevel(t, sample(t, pwm(20e-6, 0.3, 1.8, 0.5e-6)))!;
    expect(train.method).toBe("histogram");
    expect(Math.abs(train.level - 0.9)).toBeLessThan(0.05);
    const ramp = defaultLevel(x, sample(x, (v) => v * 100))!;
    expect(["histogram", "range"]).toContain(ramp.method);
    expect(defaultLevel(x, sample(x, () => 1))).toBeNull();
  });
});
