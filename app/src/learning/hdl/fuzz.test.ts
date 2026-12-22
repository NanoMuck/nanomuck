import { describe, expect, it } from "vitest";
import { makeLibrary } from "./library";
import { parseChip } from "./parser";
import { Machine } from "./simulate";
import { exportSystemVerilog } from "./svExport";
import { TEST_CHIPS } from "./testChips";
import { HdlError } from "./types";

// Beginners type anything. Whatever the text is, the engine must answer with diagnostics, never throw,
// never hang, and any machine it does build must be usable. These tests damage correct chips in many
// seeded-random ways (delete, repeat, replace, swap, insert tokens) and check exactly that.

function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state >>> 8; };
}

const POOL = [
  "[", "]", "..", ";", ",", "(", ")", "=", "{", "}", ":", "true", "false", "IN", "OUT", "PARTS", "CHIP", "0", "1", "15", "16", "32", "33", "99999999999",
  "Not", "And", "Sub4", "TakeBit", "DFF", "Nand", "RAM8", "a", "b", "out", "in", "sel", "//", "/*", "*/", "\n", " ", "\t", "\r\n", " ", "é", "$", "#", "-", "'", '"',
];

function mutate(source: string, next: () => number): string {
  let text = source;
  const rounds = 1 + (next() % 4);
  for (let r = 0; r < rounds; r++) {
    const at = text.length === 0 ? 0 : next() % text.length;
    switch (next() % 7) {
      case 0: text = text.slice(0, at) + text.slice(at + 1 + (next() % 5)); break;                                   // delete a few characters
      case 1: text = text.slice(0, at) + text.slice(at, at + 1 + (next() % 20)) + text.slice(at); break;           // repeat a slice
      case 2: text = text.slice(0, at) + POOL[next() % POOL.length][0] + text.slice(at + 1); break;                // replace a character
      case 3: text = text.slice(0, at) + POOL[next() % POOL.length] + text.slice(at); break;                       // insert a token
      case 4: {                                                                                                      // swap two lines
        const lines = text.split("\n");
        if (lines.length > 1) { const i = next() % lines.length; const j = next() % lines.length; [lines[i], lines[j]] = [lines[j], lines[i]]; }
        text = lines.join("\n");
        break;
      }
      case 5: text = text.slice(0, at); break;                                                                       // cut the file short
      default: text = text.replace(/\d+/, String(next() % 40)); break;                                              // change a number
    }
  }
  return text;
}

const SOURCES: [string, string][] = [
  ...Object.entries(TEST_CHIPS),
  ["Wide", `CHIP Wide { IN a[16], b[8], k; OUT out[16], low[8], hi, x[4]; PARTS:
    Not16(in[0..7]=b, in[8..15]=a[0..7], out[0..7]=low, out[8..15]=t);
    Or16(a=a, b=t0, out=out);
    Mux16(a=a, b=false, sel=k, out[0..7]=u1, out[8..15]=u2, out[8]=hi);
    And16(a[0..7]=u1, a[8..15]=u2, b=true, out=t0);
    Or8Way(in=b, out=any);
    Not(in=any, out=x[0]); Not(in=k, out=x[1]); Not(in=k, out=x[2]); Not(in=k, out=x[3]);
  }`],
  ["Cpuish", `CHIP Cpuish { IN in[16], load, address[3]; OUT out[16], pc[16]; PARTS:
    RAM8(in=in, load=load, address=address, out=mem);
    Register(in=mem, load=load, out=r);
    PC(in=r, load=false, inc=true, reset=false, out=pc);
    ALU(x=r, y=mem, zx=false, nx=false, zy=false, ny=false, f=true, no=false, out=out);
  }`],
];

