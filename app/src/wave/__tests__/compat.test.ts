import { describe, expect, it } from "vitest";
import * as analogViewer from "../../components/AnalogWaveformViewer";
import * as digitalViewer from "../../components/WaveformViewer";
import * as compat from "../compat";
import * as entry from "../index";

describe("W3b1-A7 the four legacy exports pass through compat.ts", () => {
  it("W3b1-A7 the wrappers re-export the compatibility functions, not copies", () => {
    expect(digitalViewer.parseVcd).toBe(compat.parseVcd);
    expect(digitalViewer.valueAt).toBe(compat.valueAt);
    expect(digitalViewer.changeTimes).toBe(compat.changeTimes);
    // The analog wrapper is W5a's: until it re-exports from compat (the colour scan forbids importing ../wave while it still draws
    // with hex colours), the legacy function and the compat one must agree on what the old tests feed them.
    for (const text of ["time,v(in),v(out)\n0,0,0\n0.001,1,0.5\n2,NaN,0\nbad\n", "frequency_hz,phase_deg(v(out))\n1,-0.36\n100,-32.14\n"]) {
      expect(compat.parseAnalogCsv(text)).toEqual(analogViewer.parseAnalogCsv(text));
    }
    expect(entry.parseVcd).toBe(compat.parseVcd);
    expect(entry.parseAnalogCsv).toBe(compat.parseAnalogCsv);
  });

  it("W3b1-A7 the legacy shapes still hold: value at a time, change times, the analog columns", () => {
    const data = compat.parseVcd("$timescale 1ps $end\n$scope module TOP $end\n$var wire 1 ! clk $end\n$upscope $end\n$enddefinitions $end\n#0\n0!\n#5000\n1!\n#10000\n0!\n");
    const [clk] = data.signals;
    expect(compat.valueAt(clk!, 4999)).toBe("0");
    expect(compat.valueAt(clk!, 5000)).toBe("1");
    expect(compat.changeTimes(data)).toEqual([0, 5000, 10000]);
    expect(compat.parseAnalogCsv("time,v(out)\n0,1\n1,2\n").traces[0]).toEqual({ name: "v(out)", values: [1, 2] });
  });
});
