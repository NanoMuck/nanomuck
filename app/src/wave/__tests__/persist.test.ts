/** W6-A1 (docs/WAVEFORM_V2.md PER-01, 5.7): the view file round trip, hostile input, the file name rule and migrations. */
import { describe, expect, it } from "vitest";
import { VIEW_FORMAT, VIEW_VERSION, type ViewRow, type WaveViewState } from "../model/types";
import { LIMITS } from "../parse/limits";
import {
  MAX_GROUP_DEPTH, matchView, migrateView, parseViewText, referencedNames, serializeView, sha256Hex, validateViewState, viewFileName, viewFilePath,
  viewFingerprint, viewKey,
} from "../state/persist";
import { EVERY_FIELD } from "./persist-fields";

const hostile = (patch: Record<string, unknown>): string => JSON.stringify({ ...EVERY_FIELD, ...patch });
const signals = (rows: readonly ViewRow[]): number => rows.reduce((n, row) => n + (row.type === "group" ? 1 + signals(row.rows) : 1), 0);

describe("W6-A1 the view file", () => {
  it("W6-A1 round-trips every field, stably, with sorted keys, LF and two-space indent", () => {
    const text = serializeView(EVERY_FIELD);
    const read = parseViewText(text);
    expect(read.problems).toEqual([]);
    expect(read.state).toEqual(EVERY_FIELD);
    expect(serializeView(read.state!)).toBe(text);
    expect(text.endsWith("}\n")).toBe(true);
    expect(text).not.toContain("\r");
    expect(text.split("\n")[1]!.startsWith('  "cursors": {')).toBe(true);
    const topKeys = [...text.matchAll(/^ {2}"([a-zA-Z]+)":/gm)].map((m) => m[1]);
    expect(topKeys).toEqual([...topKeys].sort());
    expect(topKeys).toHaveLength(Object.keys(EVERY_FIELD).length);
    // The order of insertion does not change the text.
    const shuffled = Object.fromEntries(Object.entries(EVERY_FIELD).reverse()) as unknown as WaveViewState;
    expect(serializeView(shuffled)).toBe(text);
    expect(parseViewText(`\ufeff${text}`).state).toEqual(EVERY_FIELD);
  });

  it("W6-A1 never saves the runtime fields of a bit row", () => {
    const read = validateViewState({ ...EVERY_FIELD, rows: [{ type: "signal", path: "a", bits: 4, bitOf: "b", bit: 1, junk: 1 }] });
    expect(read.state!.rows).toEqual([{ type: "signal", path: "a" }]);
  });

  it("W6-A1 rejects what is not a view, 5 MB, truncated JSON and unknown versions without throwing", () => {
    const text = serializeView(EVERY_FIELD);
    const cases = [
      "", "{", text.slice(0, text.length / 2), "null", "[]", "42", '"x"', "{}", hostile({ format: "other" }), hostile({ kind: "mixed" }),
      hostile({ version: "1" }), hostile({ version: 1.5 }), hostile({ version: -1 }), hostile({ version: 0 }), `{"a":"${"x".repeat(5 * 1024 * 1024)}"}`,
      "[".repeat(200000), `${'{"a":'.repeat(100000)}1${"}".repeat(100000)}`,
    ];
    for (const source of cases) {
      const read = parseViewText(source);
      expect(read.state, source.slice(0, 40)).toBeNull();
      expect(read.problems.length).toBeGreaterThan(0);
    }
    const newer = parseViewText(hostile({ version: VIEW_VERSION + 1 }));
    expect(newer).toMatchObject({ state: null, newer: true });
  });

  it("W6-A1 trims 50,000 rows, 10,000-character strings and deep nesting", () => {
    const many = validateViewState({ ...EVERY_FIELD, rows: Array.from({ length: 50000 }, (_, i) => ({ type: "signal", path: `s${i}` })) });
    expect(many.state!.rows).toHaveLength(LIMITS.maxViewRows);
    expect(many.problems.join(" ")).toContain("trimmed");
    const long = "n".repeat(10000);
    const trimmed = validateViewState({
      ...EVERY_FIELD, rows: [{ type: "signal", path: long }, { type: "divider", label: long }], markers: Array.from({ length: 1000 }, () => ({ name: long, time: "1" })), subset: [long],
    });
    expect(trimmed.state!.rows).toEqual([{ type: "divider", label: "n".repeat(LIMITS.maxViewString) }]);
    expect(trimmed.state!.markers).toHaveLength(LIMITS.maxViewMarkers);
    expect(trimmed.state!.markers[0]!.name).toHaveLength(LIMITS.maxViewString);
    expect(trimmed.state!.subset).toEqual([]);
    let deep: unknown = { type: "signal", path: "leaf" };
    for (let i = 0; i < 400; i++) deep = { type: "group", name: "g", collapsed: false, rows: [deep] };
    const nested = validateViewState({ ...EVERY_FIELD, rows: [deep] });
    expect(signals(nested.state!.rows)).toBe(MAX_GROUP_DEPTH);
  });

  it("W6-A1 drops wrong types field by field and keeps the rest", () => {
    const read = validateViewState({
      ...EVERY_FIELD,
      rows: [7, null, "x", [], { type: "wave" }, { type: "signal" }, { type: "signal", path: 3 }, { type: "signal", path: "ok", radix: "base64", color: 99, expanded: "yes", names: [1] }],
      viewport: { from: "NaN", to: "10" }, cursors: { a: 5, b: "1e999999", active: "c", snap: 0 }, markers: [{ name: 1, time: "x" }, { name: "m", time: "0x10" }],
      layout: { nameWidth: "wide", valueWidth: Infinity }, lanes: [{ id: 1 }, { id: "a", unit: "V", traces: "all", scale: "cubic", range: [1, "2"] }],
      thresholds: [{ trace: "t", value: "1" }], exprs: [{ name: "x" }], measures: [{}], runs: "all", xScale: "sqrt", hidden: {}, fingerprint: "nope",
    });
    const state = read.state!;
    expect(state.rows).toEqual([{ type: "signal", path: "ok" }]);
    expect(state.viewport).toEqual({ from: "0", to: "0" });
    expect(state.cursors).toEqual({ a: null, b: null, active: "a", snap: true });
    expect(state.markers).toEqual([]);
    expect(state.layout).toEqual({ nameWidth: 160, valueWidth: 96 });
    expect(state.lanes).toEqual([{ id: "a", unit: "V", traces: [], scale: "lin", range: null, lock: false, logic: false }]);
    expect([state.thresholds, state.exprs, state.measures, state.hidden]).toEqual([[], [], [], []]);
    expect(state.runs).toBeUndefined();
    expect(state.xScale).toBeUndefined();
    expect(state.fingerprint).toBe("");
    expect(read.problems.length).toBeGreaterThan(3);
  });

  it("keeps the curve of a bus and what numbers remember of it, holds its height inside what a row can have and drops an unknown kind", () => {
    const row = (patch: Record<string, unknown>) => validateViewState({ ...EVERY_FIELD, rows: [{ type: "signal", path: "ok", ...patch }] });
    expect(row({ curve: "steps", signed: false }).state!.rows).toEqual([{ type: "signal", path: "ok", curve: "steps" }]);
    expect([1e9, -4, 100.4].map((height) => (row({ curve: "line", height }).state!.rows[0] as { height?: number }).height)).toEqual([256, 48, 100]);
    expect(row({ curve: "line", height: "tall", signed: 1 }).state!.rows).toEqual([{ type: "signal", path: "ok", curve: "line" }]);
    expect(row({ signed: true, height: 1e9 }).state!.rows).toEqual([{ type: "signal", path: "ok", signed: true, height: 256 }]);
    expect(row({ signed: "yes", height: null }).state!.rows).toEqual([{ type: "signal", path: "ok" }]);
    const odd = row({ curve: "spline", signed: true, height: 96 });
    expect(odd.state!.rows).toEqual([{ type: "signal", path: "ok" }]);
    expect(odd.problems.join(" ")).toContain("curve");
  });

  it("W6-A1 is not polluted by __proto__, constructor and prototype keys", () => {
    const source = `{"format":"${VIEW_FORMAT}","version":1,"kind":"digital","__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":2}},
      "rows":[{"type":"signal","path":"a","__proto__":{"radix":"bin"},"names":{"__proto__":"x","constructor":"y","prototype":"z","1":"ONE"}}],
      "viewport":{"__proto__":{"from":"1","to":"2"}},"cursors":{"constructor":{}},"markers":[],"layout":{"__proto__":{"nameWidth":400}},
      "measures":[{"kind":"k","args":{"__proto__":{"polluted":3},"constructor":"c","ok":1}}]}`;
    const read = parseViewText(source);
    const state = read.state!;
    expect(state.rows).toEqual([{ type: "signal", path: "a", names: { "1": "ONE" } }]);
    expect(state.measures).toEqual([{ kind: "k", args: { ok: 1 } }]);
    expect(state.viewport).toEqual({ from: "0", to: "0" });
    expect(state.layout.nameWidth).toBe(160);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(state.rows[0])).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(state, "constructor")).toBe(false);
    expect(serializeView(state)).not.toContain("polluted");
  });

  it("reads a view that the program saved under its earlier name, and writes the new format", () => {
    const old = { format: "siliconbench.waveform-view", version: 1, kind: "digital", rows: [{ type: "signal", path: "a" }] };
    const state = validateViewState(old).state!;
    expect(state.rows).toEqual([{ type: "signal", path: "a" }]);
    expect(JSON.parse(serializeView(state)).format).toBe(VIEW_FORMAT);
    expect(validateViewState({ ...old, format: "other.waveform-view" }).state).toBeNull();
  });

  it("W6-A1 migrates with pure steps and rejects a version with no step", () => {
    const old = { format: VIEW_FORMAT, version: 0, kind: "digital", window: ["1", "9"], rows: [] };
    const table = { 0: (view: Record<string, unknown>) => { const [from, to] = view.window as string[]; return { ...view, viewport: { from, to } }; } };
    const frozen = Object.freeze({ ...old });
    expect(migrateView(frozen, 0, 1, table)).toMatchObject({ version: 1, viewport: { from: "1", to: "9" } });
    expect(frozen.version).toBe(0);
    expect(validateViewState(old, table).state).toMatchObject({ version: 1, viewport: { from: "1", to: "9" } });
    expect(validateViewState(old).state).toBeNull();
    expect(migrateView(old, 0, 2, table)).toBeNull();
    expect(migrateView(old, 0, 1, { 0: () => { throw new Error("bad"); } })).toBeNull();
  });
});