describe("damaged sources are answered with diagnostics, never with an exception", () => {
  const library = makeLibrary({ learner: TEST_CHIPS });

  it("parseChip survives 3,000 damaged sources and always says something when it gives no chip", () => {
    const next = lcg(1234);
    let rejected = 0;
    for (let i = 0; i < 3000; i++) {
      const [, source] = SOURCES[next() % SOURCES.length];
      const damaged = mutate(source, next);
      let result;
      try { result = parseChip(damaged); } catch (error) { throw new Error(`parseChip threw on: ${JSON.stringify(damaged)}\n${String(error)}`); }
      if (!result.chip) {
        rejected++;
        expect(result.diagnostics.length, JSON.stringify(damaged)).toBeGreaterThan(0);
      }
      for (const d of result.diagnostics) {
        expect(d.message.length).toBeGreaterThan(5);
        expect(Number.isInteger(d.line) && Number.isInteger(d.column) && d.line >= 0 && d.column >= 0).toBe(true);
      }
    }
    expect(rejected).toBeGreaterThan(300);   // the damage really does break many of them
  });

  it("Machine.build survives 3,000 damaged sources; every machine it returns evaluates, steps, traces and exports", () => {
    const next = lcg(99);
    let built = 0;
    for (let i = 0; i < 3000; i++) {
      const [, source] = SOURCES[next() % SOURCES.length];
      const damaged = mutate(source, next);
      let result;
      try { result = Machine.build(damaged, library); } catch (error) { throw new Error(`build threw on: ${JSON.stringify(damaged)}\n${String(error)}`); }
      if (!result.machine) {
        expect(result.diagnostics.some(d => d.severity === "error"), JSON.stringify(damaged)).toBe(true);
        continue;
      }
      built++;
      const m = result.machine;
      try {
        for (const pin of m.inputs) m.set(pin.name, (next() % 2 ** Math.min(pin.width, 30)));
        m.eval(); m.step(); m.tick(); m.tock();
        m.trace();
        m.record(m.outputs.map(p => p.name)).toTable();
        for (const pin of m.outputs) m.get(pin.name);
        m.reset();
      } catch (error) {
        // Only misuse of the pins API may throw, and then as an HdlError; nothing here is misuse.
        throw new Error(`a built machine failed to run: ${JSON.stringify(damaged)}\n${String(error)}${error instanceof HdlError ? "" : " (not an HdlError)"}`);
      }
      try { exportSystemVerilog(damaged, library); } catch (error) { throw new Error(`export threw on: ${JSON.stringify(damaged)}\n${String(error)}`); }
    }
    expect(built).toBeGreaterThan(50);       // many damaged chips are still valid chips (a renamed net, a repeated comment)
  });

  it("garbage that is not a chip at all is answered the same way", () => {
    const next = lcg(5);
    const junk = ["", " ", "\n\n\n", "{", "}", "CHIP", "CHIP X", "CHIP X {", "((((", "[[[[", "....", ";;;;", "/*", "//", "\u0000\u0001", "💥", "CHIP 💥 { }", "﻿", "IN a;", "PARTS:"];
    for (let i = 0; i < 300; i++) {
      let text = "";
      const n = 1 + (next() % 8);
      for (let k = 0; k < n; k++) text += junk[next() % junk.length] + (next() % 2 ? " " : "");
      const result = Machine.build(text, library);
      expect(result.machine, JSON.stringify(text)).toBeUndefined();
      expect(result.diagnostics.length).toBeGreaterThan(0);
    }
    for (const bad of [undefined, null, 42, {}, []]) {
      const result = parseChip(bad as unknown as string);
      expect(result.chip).toBeUndefined();
      expect(result.diagnostics[0].code).toBe("parse.not-text");
    }
  });

  it("pin and chip names that look like JavaScript object properties are ordinary names", () => {
    const names = ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf", "prototype"];
    for (const name of names) {
      const chip = `CHIP ${name} { IN ${name}; OUT out; PARTS: Not(in=${name}, out=out); }`;
      const built = Machine.build(chip, makeLibrary({ learner: { [name]: chip } }));
      expect(built.diagnostics.filter(d => d.severity === "error"), name).toEqual([]);
      built.machine!.set(name, 1); built.machine!.eval();
      expect(built.machine!.get("out")).toBe(0);
      // A part that names a chip nobody defined is an unknown chip, not a lookup on Object.prototype.
      const user = Machine.build(`CHIP U { IN a; OUT o; PARTS: ${name}(in=a, out=o); }`, makeLibrary({}));
      expect(user.machine).toBeUndefined();
      expect(user.diagnostics.map(d => d.code)).toContain("elab.unknown-chip");
    }
  });
});
