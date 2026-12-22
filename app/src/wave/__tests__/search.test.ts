import { describe, expect, it } from "vitest";
import { fixtureBytes } from "../__fixtures__/load";
import type { Store } from "../model/types";
import { findSignal, mustModel, parseChunked, parseText } from "./support";
import { storeOf } from "../query/digital";
import { compilePattern, countMatches, findUnknownInRows, findValue, matchesChange, type Pattern, type SearchCounter } from "../query/search";

const load = (file: string) => mustModel(parseChunked(fixtureBytes(file), 1 << 20));
const must = (pattern: Pattern) => { if (!pattern.ok) throw new Error(pattern.message); return pattern; };

describe("W1a-A7: search by value (SRC-01, SRC-05)", () => {
  it("W1a-A7 finds the change INTO the value, including a match that lasts zero time (fixture 21)", () => {
    const model = load("21-glitches.vcd");
    const b = storeOf(model, findSignal(model, "top.b [3:0]"))!;
    const decl = findSignal(model, "top.b [3:0]");
    const pattern = must(compilePattern("0x2", { radix: "hex", width: model.header.width[decl]!, kind: b.kind }));
    // b: 0000@0, 0001@10, 0010@10, 0011@10: the value 2 exists only inside time 10.
    const hit = findValue(model.times, b, 4, pattern, 0, "forward")!;
    expect(hit).toMatchObject({ index: 2, time: 10, wrapped: false });
    expect(findValue(model.times, b, 4, pattern, 10, "forward")).toBeNull();
    expect(findValue(model.times, b, 4, pattern, 10, "forward", { wrap: true })).toMatchObject({ index: 2, wrapped: true });
    expect(findValue(model.times, b, 4, pattern, 11, "backward")).toMatchObject({ index: 2, time: 10 });
    expect(findValue(model.times, b, 4, pattern, 10, "backward")).toBeNull();
    const g = storeOf(model, findSignal(model, "top.g"))!;
    const one = must(compilePattern("1", { radix: undefined, width: 1, kind: "bit" }));
    // g: 0@0, 1@10, 0@10, 1@10, 0@20 -> into 1 at changes 1 and 3, both at time 10.
    expect(findValue(model.times, g, 1, one, -1, "forward")).toMatchObject({ index: 1, time: 10 });
    expect(findValue(model.times, g, 1, one, 10, "forward")).toBeNull();
    expect(findValue(model.times, g, 1, one, 20, "backward")).toMatchObject({ index: 3, time: 10 });
    expect(countMatches(g, 1, one)).toEqual({ count: 2, capped: false });
  });

  it("W1a-A7 forward and backward over a bus with wrap, and the match count caps at the limit", () => {
    const lines = ["$timescale 1ns $end", "$scope module t $end", "$var wire 8 ! v [7:0] $end", "$upscope $end", "$enddefinitions $end"];
    const values = [0, 15, 3, 15, 15 + 0, 7, 15, 1, 15];
    values.forEach((v, i) => lines.push(`#${i * 10}`, `b${v.toString(2)} !`));
    const model = mustModel(parseText(lines.join("\n")));
    const v = model.stores[0]!;
    const pattern = must(compilePattern("0x0F", { radix: "hex", width: 8, kind: "vec" }));
    const times: number[] = [];
    for (let t = -1; ;) { const hit = findValue(model.times, v, 8, pattern, t, "forward"); if (!hit) break; times.push(hit.time); t = hit.time; }
    expect(times, "the repeated 15 at 40 is no change, so it is no new match").toEqual([10, 30, 60, 80]);
    const back: number[] = [];
    for (let t = 1000; ;) { const hit = findValue(model.times, v, 8, pattern, t, "backward"); if (!hit) break; back.push(hit.time); t = hit.time; }
    expect(back).toEqual([80, 60, 30, 10]);
    expect(findValue(model.times, v, 8, pattern, 80, "forward", { wrap: true })).toMatchObject({ time: 10, wrapped: true });
    expect(findValue(model.times, v, 8, pattern, 10, "backward", { wrap: true })).toMatchObject({ time: 80, wrapped: true });
    expect(countMatches(v, 8, pattern)).toEqual({ count: 4, capped: false });
    expect(countMatches(v, 8, pattern, 3)).toEqual({ count: 3, capped: true });
  });

  it("W1a-A7 all-rows x and z scope: the first change into an unknown bit, naming the row (SRC-05)", () => {
    const model = load("11-values-xz.vcd");
    const rows = ["top.bus [7:0]", "top.bit", "top.vbit"].map((path) => ({ decl: findSignal(model, path) })).map(({ decl }) => ({ store: model.stores[model.header.store[decl]!]!, width: model.header.width[decl]! }));
    // bus: xxxxxxxx@0 zzzzzzzz@1 00000001@2 0000010x@3 xxxxxx01@4 zzzzzzz1@5 xxxxxx1z@6 11111111@7 00000000@8
    // bit: x@0 z@1 1@2 x@3 z@4 0@5      vbit: 1@0 x@1
    const x = findUnknownInRows(model.times, rows, "x", -1, "forward")!;
    expect(x).toMatchObject({ row: 0, time: 0 });
    const afterZero = findUnknownInRows(model.times, rows, "x", 0, "forward")!;
    expect(afterZero.time).toBe(1);
    expect(afterZero.row, "only the vbit row goes to x at 1").toBe(2);
    const z = findUnknownInRows(model.times, rows, "z", -1, "forward")!;
    expect(z, "the first z is at 1 (bus and bit tie, the first row wins)").toMatchObject({ time: 1, row: 0 });
    expect(findUnknownInRows(model.times, rows, "z", 1, "forward")).toMatchObject({ time: 4, row: 1 });
    expect(findUnknownInRows(model.times, rows, "x", 100, "backward")).toMatchObject({ time: 6, row: 0 });
    expect(findUnknownInRows(model.times, rows, "x", 100, "forward")).toBeNull();
    expect(findUnknownInRows(model.times, rows, "x", 100, "forward", { wrap: true })).toMatchObject({ time: 0, wrapped: true });
    // x matches an x bit (also in a value with a z bit), z matches a z bit.
    const bus = rows[0]!.store;
    const px = must(compilePattern("x", { radix: "hex", width: 8, kind: "vec" }));
    const pz = must(compilePattern("z", { radix: "hex", width: 8, kind: "vec" }));
    const flags = (p: Pattern) => Array.from({ length: bus.n }, (_, i) => matchesChange(bus, 8, i, p));
    expect(flags(px)).toEqual([true, false, false, true, true, false, true, false, false]);
    expect(flags(pz)).toEqual([false, true, false, false, false, true, true, false, false]);
  });

  it("W1a-A7 a scan makes at most one comparison per change over 1 million changes (B18)", () => {
    const n = 1_000_000;
    const ts = new Uint32Array(n);
    const state = new Uint8Array(n);
    for (let i = 0; i < n; i++) { ts[i] = i; state[i] = i & 1; }
    const store: Store = { kind: "bit", n, ts, state };
    const times = new Float64Array(n);
    for (let i = 0; i < n; i++) times[i] = i * 3;
    const never = must(compilePattern("x", { radix: undefined, width: 1, kind: "bit" }));
    for (const direction of ["forward", "backward"] as const) {
      const counter: SearchCounter = { comparisons: 0 };
      expect(findValue(times, store, 1, never, direction === "forward" ? -1 : 4e6, direction, { counter })).toBeNull();
      expect(counter.comparisons, direction).toBeLessThanOrEqual(n + 1);
      expect(counter.comparisons).toBeGreaterThan(n - 2);
    }
    const counter: SearchCounter = { comparisons: 0 };
    countMatches(store, 1, never, 1000, counter);
    expect(counter.comparisons).toBeLessThanOrEqual(n);
    const wrapped: SearchCounter = { comparisons: 0 };
    findValue(times, store, 1, never, 1500000, "forward", { wrap: true, counter: wrapped });
    expect(wrapped.comparisons, "a wrapped search still looks at each change once (plus one)").toBeLessThanOrEqual(n + 1);
    const rows = [{ store, width: 1 }, { store, width: 1 }, { store, width: 1 }];
    const rowCounter: SearchCounter = { comparisons: 0 };
    findUnknownInRows(times, rows, "x", -1, "forward", { counter: rowCounter });
    expect(rowCounter.comparisons, "one pass over each displayed row").toBeLessThanOrEqual(3 * (n + 1));
  });

  it("W1a-A7 patterns follow the radix: wildcards in hex and binary, decimal, ASCII and names", () => {
    const lines = ["$timescale 1ns $end", "$scope module t $end", "$var wire 8 ! v [7:0] $end", "$upscope $end", "$enddefinitions $end"];
    const values = ["00001010", "1010101x", "zzzz0101", "11111011", "01000001", "00000000"];
    values.forEach((v, i) => lines.push(`#${i}`, `b${v} !`));
    const model = mustModel(parseText(lines.join("\n")));
    const v = model.stores[0]!;
    const matched = (text: string, radix: Parameters<typeof compilePattern>[1]["radix"], names?: Record<string, string>) => {
      const p = compilePattern(text, { radix, width: 8, kind: "vec", names });
      return p.ok ? Array.from({ length: v.n }, (_, i) => i).filter((i) => matchesChange(v, 8, i, p)) : p.message;
    };
    expect(matched("0x0A", "hex")).toEqual([0]);
    expect(matched("0A", "hex")).toEqual([0]);
    expect(matched("A", "hex")).toEqual([0]);
    expect(matched("0x?A", "hex")).toEqual([0]);
    expect(matched("0xAx", "hex"), "the low nibble is x in only one value, 1010101x has a partly unknown nibble").toEqual([]);
    expect(matched("z5", "hex"), "z5: high nibble z, low nibble 5").toEqual([2]);
    expect(matched("0b1010101x", "bin")).toEqual([1]);
    expect(matched("0b1?1?1?1?", "bin")).toEqual([1, 3]);
    expect(matched("0bzzzz0101", "bin")).toEqual([2]);
    expect(matched("251", "udec")).toEqual([3]);
    expect(matched("-5", "sdec")).toEqual([3]);
    expect(matched("999", "udec")).toBe("Out of range for the signal");
    expect(matched("A", "ascii")).toEqual([4]);
    expect(matched("0x1FF", "hex")).toBe("Longer than the signal");
    expect(matched("0xG1", "hex")).toMatch(/Not a digit/);
    expect(matched("", "hex")).toBe("Nothing to find");
    expect(matched("FETCH", "names", { "10": "FETCH", "251": "STORE" })).toEqual([0]);
    expect(matched("sto", "names", { "10": "FETCH", "251": "STORE" })).toEqual([3]);
    expect(compilePattern("1", { radix: "udec", width: 300, kind: "vec" })).toEqual({ ok: false, message: "Too wide for decimal" });
  });

  it("a value with 0x, 0o or 0b and a value name are understood in every view of the row", () => {
    const lines = ["$timescale 1ns $end", "$scope module t $end", "$var wire 3 ! v [2:0] $end", "$upscope $end", "$enddefinitions $end"];
    ["000", "011", "110", "xxx"].forEach((v, i) => lines.push(`#${i}`, `b${v} !`));
    const model = mustModel(parseText(lines.join("\n")));
    const v = model.stores[0]!;
    const matched = (text: string, radix: Parameters<typeof compilePattern>[1]["radix"], names?: Record<string, string>) => {
      const p = compilePattern(text, { radix, width: 3, kind: "vec", names });
      return p.ok ? Array.from({ length: v.n }, (_, i) => i).filter((i) => matchesChange(v, 3, i, p)) : p.message;
    };
    const names = { "3": "THREE", "6": "SIX" };
    for (const radix of ["hex", "udec", "sdec", "bin", "oct", "ascii", "names"] as const) {
      expect(matched("0x3", radix, names), radix).toEqual([1]);
      expect(matched("0b110", radix, names), radix).toEqual([2]);
      expect(matched("0o6", radix, names), radix).toEqual([2]);
      expect(matched("SIX", radix, names), radix).toEqual([2]);
      expect(matched("six", radix, names), radix).toEqual([2]);
      expect(matched("0x0F", radix, names), radix).toBe("Value too wide for the signal");
    }
    expect(matched("3", "udec")).toEqual([1]);
    expect(matched("-2", "sdec")).toEqual([2]);
    expect(matched("nine", "udec", names)).toBe("Not a decimal number");
    // A hex row takes 0b as two of its digits when the rest is no binary number, and a digit counts before a part of a name.
    const wide = compilePattern("0B5", { radix: "hex", width: 12, kind: "vec" });
    expect(wide.ok && wide.kind === "bits" && wide.want[0]).toBe(0x0b5);
    expect(matched("6", "hex", { "3": "R6" })).toEqual([2]);
    expect(matched("thr", "udec", names), "a part of a name finds it when the text is no number").toEqual([1]);
    for (const text of ["0b1", "0x1", "1"]) expect(must(compilePattern(text, { radix: undefined, width: 1, kind: "bit" }))).toMatchObject({ kind: "states", mask: 2 });
  });

  it("W1a-A7 scalar, real, string and event rows have their own patterns", () => {
    expect(must(compilePattern("xz", { radix: undefined, width: 1, kind: "bit" }))).toMatchObject({ kind: "states" });
    expect(compilePattern("2", { radix: undefined, width: 1, kind: "bit" }).ok).toBe(false);
    const reals = mustModel(parseChunked(fixtureBytes("12-reals.vcd"), 1 << 20));
    const v = reals.stores[0]!;
    const half = must(compilePattern("-0.25", { radix: undefined, width: 64, kind: "real" }));
    expect(findValue(reals.times, v, 64, half, -1, "forward")).toMatchObject({ index: 2, time: 2 });
    const nan = must(compilePattern("nan", { radix: undefined, width: 64, kind: "real" }));
    expect(findValue(reals.times, v, 64, nan, -1, "forward")).toMatchObject({ time: 7 });
    const strings = mustModel(parseChunked(fixtureBytes("13-strings.vcd"), 1 << 20));
    const run = must(compilePattern("runn", { radix: undefined, width: 1, kind: "str" }));
    expect(findValue(strings.times, strings.stores[0]!, 1, run, -1, "forward")).toMatchObject({ time: 10 });
    const events = mustModel(parseChunked(fixtureBytes("14-events.vcd"), 1 << 20));
    const trig = storeOf(events, findSignal(events, "top.trig"))!;
    const any = must(compilePattern("1", { radix: undefined, width: 1, kind: "event" }));
    expect(countMatches(trig, 1, any)).toEqual({ count: 1, capped: false });
  });
});
