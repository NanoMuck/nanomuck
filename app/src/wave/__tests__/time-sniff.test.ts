import { describe, expect, it } from "vitest";
import { fixtureBytes } from "../__fixtures__/load";
import { endTimeText, formatFrequency, formatNumber, formatSeconds, formatTime, nextDouble, parseTimeText, parseTimescale, pickUnit, secondsPerTick, tickText, ticksInUnit, timeDigits, timeFromText, timeText, timescaleLabel } from "../model/time";
import { extensionOf, resolveFormat, sniffFormat } from "../parse/sniff";
import { mustModel, parseChunked } from "./support";

describe("time: timescale, units and exact text (NAV-05, 5.3)", () => {
  it("parses every timescale form, with any positive count", () => {
    expect(parseTimescale("1ns")).toEqual({ count: 1, unit: "ns" });
    expect(parseTimescale(" 10 ps ")).toEqual({ count: 10, unit: "ps" });
    expect(parseTimescale("100fs")).toEqual({ count: 100, unit: "fs" });
    expect(parseTimescale("5ns")).toEqual({ count: 5, unit: "ns" });
    expect(parseTimescale("1S")).toEqual({ count: 1, unit: "s" });
    for (const bad of ["", "ns", "0ns", "1 xs", "1.5ns", "-1ns", "1 ns extra"]) expect(parseTimescale(bad), bad).toBeNull();
    expect(timescaleLabel({ count: 100, unit: "fs" })).toBe("100fs");
    expect(timescaleLabel({ count: 1, unit: "ticks" })).toBeNull();
  });

  it("a multi-line $timescale shows real units (NAV-05), a missing one shows raw ticks", () => {
    const multi = mustModel(parseChunked(fixtureBytes("03-ts-100fs-multiline.vcd"), 3));
    expect(formatTime(7, multi.timescale)).toBe("700 fs");
    expect(formatTime(70, multi.timescale)).toBe("7 ps");
    const missing = mustModel(parseChunked(fixtureBytes("03-ts-missing.vcd"), 3));
    expect(formatTime(7, missing.timescale)).toBe("7 ticks");
    expect(Number.isNaN(secondsPerTick(missing.timescale))).toBe(true);
  });

  it("formats times in the unit where the number is between 1 and 999, with at most six significant digits", () => {
    const ps = { count: 1, unit: "ps" as const };
    expect(formatTime(0, ps)).toBe("0 ns");
    expect(formatTime(120000, ps)).toBe("120 ns");
    expect(formatTime(2660000, ps)).toBe("2.66 µs");
    expect(formatTime(1, ps)).toBe("1 ps");
    expect(formatTime(999, ps)).toBe("999 ps");
    expect(formatTime(1000, ps)).toBe("1 ns");
    expect(formatTime(1234567, ps)).toBe("1.23457 µs");
    expect(formatSeconds(2.5e-6)).toBe("2.5 µs");
    expect(timescaleLabel({ count: 10, unit: "us" })).toBe("10us");
    // More digits where the view is so narrow that six would read the same for two places.
    const ns = { count: 1, unit: "ns" as const };
    expect(timeDigits(4530512, 10_000_000)).toBe(6);
    expect(timeDigits(0, 100)).toBe(6);
    expect(timeDigits(5, 0)).toBe(6);
    expect(formatTime(4530512, ns, { significant: timeDigits(4530512, 10) })).toBe("4.530512 ms");
    expect(formatTime(4530513, ns, { significant: timeDigits(4530513, 10) })).toBe("4.530513 ms");
    expect(formatTime(5, ps, { unit: "ns" })).toBe("0.005 ns");
    expect(formatTime(1e12, ps)).toBe("1 s");
    expect(pickUnit(2.5e-9)).toBe("ns");
    expect(pickUnit(0.5)).toBe("ms");
    expect(pickUnit(1e-18)).toBe("fs");
    expect(ticksInUnit(5000, { count: 1, unit: "ps" }, "ns")).toBe(5);
    expect(formatSeconds(1e-8)).toBe("10 ns");
    expect(formatFrequency(1e8)).toBe("100 MHz");
    expect(formatFrequency(2.5e3)).toBe("2.5 kHz");
    expect(formatFrequency(0)).toBe("-");
    expect(formatNumber(1 / 3, 3)).toBe("0.333");
    expect(formatNumber(1e25, 3)).toBe("1e+25");
  });

  it("keeps the exact text of times above 2^53 and nudges the doubles so they stay increasing (fixture 15)", () => {
    const model = mustModel(parseChunked(fixtureBytes("15-time-large.vcd"), 5));
    const texts = Array.from(model.times, (_, k) => timeText(model, k));
    expect(texts).toEqual(["0", "9007199254740991", "9007199254740992", "9007199254740993", "18446744073709551615"]);
    expect(endTimeText(model)).toBe("18446744073709551615");
    for (let k = 1; k < model.times.length; k++) expect(model.times[k]! > model.times[k - 1]!).toBe(true);
    expect(model.issues.map((i) => i.kind)).toEqual(["inexact-time", "inexact-time"]);
    expect(model.exact?.times.size).toBe(3);
    expect(tickText(2 ** 64)).toBe("18446744073709551616");
    expect(tickText(12)).toBe("12");
    expect(nextDouble(2 ** 53)).toBe(2 ** 53 + 2);
    expect(parseTimeText("18446744073709551615")).toBe(BigInt("18446744073709551615"));
    expect(parseTimeText("-1")).toBeNull();
    expect(parseTimeText("1.5")).toBeNull();
    expect(timeFromText("120")).toBe(120);
    expect(Number.isNaN(timeFromText("x"))).toBe(true);
  });
});

