import { describe, expect, it } from "vitest";
import { limits, numberText, plainNumber, readNumber, unfinished, withPoint } from "./numberText";

type Case = { text: string; value?: number; says?: string };
/** The same table is read by the test of the service, so the window and the service cannot read a number in two ways. */
const table = Object.values(import.meta.glob("../../../tests/number-text-cases.json", { query: "?raw", import: "default", eager: true }))[0] as string;
const cases = JSON.parse(table) as Case[];

describe("reading a number", () => {
  it("reads every case of the shared table", () => {
    expect(cases.length).toBeGreaterThan(50);
    for (const { text, value, says } of cases) expect(plainNumber(text), JSON.stringify(text)).toEqual(says === undefined ? { value } : { problem: says });
  });

  it("never makes a zero of a field that is empty", () => {
    expect(plainNumber("").value).toBeUndefined();
    expect(numberText(null)).toBe("");
    expect(numberText(undefined)).toBe("");
    expect(numberText(0)).toBe("0");
  });

  it("reads back every number as it writes it", () => {
    for (const value of [0, -4, 0.265, 96.377, 1e-7, 1.5e-9, 1e21, -2.5e300, 0.1 + 0.2, Number.MAX_VALUE, 5e-324]) expect(plainNumber(numberText(value))).toEqual({ value });
    expect(Object.is(plainNumber("-0").value, 0)).toBe(true); // a half-typed -0,5 is not another number than 0
  });

  it("limits name the range and the unit", () => {
    expect(limits({})).toBe("");
    expect(limits({ min: 8, max: 32 })).toBe("Between 8 and 32.");
    expect(limits({ min: 0.01, max: 1000, unit: "µm" })).toBe("Between 0.01 and 1000 µm.");
    expect(limits({ min: 0.01, unit: "µm" })).toBe("At least 0.01 µm.");
    expect(limits({ above: 0, unit: "ns" })).toBe("More than 0 ns.");
    expect(limits({ max: 90, unit: "%" })).toBe("At most 90 %.");
    expect(limits({ below: 5 })).toBe("Less than 5.");
    expect(limits({ above: 0, max: 100, unit: "pF" })).toBe("More than 0 and at most 100 pF.");
    expect(limits({ min: 0, below: 1 })).toBe("At least 0 and less than 1.");
  });

  it("keeps the edges of a range that belong to it", () => {
    const percent = { min: 0, max: 90 }, positive = { above: 0, below: 10 };
    expect([readNumber("0", percent), readNumber("90", percent), readNumber("0,001", positive)]).toEqual([{ value: 0 }, { value: 90 }, { value: 0.001 }]);
    for (const text of ["-0,1", "90,1"]) expect(readNumber(text, percent)).toEqual({ problem: "Between 0 and 90." });
    for (const text of ["0", "10"]) expect(readNumber(text, positive)).toEqual({ problem: "More than 0 and less than 10." });
  });

  it("asks for a whole number with an example that the field takes", () => {
    expect(readNumber("2,5", { whole: true, min: 1, max: 256 })).toEqual({ problem: "Write a whole number, for example 4." });
    expect(readNumber("13,5", { whole: true, min: 8, max: 32 })).toEqual({ problem: "Write a whole number, for example 8." });
    expect(readNumber("0,5", { whole: true, max: 3 })).toEqual({ problem: "Write a whole number, for example 3." });
    expect(readNumber("7,5", { whole: true, above: 6 })).toEqual({ problem: "Write a whole number." });
    expect(readNumber("0", { whole: true, min: 1, max: 256 })).toEqual({ problem: "Between 1 and 256." });
    expect(readNumber("1e2", { whole: true, min: 1, max: 256 })).toEqual({ value: 100 });
  });

  it("says that the unit does not belong into the field", () => {
    expect(readNumber("10,5 ns", { unit: "ns" })).toEqual({ problem: "\"10,5 ns\" is not a number. Write only the number, the unit is ns." });
    expect(readNumber("40%", { unit: "%" })).toEqual({ problem: "\"40%\" is not a number. Write only the number, the unit is %." });
    for (const text of ["abc", "1e", "1.2.3"]) expect(readNumber(text, { unit: "ns" })).toEqual(plainNumber(text));
    expect(readNumber("10 ns", {})).toEqual(plainNumber("10 ns"));
  });

  it("reads a clock as a time or as a frequency, and says what it made of the text", () => {
    const ns = { unit: "ns", above: 0, clock: true };
    for (const [text, value, said] of [["25 MHz", 40, "25 MHz = 40 ns"], ["25 mhz", 40, "25 MHz = 40 ns"], ["25MHz", 40, "25 MHz = 40 ns"], ["0.025 GHz", 40, "0.025 GHz = 40 ns"], ["0,025 GHz", 40, "0.025 GHz = 40 ns"],
      ["25000 kHz", 40, "25000 kHz = 40 ns"], ["2.5e7 Hz", 40, "25000000 Hz = 40 ns"], ["30 MHz", 33.3333, "30 MHz = 33.3333 ns"], ["40000 ps", 40, "40000 ps = 40 ns"], ["0.04 us", 40, "0.04 us = 40 ns"], ["0.04 µs", 40, "0.04 us = 40 ns"]] as const)
      expect(readNumber(text, ns), text).toEqual({ value, said });
    // A number alone stays what it was, and the unit of the field may stand behind it.
    for (const [text, value] of [["40", 40], ["40,5", 40.5], ["40.5", 40.5], ["40ns", 40], ["40 ns", 40], ["40,5 NS", 40.5], ["25", 25]] as const) expect(readNumber(text, ns), text).toEqual({ value });
    expect(readNumber("40 ns", { unit: "MHz", clock: true })).toEqual({ value: 25, said: "40 ns = 25 MHz" });
    expect(readNumber("25 MHz", { unit: "MHz", clock: true })).toEqual({ value: 25 });
    expect(readNumber("25 MHz", { unit: "Hz", clock: true })).toEqual({ value: 25e6, said: "25 MHz = 25000000 Hz" });
    expect(readNumber("40 ns", { unit: "Hz", clock: true })).toEqual({ value: 25e6, said: "40 ns = 25000000 Hz" });
  });
  it("refuses a clock that it cannot read, with an example, and guesses nothing", () => {
    const ns = { unit: "ns", above: 0, max: 1000, clock: true }, example = "Write a time such as 40 ns, or a frequency such as 25 MHz.";
    for (const text of ["25 M", "25 foo", "25 V", "fast", "MHz", "25 MHz 3", "0 MHz"]) expect(readNumber(text, ns), text).toEqual({ problem: `"${text}" is not a clock. ${example}` });
    for (const text of ["", "1.2.3", "40,500"]) expect(readNumber(text, ns), text).toEqual(plainNumber(text));
    expect(readNumber("40,500 MHz", ns)).toEqual({ problem: plainNumber("40,500").problem });
    expect(readNumber("1 kHz", ns)).toEqual({ problem: "More than 0 and at most 1000 ns." });
    expect(readNumber("-25 MHz", ns)).toEqual({ problem: "More than 0 and at most 1000 ns." });
    for (const text of ["25 ", "25 M", "25 mh", "25 g", "25 n", "25n", "0.04 u", "2.5e7 H", "25 "]) expect(unfinished(text, true) || readNumber(text, ns).problem === undefined, text).toBe(true);
    for (const text of ["25 q", "M", "25 MHz", "25 V", "abc"]) expect(unfinished(text, true), text).toBe(false);
    expect(unfinished("25 M")).toBe(false); // only a clock field waits for the unit
  });

  it("reads only the comma where letters may follow the number", () => {
    expect(withPoint("10,5u")).toEqual({ text: "10.5u" });
    expect(withPoint("10u")).toEqual({ text: "10u" });
    expect(withPoint("0,265u")).toEqual({ text: "0.265u" });
    expect(withPoint("PWL(0,0 1n,1)")).toEqual({ text: "PWL(0,0 1n,1)" });
    expect(withPoint("1,000k")).toEqual({ problem: "\"1,000k\" can mean 1k or 1000k. Write it with a decimal point, or without the comma." });
    expect(withPoint("1,2,3k").problem).toContain("more than one separator");
  });

  it("a half-typed number is unfinished, abc is not", () => {
    for (const text of ["", " ", "-", "−", "+", ".", ",", "10.", "10,", "-0,", "1e", "1E-", "1,5e+", "10^", "10^-", "5*", "5x1", "5 · 10", "5*10^"]) expect(unfinished(text), JSON.stringify(text)).toBe(true);
    for (const text of ["abc", "name", "e", "10.5", "1,000", "10 ns", "1.2.3", "0xff", "--", "10^18"]) expect(unfinished(text), JSON.stringify(text)).toBe(false);
  });
});
