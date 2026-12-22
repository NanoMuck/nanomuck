// Review findings data-2, data-3 and data-5: analog numbers the measurements and expressions got wrong.
import { describe, expect, it } from "vitest";
import type { AnalogModel } from "../model/types";
import { parseCsvBytes } from "../parse/csv";
import { defaultLevel, delay, edgeMetrics, pulseMetrics } from "../query/measure-analog";
import { withComputed } from "../ui/analog/expr/computed";
import { acrossValue, responseTraces } from "../ui/analog/measure/compute";
import { PlotData, readAt } from "../ui/analog/plot";
import { logGrid, secondOrderStep, sample, uniform } from "./analog-support";

function load(lines: string[]): AnalogModel {
  const outcome = parseCsvBytes(new TextEncoder().encode(`${lines.join("\n")}\n`));
  if (!outcome.ok) throw new Error("the table must parse");
  return outcome.model;
}

const computed = (model: AnalogModel, ...exprs: string[]): AnalogModel => {
  const result = withComputed(model, exprs.map((expr) => ({ name: expr, expr })));
  expect(result.problems).toEqual([]);
  return result.model;
};
const y = (model: AnalogModel, name: string): number[] => Array.from(model.traces.find((t) => t.name === name)!.y);
const SPAN = { from: 100, to: 100_000 };

describe("data-2 the phase of an AC run is the unwrapped one everywhere", () => {
  // The phase passes -180 degrees between the last two points: ngspice writes -170, then +160 (which is -200).
  const model = load([
    "frequency_hz,mag(v(in)),mag(v(out)),phase_deg(v(in)),phase_deg(v(out))",
    "100,1,1,0,-10",
    "1000,1,0.5,0,-100",
    "10000,1,0.1,0,-170",
    "100000,1,0.01,0,160",
  ]);
  const middle = Math.sqrt(10_000 * 100_000);        // half way on a log frequency axis

  it("data-2: measure across runs reads what the plot reads, at a sample and between the two sides of the wrap", () => {
    const across = (kind: "atCursor" | "min" | "max" | "mean", at: number | null) => acrossValue(model, "phase_deg(v(out))", kind, at, SPAN, "auto", { x: "log", y: "lin" });
    expect(across("atCursor", 100_000).value).toBe(-200);
    expect(across("atCursor", 100_000).text).toBe("-200 deg");
    expect(across("atCursor", middle).value).toBeCloseTo(-185, 9);
    expect(across("atCursor", middle).value).toBeCloseTo(readAt(new PlotData(model), "phase_deg(v(out))", { mode: "lin", abs: false }, "log", middle).value, 12);
    expect(across("min", null).value).toBe(-200);
    expect(across("max", null).value).toBe(-10);
  });

  it("data-2: a value at the cursor is interpolated on the axes of the plot, like its readout", () => {
    const at = (scale: { x: "lin" | "log"; y: "lin" | "log" }) => acrossValue(model, "mag(v(out))", "atCursor", middle, SPAN, "auto", scale).value!;
    expect(at({ x: "log", y: "lin" })).toBeCloseTo(0.055, 12);
    expect(at({ x: "log", y: "log" })).toBeCloseTo(Math.sqrt(0.1 * 0.01), 12);
    expect(at({ x: "lin", y: "lin" })).toBeCloseTo(0.1 - 0.09 * ((middle - 10_000) / 90_000), 12);
    const data = new PlotData(model);
    expect(at({ x: "log", y: "lin" })).toBeCloseTo(readAt(data, "mag(v(out))", { mode: "lin", abs: false }, "log", middle).value, 12);
    expect(20 * Math.log10(at({ x: "log", y: "log" }))).toBeCloseTo(readAt(data, "mag(v(out))", { mode: "db", abs: false }, "log", middle).value, 9);
  });

  it("data-2: a computed trace takes the unwrapped phase, so a difference does not jump by 360 degrees", () => {
    const with_ = computed(model, "phase_deg(v(out)) - phase_deg(v(in))", "phase_deg(v(out)) + 180");
    expect(y(with_, "phase_deg(v(out)) - phase_deg(v(in))")).toEqual([-10, -100, -170, -200]);
    expect(y(with_, "phase_deg(v(out)) + 180")).toEqual([170, 80, 10, -20]);
    // The file's own column stays as the file has it (the plot and the readouts unwrap it for themselves).
    expect(y(with_, "phase_deg(v(out))")).toEqual([-10, -100, -170, 160]);
  });
});