describe("sniff: format detection (states M4 and R1)", () => {
  const bytes = (text: string) => new TextEncoder().encode(text);
  it("recognises a VCD, a CSV and what is neither", () => {
    expect(sniffFormat(bytes("$date today $end\n")).format).toBe("vcd");
    expect(sniffFormat(bytes("\ufeff  \n$timescale 1ns $end")).format).toBe("vcd");
    expect(sniffFormat(bytes("time,v(out)\n0,1\n")).format).toBe("csv");
    expect(sniffFormat(bytes("time;v(out)\n0;1\n")).format).toBe("csv");
    expect(sniffFormat(bytes("hello this is a log\n")).format).toBe("unknown");
    expect(sniffFormat(new Uint8Array(0))).toMatchObject({ format: "unknown", empty: true });
    expect(sniffFormat(bytes("   \n  "))).toMatchObject({ format: "unknown", empty: false });
  });

  it("an FST or other binary file is never read as text", () => {
    expect(sniffFormat(new Uint8Array(40), "wave.fst").format).toBe("fst");
    expect(sniffFormat(bytes("$date"), "wave.FST").format).toBe("fst");
    expect(sniffFormat(Uint8Array.from([0, 1, 2, 3, 0, 5, 6, 7, 0, 0, 0, 1]), "trace.vcd").format).toBe("binary");
    expect(sniffFormat(bytes("anything"), "a.ghw").format).toBe("binary");
    expect(sniffFormat(Uint8Array.from({ length: 30 }, (_, i) => (i % 3 === 0 ? 1 : 65))).format).toBe("binary");
  });

  it("resolves the requested format against the bytes and the file name", () => {
    expect(extensionOf("C:\\runs\\a.b\\wave.VCD")).toBe("vcd");
    expect(extensionOf("noext")).toBe("");
    expect(resolveFormat("auto", sniffFormat(bytes("$date $end"), "x.dat"))).toBe("vcd");
    expect(resolveFormat("auto", sniffFormat(bytes("log text\n"), "x.vcd"))).toBe("vcd");
    expect(resolveFormat("auto", sniffFormat(bytes("log text\n"), "x.txt"))).toBe("unknown");
    expect(resolveFormat("csv", sniffFormat(bytes("$date $end")))).toBe("csv");
    expect(resolveFormat("vcd", sniffFormat(new Uint8Array(40), "x.fst"))).toBe("fst");
    expect(resolveFormat(undefined, sniffFormat(bytes("a,b\n1,2")))).toBe("csv");
  });
});
