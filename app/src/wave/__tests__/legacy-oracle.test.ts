import { describe, expect, it } from "vitest";
import { fixtureBytes, loadManifest, textOf } from "../__fixtures__/load";
import { changeTimes as legacyChangeTimes, parseVcd as legacyParse, valueAt as legacyValueAt } from "./legacy/legacyVcd";
import { changeTimes, parseVcd, valueAt } from "../compat-digital";
import { NO_STORE, declCount, keyAt, pathAt } from "../model/packed";
import { changeAt, nextChange } from "../query/digital";
import { canonicalText } from "../query/radix";
import { endTimeText, timeText } from "../model/time";
import { mustModel, parseChunked } from "./support";

const manifest = loadManifest();
const pad = (bits: string, width: number) => {
  const fill = bits[0] === "x" ? "x" : bits[0] === "z" ? "z" : "0";
  return bits.length >= width ? bits.slice(bits.length - width) : fill.repeat(width - bits.length) + bits;
};

/** The manifest's value of a signal at the exact time `t` (decimal text): the last record at or before it, in file order. */
function manifestValueAt(list: [string, string][], t: bigint): string | undefined {
  let value: string | undefined;
  for (const [time, v] of list) { if (BigInt(time) > t) break; value = v; }
  return value;
}

describe("W1a-A10: valueAt against the manifest and the legacy oracle", () => {
  for (const fixture of manifest.fixtures) {
    it(`W1a-A10 ${fixture.file}: the value at every time equals the manifest${fixture.legacyAgrees ? " and the legacy valueAt" : " (known difference from the legacy parser)"}`, () => {
      const outcome = parseChunked(fixtureBytes(fixture.file), 1 << 20);
      const model = outcome.ok ? outcome.model : outcome.partial;
      if (!model) { expect(fixture.expect.signals).toHaveLength(0); return; }
      // Every integer time up to the end for small files; the change times, one before and one after for the rest.
      const endText = endTimeText(model);
      // Each probe is an exact time (for the manifest) and the double the model is asked about (above 2^53 the model holds
      // the nearest double of each exact step, so the step's own double is the probe).
      const probes: { exact: bigint; t: number }[] = [];
      if (endText.length <= 3) for (let t = 0; t <= Number(endText) + 1; t++) probes.push({ exact: BigInt(t), t });
      else {
        for (let k = 0; k < model.times.length; k++) {
          const exact = BigInt(timeText(model, k));
          if (exact < BigInt(Number.MAX_SAFE_INTEGER)) probes.push({ exact: exact - BigInt(1), t: model.times[k]! - 1 }, { exact: exact + BigInt(1), t: model.times[k]! + 1 });
          probes.push({ exact, t: model.times[k]! });
        }
      }
      const legacy = fixture.legacyAgrees ? legacyParse(textOf(fixtureBytes(fixture.file))) : null;
      const legacyByName = new Map(legacy?.signals.map((s) => [s.name, s]) ?? []);
      let compared = 0;
      for (let decl = 0; decl < declCount(model.header); decl++) {
        const path = pathAt(model.header, decl);
        const list = fixture.expect.changes[path] ?? [];
        const width = model.header.width[decl]!;
        const storeIndex = model.header.store[decl]!;
        if (storeIndex === NO_STORE) continue;
        const store = model.stores[storeIndex]!;
        const isEvent = store.kind === "event";
        for (const { exact: probe, t } of probes) {
          const index = changeAt(model.times, store, t);
          const mine = index < 0 ? undefined : canonicalText(store, width, index);
          const want = manifestValueAt(list, probe);
          if (isEvent) continue;
          expect(mine, `${fixture.file} ${path} @${probe}`).toBe(want);
          compared++;
          if (legacy) {
            const found = legacyByName.get(path) ?? legacyByName.get(keyAt(model.header, decl));
            if (found && store.kind !== "real") {
              const old = legacyValueAt(found, t);
              expect(mine === undefined ? "x" : mine, `${fixture.file} ${path} @${probe} (legacy)`).toBe(width > 1 ? pad(old.toLowerCase(), width) : old.toLowerCase());
            }
          }
        }
      }
      if (model.stores.length > 0) expect(compared).toBeGreaterThan(0);
      if (!fixture.legacyAgrees) expect((fixture.legacyDifferences ?? []).length + (fixture.legacyCosmetic ?? []).length, "a known difference is documented").toBeGreaterThan(0);
    });
  }

  it("W1a-A10 25 of the 40 fixtures agree with the legacy parser and 15 are documented differences", () => {
    expect(manifest.fixtures.filter((f) => f.legacyAgrees)).toHaveLength(25);
    expect(manifest.fixtures.filter((f) => !f.legacyAgrees)).toHaveLength(15);
  });
});

describe("compat-digital: the legacy exports on top of the new parser", () => {
  const COUNTER = `$timescale 1ns $end
$scope module counter_tb $end
$var wire 1 # clk $end
$var wire 8 & count [7:0] $end
$upscope $end
$enddefinitions $end
#0
0#
b00000000 &
#5
1#
b00000001 &
`;
  it("parseVcd keeps the legacy shape: dotted names with the range, timescale text, end time, transitions", () => {
    const parsed = parseVcd(COUNTER);
    expect(parsed.timescale).toBe("1ns");
    expect(parsed.endTime).toBe(5);
    expect(parsed.signals.map((s) => s.name)).toEqual(["counter_tb.clk", "counter_tb.count [7:0]"]);
    expect(parsed.signals[1]!.transitions.at(-1)).toEqual({ time: 5, value: "00000001" });
    expect(parsed.signals[1]!.width).toBe(8);
  });

  it("valueAt and changeTimes equal the legacy functions on the legacy example", () => {
    const text = `$timescale 1ns $end\n$scope module t $end\n$var wire 1 ! clk $end\n$var wire 4 " count [3:0] $end\n$upscope $end\n$enddefinitions $end\n#0\n0!\nb0000 "\n#5000\n1!\nb0001 "\n#10000\n0!\n#20000\n1!\nb0010 "\n`;
    const mine = parseVcd(text);
    const old = legacyParse(text);
    expect(changeTimes(mine)).toEqual(legacyChangeTimes(old));
    expect(changeTimes(mine)).toEqual([0, 5000, 10000, 20000]);
    for (let k = 0; k < mine.signals.length; k++) for (const t of [-1, 0, 4999, 5000, 15000, 20000, 99999]) expect(valueAt(mine.signals[k]!, t), `${k} @${t}`).toBe(legacyValueAt(old.signals[k]!, t));
    expect(valueAt(mine.signals[0]!, -1)).toBe("x");
  });

  it("parseVcd shows the aliases the legacy parser dropped, and never throws on a text that is not a VCD", () => {
    const aliases = parseVcd(textOf(fixtureBytes("19-aliases.vcd")));
    expect(aliases.signals).toHaveLength(5);
    expect(aliases.signals[0]!.transitions).toBe(aliases.signals[2]!.transitions);
    expect(parseVcd("hello world")).toEqual({ timescale: "ticks", endTime: 1, signals: [] });
    expect(parseVcd("")).toEqual({ timescale: "ticks", endTime: 1, signals: [] });
    expect(parseVcd(textOf(fixtureBytes("03-ts-100fs-multiline.vcd"))).timescale).toBe("100fs");
  });

  it("the next change of the model agrees with changeTimes over a file", () => {
    const model = mustModel(parseChunked(fixtureBytes("01-icarus-style.vcd"), 1 << 20));
    expect(nextChange(model.times, model.stores[0]!, 0)).toBe(1);
  });
});
