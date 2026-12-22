import { describe, expect, it } from "vitest";
import { fixtureBytes } from "../__fixtures__/load";
import { findSignal, mustModel, parseChunked } from "./support";
import {
  classifyEdge, detectLanguage, glitchStops, nextChange, nextEdge, nextStop, nextUnionTime, prevChange, prevEdge, prevStop, prevUnionTime, stopAt, storeOf,
} from "../query/digital";

const load = (file: string) => mustModel(parseChunked(fixtureBytes(file), 1 << 20));
const S = { "0": 0, "1": 1, x: 2, z: 3, u: 4, w: 5, l: 6, h: 7, "-": 8 } as const;
type Ch = keyof typeof S;

describe("W1a-A6: edges per language, glitch stops, x and z edges flagged", () => {
  it("W1a-A6 Verilog rules (IEEE 1800-2017 9.4.2): 0-x-1 counts as an edge, x and z flag it", () => {
    const table: [Ch, Ch, string | null, boolean][] = [
      ["0", "1", "rise", false], ["0", "x", "rise", true], ["0", "z", "rise", true], ["x", "1", "rise", true], ["z", "1", "rise", true],
      ["1", "0", "fall", false], ["1", "x", "fall", true], ["1", "z", "fall", true], ["x", "0", "fall", true], ["z", "0", "fall", true],
      ["x", "z", null, false], ["z", "x", null, false], ["0", "0", null, false], ["1", "1", null, false], ["x", "x", null, false],
    ];
    for (const [from, to, kind, unknown] of table) {
      const edge = classifyEdge(S[from], S[to], "verilog");
      expect(edge?.kind ?? null, `${from}->${to}`).toBe(kind);
      if (edge) expect(edge.unknown, `${from}->${to} unknown`).toBe(unknown);
    }
  });

  it("W1a-A6 VHDL rules (rising_edge): only low-to-high between 0, L and 1, H; x, u, w, z and - are never edges", () => {
    const table: [Ch, Ch, string | null][] = [
      ["0", "1", "rise"], ["l", "h", "rise"], ["0", "h", "rise"], ["l", "1", "rise"], ["1", "0", "fall"], ["h", "l", "fall"], ["1", "l", "fall"],
      ["x", "1", null], ["u", "1", null], ["w", "1", null], ["z", "1", null], ["-", "1", null], ["0", "x", null], ["1", "u", null], ["x", "0", null], ["0", "0", null],
    ];
    for (const [from, to, kind] of table) {
      const edge = classifyEdge(S[from], S[to], "vhdl");
      expect(edge?.kind ?? null, `${from}->${to}`).toBe(kind);
      if (edge) expect(edge.unknown).toBe(false);
    }
  });

  it("W1a-A6 fixture 01: clk edges alternate and the first change of a row is no edge", () => {
    const model = load("01-icarus-style.vcd");
    const clk = storeOf(model, findSignal(model, "top.clk"))!;
    expect(detectLanguage(model)).toBe("verilog");
    const rise1 = nextEdge(model.times, clk, -1, "rise", "verilog")!;
    expect(rise1.time).toBe(5);
    expect(rise1.unknown).toBe(false);
    expect(nextEdge(model.times, clk, 5, "rise", "verilog")!.time).toBe(15);
    expect(nextEdge(model.times, clk, 0, "fall", "verilog")!.time).toBe(10);
    expect(nextEdge(model.times, clk, 15, "rise", "verilog")).toBeNull();
    expect(prevEdge(model.times, clk, 20, "rise", "verilog")!.time).toBe(15);
    expect(prevEdge(model.times, clk, 5, "rise", "verilog")).toBeNull();
    const count = storeOf(model, findSignal(model, "top.count"))!;
    expect(nextEdge(model.times, count, -1, "rise", "verilog"), "edges apply to single-bit rows only").toBeNull();
  });

  it("W1a-A6 fixture 11: edges through x and z are found and flagged", () => {
    const model = load("11-values-xz.vcd");
    const bit = storeOf(model, findSignal(model, "top.bit"))!;
    // x@0, z@1, 1@2, x@3, z@4, 0@5
    const rise = nextEdge(model.times, bit, -1, "rise", "verilog")!;
    expect(rise).toMatchObject({ time: 2, kind: "rise", unknown: true });
    const fall = nextEdge(model.times, bit, 2, "fall", "verilog")!;
    expect(fall).toMatchObject({ time: 3, kind: "fall", unknown: true });
    expect(nextEdge(model.times, bit, 3, "fall", "verilog")).toMatchObject({ time: 5, kind: "fall", unknown: true });
    expect(nextEdge(model.times, bit, -1, "fall", "vhdl"), "x and z are no edges in VHDL").toBeNull();
  });

  it("W1a-A6 fixture 21: a glitch is one stop with its change count, and an equal record is no stop", () => {
    const model = load("21-glitches.vcd");
    const g = storeOf(model, findSignal(model, "top.g"))!;
    const b = storeOf(model, findSignal(model, "top.b"))!;
    expect(g.n, "the repeated 1 at 20 is not a change").toBe(5);
    const stop = nextStop(model.times, g, 0)!;
    expect(stop).toMatchObject({ time: 10, count: 3, first: 1, last: 3 });
    expect(nextStop(model.times, g, 10)).toMatchObject({ time: 20, count: 1 });
    expect(nextStop(model.times, g, 20)).toBeNull();
    expect(prevStop(model.times, g, 20)).toMatchObject({ time: 10, count: 3 });
    expect(prevStop(model.times, g, 0)).toBeNull();
    expect(nextStop(model.times, b, 0)).toMatchObject({ time: 10, count: 3 });
    expect(stopAt(model.times, g, 2)).toMatchObject({ first: 1, last: 3, count: 3 });
    expect(glitchStops(model.times, g, 0, g.n).map((s) => [s.time, s.count])).toEqual([[10, 3]]);
    expect(glitchStops(model.times, g, 4, 5)).toEqual([]);
    // Plain navigation: the next change after t, the previous before t.
    expect(nextChange(model.times, g, 10)).toBe(4);
    expect(prevChange(model.times, g, 10)).toBe(0);
    expect(nextChange(model.times, g, 20)).toBe(-1);
    expect(prevChange(model.times, g, 0)).toBe(-1);
  });

  it("W1a-A6 fixture 32: the VHDL states select the VHDL rules, which differ from Verilog on the same data", () => {
    const model = load("32-ghdl-std-logic.vcd");
    expect(detectLanguage(model)).toBe("vhdl");
    const s = storeOf(model, findSignal(model, "top.s"))!;
    // u@0 x@1000 0@2000 1@3000 z@4000 w@5000 l@6000 h@7000 -@8000
    const vhdl: number[] = [];
    for (let t = -1; ;) { const hit = nextEdge(model.times, s, t, "rise", detectLanguage(model)); if (!hit) break; vhdl.push(hit.time); t = hit.time; }
    expect(vhdl).toEqual([3000, 7000]);
    const verilog: number[] = [];
    for (let t = -1; ;) { const hit = nextEdge(model.times, s, t, "rise", "verilog"); if (!hit) break; verilog.push(hit.time); t = hit.time; }
    expect(verilog, "l to h is x to x in Verilog: no edge").toEqual([3000]);
    const vhdlFalls: number[] = [];
    for (let t = -1; ;) { const hit = nextEdge(model.times, s, t, "fall", "vhdl"); if (!hit) break; vhdlFalls.push(hit.time); t = hit.time; }
    expect(vhdlFalls, "1 to z, h to - are no VHDL falls").toEqual([]);
    const verilogFalls: number[] = [];
    for (let t = -1; ;) { const hit = nextEdge(model.times, s, t, "fall", "verilog"); if (!hit) break; verilogFalls.push(hit.time); t = hit.time; }
    expect(verilogFalls.length).toBeGreaterThan(0);
  });

  it("W1a-A6 the union of changes of several rows (the arrows with no row selected)", () => {
    const model = load("01-icarus-style.vcd");
    const stores = ["top.clk", "top.rst", "top.count"].map((path) => storeOf(model, findSignal(model, path))!);
    const forward: number[] = [];
    for (let t = -1; ;) { const next = nextUnionTime(model.times, stores, t); if (next === null) break; forward.push(next); t = next; }
    expect(forward).toEqual([0, 5, 10, 15, 20]);
    const backward: number[] = [];
    for (let t = 21; ;) { const prev = prevUnionTime(model.times, stores, t); if (prev === null) break; backward.push(prev); t = prev; }
    expect(backward).toEqual([20, 15, 10, 5, 0]);
  });
});
