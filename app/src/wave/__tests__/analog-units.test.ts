import { describe, expect, it } from "vitest";
import { analogBytes } from "../__fixtures__/load";
import { DB_FLOOR, cornerFromName, cornerLabel, dbUnit, inferAxis, inferTrace, inferUnit, joinPhase, magToDb, stimulusOf } from "../model/analog";
import type { AnalogModel } from "../model/types";
import { parseCsvBytes } from "../parse/csv";

// W1b-A6: unit inference table, the dB label per stimulus, the phase.csv join and its mismatch result.

function model(file: string, options: Parameters<typeof parseCsvBytes>[1] = {}): AnalogModel {
  const outcome = parseCsvBytes(analogBytes(file), options);
  if (!outcome.ok) throw new Error(outcome.error.message);
  return outcome.model;
}

describe("W1b-A6 unit inference", () => {
  it("W1b-A6: the x axis unit comes from the header (time s, frequency_hz Hz, sweep_V V, sweep_A A, else unitless)", () => {
    const table: [string, string, string][] = [
      ["time", "s", "tran"], ["Time", "s", "tran"], ["frequency_hz", "Hz", "ac"], ["sweep_V", "V", "dc"], ["sweep_A", "A", "dc"],
      ["freq", "", "other"], ["index", "", "other"], ["", "", "other"], ["constructor", "", "other"], ["__proto__", "", "other"],
    ];
    for (const [name, unit, analysis] of table) expect(inferAxis(name), name).toEqual({ unit, analysis });
  });

  it("W1b-A6: the trace unit and role come from the function in the name, whatever the case", () => {
    const table: [string, string, string][] = [
      ["v(out)", "V", "v"], ["V(CLK)", "V", "v"], ["v(xchip.VDPWR.t4760)", "V", "v"], ["v(xchip.ua[0].t1)", "V", "v"], ["v(a,b)", "V", "v"],
      ["i(vdd)", "A", "i"], ["I(VDD)", "A", "i"],
      ["mag(v(out))", "V", "mag"], ["mag(i(vdd))", "A", "mag"], ["MAG(V(out))", "V", "mag"], ["mag(x)", "", "mag"],
      ["phase_deg(v(out))", "deg", "phase"], ["ph(v(out))", "deg", "phase"], ["db(v(out))", "dB", "db"],
      ["x1.net1", "", "other"], ["@r1[i]", "", "other"], ["vdd", "", "other"], ["voltage(a)", "", "other"], ["", "", "other"],
    ];
    for (const [name, unit, role] of table) {
      expect(inferTrace(name), name).toEqual({ unit, role });
      expect(inferUnit(name), name).toBe(unit);
    }
  });

  it("W1b-A6: the dB lane reads dB re 1 V/V for a voltage stimulus, dB ohm for a current stimulus and dB when unknown", () => {
    expect(dbUnit("voltage")).toBe("dB re 1 V/V");
    expect(dbUnit("current")).toBe("dB ohm");
    expect(dbUnit("unknown")).toBe("dB");
    expect(dbUnit(undefined)).toBe("dB");
    expect([stimulusOf("vin"), stimulusOf("V1"), stimulusOf(" vac"), stimulusOf("i1"), stimulusOf("Iin")]).toEqual(["voltage", "voltage", "voltage", "current", "current"]);
    expect([stimulusOf("r1"), stimulusOf(""), stimulusOf(undefined), stimulusOf(null)]).toEqual(["unknown", "unknown", "unknown", "unknown"]);
  });

  it("W1b-A6: an AC model carries the stimulus the host gives; a transient model carries none", () => {
    expect(model("rc-ac.csv").stimulus).toBe("unknown");
    expect(model("rc-ac.csv", { stimulus: stimulusOf("vin") }).stimulus).toBe("voltage");
    expect(dbUnit(model("rc-ac.csv", { stimulus: "current" }).stimulus)).toBe("dB ohm");
    expect(model("rc-tran.csv", { stimulus: "voltage" }).stimulus).toBeUndefined();
    const ac = model("rc-ac.csv");
    expect([ac.analysis, ac.xAxis.unit, ac.traces[0]!.unit, ac.traces[0]!.role]).toEqual(["ac", "Hz", "V", "mag"]);
  });

  it("W1b-A6: a zero magnitude is clipped to -200 dB and counted; a gap stays a gap", () => {
    const { db, clipped } = magToDb(Float64Array.of(1, 0.5, 0, 1e-12, NaN, -2));
    expect(db[0]).toBe(0);
    expect(db[1]).toBeCloseTo(-6.0206, 4);
    expect(db[2]).toBe(DB_FLOOR);
    expect(db[3]).toBe(DB_FLOOR);
    expect(db[4]).toBeNaN();
    expect(db[5]).toBeCloseTo(6.0206, 4);
    expect(clipped).toBe(2);
  });

  it("W1b-A6: the corner of a PVT file stem and its chip label", () => {
    const expected = [["tt-27C-1.8V", "tt", 27, 1.8], ["ss-125C-1.6V", "ss", 125, 1.6], ["ff--40C-1.95V", "ff", -40, 1.95]] as const;
    for (const [stem, process, tempC, volt] of expected) expect(cornerFromName(stem)).toEqual({ process, tempC, volt });
    expect(cornerLabel(cornerFromName("ff--40C-1.95V")!)).toBe("ff · -40 °C · 1.95 V");
    expect([cornerFromName("waveforms"), cornerFromName("tt-27C"), cornerFromName("")]).toEqual([null, null, null]);
  });
});