describe("W6-A1 keys and file names", () => {
  it("W6-A1 SHA-256 matches the published vectors", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")).toBe("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
    expect(sha256Hex("a".repeat(1000000))).toBe("cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
  });

  it("W6-A1 keys carry the analysis kind and no job id", () => {
    expect(viewKey(".\\build\\waveforms.csv", "tran")).toBe("build/waveforms.csv#tran");
    expect(viewKey("build/waveforms.csv", "ac")).not.toBe(viewKey("build/waveforms.csv", "tran"));
    expect(viewKey("sim/wave.vcd")).toBe("sim/wave.vcd");
    expect(viewFileName(viewKey("waveforms.csv", "tran"))).not.toBe(viewFileName(viewKey("waveforms.csv", "ac")));
  });

  it("W6-A1 replaces unsafe characters, cuts to 80 and appends the hash whenever anything changed", () => {
    expect(viewFileName("wave.vcd")).toBe("wave.vcd.sbview.json");
    expect(viewFileName("sim/wave.vcd")).toBe(`sim_wave.vcd-${sha256Hex("sim/wave.vcd").slice(0, 8)}.sbview.json`);
    // Collisions: two keys that clean to the same text differ by the hash, and the untouched one has none.
    const names = ["a_b", "a/b", "a b", "a:b", "a\\b"].map(viewFileName);
    expect(new Set(names).size).toBe(names.length);
    const long = "x".repeat(100);
    expect(viewFileName(long)).toBe(`${"x".repeat(80)}-${sha256Hex(long).slice(0, 8)}.sbview.json`);
    expect(viewFileName(`${long}1`)).not.toBe(viewFileName(`${long}2`));
    for (const key of ["../../etc/passwd", "..", ".", "", "C:\\Windows\\x", "/abs", "a\u0000b", "ü.vcd", "CON", "nul.vcd", "com1", ".hidden", "x?<>|*\"y"]) {
      const name = viewFileName(key);
      expect(name, key).toMatch(/^[A-Za-z0-9_-][A-Za-z0-9._-]*\.sbview\.json$/);
      expect(name.length, key).toBeLessThanOrEqual(80 + 9 + ".sbview.json".length);
      expect(name).not.toMatch(/^(con|prn|aux|nul|com\d|lpt\d)\./i);
      expect(viewFilePath(key)).toBe(`waveform-views/${name}`);
    }
  });

  it("W6-A1 fingerprints the sorted names with the x axis and the timescale, and says whether a view fits", () => {
    const names = ["TOP.b", "TOP.a"];
    expect(viewFingerprint(names, "time", "1ps")).toBe(sha256Hex("TOP.a\nTOP.b\ntime\n1ps").slice(0, 8));
    expect(viewFingerprint([...names].reverse(), "time", "1ps")).toBe(viewFingerprint(names, "time", "1ps"));
    expect(viewFingerprint(names, "time", "1ns")).not.toBe(viewFingerprint(names, "time", "1ps"));
    const view = { ...EVERY_FIELD, lanes: [], rows: ["a", "b", "c", "d"].map((path): ViewRow => ({ type: "signal", path })) };
    const data = { kind: "digital" as const, timescale: "1ps", names: new Set(["a", "b"]) };
    expect(matchView(view, data)).toEqual({ ok: true, missing: ["c", "d"] });
    expect(matchView(view, { ...data, names: new Set(["a"]) }).ok).toBe(false);
    expect(matchView(view, { ...data, timescale: "1ns" }).ok).toBe(false);
    expect(matchView(view, { ...data, kind: "analog" }).ok).toBe(false);
    // The same test with another simulator: one writes an outer TOP, the other leaves it out.
    expect(matchView(view, { ...data, names: new Set(["TOP.a", "TOP.b", "TOP.c", "TOP.d"]) })).toEqual({ ok: true, missing: [] });
    expect(referencedNames(EVERY_FIELD)).toEqual(["TOP.tb.clk", "TOP.tb.count", "TOP.tb.code", "TOP.tb.dut.state", "TOP.tb.dut.ovf", "v(out)"]);
  });
});
