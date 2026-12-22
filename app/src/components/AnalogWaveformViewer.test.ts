import { describe, expect, it } from "vitest";
import { parseAnalogCsv } from "./AnalogWaveformViewer";

describe("analog characterization data", () => {
  it("parses transient traces and ignores malformed or nonfinite samples", () => {
    const data = parseAnalogCsv("time,v(in),v(out)\n0,0,0\n0.001,1,0.5\n2,NaN,0\nbad\n");
    expect(data.time).toEqual([0, 0.001]);
    expect(data.traces.map(trace => trace.values)).toEqual([[0, 1], [0, 0.5]]);
  });
  it("retains the frequency axis and phase units without labeling them as time", () => {
    const data = parseAnalogCsv("frequency_hz,phase_deg(v(out))\n1,-0.36\n100,-32.14\n");
    expect(data.axis).toBe("frequency_hz");
    expect(data.time).toEqual([1, 100]);
    expect(data.traces[0]).toEqual({ name: "phase_deg(v(out))", values: [-0.36, -32.14] });
  });
});
