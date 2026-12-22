import { describe, expect, it } from "vitest";
import schema from "../../../schemas/project.schema.json";
import { commonScope, formatEngineering, parseSpiceNumber, spiceProblem, spiceText, timescaleSeconds } from "./engineering";

describe("engineering numbers", () => {
  it("reads SPICE values the way ngspice does", () => {
    expect(parseSpiceNumber("10m")).toBeCloseTo(0.01);
    expect(parseSpiceNumber("50u")).toBeCloseTo(50e-6);
    expect(parseSpiceNumber("50us")).toBeCloseTo(50e-6);          // trailing unit ignored
    expect(parseSpiceNumber("1meg")).toBe(1e6);
    expect(parseSpiceNumber("1M")).toBeCloseTo(1e-3);             // M is milli in SPICE
    expect(parseSpiceNumber("1.8")).toBe(1.8);
    expect(parseSpiceNumber("2e-9")).toBe(2e-9);
    expect(parseSpiceNumber("-0.5")).toBe(-0.5);
    expect(parseSpiceNumber("1 ms")).toBeNull();                  // a space ends the number for ngspice
    expect(parseSpiceNumber("abc")).toBeNull();
    expect(parseSpiceNumber("")).toBeNull();
  });

  it("reads a decimal comma, and refuses a number that can mean two", () => {
    expect(parseSpiceNumber("10,5u")).toBeCloseTo(10.5e-6);
    expect(spiceProblem("10,5u")).toBeNull();
    expect(parseSpiceNumber("1,000u")).toBeNull();
    expect(spiceProblem("1,000u")).toBe('"1,000u" can mean 1u or 1000u. Write it with a decimal point, or without the comma.');
    expect(spiceProblem("abc")).toBe('"abc" is not a SPICE number. Write 10m, 50u, 1meg or 2e-9.');
    expect(spiceProblem("1 ms")).toBe('"1 ms" is not a SPICE number. Write it without the space: 1ms.');
    expect(spiceProblem("1mil")).toContain("Write the length in metres, for example 25.4u.");
    expect(spiceProblem("1e-400")).toContain("too large or too small");
  });

  it("writes every number that a field accepts in the form of the project file", () => {
    const table: Record<string, string> = { "10m": "10m", "50us": "50u", "1meg": "1meg", "1MEGHz": "1meg", "1.8": "1.8", "1.8V": "1.8", "1M": "1m", "100000": "100000", "1e5": "100000", "1.25e5": "125000", "1e6": "1meg",
      "2e-9": "2n", "2.5E-9s": "2.5n", "1e-7": "100n", "1.5e-10": "150p", "12.34e1": "123.4", "20kHz": "20k", "10,5u": "10.5u", ".5": "0.5", ",5m": "0.5m", "5.": "5", "+3": "3", "-0.5": "-0.5", "−0,2": "-0.2", "1e−9": "1n", "−1e−3": "-1m", "0": "0", "0.0": "0.0",
      "3µ": "3u", "1e3k": "1000k", "1e-1u": "0.1u", "1e-20": "0.00000000000000000001", "0.01": "0.01", "1.50": "1.50" };
    const { start, stop } = schema.properties.analog.properties.analysis.properties;
    for (const [typed, saved] of Object.entries(table)) {
      expect(spiceProblem(typed), typed).toBeNull();
      expect(spiceText(typed), typed).toBe(saved);
      for (const { pattern } of [start, stop]) expect(saved, typed).toMatch(new RegExp(pattern));
      expect(parseSpiceNumber(saved)! / (parseSpiceNumber(typed)! || 1), typed).toBeCloseTo(parseSpiceNumber(typed) ? 1 : 0, 10);
      expect(spiceText(saved), "a saved number stays as it is").toBe(saved);
    }
    for (const wrong of ["abc", "", "1,000", "1mil", "1 ms"]) expect(spiceText(wrong), wrong).toBeNull();
  });

  it("formats values with SI prefixes", () => {
    expect(formatEngineering(3e-4, "s")).toBe("300 µs");
    expect(formatEngineering(0.03, "s")).toBe("30 ms");
    expect(formatEngineering(1800, "Hz")).toBe("1.8 kHz");
    expect(formatEngineering(1.8, "V")).toBe("1.8 V");
    expect(formatEngineering(0, "V")).toBe("0 V");
    expect(formatEngineering(-2.5e-6, "A")).toBe("-2.5 µA");
    expect(formatEngineering(105000e-12, "s")).toBe("105 ns");
  });

  it("knows VCD timescales and shared scopes", () => {
    expect(timescaleSeconds("1ps")).toBe(1e-12);
    expect(timescaleSeconds("10ns")).toBeCloseTo(1e-8);
    expect(timescaleSeconds("ticks")).toBeNull();
    expect(commonScope(["TOP.tb.clk", "TOP.tb.dut.q"])).toBe("TOP.tb.");
    expect(commonScope(["a.x", "b.y"])).toBe("");
    expect(commonScope(["only"])).toBe("");
  });
});