describe("data-3 the phase margin of a gain uses the phase of that signal or none", () => {
  // A 60 dB amplifier with poles at 100 Hz and 100 kHz: unity gain at 78.6 kHz, phase margin 51.9 degrees.
  const f = logGrid(1, 1e7, 50);
  const mag = (hz: number) => 1000 / Math.sqrt((1 + (hz / 100) ** 2) * (1 + (hz / 1e5) ** 2));
  const phase = (hz: number) => (-(Math.atan(hz / 100) + Math.atan(hz / 1e5)) * 180) / Math.PI;
  const both = load([
    "frequency_hz,mag(v(in)),mag(v(out)),phase_deg(v(in)),phase_deg(v(out))",
    ...Array.from(f, (hz) => `${hz},1,${mag(hz)},0,${phase(hz)}`),
  ]);
  const margin = (model: AnalogModel, name: string) => acrossValue(model, name, "phaseMargin", null, { from: 1, to: 1e7 }, "auto");
  const phaseOf = (model: AnalogModel, name: string) => responseTraces(model, name).phase?.name ?? null;

  it("data-3: the file's gain and a dB() of it pair with the phase of the same signal, although the input comes first", () => {
    const model = computed(both, "db(mag(v(out)))");
    for (const name of ["mag(v(out))", "db(mag(v(out)))"]) {
      expect(phaseOf(model, name), name).toBe("phase_deg(v(out))");
      expect(margin(model, name).text, name).toBe("51.9°");
      expect(margin(model, name).value!, name).toBeCloseTo(51.9, 1);
    }
    expect(phaseOf(model, "phase_deg(v(out))")).toBe("phase_deg(v(out))");
  });

  it("data-3: a gain made of two signals has no phase of its own and says so, instead of borrowing the first one", () => {
    const ratio = "db(mag(v(out))/mag(v(in)))";
    const model = computed(both, ratio);
    expect(phaseOf(model, ratio)).toBeNull();
    expect(margin(model, ratio)).toEqual({ value: null, text: `No phase trace belongs to ${ratio}`, unit: "" });
  });

  it("data-3: with the columns of one signal only, its phase serves a computed gain of any name", () => {
    const one = load(["frequency_hz,mag(v(out)),phase_deg(v(out))", ...Array.from(f, (hz) => `${hz},${mag(hz)},${phase(hz)}`)]);
    const model = computed(one, "db(mag(v(out)) * 1)");
    expect(phaseOf(model, "db(mag(v(out)) * 1)")).toBe("phase_deg(v(out))");
    expect(margin(model, "db(mag(v(out)) * 1)").text).toBe("51.9°");
    // A file with a gain and a phase under unrelated names stays one pair.
    const plain = load(["frequency_hz,db(v(out)),ph(probe)", ...Array.from(f, (hz) => `${hz},${20 * Math.log10(mag(hz))},${phase(hz)}`)]);
    expect(phaseOf(plain, "db(v(out))")).toBe("ph(probe)");
  });
});

describe("data-5 a small offset between the start and a flat tail is not the amplitude", () => {
  // 1.8 V pulses, 20 ns wide every 40 ns with 1 ns edges, from 0 V; the span ends flat at 2 mV.
  const corners: [number, number][] = [[0, 0], [10, 0], [11, 1.8], [30, 1.8], [31, 0], [50, 0], [51, 1.8], [70, 1.8], [71, 0], [100, 0], [101, 0.002], [150, 0.002]];
  const x = Float64Array.from(corners, ([t]) => t * 1e-9);
  const y = Float64Array.from(corners, ([, v]) => v);

  it("data-5: pulses are measured half way up the swing: 20 ns wide, 40 ns apart, 50 % duty", () => {
    expect(defaultLevel(x, y)!.method).toBe("histogram");
    const m = pulseMetrics(x, y);
    if (!m.ok) throw new Error(m.reason);
    expect(m.levelMethod).toBe("histogram");
    expect(m.level).toBeCloseTo(0.9, 2);
    expect(m.cycles).toBe(1);
    expect(m.rising.map((t) => Number((t * 1e9).toFixed(2)))).toEqual([10.5, 50.5]);
    expect(m.period! * 1e9).toBeCloseTo(40, 6);
    expect(m.pulseWidth! * 1e9).toBeCloseTo(20, 4);
    expect(m.duty!).toBeCloseTo(0.5, 5);
  });

  it("data-5: the edge reading says there is no edge between that base and top; the histogram method reads the real one", () => {
    const tail = edgeMetrics(x, y);
    expect(tail).toMatchObject({ ok: false, reason: "no-edge" });
    expect(delay(x, y, x, y)).toMatchObject({ ok: false, reason: "no-edge" });
    const m = edgeMetrics(x, y, { method: "histogram", to: 29e-9 });
    if (!m.ok) throw new Error(m.reason);
    expect(m.top).toBeCloseTo(1.8, 2);
    expect(m.riseTime! * 1e9).toBeCloseTo(0.8, 2);
    expect(m.overshoot).toBeLessThan(0.01);
  });

  it("data-5: a step that rings to almost twice its height still has its base and top from the tail", () => {
    const t = uniform(4001, 0, 80);
    const m = edgeMetrics(t, sample(t, secondOrderStep(0.08, 1, 2)));
    if (!m.ok) throw new Error(m.reason);
    expect(m.method).toBe("tail");
    expect(m.top).toBeCloseTo(1, 2);
    expect(m.overshoot).toBeGreaterThan(0.7);
  });
});
