import { describe, expect, it } from "vitest";
import { fixtureBytes, loadManifest, realBytes, textOf } from "../../__fixtures__/load";
import { legacyAgreement } from "./compare";
import { parseAnalogCsv } from "./legacyAnalog";
import { changeTimes, parseVcd, valueAt } from "./legacyVcd";

// The oracle is a frozen copy of the shipped parsers; these tests pin its behaviour so a later "fix" is noticed, and
// prove the manifest's `legacyAgrees` flags are what the oracle itself says (the generator computed them with a JS port).

const COUNTER = [
  "$timescale 1ns $end", "$scope module counter_tb $end", "$var wire 1 ! clk $end", "$var wire 8 # count [7:0] $end",
  "$upscope $end", "$enddefinitions $end", "#0", "0!", "b0 #", "#5", "1!", "b1 #", "#10", "0!",
].join("\n");

describe("legacy oracle", () => {
  it("parses scalar and bus transitions with hierarchy, with the range in the name (as shipped)", () => {
    const data = parseVcd(COUNTER);
    expect(data.timescale).toBe("1ns");
    expect(data.endTime).toBe(10);
    expect(data.signals.map((signal) => signal.name)).toEqual(["counter_tb.clk", "counter_tb.count [7:0]"]);
    expect(data.signals[1]!.transitions).toEqual([{ time: 0, value: "0" }, { time: 5, value: "1" }]);
  });

  it("valueAt is the last change at or before the time, x before the first; changeTimes is sorted and distinct", () => {
    const data = parseVcd(COUNTER);
    const clk = data.signals[0]!;
    expect(valueAt(clk, 4)).toBe("0");
    expect(valueAt(clk, 5)).toBe("1");
    expect(valueAt({ ...clk, transitions: [{ time: 3, value: "1" }] }, 2)).toBe("x");
    expect(changeTimes(data)).toEqual([0, 5, 10]);
  });

  it("parseAnalogCsv keeps the finite rows, drops the others and names the axis from the header", () => {
    const data = parseAnalogCsv("time,v(in),v(out)\n0,0,0\n0.001,1,0.5\n2,NaN,0\nbad\n");
    expect(data.axis).toBe("time");
    expect(data.time).toEqual([0, 0.001]);
    expect(data.traces.map((trace) => trace.name)).toEqual(["v(in)", "v(out)"]);
  });

  it("W0-A1: the manifest's legacyAgrees, legacyDifferences and legacyCosmetic equal what the oracle says on all 40 fixtures", () => {
    const manifest = loadManifest();
    expect(manifest.fixtures).toHaveLength(40);
    for (const fixture of manifest.fixtures) {
      const verdict = legacyAgreement(textOf(fixtureBytes(fixture.file)), fixture.expect);
      expect(verdict.agrees, `${fixture.file} legacyAgrees`).toBe(fixture.legacyAgrees);
      expect(verdict.differences, `${fixture.file} differences`).toEqual(fixture.legacyDifferences ?? []);
      expect(verdict.cosmetic, `${fixture.file} cosmetic`).toEqual(fixture.legacyCosmetic ?? []);
    }
  });

  it("W0-A1: 25 of 40 fixtures agree with the oracle, 9 of them without the cosmetic range (the spec's 5.9 figures)", () => {
    const fixtures = loadManifest().fixtures;
    const agree = fixtures.filter((fixture) => fixture.legacyAgrees);
    expect(agree).toHaveLength(25);
    expect(agree.filter((fixture) => !fixture.legacyCosmetic?.length)).toHaveLength(9);
  });

  it("drops the aliases of the real files: tiny8 shows 70 of 91 declarations", () => {
    const data = parseVcd(textOf(realBytes("tiny8_cpu.vcd")));
    expect(data.signals).toHaveLength(70);
    const entry = loadManifest().real.find((real) => real.file === "tiny8_cpu.vcd")!;
    expect(entry.declared).toBe(91);
    expect(entry.ids).toBe(70);
    expect(entry.legacyAgrees).toBe(false);
    expect(entry.legacyDifferences).toContain("alias-dropped");
  });
});