describe("W1b-A6 phase.csv join", () => {
  const rc = () => model("rc-ac.csv");
  const phase = () => model("phase.csv");

  it("W1b-A6: phase.csv joins on the frequency column and appends the phase trace", () => {
    const joined = joinPhase(rc(), phase());
    expect(joined.joined).toBe(true);
    expect(joined.model.traces.map((t) => [t.name, t.unit, t.role])).toEqual([["mag(v(out))", "V", "mag"], ["phase_deg(v(out))", "deg", "phase"]]);
    expect(joined.model.x.length).toBe(81);
    expect(joined.model.stats.modelBytes).toBe(8 * 81 * 3);
    expect(joined.issue).toBeUndefined();
    // The one-pole file, pole at 159.155 Hz: the samples around it read -atan(f / fc), -44.9 degrees at 158.5 Hz and -48.2 at 177.8 Hz.
    const y = joined.model.traces[1]!.y;
    const k = Array.from(joined.model.x).findIndex((f) => f > 159.15);
    expect(joined.model.x[k - 1]!).toBeCloseTo(158.489, 2);
    expect(Math.abs(y[k - 1]! + 44.9)).toBeLessThan(0.1);
    expect(Math.abs(y[k]! + 48.17)).toBeLessThan(0.1);
  });

  it("W1b-A6: the join tolerates a relative difference of 1e-9 and refuses a larger one with the mismatch result", () => {
    const near = phase();
    const x = Float64Array.from(near.x, (v) => v * (1 + 5e-10));
    expect(joinPhase(rc(), { ...near, x }).joined).toBe(true);
    const far = Float64Array.from(near.x, (v) => v * (1 + 5e-9));
    const mismatch = joinPhase(rc(), { ...near, x: far });
    expect(mismatch.joined).toBe(false);
    expect(mismatch.issue).toEqual({ kind: "phase-mismatch", line: null, message: "Phase file does not match" });
    expect(mismatch.model.traces.length).toBe(1);
    expect(mismatch.model.issuesCounted).toBe(1);
    expect(mismatch.model.issues.at(-1)?.kind).toBe("phase-mismatch");
  });

  it("W1b-A6: another row count or another x axis is a mismatch too, and the main model is never changed", () => {
    const main = rc();
    const shorter = { ...phase(), x: phase().x.subarray(0, 80) };
    expect(joinPhase(main, shorter).joined).toBe(false);
    const other = { ...phase(), xAxis: { name: "time", unit: "s" } };
    expect(joinPhase(main, other).joined).toBe(false);
    expect(joinPhase(main, { ...phase(), traces: [] }).joined).toBe(false);
    expect(main.traces.length).toBe(1);
    expect(main.issuesCounted).toBe(0);
  });

  it("W1b-A6: the two-pole open loop joins with its principal-value phase", () => {
    const joined = joinPhase(model("two-pole/ac.csv"), model("two-pole/phase.csv"));
    expect(joined.joined).toBe(true);
    expect(joined.model.traces.length).toBe(2);
  });
});
