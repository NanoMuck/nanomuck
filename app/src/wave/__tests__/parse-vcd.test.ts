import { describe, expect, it } from "vitest";
import { fixtureBytes, loadManifest, realBytes } from "../__fixtures__/load";
import { createVcdParser, parseVcdBytes } from "../parse/vcd";
import { LIMITS } from "../parse/limits";
import { formatValue } from "../query/radix";
import { CHUNK_SIZES, describe as describeModel, expectedChanges, expectedKinds, modelOf, parseChunked, parseText } from "./support";
import { aliasTarget, declCount, signalAt } from "../model/packed";

const manifest = loadManifest();

describe("W1a-A1: the 40 fixtures equal manifest.json at every chunk size", () => {
  for (const fixture of manifest.fixtures) {
    it(`W1a-A1 ${fixture.file} at chunk sizes 1 MiB, 7 B and 1 B`, () => {
      const bytes = fixtureBytes(fixture.file);
      const want = expectedChanges(fixture);
      const { kinds, notAVcd } = expectedKinds(fixture.expect);
      let reference: ReturnType<typeof describeModel> | undefined;
      for (const chunk of CHUNK_SIZES) {
        const outcome = parseChunked(bytes, chunk);
        expect(outcome.ok, `${fixture.file} @${chunk}: ok`).toBe(!notAVcd);
        if (!outcome.ok) expect(outcome.error.code).toBe("not-a-vcd");
        const model = modelOf(outcome);
        if (!model) { expect(fixture.expect.signals, `${fixture.file}: no model means no signals`).toHaveLength(0); continue; }
        const got = describeModel(model);
        expect(got.timescale, `${fixture.file} timescale`).toBe(fixture.expect.timescale);
        expect(got.endTime, `${fixture.file} endTime`).toBe(fixture.expect.endTime);
        expect(got.signals, `${fixture.file} signals in order`).toEqual(fixture.expect.signals.map((s) => ({ ...s })));
        expect(got.changes, `${fixture.file} changes`).toEqual(want);
        expect(got.kinds, `${fixture.file} issue kinds`).toEqual(kinds);
        expect(got.gaps, `${fixture.file} dump regions`).toEqual((fixture.expect.dumpRegions as string[][] | undefined) ?? []);
        if (fixture.expect.timesteps) expect(got.times).toEqual(fixture.expect.timesteps);
        if (fixture.expect.hex) {
          for (const [path, hexes] of Object.entries(fixture.expect.hex)) {
            const index = model.header.width.length && got.signals.findIndex((s) => `${s.s}.${s.n}` === path);
            const store = model.stores[model.header.store[index as number]!]!;
            hexes.forEach((hex, k) => expect(formatValue(store, model.header.width[index as number]!, k, "hex").toLowerCase(), `${path} hex ${k}`).toBe(`0x${hex}`));
          }
        }
        // The chunk size never changes a result.
        if (!reference) reference = got; else expect(got, `${fixture.file}: @${chunk} equals the first run`).toEqual(reference);
      }
    });
  }

  it("W1a-A1 the manifest holds 40 fixtures and every issue id is mapped", () => {
    expect(manifest.fixtures).toHaveLength(40);
    const known = new Set(Object.keys(manifest.policy.issueKinds as Record<string, string>));
    for (const fixture of manifest.fixtures) for (const id of fixture.expect.issues ?? []) expect(known.has(id), `${fixture.file}: ${id}`).toBe(true);
  });

  it("W1a-A1 the real files: declarations, id codes, end time, producer and the record count equal the manifest at every chunk size", () => {
    for (const entry of [...manifest.real, ...manifest.synthetic]) {
      const bytes = realBytes(entry.file);
      for (const chunk of CHUNK_SIZES) {
        const outcome = parseChunked(bytes, chunk);
        expect(outcome.ok, `${entry.file} @${chunk}`).toBe(true);
        const model = modelOf(outcome)!;
        expect(declCount(model.header), `${entry.file} declared`).toBe(entry.declared);
        expect(model.stores.length, `${entry.file} ids`).toBe(entry.ids);
        expect(String(model.endTime), `${entry.file} endTime`).toBe(entry.endTime);
        expect(model.producer ?? null, `${entry.file} producer`).toBe(entry.producer);
        expect(model.stats.changes + (model.stats.repeats ?? 0), `${entry.file} records`).toBe(entry.changeRecords);
        expect(model.issuesCounted, `${entry.file} issues`).toBe(0);
        expect(model.stats.bytes).toBe(bytes.length);
      }
    }
  });

  it("W1a-A1 aliases are signals of their own that share one store (tiny8: 91 declarations over 70 stores)", () => {
    const model = modelOf(parseVcdBytes(realBytes("tiny8_cpu.vcd")))!;
    expect(declCount(model.header)).toBe(91);
    expect(model.stores).toHaveLength(70);
    const aliases = [...Array(declCount(model.header)).keys()].map((i) => signalAt(model, i)).filter((s) => s.alias);
    expect(aliases).toHaveLength(21);
    for (const alias of aliases) {
      expect(alias.aliasOf).toBeDefined();
      expect(signalAt(model, alias.aliasOf!).store).toBe(alias.store);
      expect(aliasTarget(model.header, alias.id)).toBe(alias.aliasOf);
    }
  });

  it("W1a-A1 a vector of 33 to 1,024 bits keeps exact words (hex of the fixture 24 first values)", () => {
    const model = modelOf(parseVcdBytes(fixtureBytes("24-wide-vectors.vcd")))!;
    expect(model.stores.map((s) => s.stride)).toEqual([2, 2, 3, 4, 8, 32]);
  });

  it("W1a-A1 the parser reports the header before the first value and progress while parsing", () => {
    const events: string[] = [];
    const text = "$timescale 1ns $end\n$scope module t $end\n$var wire 1 ! a $end\n$upscope $end\n$enddefinitions $end\n#0\n0!\n#5\n1!\n";
    const parser = createVcdParser({
      maxModelBytes: 1 << 30, limits: LIMITS, totalBytes: text.length,
      onHeader: (header) => events.push(`header:${header.declared}:${header.timescale.unit}`),
      onProgress: (progress) => events.push(`progress:${progress.bytes}`),
    });
    const bytes = new TextEncoder().encode(text);
    const cut = text.indexOf("#0") + 1;
    parser.push(bytes.subarray(0, 20));
    parser.push(bytes.subarray(20, cut));
    parser.push(bytes.subarray(cut));
    const outcome = parser.finish();
    expect(outcome.ok).toBe(true);
    expect(events[events.findIndex((e) => e.startsWith("header"))]).toBe("header:1:ns");
    const header = events.findIndex((e) => e.startsWith("header"));
    expect(events.slice(0, header).every((e) => e.startsWith("progress")), "only progress before the header").toBe(true);
    const reported = events.filter((e) => e.startsWith("progress")).map((e) => Number(e.slice(9)));
    expect(reported).toEqual([...reported].sort((x, y) => x - y));
    expect(reported[reported.length - 1]).toBe(bytes.length);
  });

  it("W1a-A1 a byte order mark split over chunks, CRLF and a blank trailing space give the plain result", () => {
    const plain = parseText("$timescale 1ns $end\n$scope module t $end\n$var wire 1 ! a $end\n$upscope $end\n$enddefinitions $end\n#0\n0!\n#5\n1!\n");
    const messy = new TextEncoder().encode("﻿$timescale 1ns $end\r\n$scope module t $end\r\n$var wire 1 ! a $end \r\n$upscope $end\r\n$enddefinitions $end\r\n#0\r\n0!\r\n#5\r\n1! \r\n");
    for (const chunk of [1, 2, 3, 1048576]) {
      const got = parseChunked(messy, chunk);
      expect(describeModel(modelOf(got)!)).toEqual(describeModel(modelOf(plain)!));
    }
  });
});
